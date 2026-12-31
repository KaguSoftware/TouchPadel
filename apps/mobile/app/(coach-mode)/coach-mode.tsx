import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachSchedule } from '../../src/features/coach/screens/ScheduleScreen';

/** The page: src/features/coach/screens/ScheduleScreen.tsx, which is also a tab of the coach's app. */
export default function CoachModeRoute() {
  return (
    <RequireCoach>
      <CoachSchedule />
    </RequireCoach>
  );
}
