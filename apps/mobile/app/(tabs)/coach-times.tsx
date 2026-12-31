import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachHours } from '../../src/features/coach/screens/HoursScreen';

/** The coach's free times: weekly hours and time off, a tab of the coach's app (src/features/coach/coachApp.ts). */
export default function CoachTab() {
  return (
    <RequireCoach>
      <CoachHours tab />
    </RequireCoach>
  );
}
