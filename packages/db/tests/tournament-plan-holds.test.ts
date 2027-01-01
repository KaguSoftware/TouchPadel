/**
 * tournament_plan_holds (0471) — a tournament plan holds its courts while it
 * waits, gives them back when it is turned down, and closes once its date has
 * passed.
 *
 *   * sending the plan holds every free court and window it names; a booking in
 *     the way is left alone and listed by app.tournament_court_holds;
 *   * sent back, taken back, stopped or withdrawn, the courts go back; sent
 *     again, they are held again, on the new windows only;
 *   * the courts step finds the held blocks done;
 *   * app.protocol_remind_sweep closes an unapproved plan when its first window
 *     starts, never reminds about it again, and closes an approved run only
 *     after its last window;
 *   * PLAN_DATE_PASSED for a plan sent or approved too late.
 *
 * HOW. As event-court-blocks.test.ts: every scenario is ONE psql transaction
 * that is rolled back, each call made as `authenticated` with the caller's
 * claims. Without docker on PATH the suite skips itself.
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

const PRELUDE = `
create temp table out (seq serial, label text unique, res jsonb);
create temp table vars (name text primary key, val text);
insert into vars values
  ('owner', '${SEED_STAFF_IDS.owner}'), ('manager', '${SEED_STAFF_IDS.manager}'),
  ('manager_b', '${SEED_STAFF_IDS.manager_b}'), ('cashier', '${SEED_STAFF_IDS.cashier}'),
  ('desk', '${SEED_STAFF_IDS.court_desk}'), ('venue', '${VENUE_A_ID}');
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
declare v_uid text; v_sql text := pg_temp.sub(p_sql); v_res jsonb; v_msg text;
begin
  select val into v_uid from pg_temp.vars where name = p_who;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute v_sql into v_res;
    reset role;
    insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', true, 'data', v_res));
  exception when others then
    get stacked diagnostics v_msg = message_text;
    reset role;
    insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', false, 'code', v_msg));
  end;
end $f$;
create function pg_temp.q(p_label text, p_sql text) returns void language plpgsql as $f$
declare v jsonb;
begin
  execute pg_temp.sub(p_sql) into v;
  insert into pg_temp.out(label, res) values (p_label, jsonb_build_object('ok', true, 'data', v));
end $f$;
create function pg_temp.x(p_sql text) returns void language plpgsql as $f$
begin execute pg_temp.sub(p_sql); end $f$;
create function pg_temp.keep(p_name text, p_sql text) returns void language plpgsql as $f$
declare v text;
begin
  execute pg_temp.sub(p_sql) into v;
  if v is null then raise exception 'keep %: no value', p_name; end if;
  insert into pg_temp.vars values (p_name, v) on conflict (name) do update set val = excluded.val;
end $f$;
-- The plan step needs the owner's OK here, so a manager's plan waits.
update protocol_template_steps s set needs_owner_ok = true
  from protocol_templates t
 where t.id = s.template_id and t.kind = 'tournament' and s.step_key = 'plan' and t.venue_id = '${VENUE_A_ID}';
`;

interface Outcome {
  ok: boolean;
  data?: unknown;
  code?: string;
}
type Results = Record<string, Outcome>;

function scenario(body: string[]): Results {
  const raw = psql(`begin;\n${PRELUDE}\n${body.join('\n')}\nselect label || E'\\t' || res::text from pg_temp.out order by seq;\nrollback;\n`);
  const results: Results = {};
  for (const line of raw.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab > 0) results[line.slice(0, tab)] = JSON.parse(line.slice(tab + 1)) as Outcome;
  }
  return results;
}

const T = (label: string, who: string, sql: string) => `select pg_temp.t('${label}', '${who}', $q$${sql}$q$);`;
const Q = (label: string, sql: string) => `select pg_temp.q('${label}', $q$${sql}$q$);`;
const X = (sql: string) => `select pg_temp.x($q$${sql}$q$);`;
const KEEP = (name: string, sql: string) => `select pg_temp.keep('${name}', $q$${sql}$q$);`;
const COURT = (name: string) =>
  KEEP(name, `insert into courts (name_en, name_ar, venue_id, sort_order) values ('TH ${name}', 'ملعب', {{venue}}, 90) returning id::text`);
const COURTS = [COURT('c1'), COURT('c2')];

/** A day `d` days on, at a UTC hour: 15 to 19 UTC. */
const AT = (d: number, h = 15) => `(date_trunc('day', now()) + interval '${d} days ${h} hours')`;
const PLAN = (windows: Array<[number, number, number]>) =>
  `jsonb_build_object('class', 'A', 'name_en', 'Hold Cup', 'name_ar', 'كأس', 'format', 'americano',
     'capacity', jsonb_build_object('unit', 'pairs', 'count', 16),
     'ranges', jsonb_build_array(${windows
       .map(([d, a, b]) => `jsonb_build_object('court_ids', jsonb_build_array({{c1}}, {{c2}}), 'from', ${AT(d, a)}, 'to', ${AT(d, b)})`)
       .join(', ')}))`;
const DAY90 = PLAN([[90, 15, 19]]);
const SEND = (plan = DAY90) => [
  T('start', 'manager', `select app.start_protocol('tournament', 'type1', 'Hold cup', null, '{}', ${plan})`),
  KEEP('run', `select res #>> '{data,run_id}' from pg_temp.out where label = 'start'`),
  KEEP('s_plan', `select id::text from protocol_run_steps where run_id = {{run}} and step_key = 'plan'`),
  KEEP('s_feas', `select id::text from protocol_run_steps where run_id = {{run}} and step_key = 'feasibility'`),
  KEEP('s_courts', `select id::text from protocol_run_steps where run_id = {{run}} and step_key = 'courts'`),
];
const SUB = (name: string, step: string) =>
  KEEP(name, `select id::text from protocol_submissions where run_step_id = {{${step}}}
                 and decision is null and withdrawn_at is null and superseded_at is null`);
const DECIDE = (label: string, sub: string, decision: string) =>
  T(label, 'owner', `select app.decide_step({{${sub}}}, '${decision}', 'Not now')`);
const FEAS = `'{"staffing":"Two","income_iqd":1,"cost_iqd":1,"risks":"Rain"}'`;
const HELD = (label: string) =>
  Q(label, `select to_jsonb(count(*)) from reservations where protocol_run_id = {{run}} and block_purpose = 'event' and status = 'confirmed'`);
const RUN = (label: string) =>
  Q(label, `select jsonb_build_object('status', status, 'reason', stop_reason) from protocol_runs where id = {{run}}`);
/** The cron's call: nobody is signed in. */
const SWEEP = `select set_config('request.jwt.claims', '', true), app.protocol_remind_sweep();`;
/** Time passing: the plan's windows and the run's blocks move back by `d` days. */
const AGE = (d: number) => [
  X(`update protocol_submissions x set submitted_at = submitted_at - interval '1 day',
       record = jsonb_set(record, '{ranges}', (select jsonb_agg(e || jsonb_build_object(
         'from', (e->>'from')::timestamptz - interval '${d} days', 'to', (e->>'to')::timestamptz - interval '${d} days'))
         from jsonb_array_elements(record->'ranges') e))
     where x.run_step_id = {{s_plan}}`),
  X(`update reservations set start_at = start_at - interval '${d} days', end_at = end_at - interval '${d} days' where protocol_run_id = {{run}}`),
];
const REMINDED = (label: string) =>
  Q(label, `select to_jsonb(count(*)) from notification_outbox where payload->>'title_key' = 'decision_waiting'
              and payload->>'id' in ({{s_plan}}, {{s_feas}})`);

function data<T>(r: Results, label: string): T {
  expect(r[label], `no result for ${label}`).toBeDefined();
  expect(r[label]!.ok, `${label}: ${r[label]!.code ?? ''}`).toBe(true);
  return r[label]!.data as T;
}
interface Holds {
  windows: Array<{ held: boolean; in_the_way: Array<{ kind: string; name: string | null }> }>;
}

describe.skipIf(!docker)('tournament_plan_holds (0471)', () => {
  it('holds the free courts when the plan is sent and lists a booking in the way', () => {
    const r = scenario([
      ...COURTS,
      X(`insert into reservations (court_id, kind, status, start_at, end_at, guest_name, source, venue_id, created_by_staff_id)
         values ({{c1}}, 'booking', 'confirmed', ${AT(90, 16)}, ${AT(90, 17)}, 'TH guest', 'desk', {{venue}}, {{desk}})`),
      ...SEND(),
      HELD('held'),
      T('holds', 'manager', `select app.tournament_court_holds({{run}})`),
      T('cashier', 'cashier', `select app.tournament_court_holds({{run}})`),
      // A manager of no branch here stands for another branch's.
      X(`delete from staff_venues where staff_id = {{manager_b}}`),
      T('other', 'manager_b', `select app.tournament_court_holds({{run}})`),
      Q('booking', `select to_jsonb(status) from reservations where guest_name = 'TH guest' and court_id = {{c1}}`),
    ]);
    data(r, 'start');
    expect(data(r, 'held')).toBe(1);
    const w = [...data<Holds>(r, 'holds').windows].sort((a, b) => Number(a.held) - Number(b.held));
    expect(w.map((x) => x.held)).toEqual([false, true]);
    expect(w[0]!.in_the_way).toMatchObject([{ kind: 'booking', name: 'TH guest' }]);
    expect(w[1]!.in_the_way).toEqual([]);
    expect(data(r, 'booking')).toBe('confirmed');
    expect(r.cashier!.code).toBe('FORBIDDEN');
    expect(r.other!.code).toBe('PROTOCOL_NOT_FOUND');
  });

  it('gives the courts back when sent back, and holds only the new windows when sent again', () => {
    const r = scenario([
      ...COURTS,
      ...SEND(),
      SUB('sub', 's_plan'),
      HELD('sent'),
      DECIDE('back', 'sub', 'send_back'),
      HELD('turned_down'),
      T('again', 'manager', `select app.submit_step({{s_plan}}, ${PLAN([[91, 15, 19]])})`),
      Q('days', `select to_jsonb(array_agg(distinct (start_at at time zone 'UTC')::date - current_date))
                   from reservations where protocol_run_id = {{run}} and status = 'confirmed'`),
      HELD('resent'),
      SUB('sub2', 's_plan'),
      T('take_back', 'manager', `select app.withdraw_step({{sub2}})`),
      HELD('taken_back'),
    ]);
    expect(data(r, 'sent')).toBe(2);
    data(r, 'back');
    expect(data(r, 'turned_down')).toBe(0);
    data(r, 'again');
    expect(data(r, 'resent')).toBe(2);
    expect(data(r, 'days')).toEqual([91]);
    data(r, 'take_back');
    expect(data(r, 'taken_back')).toBe(0);
  });

  it.each([
    ['stop', DECIDE('end', 'sub', 'stop')],
    ['withdraw', T('end', 'manager', `select app.withdraw_protocol({{run}})`)],
  ])('gives the courts back on %s', (_name, end) => {
    const r = scenario([...COURTS, ...SEND(), SUB('sub', 's_plan'), end, HELD('held')]);
    data(r, 'end');
    expect(data(r, 'held')).toBe(0);
  });

  it('keeps the hold through the approvals, drops it when the feasibility is turned down, and the courts step finds it done', () => {
    const r = scenario([
      ...COURTS,
      ...SEND(),
      SUB('sub', 's_plan'),
      DECIDE('ok', 'sub', 'approve'),
      HELD('approved'),
      T('feas', 'manager', `select app.submit_step({{s_feas}}, ${FEAS})`),
      HELD('feas_sent'),
      SUB('fsub', 's_feas'),
      DECIDE('fback', 'fsub', 'send_back'),
      HELD('feas_down'),
      T('feas2', 'manager', `select app.submit_step({{s_feas}}, ${FEAS})`),
      SUB('fsub2', 's_feas'),
      DECIDE('fok', 'fsub2', 'approve'),
      HELD('feas_ok'),
      T('courts', 'desk', `select app.submit_step({{s_courts}}, jsonb_build_object('reservation_ids',
          (select b.ids from (select jsonb_agg(x->>'reservation_id') as ids
             from jsonb_array_elements(app.tournament_context({{s_courts}})->'blocked') x) b)))`),
    ]);
    for (const l of ['ok', 'feas', 'fback', 'feas2', 'fok', 'courts']) data(r, l);
    expect([data(r, 'approved'), data(r, 'feas_sent'), data(r, 'feas_down'), data(r, 'feas_ok')]).toEqual([2, 2, 0, 2]);
  });

  it('closes a waiting plan when its first day starts, gives back every court, and never asks again', () => {
    const r = scenario([
      ...COURTS,
      ...SEND(PLAN([[90, 0, 24], [92, 15, 19]])),
      HELD('sent'),
      // The first window is today, the whole UTC day; the second in two days.
      ...AGE(90),
      SWEEP,
      RUN('run'),
      HELD('held'),
      REMINDED('reminded'),
      SWEEP,
      REMINDED('reminded_again'),
      Q('told', `select to_jsonb(count(*)) from notification_outbox where payload->>'title_key' = 'run_stopped'
                   and payload->>'id' = {{run}} and profile_id = {{manager}}`),
    ]);
    expect(data(r, 'sent')).toBe(4);
    expect(data<{ status: string; reason: string }>(r, 'run')).toMatchObject({ status: 'stopped', reason: expect.stringContaining('Date passed') });
    expect(data(r, 'held')).toBe(0);
    expect(data(r, 'reminded')).toBe(0);
    expect(data(r, 'reminded_again')).toBe(0);
    expect(data(r, 'told')).toBe(1);
  });

  it('leaves a plan for a later day alone', () => {
    const r = scenario([...COURTS, ...SEND(), SWEEP, RUN('run'), HELD('held')]);
    expect(data<{ status: string }>(r, 'run').status).toBe('active');
    expect(data(r, 'held')).toBe(2);
  });

  it('never closes an approved tournament in play, only one left unfinished after its last day', () => {
    const r = scenario([
      ...COURTS,
      ...SEND(PLAN([[90, 0, 24], [92, 15, 19]])),
      SUB('sub', 's_plan'),
      DECIDE('ok', 'sub', 'approve'),
      T('feas', 'manager', `select app.submit_step({{s_feas}}, ${FEAS})`),
      SUB('fsub', 's_feas'),
      DECIDE('fok', 'fsub', 'approve'),
      ...AGE(90),
      SWEEP,
      RUN('playing'),
      HELD('held'),
      ...AGE(4),
      SWEEP,
      RUN('over'),
    ]);
    data(r, 'fok');
    expect(data<{ status: string }>(r, 'playing').status).toBe('active');
    expect(data(r, 'held')).toBe(4);
    expect(data<{ status: string }>(r, 'over').status).toBe('stopped');
  });

  it('refuses a plan sent or approved after its first day started', () => {
    const r = scenario([
      ...COURTS,
      T('late', 'manager', `select app.start_protocol('tournament', 'type1', 'Late cup', null, '{}', ${PLAN([[-1, 15, 19]])})`),
      ...SEND(),
      SUB('sub', 's_plan'),
      ...AGE(91),
      DECIDE('ok', 'sub', 'approve'),
      DECIDE('no', 'sub', 'send_back'),
    ]);
    expect(r.late!.code).toBe('PLAN_DATE_PASSED');
    expect(r.ok!.code).toBe('PLAN_DATE_PASSED');
    data(r, 'no');
  });
});
