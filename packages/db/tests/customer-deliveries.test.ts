/**
 * 0479 — an order with an address, from the till to the customer's door.
 *
 *   * the till puts a name, a phone, an address and a driver on a counter bill;
 *   * its driver, and nobody else's, takes it through on the way and delivered,
 *     in that order, and takes the money, cash or card, once;
 *   * a bill that changed is refused; one paid at the till collects nothing;
 *   * cash is the driver's, never the drawer's: the day closes with no gap;
 *   * the push names neither the customer nor the address.
 *
 * Every scenario is ONE rolled-back psql transaction (stores-harness.ts).
 */
import { describe, it, expect } from 'vitest';
import { SEED_STAFF_IDS, SEED_TAX_GROUP_STANDARD, stackAvailable } from './helpers';
import { KEEP, MK, Q, RES, T, X, dockerReachable, ok, refused, scenario, type Results } from './stores-harness';

const docker = (await stackAvailable()) && dockerReachable();

const SETUP = [
  MK('d1', 'driver'),
  MK('d2', 'driver'),
  X(`update day_sessions set status = 'closed', closed_at = now() where venue_id = {{venue}}::uuid and status <> 'closed'`),
  KEEP('day', `insert into day_sessions (business_date, opened_by, opening_float_iqd, venue_id)
               values (date '3000-01-01' + (random() * 300000)::int, '${SEED_STAFF_IDS.owner}', 50000, {{venue}}::uuid) returning id::text`),
  KEEP('cat', `insert into menu_categories (name_en, name_ar, tax_group_id, venue_id, kind)
               values ('CD food', 'طعام', '${SEED_TAX_GROUP_STANDARD}', {{venue}}::uuid, 'cafe') returning id::text`),
  KEEP('item', `insert into menu_items (category_id, name_en, name_ar, venue_id)
                values ({{cat}}::uuid, 'Zanzibar Lunch Box', 'وجبة زنجبار', {{venue}}::uuid) returning id::text`),
  KEEP('variant', `insert into menu_item_variants (item_id, name_en, name_ar, price_iqd, is_default, sort_order)
                   values ({{item}}::uuid, 'Regular', 'عادي', 25000, true, 1) returning id::text`),
];
const CUSTOMER = `'Customer Cedar', '0770 123 4567', 'Cedar street 14'`;
const OPEN = (n: string, driver = 'd1', who = 'cashier') => [
  T(`open_${n}`, who, `select app.delivery_open({{${driver}}}::uuid, ${CUSTOMER}, 'ring twice', {{venue}}::uuid, 'CD-open-${n}')`),
  RES(n, `open_${n}`, 'id'),
  RES(`tab_${n}`, `open_${n}`, 'tab_id'),
];
const ADD = (label: string, n: string, qty = 1) =>
  T(label, 'cashier', `select app.till_add_items({{tab_${n}}}::uuid,
      jsonb_build_array(jsonb_build_object('item_id', {{item}}, 'variant_id', {{variant}}, 'qty', ${qty})), p_idempotency_key => 'CD-${label}')`);
const STEP = (label: string, n: string, step: string, who = 'd1') =>
  T(label, who, `select app.delivery_step({{${n}}}::uuid, '${step}')`);
const PAY = (label: string, n: string, method = 'cash', who = 'd1', key = `CD-pay-${n}`, total: number | string = `{{total_${n}}}::bigint`) =>
  T(label, who, `select app.delivery_pay({{${n}}}::uuid, '${method}', ${total}, '${key}')`);
/** What the phone was shown. */
const TOTAL = (n: string) => KEEP(`total_${n}`, `select (app.delivery_json({{${n}}}::uuid)->>'total_iqd')`);
const PUSHES = (label: string) =>
  Q(label, `select coalesce(jsonb_agg(to_jsonb(o) order by o.created_at, o.id), '[]') from notification_outbox o
             where o.profile_id in ({{d1}}::uuid, {{d2}}::uuid)`);
const TO_DOOR = (n: string, who = 'd1') => [STEP(`way_${n}`, n, 'on_the_way', who), STEP(`there_${n}`, n, 'delivered', who), TOTAL(n)];

interface Delivery {
  id: string; driver_id: string; step: string; paid: boolean; cancelled: boolean; paid_by: string | null;
  total_iqd: number; due_iqd: number; address: string; balance_iqd?: number; items?: Array<{ qty: number; name_en: string }>;
}
const list = (r: Results, label: string) => ok<{ deliveries: Delivery[] }>(r, label).deliveries;

describe.skipIf(!docker)('0479 customer deliveries (rolled-back transactions)', () => {
  it('reaches its driver, moves through the steps and closes paid, once', () => {
    const r = scenario('cd', [
      ...SETUP,
      ...OPEN('a'),
      T('empty', 'd1', `select app.my_deliveries({{venue}}::uuid)`),
      STEP('empty_way', 'a', 'on_the_way'),
      PUSHES('push_before'),
      ADD('add', 'a'), ADD('add_more', 'a'),
      PUSHES('push_after'),
      T('mine', 'd1', `select app.my_deliveries({{venue}}::uuid)`),
      STEP('skip', 'a', 'delivered'),
      STEP('way', 'a', 'on_the_way'), STEP('way_again', 'a', 'on_the_way'),
      TOTAL('a'),
      PAY('pay_early', 'a'),
      STEP('there', 'a', 'delivered'),
      PAY('pay', 'a'), PAY('pay_retry', 'a'), PAY('pay_twice', 'a', 'cash', 'd1', 'CD-other'),
      Q('payments', `select jsonb_agg(jsonb_build_object('amount', amount_iqd, 'method', method, 'held', held_by = {{d1}}::uuid)) from payments where tab_id = {{tab_a}}::uuid`),
      T('cash', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      T('mine_after', 'd1', `select app.my_deliveries({{venue}}::uuid)`),
      T('till', 'cashier', `select app.deliveries_today({{venue}}::uuid)`),
      T('edit_done', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d1}}::uuid, ${CUSTOMER})`),
    ]);
    expect(ok(r, 'open_a')).toMatchObject({ step: 'assigned', paid: false, address: 'Cedar street 14', has_order: false });
    expect(list(r, 'empty')).toEqual([]);
    expect(refused(r, 'empty_way')).toBe('DELIVERY_EMPTY');
    expect(ok(r, 'push_before')).toEqual([]);
    ok(r, 'add'); ok(r, 'add_more');
    const pushes = ok<unknown[]>(r, 'push_after');
    expect(pushes).toHaveLength(1);
    const text = JSON.stringify(pushes);
    expect(text).toContain('delivery_new');
    expect(text).toContain(ok<Delivery>(r, 'open_a').id);
    for (const secret of ['Cedar', '0770', 'ring twice']) expect(text).not.toContain(secret);

    const [mine] = list(r, 'mine');
    expect(mine!.items).toHaveLength(2);
    const total = mine!.total_iqd;
    expect(total).toBeGreaterThanOrEqual(50000);
    expect(mine!.due_iqd).toBe(total);
    expect(refused(r, 'skip')).toBe('INVALID_TRANSITION');
    expect(ok(r, 'way')).toMatchObject({ step: 'on_the_way' });
    expect(ok<Delivery>(r, 'way_again')).toEqual(ok<Delivery>(r, 'way'));
    expect(refused(r, 'pay_early')).toBe('DELIVERY_NOT_DELIVERED');
    expect(ok(r, 'there')).toMatchObject({ step: 'delivered', paid: false });
    for (const label of ['pay', 'pay_retry']) {
      expect(ok(r, label)).toMatchObject({ paid: true, paid_by: 'cash', due_iqd: 0, total_iqd: total, balance_iqd: total });
    }
    expect(r.pay_twice!.ok).toBe(false);
    expect(ok(r, 'payments')).toEqual([{ amount: total, method: 'cash', held: true }]);
    const cash = ok<{ balance_iqd: number; entries: unknown[] }>(r, 'cash');
    expect(cash.balance_iqd).toBe(total);
    expect(cash.entries).toMatchObject([{ kind: 'delivery', delta_iqd: total }]);
    expect(list(r, 'mine_after')).toMatchObject([{ paid: true }]);
    expect(list(r, 'till')).toMatchObject([{ paid: true, step: 'delivered' }]);
    expect(refused(r, 'edit_done')).toBe('DELIVERY_DONE');
  });

  it('is its own driver’s alone, and the till’s RPCs are the till’s', () => {
    const r = scenario('cd', [
      ...SETUP, ...OPEN('a'), ADD('add', 'a'),
      T('others', 'd2', `select app.my_deliveries({{venue}}::uuid)`),
      STEP('other_way', 'a', 'on_the_way', 'd2'),
      STEP('cashier_way', 'a', 'on_the_way', 'cashier'),
      ...TO_DOOR('a'),
      PAY('other_pay', 'a', 'cash', 'd2'),
      PAY('manager_pay', 'a', 'cash', 'manager'),
      T('driver_list', 'd1', `select app.deliveries_today({{venue}}::uuid)`),
      T('driver_open', 'd1', `select app.delivery_open({{d1}}::uuid, ${CUSTOMER}, null, {{venue}}::uuid)`),
      T('driver_save', 'd1', `select app.delivery_save({{tab_a}}::uuid, {{d1}}::uuid, ${CUSTOMER})`),
      T('driver_settle', 'd1', `select app.settle_tab({{tab_a}}::uuid, 'card')`),
      T('driver_read', 'd1', `select to_jsonb(count(*)) from customer_deliveries`),
      T('cashier_mine', 'cashier', `select app.my_deliveries({{venue}}::uuid)`),
      T('drivers', 'cashier', `select app.delivery_drivers({{venue}}::uuid)`),
      Q('ids', `select jsonb_build_array({{d1}}, {{d2}}, {{cashier}})`),
    ]);
    expect(list(r, 'others')).toEqual([]);
    expect(refused(r, 'other_way')).toBe('DELIVERY_NOT_FOUND');
    expect(refused(r, 'cashier_way')).toBe('FORBIDDEN');
    expect(refused(r, 'other_pay')).toBe('DELIVERY_NOT_FOUND');
    for (const l of ['manager_pay', 'driver_list', 'driver_open', 'driver_save', 'driver_settle', 'cashier_mine']) expect(refused(r, l), l).toBe('FORBIDDEN');
    expect(refused(r, 'driver_read')).toMatch(/permission denied/);
    const [d1, d2, cashier] = ok<string[]>(r, 'ids');
    const drivers = ok<{ drivers: Array<{ staff_id: string }> }>(r, 'drivers').drivers.map((d) => d.staff_id);
    expect(drivers).toEqual(expect.arrayContaining([d1, d2]));
    expect(drivers).not.toContain(cashier);
  });

  it('a changed bill is refused; card adds nothing to the driver; one paid at the till collects nothing', () => {
    const r = scenario('cd', [
      ...SETUP, ...OPEN('a'), ADD('add', 'a'), ...TO_DOOR('a'),
      ADD('late', 'a'),
      PAY('changed', 'a'),
      TOTAL('a'),
      PAY('card', 'a', 'card', 'd1', 'CD-card'),
      ...OPEN('b'), ADD('add_b', 'b'), TOTAL('b'),
      T('prepaid', 'cashier', `select app.settle_tab({{tab_b}}::uuid, 'card')`),
      STEP('way_pre', 'b', 'on_the_way'), STEP('there_pre', 'b', 'delivered'),
      PAY('collect', 'b'),
      T('cash', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
    ]);
    ok(r, 'late');
    expect(r.changed).toMatchObject({ ok: false, code: 'TOTAL_CHANGED' });
    expect(ok(r, 'card')).toMatchObject({ paid: true, paid_by: 'card', balance_iqd: 0 });
    ok(r, 'prepaid');
    expect(ok(r, 'there_pre')).toMatchObject({ step: 'delivered', paid: true, due_iqd: 0 });
    expect(r.collect!.ok).toBe(false);
    expect(ok(r, 'cash')).toEqual({ balance_iqd: 0, entries: [] });
  });

  it('another driver starts over and is told; a cancelled bill is cancelled; no merging', () => {
    const r = scenario('cd', [
      ...SETUP, ...OPEN('a'), ADD('add', 'a'), STEP('way', 'a', 'on_the_way'),
      T('same', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d1}}::uuid, 'Customer Cedar', '07701234567', 'Cedar street 15')`),
      T('moved', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d2}}::uuid, ${CUSTOMER})`),
      STEP('old', 'a', 'delivered'),
      T('new', 'd2', `select app.my_deliveries({{venue}}::uuid)`),
      Q('told', `select jsonb_build_object('d1', count(*) filter (where profile_id = {{d1}}::uuid), 'd2', count(*) filter (where profile_id = {{d2}}::uuid)) from notification_outbox`),
      T('not_driver', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{cashier}}::uuid, ${CUSTOMER})`),
      T('no_name', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d2}}::uuid, ' ', '07701234567', 'x')`),
      T('bad_phone', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d2}}::uuid, 'x', '12', 'x')`),
      T('ar_phone', 'cashier', `select app.delivery_save({{tab_a}}::uuid, {{d2}}::uuid, 'x', '٠٧٧٠١٢٣٤٥٦٧', 'x')`),
      ...OPEN('b'), ADD('add_b', 'b'),
      Q('merge', `select jsonb_build_object('a', {{tab_a}}, 'b', {{tab_b}})`),
      X(`do $d$ begin
           update public.tabs set merged_into_tab_id = {{tab_a}}::uuid where id = {{tab_b}}::uuid;
           raise exception 'MERGED';
         exception when others then
           if sqlerrm <> 'DELIVERY_NO_MERGE' then raise; end if;
         end $d$`),
      X(`update tabs set status = 'void' where id = {{tab_b}}::uuid`),
      STEP('way_void', 'b', 'on_the_way'),
      T('mine', 'd1', `select app.my_deliveries({{venue}}::uuid)`),
    ]);
    expect(ok(r, 'same')).toMatchObject({ step: 'on_the_way', address: 'Cedar street 15' });
    expect(ok(r, 'moved')).toMatchObject({ step: 'assigned', on_the_way_at: null });
    expect(refused(r, 'old')).toBe('DELIVERY_NOT_FOUND');
    expect(list(r, 'new')).toHaveLength(1);
    expect(ok(r, 'told')).toEqual({ d1: 1, d2: 1 });
    expect(refused(r, 'not_driver')).toBe('DRIVER_NOT_FOUND');
    expect(refused(r, 'no_name')).toBe('INVALID_ARGUMENT:customer_name');
    expect(refused(r, 'bad_phone')).toBe('INVALID_ARGUMENT:phone');
    ok(r, 'ar_phone');
    expect(refused(r, 'way_void')).toBe('DELIVERY_CANCELLED');
    expect(list(r, 'mine')).toMatchObject([{ cancelled: true }]);
  });

  it('an unpaid one holds the day open; the cash is missing from no drawer', () => {
    const r = scenario('cd', [
      ...SETUP, ...OPEN('a'), ADD('add', 'a'), ...TO_DOOR('a'),
      T('early', 'manager', `select app.close_day(50000, p_venue_id => {{venue}}::uuid)`),
      PAY('pay', 'a'),
      T('boxes', 'manager', `select app.main_cash_day_boxes({{day}}::uuid)`),
      T('close', 'manager', `select app.close_day(50000, p_venue_id => {{venue}}::uuid)`),
      T('mine', 'd1', `select app.my_deliveries({{venue}}::uuid)`),
    ]);
    expect(r.early).toMatchObject({ ok: false, code: 'DAY_OPEN_TABS' });
    ok(r, 'pay');
    for (const b of ok<{ boxes: Array<{ cash_in_iqd: number; net_iqd: number }> }>(r, 'boxes').boxes) expect(b).toMatchObject({ cash_in_iqd: 0, net_iqd: 0 });
    expect(ok(r, 'close')).toMatchObject({ cash_expected_iqd: 50000, cash_variance_iqd: 0 });
    expect(list(r, 'mine')).toMatchObject([{ paid: true }]);
  });
});
