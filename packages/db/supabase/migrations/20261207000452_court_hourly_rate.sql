-- ===========================================================================
-- 0452 — a court's price is set in one place: one price per hour per rule
-- (Majed, 2026-12-07: "in settings it says price is set but its not there,
-- and when in the desk they tried to do a reservation for 3 hours it said
-- there is no price for it ... the price for courts should be set from only
-- 1 place and set all across").
--
-- Cause. A rule priced each LENGTH separately (rate_rule_prices, one row per
-- duration_min) and app.price_slot matched the exact length. The lengths a
-- court sells live elsewhere (courts.duration_options), nothing tied the two,
-- and extend_reservation re-prices any new length. So a rule saved with 60
-- and 120 looked "set" on the Prices screen while a 180-minute booking, or a
-- +1 hour extend from 2 h to 3 h, found no row and the desk got NO_RATE.
--
-- 1. rate_rules.hourly_price_iqd — the one price. Backfilled from each
--    rule's 60-minute price, else the lowest per-hour figure among its
--    lengths (price × 60 / minutes, rounded).
-- 2. app.rate_rule_length_price(hourly, minutes) — round(hourly × minutes /
--    60). The one formula; the operator's preview and @touch/core use the
--    same rounding (half up to a whole dinar).
-- 3. app.price_slot — re-issued from 20260926000210_booking_settings_per_venue.sql:29.
--    A rule with an hourly price prices ANY length; the length no longer
--    decides which rule wins. A rule without one (only test fixtures and
--    rows written straight into the table) still needs its exact length,
--    as before.
-- 4. rate_rule_prices is now DERIVED: app.rate_rule_prices_regen(rule)
--    rewrites a rule's rows from its hourly price for every length a court
--    at the branch sells plus 30..300 in steps of 30, so the guest app's
--    grid (older builds read this table), the price/promo protocol and the
--    reports keep reading per-length prices that agree with price_slot.
--    Triggers: rate_rules (insert, or hourly_price_iqd / court_id changed)
--    and courts (insert, or duration_options changed) regenerate.
-- 5. app.upsert_rate_rule_internal — re-issued from
--    20260925000177_price_promo.sql:1642. Same signature, guard and checks;
--    the price map now sets the hourly price (its "60" entry, else the
--    lowest per-hour figure among the lengths given) and the rule's lengths
--    are regenerated from it. The operator sends {"60": <price per hour>}.
--    upsert_rate_rule (0177) and price_promo_apply_internal (0290) call it
--    unchanged, so neither is re-issued.
--
-- Existing per-length prices that were not proportional (a cheaper 90 or
-- 120) become hourly × length: that is the decision ("one place").
-- ===========================================================================
set lock_timeout = '3s';
set statement_timeout = '60s';

alter table rate_rules add column if not exists hourly_price_iqd bigint;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'rate_rules_hourly_price_positive'
                    and conrelid = 'public.rate_rules'::regclass) then
    alter table rate_rules
      add constraint rate_rules_hourly_price_positive
      check (hourly_price_iqd is null or hourly_price_iqd > 0) not valid;
  end if;
end $$;
alter table rate_rules validate constraint rate_rules_hourly_price_positive;

comment on column rate_rules.hourly_price_iqd is
  '0452: the rule''s one price, per hour. price_slot prices any length as round(hourly × minutes / 60); rate_rule_prices is derived from it.';

-- ---------------------------------------------------------------------------
-- 2. The one formula.
-- ---------------------------------------------------------------------------
create or replace function app.rate_rule_length_price(p_hourly bigint, p_minutes int)
returns bigint
language sql immutable set search_path = public as $rate_rule_length_price_0452$
  select case when p_hourly is null or p_minutes is null or p_minutes <= 0 then null
              else ((p_hourly * p_minutes + 30) / 60)::bigint end
$rate_rule_length_price_0452$;

comment on function app.rate_rule_length_price(bigint, int) is
  '0452: a length''s price from a rule''s hourly price, round(hourly × minutes / 60), half up. Twin of @touch/core lengthPrice.';

revoke all on function app.rate_rule_length_price(bigint, int) from public, anon, authenticated;
grant execute on function app.rate_rule_length_price(bigint, int) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Derived per-length rows.
-- ---------------------------------------------------------------------------
create or replace function app.rate_rule_prices_regen(p_rule_id uuid)
returns void
language plpgsql security definer set search_path = public as $rate_rule_prices_regen_0452$
declare
  v_rule rate_rules%rowtype;
begin
  select * into v_rule from rate_rules where id = p_rule_id;
  if not found or v_rule.hourly_price_iqd is null then
    return;
  end if;

  delete from rate_rule_prices where rule_id = v_rule.id;
  insert into rate_rule_prices (rule_id, duration_min, price_iqd)
  select v_rule.id, d, app.rate_rule_length_price(v_rule.hourly_price_iqd, d)
    from (
      select generate_series(30, 300, 30) as d
      union
      select unnest(c.duration_options)
        from courts c
       where c.venue_id = v_rule.venue_id
         and (v_rule.court_id is null or c.id = v_rule.court_id)
    ) lengths
   where d between 15 and 480 and d % 5 = 0
     and app.rate_rule_length_price(v_rule.hourly_price_iqd, d) > 0;
end $rate_rule_prices_regen_0452$;

comment on function app.rate_rule_prices_regen(uuid) is
  '0452: internal. Rewrites a rule''s rate_rule_prices from its hourly price (lengths 30..300 step 30 plus every length a court of the rule sells). No-op for a rule without an hourly price.';

revoke all on function app.rate_rule_prices_regen(uuid) from public, anon, authenticated;

create or replace function app.trg_rate_rule_hourly_regen()
returns trigger
language plpgsql security definer set search_path = public as $trg_rate_rule_hourly_regen_0452$
begin
  perform app.rate_rule_prices_regen(new.id);
  return null;
end $trg_rate_rule_hourly_regen_0452$;

revoke all on function app.trg_rate_rule_hourly_regen() from public, anon, authenticated;

drop trigger if exists rate_rules_hourly_regen on rate_rules;
create trigger rate_rules_hourly_regen
  after insert or update of hourly_price_iqd, court_id on rate_rules
  for each row when (new.hourly_price_iqd is not null)
  execute function app.trg_rate_rule_hourly_regen();

create or replace function app.trg_court_lengths_regen()
returns trigger
language plpgsql security definer set search_path = public as $trg_court_lengths_regen_0452$
declare
  v_id uuid;
begin
  for v_id in
    select r.id from rate_rules r
     where r.venue_id = new.venue_id
       and r.hourly_price_iqd is not null
       and (r.court_id is null or r.court_id = new.id)
     order by r.id
  loop
    perform app.rate_rule_prices_regen(v_id);
  end loop;
  return null;
end $trg_court_lengths_regen_0452$;

revoke all on function app.trg_court_lengths_regen() from public, anon, authenticated;

drop trigger if exists courts_lengths_regen on courts;
create trigger courts_lengths_regen
  after insert or update of duration_options on courts
  for each row execute function app.trg_court_lengths_regen();

-- ---------------------------------------------------------------------------
-- 1. Backfill, then derive every priced rule's lengths.
-- ---------------------------------------------------------------------------
update rate_rules r
   set hourly_price_iqd = coalesce(
         (select p.price_iqd from rate_rule_prices p where p.rule_id = r.id and p.duration_min = 60),
         (select min(((p.price_iqd * 60 + p.duration_min / 2) / p.duration_min))
            from rate_rule_prices p where p.rule_id = r.id))
 where r.hourly_price_iqd is null
   and exists (select 1 from rate_rule_prices p where p.rule_id = r.id);

-- ---------------------------------------------------------------------------
-- 3. price_slot — re-issued from 20260926000210_booking_settings_per_venue.sql:29.
-- ---------------------------------------------------------------------------
create or replace function app.price_slot(p_court_id uuid, p_start_at timestamptz, p_duration_min int)
returns table (rule_id uuid, price_iqd bigint)
language sql stable security definer set search_path = public as $price_slot_0452$
  with loc as (
    select p_start_at at time zone coalesce((select vs.timezone from venue_settings vs where vs.venue_id = (select c.venue_id from courts c where c.id = p_court_id)), 'Asia/Baghdad') as lts
  )
  select r.id,
         coalesce(app.rate_rule_length_price(r.hourly_price_iqd, p_duration_min),
                  (select p.price_iqd from rate_rule_prices p
                    where p.rule_id = r.id and p.duration_min = p_duration_min))::bigint
    from rate_rules r
    cross join loc
   where r.is_active
     and r.venue_id = (select c.venue_id from courts c where c.id = p_court_id)
     and (r.court_id is null or r.court_id = p_court_id)
     and extract(dow from loc.lts)::int = any (r.days_of_week)
     and ( (r.start_time <= r.end_time and loc.lts::time >= r.start_time and loc.lts::time < r.end_time)
        or (r.start_time >  r.end_time and (loc.lts::time >= r.start_time or loc.lts::time < r.end_time)) )
     and (r.valid_from is null or loc.lts::date >= r.valid_from)
     and (r.valid_to   is null or loc.lts::date <= r.valid_to)
     and p_duration_min > 0
     and (r.hourly_price_iqd is not null
          or exists (select 1 from rate_rule_prices p
                      where p.rule_id = r.id and p.duration_min = p_duration_min))
   order by (r.court_id is not null) desc, r.priority desc, r.id
   limit 1
$price_slot_0452$;

-- ---------------------------------------------------------------------------
-- 5. upsert_rate_rule_internal — re-issued from 20260925000177_price_promo.sql:1642.
-- ---------------------------------------------------------------------------
create or replace function app.upsert_rate_rule_internal(
  p_name         text,
  p_days_of_week int[],
  p_start_time   time,
  p_end_time     time,
  p_prices       jsonb,
  p_id           uuid default null,
  p_court_id     uuid default null,
  p_priority     int default 0,
  p_valid_from   date default null,
  p_valid_to     date default null,
  p_is_active    boolean default true
) returns uuid
language plpgsql security definer set search_path = public as $upsert_rate_rule_internal_0452$
declare
  v_before jsonb;
  v_row    rate_rules%rowtype;
  v_kv     record;
  v_dur    int;
  v_price  bigint;
  v_hourly bigint;
begin
  if p_court_id is not null and not exists (select 1 from courts where id = p_court_id) then
    raise exception 'COURT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_days_of_week is null or cardinality(p_days_of_week) = 0
     or exists (select 1 from unnest(p_days_of_week) d where d < 0 or d > 6) then
    raise exception 'INVALID_DAYS' using errcode = 'P0001',
      hint = 'days_of_week: 0=Sun..6=Sat, at least one';
  end if;

  if p_start_time is null or p_end_time is null or p_start_time >= p_end_time then
    raise exception 'INVALID_TIME_RANGE' using errcode = 'P0001',
      hint = 'start_time must be before end_time; split an overnight window into two rules';
  end if;

  if p_prices is null or jsonb_typeof(p_prices) <> 'object' or p_prices = '{}'::jsonb then
    raise exception 'INVALID_PRICES' using errcode = 'P0001',
      hint = 'prices: {"60": <price per hour>}';
  end if;

  for v_kv in select key, value from jsonb_each_text(p_prices) loop
    if v_kv.key !~ '^[0-9]+$' or v_kv.value !~ '^[0-9]+$' then
      raise exception 'INVALID_PRICES' using errcode = 'P0001',
        detail = format('bad entry %s: %s', v_kv.key, v_kv.value);
    end if;
    v_dur   := v_kv.key::int;
    v_price := v_kv.value::bigint;
    if v_price <= 0 then
      raise exception 'INVALID_PRICES' using errcode = 'P0001',
        detail = format('duration %s', v_dur),
        hint = 'a price must be greater than zero; use is_active = false to retire a rule';
    end if;
    if v_dur < 15 or v_dur > 480 or v_dur % 5 <> 0 then
      raise exception 'INVALID_DURATION' using errcode = 'P0001',
        detail = format('duration %s', v_dur),
        hint = 'duration_min: 15 to 480 minutes, in steps of 5';
    end if;
  end loop;

  -- 0452: the one price. The "60" entry, else the lowest per-hour figure.
  v_hourly := coalesce(
    (p_prices->>'60')::bigint,
    (select min((v.value::bigint * 60 + v.key::int / 2) / v.key::int)
       from jsonb_each_text(p_prices) v));

  if p_id is null then
    insert into rate_rules (name, court_id, days_of_week, start_time, end_time,
                            priority, valid_from, valid_to, is_active, hourly_price_iqd)
    values (p_name, p_court_id, p_days_of_week, p_start_time, p_end_time,
            p_priority, p_valid_from, p_valid_to, p_is_active, v_hourly)
    returning * into v_row;
  else
    select * into v_row from rate_rules where id = p_id for update;
    if not found then
      raise exception 'RULE_NOT_FOUND' using errcode = 'P0001';
    end if;
    v_before := to_jsonb(v_row);
    update rate_rules
       set name = p_name, court_id = p_court_id, days_of_week = p_days_of_week,
           start_time = p_start_time, end_time = p_end_time, priority = p_priority,
           valid_from = p_valid_from, valid_to = p_valid_to, is_active = p_is_active,
           hourly_price_iqd = v_hourly
     where id = p_id
     returning * into v_row;
  end if;

  -- The triggers derive the lengths when the hourly price or court moved;
  -- regenerate here too so an unchanged price still rewrites stale rows.
  perform app.rate_rule_prices_regen(v_row.id);

  perform app.write_audit(
    case when v_before is null then 'rates.rule.create' else 'rates.rule.update' end,
    'rate_rules', v_row.id::text, v_before,
    to_jsonb(v_row) || jsonb_build_object('prices', p_prices, 'hourly_price_iqd', v_hourly));

  return v_row.id;
end $upsert_rate_rule_internal_0452$;

comment on function app.upsert_rate_rule_internal(text, int[], time, time, jsonb, uuid, uuid, int, date, date, boolean) is
  'price_promo (§2.13), 0452. Internal: creates or updates a court rate rule; the price map sets its one hourly price (the "60" entry, else the lowest per-hour figure) and every length is derived from it (COURT_NOT_FOUND, INVALID_DAYS, INVALID_TIME_RANGE, INVALID_PRICES, INVALID_DURATION, RULE_NOT_FOUND). Audit rates.rule.create or rates.rule.update. Called by app.upsert_rate_rule and by the apply of a rate change.';

revoke all on function app.upsert_rate_rule_internal(text, int[], time, time, jsonb, uuid, uuid, int, date, date, boolean) from public, anon, authenticated;
