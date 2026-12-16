/**
 * The four screens behind the Profile tab.
 *
 * `settings` is the awkward one: it reads push state through dynamic imports
 * and the venue's number through a query, so it has more to settle before a
 * first paint than any other form in the app. See
 * `src/smoke/auth.smoke.test.tsx` for what a case asserts and
 * `src/test/smokeCase.tsx` for how.
 */
import { describe, expect, it } from '@jest/globals';
import { within } from '@testing-library/react-native';
import { makeT, type Locale } from '@touch/i18n';
import { runSmokeCases, type SmokeCase } from '../test/smokeCase';
import { renderRoute } from '../test/smoke';
import {
  TEST_VENUE_ID,
  branchFixture,
  profileFixture,
  venueSettingsFixture,
} from '../test/fixtures';
import { profileKeys } from '../features/profile/hooks';
import { availabilityKeys } from '../features/availability/hooks';
import SettingsScreen from '../../app/settings';
import ProfileEditScreen from '../../app/profile-edit';
import ChangePasswordScreen from '../../app/change-password';
import DeleteAccountScreen from '../../app/delete-account';
import AcceptTermsScreen from '../../app/accept-terms';
import TermsReviewScreen from '../../app/terms-review';
import SignUpScreen from '../../app/sign-up';

const SIGNED_IN: [readonly unknown[], unknown][] = [
  [profileKeys.own, profileFixture()],
  [availabilityKeys.branches, [branchFixture()]],
  [availabilityKeys.settings(TEST_VENUE_ID), venueSettingsFixture()],
];

const CASES: SmokeCase[] = [
  {
    route: 'settings',
    Component: SettingsScreen,
    // A SegmentedControl track: it carries the id and no text of its own, so
    // the language assertion lands on the option the guest would tap. In
    // Arabic that option still reads "English" — `pinOrder` holds the pair in
    // place — which is exactly what `t('settings.english')` returns in both.
    nearbyKey: 'settings.arabic',
    options: { session: 'in', queryData: SIGNED_IN },
  },
  {
    route: 'profile-edit',
    Component: ProfileEditScreen,
    labelKey: 'profile.nameSection',
    options: { session: 'in', queryData: SIGNED_IN },
  },
  {
    route: 'change-password',
    Component: ChangePasswordScreen,
    labelKey: 'profile.updatePassword',
    options: { session: 'in', queryData: SIGNED_IN },
  },
  {
    route: 'delete-account',
    Component: DeleteAccountScreen,
    // MOUNTED but disabled until the confirmation word is typed — which is the
    // state worth smoking: the screen must offer the action and refuse it.
    labelKey: 'profile.deleteAccount',
    options: { session: 'in', queryData: SIGNED_IN },
  },
  {
    route: 'accept-terms',
    Component: AcceptTermsScreen,
    // Mounted but disabled until the consent checkbox is ticked — the gate must
    // offer acceptance and refuse it unticked.
    labelKey: 'consent.accept',
    options: { session: 'in', queryData: SIGNED_IN },
  },
  {
    route: 'terms-review',
    Component: TermsReviewScreen,
    // Read-only viewer opened from the consent links; Close is its one action.
    labelKey: 'common.close',
  },
];

runSmokeCases('profile screens', CASES);

// ── Deal notifications (0427): Settings' switch and sign-up's box ───────────

const LOCALES: Locale[] = ['en', 'ar'];

describe.each(LOCALES)('deal notifications in %s', (locale) => {
  const t = makeT(locale);

  it('Settings has the "Deals and offers" switch, off by default, with its line', async () => {
    const screen = renderRoute(SettingsScreen, {
      locale,
      session: 'in',
      queryData: [...SIGNED_IN, [profileKeys.offersPush, { on: false, at: null, askedAt: null }]],
    });
    try {
      const sw = await screen.findByTestId('settings.offers-push');
      expect(sw.props.value).toBe(false);
      expect(screen.getByText(t('settings.offersTitle'))).toBeTruthy();
      expect(screen.getByText(t('settings.offersBody'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });

  it('Settings shows no switch signed out, or before the answer is read', async () => {
    const out = renderRoute(SettingsScreen, { locale, session: 'out', queryData: SIGNED_IN });
    try {
      await out.findByTestId('settings.language');
      expect(out.queryByTestId('settings.offers-push')).toBeNull();
    } finally {
      out.unmount();
    }
  });

  it("sign-up's last step has the deals box, unticked", () => {
    const screen = renderRoute(SignUpScreen, { locale, session: 'in', params: { step: '2' } });
    try {
      const box = screen.getByTestId('sign-up.offers');
      expect(box.props.accessibilityState).toEqual({ checked: false });
      expect(within(box).getByText(t('auth.offersAgree'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });
});
