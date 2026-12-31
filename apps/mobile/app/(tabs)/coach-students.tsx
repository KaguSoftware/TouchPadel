import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { CoachStudents } from '../../src/features/coach/screens/StudentsScreen';

/** My students, a tab of the coach's app (src/features/coach/coachApp.ts). */
export default function CoachTab() {
  return (
    <RequireCoach>
      <CoachStudents tab />
    </RequireCoach>
  );
}
