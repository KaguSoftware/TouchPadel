/**
 * 0455–0456 cafe_send_after_pay_notes (Majed, 2026-12-07): the café bill is
 * paid first, then the till asks where it goes: a table (which is then busy
 * until a staff member marks it empty), self-service pickup, or takeaway. Every
 * order can carry a note, seen by the person who placed it, the people who make
 * it and the managers.
 *
 * Probe rows stay behind.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  stackAvailable,
  serviceClient,
  signedInClient,
  appRpc,
  testIdemKey,
  createTestMenuItem,
  createTestCafeTable,
  ensureOpenDay,
  ensureTillFresh,
  SEED_STAFF,
} from './helpers';

const up = await stackAvailable();

describe.skipIf(!up)('café: pay first, then send; busy tables; order notes (0455–0456)', () => {
  let svc: SupabaseClient;
  let cashier: SupabaseClient;
  let manager: SupabaseClient;
  let item: { itemId: string; variantId: string };
  let tableId: string;

  async function counterOrder(service?: string, note?: string) {
    const tab = await appRpc(cashier, 'open_tab', { p_label: `Send ${Date.now()}`, p_idempotency_key: testIdemKey('tab.open') });
    if (tab.error) throw new Error(`open_tab: ${tab.error.message}`);
    const tabId = (tab.data as { tab_id: string }).tab_id;
    const res = await appRpc(cashier, 'till_add_items', {
      p_tab_id: tabId,
      p_items: [{ variant_id: item.variantId, qty: 1 }],
      p_idempotency_key: testIdemKey('order.add_items'),
      ...(service ? { p_service: service } : {}),
      ...(note !== undefined ? { p_note: note } : {}),
    });
    return { tabId, res };
  }

  async function pay(tabId: string) {
    const res = await appRpc(cashier, 'settle_tab', {
      p_tab_id: tabId,
      p_method: 'cash',
      p_tendered_iqd: 1_000_000,
      p_idempotency_key: testIdemKey('settle'),
    });
    if (res.error) throw new Error(`settle_tab: ${res.error.message}`);
  }

  beforeAll(async () => {
    svc = serviceClient();
    cashier = await signedInClient(SEED_STAFF.cashier);
    manager = await signedInClient(SEED_STAFF.manager);
    await ensureTillFresh(svc);
    await ensureOpenDay(manager, svc);
    item = await createTestMenuItem(svc, 'send-after-pay', 3000);
    tableId = await createTestCafeTable(svc, 'send-after-pay');
  });

  afterAll(async () => {
    for (const c of [cashier, manager]) await c?.auth.signOut();
  });

  it('takes a takeaway order with its note', async () => {
    const { res } = await counterOrder('takeaway', '  no sugar, extra hot  ');
    expect(res.error).toBeNull();
    const orderId = (res.data as { order_id: string }).order_id;
    const r = await svc.from('orders').select('service, note').eq('id', orderId).single();
    expect(r.data).toEqual({ service: 'takeaway', note: 'no sugar, extra hot' });
  });

  it('refuses a note over 500 characters', async () => {
    const { res } = await counterOrder('pickup', 'x'.repeat(501));
    expect(res.error?.message).toBe('TEXT_TOO_LONG');
  });

  it('sends a paid order to a table, which stays busy until a staff member marks it empty', async () => {
    const { tabId, res } = await counterOrder();
    const orderId = (res.data as { order_id: string }).order_id;
    await pay(tabId);
    const sent = await appRpc(cashier, 'order_set_delivery', { p_order_id: orderId, p_service: 'deliver', p_table_id: tableId });
    expect(sent.error).toBeNull();
    const busy = await svc.from('cafe_tables').select('occupied_since, occupied_tab_id').eq('id', tableId).single();
    expect(busy.data?.occupied_since).not.toBeNull();
    expect(busy.data?.occupied_tab_id).toBe(tabId);

    const freed = await appRpc(cashier, 'set_table_free', { p_table_id: tableId });
    expect(freed.error).toBeNull();
    expect(freed.data).toMatchObject({ changed: true });
    const again = await appRpc(cashier, 'set_table_free', { p_table_id: tableId });
    expect(again.data).toMatchObject({ changed: false });
    const empty = await svc.from('cafe_tables').select('occupied_since').eq('id', tableId).single();
    expect(empty.data?.occupied_since).toBeNull();
  });

  it('a paid order can go out as takeaway, with no spot', async () => {
    const { tabId, res } = await counterOrder();
    const orderId = (res.data as { order_id: string }).order_id;
    await pay(tabId);
    const sent = await appRpc(cashier, 'order_set_delivery', { p_order_id: orderId, p_service: 'takeaway' });
    expect(sent.error).toBeNull();
    const spot = await appRpc(cashier, 'order_set_delivery', { p_order_id: orderId, p_service: 'takeaway', p_table_id: tableId });
    expect(spot.error?.message).toBe('INVALID_ARGUMENT');
  });

  it('shows the placer their own notes, and every note to a manager', async () => {
    const note = `note ${Date.now()}`;
    const { res } = await counterOrder('pickup', note);
    const orderId = (res.data as { order_id: string }).order_id;
    const mine = await appRpc(cashier, 'orders_today', {});
    expect(mine.error).toBeNull();
    const myOrders = (mine.data as { orders: { id: string; note: string | null; mine: boolean }[] }).orders;
    expect(myOrders.find((o) => o.id === orderId)).toMatchObject({ note, mine: true });

    const all = await appRpc(manager, 'orders_today', { p_mine: false });
    expect(all.error).toBeNull();
    const every = (all.data as { orders: { id: string; note: string | null }[] }).orders;
    expect(every.find((o) => o.id === orderId)).toMatchObject({ note });

    const cashierAll = await appRpc(cashier, 'orders_today', { p_mine: false });
    // A cashier who is not on the bar team places orders; only their own.
    expect(cashierAll.error?.message).toBe('FORBIDDEN');
  });
});
