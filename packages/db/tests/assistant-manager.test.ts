/**
 * 0475 assistant_manager and 0476 assistant_action_notice (Majed, 2026-12-29:
 * the manager gets the owner's assistant, questions and actions, within a
 * manager's rights, and the owner hears of each action).
 *
 *   * every tool of the catalog answers a manager, but for the wages
 *     (ASSISTANT_OWNER_ONLY); a cashier gets none; outside the assistant the
 *     owner's reports stay closed to a manager;
 *   * what a manager reads is their own branches' and leaves out pay;
 *   * a page the owner blocked for the manager stays blocked in the assistant;
 *   * chats: a manager reads and changes their own only, the owner reads all;
 *   * an action a manager confirmed is one audit row and one push to the
 *     owners; the owner's own tells nobody.
 *
 * Rolled-back psql transactions (tests/psql-scenario.ts). The first
 * assistant_run_tool turns a transaction read-only, so the writes have their own.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ASSISTANT_TOOLS, toolsForManager } from '../supabase/functions/_shared/assistant/tools';
import { ASSISTANT_ACTIONS, actionByName, actionsFor, managerRefusal, type ManagerFacts } from '../supabase/functions/_shared/assistant/actions';
import { buildSystem } from '../supabase/functions/_shared/assistant/prompt';
import { provePin } from '../supabase/functions/_shared/assistant/actionRun';
import { stackAvailable } from './helpers';
import { docker, scenario, T, Q, FX, LET, MK, type Results } from './psql-scenario';

const up = await stackAvailable();

/** The wall's own refusals: anything else means the call got past them. */
const WALL = ['FORBIDDEN', 'ASSISTANT_OWNER_ONLY', 'AREA_BLOCKED'];
/** Tools the dispatcher runs (a search, a web lookup or the action cards are not RPC tools). */
const RPC_TOOLS = [...new Set(ASSISTANT_TOOLS.filter((t) => t.rpc && t.rpc !== 'assistant_search').map((t) => t.rpc!))];
const OWNER_ONLY_RPCS = ASSISTANT_TOOLS.filter((t) => t.owner_only).map((t) => t.rpc!);

const run = (label: string, who: string, tool: string, args = `'{}'::jsonb`) => T(label, who, `select app.assistant_run_tool('${tool}', ${args})`);
// `only` narrows to the scenario's own rows: a page holds 50, and the database may hold more.
const table = (label: string, who: string, name: string, only: Record<string, string[]> = {}) =>
  run(label, who, 'assistant_table_read', `jsonb_build_object('p_table', '${name}', 'p_limit', 50, 'p_filters', '${JSON.stringify(only)}'::jsonb)`);
const AM_COURTS = { name_en: ['AM court A', 'AM court B'] };
const AM_AUDIT = { entity_id: ['am-wage', 'am-rename'] };

const CARD = (id: string, status: string, done: number) =>
  `jsonb_build_array(jsonb_build_object('action', jsonb_build_object('id', {{${id}}}, 'action', 'move_cash', 'status', '${status}',
     'title_en', 'Move cash', 'title_ar', 'نقل النقد', 'lines', '[{"label":"From","value":"Safe"},{"label":"Amount","value":"50,000 IQD"}]'::jsonb,
     'result', jsonb_build_object('steps_done', ${done}))))`;

function code(r: Results, label: string): string | null {
  const o = r[label];
  expect(o, `no result for ${label}`).toBeDefined();
  return o!.ok ? null : (o!.code ?? 'unknown');
}
function data<D>(r: Results, label: string): D {
  expect(code(r, label), `${label}: ${r[label]?.detail ?? ''} ${r[label]?.hint ?? ''}`).toBeNull();
  return r[label]!.data as D;
}

describe('the manager’s assistant: what is offered', () => {
  it('hides exactly the owner-only tools', () => {
    const hidden = ASSISTANT_TOOLS.filter((t) => !toolsForManager().some((m) => m.name === t.name)).map((t) => t.name);
    expect(hidden).toEqual(['wages_summary']);
  });

  it('offers every action but setting a salary and giving a wage advance', () => {
    const theirs = new Set(actionsFor('manager').map((a) => a.name));
    expect(ASSISTANT_ACTIONS.filter((a) => !theirs.has(a.name)).map((a) => a.name).sort()).toEqual(['give_wage_advance', 'set_salary']);
    expect(actionsFor('owner')).toHaveLength(ASSISTANT_ACTIONS.length);
  });

  it('tells the model who is asking', () => {
    const words = (audience: 'owner' | 'manager') => buildSystem({ compactMap: 'MAP', lang: 'en', audience });
    expect(words('manager')).not.toBe(words('owner'));
    expect(words('manager')).toMatch(/manager/i);
  });

  it('says no before a card is drawn wherever the RPC would refuse a manager, and nowhere else', () => {
    const say = (name: string, args: Record<string, unknown>, facts: ManagerFacts = {}) => managerRefusal(actionByName(name)!, args, facts, 'me');
    // A new café item, a price on something on sale, and switching a promotion on go through Protocols.
    expect(say('add_menu_item', { live: false }, { category_kind: 'cafe' })).toMatch(/protocols/);
    expect(say('add_menu_item', { live: true }, { category_kind: 'shop' })).toMatch(/protocols/);
    expect(say('add_menu_item', { live: false }, { category_kind: 'shop' })).toBeNull();
    expect(say('add_menu_size', {}, { item_sold: true })).toMatch(/protocols/);
    expect(say('change_price', { price_iqd: 5000 }, { item_sold: true, price_iqd: 4000 })).toMatch(/protocols/);
    expect(say('change_price', { price_iqd: 5000 }, { item_sold: false, price_iqd: 4000 })).toBeNull();
    expect(say('promotion_on_off', { enabled: true }, { promotion_enabled: false })).toMatch(/protocols/);
    expect(say('promotion_on_off', { enabled: false }, { promotion_enabled: true })).toBeNull();
    // Points: 1,000 a day at most, never one's own (loyalty_adjust).
    expect(say('loyalty_points', { customer_id: 'c', points: 1001 })).toMatch(/1,000/);
    expect(say('loyalty_points', { customer_id: 'me', points: 10 })).toMatch(/own points/);
    expect(say('loyalty_points', { customer_id: 'c', points: 1000 })).toBeNull();
    for (const a of ASSISTANT_ACTIONS.filter((x) => x.owner_only)) expect(managerRefusal(a, {}, {}), a.name).toMatch(/owner/);
    for (const a of actionsFor('manager').filter((x) => !x.manager_limit)) expect(managerRefusal(a, {}, {}, 'me'), a.name).toBeNull();
  });
});

describe('a PIN card proves the PIN first', () => {
  // verify_manager_pin leaves the grant that refund, void and the points read; it
  // RETURNS null for a wrong PIN and raises PIN_LOCKED after too many.
  it('takes the grant with the typed PIN, and names a wrong or locked one', async () => {
    const calls: unknown[] = [];
    const answer = (res: { data: unknown; error: { code: string } | null }) => (name: string, params: Record<string, unknown>) => {
      calls.push([name, params]);
      return Promise.resolve(res);
    };
    expect(await provePin('4321', answer({ data: 'a-manager', error: null }))).toBeNull();
    expect(calls).toEqual([['verify_manager_pin', { p_pin: '4321' }]]);
    expect(await provePin('4321', answer({ data: null, error: null }))).toBe('PIN_INVALID');
    expect(await provePin('4321', answer({ data: null, error: { code: 'PIN_LOCKED' } }))).toBe('PIN_LOCKED');
    expect(await provePin('4321', answer({ data: null, error: { code: 'INTERNAL' } }))).toBe('UPSTREAM');
    expect(await provePin('4321', () => Promise.reject(new Error('net')))).toBe('UPSTREAM');
  });
});

describe.skipIf(!up || !docker)('0475 what a manager’s assistant reads', () => {
  let r: Results = {};
  let ids: Record<string, string> = {};

  beforeAll(() => {
    r = scenario([
      LET('vb', `insert into venues (slug, name_en, name_ar, status) values ('am-' || substr(md5(random()::text), 1, 8), 'AM branch B', 'فرع ب', 'open') returning id`),
      MK('mb', 'manager', 'vb'),
      MK('blocked', 'manager'),
      MK('nostock', 'manager'),
      MK('cook', 'chef'),
      FX(`update staff set blocked_areas = '{assistant}' where id = {{blocked}}::uuid`),
      FX(`update staff set blocked_areas = '{stock}' where id = {{nostock}}::uuid`),
      FX(`insert into courts (venue_id, name_en, name_ar, duration_options, sort_order, is_active)
          values ({{venue}}::uuid, 'AM court A', 'أ', '{60}', 991, true), ({{vb}}::uuid, 'AM court B', 'ب', '{60}', 992, true)`),
      FX(`insert into main_cash_entries (venue_id, kind, amount_iqd, delta_iqd, paid_from, category, payee, note, source, source_id, occurred_on, logged_by)
          values ({{venue}}::uuid, 'payment', 111000, -111000, 'safe', 'wages', 'AM secret payee', 'AM secret note', 'wage', gen_random_uuid(), current_date, {{owner}}::uuid),
                 ({{venue}}::uuid, 'payment', 222000, -222000, 'safe', 'rent', 'AM landlord', 'AM rent', 'manual', null, current_date, {{owner}}::uuid),
                 ({{vb}}::uuid, 'payment', 333000, -333000, 'safe', 'rent', 'AM landlord B', 'AM rent B', 'manual', null, current_date, {{owner}}::uuid)`),
      FX(`insert into audit_log (actor_id, actor_role, action, entity, entity_id, venue_id)
          values ({{owner}}::uuid, 'owner', 'staff.wage.set', 'staff_wages', 'am-wage', {{venue}}::uuid),
                 ({{owner}}::uuid, 'owner', 'staff.rename', 'staff', 'am-rename', {{venue}}::uuid)`),
      Q('ids', `select jsonb_object_agg(name, val) from pg_temp.vars`),
      T('user_owner', 'owner', `select to_jsonb(app.assistant_user())`),
      T('user_mgr', 'manager', `select to_jsonb(app.assistant_user())`),
      T('user_cook', 'cook', `select to_jsonb(app.assistant_user())`),
      // Outside the assistant the owner's reports stay the owner's.
      T('direct_report', 'manager', `select to_jsonb(app.analytics_daily_sales(current_date - 7, current_date))`),
      T('direct_reader', 'manager', `select app.assistant_safe_summary(current_date - 7, current_date, true)`),
      ...RPC_TOOLS.flatMap((t) => [run(`m:${t}`, 'manager', t), run(`c:${t}`, 'cook', t), run(`o:${t}`, 'owner', t)]),
      T('still_closed', 'manager', `select to_jsonb(app.assistant_reader())`),
      run('courts_mb', 'mb', 'assistant_courts_and_rates'),
      table('courts_t_m', 'manager', 'courts', AM_COURTS),
      table('courts_t_mb', 'mb', 'courts', AM_COURTS),
      table('courts_t_o', 'owner', 'courts', AM_COURTS),
      table('venues_mb', 'mb', 'venues'),
      table('closed_t_m', 'manager', 'llm_usage'),
      table('closed_t_o', 'owner', 'llm_usage'),
      table('unknown_t_m', 'manager', 'no_such_table'),
      run('safe_m', 'manager', 'assistant_safe_summary', `jsonb_build_object('p_from', current_date, 'p_to', current_date, 'p_rows', true)`),
      run('safe_o', 'owner', 'assistant_safe_summary', `jsonb_build_object('p_from', current_date, 'p_to', current_date, 'p_rows', true)`),
      run('safe_mb', 'mb', 'assistant_safe_summary', `jsonb_build_object('p_from', current_date, 'p_to', current_date, 'p_rows', true)`),
      table('audit_m', 'manager', 'audit_log', AM_AUDIT),
      table('audit_o', 'owner', 'audit_log', AM_AUDIT),
      run('stock_blocked', 'nostock', 'assistant_stock_view', `jsonb_build_object('p_view', 'on_hand')`),
      T('area_blocked', 'blocked', `select to_jsonb(app.area_blocked_rpc('assistant_run_tool'))`),
      T('area_open', 'manager', `select to_jsonb(app.area_blocked_rpc('assistant_run_tool'))`),
    ]);
    ids = data(r, 'ids');
  });

  it('assistant_user is the owner and a manager', () => {
    expect([data(r, 'user_owner'), data(r, 'user_mgr'), data(r, 'user_cook')]).toEqual([true, true, false]);
  });

  it('answers a manager on every tool the owner has, but for the wages', () => {
    expect(OWNER_ONLY_RPCS.length).toBeGreaterThan(0);
    for (const t of RPC_TOOLS) {
      const got = code(r, `m:${t}`);
      if (OWNER_ONLY_RPCS.includes(t)) expect(got, t).toBe('ASSISTANT_OWNER_ONLY');
      else {
        expect(WALL, `${t} → ${got}`).not.toContain(got);
        expect(got, t).toBe(code(r, `o:${t}`));
      }
    }
  });

  it('refuses everyone else on every tool', () => {
    for (const t of RPC_TOOLS) expect(code(r, `c:${t}`), t).toBe('FORBIDDEN');
  });

  it('opens nothing outside the assistant', () => {
    expect(code(r, 'direct_report')).toBe('FORBIDDEN');
    expect(code(r, 'direct_reader')).toMatch(/permission denied|FORBIDDEN/);
  });

  it('keeps a manager to their own branches', () => {
    const names = (label: string) => JSON.stringify(data(r, label));
    expect(names('courts_t_m')).toContain('AM court A');
    expect(names('courts_t_m')).not.toContain('AM court B');
    expect(names('courts_t_mb')).toContain('AM court B');
    expect(names('courts_t_mb')).not.toContain('AM court A');
    expect(names('courts_t_o')).toContain('AM court A');
    expect(names('courts_t_o')).toContain('AM court B');
    expect(names('courts_mb')).not.toContain('AM court A');
    expect(names('venues_mb')).toContain(ids.vb);
    expect(names('venues_mb')).not.toContain(ids.venue);
    expect(names('safe_m')).not.toContain('AM landlord B');
    expect(names('safe_mb')).toContain('AM landlord B');
  });

  it('refuses the owner’s tables by name, never as an empty answer', () => {
    expect(code(r, 'closed_t_m')).toBe('ASSISTANT_OWNER_ONLY');
    expect(code(r, 'closed_t_o')).toBeNull();
    expect(code(r, 'unknown_t_m')).not.toBeNull();
  });

  it('shows a wage payment’s amount without whose it was, and no wage rows of the audit log', () => {
    const mine = JSON.stringify(data(r, 'safe_m'));
    expect(mine).toContain('111000');
    expect(mine).not.toContain('AM secret');
    expect(mine).toContain('AM landlord');
    expect(JSON.stringify(data(r, 'safe_o'))).toContain('AM secret payee');
    expect(JSON.stringify(data(r, 'audit_m'))).toContain('am-rename');
    expect(JSON.stringify(data(r, 'audit_m'))).not.toContain('staff.wage');
    expect(JSON.stringify(data(r, 'audit_o'))).toContain('am-wage');
  });

  it('a page the owner blocked stays blocked inside the assistant, and the assistant itself can be blocked', () => {
    expect(code(r, 'stock_blocked')).toBe('AREA_BLOCKED');
    // The request hook (app.pre_request) refuses on this answer before the call runs.
    expect(data(r, 'area_blocked')).toBe(true);
    expect(data(r, 'area_open')).toBe(false);
  });
});

describe.skipIf(!up || !docker)('0475 chats and 0476 the owner’s notice', () => {
  let r: Results = {};

  const chat = (name: string, who: string) => LET(name, `insert into assistant_conversations (owner_id, title) values ({{${who}}}::uuid, 'AM ${name}') returning id`);
  const card = (name: string, conv: string, id: string, status: string, done: number) =>
    LET(name, `insert into assistant_messages (conversation_id, seq, role, content, sources) select {{${conv}}}::uuid, (select coalesce(max(seq), 0) + 1 from assistant_messages where conversation_id = {{${conv}}}::uuid), 'assistant', '"ok"'::jsonb, ${CARD(id, status, done)} returning id`);
  const seen = (label: string, who: string) =>
    T(label, who, `select coalesce(jsonb_agg(title order by title), '[]') from assistant_conversations where id in ({{cm}}::uuid, {{co}}::uuid)`);
  const done = (label: string, who: string, msg: string, id: string) => T(label, who, `select to_jsonb(app.assistant_action_done({{${msg}}}::uuid, {{${id}}}::uuid))`);

  beforeAll(() => {
    r = scenario([
      MK('m2', 'manager'),
      ...['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => LET(p, `select gen_random_uuid()`)),
      chat('cm', 'manager'),
      chat('co', 'owner'),
      card('a1', 'cm', 'p1', 'done', 1),
      card('a2', 'cm', 'p2', 'failed', 0),
      card('a3', 'cm', 'p3', 'proposed', 0),
      card('a4', 'co', 'p4', 'done', 1),
      card('a5', 'cm', 'p5', 'failed', 1),
      seen('s_m', 'manager'),
      seen('s_o', 'owner'),
      seen('s_m2', 'm2'),
      T('msg_m', 'manager', `select to_jsonb(count(*)) from assistant_messages where conversation_id in ({{cm}}::uuid, {{co}}::uuid)`),
      T('scope_other', 'manager', `select to_jsonb(app.assistant_set_scopes({{co}}::uuid, '{howto}'))`),
      T('archive_other', 'manager', `select to_jsonb(app.assistant_archive_conversation({{co}}::uuid)::text)`),
      T('scope_own', 'manager', `select to_jsonb(app.assistant_set_scopes({{cm}}::uuid, '{howto}'))`),
      T('cap_m', 'manager', `select to_jsonb(app.assistant_set_monthly_cap(1000000)::text)`),
      T('default_m', 'manager', `select to_jsonb(app.assistant_set_default_model('claude-opus-5-5')::text)`),
      // A PIN card end to end: refused without the PIN, done with it, and the grant is spent.
      LET('guest', `select gen_random_uuid()`),
      FX(`insert into auth.users (id, email, raw_user_meta_data, aud, role)
          values ({{guest}}::uuid, 'am-guest-' || {{guest}} || '@test.touch.local', '{}', 'authenticated', 'authenticated')`),
      T('set_pin', 'owner', `select to_jsonb(app.set_staff_pin({{manager}}::uuid, '518273')::text)`),
      T('points_no_pin', 'manager', `select to_jsonb(app.loyalty_adjust({{guest}}::uuid, 10, 'AM gift')::text)`),
      T('pin_wrong', 'manager', `select to_jsonb(app.verify_manager_pin('111119'))`),
      T('pin_right', 'manager', `select to_jsonb(app.verify_manager_pin('518273'))`),
      T('points_pin', 'manager', `select to_jsonb(app.loyalty_adjust({{guest}}::uuid, 10, 'AM gift')::text)`),
      T('points_again', 'manager', `select to_jsonb(app.loyalty_adjust({{guest}}::uuid, 10, 'AM gift')::text)`),
      done('d_other', 'm2', 'a1', 'p1'),
      done('d_first', 'manager', 'a1', 'p1'),
      done('d_again', 'manager', 'a1', 'p1'),
      done('d_nothing', 'manager', 'a2', 'p2'),
      done('d_waiting', 'manager', 'a3', 'p3'),
      done('d_owner', 'owner', 'a4', 'p4'),
      done('d_partial', 'manager', 'a5', 'p5'),
      Q('audit', `select jsonb_agg(jsonb_build_object('entity_id', entity_id, 'actor', actor_id, 'after', after) order by at, id) from audit_log
                   where action = 'assistant.action' and entity_id in ({{p1}}, {{p2}}, {{p3}}, {{p4}}, {{p5}})`),
      Q('pushes', `select jsonb_agg(jsonb_build_object('to', o.profile_id, 'payload', o.payload)) from notification_outbox o
                    where o.payload->>'title_key' = 'assistant_action' and o.payload->>'dedupe' = 'assistant_action:' || {{manager}}`),
      Q('ids', `select jsonb_object_agg(name, val) from pg_temp.vars`),
    ]);
  });

  it('a manager sees their own chats, the owner every one', () => {
    expect(data(r, 's_m')).toEqual(['AM cm']);
    expect(data(r, 's_o')).toEqual(['AM cm', 'AM co']);
    expect(data(r, 's_m2')).toEqual([]);
    expect(data(r, 'msg_m')).toBe(4);
  });

  it('a manager changes their own chats only, and neither the cap nor the default model', () => {
    expect(code(r, 'scope_other')).toBe('CONVERSATION_NOT_FOUND');
    expect(code(r, 'archive_other')).toBe('CONVERSATION_NOT_FOUND');
    expect(code(r, 'scope_own')).toBeNull();
    expect(code(r, 'cap_m')).toBe('FORBIDDEN');
    expect(code(r, 'default_m')).toBe('FORBIDDEN');
  });

  it('a PIN action needs the PIN the card asks for, each time', () => {
    expect(code(r, 'points_no_pin')).toBe('PIN_GRANT_REQUIRED');
    expect(data(r, 'pin_wrong')).toBeNull();
    expect(data(r, 'pin_right')).toBe(data<Record<string, string>>(r, 'ids').manager);
    expect(code(r, 'points_pin')).toBeNull();
    expect(code(r, 'points_again')).toBe('PIN_GRANT_REQUIRED');
  });

  it('tells the owner once of an action that changed something, and nobody of one that did not', () => {
    const ids = data<Record<string, string>>(r, 'ids');
    expect(code(r, 'd_other')).toBe('ASSISTANT_MESSAGE_NOT_FOUND');
    expect([data(r, 'd_first'), data(r, 'd_again'), data(r, 'd_nothing'), data(r, 'd_waiting'), data(r, 'd_owner'), data(r, 'd_partial')]).toEqual([
      true, false, false, false, false, true,
    ]);
    const rows = data<Array<{ entity_id: string; actor: string; after: Record<string, unknown> }>>(r, 'audit');
    expect(rows.map((x) => x.entity_id).sort()).toEqual([ids.p1, ids.p5].sort());
    expect(rows.find((x) => x.entity_id === ids.p1)).toMatchObject({
      actor: ids.manager,
      after: { action: 'Move cash', action_ar: 'نقل النقد', details: 'From: Safe · Amount: 50,000 IQD', finished: true },
    });
    expect(rows.find((x) => x.entity_id === ids.p5)!.after.finished).toBe(false);
    // Two actions in a few minutes are one push, to the owners only, and it names the person alone.
    const pushes = data<Array<{ to: string; payload: Record<string, unknown> }>>(r, 'pushes');
    expect(pushes.filter((p) => p.to === ids.owner)).toHaveLength(1);
    expect(pushes.map((p) => p.to)).not.toContain(ids.manager);
    expect(Object.keys((pushes[0]!.payload.params ?? {}) as object)).toEqual(['name']);
  });
});
