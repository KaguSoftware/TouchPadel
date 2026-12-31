import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachStudents } from '../../src/features/coach/screens/StudentsScreen';

/** The page: src/features/coach/screens/StudentsScreen.tsx, which is also a tab of the coach's app. */
export default function CoachModeStudentsRoute() {
  return (
    <RequireCoach>
      <CoachStudents />
    </RequireCoach>
  );
}
