-- ===========================================================================
-- 0456 — the café bill: pay first, then send it; busy tables; a note on every
-- order (Majed, 2026-12-07).
--
-- "after the bill gets payed it should close and system should ask which
-- table to send the stuff or takeaway option, and then if a table is selected,
-- selected table should be busy. The related staff can select the tables empty
-- later." / "a notes field so staff can attach custom notes to every order
-- placed in the system ... visible in the account of related staff".
--
-- 1. cafe_tables.occupied_since / occupied_tab_id — a table is busy from the
--    moment a paid order is sent to it until someone marks it empty.
-- 2. app.order_set_delivery — re-issued from
--    20261101000382_branch_isolation.sql:201. Accepts service takeaway (0455;
--    no spot, like pickup) and a SETTLED bill (the till asks where to send it
--    after the payment); a table chosen marks it busy. Every other rule
--    verbatim.
-- 3. app.set_table_free(p_table_id) — NEW. The waiter, the cashier (every
--    barista, 0446), manager and owner at the table's branch mark it empty.
--    Audit table.free. TABLE_NOT_FOUND, VENUE_MISMATCH.
-- 4. orders.note (≤ 500, staff text) — the order's own note, beside the
--    per-line order_items.notes. Written by:
--    app.till_add_items — re-issued from 20261017000351_order_service.sql:43
--      with p_note (6 arguments; the 5-argument version is dropped and the
--      grant re-issued) and service takeaway;
--    app.place_floor_order — re-issued from
--      20260928000251_floor_orders.sql:217 with p_note (6 arguments).
--    Older tills and phones send no note and keep working.
-- 5. app.floor_tables — re-issued from 20260928000251_floor_orders.sql:39:
--    + occupied_since per table and notes [{note, placed_at}] per tab.
-- 6. app.orders_today(p_venue_id, p_mine) — NEW. The open day's orders of
--    the branch with their note, spot, service and lines, newest first, at
--    most 200. p_mine true (default): the orders the caller placed (the
--    waiter, the cashier). p_mine false: every order, for the people who make
--    them and the managers (the bar team, the kitchen team, manager, owner);
--    anyone else asking for all is FORBIDDEN. No money.
-- Lock order unchanged: cafe_tables is unranked (one row, after orders).
-- ===========================================================================
set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Busy tables.
-- ---------------------------------------------------------------------------
alter table cafe_tables add column if not exists occupied_since timestamptz;
alter table cafe_tables add column if not exists occupied_tab_id uuid;

comment on column cafe_tables.occupied_since is
  '0456: busy since a paid order was sent to this table (order_set_delivery); NULL once a staff member marks it empty (set_table_free).';
comment on column cafe_tables.occupied_tab_id is
  '0456: the bill whose order made the table busy (no FK: the mark outlives nothing it needs).';

-- ---------------------------------------------------------------------------
-- 4. The order's note.
-- ---------------------------------------------------------------------------
alter table orders add column if not exists note text;

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'orders_note_len'
                    and conrelid = 'public.orders'::regclass) then
    alter table orders add constraint orders_note_len check (note is null or length(note) <= 500) not valid;
  end if;
end $$;
alter table orders validate constraint orders_note_len;

comment on column orders.note is
  '0456: the order''s own note, typed by the staff member who placed it (till_add_items, place_floor_order); seen by them, the people who make it and the managers (orders_today, floor_tables, the till''s bill).';

-- ---------------------------------------------------------------------------
-- 2. order_set_delivery — re-issued from 20261101000382_branch_isolation.sql:201.
-- ---------------------------------------------------------------------------
create or replace function app.order_set_delivery(
  p_order_id       uuid,
  p_service        text,
  p_table_id       uuid default null,
  p_reservation_id uuid default null,
  p_device_id      text default null
) returns jsonb
language plpgsql security definer set search_path = public as $order_set_delivery_0456$
declare
  v_venue  uuid;
  v_order  orders%rowtype;
  v_before orders%rowtype;
  v_tab    tabs%rowtype;
  v_res    reservations%rowtype;
  v_ticket tickets%rowtype;
begin
  if not app.is_staff('cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := (select o.venue_id from orders o where o.id = p_order_id);
  if v_venue is null then
    raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_venue, 'cashier','manager','owner') then
    raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  if p_service is null or p_service not in ('deliver','pickup','takeaway') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'service';
  end if;
  if p_table_id is not null and p_reservation_id is not null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'one spot';
  end if;
  if p_service in ('pickup','takeaway') and (p_table_id is not null or p_reservation_id is not null) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'a pick up has no spot';
  end if;

  if p_table_id is not null
     and not exists (select 1 from cafe_tables where id = p_table_id and is_active and venue_id = v_venue) then
    raise exception 'TABLE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_reservation_id is not null then
    select * into v_res from reservations where id = p_reservation_id and venue_id = v_venue;
    if not found or v_res.kind not in ('booking','lesson') then
      raise exception 'RESERVATION_NOT_FOUND' using errcode = 'P0001';
    end if;
    if v_res.status not in ('confirmed','arrived') then
      raise exception 'RESERVATION_NOT_LIVE' using errcode = 'P0001', detail = v_res.status::text;
    end if;
  end if;

  select * into v_order from orders where id = p_order_id for update;
  if v_order.status in ('voided','served') then
    raise exception 'ORDER_NOT_FOUND' using errcode = 'P0001', hint = v_order.status::text;
  end if;
  select * into v_tab from tabs where id = v_order.tab_id;
  -- 0456: also once the bill is paid: the till asks where to send it AFTER
  -- the guest pays (pay first, then the table, the counter or takeaway).
  if v_tab.status not in ('open','awaiting_payment','settled') then
    raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
  end if;

  v_before := v_order;
  update orders
     set service                = p_service::order_service,
         deliver_table_id       = p_table_id,
         deliver_reservation_id = p_reservation_id
   where id = p_order_id
   returning * into v_order;

  -- 0456: the table it goes to is busy until the staff mark it empty
  -- (app.set_table_free). Moved off a table, that table keeps its mark:
  -- only a person who sees it empty frees it.
  if p_table_id is not null then
    update cafe_tables
       set occupied_since  = coalesce(occupied_since, now()),
           occupied_tab_id = v_tab.id
     where id = p_table_id;
  end if;

  perform app.write_audit('order.delivery', 'orders', v_order.id::text,
    jsonb_build_object('service', v_before.service, 'deliver_table_id', v_before.deliver_table_id,
                       'deliver_reservation_id', v_before.deliver_reservation_id),
    jsonb_build_object('service', v_order.service, 'deliver_table_id', v_order.deliver_table_id,
                       'deliver_reservation_id', v_order.deliver_reservation_id),
    null, null, p_device_id);

  -- Every board re-reads (KdsBoard invalidates on any kds event): the 0224
  -- payload, unchanged, on the branch's topic (0382, F-27: the literal 'kds'
  -- topic is gone).
  select * into v_ticket from tickets where order_id = v_order.id;
  if found then
    begin
      perform realtime.send(
        jsonb_build_object(
          'ticket_id', v_ticket.id,
          'order_id',  v_ticket.order_id,
          'status',    v_ticket.status,
          'created_at', v_ticket.created_at,
          'target_seconds', v_ticket.target_seconds),
        'ticket_status', 'kds:' || v_ticket.venue_id::text, true);
    exception when others then null;
    end;
  end if;

  return jsonb_build_object('order_id', v_order.id, 'service', v_order.service,
    'deliver_table_id', v_order.deliver_table_id,
    'deliver_reservation_id', v_order.deliver_reservation_id);
end $order_set_delivery_0456$;

comment on function app.order_set_delivery(uuid, text, uuid, uuid, text) is
  '0352 (order first, the table after), 0382, 0456. Cashier, manager and owner at the order''s branch: sets how one order reaches the guest, at any time after it was placed, also after its bill is paid (0456): p_service pickup or takeaway (no spot), or deliver to p_table_id (an active table of the branch, TABLE_NOT_FOUND; the table is then busy until set_table_free), to p_reservation_id''s court (a booking or lesson of the branch, RESERVATION_NOT_FOUND; confirmed or arrived, RESERVATION_NOT_LIVE), or to neither. INVALID_ARGUMENT hint service | one spot | a pick up has no spot. The order must be live (ORDER_NOT_FOUND for none, voided or served) on an open, awaiting-payment or settled tab (TAB_NOT_OPEN). Re-announces its ticket on kds:<venue> (ticket_status). Returns {order_id, service, deliver_table_id, deliver_reservation_id}. Audit order.delivery.';

revoke all on function app.order_set_delivery(uuid, text, uuid, uuid, text) from public, anon;
grant execute on function app.order_set_delivery(uuid, text, uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. set_table_free — NEW.
-- ---------------------------------------------------------------------------
create or replace function app.set_table_free(p_table_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $set_table_free_0456$
declare
  v_venue  uuid;
  v_before cafe_tables%rowtype;
begin
  if not app.is_staff('waiter','cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := (select t.venue_id from cafe_tables t where t.id = p_table_id);
  if v_venue is null then
    raise exception 'TABLE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_venue, 'waiter','cashier','manager','owner') then
    raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  select * into v_before from cafe_tables where id = p_table_id for update;
  if v_before.occupied_since is null then
    return jsonb_build_object('table_id', p_table_id, 'changed', false);
  end if;
  update cafe_tables set occupied_since = null, occupied_tab_id = null where id = p_table_id;

  perform app.write_audit('table.free', 'cafe_tables', p_table_id::text,
    jsonb_build_object('occupied_since', v_before.occupied_since, 'occupied_tab_id', v_before.occupied_tab_id),
    jsonb_build_object('occupied_since', null));
  return jsonb_build_object('table_id', p_table_id, 'changed', true);
end $set_table_free_0456$;

comment on function app.set_table_free(uuid) is
  '0456. The waiter, the cashier (every barista, 0446), manager and owner at the table''s branch: marks a busy table empty for the next guest (cafe_tables.occupied_since and occupied_tab_id cleared). State-idempotent: {table_id, changed}. TABLE_NOT_FOUND, VENUE_MISMATCH, FORBIDDEN. Audit table.free.';

revoke all on function app.set_table_free(uuid) from public, anon;
grant execute on function app.set_table_free(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4a. till_add_items — re-issued from 20261017000351_order_service.sql:43 with p_note.
-- ---------------------------------------------------------------------------
drop function app.till_add_items(uuid, jsonb, text, text, text);

create function app.till_add_items(
  p_tab_id          uuid,
  p_items           jsonb,
  p_idempotency_key text default null,
  p_device_id       text default null,
  p_service         text default null,
  p_note            text default null
) returns jsonb
language plpgsql security definer set search_path = public as $till_add_items_0456$
declare
  v_venue   uuid;
  v_tab     tabs%rowtype;
  v_order   orders%rowtype;
  v_ticket  tickets%rowtype;
  v_total   bigint;
  v_day     uuid;
  v_oi      record;
  v_service order_service;
  v_note    text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not app.is_staff('cashier','manager','owner','shop_staff') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0217: the tab's branch decides the day, the rows written and who may act.
  v_venue := (select t.venue_id from tabs t where t.id = p_tab_id);
  if v_venue is not null then
    if not app.is_staff_at(v_venue, 'cashier','manager','owner','shop_staff') then
      raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
    end if;
    perform set_config('app.venue_id', v_venue::text, true);
  end if;

  -- 0351: checked before anything is read or locked.
  if p_service is not null and p_service not in ('deliver','pickup','takeaway') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'service';
  end if;
  -- 0456: the order's note, for the people who make and bring it.
  if length(v_note) > 500 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'note';
  end if;

  if p_idempotency_key is not null then
    select * into v_order from orders where idempotency_key = p_idempotency_key;
    if found then
      if v_order.placed_by_staff_id is distinct from auth.uid() then
        raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
          hint = 'that key belongs to another order';
      end if;
      select * into v_ticket from tickets where order_id = v_order.id;
      return jsonb_build_object('duplicate', true, 'order_id', v_order.id,
        'ticket_id', v_ticket.id, 'status', v_order.status, 'service', v_order.service);
    end if;
  end if;

  v_day := app.current_open_day_locked();      -- 0038 (#6): lock BEFORE the tab
  if v_day is null then
    raise exception 'NO_OPEN_DAY' using errcode = 'P0001';
  end if;

  select * into v_tab from tabs where id = p_tab_id for update;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_tab.merged_into_tab_id is not null then
    raise exception 'TAB_MERGED' using errcode = 'P0001',
      detail = v_tab.merged_into_tab_id::text;
  end if;
  if v_tab.status <> 'open' then
    raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
  end if;
  if v_tab.day_session_id is distinct from v_day then
    raise exception 'DAY_CLOSED' using errcode = 'P0001',
      hint = 'this tab belongs to a day that is no longer open';
  end if;
  perform app.assert_tab_kind_role(v_tab.kind);   -- 0244

  -- 0351: not chosen, the tab decides: a spot to bring it to, or the counter.
  v_service := coalesce(p_service::order_service,
                        case when v_tab.table_id is not null or v_tab.reservation_id is not null
                             then 'deliver' else 'pickup' end::order_service);

  begin
    insert into orders (tab_id, source, placed_by_staff_id, device_id, idempotency_key, service, note)
    values (v_tab.id, 'till', auth.uid(), p_device_id, p_idempotency_key, v_service, v_note)
    returning * into v_order;
  exception when unique_violation then
    if p_idempotency_key is not null then
      select * into v_order from orders where idempotency_key = p_idempotency_key;
      if found then
        if v_order.placed_by_staff_id is distinct from auth.uid() then
          raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
            hint = 'that key belongs to another order';
        end if;
        select * into v_ticket from tickets where order_id = v_order.id;
        return jsonb_build_object('duplicate', true, 'order_id', v_order.id,
          'ticket_id', v_ticket.id, 'status', v_order.status, 'service', v_order.service);
      end if;
    end if;
    raise;
  end;

  v_total := app.add_order_items(v_order.id, p_items);

  -- 0146: a shop order (every line in a kind = 'shop' section; the
  -- order_items trigger refuses a mixed one) makes no kitchen ticket. Stock is
  -- taken here, line by line, through the same idempotent driver the ticket
  -- trigger uses, and the order is served on the spot.
  if app.order_is_shop(v_order.id) then
    for v_oi in select id from order_items where order_id = v_order.id and not voided loop
      perform app.consume_for_order_item(v_oi.id, null);
    end loop;
    update orders set status = 'served' where id = v_order.id;
    return jsonb_build_object('duplicate', false, 'order_id', v_order.id,
      'tab_id', v_tab.id, 'ticket_id', null, 'total_iqd', v_total, 'kind', 'shop',
      'service', v_order.service);
  end if;

  insert into tickets (order_id, device_id)
  values (v_order.id, p_device_id)
  returning * into v_ticket;

  -- STOCK HOOK (0018): consumption wired here too.

  return jsonb_build_object('duplicate', false, 'order_id', v_order.id,
    'tab_id', v_tab.id, 'ticket_id', v_ticket.id, 'total_iqd', v_total,
    'service', v_order.service);
end $till_add_items_0456$;

comment on function app.till_add_items(uuid, jsonb, text, text, text, text) is
  'The till''s order (0015; 0146 shop orders, 0217 branch guard, 0244 tab kind, 0351 service, 0456 note and takeaway). '
  'Cashier, shop_staff, manager and owner at the tab''s branch: adds p_items to the open tab of the '
  'open day as one order (source till) and its kitchen ticket, or for a shop order no ticket and '
  'served on the spot. p_service deliver | pickup | takeaway (INVALID_ARGUMENT hint service); left out, deliver '
  'on a table or booking tab and pickup otherwise. p_note: the order''s note, at most 500 (TEXT_TOO_LONG hint note). '
  'Idempotent by key. Returns {duplicate, order_id, '
  'tab_id, ticket_id, total_iqd, service}. FORBIDDEN, VENUE_MISMATCH, NO_OPEN_DAY, TAB_NOT_FOUND, '
  'TAB_MERGED, TAB_NOT_OPEN, DAY_CLOSED, IDEMPOTENCY_CONFLICT and add_order_items''s refusals.';

revoke all on function app.till_add_items(uuid, jsonb, text, text, text, text) from public, anon;
grant execute on function app.till_add_items(uuid, jsonb, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4b. place_floor_order — re-issued from 20260928000251_floor_orders.sql:217 with p_note.
-- ---------------------------------------------------------------------------
drop function app.place_floor_order(uuid, uuid, text, jsonb, text);

create function app.place_floor_order(
  p_table_id        uuid,
  p_tab_id          uuid   default null,
  p_label           text   default null,
  p_items           jsonb  default '[]'::jsonb,
  p_idempotency_key text   default null,
  p_note            text   default null
) returns jsonb
language plpgsql security definer set search_path = public as $place_floor_order_0456$
declare
  v_venue  uuid;
  v_replay jsonb;
  v_day    uuid;
  v_tab    tabs%rowtype;
  v_opened boolean := false;
  v_label  text := nullif(btrim(coalesce(p_label, '')), '');
  v_items  jsonb := coalesce(p_items, '[]'::jsonb);
  v_order  orders%rowtype;
  v_ticket tickets%rowtype;
  v_result jsonb;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not app.is_staff('waiter','cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- The table's branch decides the day, the rows written and who may act.
  v_venue := (select t.venue_id from cafe_tables t where t.id = p_table_id);
  if v_venue is null then
    raise exception 'TABLE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_venue, 'waiter','cashier','manager','owner') then
    raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  if jsonb_typeof(v_items) <> 'array' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'items';
  end if;
  if jsonb_array_length(v_items) > 60 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'items';
  end if;
  if v_label is not null and length(v_label) > 40 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'label';
  end if;
  -- 0456: the order's note.
  if length(v_note) > 500 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'note';
  end if;

  v_replay := app.claim_replay(p_idempotency_key, 'place_floor_order');
  if v_replay is not null then
    return v_replay;
  end if;

  v_day := app.current_open_day_locked(v_venue);   -- lock order: the day before the tab
  if v_day is null then
    raise exception 'NO_OPEN_DAY' using errcode = 'P0001';
  end if;
  if not exists (select 1 from cafe_tables where id = p_table_id and is_active) then
    raise exception 'TABLE_NOT_FOUND' using errcode = 'P0001';
  end if;

  if p_tab_id is not null then
    select * into v_tab from tabs where id = p_tab_id for update;
    if not found then
      raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
    end if;
    if v_tab.merged_into_tab_id is not null then
      raise exception 'TAB_MERGED' using errcode = 'P0001',
        detail = v_tab.merged_into_tab_id::text;
    end if;
    if v_tab.status <> 'open' then
      raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
    end if;
    if v_tab.day_session_id is distinct from v_day then
      raise exception 'DAY_CLOSED' using errcode = 'P0001',
        hint = 'this tab belongs to a day that is no longer open';
    end if;
    -- A café tab on this table: the phone never adds to a booking's bill or
    -- a shop sale, and never to another table's tab.
    if v_tab.kind <> 'cafe' or v_tab.table_id is distinct from p_table_id then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'tab';
    end if;
    if jsonb_array_length(v_items) = 0 then
      raise exception 'EMPTY_ORDER' using errcode = 'P0001';
    end if;
  else
    insert into tabs (day_session_id, table_id, label, opened_by_staff_id, device_id, kind)
    values (v_day, p_table_id, v_label, auth.uid(), 'phone', 'cafe')
    returning * into v_tab;
    v_opened := true;
  end if;

  if jsonb_array_length(v_items) > 0 then
    insert into orders (tab_id, source, placed_by_staff_id, device_id, note)
    values (v_tab.id, 'till', auth.uid(), 'phone', v_note)
    returning * into v_order;

    perform app.add_order_items(v_order.id, v_items);

    insert into tickets (order_id, device_id)
    values (v_order.id, 'phone')
    returning * into v_ticket;
    -- STOCK HOOK (0018): tickets_consume_stock takes the stock on this insert,
    -- and tickets_rt puts the ticket on the kitchen board.
  end if;

  perform app.write_audit('floor.order', 'tabs', v_tab.id::text, null,
                          jsonb_build_object('opened', v_opened,
                                             'table_id', p_table_id,
                                             'order_id', v_order.id,
                                             'lines', jsonb_array_length(v_items)));

  v_result := jsonb_build_object('tab_id', v_tab.id, 'opened', v_opened,
                                 'order_id', v_order.id, 'ticket_id', v_ticket.id);
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $place_floor_order_0456$;

comment on function app.place_floor_order(uuid, uuid, text, jsonb, text, text) is
  '0251 (place an order from the staff phone), 0456 (p_note, the order''s note, at most 500: TEXT_TOO_LONG hint note). The waiter, the cashier and MGMT at the table''s branch, while its day is open: adds p_items (the till''s shape, [{variant_id, qty 1..99, notes?, modifiers?: [{modifier_id, qty}]}], at most 60, priced by the server) to p_tab_id, an open café tab of today on p_table_id; or, with no p_tab_id, opens a new café tab on the table (p_label, an optional name up to 40) and adds them, if any. The order is sent to the kitchen at once (order + ticket, as till_add_items). Returns {tab_id, opened, order_id, ticket_id}; no money. Idempotent by key. FORBIDDEN, TABLE_NOT_FOUND, VENUE_MISMATCH, NO_OPEN_DAY, TAB_NOT_FOUND, TAB_MERGED, TAB_NOT_OPEN, DAY_CLOSED, INVALID_ARGUMENT (hint items or tab), TEXT_TOO_LONG (hint label or note), EMPTY_ORDER, and add_order_items''s INVALID_QTY, VARIANT_NOT_FOUND, ITEM_UNAVAILABLE, MODIFIER_INVALID, MODIFIER_SELECTION, TAB_KIND_MISMATCH. Audit floor.order.';

revoke all on function app.place_floor_order(uuid, uuid, text, jsonb, text, text) from public, anon;
grant execute on function app.place_floor_order(uuid, uuid, text, jsonb, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. floor_tables — re-issued from 20260928000251_floor_orders.sql:39.
-- ---------------------------------------------------------------------------
create or replace function app.floor_tables(p_venue_id uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $floor_tables_0456$
declare
  v_venue uuid;
  v_day   uuid;
begin
  if not app.is_staff('waiter','cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'waiter','cashier','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_day := app.current_open_day(v_venue);

  return jsonb_build_object(
    'day_open', v_day is not null,
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id',           t.id,
               'table_number', t.table_number,
               'zone',         t.zone,
               -- 0456: busy since a paid order was sent here, until marked empty.
               'occupied_since', t.occupied_since,
               'tabs', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id',        tb.id,
                          'label',     tb.label,
                          'opened_at', tb.opened_at,
                          'mine',      tb.opened_by_staff_id is not distinct from auth.uid(),
                          -- 0456: each order's note, oldest first.
                          'notes', coalesce((
                            select jsonb_agg(jsonb_build_object('note', o.note, 'placed_at', o.placed_at)
                                             order by o.placed_at)
                              from orders o
                             where o.tab_id = tb.id and o.note is not null and o.status <> 'voided'), '[]'::jsonb),
                          'lines', coalesce((
                            select jsonb_agg(jsonb_build_object(
                                     'name_en', mi.name_en,
                                     'name_ar', mi.name_ar,
                                     'size_en', case when sz.n > 1 then v.name_en end,
                                     'size_ar', case when sz.n > 1 then v.name_ar end,
                                     'qty',     x.qty)
                                   order by x.first_at, mi.name_en, v.id)
                              from (select oi.variant_id,
                                           sum(oi.qty) as qty,
                                           min(o.placed_at) as first_at
                                      from orders o
                                      join order_items oi on oi.order_id = o.id
                                     where o.tab_id = tb.id and not oi.voided
                                     group by oi.variant_id) x
                              join menu_item_variants v on v.id = x.variant_id
                              cross join lateral (select count(*) as n from menu_item_variants v2
                                                   where v2.item_id = v.item_id) sz
                              join menu_items mi on mi.id = v.item_id), '[]'::jsonb))
                        order by tb.opened_at, tb.id)
                   from tabs tb
                  where tb.table_id = t.id
                    and tb.day_session_id = v_day
                    and tb.status = 'open'
                    and tb.merged_into_tab_id is null
                    and tb.kind = 'cafe'), '[]'::jsonb))
             order by nullif(regexp_replace(t.table_number, '\D', '', 'g'), '')::numeric nulls last,
                      t.table_number, t.id)
        from cafe_tables t
       where t.venue_id = v_venue
         and t.is_active), '[]'::jsonb));
end $floor_tables_0456$;

comment on function app.floor_tables(uuid) is
  '0251, 0456. The waiter, the cashier and MGMT at the venue: {day_open, tables: [{id, table_number, zone, occupied_since, tabs: [{id, label, opened_at, mine, notes: [{note, placed_at}], lines: [{name_en, name_ar, size_en?, size_ar?, qty}]}]}]}, the active tables in number order with their open café tabs of the open day (none while no day is open), what is on each and each order''s note; occupied_since is set while a paid order''s table is busy (0456). No money. FORBIDDEN for anyone else.';

revoke all on function app.floor_tables(uuid) from public, anon;
grant execute on function app.floor_tables(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. orders_today — NEW.
-- ---------------------------------------------------------------------------
create or replace function app.orders_today(p_venue_id uuid default null, p_mine boolean default true)
returns jsonb
language plpgsql stable security definer set search_path = public as $orders_today_0456$
declare
  v_venue uuid;
  v_day   uuid;
  v_mine  boolean := coalesce(p_mine, true);
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if v_venue is null or not (v_venue = any(app.staff_venue_ids()) or app.is_staff('owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- Every order of the day: the people who make them and the managers.
  if not v_mine and not app.is_staff('head_barista','barista','assistant_barista','head_chef','chef',
                                     'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_day := app.current_open_day(v_venue);
  if v_day is null then
    return jsonb_build_object('day_open', false, 'orders', '[]'::jsonb);
  end if;

  return jsonb_build_object('day_open', true, 'orders', coalesce((
    select jsonb_agg(x.o order by x.placed_at desc)
      from (
        select o.placed_at, jsonb_build_object(
                 'id',          o.id,
                 'placed_at',   o.placed_at,
                 'status',      o.status,
                 'service',     o.service,
                 'note',        o.note,
                 'placed_by',   (select coalesce(nullif(p.full_name, ''), 'Staff') from profiles p where p.id = o.placed_by_staff_id),
                 'mine',        o.placed_by_staff_id is not distinct from auth.uid(),
                 'tab_label',   t.label,
                 'tab_status',  t.status,
                 'table_number', (select ct.table_number from cafe_tables ct where ct.id = coalesce(o.deliver_table_id, t.table_id)),
                 'court_en',    (select c.name_en from reservations r join courts c on c.id = r.court_id
                                  where r.id = coalesce(o.deliver_reservation_id, t.reservation_id)),
                 'court_ar',    (select c.name_ar from reservations r join courts c on c.id = r.court_id
                                  where r.id = coalesce(o.deliver_reservation_id, t.reservation_id)),
                 'lines', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'name_en', mi.name_en, 'name_ar', mi.name_ar,
                            'size_en', v.name_en, 'size_ar', v.name_ar,
                            'qty', oi.qty, 'notes', oi.notes, 'voided', oi.voided)
                          order by oi.line_no, oi.id)
                     from order_items oi
                     join menu_item_variants v on v.id = oi.variant_id
                     join menu_items mi on mi.id = v.item_id
                    where oi.order_id = o.id), '[]'::jsonb)) as o
          from orders o
          join tabs t on t.id = o.tab_id
         where t.venue_id = v_venue
           and t.day_session_id = v_day
           and t.kind = 'cafe'
           and (not v_mine or o.placed_by_staff_id = auth.uid())
         order by o.placed_at desc
         limit 200
      ) x), '[]'::jsonb));
end $orders_today_0456$;

comment on function app.orders_today(uuid, boolean) is
  '0456. Any staff at the branch: the open day''s café orders, newest first (at most 200), each {id, placed_at, status, service, note, placed_by, mine, tab_label, tab_status, table_number, court_en/_ar, lines: [{name_en/_ar, size_en/_ar, qty, notes, voided}]}; no money. p_mine true (default) = the caller''s own orders; false = every order, for the bar and kitchen teams, managers and the owner (FORBIDDEN for anyone else). {day_open: false, orders: []} while no day is open.';

revoke all on function app.orders_today(uuid, boolean) from public, anon;
grant execute on function app.orders_today(uuid, boolean) to authenticated;
