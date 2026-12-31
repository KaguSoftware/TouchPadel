/**
 * Post-auth continuation for the pending-slot flow (design 2026-08-31):
 * after sign-in or email verification, a slot the guest tapped while signed
 * out is held immediately and the flow lands on Review; otherwise, the tabs.
 * If the slot got taken while they were authenticating, the grid explains it.
 *
 * A PAYMENT IN FLIGHT COMES FIRST (build-contracts-2026-09-27 §4; plan §5.2
 * path 3, §10 row 35). If this account has an online deposit this device began
 * and its window (plus grace) is still open, or a payment return link landed
 * while nobody was signed in, the guest goes to that payment's screen: money
 * the bank may already have taken outranks a slot tapped a minute ago, and the
 * tapped slot is dropped. `findPaymentToResume` claims the ref, so the root
 * resume hook cannot open the same screen a second time.
 *
 * THEN AN OPEN-MATCH INTENT (docs/design/open-matches/guest.md §4.18): a link
 * opened signed out goes to its invite, a chip to the list at that time, a
 * start to the new-match form, the entry row to the list on that night.
 * Signing in never joins by itself (GD-2): the guest sees the match, with its
 * gender ask, tickets and refusals, and taps once. A pending slot outranks it
 * (both cannot normally be set; the later tap wins its own store only).
 *
 * A PHONE NOBODY HAS VERIFIED STOPS THE HOLD (owner, 2026-09-27). With a slot
 * pending, the account's confirmed auth phone must be its profile phone
 * (bookingGateState); otherwise the guest goes to /phone-sign-in in continue
 * mode with the slot still pending, and verify-otp comes back here once the
 * code lands. A read that fails proceeds — Review re-checks before Reserve.
 * The same gate stands before an open-match intent that ends in a court
 * booking (owner, 2026-09-29: a start, a chip's or an invite's join;
 * `intentBooksCourt`), with the intent still pending through it — the match
 * screen re-checks before Start or Join. The list is browsing and opens as it is.
 *
 * A COACH WITH AN UNFINISHED PROFILE COMES LAST (0460). The office makes a
 * coach's account with an email and a password only, so with nothing else
 * pending their sign-in lands on their own profile, over the tabs: first
 * complete-profile when the account has no phone (it comes back here), then
 * coach-mode-profile. The account's `app_metadata.coach` stamp decides whether
 * to ask at all, from the session already on the phone, so an ordinary guest's
 * sign-in reads nothing more. A read that fails goes to the tabs: coach mode
 * says the same thing on its own card.
 *
 * The pending intent is PEEKED here and cleared only once the hold settles.
 * Taking it up front emptied the store while the RPC was in flight, so
 * (auth)/_layout saw `session && !pending`, redirected to the tabs, and the
 * router.replace('/review') below fired from an unmounted screen.
 */
import { useCallback } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRouter } from '../../navigation/useRouter';
import { useLocale } from '../../i18n/LocaleProvider';
import { useToast } from '../../components/overlays';
import { useHoldSlot } from './hooks';
import { clearPendingSlot, getPendingSlot, type PendingSlot } from './pendingSlot';
import { clearPendingIntents } from './pendingIntent';
import {
  clearPendingJoin,
  getPendingJoin,
  intentBooksCourt,
  pendingJoinHref,
  type PendingJoin,
} from '../matches/pendingJoin';
import {
  clearPendingLesson,
  getPendingLesson,
  pendingLessonHref,
  type PendingLesson,
} from '../coaching/pendingLesson';
import { requestBookingSheet } from '../courtTransition/openIntent';
import { findPaymentToResume } from '../deposit/hooks';
import { supabase } from '../../lib/supabase';
import { fetchOwnProfile } from '../profile/api';
import {
  bookingGateHref,
  bookingGateState,
  needsProfileCompletion,
  type BookingGate,
} from '../auth/social';
import { fetchCoachMe } from '../coach/api';
import { coachKeys } from '../coach/keys';
import { isRetired } from '../coach/logic';

/** What a coach still has to fill in, or null for everyone else (see the header). */
async function readCoachSetup(queryClient: QueryClient): Promise<'account' | 'coach' | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    if (!user || user.is_anonymous || user.app_metadata?.coach !== true) return null;
    const { coach } = await queryClient.fetchQuery({
      queryKey: coachKeys.me(user.id),
      queryFn: () => fetchCoachMe(supabase),
      // Nobody waits out backed-off retries on the way in.
      retry: false,
    });
    if (!coach || isRetired(coach) || coach.missing.length === 0) return null;
    return needsProfileCompletion(await fetchOwnProfile(supabase)) ? 'account' : 'coach';
  } catch {
    return null;
  }
}

/** Read fresh, not from a cache: this runs straight after a sign-in or a profile save. */
async function readBookingGate(): Promise<{ gate: BookingGate; phone: string }> {
  try {
    const [{ data, error }, profile] = await Promise.all([supabase.auth.getUser(), fetchOwnProfile(supabase)]);
    // getUser() returns a failed request instead of throwing; a null user here
    // would read as an unverified phone.
    if (error) throw error;
    return {
      gate: bookingGateState({ status: 'success', data: profile }, data.user),
      phone: profile?.phone ?? '',
    };
  } catch {
    return { gate: 'unknown', phone: '' };
  }
}

export function usePostAuthContinue(): { continueAfterAuth: () => void; holdBusy: boolean } {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useLocale();
  const toast = useToast();
  const hold = useHoldSlot();
  const { mutate, isPending } = hold;

  const holdPending = useCallback((pending: PendingSlot) => {
    const startAt = new Date(pending.startAt);
    mutate(
      { courtId: pending.courtId, startAt, durationMin: pending.durationMin },
      {
        onSuccess: (result) => {
          router.replace({
            pathname: '/review',
            params: {
              holdId: result.reservationId,
              // '' = no deadline (duplicate replay); Review shows no countdown.
              expiresAt: result.holdExpiresAt ?? '',
              priceIqd: String(result.priceIqd ?? pending.priceIqd ?? ''),
              // What the grid showed before sign-in: Review warns when it moved (F-21).
              shownPriceIqd: pending.priceIqd == null ? '' : String(pending.priceIqd),
              // Both names: Review picks at render (a switch mid-checkout renames it).
              courtNameEn: pending.courtNameEn,
              courtNameAr: pending.courtNameAr,
              startAt: pending.startAt,
              durationMin: String(pending.durationMin),
              // 0252: Review shows the kind hold warning.
              holdWarning: result.holdWarning ? '1' : '',
            },
          });
        },
        onError: () => {
          // Whatever the refusal (taken, degraded, expired rate), the freshest
          // grid is the honest answer — land there with a short explanation:
          // the Book tab's sheet — still open if that is where the guest
          // tapped, opened for them if not (the standalone Availability screen
          // is gone, owner 2026-09-26).
          toast(t('booking.slotTakenBody'), 'error');
          requestBookingSheet();
          router.dismissTo('/(tabs)');
        },
        // After navigation, so the (auth) layout's exemption holds until we are gone.
        onSettled: () => clearPendingSlot(),
      },
    );
  }, [mutate, router, t, toast]);

  const openJoin = useCallback((join: PendingJoin) => {
    router.replace(pendingJoinHref(join));
    // After navigation, so the signed-out gate's exemption holds until we are gone.
    clearPendingJoin();
  }, [router]);

  /**
   * A lesson intent (coaching guest.md §4.9.5) opens its review or its class:
   * signing in never books by itself, and those screens run the booking gate
   * on their own primary (back mode), so there is nothing to gate here.
   */
  const openLesson = useCallback((lesson: PendingLesson) => {
    router.replace(pendingLessonHref(lesson));
    // After navigation, so the signed-out gate's exemption holds until we are gone.
    clearPendingLesson();
  }, [router]);

  const continueWithSlot = useCallback(() => {
    const pending = getPendingSlot();
    const join = pending ? null : getPendingJoin();
    const lesson = pending || join ? null : getPendingLesson();
    if (lesson) {
      openLesson(lesson);
      return;
    }
    if (!pending && !join) {
      void readCoachSetup(queryClient).then((setup) => {
        router.dismissTo('/(tabs)');
        if (setup === 'account')
          router.push({ pathname: '/complete-profile', params: { returnTo: 'continue' } });
        else if (setup === 'coach') router.push('/coach-mode-profile');
      });
      return;
    }
    // The list is browsing: nothing to gate.
    if (join && !intentBooksCourt(join)) {
      openJoin(join);
      return;
    }
    void readBookingGate().then(({ gate, phone }) => {
      const stop = bookingGateHref(gate, phone);
      if (stop) router.replace(stop);
      else if (pending) holdPending(pending);
      else if (join) openJoin(join);
    });
  }, [holdPending, openJoin, openLesson, queryClient, router]);

  const continueAfterAuth = useCallback(() => {
    void findPaymentToResume().then((resume) => {
      // The root resume hook got there first and is already opening it.
      if (resume === 'claimed') return;
      if (resume) {
        // PUSH, over whatever the sign-in redirect lands on: the payment
        // screen then has the tabs beneath it, and its "Leave" goes to My
        // reservations either way.
        router.push({ pathname: '/pay/status', params: { ref: resume } });
        clearPendingIntents();
        return;
      }
      continueWithSlot();
    });
  }, [continueWithSlot, router]);

  return { continueAfterAuth, holdBusy: isPending };
}
