-- 0468 reopen_day — the business day that would not open.
--
-- Each branch has one day_sessions row per business_date (0134). open_day took
-- the plain calendar date, so a day opened at 01:40 (still the night before, by
-- the 04:00 rule every report uses) was filed under the new date. Closing it
-- used that date up: in the morning open_day answered {duplicate: true, status:
-- closed}, the screen said nothing, and every sale was refused until the next
-- calendar date. A day closed by accident in the afternoon ended the same way.
--
--   * open_day (0233 no longer): the default date is app.venue_business_date.
--     A date whose day is closed raises DAY_ALREADY_CLOSED (detail the date;
--     hint, for the default date, the instant the next day can be opened). A
--     day already OPEN on that date still answers {duplicate: true}.
--   * reopen_day (new): a manager or the owner, with a manager PIN and a
--     reason, puts today's closed day back to open. Its count is taken again
--     at the next close; the first one stays in the audit log.
--
-- No table or column changes.

set lock_timeout = '3s';
set statement_timeout = '60s';

-- open_day: re-issued from 20260926000233_branch_lifecycle.sql:137
create or replace function app.open_day(p_opening_float_iqd bigint, p_business_date date DEFAULT NULL::date, p_device_id text DEFAULT NULL::text, p_venue_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $open_day_0468$
declare
  v_date  date;
  v_row   day_sessions%rowtype;
  v_venue uuid;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0233: one status change (or day open) at a time, chain-wide.
  perform pg_advisory_xact_lock(hashtextextended('venue_status', 0));
  if p_venue_id is not null
     and exists (select 1 from venues v where v.id = p_venue_id and v.status = 'closed') then
    raise exception 'VENUE_CLOSED' using errcode = 'P0001';
  end if;
  -- 0216: one branch: the argument, else the station on the request or the
  -- caller's only membership.
  v_venue := coalesce(p_venue_id, app.current_venue(p_device_id));
  if not app.is_staff_at(v_venue, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_opening_float_iqd is null or p_opening_float_iqd < 0 then
    raise exception 'INVALID_FLOAT' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  -- 0468: the business date, as the reports file it, not the calendar date.
  v_date := coalesce(p_business_date, app.venue_business_date(v_venue));

  select * into v_row from day_sessions where venue_id = v_venue and business_date = v_date;
  if found and v_row.status = 'closed' then
    raise exception 'DAY_ALREADY_CLOSED' using errcode = 'P0001',
      detail = v_date::text,
      hint = case when p_business_date is null
                  then to_char(app.next_business_day_at(v_venue) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                  else 'that business date is closed' end;
  elsif found then
    return jsonb_build_object('duplicate', true, 'day_session_id', v_row.id,
                              'status', v_row.status);
  end if;

  if exists (select 1 from day_sessions where venue_id = v_venue and status in ('open','closing')) then
    raise exception 'PREVIOUS_DAY_OPEN' using errcode = 'P0001',
      hint = 'close the previous day before opening a new one';
  end if;

  insert into day_sessions (venue_id, business_date, opened_by, opening_float_iqd)
  values (v_venue, v_date, auth.uid(), p_opening_float_iqd)
  returning * into v_row;

  perform app.write_audit('day.open', 'day_sessions', v_row.id::text,
                          null, to_jsonb(v_row), null, null, p_device_id);

  return jsonb_build_object('duplicate', false, 'day_session_id', v_row.id,
                            'business_date', v_row.business_date);
end $open_day_0468$;

comment on function app.open_day(bigint, date, text, uuid) is
  '0015, 0216, 0468. Manager or owner at the branch: open that branch''s business day (p_venue_id, else the station on the request / the caller''s only membership). The date defaults to app.venue_business_date (before the business-day start hour, 04:00 by default, it is still the day before). A second call while that day is open returns {duplicate: true}; a day already closed on that date is DAY_ALREADY_CLOSED (detail the date; hint the instant the next business day starts, when the date was defaulted): app.reopen_day puts it back. PREVIOUS_DAY_OPEN while another day is open.';

-- The instant the branch's next business day starts.
create or replace function app.next_business_day_at(p_venue uuid)
returns timestamptz
language sql stable security definer set search_path = public as $next_business_day_at_0468$
  select ((app.venue_business_date(p_venue) + 1)::timestamp
          + make_interval(hours => coalesce(app.cafe_setting_int('analytics_business_day_start_hour', p_venue), 4)))
         at time zone coalesce((select v.timezone from venues v where v.id = p_venue), 'Asia/Baghdad')
$next_business_day_at_0468$;

comment on function app.next_business_day_at(uuid) is
  '0468. Internal: when the branch''s next business day starts, by the same start hour and time zone as app.venue_business_date.';
revoke all on function app.next_business_day_at(uuid) from public, anon, authenticated;
grant execute on function app.next_business_day_at(uuid) to service_role;

create or replace function app.reopen_day(
  p_pin       text,
  p_reason    text,
  p_device_id text default null,
  p_venue_id  uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $reopen_day_0468$
declare
  v_venue  uuid;
  v_day    day_sessions%rowtype;
  v_before jsonb;
  v_reason text := nullif(btrim(coalesce(app.safe_line(p_reason), '')), '');
  v_auth   uuid;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- The lock open_day takes: a day opens or reopens one at a time.
  perform pg_advisory_xact_lock(hashtextextended('venue_status', 0));
  v_venue := coalesce(p_venue_id, app.current_venue(p_device_id));
  if not app.is_staff_at(v_venue, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_reason is null then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if length(v_reason) > 300 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'reason';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  -- The safe's lock BEFORE the day row: main_cash_hand_in_day takes it and then
  -- share-locks the day through its foreign key.
  perform app.lock_main_cash(v_venue);

  -- Today's business day only; an older day stays closed.
  select * into v_day from day_sessions
   where venue_id = v_venue and business_date = app.venue_business_date(v_venue)
   for update;
  if not found then
    raise exception 'DAY_NOT_REOPENABLE' using errcode = 'P0001',
      hint = 'only the current business day can be reopened';
  end if;
  if v_day.status <> 'closed' then   -- a retry of a reopen that landed
    return jsonb_build_object('duplicate', true, 'day_session_id', v_day.id,
                              'business_date', v_day.business_date);
  end if;
  if exists (select 1 from day_sessions where venue_id = v_venue and status in ('open','closing')) then
    raise exception 'PREVIOUS_DAY_OPEN' using errcode = 'P0001',
      hint = 'close the open day before reopening this one';
  end if;

  -- The day is counted again at its next close, so cash already moved to the
  -- safe from this count is taken back first (Safe page), or it would be there twice.
  if exists (select 1 from main_cash_entries e
              where e.day_session_id = v_day.id and e.source = 'day_close' and e.voided_at is null) then
    raise exception 'DAY_CASH_HANDED_IN' using errcode = 'P0001',
      hint = 'void the day''s hand-in on the Safe page first';
  end if;

  -- 0115: the PIN was proved to app.verify_manager_pin a moment ago.
  v_auth := app.consume_pin_grant(p_device_id);

  v_before := to_jsonb(v_day);
  update day_sessions
     set status                  = 'open',
         closed_at               = null,
         closed_by               = null,
         cash_expected_iqd       = null,
         cash_counted_iqd        = null,
         cash_variance_iqd       = null,
         card_expected_iqd       = null,
         card_terminal_batch_iqd = null
   where id = v_day.id
   returning * into v_day;

  perform app.write_audit('day.reopen', 'day_sessions', v_day.id::text,
                          v_before, to_jsonb(v_day), v_reason, v_auth, p_device_id);

  return jsonb_build_object('duplicate', false, 'day_session_id', v_day.id,
                            'business_date', v_day.business_date);
end $reopen_day_0468$;

comment on function app.reopen_day(text, text, text, uuid) is
  '0468. Manager or owner at the branch, with a manager PIN (app.verify_manager_pin first, 0115) and a reason (1 to 300): put today''s closed business day back to open, so a day closed by accident can go on selling. Only the current business day (DAY_NOT_REOPENABLE), only while no other day is open (PREVIOUS_DAY_OPEN), and only once the day''s hand-in to the safe is voided (DAY_CASH_HANDED_IN). The close figures are cleared and taken again at the next close; the first ones stay in the audit row day.reopen, with the reason and whose PIN it was. Its till shifts stay closed. Returns {duplicate, day_session_id, business_date}; duplicate true when the day is already open. Also REASON_REQUIRED, TEXT_TOO_LONG (hint reason), PIN_GRANT_REQUIRED, FORBIDDEN.';
revoke all on function app.reopen_day(text, text, text, uuid) from public, anon;
grant execute on function app.reopen_day(text, text, text, uuid) to authenticated;

-- 0384: a page the owner blocked blocks its calls too.
insert into app.access_area_rpcs (area, rpc) values ('admin', 'reopen_day')
on conflict do nothing;
