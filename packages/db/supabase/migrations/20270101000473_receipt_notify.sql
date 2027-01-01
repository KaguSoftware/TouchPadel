-- 0473_receipt_notify — Majed 2026-12-29: a receipt photographed on the phone
-- waited on Goods in until a manager happened to look there.
--
-- WHAT CHANGES. The first time a phone receipt's reading ends, read or not, the
-- branch's managers get one push (staff_task, title_key receipt_to_check,
-- route staff), as they do for a driver's purchase (0166). A reading that
-- failed tells them too: the paper still has to be typed in. The person who
-- photographed it is not told, and a second reading tells nobody again.
--   * supplier_receipts.told_at; app.receipt_tell_managers (internal).
--   * app.receipt_store_reading and app.receipt_fail_reading (0240 no longer)
--     call it; app.notify_staff (0363 no longer) takes the new key, with
--     _shared/staff-push.json and send-push/staffStrings.ts.
--
-- DEPLOY ORDER. send-push first: an unknown title_key is terminal there.
--
-- covered by packages/db/tests/receipt-payment.test.ts and staff-push.test.ts.

set lock_timeout = '3s';
set statement_timeout = '60s';

alter table supplier_receipts add column if not exists told_at timestamptz;
comment on column supplier_receipts.told_at is
  'When the managers were told this phone receipt is waiting (0473); once per receipt.';

-- ---------------------------------------------------------------------------
-- 1. app.notify_staff — one more title key.
-- ---------------------------------------------------------------------------
create or replace function app.notify_staff(p_staff_ids uuid[], p_kind text, p_payload jsonb, p_dedupe text default null) returns integer
language plpgsql SECURITY DEFINER set search_path = public as $notify_staff_0473$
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
    'decision_waiting', 'receipt_to_check'];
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
end $notify_staff_0473$;

comment on function app.notify_staff(uuid[], text, jsonb, text) is
  'staff_push (§2.4, §2.21), re-issued by staff_push_keys (§2.24.1), staff_push_keys_wave5, match_guest_rpcs (0261, match_report_new), loyalty_earn_redeem (0308, loyalty_gift), staff_screenshot_report (0313, screenshot_taken), shop_price_watch (0322, shop_price_changed), checklist_schedules (0323, checklist_due and checklist_overdue), reward_wages (0333, reward_unlocked and the route staff-rewards), marketing_plan (0362, plan_submitted, plan_approved and plan_changes), protocol_watch (0363, step_passed, run_done, run_withdrawn, run_scheduled and decision_waiting) and receipt_notify (0473, receipt_to_check). Internal: queues one notification_outbox row per recipient (profile_id = staff.id) and nudges send-push. Skips NULLs, inactive staff and the caller; with p_dedupe, a recipient who got the same dedupe value in the last 15 minutes. INVALID_ARGUMENT for a kind, title_key or route outside _shared/staff-push.json, or a payload key outside {route, id, title_key, params, dedupe} / params key outside {step, title, name}. Returns the rows queued.';
revoke all on function app.notify_staff(uuid[], text, jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. app.receipt_tell_managers — internal, once per phone receipt.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_tell_managers(p_id uuid) returns void
language plpgsql security definer set search_path = public as $receipt_tell_managers_0473$
declare
  v_venue uuid;
  v_by    uuid;
begin
  update supplier_receipts
     set told_at = now()
   where id = p_id and source = 'phone' and told_at is null
     and status in ('uploaded', 'read', 'failed')
  returning venue_id, uploaded_by into v_venue, v_by;
  if v_venue is null then
    return;
  end if;
  perform app.notify_staff(
    array_remove(app.staff_ids_with_roles(v_venue, array['manager']::staff_role[]), v_by),
    'staff_task',
    jsonb_build_object('route', 'staff', 'title_key', 'receipt_to_check', 'params', '{}'::jsonb));
end $receipt_tell_managers_0473$;

comment on function app.receipt_tell_managers(uuid) is
  'receipt_notify (0473). Internal: tells the branch''s managers (staff_task / receipt_to_check), but not the uploader, that a phone receipt waits on Goods in, the first time a reading of it ends. Reached through receipt_store_reading and receipt_fail_reading.';
revoke all on function app.receipt_tell_managers(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The two ends of a reading.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_store_reading(p_id uuid, p_reading jsonb, p_model text, p_token uuid default null) returns jsonb
language plpgsql SECURITY DEFINER set search_path = public, extensions as $receipt_store_reading_0473$
declare
  c_flags    constant text[] := array['ARITHMETIC','NO_PRICE','TOTAL_MISMATCH','UNCLEAR','SMALL_AMOUNT','TRUNCATED'];
  v_r        supplier_receipts%rowtype;
  v_line     jsonb;
  v_no       int := 0;
  v_text     text;
  v_qty      numeric;
  v_unit     numeric;
  v_ltot     numeric;
  v_total    numeric := app.scan_num(p_reading->'total_iqd');
  v_date     date := app.scan_date(p_reading->>'receipt_date');
  v_sname    text := left(nullif(btrim(coalesce(p_reading->>'supplier_name', '')), ''), 120);
  v_supplier uuid;
  v_matched  int;
begin
  select * into v_r from supplier_receipts where id = p_id for update;
  if not found then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_r.status <> 'reading' then
    raise exception 'RECEIPT_NOT_READING' using errcode = 'P0001';
  end if;
  if p_token is not null and v_r.reading_token is distinct from p_token then
    raise exception 'READING_SUPERSEDED' using errcode = 'P0001';
  end if;
  if p_reading is null or jsonb_typeof(p_reading) <> 'object'
     or jsonb_typeof(p_reading->'lines') is distinct from 'array' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'reading';
  end if;

  delete from supplier_receipt_lines where receipt_id = p_id;

  for v_line in select e from jsonb_array_elements(p_reading->'lines') e limit 200 loop
    continue when jsonb_typeof(v_line) <> 'object';
    v_text := left(nullif(btrim(coalesce(v_line->>'text', '')), ''), 200);
    continue when v_text is null;
    v_no := v_no + 1;
    v_qty  := round(app.scan_num(v_line->'qty'), 3);
    v_unit := app.scan_num(v_line->'unit_price_iqd');
    v_ltot := app.scan_num(v_line->'line_total_iqd');
    insert into supplier_receipt_lines (receipt_id, line_no, text_read, qty_read, unit_read,
                                        unit_price_iqd_read, line_total_iqd_read, expiry_read, flags)
    values (p_id, v_no, v_text,
            case when v_qty > 0 and v_qty < 1000000000 then v_qty end,
            left(nullif(btrim(coalesce(v_line->>'unit', '')), ''), 20),
            case when v_unit between 0 and 10000000000 then round(v_unit)::bigint end,
            case when v_ltot between 0 and 10000000000 then round(v_ltot)::bigint end,
            app.scan_date(v_line->>'expiry_date'),
            coalesce((select array_agg(distinct f) from jsonb_array_elements_text(
                        case when jsonb_typeof(v_line->'flags') = 'array' then v_line->'flags' else '[]'::jsonb end) f
                       where f = any(c_flags)),
                     '{}'));
  end loop;

  -- The supplier, when the name read is close to one of the branch's.
  if v_sname is not null then
    select s.id into v_supplier
      from suppliers s
     where s.venue_id = v_r.venue_id and s.is_active
       and similarity(app.search_norm(s.name), app.search_norm(v_sname)) >= 0.5
     order by similarity(app.search_norm(s.name), app.search_norm(v_sname)) desc, s.id
     limit 1;
  end if;

  update supplier_receipts
     set status             = 'read',
         read_at            = now(),
         error_code         = null,
         model              = left(nullif(btrim(coalesce(p_model, '')), ''), 100),
         supplier_name_read = v_sname,
         supplier_id        = coalesce(v_supplier, supplier_id),
         receipt_date       = case when v_date <= current_date + 1 then v_date end,
         total_iqd_read     = case when v_total between 0 and 10000000000 then round(v_total)::bigint end
   where id = p_id;

  v_matched := app.match_receipt_lines(p_id);

  -- Logged at the receipt's branch (the service role has no station).
  perform set_config('app.venue_id', v_r.venue_id::text, true);
  perform app.write_audit('receipt.read', 'supplier_receipts', p_id::text, null,
                          jsonb_build_object('lines', v_no, 'matched', v_matched,
                                             'model', left(nullif(btrim(coalesce(p_model, '')), ''), 100)));
  perform app.receipt_tell_managers(p_id);
  return jsonb_build_object('id', p_id, 'lines', v_no, 'matched', v_matched);
end $receipt_store_reading_0473$;

comment on function app.receipt_store_reading(uuid, jsonb, text, uuid) is
  'receipt_scan (0237), re-issued by scan_hardening (0240) and receipt_notify (0473). Service role (receipt-scan): replaces a reading receipt''s lines with {supplier_name?, receipt_date?, total_iqd?, lines: [{text, qty?, unit?, unit_price_iqd?, line_total_iqd?, expiry_date?, flags?}]} (at most 200 lines; empty text skipped; a field of the wrong type, a date that is not a day, a receipt date after tomorrow and unknown flags are dropped), guesses the supplier from the name (similarity at least 0.5), matches the lines, sets status read and tells the managers once (a phone receipt). p_token is the lease from receipt_begin_reading. Returns {id, lines, matched}. RECEIPT_NOT_FOUND, RECEIPT_NOT_READING, READING_SUPERSEDED, INVALID_ARGUMENT (hint reading).';
revoke all on function app.receipt_store_reading(uuid, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function app.receipt_store_reading(uuid, jsonb, text, uuid) to service_role;

create or replace function app.receipt_fail_reading(p_id uuid, p_code text, p_status text default 'failed', p_token uuid default null) returns void
language plpgsql SECURITY DEFINER set search_path = public as $receipt_fail_reading_0473$
declare
  v_venue uuid;
  v_new   text;
  v_code  text := left(coalesce(nullif(btrim(p_code), ''), 'UPSTREAM'), 60);
begin
  if p_status is null or p_status not in ('uploaded','failed') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'status';
  end if;
  update supplier_receipts
     set status = case when read_at is not null then 'read' else p_status end,
         error_code = v_code
   where id = p_id and status = 'reading'
     and (p_token is null or reading_token = p_token)
  returning venue_id, status into v_venue, v_new;
  if v_venue is not null then
    if p_status = 'uploaded' and p_token is not null then
      delete from scan_reads where id = p_token;
    end if;
    perform set_config('app.venue_id', v_venue::text, true);
    perform app.write_audit('receipt.read_failed', 'supplier_receipts', p_id::text, null,
                            jsonb_build_object('code', v_code, 'status', v_new));
    perform app.receipt_tell_managers(p_id);
  end if;
end $receipt_fail_reading_0473$;

comment on function app.receipt_fail_reading(uuid, text, text, uuid) is
  'receipt_scan (0237), re-issued by scan_hardening (0240) and receipt_notify (0473). Service role (receipt-scan): ends a reading that stored no lines, with a code (see supplier_receipts.error_code): uploaded when nothing was tried (no model, budget spent; the reading is not counted), failed when the model could not read it; a receipt read before goes back to read with its earlier lines. Only the reading holding p_token (when given) is ended; a receipt no longer reading is left alone. The managers are told once that a phone receipt waits. INVALID_ARGUMENT (hint status). Audit receipt.read_failed.';
revoke all on function app.receipt_fail_reading(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function app.receipt_fail_reading(uuid, text, text, uuid) to service_role;
