import { describe, expect, it } from 'vitest';
import type { ActionProposal } from '@touch/core/assistant/actions';
import { cardView, pinOk, statusKey } from './actionCardLogic';

const base: ActionProposal = {
  id: 'p1',
  action: 'log_cost',
  title_en: 'Log a payment out',
  title_ar: 'تسجيل مصروف',
  risk: 'money',
  pin: false,
  lines: [{ label: 'Amount (IQD)', value: '2,000,000 IQD' }],
  args: {},
  rows: {},
  status: 'proposed',
  created_at: '2026-12-17T10:00:00Z',
  expires_at: '2026-12-18T10:00:00Z',
};
const now = Date.parse('2026-12-17T12:00:00Z');

describe('action card', () => {
  it('a waiting card can be decided; a PIN card asks for the PIN', () => {
    expect(cardView(base, now)).toEqual({ state: 'proposed', canDecide: true, needsPin: false, failure: null });
    expect(cardView({ ...base, pin: true }, now).needsPin).toBe(true);
  });

  it('an old waiting card reads expired and cannot be pressed', () => {
    expect(cardView(base, Date.parse('2026-12-19T00:00:00Z'))).toMatchObject({ state: 'expired', canDecide: false, needsPin: false });
  });

  it('a decided card cannot be pressed again', () => {
    for (const status of ['running', 'done', 'cancelled'] as const) expect(cardView({ ...base, status }, now).canDecide).toBe(false);
  });

  it('a failed card says the step it stopped at and how many ran', () => {
    const failed = { ...base, status: 'failed' as const, result: { steps_done: 1, results: ['item'], error: { code: 'INVALID_PRICE', step: 1 } } };
    expect(cardView(failed, now).failure).toEqual({ code: 'INVALID_PRICE', step: 2, total: 2, done: 1 });
  });

  it('pinOk takes 4 to 12 digits only', () => {
    expect(pinOk('1234')).toBe(true);
    expect(pinOk(' 123456789012 ')).toBe(true);
    expect(pinOk('123')).toBe(false);
    expect(pinOk('12a4')).toBe(false);
  });

  it('statusKey names the catalog line', () => {
    expect(statusKey('expired')).toBe('ws.owner.assistant.action.status.expired');
  });
});
