/**
 * The coach's app (Kemal, 2026-12-31): an account that coaches gets its own
 * tab bar in place of the player's (Schedule, Students, Free times, Coaches,
 * Account). A coach also plays, so "Switch to playing" shows the player's app
 * and Profile's Coach mode row comes back.
 *
 * The session's `app_metadata.coach` stamp (0460) decides whether to ask
 * `coach_me` at all, so an ordinary guest's start reads nothing more; the
 * server never trusts it. Staff who coach keep the staff side and open coach
 * mode from Today (C-27). A retired coach is a player again, with their
 * statements on Profile (C-25).
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { Href } from 'expo-router';
import { useRouter } from '../../navigation/useRouter';
import { useDownToTab } from '../../navigation/back';
import { useAuth } from '../auth/context';
import { useStaffStatus } from '../staff/StaffStatusProvider';
import { useCoachStatus } from './CoachStatusProvider';
import { coachAppState, type CoachAppState } from './coachAppState';

// In memory only: a restart or a sign-out lands a coach on their own side again.
let playing = false;
const listeners = new Set<() => void>();

export function setCoachPlaying(next: boolean): void {
  if (playing === next) return;
  playing = next;
  for (const l of listeners) l();
}

export const isCoachPlaying = (): boolean => playing;

export function useCoachPlaying(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    isCoachPlaying,
    () => false,
  );
}

/** Which app the tabs show. */
export function useCoachApp(): CoachAppState {
  const { session } = useAuth();
  const user = session?.user ?? null;
  const stamped = !!user && !user.is_anonymous && user.app_metadata?.coach === true;
  const { status } = useCoachStatus({ read: stamped });
  const staff = useStaffStatus().status;
  return coachAppState({
    staff: staff.kind,
    coach: status.kind,
    stamped,
    playing: useCoachPlaying(),
  });
}

/** Coach mode's first screen for this account: the coach's own tabs, or the page staff who coach open. */
export function useCoachHomeHref(): Href {
  return useCoachApp() === 'coach' ? '/(tabs)' : '/coach-mode';
}

/** Down to the schedule from a page over it. */
export function useToCoachSchedule(): () => void {
  const app = useCoachApp();
  const router = useRouter();
  const downToTab = useDownToTab();
  return useCallback(() => {
    if (app === 'coach') downToTab('/(tabs)');
    else router.dismissTo('/coach-mode');
  }, [app, router, downToTab]);
}
