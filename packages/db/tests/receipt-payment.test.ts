/**
 * receipt_payment (0472, Majed 2026-12-29): a scanned receipt goes into stock
 * AND comes out of the safe, once, together, and can be taken back.
 *
 *   * the confirm writes stock and one safe row (source receipt) in one
 *     transaction; the safe may go below zero; a retry by key pays once; a
 *     refusal (a store being counted) leaves neither;
 *   * every read line is booked or said not to be stock, or the confirm is
 *     refused with how many are left;
 *   * bank, later (owed, then app.pay_receipt), already paid; a receipt of
 *     which nothing is stock still pays;
 *   * the same paper again, the driver's typed purchase and a payment typed on
 *     the Safe page are each noticed, and only the manager's yes passes;
 *   * and a purchase received after its receipt was scanned says so (0474);
 *   * the undo takes stock and money back together: what is left, what was
 *     used, and nothing of an item counted since;
 *   * a station older than 0472 (no p_paid_from) still books stock, and that
 *     receipt waits as unpaid;
 *   * a driver sees neither the safe nor any price but their own paper's.
 *
 * HOW. The receipts.test.ts harness: one rolled-back psql transaction per
 * scenario. Without docker on PATH the suite skips itself.
 */
import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { stackAvailable, SEED_STAFF_IDS, VENUE_A_ID } from './helpers';

const up = await stackAvailable();
const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_touchpadel';

function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 },
  ).trim();
}
function dockerReachable(): boolean {
  try {
    return psql('select 1') === '1';
  } catch {
    return false;
  }
}
const docker = up && dockerReachable();

const OTHER_VENUE = '00000000-0000-4000-8000-00000000c4c4';

// ── the in-transaction harness (as shopping-purchases.test.ts) ─────────────
const PRELUDE = `
create temp table out (seq serial, label text unique, res jsonb);
create temp table vars (name text primary key, val text);
insert into vars values
  ('owner', '${SEED_STAFF_IDS.owner}'), ('manager', '${SEED_STAFF_IDS.manager}'),
  ('cashier', '${SEED_STAFF_IDS.cashier}'), ('venue', '${VENUE_A_ID}');

create function pg_temp.sub(p_sql text) returns text language plpgsql as $f$
declare r record; v text := p_sql;
begin
  for r in select name, val from pg_temp.vars order by length(name) desc loop
    v := replace(v, '{{' || r.name || '}}', quote_literal(r.val));
  end loop;
  if v ~ '\\{\\{[a-z0-9_]+\\}\\}' then raise exception 'unbound variable in: %', v; end if;
  return v;
end $f$;

create function pg_temp.t(p_label text, p_who text, p_sql text) returns void language plpgsql as $f$
declare v_uid text; v_sql text := pg_temp.sub(p_sql); v_res jsonb; v_msg text; v_hint text;
begin
  select val into v_uid from pg_temp.vars where name = p_who;
  if v_uid is null then raise exception 'unknown principal %', p_who; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute v_sql into v_res;
    reset role;
    insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', true, 'data', v_res));
  exception when others then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
    reset role;
    insert into pg_temp.out(label, res)
    values (p_label, jsonb_build_object('ok', false, 'code', v_msg, 'hint', nullif(v_hint, '')));
  end;
end $f$;

-- As the edge function: the service role, no user.
create function pg_temp.svc(p_label text, p_sql text) returns void language plpgsql as $f$
declare v_sql text := pg_temp.sub(p_sql); v_res jsonb; v_msg text; v_hint text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'service_role')::text, true);
  set local role service_role;
  begin
    execute v_sql into v_res;
    reset role;
    insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', true, 'data', v_res));
  exception when others then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
    reset role;
    insert into pg_temp.out(label, res)
    values (p_label, jsonb_build_object('ok', false, 'code', v_msg, 'hint', nullif(v_hint, '')));
  end;
end $f$;

create function pg_temp.q(p_label text, p_sql text) returns void language plpgsql as $f$
declare v jsonb;
begin
  execute pg_temp.sub(p_sql) into v;
  insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', true, 'data', v));
end $f$;

create function pg_temp.keep(p_name text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  execute pg_temp.sub(p_sql) into v;
  if v is null then raise exception 'keep %: no value', p_name; end if;
  insert into pg_temp.vars values (p_name, v) on conflict (name) do update set val = excluded.val;
end $f$;

create function pg_temp.mk(p_name text, p_role staff_role) returns void language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, email, raw_user_meta_data, aud, role)
  values (v, 'rp-' || p_name || '-' || v || '@test.touch.local', '{}', 'authenticated', 'authenticated');
  insert into staff (id, display_name, role, is_active) values (v, 'RC ' || p_name, p_role, true);
  insert into pg_temp.vars values (p_name, v::text);
end $f$;

-- A stock ingredient of venue A, created as postgres (before any call).
create function pg_temp.ing(p_name text, p_en text, p_ar text, p_unit stock_unit) returns void
language plpgsql as $f$
declare v uuid;
begin
  insert into ingredients (kind, name_en, name_ar, unit, is_active, venue_id, pack_size, pack_cost_iqd)
  values ('purchased', p_en, p_ar, p_unit, true, '${VENUE_A_ID}', 1000, 12000)
  returning id into v;
  insert into pg_temp.vars values (p_name, v::text);
end $f$;

select pg_temp.mk('drv', 'driver');
select pg_temp.ing('milk', 'Qarmat Long Life Milk', 'حليب قرمط طويل الأمد', 'ml');
select pg_temp.ing('beans', 'Roasted Zanzibari Beans', 'بن زنجباري محمص', 'g');
select pg_temp.ing('cups', 'Zanzibar Paper Cups', 'أكواب ورقية زنجبار', 'pc');
insert into suppliers (venue_id, name) values ('${VENUE_A_ID}', 'Qarmat Dairy Traders');
insert into vars select 'dairy', id::text from suppliers
  where venue_id = '${VENUE_A_ID}' and name = 'Qarmat Dairy Traders';

-- A branch nobody here works at (inactive), with one receipt of its own.
insert into venues (id, slug, name_en, name_ar, is_active)
values ('${OTHER_VENUE}', 'rp-other-venue', 'RP other', 'فرع آخر', false);
insert into supplier_receipts (venue_id, storage_path, source, uploaded_by)
values ('${OTHER_VENUE}', '${OTHER_VENUE}/receipts/rp-other.jpg', 'phone', '${SEED_STAFF_IDS.owner}');
insert into vars select 'other_receipt', id::text from supplier_receipts
  where storage_path = '${OTHER_VENUE}/receipts/rp-other.jpg';
`;

interface Outcome {
  ok: boolean;
  data?: unknown;
  code?: string;
  hint?: string | null;
}
type Results = Record<string, Outcome>;

function scenario(body: string[]): Results {
  const raw = psql(
    `begin;\n${PRELUDE}\n${body.join('\n')}\n` +
      `select label || E'\\t' || res::text from pg_temp.out order by seq;\nrollback;\n`,
  );
  const results: Results = {};
  for (const line of raw.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    results[line.slice(0, tab)] = JSON.parse(line.slice(tab + 1)) as Outcome;
  }
  return results;
}

const T = (label: string, who: string, sql: string) => `select pg_temp.t('${label}', '${who}', $q$${sql}$q$);`;
const SVC = (label: string, sql: string) => `select pg_temp.svc('${label}', $q$${sql}$q$);`;
const Q = (label: string, sql: string) => `select pg_temp.q('${label}', $q$${sql}$q$);`;
const KEEP = (name: string, sql: string) => `select pg_temp.keep('${name}', $q$${sql}$q$);`;
const RES = (name: string, label: string, path: string) =>
  KEEP(name, `select res #>> '{data,${path}}' from pg_temp.out where label = '${label}'`);

/** Mint a receipts slot as `who` and keep its path as `name`. */
const SLOT = (name: string, who: string, folder = 'receipts') => [
  T(`slot_${name}`, who, `select app.staff_media_slot({{venue}}, '${folder}', 'jpg')`),
  RES(name, `slot_${name}`, 'path'),
];
const VOID = (sql: string) => `select 'true'::jsonb from (select ${sql}) x`;

function ok<T>(r: Results, label: string): T {
  const o = r[label];
  expect(o, `no result for ${label}`).toBeDefined();
  expect(o!.ok, `${label}: ${o!.code ?? ''} ${o!.hint ?? ''}`).toBe(true);
  return o!.data as T;
}
function refused(r: Results, label: string): string {
  const o = r[label];
  expect(o, `no result for ${label}`).toBeDefined();
  expect(o!.ok, `${label} was expected to fail`).toBe(false);
  return o!.hint ? `${o!.code}:${o!.hint}` : o!.code!;
}

/** Photograph and read one paper: its id is kept as `rc_<n>`. */
const PAPER = (n: string, reading: object, who = 'manager') => [
  ...SLOT(`p_${n}`, who),
  T(`create_${n}`, who, `select app.create_receipt({{venue}}, {{p_${n}}}, '${who === 'drv' ? 'phone' : 'operator'}')`),
  RES(`rc_${n}`, `create_${n}`, 'id'),
  SVC(`begin_${n}`, `select app.receipt_begin_reading({{rc_${n}}})`),
  SVC(`store_${n}`, `select app.receipt_store_reading({{rc_${n}}}, '${JSON.stringify(reading)}', 'fake-reader')`),
];
const LINE = (n: string, no: number) =>
  `(select id from supplier_receipt_lines where receipt_id = {{rc_${n}}}::uuid and line_no = ${no})`;

/** A café delivery: milk, beans, and the seller's delivery fee. 24,000 + 40,000 + 3,000. */
const CAFE = {
  supplier_name: 'Qarmat Dairy',
  receipt_date: '2026-12-20',
  total_iqd: 67000,
  lines: [
    { text: 'حليب قرمط طويل الأمد', qty: 12, unit: 'لتر', line_total_iqd: 24000, flags: [] },
    { text: 'بن زنجباري محمص', qty: 2, unit: 'كيلو', line_total_iqd: 40000, flags: [] },
    { text: 'أجرة توصيل', qty: 1, line_total_iqd: 3000, flags: [] },
  ],
};
const STOCK = (n: string) => `jsonb_build_array(
    jsonb_build_object('line_id', ${LINE(n, 1)}, 'ingredient_id', {{milk}}, 'qty_received', 12000, 'unit_cost_iqd', 2),
    jsonb_build_object('line_id', ${LINE(n, 2)}, 'ingredient_id', {{beans}}, 'qty_received', 2000, 'unit_cost_iqd', 20))`;
const CONFIRM = (n: string, more: string) =>
  `select app.confirm_receipt(p_id => {{rc_${n}}}, p_lines => ${STOCK(n)}, p_not_stock => array[${LINE(n, 3)}], ${more})`;

const SAFE = (label: string) => Q(label, `select to_jsonb(app.main_cash_balance({{venue}}))`);
const ON_HAND = (label: string, ing: string) =>
  Q(label, `select jsonb_build_object('on_hand', on_hand, 'ledger', theoretical) from v_ingredient_on_hand where ingredient_id = {{${ing}}}::uuid`);
/** The last prices on the open paper, for the milk and beans made here: the seeded stock has prices too. */
const OURS = Q('ours', `select jsonb_build_array({{milk}}, {{beans}})`);
const lastCosts = (r: Results, label: string) => {
  const all = ok<{ last_costs: Record<string, { cost: number }> }>(r, label).last_costs;
  return ok<string[]>(r, 'ours').flatMap((id) => (all[id] ? [all[id].cost] : []));
};
const PAYMENTS = (label: string, n: string) =>
  Q(label, `select coalesce(jsonb_agg(jsonb_build_object('amount', amount_iqd, 'delta', delta_iqd, 'from', paid_from,
              'category', category, 'payee', payee, 'voided', voided_at is not null, 'why', void_reason) order by logged_at), '[]')
              from main_cash_entries where source = 'receipt' and source_id = {{rc_${n}}}::uuid`);

describe.skipIf(!docker)('a receipt and the safe (rolled-back transactions)', () => {
  it('the driver photographs, the manager confirms: stock goes up and the safe goes down, once', () => {
    const r = scenario([
      T('fund', 'manager', `select app.main_cash_move('owner_in', 100000)`),
      ...PAPER('a', CAFE, 'drv'),
      T('detail_drv', 'drv', `select app.receipt_detail({{rc_a}})`),
      T('detail_mgr', 'manager', `select app.receipt_detail({{rc_a}})`),
      T('left', 'manager', `select app.confirm_receipt(p_id => {{rc_a}}, p_lines => ${STOCK('a')}, p_paid_from => 'safe')`),
      SAFE('safe_after_refusal'),
      T('both', 'manager', `select app.confirm_receipt(p_id => {{rc_a}}, p_lines => ${STOCK('a')},
          p_not_stock => array[${LINE('a', 1)}, ${LINE('a', 3)}], p_paid_from => 'safe')`),
      T('confirm_drv', 'drv', CONFIRM('a', `p_paid_from => 'safe'`)),
      T('confirm', 'manager', CONFIRM('a', `p_supplier_id => {{dairy}}, p_paid_from => 'safe', p_idempotency_key => 'RP-1'`)),
      T('retry', 'manager', CONFIRM('a', `p_paid_from => 'safe', p_idempotency_key => 'RP-1'`)),
      T('again', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      T('pay_again', 'manager', `select app.pay_receipt({{rc_a}}, 'safe')`),
      SAFE('safe'),
      PAYMENTS('rows', 'a'),
      ON_HAND('milk', 'milk'),
      ON_HAND('beans', 'beans'),
      Q('fee', `select to_jsonb(l) from supplier_receipt_lines l where l.id = ${LINE('a', 3)}`),
      T('overview', 'manager', `select app.main_cash_overview({{venue}})`),
      KEEP('entry', `select id::text from main_cash_entries where source_id = {{rc_a}}::uuid`),
      T('void_by_hand', 'manager', `select app.main_cash_void({{entry}}, 'x')`),
      T('booked', 'manager', `select app.receipts_booked({{venue}})`),
      T('booked_drv', 'drv', `select app.receipts_booked({{venue}})`),
    ]);
    const drv = ok<Record<string, unknown>>(r, 'detail_drv');
    for (const k of ['safe_balance_iqd', 'last_costs', 'doubles', 'paid_from']) expect(drv, k).not.toHaveProperty(k);
    expect(ok(r, 'detail_mgr')).toMatchObject({ safe_balance_iqd: 100000, doubles: [], last_costs: {} });
    expect(refused(r, 'left')).toBe('RECEIPT_LINES_LEFT:1');
    expect(ok(r, 'safe_after_refusal')).toBe(100000);
    expect(refused(r, 'both')).toBe('INVALID_ARGUMENT:lines');
    expect(refused(r, 'confirm_drv')).toBe('FORBIDDEN');

    const done = ok<{ delivery_id: string; batch_ids: string[] }>(r, 'confirm');
    expect(done).toMatchObject({ paid_from: 'safe', safe_balance_iqd: 33000 });
    expect(done.batch_ids).toHaveLength(2);
    expect(ok(r, 'retry')).toMatchObject({ delivery_id: done.delivery_id, duplicate: true });
    expect(refused(r, 'again')).toBe('RECEIPT_ALREADY_DONE');
    expect(refused(r, 'pay_again')).toBe('RECEIPT_ALREADY_PAID');
    // The whole paper is paid, the delivery fee with it.
    expect(ok(r, 'safe')).toBe(33000);
    expect(ok(r, 'rows')).toEqual([
      { amount: 67000, delta: -67000, from: 'safe', category: 'supplier', payee: 'Qarmat Dairy Traders', voided: false, why: null },
    ]);
    expect(ok(r, 'milk')).toEqual({ on_hand: 12000, ledger: 12000 });
    expect(ok(r, 'beans')).toEqual({ on_hand: 2000, ledger: 2000 });
    expect(ok(r, 'fee')).toMatchObject({ not_stock: true, ingredient_id: null });
    const entries = ok<{ entries: { source: string; amount_iqd: number }[] }>(r, 'overview').entries;
    expect(entries.find((e) => e.source === 'receipt')).toMatchObject({ amount_iqd: 67000, payee: 'Qarmat Dairy Traders' });
    expect(refused(r, 'void_by_hand')).toBe('MAIN_CASH_LINKED:receipt');
    expect(ok<{ receipts: unknown[] }>(r, 'booked').receipts[0]).toMatchObject({ paid_from: 'safe', owed: false, total_iqd: 67000, line_count: 2 });
    expect(refused(r, 'booked_drv')).toBe('FORBIDDEN');
  });

  it('the safe may go below zero; bank, later and already paid each say so', () => {
    const at = (day: string, total: number) => ({ ...CAFE, receipt_date: day, total_iqd: total });
    const r = scenario([
      ...PAPER('a', at('2026-12-01', 67000)),
      T('safe', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      ...PAPER('b', at('2026-12-02', 67100)),
      T('bank', 'manager', CONFIRM('b', `p_paid_from => 'bank', p_paid_iqd => 65000`)),
      PAYMENTS('bank_rows', 'b'),
      ...PAPER('c', at('2026-12-03', 67200)),
      T('later', 'manager', CONFIRM('c', `p_paid_from => 'later'`)),
      PAYMENTS('later_rows', 'c'),
      T('owed', 'manager', `select app.receipts_booked({{venue}})`),
      T('pay_cashier', 'cashier', `select app.pay_receipt({{rc_c}}, 'safe')`),
      T('pay_odd', 'manager', `select app.pay_receipt({{rc_c}}, 'later')`),
      T('pay', 'manager', `select app.pay_receipt({{rc_c}}, 'safe', null, 'RP-PAY')`),
      T('pay_retry', 'manager', `select app.pay_receipt({{rc_c}}, 'safe', null, 'RP-PAY')`),
      T('pay_twice', 'manager', `select app.pay_receipt({{rc_c}}, 'safe')`),
      PAYMENTS('paid_rows', 'c'),
      ...PAPER('d', at('2026-12-04', 67300)),
      T('already', 'manager', CONFIRM('d', `p_paid_from => 'already'`)),
      PAYMENTS('already_rows', 'd'),
      ...PAPER('e', { ...at('2026-12-05', 0), total_iqd: undefined }),
      T('no_amount', 'manager', CONFIRM('e', `p_paid_from => 'safe'`)),
      T('zero', 'manager', CONFIRM('e', `p_paid_from => 'safe', p_paid_iqd => 0`)),
      T('odd', 'manager', CONFIRM('e', `p_paid_from => 'pocket', p_paid_iqd => 5`)),
      SAFE('balance'),
    ]);
    expect(ok(r, 'safe')).toMatchObject({ safe_balance_iqd: -67000 });
    expect(ok(r, 'bank')).toMatchObject({ paid_from: 'bank', safe_balance_iqd: -67000 });
    expect(ok(r, 'bank_rows')).toMatchObject([{ amount: 65000, delta: 0, from: 'bank' }]);
    expect(ok(r, 'later')).toMatchObject({ paid_from: 'later', safe_balance_iqd: null });
    expect(ok(r, 'later_rows')).toEqual([]);
    const owed = ok<{ receipts: { owed: boolean; total_iqd: number }[] }>(r, 'owed').receipts;
    expect(owed[0]).toMatchObject({ owed: true, total_iqd: 67200, paid_from: 'later' });
    expect(owed.filter((x) => x.owed)).toHaveLength(1);
    expect(refused(r, 'pay_cashier')).toBe('FORBIDDEN');
    expect(refused(r, 'pay_odd')).toBe('INVALID_ARGUMENT:paid_from');
    expect(ok(r, 'pay')).toMatchObject({ paid_from: 'safe', safe_balance_iqd: -134200 });
    expect(ok(r, 'pay_retry')).toMatchObject({ duplicate: true });
    expect(refused(r, 'pay_twice')).toBe('RECEIPT_ALREADY_PAID');
    expect(ok(r, 'paid_rows')).toMatchObject([{ amount: 67200, delta: -67200 }]);
    expect(ok(r, 'already')).toMatchObject({ paid_from: 'already' });
    expect(ok(r, 'already_rows')).toEqual([]);
    expect(refused(r, 'no_amount')).toBe('INVALID_AMOUNT:paid');
    expect(refused(r, 'zero')).toBe('INVALID_AMOUNT:paid');
    expect(refused(r, 'odd')).toBe('INVALID_ARGUMENT:paid_from');
    expect(ok(r, 'balance')).toBe(-134200);
  });

  it('nothing for stock still pays; a store being counted books and pays nothing', () => {
    const r = scenario([
      ...PAPER('gas', { total_iqd: 8000, lines: [{ text: 'اسطوانة غاز', qty: 1, line_total_iqd: 8000, flags: [] }] }),
      T('empty_old', 'manager', `select app.confirm_receipt({{rc_gas}}, '[]')`),
      T('empty_left', 'manager', `select app.confirm_receipt(p_id => {{rc_gas}}, p_lines => '[]', p_paid_from => 'safe')`),
      T('gas', 'manager', `select app.confirm_receipt(p_id => {{rc_gas}}, p_lines => '[]', p_not_stock => array[${LINE('gas', 1)}], p_paid_from => 'safe')`),
      Q('gas_row', `select to_jsonb(x) from (select status, delivery_id, paid_iqd from supplier_receipts where id = {{rc_gas}}::uuid) x`),
      T('undo_gas', 'manager', `select app.undo_receipt({{rc_gas}}, 'wrong amount')`),
      SAFE('safe_back'),
      ...PAPER('a', CAFE),
      Q('counting', `insert into stock_counts (counted_by, venue_id, location) values ({{manager}}::uuid, {{venue}}::uuid, 'cafe') returning 'true'::jsonb`),
      T('counted', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      SAFE('safe'),
      PAYMENTS('rows', 'a'),
    ]);
    expect(refused(r, 'empty_old')).toBe('EMPTY_DELIVERY');
    expect(refused(r, 'empty_left')).toBe('EMPTY_DELIVERY');
    expect(ok(r, 'gas')).toMatchObject({ delivery_id: null, batch_ids: [], safe_balance_iqd: -8000 });
    expect(ok(r, 'gas_row')).toEqual({ status: 'confirmed', delivery_id: null, paid_iqd: 8000 });
    expect(ok(r, 'undo_gas')).toMatchObject({ status: 'read', left_as_counted: 0 });
    expect(ok(r, 'safe_back')).toBe(0);
    expect(refused(r, 'counted')).toBe('STORE_BEING_COUNTED:cafe');
    expect(ok(r, 'safe')).toBe(0);
    expect(ok(r, 'rows')).toEqual([]);
  });

  it('the same money twice is noticed: the paper again, the driver\'s purchase, a payment typed by hand', () => {
    const r = scenario([
      ...PAPER('a', CAFE),
      ...PAPER('b', CAFE),
      T('waiting', 'manager', `select app.receipt_detail({{rc_a}})`),
      // Another copy still waiting never blocks the first one.
      T('first', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      T('seen', 'manager', `select app.receipt_detail({{rc_b}})`),
      T('second', 'manager', CONFIRM('b', `p_paid_from => 'safe'`)),
      ON_HAND('milk_once', 'milk'),
      T('second_yes', 'manager', CONFIRM('b', `p_paid_from => 'safe', p_accept_double => true`)),
      // The daily milk: same supplier and price, the next day's date, not a copy.
      ...PAPER('next', { ...CAFE, receipt_date: '2026-12-21' }),
      Q('older', `update supplier_receipts set created_at = created_at - interval '1 day' where id in ({{rc_a}}::uuid, {{rc_b}}::uuid) returning 'true'::jsonb`),
      T('next_day', 'manager', CONFIRM('next', `p_paid_from => 'safe'`)),
      // Another supplier's paper of the same amount and day is not a copy either.
      Q('sup2', `insert into suppliers (venue_id, name) values ({{venue}}::uuid, 'Xq Packaging House') returning 'true'::jsonb`),
      ...PAPER('other', { ...CAFE, supplier_name: 'Xq Packaging House' }),
      T('other_sup', 'manager', CONFIRM('other', `p_paid_from => 'safe'`)),

      ...PAPER('bought', { ...CAFE, receipt_date: '2026-12-10', total_iqd: 51000 }),
      Q('purchase', `insert into purchases (venue_id, staff_id, bought_at, shop_name, total_iqd)
                     values ({{venue}}::uuid, {{drv}}::uuid, now(), 'Corner shop', 51000) returning 'true'::jsonb`),
      T('bought_seen', 'manager', `select app.receipt_detail({{rc_bought}})`),
      T('bought', 'manager', CONFIRM('bought', `p_paid_from => 'safe'`)),

      ...PAPER('typed', { ...CAFE, receipt_date: '2026-12-11', total_iqd: 52000 }),
      T('by_hand', 'manager', `select app.main_cash_pay(52000, 'supplier', 'Milk man', 'safe')`),
      T('typed', 'manager', CONFIRM('typed', `p_paid_from => 'safe'`)),
      T('typed_already', 'manager', CONFIRM('typed', `p_paid_from => 'already', p_accept_double => true`)),
    ]);
    const kinds = (label: string) =>
      ok<{ doubles: { kind: string; booked: boolean; total_iqd: number }[] }>(r, label).doubles.map((d) => [d.kind, d.booked, d.total_iqd]);
    expect(kinds('waiting')).toEqual([['receipt', false, 67000]]);
    ok(r, 'first');
    expect(kinds('seen')).toEqual([['receipt', true, 67000]]);
    expect(refused(r, 'second')).toBe('RECEIPT_LOOKS_DOUBLE');
    expect(ok(r, 'milk_once')).toMatchObject({ on_hand: 12000 });
    ok(r, 'second_yes');
    ok(r, 'next_day');
    ok(r, 'other_sup');
    expect(kinds('bought_seen')).toEqual([['purchase', true, 51000]]);
    expect(refused(r, 'bought')).toBe('RECEIPT_LOOKS_DOUBLE');
    expect(refused(r, 'typed')).toBe('RECEIPT_LOOKS_DOUBLE');
    ok(r, 'typed_already');
  });

  it('a purchase whose receipt was scanned first says so, and closes without a second delivery (0474)', () => {
    const LIST = `select app.purchases_to_receive()`;
    // It returns nothing, so its answer is given a value.
    const ACK = `select to_jsonb(app.acknowledge_purchase_line((select id from purchase_lines where qty = 12000 and price_iqd = 67000)) is not null)`;
    const r = scenario([
      ...PAPER('a', CAFE),
      Q('purchase', `insert into purchases (venue_id, staff_id, bought_at, shop_name, total_iqd)
                     values ({{venue}}::uuid, {{drv}}::uuid, now(), 'Xq Milk House', 67000) returning 'true'::jsonb`),
      Q('pline', `insert into purchase_lines (purchase_id, ingredient_id, qty, price_iqd)
                  select p.id, {{milk}}::uuid, 12000, 67000 from purchases p where p.shop_name = 'Xq Milk House' returning 'true'::jsonb`),
      T('before', 'manager', LIST),
      T('ack_early', 'manager', ACK),
      T('confirm', 'manager', CONFIRM('a', `p_paid_from => 'safe', p_accept_double => true`)),
      T('after', 'manager', LIST),
      T('ack', 'manager', ACK),
      ON_HAND('milk_after', 'milk'),
      Q('status', `select to_jsonb(status) from purchases where shop_name = 'Xq Milk House'`),
    ]);
    const mine = (label: string) =>
      ok<{ purchases: { shop_name: string; doubles: { kind: string; total_iqd: number }[] }[] }>(r, label).purchases.find((p) => p.shop_name === 'Xq Milk House');
    expect(mine('before')?.doubles).toEqual([]);
    expect(refused(r, 'ack_early')).toBe('INVALID_ARGUMENT:line');
    ok(r, 'confirm');
    expect(mine('after')?.doubles).toMatchObject([{ kind: 'receipt', total_iqd: 67000 }]);
    ok(r, 'ack');
    expect(ok(r, 'milk_after')).toMatchObject({ on_hand: 12000 });
    expect(ok(r, 'status')).toBe('done');
  });

  it('an undo takes the stock and the money back together, and the receipt can be booked right', () => {
    const r = scenario([
      T('fund', 'manager', `select app.main_cash_move('owner_in', 200000)`),
      // 5,000 ml of milk on the shelf before.
      T('before', 'manager', `select app.receive_delivery(jsonb_build_array(jsonb_build_object('ingredient_id', {{milk}}, 'qty_received', 5000, 'unit_cost_iqd', 1.8)))`),
      ...PAPER('a', CAFE),
      T('confirm', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      // The bar uses 6,000 ml: the 5,000 there before, and 1,000 of the receipt's.
      Q('used', `select to_jsonb(app.consume_fefo_at('cafe', {{milk}}::uuid, 6000, 'sale_consumption'))`),
      ON_HAND('milk_used', 'milk'),
      T('no_reason', 'manager', `select app.undo_receipt({{rc_a}}, '  ')`),
      T('cashier', 'cashier', `select app.undo_receipt({{rc_a}}, 'x')`),
      T('undo', 'manager', `select app.undo_receipt({{rc_a}}, 'wrong quantities', 'check', 'RP-UNDO')`),
      T('undo_retry', 'manager', `select app.undo_receipt({{rc_a}}, 'wrong quantities', 'check', 'RP-UNDO')`),
      T('undo_twice', 'manager', `select app.undo_receipt({{rc_a}}, 'again')`),
      SAFE('safe_back'),
      PAYMENTS('voided', 'a'),
      ON_HAND('milk_back', 'milk'),
      ON_HAND('beans_back', 'beans'),
      OURS,
      T('open_again', 'manager', `select app.receipt_detail({{rc_a}})`),
      T('today', 'manager', `select app.stock_today({{venue}})`),
      T('rebook', 'manager', CONFIRM('a', `p_paid_from => 'bank'`)),
      PAYMENTS('rows', 'a'),
      ON_HAND('beans_again', 'beans'),
      T('undo_aside', 'manager', `select app.undo_receipt({{rc_a}}, 'not ours', 'aside')`),
      Q('aside', `select to_jsonb(x) from (select status, rejected_reason, delivery_id, paid_from from supplier_receipts where id = {{rc_a}}::uuid) x`),
      Q('audit', `select to_jsonb(count(*)) from audit_log where action = 'receipt.undo' and entity_id = {{rc_a}} and at = now()`),
    ]);
    expect(ok(r, 'milk_used')).toEqual({ on_hand: 11000, ledger: 11000 });
    expect(refused(r, 'no_reason')).toBe('REASON_REQUIRED');
    expect(refused(r, 'cashier')).toBe('FORBIDDEN');
    expect(ok(r, 'undo')).toMatchObject({ status: 'read', left_as_counted: 0, safe_balance_iqd: 200000 });
    expect(ok(r, 'undo_retry')).toMatchObject({ duplicate: true });
    expect(refused(r, 'undo_twice')).toBe('RECEIPT_NOT_BOOKED');
    expect(ok(r, 'safe_back')).toBe(200000);
    expect(ok(r, 'voided')).toMatchObject([{ amount: 67000, voided: true, why: 'wrong quantities' }]);
    // 5,000 before, 6,000 used, the receipt never came: 1,000 short, on the ledger.
    expect(ok(r, 'milk_back')).toEqual({ on_hand: 0, ledger: -1000 });
    expect(ok(r, 'beans_back')).toEqual({ on_hand: 0, ledger: 0 });
    expect(ok(r, 'open_again')).toMatchObject({ status: 'read', delivery_id: null, paid_from: null });
    // The undone price is no longer the last one paid; the older delivery's is.
    expect(lastCosts(r, 'open_again')).toEqual([1.8]);
    expect(ok<{ logs: unknown[] }>(r, 'today').logs).toHaveLength(1);
    ok(r, 'rebook');
    expect(ok(r, 'rows')).toMatchObject([{ voided: true, from: 'safe' }, { voided: false, from: 'bank' }]);
    expect(ok(r, 'beans_again')).toEqual({ on_hand: 2000, ledger: 2000 });
    expect(ok(r, 'undo_aside')).toMatchObject({ status: 'rejected' });
    expect(ok(r, 'aside')).toEqual({ status: 'rejected', rejected_reason: 'not ours', delivery_id: null, paid_from: null });
    expect(ok(r, 'audit')).toBe(2);
  });

  it('stock counted since the receipt is left as counted, and the receipt is only set aside', () => {
    const r = scenario([
      ...PAPER('a', CAFE),
      T('confirm', 'manager', CONFIRM('a', `p_paid_from => 'safe'`)),
      Q('count', `with c as (insert into stock_counts (counted_by, venue_id, location, finalized_at)
                    values ({{manager}}::uuid, {{venue}}::uuid, 'cafe', now() + interval '1 second') returning id)
                  insert into stock_count_lines (count_id, ingredient_id, theoretical_qty, counted_qty)
                  select id, {{milk}}::uuid, 12000, 12000 from c returning 'true'::jsonb`),
      T('to_check', 'manager', `select app.undo_receipt({{rc_a}}, 'wrong')`),
      SAFE('still_paid'),
      T('to_aside', 'manager', `select app.undo_receipt({{rc_a}}, 'wrong', 'aside')`),
      ON_HAND('milk', 'milk'),
      ON_HAND('beans', 'beans'),
      SAFE('safe'),
    ]);
    ok(r, 'confirm');
    expect(refused(r, 'to_check')).toBe('RECEIPT_COUNTED_SINCE:1');
    expect(ok(r, 'still_paid')).toBe(-67000);
    expect(ok(r, 'to_aside')).toMatchObject({ status: 'rejected', left_as_counted: 1 });
    expect(ok(r, 'milk')).toMatchObject({ on_hand: 12000 });
    expect(ok(r, 'beans')).toMatchObject({ on_hand: 0 });
    expect(ok(r, 'safe')).toBe(0);
  });

  it('a station older than 0472 still books stock, and the receipt waits as unpaid', () => {
    const r = scenario([
      ...PAPER('a', CAFE),
      T('old', 'manager', `select app.confirm_receipt({{rc_a}}, ${STOCK('a')}, null, null, 'cafe', 'RP-OLD')`),
      SAFE('safe'),
      T('booked', 'manager', `select app.receipts_booked({{venue}})`),
      T('pay', 'manager', `select app.pay_receipt({{rc_a}}, 'safe')`),
      OURS,
      T('last', 'manager', `select app.receipt_detail({{rc_a}})`),
      T('undo_other', 'manager', `select app.undo_receipt({{other_receipt}}, 'x')`),
      T('pay_other', 'manager', `select app.pay_receipt({{other_receipt}}, 'safe')`),
    ]);
    expect(ok(r, 'old')).toMatchObject({ paid_from: null });
    expect(ok(r, 'safe')).toBe(0);
    expect(ok<{ receipts: unknown[] }>(r, 'booked').receipts[0]).toMatchObject({ owed: true, paid_from: null, total_iqd: 67000 });
    expect(ok(r, 'pay')).toMatchObject({ safe_balance_iqd: -67000 });
    expect(lastCosts(r, 'last')).toEqual([2, 20]);
    expect(refused(r, 'undo_other')).toBe('RECEIPT_NOT_FOUND');
    expect(refused(r, 'pay_other')).toBe('RECEIPT_NOT_FOUND');
  });

  it('Touch Shop products on a mixed receipt go to the shop store, and come back out with it', () => {
    const r = scenario([
      ...PAPER('a', CAFE),
      Q('retail', `update ingredients set kind = 'retail', unit = 'pc' where id = {{cups}}::uuid returning 'true'::jsonb`),
      T('mixed', 'manager', `select app.confirm_receipt(p_id => {{rc_a}}, p_lines => ${STOCK('a')}
          || jsonb_build_array(jsonb_build_object('line_id', ${LINE('a', 3)}, 'ingredient_id', {{cups}}, 'qty_received', 3, 'unit_cost_iqd', 1000)),
          p_paid_from => 'safe')`),
      Q('stores', `select jsonb_object_agg(ingredient_id, location) from stock_batches
                    where ingredient_id in ({{cups}}::uuid, {{milk}}::uuid) and qty_remaining > 0`),
      KEEP('cups_id', `select {{cups}}`),
      T('undo', 'manager', `select app.undo_receipt({{rc_a}}, 'wrong')`),
      ON_HAND('cups', 'cups'),
      ON_HAND('milk', 'milk'),
    ]);
    expect(ok<{ batch_ids: string[] }>(r, 'mixed').batch_ids).toHaveLength(3);
    expect(Object.values(ok<Record<string, string>>(r, 'stores')).sort()).toEqual(['cafe', 'shop']);
    ok(r, 'undo');
    expect(ok(r, 'cups')).toEqual({ on_hand: 0, ledger: 0 });
    expect(ok(r, 'milk')).toEqual({ on_hand: 0, ledger: 0 });
  });

  it('the managers are told once that a phone receipt waits, read or not; never the one who sent it', () => {
    const told = (label: string, n: string) =>
      Q(label, `select jsonb_build_object('manager', count(*) filter (where profile_id = {{manager}}::uuid),
                  'driver', count(*) filter (where profile_id = {{drv}}::uuid)) from notification_outbox
                 where payload->>'title_key' = 'receipt_to_check' and created_at = now() and '${n}' <> ''`);
    const r = scenario([
      ...PAPER('desk', CAFE),
      told('desk', 'desk'),
      ...PAPER('phone', { ...CAFE, total_iqd: 1 }, 'drv'),
      told('phone', 'phone'),
      SVC('again', `select app.receipt_begin_reading({{rc_phone}})`),
      SVC('fail_again', VOID(`app.receipt_fail_reading({{rc_phone}}, 'TIMEOUT', 'failed')`)),
      told('once', 'phone'),
      ...SLOT('p_bad', 'drv'),
      T('bad', 'drv', `select app.create_receipt({{venue}}, {{p_bad}}, 'phone')`),
      RES('rc_bad', 'bad', 'id'),
      SVC('begin_bad', `select app.receipt_begin_reading({{rc_bad}})`),
      SVC('no_credit', VOID(`app.receipt_fail_reading({{rc_bad}}, 'NO_CREDIT', 'uploaded')`)),
      told('unread', 'bad'),
    ]);
    expect(ok(r, 'desk')).toEqual({ manager: 0, driver: 0 });
    expect(ok(r, 'phone')).toEqual({ manager: 1, driver: 0 });
    ok(r, 'fail_again');
    expect(ok(r, 'once')).toEqual({ manager: 1, driver: 0 });
    ok(r, 'no_credit');
    expect(ok(r, 'unread')).toEqual({ manager: 2, driver: 0 });
  });
});
