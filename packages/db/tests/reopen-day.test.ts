/**
 * 0468 — the business day that would not open.
 *
 *   * open_day files the day by app.venue_business_date: opened at 01:40 it is
 *     the night before, so the morning after still has its own day to open;
 *   * a day already closed is DAY_ALREADY_CLOSED (detail the date, hint when
 *     the next one starts), never a silent {duplicate: true};
 *   * reopen_day: manager or owner, a fresh PIN grant and a reason; only the
 *     current business day, with no other day open and no live hand-in to the
 *     safe; it sells and closes again, and both counts are in the audit log.
 *
 * Every scenario is ONE rolled-back psql transaction. now() is fixed inside it,
 * so the clock is moved by giving the branch a time zone in which it is the
 * wanted local time (AT).
 */
import { describe, it, expect } from 'vitest';
import { DEV_PINS, stackAvailable } from './helpers';
import { KEEP, MK, Q, T, X, dockerReachable, ok, refused, scenario as run, type Results } from './stores-harness';

const docker = (await stackAvailable()) && dockerReachable();

/** It is `time` at the branch, `days` after tomorrow's UTC date. */
const AT = (days: number, time: string) =>
  X(`update venues set timezone = (
       select 'X-' || to_char(extract(epoch from o)::int / 3600, 'FM00') || ':' || to_char(o, 'MI:SS')
         from (select date_trunc('second', ((now() at time zone 'UTC')::date + 1 + ${days} + time '${time}')
                                            - (now() at time zone 'UTC')) as o) s)
     where id = {{venue}}::uuid`) +
  X(`update venue_settings set timezone = (select timezone from venues where id = {{venue}}::uuid)
      where venue_id = {{venue}}::uuid`);

const scenario = (body: string[]) =>
  run('rd0468', [
    X(`update day_sessions set status = 'closed', closed_at = now() where venue_id = {{venue}}::uuid and status <> 'closed'`),
    X(`delete from app.pin_attempts where true`),
    // The day before tomorrow's UTC date, and tomorrow's: d0 and d1.
    KEEP('d0', `select ((now() at time zone 'UTC')::date)::text`),
    KEEP('d1', `select ((now() at time zone 'UTC')::date + 1)::text`),
    Q('dates', `select jsonb_build_object('d0', {{d0}}::text, 'd1', {{d1}}::text)`),
    X(`delete from day_sessions where venue_id = {{venue}}::uuid and business_date between {{d0}}::date and {{d1}}::date + 2
         and not exists (select 1 from tabs t where t.day_session_id = day_sessions.id)`),
    ...body,
  ]);

const OPEN = (label: string, who = 'manager', float = 50000) => T(label, who, `select app.open_day(${float})`);
const CLOSE = (label: string, counted: number) => T(label, 'manager', `select app.close_day(${counted})`);
const PIN = (label: string, who = 'manager') => T(label, who, `select to_jsonb(app.verify_manager_pin('${DEV_PINS.manager}'))`);
const REOPEN = (label: string, who = 'manager', reason = 'closed by mistake') =>
  T(label, who, `select app.reopen_day('unused', '${reason}')`);

type Day = { duplicate: boolean; day_session_id: string; business_date: string };
const dates = (r: Results) => ok<{ d0: string; d1: string }>(r, 'dates');

describe.skipIf(!docker)('0468 the business day opens when it should', () => {
  it('opened at 01:40 and closed at 02:00, the morning still opens its own day', () => {
    const r = scenario([
      AT(0, '01:40'), OPEN('night'),
      OPEN('night_again'),
      AT(0, '02:00'), CLOSE('closed', 50000),
      AT(0, '03:59'), OPEN('before_four'),
      AT(0, '09:00'), OPEN('morning'),
    ]);
    const { d0, d1 } = dates(r);
    expect(ok<Day>(r, 'night')).toMatchObject({ duplicate: false, business_date: d0 });
    expect(ok<Day>(r, 'night_again').duplicate).toBe(true);
    expect(ok<Day>(r, 'closed').business_date).toBe(d0);
    expect(r.before_four).toMatchObject({ ok: false, code: 'DAY_ALREADY_CLOSED', detail: d0 });
    // The hint is the instant of 04:00 at the branch: one minute after 03:59.
    expect(r.before_four!.hint).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(Math.abs(new Date(r.before_four!.hint!).getTime() - Date.now() - 60_000)).toBeLessThan(30_000);
    expect(ok<Day>(r, 'morning')).toMatchObject({ duplicate: false, business_date: d1 });
  });

  it('closed by accident at 15:00: reopened, it sells and closes again with both counts on record', () => {
    const r = scenario([
      AT(0, '10:00'), OPEN('open'),
      KEEP('day', `select id::text from day_sessions where venue_id = {{venue}}::uuid and status = 'open'`),
      KEEP('tab', `insert into tabs (venue_id, day_session_id, label, kind, status)
                   values ({{venue}}::uuid, {{day}}::uuid, 'RD', 'cafe', 'settled') returning id::text`),
      X(`insert into payments (venue_id, tab_id, day_session_id, method, amount_iqd, recorded_by)
         values ({{venue}}::uuid, {{tab}}::uuid, {{day}}::uuid, 'cash', 30000, {{cashier}}::uuid)`),
      AT(0, '15:00'), CLOSE('first', 79000),
      OPEN('refused'),
      PIN('pin'), REOPEN('reopened'),
      REOPEN('retry'),
      Q('row', `select to_jsonb(d) from day_sessions d where id = {{day}}::uuid`),
      X(`insert into payments (venue_id, tab_id, day_session_id, method, amount_iqd, recorded_by)
         values ({{venue}}::uuid, {{tab}}::uuid, {{day}}::uuid, 'cash', 20000, {{cashier}}::uuid)`),
      CLOSE('second', 100000),
      Q('audit', `select jsonb_agg(jsonb_build_object('action', action, 'reason', reason_code, 'by', authorizer_id,
                    'counted_before', before -> 'cash_counted_iqd', 'counted_after', after -> 'cash_counted_iqd') order by id)
                    from audit_log where entity = 'day_sessions' and entity_id = {{day}}`),
      Q('manager_id', `select to_jsonb({{manager}}::text)`),
    ]);
    expect(ok<{ cash_variance_iqd: number }>(r, 'first').cash_variance_iqd).toBe(-1000);
    expect(r.refused).toMatchObject({ ok: false, code: 'DAY_ALREADY_CLOSED', detail: dates(r).d1 });
    expect(ok<Day>(r, 'reopened')).toMatchObject({ duplicate: false, business_date: dates(r).d1 });
    // A retry of a reopen that landed needs no second PIN.
    expect(ok<Day>(r, 'retry').duplicate).toBe(true);
    expect(ok(r, 'row')).toMatchObject({
      status: 'open', opening_float_iqd: 50000, closed_at: null, closed_by: null, cash_expected_iqd: null,
      cash_counted_iqd: null, cash_variance_iqd: null, card_expected_iqd: null, card_terminal_batch_iqd: null,
    });
    expect(ok(r, 'second')).toMatchObject({ cash_expected_iqd: 100000, cash_variance_iqd: 0 });
    const audit = ok<Array<Record<string, unknown>>>(r, 'audit');
    expect(audit.map((a) => a.action)).toEqual(['day.open', 'day.close', 'day.reopen', 'day.close']);
    expect(audit[2]).toMatchObject({
      reason: 'closed by mistake', by: ok(r, 'manager_id'), counted_before: 79000, counted_after: null,
    });
  });

  it('refuses a cashier, a missing reason, a missing PIN, an older day and a second open day', () => {
    const r = scenario([
      MK('barista', 'barista'),
      AT(0, '10:00'), OPEN('open'),
      AT(0, '15:00'), CLOSE('close', 50000),
      PIN('pin_cashier', 'cashier'), REOPEN('cashier', 'cashier'), REOPEN('barista_try', 'barista'),
      REOPEN('no_reason', 'manager', '   '),
      REOPEN('long_reason', 'manager', 'x'.repeat(301)),
      REOPEN('no_pin'),
      // 04:00 passed: that day is yesterday's now.
      AT(1, '09:00'), PIN('pin_old'), REOPEN('older'),
      // Another day is open (an explicit date), then it is that older day's turn again.
      T('other', 'manager', `select app.open_day(0, {{d1}}::date + 40)`),
      AT(0, '16:00'), PIN('pin_other'), REOPEN('other_open'),
      Q('status', `select to_jsonb(status) from day_sessions where venue_id = {{venue}}::uuid and business_date = {{d1}}::date`),
    ]);
    expect(refused(r, 'cashier')).toBe('FORBIDDEN');
    expect(refused(r, 'barista_try')).toBe('FORBIDDEN');
    expect(refused(r, 'no_reason')).toBe('REASON_REQUIRED');
    expect(refused(r, 'long_reason')).toBe('TEXT_TOO_LONG:reason');
    expect(refused(r, 'no_pin')).toBe('PIN_GRANT_REQUIRED');
    expect(r.older).toMatchObject({ ok: false, code: 'DAY_NOT_REOPENABLE' });
    expect(r.other_open).toMatchObject({ ok: false, code: 'PREVIOUS_DAY_OPEN' });
    expect(ok(r, 'status')).toBe('closed');
  });

  it('cash already in the safe holds the reopen until that hand-in is voided', () => {
    const r = scenario([
      AT(0, '10:00'), OPEN('open'),
      KEEP('day', `select id::text from day_sessions where venue_id = {{venue}}::uuid and status = 'open'`),
      CLOSE('close', 80000),
      T('hand_in', 'manager', `select app.main_cash_hand_in_day({{day}}::uuid, '[{"box":"cafe","amount_iqd":30000}]'::jsonb)`),
      PIN('pin'), REOPEN('held'),
      KEEP('entry', `select id::text from main_cash_entries where day_session_id = {{day}}::uuid`),
      T('void', 'manager', `select app.main_cash_void({{entry}}::uuid, 'day reopened')`),
      // The refused reopen spent nothing: the same PIN grant still serves.
      REOPEN('reopened'),
      CLOSE('close_again', 80000),
      T('hand_in_again', 'manager', `select app.main_cash_hand_in_day({{day}}::uuid, '[{"box":"cafe","amount_iqd":30000}]'::jsonb)`),
      Q('safe', `select to_jsonb(sum(delta_iqd)) from main_cash_entries where day_session_id = {{day}}::uuid and voided_at is null`),
    ]);
    expect(r.held).toMatchObject({ ok: false, code: 'DAY_CASH_HANDED_IN' });
    expect(ok<Day>(r, 'reopened').duplicate).toBe(false);
    ok(r, 'close_again');
    expect(ok<{ handed_in: number }>(r, 'hand_in_again').handed_in).toBe(1);
    expect(ok(r, 'safe')).toBe(30000);
  });
});
