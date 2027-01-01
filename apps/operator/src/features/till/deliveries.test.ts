import { describe, expect, it } from 'vitest';
import { canDeliver, deliveryBlock, deliveryState, readDeliveriesToday, sortDeliveries } from './deliveries';
import { orderDelivery } from './tillData';

// Deliveries on the till (0479).
const row = (id: string, patch: Record<string, unknown> = {}) => ({ id, tab_id: `t-${id}`, step: 'assigned', ...patch });

describe('deliveries on the till', () => {
  it('reads the list defensively', () => {
    expect(readDeliveriesToday(null)).toEqual([]);
    const [d] = readDeliveriesToday({ deliveries: ['junk', { id: 'no-tab' }, row('a', { step: 'flying', note: '' })] });
    expect(d).toMatchObject({ id: 'a', step: 'assigned', paid: false, note: null, due_iqd: 0 });
  });

  it('a bill paid before it arrives keeps the driver’s step, and finished ones go last', () => {
    const all = readDeliveriesToday({
      deliveries: [row('paid', { step: 'delivered', paid: true }), row('gone', { cancelled: true }), row('prepaid', { step: 'on_the_way', paid: true }), row('new')],
    });
    expect(all.map(deliveryState)).toEqual(['paid', 'cancelled', 'on_the_way', 'assigned']);
    expect(sortDeliveries(all).map((d) => d.id)).toEqual(['prepaid', 'new', 'paid', 'gone']);
  });

  it('asks for everything the driver needs, in the form’s order', () => {
    const full = { name: 'Zainab', phone: '0770 000 0000', address: 'Street 62', note: '', driverId: 'd1' };
    expect(deliveryBlock({ ...full, name: ' ' })).toBe('name');
    expect(deliveryBlock({ ...full, phone: '123' })).toBe('phone');
    expect(deliveryBlock({ ...full, address: '' })).toBe('address');
    expect(deliveryBlock({ ...full, driverId: '' })).toBe('driver');
    expect(deliveryBlock(full)).toBeNull();
  });

  it('is for the cashier, a manager and the owner, a second job counted', () => {
    expect(canDeliver({ role: 'cashier' })).toBe(true);
    expect(canDeliver({ role: 'waiter', extraRoles: ['cashier'] })).toBe(true);
    expect(canDeliver({ role: 'waiter' })).toBe(false);
    expect(canDeliver(null)).toBe(false);
  });

  it('a takeaway order never reads as missing a table', () => {
    const nowhere = { table: null, reservation: null };
    const order = (service: 'takeaway' | 'deliver') => ({ service, deliver_table: null, deliver_reservation: null });
    const of = (service: 'takeaway' | 'deliver') => orderDelivery(order(service), nowhere, 'Table', (c) => c.name_en, 'Court').kind;
    expect(of('takeaway')).toBe('takeaway');
    expect(of('deliver')).toBe('noSpot');
  });
});
