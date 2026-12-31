import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachHours } from '../../src/features/coach/screens/HoursScreen';

/** The page: src/features/coach/screens/HoursScreen.tsx, which is also a tab of the coach's app. */
export default function CoachModeHoursRoute() {
  return (
    <RequireCoach>
      <CoachHours />
    </RequireCoach>
  );
}
