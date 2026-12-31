/**
 * The coach's app (Kemal, 2026-12-31; src/features/coach/coachApp.ts): the tab
 * bar an account that coaches gets in place of the player's, on both platforms,
 * and each of its tabs in EN and AR. The pages coach mode shares with it are
 * cased in coachMode.smoke.test.tsx.
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { fireEvent, within } from '@testing-library/react-native';
import { formatIQD, isolate, makeT, type Locale } from '@touch/i18n';
import { runSmokeCases } from '../test/smokeCase';
import { renderRoute } from '../test/smoke';
import { routerState } from '../test/routerState';
import { TEST_VENUE_ID, branchFixture } from '../test/fixtures';
import { availabilityKeys } from '../features/availability/hooks';
import { coachKeys } from '../features/coach/keys';
import { isCoachPlaying, setCoachPlaying } from '../features/coach/coachApp';
import { coachingKeys } from '../features/coaching/keys';
import { parseCoachingPublic } from '../features/coaching/logic';
import {
  COACH_ID,
  TYPE_GROUP_ID,
  TYPE_PRIVATE_ID,
  coachingPublicFixture,
} from '../test/coachingFixtures';
import {
  coachHoursFixture,
  coachMeFixture,
  coachMeRetiredFixture,
  coachScheduleFixture,
  coachScheduleKey,
  coachStudentsFixture,
} from '../test/coachFixtures';
import TabsLayout from '../../app/(tabs)/_layout';
import CoachTabsLayoutAndroid from '../navigation/CoachTabsLayout.android';
import IndexTab from '../../app/(tabs)/index';
import CoachesTab from '../../app/(tabs)/coaches';
import CoachStudentsTab from '../../app/(tabs)/coach-students';
import CoachTimesTab from '../../app/(tabs)/coach-times';
import CoachAccountTab from '../../app/(tabs)/coach-account';

afterEach(() => setCoachPlaying(false));

const OTHER_ID = '5c0ac000-0000-4000-8000-0000000000d2';

/** The reader's own card, and one other coach with a price of their own. */
const publicRaw = () => {
  const raw = coachingPublicFixture();
  const own = raw.coaches[0]!;
  return {
    ...raw,
    coaches: [
      own,
      {
        ...own,
        id: OTHER_ID,
        display_name_en: 'Zain Other',
        display_name_ar: 'زين الآخر',
        offers: [
          { lesson_type_id: TYPE_GROUP_ID, venue_id: TEST_VENUE_ID, price_iqd: 12000 },
          { lesson_type_id: TYPE_PRIVATE_ID, venue_id: TEST_VENUE_ID, price_iqd: 45000 },
        ],
      },
    ],
  };
};
const venueSeeds = (): [readonly unknown[], unknown][] => [
  [availabilityKeys.branches, [branchFixture({ coaching_enabled: true })]],
];
const publicSeeds = (raw: unknown = publicRaw()): [readonly unknown[], unknown][] => [
  ...venueSeeds(),
  [availabilityKeys.settings(TEST_VENUE_ID), { coaching_enabled: true }],
  [coachingKeys.public(TEST_VENUE_ID), parseCoachingPublic(raw)],
];

runSmokeCases('the coach’s tabs', [
  {
    route: 'coach-students',
    Component: CoachStudentsTab,
    labelKey: 'coaching.coach.students.title',
    options: {
      coach: coachMeFixture(),
      queryData: [[coachKeys.students, coachStudentsFixture()]],
    },
  },
  {
    route: 'coach-times',
    Component: CoachTimesTab,
    labelKey: 'coaching.coach.tabs.timesTitle',
    options: { coach: coachMeFixture(), queryData: [[coachKeys.hours, coachHoursFixture()]] },
  },
  {
    route: 'coach-account',
    Component: CoachAccountTab,
    labelKey: 'coaching.coach.account.play',
    options: { coach: coachMeFixture() },
  },
]);

const LOCALES: Locale[] = ['en', 'ar'];

describe.each(LOCALES)('the coach’s app in %s', (locale) => {
  const t = makeT(locale);
  const LABELS = [
    t('coaching.coach.tabs.schedule'),
    t('coaching.coach.tabs.students'),
    t('coaching.coach.tabs.times'),
    t('tabs.coaches'),
    t('coaching.coach.tabs.account'),
  ];

  it('gives a coach the coach’s bar, and the player’s after Switch to playing', () => {
    const coach = renderRoute(TabsLayout, { locale, coach: coachMeFixture() });
    try {
      for (const label of LABELS) expect(coach.getByText(label)).toBeTruthy();
      expect(coach.queryByText(t('tabs.ranks'))).toBeNull();
    } finally {
      coach.unmount();
    }
    setCoachPlaying(true);
    const player = renderRoute(TabsLayout, { locale, coach: coachMeFixture() });
    try {
      expect(player.getByText(t('tabs.book'))).toBeTruthy();
      expect(player.queryByText(t('coaching.coach.tabs.schedule'))).toBeNull();
    } finally {
      player.unmount();
    }
  });

  it('leaves a retired coach the player’s bar (C-25)', () => {
    const screen = renderRoute(TabsLayout, { locale, coach: coachMeRetiredFixture() });
    try {
      expect(screen.getByText(t('tabs.book'))).toBeTruthy();
      expect(screen.queryByText(t('coaching.coach.tabs.times'))).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('draws the same five tabs on Android', () => {
    const screen = renderRoute(CoachTabsLayoutAndroid, { locale, coach: coachMeFixture() });
    try {
      const ids = ['coach-schedule', 'coach-students', 'coach-times', 'coaches', 'coach-account'];
      ids.forEach((id, i) => {
        expect(within(screen.getByTestId(`tabs.${id}`)).getByText(LABELS[i]!)).toBeTruthy();
      });
    } finally {
      screen.unmount();
    }
  });

  it('opens on the schedule, without rows for what has its own tab', () => {
    const screen = renderRoute(IndexTab, {
      locale,
      coach: coachMeFixture(),
      queryData: [[coachScheduleKey(), coachScheduleFixture()]],
    });
    try {
      expect(screen.getByTestId('coach-schedule.title')).toBeTruthy();
      expect(screen.getByTestId('coach-mode.schedule')).toBeTruthy();
      expect(screen.queryByTestId('book.view-availability')).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('shows every coach’s own prices, and asks another coach for a lesson', () => {
    const screen = renderRoute(CoachesTab, {
      locale,
      coach: coachMeFixture({ id: COACH_ID }),
      queryData: publicSeeds(),
    });
    try {
      const price = (coach: string, type: string) =>
        within(screen.getByTestId(`coaches.price.${coach}.${type}`));
      expect(price(OTHER_ID, TYPE_PRIVATE_ID).getByText(isolate(formatIQD(45000, locale)))).toBeTruthy();
      expect(price(OTHER_ID, TYPE_GROUP_ID).getByText(isolate(formatIQD(12000, locale)))).toBeTruthy();
      expect(price(COACH_ID, TYPE_PRIVATE_ID).getByText(isolate(formatIQD(30000, locale)))).toBeTruthy();
      // Their own card is marked, last, and cannot be asked (R56).
      expect(screen.getByText(t('coaching.coach.others.you'))).toBeTruthy();
      expect(screen.queryByTestId(`coaches.request.${COACH_ID}`)).toBeNull();
      const cards = screen.getAllByTestId(/^coaches\.coach\./).map((n) => n.props.testID as string);
      expect([...new Set(cards)]).toEqual([`coaches.coach.${OTHER_ID}`, `coaches.coach.${COACH_ID}`]);

      const ask = screen.getByTestId(`coaches.request.${OTHER_ID}`);
      expect(within(ask).getByText(t('coaching.coach.others.request'))).toBeTruthy();
      fireEvent.press(ask);
      expect(routerState.calls).toContainEqual({
        method: 'push',
        arg: { pathname: '/coach/[id]', params: { id: OTHER_ID, venueId: TEST_VENUE_ID } },
      });
      fireEvent.press(screen.getByTestId('coaches.my-lessons'));
      expect(routerState.calls).toContainEqual({ method: 'push', arg: '/my-lessons' });
    } finally {
      screen.unmount();
    }
  });

  it('says so when no coach is listed', () => {
    const screen = renderRoute(CoachesTab, {
      locale,
      coach: coachMeFixture(),
      queryData: publicSeeds({ ...publicRaw(), coaches: [] }),
    });
    try {
      expect(screen.getByText(t('coaching.coach.others.emptyTitle'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('switches to playing from Account, which opens the profile and the statements', () => {
    const screen = renderRoute(CoachAccountTab, { locale, coach: coachMeFixture() });
    try {
      fireEvent.press(screen.getByTestId('coach-account.profile'));
      fireEvent.press(screen.getByTestId('coach-account.statements'));
      expect(routerState.calls).toEqual([
        { method: 'push', arg: '/coach-mode-profile' },
        { method: 'push', arg: '/coach-mode-statements' },
      ]);
      expect(screen.getByTestId('coach-account.sign-out')).toBeTruthy();
      fireEvent.press(screen.getByTestId('coach-account.play'));
      expect(isCoachPlaying()).toBe(true);
    } finally {
      screen.unmount();
    }
  });
});
