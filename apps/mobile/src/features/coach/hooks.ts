/**
 * Coach mode's React bindings (docs/design/coaching/guest.md §4.7.2): every
 * read a query and every write a mutation, all under `coachKeys`.
 *
 * Retry, online-pause and persistence are set once in lib/queryClient.ts by
 * the key prefix: nothing under `['coach']` is written to disk, and every
 * write runs now or fails now (CD-6), with one retry on a dropped connection
 * (the booking and creation writes are keyed, add_my_time_off answers a retry
 * as duplicate since 0290, DB-06, and every other write is state-idempotent
 * on the server). A screen never overrides them.
 *
 * After every write the whole `['coach']` root is refetched (coach_me's
 * counts, the schedule, the roster, the hours). A write that takes or frees a
 * court refreshes the guest grid too. A refusal re-reads what it shows to be
 * stale (refreshAfterRefusal, MB-06, MB-08): NOT_A_COACH, COACH_INACTIVE and
 * COACHING_OFF re-read coach_me, so RequireCoach re-gates (a retired coach
 * lands on the statements); a taken start re-reads the free times and the
 * schedule; HOURS_OVERLAP re-reads every coach read.
 */
import { useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { clearLessonIntentKey, lessonIntentKey } from '../../lib/idempotency';
import {
  addCoachStudent,
  addMyTimeOff,
  answerRequest,
  cancelMyTimeOff,
  coachAcceptPublic,
  coachAddStudent,
  coachBookPrivate,
  coachCancelCourse,
  coachCancelLesson,
  coachCreateCourse,
  coachCreateGroup,
  coachMarkAttendance,
  coachSetStudentLevel,
  coachRemoveStudent,
  coachRescheduleSession,
  fetchCoachHours,
  fetchCoachLesson,
  fetchCoachRequests,
  fetchCoachStudents,
  fetchCoachSchedule,
  fetchCoachSlots,
  fetchMyCoachStatements,
  removeCoachStudent,
  saveCoachProfile,
  setMyCoachHours,
  setMyLessonTypes,
} from './api';
import { isNotACoach, keepsIntentKey, refreshAfterRefusal } from './errors';
import type { PlayLevel } from '../playProfile/logic';
import { coachKeys } from './keys';
import type { AttendanceMark, HoursWindow } from './logic';
import { uploadCoachPhoto } from './photo';
import type { ProfileChanges } from './profile';

export { coachKeys };

/** Refresh every coach read after a write (and the guest grid when a court changed hands). */
function useAfterWrite(): { done: (courts?: boolean) => void; failed: (err: unknown) => void } {
  const queryClient = useQueryClient();
  const done = useCallback(
    (courts = false) => {
      void queryClient.invalidateQueries({ queryKey: coachKeys.all });
      if (courts) void queryClient.invalidateQueries({ queryKey: ['availability'] });
    },
    [queryClient],
  );
  const failed = useCallback(
    (err: unknown) => {
      const refresh = refreshAfterRefusal(err);
      if (refresh.all) {
        void queryClient.invalidateQueries({ queryKey: coachKeys.all });
        return;
      }
      if (refresh.me) void queryClient.invalidateQueries({ queryKey: coachKeys.meAny });
      if (refresh.slots) {
        void queryClient.invalidateQueries({ queryKey: coachKeys.slotsAny });
        void queryClient.invalidateQueries({ queryKey: coachKeys.scheduleAny });
      }
    },
    [queryClient],
  );
  return { done, failed };
}

/**
 * Re-read on focus (guest.md §4.13.4: "refetched on focus"), but not a
 * just-read answer: a push or a write has already refreshed it.
 */
export function useRefetchOnFocus(
  query: Pick<UseQueryResult, 'refetch' | 'dataUpdatedAt' | 'isFetching'>,
  minAgeMs = 15_000,
) {
  const { refetch, dataUpdatedAt, isFetching } = query;
  useFocusEffect(
    useCallback(() => {
      if (!isFetching && dataUpdatedAt > 0 && Date.now() - dataUpdatedAt > minAgeMs) void refetch();
    }, [refetch, dataUpdatedAt, isFetching, minAgeMs]),
  );
}

// ── Reads ───────────────────────────────────────────────────────────────────

/**
 * A coach read refused with NOT_A_COACH (retired, or no longer a coach, R45)
 * re-reads coach_me, so RequireCoach re-gates: a retired coach lands on the
 * statements, anyone else on Profile (guest.md §4.10).
 */
function useRegate(): <T>(read: () => Promise<T>) => () => Promise<T> {
  const queryClient = useQueryClient();
  return useCallback(
    <T>(read: () => Promise<T>) =>
      async () => {
        try {
          return await read();
        } catch (err) {
          if (isNotACoach(err)) void queryClient.invalidateQueries({ queryKey: coachKeys.meAny });
          throw err;
        }
      },
    [queryClient],
  );
}

export function useCoachSchedule(window: { from: string; to: string } | null) {
  const regate = useRegate();
  return useQuery({
    queryKey: coachKeys.schedule(window?.from ?? '', window?.to ?? ''),
    queryFn: regate(() => fetchCoachSchedule(supabase, window!.from, window!.to)),
    enabled: window !== null,
  });
}

export function useCoachHours() {
  const regate = useRegate();
  return useQuery({ queryKey: coachKeys.hours, queryFn: regate(() => fetchCoachHours(supabase)) });
}

/** The coach's students (0461), names only; every coach write refreshes it with the rest of ['coach']. */
export function useCoachStudents(enabled = true) {
  const regate = useRegate();
  return useQuery({
    queryKey: coachKeys.students,
    queryFn: regate(() => fetchCoachStudents(supabase)),
    enabled,
  });
}

/** The lesson requests (0463): a coach push in the foreground refreshes it with the rest of ['coach']. */
export function useCoachRequests() {
  const regate = useRegate();
  return useQuery({
    queryKey: coachKeys.requests,
    queryFn: regate(() => fetchCoachRequests(supabase)),
    staleTime: 15_000,
  });
}

export function useCoachLesson(lessonId: string | null) {
  const regate = useRegate();
  return useQuery({
    queryKey: coachKeys.lesson(lessonId ?? ''),
    queryFn: regate(() => fetchCoachLesson(supabase, lessonId!)),
    enabled: !!lessonId,
  });
}

export function useCoachSlots(
  args: { coachId: string; typeId: string; from: string; to: string } | null,
) {
  return useQuery({
    queryKey: coachKeys.slots(
      args?.coachId ?? '',
      args?.typeId ?? '',
      args?.from ?? '',
      args?.to ?? '',
    ),
    queryFn: () => fetchCoachSlots(supabase, args!),
    // Fails fast (lib/queryClient.ts, `['coach', 'slots']`): the screen falls
    // back to the start picker rather than wait out backed-off retries.
    enabled: args !== null,
  });
}

/** `month` null: the summaries; 'YYYY-MM-01': that month with its lines. */
export function useMyCoachStatements(month: string | null, enabled = true) {
  const regate = useRegate();
  return useQuery({
    queryKey: coachKeys.statements(month ?? 'summary'),
    queryFn: regate(() => fetchMyCoachStatements(supabase, month)),
    enabled,
  });
}

// ── Writes ──────────────────────────────────────────────────────────────────

/** R61, C-22: accept the public profile. */
export function useAcceptPublic() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('accept'),
    mutationFn: () => coachAcceptPublic(supabase),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

/**
 * Save the profile form (0460): the names, bio and levels, then the lessons of
 * each branch that changed. Two RPCs, so a refusal of the second leaves the
 * first saved: every coach read is refreshed either way, and the form keeps
 * only what is still unsaved.
 */
export function useSaveProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: coachKeys.mutation('profile'),
    mutationFn: async (changes: ProfileChanges) => {
      if (changes.patch) await saveCoachProfile(supabase, changes.patch);
      for (const b of changes.types) await setMyLessonTypes(supabase, b.venueId, b.ids);
    },
    // Waited for: the form drops its edits once coach_me says the same, so no
    // field flashes back to the old value.
    onSettled: () => queryClient.invalidateQueries({ queryKey: coachKeys.all }),
  });
}

/** Upload a picked photo and make it the profile's; null takes the photo off. */
export function useSetCoachPhoto() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('profile'),
    mutationFn: async (photoUri: string | null) => {
      const path = photoUri === null ? null : await uploadCoachPhoto(photoUri);
      await saveCoachProfile(supabase, { photo_path: path });
    },
    onSuccess: () => after.done(),
    onError: after.failed,
    // Each upload takes a fresh folder and counts toward the day's ten: never repeated by itself.
    retry: false,
  });
}

/** Add a student by hand (0461). No key: a number already on the list renames that row. */
export function useAddCoachStudent() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('student_new'),
    mutationFn: (args: { name: string; phone: string | null }) => addCoachStudent(supabase, args),
    onSuccess: () => after.done(),
    onError: after.failed,
    // A name with no number has nothing to recognise a repeat by, so a dropped
    // connection is not retried by itself: the coach looks at the list first.
    retry: false,
  });
}

export function useRemoveCoachStudent() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('student_drop'),
    mutationFn: (handId: string) => removeCoachStudent(supabase, handId),
    // A refusal here means the row is already gone: read the list again either way.
    onSettled: () => after.done(),
  });
}

/**
 * Answer a lesson request (0463), after the screen's second question. State-
 * idempotent: a repeat answers what happened. A yes takes a court; a refusal
 * leaves the request waiting, so the list is read again either way.
 */
export function useAnswerRequest() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('answer'),
    mutationFn: (args: { requestId: string; yes: boolean }) => answerRequest(supabase, args),
    onSettled: () => after.done(true),
  });
}

export function useSetMyHours() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('hours'),
    mutationFn: (args: {
      venueId: string;
      windows: readonly Pick<HoursWindow, 'weekday' | 'start' | 'end'>[];
    }) => setMyCoachHours(supabase, args.venueId, args.windows),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

export function useAddTimeOff() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('time_off'),
    mutationFn: (args: { startsAt: string; endsAt: string; reason: string }) =>
      addMyTimeOff(supabase, args),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

export function useCancelTimeOff() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('time_off_cancel'),
    mutationFn: (id: string) => cancelMyTimeOff(supabase, id),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

/** A keyed write's intent rides with its arguments; the key is minted per intent (guest.md §4.7.4). */
type Keyed<A> = A & { intent: string };

export function useCoachBook() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('book'),
    mutationFn: ({
      intent,
      ...args
    }: Keyed<{
      typeId: string;
      venueId: string;
      startAt: string;
      name: string;
      phone: string | null;
      partySize: number;
      friends?: readonly { name: string; phone: string }[];
      savedStudent?: string | null;
    }>) =>
      coachBookPrivate(supabase, {
        ...args,
        idempotencyKey: lessonIntentKey(intent, 'coach_book'),
      }),
    onSuccess: (_data, vars) => {
      clearLessonIntentKey(vars.intent);
      after.done(true);
    },
    onError: (err, vars) => {
      if (!keepsIntentKey(err)) clearLessonIntentKey(vars.intent);
      after.failed(err);
    },
  });
}

export function useCreateGroup() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('create_group'),
    mutationFn: ({
      intent,
      ...args
    }: Keyed<{ typeId: string; venueId: string; startAt: string }>) =>
      coachCreateGroup(supabase, {
        ...args,
        idempotencyKey: lessonIntentKey(intent, 'create_group'),
      }),
    onSuccess: (_data, vars) => {
      clearLessonIntentKey(vars.intent);
      after.done(true);
    },
    onError: (err, vars) => {
      if (!keepsIntentKey(err)) clearLessonIntentKey(vars.intent);
      after.failed(err);
    },
  });
}

export function useCreateCourse() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('create_course'),
    mutationFn: ({
      intent,
      ...args
    }: Keyed<{
      typeId: string;
      venueId: string;
      starts: readonly string[];
      titleEn: string;
      titleAr: string;
    }>) =>
      coachCreateCourse(supabase, {
        ...args,
        idempotencyKey: lessonIntentKey(intent, 'create_course'),
      }),
    onSuccess: (_data, vars) => {
      clearLessonIntentKey(vars.intent);
      after.done(true);
    },
    onError: (err, vars) => {
      if (!keepsIntentKey(err)) clearLessonIntentKey(vars.intent);
      after.failed(err);
    },
  });
}

export function useAddStudent() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('add_student'),
    mutationFn: ({
      intent,
      ...args
    }: Keyed<{
      lessonId: string | null;
      courseId: string | null;
      name: string;
      phone: string | null;
    }>) =>
      coachAddStudent(supabase, {
        ...args,
        idempotencyKey: lessonIntentKey(intent, 'add_student'),
      }),
    onSuccess: (_data, vars) => {
      clearLessonIntentKey(vars.intent);
      after.done();
    },
    onError: (err, vars) => {
      if (!keepsIntentKey(err)) clearLessonIntentKey(vars.intent);
      after.failed(err);
    },
  });
}

export function useRemoveStudent() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('remove_student'),
    mutationFn: (args: { enrolmentId: string; reason: string }) =>
      coachRemoveStudent(supabase, args),
    // A private lesson's only student is never removed (LESSON_NOT_CANCELLABLE
    // `private`), so a removal frees no court.
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

export function useMarkAttendance() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('attendance'),
    mutationFn: (args: { lessonId: string; enrolmentId: string; status: AttendanceMark }) =>
      coachMarkAttendance(supabase, args),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

/** 0401 (F-70): a linked student's level; the roster re-reads after it. */
export function useSetStudentLevel() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('student_level'),
    mutationFn: (args: { enrolmentId: string; level: PlayLevel | null; note: string }) =>
      coachSetStudentLevel(supabase, args),
    onSuccess: () => after.done(),
    onError: after.failed,
  });
}

export function useCancelLesson() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('cancel_lesson'),
    mutationFn: (args: { lessonId: string; reason: string }) => coachCancelLesson(supabase, args),
    onSuccess: () => after.done(true),
    onError: after.failed,
  });
}

export function useCancelCourse() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('cancel_course'),
    mutationFn: (args: { courseId: string; reason: string }) => coachCancelCourse(supabase, args),
    onSuccess: () => after.done(true),
    onError: after.failed,
  });
}

export function useReschedule() {
  const after = useAfterWrite();
  return useMutation({
    mutationKey: coachKeys.mutation('reschedule'),
    mutationFn: (args: { lessonId: string; startAt: string }) =>
      coachRescheduleSession(supabase, args),
    onSuccess: () => after.done(true),
    onError: after.failed,
  });
}
