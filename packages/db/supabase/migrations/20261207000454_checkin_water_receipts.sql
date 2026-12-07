-- ===========================================================================
-- 0454 — water on check-in and a driver's receipt (Majed, 2026-12-07).
--
-- A. Every padel booking includes 4 water bottles. They leave the café store
--    automatically, but ONLY once the booking's time has come AND the desk
--    has marked the players arrived. Nothing is taken when the booking is
--    made, nor when its start time simply passes.
--    1. reservations.arrived_at — stamped by the BEFORE trigger
--       reservations_arrived_at whenever a row's status becomes 'arrived'
--       (mark_reservation and every other path), so no writer is re-issued.
--    2. reservations.water_deducted_at — once per booking.
--    3. venue_settings.checkin_water_ingredient_id / checkin_water_qty
--       (default 4): which stock item is the bottle, per branch, set by
--       app.set_checkin_water (manager, owner). No item set = nothing taken.
--    4. app.checkin_water_sweep() — service role, cron tp_checkin_water every
--       2 minutes (even minutes; tests/cron-load.test.ts keeps every minute
--       at five jobs or fewer). For each booking arrived in the last two days,
--       started, not yet deducted: consume_fefo_at('cafe', item, qty,
--       'checkin_water', reason 'reservation:<id>') then stamps
--       water_deducted_at. A separate transaction from the check-in on
--       purpose: the lock order puts stock_batches before reservations, and
--       mark_reservation already holds the reservation. So the water leaves
--       within two minutes of the later of the start and the check-in. One
--       bad booking is reported to app.monitor (0402) and retried.
--    The new movement type is 0453's.
--
-- B. app.record_purchase — re-issued from
--    20260925000166_shopping_purchases.sql:398. A driver can no longer save
--    a purchase without its receipt photo: RECEIPT_REQUIRED (hint
--    receipt_path). A manager or the owner may still (not is_staff of the
--    guard's other roles, the 0404 form). Everything else verbatim.
-- ===========================================================================
set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- A1–A2. The two stamps.
-- ---------------------------------------------------------------------------
alter table reservations add column if not exists arrived_at timestamptz;
alter table reservations add column if not exists water_deducted_at timestamptz;

comment on column reservations.arrived_at is
  '0454: when the desk marked the players arrived (trigger reservations_arrived_at). The water a booking includes leaves stock only after this and the start time.';
comment on column reservations.water_deducted_at is
  '0454: when app.checkin_water_sweep took the booking''s included water from the café store; once per booking.';

create or replace function app.trg_reservation_arrived_at()
returns trigger
language plpgsql security definer set search_path = public as $trg_reservation_arrived_at_0454$
begin
  if new.status = 'arrived' and old.status is distinct from 'arrived' then
    new.arrived_at := coalesce(new.arrived_at, now());
  end if;
  return new;
end $trg_reservation_arrived_at_0454$;

revoke all on function app.trg_reservation_arrived_at() from public, anon, authenticated;

drop trigger if exists reservations_arrived_at on reservations;
create trigger reservations_arrived_at
  before update of status on reservations
  for each row execute function app.trg_reservation_arrived_at();

-- ---------------------------------------------------------------------------
-- A3. The per-branch setting.
-- ---------------------------------------------------------------------------
alter table venue_settings add column if not exists checkin_water_ingredient_id uuid;
alter table venue_settings add column if not exists checkin_water_qty int not null default 4;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'venue_settings_checkin_water_qty_chk'
                    and conrelid = 'public.venue_settings'::regclass) then
    alter table venue_settings
      add constraint venue_settings_checkin_water_qty_chk
      check (checkin_water_qty between 1 and 24) not valid;
  end if;
end $$;
alter table venue_settings validate constraint venue_settings_checkin_water_qty_chk;

grant select (checkin_water_ingredient_id, checkin_water_qty) on public.venue_settings to authenticated;

comment on column venue_settings.checkin_water_ingredient_id is
  '0454: the stock item (ingredients.id, this branch) a padel booking''s included water is taken as; NULL = none taken.';
comment on column venue_settings.checkin_water_qty is
  '0454: how many are taken per booking on check-in (default 4).';

create or replace function app.set_checkin_water(
  p_venue_id      uuid,
  p_ingredient_id uuid,
  p_qty           int default 4
) returns jsonb
language plpgsql security definer set search_path = public as $set_checkin_water_0454$
declare
  v_venue  uuid := coalesce(p_venue_id, app.current_venue());
  v_before jsonb;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_venue is null or not app.is_staff_at(v_venue, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);
  if p_ingredient_id is not null
     and not exists (select 1 from ingredients i
                      where i.id = p_ingredient_id and i.venue_id = v_venue and i.is_active) then
    raise exception 'INGREDIENT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_qty is null or p_qty < 1 or p_qty > 24 then
    raise exception 'INVALID_QTY' using errcode = 'P0001', hint = '1 to 24';
  end if;

  select jsonb_build_object('ingredient_id', checkin_water_ingredient_id, 'qty', checkin_water_qty)
    into v_before from venue_settings where venue_id = v_venue for update;
  update venue_settings
     set checkin_water_ingredient_id = p_ingredient_id,
         checkin_water_qty = p_qty
   where venue_id = v_venue;

  perform app.write_audit('venue.checkin_water', 'venue_settings', v_venue::text, v_before,
                          jsonb_build_object('ingredient_id', p_ingredient_id, 'qty', p_qty));
  return jsonb_build_object('ingredient_id', p_ingredient_id, 'qty', p_qty);
end $set_checkin_water_0454$;

comment on function app.set_checkin_water(uuid, uuid, int) is
  '0454: manager or owner of the branch. Which stock item a padel booking''s included water is and how many (1..24, default 4) leave the café store once the booking has started and its players are marked arrived; NULL item = none. INGREDIENT_NOT_FOUND, INVALID_QTY, FORBIDDEN. Audit venue.checkin_water.';

revoke all on function app.set_checkin_water(uuid, uuid, int) from public, anon;
grant execute on function app.set_checkin_water(uuid, uuid, int) to authenticated;

-- ---------------------------------------------------------------------------
-- A4. The sweep.
-- ---------------------------------------------------------------------------
create or replace function app.checkin_water_sweep()
returns jsonb
language plpgsql security definer set search_path = public as $checkin_water_sweep_0454$
declare
  r        record;
  v_n      int := 0;
  v_errors int := 0;
begin
  -- One sweep at a time (a leaf lock, never waited on).
  if not pg_try_advisory_xact_lock(hashtextextended('checkin_water_sweep', 0)) then
    return jsonb_build_object('skipped', true);
  end if;

  for r in
    select res.id, res.venue_id, vs.checkin_water_ingredient_id as ing, vs.checkin_water_qty as qty
      from reservations res
      join venue_settings vs on vs.venue_id = res.venue_id
     where res.arrived_at is not null
       and res.water_deducted_at is null
       and res.kind = 'booking'
       and res.status in ('arrived','completed')
       and res.start_at <= now()
       and res.arrived_at > now() - interval '2 days'
       and vs.checkin_water_ingredient_id is not null
     order by res.start_at, res.id
     limit 200
  loop
    begin
      perform set_config('app.venue_id', r.venue_id::text, true);
      perform app.consume_fefo_at('cafe', r.ing, r.qty, 'checkin_water',
                                  null, null, null, null, 'reservation:' || r.id::text);
      update reservations set water_deducted_at = now()
       where id = r.id and water_deducted_at is null;
      v_n := v_n + 1;
    exception when others then
      v_errors := v_errors + 1;
      raise warning 'checkin_water_sweep: booking % left for the next run: % (%)', r.id, sqlerrm, sqlstate;
      perform app.monitor('cron', 'error', 'checkin_water_sweep_failed',
        format('checkin_water_sweep: booking %s left for the next run: %s (%s)', r.id, sqlerrm, sqlstate),
        jsonb_build_object('reservation_id', r.id, 'venue_id', r.venue_id, 'sqlstate', sqlstate));
    end;
  end loop;
  return jsonb_build_object('deducted', v_n, 'errors', v_errors);
end $checkin_water_sweep_0454$;

comment on function app.checkin_water_sweep() is
  '0454: service role (cron tp_checkin_water, every 2 minutes). Takes each started booking''s included water (venue_settings.checkin_water_*) from the café store once its players are marked arrived: movement checkin_water, reason reservation:<id>, then reservations.water_deducted_at. At most 200 a run, arrivals of the last two days; a failure is reported to app.monitor and retried.';

revoke all on function app.checkin_water_sweep() from public, anon, authenticated;
grant execute on function app.checkin_water_sweep() to service_role;

do $$
begin
  perform app.ensure_cron('tp_checkin_water', '*/2 * * * *', 'select app.checkin_water_sweep();');
end $$;

-- ---------------------------------------------------------------------------
-- B. record_purchase — re-issued from 20260925000166_shopping_purchases.sql:398.
-- ---------------------------------------------------------------------------
create or replace function app.record_purchase(
  p_venue_id        uuid,
  p_lines           jsonb,
  p_total_iqd       bigint,
  p_shop            text,
  p_receipt_path    text,
  p_bought_at       timestamptz default now(),
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $record_purchase_0454$
declare
  c_uuid    constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_venue   uuid;
  v_replay  jsonb;
  v_shop    text := nullif(btrim(coalesce(p_shop, '')), '');
  v_receipt text := nullif(btrim(coalesce(p_receipt_path, '')), '');
  v_at      timestamptz := coalesce(p_bought_at, now());
  v_id      uuid;
  v_el      jsonb;
  v_item    shopping_items%rowtype;
  v_ing     uuid;
  v_label   text;
  v_qty     numeric;
  v_price   numeric;
  v_n       int := 0;
  v_bought  int := 0;
  v_result  jsonb;
begin
  if not app.is_staff('driver','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not (v_venue = any(app.staff_venue_ids()) and app.is_staff_at(v_venue, 'driver','manager','owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  -- Claimed before the list lines are checked: a retried save finds them
  -- bought by its own first attempt and must get that result, not
  -- SHOPPING_ITEM_NOT_OPEN.
  v_replay := app.claim_replay(p_idempotency_key, 'record_purchase');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
     or jsonb_array_length(p_lines) not between 1 and 40 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
  end if;
  if p_total_iqd is null or p_total_iqd < 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'total_iqd';
  end if;
  if length(v_shop) > 80 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'shop';
  end if;
  if v_at > now() + interval '5 minutes' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'bought_at';
  end if;

  insert into purchases (venue_id, staff_id, bought_at, shop_name, total_iqd, receipt_path)
  values (v_venue, auth.uid(), v_at, v_shop, p_total_iqd, v_receipt)
  returning id into v_id;

  for v_el in select e from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_el) <> 'object' then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
    end if;
    if coalesce(jsonb_typeof(v_el->'qty'), 'null') <> 'number' then
      raise exception 'INVALID_QTY' using errcode = 'P0001';
    end if;
    v_qty := (v_el->>'qty')::numeric;
    if round(v_qty, 3) <= 0 or v_qty >= 1000000000 then
      raise exception 'INVALID_QTY' using errcode = 'P0001';
    end if;
    if coalesce(jsonb_typeof(v_el->'price_iqd'), 'null') <> 'number' then
      raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'price_iqd';
    end if;
    v_price := (v_el->>'price_iqd')::numeric;
    if v_price < 0 or v_price <> trunc(v_price) or v_price > 9000000000000000 then
      raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'price_iqd';
    end if;

    v_ing   := null;
    v_label := nullif(btrim(coalesce(v_el->>'label', '')), '');
    v_item  := null;
    if nullif(v_el->>'shopping_item_id', '') is not null then
      if (v_el->>'shopping_item_id') !~ c_uuid then
        raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'shopping_item_id';
      end if;
      select * into v_item from shopping_items
       where id = (v_el->>'shopping_item_id')::uuid and venue_id = v_venue
       for update;
      if not found or v_item.status <> 'open' then
        raise exception 'SHOPPING_ITEM_NOT_OPEN' using errcode = 'P0001';
      end if;
      v_ing   := v_item.ingredient_id;
      v_label := coalesce(v_label, v_item.label);
    end if;
    if nullif(v_el->>'ingredient_id', '') is not null then
      if (v_el->>'ingredient_id') !~ c_uuid then
        raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'ingredient_id';
      end if;
      v_ing := (v_el->>'ingredient_id')::uuid;
    end if;
    if v_ing is not null
       and not exists (select 1 from ingredients i where i.id = v_ing and i.venue_id = v_venue and i.is_active) then
      raise exception 'INGREDIENT_NOT_FOUND' using errcode = 'P0001';
    end if;
    if v_ing is null and v_label is null then
      raise exception 'SHOPPING_LABEL_REQUIRED' using errcode = 'P0001';
    end if;
    if length(v_label) > 80 then
      raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'label';
    end if;

    insert into purchase_lines (purchase_id, shopping_item_id, ingredient_id, label, qty, price_iqd)
    values (v_id, v_item.id, v_ing, v_label, round(v_qty, 3), v_price::bigint);
    v_n := v_n + 1;

    if v_item.id is not null then
      update shopping_items set status = 'bought', purchase_id = v_id where id = v_item.id;
      v_bought := v_bought + 1;
    end if;
  end loop;

  -- 0454 (after the lines, so a bad line still names itself):
  -- a driver's purchase carries its receipt photo. A manager or the
  -- owner recording one by hand may still save without (a lost paper is
  -- theirs to account for); the limit tests the guard's other roles (0404).
  if v_receipt is null and not app.is_staff('manager','owner') then
    raise exception 'RECEIPT_REQUIRED' using errcode = 'P0001', hint = 'receipt_path';
  end if;
  if v_receipt is not null then
    perform app.claim_staff_media(array[v_receipt], v_venue, array['receipts'], 'purchase:' || v_id::text);
  end if;

  perform app.write_audit('purchase.record', 'purchase', v_id::text, null,
                          jsonb_build_object('lines', v_n, 'from_list', v_bought,
                                             'total_iqd', p_total_iqd, 'receipt', v_receipt is not null));

  perform app.notify_staff(
    app.staff_ids_with_roles(v_venue, array['manager']::staff_role[]),
    'staff_task',
    jsonb_build_object('route', 'staff', 'title_key', 'purchase_to_receive', 'params', '{}'::jsonb));

  v_result := jsonb_build_object('purchase_id', v_id);
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $record_purchase_0454$;

comment on function app.record_purchase(uuid, jsonb, bigint, text, text, timestamptz, text) is
  'shopping_purchases (§2.15), 0454. The driver and MGMT at the venue: records one purchase, p_lines [{shopping_item_id?, ingredient_id?, label?, qty, price_iqd}] (1 to 40; a stock line''s qty in the ingredient''s base unit), the total paid, the shop (at most 80) and the receipt photo (a receipts slot of the caller, claimed as purchase:<id>; required unless the caller is a manager or the owner: RECEIPT_REQUIRED). Marks the list''s lines bought and tells the venue''s managers (staff_task / purchase_to_receive). Never touches the till, the drawer or day close. Returns {purchase_id}. Idempotent by key. SHOPPING_ITEM_NOT_OPEN, INGREDIENT_NOT_FOUND, SHOPPING_LABEL_REQUIRED, INVALID_QTY, INVALID_AMOUNT, INVALID_ARGUMENT (lines, bought_at), PHOTO_PATH_INVALID, TEXT_TOO_LONG, RECEIPT_REQUIRED. Audit purchase.record.';

revoke all on function app.record_purchase(uuid, jsonb, bigint, text, text, timestamptz, text) from public, anon;
grant execute on function app.record_purchase(uuid, jsonb, bigint, text, text, timestamptz, text) to authenticated;
