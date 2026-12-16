-- ===========================================================================
-- 0427 deal_ideas — suggested deals for a group of guests, the owner's
-- approval, a deal only that group can use, and a paced push.
--
-- Majed (2026-11-15): "suggest deals for certain categories of users ... for
-- people who have been paying more than this in the past month, send them
-- this 10% discount deal, and it would only send to those type of users ...
-- an approve button ... it directly sends push notifications at a certain
-- time ... it has to go through a queue." Decisions taken with him the same
-- day: guests opt IN to deal notifications (App Store 4.5.4), also offered as
-- a box on sign-up; the owner reviews and approves, one step; four groups:
-- big spenders, slipping regulars, new guests, court-only / café-only.
--
-- THE SHAPE
--
--   * A GROUP is a rule (app.deal_rule_norm: a closed list of segments and
--     bounded numbers) the database evaluates exactly
--     (app.deal_segment_members). Spend and visits are what settled on a
--     guest's own tabs and their bookings' tabs at the branch (0369's
--     reading), staff and deleted accounts left out. The suggester (edge
--     function deal-ideas) only ever sees counts and averages per group
--     (app.deal_idea_inputs), never a person (SEC-29); it picks among the
--     groups it was shown and writes the words; every number it names is
--     checked against the input.
--   * An IDEA (deal_ideas) is a suggestion: a group, a percent, how many
--     days the deal runs, a send hour and the message EN/AR. suggested →
--     approved | dismissed. Owner-read only.
--   * APPROVE (app.approve_deal_idea) freezes the group at that moment:
--     what the owner saw is who gets it. It writes, in one transaction,
--       - a promotion: percent off the whole café bill (an empty scope: goods,
--         never the court fee), not automatic, no code, listed in the app,
--         once per guest, running from the send time for the chosen days,
--         at this branch, and `audience_only`;
--       - promotion_audience: the guests who may use it. A private deal is
--         invisible to everybody else (my_deals, the ladder), refused when
--         picked (pick_deal answers DEAL_UNAVAILABLE, as for an unknown
--         deal), never offered at a till for another customer
--         (eligible_promotions) and dropped when the bill's customer changes
--         to someone outside it (set_tab_customer);
--       - an audience + a 'push' campaign (0073), so Marketing measures it
--         like any campaign: redemptions, discount and the bills they sat on;
--       - marketing_push_queue: one row per guest of the group.
--   * THE QUEUE. app.marketing_push_release (cron tp_marketing_push_release,
--     every minute) hands at most `push_per_minute` rows of each due campaign
--     to notification_outbox (kind deal_offer) and nudges send-push once.
--     A guest is pushed only if, at that minute, they still said yes to deal
--     notifications, have a device and an account: the rest are skipped with
--     the reason. Never all at once: a few hundred phones opening the app in
--     the same second is what the free plan's realtime and CPU limits do not
--     take (free-plan load test 2026-11-03).
--   * STOP (app.stop_deal_send): pending rows are cancelled. Before anything
--     went out the deal is switched off and the campaign cancelled; after,
--     the deal stays for the group (some already have the message).
--   * CONSENT. profiles.offers_push (default false), offers_push_at,
--     offers_push_asked_at; written only by app.set_offers_push (the
--     guest's own; the server's clock).
--
-- covered by packages/db/tests/deal-ideas.test.ts
-- ===========================================================================

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ===========================================================================
-- 1. Consent: the guest says yes (or no) to deal notifications
-- ===========================================================================
alter table profiles add column if not exists offers_push          boolean not null default false;
alter table profiles add column if not exists offers_push_at       timestamptz;
alter table profiles add column if not exists offers_push_asked_at timestamptz;

comment on column profiles.offers_push is
  '0427: the guest said yes to deal and offer notifications (App Store 4.5.4: promotional pushes need an opt-in). Default false. Written only by app.set_offers_push.';
comment on column profiles.offers_push_at is
  '0427: server time the guest last turned deal notifications on or off.';
comment on column profiles.offers_push_asked_at is
  '0427: server time the guest first answered the question (yes or no), so the app asks once.';

grant select (offers_push, offers_push_at, offers_push_asked_at) on profiles to authenticated;

create or replace function app.set_offers_push(p_on boolean) returns jsonb
language plpgsql security definer set search_path = public as $set_offers_push_0427$
declare
  v_me  uuid := app.loyalty_me();   -- AUTH_REQUIRED, ACCOUNT_REQUIRED
  v_row profiles%rowtype;
begin
  if p_on is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_on';
  end if;
  update profiles
     set offers_push = p_on,
         offers_push_at = case when offers_push is distinct from p_on or offers_push_at is null then now() else offers_push_at end,
         offers_push_asked_at = coalesce(offers_push_asked_at, now())
   where id = v_me
   returning * into v_row;
  return jsonb_build_object('offers_push', v_row.offers_push,
                            'offers_push_at', v_row.offers_push_at,
                            'offers_push_asked_at', v_row.offers_push_asked_at);
end $set_offers_push_0427$;

comment on function app.set_offers_push(boolean) is
  '0427. The signed-in guest turns deal and offer notifications on or off (p_on; INVALID_ARGUMENT hint p_on for null). Stamps offers_push_at when it changes and offers_push_asked_at the first time. Returns {offers_push, offers_push_at, offers_push_asked_at}. AUTH_REQUIRED, ACCOUNT_REQUIRED as app.my_loyalty.';

revoke all on function app.set_offers_push(boolean) from public, anon;
grant execute on function app.set_offers_push(boolean) to authenticated;

-- ===========================================================================
-- 2. Private deals
-- ===========================================================================
alter table promotions add column if not exists audience_only boolean not null default false;

comment on column promotions.audience_only is
  '0427: only the guests in promotion_audience may see, pick or be given this promotion. Set by app.approve_deal_idea; upsert_promotion never writes it, so editing the promotion keeps it private.';

create table if not exists promotion_audience (
  promotion_id uuid not null references promotions(id) on delete cascade,
  profile_id   uuid not null references profiles(id) on delete cascade,
  added_at     timestamptz not null default now(),
  primary key (promotion_id, profile_id)
);

comment on table promotion_audience is
  '0427: who may use a private promotion (promotions.audience_only): the deal idea''s group, frozen at approval. Owner read only; written only by app.approve_deal_idea.';
comment on column promotion_audience.promotion_id is 'The private promotion.';
comment on column promotion_audience.profile_id is 'A guest who may use it.';
comment on column promotion_audience.added_at is 'When the approval added them.';

alter table promotion_audience enable row level security;
drop policy if exists promotion_audience_read on promotion_audience;
create policy promotion_audience_read on promotion_audience
  for select to authenticated using ((select app.is_staff('owner')));
grant select on promotion_audience to authenticated;
grant all on promotion_audience to service_role;

-- True when the customer may use the promotion: it is not private, or they
-- are in its group. Internal; every reader of a deal calls it.
create or replace function app.promotion_audience_ok(p_promotion uuid, p_customer uuid) returns boolean
language sql stable security definer set search_path = public as $promotion_audience_ok_0427$
  select coalesce((
    select not p.audience_only
           or (p_customer is not null and exists (
                 select 1 from promotion_audience a
                  where a.promotion_id = p.id and a.profile_id = p_customer))
      from promotions p where p.id = p_promotion), false)
$promotion_audience_ok_0427$;

comment on function app.promotion_audience_ok(uuid, uuid) is
  '0427. Internal: may p_customer use promotion p_promotion? True for a promotion that is not audience_only; for a private one only when the customer is in promotion_audience. False for an unknown promotion.';

revoke all on function app.promotion_audience_ok(uuid, uuid) from public, anon, authenticated;

-- ===========================================================================
-- 3. Ideas, the push campaign's extra columns, and the queue
-- ===========================================================================
create table if not exists deal_ideas (
  id            uuid primary key default gen_random_uuid(),
  venue_id      uuid not null default app.current_venue() references venues(id),
  batch_id      uuid not null,
  rule          jsonb not null,
  percent       int not null,
  valid_days    int not null,
  send_hour     int not null,
  title_en      text not null,
  title_ar      text not null,
  body_en       text not null,
  body_ar       text not null,
  why_en        text not null default '',
  why_ar        text not null default '',
  source        text not null,
  status        text not null default 'suggested',
  campaign_id   uuid references marketing_campaigns(id),
  decided_by    uuid references staff(id),
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  constraint deal_ideas_rule_obj_chk check (jsonb_typeof(rule) = 'object'),
  constraint deal_ideas_percent_chk check (percent between 1 and 50),
  constraint deal_ideas_valid_days_chk check (valid_days between 1 and 30),
  constraint deal_ideas_send_hour_chk check (send_hour between 0 and 23),
  constraint deal_ideas_text_chk check (
    length(btrim(title_en)) between 1 and 60 and length(btrim(title_ar)) between 1 and 60
    and length(btrim(body_en)) between 1 and 160 and length(btrim(body_ar)) between 1 and 160
    and length(why_en) <= 300 and length(why_ar) <= 300),
  constraint deal_ideas_source_chk check (source in ('model', 'fake')),
  constraint deal_ideas_status_chk check (status in ('suggested', 'approved', 'dismissed')),
  constraint deal_ideas_decided_chk check (
    (status = 'suggested') = (decided_at is null)
    and (status <> 'approved' or campaign_id is not null))
);

comment on table deal_ideas is
  '0427: a suggested deal for one group of guests (rule, app.deal_rule_norm) at a branch: percent off the café bill, the days it runs, the hour to send, the message and why, EN/AR. suggested → approved (campaign_id) | dismissed, by the owner. Owner read only; written by the deal-ideas edge function (service role, app.deal_ideas_store) and the owner''s RPCs.';
comment on column deal_ideas.id is 'Idea id.';
comment on column deal_ideas.venue_id is 'The branch whose guests the group counts.';
comment on column deal_ideas.batch_id is 'One press of Suggest: the ideas written together.';
comment on column deal_ideas.rule is 'The group, as app.deal_rule_norm returns it.';
comment on column deal_ideas.percent is 'Suggested percent off the café bill.';
comment on column deal_ideas.valid_days is 'Suggested days the deal runs from the send.';
comment on column deal_ideas.send_hour is 'Suggested hour of day (branch time) to send.';
comment on column deal_ideas.title_en is 'Notification title, English.';
comment on column deal_ideas.title_ar is 'Notification title, Arabic.';
comment on column deal_ideas.body_en is 'Notification text and the deal''s line in the app, English.';
comment on column deal_ideas.body_ar is 'Notification text and the deal''s line in the app, Arabic.';
comment on column deal_ideas.why_en is 'Why this group and this deal, for the owner, English.';
comment on column deal_ideas.why_ar is 'Why this group and this deal, for the owner, Arabic.';
comment on column deal_ideas.source is 'model (the suggester) or fake (the local stand-in).';
comment on column deal_ideas.status is 'suggested, approved or dismissed.';
comment on column deal_ideas.campaign_id is 'The push campaign the approval made.';
comment on column deal_ideas.decided_by is 'The owner who approved or dismissed it.';
comment on column deal_ideas.decided_at is 'When.';
comment on column deal_ideas.created_at is 'When it was suggested.';

alter table deal_ideas enable row level security;
drop policy if exists deal_ideas_read on deal_ideas;
create policy deal_ideas_read on deal_ideas
  for select to authenticated
  using ((select app.is_staff('owner')) and venue_id = any((select app.visible_venue_ids())::uuid[]));
grant select on deal_ideas to authenticated;
grant all on deal_ideas to service_role;

drop trigger if exists zz_branch_guard on public.deal_ideas;
create trigger zz_branch_guard before insert or update or delete on public.deal_ideas
  for each row execute function app.trg_branch_guard('scoped', 'marketing_campaigns', 'campaign_id');

alter table marketing_campaigns add column if not exists push_title_en   text;
alter table marketing_campaigns add column if not exists push_title_ar   text;
alter table marketing_campaigns add column if not exists push_per_minute int;
alter table marketing_campaigns add column if not exists deal_idea_id    uuid;

comment on column marketing_campaigns.push_title_en is '0427: a push campaign''s notification title, English (the body is body_en).';
comment on column marketing_campaigns.push_title_ar is '0427: a push campaign''s notification title, Arabic.';
comment on column marketing_campaigns.push_per_minute is '0427: how many guests a push campaign reaches each minute (app.marketing_push_release).';
comment on column marketing_campaigns.deal_idea_id is '0427: the deal idea this push campaign was approved from.';

do $push_campaign_chk_0427$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'marketing_campaigns_push_chk'
                    and conrelid = 'public.marketing_campaigns'::regclass) then
    alter table marketing_campaigns add constraint marketing_campaigns_push_chk check (
      channel <> 'push'
      or (push_per_minute between 10 and 300
          and length(btrim(coalesce(push_title_en, ''))) between 1 and 60
          and length(btrim(coalesce(push_title_ar, ''))) between 1 and 60)
    ) not valid;
  end if;
end $push_campaign_chk_0427$;

do $push_campaign_chk_validate_0427$
begin
  if exists (select 1 from pg_constraint
              where conname = 'marketing_campaigns_push_chk'
                and conrelid = 'public.marketing_campaigns'::regclass
                and not convalidated) then
    alter table marketing_campaigns validate constraint marketing_campaigns_push_chk;
  end if;
end $push_campaign_chk_validate_0427$;

create table if not exists marketing_push_queue (
  id          bigint generated always as identity primary key,
  venue_id    uuid not null default app.current_venue() references venues(id),
  campaign_id uuid not null references marketing_campaigns(id),
  profile_id  uuid not null references profiles(id) on delete cascade,
  status      text not null default 'pending',
  reason      text,
  outbox_id   bigint,
  released_at timestamptz,
  created_at  timestamptz not null default now(),
  constraint marketing_push_queue_status_chk check (status in ('pending', 'sent', 'skipped', 'cancelled')),
  constraint marketing_push_queue_reason_chk check (
    reason is null or reason in ('not_opted_in', 'no_device', 'account_gone')),
  constraint marketing_push_queue_once unique (campaign_id, profile_id)
);

comment on table marketing_push_queue is
  '0427: one row per guest of a push campaign. pending → sent (handed to notification_outbox, outbox_id) | skipped (reason: not_opted_in, no_device, account_gone, judged at that minute) | cancelled (app.stop_deal_send). Released by app.marketing_push_release, push_per_minute rows a campaign a minute. Owner read only.';
comment on column marketing_push_queue.id is 'Row id; release order.';
comment on column marketing_push_queue.venue_id is 'The campaign''s branch.';
comment on column marketing_push_queue.campaign_id is 'The push campaign.';
comment on column marketing_push_queue.profile_id is 'The guest.';
comment on column marketing_push_queue.status is 'pending, sent, skipped or cancelled.';
comment on column marketing_push_queue.reason is 'Why a row was skipped.';
comment on column marketing_push_queue.outbox_id is 'The notification_outbox row it became.';
comment on column marketing_push_queue.released_at is 'When it left the queue.';
comment on column marketing_push_queue.created_at is 'When the approval queued it.';

alter table marketing_push_queue enable row level security;
drop policy if exists marketing_push_queue_read on marketing_push_queue;
create policy marketing_push_queue_read on marketing_push_queue
  for select to authenticated
  using ((select app.is_staff('owner')) and venue_id = any((select app.visible_venue_ids())::uuid[]));
grant select on marketing_push_queue to authenticated;
grant all on marketing_push_queue to service_role;

drop trigger if exists zz_branch_guard on public.marketing_push_queue;
create trigger zz_branch_guard before insert or update or delete on public.marketing_push_queue
  for each row execute function app.trg_branch_guard('scoped', 'marketing_campaigns', 'campaign_id');

-- ===========================================================================
-- 4. The outbox kind: deal_offer (re-created from 0299:108 with one more)
--    Its copy is the payload's own title/body EN/AR (the owner approved
--    them); send-push picks the guest's language.
-- ===========================================================================
alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox
  add constraint notification_outbox_kind_check
  check (kind in ('booking_confirmed', 'booking_reminder', 'booking_cancelled',
                  'booking_no_show', 'test',
                  'staff_task', 'staff_decide', 'staff_decided', 'staff_info',
                  'deposit_refunded',
                  'match_update', 'match_reminder', 'match_message',
                  'lesson_update', 'lesson_reminder', 'coach_update',
                  'tournament_update',
                  'deal_offer'))
  not valid;

do $validate_kind_check_0427$
begin
  if exists (select 1 from pg_constraint
              where conname = 'notification_outbox_kind_check'
                and conrelid = 'public.notification_outbox'::regclass
                and not convalidated) then
    alter table notification_outbox validate constraint notification_outbox_kind_check;
  end if;
end $validate_kind_check_0427$;

-- ===========================================================================
-- 5. Groups
-- ===========================================================================

-- The one rule language. Returns the rule with its defaults filled in, or
-- raises BAD_RULE. Keys outside a segment's list are refused, never ignored:
-- an ignored key is a group bigger than the one the owner read.
--   big_spenders  {days 7..180 (30), minSpendIqd 1,000..100,000,000}
--   slipping      {quietDays 7..180 (21), minVisits 2..50 (3), lookbackDays 30..365 (90)}
--   new_guests    {days 7..90 (30)}
--   court_only    {days 14..180 (60), minVisits 1..50 (2)}
--   cafe_only     {days 14..180 (60), minVisits 1..50 (2)}
create or replace function app.deal_rule_norm(p_rule jsonb) returns jsonb
language plpgsql immutable set search_path = public as $deal_rule_norm_0427$
declare
  v_seg  text;
  v_keys text[];
  v_out  jsonb;
  k      text;
  c_int  constant text := '^[0-9]{1,9}$';
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then
    raise exception 'BAD_RULE' using errcode = 'P0001';
  end if;
  v_seg := p_rule->>'segment';
  v_keys := case v_seg
    when 'big_spenders' then array['segment', 'days', 'minSpendIqd']
    when 'slipping'     then array['segment', 'quietDays', 'minVisits', 'lookbackDays']
    when 'new_guests'   then array['segment', 'days']
    when 'court_only'   then array['segment', 'days', 'minVisits']
    when 'cafe_only'    then array['segment', 'days', 'minVisits']
  end;
  if v_keys is null then
    raise exception 'BAD_RULE' using errcode = 'P0001', hint = 'segment';
  end if;
  for k in select jsonb_object_keys(p_rule) loop
    if not k = any (v_keys) then
      raise exception 'BAD_RULE' using errcode = 'P0001', hint = k;
    end if;
    if k <> 'segment' and (jsonb_typeof(p_rule->k) <> 'number' or (p_rule->>k) !~ c_int) then
      raise exception 'BAD_RULE' using errcode = 'P0001', hint = k;
    end if;
  end loop;

  v_out := case v_seg
    when 'big_spenders' then jsonb_build_object('segment', v_seg,
           'days', coalesce((p_rule->>'days')::int, 30),
           'minSpendIqd', (p_rule->>'minSpendIqd')::bigint)
    when 'slipping' then jsonb_build_object('segment', v_seg,
           'quietDays', coalesce((p_rule->>'quietDays')::int, 21),
           'minVisits', coalesce((p_rule->>'minVisits')::int, 3),
           'lookbackDays', coalesce((p_rule->>'lookbackDays')::int, 90))
    when 'new_guests' then jsonb_build_object('segment', v_seg,
           'days', coalesce((p_rule->>'days')::int, 30))
    else jsonb_build_object('segment', v_seg,
           'days', coalesce((p_rule->>'days')::int, 60),
           'minVisits', coalesce((p_rule->>'minVisits')::int, 2))
  end;

  if (v_seg = 'big_spenders' and ((v_out->>'days')::int not between 7 and 180
         or v_out->>'minSpendIqd' is null
         or (v_out->>'minSpendIqd')::bigint not between 1000 and 100000000))
     or (v_seg = 'slipping' and ((v_out->>'quietDays')::int not between 7 and 180
         or (v_out->>'minVisits')::int not between 2 and 50
         or (v_out->>'lookbackDays')::int not between 30 and 365))
     or (v_seg = 'new_guests' and (v_out->>'days')::int not between 7 and 90)
     or (v_seg in ('court_only', 'cafe_only') and ((v_out->>'days')::int not between 14 and 180
         or (v_out->>'minVisits')::int not between 1 and 50)) then
    raise exception 'BAD_RULE' using errcode = 'P0001', hint = 'range';
  end if;
  return v_out;
end $deal_rule_norm_0427$;

comment on function app.deal_rule_norm(jsonb) is
  '0427. Internal: a deal group''s rule with its defaults, or BAD_RULE (hint segment, the stray or non-integer key, or range). big_spenders {days 7-180 (30), minSpendIqd 1,000-100,000,000}, slipping {quietDays 7-180 (21), minVisits 2-50 (3), lookbackDays 30-365 (90)}, new_guests {days 7-90 (30)}, court_only | cafe_only {days 14-180 (60), minVisits 1-50 (2)}.';

revoke all on function app.deal_rule_norm(jsonb) from public, anon, authenticated;
grant execute on function app.deal_rule_norm(jsonb) to service_role;

-- Per guest of the branch, from the last 365 days of settled tabs (their own
-- and their bookings', 0369's reading): spend, café and court money and
-- visit days inside the windows a rule asks about. One read per call.
create or replace function app.deal_guest_facts(p_venue uuid, p_rule jsonb)
returns table (
  profile_id  uuid,
  spend_iqd   bigint,   -- settled in the rule's window (days, or the quiet window's lookback)
  cafe_iqd    bigint,   -- café goods in the window (total minus the court fee)
  court_iqd   bigint,   -- court fees in the window
  visits      int,      -- distinct branch days in the window
  visits_before int,    -- slipping: days in the lookback before the quiet window
  visits_recent int,    -- slipping: days inside the quiet window
  first_day   date,     -- the first settled day in the last 365
  visits_365  int
)
language plpgsql stable security definer set search_path = public as $deal_guest_facts_0427$
declare
  v_tz    text := coalesce((select vs.timezone from venue_settings vs where vs.venue_id = p_venue), 'Asia/Baghdad');
  v_today date := (now() at time zone v_tz)::date;
  v_r     jsonb := app.deal_rule_norm(p_rule);
  v_from  date;
  v_quiet date;
  v_look  date;
begin
  v_from  := v_today - coalesce((v_r->>'days')::int, 30) + 1;
  v_quiet := v_today - coalesce((v_r->>'quietDays')::int, 21) + 1;
  v_look  := v_quiet - coalesce((v_r->>'lookbackDays')::int, 90);
  return query
  with t as (
    select coalesce(t.customer_id, r.guest_id) as pid,
           (t.settled_at at time zone v_tz)::date as day,
           coalesce(t.total_iqd, 0)::bigint as total,
           coalesce(t.court_iqd, 0)::bigint as court
      from tabs t
      left join reservations r on r.id = t.reservation_id
     where t.venue_id = p_venue
       and t.status = 'settled'
       and t.settled_at >= now() - interval '366 days'
       and coalesce(t.customer_id, r.guest_id) is not null
  )
  select t.pid,
         coalesce(sum(t.total) filter (where t.day >= v_from), 0)::bigint,
         coalesce(sum(greatest(t.total - t.court, 0)) filter (where t.day >= v_from), 0)::bigint,
         coalesce(sum(t.court) filter (where t.day >= v_from), 0)::bigint,
         count(distinct t.day) filter (where t.day >= v_from)::int,
         count(distinct t.day) filter (where t.day >= v_look and t.day < v_quiet)::int,
         count(distinct t.day) filter (where t.day >= v_quiet)::int,
         min(t.day),
         count(distinct t.day)::int
    from t
    join profiles p on p.id = t.pid and p.deleted_at is null
   where not exists (select 1 from staff s where s.id = t.pid and s.is_active)
   group by t.pid;
end $deal_guest_facts_0427$;

comment on function app.deal_guest_facts(uuid, jsonb) is
  '0427. Internal: per guest of the branch (no staff, no deleted account) from the last 365 days of settled tabs, their own and their bookings'' (0369''s reading), in the windows p_rule names: spend, café goods, court fees and visit days in the window; for slipping the days before and inside the quiet window; the first day and days in the year. Branch time.';

revoke all on function app.deal_guest_facts(uuid, jsonb) from public, anon, authenticated;

create or replace function app.deal_segment_members(p_venue uuid, p_rule jsonb) returns setof uuid
language plpgsql stable security definer set search_path = public as $deal_segment_members_0427$
declare
  v_r     jsonb := app.deal_rule_norm(p_rule);
  v_seg   text := v_r->>'segment';
  v_tz    text := coalesce((select vs.timezone from venue_settings vs where vs.venue_id = p_venue), 'Asia/Baghdad');
  v_today date := (now() at time zone v_tz)::date;
begin
  return query
  select f.profile_id
    from app.deal_guest_facts(p_venue, v_r) f
   where case v_seg
     when 'big_spenders' then f.spend_iqd >= (v_r->>'minSpendIqd')::bigint
     when 'slipping' then f.visits_before >= (v_r->>'minVisits')::int and f.visits_recent = 0
     -- New: first seen inside the window, at least five days ago, one day only.
     when 'new_guests' then f.first_day >= v_today - (v_r->>'days')::int + 1
                            and f.first_day <= v_today - 5
                            and f.visits_365 = 1
     when 'court_only' then f.visits >= (v_r->>'minVisits')::int and f.court_iqd > 0 and f.cafe_iqd = 0
     when 'cafe_only'  then f.visits >= (v_r->>'minVisits')::int and f.cafe_iqd > 0 and f.court_iqd = 0
   end;
end $deal_segment_members_0427$;

comment on function app.deal_segment_members(uuid, jsonb) is
  '0427. Internal: the guests of the branch a deal rule (app.deal_rule_norm) selects now. big_spenders: settled at least minSpendIqd in the last days; slipping: at least minVisits days in the lookback before the quiet window and none inside it; new_guests: first seen in the last days, at least 5 days ago, one day only; court_only / cafe_only: at least minVisits days in the window with court fees and no café goods, or the other way round.';

revoke all on function app.deal_segment_members(uuid, jsonb) from public, anon, authenticated;

-- Who of a set can be pushed right now.
create or replace function app.deal_reach(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = public as $deal_reach_0427$
  select jsonb_build_object(
           'guests', count(*)::int,
           'reachable', (count(*) filter (where p.offers_push and p.expo_push_token is not null))::int,
           'notOptedIn', (count(*) filter (where not p.offers_push))::int,
           'noDevice', (count(*) filter (where p.offers_push and p.expo_push_token is null))::int)
    from profiles p
   where p.id = any (p_ids) and p.deleted_at is null
$deal_reach_0427$;

comment on function app.deal_reach(uuid[]) is
  '0427. Internal: {guests, reachable (said yes and have a device), notOptedIn, noDevice} of a set of profiles, deleted accounts left out.';

revoke all on function app.deal_reach(uuid[]) from public, anon, authenticated;

-- The owner's branch for a deal write or read: the analysed branch, owner there.
create or replace function app.deal_venue() returns uuid
language plpgsql stable security definer set search_path = public as $deal_venue_0427$
declare
  v uuid;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v := app.analysis_venue();
  if v is null or not app.is_staff_at(v, 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return v;
end $deal_venue_0427$;

comment on function app.deal_venue() is
  '0427. Internal: the branch a deal idea read or write is for (app.analysis_venue), once the caller is the owner there. FORBIDDEN otherwise.';

revoke all on function app.deal_venue() from public, anon, authenticated;

-- ===========================================================================
-- 6. What the suggester sees: groups as counts and averages, no person
-- ===========================================================================
create or replace function app.deal_idea_inputs() returns jsonb
language plpgsql stable security definer set search_path = public as $deal_idea_inputs_0427$
declare
  v_venue  uuid := app.deal_venue();   -- FORBIDDEN first
  v_rules  jsonb := '[]'::jsonb;
  v_out    jsonb := '[]'::jsonb;
  v_rule   jsonb;
  v_ids    uuid[];
  v_p      record;
  v_n      int := 0;
  v_stats  jsonb;
begin
  -- Big spenders: three thresholds from the branch's own last 30 days, the
  -- spend of the guest at the 50th, 75th and 90th percentile of those who
  -- spent at all, rounded down to 5,000 IQD.
  select percentile_disc(0.5)  within group (order by f.spend_iqd) as p50,
         percentile_disc(0.75) within group (order by f.spend_iqd) as p75,
         percentile_disc(0.9)  within group (order by f.spend_iqd) as p90
    into v_p
    from app.deal_guest_facts(v_venue, '{"segment":"big_spenders","days":30,"minSpendIqd":1000}'::jsonb) f
   where f.spend_iqd > 0;
  if v_p.p50 is not null then
    select coalesce(jsonb_agg(distinct jsonb_build_object('segment', 'big_spenders', 'days', 30, 'minSpendIqd', x.t)), '[]'::jsonb)
      into v_rules
      from (select greatest(5000, (v / 5000) * 5000)::bigint as t
              from unnest(array[v_p.p50, v_p.p75, v_p.p90]::bigint[]) as v) x;
  end if;
  v_rules := v_rules
    || '[{"segment":"slipping","quietDays":21,"minVisits":3,"lookbackDays":90},
         {"segment":"slipping","quietDays":45,"minVisits":3,"lookbackDays":90},
         {"segment":"new_guests","days":30},
         {"segment":"court_only","days":60,"minVisits":2},
         {"segment":"cafe_only","days":60,"minVisits":2}]'::jsonb;

  for v_rule in select e from jsonb_array_elements(v_rules) e loop
    v_rule := app.deal_rule_norm(v_rule);
    select array_agg(m) into v_ids from app.deal_segment_members(v_venue, v_rule) m;
    v_ids := coalesce(v_ids, '{}');
    select jsonb_build_object(
             -- Averages over the group, rounded: never a person's figure.
             'avgSpend30Iqd', coalesce(round(avg(f.spend_iqd) / 1000) * 1000, 0)::bigint,
             'avgVisits30', coalesce(round(avg(f.visits)::numeric, 1), 0),
             'cafeSharePct', case when coalesce(sum(f.spend_iqd), 0) = 0 then 0
                                  else round(100.0 * sum(f.cafe_iqd) / sum(f.spend_iqd))::int end)
      into v_stats
      from app.deal_guest_facts(v_venue, '{"segment":"big_spenders","days":30,"minSpendIqd":1000}'::jsonb) f
     where f.profile_id = any (v_ids);
    v_n := v_n + 1;
    v_out := v_out || jsonb_build_array(jsonb_build_object('option', 'g' || v_n, 'rule', v_rule)
                                        || app.deal_reach(v_ids) || v_stats);
  end loop;

  return jsonb_build_object(
    'venueId', v_venue,
    'today', (now() at time zone coalesce((select vs.timezone from venue_settings vs where vs.venue_id = v_venue), 'Asia/Baghdad'))::date,
    'optedIn', (select count(*)::int from profiles p
                 where p.offers_push and p.expo_push_token is not null and p.deleted_at is null
                   and not exists (select 1 from staff s where s.id = p.id and s.is_active)),
    'groups', v_out,
    -- Deals already running for a group, so the suggester does not repeat one.
    'running', coalesce((
      select jsonb_agg(jsonb_build_object('rule', a.rule, 'percent', p.value, 'endsAt', p.ends_at))
        from marketing_campaigns c
        join promotions p on p.id = c.promotion_id
        join marketing_audiences a on a.id = c.audience_id
       where c.venue_id = v_venue and c.channel = 'push' and c.status in ('scheduled', 'live')
         and (p.ends_at is null or p.ends_at > now())), '[]'::jsonb));
end $deal_idea_inputs_0427$;

comment on function app.deal_idea_inputs() is
  '0427. The owner at the analysed branch (FORBIDDEN): what the deal suggester may read. {venueId, today (branch date), optedIn (guests who said yes and have a device), groups [{option g1.., rule, guests, reachable, notOptedIn, noDevice, avgSpend30Iqd (rounded to 1,000), avgVisits30, cafeSharePct}], running [{rule, percent, endsAt}]}. Big spender thresholds are the branch''s own 50th/75th/90th percentile of 30-day spend, rounded down to 5,000 IQD. Counts and averages only, never a person (SEC-29).';

revoke all on function app.deal_idea_inputs() from public, anon;
grant execute on function app.deal_idea_inputs() to authenticated;

-- The edge function writes a batch (service role). Each idea is checked here
-- again, whatever the caller checked.
create or replace function app.deal_ideas_store(p_venue uuid, p_ideas jsonb, p_source text) returns jsonb
language plpgsql security definer set search_path = public as $deal_ideas_store_0427$
declare
  v_batch uuid := gen_random_uuid();
  e       jsonb;
  v_n     int := 0;
begin
  if p_venue is null or not exists (select 1 from venues v where v.id = p_venue) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_venue';
  end if;
  if jsonb_typeof(p_ideas) <> 'array' or jsonb_array_length(p_ideas) not between 1 and 6 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_ideas';
  end if;
  perform set_config('app.venue_id', p_venue::text, true);
  -- A new batch replaces the suggestions nobody decided.
  update deal_ideas set status = 'dismissed', decided_at = now()
   where venue_id = p_venue and status = 'suggested';
  for e in select x from jsonb_array_elements(p_ideas) x loop
    insert into deal_ideas (venue_id, batch_id, rule, percent, valid_days, send_hour,
                            title_en, title_ar, body_en, body_ar, why_en, why_ar, source)
    values (p_venue, v_batch, app.deal_rule_norm(e->'rule'),
            (e->>'percent')::int, (e->>'validDays')::int, (e->>'sendHour')::int,
            app.safe_line(btrim(e->>'titleEn')), app.safe_line(btrim(e->>'titleAr')),
            app.safe_line(btrim(e->>'bodyEn')), app.safe_line(btrim(e->>'bodyAr')),
            coalesce(app.safe_line(btrim(e->>'whyEn')), ''), coalesce(app.safe_line(btrim(e->>'whyAr')), ''),
            p_source);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('batchId', v_batch, 'count', v_n);
end $deal_ideas_store_0427$;

comment on function app.deal_ideas_store(uuid, jsonb, text) is
  '0427. Service role (the deal-ideas edge function): writes 1-6 ideas [{rule, percent, validDays, sendHour, titleEn, titleAr, bodyEn, bodyAr, whyEn, whyAr}] for a branch as one batch (source model | fake), after dismissing the branch''s undecided ones. Rules through app.deal_rule_norm (BAD_RULE), text through app.safe_line, the rest by the table''s CHECKs. INVALID_ARGUMENT hint p_venue | p_ideas.';

revoke all on function app.deal_ideas_store(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function app.deal_ideas_store(uuid, jsonb, text) to service_role;

-- ===========================================================================
-- 7. The owner's page: ideas, a preview, approve, dismiss, stop
-- ===========================================================================
create or replace function app.deal_send_plan(p_reachable int, p_send_at timestamptz, p_per_minute int) returns jsonb
language sql immutable set search_path = public as $deal_send_plan_0427$
  select jsonb_build_object(
           'sendAt', p_send_at,
           'perMinute', p_per_minute,
           'minutes', greatest(1, ceil(greatest(p_reachable, 0)::numeric / p_per_minute))::int,
           'lastAt', p_send_at + make_interval(mins => greatest(0, ceil(greatest(p_reachable, 0)::numeric / p_per_minute)::int - 1)))
$deal_send_plan_0427$;

comment on function app.deal_send_plan(int, timestamptz, int) is
  '0427. Internal: when a paced send of p_reachable guests at p_per_minute a minute starts and when its last minute is: {sendAt, perMinute, minutes, lastAt}.';

revoke all on function app.deal_send_plan(int, timestamptz, int) from public, anon, authenticated;

create or replace function app.deal_idea_preview(p_rule jsonb, p_send_at timestamptz, p_per_minute int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $deal_idea_preview_0427$
declare
  v_venue uuid := app.deal_venue();   -- FORBIDDEN first
  v_rule  jsonb := app.deal_rule_norm(p_rule);
  v_ids   uuid[];
  v_reach jsonb;
begin
  if p_per_minute is null or p_per_minute not between 10 and 300 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_per_minute';
  end if;
  select array_agg(m) into v_ids from app.deal_segment_members(v_venue, v_rule) m;
  v_reach := app.deal_reach(coalesce(v_ids, '{}'));
  return jsonb_build_object('rule', v_rule) || v_reach
         || app.deal_send_plan((v_reach->>'reachable')::int, coalesce(p_send_at, now()), p_per_minute);
end $deal_idea_preview_0427$;

comment on function app.deal_idea_preview(jsonb, timestamptz, int) is
  '0427. The owner at the analysed branch (FORBIDDEN): who a deal rule selects now and how the send would run. {rule (normalised), guests, reachable, notOptedIn, noDevice, sendAt, perMinute, minutes, lastAt}. BAD_RULE; INVALID_ARGUMENT hint p_per_minute (10-300). Read-only.';

revoke all on function app.deal_idea_preview(jsonb, timestamptz, int) from public, anon;
grant execute on function app.deal_idea_preview(jsonb, timestamptz, int) to authenticated;

create or replace function app.deal_ideas_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $deal_ideas_overview_0427$
declare
  v_venue uuid := app.deal_venue();   -- FORBIDDEN first
begin
  return jsonb_build_object(
    'ideas', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', i.id, 'rule', i.rule, 'percent', i.percent, 'validDays', i.valid_days,
               'sendHour', i.send_hour, 'titleEn', i.title_en, 'titleAr', i.title_ar,
               'bodyEn', i.body_en, 'bodyAr', i.body_ar, 'whyEn', i.why_en, 'whyAr', i.why_ar,
               'source', i.source, 'createdAt', i.created_at)
             || app.deal_reach(coalesce((select array_agg(m) from app.deal_segment_members(v_venue, i.rule) m), '{}'))
             order by i.created_at, i.id)
        from deal_ideas i
       where i.venue_id = v_venue and i.status = 'suggested'
         and i.created_at > now() - interval '14 days'), '[]'::jsonb),
    'sends', coalesce((
      select jsonb_agg(s.j order by s.starts_at desc)
        from (
          select c.starts_at,
                 jsonb_build_object(
                   'campaignId', c.id, 'promotionId', c.promotion_id,
                   'titleEn', c.push_title_en, 'titleAr', c.push_title_ar,
                   'status', c.status, 'sendAt', c.starts_at, 'endsAt', p.ends_at,
                   'percent', p.value, 'perMinute', c.push_per_minute,
                   'rule', a.rule,
                   'queued', q.queued, 'pending', q.pending, 'sent', q.sent,
                   'skipped', q.skipped, 'cancelled', q.cancelled,
                   'redemptions', (select count(*)::int from promotion_redemptions r where r.promotion_id = c.promotion_id),
                   'dealOn', p.enabled) as j
            from marketing_campaigns c
            left join promotions p on p.id = c.promotion_id
            left join marketing_audiences a on a.id = c.audience_id
            cross join lateral (
              select count(*)::int as queued,
                     (count(*) filter (where mq.status = 'pending'))::int as pending,
                     (count(*) filter (where mq.status = 'sent'))::int as sent,
                     (count(*) filter (where mq.status = 'skipped'))::int as skipped,
                     (count(*) filter (where mq.status = 'cancelled'))::int as cancelled
                from marketing_push_queue mq where mq.campaign_id = c.id
            ) q
           where c.venue_id = v_venue and c.channel = 'push' and c.deal_idea_id is not null
             and (c.status in ('scheduled', 'live') or c.updated_at > now() - interval '14 days'
                  or c.starts_at > now() - interval '14 days')
           limit 20
        ) s), '[]'::jsonb),
    'optedIn', (select count(*)::int from profiles p
                 where p.offers_push and p.expo_push_token is not null and p.deleted_at is null
                   and not exists (select 1 from staff s where s.id = p.id and s.is_active)),
    'lastSuggestedAt', (select max(i.created_at) from deal_ideas i where i.venue_id = v_venue));
end $deal_ideas_overview_0427$;

comment on function app.deal_ideas_overview() is
  '0427. The owner at the analysed branch (FORBIDDEN): {ideas [the undecided suggestions of the last 14 days: id, rule, percent, validDays, sendHour, titleEn/Ar, bodyEn/Ar, whyEn/Ar, source, createdAt, and who the rule selects NOW: guests, reachable, notOptedIn, noDevice], sends [the push campaigns approved from ideas, scheduled, live or touched in the last 14 days, newest first, at most 20: campaignId, promotionId, titleEn/Ar, status, sendAt, endsAt, percent, perMinute, rule, queued, pending, sent, skipped, cancelled, redemptions, dealOn], optedIn, lastSuggestedAt}. Read-only.';

revoke all on function app.deal_ideas_overview() from public, anon;
grant execute on function app.deal_ideas_overview() to authenticated;

create or replace function app.approve_deal_idea(
  p_id         uuid,
  p_rule       jsonb,
  p_percent    int,
  p_valid_days int,
  p_title_en   text,
  p_title_ar   text,
  p_body_en    text,
  p_body_ar    text,
  p_send_at    timestamptz,
  p_per_minute int default 100
) returns jsonb
language plpgsql security definer set search_path = public as $approve_deal_idea_0427$
declare
  v_venue   uuid := app.deal_venue();   -- FORBIDDEN first
  v_idea    deal_ideas%rowtype;
  v_rule    jsonb;
  v_ids     uuid[];
  v_reach   jsonb;
  v_promo   uuid;
  v_aud     uuid;
  v_camp    uuid;
  v_ends    timestamptz;
  v_t_en    text := app.safe_line(btrim(coalesce(p_title_en, '')));
  v_t_ar    text := app.safe_line(btrim(coalesce(p_title_ar, '')));
  v_b_en    text := app.safe_line(btrim(coalesce(p_body_en, '')));
  v_b_ar    text := app.safe_line(btrim(coalesce(p_body_ar, '')));
begin
  perform set_config('app.venue_id', v_venue::text, true);

  select * into v_idea from deal_ideas where id = p_id for update;
  if not found or v_idea.venue_id <> v_venue then
    raise exception 'REF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_idea.status <> 'suggested' then
    raise exception 'SUBMISSION_DECIDED' using errcode = 'P0001';
  end if;

  v_rule := app.deal_rule_norm(p_rule);
  if v_rule->>'segment' <> v_idea.rule->>'segment' then
    raise exception 'BAD_RULE' using errcode = 'P0001', hint = 'segment';
  end if;
  if p_percent is null or p_percent not between 1 and 50 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_percent';
  end if;
  if p_valid_days is null or p_valid_days not between 1 and 30 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_valid_days';
  end if;
  if p_per_minute is null or p_per_minute not between 10 and 300 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_per_minute';
  end if;
  if coalesce(length(v_t_en), 0) = 0 or coalesce(length(v_t_ar), 0) = 0
     or coalesce(length(v_b_en), 0) = 0 or coalesce(length(v_b_ar), 0) = 0 then
    raise exception 'TEXT_REQUIRED' using errcode = 'P0001';
  end if;
  if length(v_t_en) > 60 or length(v_t_ar) > 60 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'title';
  end if;
  if length(v_b_en) > 160 or length(v_b_ar) > 160 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'body';
  end if;
  -- At least two minutes ahead (time to read the summary twice), at most two weeks.
  if p_send_at is null or p_send_at < now() + interval '2 minutes' or p_send_at > now() + interval '14 days' then
    raise exception 'SEND_TIME_INVALID' using errcode = 'P0001';
  end if;

  select array_agg(m order by m) into v_ids from app.deal_segment_members(v_venue, v_rule) m;
  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'AUDIENCE_EMPTY' using errcode = 'P0001';
  end if;
  v_reach := app.deal_reach(v_ids);
  v_ends := p_send_at + make_interval(days => p_valid_days);

  insert into promotions (name_en, name_ar, type, value, starts_at, ends_at, scope, limits, auto,
                          public_code, code_single_use, enabled, created_by, venue_id,
                          in_app, app_blurb_en, app_blurb_ar, audience_only)
  values (v_t_en, v_t_ar, 'percent', p_percent, p_send_at, v_ends, '{}'::jsonb,
          jsonb_build_object('perCustomer', 1), false,
          null, false, true, auth.uid(), v_venue,
          true, v_b_en, v_b_ar, true)
  returning id into v_promo;

  insert into promotion_audience (promotion_id, profile_id)
  select v_promo, x from unnest(v_ids) x;

  insert into marketing_audiences (name_en, name_ar, rule, created_by, venue_id)
  values (v_t_en, v_t_ar, v_rule, auth.uid(), v_venue)
  returning id into v_aud;

  insert into marketing_campaigns (name_en, name_ar, channel, status, audience_id, promotion_id,
                                   starts_at, ends_at, body_en, body_ar, created_by, venue_id,
                                   push_title_en, push_title_ar, push_per_minute, deal_idea_id)
  values (v_t_en, v_t_ar, 'push', 'scheduled', v_aud, v_promo, p_send_at, v_ends, v_b_en, v_b_ar,
          auth.uid(), v_venue, v_t_en, v_t_ar, p_per_minute, v_idea.id)
  returning id into v_camp;

  insert into marketing_push_queue (venue_id, campaign_id, profile_id)
  select v_venue, v_camp, x from unnest(v_ids) x;

  update deal_ideas
     set status = 'approved', campaign_id = v_camp, decided_by = auth.uid(), decided_at = now(),
         rule = v_rule, percent = p_percent, valid_days = p_valid_days,
         title_en = v_t_en, title_ar = v_t_ar, body_en = v_b_en, body_ar = v_b_ar
   where id = v_idea.id;

  perform app.write_audit('marketing.deal_approve', 'deal_ideas', v_idea.id::text,
                          jsonb_build_object('rule', v_idea.rule, 'percent', v_idea.percent),
                          jsonb_build_object('rule', v_rule, 'percent', p_percent, 'validDays', p_valid_days,
                                             'sendAt', p_send_at, 'perMinute', p_per_minute,
                                             'campaignId', v_camp, 'promotionId', v_promo,
                                             'guests', v_reach->'guests', 'reachable', v_reach->'reachable'));

  return jsonb_build_object('campaignId', v_camp, 'promotionId', v_promo, 'endsAt', v_ends)
         || v_reach || app.deal_send_plan((v_reach->>'reachable')::int, p_send_at, p_per_minute);
end $approve_deal_idea_0427$;

comment on function app.approve_deal_idea(uuid, jsonb, int, int, text, text, text, text, timestamptz, int) is
  '0427. The owner at the analysed branch (FORBIDDEN) approves a suggested idea (REF_NOT_FOUND; SUBMISSION_DECIDED once decided) with what the review settled: the rule (same segment, BAD_RULE), percent 1-50, days 1-30, per minute 10-300 (INVALID_ARGUMENT hint the argument), titles <= 60 and texts <= 160 EN and AR (TEXT_REQUIRED, TEXT_TOO_LONG hint title | body), send time 2 minutes to 14 days ahead (SEND_TIME_INVALID). Freezes the group as it is now (AUDIENCE_EMPTY when nobody): a private percent promotion on the whole café bill, listed in the app, once per guest, from the send time for the days, at this branch (promotion_audience); an audience and a scheduled push campaign; one marketing_push_queue row per guest. Audited marketing.deal_approve. Returns {campaignId, promotionId, endsAt, guests, reachable, notOptedIn, noDevice, sendAt, perMinute, minutes, lastAt}.';

revoke all on function app.approve_deal_idea(uuid, jsonb, int, int, text, text, text, text, timestamptz, int) from public, anon;
grant execute on function app.approve_deal_idea(uuid, jsonb, int, int, text, text, text, text, timestamptz, int) to authenticated;

create or replace function app.dismiss_deal_idea(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $dismiss_deal_idea_0427$
declare
  v_venue uuid := app.deal_venue();   -- FORBIDDEN first
  v_idea  deal_ideas%rowtype;
begin
  perform set_config('app.venue_id', v_venue::text, true);
  select * into v_idea from deal_ideas where id = p_id for update;
  if not found or v_idea.venue_id <> v_venue then
    raise exception 'REF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_idea.status <> 'suggested' then
    raise exception 'SUBMISSION_DECIDED' using errcode = 'P0001';
  end if;
  update deal_ideas set status = 'dismissed', decided_by = auth.uid(), decided_at = now() where id = p_id;
  return jsonb_build_object('id', p_id, 'status', 'dismissed');
end $dismiss_deal_idea_0427$;

comment on function app.dismiss_deal_idea(uuid) is
  '0427. The owner at the analysed branch (FORBIDDEN) sets a suggested idea aside (REF_NOT_FOUND; SUBMISSION_DECIDED once decided). Returns {id, status}.';

revoke all on function app.dismiss_deal_idea(uuid) from public, anon;
grant execute on function app.dismiss_deal_idea(uuid) to authenticated;

create or replace function app.stop_deal_send(p_campaign_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $stop_deal_send_0427$
declare
  v_venue   uuid := app.deal_venue();   -- FORBIDDEN first
  v_c       marketing_campaigns%rowtype;
  v_stopped int;
  v_sent    int;
  v_off     boolean := false;
begin
  perform set_config('app.venue_id', v_venue::text, true);
  select * into v_c from marketing_campaigns where id = p_campaign_id for update;
  if not found or v_c.venue_id <> v_venue or v_c.channel <> 'push' then
    raise exception 'CAMPAIGN_NOT_FOUND' using errcode = 'P0001';
  end if;

  update marketing_push_queue set status = 'cancelled', released_at = now()
   where campaign_id = p_campaign_id and status = 'pending';
  get diagnostics v_stopped = row_count;
  select count(*)::int into v_sent from marketing_push_queue where campaign_id = p_campaign_id and status = 'sent';

  if v_sent = 0 and v_c.status in ('draft', 'scheduled', 'live') then
    -- Nobody heard of it: the deal goes too.
    update marketing_campaigns set status = 'cancelled', updated_at = now() where id = p_campaign_id;
    if v_c.promotion_id is not null then
      update promotions set enabled = false, updated_at = now() where id = v_c.promotion_id and enabled;
      v_off := true;
    end if;
  end if;

  perform app.write_audit('marketing.deal_stop', 'marketing_campaigns', p_campaign_id::text,
                          jsonb_build_object('status', v_c.status),
                          jsonb_build_object('stopped', v_stopped, 'sent', v_sent, 'dealOff', v_off));
  return jsonb_build_object('campaignId', p_campaign_id, 'stopped', v_stopped, 'sent', v_sent, 'dealOff', v_off);
end $stop_deal_send_0427$;

comment on function app.stop_deal_send(uuid) is
  '0427. The owner at the analysed branch (FORBIDDEN) stops a push campaign''s send (CAMPAIGN_NOT_FOUND for another branch''s or a non-push campaign): every pending queue row is cancelled. When nothing has gone out yet the campaign is cancelled and its deal switched off; otherwise the deal stays for the group. Audited marketing.deal_stop. Returns {campaignId, stopped, sent, dealOff}.';

revoke all on function app.stop_deal_send(uuid) from public, anon;
grant execute on function app.stop_deal_send(uuid) to authenticated;

-- ===========================================================================
-- 8. The queue: every minute, push_per_minute guests of each due campaign
-- ===========================================================================
create or replace function app.marketing_push_release() returns jsonb
language plpgsql security definer set search_path = public as $marketing_push_release_0427$
declare
  c        record;
  q        record;
  v_out    bigint;
  v_sent   int;
  v_skip   int;
  v_total  int := 0;
  v_reason text;
begin
  for c in
    select mc.*
      from marketing_campaigns mc
     where mc.channel = 'push'
       and mc.status in ('scheduled', 'live')
       and mc.starts_at <= now()
       and exists (select 1 from marketing_push_queue x where x.campaign_id = mc.id and x.status = 'pending')
     order by mc.starts_at, mc.id
  loop
    begin
      perform set_config('app.venue_id', c.venue_id::text, true);
      v_sent := 0;
      v_skip := 0;
      for q in
        select mq.id, mq.profile_id, p.offers_push, p.expo_push_token, p.deleted_at
          from marketing_push_queue mq
          join profiles p on p.id = mq.profile_id
         where mq.campaign_id = c.id and mq.status = 'pending'
         order by mq.id
         limit c.push_per_minute
         for update of mq skip locked
      loop
        v_reason := case when q.deleted_at is not null then 'account_gone'
                         when not q.offers_push then 'not_opted_in'
                         when q.expo_push_token is null then 'no_device' end;
        if v_reason is not null then
          update marketing_push_queue set status = 'skipped', reason = v_reason, released_at = now() where id = q.id;
          v_skip := v_skip + 1;
        else
          insert into notification_outbox (profile_id, kind, payload)
          values (q.profile_id, 'deal_offer', jsonb_build_object(
                    'route', 'deals', 'campaign_id', c.id, 'promotion_id', c.promotion_id,
                    'title_en', c.push_title_en, 'title_ar', c.push_title_ar,
                    'body_en', c.body_en, 'body_ar', c.body_ar))
          returning id into v_out;
          update marketing_push_queue set status = 'sent', outbox_id = v_out, released_at = now() where id = q.id;
          v_sent := v_sent + 1;
        end if;
      end loop;

      if v_sent + v_skip > 0 then
        -- An immutable delivery fact per minute (0073). recipients = handed to
        -- the sender. A guest skipped at release (no yes, no device, gone) is
        -- not a failed delivery, so failed stays 0 and the skip is in meta;
        -- Expo's own answer is not read back, so delivered stays 0 too.
        insert into marketing_sends (campaign_id, recipients, delivered, failed, meta)
        values (c.id, v_sent, 0, 0, jsonb_build_object('source', 'marketing_push_release', 'skipped', v_skip));
      end if;
      if c.status = 'scheduled' then
        update marketing_campaigns set status = 'live', updated_at = now() where id = c.id;
      end if;
      v_total := v_total + v_sent;
    exception when others then
      raise warning 'marketing_push_release failed for %: % (%)', c.id, sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'marketing_push_release_failed', sqlerrm,
                          jsonb_build_object('campaign_id', c.id, 'sqlstate', sqlstate));
    end;
  end loop;

  if v_total > 0 then
    perform app.push_nudge();
  end if;
  return jsonb_build_object('sent', v_total);
end $marketing_push_release_0427$;

comment on function app.marketing_push_release() is
  '0427. Service role (cron tp_marketing_push_release, every minute): for each push campaign that is scheduled or live and has started, hands at most push_per_minute pending queue rows (oldest first, FOR UPDATE SKIP LOCKED) to notification_outbox as deal_offer {route deals, campaign_id, promotion_id, title_en/ar, body_en/ar} for guests who said yes, have a device and an account; the rest are skipped with the reason. Writes one marketing_sends row per campaign per minute (recipients pushed; the skipped in meta, never as failed), moves a scheduled campaign to live, then nudges send-push once. A campaign''s failure is reported to app.monitor and the others go on. Returns {sent}.';

revoke all on function app.marketing_push_release() from public, anon, authenticated;
grant execute on function app.marketing_push_release() to service_role;

do $marketing_push_cron_0427$
begin
  perform app.ensure_cron('tp_marketing_push_release', '* * * * *', 'select app.marketing_push_release();');
end $marketing_push_cron_0427$;

-- ===========================================================================
-- 9. Reach of a campaign audience understands a deal group
--    (marketing_audience_reach re-issued from 0073:153 verbatim, plus the
--    segment branch at the top)
-- ===========================================================================

-- marketing_audience_reach: re-issued from 20260907000073_marketing.sql:153. Changes marked 0427.
create or replace function app.marketing_audience_reach(p_rule jsonb)
returns int
language plpgsql stable security definer set search_path = public as $marketing_audience_reach_0427$
declare
  v_n int;
begin
  -- FIRST statement. This counts PROFILES, and a cafe guest who scanned a
  -- table QR holds `authenticated` exactly as staff do — without this they
  -- could size the venue's customer base and then probe it a rule at a time
  -- ("how many Arabic speakers with 5+ bookings"). It RAISES rather than
  -- returning null, so a refusal is never mistaken for an audience of nobody.
  -- Nested calls from marketing_overview still evaluate the real caller:
  -- SECURITY DEFINER does not change auth.uid().
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- 0427: a deal group (a rule with a segment) is counted by its own reader,
  -- at the analysed branch: the 0073 keys below would ignore it and count
  -- every profile.
  if p_rule ? 'segment' then
    select count(*)::int into v_n from app.deal_segment_members(app.analysis_venue(), p_rule);
    return v_n;
  end if;

  select count(*)::int into v_n
    from profiles p
   where (p_rule->>'lang'      is null or p.preferred_lang = p_rule->>'lang')
     and (p_rule->>'hasPhone'  is null or (p_rule->>'hasPhone')::boolean is not true
          or nullif(btrim(coalesce(p.phone, '')), '') is not null)
     and (p_rule->>'hasPush'   is null or (p_rule->>'hasPush')::boolean is not true
          or p.expo_push_token is not null)
     and (p_rule->>'minBookings' is null or (
           select count(*) from reservations r
            where r.guest_id = p.id and r.kind = 'booking'
              and r.status in ('confirmed','arrived','completed')
         ) >= (p_rule->>'minBookings')::int)
     and (p_rule->>'lastSeenDays' is null or exists (
           select 1 from reservations r
            where r.guest_id = p.id and r.kind = 'booking'
              and r.status in ('confirmed','arrived','completed')
              and r.start_at >= now() - make_interval(days => (p_rule->>'lastSeenDays')::int)
         ));

  return v_n;
end $marketing_audience_reach_0427$;


revoke all on function app.marketing_audience_reach(jsonb) from public, anon;
grant execute on function app.marketing_audience_reach(jsonb) to authenticated;

comment on function app.marketing_audience_reach(jsonb) is
  '0073, 0427. Manager or owner (FORBIDDEN): how many guests an audience rule selects now. A rule with a segment (a deal group, app.deal_rule_norm) counts app.deal_segment_members at the analysed branch; otherwise the 0073 keys minBookings, lastSeenDays, lang, hasPhone, hasPush.';


-- ===========================================================================
-- 10. Private deals reach nobody outside their group (re-issued, verbatim,
--     changes marked 0427)
-- ===========================================================================

-- loyalty_ladder_json: re-issued from 20261112000410_loyalty_deals_perks.sql:266.
create or replace function app.loyalty_ladder_json() returns jsonb
language sql stable security definer set search_path = public as $loyalty_ladder_json_0427$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'name_en', t.name_en, 'name_ar', t.name_ar,
           'multiplier', t.earn_multiplier, 'min_points_12m', t.min_points_12m, 'color', t.color,
           'perks', app.loyalty_perks_json(t.id, false),
           'deals', coalesce((
             select jsonb_agg(jsonb_build_object('id', p.id, 'name_en', p.name_en, 'name_ar', p.name_ar)
                              order by p.created_at, p.id)
               from promotions p
              where p.enabled and p.in_app and not p.code_single_use
                and not p.audience_only   -- 0427: a private deal is on nobody's ladder
                and (p.starts_at is null or p.starts_at <= now())
                and (p.ends_at is null or p.ends_at > now())
                and jsonb_typeof(p.limits->'tierMin') = 'string'
                and p.limits->>'tierMin' = t.id::text), '[]'::jsonb))
           order by t.min_points_12m, t.sort), '[]'::jsonb)
    from loyalty_tiers t
$loyalty_ladder_json_0427$;

comment on function app.loyalty_ladder_json() is
  '0410. Internal: every tier from the base up, [{id, name_en, name_ar, multiplier, min_points_12m, color, perks (its own active privileges: {id, kind, name_en, name_ar}), deals (the listed, running deals that open at this tier: {id, name_en, name_ar})}]. A card also holds what the tiers below it give.';

revoke all on function app.loyalty_ladder_json() from public, anon, authenticated;

-- eligible_promotions: re-issued from 20261112000410_loyalty_deals_perks.sql:357.
create or replace function app.eligible_promotions(p_tab_id uuid, p_code text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $eligible_promotions_0427$
declare
  v_tab      tabs%rowtype;
  v_court_id uuid;
  v_customer uuid;
  v_totals   record;
  v_gross    bigint;
  v_local    timestamp;
  v_dow      int;
  v_time     time;
  v_code     text := nullif(upper(btrim(p_code)), '');
  p          promotions%rowtype;
  v_base     bigint;
  v_amount   bigint;
  v_limit    bigint;
  v_out      jsonb := '[]'::jsonb;
  v_sorted   jsonb;
  v_room     bigint;    -- 0309 (c14)
  v_pick     uuid;      -- 0410
begin
  if not app.is_staff('cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_tab from tabs where id = p_tab_id;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
  end if;
  -- 0382 (F-28): only staff of the tab's own branch read its bill.
  if not app.is_staff_at(v_tab.venue_id, 'cashier','manager','owner') then
    raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
  end if;

  if v_code is not null and not exists (select 1 from promotions x where x.public_code = v_code) then
    raise exception 'CODE_INVALID' using errcode = 'P0001', detail = v_code;
  end if;

  if v_tab.reservation_id is not null then
    select r.court_id into v_court_id
      from reservations r where r.id = v_tab.reservation_id;
  end if;

  -- 0306 (loyalty): the customer is app.tab_customer (the attached guest, the
  -- booking's guest, or a linked café session's profile).
  v_customer := app.tab_customer(p_tab_id);

  -- 0410: the listed deal this member picked in the app, while the pick is live.
  if v_customer is not null then
    v_pick := app.loyalty_picked_deal(v_customer);
  end if;

  -- Gross = goods subtotal + court fee (what the guest is spending before any
  -- discount). The discount BASE is narrower (goods only; see promotion_base_iqd).
  select * into v_totals from app.compute_tab_totals(p_tab_id);
  v_gross := coalesce(v_totals.subtotal_iqd, 0) + coalesce(v_totals.court_iqd, 0);

  -- 0309 (c14): what the other discounts leave of the goods.
  v_room := app.promotion_room_iqd(p_tab_id);

  v_local := now() at time zone coalesce((select vs.timezone from venue_settings vs
                                            where vs.venue_id = v_tab.venue_id), 'Asia/Baghdad');
  v_dow   := extract(dow from v_local)::int;
  v_time  := v_local::time;

  for p in
    select pr.*
      from promotions pr
     where pr.enabled
       and (pr.venue_id is null or pr.venue_id = v_tab.venue_id)   -- 0212 (MV2)
       and (pr.starts_at is null or pr.starts_at <= now())
       and (pr.ends_at   is null or pr.ends_at   >  now())
       and (coalesce(array_length(pr.weekdays, 1), 0) = 0 or v_dow = any(pr.weekdays))
       and (pr.hour_from is null
            or (pr.hour_from < pr.hour_to and v_time >= pr.hour_from and v_time < pr.hour_to)
            or (pr.hour_from > pr.hour_to and (v_time >= pr.hour_from or v_time < pr.hour_to)))
       -- 0410: a listed deal the member picked needs no code.
       and (pr.auto or (v_code is not null and pr.public_code = v_code)
            or (pr.in_app and v_pick is not null and pr.id = v_pick))
       -- 0427: a private deal only for a guest of its group.
       and app.promotion_audience_ok(pr.id, v_customer)
       and (jsonb_typeof(pr.scope->'courtIds') is distinct from 'array'
            or jsonb_array_length(pr.scope->'courtIds') = 0
            or (v_court_id is not null and (pr.scope->'courtIds') ? v_court_id::text))
     order by pr.created_at, pr.id
  loop
    -- Redemptions on OTHER tabs: this tab's own current promotion is about to
    -- be replaced by any apply, so it must never block a re-apply.
    if not p.auto and p.code_single_use and exists (
         select 1 from promotion_redemptions r
          where r.promotion_id = p.id and r.tab_id <> p_tab_id) then
      continue;
    end if;

    v_limit := (p.limits->>'total')::bigint;
    if v_limit is not null and (
         select count(*) from promotion_redemptions r
          where r.promotion_id = p.id and r.tab_id <> p_tab_id) >= v_limit then
      continue;
    end if;

    v_limit := (p.limits->>'perCustomer')::bigint;
    if v_limit is not null then
      -- A per-customer cap needs a customer: a tab with no identified guest
      -- cannot be counted, so it is not eligible (the strict reading).
      if v_customer is null then
        continue;
      end if;
      if (select count(*) from promotion_redemptions r
           where r.promotion_id = p.id and r.customer_id = v_customer and r.tab_id <> p_tab_id)
         >= v_limit then
        continue;
      end if;
    end if;

    -- 0309 (c6/c16): a tier promotion (limits.tierMin, a tier id) needs
    -- loyalty on, a customer, and the customer's tier at least that one by
    -- points (app.promotion_tier_ok).
    if not app.promotion_tier_ok(p.limits, v_customer) then
      continue;
    end if;

    v_limit := (p.limits->>'minSpendIqd')::bigint;
    if v_limit is not null and v_gross < v_limit then
      continue;
    end if;

    v_base   := app.promotion_base_iqd(p_tab_id, p.scope);
    v_amount := least(app.promotion_amount_iqd(v_base, p.type, p.value), v_room);   -- 0309 (c14)
    if v_amount < 1 then
      continue;
    end if;

    v_out := v_out || jsonb_build_object(
      'promotionId', p.id,
      'name_en',     p.name_en,
      'name_ar',     p.name_ar,
      'type',        p.type,
      'value',       p.value,
      'amountIqd',   v_amount,
      'picked',      v_pick is not null and p.id = v_pick);   -- 0410
  end loop;

  -- 0410: the deal the member picked first, then the largest.
  select coalesce(jsonb_agg(t.e order by (t.e->>'picked')::boolean desc,
                                         (t.e->>'amountIqd')::bigint desc, t.ord), '[]'::jsonb)
    into v_sorted
    from jsonb_array_elements(v_out) with ordinality as t(e, ord);
  return v_sorted;
end $eligible_promotions_0427$;

comment on function app.eligible_promotions(uuid, text) is
  '0067, 0212, 0306, 0309, 0382, 0410, 0427. Cashier, manager, owner at the tab''s branch (VENUE_MISMATCH): the promotions that could apply to the tab right now, [{promotionId, name_en, name_ar, type, value, amountIqd, picked}]: enabled, of this branch or every branch, inside its dates, days and hours, automatic or named by p_code (CODE_INVALID for an unknown code) or, since 0410, a listed deal (in_app) the tab''s customer picked in the app (app.loyalty_picked_deal; no code needed), on its courts, within its total and per-customer limits (redemptions on other tabs), its tier (app.promotion_tier_ok), its group when private (app.promotion_audience_ok, 0427) and its minimum spend; amountIqd is the discount on its base, at most what the other discounts leave (app.promotion_room_iqd), and a candidate below 1 is dropped. The picked deal sorts first, then the largest amount: app.apply_best_promotion takes the first.';

revoke all on function app.eligible_promotions(uuid, text) from public, anon;
grant execute on function app.eligible_promotions(uuid, text) to authenticated;

-- my_deals: re-issued from 20261112000410_loyalty_deals_perks.sql:785.
create or replace function app.my_deals() returns jsonb
language plpgsql stable security definer set search_path = public as $my_deals_0427$
declare
  v_me    uuid := app.loyalty_me();
  v_pick  uuid := app.loyalty_picked_deal(v_me);
  v_until timestamptz;
  v_tz    text;
  v_deals jsonb;
begin
  if v_pick is not null then
    select c.deal_picked_at + interval '24 hours' into v_until from loyalty_cards c where c.profile_id = v_me;
  end if;
  -- A chain-wide deal's days and hours are read in the first open branch's time.
  select vs.timezone into v_tz
    from venues v join venue_settings vs on vs.venue_id = v.id
   where v.is_active
   order by v.created_at, v.id
   limit 1;

  select coalesce(jsonb_agg(d.j order by d.rank, d.ends_at nulls last, d.created_at, d.id), '[]'::jsonb)
    into v_deals
    from (
      select p.id, p.ends_at, p.created_at,
             case when p.id = v_pick then 0 when s.state = 'open' then 1 when s.state = 'locked' then 2 else 3 end as rank,
             jsonb_build_object(
               'id', p.id, 'name_en', p.name_en, 'name_ar', p.name_ar,
               'blurb_en', p.app_blurb_en, 'blurb_ar', p.app_blurb_ar,
               'type', p.type, 'value', p.value,
               'ends_at', p.ends_at,
               'weekdays', to_jsonb(p.weekdays),
               'hour_from', to_char(p.hour_from, 'HH24:MI'),
               'hour_to', to_char(p.hour_to, 'HH24:MI'),
               'live_now', (coalesce(array_length(p.weekdays, 1), 0) = 0 or extract(dow from l.at)::int = any(p.weekdays))
                           and (p.hour_from is null
                                or (p.hour_from < p.hour_to and l.at::time >= p.hour_from and l.at::time < p.hour_to)
                                or (p.hour_from > p.hour_to and (l.at::time >= p.hour_from or l.at::time < p.hour_to))),
               'min_spend_iqd', (p.limits->>'minSpendIqd')::bigint,
               'per_customer', (p.limits->>'perCustomer')::int,
               'used', u.used,
               'tier', (select jsonb_build_object('id', t.id, 'name_en', t.name_en, 'name_ar', t.name_ar,
                                                  'color', t.color, 'min_points_12m', t.min_points_12m)
                          from loyalty_tiers t
                         where jsonb_typeof(p.limits->'tierMin') = 'string' and t.id::text = p.limits->>'tierMin'),
               'state', s.state,
               'picked', coalesce(p.id = v_pick, false),
               'venue_id', p.venue_id,
               'on', jsonb_build_object(
                 'items', coalesce((select jsonb_agg(jsonb_build_object('name_en', mi.name_en, 'name_ar', mi.name_ar)
                                                     order by mi.name_en)
                                      from menu_items mi
                                     where jsonb_typeof(p.scope->'itemIds') = 'array'
                                       and (p.scope->'itemIds') ? mi.id::text), '[]'::jsonb),
                 'categories', coalesce((select jsonb_agg(jsonb_build_object('name_en', mc.name_en, 'name_ar', mc.name_ar)
                                                          order by mc.name_en)
                                           from menu_categories mc
                                          where jsonb_typeof(p.scope->'categoryIds') = 'array'
                                            and (p.scope->'categoryIds') ? mc.id::text), '[]'::jsonb),
                 'courts', coalesce(jsonb_typeof(p.scope->'courtIds') = 'array'
                                    and jsonb_array_length(p.scope->'courtIds') > 0, false))
             ) as j
        from promotions p
        cross join lateral (
          select now() at time zone coalesce(
                   (select vs.timezone from venue_settings vs where vs.venue_id = p.venue_id), v_tz, 'Asia/Baghdad') as at
        ) l
        cross join lateral (
          select count(*)::int as used
            from promotion_redemptions r
           where r.promotion_id = p.id and r.customer_id = v_me
        ) u
        cross join lateral (
          select case when not app.promotion_tier_ok(p.limits, v_me) then 'locked'
                      when (p.limits->>'perCustomer') is not null
                           and u.used >= (p.limits->>'perCustomer')::int then 'used'
                      else 'open' end as state
        ) s
       where p.enabled and p.in_app and not p.code_single_use
         and (p.starts_at is null or p.starts_at <= now())
         and (p.ends_at is null or p.ends_at > now())
         -- 0427: a private deal is listed only to a guest of its group.
         and app.promotion_audience_ok(p.id, v_me)
         and (p.venue_id is null or exists (select 1 from venues v where v.id = p.venue_id and v.is_active))
         -- A deal whose total uses are spent is gone for everybody.
         and ((p.limits->>'total') is null
              or (select count(*) from promotion_redemptions r where r.promotion_id = p.id) < (p.limits->>'total')::bigint)
    ) d;

  return jsonb_build_object('picked_id', v_pick, 'picked_until', v_until, 'deals', v_deals);
end $my_deals_0427$;

comment on function app.my_deals() is
  '0410, 0427. The signed-in guest''s deals: {picked_id (the deal they picked to use next, while the pick is live) | null, picked_until, deals [{id, name_en, name_ar, blurb_en, blurb_ar (the owner''s line, or null), type percent | amount, value, ends_at, weekdays (0 = Sunday; empty = every day), hour_from, hour_to (HH:MM or null), live_now (inside its days and hours in the branch''s time), min_spend_iqd, per_customer, used (their own redemptions), tier {id, name_en, name_ar, color, min_points_12m} | null (the card it needs), state open | locked (their card is below its tier) | used (their uses are spent), picked, venue_id (null = every branch), on {items, categories ([{name_en, name_ar}]; both empty = the whole café bill), courts}}]}: every enabled promotion listed in the app (promotions.in_app) that has started, has not ended, is not a single-use code, has total uses left and, when private (promotions.audience_only, 0427), names the guest in its group; the picked one first, then open, locked, used. AUTH_REQUIRED without a session, ACCOUNT_REQUIRED for an anonymous session or a deleted account. Read-only.';

revoke all on function app.my_deals() from public, anon;
grant execute on function app.my_deals() to authenticated;

-- pick_deal: re-issued from 20261112000410_loyalty_deals_perks.sql:879.
create or replace function app.pick_deal(p_promotion_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $pick_deal_0427$
declare
  v_me   uuid := app.loyalty_me();
  v_p    promotions%rowtype;
  v_used bigint;
begin
  if p_promotion_id is null then
    update loyalty_cards set deal_promotion_id = null, deal_picked_at = null, deal_uses_before = 0
     where profile_id = v_me and deal_promotion_id is not null;
    return app.my_deals();
  end if;

  select * into v_p from promotions p
   where p.id = p_promotion_id and p.enabled and p.in_app and not p.code_single_use
     and (p.starts_at is null or p.starts_at <= now())
     and (p.ends_at is null or p.ends_at > now())
     -- 0427: a private deal outside the guest's group is as unknown as any.
     and app.promotion_audience_ok(p.id, v_me);
  if not found
     or ((v_p.limits->>'total') is not null
         and (select count(*) from promotion_redemptions r where r.promotion_id = v_p.id) >= (v_p.limits->>'total')::bigint) then
    raise exception 'DEAL_UNAVAILABLE' using errcode = 'P0001';
  end if;
  if not app.promotion_tier_ok(v_p.limits, v_me) then
    raise exception 'DEAL_LOCKED' using errcode = 'P0001';
  end if;
  if (v_p.limits->>'perCustomer') is not null then
    select count(*) into v_used from promotion_redemptions r
     where r.promotion_id = v_p.id and r.customer_id = v_me;
    if v_used >= (v_p.limits->>'perCustomer')::bigint then
      raise exception 'DEAL_USED' using errcode = 'P0001';
    end if;
  end if;

  perform app.loyalty_card_ensure(v_me);
  update loyalty_cards
     set deal_promotion_id = v_p.id, deal_picked_at = now(),
         deal_uses_before = app.loyalty_deal_uses(v_me, v_p.id)
   where profile_id = v_me;
  return app.my_deals();
end $pick_deal_0427$;

comment on function app.pick_deal(uuid) is
  '0410, 0427. The signed-in guest picks the listed deal to use next (one at a time; picking another replaces it; null clears it). The pick sits on their member card for 24 hours or until a bill that carries it settles: the cashier scans the card and Apply promotion takes it first (app.eligible_promotions). DEAL_UNAVAILABLE (unknown, switched off, not listed, not started, ended, its total uses spent, or a private deal whose group does not name them, 0427), DEAL_LOCKED (their card is below the deal''s tier), DEAL_USED (their own uses are spent). Creates the member card when there is none. Returns app.my_deals(). AUTH_REQUIRED, ACCOUNT_REQUIRED as app.my_loyalty.';

revoke all on function app.pick_deal(uuid) from public, anon;
grant execute on function app.pick_deal(uuid) to authenticated;

-- set_tab_customer: re-issued from 20261006000308_loyalty_earn_redeem.sql:1088.
create or replace function app.set_tab_customer(p_tab_id uuid, p_customer_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $set_tab_customer_0427$
declare
  v_venue uuid;
  v_tab   tabs%rowtype;
  v_auth   uuid;                          -- 0308 (c2)
  v_method text;                          -- 0308
  v_red    promotion_redemptions%rowtype; -- 0308 (c7)
  v_promo  promotions%rowtype;            -- 0308
  v_adj    tab_adjustments%rowtype;       -- 0308
  v_cust   uuid;                          -- 0308
  v_ok     boolean;                       -- 0308
  v_limit  bigint;                        -- 0308
begin
  if not app.is_staff('cashier', 'shop_staff', 'court_desk', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0217: the tab's branch decides who may act and where the rows land.
  v_venue := (select t.venue_id from tabs t where t.id = p_tab_id);
  if v_venue is not null then
    if not app.is_staff_at(v_venue, 'cashier', 'shop_staff', 'court_desk', 'manager', 'owner') then
      raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
    end if;
    perform set_config('app.venue_id', v_venue::text, true);
  end if;

  select * into v_tab from tabs where id = p_tab_id for update;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
  end if;
  perform app.assert_tab_kind_role(v_tab.kind);   -- 0244: shop_staff shop tabs only
  if v_tab.status <> 'open' then
    raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
  end if;
  if p_customer_id is not null
     and not exists (select 1 from profiles p where p.id = p_customer_id and p.deleted_at is null) then
    raise exception 'MEMBER_NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_tab.customer_id is distinct from p_customer_id then
    -- 0308 (c2): points spent on the tab belong to the account that spent
    -- them; undo them before changing who the tab is for.
    if exists (select 1 from tab_adjustments a
                where a.tab_id = p_tab_id and a.reason_code in ('loyalty_points', 'loyalty_reward')) then
      raise exception 'LOYALTY_REDEEMED' using errcode = 'P0001';
    end if;
    -- 0308 (c2): an active staff member (the caller included) is attached
    -- only behind a manager PIN grant that is not their own.
    if p_customer_id is not null and exists (select 1 from staff s where s.id = p_customer_id and s.is_active) then
      v_auth := app.consume_pin_grant(null);   -- PIN_GRANT_REQUIRED
      if v_auth = p_customer_id then
        raise exception 'FORBIDDEN' using errcode = 'P0001', detail = 'self_dealing';
      end if;
    end if;
    -- 0308: how the desk knew them: a member token this caller identified in
    -- the last 15 minutes, a phone, or neither.
    if p_customer_id is not null then
      select coalesce(a.after->>'method', 'desk') into v_method
        from audit_log a
       where a.entity = 'profiles' and a.entity_id = p_customer_id::text
         and a.action = 'loyalty.identify' and a.actor_id = auth.uid()
         and a.at > now() - interval '15 minutes'
       order by a.id desc
       limit 1;
      v_method := coalesce(v_method, 'desk');
    end if;

    update tabs set customer_id = p_customer_id, customer_method = v_method where id = p_tab_id;
    perform app.write_audit('loyalty.attach', 'tabs', p_tab_id::text,
                            jsonb_build_object('customer_id', v_tab.customer_id),
                            jsonb_build_object('customer_id', p_customer_id, 'method', v_method), null,
                            v_auth);

    -- 0308 (c7): the tab's promotion was chosen for the earlier customer.
    -- tierMin and perCustomer are tested for the new one (app.tab_customer
    -- after the change); a promotion that no longer qualifies goes, one that
    -- does follows the new customer.
    select * into v_red from promotion_redemptions where tab_id = p_tab_id;
    if found then
      select * into v_promo from promotions where id = v_red.promotion_id;
      v_cust := app.tab_customer(p_tab_id);
      v_ok := true;
      -- tierMin through app.promotion_tier_ok (a tier id since 0309).
      v_ok := app.promotion_tier_ok(v_promo.limits, v_cust);
      -- 0427: a private deal follows only a guest of its group.
      v_ok := v_ok and app.promotion_audience_ok(v_promo.id, v_cust);
      v_limit := (v_promo.limits->>'perCustomer')::bigint;
      if v_ok and v_limit is not null then
        v_ok := v_cust is not null
                and (select count(*) from promotion_redemptions r
                      where r.promotion_id = v_promo.id and r.customer_id = v_cust and r.tab_id <> p_tab_id) < v_limit;
      end if;
      if v_ok then
        update promotion_redemptions set customer_id = v_cust where id = v_red.id and customer_id is distinct from v_cust;
      else
        select * into v_adj from tab_adjustments where id = v_red.adjustment_id;
        delete from promotion_redemptions where id = v_red.id;
        delete from tab_adjustments where tab_id = p_tab_id and promotion_id is not null;
        perform app.write_audit('promotion.drop_on_customer_change', 'tab_adjustments', v_red.adjustment_id::text,
                                to_jsonb(v_adj) || jsonb_build_object('redemption', to_jsonb(v_red)),
                                jsonb_build_object('customer_id', v_cust), 'promotion');
      end if;
    end if;
  end if;
  return jsonb_build_object('tab_id', p_tab_id, 'customer_id', p_customer_id);
end $set_tab_customer_0427$;

comment on function app.set_tab_customer(uuid, uuid) is
  'Loyalty (M3, contracts §1.3; 0308, 0427). Cashier, shop_staff, court_desk, manager, owner at the tab''s branch (VENUE_MISMATCH), the tab''s kind for the role (app.assert_tab_kind_role, TAB_KIND_FORBIDDEN): attaches a guest to an open tab (TAB_NOT_OPEN), or detaches with null. MEMBER_NOT_FOUND for an unknown or deleted profile; TAB_NOT_FOUND. On a change (0308): LOYALTY_REDEEMED while points are used on the tab; an active staff member is attached only behind a manager PIN grant (PIN_GRANT_REQUIRED) not their own (FORBIDDEN detail self_dealing); tabs.customer_method = qr | phone (the caller''s loyalty.identify of that profile in the last 15 minutes) | desk; the tab''s promotion is re-checked for the new customer (tierMin, perCustomer, and since 0427 a private deal''s group) and dropped when it no longer qualifies (audited promotion.drop_on_customer_change), else its redemption follows the customer. Online-only (L-6). Returns {tab_id, customer_id}; audited loyalty.attach when it changes.';

revoke all on function app.set_tab_customer(uuid, uuid) from public, anon;
grant execute on function app.set_tab_customer(uuid, uuid) to authenticated;
