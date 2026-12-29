-- 0464_assistant_action_notice — Majed 2026-12-29: "we allow him fully. And then
-- it would mention to the owner, and that is enough."
--
-- WHAT CHANGES. When a manager confirms an action in the assistant and it ran,
--   * the audit log keeps one row `assistant.action` naming the action and what
--     the card said, beside the rows the action's own functions already write;
--   * the owners get one push (staff_info / assistant_action): who, never what
--     or how much, as every staff push. Several actions within 15 minutes are
--     one push; every one of them is in the audit log.
-- An owner's own actions tell nobody (their rows are in the log already).
--
-- app.assistant_action_done reads the card from the stored message, which only
-- the service role writes (0329): a caller can neither invent an action nor
-- name someone else's, and a second call for the same card does nothing.
--
-- This file now HOLDS app.notify_staff (0461 no longer). DEPLOY ORDER.
-- send-push first: an unknown title_key is terminal there.
--
-- covered by packages/db/tests/assistant-manager.test.ts and staff-push-keys.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. app.notify_staff — one more title key.
-- ---------------------------------------------------------------------------
create or replace function app.notify_staff(p_staff_ids uuid[], p_kind text, p_payload jsonb, p_dedupe text default null) returns integer
language plpgsql security definer set search_path = public as $notify_staff_0464$
declare
  c_kinds      constant text[] := array['staff_task', 'staff_decide', 'staff_decided', 'staff_info'];
  c_title_keys constant text[] := array[
    'step_open', 'step_submitted', 'step_approved', 'step_sent_back', 'step_stopped',
    'run_stopped', 'run_live', 'launch_not_ready', 'apply_not_ready', 'review_ready',
    'request_submitted', 'request_approved', 'request_rejected', 'shopping_new',
    'purchase_to_receive', 'idea_submitted', 'idea_started', 'idea_declined',
    'teaching_new', 'recipe_change_submitted', 'recipe_change_approved',
    'recipe_change_declined', 'shopping_to_approve', 'shopping_declined',
    'marketing_request_new', 'marketing_request_answered', 'deduction_proposed',
    'deduction_approved', 'deduction_declined', 'deduction_recorded',
    'incident_reported', 'incident_reviewed', 'content_submitted', 'content_approved',
    'content_changes', 'content_declined', 'waiter_call_new', 'match_report_new',
    'loyalty_gift', 'screenshot_taken', 'shop_price_changed', 'checklist_due',
    'checklist_overdue', 'reward_unlocked', 'plan_submitted', 'plan_approved',
    'plan_changes', 'step_passed', 'run_done', 'run_withdrawn', 'run_scheduled',
    'decision_waiting', 'receipt_to_check', 'assistant_action'];
  c_routes     constant text[] := array[
    'staff', 'staff-step', 'staff-run', 'staff-request', 'staff-shopping',
    'staff-checklist', 'staff-notes', 'staff-rewards'];
  v_payload jsonb;
  v_dedupe  text := nullif(btrim(p_dedupe), '');
  v_count   int;
begin
  if p_kind is null or not (p_kind = any(c_kinds)) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'kind';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'payload';
  end if;
  if not coalesce(p_payload->>'title_key' = any(c_title_keys), false) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'title_key';
  end if;
  if not coalesce(p_payload->>'route' = any(c_routes), false) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'route';
  end if;
  -- The shape is closed, so no caller can put money, a phone number or a
  -- candidate name on a lock screen by adding a key.
  if exists (select 1 from jsonb_object_keys(p_payload) k
              where k not in ('route', 'id', 'title_key', 'params', 'dedupe')) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'payload';
  end if;
  if p_payload ? 'params' and p_payload->'params' <> 'null'::jsonb then
    if jsonb_typeof(p_payload->'params') <> 'object'
       or exists (select 1 from jsonb_object_keys(p_payload->'params') k
                   where k not in ('step', 'title', 'name')) then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'params';
    end if;
  end if;

  v_payload := (p_payload - 'dedupe')
            || case when v_dedupe is null then '{}'::jsonb
                    else jsonb_build_object('dedupe', v_dedupe) end;

  insert into notification_outbox (profile_id, kind, payload)
  select s.id, p_kind, v_payload
    from staff s
    join profiles p on p.id = s.id
   where s.id = any(coalesce(p_staff_ids, '{}'::uuid[]))
     and s.is_active
     and s.id is distinct from auth.uid()
     and (v_dedupe is null
          or not exists (select 1 from notification_outbox o
                          where o.profile_id = s.id
                            and o.payload->>'dedupe' = v_dedupe
                            and o.created_at > now() - interval '15 minutes'));
  get diagnostics v_count = row_count;

  perform app.push_nudge();
  return v_count;
end $notify_staff_0464$;

comment on function app.notify_staff(uuid[], text, jsonb, text) is
  'staff_push (§2.4, §2.21), re-issued by staff_push_keys (§2.24.1), staff_push_keys_wave5, match_guest_rpcs (0261, match_report_new), loyalty_earn_redeem (0308, loyalty_gift), staff_screenshot_report (0313, screenshot_taken), shop_price_watch (0322, shop_price_changed), checklist_schedules (0323, checklist_due and checklist_overdue), reward_wages (0333, reward_unlocked and the route staff-rewards), marketing_plan (0362, plan_submitted, plan_approved and plan_changes), protocol_watch (0363, step_passed, run_done, run_withdrawn, run_scheduled and decision_waiting), receipt_notify (0461, receipt_to_check) and assistant_action_notice (0464, assistant_action). Internal: queues one notification_outbox row per recipient (profile_id = staff.id) and nudges send-push. Skips NULLs, inactive staff and the caller; with p_dedupe, a recipient who got the same dedupe value in the last 15 minutes. INVALID_ARGUMENT for a kind, title_key or route outside _shared/staff-push.json, or a payload key outside {route, id, title_key, params, dedupe} / params key outside {step, title, name}. Returns the rows queued.';
revoke all on function app.notify_staff(uuid[], text, jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. app.assistant_action_done — the edge function's last call, as the caller.
-- ---------------------------------------------------------------------------
create or replace function app.assistant_action_done(p_message_id uuid, p_proposal_id uuid) returns boolean
language plpgsql security definer set search_path = public as $assistant_action_done_0464$
declare
  v_uid  uuid := auth.uid();
  v_card jsonb;
  v_done int;
begin
  if not app.assistant_user() then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_message_id is null or p_proposal_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_message_id, p_proposal_id';
  end if;

  -- The caller's own chat only; the row lock makes two calls take turns.
  select s.item -> 'action' into v_card
    from assistant_messages m
    join assistant_conversations c on c.id = m.conversation_id and c.owner_id = v_uid
    cross join lateral jsonb_array_elements(case when jsonb_typeof(m.sources) = 'array' then m.sources else '[]'::jsonb end) s(item)
   where m.id = p_message_id
     and s.item -> 'action' ->> 'id' = p_proposal_id::text
     for update of m;
  if v_card is null then
    raise exception 'ASSISTANT_MESSAGE_NOT_FOUND' using errcode = 'P0001';
  end if;

  if app.is_staff('owner') then
    return false;
  end if;
  -- Nothing to tell when nothing changed: a card not run, or refused at its first step.
  v_done := coalesce((v_card #>> '{result,steps_done}')::int, 0);
  if v_card ->> 'status' not in ('done', 'failed') or v_done = 0 then
    return false;
  end if;
  if exists (select 1 from audit_log l
              where l.action = 'assistant.action' and l.entity_id = p_proposal_id::text) then
    return false;
  end if;

  perform app.write_audit('assistant.action', 'assistant_messages', p_proposal_id::text, null,
    -- As the owner reads it on the Audit log page: a sentence, not the card's JSON.
    jsonb_build_object('action', v_card ->> 'title_en',
                       'action_ar', v_card ->> 'title_ar',
                       'details', (select string_agg((l.line ->> 'label') || ': ' || (l.line ->> 'value'), ' · ' order by l.n)
                                     from jsonb_array_elements(coalesce(v_card -> 'lines', '[]'::jsonb)) with ordinality l(line, n)),
                       'finished', v_card ->> 'status' = 'done'),
    null, null);

  perform app.notify_staff(
    app.staff_ids_with_roles(null, array['owner']::staff_role[]),
    'staff_info',
    jsonb_build_object('route', 'staff', 'id', null, 'title_key', 'assistant_action',
                       'params', jsonb_build_object('name', (select s.display_name from staff s where s.id = v_uid))),
    'assistant_action:' || v_uid::text);
  return true;
end
$assistant_action_done_0464$;

comment on function app.assistant_action_done(uuid, uuid) is
  'assistant_action_notice (0464). Called by the assistant-action edge function after a confirmed action ran, as the caller: for a manager, one audit row (assistant.action, the card''s title and lines) and one push to the owners (15-minute dedupe per manager). True when it told them; false for an owner''s own action, a card that changed nothing, or a second call. ASSISTANT_MESSAGE_NOT_FOUND for a card outside the caller''s own chats.';
revoke all on function app.assistant_action_done(uuid, uuid) from public, anon;
grant execute on function app.assistant_action_done(uuid, uuid) to authenticated;

insert into app.access_area_rpcs (area, rpc) values ('assistant', 'assistant_action_done')
on conflict (rpc, area) do nothing;
