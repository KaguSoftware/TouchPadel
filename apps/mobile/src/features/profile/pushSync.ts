/**
 * The push-token decision logic, with no react-native / expo imports — so it is
 * unit-testable under plain node (vitest.config.ts: the suite runs against the
 * PURE modules only). `push.ts` owns every native call and delegates the
 * decisions here.
 *
 * The decisions are worth isolating because each one encodes a way the old
 * code lost notifications silently, and none of them is observable by hand:
 * the server refuses to enqueue a notification when profiles.expo_push_token
 * is null (migration 0075's trigger returns early, and nothing backfills), so
 * "should we write the token now?" answered wrongly is a notification that
 * never existed rather than one that arrives late.
 */

import { isStaffPushRoute, staffPushHref, type StaffHref } from '../staff/pushRoutes';
import { isGuestPushRoute } from '../matches/pushRoutes';
import type { StaffStatusKind } from '../staff/status';

/** What a registration attempt concluded. See PushRegistrationResult. */
export type PushOutcome = 'registered' | 'denied' | 'unavailable' | 'failed';

/**
 * Should `persistToken` write, given what this app instance last wrote?
 *
 * The foreground re-check runs on every resume, so the common case must be a
 * string compare rather than a network write. Two things defeat the cache:
 *   - `force`, used by the OS token-rotation listener, where the cached value
 *     is precisely what went stale;
 *   - a cleared cache (sign-out nulls the column server-side, SEC-21), which
 *     is why forgetWrittenPushToken exists — without it the next sign-in would
 *     skip the rewrite as redundant and the profile would stay unreachable.
 */
export function shouldPersistToken(args: {
  token: string;
  lastWritten: string | null;
  force?: boolean;
}): boolean {
  if (args.force) return true;
  return args.lastWritten !== args.token;
}

/**
 * May this registration show the OS permission dialog?
 *
 * Settings' button always may (`prompt`). The sign-in sync may only when this
 * install has never asked (`undetermined`; Majed 2026-11-15): a fresh install
 * resets the permission on iOS and Android 13+, and a guest who deleted and
 * reinstalled the app used to get no notifications until they found Settings.
 * An answered dialog (granted, or denied) is never shown again from here.
 */
export function mayAskForPush(args: {
  prompt: boolean;
  askIfNeverAsked: boolean;
  status: string;
}): boolean {
  return args.prompt || (args.askIfNeverAsked && args.status === 'undetermined');
}

/**
 * Should a silent (non-prompting) sync actually run?
 *
 * Guards, in order: a torn-down lifecycle, a sync already in flight (resume can
 * fire twice in quick succession), and no session — the token is written to the
 * signed-in guest's own profile row, so there is nothing to attach it to.
 */
export function shouldSync(args: {
  cancelled: boolean;
  inFlight: boolean;
  hasSession: boolean;
}): boolean {
  return !args.cancelled && !args.inFlight && args.hasSession;
}

/**
 * How Settings should render after a registration attempt.
 *
 * `failed` is the case this function exists for. It used to be folded into
 * `unavailable`, which told a guest with a perfectly capable phone that their
 * device does not support notifications — unactionable, and untrue. A fault
 * keeps the permission state we can still observe and reports an error instead.
 */
export type PushPermissionState = 'undetermined' | 'granted' | 'denied' | 'unavailable';

export function permissionStateAfter(
  outcome: PushOutcome,
  observed: PushPermissionState,
): { state: PushPermissionState; errored: boolean } {
  switch (outcome) {
    case 'registered':
      return { state: 'granted', errored: false };
    case 'denied':
      return { state: 'denied', errored: false };
    case 'unavailable':
      return { state: 'unavailable', errored: false };
    case 'failed':
      // Keep what the OS actually reports; the failure is transient, not a
      // property of the handset.
      return { state: observed, errored: true };
  }
}

/**
 * A cold start can deliver the SAME notification tap twice — once from
 * getLastNotificationResponseAsync and once from the response listener — which
 * pushed the booking screen onto itself. Notification ids are unique per
 * delivery, so the id dedupes. An id-less response is routed rather than
 * dropped: a missed dedupe is better than a missed booking.
 */
export function shouldRouteTap(args: { id: string | null; handled: ReadonlySet<string> }): boolean {
  if (!args.id) return true;
  return !args.handled.has(args.id);
}

/**
 * What a tapped notification's data may carry: a booking kind's reservation,
 * or a staff or guest kind's route.
 */
export interface PushTapData {
  kind?: unknown;
  reservation_id?: unknown;
  /**
   * Staff kinds (send-push, build-contracts-2026-09-23 §2.21) and the guest
   * open-match kinds (`match`, `tickets`; docs/design/open-matches/guest.md §4.21).
   */
  route?: unknown;
  id?: unknown;
  /** A staff push's copy key (send-push); picks the page when the route is only `staff` (F-59). */
  title_key?: unknown;
}

export type TapDestination =
  | { kind: 'reservation'; id: string }
  | { kind: 'staff'; href: StaffHref }
  | { kind: 'match'; id: string }
  | { kind: 'tickets' }
  /** Coaching (coaching guest.md §4.11): an enrolment, a coach's roster, the statements. */
  | { kind: 'lesson'; id: string }
  | { kind: 'coachLesson'; id: string }
  | { kind: 'coachStatements' }
  /** 0463: a coach's waiting requests; the player's own, in My lessons. */
  | { kind: 'coachRequests' }
  | { kind: 'lessonRequests' }
  /** A tournament (tournaments build contracts §1.10): cancelled, or a place opened up. */
  | { kind: 'tournament'; id: string }
  | null;

/**
 * A guest kind: its route is one of features/matches/pushRoutes.ts's guest
 * routes, open matches then coaching (features/coaching/pushRoutes.ts's, which
 * a coach's own pushes ride too: a coach is a guest).
 */
export function isGuestTap(data: PushTapData | undefined): boolean {
  return isGuestPushRoute(data?.route);
}

/**
 * A staff kind: its data names a route (the booking kinds never do) that is
 * not a guest route. Without the second half a guest push would wait on the
 * staff status and, on a guest's phone, open nothing.
 */
export function isStaffTap(data: PushTapData | undefined): boolean {
  return data?.route !== undefined && data?.route !== null && !isGuestTap(data);
}

/**
 * Where a tapped notification goes. Only the booking kinds carry a
 * reservation_id; `test` (and any future kind without one) routes nowhere, and
 * must NOT be breadcrumbed as an open — a log claiming a navigation that never
 * happened sent the last audit hunting a routing bug that did not exist.
 *
 * With the staff status (§6.8 item 8), a staff kind's `route` opens its staff
 * screen, but only while this phone is signed in as staff and only for a route
 * the phone lists (STAFF_PUSH_ROUTES, compared with _shared/staff-push.json):
 * a staff push that reaches a phone now signed in as a guest, or names a route
 * this build does not know, opens nothing. A booking kind opens its booking as
 * it always has. Called with the data alone, it answers the booking half, the
 * reservation id, as it always did.
 *
 * A guest open-match kind is answered first, whatever the status: `match`
 * with an id opens that match, `tickets` the wallet (guest.md §4.21). So is a
 * coaching kind (coaching guest.md §4.11): `lesson` with an id opens that
 * enrolment, `coach_lesson` with an id the coach's roster, `coach_statements`
 * the statements, `coach_request` the coach's waiting requests and
 * `lesson_request` My lessons, whatever the staff status: a guest who coaches and a staff
 * member who coaches (C-27) both open them. A coaching route that needs an id
 * and came without one opens nothing, and never a match screen. A tournament
 * kind (`tournament` with the tournament's id) opens that tournament likewise,
 * and nothing when it names none.
 */
export function tapDestination(data: PushTapData | undefined): string | null;
export function tapDestination(data: PushTapData | undefined, status: StaffStatusKind): TapDestination;
export function tapDestination(
  data: PushTapData | undefined,
  status?: StaffStatusKind,
): string | null | TapDestination {
  const id = data?.reservation_id;
  const reservationId = typeof id === 'string' && id ? id : null;
  if (status === undefined) return reservationId;
  // A guest open-match kind opens whatever the staff status: its match (the
  // tabs, i.e. nothing, when a `match` push names none) or the wallet.
  if (isGuestTap(data)) {
    const target = typeof data?.id === 'string' && data.id ? data.id : null;
    switch (data?.route) {
      case 'tickets':
        return { kind: 'tickets' };
      case 'match':
        return target ? { kind: 'match', id: target } : null;
      case 'lesson':
        return target ? { kind: 'lesson', id: target } : null;
      case 'coach_lesson':
        return target ? { kind: 'coachLesson', id: target } : null;
      case 'coach_statements':
        return { kind: 'coachStatements' };
      case 'coach_request':
        return { kind: 'coachRequests' };
      case 'lesson_request':
        return { kind: 'lessonRequests' };
      case 'tournament':
        return target ? { kind: 'tournament', id: target } : null;
      default:
        return null;
    }
  }
  if (isStaffTap(data)) {
    const route = data?.route;
    if (status !== 'staff' || !isStaffPushRoute(route)) return null;
    const target = typeof data?.id === 'string' && data.id ? data.id : null;
    return { kind: 'staff', href: staffPushHref(route, target, data?.title_key) };
  }
  return reservationId ? { kind: 'reservation', id: reservationId } : null;
}
