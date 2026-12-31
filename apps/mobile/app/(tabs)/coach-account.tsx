import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachAccount } from '../../src/features/coach/screens/CoachAccount';

/** The coach's account, a tab of the coach's app (src/features/coach/coachApp.ts). */
export default function CoachTab() {
  return (
    <RequireCoach>
      <CoachAccount />
    </RequireCoach>
  );
}
