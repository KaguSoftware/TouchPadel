/**
 * Coach-mode fixtures (docs/design/coaching/guest.md §4.17): the RAW answers
 * of every coach read, built to carry every key of `@touch/core`'s
 * COACHING_SHAPES (the logic tests assert `missingKeys(...)` is empty, so a
 * fixture missing a binding key fails its own test), plus the parsed values
 * and query keys the smoke cases seed.
 *
 * PURE: no react-native import, so vitest (plain node) reads it as well as
 * jest-expo. Times are relative to now, so a fixture never ages into another
 * state.
 */
import { localParts, wallTimeToUtc } from '@touch/core';
import { coachKeys } from '../features/coach/keys';
import {
  nightOf,
  parseCoachHours,
  parseCoachLesson,
  parseCoachMe,
  parseCoachSchedule,
  parseCoachSlots,
  parseCoachStatements,
  scheduleWindow,
  slotsWindow,
  parseCoachStudents,
  type CoachMeRead,
} from '../features/coach/logic';
import { parseCoachRequests } from '../features/coach/requests';

export const COACH_TZ = 'Asia/Baghdad';
/** The branch every coach case teaches at (the smoke suite's TEST_VENUE_ID). */
export const COACH_VENUE_ID = 'c0000000-0000-4000-8000-000000000001';
export const COACH_VENUE_2_ID = '44444444-4444-4444-8444-444444444444';
export const COACH_ID = 'c0ac0000-0000-4000-8000-0000000000c1';
export const PRIVATE_TYPE_ID = '7e000000-0000-4000-8000-000000000001';
export const GROUP_TYPE_ID = '7e000000-0000-4000-8000-000000000002';
export const COURSE_TYPE_ID = '7e000000-0000-4000-8000-000000000003';
/** A lesson at the branch the coach does not teach. */
export const SPARE_TYPE_ID = '7e000000-0000-4000-8000-000000000009';
export const REQUEST_ID = '4e900000-0000-4000-8000-000000000001';
export const REQUEST_2_ID = '4e900000-0000-4000-8000-000000000002';
export const HAND_ID = '4a4d0000-0000-4000-8000-000000000001';
export const LESSON_ID = '1e550000-0000-4000-8000-000000000001';
export const PRIVATE_LESSON_ID = '1e550000-0000-4000-8000-000000000002';
export const ENROLMENT_ID = 'e0000000-0000-4000-8000-000000000001';
export const ENROLMENT_2_ID = 'e0000000-0000-4000-8000-000000000002';
export const TIME_OFF_ID = '70ff0000-0000-4000-8000-000000000001';
export const STATEMENT_ID = '57a70000-0000-4000-8000-000000000001';
export const STATEMENT_MONTH = '2026-09-01';

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * `hour` o'clock local on the night `days` after tonight: a start the grid accepts. Counted
 * from coach mode's own night (nightOf: a night runs until 06:00), not the calendar date, so
 * "tomorrow" means the same thing to the fixture and the screen at any hour, after midnight too.
 */
function startIn(days: number, hour = 18): string {
  const today = nightOf(new Date(), COACH_TZ);
  const [y, m, d] = today.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
  return wallTimeToUtc(date, hour * 60, COACH_TZ).toISOString();
}

// ── coach_me ────────────────────────────────────────────────────────────────

/** Every lesson of the coach's branches: the two they teach (one priced for them), and one they do not. */
export function typeOptionsRaw() {
  const option = (id: string, kind: string, en: string, ar: string, linked: boolean, locked: boolean) => ({
    id,
    venue_id: COACH_VENUE_ID,
    kind,
    name_en: en,
    name_ar: ar,
    duration_min: 60,
    linked,
    locked,
  });
  return [
    option(PRIVATE_TYPE_ID, 'private', 'Private lesson', 'حصة خاصة', true, true),
    option(GROUP_TYPE_ID, 'group', 'Group clinic', 'حصة جماعية', true, false),
    option(SPARE_TYPE_ID, 'group', 'Kids clinic', 'حصة الأطفال', false, false),
  ];
}

export function coachMeRaw(
  over: Record<string, unknown> = {},
  branchOver: Record<string, unknown> = {},
) {
  return {
    coach: {
      id: COACH_ID,
      status: 'active',
      display_name_en: 'Sara Coach',
      display_name_ar: 'سارة المدرّبة',
      bio_en: 'Ten years on court.',
      bio_ar: 'عشر سنوات في الملعب.',
      photo_path: null,
      public_accepted: true,
      levels: ['beginner'],
      missing: [],
      type_options: typeOptionsRaw(),
      branches: [
        {
          venue_id: COACH_VENUE_ID,
          name_en: 'Touch Padel',
          name_ar: 'تتش بادل',
          timezone: COACH_TZ,
          coaching_enabled: true,
          open_private: 4,
          open_private_cap: 10,
          ...branchOver,
        },
      ],
      lesson_types: [
        {
          id: PRIVATE_TYPE_ID,
          venue_id: COACH_VENUE_ID,
          kind: 'private',
          name_en: 'Private lesson',
          name_ar: 'حصة خاصة',
          duration_min: 60,
          max_places: 4,
          min_places: 1,
          sessions_count: null,
          cutoff_hours: 0,
          price_iqd: 30000,
          is_active: true,
        },
        {
          id: GROUP_TYPE_ID,
          venue_id: COACH_VENUE_ID,
          kind: 'group',
          name_en: 'Group clinic',
          name_ar: 'حصة جماعية',
          duration_min: 90,
          max_places: 8,
          min_places: 4,
          sessions_count: null,
          cutoff_hours: 2,
          price_iqd: 15000,
          is_active: true,
        },
        {
          id: COURSE_TYPE_ID,
          venue_id: COACH_VENUE_ID,
          kind: 'course',
          name_en: 'Beginners course',
          name_ar: 'دورة المبتدئين',
          duration_min: 60,
          max_places: 6,
          min_places: 3,
          sessions_count: 4,
          cutoff_hours: 24,
          price_iqd: 80000,
          is_active: true,
        },
      ],
      adds_today: 3,
      add_cap: 30,
      private_open: 4,
      private_cap: 10,
      ...over,
    },
    server_now: new Date().toISOString(),
  };
}

export function coachMeRetiredRaw() {
  return {
    coach: {
      id: COACH_ID,
      status: 'retired',
      display_name_en: 'Sara Coach',
      display_name_ar: 'سارة المدرّبة',
    },
    server_now: new Date().toISOString(),
  };
}

/** The parsed coach_me a smoke case seeds through `RenderRouteOptions.coach`. */
export function coachMeFixture(
  over: Record<string, unknown> = {},
  branchOver: Record<string, unknown> = {},
): CoachMeRead {
  return parseCoachMe(coachMeRaw(over, branchOver));
}

export function coachMeRetiredFixture(): CoachMeRead {
  return parseCoachMe(coachMeRetiredRaw());
}

// ── coach_schedule ──────────────────────────────────────────────────────────

export function coachScheduleRaw() {
  const start = Date.parse(startIn(1));
  return {
    lessons: [
      {
        lesson_id: LESSON_ID,
        venue_id: COACH_VENUE_ID,
        kind: 'group',
        course_id: null,
        session_no: null,
        sessions_count: null,
        type_name_en: 'Group clinic',
        type_name_ar: 'حصة جماعية',
        title_en: '',
        title_ar: '',
        start_at: iso(start),
        end_at: iso(start + 1.5 * HOUR),
        status: 'scheduled',
        places_taken: 2,
        max_places: 8,
        min_places: 4,
        cutoff_at: iso(start - 2 * HOUR),
        court_name_en: 'Court 1',
        court_name_ar: 'الملعب 1',
        unmarked: 0,
      },
      {
        lesson_id: PRIVATE_LESSON_ID,
        venue_id: COACH_VENUE_ID,
        kind: 'private',
        course_id: null,
        session_no: null,
        sessions_count: null,
        type_name_en: 'Private lesson',
        type_name_ar: 'حصة خاصة',
        title_en: '',
        title_ar: '',
        start_at: startIn(2, 10),
        end_at: iso(Date.parse(startIn(2, 10)) + HOUR),
        status: 'scheduled',
        places_taken: 2,
        max_places: 4,
        min_places: 1,
        cutoff_at: null,
        court_name_en: 'Court 2',
        court_name_ar: 'الملعب 2',
        unmarked: 0,
      },
    ],
    time_off: [{ id: TIME_OFF_ID, starts_at: startIn(4, 9), ends_at: startIn(4, 21) }],
    server_now: new Date().toISOString(),
  };
}

/** The key coach-mode.tsx reads its schedule under today (whole local days). */
export function coachScheduleKey(): readonly unknown[] {
  const today = localParts(new Date(), COACH_TZ).date;
  const w = scheduleWindow(wallTimeToUtc(today, 12 * 60, COACH_TZ), COACH_TZ);
  return coachKeys.schedule(w.from, w.to);
}

export function coachScheduleFixture() {
  return parseCoachSchedule(coachScheduleRaw());
}

// ── coach_hours_mine ────────────────────────────────────────────────────────

export function coachHoursRaw() {
  return {
    branches: [
      {
        venue_id: COACH_VENUE_ID,
        name_en: 'Touch Padel',
        name_ar: 'تتش بادل',
        timezone: COACH_TZ,
        windows: [
          {
            id: 'w0000000-0000-4000-8000-000000000001',
            weekday: 0,
            start_time: '09:00',
            end_time: '12:00',
            set_by: 'coach',
            updated_at: new Date().toISOString(),
          },
          {
            id: 'w0000000-0000-4000-8000-000000000002',
            weekday: 2,
            start_time: '17:00',
            end_time: '24:00',
            set_by: 'staff',
            updated_at: new Date().toISOString(),
          },
        ],
      },
    ],
    time_off: [
      {
        id: TIME_OFF_ID,
        starts_at: startIn(4, 9),
        ends_at: startIn(4, 21),
        reason: 'Tournament',
        set_by: 'coach',
      },
    ],
    server_now: new Date().toISOString(),
  };
}

export function coachHoursFixture() {
  return parseCoachHours(coachHoursRaw());
}

// ── coach_lesson ────────────────────────────────────────────────────────────

/** A group session that started an hour ago: marks are open (CD-11), phones show (R54). */
export function coachLessonRaw(over: Record<string, unknown> = {}) {
  const start = Date.now() - HOUR;
  return {
    lesson: {
      id: LESSON_ID,
      venue_id: COACH_VENUE_ID,
      kind: 'group',
      course_id: null,
      session_no: null,
      sessions_count: null,
      type_name_en: 'Group clinic',
      type_name_ar: 'حصة جماعية',
      title_en: '',
      title_ar: '',
      start_at: iso(start),
      end_at: iso(start + 1.5 * HOUR),
      status: 'scheduled',
      cancel_reason: null,
      court_name_en: 'Court 1',
      court_name_ar: 'الملعب 1',
      max_places: 8,
      min_places: 4,
      places_taken: 2,
      cutoff_at: iso(start - 2 * HOUR),
      ...over,
    },
    course: null,
    roster: [
      {
        enrolment_id: ENROLMENT_ID,
        name: 'Ali Student',
        phone: '+9647700000011',
        party_size: 3,
        // 0335/0336: the other students the coach booked, phones by position.
        friend_names: ['Omar Friend', 'Zaid Friend'],
        friend_phones: ['+9647700000013', ''],
        booked_by: 'coach',
        payment_mode: 'desk',
        status: 'booked',
        attendance: null,
      },
      {
        enrolment_id: ENROLMENT_2_ID,
        name: 'Huda Guest',
        phone: '+9647700000012',
        party_size: 1,
        friend_names: [],
        friend_phones: [],
        booked_by: 'guest',
        payment_mode: 'online',
        status: 'booked',
        attendance: 'attended',
      },
    ],
    can: {
      add: true,
      remove: true,
      cancel: false,
      cancel_course: false,
      reschedule: false,
      mark: true,
    },
    mark_until: iso(start + 24 * HOUR),
    server_now: new Date().toISOString(),
  };
}

export function coachLessonFixture(over: Record<string, unknown> = {}) {
  return parseCoachLesson(coachLessonRaw(over));
}

// ── coach_slots ─────────────────────────────────────────────────────────────

export function coachSlotsRaw() {
  const first = Date.parse(startIn(1, 10));
  return {
    off: false,
    venue_id: COACH_VENUE_ID,
    lesson_type_id: PRIVATE_TYPE_ID,
    duration_min: 60,
    bookable: true,
    starts: [0, 1, 2].map((k) => ({
      start_at: iso(first + k * HOUR),
      end_at: iso(first + (k + 1) * HOUR),
    })),
  };
}

export function coachSlotsFixture() {
  return parseCoachSlots(coachSlotsRaw());
}

/** The key coach-mode-book.tsx reads the private type's free times under today. */
export function coachSlotsKey(): readonly unknown[] {
  const w = slotsWindow(new Date(), COACH_TZ);
  return coachKeys.slots(COACH_ID, PRIVATE_TYPE_ID, w.from, w.to);
}

// ── my_coach_statements ─────────────────────────────────────────────────────

export function coachStatementsRaw(withLines: boolean) {
  return {
    months: [STATEMENT_MONTH],
    statements: [
      {
        id: STATEMENT_ID,
        venue_id: COACH_VENUE_ID,
        venue_name_en: 'Touch Padel',
        venue_name_ar: 'تتش بادل',
        month: STATEMENT_MONTH,
        status: 'paid',
        lessons_count: 12,
        collected_iqd: 360000,
        court_share_iqd: 60000,
        coach_iqd: 180000,
        adjustments_iqd: 0,
        total_iqd: 180000,
        share_bp: 6000,
        approved_at: '2026-10-01T08:00:00.000Z',
        paid_at: '2026-10-02T08:00:00.000Z',
        paid_reference: 'CASH-0912',
        ...(withLines
          ? {
              lines: [
                {
                  lesson_id: LESSON_ID,
                  start_at: '2026-09-14T15:00:00.000Z',
                  kind: 'group',
                  type_name_en: 'Group clinic',
                  type_name_ar: 'حصة جماعية',
                  collected_iqd: 30000,
                  court_share_iqd: 5000,
                  share_bp: 6000,
                  coach_iqd: 15000,
                  is_adjustment: false,
                },
              ],
            }
          : {}),
      },
    ],
    current_month: [
      {
        venue_id: COACH_VENUE_ID,
        estimate: true,
        lessons: 3,
        collected_iqd: 90000,
        coach_iqd: 45000,
      },
    ],
  };
}

export function coachStatementsFixture(withLines: boolean) {
  return parseCoachStatements(coachStatementsRaw(withLines));
}

// ── my_coach_students (0461) ────────────────────────────────────────────────

/** One with an account and lessons, one typed in with a number, one with a name alone. */
export function coachStudentsRaw() {
  return {
    students: [
      {
        key: 'g:guest-1',
        name: 'Omar',
        book_key: 'book-omar',
        hand_id: null,
        lessons_done: 3,
        lessons_ahead: 1,
        last_at: startIn(-7),
        next_at: startIn(2),
      },
      {
        key: 'h:lina',
        name: 'Lina',
        book_key: 'book-lina',
        hand_id: HAND_ID,
        lessons_done: 0,
        lessons_ahead: 0,
        last_at: null,
        next_at: null,
      },
      {
        key: 'h:zaid',
        name: 'Zaid',
        book_key: null,
        hand_id: '4a4d0000-0000-4000-8000-000000000002',
        lessons_done: 0,
        lessons_ahead: 0,
        last_at: null,
        next_at: null,
      },
    ],
  };
}

export const coachStudentsFixture = () => parseCoachStudents(coachStudentsRaw());

// ── coach_requests (0463) ───────────────────────────────────────────────────

export function coachRequestRaw(over: Record<string, unknown> = {}) {
  return {
    request_id: REQUEST_ID,
    status: 'pending',
    venue_id: COACH_VENUE_ID,
    venue_name_en: 'Touch Padel',
    venue_name_ar: 'تتش بادل',
    timezone: COACH_TZ,
    lesson_type_id: PRIVATE_TYPE_ID,
    type_name_en: 'Private lesson',
    type_name_ar: 'حصة خاصة',
    start_at: startIn(2),
    end_at: startIn(2, 19),
    party_size: 2,
    price_iqd: 30000,
    expires_at: iso(Date.now() + 20 * HOUR),
    answered_at: null,
    created_at: iso(Date.now() - 4 * HOUR),
    lesson_id: null,
    player_name: 'Hassan',
    friend_names: ['Ali'],
    ...over,
  };
}

export function coachRequestsRaw() {
  return {
    server_now: iso(Date.now()),
    pending: [coachRequestRaw()],
    answered: [
      coachRequestRaw({
        request_id: REQUEST_2_ID,
        status: 'accepted',
        player_name: 'Noor',
        friend_names: [],
        party_size: 1,
        start_at: startIn(3),
        end_at: startIn(3, 19),
        answered_at: iso(Date.now() - HOUR),
        lesson_id: LESSON_ID,
      }),
    ],
  };
}

export const coachRequestsFixture = () => parseCoachRequests(coachRequestsRaw());

/** `coach_answer_request`: the row as it stands now, with the court once a yes held one. */
export function coachAnswerRaw(over: Record<string, unknown> = {}) {
  return {
    ...coachRequestRaw({
      status: 'accepted',
      answered_at: iso(Date.now()),
      lesson_id: PRIVATE_LESSON_ID,
    }),
    duplicate: false,
    court_name_en: 'Court One',
    court_name_ar: 'الملعب الأول',
    ...over,
  };
}
