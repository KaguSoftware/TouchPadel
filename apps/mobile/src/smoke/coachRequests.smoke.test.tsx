/**
 * What the coach does on the three screens of 0460, 0461 and 0463 (their first
 * render is cased by coachMode.smoke.test.tsx): answering a request, keeping
 * the student list, filling in the profile, and what coach home says about each.
 *
 * The write under every case is `app.<rpc>` on the global supabase mock, stubbed
 * per case; `calls` is what reached it. The confirm dialogs are the platform's
 * own (`Alert.alert`), so a case presses their buttons by name.
 */
import { Alert } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { countPhrase, isolate, makeT, type Locale } from '@touch/i18n';
import { supabase } from '../lib/supabase';
import { renderRoute } from '../test/smoke';
import { routerState } from '../test/routerState';
import { coachKeys } from '../features/coach/keys';
import { parseCoachRequests } from '../features/coach/requests';
import { requestWhen } from '../features/coaching/requests';
import {
  COACH_VENUE_ID,
  GROUP_TYPE_ID,
  HAND_ID,
  LESSON_ID,
  PRIVATE_LESSON_ID,
  PRIVATE_TYPE_ID,
  REQUEST_ID,
  REQUEST_2_ID,
  SPARE_TYPE_ID,
  coachAnswerRaw,
  coachMeFixture,
  coachMeRaw,
  coachRequestRaw,
  coachRequestsFixture,
  coachRequestsRaw,
  coachScheduleFixture,
  coachScheduleKey,
  coachStudentsFixture,
  coachStudentsRaw,
} from '../test/coachFixtures';
import CoachMode from '../../app/(coach-mode)/coach-mode';
import CoachModeBook from '../../app/(coach-mode)/coach-mode-book';
import CoachModeProfile from '../../app/(coach-mode)/coach-mode-profile';
import CoachModeRequests from '../../app/(coach-mode)/coach-mode-requests';
import CoachModeStudents from '../../app/(coach-mode)/coach-mode-students';

// The saved-student wheel is a native sheet; the stub keeps the props it was handed.
type Wheel = {
  testID: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  onConfirm: () => void;
};
const mockWheels: Record<string, Wheel> = {};
jest.mock('../components/WheelSheet', () => ({
  WheelSheet: (props: Wheel) => {
    mockWheels[props.testID] = props;
    return null;
  },
}));

type Button = { text?: string; onPress?: () => void };
let alerts: { title: string; body?: string; buttons: Button[] }[] = [];
let calls: { name: string; args: Record<string, unknown> }[] = [];

/** Every coach read answers its fixture; `answers` gives a write its answer or its refusal. */
function serve(answers: Record<string, { data?: unknown; error?: unknown }> = {}) {
  const reads: Record<string, unknown> = {
    coach_me: coachMeRaw(),
    coach_requests: coachRequestsRaw(),
    my_coach_students: coachStudentsRaw(),
  };
  Object.assign(supabase, {
    schema: () => ({
      rpc: (name: string, args: Record<string, unknown> = {}) => {
        calls.push({ name, args });
        const a = answers[name];
        return Promise.resolve(
          a?.error ? { data: null, error: a.error } : { data: a?.data ?? reads[name] ?? {}, error: null },
        );
      },
    }),
  });
}
const sent = (name: string) => calls.filter((c) => c.name === name);
const refusal = (message: string, details = '') => ({
  error: { code: 'P0001', message, details },
});
const last = () => alerts[alerts.length - 1]!;
const pressAlert = (label: string) =>
  act(async () => {
    last().buttons.find((b) => b.text === label)!.onPress!();
  });

beforeEach(() => {
  alerts = [];
  calls = [];
  jest.spyOn(Alert, 'alert').mockImplementation((title, body, buttons) => {
    alerts.push({ title: title ?? '', body: body ?? undefined, buttons: (buttons ?? []) as Button[] });
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  delete (supabase as { schema?: unknown }).schema;
});

const LOCALES: Locale[] = ['en', 'ar'];

describe.each(LOCALES)('lesson requests, the coach side, in %s', (locale) => {
  const t = makeT(locale);
  const requests = () =>
    renderRoute(CoachModeRequests, {
      locale,
      coach: coachMeFixture(),
      queryData: [[coachKeys.requests, coachRequestsFixture()]],
    });
  const when = () => requestWhen(coachRequestsFixture().pending[0]!, locale);

  it('shows who asks, when, for what and how many', () => {
    const screen = requests();
    try {
      const card = within(screen.getByTestId(`coach-mode-requests.request.${REQUEST_ID}`));
      expect(card.getByText(isolate('Hassan'))).toBeTruthy();
      expect(card.getByText(when())).toBeTruthy();
      expect(
        card.getByText(new RegExp(countPhrase('coaching.coach.count.people', 2, locale))),
      ).toBeTruthy();
      expect(
        card.getByText(t('coaching.coach.requests.with', { names: isolate('Ali') })),
      ).toBeTruthy();
      fireEvent.press(screen.getByTestId(`coach-mode-requests.lesson.${REQUEST_2_ID}`));
      expect(routerState.calls).toEqual([
        { method: 'push', arg: { pathname: '/coach-mode-lesson', params: { id: LESSON_ID } } },
      ]);
    } finally {
      screen.unmount();
    }
  });

  it.each([true, false])('sends nothing before the second question (yes: %s)', async (yes) => {
    serve({
      coach_answer_request: {
        data: coachAnswerRaw(yes ? {} : { status: 'declined', lesson_id: null }),
      },
    });
    const screen = requests();
    try {
      fireEvent.press(
        screen.getByTestId(`coach-mode-requests.${yes ? 'yes' : 'no'}.${REQUEST_ID}`),
      );
      expect(alerts).toHaveLength(1);
      expect(last().title).toBe(
        t(yes ? 'coaching.coach.requests.yesTitle' : 'coaching.coach.requests.noTitle'),
      );
      // The date and the time, again.
      expect(last().body).toContain(when());
      expect(sent('coach_answer_request')).toEqual([]);

      await pressAlert(t('coaching.coach.requests.back'));
      expect(sent('coach_answer_request')).toEqual([]);

      fireEvent.press(
        screen.getByTestId(`coach-mode-requests.${yes ? 'yes' : 'no'}.${REQUEST_ID}`),
      );
      await pressAlert(
        t(yes ? 'coaching.coach.requests.yesConfirm' : 'coaching.coach.requests.noConfirm'),
      );
      await waitFor(() => expect(screen.getByTestId('coach-mode-requests.outcome')).toBeTruthy());
      expect(sent('coach_answer_request')).toEqual([
        { name: 'coach_answer_request', args: { p_id: REQUEST_ID, p_yes: yes } },
      ]);
    } finally {
      screen.unmount();
    }
  });

  it('sends once for a double tap on the confirm', async () => {
    serve({ coach_answer_request: { data: coachAnswerRaw() } });
    const screen = requests();
    try {
      fireEvent.press(screen.getByTestId(`coach-mode-requests.yes.${REQUEST_ID}`));
      const confirm = last().buttons.find(
        (b) => b.text === t('coaching.coach.requests.yesConfirm'),
      )!;
      await act(async () => {
        confirm.onPress!();
        confirm.onPress!();
      });
      await waitFor(() => expect(screen.getByTestId('coach-mode-requests.outcome')).toBeTruthy());
      expect(sent('coach_answer_request')).toHaveLength(1);
    } finally {
      screen.unmount();
    }
  });

  const court = locale === 'ar' ? 'الملعب الأول' : 'Court One';
  it.each([
    [{}, 'acceptedCourt'],
    [{ duplicate: true, court_name_en: undefined, court_name_ar: undefined }, 'accepted'],
    [{ status: 'declined', duplicate: true }, 'declined'],
    [{ status: 'taken' }, 'taken'],
    [{ status: 'no_court' }, 'noCourt'],
    [{ status: 'expired' }, 'expired'],
    [{ status: 'withdrawn' }, 'withdrawn'],
  ] as const)('says what the server says happened: %j', async (over, key) => {
    serve({ coach_answer_request: { data: coachAnswerRaw(over) } });
    const screen = requests();
    try {
      fireEvent.press(screen.getByTestId(`coach-mode-requests.yes.${REQUEST_ID}`));
      await pressAlert(t('coaching.coach.requests.yesConfirm'));
      const card = within(await screen.findByTestId('coach-mode-requests.outcome'));
      expect(
        card.getByText(
          t(`coaching.coach.requests.outcome.${key}`, { when: when(), court: isolate(court) }),
        ),
      ).toBeTruthy();
      // Answered: off the waiting list at once.
      expect(screen.queryByTestId(`coach-mode-requests.request.${REQUEST_ID}`)).toBeNull();
      const open = card.queryByTestId('coach-mode-requests.open-lesson');
      if (key === 'accepted' || key === 'acceptedCourt') {
        fireEvent.press(open!);
        expect(routerState.calls).toEqual([
          {
            method: 'push',
            arg: { pathname: '/coach-mode-lesson', params: { id: PRIVATE_LESSON_ID } },
          },
        ]);
      } else expect(open).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('leaves a refused request waiting, says why, and can be asked again', async () => {
    serve({ coach_answer_request: refusal('COACH_BUSY') });
    const screen = requests();
    try {
      fireEvent.press(screen.getByTestId(`coach-mode-requests.yes.${REQUEST_ID}`));
      await pressAlert(t('coaching.coach.requests.yesConfirm'));
      await waitFor(() => expect(last().body).toBe(t('coaching.coach.errors.busy')));
      expect(screen.getByTestId(`coach-mode-requests.request.${REQUEST_ID}`)).toBeTruthy();
      expect(screen.queryByTestId('coach-mode-requests.outcome')).toBeNull();
      fireEvent.press(screen.getByTestId(`coach-mode-requests.no.${REQUEST_ID}`));
      expect(last().title).toBe(t('coaching.coach.requests.noTitle'));
    } finally {
      screen.unmount();
    }
  });

  it('offers no answer once the time to answer has passed', () => {
    const screen = renderRoute(CoachModeRequests, {
      locale,
      coach: coachMeFixture(),
      queryData: [
        [
          coachKeys.requests,
          parseCoachRequests({
            pending: [coachRequestRaw({ expires_at: new Date(Date.now() - 60_000).toISOString() })],
            answered: [],
          }),
        ],
      ],
    });
    try {
      expect(screen.queryByTestId(`coach-mode-requests.yes.${REQUEST_ID}`)).toBeNull();
      expect(screen.getByText(t('coaching.coach.requests.status.expired'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });
});

describe.each(LOCALES)('coach home in %s', (locale) => {
  const t = makeT(locale);
  const home = (coach = coachMeFixture()) =>
    renderRoute(CoachMode, {
      locale,
      coach,
      queryData: [
        [coachScheduleKey(), coachScheduleFixture()],
        [coachKeys.requests, coachRequestsFixture()],
      ],
    });

  it('counts the requests waiting, on top and on the tile, and opens the three screens', () => {
    const screen = home();
    try {
      expect(
        within(screen.getByTestId('coach-mode.requests-waiting')).getByText(
          countPhrase('coaching.coach.count.requests', 1, locale),
        ),
      ).toBeTruthy();
      expect(screen.getByTestId('coach-mode.requests.badge')).toBeTruthy();
      expect(screen.queryByTestId('coach-mode.incomplete')).toBeNull();
      for (const key of ['requests', 'students', 'profile'])
        fireEvent.press(screen.getByTestId(`coach-mode.${key}`));
      expect(routerState.calls.map((c) => c.arg)).toEqual([
        '/coach-mode-requests',
        '/coach-mode-students',
        '/coach-mode-profile',
      ]);
    } finally {
      screen.unmount();
    }
  });

  it('names what the profile misses, and keeps the accept sheet away until it can be accepted', () => {
    const screen = home(
      coachMeFixture({
        public_accepted: false,
        missing: ['photo', 'lessons', 'consent'],
        lesson_types: [],
      }),
    );
    try {
      expect(screen.queryByTestId('coach-mode.accept-sheet')).toBeNull();
      const list = [
        t('coaching.coach.profile.gaps.photo'),
        t('coaching.coach.profile.gaps.lessons'),
      ].join(locale === 'ar' ? '، ' : ', ');
      expect(screen.getByText(t('coaching.coach.home.missingBody', { list }))).toBeTruthy();
      fireEvent.press(screen.getByTestId('coach-mode.banner.accept'));
      expect(routerState.calls).toEqual([{ method: 'push', arg: '/coach-mode-profile' }]);
    } finally {
      screen.unmount();
    }
  });
});

describe.each(LOCALES)('My students in %s', (locale) => {
  const t = makeT(locale);
  const students = () =>
    renderRoute(CoachModeStudents, {
      locale,
      coach: coachMeFixture(),
      queryData: [[coachKeys.students, coachStudentsFixture()]],
    });

  it('counts each student’s lessons, and removes only a row the coach typed', async () => {
    serve();
    const screen = students();
    try {
      expect(
        within(screen.getByTestId('coach-mode-students.row.g:guest-1')).getByText(
          t('coaching.coach.students.done', {
            lessons: countPhrase('coaching.coach.count.lessons', 3, locale),
          }),
        ),
      ).toBeTruthy();
      expect(screen.queryByTestId('coach-mode-students.remove.g:guest-1')).toBeNull();
      fireEvent.press(screen.getByTestId('coach-mode-students.remove.h:lina'));
      expect(sent('coach_student_remove')).toEqual([]);
      await pressAlert(t('coaching.coach.students.remove'));
      await waitFor(() =>
        expect(sent('coach_student_remove')).toEqual([
          { name: 'coach_student_remove', args: { p_id: HAND_ID } },
        ]),
      );
    } finally {
      screen.unmount();
    }
  });

  it('adds a name alone, once for a double tap', async () => {
    serve();
    const screen = students();
    try {
      fireEvent.press(screen.getByTestId('coach-mode-students.add'));
      fireEvent.press(screen.getByTestId('coach-mode-students.save'));
      expect(last().body).toBe(t('coaching.coach.add.nameRequired'));
      fireEvent.changeText(screen.getByTestId('coach-mode-students.name'), '  Sami ');
      const save = screen.getByTestId('coach-mode-students.save');
      await act(async () => {
        fireEvent.press(save);
        fireEvent.press(save);
      });
      // The same words whether or not a number belongs to anybody (C-21).
      await waitFor(() =>
        expect(
          screen.getByText(t('coaching.coach.students.added', { name: isolate('Sami') })),
        ).toBeTruthy(),
      );
      expect(sent('coach_student_add')).toEqual([
        { name: 'coach_student_add', args: { p_name: 'Sami', p_phone: null } },
      ]);
    } finally {
      screen.unmount();
    }
  });

  it('refuses a half-typed number before asking the server', () => {
    serve();
    const screen = students();
    try {
      fireEvent.press(screen.getByTestId('coach-mode-students.add'));
      fireEvent.changeText(screen.getByTestId('coach-mode-students.name'), 'Sami');
      fireEvent.changeText(screen.getByTestId('coach-mode-students.phone'), '77');
      fireEvent.press(screen.getByTestId('coach-mode-students.save'));
      expect(last().body).toBe(t('coaching.coach.add.phoneInvalid'));
      expect(sent('coach_student_add')).toEqual([]);
    } finally {
      screen.unmount();
    }
  });

  it('gives the booking form its students: a kept number is named, a missing one is still typed', async () => {
    serve({ coach_book_private: refusal('COACH_BUSY') });
    const screen = renderRoute(CoachModeBook, {
      locale,
      coach: coachMeFixture(),
      queryData: [[coachKeys.students, coachStudentsFixture()]],
    });
    try {
      const wheel = () => mockWheels['coach-mode-book.saved-sheet']!;
      const pick = (key: string) => {
        fireEvent.press(screen.getByTestId('coach-mode-book.saved'));
        act(() => wheel().onChange(key));
        act(() => wheel().onConfirm());
      };
      expect(wheel().options.map((o) => o.label)).toEqual(['Omar', 'Lina', 'Zaid']);

      pick('h:zaid');
      expect(screen.getByTestId('coach-mode-book.name').props.value).toBe('Zaid');
      expect(screen.queryByTestId('coach-mode-book.phone-on-file')).toBeNull();
      fireEvent.press(screen.getByTestId('coach-mode-book.book'));
      expect(sent('coach_book_private')).toEqual([]);

      pick('g:guest-1');
      expect(screen.getByTestId('coach-mode-book.phone-on-file')).toBeTruthy();
      await act(async () => {
        fireEvent.press(screen.getByTestId('coach-mode-book.book'));
      });
      await waitFor(() => expect(sent('coach_book_private')).toHaveLength(1));
      expect(sent('coach_book_private')[0]!.args).toMatchObject({
        p_student_name: 'Omar',
        p_student_phone: null,
        p_saved_student: 'book-omar',
      });
    } finally {
      screen.unmount();
    }
  });
});

describe.each(LOCALES)('the coach’s own profile in %s', (locale) => {
  const t = makeT(locale);
  const profile = (over: Record<string, unknown> = {}) =>
    renderRoute(CoachModeProfile, { locale, coach: coachMeFixture(over) });

  it('lists what is missing, and leads to the hours and the phone number', () => {
    const screen = profile({ missing: ['bio', 'hours', 'phone'] });
    try {
      const list = within(screen.getByTestId('coach-mode-profile.checklist'));
      expect(list.getByText(t('coaching.coach.profile.gaps.bio'))).toBeTruthy();
      expect(screen.queryByTestId('coach-mode-profile.gap.name')).toBeNull();
      fireEvent.press(screen.getByTestId('coach-mode-profile.hours'));
      fireEvent.press(screen.getByTestId('coach-mode-profile.phone'));
      expect(routerState.calls.map((c) => c.arg)).toEqual([
        '/coach-mode-hours',
        { pathname: '/complete-profile', params: { returnTo: 'back' } },
      ]);
    } finally {
      screen.unmount();
    }
  });

  it('saves only what changed, and never drops a lesson the venue priced', async () => {
    serve();
    const screen = profile();
    try {
      fireEvent.press(screen.getByTestId(`coach-mode-profile.type.${PRIVATE_TYPE_ID}`));
      fireEvent.press(screen.getByTestId('coach-mode-profile.save'));
      expect(sent('set_my_coach_lesson_types')).toEqual([]);

      fireEvent.changeText(screen.getByTestId('coach-mode-profile.bio-en'), 'Twelve years.');
      fireEvent.press(screen.getByTestId('coach-mode-profile.level.advanced'));
      fireEvent.press(screen.getByTestId(`coach-mode-profile.type.${GROUP_TYPE_ID}`));
      fireEvent.press(screen.getByTestId(`coach-mode-profile.type.${SPARE_TYPE_ID}`));
      await act(async () => {
        fireEvent.press(screen.getByTestId('coach-mode-profile.save'));
      });
      await waitFor(() => expect(sent('set_my_coach_lesson_types')).toHaveLength(1));
      expect(sent('coach_save_my_profile')).toEqual([
        {
          name: 'coach_save_my_profile',
          args: { p_patch: { bio_en: 'Twelve years.', levels: ['beginner', 'advanced'] } },
        },
      ]);
      expect(sent('set_my_coach_lesson_types')[0]!.args).toEqual({
        p_venue_id: COACH_VENUE_ID,
        p_ids: [PRIVATE_TYPE_ID, SPARE_TYPE_ID],
      });
    } finally {
      screen.unmount();
    }
  });

  it('asks for a name before saving', () => {
    serve();
    const screen = profile();
    try {
      fireEvent.changeText(screen.getByTestId('coach-mode-profile.name-en'), ' ');
      fireEvent.changeText(screen.getByTestId('coach-mode-profile.name-ar'), '');
      fireEvent.press(screen.getByTestId('coach-mode-profile.save'));
      expect(last().body).toBe(t('coaching.coach.profile.nameRequired'));
      expect(calls).toEqual([]);
    } finally {
      screen.unmount();
    }
  });

  it('goes public only with a name, a lesson and nothing unsaved', async () => {
    serve();
    const bare = profile({ public_accepted: false, lesson_types: [], missing: ['lessons', 'consent'] });
    try {
      fireEvent.press(bare.getByTestId('coach-mode-profile.accept'));
      expect(bare.getByText(t('coaching.coach.profile.publicNeeds'))).toBeTruthy();
      expect(calls).toEqual([]);
    } finally {
      bare.unmount();
    }
    const screen = profile({ public_accepted: false, missing: ['consent'] });
    try {
      fireEvent.changeText(screen.getByTestId('coach-mode-profile.bio-en'), 'New');
      expect(screen.getByText(t('coaching.coach.profile.publicSaveFirst'))).toBeTruthy();
      fireEvent.changeText(screen.getByTestId('coach-mode-profile.bio-en'), 'Ten years on court.');
      fireEvent.press(screen.getByTestId('coach-mode-profile.accept'));
      await waitFor(() => expect(sent('coach_accept_public')).toHaveLength(1));
    } finally {
      screen.unmount();
    }
  });
});
