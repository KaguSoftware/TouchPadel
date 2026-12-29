/**
 * Who has the assistant with the club's data on the phone: the owner, and a
 * manager since 0463 (Majed 2026-12-29), unless the owner blocked it for them
 * (the `assistant` area on the Staff page). Everyone else, and a blocked
 * manager, has the free one. The server holds the same rule (assistant-chat,
 * `app.assistant_user()`); this only picks which assistant the screen opens.
 *
 * PURE (vitest).
 */
import { blockedAreasOf, rolesOf, type StaffAccess } from '@touch/core';

export function hasPaidAssistant(who: StaffAccess): boolean {
  if (who.role === 'owner') return true;
  return rolesOf(who).includes('manager') && !blockedAreasOf(who).has('assistant');
}
