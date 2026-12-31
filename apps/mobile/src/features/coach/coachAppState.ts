/** Which app an account's tabs show, as a pure function (vitest). See coachApp.ts. */
import { isStaffArea, type StaffStatusKind } from '../staff/status';
import type { CoachStatusKind } from './status';

export type CoachAppState =
  /** The player's tabs. */
  | 'player'
  /** The coach's tabs. */
  | 'coach'
  /** A coach's account, coach_me not answered yet. */
  | 'loading'
  /** A coach's account, and coach_me did not load. */
  | 'error';

export function coachAppState(input: {
  staff: StaffStatusKind;
  coach: CoachStatusKind;
  /** The session says this account coaches (app_metadata.coach). */
  stamped: boolean;
  /** "Switch to playing". */
  playing: boolean;
}): CoachAppState {
  if (isStaffArea(input.staff) || input.playing) return 'player';
  switch (input.coach) {
    case 'coach':
      return 'coach';
    case 'pending':
      return input.stamped ? 'loading' : 'player';
    case 'error':
      return input.stamped ? 'error' : 'player';
    case 'none':
    case 'guest':
    case 'retired':
      return 'player';
  }
}
