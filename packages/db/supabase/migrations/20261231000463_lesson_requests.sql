set lock_timeout = '3s';
set statement_timeout = '60s';

-- 0463 lesson_requests — a player asks for a lesson, the coach says yes or no.
--
-- C-2 booked a private lesson the moment a guest tapped a time. From here
-- (Kemal, 2026-12-31) the player picks one of the coach's free times and the
-- coach is asked: a push with the date and time, a yes or a no. Only a yes
-- takes a court (chosen by the branch's order, as every lesson: the player
-- never picks one), so nothing is held while the coach thinks.
--
-- A request is not a lesson: it has its own table and never blocks a slot, a
-- court or another request. It ends one of these ways:
--   accepted   the coach said yes; lesson_id names the lesson
--   declined   the coach said no
--   taken      the coach is no longer free then (another lesson, or another
--              player's request was accepted first)
--   no_court   the coach said yes but every court had gone
--   expired    no answer in 24 hours, or by the start of the lesson
--   withdrawn  the player took it back, or can no longer book
--
-- The price is the one the player saw. Requests are pay-at-desk: online
-- payment is paused for the whole platform (0340), and a branch that requires
-- it refuses the request as it refuses a desk booking.
--
-- THE SWITCH. venue_settings.lesson_requests_only, off by default. The store
-- version of the phone app still books at once (app.lesson_book_private), so
-- a branch turns this on once the new version is out; then the old call
-- answers LESSON_REQUEST_REQUIRED.
--
-- Locks: the player's booking principal (hold_slot), then the coach mutex,
-- then every court of the branch: app.lesson_book_private's own order. The
-- sweep takes the coach mutex by try-lock only.
--
-- Contents:
--   1. venue_settings.lesson_requests_only; coaching_rules and
--      set_coaching_settings re-issued
--   2. lesson_requests
--   3. lesson_notify re-issued (the four pushes)
--   4. app.lesson_request_create, app.lesson_request_withdraw,
--      app.my_lesson_requests                              the player
--   5. app.coach_requests, app.coach_answer_request        the coach
--   6. app.lesson_request_sweep; lesson_sweep and lesson_book_private re-issued
--   7. profile_merge_columns and delete_my_account re-issued

-- ===========================================================================
-- 1. The branch switch
-- ===========================================================================
alter table venue_settings add column if not exists lesson_requests_only boolean not null default false;

-- 0297 (DB-46): venue_settings is granted column by column.
grant select (lesson_requests_only) on public.venue_settings to authenticated;

comment on column venue_settings.lesson_requests_only is
  '0463. When true, a guest asks a coach for a private lesson (app.lesson_request_create) and app.lesson_book_private refuses them (LESSON_REQUEST_REQUIRED). Off by default: the store version of the app books at once. Read through app.coaching_rules and app.coaching_settings; no client grant on the column.';

-- Re-issued from 0277:173; + lesson_requests_only.
create or replace function app.coaching_rules(p_venue uuid) returns jsonb
language sql stable set search_path = public as $coaching_rules_0463$
  select jsonb_build_object(
           'venue_id',                  vs.venue_id,
           'coaching_enabled',          vs.coaching_enabled,
           'lesson_payment_mode',       vs.lesson_payment_mode,
           'coach_share_bp',            vs.coach_share_bp,
           'lesson_prices_public',      vs.lesson_prices_public,
           'coach_max_open_private',    vs.coach_max_open_private,
           'lesson_requests_only',      vs.lesson_requests_only,
           'cancellation_window_hours', vs.cancellation_window_hours,
           'deposit_window_seconds',    vs.deposit_window_seconds,
           'max_booking_horizon_days',  vs.max_booking_horizon_days,
           'protected_horizon_hours',   vs.protected_horizon_hours,
           'timezone',                  vs.timezone)
    from venue_settings vs
   where vs.venue_id = p_venue;
$coaching_rules_0463$;

comment on function app.coaching_rules(uuid) is
  '0277, 0463. Internal. The coaching rules of one branch, from its venue_settings row: venue_id, coaching_enabled, lesson_payment_mode, coach_share_bp, lesson_prices_public, coach_max_open_private, lesson_requests_only, cancellation_window_hours, deposit_window_seconds, max_booking_horizon_days, protected_horizon_hours, timezone. NULL when the branch has no settings row. Read by every coaching body and by Money''s lesson bodies.';

revoke all on function app.coaching_rules(uuid) from public, anon, authenticated;

-- Re-issued from 0340:244; + lesson_requests_only.
create or replace function app.set_coaching_settings(p_venue_id uuid, p_patch jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $set_coaching_settings_0463$
declare
  v_allowed text[] := array['coaching_enabled', 'lesson_payment_mode', 'coach_share_bp',
                            'coach_max_open_private', 'lesson_prices_public', 'lesson_requests_only'];
  v_venue  uuid;
  v_key    text;
  v_int    int;
  v_mode   text;
  v_before jsonb;
  v_after  jsonb;
begin
  -- R57: the role first, then the branch.
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- 0340: while the platform lock is closed, an online lesson_payment_mode is refused.
  if p_patch ? 'lesson_payment_mode' and (p_patch->>'lesson_payment_mode') in ('online_optional', 'online_required')
     and not coalesce((select online_payments_live from platform_settings limit 1), false) then
    raise exception 'ONLINE_PAYMENTS_PAUSED' using errcode = 'P0001';
  end if;

  -- The whole patch is checked before anything is written.
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_patch';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if not (v_key = any (v_allowed)) then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = v_key;
    end if;
  end loop;
  if p_patch ? 'coaching_enabled' and jsonb_typeof(p_patch->'coaching_enabled') <> 'boolean' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'coaching_enabled';
  end if;
  if p_patch ? 'lesson_prices_public' and jsonb_typeof(p_patch->'lesson_prices_public') <> 'boolean' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'lesson_prices_public';
  end if;
  if p_patch ? 'lesson_requests_only' and jsonb_typeof(p_patch->'lesson_requests_only') <> 'boolean' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'lesson_requests_only';
  end if;
  if p_patch ? 'lesson_payment_mode'
     and (jsonb_typeof(p_patch->'lesson_payment_mode') <> 'string'
          or (p_patch->>'lesson_payment_mode') not in ('desk', 'online_optional', 'online_required')) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'lesson_payment_mode';
  end if;
  if p_patch ? 'coach_share_bp' then
    v_int := app.venue_patch_int(p_patch, 'coach_share_bp', 0, 10000);
  end if;
  if p_patch ? 'coach_max_open_private' then
    v_int := app.venue_patch_int(p_patch, 'coach_max_open_private', 1, 100);
  end if;

  v_before := app.coaching_settings(v_venue);

  -- R50 / R67 (C-26): an online mode only once the lessons terms are live.
  v_mode := coalesce(p_patch->>'lesson_payment_mode', v_before->>'lesson_payment_mode');
  if v_mode <> 'desk' and not coalesce((v_before->>'online_payments_available')::boolean, false) then
    raise exception 'ONLINE_PAYMENT_OFF' using errcode = 'P0001', detail = 'terms';
  end if;

  perform set_config('app.venue_id', v_venue::text, true);

  update venue_settings
     set coaching_enabled       = case when p_patch ? 'coaching_enabled'
                                       then (p_patch->>'coaching_enabled')::boolean
                                       else coaching_enabled end,
         lesson_payment_mode    = case when p_patch ? 'lesson_payment_mode'
                                       then p_patch->>'lesson_payment_mode'
                                       else lesson_payment_mode end,
         coach_share_bp         = case when p_patch ? 'coach_share_bp'
                                       then (p_patch->>'coach_share_bp')::int
                                       else coach_share_bp end,
         coach_max_open_private = case when p_patch ? 'coach_max_open_private'
                                       then (p_patch->>'coach_max_open_private')::int
                                       else coach_max_open_private end,
         lesson_prices_public   = case when p_patch ? 'lesson_prices_public'
                                       then (p_patch->>'lesson_prices_public')::boolean
                                       else lesson_prices_public end,
         lesson_requests_only   = case when p_patch ? 'lesson_requests_only'
                                       then (p_patch->>'lesson_requests_only')::boolean
                                       else lesson_requests_only end
   where venue_id = v_venue;

  v_after := app.coaching_settings(v_venue);
  if v_before is distinct from v_after then
    perform app.write_audit('venue.coaching_settings', 'venue_settings', v_venue::text, v_before, v_after);
  end if;
  return v_after;
end $set_coaching_settings_0463$;

comment on function app.set_coaching_settings(uuid, jsonb) is
  '0463 (lesson_requests_only, a boolean: private lessons are asked for, never booked at once). 0277. Owner only: patch the coaching rules of branch p_venue_id (default: the caller''s resolved branch). Keys: coaching_enabled (boolean), lesson_payment_mode (desk | online_optional | online_required), coach_share_bp (0..10000), coach_max_open_private (1..100), lesson_prices_public (boolean). Every shape refusal is INVALID_ARGUMENT naming the key (p_patch for an empty or non-object patch); nothing is written unless the whole patch is valid. A resulting online mode while no lessons terms version is live is ONLINE_PAYMENT_OFF detail terms (C-26, R50, R67). Audited as venue.coaching_settings; returns app.coaching_settings.';

revoke all on function app.set_coaching_settings(uuid, jsonb) from public, anon;
grant execute on function app.set_coaching_settings(uuid, jsonb) to authenticated;

-- ===========================================================================
-- 2. lesson_requests
-- ===========================================================================
create table if not exists lesson_requests (
  id              uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venues(id),
  coach_id        uuid not null references coaches(id),
  lesson_type_id  uuid not null references lesson_types(id),
  guest_id        uuid not null references profiles(id),
  start_at        timestamptz not null,
  end_at          timestamptz not null,
  party_size      smallint not null default 1,
  friend_names    text[] not null default '{}',
  price_iqd       iqd not null,
  status          text not null default 'pending',
  expires_at      timestamptz not null,
  answered_at     timestamptz,
  lesson_id       uuid unique references lessons(id),
  idempotency_key text not null unique,
  created_at      timestamptz not null default now(),
  constraint lesson_requests_status  check (status in ('pending', 'accepted', 'declined', 'taken', 'no_court',
                                                       'expired', 'withdrawn')),
  constraint lesson_requests_times   check (end_at > start_at and expires_at <= start_at),
  constraint lesson_requests_party   check (party_size between 1 and 4),
  constraint lesson_requests_friends check (cardinality(friend_names) <= 3 and cardinality(friend_names) <= party_size - 1
                                            and char_length(array_to_string(friend_names, '')) <= 120),
  constraint lesson_requests_answer  check ((status = 'pending') = (answered_at is null)
                                            and (status = 'accepted') = (lesson_id is not null)),
  constraint lesson_requests_idem    check (char_length(idempotency_key) between 1 and 200),
  -- One open request per player, coach and time; also the index the player's
  -- open requests are counted by.
  constraint lesson_requests_one_open exclude using btree
    (guest_id with =, coach_id with =, start_at with =) where (status = 'pending'),
  -- The two lists read by coach and by player.
  constraint lesson_requests_by_coach unique (coach_id, start_at, id),
  constraint lesson_requests_by_guest unique (guest_id, created_at, id)
);

comment on table lesson_requests is
  '0463. A player''s request for a private lesson at one of a coach''s free times, until the coach answers. Holds no court and blocks nothing. price_iqd is the price the player saw. No client grant: app.lesson_request_create | lesson_request_withdraw | my_lesson_requests (player), app.coach_requests | coach_answer_request (coach), app.lesson_request_sweep.';

alter table lesson_requests enable row level security;
revoke all on lesson_requests from anon, authenticated;
grant all on lesson_requests to service_role;

create or replace function app.trg_sanitise_lesson_request() returns trigger
language plpgsql security definer set search_path = public as $trg_sanitise_lesson_request_0463$
begin
  new.friend_names := array(
    select s.name
      from (select app.safe_line(f.name) as name, f.ord
              from unnest(new.friend_names) with ordinality as f(name, ord)) s
     where s.name is not null and s.name <> ''
     order by s.ord);
  return new;
end $trg_sanitise_lesson_request_0463$;

revoke all on function app.trg_sanitise_lesson_request() from public, anon, authenticated;

drop trigger if exists lesson_requests_sanitise on lesson_requests;
create trigger lesson_requests_sanitise before insert or update of friend_names on lesson_requests
  for each row execute function app.trg_sanitise_lesson_request();

-- Two accounts of one person that asked for the same time: when they become one
-- (app.merge_profiles_internal re-points guest_id) the moved request closes, or
-- lesson_requests_one_open would refuse the whole merge.
create or replace function app.lesson_requests_merge() returns trigger
language plpgsql security definer set search_path = public as $lesson_requests_merge_0463$
begin
  if new.status = 'pending' and new.guest_id <> old.guest_id
     and exists (select 1 from lesson_requests q
                  where q.guest_id = new.guest_id and q.coach_id = new.coach_id
                    and q.start_at = new.start_at and q.status = 'pending' and q.id <> new.id) then
    new.status := 'withdrawn';
    new.answered_at := now();
  end if;
  return new;
end $lesson_requests_merge_0463$;

comment on function app.lesson_requests_merge() is
  '0463. Internal, trigger. A pending request moved to an account that already asks the same coach for the same time closes as withdrawn, so merging two accounts of one person never fails on it.';

revoke all on function app.lesson_requests_merge() from public, anon, authenticated;

drop trigger if exists lesson_requests_merge on lesson_requests;
create trigger lesson_requests_merge before update of guest_id on lesson_requests
  for each row execute function app.lesson_requests_merge();

drop trigger if exists customer_ban_guard on lesson_requests;
create trigger customer_ban_guard before insert or update of guest_id on lesson_requests
  for each row execute function app.trg_customer_ban_guard('guest_id');

drop trigger if exists zz_branch_guard on public.lesson_requests;
create trigger zz_branch_guard before insert or update or delete on public.lesson_requests
  for each row execute function app.trg_branch_guard('scoped', 'lesson_types', 'lesson_type_id', 'lessons', 'lesson_id');

-- ===========================================================================
-- 3. app.lesson_notify (re-issued from 0283:4132)
-- ===========================================================================
create or replace function app.lesson_notify(
  p_ref       uuid,
  p_title_key text,
  p_dedupe    text default null,
  p_params    jsonb default '{}'
) returns int
language plpgsql security definer set search_path = public as $lesson_notify_0463$
declare
  c_keys constant jsonb := '{
    "lesson.booked": "lesson_update", "lesson.cancelled_by_coach": "lesson_update",
    "lesson.cancelled_by_staff": "lesson_update", "lesson.under_filled": "lesson_update",
    "lesson.rescheduled": "lesson_update", "lesson.court_moved": "lesson_update",
    "lesson.payment_expired": "lesson_update", "lesson.added_by_coach": "lesson_update",
    "lesson.reminder": "lesson_reminder",
    "coach.new_student": "coach_update", "coach.student_cancelled": "coach_update",
    "coach.lesson_cancelled_by_staff": "coach_update", "coach.under_filled": "coach_update",
    "coach.statement_ready": "coach_update", "coach.statement_paid": "coach_update",
    "coach.session_added": "coach_update", "coach.rescheduled_by_staff": "coach_update",
    "coach.court_moved": "coach_update",
    "coach.lesson_request": "coach_update", "lesson.request_accepted": "lesson_update",
    "lesson.request_declined": "lesson_update", "lesson.request_expired": "lesson_update"}';
  v_params  jsonb := coalesce(p_params, '{}'::jsonb);
  v_dedupe  text := nullif(btrim(p_dedupe), '');
  v_actor   uuid := auth.uid();
  v_kind    text;
  v_route   text;
  v_payload jsonb;
  v_to      uuid;
  v_due     timestamptz := now();
  v_due_now boolean := true;
  v_start   timestamptz;
  v_count   int := 0;
begin
  -- 1. A bad call is refused where a test can see it (outside the guard).
  if p_title_key is null or not (c_keys ? p_title_key) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'title_key';
  end if;
  if p_ref is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'p_ref';
  end if;
  if jsonb_typeof(v_params) <> 'object' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'params';
  end if;
  -- Params are closed: lesson_id (a uuid string) and places_taken,
  -- places_total (integers 0..64). No name and no amount can enter.
  if exists (select 1 from jsonb_each(v_params) x
              where not case
                          when x.key = 'lesson_id' then
                            jsonb_typeof(x.value) = 'string'
                            and (x.value #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                          when x.key in ('places_taken', 'places_total') then
                            jsonb_typeof(x.value) = 'number'
                            and case when x.value::text ~ '^[0-9]{1,2}$' then x.value::text::int <= 64
                                     else false end
                          else false
                        end) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'params';
  end if;
  -- 0463: a request that was not accepted has no lesson to name.
  if p_title_key like 'lesson.%' and p_title_key not in ('lesson.request_declined', 'lesson.request_expired')
     and not (v_params ? 'lesson_id') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'params';
  end if;

  -- 2. The kind from the key; the route from the key; the closed payload.
  v_kind := c_keys->>p_title_key;
  v_route := case
               when p_title_key in ('lesson.request_declined', 'lesson.request_expired') then 'lesson_request'
               when p_title_key = 'coach.lesson_request' then 'coach_request'
               when p_title_key like 'lesson.%' then 'lesson'
               when p_title_key in ('coach.statement_ready', 'coach.statement_paid') then 'coach_statements'
               else 'coach_lesson'
             end;
  v_payload := jsonb_build_object('route', v_route, 'id', p_ref::text, 'title_key', p_title_key,
                                  'params', v_params)
            || case when v_dedupe is null then '{}'::jsonb else jsonb_build_object('dedupe', v_dedupe) end;

  -- 3. A push never fails the write that queued it.
  begin
    -- The one recipient, by the route (guest.md §4.5.1 table).
    if p_title_key = 'lesson.added_by_coach' then
      -- Only an unconfirmed link (C-21, R44): a coach or the desk typed a
      -- phone that matched this account, and it has not answered yet.
      select e.guest_id into v_to
        from lesson_enrolments e
       where e.id = p_ref
         and e.booked_by_kind in ('coach', 'staff')
         and e.link_confirmed_at is null;
    elsif v_route = 'lesson' then
      -- Only a student: a guest's own booking or a confirmed link. An
      -- unconfirmed link gets nothing else, reminders included; a walk-in
      -- has no account.
      select e.guest_id into v_to
        from lesson_enrolments e
       where e.id = p_ref
         and (e.booked_by_kind = 'guest' or e.link_confirmed_at is not null);
    elsif v_route = 'lesson_request' then
      select q.guest_id into v_to from lesson_requests q where q.id = p_ref;
    elsif v_route = 'coach_request' then
      select co.profile_id into v_to
        from lesson_requests q
        join coaches co on co.id = q.coach_id
       where q.id = p_ref;
    elsif v_route = 'coach_statements' then
      select co.profile_id into v_to
        from coach_statements s
        join coaches co on co.id = s.coach_id
       where s.id = p_ref;
    else
      select co.profile_id into v_to
        from lessons l
        join coaches co on co.id = l.coach_id
       where l.id = p_ref;
    end if;
    if v_to is null then
      return 0;
    end if;

    -- The schedule follows the key (CD-7, R44).
    if p_title_key = 'lesson.reminder' then
      select l.start_at - interval '3 hours' into v_start
        from lessons l
       where l.id = (v_params->>'lesson_id')::uuid;
      if v_start is null or v_start <= now() then
        return 0;
      end if;
      v_due := v_start;
      v_due_now := false;
    elsif p_title_key = 'lesson.added_by_coach' then
      -- Due a few seconds later and never nudged: a matched and an
      -- unmatched add do the same synchronous work (R44, R79).
      v_due := now() + interval '5 seconds';
      v_due_now := false;
    end if;

    insert into notification_outbox (profile_id, kind, payload, scheduled_for)
    select p.id, v_kind, v_payload, v_due
      from profiles p
     where p.id = v_to
       and p.deleted_at is null
       and p.expo_push_token is not null
       and (p_title_key = 'lesson.reminder' or p.id is distinct from v_actor)
       and (v_dedupe is null
            or not exists (select 1 from notification_outbox o
                            where o.profile_id = p.id
                              and o.payload->>'dedupe' = v_dedupe
                              and o.created_at > now() - interval '15 minutes'));
    get diagnostics v_count = row_count;

    -- 4. Only a row due now wakes send-push.
    if v_due_now and v_count > 0 then
      perform app.push_nudge();
    end if;
  exception when others then
    raise warning 'lesson_notify: %', sqlerrm;
    return 0;
  end;
  return v_count;
end $lesson_notify_0463$;

comment on function app.lesson_notify(uuid, text, text, jsonb) is
  '0463 (route lesson_request for lesson.request_declined and lesson.request_expired, p_ref the request, to its player, no lesson_id; route coach_request for coach.lesson_request, p_ref the request, to its coach; lesson.request_accepted rides route lesson). 0283 (lane Guest, guest.md §4.5.1; R18, R40, R44). Internal: queues at most one notification_outbox row for a lesson-family title key, its kind taken from c_keys (the lesson subset of _shared/guest-push.json title_keys; tests/lesson-push.test.ts compares). p_ref is the route''s id and names the recipient: lesson.added_by_coach -> the enrolment''s account while its link is unconfirmed; every other lesson.* -> the enrolment''s account when it is a student (guest-booked or a confirmed link); coach.statement_* -> the statement''s coach; every other coach.* -> the lesson''s coach. Payload {route (lesson | coach_lesson | coach_statements), id, title_key, params} (+ dedupe); params closed to lesson_id, places_taken, places_total. lesson.reminder is due at the lesson''s start - 3 h (none when that is past); lesson.added_by_coach at now() + 5 s, never nudged; every other key now. Skips deleted and tokenless profiles, the actor (auth.uid(); a reminder never skips), and a recipient who had that dedupe in the last 15 minutes. INVALID_ARGUMENT (hint title_key, p_ref, params) for a bad call; a failing insert returns 0 with a warning. Returns the rows queued.';

revoke all on function app.lesson_notify(uuid, text, text, jsonb) from public, anon, authenticated;

-- ===========================================================================
-- 4. The player
-- ===========================================================================

-- One request as both sides read it. The coach's side adds the player; the
-- player's side the coach.
create or replace function app.lesson_request_json(p_id uuid, p_for_coach boolean) returns jsonb
language sql stable security definer set search_path = public as $lesson_request_json_0463$
  select jsonb_build_object(
           'request_id', q.id,
           'status', q.status,
           'venue_id', q.venue_id,
           'venue_name_en', v.name_en,
           'venue_name_ar', v.name_ar,
           'timezone', coalesce(vs.timezone, v.timezone, 'Asia/Baghdad'),
           'lesson_type_id', q.lesson_type_id,
           'type_name_en', t.name_en,
           'type_name_ar', t.name_ar,
           'start_at', q.start_at,
           'end_at', q.end_at,
           'party_size', q.party_size,
           'price_iqd', q.price_iqd,
           'expires_at', q.expires_at,
           'answered_at', q.answered_at,
           'created_at', q.created_at,
           'lesson_id', q.lesson_id)
         || case when p_for_coach then jsonb_build_object(
                'player_name', case when p.deleted_at is null then p.full_name else '' end,
                'friend_names', to_jsonb(q.friend_names))
              else jsonb_build_object(
                'coach', app.lesson_read_coach_card(q.coach_id),
                'enrolment_id', (select e.id from lesson_enrolments e
                                  where e.lesson_id = q.lesson_id and e.guest_id = q.guest_id
                                  order by e.created_at limit 1)) end
    from lesson_requests q
    join venues v on v.id = q.venue_id
    left join venue_settings vs on vs.venue_id = q.venue_id
    join lesson_types t on t.id = q.lesson_type_id
    join profiles p on p.id = q.guest_id
   where q.id = p_id
$lesson_request_json_0463$;

revoke all on function app.lesson_request_json(uuid, boolean) from public, anon, authenticated;

create or replace function app.lesson_request_create(
  p_coach_id           uuid,
  p_lesson_type_id     uuid,
  p_start_at           timestamptz,
  p_party_size         int,
  p_friend_names       text[],
  p_expected_price_iqd bigint,
  p_idempotency_key    text
) returns jsonb
language plpgsql security definer set search_path = public as $lesson_request_create_0463$
declare
  v_p       profiles%rowtype;
  v_friends text[] := '{}'::text[];
  v_f       text;
  v_t       lesson_types%rowtype;
  v_c       coaches%rowtype;
  v_q       lesson_requests%rowtype;
  v_rules   jsonb;
  v_end     timestamptz;
  v_period  tstzrange;
  v_horizon int;
  v_price   bigint;
  v_n       int;
begin
  v_p := app.lesson_guest(true);

  if p_coach_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_coach_id';
  end if;
  if p_lesson_type_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_lesson_type_id';
  end if;
  if p_start_at is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_start_at';
  end if;
  if p_party_size is null or p_party_size < 1 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_party_size';
  end if;
  if p_expected_price_iqd is null or p_expected_price_iqd < 0 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_expected_price_iqd';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 1 and 200 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_idempotency_key';
  end if;
  foreach v_f in array coalesce(p_friend_names, '{}'::text[]) loop
    v_f := app.safe_line(v_f);
    if v_f is null or char_length(v_f) not between 1 and 40 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
    end if;
    v_friends := v_friends || v_f;
  end loop;
  if cardinality(v_friends) > least(p_party_size - 1, 3) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
  end if;

  -- One booking step at a time per player, then the replay.
  perform app.lock_principal('hold_slot', v_p.id);
  select * into v_q from lesson_requests where idempotency_key = p_idempotency_key;
  if v_q.id is not null then
    if v_q.guest_id <> v_p.id then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001', hint = 'that key belongs to another request';
    end if;
    return app.lesson_request_json(v_q.id, false) || jsonb_build_object('duplicate', true);
  end if;
  perform app.lesson_guest_ladder(v_p.id);

  -- What app.lesson_book_private asks, in its order (0283, steps 5-11).
  select * into v_t from lesson_types where id = p_lesson_type_id;
  if v_t.id is null or v_t.kind <> 'private' then
    raise exception 'LESSON_TYPE_NOT_FOUND' using errcode = 'P0001';
  end if;
  select * into v_c from coaches where id = p_coach_id;
  if v_c.id is null or v_c.status = 'retired' or v_c.public_accepted_at is null then
    raise exception 'COACH_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not (v_t.venue_id = any (app.open_venue_ids()))
     or not exists (select 1 from coach_branches b
                     where b.coach_id = v_c.id and b.venue_id = v_t.venue_id and b.active) then
    raise exception 'COACH_NOT_AT_BRANCH' using errcode = 'P0001';
  end if;
  v_rules := app.coaching_rules(v_t.venue_id);
  if not coalesce((v_rules->>'coaching_enabled')::boolean, false) then
    raise exception 'COACHING_OFF' using errcode = 'P0001';
  end if;
  v_price := app.lesson_assert_coach_bookable(v_c.id, v_t.id, 'guest');
  if v_c.profile_id = v_p.id then
    raise exception 'ALREADY_ENROLLED' using errcode = 'P0001', detail = 'coach';
  end if;
  if p_party_size > v_t.max_places then
    raise exception 'PARTY_TOO_LARGE' using errcode = 'P0001', detail = v_t.max_places::text;
  end if;
  perform app.lesson_guest_payment(v_p, v_t.venue_id, 'desk');
  v_end := p_start_at + make_interval(mins => v_t.duration_min);
  v_period := tstzrange(p_start_at, v_end, '[)');
  perform app.lesson_check_start(v_t.venue_id, p_start_at, v_end, null);
  v_horizon := (v_rules->>'max_booking_horizon_days')::int;
  if coalesce(v_horizon, 0) > 0 and p_start_at > now() + make_interval(days => v_horizon) then
    raise exception 'BEYOND_HORIZON' using errcode = 'P0001', detail = v_horizon::text,
      hint = 'that date is further ahead than the venue takes bookings';
  end if;
  perform app.assert_not_degraded_for(p_start_at, v_t.venue_id);
  if v_price <> p_expected_price_iqd then
    raise exception 'PRICE_CHANGED' using errcode = 'P0001',
      detail = jsonb_build_object('quoted_iqd', p_expected_price_iqd, 'current_iqd', v_price)::text;
  end if;
  perform app.lesson_coach_free(v_c.id, v_t.venue_id, v_period, null, null);
  -- Is there a court now? Read without a lock and held by nobody: the yes
  -- looks again.
  if app.lesson_pick_court(v_t.venue_id, v_period,
                           array(select ct.id from courts ct where ct.venue_id = v_t.venue_id)) is null then
    raise exception 'NO_COURT_FREE' using errcode = 'P0001';
  end if;
  -- The player's own diary: a yes would only be refused (0374).
  if exists (select 1 from lesson_enrolments e
              cross join lateral app.lesson_read_covered(e.id) l
              where e.guest_id = v_p.id and e.status in ('held', 'booked')
                and l.status in ('held', 'scheduled') and l.period && v_period) then
    raise exception 'GUEST_BUSY' using errcode = 'P0001';
  end if;
  -- A coach may ask another coach, not for a time they teach themselves.
  if exists (select 1 from lessons l join coaches c on c.id = l.coach_id
              where c.profile_id = v_p.id
                and l.status in ('held', 'scheduled') and l.period && v_period) then
    raise exception 'GUEST_BUSY' using errcode = 'P0001', detail = 'teaching';
  end if;

  select count(*) into v_n from lesson_requests q
   where q.guest_id = v_p.id and q.status = 'pending' and q.expires_at > now();
  if v_n >= 3 then
    raise exception 'LESSON_REQUEST_LIMIT' using errcode = 'P0001', detail = 'open';
  end if;
  -- Asking and taking back over and over would only ring the coach's phone.
  select count(*) into v_n from lesson_requests q
   where q.guest_id = v_p.id and q.created_at > now() - interval '24 hours';
  if v_n >= 10 then
    raise exception 'LESSON_REQUEST_LIMIT' using errcode = 'P0001', detail = 'day';
  end if;

  perform set_config('app.venue_id', v_t.venue_id::text, true);
  begin
    insert into lesson_requests (venue_id, coach_id, lesson_type_id, guest_id, start_at, end_at, party_size,
                                 friend_names, price_iqd, expires_at, idempotency_key)
    values (v_t.venue_id, v_c.id, v_t.id, v_p.id, p_start_at, v_end, p_party_size, v_friends, v_price,
            least(now() + interval '24 hours', p_start_at), p_idempotency_key)
    returning * into v_q;
  exception
    when exclusion_violation then
      raise exception 'LESSON_REQUEST_OPEN' using errcode = 'P0001';
    when unique_violation then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001', hint = 'that key belongs to another request';
  end;

  perform app.write_audit('coaching.request.create', 'lesson_requests', v_q.id::text, null,
                          jsonb_build_object('request_id', v_q.id, 'coach_id', v_c.id, 'start_at', v_q.start_at));
  perform app.lesson_notify(v_q.id, 'coach.lesson_request', 'q:' || v_q.id::text || ':coach.lesson_request');
  return app.lesson_request_json(v_q.id, false) || jsonb_build_object('duplicate', false);
end $lesson_request_create_0463$;

comment on function app.lesson_request_create(uuid, uuid, timestamptz, int, text[], bigint, text) is
  '0463 (amends C-2). Guest: ask a coach for a private lesson at one of their free times (party 1..4, at most party_size - 1 friend names). Takes no court. lesson_guest(true) (AUTH_REQUIRED, ACCOUNT_REQUIRED, PHONE_REQUIRED, TERMS_REQUIRED); INVALID_ARGUMENT; the replay of p_idempotency_key; the hold ladder; then app.lesson_book_private''s checks: LESSON_TYPE_NOT_FOUND, COACH_NOT_FOUND, COACH_NOT_AT_BRANCH, COACHING_OFF, COACH_INACTIVE, LESSON_TYPE_INACTIVE, LESSON_TYPE_NOT_OFFERED, ALREADY_ENROLLED detail coach, PARTY_TOO_LARGE, ONLINE_PAYMENT_REQUIRED, SLOT_NOT_ON_GRID, SLOT_IN_PAST, CLOSED_DATE, OUTSIDE_HOURS, BEYOND_HORIZON, DEGRADED_LOCKOUT, PRICE_CHANGED, COACH_BUSY, COACH_UNAVAILABLE, NO_COURT_FREE, GUEST_BUSY (detail teaching: the asker is a coach with a lesson of their own then); LESSON_REQUEST_LIMIT detail open (3 waiting) or day (10 in 24 hours); LESSON_REQUEST_OPEN (the same coach and time is already asked). Waits 24 hours, at most until the lesson would start. Pushes coach.lesson_request to the coach with the date and time. Audited coaching.request.create. Returns the request (app.my_lesson_requests'' row) and duplicate.';

revoke all on function app.lesson_request_create(uuid, uuid, timestamptz, int, text[], bigint, text) from public, anon;
grant execute on function app.lesson_request_create(uuid, uuid, timestamptz, int, text[], bigint, text) to authenticated;

create or replace function app.lesson_request_withdraw(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $lesson_request_withdraw_0463$
declare
  v_p profiles%rowtype := app.lesson_guest(false);
  v_q lesson_requests%rowtype;
begin
  select * into v_q from lesson_requests where id = p_id and guest_id = v_p.id for update;
  if v_q.id is null then
    raise exception 'LESSON_REQUEST_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_q.status = 'pending' then
    perform set_config('app.venue_id', v_q.venue_id::text, true);
    update lesson_requests set status = 'withdrawn', answered_at = now() where id = v_q.id;
    perform app.write_audit('coaching.request.withdraw', 'lesson_requests', v_q.id::text, null,
                            jsonb_build_object('request_id', v_q.id));
  end if;
  return app.lesson_request_json(v_q.id, false) || jsonb_build_object('duplicate', v_q.status <> 'pending');
end $lesson_request_withdraw_0463$;

comment on function app.lesson_request_withdraw(uuid) is
  '0463. Guest: take back their own waiting request. LESSON_REQUEST_NOT_FOUND unless it is the caller''s. One already answered is returned as it stands (duplicate: true): an accepted one is a lesson, cancelled from My lessons. The coach is not pushed. Audited coaching.request.withdraw.';

revoke all on function app.lesson_request_withdraw(uuid) from public, anon;
grant execute on function app.lesson_request_withdraw(uuid) to authenticated;

create or replace function app.my_lesson_requests() returns jsonb
language plpgsql stable security definer set search_path = public as $my_lesson_requests_0463$
declare
  v_p profiles%rowtype := app.lesson_guest(false);
begin
  return jsonb_build_object('server_now', now(), 'requests', coalesce((
    select jsonb_agg(app.lesson_request_json(x.id, false) order by x.ord, x.start_at, x.id)
      from (select q.id, q.start_at, case when q.status = 'pending' then 0 else 1 end as ord
              from lesson_requests q
             where q.guest_id = v_p.id
               and (q.status = 'pending'
                    or (q.status <> 'withdrawn' and q.start_at > now()
                        and q.answered_at > now() - interval '7 days'))
             order by 3, q.start_at
             limit 30) x), '[]'::jsonb));
end $my_lesson_requests_0463$;

comment on function app.my_lesson_requests() is
  '0463. Guest: the caller''s lesson requests, waiting ones first, then those answered in the last 7 days for a time still ahead: {server_now, requests: [{request_id, status (pending | accepted | declined | taken | no_court | expired), venue_id, venue_name_*, timezone, lesson_type_id, type_name_*, start_at, end_at, party_size, price_iqd, expires_at, answered_at, created_at, lesson_id, enrolment_id (accepted: My lessons'' row), coach: {id, display_name_*, photo_path}}]}. At most 30.';

revoke all on function app.my_lesson_requests() from public, anon;
grant execute on function app.my_lesson_requests() to authenticated;

-- ===========================================================================
-- 5. The coach
-- ===========================================================================

create or replace function app.coach_requests() returns jsonb
language plpgsql stable security definer set search_path = public as $coach_requests_0463$
declare
  v_c coaches%rowtype := app.coach_self();
begin
  return jsonb_build_object(
    'server_now', now(),
    'pending', coalesce((
      select jsonb_agg(app.lesson_request_json(x.id, true) order by x.start_at, x.id)
        from (select q.id, q.start_at from lesson_requests q
               where q.coach_id = v_c.id and q.status = 'pending' and q.expires_at > now()
               order by q.start_at, q.id limit 100) x), '[]'::jsonb),
    'answered', coalesce((
      select jsonb_agg(app.lesson_request_json(x.id, true) order by x.answered_at desc, x.id)
        from (select q.id, q.answered_at from lesson_requests q
               where q.coach_id = v_c.id and q.status <> 'pending' and q.answered_at > now() - interval '7 days'
               order by q.answered_at desc, q.id limit 30) x), '[]'::jsonb));
end $coach_requests_0463$;

comment on function app.coach_requests() is
  '0463. Coach (app.coach_self first): {server_now, pending (soonest lesson first, at most 100), answered (the last 7 days, latest first, at most 30)}, each {request_id, status, venue_id, venue_name_*, timezone, lesson_type_id, type_name_*, start_at, end_at, party_size, price_iqd, expires_at, answered_at, created_at, lesson_id, player_name, friend_names}. The player''s number is on the lesson once the coach says yes (coach_lesson, R54), not here.';

revoke all on function app.coach_requests() from public, anon;
grant execute on function app.coach_requests() to authenticated;

-- The coach's answer. A no closes the request. A yes books the lesson: the
-- coach, the branch and the time are judged again, the price is the quoted
-- one, and the court is the first free one.
create or replace function app.coach_answer_request(p_id uuid, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = public as $coach_answer_request_0463$
declare
  v_c      coaches%rowtype;
  v_q      lesson_requests%rowtype;
  v_x      record;
  v_period tstzrange;
  v_locked uuid[];
  v_price  bigint;
  v_l      lessons%rowtype;
  v_e      lesson_enrolments%rowtype;
  v_fail   text;
begin
  v_c := app.coach_self();
  if p_yes is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_yes';
  end if;
  select * into v_q from lesson_requests where id = p_id and coach_id = v_c.id;
  if v_q.id is null then
    raise exception 'LESSON_REQUEST_NOT_FOUND' using errcode = 'P0001';
  end if;

  -- The player's booking principal, then the coach: lesson_book_private's order.
  perform app.lock_principal('hold_slot', v_q.guest_id);
  perform app.lock_coach(v_c.id);
  select * into v_q from lesson_requests where id = p_id for update;
  perform set_config('app.venue_id', v_q.venue_id::text, true);
  if v_q.status <> 'pending' then
    -- Tapped twice, or closed meanwhile: what happened, not an error.
    return app.lesson_request_json(v_q.id, true) || jsonb_build_object('duplicate', true);
  end if;
  if v_q.expires_at <= now() then
    update lesson_requests set status = 'expired', answered_at = now() where id = v_q.id;
    perform app.lesson_notify(v_q.id, 'lesson.request_expired', 'q:' || v_q.id::text || ':closed');
    return app.lesson_request_json(v_q.id, true) || jsonb_build_object('duplicate', false);
  end if;

  if not p_yes then
    update lesson_requests set status = 'declined', answered_at = now() where id = v_q.id;
    perform app.write_audit('coaching.request.decline', 'lesson_requests', v_q.id::text, null,
                            jsonb_build_object('request_id', v_q.id));
    perform app.lesson_notify(v_q.id, 'lesson.request_declined', 'q:' || v_q.id::text || ':closed');
    return app.lesson_request_json(v_q.id, true) || jsonb_build_object('duplicate', false);
  end if;

  -- Yes. What the coach can put right (a pause, a lesson at that time, their
  -- hours) is refused with its code and the request stays open.
  if not (v_q.venue_id = any (app.open_venue_ids()))
     or not exists (select 1 from coach_branches b
                     where b.coach_id = v_c.id and b.venue_id = v_q.venue_id and b.active) then
    raise exception 'COACH_NOT_AT_BRANCH' using errcode = 'P0001';
  end if;
  if not coalesce((app.coaching_rules(v_q.venue_id)->>'coaching_enabled')::boolean, false) then
    raise exception 'COACHING_OFF' using errcode = 'P0001';
  end if;
  v_price := app.lesson_assert_coach_bookable(v_c.id, v_q.lesson_type_id, 'coach');
  v_period := tstzrange(v_q.start_at, v_q.end_at, '[)');
  perform app.lesson_check_start(v_q.venue_id, v_q.start_at, v_q.end_at, null);
  perform app.assert_not_degraded_for(v_q.start_at, v_q.venue_id);
  perform app.lesson_coach_free(v_c.id, v_q.venue_id, v_period, null, null);

  v_locked := app.lesson_lock_branch_courts(v_q.venue_id);
  perform app.match_expire_holds(v_q.venue_id, v_period);
  begin
    if not exists (select 1 from profiles p where p.id = v_q.guest_id and p.deleted_at is null) then
      raise exception 'ACCOUNT_REQUIRED' using errcode = 'P0001';
    end if;
    -- C-1: the price the player was shown, whatever it is today.
    v_l := app.lesson_create_internal(v_c.id, v_q.lesson_type_id, v_q.start_at, null, null, v_q.price_iqd, false,
                                      'guest', v_q.guest_id, null, null, v_locked);
    insert into lesson_enrolments (venue_id, lesson_id, guest_id, party_size, friend_names, booked_by_kind,
                                   booked_by_profile_id, price_iqd, payment_mode, status, link_confirmed_at,
                                   idempotency_key)
    values (v_q.venue_id, v_l.id, v_q.guest_id, v_q.party_size, v_q.friend_names, 'guest', v_q.guest_id,
            v_q.price_iqd, 'desk', 'booked', now(), 'request:' || v_q.id::text)
    returning * into v_e;
  exception when raise_exception then
    v_fail := case sqlerrm
                when 'NO_COURT_FREE' then 'no_court'
                -- The player has another lesson then, was banned or left.
                when 'GUEST_BUSY' then 'withdrawn'
                when 'CUSTOMER_BANNED' then 'withdrawn'
                when 'ACCOUNT_REQUIRED' then 'withdrawn' end;
    if v_fail is null then
      raise;
    end if;
  end;
  if v_fail is not null then
    update lesson_requests set status = v_fail, answered_at = now() where id = v_q.id;
    perform app.write_audit('coaching.request.failed', 'lesson_requests', v_q.id::text, null,
                            jsonb_build_object('request_id', v_q.id, 'outcome', v_fail));
    if v_fail = 'no_court' then
      perform app.lesson_notify(v_q.id, 'lesson.request_declined', 'q:' || v_q.id::text || ':closed');
    end if;
    return app.lesson_request_json(v_q.id, true) || jsonb_build_object('duplicate', false);
  end if;

  update lesson_requests set status = 'accepted', answered_at = now(), lesson_id = v_l.id where id = v_q.id;
  -- The coach did it, so the coach is not pushed; the player's push is below.
  perform app.lesson_event(v_q.venue_id, v_l.id, null, v_e.id, 'booked', 'coach', v_c.profile_id, null, null,
                           jsonb_build_object('court_id', (select r.court_id from reservations r
                                                            where r.lesson_id = v_l.id
                                                              and r.status in ('pending', 'confirmed')
                                                            limit 1),
                                              'party_size', v_q.party_size, 'lesson_id', v_l.id));
  perform app.write_audit('coaching.request.accept', 'lesson_requests', v_q.id::text, null,
                          jsonb_build_object('request_id', v_q.id, 'lesson_id', v_l.id, 'enrolment_id', v_e.id));
  perform app.lesson_notify(v_e.id, 'lesson.request_accepted', 'q:' || v_q.id::text || ':closed',
                            jsonb_build_object('lesson_id', v_l.id::text));

  -- Everyone else who asked for this time hears now, not in two minutes; and
  -- what this player asked of other coaches for the same time goes.
  for v_x in
    select q.id, q.coach_id from lesson_requests q
     where q.status = 'pending' and q.id <> v_q.id
       and q.start_at < v_q.end_at and q.end_at > v_q.start_at
       and (q.coach_id = v_c.id or q.guest_id = v_q.guest_id)
     order by q.id
     for update skip locked
  loop
    update lesson_requests
       set status = case when v_x.coach_id = v_c.id then 'taken' else 'withdrawn' end, answered_at = now()
     where id = v_x.id;
    if v_x.coach_id = v_c.id then
      perform app.lesson_notify(v_x.id, 'lesson.request_declined', 'q:' || v_x.id::text || ':closed');
    end if;
  end loop;

  return app.lesson_request_json(v_q.id, true)
         || jsonb_build_object('duplicate', false,
                               'court_name_en', (select ct.name_en from reservations r join courts ct on ct.id = r.court_id
                                                  where r.lesson_id = v_l.id and r.status = 'confirmed' limit 1),
                               'court_name_ar', (select ct.name_ar from reservations r join courts ct on ct.id = r.court_id
                                                  where r.lesson_id = v_l.id and r.status = 'confirmed' limit 1));
end $coach_answer_request_0463$;

comment on function app.coach_answer_request(uuid, boolean) is
  '0463 (amends C-2). Coach (app.coach_self first): answer a waiting request. LESSON_REQUEST_NOT_FOUND unless it is the caller''s. Under the player''s booking principal and the coach lock: one already answered is returned as it stands (duplicate: true); one past expires_at closes as expired. No: declined, the player is pushed. Yes: the coach, branch, hours and time are judged again (COACH_NOT_AT_BRANCH, COACHING_OFF, COACH_INACTIVE, LESSON_TYPE_INACTIVE, LESSON_TYPE_NOT_OFFERED, SLOT_IN_PAST, CLOSED_DATE, OUTSIDE_HOURS, DEGRADED_LOCKOUT, COACH_BUSY, COACH_UNAVAILABLE leave it waiting), then app.lesson_create_internal takes the first free court at the quoted price, and the place is the player''s own booking (C-9 cancel rules, desk payment). status then says what happened: accepted (with court_name_*), no_court (the player is pushed the no), withdrawn (the player can no longer take it). Accepting closes every other waiting request for the coach over that time as taken, pushed, and the player''s own to other coaches as withdrawn. Audited coaching.request.accept | decline | failed. Returns app.coach_requests'' row and duplicate.';

revoke all on function app.coach_answer_request(uuid, boolean) from public, anon;
grant execute on function app.coach_answer_request(uuid, boolean) to authenticated;

-- ===========================================================================
-- 6. Requests nobody can answer any more
-- ===========================================================================

-- Every run of lesson_sweep, at most 200: past expires_at (expired), or the
-- coach has a live lesson then, or is retired or off the branch (taken).
-- SKIP LOCKED and no coach lock: a request being answered right now is that
-- answer's, and the status is judged again in the update.
create or replace function app.lesson_request_sweep() returns int
language plpgsql security definer set search_path = public as $lesson_request_sweep_0463$
declare
  v_r record;
  v_n int := 0;
begin
  for v_r in
    select q.id, q.venue_id, case when q.expires_at <= now() then 'expired' else 'taken' end as outcome
      from lesson_requests q
      join coaches c on c.id = q.coach_id
     where q.status = 'pending'
       and (q.expires_at <= now()
            or c.status = 'retired'
            or not exists (select 1 from coach_branches b
                            where b.coach_id = q.coach_id and b.venue_id = q.venue_id and b.active)
            or exists (select 1 from lessons l
                        where l.coach_id = q.coach_id and l.status in ('held', 'scheduled')
                          and l.period && tstzrange(q.start_at, q.end_at, '[)')))
     order by q.expires_at, q.id
     limit 200
     for update of q skip locked
  loop
    perform set_config('app.venue_id', v_r.venue_id::text, true);
    update lesson_requests set status = v_r.outcome, answered_at = now()
     where id = v_r.id and status = 'pending';
    if found then
      v_n := v_n + 1;
      perform app.lesson_notify(v_r.id,
                                case when v_r.outcome = 'expired' then 'lesson.request_expired'
                                     else 'lesson.request_declined' end,
                                'q:' || v_r.id::text || ':closed');
    end if;
  end loop;
  return v_n;
end $lesson_request_sweep_0463$;

comment on function app.lesson_request_sweep() is
  '0463. Internal, every run of lesson_sweep: closes at most 200 waiting requests nobody can say yes to, expired (past expires_at) or taken (the coach has a held or scheduled lesson over that time, is retired, or left the branch), and pushes the player lesson.request_expired or lesson.request_declined. Never waits for a row. Returns the requests closed.';

revoke all on function app.lesson_request_sweep() from public, anon, authenticated;

-- Re-issued from 0402:420; the request sweep is new.
create or replace function app.lesson_sweep()
returns jsonb
language plpgsql security definer set search_path = public as $lesson_sweep_0463$
declare
  v_c       jsonb := jsonb_build_object(
                       'held_expired', 0, 'held_waiting', 0, 'deleted_cancelled', 0, 'links_dropped', 0,
                       'retired_cancelled', 0, 'under_filled', 0, 'courses_under_filled', 0,
                       'judged_late', 0, 'cutoffs_confirmed', 0, 'deferred', 0, 'courses_running', 0,
                       'completed', 0, 'courses_completed', 0,
                       'holds_released', 0);   -- 0295 (DB-39)
  v_works   text[];
  v_ids     uuid[];
  v_coaches uuid[];
  v_venues  uuid[];
  v_n       int;
  v_i       int;
  v_cur     uuid;
  v_first   boolean := true;
  v_held    boolean := false;
  v_skipped int := 0;
  v_errors  int := 0;
  v_purged  int := 0;
  v_key     text;
  v_res     jsonb;
  v_e       lesson_enrolments%rowtype;
  v_l       lessons%rowtype;
  v_co      courses%rowtype;
  v_start   timestamptz;
  v_booked  int;
  v_taken   int;
  v_ref     uuid;
  v_s       record;     -- 0295 (DB-41)
  v_refunds int := 0;   -- 0295 (DB-40)
  v_requests int := 0;  -- 0463
begin
  -- Phase 1: the due items (no locks), at most 200, by coach, then step.
  select coalesce(array_agg(w.work     order by w.rn), '{}'::text[]),
         coalesce(array_agg(w.id       order by w.rn), '{}'::uuid[]),
         coalesce(array_agg(w.coach_id order by w.rn), '{}'::uuid[]),
         coalesce(array_agg(w.venue_id order by w.rn), '{}'::uuid[])
    into v_works, v_ids, v_coaches, v_venues
    from (
      select u.*, row_number() over (order by u.coach_id, u.ord, u.due, u.id) as rn
        from (
          -- 1. held enrolments past their hold, no payment that can still land
          select 'held_expire'::text as work, e.id, coalesce(l.coach_id, c.coach_id) as coach_id,
                 e.venue_id, 1 as ord, e.hold_expires_at as due
            from lesson_enrolments e
            left join lessons l on l.id = e.lesson_id
            left join courses c on c.id = e.course_id
           where e.status = 'held'
             and e.hold_expires_at <= now()
             and not exists (select 1 from booking_payments bp
                              where bp.lesson_enrolment_id = e.id and bp.purpose = 'lesson'
                                and (bp.status = 'succeeded'
                                     or (bp.status in ('created', 'pending')
                                         and bp.deadline_at > now() - interval '10 minutes')))
          union all
          -- 2. live enrolments of a deleted account, not yet started
          select 'deleted', e.id, coalesce(l.coach_id, c.coach_id), e.venue_id, 2, e.created_at
            from lesson_enrolments e
            join profiles p on p.id = e.guest_id and p.deleted_at is not null
            left join lessons l on l.id = e.lesson_id
            left join courses c on c.id = e.course_id
           where e.status in ('held', 'booked')
             and coalesce(l.start_at,
                          (select s.start_at from lessons s
                            where s.course_id = e.course_id
                              and s.session_no = e.first_session_no + e.sessions_covered - 1)) > now()
          union all
          -- 3. a retired coach's lessons not yet started (never a course session alone, C-19)
          select 'retired_lesson', l.id, l.coach_id, l.venue_id, 3, l.start_at
            from lessons l
            join coaches co on co.id = l.coach_id and co.status = 'retired'
           where l.status in ('held', 'scheduled') and l.kind <> 'course' and l.start_at > now()
          union all
          -- 3. ... and courses with a session left to start
          select 'retired_course', c.id, c.coach_id, c.venue_id, 3, c.signup_closes_at
            from courses c
            join coaches co on co.id = c.coach_id and co.status = 'retired'
           where c.status in ('open', 'running')
             and exists (select 1 from lessons s
                          where s.course_id = c.id and s.status in ('held', 'scheduled') and s.start_at > now())
          union all
          -- 4. group sessions whose cut-off is due (lessons_cutoff_due)
          select 'cutoff_lesson', l.id, l.coach_id, l.venue_id, 4, l.cutoff_at
            from lessons l
           where l.kind = 'group' and l.status = 'scheduled'
             and l.cutoff_checked_at is null and l.cutoff_at <= now()
          union all
          -- 5. open courses whose cut-off is due (courses_cutoff_due)
          select 'cutoff_course', c.id, c.coach_id, c.venue_id, 5, c.cutoff_at
            from courses c
           where c.status = 'open' and c.cutoff_checked_at is null and c.cutoff_at <= now()
          union all
          -- 6. open courses whose session 1 has started
          select 'course_running', c.id, c.coach_id, c.venue_id, 6, s.start_at
            from courses c
            join lessons s on s.course_id = c.id and s.session_no = 1
           where c.status = 'open' and s.start_at <= now()
          union all
          -- 7. scheduled lessons 15 minutes past their end (lessons_end_due)
          select 'complete_lesson', l.id, l.coach_id, l.venue_id, 7, l.end_at
            from lessons l
           where l.status = 'scheduled' and l.end_at + interval '15 minutes' <= now()
          union all
          -- 8. running courses with nothing left to give (their last sessions
          --    may be completed by step 7 of this same run)
          select 'complete_course', c.id, c.coach_id, c.venue_id, 8, c.signup_closes_at
            from courses c
           where c.status = 'running'
             and not exists (select 1 from lessons s
                              where s.course_id = c.id and s.status in ('held', 'scheduled')
                                and s.end_at + interval '15 minutes' > now())
          union all
          -- 9. 0295 (DB-39): pending court holds of lessons no longer held
          --    (one item per lesson)
          select 'hold_release', l.id, l.coach_id, l.venue_id, 9, min(r.created_at)
            from reservations r
            join lessons l on l.id = r.lesson_id
           where r.kind = 'hold' and r.status = 'pending' and l.status <> 'held'
           group by l.id, l.coach_id, l.venue_id
        ) u
       order by rn
       limit 200
    ) w;

  -- Phase 2: coach by coach.
  v_n := coalesce(array_length(v_ids, 1), 0);
  for v_i in 1 .. v_n loop
    if v_coaches[v_i] is distinct from v_cur then
      v_cur := v_coaches[v_i];
      if v_first then
        -- The first coach is waited for (D-3) ...
        perform app.lock_coach(v_cur);
        v_first := false;
        v_held := true;
      else
        -- ... every later one only tried: a blocking second coach could close
        -- a cycle with a booking that holds it (db.md §2.4, situation 39).
        v_held := app.try_lock_coach(v_cur);
      end if;
    end if;
    if not v_held then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    perform set_config('app.venue_id', v_venues[v_i]::text, true);
    begin
      v_key := null;

      if v_works[v_i] = 'held_expire' then
        -- Money decides (one definition with deposit_apply's EXPIRED branch):
        -- false while a payment can still land, true once it expired the
        -- enrolment (and a private lesson, and its hold row) and recorded the
        -- lapsed_hold strike of a guest-booked enrolment (R30).
        v_key := case when app.lesson_hold_expire(v_ids[v_i]) then 'held_expired' else 'held_waiting' end;

      elsif v_works[v_i] = 'deleted' then
        select * into v_e from lesson_enrolments where id = v_ids[v_i];
        v_start := coalesce((select l.start_at from lessons l where l.id = v_e.lesson_id),
                            (select s.start_at from lessons s
                              where s.course_id = v_e.course_id
                                and s.session_no = v_e.first_session_no + v_e.sessions_covered - 1));
        if v_e.status in ('held', 'booked')
           and exists (select 1 from profiles p where p.id = v_e.guest_id and p.deleted_at is not null) then
          if v_e.booked_by_kind <> 'guest' and v_e.link_confirmed_at is null then
            -- C-21, R44: a typed phone that matched this account was never
            -- confirmed, so nobody knows it is that person. The link goes as
            -- "Not me" takes it away (silently, no event); the coach's or the
            -- desk's student stays booked under the typed name and phone.
            -- (0289 does this at deletion; this catches an add that matched
            -- while the deletion was committing.)
            update lesson_enrolments
               set guest_id = null, updated_at = now()
             where id = v_e.id and guest_id = v_e.guest_id and link_confirmed_at is null;
            v_key := 'links_dropped';
          elsif v_start > now() then
            v_res := app.enrolment_cancel_internal(v_e.id, 'account_deleted', 'system', null, null);
            if coalesce(v_res ->> 'changed', 'true') <> 'false' then
              v_key := 'deleted_cancelled';
            end if;
          end if;
        end if;

      elsif v_works[v_i] = 'retired_lesson' then
        select * into v_l from lessons where id = v_ids[v_i];
        if v_l.status in ('held', 'scheduled') and v_l.kind <> 'course' and v_l.start_at > now()
           and exists (select 1 from coaches co where co.id = v_l.coach_id and co.status = 'retired') then
          v_res := app.lesson_cancel_internal(v_l.id, 'coach_retired', 'system', null, null);
          if coalesce(v_res ->> 'changed', 'true') <> 'false' then
            v_key := 'retired_cancelled';
          end if;
        end if;

      elsif v_works[v_i] = 'retired_course' then
        select * into v_co from courses where id = v_ids[v_i];
        if v_co.status in ('open', 'running')
           and exists (select 1 from coaches co where co.id = v_co.coach_id and co.status = 'retired')
           and exists (select 1 from lessons s
                        where s.course_id = v_co.id and s.status in ('held', 'scheduled') and s.start_at > now()) then
          v_res := app.course_cancel_internal(v_co.id, 'coach_retired', 'system', null, null);
          if coalesce(v_res ->> 'changed', 'true') <> 'false' then
            v_key := 'retired_cancelled';
          end if;
        end if;

      elsif v_works[v_i] = 'cutoff_lesson' then
        select * into v_l from lessons where id = v_ids[v_i];
        if v_l.kind = 'group' and v_l.status = 'scheduled'
           and v_l.cutoff_checked_at is null and v_l.cutoff_at <= now() then
          -- R38: the cut-off counts booked places; held places only decide
          -- whether to wait.
          select coalesce(sum(e.party_size) filter (where e.status = 'booked'), 0)::int
            into v_booked
            from lesson_enrolments e
           where e.lesson_id = v_l.id;
          v_taken := app.lesson_places_taken(v_l.id);

          if now() >= v_l.start_at
             and not exists (select 1 from lesson_enrolments e
                              where e.lesson_id = v_l.id and e.status in ('booked', 'held')) then
            -- 0295 (DB-41, D4): judged late with no place booked or held (a
            -- zero cut-off is always judged late): nobody to disrupt and no
            -- money to move, so it is cancelled under_filled and its court
            -- freed.
            v_res := app.lesson_cancel_internal(v_l.id, 'under_filled', 'system', null, null);
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where id = v_l.id and cutoff_checked_at is null;
            v_key := 'under_filled';
          elsif now() >= v_l.start_at then
            -- R26: judged late (a skipped coach, a stalled cron). Stamp, say
            -- so, cancel nothing.
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where id = v_l.id and cutoff_checked_at is null;
            if v_booked < v_l.min_places then
              perform app.lesson_event(v_l.venue_id, v_l.id, null, null, 'under_filled', 'system', null, null, null,
                                       jsonb_build_object('places_taken', v_booked, 'min_places', v_l.min_places,
                                                          'late', true, 'lesson_id', v_l.id));
              v_key := 'judged_late';
            else
              v_key := 'cutoffs_confirmed';
            end if;
          elsif v_booked >= v_l.min_places then
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where id = v_l.id and cutoff_checked_at is null;
            v_key := 'cutoffs_confirmed';
          elsif v_taken >= v_l.min_places and now() < v_l.start_at - interval '10 minutes' then
            -- R38: a guest mid-payment could still make the minimum; back
            -- next minute.
            v_key := 'deferred';
          else
            -- C-14: cancelled under_filled (the internal writes the
            -- under_filled event, frees the court, refunds online money).
            v_res := app.lesson_cancel_internal(v_l.id, 'under_filled', 'system', null, null);
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where id = v_l.id and cutoff_checked_at is null;
            v_key := 'under_filled';
          end if;
        end if;

      elsif v_works[v_i] = 'cutoff_course' then
        select * into v_co from courses where id = v_ids[v_i];
        if v_co.status = 'open' and v_co.cutoff_checked_at is null and v_co.cutoff_at <= now() then
          select s.start_at into v_start from lessons s where s.course_id = v_co.id and s.session_no = 1;
          select coalesce(sum(e.party_size) filter (where e.status = 'booked'), 0)::int
            into v_booked
            from lesson_enrolments e
           where e.course_id = v_co.id;
          v_taken := app.course_places_taken(v_co.id);

          if (v_start is null or now() >= v_start)
             and not exists (select 1 from lesson_enrolments e
                              where e.course_id = v_co.id and e.status in ('booked', 'held')) then
            -- 0295 (DB-41, D4): judged late with no place booked or held: the
            -- course is cancelled under_filled (its sessions not started
            -- through course_cancel_internal), then every session still on
            -- (the one under way: nobody is in it), so all its courts are
            -- freed. The whole course goes, never one session alone (C-19).
            v_res := app.course_cancel_internal(v_co.id, 'under_filled', 'system', null, null);
            for v_s in
              select s.id from lessons s
               where s.course_id = v_co.id and s.status in ('held', 'scheduled')
               order by s.session_no
            loop
              perform app.lesson_cancel_internal(v_s.id, 'under_filled', 'system', null, null);
            end loop;
            update courses set cutoff_checked_at = now(), updated_at = now()
             where id = v_co.id and cutoff_checked_at is null;
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where course_id = v_co.id and cutoff_checked_at is null;
            v_key := 'courses_under_filled';
          elsif v_start is null or now() >= v_start then
            -- R26: session 1 has started; stamp the course and its sessions.
            update courses set cutoff_checked_at = now(), updated_at = now()
             where id = v_co.id and cutoff_checked_at is null;
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where course_id = v_co.id and cutoff_checked_at is null;
            if v_booked < v_co.min_places then
              -- A course-wide event names the course's next session not yet
              -- started, else its last (db.md §5.2).
              v_ref := coalesce((select s.id from lessons s
                                  where s.course_id = v_co.id and s.start_at > now()
                                  order by s.start_at, s.session_no limit 1),
                                (select s.id from lessons s
                                  where s.course_id = v_co.id
                                  order by s.session_no desc limit 1));
              perform app.lesson_event(v_co.venue_id, null, v_co.id, null, 'under_filled', 'system', null, null, null,
                                       jsonb_build_object('places_taken', v_booked, 'min_places', v_co.min_places,
                                                          'late', true, 'lesson_id', v_ref));
              v_key := 'judged_late';
            else
              v_key := 'cutoffs_confirmed';
            end if;
          elsif v_booked >= v_co.min_places then
            update courses set cutoff_checked_at = now(), updated_at = now()
             where id = v_co.id and cutoff_checked_at is null;
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where course_id = v_co.id and cutoff_checked_at is null;
            v_key := 'cutoffs_confirmed';
          elsif v_taken >= v_co.min_places and now() < v_start - interval '10 minutes' then
            v_key := 'deferred';
          else
            v_res := app.course_cancel_internal(v_co.id, 'under_filled', 'system', null, null);
            update courses set cutoff_checked_at = now(), updated_at = now()
             where id = v_co.id and cutoff_checked_at is null;
            update lessons set cutoff_checked_at = now(), updated_at = now()
             where course_id = v_co.id and cutoff_checked_at is null;
            v_key := 'courses_under_filled';
          end if;
        end if;

      elsif v_works[v_i] = 'course_running' then
        -- No event: open -> running is not a guest-facing move (db.md §5.2).
        update courses set status = 'running', updated_at = now()
         where id = v_ids[v_i] and status = 'open'
           and exists (select 1 from lessons s
                        where s.course_id = v_ids[v_i] and s.session_no = 1 and s.start_at <= now());
        if found then
          v_key := 'courses_running';
        end if;

      elsif v_works[v_i] = 'complete_lesson' then
        select * into v_l from lessons where id = v_ids[v_i];
        if v_l.status = 'scheduled' and v_l.end_at + interval '15 minutes' <= now() then
          -- The court row first (status only, never a court lock; §3.4: the
          -- mark_reservation convention), then the lesson.
          perform app.lesson_court_release(v_l.id, 'completed');
          update lessons
             set status = 'completed', completed_at = now(), updated_at = now()
           where id = v_l.id and status = 'scheduled';
          perform app.lesson_event(v_l.venue_id, v_l.id, v_l.course_id, null, 'completed', 'system');
          v_key := 'completed';
        end if;

      elsif v_works[v_i] = 'complete_course' then
        select * into v_co from courses where id = v_ids[v_i];
        if v_co.status = 'running' then
          update courses set status = 'completed', updated_at = now()
           where id = v_co.id and status = 'running'
             and not exists (select 1 from lessons s
                              where s.course_id = v_co.id and s.status in ('held', 'scheduled'));
          if found then
            v_ref := (select s.id from lessons s where s.course_id = v_co.id order by s.session_no desc limit 1);
            perform app.lesson_event(v_co.venue_id, null, v_co.id, null, 'completed', 'system', null, null, null,
                                     jsonb_build_object('lesson_id', v_ref));
            v_key := 'courses_completed';
          end if;
        end if;

      elsif v_works[v_i] = 'hold_release' then
        -- 0295 (DB-39): under this lesson's coach lock, a pending hold naming
        -- a lesson that is no longer held is stale (a held lesson's release
        -- skipped it: SKIP LOCKED, R25). lesson_court_release expires it the
        -- same never-waiting way; a row still locked is tried next minute.
        if exists (select 1 from lessons l where l.id = v_ids[v_i] and l.status <> 'held')
           and exists (select 1 from reservations r
                        where r.lesson_id = v_ids[v_i] and r.kind = 'hold' and r.status = 'pending') then
          perform app.lesson_court_release(v_ids[v_i], 'expired');
          if not exists (select 1 from reservations r
                          where r.lesson_id = v_ids[v_i] and r.kind = 'hold' and r.status = 'pending') then
            v_key := 'holds_released';
          end if;
        end if;
      end if;

      -- The count moves last: an item that raised above is never counted.
      if v_key is not null then
        v_c := jsonb_set(v_c, array[v_key], to_jsonb(coalesce((v_c ->> v_key)::int, 0) + 1));
      end if;
    exception when others then
      v_errors := v_errors + 1;
      raise warning 'lesson_sweep: % % left for the next run: % (%)', v_works[v_i], v_ids[v_i], sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'lesson_sweep_failed',
        format('lesson_sweep: %s %s left for the next run: %s (%s)', v_works[v_i], v_ids[v_i], sqlerrm, sqlstate),
        jsonb_build_object('step', v_works[v_i], 'item_id', v_ids[v_i], 'coach_id', v_coaches[v_i],
                           'venue_id', v_venues[v_i], 'sqlstate', sqlstate));
    end;
  end loop;

  -- Phase 3, every run (0295, DB-40): the R28 refund net, so a refund a
  -- cancel never started goes out within a minute even when no other
  -- payment is open (the reconciler is only nudged then). Its own block: an
  -- error is counted and the next run tries again.
  begin
    v_refunds := app.lesson_refund_net();
  exception when others then
    v_errors := v_errors + 1;
    raise warning 'lesson_sweep: refund net left for the next run: % (%)', sqlerrm, sqlstate;
    perform app.monitor('cron', 'error', 'lesson_sweep_failed',
      format('lesson_sweep: refund net left for the next run: %s (%s)', sqlerrm, sqlstate),
      jsonb_build_object('step', 'refund_net', 'sqlstate', sqlstate));
  end;

  -- Phase 3, every run (0463): requests nobody can answer any more. Its own
  -- block, like the refund net.
  begin
    v_requests := app.lesson_request_sweep();
  exception when others then
    v_errors := v_errors + 1;
    raise warning 'lesson_sweep: lesson requests left for the next run: % (%)', sqlerrm, sqlstate;
    perform app.monitor('cron', 'error', 'lesson_sweep_failed',
      format('lesson_sweep: lesson requests left for the next run: %s (%s)', sqlerrm, sqlstate),
      jsonb_build_object('step', 'requests', 'sqlstate', sqlstate));
  end;

  -- Phase 3, once an hour: the CD-8 purge (app.lesson_typed_purge, above).
  if extract(minute from now()) = 0 then
    begin
      v_purged := app.lesson_typed_purge(500);
    exception when others then
      v_errors := v_errors + 1;
      raise warning 'lesson_sweep: CD-8 purge left for the next run: % (%)', sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'lesson_sweep_failed',
        format('lesson_sweep: CD-8 purge left for the next run: %s (%s)', sqlerrm, sqlstate),
        jsonb_build_object('step', 'typed_purge', 'sqlstate', sqlstate));
    end;
  end if;

  return v_c || jsonb_build_object('refunds_started', v_refunds, 'requests_closed', v_requests, 'purged', v_purged, 'skipped', v_skipped,
                                   'errors', v_errors);
end $lesson_sweep_0463$;

comment on function app.lesson_sweep() is
  '0463 (every run: app.lesson_request_sweep, counted requests_closed). 0286, 0295 (db.md §4.9.3). Internal, service role (cron tp_lesson_sweep, every minute). Phase 1 finds at most 200 due items without a lock, by coach then step; phase 2 blocks on the first coach (lock_coach) and try-locks every later one (busy -> its items skipped), each item in its own exception block, re-read under the lock: 1 a held enrolment past its hold with no payment that can still land -> Money''s lesson_hold_expire (R25, R30); 2 a live enrolment of a deleted account not yet started -> enrolment_cancel_internal account_deleted (R28), or a pending typed-phone link dropped silently (C-21); 3 a retired coach''s lessons not started and courses with a session left -> coach_retired; 4, 5 the cut-off of a group session or a course, judged on booked places only before the session''s (session 1''s) start (R26: judged later it stamps and writes under_filled {late: true}, cancelling nothing, unless no place is booked or held: then it is cancelled under_filled, a course with every session still on, 0295 DB-41, D4), deferred while held places could reach the minimum until start - 10 minutes (R38), else under_filled (C-14); 6 open -> running at session 1''s start; 7 a scheduled lesson 15 minutes past its end -> completed with its court row; 8 a running course with no live session -> completed; 9 a pending court hold of a lesson no longer held -> expired through lesson_court_release (0295, DB-39). Every run, in its own block, the R28 refund net app.lesson_refund_net (0295, DB-40). Once an hour, the CD-8 purge: enrolments 365 days past their last session lose the typed phone and friend names, and a typed name becomes ''Walk-in'' (R44: a marker, never NULL), at most 500 a run. No court lock and no waiting FOR UPDATE on reservations (R6, R33, R64). Returns {held_expired, held_waiting, deleted_cancelled, links_dropped, retired_cancelled, under_filled, courses_under_filled, judged_late, cutoffs_confirmed, deferred, courses_running, completed, courses_completed, holds_released, refunds_started, purged, skipped, errors}.';

revoke all on function app.lesson_sweep() from public, anon, authenticated;
grant execute on function app.lesson_sweep() to service_role;

-- Re-issued from 0283:1141; LESSON_REQUEST_REQUIRED is new.
create or replace function app.lesson_book_private(
  p_coach_id           uuid,
  p_lesson_type_id     uuid,
  p_start_at           timestamptz,
  p_party_size         int,
  p_friend_names       text[],
  p_payment_mode       text,
  p_expected_price_iqd bigint,
  p_idempotency_key    text
) returns jsonb
language plpgsql security definer set search_path = public as $lesson_book_private_0463$
declare
  v_p       profiles%rowtype;
  v_friends text[] := '{}'::text[];
  v_f       text;
  v_answer  jsonb;
  v_t       lesson_types%rowtype;
  v_c       coaches%rowtype;
  v_venue   uuid;
  v_rules   jsonb;
  v_end     timestamptz;
  v_period  tstzrange;
  v_bk      text;
  v_horizon int;
  v_price   bigint;
  v_online  boolean;
  v_locked  uuid[];
  v_l       lessons%rowtype;
  v_e       lesson_enrolments%rowtype;
  v_pass    int;
begin
  -- 1.
  v_p := app.lesson_guest(true);

  -- 2.
  if p_coach_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_coach_id';
  end if;
  if p_lesson_type_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_lesson_type_id';
  end if;
  if p_start_at is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_start_at';
  end if;
  if p_party_size is null or p_party_size < 1 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_party_size';
  end if;
  if p_payment_mode is null or p_payment_mode not in ('desk', 'online') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_payment_mode';
  end if;
  if p_expected_price_iqd is null or p_expected_price_iqd < 0 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_expected_price_iqd';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 1 and 200 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_idempotency_key';
  end if;
  foreach v_f in array coalesce(p_friend_names, '{}'::text[]) loop
    v_f := app.safe_line(v_f);
    if v_f is null or char_length(v_f) not between 1 and 40 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
    end if;
    v_friends := v_friends || v_f;
  end loop;
  if cardinality(v_friends) > least(p_party_size - 1, 3) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
  end if;
  v_online := p_payment_mode = 'online';

  -- 3. One booking at a time per guest (R30, R69); then the replay.
  perform app.lock_principal('hold_slot', v_p.id);
  v_answer := app.lesson_guest_replay(p_idempotency_key, v_p.id, null, null);
  if v_answer is not null then
    return v_answer;
  end if;

  -- 4.
  perform app.lesson_guest_ladder(v_p.id);

  -- 5-11 once unlocked, then again under the coach lock.
  for v_pass in 1 .. 2 loop
    if v_pass = 2 then
      perform app.lock_coach(p_coach_id);
      v_answer := app.lesson_guest_replay(p_idempotency_key, v_p.id, null, null);
      if v_answer is not null then
        return v_answer;
      end if;
    end if;

    -- 5.
    select * into v_t from lesson_types where id = p_lesson_type_id;
    if v_t.id is null or v_t.kind <> 'private' then
      raise exception 'LESSON_TYPE_NOT_FOUND' using errcode = 'P0001';
    end if;
    select * into v_c from coaches where id = p_coach_id;
    -- R61: a coach who has not accepted going public is invisible to guests.
    if v_c.id is null or v_c.status = 'retired' or v_c.public_accepted_at is null then
      raise exception 'COACH_NOT_FOUND' using errcode = 'P0001';
    end if;
    v_venue := v_t.venue_id;
    if not (v_venue = any (app.open_venue_ids()))
       or not exists (select 1 from coach_branches b
                       where b.coach_id = v_c.id and b.venue_id = v_venue and b.active) then
      raise exception 'COACH_NOT_AT_BRANCH' using errcode = 'P0001';
    end if;
    v_rules := app.coaching_rules(v_venue);
    if not coalesce((v_rules->>'coaching_enabled')::boolean, false) then
      raise exception 'COACHING_OFF' using errcode = 'P0001';
    end if;
    -- 0463: a branch that has moved to requests asks the coach first
    -- (app.lesson_request_create).
    if coalesce((v_rules->>'lesson_requests_only')::boolean, false) then
      raise exception 'LESSON_REQUEST_REQUIRED' using errcode = 'P0001';
    end if;
    if v_c.status = 'paused' then
      raise exception 'COACH_INACTIVE' using errcode = 'P0001';
    end if;
    if not v_t.is_active then
      raise exception 'LESSON_TYPE_INACTIVE' using errcode = 'P0001';
    end if;
    if not exists (select 1 from coach_lesson_types ct
                    where ct.coach_id = v_c.id and ct.lesson_type_id = v_t.id) then
      raise exception 'LESSON_TYPE_NOT_OFFERED' using errcode = 'P0001';
    end if;
    -- C-24, R56: no self-enrolment.
    if v_c.profile_id = v_p.id then
      raise exception 'ALREADY_ENROLLED' using errcode = 'P0001', detail = 'coach';
    end if;

    -- 6.
    if p_party_size > v_t.max_places then
      raise exception 'PARTY_TOO_LARGE' using errcode = 'P0001', detail = v_t.max_places::text;
    end if;

    -- 7.
    perform app.lesson_guest_payment(v_p, v_venue, p_payment_mode);

    -- 8.
    v_end := p_start_at + make_interval(mins => v_t.duration_min);
    v_period := tstzrange(p_start_at, v_end, '[)');
    if not app.lesson_on_grid(p_start_at, v_venue) then
      raise exception 'SLOT_NOT_ON_GRID' using errcode = 'P0001';
    end if;
    v_horizon := (v_rules->>'max_booking_horizon_days')::int;
    if coalesce(v_horizon, 0) > 0 and p_start_at > now() + make_interval(days => v_horizon) then
      raise exception 'BEYOND_HORIZON' using errcode = 'P0001', detail = v_horizon::text,
        hint = 'that date is further ahead than the venue takes bookings';
    end if;
    v_bk := app.lesson_bookable(v_venue, p_start_at, v_end);
    if v_bk = 'CLOSED_DATE' then
      raise exception 'CLOSED_DATE' using errcode = 'P0001';
    elsif v_bk = 'OUTSIDE_HOURS' then
      raise exception 'OUTSIDE_HOURS' using errcode = 'P0001';
    elsif v_bk = 'NO_COURT_FREE' then
      raise exception 'NO_COURT_FREE' using errcode = 'P0001';
    end if;
    if p_start_at <= now() then
      raise exception 'SLOT_IN_PAST' using errcode = 'P0001';
    end if;
    -- R15.
    perform app.assert_not_degraded_for(p_start_at, v_venue);

    -- 9. Quote = charge.
    v_price := app.lesson_price_for(v_c.id, v_t.id);
    if v_price is null then
      raise exception 'LESSON_TYPE_INACTIVE' using errcode = 'P0001';
    end if;
    if v_price <> p_expected_price_iqd then
      raise exception 'PRICE_CHANGED' using errcode = 'P0001',
        detail = jsonb_build_object('quoted_iqd', p_expected_price_iqd, 'current_iqd', v_price)::text;
    end if;

    -- 10 (unlocked), 11 (under the coach lock).
    if v_pass = 1 then
      if not app.coach_in_hours(v_c.id, v_venue, v_period) then
        raise exception 'COACH_UNAVAILABLE' using errcode = 'P0001';
      end if;
    else
      perform app.lesson_coach_free(v_c.id, v_venue, v_period, null, null);
    end if;
  end loop;

  -- 12. Every court of the branch, id order (R34); stale holds over the period.
  v_locked := app.lesson_lock_branch_courts(v_venue);
  perform app.match_expire_holds(v_venue, v_period);

  -- 13, 14.
  begin
    v_l := app.lesson_create_internal(v_c.id, v_t.id, p_start_at, null, null, v_price, v_online, 'guest',
                                      v_p.id, null, null, v_locked);
    insert into lesson_enrolments (venue_id, lesson_id, guest_id, party_size, friend_names, booked_by_kind,
                                   booked_by_profile_id, price_iqd, payment_mode, status, hold_expires_at,
                                   link_confirmed_at, idempotency_key)
    values (v_venue, v_l.id, v_p.id, p_party_size, v_friends, 'guest', v_p.id, v_price, p_payment_mode,
            case when v_online then 'held' else 'booked' end, v_l.hold_expires_at, now(), p_idempotency_key)
    returning * into v_e;
  exception when unique_violation then
    v_answer := app.lesson_guest_replay(p_idempotency_key, v_p.id, null, null);
    if v_answer is not null then
      return v_answer;
    end if;
    raise;
  end;

  -- 15.
  perform app.lesson_event(v_venue, v_l.id, null, v_e.id, case when v_online then 'held' else 'booked' end,
                           'guest', v_p.id, null, null,
                           jsonb_build_object('court_id', (select r.court_id from reservations r
                                                            where r.lesson_id = v_l.id
                                                              and r.status in ('pending', 'confirmed')
                                                            limit 1),
                                              'party_size', p_party_size, 'lesson_id', v_l.id));
  return app.lesson_booking_answer(v_e.id, false);
end $lesson_book_private_0463$;

comment on function app.lesson_book_private(uuid, uuid, timestamptz, int, text[], text, bigint, text) is
  '0283 (db.md §4.7.3; C-1, C-2, C-20, R9, R15, R30, R50, R56, R61, R69). Guest: book a private lesson (party 1..4, at most party_size - 1 friend names) instantly at the type''s branch. Order: lesson_guest(true); INVALID_ARGUMENT; lock_principal(hold_slot) and the replay; the hold ladder (BOOKING_SUSPENDED, HOLD_COOLDOWN); LESSON_TYPE_NOT_FOUND, COACH_NOT_FOUND (unknown, retired, not accepted), COACH_NOT_AT_BRANCH, COACHING_OFF, LESSON_REQUEST_REQUIRED (0463: the branch books private lessons by request, app.lesson_request_create), COACH_INACTIVE, LESSON_TYPE_INACTIVE, LESSON_TYPE_NOT_OFFERED, ALREADY_ENROLLED detail coach; PARTY_TOO_LARGE; ONLINE_PAYMENT_OFF, ONLINE_PAYMENT_REQUIRED, TERMS_REQUIRED lessons, HOLD_QUOTA_EXCEEDED; SLOT_NOT_ON_GRID, BEYOND_HORIZON, CLOSED_DATE, OUTSIDE_HOURS, SLOT_IN_PAST, DEGRADED_LOCKOUT; PRICE_CHANGED; COACH_UNAVAILABLE; then under the coach lock the same again and COACH_BUSY; every court of the branch; NO_COURT_FREE. Desk mode books (scheduled, enrolment booked); online holds the court for the payment window (held). Event booked or held. Returns (X5) {duplicate, enrolment_id, lesson_id, status (the enrolment''s), hold_expires_at, payment_mode, price_iqd, start_at, end_at, court_name_en, court_name_ar, venue_id, ...}.';

revoke all on function app.lesson_book_private(uuid, uuid, timestamptz, int, text[], text, bigint, text) from public, anon;
grant execute on function app.lesson_book_private(uuid, uuid, timestamptz, int, text[], text, bigint, text) to authenticated;

-- ===========================================================================
-- 7. Accounts merged, accounts deleted
-- ===========================================================================

-- Re-issued from 0449:1308; one row added.
create or replace function app.profile_merge_columns()
returns table (ord int, sch text, tbl text, col text, how text)
language sql immutable set search_path = public as $profile_merge_columns_0463$
  select * from (values
    ( 10, 'public', 'tabs',                  'customer_id',           'repoint'),
    ( 20, 'public', 'reservations',          'guest_id',              'repoint'),
    ( 30, 'public', 'reservation_series',    'guest_id',              'repoint'),
    ( 40, 'public', 'guest_sessions',        'linked_profile_id',     'repoint'),
    ( 50, 'public', 'customer_notes',        'customer_id',           'repoint'),
    ( 60, 'public', 'promotion_redemptions', 'customer_id',           'repoint'),
    ( 70, 'public', 'matches',               'organiser_id',          'repoint'),
    ( 80, 'public', 'match_events',          'actor_guest_id',        'repoint'),
    ( 90, 'public', 'coaches',               'profile_id',            'repoint'),
    (100, 'public', 'courses',               'created_by_profile_id', 'repoint'),
    (110, 'public', 'lessons',               'created_by_profile_id', 'repoint'),
    (130, 'public', 'lesson_attendance',     'marked_by_profile_id',  'repoint'),
    (140, 'public', 'lesson_strikes',        'guest_id',              'repoint'),
    (150, 'public', 'lesson_events',         'actor_profile_id',      'repoint'),
    (160, 'public', 'loyalty_ledger',        'profile_id',            'repoint'),
    (170, 'public', 'match_ticket_events',   'guest_id',              'repoint'),
    (180, 'public', 'match_tickets',         'guest_id',              'repoint'),
    (190, 'public', 'notification_outbox',   'profile_id',            'repoint'),
    (200, 'public', 'reservation_court_discounts', 'customer_id',     'repoint'),
    (210, 'public', 'game_results',          'a1',                    'repoint'),
    (211, 'public', 'game_results',          'a2',                    'repoint'),
    (212, 'public', 'game_results',          'b1',                    'repoint'),
    (213, 'public', 'game_results',          'b2',                    'repoint'),
    (220, 'public', 'ranks_ledger',          'profile_id',            'repoint'),
    (230, 'public', 'profiles',              'level_confirmed_by',    'repoint'),
    (240, 'public', 'reservation_loyalty_rewards', 'profile_id',      'repoint'),   -- 0403
    (250, 'public', 'loyalty_reward_vouchers', 'profile_id',          'repoint'),   -- 0415
    (252, 'public', 'loyalty_stamps',        'profile_id',            'repoint'),   -- 0445
    (254, 'public', 'loyalty_perk_lines',    'profile_id',            'repoint'),   -- 0445
    (256, 'public', 'reservation_card_gifts', 'profile_id',           'repoint'),   -- 0445
    (258, 'public', 'customer_tag_members',  'customer_id',           'repoint'),   -- 0449 (a duplicate stays on the drop)
    (260, 'public', 'lesson_requests',       'guest_id',              'repoint'),   -- 0463
    (300, 'public', 'customer_flags',        'customer_id',           'rule'),
    (310, 'public', 'booking_payments',      'guest_id',              'rule'),
    (320, 'public', 'hold_standing',         'guest_id',              'rule'),
    (330, 'public', 'match_requests',        'guest_id',              'rule'),
    (340, 'public', 'match_seats',           'guest_id',              'rule'),
    (350, 'public', 'match_exclusions',      'guest_id',              'rule'),
    (360, 'public', 'match_blocks',          'blocker_id',            'rule'),
    (361, 'public', 'match_blocks',          'blocked_id',            'rule'),
    (370, 'public', 'match_reports',         'reporter_id',           'rule'),
    (371, 'public', 'match_reports',         'reported_id',           'rule'),
    (380, 'public', 'lesson_enrolments',     'guest_id',              'rule'),
    (381, 'public', 'lesson_enrolments',     'booked_by_profile_id',  'rule'),
    (390, 'public', 'tournament_entries',    'guest_id',              'rule'),
    (400, 'public', 'loyalty_cards',         'profile_id',            'rule'),
    (410, 'public', 'loyalty_accounts',      'profile_id',            'rule'),
    (420, 'public', 'username_holds',        'profile_id',            'drop_only'),
    (425, 'public', 'loyalty_reward_claims', 'profile_id',            'drop_only'),   -- 0445 Redeem in the app
    (426, 'public', 'loyalty_deal_vouchers', 'profile_id',            'drop_only'),   -- 0445 a deal's own QR
    (430, 'public', 'frame_grants',          'profile_id',            'rule'),
    (440, 'public', 'customer_discounts',    'customer_id',           'rule'),
    (500, 'auth',   'identities',            'user_id',               'auth'),
    (510, 'auth',   'sessions',              'user_id',               'signout'),
    (520, 'auth',   'one_time_tokens',       'user_id',               'signout'),
    (530, 'auth',   'mfa_factors',           'user_id',               'drop_only'),
    (540, 'auth',   'oauth_authorizations',  'user_id',               'drop_only'),
    (550, 'auth',   'oauth_consents',        'user_id',               'drop_only'),
    (560, 'auth',   'webauthn_credentials',  'user_id',               'drop_only'),
    (570, 'auth',   'webauthn_challenges',   'user_id',               'drop_only'),
    (600, 'public', 'staff',                 'id',                    'refuse'),
    (700, 'app',    'profile_merges',        'keep_id',               'record')
  ) as t (ord, sch, tbl, col, how)
  order by 1;
$profile_merge_columns_0463$;

comment on function app.profile_merge_columns() is
  '0463: lesson_requests.guest_id (repoint). 0449: customer_tag_members.customer_id (repoint; a tag keep already carries stays on the drop). 0303, 0307, username_holds since 0314, frame_grants since 0320, customer_discounts and reservation_court_discounts since 0347, game_results and ranks_ledger since 0364, profiles.level_confirmed_by since 0368, reservation_loyalty_rewards.profile_id since 0403, loyalty_reward_vouchers.profile_id since 0415, loyalty_stamps, loyalty_perk_lines and reservation_card_gifts.profile_id since 0445 (repoint; loyalty_reward_claims.profile_id and loyalty_deal_vouchers.profile_id drop_only: a pending Redeem press or a 15-minute deal code goes with the dropped account). Every column referencing profiles(id) or auth.users(id) and what app.merge_profiles_internal does with it (repoint | rule | auth | signout | drop_only | refuse | record). The repoint rows ARE the merge''s generic loop; account-merge.test.ts holds the list to pg_constraint.';

revoke all on function app.profile_merge_columns() from public, anon, authenticated;

-- Re-issued from 0306:341; lesson requests, coaches' lists and
-- link_declined_at are new.
create or replace function app.delete_my_account(p_confirm text default null)
returns jsonb
language plpgsql security definer set search_path = public as $delete_my_account_0463$
declare
  v_uid          uuid := auth.uid();
  v_profile      profiles%rowtype;
  v_apple        boolean;
  v_reservations int;
  v_series       int;
  v_notes        int;
  v_flags        int;
  v_outbox       int;
  v_seats        int;
  v_requests     int;
  v_blocks       int;
  v_links        int;
  v_enrolments   int;
  v_photos       int;
  v_coach        int;
  v_time_off     int;
  v_loyalty      int;   -- 0306 (loyalty)
  v_asked        int;   -- 0463
  v_listed       int;   -- 0461
  v_auth_phone   text;  -- 0461
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  -- An anonymous café session has no account to delete: handle_new_user (0004)
  -- returns early for is_anonymous, so no profiles row was ever created.
  --
  -- This guard is also what keeps check-rpc-authz.mjs safe. That sweep calls
  -- EVERY RPC granted to `authenticated` with NULL arguments as a real
  -- anonymous guest. Without a refusal on its first line, the authorization
  -- gate would delete the account it probes with, on every run.
  select * into v_profile from profiles where id = v_uid;
  if not found then
    raise exception 'ACCOUNT_REQUIRED' using errcode = 'P0001';
  end if;

  -- Staff are deactivated, never deleted: staff.id -> auth.users is ON DELETE
  -- RESTRICT (0004), and audit_log.actor_id, staff.created_by and
  -- reservations.created_by_staff_id all point at them. Without this the call
  -- would reach the delete and fail there with a raw 23503.
  if exists (select 1 from staff where id = v_uid) then
    raise exception 'FORBIDDEN' using errcode = 'P0001',
      detail = 'staff accounts are deactivated, not deleted';
  end if;

  if v_profile.deleted_at is not null then
    raise exception 'ALREADY_DELETED' using errcode = 'P0001';
  end if;

  -- Irreversible, and reachable by anything holding the guest's JWT. The
  -- explicit token means a stray retry or an injected fetch cannot spend the
  -- account by calling a bare zero-argument RPC.
  if p_confirm is distinct from 'DELETE' then
    raise exception 'CONFIRMATION_REQUIRED' using errcode = 'P0001',
      hint = 'call with p_confirm => ''DELETE''';
  end if;

  -- Apple requires POST https://appleid.apple.com/auth/revoke when an account
  -- offering Sign in with Apple is deleted. The .p8 key does not exist yet
  -- (blocked on Apple Developer enrolment), so the obligation is RECORDED
  -- rather than silently skipped — the deletion itself must not be held hostage
  -- to a missing credential.
  select exists (select 1 from auth.identities
                  where user_id = v_uid and provider = 'apple')
    into v_apple;

  -- --- the anonymisation ----------------------------------------------------
  --
  -- Everything below removes a column that names or reaches a PERSON. Columns
  -- carrying business value — times, prices, courts, statuses, totals — are
  -- deliberately untouched, which is the entire point of retaining the row.

  -- The profile itself. expo_push_token is cleared here (SEC-21: cleared on
  -- deletion), which is also the only remaining way to reach the device.
  -- 0264: the two name parts and the three gender columns (0256) go too.
  -- profiles_sync_names empties them on the tombstone anyway; naming them
  -- here keeps the erasure readable in one place (the three gender columns
  -- together, as profiles_gender_stamp requires).
  update profiles
     set full_name       = 'Deleted account',
         phone           = null,
         expo_push_token = null,
         given_name      = null,
         family_name     = null,
         gender          = null,
         gender_set_at   = null,
         gender_set_by   = null,
         deleted_at      = now()
   where id = v_uid;

  -- Denormalised identity on the booking rows. THIS IS THE HALF THAT IS EASY TO
  -- MISS: reservations and reservation_series each carry their OWN guest_name
  -- and guest_phone beside guest_id, and nothing constrains the two to be
  -- mutually exclusive — app.confirm_booking writes
  -- `guest_name = coalesce(p_guest_name, guest_name)` whatever guest_id holds,
  -- and app.create_series takes p_guest_name the same way.
  --
  -- No client ships that argument TODAY: the mobile app calls confirm_booking
  -- with p_hold_id alone, so an app-made booking leaves both columns null, and
  -- only the test suite currently passes a name alongside a guest_id. The desk
  -- surface that would do it for a walk-in with an account is the obvious next
  -- feature. Scrubbing here is therefore mostly forward defence — but it is the
  -- difference between a deletion that stays complete and one that silently
  -- stops being complete the day that screen is built, which is exactly the
  -- kind of regression nobody re-audits.
  update reservations
     set guest_name = null, guest_phone = null, notes = null, device_id = null
   where guest_id = v_uid;
  get diagnostics v_reservations = row_count;

  update reservation_series
     set guest_name = null, guest_phone = null, notes = null
   where guest_id = v_uid;
  get diagnostics v_series = row_count;

  -- Records ABOUT the person, with no aggregate value: staff free text and
  -- labels, and queued notifications addressed to a device that is now
  -- unreachable. These used to CASCADE from profiles; now that the profile row
  -- survives, they have to be removed explicitly or they would outlive it.
  delete from customer_notes where customer_id = v_uid;
  get diagnostics v_notes = row_count;

  delete from customer_flags where customer_id = v_uid;
  get diagnostics v_flags = row_count;

  -- --- open matches (0264; db.md §4.9, R25, R29) ----------------------------
  --
  -- The seats and requests stay: they are the matches' history, and the sweep
  -- (0263) moves the live ones. What goes is what describes the person. Every
  -- seat that names the player (account seats, the friend seats they hold,
  -- linked desk seats) loses the gender it was taken with; a seat with a
  -- guest_id never holds a typed name or phone (match_seats_kind), and both are
  -- named anyway so the erasure reads the same as the booking rows above.
  -- Written outside the branch mutex on purpose (db.md §2.1): no match state
  -- reads these columns. Only rows that still hold something are touched, so
  -- a player's finished seats are not locked for nothing.
  update match_seats
     set guest_name = null, guest_phone = null, gender = null
   where guest_id = v_uid
     and (guest_name is not null or guest_phone is not null or gender is not null);
  get diagnostics v_seats = row_count;

  -- The genders the player declared for friends (R29).
  update match_requests
     set friend_genders = null
   where guest_id = v_uid
     and friend_genders is not null;
  get diagnostics v_requests = row_count;

  -- A block is a list of people kept by a person: both directions go (the
  -- blocker's own list, and the entries that name this account).
  delete from match_blocks where blocker_id = v_uid or blocked_id = v_uid;
  get diagnostics v_blocks = row_count;

  -- --- coaching (0289; db.md §4.10, CD-12, C-21, C-29, R43, R44, R63) -------
  --
  -- Written outside every coach lock on purpose (db.md §2.4 rule 7): no
  -- coaching state reads these columns, and lesson_sweep (0286) cancels the
  -- live enrolments and a retired coach's lessons within a minute, with
  -- refunds and pushes.

  -- A pending link (C-21): a coach or the desk typed a phone that matched this
  -- account and nobody confirmed it. It goes as "Not me" takes it: guest_id
  -- NULL, silently, the coach's typed student kept as typed, so the roster
  -- never learns that the phone had matched an account (R10, R44).
  -- 0461: and stays unlinked (link_declined_at): whoever proves this number
  -- next is not handed this person's lessons.
  update lesson_enrolments
     set guest_id = null, link_declined_at = now(), updated_at = now()
   where guest_id = v_uid
     and booked_by_kind <> 'guest'
     and link_confirmed_at is null;
  get diagnostics v_links = row_count;

  -- The account's own enrolments and confirmed links: a typed name keeps a
  -- fixed marker (lesson_enrolments_typed requires one on a coach- or
  -- desk-booked row; NULL would let a reader fall back to the account), the
  -- typed phone and the friend names go (SEC-20: guest_name anonymise,
  -- guest_phone scrub, friend_names empty). Only rows that still hold
  -- something are touched.
  update lesson_enrolments
     set guest_name   = case when booked_by_kind = 'guest' then null else 'Deleted account' end,
         guest_phone  = null,
         friend_names = '{}'::text[],
         updated_at   = now()
   where guest_id = v_uid
     and (guest_phone is not null
          or cardinality(friend_names) > 0
          or (booked_by_kind <> 'guest' and guest_name is distinct from 'Deleted account')
          or (booked_by_kind = 'guest' and guest_name is not null));
  get diagnostics v_enrolments = row_count;

  -- 0290 (DB-03): the account's coach rows, locked (profile, then coach; no
  -- coach mutex). A coach_update holding the row is waited for, so the photo
  -- queued below is the one it saved, and a coach_update that comes after
  -- sees the row retired.
  perform 1 from coaches c where c.profile_id = v_uid for update;

  -- R63, C-29: a deleted coach is retired (R45), bios and photo emptied; the
  -- display names stay on the statements the venue paid and never reach a
  -- guest surface (retired coaches are hidden everywhere).
  -- R43: the photo folder of each row this clears is queued for removal from
  -- menu-media (the old path, returned by the update itself); a service path
  -- removes coaches/<folder>/* within a day (app.coach_photo_purge_due,
  -- app.coach_photo_purged, 0282).
  with old as (
    select c.id, c.photo_path from coaches c where c.profile_id = v_uid
  ), cleared as (
    update coaches c
       set status     = 'retired',
           retired_at = coalesce(c.retired_at, now()),
           bio_en     = '',
           bio_ar     = '',
           photo_path = null,
           updated_at = now()
      from old
     where c.id = old.id
       and (c.status <> 'retired' or c.bio_en <> '' or c.bio_ar <> '' or c.photo_path is not null)
    returning c.id, old.photo_path as old_photo
  ), queued as (
    insert into coach_photo_purges (coach_id, folder)
    select x.id, substring(x.old_photo from '^(coaches/[0-9a-f-]{36})/')
      from cleared x
     where x.old_photo is not null
    returning 1
  )
  select (select count(*) from cleared), (select count(*) from queued)
    into v_coach, v_photos;

  -- R49: a coach's time-off reasons are user content, emptied (NOT NULL text).
  update coach_time_off
     set reason = ''
   where coach_id in (select c.id from coaches c where c.profile_id = v_uid)
     and reason <> '';
  get diagnostics v_time_off = row_count;

  -- 0463: the lessons this person asked for: an open request is withdrawn (the
  -- coach's list stops showing it), and the friends' names go from every one.
  update lesson_requests
     set status       = case when status = 'pending' then 'withdrawn' else status end,
         answered_at  = case when status = 'pending' then now() else answered_at end,
         friend_names = '{}'::text[]
   where guest_id = v_uid
     and (status = 'pending' or cardinality(friend_names) > 0);
  get diagnostics v_asked = row_count;

  -- 0461: a coach's own list of students goes with the coach, and this
  -- account's proved number leaves every other coach's list.
  select u.phone into v_auth_phone from auth.users u where u.id = v_uid and u.phone_confirmed_at is not null;
  delete from coach_students s
   where s.coach_id in (select c.id from coaches c where c.profile_id = v_uid)
      or (s.phone is not null and app.phone_canon(s.phone) = app.phone_canon(v_auth_phone));
  get diagnostics v_listed = row_count;

  -- The queued notifications, after the match rows: a mutex holder ending a
  -- match writes its seats and requests first and then, through the
  -- match_events push trigger, deletes that match's queued reminders
  -- (app.match_sync_reminders). Taking the outbox rows last keeps this body in
  -- the same order, so it never holds a reminder row while it waits for a
  -- seat such a body holds (a 40P01 that would fail the deletion or swallow
  -- the reminder clean-up of a cancelled match).
  delete from notification_outbox where profile_id = v_uid;
  get diagnostics v_outbox = row_count;

  -- DF-20 (money.md §5.11, R13), the last data write: after the tombstone
  -- (ticket_refund_deleted picks deleted payers) and after every reservations
  -- write. Each purchase with nothing reserved, in use or restorable is cashed
  -- out now, one Qi refund of the price paid; a purchase whose ticket another
  -- body holds is skipped, never waited for. No match lock (R25): a purchase
  -- still tied to a match is refunded by the sweep once the match lets it go.
  -- A deletion never fails on a refund: an error is a warning, and the sweep's
  -- ticket_refund_deleted(null) retries.
  begin
    perform app.ticket_refund_deleted(v_uid);
  exception when others then
    raise warning 'delete_my_account: ticket refunds left for the sweep: % (%)', sqlerrm, sqlstate;
  end;

  -- 0306 (loyalty, contracts §1.4): the member card (its secret and code) and
  -- the points cache go. The ledger rows stay, on the tombstone, for the
  -- venue's figures; nothing in them names the person. loyalty_accounts ranks
  -- last in the lock order, so this comes after the ticket refunds.
  delete from loyalty_cards where profile_id = v_uid;
  get diagnostics v_loyalty = row_count;
  delete from loyalty_accounts where profile_id = v_uid;

  -- The audit row is written BEFORE the auth user goes, while auth.uid() still
  -- resolves for write_audit's actor_id.
  --
  -- It deliberately carries NO before-image. to_jsonb(profile) would write the
  -- full_name and phone this function exists to erase into an append-only table
  -- that manager and owner can read — reintroducing the data one row further
  -- down. What is recorded is the SHAPE of the deletion: enough to prove it
  -- happened and what it touched, nothing that identifies who.
  perform app.write_audit(
    'account.delete', 'profiles', v_uid::text,
    jsonb_build_object(
      'had_phone',      v_profile.phone is not null,
      'had_push_token', v_profile.expo_push_token is not null,
      'created_at',     v_profile.created_at),
    jsonb_build_object(
      'reservations_anonymised',    v_reservations,
      'series_anonymised',          v_series,
      'customer_notes_deleted',     v_notes,
      'customer_flags_deleted',     v_flags,
      'outbox_deleted',             v_outbox,
      'match_seats_scrubbed',       v_seats,
      'match_requests_scrubbed',    v_requests,
      'match_blocks_deleted',       v_blocks,
      'lesson_enrolments_scrubbed', v_enrolments,
      'lesson_links_dropped',       v_links,
      'coach_retired',              v_coach > 0,
      'coach_photo_queued',         v_photos,
      'coach_time_off_scrubbed',    v_time_off,
      'lesson_requests_scrubbed',   v_asked,
      'coach_list_rows_deleted',    v_listed,
      'loyalty_card_deleted',       v_loyalty > 0,
      'apple_revoke_pending',       v_apple),
    'guest_request');

  -- The global sign-out, and the destruction of the identity itself.
  --
  -- auth.sessions CASCADEs from auth.users and auth.refresh_tokens CASCADEs from
  -- auth.sessions, so every token ever issued to this account dies with this one
  -- statement — a refresh token captured an hour ago can no longer mint a JWT.
  -- It also takes auth.identities (the Apple / Google link) and the email, phone
  -- and raw_user_meta_data, which is where full_name and phone were duplicated.
  --
  -- The on_auth_user_deleted trigger fires here and does nothing: deleted_at was
  -- stamped above, so the tombstone is left standing.
  delete from auth.users where id = v_uid;

  return jsonb_build_object(
    'deleted',              true,
    'profile_id',           v_uid,
    'apple_revoke_pending', v_apple);
end $delete_my_account_0463$;

comment on function app.delete_my_account(text) is
  'Loyalty 0306, 0290 (DB-03), 0289, from 0264 (0077; db.md §4.9 of open matches, §4.10 of coaching; DF-20, CD-12, R25, R29, R43, R44, R63). Store-mandated in-app account deletion. Destroys the auth user (which cascades every session, refresh token and identity — this IS the global sign-out) and leaves profiles as an anonymised tombstone (name parts and gender emptied too) so reservations.guest_id and the venue statistics keep a parent. Open matches: the player''s seats and requests lose gender and friend_genders, every block by or of the player is deleted, and every ticket purchase with nothing reserved, in use or restorable is refunded at once (app.ticket_refund_deleted, one Qi refund each). Coaching: a pending typed-phone link to the account is dropped silently, as "Not me" (C-21); the account''s other enrolments lose typed phones and friend names, a typed name becoming ''Deleted account''; the account''s coach profile is retired, its bios emptied, its photo folder queued for removal (coach_photo_purges, R43) and its time-off reasons emptied, the display names kept for the statements (C-29); since 0290 the coach rows are locked (profile, then coach) and the folder queued is the one of the row actually cleared. Loyalty (0306): the member card and the points cache are deleted after the ticket refunds (loyalty_accounts ranks last); the ledger rows stay on the tombstone. Takes no match lock, coach mutex or court lock (R25, D9): the sweeps (0263, 0286) leave or cancel the live matches, enrolments and a retired coach''s lessons, with refunds (account_deleted, coach_retired) and pushes; meanwhile other players see "Former player". Refuses an anonymous session (ACCOUNT_REQUIRED), a staff account (FORBIDDEN — staff are deactivated), an account already deleted (ALREADY_DELETED) and any call without p_confirm => ''DELETE''. Apple''s /auth/revoke is NOT called: no .p8 key exists yet, so the audit row records apple_revoke_pending instead. 0461 and 0463: a pending typed-phone link is dropped for good (link_declined_at); open lesson requests are withdrawn and their friend names emptied; a coach''s own student list is deleted, and the account''s proved number leaves every coach''s list.';

revoke all on function app.delete_my_account(text) from public, anon;
grant execute on function app.delete_my_account(text) to authenticated;
