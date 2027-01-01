import { describe, expect, it } from 'vitest';
import { canTakeBack, driverBlock, readDriverHistory, readDrivers } from './driversLogic';

describe('the cash drivers hold (0478)', () => {
  it('reads both lists defensively, a debt to the driver included', () => {
    expect(readDrivers(null)).toEqual({ drivers: [], totalIqd: 0 });
    expect(readDrivers({ drivers: [{ staff_id: 'a', name: 'Ali', balance_iqd: -4000 }, {}], total_iqd: -4000 })).toEqual({
      drivers: [{ staffId: 'a', name: 'Ali', isDriver: false, balanceIqd: -4000, toCheckIqd: 0 }],
      totalIqd: -4000,
    });
    expect(readDriverHistory({ entries: [{ id: 'x', kind: 'count' }, { id: 'y', kind: 'future' }] })).toHaveLength(1);
  });

  it('gives no more than the safe has and takes back no more than they hold', () => {
    expect(driverBlock('given', null, '', 0, 100)).toBe('amount');
    expect(driverBlock('given', 0, '', 0, 100)).toBe('amount');
    expect(driverBlock('given', 101, '', 0, 100)).toBe('safe');
    expect(driverBlock('given', 101, '', 0, null)).toBeNull();
    expect(driverBlock('handed_back', 101, '', 100, null)).toBe('holds');
    expect(driverBlock('handed_back', 100, '', 100, null)).toBeNull();
  });

  it('a count that does not match needs a reason; zero is a count', () => {
    expect(driverBlock('count', 0, '', 0, null)).toBeNull();
    expect(driverBlock('count', 90, ' ', 100, null)).toBe('reason');
    expect(driverBlock('count', 90, 'lost a note', 100, null)).toBeNull();
  });

  it('takes back only what was typed here', () => {
    expect(canTakeBack({ kind: 'given', voided: false })).toBe(true);
    expect(canTakeBack({ kind: 'given', voided: true })).toBe(false);
    expect(canTakeBack({ kind: 'receipt', voided: false })).toBe(false);
    expect(canTakeBack({ kind: 'delivery', voided: false })).toBe(false);
  });
});
