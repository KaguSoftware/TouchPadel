import { describe, expect, it } from 'vitest';
import { hasPaidAssistant } from '../paid';

describe('hasPaidAssistant (0475)', () => {
  it('is the owner and a manager, a second job included', () => {
    expect(hasPaidAssistant({ role: 'owner' })).toBe(true);
    expect(hasPaidAssistant({ role: 'manager' })).toBe(true);
    expect(hasPaidAssistant({ role: 'cashier', extraRoles: ['manager'] })).toBe(true);
    for (const role of ['cashier', 'court_desk', 'waiter', 'head_barista', 'marketing'] as const) {
      expect(hasPaidAssistant({ role }), role).toBe(false);
    }
  });

  it('follows the owner’s block for a manager, and never blocks the owner', () => {
    expect(hasPaidAssistant({ role: 'manager', blockedAreas: ['assistant'] })).toBe(false);
    expect(hasPaidAssistant({ role: 'manager', blockedAreas: ['stock'] })).toBe(true);
    expect(hasPaidAssistant({ role: 'owner', blockedAreas: ['assistant'] })).toBe(true);
  });
});
