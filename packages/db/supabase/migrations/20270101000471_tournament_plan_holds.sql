-- 0471_tournament_plan_holds, 2027-01-01 (Kemal: a tournament plan stops asking
-- once its date passes; a plan that waits holds its courts, and a plan turned
-- down gives them back). 0469 is left free and 0470 is on another branch.
--
-- WHAT WAS WRONG
--   * app.protocol_remind_sweep (0394) reminded the deciders of a waiting
--     approval once a day for ever: it never read the plan's date.
--   * A court was blocked only at the courts step, after every approval, so a
--     guest could book it while the plan waited.
--
-- WHAT IT DOES
--   1. HOLD. Sending the plan (or its feasibility) holds every free court and
--      window the plan names, as the same event block the courts step writes
--      (app.block_courts_for_event, 0300), which then finds them done. A
--      window with a live reservation in it, one a waiting open match needs,
--      and one inside an offline branch's protected horizon are left alone:
--      the plan is still sent, and app.tournament_court_holds says which.
--   2. RELEASE. A plan or feasibility that is sent back (decide_step) or taken
--      back by its sender (withdraw_step) gives back every block that has not
--      started. Called from those two bodies, not from a trigger: a trigger on
--      protocol_run_steps would put court locks at the end of every protocol
--      write (check-lock-order). Stop and withdraw already release through
--      protocol_stop_tournament (0174).
--   3. CLOSE. app.tournament_plan_expire_sweep, called first by
--      app.protocol_remind_sweep (cron tp_protocol_remind, every 15 minutes, so
--      no new job): a plan not fully approved when its first window starts is
--      stopped; an approved run left unfinished is stopped only once its last
--      window has ended, so a tournament in play never loses a court.
--   4. No approval reminder for a tournament whose first window has started,
--      and PLAN_DATE_PASSED for a plan sent or approved after that.
--
-- Re-issues: app.protocol_remind_sweep (0394 no longer), app.decide_step (0361
-- no longer), app.withdraw_step (0164 no longer) and
-- app.protocol_pass_tournament_plan (0174 no longer).
-- Lock order: protocol_runs -> court_advisory (court-id order) -> reservations,
-- as block_courts_for_event: app.tournament_lock_held_courts first, then the
-- writes. The sweep locks the courts of every run it closes
-- in one id-ordered pass before it writes.
--
-- covered by packages/db/tests/tournament-plan-holds.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ===========================================================================
-- 1. Reads of a run's plan. Internal.
-- ===========================================================================
create or replace function app.tournament_run_plan(p_run_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $tournament_run_plan_0471$
  select coalesce(
    (select x.record
       from protocol_submissions x
       join protocol_run_steps s on s.id = x.run_step_id
      where s.run_id = p_run_id and s.step_key = 'plan'
      order by x.submitted_at desc, x.round desc, x.id
      limit 1),
    (select r.data from protocol_runs r where r.id = p_run_id),
    '{}'::jsonb)
$tournament_run_plan_0471$;

comment on function app.tournament_run_plan(uuid) is
  'tournament_plan_holds (0471). Internal: a tournament run''s latest plan record, decided or not, else the run''s data.';

revoke all on function app.tournament_run_plan(uuid) from public, anon, authenticated;

create or replace function app.tournament_plan_windows(p_plan jsonb)
returns table (court_id uuid, start_at timestamptz, end_at timestamptz)
language sql stable security definer set search_path = public as $tournament_plan_windows_0471$
  select distinct c.id::uuid, (g.e->>'from')::timestamptz, (g.e->>'to')::timestamptz
    from jsonb_array_elements(case when jsonb_typeof(p_plan->'ranges') = 'array'
                                   then p_plan->'ranges' else '[]'::jsonb end) g(e)
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g.e->'court_ids') = 'array'
                                                      then g.e->'court_ids' else '[]'::jsonb end) c(id)
$tournament_plan_windows_0471$;

comment on function app.tournament_plan_windows(jsonb) is
  'tournament_plan_holds (0471). Internal: every distinct (court, start, end) a normalised tournament plan record names.';

revoke all on function app.tournament_plan_windows(jsonb) from public, anon, authenticated;

-- ===========================================================================
-- 2. Hold and release. Internal, called with the run row already locked.
-- ===========================================================================

-- The courts app.tournament_release_holds is about to give back, in id order.
-- p_keep: a plan whose windows stay (null = none). p_started also takes a block
-- that has started and not ended, for a plan nobody approved.
create or replace function app.tournament_lock_held_courts(
  p_run_ids uuid[], p_keep jsonb default null, p_started boolean default false
) returns void
language plpgsql security definer set search_path = public as $tournament_lock_held_courts_0471$
declare
  v_court uuid;
begin
  for v_court in
    select distinct r.court_id
      from reservations r
     where r.protocol_run_id = any(p_run_ids) and r.block_purpose = 'event'
       and r.status in ('pending', 'confirmed', 'arrived')
       and case when p_started then r.end_at else r.start_at end > now()
       and not (p_keep is not null and app.tournament_plan_has_window(p_keep, r.court_id, r.start_at, r.end_at))
     order by 1
  loop
    perform app.lock_court(v_court);
  end loop;
end $tournament_lock_held_courts_0471$;

comment on function app.tournament_lock_held_courts(uuid[], jsonb, boolean) is
  'tournament_plan_holds (0471). Internal: locks, in court-id order, the courts of the runs'' event blocks that app.tournament_release_holds with the same arguments cancels. Called before it.';

revoke all on function app.tournament_lock_held_courts(uuid[], jsonb, boolean) from public, anon, authenticated;

-- The caller holds the courts (app.tournament_lock_held_courts).
create or replace function app.tournament_release_holds(
  p_run_id uuid, p_reason text, p_keep jsonb default null, p_started boolean default false
) returns int
language plpgsql security definer set search_path = public as $tournament_release_holds_0471$
declare
  v_res reservations%rowtype;
  v_n   int := 0;
begin
  for v_res in
    update reservations r
       set status = 'cancelled', cancelled_at = now(), cancelled_by = 'staff',
           cancellation_reason = p_reason
     where r.protocol_run_id = p_run_id and r.block_purpose = 'event'
       and r.status in ('pending', 'confirmed', 'arrived')
       and case when p_started then r.end_at else r.start_at end > now()
       and not (p_keep is not null and app.tournament_plan_has_window(p_keep, r.court_id, r.start_at, r.end_at))
    returning r.*
  loop
    v_n := v_n + 1;
    perform app.write_audit('reservation.cancel', 'reservations', v_res.id::text,
      jsonb_build_object('status', 'confirmed'),
      jsonb_build_object('status', 'cancelled', 'protocol_run_id', p_run_id));
  end loop;
  return v_n;
end $tournament_release_holds_0471$;

comment on function app.tournament_release_holds(uuid, text, jsonb, boolean) is
  'tournament_plan_holds (0471). Internal: cancels a run''s event blocks that have not started (p_started: that have not ended), except those on a window of p_keep. The caller locks the courts first (app.tournament_lock_held_courts). Audit reservation.cancel per block. Returns how many.';

revoke all on function app.tournament_release_holds(uuid, text, jsonb, boolean) from public, anon, authenticated;

create or replace function app.tournament_hold_courts(p_run_id uuid, p_plan jsonb, p_staff uuid)
returns int
language plpgsql security definer set search_path = public as $tournament_hold_courts_0471$
declare
  v_run     protocol_runs%rowtype;
  v_w       record;
  v_court   uuid;
  v_horizon timestamptz;
  v_notes   text;
  v_id      uuid;
  v_n       int := 0;
begin
  select * into v_run from protocol_runs where id = p_run_id;

  -- Every court the run touches, the old plan's and the new one's, in id order.
  for v_court in
    select w.court_id from app.tournament_plan_windows(p_plan) w
    union
    select r.court_id from reservations r
     where r.protocol_run_id = p_run_id and r.block_purpose = 'event'
       and r.status in ('pending', 'confirmed', 'arrived')
    order by 1
  loop
    perform app.lock_court(v_court);
  end loop;
  -- Stale holds first: they take reservation rows, which come before the match
  -- locks that a cancelled or placed block takes (the lock order above).
  for v_w in select w.court_id, w.start_at, w.end_at from app.tournament_plan_windows(p_plan) w order by 1, 2, 3 loop
    perform app.expire_stale_holds(v_w.court_id, tstzrange(v_w.start_at, v_w.end_at, '[)'));
  end loop;
  perform app.tournament_release_holds(p_run_id, 'Tournament moved', p_plan);

  -- While the branch trades offline its desk's queued bookings may still land
  -- on these courts (M7, S11): nothing is held inside the protected horizon.
  if app.is_degraded(v_run.venue_id) then
    v_horizon := now() + make_interval(hours => coalesce(
      (select vs.protected_horizon_hours from venue_settings vs where vs.venue_id = v_run.venue_id), 48));
  end if;
  v_notes := left(coalesce(nullif(btrim(p_plan->>'name_en'), ''), nullif(btrim(v_run.title_en), ''),
                           v_run.title_ar), 200);

  for v_w in
    select w.court_id, w.start_at, w.end_at
      from app.tournament_plan_windows(p_plan) w
      join courts c on c.id = w.court_id and c.venue_id = v_run.venue_id and c.is_active
     where w.start_at > now()
     order by 1, 2, 3
  loop
    continue when v_horizon is not null and v_w.start_at < v_horizon;
    -- Booked, or already this run's own block.
    continue when exists (select 1 from reservations r
                           where r.court_id = v_w.court_id
                             and r.status in ('pending', 'confirmed', 'arrived')
                             and r.period && tstzrange(v_w.start_at, v_w.end_at, '[)'));
    -- An open match that waits for a court keeps one. Asked after each insert,
    -- so the courts this plan has just taken are counted.
    continue when app.match_court_claimed(v_w.court_id, tstzrange(v_w.start_at, v_w.end_at, '[)'));
    begin
      insert into reservations
        (court_id, kind, status, start_at, end_at, created_by_staff_id, source, notes,
         venue_id, block_purpose, protocol_run_id)
      values
        (v_w.court_id, 'maintenance', 'confirmed', v_w.start_at, v_w.end_at, p_staff, 'desk', v_notes,
         v_run.venue_id, 'event', v_run.id)
      returning id into v_id;
    exception when exclusion_violation then
      continue;
    end;
    v_n := v_n + 1;
    perform app.write_audit('reservation.event_block', 'reservations', v_id::text, null,
      jsonb_build_object('protocol_run_id', v_run.id, 'court_id', v_w.court_id,
                         'start_at', v_w.start_at, 'end_at', v_w.end_at, 'held_by_plan', true));
  end loop;
  return v_n;
end $tournament_hold_courts_0471$;

comment on function app.tournament_hold_courts(uuid, jsonb, uuid) is
  'tournament_plan_holds (0471). Internal: holds every free court and window of a tournament plan as the run''s event blocks (the rows app.block_courts_for_event writes), after giving back blocks the plan no longer names. Courts locked in court-id order first. Left alone, never refused: a window with a live reservation in it, one app.match_court_claimed keeps for a waiting open match, one inside an offline branch''s protected horizon, one on an inactive court. Returns how many it placed. Audit reservation.event_block with held_by_plan.';

revoke all on function app.tournament_hold_courts(uuid, jsonb, uuid) from public, anon, authenticated;

-- ===========================================================================
-- 3. The engine's hooks (§2.7), found by name.
-- ===========================================================================
create or replace function app.tournament_assert_not_started(p_plan jsonb)
returns void
language plpgsql stable security definer set search_path = public as $tournament_assert_not_started_0471$
begin
  if (select min(w.start_at) from app.tournament_plan_windows(p_plan) w) <= now() then
    raise exception 'PLAN_DATE_PASSED' using errcode = 'P0001',
      hint = 'the plan''s first court time has already started';
  end if;
end $tournament_assert_not_started_0471$;

comment on function app.tournament_assert_not_started(jsonb) is
  'tournament_plan_holds (0471). Internal: PLAN_DATE_PASSED when the plan''s first window has started.';

revoke all on function app.tournament_assert_not_started(jsonb) from public, anon, authenticated;

create or replace function app.protocol_submit_tournament_plan(p_submission_id uuid)
returns void
language plpgsql security definer set search_path = public as $protocol_submit_tournament_plan_0471$
declare
  v_sub protocol_submissions%rowtype;
begin
  select * into v_sub from protocol_submissions where id = p_submission_id;
  perform app.tournament_assert_not_started(v_sub.record);
  perform app.tournament_hold_courts(v_sub.run_id, v_sub.record, v_sub.submitted_by);
end $protocol_submit_tournament_plan_0471$;

comment on function app.protocol_submit_tournament_plan(uuid) is
  'tournament_plan_holds (0471). Internal submit hook: a plan sent holds its free courts (app.tournament_hold_courts). PLAN_DATE_PASSED once its first window has started.';

revoke all on function app.protocol_submit_tournament_plan(uuid) from public, anon, authenticated;

-- A feasibility sent again after it was turned down takes its courts back.
create or replace function app.protocol_submit_tournament_feasibility(p_submission_id uuid)
returns void
language plpgsql security definer set search_path = public as $protocol_submit_tournament_feasibility_0471$
declare
  v_sub  protocol_submissions%rowtype;
  v_plan jsonb;
begin
  select * into v_sub from protocol_submissions where id = p_submission_id;
  v_plan := app.tournament_run_plan(v_sub.run_id);
  perform app.tournament_assert_not_started(v_plan);
  perform app.tournament_hold_courts(v_sub.run_id, v_plan, v_sub.submitted_by);
end $protocol_submit_tournament_feasibility_0471$;

comment on function app.protocol_submit_tournament_feasibility(uuid) is
  'tournament_plan_holds (0471). Internal submit hook: a feasibility sent holds whatever free courts of the plan are not held yet. PLAN_DATE_PASSED once the plan''s first window has started.';

revoke all on function app.protocol_submit_tournament_feasibility(uuid) from public, anon, authenticated;

-- protocol_pass_tournament_plan: 0174's work (the record becomes the run's
-- data, the blocks it no longer names go back), now refusing a plan whose
-- date has passed.
create or replace function app.protocol_pass_tournament_plan(p_run_step_id uuid, p_submission_id uuid, p_decision_data jsonb)
returns void
language plpgsql security definer set search_path = public as $protocol_pass_tournament_plan_0471$
declare
  v_run_id uuid;
  v_plan   jsonb;
begin
  select s.run_id into v_run_id from protocol_run_steps s where s.id = p_run_step_id;
  select x.record into v_plan from protocol_submissions x where x.id = p_submission_id;
  perform app.tournament_assert_not_started(v_plan);
  update protocol_runs r set data = v_plan where r.id = v_run_id;
  perform app.tournament_lock_held_courts(array[v_run_id], v_plan);
  perform app.tournament_release_holds(v_run_id, 'Tournament moved', v_plan);
end $protocol_pass_tournament_plan_0471$;

comment on function app.protocol_pass_tournament_plan(uuid, uuid, jsonb) is
  'event_court_blocks (§2.11), re-issued by tournament_plan_holds (0471). Internal pass hook: the passed plan record becomes the run''s data, and the run''s event blocks that have not started and are on no court and window of it are cancelled (courts locked in court-id order first; audit reservation.cancel per block). PLAN_DATE_PASSED once its first window has started.';

revoke all on function app.protocol_pass_tournament_plan(uuid, uuid, jsonb) from public, anon, authenticated;

create or replace function app.protocol_pass_tournament_feasibility(p_run_step_id uuid, p_submission_id uuid, p_decision_data jsonb)
returns void
language plpgsql security definer set search_path = public as $protocol_pass_tournament_feasibility_0471$
begin
  perform app.tournament_assert_not_started(app.tournament_run_plan(
    (select s.run_id from protocol_run_steps s where s.id = p_run_step_id)));
end $protocol_pass_tournament_feasibility_0471$;

comment on function app.protocol_pass_tournament_feasibility(uuid, uuid, jsonb) is
  'tournament_plan_holds (0471). Internal pass hook: PLAN_DATE_PASSED once the plan''s first window has started.';

revoke all on function app.protocol_pass_tournament_feasibility(uuid, uuid, jsonb) from public, anon, authenticated;

-- ===========================================================================
-- 4. Turned down, or taken back: the courts go back. decide_step is re-issued
--    from 0361 and withdraw_step from 0164, each with the block marked 0471.
-- ===========================================================================
create or replace function app.decide_step(
  p_submission_id uuid,
  p_decision      text,
  p_note          text  default null,
  p_send_back_to  uuid  default null,
  p_data          jsonb default '{}'
) returns jsonb
language plpgsql security definer set search_path = public as $decide_step_0471$
declare
  v_run_id uuid;
  v_run    protocol_runs%rowtype;
  v_step   protocol_run_steps%rowtype;
  v_sub    protocol_submissions%rowtype;
  v_target protocol_run_steps%rowtype;
  v_note   text;
  v_last   text;
  v_reset  uuid[];
  v_opened uuid[] := '{}';
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select x.run_id into v_run_id from protocol_submissions x where x.id = p_submission_id;
  select * into v_run from protocol_runs where id = v_run_id for update;
  if not found or not (v_run.venue_id = any(app.staff_venue_ids())) then
    raise exception 'PROTOCOL_NOT_FOUND' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_run.venue_id::text, true);
  select * into v_step
    from protocol_run_steps
   where id = (select x.run_step_id from protocol_submissions x where x.id = p_submission_id)
   for update;
  select * into v_sub from protocol_submissions where id = p_submission_id for update;

  if v_run.status <> 'active' then
    raise exception 'PROTOCOL_CLOSED' using errcode = 'P0001';
  end if;
  if v_sub.decision is not null or v_sub.withdrawn_at is not null or v_sub.superseded_at is not null
     or v_step.status <> 'submitted' then
    raise exception 'SUBMISSION_DECIDED' using errcode = 'P0001';
  end if;
  if not app.protocol_engine_decider(v_run.venue_id, v_step.needs_owner_ok, false) then
    raise exception 'NOT_DECIDER' using errcode = 'P0001';
  end if;
  if v_sub.submitted_by = auth.uid() then
    raise exception 'CANNOT_DECIDE_OWN' using errcode = 'P0001';
  end if;
  if p_decision is null or p_decision not in ('approve', 'send_back', 'stop') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'decision';
  end if;
  v_note := app.protocol_engine_text(p_note, 1000, 'note');
  -- 0361: a manager says why; the owner need not.
  if p_decision in ('send_back', 'stop') and v_note is null
     and not app.is_staff_at(v_run.venue_id, 'owner') then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if p_data is not null and jsonb_typeof(p_data) <> 'object' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'data';
  end if;

  if p_decision = 'approve' then
    -- No override (#42): the figures on record stay the sender's.
    update protocol_submissions
       set decision = 'approve', decided_by = auth.uid(), decided_at = now(), decision_note = v_note
     where id = v_sub.id;
    v_opened := app.protocol_engine_pass(v_run.id, v_step.id, v_sub.id, coalesce(p_data, '{}'::jsonb));
    perform app.protocol_engine_notify(array[v_sub.submitted_by, v_run.started_by],
      'staff_decided', 'step_approved', 'staff-step', v_step.id, v_run.id, v_step.id);

  elsif p_decision = 'send_back' then
    if p_send_back_to is null or p_send_back_to = v_step.id then
      v_target := v_step;
    else
      select * into v_target
        from protocol_run_steps
       where id = p_send_back_to and run_id = v_run.id
       for update;
      if not found or v_target.status <> 'passed' or v_target.position >= v_step.position then
        raise exception 'SEND_BACK_TARGET_INVALID' using errcode = 'P0001';
      end if;
    end if;

    update protocol_submissions
       set decision = 'send_back', decided_by = auth.uid(), decided_at = now(),
           decision_note = v_note, send_back_to = v_target.id
     where id = v_sub.id;

    -- What goes back to waiting: every step that waits for the target by the
    -- opening rule, and what waits for those in turn (a built-in step through
    -- its after_keys; any step above an owner-added one, and an owner-added
    -- step above any step; the terminal step, which waits for all), plus the
    -- sent-back step itself when the target is another. A step that does not
    -- wait for the target keeps its state, so the order of two parallel
    -- steps (the swaps §2.8 allows) never changes what a send-back undoes.
    v_last := (select d->>'step_key'
                 from jsonb_array_elements(app.protocol_step_defs(v_run.kind, v_run.variant)) d
                where d->>'fixed' = 'last');
    v_reset := array(
      with recursive dep(id) as (
        select v_target.id
        union
        select s.id
          from dep
          join protocol_run_steps t on t.id = dep.id
          join protocol_run_steps s on s.run_id = t.run_id and s.id <> t.id
         where (s.step_key is not null and t.step_key is not null and t.step_key = any(s.after_keys))
            or ((s.step_key is null or t.step_key is null) and s.position > t.position)
            or s.step_key = v_last)
      select dep.id from dep where dep.id <> v_target.id
      union
      select v_step.id where v_step.id <> v_target.id);

    -- One that already holds a decided submission this round starts the
    -- next round, so its next send never meets that one; undecided
    -- submissions are set aside.
    update protocol_run_steps s
       set round = s.round + case when exists (select 1 from protocol_submissions x
                                                where x.run_step_id = s.id and x.round = s.round
                                                  and x.decision is not null
                                                  and x.withdrawn_at is null and x.superseded_at is null)
                                  then 1 else 0 end,
           status = 'waiting',
           passed_at = null
     where s.id = any(v_reset)
       and app.protocol_step_allowed(s.status, 'waiting');
    update protocol_submissions x
       set superseded_at = now()
     where x.run_id = v_run.id
       and x.decision is null and x.withdrawn_at is null and x.superseded_at is null
       and x.run_step_id = any(v_reset);

    -- The target reopens in a new round; earlier rounds stay as history.
    update protocol_run_steps
       set status = 'open', round = round + 1, opened_at = now(), passed_at = null
     where id = v_target.id;
    v_opened := app.protocol_engine_open(v_run.id);
    -- 0471: a tournament plan turned down lets its courts go.
    if v_run.kind = 'tournament' and v_target.step_key in ('plan', 'feasibility') then
      perform app.tournament_lock_held_courts(array[v_run.id]);
      perform app.tournament_release_holds(v_run.id, 'Tournament plan turned down');
    end if;

    perform app.protocol_engine_notify(array[v_sub.submitted_by, v_run.started_by],
      'staff_decided', 'step_sent_back', 'staff-step', v_step.id, v_run.id, v_step.id);
    if v_target.id <> v_step.id then
      perform app.protocol_engine_notify(
        app.protocol_engine_actor_ids(v_run.venue_id, v_target.actor_roles, v_target.assigned_to),
        'staff_task', 'step_open', 'staff-step', v_target.id, v_run.id, v_target.id);
    end if;

  else
    update protocol_submissions
       set decision = 'stop', decided_by = auth.uid(), decided_at = now(), decision_note = v_note
     where id = v_sub.id;
    update protocol_run_steps set status = 'stopped' where id = v_step.id;
    update protocol_runs
       set status = 'stopped', stop_reason = v_note, finished_at = now()
     where id = v_run.id;
    perform app.protocol_engine_stop_hook(v_run.id);
    perform app.protocol_engine_notify(array[v_sub.submitted_by, v_run.started_by],
      'staff_decided', 'step_stopped', 'staff-step', v_step.id, v_run.id, v_step.id);
  end if;

  perform app.write_audit('protocol.decide', 'protocol_run', v_run.id::text, null,
    jsonb_build_object('run_step_id', v_step.id, 'submission_id', v_sub.id, 'decision', p_decision,
                       'send_back_to', case when p_decision = 'send_back' then v_target.id end));

  return jsonb_build_object(
    'submission_id',   v_sub.id,
    'decision',        p_decision,
    'step_status',     (select s.status from protocol_run_steps s where s.id = v_step.id),
    'run_status',      (select r.status from protocol_runs r where r.id = v_run.id),
    'opened_step_ids', to_jsonb(v_opened));
end $decide_step_0471$;

revoke all on function app.decide_step(uuid, text, text, uuid, jsonb) from public, anon;
grant execute on function app.decide_step(uuid, text, text, uuid, jsonb) to authenticated;

create or replace function app.withdraw_step(p_submission_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $withdraw_step_0471$
declare
  v_run_id uuid;
  v_run    protocol_runs%rowtype;
  v_step   protocol_run_steps%rowtype;
  v_sub    protocol_submissions%rowtype;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select x.run_id into v_run_id from protocol_submissions x where x.id = p_submission_id;
  select * into v_run from protocol_runs where id = v_run_id for update;
  if not found or not (v_run.venue_id = any(app.staff_venue_ids())) then
    raise exception 'PROTOCOL_NOT_FOUND' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_run.venue_id::text, true);
  select * into v_step
    from protocol_run_steps
   where id = (select x.run_step_id from protocol_submissions x where x.id = p_submission_id)
   for update;
  select * into v_sub from protocol_submissions where id = p_submission_id for update;

  if v_sub.submitted_by is distinct from auth.uid() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_sub.decision is not null or v_sub.withdrawn_at is not null or v_sub.superseded_at is not null
     or not app.protocol_step_allowed(v_step.status, 'open') then
    raise exception 'SUBMISSION_DECIDED' using errcode = 'P0001';
  end if;
  if v_run.status <> 'active' then
    raise exception 'PROTOCOL_CLOSED' using errcode = 'P0001';
  end if;

  update protocol_submissions set withdrawn_at = now() where id = v_sub.id;
  update protocol_run_steps set status = 'open' where id = v_step.id;
  -- 0471: a tournament plan taken back lets its courts go.
  if v_run.kind = 'tournament' and v_step.step_key in ('plan', 'feasibility') then
    perform app.tournament_lock_held_courts(array[v_run.id]);
    perform app.tournament_release_holds(v_run.id, 'Tournament plan taken back');
  end if;

  perform app.write_audit('protocol.withdraw', 'protocol_run', v_run.id::text, null,
    jsonb_build_object('run_step_id', v_step.id, 'submission_id', v_sub.id));

  return jsonb_build_object('step_status', 'open');
end $withdraw_step_0471$;

revoke all on function app.withdraw_step(uuid) from public, anon;
grant execute on function app.withdraw_step(uuid) to authenticated;

-- ===========================================================================
-- 5. The date passes
-- ===========================================================================
create or replace function app.tournament_plan_expire_sweep()
returns int
language plpgsql security definer set search_path = public as $tournament_plan_expire_sweep_0471$
declare
  v_run   protocol_runs%rowtype;
  v_ids   uuid[] := '{}';
  v_n     int := 0;
begin
  for v_run in
    select r.*
      from protocol_runs r
     where r.kind = 'tournament' and r.status = 'active'
     order by r.id
       for update skip locked
  loop
    if exists (
      select 1
        from (select min(w.start_at) as first_start, max(w.end_at) as last_end
                from app.tournament_plan_windows(app.tournament_run_plan(v_run.id)) w) d
       where d.last_end <= now()
          or (d.first_start <= now()
              and exists (select 1 from protocol_run_steps s
                           where s.run_id = v_run.id and s.step_key in ('plan', 'feasibility')
                             and s.status not in ('passed', 'skipped')))) then
      v_ids := v_ids || v_run.id;
    end if;
  end loop;

  perform app.tournament_lock_held_courts(v_ids, null, true);

  for v_run in select r.* from protocol_runs r where r.id = any(v_ids) order by r.id loop
    begin
      perform set_config('app.venue_id', v_run.venue_id::text, true);
      update protocol_runs
         set status = 'stopped', stop_reason = 'Date passed · انقضى التاريخ', finished_at = now()
       where id = v_run.id;
      perform app.tournament_release_holds(v_run.id, 'Tournament date passed', null, true);
      -- The owners hear it from protocol_runs_watch (0363), once.
      perform app.protocol_engine_notify(array[v_run.started_by],
        'staff_decided', 'run_stopped', 'staff-run', v_run.id, v_run.id, null);
      perform app.write_audit('protocol.stop', 'protocol_run', v_run.id::text,
        jsonb_build_object('status', 'active'),
        jsonb_build_object('status', 'stopped', 'date_passed', true));
      v_n := v_n + 1;
    exception when others then
      raise warning 'tournament_plan_expire_sweep run %: % (%)', v_run.id, sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'cron_failed',
        format('tournament_plan_expire_sweep run %s: %s (%s)', v_run.id, sqlerrm, sqlstate),
        jsonb_build_object('job', 'tournament_plan_expire_sweep', 'sqlstate', sqlstate));
    end;
  end loop;
  return v_n;
end $tournament_plan_expire_sweep_0471$;

comment on function app.tournament_plan_expire_sweep() is
  'tournament_plan_holds (0471). Internal, called by app.protocol_remind_sweep at any hour: stops an active tournament run whose plan or feasibility is not approved when the plan''s first window starts, and an approved one left unfinished once its last window has ended. Every event block that has not ended goes back, the starter is told once (run_stopped) and the owners through protocol_runs_watch. Audit protocol.stop with date_passed. Returns how many it closed.';

revoke all on function app.tournament_plan_expire_sweep() from public, anon, authenticated;

-- protocol_remind_sweep: re-issued from 0394 with the two lines marked 0471.
create or replace function app.protocol_remind_sweep()
returns int
language plpgsql security definer set search_path = public as $protocol_remind_sweep_0471$
declare
  c_first  constant interval := interval '3 hours';
  c_repeat constant interval := interval '24 hours';
  v_venue  record;
  v_sub    record;
  v_to     uuid[];
  v_n      int := 0;
begin
  -- 0471: a tournament plan whose date has passed closes first, at any hour.
  perform app.tournament_plan_expire_sweep();

  for v_venue in
    select v.id, coalesce(v.timezone, 'Asia/Baghdad') as tz
      from venues v
     where v.status <> 'closed'
     order by v.id
  loop
    -- Not at night: a reminder due then waits for the morning.
    continue when extract(hour from now() at time zone v_venue.tz) not between 9 and 22;
    begin
      perform set_config('app.venue_id', v_venue.id::text, true);
      for v_sub in
        select x.id, x.submitted_by, x.reminded_at, s.id as step_id, s.needs_owner_ok, r.id as run_id
          from protocol_submissions x
          join protocol_run_steps s on s.id = x.run_step_id
          join protocol_runs r on r.id = x.run_id
         where r.venue_id = v_venue.id
           and r.status = 'active'
           and s.status = 'submitted'
           and x.round = s.round
           and x.decision is null
           and x.withdrawn_at is null
           and x.superseded_at is null
           and ((x.reminded_at is null and now() >= x.submitted_at + c_first)
                or now() >= x.reminded_at + c_repeat)
           -- 0471: a tournament that has started is past asking.
           and not (r.kind = 'tournament'
                    and coalesce((select min(w.start_at)
                                    from app.tournament_plan_windows(app.tournament_run_plan(r.id)) w) <= now(), false))
         order by x.submitted_at, x.id
      loop
        update protocol_submissions
           set reminded_at = now()
         where id = v_sub.id
           and reminded_at is not distinct from v_sub.reminded_at;
        -- Another sweep stamped it first.
        continue when not found;

        select coalesce(array_agg(d.id), '{}'::uuid[]) into v_to
          from unnest(app.protocol_engine_decider_ids(v_venue.id, v_sub.needs_owner_ok)) d(id)
         where d.id <> v_sub.submitted_by;
        v_n := v_n + app.protocol_engine_notify(
          v_to, 'staff_decide', 'decision_waiting', 'staff-step', v_sub.step_id, v_sub.run_id, v_sub.step_id);
      end loop;
    exception when others then
      raise warning 'protocol_remind_sweep venue %: % (%)', v_venue.id, sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'cron_failed',
        format('protocol_remind_sweep venue %s: %s (%s)', v_venue.id, sqlerrm, sqlstate),
        jsonb_build_object('job', 'protocol_remind_sweep', 'sqlstate', sqlstate));
    end;
  end loop;
  return v_n;
end $protocol_remind_sweep_0471$;

comment on function app.protocol_remind_sweep() is
  'protocol_watch (0363), re-issued by cron_sweeps_report (0394) and tournament_plan_holds (0471). Internal, service role (cron tp_protocol_remind, every 15 minutes). First closes tournament plans whose date has passed (app.tournament_plan_expire_sweep). Then, for every branch that is not closed, between 09:00 and 23:00 its time, reminds the deciders of a submission undecided for 3 hours (decision_waiting, staff_decide), then every 24 hours, never the sender and never for a tournament whose first window has started. Returns the pushes queued.';

revoke all on function app.protocol_remind_sweep() from public, anon, authenticated;
grant execute on function app.protocol_remind_sweep() to service_role;

-- ===========================================================================
-- 6. What is held, and what is in the way
-- ===========================================================================
create or replace function app.tournament_court_holds(p_run_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $tournament_court_holds_0471$
declare
  v_run protocol_runs%rowtype;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_run from protocol_runs where id = p_run_id;
  if not found or v_run.kind <> 'tournament' or not (v_run.venue_id = any(app.staff_venue_ids())) then
    raise exception 'PROTOCOL_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_run.venue_id, 'manager', 'owner') and v_run.started_by is distinct from auth.uid() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  return jsonb_build_object('windows', coalesce((
    select jsonb_agg(jsonb_build_object(
             'court_id', c.id, 'court_name_en', c.name_en, 'court_name_ar', c.name_ar,
             'start_at', w.start_at, 'end_at', w.end_at,
             'held', exists (select 1 from reservations r
                              where r.protocol_run_id = v_run.id and r.block_purpose = 'event'
                                and r.court_id = w.court_id and r.start_at = w.start_at and r.end_at = w.end_at
                                and r.status in ('pending', 'confirmed', 'arrived')),
             'in_the_way', coalesce((
               select jsonb_agg(jsonb_build_object('kind', r.kind, 'start_at', r.start_at, 'end_at', r.end_at,
                                                   'name', nullif(btrim(r.guest_name), ''))
                                order by r.start_at, r.id)
                 from reservations r
                where r.court_id = w.court_id
                  and r.status in ('pending', 'confirmed', 'arrived')
                  and app.hold_is_live(r)
                  and r.protocol_run_id is distinct from v_run.id
                  and r.period && tstzrange(w.start_at, w.end_at, '[)')), '[]'::jsonb))
           order by w.start_at, c.sort_order, c.id, w.end_at)
      from app.tournament_plan_windows(app.tournament_run_plan(v_run.id)) w
      join courts c on c.id = w.court_id), '[]'::jsonb));
end $tournament_court_holds_0471$;

comment on function app.tournament_court_holds(uuid) is
  'tournament_plan_holds (0471). Managers and the owner at the run''s branch, and whoever started the run (FORBIDDEN otherwise, PROTOCOL_NOT_FOUND for another branch''s or another kind): {windows: [{court_id, court_name_en, court_name_ar, start_at, end_at, held, in_the_way: [{kind, start_at, end_at, name}]}]}, one row per court and window of the latest plan. A window neither held nor in the way of anything was left for a waiting open match or an offline branch, or the plan was turned down.';

revoke all on function app.tournament_court_holds(uuid) from public, anon;
grant execute on function app.tournament_court_holds(uuid) to authenticated;

-- ===========================================================================
-- 7. Plans already waiting hold their courts too. One that fails is left as it
--    is: its courts are blocked at the courts step, as before.
-- ===========================================================================
do $hold_waiting_plans_0471$
declare
  v_r record;
begin
  for v_r in
    select r.id, r.venue_id, r.started_by
      from protocol_runs r
      join protocol_run_steps p on p.run_id = r.id and p.step_key = 'plan' and p.status in ('submitted', 'passed')
     where r.kind = 'tournament' and r.status = 'active'
       and exists (select 1 from protocol_run_steps c
                    where c.run_id = r.id and c.step_key = 'courts' and c.status in ('waiting', 'open'))
       -- A feasibility that was turned down holds nothing until it is sent again.
       and not exists (select 1 from protocol_run_steps f
                        where f.run_id = r.id and f.step_key = 'feasibility' and f.status = 'open' and f.round > 1)
     order by r.id
       for update of r
  loop
    begin
      perform set_config('app.venue_id', v_r.venue_id::text, true);
      perform app.tournament_hold_courts(v_r.id, app.tournament_run_plan(v_r.id), v_r.started_by);
    exception when others then
      raise notice 'run % not held: %', v_r.id, sqlerrm;
    end;
  end loop;
  perform set_config('app.venue_id', '', true);
end $hold_waiting_plans_0471$;
