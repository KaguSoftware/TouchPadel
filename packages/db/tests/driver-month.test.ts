/**
 * 0478 + 0479 — one driver's money from end to end, as the club uses it:
 * 130,000 from the safe, a 25,000 delivery paid in cash, a 40,000 receipt the
 * manager corrects to 38,000, the rest handed back, and a day that closes with
 * no gap in the drawer.
 *
 * ONE rolled-back psql transaction (stores-harness.ts).
 */
import { describe, it, expect } from 'vitest';
import { SEED_STAFF_IDS, SEED_TAX_GROUP_STANDARD, stackAvailable } from './helpers';
import { KEEP, MK, Q, RES, T, X, dockerReachable, ok, scenario } from './stores-harness';

const docker = (await stackAvailable()) && dockerReachable();

const BOTH = (label: string) =>
  Q(label, `select jsonb_build_array(app.driver_cash_balance({{venue}}::uuid, {{d1}}::uuid), app.main_cash_balance({{venue}}::uuid))`);
const READING = JSON.stringify({
  supplier_name: 'DM shop', receipt_date: '2026-12-20', total_iqd: 40000,
  lines: [{ text: 'DM thing', qty: 1, line_total_iqd: 40000, flags: [] }],
});

describe.skipIf(!docker)('0478-0479 a driver’s money from end to end (rolled-back transaction)', () => {
  it('safe → driver → delivery → receipt → corrected → handed back → the day closes level', () => {
    const r = scenario('dm', [
      MK('d1', 'driver'),
      T('zero', 'manager', `select app.main_cash_count(0, app.main_cash_balance({{venue}}::uuid), 'test start', p_venue_id => {{venue}}::uuid)`),
      X(`update main_cash_entries set voided_at = now(), voided_by = {{owner}}::uuid, void_reason = 'test start' where venue_id = {{venue}}::uuid and voided_at is null`),
      T('fund', 'manager', `select app.main_cash_move('owner_in', 500000, p_venue_id => {{venue}}::uuid)`),
      X(`update day_sessions set status = 'closed', closed_at = now() where venue_id = {{venue}}::uuid and status <> 'closed'`),
      X(`insert into day_sessions (business_date, opened_by, opening_float_iqd, venue_id)
         values (date '3000-01-01' + (random() * 300000)::int, '${SEED_STAFF_IDS.owner}', 50000, {{venue}}::uuid)`),
      KEEP('cat', `insert into menu_categories (name_en, name_ar, tax_group_id, venue_id, kind)
                   values ('DM food', 'طعام', '${SEED_TAX_GROUP_STANDARD}', {{venue}}::uuid, 'cafe') returning id::text`),
      KEEP('item', `insert into menu_items (category_id, name_en, name_ar, venue_id) values ({{cat}}::uuid, 'DM box', 'وجبة', {{venue}}::uuid) returning id::text`),
      KEEP('variant', `insert into menu_item_variants (item_id, name_en, name_ar, price_iqd, is_default, sort_order)
                       values ({{item}}::uuid, 'Regular', 'عادي', 25000, true, 1) returning id::text`),

      T('give', 'manager', `select app.driver_cash_move({{d1}}::uuid, 'given', 130000, null, {{venue}}::uuid, 'DM-give')`),
      BOTH('given'),
      T('open', 'cashier', `select app.delivery_open({{d1}}::uuid, 'DM guest', '0770 123 4567', 'DM street', null, {{venue}}::uuid, 'DM-open')`),
      RES('dl', 'open', 'id'), RES('tab', 'open', 'tab_id'),
      T('add', 'cashier', `select app.till_add_items({{tab}}::uuid,
          jsonb_build_array(jsonb_build_object('item_id', {{item}}, 'variant_id', {{variant}}, 'qty', 1)), p_idempotency_key => 'DM-add')`),
      T('way', 'd1', `select app.delivery_step({{dl}}::uuid, 'on_the_way')`),
      T('there', 'd1', `select app.delivery_step({{dl}}::uuid, 'delivered')`),
      T('pay', 'd1', `select app.delivery_pay({{dl}}::uuid, 'cash', 25000, 'DM-pay')`),
      BOTH('paid'),
      T('slot', 'd1', `select app.staff_media_slot({{venue}}::uuid, 'receipts', 'jpg')`),
      RES('path', 'slot', 'path'),
      T('create', 'd1', `select app.create_receipt({{venue}}::uuid, {{path}}, 'phone')`),
      RES('rc', 'create', 'id'),
      X(`select app.receipt_begin_reading({{rc}}::uuid)`),
      X(`select app.receipt_store_reading({{rc}}::uuid, '${READING}'::jsonb, 'fake-reader')`),
      T('send', 'd1', `select app.receipt_from_balance({{rc}}::uuid, 40000, 'DM-send')`),
      BOTH('sent'),
      T('confirm', 'manager', `select app.confirm_receipt(p_id => {{rc}}::uuid, p_lines => '[]'::jsonb,
          p_not_stock => (select array_agg(id) from supplier_receipt_lines where receipt_id = {{rc}}::uuid),
          p_paid_from => 'driver', p_paid_iqd => 38000, p_accept_double => true)`),
      BOTH('corrected'),
      T('back', 'manager', `select app.driver_cash_move({{d1}}::uuid, 'handed_back', 117000, null, {{venue}}::uuid, 'DM-back')`),
      BOTH('back_in'),
      T('phone', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      T('close', 'manager', `select app.close_day(50000, p_venue_id => {{venue}}::uuid)`),
    ]);
    // [the driver's balance, the safe]
    expect(ok(r, 'given')).toEqual([130000, 370000]);
    expect(ok(r, 'pay')).toMatchObject({ paid: true, paid_by: 'cash', total_iqd: 25000 });
    expect(ok(r, 'paid')).toEqual([155000, 370000]);
    ok(r, 'send');
    expect(ok(r, 'sent')).toEqual([115000, 370000]);
    ok(r, 'confirm');
    expect(ok(r, 'corrected')).toEqual([117000, 370000]);
    ok(r, 'back');
    expect(ok(r, 'back_in')).toEqual([0, 487000]);
    expect(ok(r, 'phone')).toMatchObject({ balance_iqd: 0 });
    expect(ok(r, 'close')).toMatchObject({ cash_expected_iqd: 50000, cash_variance_iqd: 0 });
  });
});
