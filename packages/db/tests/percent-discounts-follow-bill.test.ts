/**
 * 0470 — a percent discount follows the bill.
 *
 * 50 % off a 12,000 bill stayed 6,000 after a 6,000 item was cancelled, and a
 * 20 % promotion stayed 2,400 after 6,000 more was ordered. Each case here is a
 * bill changing after its discount, read from the two places that must agree:
 * the stored rows (till, guest bill, reports) and compute_tab_totals (settle).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  stackAvailable, serviceClient, signedInClient, guestClient, appRpc, testIdemKey,
  SEED_STAFF, DEV_PINS, createTestMenuItem, createTestCafeTable, ensureOpenDay, ensureTillFresh,
} from './helpers';

const up = await stackAvailable();

describe.skipIf(!up)('0470 percent discounts follow the bill', () => {
  let svc: SupabaseClient;
  let owner: SupabaseClient;
  let manager: SupabaseClient;
  let cashier: SupabaseClient;
  let food: Awaited<ReturnType<typeof createTestMenuItem>>; // 6,000
  let drink: Awaited<ReturnType<typeof createTestMenuItem>>; // 1,000
  let promos: string[] = [];

  async function ok<T>(res: { data: unknown; error: { message: string } | null } | PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
    const r = await res;
    if (r.error) throw new Error(r.error.message);
    return r.data as T;
  }

  async function bill(...lines: [{ variantId: string }, number][]): Promise<string> {
    const { tab_id } = await ok<{ tab_id: string }>(appRpc(cashier, 'open_tab', {
      p_table_id: await createTestCafeTable(svc, 'pct'), p_idempotency_key: testIdemKey('tab.open'),
    }));
    for (const [item, qty] of lines) await add(tab_id, item, qty);
    return tab_id;
  }
  const add = (tabId: string, item: { variantId: string }, qty = 1) =>
    ok(appRpc(cashier, 'till_add_items', {
      p_tab_id: tabId, p_items: [{ variant_id: item.variantId, qty }], p_idempotency_key: testIdemKey('order.add_items'),
    }));
  const discount = (tabId: string, kind: 'discount_percent' | 'discount_amount', value: number, line?: string) =>
    ok(appRpc(manager, 'apply_discount', {
      p_tab_id: tabId, p_kind: kind, p_value: value, p_pin: DEV_PINS.manager, p_reason_code: 'comp',
      ...(line ? { p_order_item_id: line } : {}),
    }));
  async function lineIds(tabId: string, item: { itemId: string }): Promise<string[]> {
    const rows = await ok<{ id: string }[]>(svc.from('order_items').select('id, orders!inner(tab_id)')
      .eq('orders.tab_id', tabId).eq('menu_item_id', item.itemId).eq('voided', false));
    return rows.map((r) => r.id);
  }
  const cancel = (lineId: string, as = manager) =>
    appRpc(as, 'void_after_send', { p_order_item_id: lineId, p_pin: DEV_PINS.manager, p_reason_code: 'guest_left' });
  const settle = (tabId: string, amount?: number) =>
    appRpc(cashier, 'settle_tab', {
      p_tab_id: tabId, p_method: 'card', ...(amount ? { p_amount_iqd: amount } : {}), p_idempotency_key: testIdemKey('payment.record'),
    });
  async function read(tabId: string) {
    const [t] = await ok<{ subtotal_iqd: number; discount_iqd: number; total_iqd: number }[]>(appRpc(svc, 'compute_tab_totals', { p_tab_id: tabId }));
    return { goods: t!.subtotal_iqd, off: t!.discount_iqd, total: t!.total_iqd };
  }
  const rows = (tabId: string) =>
    ok<{ kind: string; value: number; amount_iqd: number; promotion_id: string | null }[]>(
      svc.from('tab_adjustments').select('kind, value, amount_iqd, promotion_id').eq('tab_id', tabId).order('created_at'));
  async function promo(args: Record<string, unknown>): Promise<string> {
    const id = await ok<string>(appRpc(owner, 'upsert_promotion', { p_name_en: 'Follow', p_name_ar: 'عرض', p_type: 'percent', p_value: 20, ...args }));
    promos.push(id);
    return id;
  }
  const applyPromo = (tabId: string) =>
    ok(appRpc(cashier, 'apply_best_promotion', { p_tab_id: tabId, p_idempotency_key: testIdemKey('promotion.apply') }));

  beforeAll(async () => {
    svc = serviceClient();
    [owner, manager, cashier] = await Promise.all(
      [SEED_STAFF.owner, SEED_STAFF.manager, SEED_STAFF.cashier].map((e) => signedInClient(e))) as [SupabaseClient, SupabaseClient, SupabaseClient];
    await ensureTillFresh(svc);
    await ensureOpenDay(manager, svc);
    food = await createTestMenuItem(svc, 'pct-food', 6000);
    drink = await createTestMenuItem(svc, 'pct-drink', 1000);
    await ok(svc.from('promotions').update({ enabled: false }).eq('enabled', true));
  });
  afterEach(async () => {
    if (promos.length) await ok(svc.from('promotions').update({ enabled: false }).in('id', promos));
    promos = [];
  });
  afterAll(async () => {
    await Promise.all([owner, manager, cashier].map((c) => c.auth.signOut()));
  });

  it('50 % off 12,000, one 6,000 item cancelled: 3,000, and that is what is charged', async () => {
    const tab = await bill([food, 1], [food, 1]);
    await discount(tab, 'discount_percent', 5000);
    expect(await read(tab)).toEqual({ goods: 12_000, off: 6_000, total: 6_000 });
    expect((await cancel((await lineIds(tab, food))[0]!)).error).toBeNull();
    expect(await read(tab)).toEqual({ goods: 6_000, off: 3_000, total: 3_000 });
    expect(await rows(tab)).toMatchObject([{ kind: 'discount_percent', value: 5000, amount_iqd: 3_000 }]);
    expect((await settle(tab)).error).toBeNull();
    const paid = await ok<{ discount_iqd: number; total_iqd: number }>(svc.from('tabs').select('discount_iqd, total_iqd').eq('id', tab).single());
    expect(paid).toEqual({ discount_iqd: 3_000, total_iqd: 3_000 });
  });

  it('a percent follows items added, a typed amount stays (the figures offlineTotals.test.ts uses)', async () => {
    const tab = await bill([food, 2]);
    await discount(tab, 'discount_percent', 2000);
    await discount(tab, 'discount_amount', 2000);
    await add(tab, food);
    expect(await read(tab)).toEqual({ goods: 18_000, off: 5_600, total: 12_400 });
    expect((await rows(tab)).map((r) => r.amount_iqd)).toEqual([3_600, 2_000]);
  });

  it('a percent on one line follows its price, and no other line', async () => {
    const tab = await bill([food, 1], [drink, 1]);
    const [line] = await lineIds(tab, food);
    await discount(tab, 'discount_percent', 5000, line);
    await add(tab, drink, 3);
    expect(await read(tab)).toMatchObject({ off: 3_000 });
    await ok(appRpc(manager, 'override_price', { p_order_item_id: line, p_new_unit_price_iqd: 4000, p_pin: DEV_PINS.manager, p_reason_code: 'comp' }));
    expect(await read(tab)).toEqual({ goods: 8_000, off: 2_000, total: 6_000 });
  });

  it('a 20 % promotion follows items added and cancelled, and its redemption with it', async () => {
    await promo({});
    const tab = await bill([food, 2]);
    await applyPromo(tab);
    await add(tab, food);
    expect(await read(tab)).toEqual({ goods: 18_000, off: 3_600, total: 14_400 });
    expect((await cancel((await lineIds(tab, food))[0]!)).error).toBeNull();
    expect((await read(tab)).off).toBe(1_200);
    expect(await ok(svc.from('promotion_redemptions').select('amount_iqd').eq('tab_id', tab))).toEqual([{ amount_iqd: 1_200 }]);
  });

  it('a promotion under its minimum spend, or with its items gone, comes off and is audited', async () => {
    const id = await promo({ p_limits: { minSpendIqd: 10_000 } });
    const tab = await bill([food, 1], [food, 1]);
    await applyPromo(tab);
    expect((await read(tab)).off).toBe(2_400);
    expect((await cancel((await lineIds(tab, food))[0]!)).error).toBeNull();
    expect(await read(tab)).toEqual({ goods: 6_000, off: 0, total: 6_000 });
    expect(await rows(tab)).toEqual([]);
    expect(await ok(svc.from('promotion_redemptions').select('id').eq('tab_id', tab))).toEqual([]);
    const audit = await ok<unknown[]>(svc.from('audit_log').select('id').eq('action', 'promotion.drop_ineligible').eq('before->>promotion_id', id));
    expect(audit).toHaveLength(1);
    await ok(svc.from('promotions').update({ enabled: false }).eq('id', id));

    await promo({ p_scope: { itemIds: [drink.itemId] }, p_value: 50 });
    const scoped = await bill([food, 1], [drink, 1]);
    await applyPromo(scoped);
    await add(scoped, food);
    expect((await read(scoped)).off).toBe(500);
    expect((await cancel((await lineIds(scoped, drink))[0]!)).error).toBeNull();
    expect(await rows(scoped)).toEqual([]);
  });

  it('a customer percent is a share of what the other discounts leave', async () => {
    await promo({});
    const guest = await guestClient(svc, 'pct-guest');
    const customer = (await guest.auth.getUser()).data.user!.id;
    await guest.auth.signOut();
    const tab = await bill([food, 2]);
    await ok(svc.from('tabs').update({ customer_id: customer, customer_method: 'desk' }).eq('id', tab));
    await discount(tab, 'discount_percent', 1000);
    await applyPromo(tab);
    await ok(appRpc(cashier, 'apply_customer_discount', { p_tab_id: tab, p_kind: 'percent', p_value: 5000, p_reason: 'family' }));
    await add(tab, food, 1); // 18,000: 1,800 and 3,600 off, then half of 12,600
    expect((await rows(tab)).map((r) => r.amount_iqd).sort((a, b) => a - b)).toEqual([1_800, 3_600, 6_300]);
    expect((await read(tab)).total).toBe(6_300);
    // The till's own refresh agrees and writes nothing.
    expect(await ok(appRpc(cashier, 'apply_customer_discount', { p_tab_id: tab }))).toMatchObject({ unchanged: true, amount_iqd: 6_300 });
  });

  it('merging never changes what is owed: a percent off either bill keeps its IQD', async () => {
    const donor = await bill([food, 1]);
    const survivor = await bill([food, 2]);
    await discount(donor, 'discount_percent', 5000);
    await discount(survivor, 'discount_percent', 1000);
    const owed = (await read(donor)).total + (await read(survivor)).total;
    await ok(appRpc(cashier, 'merge_tabs', { p_donor_tab_id: donor, p_survivor_tab_id: survivor }));
    expect(await read(survivor)).toEqual({ goods: 18_000, off: 4_200, total: owed });
    await add(survivor, food);
    expect((await read(survivor)).off).toBe(4_200);
  });

  it('merging an empty bill leaves the percent following', async () => {
    const survivor = await bill([food, 2]);
    await discount(survivor, 'discount_percent', 5000);
    await ok(appRpc(cashier, 'merge_tabs', { p_donor_tab_id: await bill(), p_survivor_tab_id: survivor }));
    await add(survivor, food);
    expect(await read(survivor)).toEqual({ goods: 18_000, off: 9_000, total: 9_000 });
  });

  it('a part-paid bill: items can be cancelled down to what was paid, and no further', async () => {
    const tab = await bill([food, 1], [food, 1], [food, 1]);
    await discount(tab, 'discount_percent', 5000);
    expect((await settle(tab, 5_000)).error).toBeNull();
    const [a, b] = await lineIds(tab, food);
    expect((await cancel(a!)).error).toBeNull(); // 6,000 left to cover 5,000
    // As the owner: a refused cancel leaves its PIN grant unspent, and the
    // manager's would still be live for the next file (reopen-day's no_pin case).
    expect((await cancel(b!, owner)).error?.message).toBe('VOID_REQUIRES_REFUND');
    expect(await read(tab)).toEqual({ goods: 12_000, off: 6_000, total: 6_000 });
  });

  it('a paid bill is never touched', async () => {
    const tab = await bill([food, 2]);
    await discount(tab, 'discount_percent', 5000);
    expect((await settle(tab)).error).toBeNull();
    const [line] = await lineIds(tab, food);
    await ok(svc.from('order_items').update({ line_total_iqd: 1 }).eq('id', line!));
    expect(await rows(tab)).toMatchObject([{ amount_iqd: 6_000 }]);
  });
});
