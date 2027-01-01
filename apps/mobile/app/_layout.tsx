import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../src/i18n/text';
import { router, Stack, ThemeProvider as NavigationThemeProvider } from 'expo-router';
import type { ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import * as SplashScreen from 'expo-splash-screen';
import { isRunningInExpoGo } from 'expo';
import { useFonts } from 'expo-font';
// SDK 56+: expo-router vendors react-navigation; app code imports it from here.
// LocaleDirContext is marked deprecated there in favour of I18nManager — which
// this app pins LTR on purpose (see RootStack), so the context stays.
import { LocaleDirContext } from 'expo-router/react-navigation';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ImmersiveInsets } from '../src/navigation/immersiveInsets';
import { onlineManager } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { queryClient, persistOptions, startFocusLifecycle } from '../src/lib/queryClient';
import { configError, startAuthRefreshLifecycle } from '../src/lib/supabase';
import { loadBootPrefs, type BootPrefs } from '../src/lib/bootPrefs';
import { addBreadcrumb, captureException } from '../src/lib/telemetry';
import { installGlobalErrorReporting, installMonitoringReporter } from '../src/lib/monitoring';
import { ReportCrashButton } from '../src/features/monitoring/ReportCrashButton';
import { LocaleProvider, useLocale } from '../src/i18n/LocaleProvider';
import { DirectionRoot } from '../src/i18n/direction';
import { lastKnownLocale } from '../src/i18n/lastLocale';
import { BRAND_FONTS } from '../src/theme/fonts';
import { lastKnownPreference } from '../src/theme/lastAppearance';
import { useNativeHeaderOptions } from '../src/navigation/headerOptions';
import { useNavigationTheme } from '../src/navigation/theme';
import { useNativeBarDirection } from '../src/navigation/headerDirection';
import { AuthProvider, useAuth } from '../src/features/auth/context';
import { StaffStatusProvider, settledStaffStatus } from '../src/features/staff/StaffStatusProvider';
import {
  hasSeenWelcome,
  markWelcomeSeen,
  settleWelcomeDecision,
} from '../src/features/auth/welcomeSeen';
import { CoachStatusProvider } from '../src/features/coach/CoachStatusProvider';
import { StaffScreenGuard } from '../src/features/staff/screenGuard/StaffScreenGuard';
import { StaffActivityPing } from '../src/features/staff/activity/StaffActivityPing';
import { useTermsGate } from '../src/features/profile/useTermsGate';
import { usePlaySurveyPrompt } from '../src/features/playProfile/usePlaySurveyPrompt';
import { useGenderGate } from '../src/features/auth/useGenderGate';
import { useAgeBandRecord } from '../src/features/auth/useAgeBandRecord';
import { BootOverlay } from '../src/features/boot/BootOverlay';
import { useAuthDeepLink } from '../src/features/auth/useAuthDeepLink';
import { usePendingPaymentResume } from '../src/features/deposit/hooks';
import { onlinePaymentsShipped } from '../src/features/deposit/enabled';
import { matchKeys } from '../src/features/matches/keys';
import { coachingKeys } from '../src/features/coaching/keys';
import { tournamentKeys } from '../src/features/tournaments/keys';
import { coachKeys } from '../src/features/coach/keys';
import { lessonPushHref } from '../src/features/coaching/pushRoutes';
import {
  forgetWrittenPushToken,
  installNotificationHandler,
  startPushRegistrationLifecycle,
} from '../src/features/profile/push';
import { ErrorState, OfflineBanner } from '../src/components/states';
import { ToastProvider } from '../src/components/overlays';
import { ThemeProvider, useTheme } from '../src/theme';
import { useIsOnScreen } from '../src/navigation/back';
import { installNavigationDedupe } from '../src/navigation/dedupeNavigation';

installNavigationDedupe();

/**
 * `/` is owned by (tabs)/index.tsx. A separate app/index.tsx used to redirect
 * there, which made `/` ambiguous and cost a mount → redirect → mount flash on
 * every cold start. Deep links into the pushed screens get the tabs beneath them.
 */
export const unstable_settings = { anchor: '(tabs)' };

// Splash stays up until boot prefs + the brand fonts are in (no flash of
// fallback type, no light→dark flash, no en→ar flash).
void SplashScreen.preventAutoHideAsync().catch(() => {});
// ...and then it CROSS-FADES into BootOverlay, which is painted in the splash's
// own #3360AB by the time this runs, with the splash's own wordmark drawn from
// the brand's vector paths at the splash's width — so the two frames are the
// same picture and the fade is a safety net, not a transition. It stays: an
// OS that lands a pixel off gets a blend rather than a cut. (iOS honours
// `fade`; Android ignores it.)
//
// Expo Go serves its OWN splash from a prebuilt binary, so `setOptions` cannot
// reach it: the call is a no-op that only logs a warning. Skipping it there
// costs nothing — the fade was never going to happen in Expo Go either way —
// and keeps the dev console clean. Dev clients and release builds are
// unaffected and still cross-fade.
if (!isRunningInExpoGo()) {
  SplashScreen.setOptions({ fade: true, duration: 180 });
}

/**
 * Reveal a screen that renders INSTEAD of AppRoot.
 *
 * `SplashScreen.hideAsync()` is only reached from AppRoot's font effect, so every
 * path that returns before AppRoot mounts — a config failure, a render crash —
 * left the splash (`backgroundColor: '#FFFFFF'`, app.config.ts) covering its own
 * error message forever. That is precisely the "hard white screen with no
 * message" the configError note in src/lib/supabase.ts exists to prevent, put
 * back by the boot gate. Guarded by src/lib/__tests__/reliability.test.ts.
 */
function useRevealSplash() {
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {});
  }, []);
}

/**
 * The two screens below render OUTSIDE AppRoot's providers. They still speak
 * the user's language (the boot hook and every switch record it in
 * lastKnownLocale) and mirror with it, through the same provider + root the
 * app uses — a throwaway LocaleProvider costs nothing.
 */
function FallbackShell({ children }: { children: React.ReactNode }) {
  // Keyed: the config screen renders before boot prefs resolve, and the
  // provider seeds its state once — the key remounts it in the language the
  // boot hook then records.
  const locale = lastKnownLocale();
  return (
    <LocaleProvider key={locale} initialLocale={locale}>
      <ThemeProvider initialAppearance={lastKnownPreference()}>
        <DirectionRoot>{children}</DirectionRoot>
      </ThemeProvider>
    </LocaleProvider>
  );
}

/**
 * expo-router renders this INSTEAD of the layout when a render throws anywhere
 * beneath it. Nothing above survives, hence the shell of its own.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useRevealSplash();
  useEffect(() => {
    captureException(error, { scope: 'render', fatal: true });
  }, [error]);
  return (
    <FallbackShell>
      <CrashScreen error={error} retry={retry} />
    </FallbackShell>
  );
}

function CrashScreen({ error, retry }: ErrorBoundaryProps) {
  const { t } = useLocale();
  const { colors } = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <ErrorState
        testID="app.crash"
        title={t('errors.crashTitle')}
        message={t('errors.crashBody')}
        retryLabel={t('common.retry')}
        onRetry={() => void retry()}
      />
      {/* F-15: the person sends the crash to the developers' Monitoring page themselves. */}
      <View style={styles.report}>
        <ReportCrashButton testID="app.crash.report" error={error} />
      </View>
      {__DEV__ ? <Text style={[styles.devDetail, { color: colors.mut }]}>{String(error?.message ?? error)}</Text> : null}
    </View>
  );
}

/** Missing build-time env: a configuration failure, rendered rather than crashed. */
function ConfigErrorScreen() {
  useRevealSplash();
  return (
    <FallbackShell>
      <ConfigErrorBody />
    </FallbackShell>
  );
}

function ConfigErrorBody() {
  const { t } = useLocale();
  const { colors } = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <ErrorState
        testID="app.config-error"
        title={t('errors.configTitle')}
        message={t('errors.configBody')}
        retryLabel=""
      />
      {__DEV__ ? <Text style={[styles.devDetail, { color: colors.mut }]}>{configError}</Text> : null}
    </View>
  );
}

function RootStack() {
  // Inside the navigator, so the emailed verification / recovery link can be
  // exchanged for a session and a dead link can route somewhere it is explained.
  useAuthDeepLink();
  // An online deposit still in flight when the app was killed (on the bank's
  // 3-D Secure page, say) reopens its payment screen on the next launch.
  usePendingPaymentResume();
  // The Terms consent (0153): records the sign-up switch once the session
  // lands. It never presents accept-terms at launch; the action that needs the
  // terms does. Here because it needs the session.
  useTermsGate();
  // The sign-up play survey (play-coaches contracts §8): once, on the first
  // calm landing on the tabs after a new account signs up, never over a
  // pending slot, match or lesson intent, never for staff. Here, beside the
  // terms gate, so no sign-up path or continuation has to know about it.
  usePlaySurveyPrompt();
  // A gender for every account (0353): records the sign-up form's answer once
  // the session lands, and sends a guest without one to complete-profile on a
  // calm landing on the tabs, once per launch. Never staff (genderGate.ts).
  useGenderGate();
  // The age band (0368): records the sign-up form's answer once the session
  // lands. It presents nothing — complete-profile, the survey's age step and
  // Edit profile are the places that ask (ageBand.ts).
  useAgeBandRecord();
  // Push registration lives HERE, under AuthProvider, because it needs the live
  // session: the server drops a notification on the floor when the profile
  // holds no token (migration 0075's trigger returns early and nothing
  // backfills), so the token has to be written the moment a session exists —
  // not when the Book tab happens to render, which is where it used to sit.
  // `hasSession` is read through a ref so the lifecycle is installed ONCE and
  // still sees the current session; re-installing it per sign-in would drop
  // Expo's token-rotation listener on every auth event.
  const { session, initializing } = useAuth();
  // First launch, signed out: the Welcome screen comes first, once per install.
  // Marked seen as it is presented, so a signed-in or returning guest never
  // sees it here (it stays reachable from the gated flows that need an account).
  const welcomeChecked = useRef(false);
  useEffect(() => {
    if (initializing || welcomeChecked.current) return;
    welcomeChecked.current = true;
    if (session || hasSeenWelcome()) {
      settleWelcomeDecision();
      return;
    }
    markWelcomeSeen();
    // Replace, not push: the tabs are not left mounted beneath it, and the boot
    // cover stays up until this has landed.
    router.replace('/welcome');
    settleWelcomeDecision();
  }, [initializing, session]);
  const sessionRef = useRef(session);
  const pushSync = useRef<((reason: string) => void) | null>(null);
  useEffect(() => {
    const stop = startPushRegistrationLifecycle({
      hasSession: () => sessionRef.current !== null,
    });
    pushSync.current = stop.sync;
    return () => {
      pushSync.current = null;
      stop();
    };
  }, []);
  // Signing in while the app is already open fires no AppState event, so the
  // lifecycle is nudged by hand. Signing OUT nulls the column server-side
  // (SEC-21), so the cached "already written" token must be forgotten or the
  // next sign-in would skip the rewrite as redundant.
  //
  // This effect also seeds sessionRef, and runs AFTER the one above: the
  // lifecycle's own start-up sync therefore sees a null ref and no-ops, and
  // this effect is what actually registers on a cold start with a restored
  // session. Deliberate — one registration, from the branch that knows the
  // session is real.
  useEffect(() => {
    sessionRef.current = session;
    if (session) pushSync.current?.('signed-in');
    else forgetWrittenPushToken();
  }, [session]);
  // The direction the NATIVE bar is told, plus the short window in which its
  // back item is left off so UIKit rebuilds the chevron under the new
  // mirroring. Both come from one module — see ./src/navigation/headerDirection.
  const { direction: barDir, rebuilding } = useNativeBarDirection();
  // Real native bars on every pushed screen. The tabs draw the native tab bar
  // instead, and (auth) is a nested stack that configures its own.
  const header = useNativeHeaderOptions(rebuilding);
  const navTheme = useNavigationTheme();
  return (
    /**
     * THE NATIVE BAR'S DIRECTION.
     *
     * react-navigation reads the bar's direction from `LocaleDirContext` and
     * hands it to react-native-screens as the header config's `direction`,
     * which sets the navigation controller's semantic direction on iOS (bar,
     * back item + chevron, push/pop edge, back-swipe edge) and the toolbar's
     * layout direction on Android. expo-router's container fills that context
     * from the native RTL flag — a boot-time constant, and one this app pins
     * LTR — so it is provided here from the app's own direction instead. It
     * updates live with the language, like everything under DirectionRoot.
     */
    <LocaleDirContext.Provider value={barDir}>
      {/**
       * THE NATIVE BAR'S INTERFACE STYLE.
       *
       * react-navigation's own theme, which expo-router's container fixes at
       * `DefaultTheme` (`dark: false`). Its `dark` flag reaches UIKit as the
       * navigation bar's `overrideUserInterfaceStyle`, and that is what decides
       * how the back item's CHEVRON and LABEL are drawn — `headerTintColor`
       * only colours them. Left at the default, dark mode drew a light bar's
       * chevron (invisible on our ground) and a black title. Provided here from
       * the app's own appearance, like the direction above it.
       */}
      <NavigationThemeProvider value={navTheme}>
        {/* The owner's assistant button is drawn inside each staff page by
            the (staff) stack's `screenLayout` (app/(staff)/_layout.tsx). */}
        <Stack screenOptions={header}>
          {/* The tabs are a root, never a page to swipe back from: on iOS the
              edge-swipe would pop them off the stack and reveal whatever sat
              beneath (a blank or stale screen). */}
          <Stack.Screen
            name="(tabs)"
            options={{ headerShown: false, gestureEnabled: false, fullScreenGestureEnabled: false }}
          />
          {/* Formerly the (auth) group. Flattened for the same reason as (gated):
          a screen pushed from the tabs was the first entry of a nested stack,
          so UIKit drew no back item and a JS stand-in had to fill in. Each
          screen carries `RequireNoSession` in place of the layout's redirect. */}
          <Stack.Screen name="welcome" options={{ headerShown: false }} />
          <Stack.Screen name="verify-email" options={{ headerShown: false }} />
          <Stack.Screen name="verify-result" options={{ headerShown: false }} />
          <Stack.Screen name="sign-in" />
          <Stack.Screen name="sign-up" />
          <Stack.Screen name="forgot-password" />
          {/* The account page (2026-10-17): no longer a tab, opened by the avatar on
              every tab's title row (components/AccountButton.tsx). */}
          <Stack.Screen name="profile" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="profile-edit" />
          <Stack.Screen name="change-password" />
          <Stack.Screen name="delete-account" />
          {/* Consent (0153), opened by the action that needs it (Review, a
          TERMS_REQUIRED refusal); swiping it away leaves that action refused. */}
          <Stack.Screen
            name="accept-terms"
            options={{ presentation: 'modal', headerShown: false }}
          />
          {/* The same reader from the sign-up checkbox; swiping it away leaves
          the box unticked. */}
          <Stack.Screen
            name="terms-review"
            options={{ presentation: 'modal', headerShown: false }}
          />
          {/* Formerly the (gated) group, flattened onto the root stack so that
          every push leaves real history behind it and UIKit draws its OWN back
          item — the same one, animated, on every screen. Each carries its own
          `RequireSession` in place of the group layout's guard. */}
          <Stack.Screen name="review" />
          <Stack.Screen name="booking/[id]" />
          <Stack.Screen name="booking-history" />
          <Stack.Screen name="success" options={{ headerShown: false }} />
          {/* The online deposit (build-contracts-2026-09-27 §4). The return
          link's landing lives a frame or two and draws no bar; the payment
          screen carries its own RequireSession, like the screens above. */}
          <Stack.Screen name="pay/return" options={{ headerShown: false, animation: 'none' }} />
          <Stack.Screen name="pay/status" />
          {/* Google sign-in in the browser comes back here (the Android
          fallback, src/features/auth/providers/googleWeb.ts). It lives a frame
          and steps back to the sign-in underneath, so it draws no bar. */}
          <Stack.Screen name="auth-callback" options={{ headerShown: false, animation: 'none' }} />
          {/* Open matches (docs/design/open-matches/guest.md §4.12–§4.18; the
          list is the Play tab since 2026-10-11): a stack of its own with its
          own native bar, so the bar and its back button leave with the page at
          the swipe's speed (app/(matches)/_layout.tsx,
          src/navigation/groupStack.tsx). The invite link's landing stays here:
          it draws no bar and hands on to the match in a frame, like the payment
          return. */}
          <Stack.Screen name="(matches)" options={{ headerShown: false }} />
          <Stack.Screen name="m/[token]" options={{ headerShown: false, animation: 'none' }} />
          <Stack.Screen name="blocked-players" />
          <Stack.Screen name="tickets" />
          {/* Coach mode (docs/design/coaching/guest.md §4.13), from Profile or,
          for staff who coach, the staff hub (C-27): a stack of its own with its
          own native bar, so the bar and its back button leave with the page at
          the swipe's speed (app/(coach-mode)/_layout.tsx,
          src/navigation/groupStack.tsx). Each screen has its own RequireCoach. */}
          <Stack.Screen name="(coach-mode)" options={{ headerShown: false }} />
          {/* Coaching, the guest's side (docs/design/coaching/guest.md §4.8): a
          stack of its own with its own native bar, so the bar and its back
          button leave with the page at the swipe's speed
          (app/(coaching)/_layout.tsx, src/navigation/groupStack.tsx). */}
          <Stack.Screen name="(coaching)" options={{ headerShown: false }} />
          {/* Tournaments, the guest's side (tournaments plan §5.2): a stack of
          its own with its own native bar, so the bar and its back button leave
          with the page at the swipe's speed (app/(tournaments)/_layout.tsx,
          src/navigation/groupStack.tsx). The root stack draws no bar for it. */}
          <Stack.Screen name="(tournaments)" options={{ headerShown: false }} />
          {/* Loyalty (loyalty plan §5.1): flat root-stack pushes from Profile
          with the native back item, each with its own RequireSession. */}
          <Stack.Screen name="loyalty" />
          <Stack.Screen name="member-card" />
          {/* 0415: a reward redeemed on Points & rewards, its QR for the cashier. Singular: a double
          tap on Redeem must never stack two. */}
          <Stack.Screen name="reward-voucher" dangerouslySingular />
          {/* 0445: a deal redeemed in the app, its own 15-minute QR. Singular for the same reason. */}
          <Stack.Screen name="deal-voucher" dangerouslySingular />
          {/* The leaderboard's score report (0364), pushed from the Ranks tab's played bookings. */}
          <Stack.Screen name="ranks-report" />
          {/* The view-only café menu, opened from the account page. */}
          <Stack.Screen name="cafe-menu" />
          {/* The staff pages Today opens: a stack of their own with their own
          native bar, so the bar and its back button leave with the page on the
          way back to Today (app/(staff)/_layout.tsx, src/navigation/groupStack.tsx). */}
          <Stack.Screen name="(staff)" options={{ headerShown: false }} />
          {/* A Today group's pages on iOS (owner, 2026-10-01): the platform's
          sheet, sized to its rows. Android shows them in a modal on Today.
          Singular: a double tap on a tile pushed the sheet twice. */}
          <Stack.Screen
            name="staff-group"
            dangerouslySingular
            options={{
              presentation: 'formSheet',
              sheetAllowedDetents: 'fitToContents',
              sheetGrabberVisible: true,
              headerShown: false,
            }}
          />
          {/* The play survey (play-coaches contracts §8): the platform's sheet,
          three questions and a Skip. Singular: the sign-up prompt and Edit
          profile's "Your game" row must never stack two. Sized to the screen's
          own fixed-height view, so its buttons sit at the sheet's foot. */}
          <Stack.Screen
            name="play-survey"
            dangerouslySingular
            options={{
              presentation: 'formSheet',
              sheetAllowedDetents: 'fitToContents',
              sheetGrabberVisible: true,
              headerShown: false,
            }}
          />
          <Stack.Screen name="+not-found" />
          <Stack.Screen name="reset-password" />
        </Stack>
      </NavigationThemeProvider>
    </LocaleDirContext.Provider>
  );
}

/** Offline bar, driven by the same onlineManager the query layer uses. */
function ConnectivityBanner() {
  const { t } = useLocale();
  const [online, setOnline] = useState(() => onlineManager.isOnline());
  useEffect(() => onlineManager.subscribe(setOnline), []);
  if (online) return null;
  return <OfflineBanner message={t('errors.offline')} />;
}

/** Status bar + native root background follow the active theme. */
function ThemedChrome() {
  const { appearance, colors } = useTheme();
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.bg).catch(() => {});
  }, [colors.bg]);
  return <StatusBar style={appearance === 'dark' ? 'light' : 'dark'} />;
}

/**
 * Boot gate: resolve the stored language + appearance BEFORE the first frame.
 * Nothing paints until this is known.
 */
// Dev monitoring (F-15, 0393): every captured error, the Apple-revoke failure
// on account deletion included, and every uncaught JS error reach the
// developers' Monitoring page. Both calls never throw.
installMonitoringReporter();
installGlobalErrorReporting();

export default function RootLayout() {
  const [prefs, setPrefs] = useState<BootPrefs | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadBootPrefs()
      .then((p) => {
        if (!cancelled) setPrefs(p);
      })
      .catch((error) => {
        captureException(error, { scope: 'boot.prefs' });
        if (!cancelled) setPrefs({ appearance: 'light', locale: 'en', localeFromStore: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (configError) return <ConfigErrorScreen />;
  if (!prefs) return null; // splash is still covering us
  return <AppRoot prefs={prefs} />;
}

function AppRoot({ prefs }: { prefs: BootPrefs }) {
  const isOnScreen = useIsOnScreen();
  // One family covers both scripts, so this is every face the app renders in:
  // there is nothing left to load in the background and a language switch can
  // never wait on a face.
  const [fontsLoaded, fontsError] = useFonts(BRAND_FONTS);

  // Token refresh follows the foreground lifecycle; query focus follows it too.
  useEffect(() => {
    addBreadcrumb('app.start', { locale: prefs.locale, appearance: prefs.appearance });
    const stopAuth = startAuthRefreshLifecycle();
    const stopFocus = startFocusLifecycle();
    return () => {
      stopAuth();
      stopFocus();
    };
  }, [prefs.locale, prefs.appearance]);

  // Push: foreground display, the Android channel, and "tap opens the booking".
  // Once per app life — it does not depend on language or theme. The booking
  // screen carries its own RequireSession, so a tap while signed out lands on
  // the sign-in it redirects to. A staff tap opens its staff screen, and only
  // once the phone is known to be signed in as staff (build-contracts §6.8).
  // An open-match tap opens its match or the wallet whatever the staff status,
  // and a match push landing in the foreground refreshes every match read at
  // once (docs/design/open-matches/guest.md §4.21). A coaching tap opens the
  // lesson (its confirm card first, for an unconfirmed link) or coach mode's
  // roster or statements, whatever the staff status, and a coaching push in
  // the foreground refreshes every lesson read (coaching guest.md §4.11). A
  // tournament tap opens the tournament, and a tournament push in the
  // foreground refreshes every tournament read (tournaments plan §5.2).
  useEffect(
    () =>
      installNotificationHandler({
        onOpenReservation: (id) => {
          if (!isOnScreen('booking/[id]', id))
            router.push({ pathname: '/booking/[id]', params: { id } });
        },
        onOpenStaff: (href) => router.push(href),
        staffStatus: settledStaffStatus,
        // Already reading it: the notice below refreshes it in place, no second copy.
        onOpenMatch: (id) => {
          if (!isOnScreen('match/[id]', id))
            router.push({ pathname: '/match/[id]', params: { id } });
        },
        onOpenTickets: () => router.push(onlinePaymentsShipped() ? '/tickets' : '/(tabs)'),
        onMatchNotice: () => void queryClient.invalidateQueries({ queryKey: matchKeys.all }),
        onDeliveryNotice: () =>
          void queryClient.invalidateQueries({ queryKey: ['staff', 'deliveries'] }),
        onOpenLesson: (id) => {
          if (!isOnScreen('lesson/[id]', id))
            router.push({ pathname: '/lesson/[id]', params: { id } });
        },
        onOpenCoachLesson: (id) => router.push(lessonPushHref('coach_lesson', id)),
        onOpenCoachStatements: () => router.push(lessonPushHref('coach_statements', null)),
        onOpenCoachRequests: () => router.push(lessonPushHref('coach_request', null)),
        onOpenLessonRequests: () => router.push(lessonPushHref('lesson_request', null)),
        onLessonNotice: () => {
          void queryClient.invalidateQueries({ queryKey: coachingKeys.all });
          // Coach mode's family (features/coach): a coach's push refreshes the
          // roster, the schedule and the statements too.
          void queryClient.invalidateQueries({ queryKey: coachKeys.all });
        },
        onOpenTournament: (id) => {
          if (!isOnScreen('tournament/[id]', id))
            router.push({ pathname: '/tournament/[id]', params: { id } });
        },
        onTournamentNotice: () =>
          void queryClient.invalidateQueries({ queryKey: tournamentKeys.all }),
      }),
    // Stable: `useIsOnScreen` reads the container ref, so this still runs once.
    [isOnScreen],
  );

  // A face that fails to register must not hold the splash forever — the theme
  // falls back to system faces and the app still works. The REVEAL itself is
  // BootOverlay's (features/boot/splash.ts): hiding the splash here uncovered
  // the Book tab mid-build, which is the whole reason the loading screen exists.
  useEffect(() => {
    if (fontsError) captureException(fontsError, { scope: 'fonts.load' });
  }, [fontsError]);

  if (!fontsLoaded && !fontsError) return null; // splash is still covering us

  return (
    // Rehydrates the query cache from disk before first paint, so a cold start
    // shows real courts/bookings instead of spinners — and still works with no
    // network at all.
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <SafeAreaProvider>
        <ImmersiveInsets>
          <LocaleProvider initialLocale={prefs.locale}>
            <ThemeProvider initialAppearance={prefs.appearance}>
              {/* Everything that paints sits under DirectionRoot: the navigator,
                  the offline banner, the toast host ToastProvider appends. */}
              <DirectionRoot>
                <AuthProvider>
                  <ToastProvider>
                    {/* Guest or staff, for everything below (build-contracts §6.5).
                        Inside AuthProvider: it reads the session's own staff row.
                        Inside ToastProvider: it says why a Google or Apple
                        session on a staff account was signed out (§6.6). */}
                    <StaffStatusProvider>
                      {/* Coach or not, beside guest or staff (coaching guest.md
                          §4.13.1): a coach is a guest, so this never changes
                          what StaffStatusProvider answers. It reads coach_me
                          only while a reader (Profile, the staff hub, a
                          coach-mode screen) is mounted. */}
                      <CoachStatusProvider>
                        <ThemedChrome />
                        <RootStack />
                        <ConnectivityBanner />
                        {/* Staff other than the owner: no screenshots, and the owner is told of each. */}
                        <StaffScreenGuard />
                        {/* Staff only: tells the owner's activity monitor this phone is in use (0341). */}
                        <StaffActivityPing />
                      </CoachStatusProvider>
                    </StaffStatusProvider>
                  </ToastProvider>
                </AuthProvider>
                {/* Over the navigator and the native tab bar, outside every
                    route: the loading screen, and the hand on the splash. */}
                <BootOverlay />
              </DirectionRoot>
            </ThemeProvider>
          </LocaleProvider>
        </ImmersiveInsets>
      </SafeAreaProvider>
    </PersistQueryClientProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  report: { paddingStart: 26, paddingEnd: 26, paddingBottom: 32 },
  devDetail: {
    fontSize: 11,
    paddingStart: 16,
    paddingEnd: 16,
    paddingBottom: 24,
    textAlign: 'center',
  },
});
