/**
 * 0478 — the club's cash a driver holds.
 *
 *   * given from the safe and handed back into it: one entry on each side, and
 *     voided together;
 *   * a scanned receipt comes off at once; a manager's correction replaces it,
 *     setting it aside gives it back, and the safe is never charged for it;
 *   * a count becomes the balance, with a reason when it differs;
 *   * a driver sees their own balance and nobody else's.
 *
 * Every scenario is ONE rolled-back psql transaction (stores-harness.ts).
 */
import { describe, it, expect } from 'vitest';
import { stackAvailable } from './helpers';
import { KEEP, MK, Q, RES, T, X, dockerReachable, ok, refused, scenario as run, type Results } from './stores-harness';

const docker = (await stackAvailable()) && dockerReachable();

/** Two drivers, and a safe that holds exactly 500,000. */
const scenario = (body: string[]) =>
  run('dc', [
    MK('d1', 'driver'),
    MK('d2', 'driver'),
    T('zero', 'manager', `select app.main_cash_count(0, app.main_cash_balance({{venue}}::uuid), 'test start', p_venue_id => {{venue}}::uuid)`),
    X(`update main_cash_entries set voided_at = now(), voided_by = {{owner}}::uuid, void_reason = 'test start' where venue_id = {{venue}}::uuid and voided_at is null`),
    T('fund', 'manager', `select app.main_cash_move('owner_in', 500000, p_venue_id => {{venue}}::uuid)`),
    ...body,
  ]);
const MOVE = (label: string, kind: string, amount: number, who = 'manager', driver = 'd1') =>
  T(label, who, `select app.driver_cash_move({{${driver}}}::uuid, '${kind}', ${amount}, null, {{venue}}::uuid, 'DC-${label}')`);
const BOTH = (label: string) =>
  Q(label, `select jsonb_build_array(app.driver_cash_balance({{venue}}::uuid, {{d1}}::uuid), app.main_cash_balance({{venue}}::uuid))`);
/** Photographed and read: one line of 40,000 that is not stock. */
const PAPER = (n: string, who = 'd1', total = 40000) => [
  T(`slot_${n}`, who, `select app.staff_media_slot({{venue}}::uuid, 'receipts', 'jpg')`),
  RES(`path_${n}`, `slot_${n}`, 'path'),
  T(`create_${n}`, who, `select app.create_receipt({{venue}}::uuid, {{path_${n}}}, '${who === 'manager' ? 'operator' : 'phone'}')`),
  RES(n, `create_${n}`, 'id'),
  X(`select app.receipt_begin_reading({{${n}}}::uuid)`),
  X(`select app.receipt_store_reading({{${n}}}::uuid, '${JSON.stringify({
    supplier_name: `DC ${n}`, receipt_date: '2026-12-20', total_iqd: total,
    lines: [{ text: 'DC thing', qty: 1, line_total_iqd: total, flags: [] }],
  })}'::jsonb, 'fake-reader')`),
];
const SEND = (label: string, n: string, amount: number, who = 'd1', key = `DC-${label}`) =>
  T(label, who, `select app.receipt_from_balance({{${n}}}::uuid, ${amount}, '${key}')`);
const CONFIRM = (label: string, n: string, from: string, paid: number | null = null) =>
  T(label, 'manager', `select app.confirm_receipt(p_id => {{${n}}}::uuid, p_lines => '[]'::jsonb,
      p_not_stock => (select array_agg(id) from supplier_receipt_lines where receipt_id = {{${n}}}::uuid),
      p_paid_from => '${from}', p_paid_iqd => ${paid ?? 'null'}, p_accept_double => true)`);

interface Entry { kind: string; delta_iqd: number; balance_after_iqd: number | null; corrected_from_iqd: number | null; voided_at: string | null; receipt_status: string | null }
const mine = (r: Results, label: string) => ok<{ balance_iqd: number; entries: Entry[] }>(r, label);

describe.skipIf(!docker)('0478 the cash a driver holds (rolled-back transactions)', () => {
  it('leaves the safe as the driver’s, comes back into it, and is undone on both sides', () => {
    const r = scenario([
      MOVE('give', 'given', 130000), MOVE('give_retry', 'given', 130000).replace('DC-give_retry', 'DC-give'),
      BOTH('given'),
      MOVE('too_much', 'given', 370001),
      MOVE('not_driver', 'given', 1, 'manager', 'cashier'),
      MOVE('back_too_much', 'handed_back', 130001),
      MOVE('back', 'handed_back', 30000),
      BOTH('after_back'),
      RES('give_id', 'give', 'id'),
      T('safe_row', 'manager', `select app.main_cash_overview({{venue}}::uuid)`),
      KEEP('safe_entry', `select id::text from main_cash_entries where source = 'driver' and source_id = {{give_id}}::uuid`),
      T('void_safe_side', 'manager', `select app.main_cash_void({{safe_entry}}::uuid, 'x')`),
      T('void_no_reason', 'manager', `select app.driver_cash_void({{give_id}}::uuid, ' ')`),
      T('void', 'manager', `select app.driver_cash_void({{give_id}}::uuid, 'typed twice')`),
      T('void_twice', 'manager', `select app.driver_cash_void({{give_id}}::uuid, 'typed twice')`),
      BOTH('after_void'),
      T('overview', 'manager', `select app.driver_cash_overview({{venue}}::uuid)`),
      Q('id', `select to_jsonb({{d1}}::text)`),
    ]);
    expect(ok(r, 'give')).toMatchObject({ driver_balance_iqd: 130000, safe_balance_iqd: 370000 });
    expect(ok<{ id: string }>(r, 'give_retry').id).toBe(ok<{ id: string }>(r, 'give').id);
    expect(ok(r, 'given')).toEqual([130000, 370000]);
    expect(refused(r, 'too_much')).toBe('SAFE_NOT_ENOUGH:370000');
    expect(refused(r, 'not_driver')).toBe('DRIVER_NOT_FOUND');
    expect(refused(r, 'back_too_much')).toBe('DRIVER_NOT_ENOUGH:130000');
    expect(ok(r, 'after_back')).toEqual([100000, 400000]);
    const rows = ok<{ entries: Array<{ kind: string; delta_iqd: number }> }>(r, 'safe_row').entries;
    expect(rows.find((e) => e.kind === 'driver_out')).toMatchObject({ delta_iqd: -130000 });
    expect(rows.find((e) => e.kind === 'driver_in')).toMatchObject({ delta_iqd: 30000 });
    expect(refused(r, 'void_safe_side')).toMatch(/^MAIN_CASH_LINKED/);
    expect(refused(r, 'void_no_reason')).toBe('REASON_REQUIRED');
    ok(r, 'void');
    expect(refused(r, 'void_twice')).toBe('INVALID_TRANSITION');
    // Handed back more than was ever given: the club owes the driver.
    expect(ok(r, 'after_void')).toEqual([-30000, 530000]);
    const me = ok<{ drivers: Array<{ staff_id: string; balance_iqd: number }> }>(r, 'overview').drivers.find((d) => d.staff_id === ok(r, 'id'));
    expect(me).toMatchObject({ balance_iqd: -30000, is_driver: true });
  });

  it('a receipt comes off at once, follows the manager’s correction, and never touches the safe', () => {
    const r = scenario([
      MOVE('give', 'given', 100000), ...PAPER('a'),
      SEND('other', 'a', 40000, 'd2'), SEND('zero_amount', 'a', 0),
      SEND('send', 'a', 45000), SEND('send_retry', 'a', 45000, 'd1', 'DC-send'), SEND('fix', 'a', 40000),
      BOTH('sent'),
      T('mine', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      T('receipts', 'd1', `select app.my_receipts({{venue}}::uuid)`),
      T('overview', 'manager', `select app.driver_cash_overview({{venue}}::uuid)`),
      T('detail', 'manager', `select app.receipt_detail({{a}}::uuid)`),
      CONFIRM('from_safe', 'a', 'safe'), CONFIRM('from_bank', 'a', 'bank'), CONFIRM('already', 'a', 'already'),
      CONFIRM('confirm', 'a', 'driver', 38000),
      BOTH('confirmed'),
      SEND('late', 'a', 1000),
      T('pay_again', 'manager', `select app.pay_receipt({{a}}::uuid, 'safe')`),
      Q('cost', `select jsonb_agg(jsonb_build_object('amount', amount_iqd, 'delta', delta_iqd, 'from', paid_from)) from main_cash_entries where source = 'receipt' and source_id = {{a}}::uuid and voided_at is null`),
      T('mine_after', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      KEEP('entry', `select id::text from driver_cash_entries where receipt_id = {{a}}::uuid and voided_at is null`),
      T('void_receipt', 'manager', `select app.driver_cash_void({{entry}}::uuid, 'x')`),
      T('undo', 'manager', `select app.undo_receipt({{a}}::uuid, 'wrong total', 'check')`),
      BOTH('undone'),
      CONFIRM('again', 'a', 'driver', 39000),
      T('aside', 'manager', `select app.undo_receipt({{a}}::uuid, 'not ours', 'aside')`),
      BOTH('set_aside'),
      Q('id', `select to_jsonb({{d1}}::text)`),
    ]);
    expect(refused(r, 'other')).toBe('RECEIPT_NOT_FOUND');
    expect(refused(r, 'zero_amount')).toBe('INVALID_AMOUNT:paid');
    expect(ok(r, 'send')).toMatchObject({ balance_iqd: 55000 });
    expect(ok(r, 'send_retry')).toMatchObject({ balance_iqd: 55000 });
    expect(ok(r, 'fix')).toMatchObject({ balance_iqd: 60000 });
    expect(ok(r, 'sent')).toEqual([60000, 400000]);
    const before = mine(r, 'mine');
    expect(before.balance_iqd).toBe(60000);
    expect(before.entries).toMatchObject([
      { kind: 'receipt', delta_iqd: -40000, corrected_from_iqd: 45000, balance_after_iqd: 60000, receipt_status: 'read' },
      { kind: 'given', delta_iqd: 100000, balance_after_iqd: 100000 },
    ]);
    expect(JSON.stringify(ok(r, 'receipts'))).toContain('"off_balance_iqd":40000');
    const me = ok<{ drivers: Array<{ staff_id: string }> }>(r, 'overview').drivers.find((d) => d.staff_id === ok(r, 'id'));
    expect(me).toMatchObject({ balance_iqd: 60000, to_check_iqd: 40000 });
    expect(ok(r, 'detail')).toMatchObject({ driver: { off_balance_iqd: 40000 } });
    for (const l of ['from_safe', 'from_bank', 'already']) expect(refused(r, l), l).toBe('RECEIPT_PAID_BY_DRIVER');
    ok(r, 'confirm');
    expect(ok(r, 'confirmed')).toEqual([62000, 400000]);
    expect(refused(r, 'late')).toBe('RECEIPT_ALREADY_DONE');
    expect(refused(r, 'pay_again')).toBe('RECEIPT_ALREADY_PAID');
    expect(ok(r, 'cost')).toEqual([{ amount: 38000, delta: 0, from: 'driver' }]);
    expect(mine(r, 'mine_after').entries[0]).toMatchObject({ delta_iqd: -38000, corrected_from_iqd: 40000, receipt_status: 'confirmed' });
    expect(refused(r, 'void_receipt')).toBe('MAIN_CASH_LINKED:receipt');
    ok(r, 'undo');
    expect(ok(r, 'undone')).toEqual([62000, 400000]);
    ok(r, 'again'); ok(r, 'aside');
    expect(ok(r, 'set_aside')).toEqual([100000, 400000]);
  });

  it('a rejected receipt comes back; one never sent can still be taken off; not one a manager filed', () => {
    const r = scenario([
      MOVE('give', 'given', 100000),
      ...PAPER('a'), SEND('send', 'a', 40000),
      T('reject', 'manager', `select 'true'::jsonb from (select app.reject_receipt({{a}}::uuid, 'not a receipt')) x`),
      BOTH('rejected'),
      T('mine', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      ...PAPER('b', 'd1', 41000),
      T('detail', 'manager', `select app.receipt_detail({{b}}::uuid)`),
      CONFIRM('unsent', 'b', 'driver'),
      BOTH('taken'),
      ...PAPER('c', 'd1', 42000), CONFIRM('by_safe', 'c', 'safe'),
      BOTH('safe_paid'),
      ...PAPER('m', 'manager', 43000), CONFIRM('managers', 'm', 'driver'),
    ]);
    ok(r, 'reject');
    expect(ok(r, 'rejected')).toEqual([100000, 400000]);
    expect(mine(r, 'mine').entries[0]).toMatchObject({ kind: 'receipt', balance_after_iqd: null, receipt_status: 'rejected' });
    expect(mine(r, 'mine').entries[0]!.voided_at).not.toBeNull();
    expect(ok(r, 'detail')).toMatchObject({ driver: { off_balance_iqd: null } });
    ok(r, 'unsent');
    expect(ok(r, 'taken')).toEqual([59000, 400000]);
    ok(r, 'by_safe');
    expect(ok(r, 'safe_paid')).toEqual([59000, 358000]);
    expect(refused(r, 'managers')).toBe('INVALID_ARGUMENT:paid_from');
  });

  it('a count becomes the balance; each driver sees only their own, and only management moves it', () => {
    const count = (label: string, counted: number, expected: number, note: string | null) =>
      T(label, 'manager', `select app.driver_cash_count({{d1}}::uuid, ${counted}, ${expected}, ${note ? `'${note}'` : 'null'}, {{venue}}::uuid)`);
    const r = scenario([
      MOVE('give', 'given', 100000), MOVE('give2', 'given', 7000, 'owner', 'd2'),
      count('stale', 90000, 99000, 'x'), count('silent', 90000, 100000, null),
      count('count', 90000, 100000, 'lost a note'), count('same', 90000, 90000, null),
      BOTH('counted'),
      T('mine', 'd1', `select app.my_driver_cash({{venue}}::uuid)`),
      T('mine2', 'd2', `select app.my_driver_cash({{venue}}::uuid)`),
      ...['d1', 'cashier'].flatMap((who) => [
        MOVE(`move_${who}`, 'given', 1000, who),
        T(`history_${who}`, who, `select app.driver_cash_history({{d2}}::uuid, {{venue}}::uuid)`),
        T(`overview_${who}`, who, `select app.driver_cash_overview({{venue}}::uuid)`),
        T(`count_${who}`, who, `select app.driver_cash_count({{d1}}::uuid, 0, 90000, 'x', {{venue}}::uuid)`),
      ]),
      T('mine_cashier', 'cashier', `select app.my_driver_cash({{venue}}::uuid)`),
      T('read', 'd1', `select to_jsonb(count(*)) from driver_cash_entries`),
      T('history', 'manager', `select app.driver_cash_history({{d1}}::uuid, {{venue}}::uuid)`),
    ]);
    expect(refused(r, 'stale')).toBe('DRIVER_CASH_CHANGED');
    expect(refused(r, 'silent')).toBe('REASON_REQUIRED');
    expect(ok(r, 'count')).toMatchObject({ driver_balance_iqd: 90000, difference_iqd: -10000 });
    ok(r, 'same');
    expect(ok(r, 'counted')).toEqual([90000, 393000]);
    expect(mine(r, 'mine').balance_iqd).toBe(90000);
    expect(mine(r, 'mine2')).toMatchObject({ balance_iqd: 7000, entries: [{ kind: 'given' }] });
    for (const who of ['d1', 'cashier']) for (const l of ['move', 'history', 'overview', 'count']) expect(refused(r, `${l}_${who}`), `${l} ${who}`).toBe('FORBIDDEN');
    expect(refused(r, 'mine_cashier')).toBe('FORBIDDEN');
    expect(refused(r, 'read')).toMatch(/permission denied/);
    expect(ok(r, 'history')).toEqual(ok(r, 'mine'));
  });
});
