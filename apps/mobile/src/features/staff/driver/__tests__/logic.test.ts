import { describe, expect, it } from 'vitest';
import {
  deliveryDone,
  deliveryState,
  deliverySteps,
  drives,
  hasDriverHome,
  mapsUrl,
  nextAction,
  parseTotal,
  readDeliveries,
  readDelivery,
  readDriverCash,
} from '../logic';

const d = (patch: Record<string, unknown>) => readDelivery({ id: 'd', step: 'assigned', ...patch });

describe('a delivery', () => {
  it('asks for one step at a time, and for nothing once it is paid', () => {
    expect(nextAction(d({}))).toBe('on_the_way');
    expect(nextAction(d({ step: 'on_the_way' }))).toBe('delivered');
    expect(nextAction(d({ step: 'delivered' }))).toBe('paid');
    expect(nextAction(d({ step: 'delivered', paid: true }))).toBeNull();
    expect(nextAction(d({ step: 'on_the_way', cancelled: true }))).toBeNull();
  });

  it('paid at the till first still has to be brought', () => {
    const prepaid = d({ step: 'on_the_way', paid: true });
    expect(deliveryDone(prepaid)).toBe(false);
    expect(deliveryState(prepaid)).toBe('on_the_way');
    expect(nextAction(prepaid)).toBe('delivered');
    expect(deliverySteps(prepaid).map((s) => s.done)).toEqual([true, false, true]);
    expect(deliveryState(d({ step: 'delivered', paid: true }))).toBe('paid');
  });

  it('is read defensively', () => {
    expect(readDeliveries(null)).toEqual([]);
    expect(readDeliveries({ deliveries: ['junk', { step: 'x' }] })).toEqual([]);
    expect(d({ step: 'odd', paid_by: 'barter', items: [{ name_en: 'Tea' }] })).toMatchObject({
      step: 'assigned',
      paid: false,
      paid_by: null,
      items: [{ name_en: 'Tea', qty: 1, line_total_iqd: 0 }],
    });
  });

  it('opens the address in maps by an https link', () => {
    expect(mapsUrl('شارع 62 & 4')).toBe(
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('شارع 62 & 4')}`,
    );
  });
});

describe('the cash', () => {
  it('may be below zero, and leaves out a kind this build does not know', () => {
    const cash = readDriverCash({
      balance_iqd: -4000,
      entries: [
        { id: 'a', kind: 'receipt', delta_iqd: -4000, voided_at: null },
        { id: 'b', kind: 'future', delta_iqd: 1 },
      ],
    });
    expect(cash.balance_iqd).toBe(-4000);
    expect(cash.entries.map((e) => [e.id, e.voided])).toEqual([['a', false]]);
  });

  it('takes a typed total in any digits, whole dinars only', () => {
    expect(parseTotal('40,000')).toBe(40000);
    expect(parseTotal('٤٠٬٠٠٠')).toBe(40000);
    for (const bad of ['', '0', '12.5', '-3', 'abc', '99999999999']) expect(parseTotal(bad), bad).toBeNull();
  });
});

describe('who gets the driver home', () => {
  it('the main role does; a second job gets the tile', () => {
    expect(hasDriverHome({ role: 'driver' })).toBe(true);
    expect(hasDriverHome({ role: 'waiter', extraRoles: ['driver'] })).toBe(false);
    expect(drives({ role: 'waiter', extraRoles: ['driver'] })).toBe(true);
    expect(drives({ role: 'waiter' })).toBe(false);
  });
});
