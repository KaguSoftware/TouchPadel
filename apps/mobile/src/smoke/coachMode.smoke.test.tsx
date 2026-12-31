/**
 * Coach mode (docs/design/coaching/guest.md §4.13, §4.17): every coach-mode
 * screen in EN and AR, rendered for a signed-in account that coaches. See
 * `src/smoke/auth.smoke.test.tsx` for what a case asserts and
 * `src/test/smokeCase.tsx` for how.
 *
 * A coach case passes `coach: <coach_me>`: renderRoute signs the test session
 * in, mounts CoachStatusProvider and seeds `coach_me`, so RequireCoach lets the
 * screen through on the first render. The reads each screen makes are seeded
 * from `src/test/coachFixtures.ts` under the exact keys the screen uses.
 *
 * Then the states the cases cannot show: the accept sheet (R61), paused (R16),
 * a branch switched off (R45), a retired coach (C-25), and a staff member who
 * coaches (C-27), on coach mode and on the staff hub's row; and the one
 * "Coach mode" row on Profile (guest.md §4.8.1).
 */
import { describe, expect, it } from '@jest/globals';
import { fireEvent, within } from '@testing-library/react-native';
import { formatIQD, isolate, isolateLtr, makeT, type Locale } from '@touch/i18n';
import { runSmokeCases } from '../test/smokeCase';
import { renderRoute } from '../test/smoke';
import { routerState } from '../test/routerState';
import { TEST_VENUE_ID, branchFixture, profileFixture } from '../test/fixtures';
import { availabilityKeys } from '../features/availability/hooks';
import { profileKeys } from '../features/profile/hooks';
import { isCoachPlaying, setCoachPlaying } from '../features/coach/coachApp';
import { coachKeys } from '../features/coach/keys';
import { parseCoachStatements } from '../features/coach/logic';
import {
  COACH_VENUE_ID,
  LESSON_ID,
  STATEMENT_ID,
  STATEMENT_MONTH,
  coachHoursFixture,
  coachLessonFixture,
  coachMeFixture,
  coachMeRetiredFixture,
  coachRequestsFixture,
  coachScheduleFixture,
  coachScheduleKey,
  coachSlotsFixture,
  coachSlotsKey,
  coachStatementsFixture,
  coachStatementsRaw,
  coachStudentsFixture,
  ENROLMENT_ID,
  ENROLMENT_2_ID,
} from '../test/coachFixtures';
import CoachModeLayout from '../../app/(coach-mode)/_layout';
import CoachMode from '../../app/(coach-mode)/coach-mode';
import CoachModeProfile from '../../app/(coach-mode)/coach-mode-profile';
import CoachModeRequests from '../../app/(coach-mode)/coach-mode-requests';
import CoachModeStudents from '../../app/(coach-mode)/coach-mode-students';
import CoachModeHours from '../../app/(coach-mode)/coach-mode-hours';
import CoachModeLesson from '../../app/(coach-mode)/coach-mode-lesson';
import CoachModeNew from '../../app/(coach-mode)/coach-mode-new';
import CoachModeBook from '../../app/(coach-mode)/coach-mode-book';
import CoachModeStatements from '../../app/(coach-mode)/coach-mode-statements';
import StaffToday from '../../app/staff';
import ProfileScreen from '../../app/profile';

const scheduleSeed = (): [readonly unknown[], unknown] => [
  coachScheduleKey(),
  coachScheduleFixture(),
];
const statementSeeds = (): [readonly unknown[], unknown][] => [
  [coachKeys.statements('summary'), coachStatementsFixture(false)],
  [coachKeys.statements(STATEMENT_MONTH), coachStatementsFixture(true)],
];

runSmokeCases('coach mode', [
  // The group's own stack: a todo in the table (it needs a live router).
  {
    route: 'coach-mode-stack',
    Component: CoachModeLayout,
    labelKey: 'coaching.coach.home.title',
  },
  {
    route: 'coach-mode',
    Component: CoachMode,
    // The schedule is a list: its heading is the text on screen.
    nearbyKey: 'coaching.coach.home.schedule',
    options: { coach: coachMeFixture(), queryData: [scheduleSeed()] },
  },
  {
    route: 'coach-mode-profile',
    Component: CoachModeProfile,
    labelKey: 'coaching.coach.profile.save',
    options: { coach: coachMeFixture() },
  },
  {
    route: 'coach-mode-requests',
    Component: CoachModeRequests,
    nearbyKey: 'coaching.coach.requests.waiting',
    options: {
      coach: coachMeFixture(),
      queryData: [[coachKeys.requests, coachRequestsFixture()]],
    },
  },
  {
    route: 'coach-mode-students',
    Component: CoachModeStudents,
    labelKey: 'coaching.coach.students.add',
    options: {
      coach: coachMeFixture(),
      queryData: [[coachKeys.students, coachStudentsFixture()]],
    },
  },
  {
    route: 'coach-mode-hours',
    Component: CoachModeHours,
    labelKey: 'coaching.coach.hours.save',
    options: { coach: coachMeFixture(), queryData: [[coachKeys.hours, coachHoursFixture()]] },
  },
  {
    route: 'coach-mode-lesson',
    Component: CoachModeLesson,
    nearbyKey: 'coaching.coach.roster.title',
    options: {
      coach: coachMeFixture(),
      params: { id: LESSON_ID },
      queryData: [[coachKeys.lesson(LESSON_ID), coachLessonFixture()]],
    },
  },
  {
    route: 'coach-mode-new',
    Component: CoachModeNew,
    labelKey: 'coaching.coach.new.createSession',
    options: { coach: coachMeFixture() },
  },
  {
    route: 'coach-mode-book',
    Component: CoachModeBook,
    labelKey: 'coaching.coach.book.book',
    options: { coach: coachMeFixture(), queryData: [[coachSlotsKey(), coachSlotsFixture()]] },
  },
  {
    route: 'coach-mode-statements',
    Component: CoachModeStatements,
    nearbyKey: 'coaching.coach.statements.title',
    options: { coach: coachMeFixture(), queryData: statementSeeds() },
  },
]);

const LOCALES: Locale[] = ['en', 'ar'];

describe.each(LOCALES)('coach mode’s states in %s', (locale) => {
  const t = makeT(locale);

  it('opens on the accept sheet while the profile is not public (R61, C-22)', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      coach: coachMeFixture({ public_accepted: false }),
      queryData: [scheduleSeed()],
    });
    try {
      expect(screen.getByTestId('coach-mode.accept-sheet')).toBeTruthy();
      expect(
        within(screen.getByTestId('coach-mode.accept')).getByText(
          t('coaching.coach.accept.accept'),
        ),
      ).toBeTruthy();
      expect(screen.getByText(t('coaching.coach.accept.body'))).toBeTruthy();
      expect(screen.getByTestId('coach-mode.banner.not-public')).toBeTruthy();
      expect(screen.getByTestId('coach-mode.accept-later')).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('shows no sheet and no banner once the profile is public', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      coach: coachMeFixture(),
      queryData: [scheduleSeed()],
    });
    try {
      expect(screen.queryByTestId('coach-mode.accept-sheet')).toBeNull();
      expect(screen.queryByTestId('coach-mode.banner.not-public')).toBeNull();
      expect(screen.getByTestId('coach-mode.book')).toBeTruthy();
      expect(screen.getByTestId('coach-mode.new')).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('tells a paused coach, and hides booking and new sessions (R16)', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      coach: coachMeFixture({ status: 'paused' }),
      queryData: [scheduleSeed()],
    });
    try {
      expect(
        within(screen.getByTestId('coach-mode.banner.paused')).getByText(
          t('coaching.coach.banner.paused'),
        ),
      ).toBeTruthy();
      expect(screen.queryByTestId('coach-mode.book')).toBeNull();
      expect(screen.queryByTestId('coach-mode.new')).toBeNull();
      expect(screen.getByTestId('coach-mode.hours')).toBeTruthy();
      expect(screen.getByTestId('coach-mode.statements')).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('says lessons are switched off at a branch rather than hiding coach mode (R45)', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      coach: coachMeFixture({}, { coaching_enabled: false }),
      queryData: [scheduleSeed()],
    });
    try {
      const branch = locale === 'ar' ? 'تتش بادل' : 'Touch Padel';
      expect(
        within(screen.getByTestId(`coach-mode.banner.off.${COACH_VENUE_ID}`)).getByText(
          t('coaching.coach.banner.off', { branch: isolate(branch) }),
        ),
      ).toBeTruthy();
      expect(screen.getByTestId('coach-mode.schedule')).toBeTruthy();
      expect(screen.queryByTestId('coach-mode.book')).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('lists the schedule by night with each lesson as a row', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      coach: coachMeFixture(),
      queryData: [scheduleSeed()],
    });
    try {
      expect(screen.getByTestId(`coach-mode.lesson.${LESSON_ID}`)).toBeTruthy();
      expect(screen.getByText(t('coaching.coach.home.tomorrow'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('keeps a retired coach out of coach mode and on the statements (C-25)', () => {
    const home = renderRoute(CoachMode, {
      locale,
      coach: coachMeRetiredFixture(),
      queryData: [scheduleSeed()],
    });
    try {
      expect(home.queryByTestId('coach-mode.schedule')).toBeNull();
    } finally {
      home.unmount();
    }
    const statements = renderRoute(CoachModeStatements, {
      locale,
      coach: coachMeRetiredFixture(),
      queryData: statementSeeds(),
    });
    try {
      expect(statements.getByTestId('coach-mode-statements.month')).toBeTruthy();
      expect(
        statements.getByTestId(`coach-mode-statements.statement.${STATEMENT_ID}`),
      ).toBeTruthy();
      // No estimate for a retired coach.
      expect(statements.queryByText(t('coaching.coach.statements.thisMonth'))).toBeNull();
    } finally {
      statements.unmount();
    }
  });

  it('shows an active coach this month’s estimate beside the statements', () => {
    const screen = renderRoute(CoachModeStatements, {
      locale,
      coach: coachMeFixture(),
      queryData: statementSeeds(),
    });
    try {
      expect(screen.getByText(t('coaching.coach.statements.thisMonth'))).toBeTruthy();
      expect(
        screen.getByTestId(`coach-mode-statements.month.${STATEMENT_MONTH.slice(0, 7)}`),
      ).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('shows a statement with no rate without a percentage, and each line with its own (MB-02)', () => {
    const raw = coachStatementsRaw(true);
    const st = raw.statements[0]!;
    const line = st.lines![0]!;
    const noRate = parseCoachStatements({
      ...raw,
      statements: [
        {
          ...st,
          share_bp: null,
          lines: [line, { ...line, lesson_id: 'l2', share_bp: null, is_adjustment: true }],
        },
      ],
    });
    const screen = renderRoute(CoachModeStatements, {
      locale,
      coach: coachMeFixture(),
      queryData: [
        [coachKeys.statements('summary'), coachStatementsFixture(false)],
        [coachKeys.statements(STATEMENT_MONTH), noRate],
      ],
    });
    const money = (n: number) => isolateLtr(formatIQD(n, locale));
    try {
      // The month: no rate sent, so the share without a percentage, never a made-up 60%.
      expect(
        screen.getByText(t('coaching.coach.statements.estimateShare', { amount: money(180000) })),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          t('coaching.coach.statements.coachShare', {
            pct: isolateLtr('60%'),
            amount: money(180000),
          }),
        ),
      ).toBeNull();
      // The line that carries a rate shows its own; the adjustment shows none.
      expect(
        within(screen.getByTestId(`coach-mode-statements.line.${LESSON_ID}`)).getByText(
          t('coaching.coach.statements.lineMoneyPct', {
            collected: money(30000),
            court: money(5000),
            pct: isolateLtr('60%'),
            coach: money(15000),
          }),
        ),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId('coach-mode-statements.line.l2')).getByText(
          t('coaching.coach.statements.lineMoney', {
            collected: money(30000),
            court: money(5000),
            coach: money(15000),
          }),
        ),
      ).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('shows the roster with phones, a call button and the attendance marks (C-16, CD-11)', () => {
    const screen = renderRoute(CoachModeLesson, {
      locale,
      coach: coachMeFixture(),
      params: { id: LESSON_ID },
      queryData: [[coachKeys.lesson(LESSON_ID), coachLessonFixture()]],
    });
    try {
      expect(screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}`)).toBeTruthy();
      expect(screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}.call`)).toBeTruthy();
      // The other students the coach booked, each callable (0335, 0336).
      expect(
        screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}.friend.1.call`),
      ).toBeTruthy();
      expect(screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}.friend.2`)).toBeTruthy();
      expect(
        screen.queryByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}.friend.2.call`),
      ).toBeNull();
      expect(screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_ID}.mark`)).toBeTruthy();
      expect(screen.getByTestId(`coach-mode-lesson.student.${ENROLMENT_2_ID}.mark`)).toBeTruthy();
      expect(screen.getByText(t('coaching.coach.roster.phoneNote'))).toBeTruthy();
      expect(screen.getByTestId('coach-mode-lesson.add')).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('opens coach mode for a staff member who coaches (C-27)', () => {
    const screen = renderRoute(CoachMode, {
      locale,
      staff: { role: 'barista' },
      coach: coachMeFixture(),
      queryData: [scheduleSeed()],
    });
    try {
      expect(screen.getByTestId('coach-mode.schedule')).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('gives the staff hub a Coach mode row for staff who coach, and none for staff who do not', () => {
    const coaching = renderRoute(StaffToday, {
      locale,
      staff: { role: 'head_chef' },
      coach: coachMeFixture(),
    });
    try {
      expect(
        within(coaching.getByTestId('staff.coach-mode')).getByText(t('staff.shell.coachMode')),
      ).toBeTruthy();
    } finally {
      coaching.unmount();
    }
    const retired = renderRoute(StaffToday, {
      locale,
      staff: { role: 'head_chef' },
      coach: coachMeRetiredFixture(),
    });
    try {
      expect(
        within(retired.getByTestId('staff.coach-mode')).getByText(t('staff.shell.coachStatements')),
      ).toBeTruthy();
    } finally {
      retired.unmount();
    }
    const plain = renderRoute(StaffToday, { locale, staff: { role: 'head_chef' } });
    try {
      expect(plain.queryByTestId('staff.coach-mode')).toBeNull();
    } finally {
      plain.unmount();
    }
  });

  it('gives Profile one Coach mode row for a coach, the statements for a retired one, none for a guest', () => {
    // Coaching switched off everywhere: the row is there all the same (R45).
    const seeds: [readonly unknown[], unknown][] = [
      [profileKeys.own, profileFixture()],
      [availabilityKeys.branches, [branchFixture({ coaching_enabled: false })]],
      [availabilityKeys.settings(TEST_VENUE_ID), null],
    ];
    setCoachPlaying(true);
    const coach = renderRoute(ProfileScreen, { locale, coach: coachMeFixture(), queryData: seeds });
    try {
      const row = coach.getByTestId('profile.coach-mode');
      expect(within(row).getByText(t('profile.coachMode'))).toBeTruthy();
      expect(coach.getAllByTestId('profile.coach-mode')).toHaveLength(1);
      fireEvent.press(row);
      // Back to the coach's own tabs, not a page over the player's.
      expect(isCoachPlaying()).toBe(false);
      expect(routerState.calls).toContainEqual({ method: 'replace', arg: '/(tabs)' });
    } finally {
      setCoachPlaying(false);
      coach.unmount();
    }
    const retired = renderRoute(ProfileScreen, {
      locale,
      coach: coachMeRetiredFixture(),
      queryData: seeds,
    });
    try {
      const row = retired.getByTestId('profile.coach-mode');
      expect(within(row).getByText(t('profile.coachStatements'))).toBeTruthy();
      fireEvent.press(row);
      expect(routerState.calls).toContainEqual({ method: 'push', arg: '/coach-mode-statements' });
    } finally {
      retired.unmount();
    }
    const guest = renderRoute(ProfileScreen, {
      locale,
      session: 'in',
      coach: { coach: null, serverNow: null },
      queryData: seeds,
    });
    try {
      expect(guest.queryByTestId('profile.coach-mode')).toBeNull();
    } finally {
      guest.unmount();
    }
  });
});
