/**
 * Expo push — the ONE module that touches expo-notifications (dynamic imports:
 * the native module is absent in Expo Go / web / vitest, and importing it in
 * Expo Go red-boxes on Android). Fully guarded: simulators, dev builds without
 * the module, and permission denials all resolve to a non-throwing result.
 *
 *   registerPushToken          permission prompt + token -> profiles.expo_push_token
 *   startPushRegistrationLifecycle  keeps that token present and CURRENT
 *   getPushPermissionState     passive probe for the Settings screen
 *   installNotificationHandler foreground display + Android channel + tap routing
 *
 * WHY THE LIFECYCLE EXISTS (audit 2026-09-12). The server refuses to enqueue a
 * notification at all when profiles.expo_push_token is null — the trigger
 * (migration 0075) returns early, so no row is written and NOTHING backfills
 * when a token arrives later. A missing or stale token is therefore not a
 * delayed notification, it is a permanently lost one. Registration used to run
 * only on a Book-tab render, which left three live holes:
 *   - sign up -> book immediately: the booking commits before any token exists;
 *   - the OS rotates the token (reinstall, restore, APNs/FCM churn): the row
 *     names a device that no longer answers and nothing notices;
 *   - sign out nulls the token (SEC-21) and signing back in never rewrote it
 *     unless the Book tab happened to mount.
 * So: register on SIGN-IN, re-check on every FOREGROUND, and follow Expo's own
 * token-rotation event. The write is idempotent and cheap.
 *
 * The server half is migration 0024 (outbox + trigger), 0048 (cron nudge),
 * 0070 (Settings test push) and the send-push edge function.
 */
import { AppState, Platform, type AppStateStatus } from 'react-native';
import Constants from 'expo-constants';
import { isRunningInExpoGo } from 'expo';
// Type-only: erased at compile time, so the native module is still loaded
// through the guarded dynamic imports below and nowhere else.
import type * as ExpoNotifications from 'expo-notifications';

import { supabase } from '../../lib/supabase';
import { addBreadcrumb, captureException } from '../../lib/telemetry';
import { lastKnownLocale } from '../../i18n/lastLocale';
import { ownUid, updatePreferredLang, updatePushToken } from './api';
import type { StaffHref } from '../staff/pushRoutes';
import type { StaffStatusKind } from '../staff/status';
import { isGuestPushKind } from '../matches/pushRoutes';
import { isLessonPushKind } from '../coaching/pushRoutes';
import { isTournamentPushKind } from '../tournaments/pushRoutes';
import {
  isGuestTap,
  isStaffTap,
  mayAskForPush,
  shouldPersistToken,
  shouldRouteTap,
  shouldSync,
  tapDestination,
  type PushPermissionState,
  type PushTapData,
} from './pushSync';

export { permissionStateAfter } from './pushSync';

/**
 * `unavailable` is a real outcome (simulator, Expo Go, no native module) and
 * `failed` is a fault we could not attribute — before the audit both were
 * reported as `unavailable`, so a network blip told the guest their phone does
 * not support notifications. Settings renders the two differently.
 */
export type PushRegistrationResult = 'registered' | 'denied' | 'unavailable' | 'failed';

/**
 * Android 8+ shows nothing (and plays nothing) for a notification whose channel
 * does not exist. send-push names this channel on every message
 * (ANDROID_CHANNEL_ID there — keep the two equal); the channel is created
 * here, before the first token is ever requested, and
 * again at every boot (idempotent) so an install that predates it catches up.
 */
const ANDROID_CHANNEL = 'default';

type NotificationsModule = typeof ExpoNotifications;

async function ensureAndroidChannel(Notifications: NotificationsModule): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
    name: 'Touch Padel',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#3360AB',
  });
}

/**
 * getExpoPushTokenAsync() infers the EAS project from the manifest, and throws
 * when it cannot. That inference is exactly what breaks in a bare dev client or
 * a stale OTA manifest, and the throw used to be swallowed as 'unavailable'.
 * Passing it explicitly removes the inference: the id is a build-time constant
 * (app.config.ts extra.eas.projectId), not an environment secret.
 */
function easProjectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? undefined;
}

/**
 * The last token this app instance successfully wrote, so the foreground
 * re-check is a no-op string compare rather than a write per resume. Cleared on
 * sign-out (the row is nulled server-side, so the next sign-in MUST rewrite).
 */
let lastWrittenToken: string | null = null;

/** Sign-out nulls the column server-side; forget it here so we rewrite later. */
export function forgetWrittenPushToken(): void {
  lastWrittenToken = null;
  lastWrittenLang = null;
}

/**
 * send-push words every notification in profiles.preferred_lang. The language
 * switch writes it once, best-effort, so a switch made offline or before
 * signing in left the column stale and the push arrived in the other
 * language. The lifecycle re-asserts the device's language on sign-in, start
 * and every foreground. Independent of push permission: the language is the
 * guest's even when no token exists yet.
 */
let lastWrittenLang: string | null = null;

async function syncPreferredLang(): Promise<void> {
  const lang = lastKnownLocale();
  if (lang === lastWrittenLang) return;
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user.id;
    if (!uid) return;
    await updatePreferredLang(supabase, uid, lang);
    lastWrittenLang = lang;
  } catch (error) {
    captureException(error, { scope: 'push.preferredLang', lang });
  }
}

/**
 * Write the token unless this instance already wrote exactly that value.
 * `force` bypasses the cache for the rotation listener, where the point is that
 * the value changed underneath us.
 */
async function persistToken(token: string, force = false): Promise<boolean> {
  if (!shouldPersistToken({ token, lastWritten: lastWrittenToken, force })) return true;
  // Throws on a failed request (registerPushToken reports it as 'failed'):
  // only a real missing session is "nobody to attach the token to".
  const uid = await ownUid(supabase);
  if (!uid) return false;
  await updatePushToken(supabase, uid, token);
  lastWrittenToken = token;
  return true;
}

/**
 * Ask for permission if needed, mint a token, and store it on the profile.
 *
 * `prompt: false` makes this the silent variant used by the lifecycle: it never
 * shows the OS dialog, so a guest who has not been asked yet is not ambushed on
 * app resume — it only repairs a profile whose permission is ALREADY granted.
 */
export async function registerPushToken(
  opts: { prompt?: boolean; askIfNeverAsked?: boolean } = {},
): Promise<PushRegistrationResult> {
  const prompt = opts.prompt !== false;
  try {
    // Dynamic imports: expo-notifications/expo-device are native modules that
    // may be absent in Expo Go / web / test environments.
    const Device = await import('expo-device');
    if (!Device.isDevice) return 'unavailable';
    // Expo Go dropped remote push in SDK 53; importing expo-notifications there
    // console.errors on Android (red box) before we could do anything useful.
    if (isRunningInExpoGo()) return 'unavailable';
    const Notifications = await import('expo-notifications');

    const { status: existing } = await Notifications.getPermissionsAsync();
    let status = existing;
    if (existing !== 'granted') {
      if (!mayAskForPush({ prompt, askIfNeverAsked: opts.askIfNeverAsked === true, status: existing })) {
        return status === 'denied' ? 'denied' : 'unavailable';
      }
      const req = await Notifications.requestPermissionsAsync();
      status = req.status;
    }
    if (status !== 'granted') {
      addBreadcrumb('push.register.denied', { prompted: prompt });
      return 'denied';
    }

    await ensureAndroidChannel(Notifications);
    const projectId = easProjectId();
    const tokenResponse = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const token = tokenResponse.data;
    if (!token) {
      // Permission granted but no token: a real fault, not an unsupported phone.
      captureException(new Error('expo push token was empty'), { scope: 'push.register' });
      return 'failed';
    }

    if (!(await persistToken(token))) {
      // No session to attach the token to. Not a fault — the lifecycle rewrites
      // it the moment somebody signs in.
      addBreadcrumb('push.register.noSession');
      return 'unavailable';
    }
    return 'registered';
  } catch (error) {
    // Never break the app for push — but never lose the reason either. Before
    // the audit this was a bare `catch { return 'unavailable' }`, which is why
    // "notifications not available on this device" was unfalsifiable in the field.
    captureException(error, { scope: 'push.register', prompted: prompt });
    return 'failed';
  }
}

/**
 * Keep profiles.expo_push_token present and current for as long as there is a
 * session. Called once from the root layout with the live session flag.
 *
 * Three triggers, silent except one (see registerPushToken's `prompt`):
 *   1. sign-in / mount, so a brand-new account has a token before it can book;
 *      this one shows the OS dialog when this install has never asked
 *      (`askIfNeverAsked`: a reinstalled app gets its notifications back);
 *   2. every foreground, which catches an OS-level permission grant made in
 *      system settings and a token that rotted while the app was away;
 *   3. Expo's addPushTokenListener, the only authoritative signal that the OS
 *      reissued the token while we were running.
 *
 * Returns the teardown. Never throws.
 */
export function startPushRegistrationLifecycle(args: { hasSession: () => boolean }): {
  (): void;
  sync: (reason: string) => void;
} {
  let cancelled = false;
  let removeTokenListener: (() => void) | null = null;
  let inFlight = false;

  const sync = (reason: string) => {
    if (!shouldSync({ cancelled, inFlight, hasSession: args.hasSession() })) return;
    inFlight = true;
    void syncPreferredLang();
    // The sign-in sync asks once when this install never has (a fresh or
    // reinstalled app); every other sync stays silent.
    void registerPushToken({ prompt: false, askIfNeverAsked: reason === 'signed-in' })
      .then((state) => addBreadcrumb('push.sync', { reason, state }))
      .finally(() => {
        inFlight = false;
      });
  };

  const onAppState = (state: AppStateStatus) => {
    if (state === 'active') sync('foreground');
  };
  const sub = AppState.addEventListener('change', onAppState);

  void (async () => {
    try {
      if (isRunningInExpoGo()) return;
      const Device = await import('expo-device');
      if (!Device.isDevice || cancelled) return;
      const Notifications = await import('expo-notifications');
      if (cancelled) return;
      // The OS reissued the token mid-session: write it through immediately,
      // bypassing the cache — the cached value is precisely what went stale.
      const listener = Notifications.addPushTokenListener((next) => {
        const token = typeof next?.data === 'string' ? next.data : null;
        if (!token || !args.hasSession()) return;
        void persistToken(token, true)
          .then((ok) => addBreadcrumb('push.token.rotated', { stored: ok }))
          .catch((error) => captureException(error, { scope: 'push.token.rotated' }));
      });
      removeTokenListener = () => listener.remove();
    } catch (error) {
      captureException(error, { scope: 'push.tokenListener' });
    }
  })();

  sync('start');

  // The teardown carries `sync` so the caller can re-run it on a sign-in that
  // happens while the app is already foregrounded — the AppState event never
  // fires in that case, and that is the single most common way a brand-new
  // account gets its first token.
  const stop = () => {
    cancelled = true;
    sub.remove();
    removeTokenListener?.();
  };
  stop.sync = sync;
  return stop;
}

/** Declared in ./pushSync (the node-testable half) and re-exported here so
 * consumers keep importing it from the push module. One declaration: the two
 * used to be independent unions that would silently drift apart. */
export type { PushPermissionState } from './pushSync';

/**
 * Passive permission probe for the Settings screen (design 2026-08-31 renders
 * the three permission states differently). Never prompts — registerPushToken
 * owns the request flow.
 */
export async function getPushPermissionState(): Promise<PushPermissionState> {
  try {
    const Device = await import('expo-device');
    if (!Device.isDevice) return 'unavailable';
    if (isRunningInExpoGo()) return 'unavailable';
    const Notifications = await import('expo-notifications');
    const { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (status === 'granted') return 'granted';
    if (status === 'denied' && !canAskAgain) return 'denied';
    return 'undetermined';
  } catch (error) {
    captureException(error, { scope: 'push.permissionState' });
    return 'unavailable';
  }
}

/**
 * Boot-time wiring, called once from the root layout. Returns the teardown.
 *
 *  - setNotificationHandler: without it a push that lands while the app is in
 *    the FOREGROUND is silently dropped on iOS — which is exactly when someone
 *    is looking at Settings after pressing "Send a test notification".
 *  - the Android channel (see ANDROID_CHANNEL).
 *  - tap routing: send-push puts `reservation_id` in `data` for the booking
 *    kinds; the caller decides where that goes (this module owns no navigation).
 *    A cold start from a notification is covered by getLastNotificationResponseAsync.
 *  - staff taps (build-contracts-2026-09-23 §6.8): a staff kind's data names a
 *    `route`. It opens only once `staffStatus` says the phone is signed in as
 *    staff: that promise waits for the session and the staff row, because a
 *    tap that launched the app arrives before either is known.
 *  - open-match taps (docs/design/open-matches/guest.md §4.21): a guest kind's
 *    route (`match`, `tickets`) opens its match or the wallet, whatever the
 *    staff status, and is asked BEFORE the staff check. A guest push that
 *    lands in the foreground calls `onMatchNotice`, which refreshes an open
 *    match or list the moment it arrives. Foreground display is unchanged.
 *
 * Never throws — Expo Go, simulators and a missing module all leave the app
 * exactly as it was.
 */
export function installNotificationHandler(opts: {
  onOpenReservation: (reservationId: string) => void;
  onOpenStaff?: (href: StaffHref) => void;
  /** The staff status once settled (StaffStatusProvider's settledStaffStatus). */
  staffStatus?: () => Promise<StaffStatusKind>;
  /** A `match` push tapped: open that match. */
  onOpenMatch?: (matchId: string) => void;
  /** A `tickets` push tapped (a refund): open the wallet. */
  onOpenTickets?: () => void;
  /** A guest open-match push arrived while the app was in the foreground. */
  onMatchNotice?: () => void;
  onDeliveryNotice?: () => void;
  /** A `lesson` push tapped (coaching guest.md §4.11): open that enrolment. */
  onOpenLesson?: (enrolmentId: string) => void;
  /** A `coach_lesson` push tapped: open the coach's roster for that lesson. */
  onOpenCoachLesson?: (lessonId: string) => void;
  /** A `coach_statements` push tapped: open the coach's statements. */
  onOpenCoachStatements?: () => void;
  /** A `coach_request` push tapped (0463): open the coach's waiting requests. */
  onOpenCoachRequests?: () => void;
  /** A `lesson_request` push tapped (0463): open My lessons, where the answer shows. */
  onOpenLessonRequests?: () => void;
  /** A coaching push arrived while the app was in the foreground. */
  onLessonNotice?: () => void;
  /** A `tournament` push tapped (tournaments build contracts §1.10): open that tournament. */
  onOpenTournament?: (tournamentId: string) => void;
  /** A tournament push arrived while the app was in the foreground. */
  onTournamentNotice?: () => void;
}): () => void {
  let cancelled = false;
  let remove: (() => void) | null = null;
  /**
   * A cold start delivers the SAME tap twice on some Expo versions: once from
   * getLastNotificationResponseAsync and once from the listener. Routing both
   * pushes the booking screen onto itself. Notification ids are unique per
   * delivery, so the id is the dedupe key.
   */
  const handled = new Set<string>();

  void (async () => {
    try {
      if (isRunningInExpoGo()) return;
      const Notifications = await import('expo-notifications');
      if (cancelled) return;

      Notifications.setNotificationHandler({
        handleNotification: async () => ({
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: true,
          shouldSetBadge: false,
        }),
      });
      await ensureAndroidChannel(Notifications);

      const open = (response: ExpoNotifications.NotificationResponse | null) => {
        if (!response) return;
        const id = response.notification.request.identifier || null;
        if (!shouldRouteTap({ id, handled })) return;
        if (id) handled.add(id);
        const data = response.notification.request.content.data as PushTapData | undefined;
        if (isGuestTap(data)) {
          // Never waits on the staff status: a guest route is never a staff one.
          const dest = tapDestination(data, 'guest');
          if (dest?.kind === 'match' && opts.onOpenMatch) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'match' });
            opts.onOpenMatch(dest.id);
          } else if (dest?.kind === 'tickets' && opts.onOpenTickets) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'tickets' });
            opts.onOpenTickets();
          } else if (dest?.kind === 'lesson' && opts.onOpenLesson) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'lesson' });
            opts.onOpenLesson(dest.id);
          } else if (dest?.kind === 'coachLesson' && opts.onOpenCoachLesson) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'coach_lesson' });
            opts.onOpenCoachLesson(dest.id);
          } else if (dest?.kind === 'coachStatements' && opts.onOpenCoachStatements) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'coach_statements' });
            opts.onOpenCoachStatements();
          } else if (dest?.kind === 'coachRequests' && opts.onOpenCoachRequests) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'coach_request' });
            opts.onOpenCoachRequests();
          } else if (dest?.kind === 'lessonRequests' && opts.onOpenLessonRequests) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'lesson_request' });
            opts.onOpenLessonRequests();
          } else if (dest?.kind === 'tournament' && opts.onOpenTournament) {
            addBreadcrumb('push.open', { kind: data?.kind, route: 'tournament' });
            opts.onOpenTournament(dest.id);
          } else {
            addBreadcrumb('push.open.noRoute', { kind: data?.kind });
          }
          return;
        }
        if (isStaffTap(data)) {
          const settled = opts.staffStatus?.() ?? Promise.resolve<StaffStatusKind>('guest');
          void settled.then((status) => {
            if (cancelled) return;
            const dest = tapDestination(data, status);
            if (dest?.kind === 'staff' && opts.onOpenStaff) {
              addBreadcrumb('push.open', { kind: data?.kind });
              opts.onOpenStaff(dest.href);
            } else {
              addBreadcrumb('push.open.noRoute', { kind: data?.kind, status });
            }
          });
          return;
        }
        // Only claim an open when one actually happens: the `test` kind (and any
        // future kind without a reservation) routes nowhere, and a breadcrumb
        // saying otherwise sent the last audit looking for a navigation bug.
        const reservationId = tapDestination(data);
        if (reservationId) {
          addBreadcrumb('push.open', { kind: data?.kind });
          opts.onOpenReservation(reservationId);
        } else {
          addBreadcrumb('push.open.noRoute', { kind: data?.kind });
        }
      };

      const sub = Notifications.addNotificationResponseReceivedListener(open);
      // A guest push in the foreground: the screens under it refresh at once
      // instead of waiting for their next poll. A coaching push
      // (outbox_lesson_kinds) is a guest kind too, and refreshes the lessons,
      // never the matches (coaching guest.md §4.11). A tournament push
      // refreshes the tournaments, and only them.
      const received = Notifications.addNotificationReceivedListener((notification) => {
        const data = notification.request.content.data as PushTapData | undefined;
        if (isLessonPushKind(data?.kind)) opts.onLessonNotice?.();
        else if (isTournamentPushKind(data?.kind)) opts.onTournamentNotice?.();
        else if (isGuestPushKind(data?.kind)) opts.onMatchNotice?.();
        // A driver's new delivery (0479) shows at once, not at the next poll.
        else if (data?.route === 'staff-delivery') opts.onDeliveryNotice?.();
      });
      remove = () => {
        sub.remove();
        received.remove();
      };
      // Launched by tapping a notification while the app was closed.
      const last = await Notifications.getLastNotificationResponseAsync();
      if (!cancelled && last) open(last);
    } catch (error) {
      // Module absent (Expo Go, web, an older binary): push simply stays off.
      captureException(error, { scope: 'push.handler' });
    }
  })();

  return () => {
    cancelled = true;
    remove?.();
  };
}

/**
 * SEC-16 — surrender this device's push token, locally.
 *
 * app.delete_my_account already nulls `profiles.expo_push_token`, so the SERVER
 * can no longer address the handset. This is the other half: Expo's push
 * service still holds a live token minted for this installation, and the OS
 * still has the app registered for remote notifications. Neither is reachable
 * from SQL.
 *
 * `unregisterForNotificationsAsync` invalidates the token with APNs/FCM, which
 * is what makes a notification queued in the seconds before deletion fail to
 * deliver instead of landing on a phone whose owner just deleted their account.
 *
 * Never throws, and returns false rather than reporting a problem: this runs
 * inside a deletion the server has ALREADY committed. Nothing here can be
 * retried by the user, so an error has no action attached to it — the only
 * honest outcomes are "done" and "could not, and it changes nothing you can
 * act on". Expo Go, simulators and web all take the false path.
 */
export async function unregisterPushTokenLocally(): Promise<boolean> {
  try {
    if (isRunningInExpoGo()) return false;
    const Device = await import('expo-device');
    if (!Device.isDevice) return false;
    const Notifications = await import('expo-notifications');
    await Notifications.unregisterForNotificationsAsync();
    forgetWrittenPushToken();
    addBreadcrumb('push.unregistered');
    return true;
  } catch {
    // Deletion is already committed: there is no action to attach to an error.
    return false;
  }
}
