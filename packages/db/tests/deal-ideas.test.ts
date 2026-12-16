/**
 * Deal ideas (20261115000427_deal_ideas.sql):
 *
 *   * the groups (app.deal_segment_members) select exactly the guests their rule says, from the
 *     branch's settled tabs, never staff;
 *   * the suggester's input is counts and averages only, and only the owner reads it;
 *   * approving freezes the group: a private promotion only those guests see, pick and get at a
 *     till (and lose when the bill's customer changes), a push campaign and its queue;
 *   * the queue hands push_per_minute guests a minute to the outbox, skipping who did not say yes;
 *   * stop cancels what is left, and switches the deal off when nobody heard of it;
 *   * the guest's own yes or no to deal notifications.
 *
 * Each case is one rolled-back psql transaction (stores-harness `scenario`). Without docker the
 * suite skips.
 */
import { describe, expect, it } from 'vitest';
import { stackAvailable } from './helpers';
import { dockerReachable, ok, Q, refused, scenario, T, X, type Results } from './stores-harness';
import { checkIdeas, fakeIdeas, numbersIn, readInputs, type DealInputs } from '../supabase/functions/deal-ideas/ideas';
import { dealMessage } from '../supabase/functions/send-push/dealMessage';

const up = await stackAvailable();
const docker = up && dockerReachable();

let seq = 0;
function phone(): string {
  seq += 1;
  return `+96478${String((Date.now() % 1e6) * 100 + seq).padStart(8, '0').slice(-8)}`;
}

const PRE = String.raw`
set constraints all immediate;

-- The planted lines name made-up menu items: those foreign keys are dropped inside the
-- transaction and come back with the rollback (loyalty-deals-perks.test.ts does the same).
do $drop_fk$
declare r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
      from pg_constraint c
     where c.contype = 'f' and c.conrelid = 'public.order_items'::regclass
       and c.confrelid in ('public.menu_items'::regclass, 'public.menu_item_variants'::regclass)
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $drop_fk$;

create function pg_temp.var(p_name text) returns text language sql as $f$
  select val from pg_temp.vars where name = p_name
$f$;

create function pg_temp.put(p_name text, p_val text) returns void language sql as $f$
  insert into pg_temp.vars values (p_name, p_val) on conflict (name) do update set val = excluded.val
$f$;

-- A guest; p_push: said yes to deal notifications and has a device.
create function pg_temp.guest(p_name text, p_phone text, p_push boolean) returns uuid language plpgsql as $f$
declare v uuid := gen_random_uuid();
begin
  perform set_config('request.jwt.claims', '', true);
  insert into auth.users (id, email, raw_user_meta_data, aud, role, phone, phone_confirmed_at)
  values (v, 'dli-' || p_name || '-' || v || '@test.touch.local', jsonb_build_object('full_name', 'DLI ' || p_name),
          'authenticated', 'authenticated', app.phone_digits(p_phone), now());
  if p_push then
    update profiles set offers_push = true, expo_push_token = 'ExponentPushToken[dli' || replace(left(v::text, 8), '-', '') || ']'
     where id = v;
  end if;
  perform pg_temp.put(p_name, v::text);
  return v;
end $f$;

create function pg_temp.day() returns uuid language plpgsql as $f$
declare v uuid;
begin
  select val::uuid into v from pg_temp.vars where name = '_day';
  if v is not null then return v; end if;
  insert into day_sessions (venue_id, business_date, status, opened_by, opening_float_iqd)
  values (pg_temp.var('venue')::uuid, date '2001-01-01' + (random() * 3000)::int, 'open',
          pg_temp.var('manager')::uuid, 0)
  returning id into v;
  perform pg_temp.put('_day', v::text);
  return v;
end $f$;

-- A settled tab of p_guest p_days_ago days ago: p_total in all, p_court of it the court fee.
create function pg_temp.paid(p_guest text, p_days_ago int, p_total bigint, p_court bigint default 0)
returns void language plpgsql as $f$
declare v uuid;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into tabs (venue_id, day_session_id, kind, status, label, opened_by_staff_id, customer_id)
  values (pg_temp.var('venue')::uuid, pg_temp.day(), 'cafe', 'open', 'DLI', pg_temp.var('cashier')::uuid,
          pg_temp.var(p_guest)::uuid)
  returning id into v;
  update tabs set status = 'settled', settled_at = now() - make_interval(days => p_days_ago),
                  total_iqd = p_total, court_iqd = p_court
   where id = v;
end $f$;

-- An open café tab with a customer (or none), and one 10,000 IQD line on it.
create function pg_temp.tab(p_name text, p_customer text) returns uuid language plpgsql as $f$
declare v uuid; o uuid;
begin
  perform set_config('request.jwt.claims', '', true);
  insert into tabs (venue_id, day_session_id, kind, status, label, opened_by_staff_id, customer_id)
  values (pg_temp.var('venue')::uuid, pg_temp.day(), 'cafe', 'open', 'DLI ' || p_name, pg_temp.var('cashier')::uuid,
          case when p_customer is not null then pg_temp.var(p_customer)::uuid end)
  returning id into v;
  insert into orders (tab_id, source, placed_by_staff_id, venue_id)
  values (v, 'till', pg_temp.var('cashier')::uuid, pg_temp.var('venue')::uuid)
  returning id into o;
  insert into order_items (order_id, menu_item_id, variant_id, qty, unit_price_iqd, line_total_iqd)
  values (o, gen_random_uuid(), gen_random_uuid(), 1, 10000, 10000);
  perform pg_temp.put(p_name, v::text);
  return v;
end $f$;

-- An idea as the edge function writes it.
create function pg_temp.idea(p_name text, p_rule jsonb) returns uuid language plpgsql as $f$
declare v uuid;
begin
  perform set_config('request.jwt.claims', '', true);
  perform app.deal_ideas_store(pg_temp.var('venue')::uuid, jsonb_build_array(jsonb_build_object(
    'rule', p_rule, 'percent', 10, 'validDays', 7, 'sendHour', 14,
    'titleEn', '10% off for you', 'titleAr', 'خصم ١٠٪ لك',
    'bodyEn', 'Thanks for coming back: 10% off your next café bill this week.',
    'bodyAr', 'شكرًا لعودتك: خصم ١٠٪ على فاتورة المقهى القادمة هذا الأسبوع.',
    'whyEn', 'Your best guests.', 'whyAr', 'أفضل ضيوفك.')), 'fake');
  select id into v from deal_ideas where status = 'suggested' order by created_at desc limit 1;
  perform pg_temp.put(p_name, v::text);
  return v;
end $f$;

-- Nothing another suite left listed or automatic gets in the way (rolled back with the rest).
update promotions set enabled = false where enabled;
update loyalty_settings set enabled = true where id;
`;

const GUEST = (name: string, push = false) => X(`select pg_temp.guest('${name}', '${phone()}', ${push})`);
const PAID = (guest: string, daysAgo: number, total: number, court = 0) =>
  X(`select pg_temp.paid('${guest}', ${daysAgo}, ${total}, ${court})`);
const TAB = (name: string, customer: string | null) =>
  X(`select pg_temp.tab('${name}', ${customer ? `'${customer}'` : 'null'})`);
const IDEA = (name: string, rule: string) => X(`select pg_temp.idea('${name}', '${rule}'::jsonb)`);
const MEMBERS = (label: string, rule: string) =>
  Q(
    label,
    `select coalesce(jsonb_agg(v.name order by v.name), '[]'::jsonb)
       from app.deal_segment_members({{venue}}::uuid, '${rule}'::jsonb) m
       join pg_temp.vars v on v.val = m::text`,
  );
const APPROVE = (label: string, who: string, idea: string, rule: string, sendIn = "interval '1 hour'", perMinute = 100) =>
  T(
    label,
    who,
    `select app.approve_deal_idea({{${idea}}}::uuid, '${rule}'::jsonb, 15, 7,
       'A thank-you deal', 'عرض شكر', '15% off your café bill this week.', 'خصم ١٥٪ على فاتورة المقهى هذا الأسبوع.',
       now() + ${sendIn}, ${perMinute})`,
  );

function run(tag: string, body: string[]): Results {
  return scenario(tag, [PRE, ...body]);
}

const BIG = '{"segment":"big_spenders","days":30,"minSpendIqd":100000}';

describe.skipIf(!docker)('deal groups (0427)', () => {
  it('each segment selects exactly its guests, never staff', () => {
    const r = run('dli-groups', [
      GUEST('big'),
      PAID('big', 3, 80000),
      PAID('big', 12, 40000, 20000),
      GUEST('small'),
      PAID('small', 4, 20000),
      GUEST('old_big'),
      PAID('old_big', 45, 300000),
      // slipping: three days 30-90 days ago, nothing since
      GUEST('slip'),
      PAID('slip', 40, 10000),
      PAID('slip', 55, 10000),
      PAID('slip', 70, 10000),
      // came back last week: not slipping
      GUEST('back'),
      PAID('back', 40, 10000),
      PAID('back', 55, 10000),
      PAID('back', 70, 10000),
      PAID('back', 6, 10000),
      // new: one day, ten days ago; too fresh: one day yesterday
      GUEST('new'),
      PAID('new', 10, 15000),
      GUEST('fresh'),
      PAID('fresh', 1, 15000),
      // court only: two days with court fees and no café goods
      GUEST('court'),
      PAID('court', 5, 40000, 40000),
      PAID('court', 20, 40000, 40000),
      // café only
      GUEST('cafe'),
      PAID('cafe', 5, 9000),
      PAID('cafe', 9, 7000),
      // an active staff member who spends like a big spender is never a guest
      X(`insert into pg_temp.vars values ('staffer', {{cashier}})`),
      X(`select pg_temp.paid('cashier', 2, 500000)`),
      MEMBERS('big', BIG),
      MEMBERS('slip', '{"segment":"slipping","quietDays":21,"minVisits":3,"lookbackDays":90}'),
      MEMBERS('new', '{"segment":"new_guests","days":30}'),
      MEMBERS('court', '{"segment":"court_only","days":60,"minVisits":2}'),
      MEMBERS('cafe', '{"segment":"cafe_only","days":60,"minVisits":2}'),
    ]);
    expect(ok(r, 'big')).toEqual(['big']);
    expect(ok(r, 'slip')).toEqual(['slip']);
    expect(ok<string[]>(r, 'new')).toContain('new');
    expect(ok<string[]>(r, 'new')).not.toContain('fresh');
    expect(ok<string[]>(r, 'court')).toEqual(['court']);
    expect(ok<string[]>(r, 'cafe')).toContain('cafe');
    expect(ok<string[]>(r, 'cafe')).not.toContain('staffer');
  });

  it('refuses a rule it does not know, the suggester input is the owner\'s alone and names nobody', () => {
    const r = run('dli-inputs', [
      GUEST('big', true),
      PAID('big', 3, 150000),
      GUEST('mid'),
      PAID('mid', 3, 60000),
      T('stray', 'owner', `select app.deal_idea_preview('{"segment":"big_spenders","minSpendIqd":5000,"lang":"ar"}'::jsonb, now(), 100)`),
      T('range', 'owner', `select app.deal_idea_preview('{"segment":"big_spenders","minSpendIqd":5}'::jsonb, now(), 100)`),
      T('seg', 'owner', `select app.deal_idea_preview('{"segment":"everyone"}'::jsonb, now(), 100)`),
      T('rate', 'owner', `select app.deal_idea_preview('${BIG}'::jsonb, now(), 5000)`),
      T('preview', 'owner', `select app.deal_idea_preview('${BIG}'::jsonb, now() + interval '1 day', 100)`),
      T('preview_mgr', 'manager', `select app.deal_idea_preview('${BIG}'::jsonb, now(), 100)`),
      T('inputs', 'owner', `select app.deal_idea_inputs()`),
      T('inputs_mgr', 'manager', `select app.deal_idea_inputs()`),
      T('inputs_guest', 'big', `select app.deal_idea_inputs()`),
      T('store_owner', 'owner', `select app.deal_ideas_store({{venue}}::uuid, '[]'::jsonb, 'fake')`),
    ]);
    expect(refused(r, 'stray')).toMatch(/^BAD_RULE(:|$)/);
    expect(refused(r, 'range')).toMatch(/^BAD_RULE(:|$)/);
    expect(refused(r, 'seg')).toMatch(/^BAD_RULE(:|$)/);
    expect(refused(r, 'rate')).toMatch(/^INVALID_ARGUMENT(:|$)/);
    expect(ok(r, 'preview')).toMatchObject({ guests: 1, reachable: 1, notOptedIn: 0, noDevice: 0, perMinute: 100, minutes: 1 });
    expect(refused(r, 'preview_mgr')).toMatch(/^FORBIDDEN(:|$)/);
    expect(refused(r, 'inputs_mgr')).toMatch(/^FORBIDDEN(:|$)/);
    expect(refused(r, 'inputs_guest')).toMatch(/^FORBIDDEN(:|$)/);
    // the writer is the service role's: an owner session cannot call it at all
    expect(refused(r, 'store_owner')).toMatch(/permission denied/);

    const inputs = ok<{ groups: Array<Record<string, unknown>>; venueId: string }>(r, 'inputs');
    // counts and averages only: no profile id, phone or name reaches the suggester
    const text = JSON.stringify({ ...inputs, venueId: null });
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(text).not.toMatch(/DLI|phone|full_name|\+964/);
    const spenders = inputs.groups.filter((g) => (g.rule as { segment: string }).segment === 'big_spenders');
    expect(spenders.length).toBeGreaterThan(0);
    for (const g of spenders) expect(((g.rule as { minSpendIqd: number }).minSpendIqd) % 5000).toBe(0);
    expect(inputs.groups.map((g) => (g.rule as { segment: string }).segment)).toEqual(
      expect.arrayContaining(['slipping', 'new_guests', 'court_only', 'cafe_only']),
    );
  });
});

describe.skipIf(!docker)('approving a deal idea (0427)', () => {
  it('freezes the group into a private deal only they can see, pick and use', () => {
    const r = run('dli-approve', [
      GUEST('in', true),
      PAID('in', 3, 150000),
      GUEST('in2'),
      PAID('in2', 4, 120000),
      GUEST('out', true),
      PAID('out', 3, 20000),
      IDEA('idea', BIG),
      T('ideas', 'owner', `select app.deal_ideas_overview()`),
      T('mgr', 'manager', `select app.approve_deal_idea({{idea}}::uuid, '${BIG}'::jsonb, 15, 7, 'a', 'b', 'c', 'd', now() + interval '1 hour', 100)`),
      T('past', 'owner', `select app.approve_deal_idea({{idea}}::uuid, '${BIG}'::jsonb, 15, 7, 'a', 'b', 'c', 'd', now(), 100)`),
      T('pct', 'owner', `select app.approve_deal_idea({{idea}}::uuid, '${BIG}'::jsonb, 80, 7, 'a', 'b', 'c', 'd', now() + interval '1 hour', 100)`),
      T('notext', 'owner', `select app.approve_deal_idea({{idea}}::uuid, '${BIG}'::jsonb, 15, 7, '', 'b', 'c', 'd', now() + interval '1 hour', 100)`),
      T('other_seg', 'owner', `select app.approve_deal_idea({{idea}}::uuid, '{"segment":"new_guests","days":30}'::jsonb, 15, 7, 'a', 'b', 'c', 'd', now() + interval '1 hour', 100)`),
      T('nobody', 'owner', `select app.approve_deal_idea({{idea}}::uuid, '{"segment":"big_spenders","days":30,"minSpendIqd":90000000}'::jsonb, 15, 7, 'a', 'b', 'c', 'd', now() + interval '1 hour', 100)`),
      // sent now: the deal starts at the send time, so move it into the past for the till checks
      APPROVE('approve', 'owner', 'idea', BIG),
      APPROVE('again', 'owner', 'idea', BIG),
      X(`update promotions set starts_at = now() - interval '1 minute' where audience_only`),
      Q('promo', `select to_jsonb(p) - 'created_at' - 'updated_at' from promotions p where p.audience_only`),
      Q('audience', `select to_jsonb(count(*)) from promotion_audience a join promotions p on p.id = a.promotion_id where p.audience_only`),
      Q('queue', `select jsonb_agg(q.status order by q.id) from marketing_push_queue q`),
      Q('campaign', `select jsonb_build_object('channel', c.channel, 'status', c.status, 'perMinute', c.push_per_minute)
                       from marketing_campaigns c where c.deal_idea_id = {{idea}}::uuid`),
      T('in_deals', 'in', `select app.my_deals()`),
      T('out_deals', 'out', `select app.my_deals()`),
      T('out_ladder', 'out', `select app.my_loyalty()`),
      X(`select pg_temp.put('deal', (select id::text from promotions where audience_only))`),
      T('out_pick', 'out', `select app.pick_deal({{deal}}::uuid)`),
      T('in_pick', 'in', `select app.pick_deal({{deal}}::uuid)`),
      // the till: offered on the member's bill, never on someone else's
      TAB('tab_in', 'in'),
      TAB('tab_out', 'out'),
      T('elig_in', 'cashier', `select app.eligible_promotions({{tab_in}}::uuid)`),
      T('elig_out', 'cashier', `select app.eligible_promotions({{tab_out}}::uuid)`),
      // the owner switched it to automatic in the editor: still nobody else's
      X(`update promotions set auto = true where audience_only`),
      T('elig_out_auto', 'cashier', `select app.eligible_promotions({{tab_out}}::uuid)`),
      X(`update promotions set auto = false where audience_only`),
      // applied on the member's bill, then the bill moves to someone outside the group
      T('apply', 'cashier', `select app.apply_best_promotion({{tab_in}}::uuid, null, 'dli-apply-' || gen_random_uuid(), null)`),
      Q('applied', `select to_jsonb(count(*)) from promotion_redemptions where tab_id = {{tab_in}}::uuid`),
      T('move', 'cashier', `select app.set_tab_customer({{tab_in}}::uuid, {{out}}::uuid)`),
      Q('after_move', `select to_jsonb(count(*)) from promotion_redemptions where tab_id = {{tab_in}}::uuid`),
      Q('audit', `select to_jsonb(count(*)) from audit_log where action = 'marketing.deal_approve'`),
    ]);
    const ideas = ok<{ ideas: Array<{ guests: number; reachable: number }> }>(r, 'ideas').ideas;
    expect(ideas).toHaveLength(1);
    expect(ideas[0]).toMatchObject({ guests: 2, reachable: 1 });
    expect(refused(r, 'mgr')).toMatch(/^FORBIDDEN(:|$)/);
    expect(refused(r, 'past')).toMatch(/^SEND_TIME_INVALID(:|$)/);
    expect(refused(r, 'pct')).toMatch(/^INVALID_ARGUMENT(:|$)/);
    expect(refused(r, 'notext')).toMatch(/^TEXT_REQUIRED(:|$)/);
    expect(refused(r, 'other_seg')).toMatch(/^BAD_RULE(:|$)/);
    expect(refused(r, 'nobody')).toMatch(/^AUDIENCE_EMPTY(:|$)/);
    expect(ok(r, 'approve')).toMatchObject({ guests: 2, reachable: 1, notOptedIn: 1, perMinute: 100, minutes: 1 });
    expect(refused(r, 'again')).toMatch(/^SUBMISSION_DECIDED(:|$)/);
    expect(ok(r, 'promo')).toMatchObject({
      type: 'percent', value: 15, auto: false, in_app: true, audience_only: true, enabled: true,
      public_code: null, scope: {}, limits: { perCustomer: 1 },
    });
    expect(ok(r, 'audience')).toBe(2);
    expect(ok(r, 'queue')).toEqual(['pending', 'pending']);
    expect(ok(r, 'campaign')).toEqual({ channel: 'push', status: 'scheduled', perMinute: 100 });

    const ids = (label: string) => ok<{ deals: Array<{ name_en: string }> }>(r, label).deals.map((d) => d.name_en);
    expect(ids('in_deals')).toContain('A thank-you deal');
    expect(ids('out_deals')).not.toContain('A thank-you deal');
    expect(JSON.stringify(ok(r, 'out_ladder'))).not.toContain('A thank-you deal');
    expect(refused(r, 'out_pick')).toMatch(/^DEAL_UNAVAILABLE(:|$)/);
    expect(ok<{ picked_id: string }>(r, 'in_pick').picked_id).toBeTruthy();

    const names = (label: string) => ok<Array<{ name_en: string }>>(r, label).map((p) => p.name_en);
    expect(names('elig_in')).toContain('A thank-you deal');
    expect(names('elig_out')).not.toContain('A thank-you deal');
    expect(names('elig_out_auto')).not.toContain('A thank-you deal');
    expect(ok(r, 'applied')).toBe(1);
    expect(ok(r, 'after_move')).toBe(0);
    expect(ok(r, 'audit')).toBe(1);
  });
});

describe.skipIf(!docker)('the push queue (0427)', () => {
  it('hands push_per_minute guests a minute to the outbox and skips who did not say yes', () => {
    const body: string[] = [];
    // 12 big spenders: 11 said yes and have a device, one did not say yes
    for (let i = 0; i < 12; i += 1) body.push(GUEST(`g${i}`, i !== 5), PAID(`g${i}`, 2, 200000));
    const r = run('dli-queue', [
      ...body,
      IDEA('idea', BIG),
      APPROVE('approve', 'owner', 'idea', BIG, "interval '1 hour'", 10),
      Q('before', `select app.marketing_push_release()`),
      X(`update marketing_campaigns set starts_at = now() - interval '1 minute' where deal_idea_id = {{idea}}::uuid`),
      Q('first', `select app.marketing_push_release()`),
      Q('after_first', `select jsonb_object_agg(s, n) from (select status s, count(*) n from marketing_push_queue group by 1) z`),
      Q('status', `select to_jsonb(c.status) from marketing_campaigns c where c.deal_idea_id = {{idea}}::uuid`),
      Q('second', `select app.marketing_push_release()`),
      Q('third', `select app.marketing_push_release()`),
      Q('after', `select jsonb_object_agg(s, n) from (select status s, count(*) n from marketing_push_queue group by 1) z`),
      Q('skip_reason', `select to_jsonb(q.reason) from marketing_push_queue q where q.status = 'skipped'`),
      Q('outbox', `select jsonb_build_object('n', count(*), 'kinds', jsonb_agg(distinct o.kind),
                     'payload', (array_agg(o.payload))[1])
                     from notification_outbox o where o.kind = 'deal_offer'`),
      Q('sends', `select jsonb_agg(jsonb_build_object('r', s.recipients, 'f', s.failed) order by s.at, s.id)
                    from marketing_sends s join marketing_campaigns c on c.id = s.campaign_id
                   where c.deal_idea_id = {{idea}}::uuid`),
      // stopping now cancels nothing (all handled) and keeps the deal: people have the message
      T('stop', 'owner', `select app.stop_deal_send((select id from marketing_campaigns where deal_idea_id = {{idea}}::uuid))`),
      T('stop_mgr', 'manager', `select app.stop_deal_send((select id from marketing_campaigns where deal_idea_id = {{idea}}::uuid))`),
    ]);
    expect(ok(r, 'approve')).toMatchObject({ guests: 12, reachable: 11, perMinute: 10, minutes: 2 });
    expect(ok(r, 'before')).toEqual({ sent: 0 });
    // ten rows a minute: 9 pushed + the one who did not say yes (it sorts somewhere in the first ten or not)
    const first = ok<{ sent: number }>(r, 'first').sent;
    expect([9, 10]).toContain(first);
    const af = ok<Record<string, number>>(r, 'after_first');
    expect((af.sent ?? 0) + (af.skipped ?? 0)).toBe(10);
    expect(af.pending).toBe(2);
    expect(ok(r, 'status')).toBe('live');
    expect(ok<{ sent: number }>(r, 'third').sent).toBe(0);
    expect(ok(r, 'after')).toEqual({ sent: 11, skipped: 1 });
    expect(ok(r, 'skip_reason')).toBe('not_opted_in');
    const outbox = ok<{ n: number; kinds: string[]; payload: Record<string, unknown> }>(r, 'outbox');
    expect(outbox.n).toBe(11);
    expect(outbox.kinds).toEqual(['deal_offer']);
    expect(outbox.payload).toMatchObject({
      route: 'deals', title_en: 'A thank-you deal', title_ar: 'عرض شكر',
      body_en: '15% off your café bill this week.',
    });
    const sends = ok<Array<{ r: number; f: number }>>(r, 'sends');
    expect(sends.reduce((a, s) => a + s.r, 0)).toBe(11);
    // a guest who never said yes is skipped, not a failed delivery
    expect(sends.every((s) => s.f === 0)).toBe(true);
    expect(ok(r, 'stop')).toMatchObject({ stopped: 0, sent: 11, dealOff: false });
    expect(refused(r, 'stop_mgr')).toMatch(/^FORBIDDEN(:|$)/);
  });

  it('stopping before anything went out cancels the campaign and switches the deal off', () => {
    const r = run('dli-stop', [
      GUEST('a', true),
      PAID('a', 2, 200000),
      IDEA('idea', BIG),
      APPROVE('approve', 'owner', 'idea', BIG),
      T('stop', 'owner', `select app.stop_deal_send((select id from marketing_campaigns where deal_idea_id = {{idea}}::uuid))`),
      Q('state', `select jsonb_build_object('campaign', c.status, 'deal', p.enabled,
                    'queue', (select jsonb_agg(q.status) from marketing_push_queue q where q.campaign_id = c.id))
                    from marketing_campaigns c join promotions p on p.id = c.promotion_id
                   where c.deal_idea_id = {{idea}}::uuid`),
      X(`update marketing_campaigns set starts_at = now() - interval '1 minute' where deal_idea_id = {{idea}}::uuid`),
      Q('release', `select app.marketing_push_release()`),
      IDEA('idea2', BIG),
      T('dismiss', 'owner', `select app.dismiss_deal_idea({{idea2}}::uuid)`),
      T('dismiss_again', 'owner', `select app.dismiss_deal_idea({{idea2}}::uuid)`),
    ]);
    expect(ok(r, 'stop')).toMatchObject({ stopped: 1, sent: 0, dealOff: true });
    expect(ok(r, 'state')).toEqual({ campaign: 'cancelled', deal: false, queue: ['cancelled'] });
    expect(ok(r, 'release')).toEqual({ sent: 0 });
    expect(ok(r, 'dismiss')).toMatchObject({ status: 'dismissed' });
    expect(refused(r, 'dismiss_again')).toMatch(/^SUBMISSION_DECIDED(:|$)/);
  });
});

describe.skipIf(!docker)('deal notifications consent (0427)', () => {
  it('the guest says yes or no; the first answer is stamped once', () => {
    const r = run('dli-consent', [
      GUEST('g'),
      Q('start', `select jsonb_build_object('on', p.offers_push, 'asked', p.offers_push_asked_at) from profiles p where p.id = {{g}}::uuid`),
      T('yes', 'g', `select app.set_offers_push(true)`),
      T('no', 'g', `select app.set_offers_push(false)`),
      T('null', 'g', `select app.set_offers_push(null)`),
      Q('stamps', `select jsonb_build_object('on', p.offers_push, 'same_asked', p.offers_push_asked_at <= p.offers_push_at)
                     from profiles p where p.id = {{g}}::uuid`),
    ]);
    expect(ok(r, 'start')).toEqual({ on: false, asked: null });
    expect(ok(r, 'yes')).toMatchObject({ offers_push: true });
    expect(ok(r, 'no')).toMatchObject({ offers_push: false });
    expect(refused(r, 'null')).toMatch(/^INVALID_ARGUMENT(:|$)/);
    expect(ok(r, 'stamps')).toEqual({ on: false, same_asked: true });
  });
});

// ---------------------------------------------------------------------------
// The edge functions' pure parts: the suggester's checks and the push copy
// ---------------------------------------------------------------------------
const INPUTS: DealInputs = readInputs({
  venueId: 'c0000000-0000-4000-8000-000000000001',
  today: '2026-11-15',
  optedIn: 40,
  groups: [
    { option: 'g1', rule: { segment: 'big_spenders', days: 30, minSpendIqd: 150000 }, guests: 12, reachable: 7,
      notOptedIn: 5, noDevice: 0, avgSpend30Iqd: 210000, avgVisits30: 5.5, cafeSharePct: 40 },
    { option: 'g2', rule: { segment: 'slipping', quietDays: 21, minVisits: 3, lookbackDays: 90 }, guests: 30, reachable: 9,
      notOptedIn: 20, noDevice: 1, avgSpend30Iqd: 0, avgVisits30: 0, cafeSharePct: 0 },
    { option: 'g3', rule: { segment: 'new_guests', days: 30 }, guests: 2, reachable: 2,
      notOptedIn: 0, noDevice: 0, avgSpend30Iqd: 15000, avgVisits30: 1, cafeSharePct: 100 },
  ],
  running: [],
})!;

const MODEL_IDEA = {
  option: 'g1', percent: 10, validDays: 7, sendHour: 14,
  titleEn: 'A thank-you from Touch', titleAr: 'شكرًا من تاتش',
  bodyEn: '10% off your café bill for 7 days.', bodyAr: 'خصم ١٠٪ على فاتورة المقهى لمدة ٧ أيام.',
  whyEn: 'Your best guests.', whyAr: 'أفضل ضيوفك.',
};

describe('deal-ideas checks (0427)', () => {
  it('reads every digit system', () => {
    expect(numbersIn('خصم ١٠٪ لمدة ۷ أيام and 150,000 IQD')).toEqual([10, 7, 150000]);
  });

  it('keeps a good idea with the input rule, never the model\'s', () => {
    const { ideas, dropped } = checkIdeas({ ideas: [{ ...MODEL_IDEA, rule: { segment: 'everyone' } }] }, INPUTS);
    expect(dropped).toEqual([]);
    expect(ideas).toHaveLength(1);
    expect(ideas[0]!.rule).toEqual({ segment: 'big_spenders', days: 30, minSpendIqd: 150000 });
  });

  it('drops an idea that quotes a number it was not given, in any digits', () => {
    for (const bad of [
      { bodyEn: 'You spent 210000 IQD: 10% off.' },
      { whyAr: 'هؤلاء ١٢ ضيفًا.' },
      { titleEn: 'Only 3 days left' },
    ]) {
      expect(checkIdeas({ ideas: [{ ...MODEL_IDEA, ...bad }] }, INPUTS).dropped).toEqual(['unsupported_number']);
    }
  });

  it('drops unknown, repeated, too-small groups and out-of-bounds numbers', () => {
    const { ideas, dropped } = checkIdeas({ ideas: [
      MODEL_IDEA,
      { ...MODEL_IDEA },                       // repeated
      { ...MODEL_IDEA, option: 'g9' },         // unknown
      { ...MODEL_IDEA, option: 'g3' },         // two guests: not a group
      { ...MODEL_IDEA, option: 'g2' },   // a fifth idea: past MAX_IDEAS, never read
    ] }, INPUTS);
    expect(ideas).toHaveLength(1);
    expect(dropped).toEqual(['unknown_or_repeated_option', 'unknown_or_repeated_option', 'unknown_or_repeated_option']);
    const big = checkIdeas({ ideas: [{ ...MODEL_IDEA, option: 'g2', percent: 60, bodyEn: '60% off.', bodyAr: 'خصم ٦٠٪.' }] }, INPUTS);
    expect(big.dropped).toEqual(['out_of_bounds']);
  });

  it('the stand-in passes its own checks', () => {
    const fake = fakeIdeas(INPUTS);
    expect(fake.map((f) => f.rule.segment)).toEqual(['big_spenders', 'slipping']);
    const asModel = { ideas: fake.map((f, i) => ({ ...f, option: ['g1', 'g2'][i] })) };
    expect(checkIdeas(asModel, INPUTS).dropped).toEqual([]);
  });
});

describe('deal_offer push copy (0427)', () => {
  const payload = {
    route: 'deals', promotion_id: 'p1',
    title_en: 'A thank-you', title_ar: 'شكرًا', body_en: '10% off this week.', body_ar: 'خصم ١٠٪ هذا الأسبوع.',
  };
  it('picks the reader\'s language and opens Deals', () => {
    expect(dealMessage('ar', payload)).toEqual({
      ok: true, title: 'شكرًا', body: 'خصم ١٠٪ هذا الأسبوع.', data: { kind: 'deal_offer', route: 'deals', id: 'p1' },
    });
    expect(dealMessage('en', payload)).toMatchObject({ ok: true, title: 'A thank-you' });
  });
  it('refuses a payload that lost its words or its route', () => {
    expect(dealMessage('en', { ...payload, body_en: ' ' })).toEqual({ ok: false, error: 'DEAL_TEXT_MISSING' });
    expect(dealMessage('en', { ...payload, route: 'match' })).toEqual({ ok: false, error: 'BAD_ROUTE' });
  });
});
