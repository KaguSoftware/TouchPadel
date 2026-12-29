-- 0466 one_guest_bill_per_table — friends who order together get one bill.
--
-- Depends on: 0217 (create_guest_order).
-- 0466 holds create_guest_order (0217 no longer): verbatim, plus one lock.
--
-- THE RACE. A table's QR guests share the table's open tab. create_guest_order
-- looked it up FOR UPDATE and opened one when there was none, but a lookup
-- that finds nothing locks nothing: two phones at a fresh table that pressed
-- Send within the same moment each opened a tab. The table then had two
-- bills; the floor plan opens the first one, so the other could be left
-- unpaid until the day close found it. (Reproduced with two sessions.)
--
-- THE FIX. app.lock_table_bill(table): a transaction advisory lock on the
-- table, taken after the day row and just before the tab, by this function
-- alone. The second phone waits for the first to commit and joins its tab.
-- No unique index: staff may open a second tab on a table on purpose
-- (separate bills, app.open_tab and app.place_floor_order), and still can.
-- Lock order: 'table_bill_advisory', ranked just before tabs
-- (scripts/lib/lock-order.mjs). Nothing that holds a tab ever asks for it.
-- Re-runnable: create or replace; revokes and grants re-issued.
-- covered by packages/db/tests/guest-order-one-bill.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

create or replace function app.lock_table_bill(p_table_id uuid) returns void
language plpgsql security definer set search_path = public as $lock_table_bill_0466$
begin
  if p_table_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('app.table_bill:' || p_table_id::text, 0));
  end if;
end $lock_table_bill_0466$;

comment on function app.lock_table_bill(uuid) is
  '0466. Internal: one guest order per café table at a time (advisory, until the transaction ends), so create_guest_order never opens two tabs for one table. Taken after the day row and before the tab, by create_guest_order only.';

revoke all on function app.lock_table_bill(uuid) from public, anon, authenticated;

-- create_guest_order: re-issued from 20260926000217_cross_venue_guards.sql.
create or replace function app.create_guest_order(
  p_items           jsonb,
  p_idempotency_key text default null,
  p_device_id       text default null
) returns jsonb
language plpgsql security definer set search_path = public as $create_guest_order_0466$
declare
  v_sess   guest_sessions;
  v_day    uuid;
  v_tab    tabs%rowtype;
  v_order  orders%rowtype;
  v_ticket tickets%rowtype;
  v_total  bigint;
begin
  -- DEGRADED GUARD: cafe ordering is blocked outright while the till is
  -- offline (app.is_degraded, real implementation since 0021/0026).
  -- 0217: the degraded state of the caller's live session's branch.
  if app.is_degraded(coalesce(
       (select gs.venue_id from guest_sessions gs
         where gs.auth_user_id = auth.uid() and gs.closed_at is null and gs.expires_at > now()
         order by gs.created_at desc limit 1),
       app.current_venue_or_default())) then
    raise exception 'DEGRADED_LOCKOUT' using errcode = 'P0001',
      hint = 'ordering is paused — please order with staff';
  end if;

  v_sess := app.touch_guest_session();         -- raises SESSION_EXPIRED / AUTH_REQUIRED
  -- 0217: the session's branch: its day, and the tab, order and ticket rows.
  perform set_config('app.venue_id', v_sess.venue_id::text, true);

  if p_idempotency_key is not null then
    select * into v_order from orders where idempotency_key = p_idempotency_key;
    if found then
      -- 0038 (#7): a replay must belong to this caller. The auth.uid() fallback
      -- keeps a legitimate replay working across a session rotation on the same
      -- anonymous user. The raise deliberately carries no ids.
      if v_order.guest_session_id is distinct from v_sess.id
         and not exists (select 1 from guest_sessions gs
                          where gs.id = v_order.guest_session_id
                            and gs.auth_user_id = auth.uid()) then
        raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
          hint = 'that key belongs to another order';
      end if;
      select * into v_ticket from tickets where order_id = v_order.id;
      return jsonb_build_object('duplicate', true, 'order_id', v_order.id,
        'tab_id', v_order.tab_id, 'ticket_id', v_ticket.id, 'status', v_order.status);
    end if;
  end if;

  v_day := app.current_open_day_locked();      -- 0038 (#6): was current_open_day()
  if v_day is null then
    raise exception 'CAFE_CLOSED' using errcode = 'P0001';
  end if;

  -- 0466: one guest order per table at a time from here to the commit. The
  -- row lock below holds nothing when the table has no tab yet, so two phones
  -- sending together each opened one. A fresh statement after the wait sees
  -- the tab the first phone made.
  perform app.lock_table_bill(v_sess.table_id);

  -- The table's open tab for today, or a fresh guest-opened one.
  select * into v_tab
    from tabs
   where table_id = v_sess.table_id and day_session_id = v_day
     and status = 'open' and merged_into_tab_id is null
   order by opened_at desc
   limit 1
   for update;
  if not found then
    insert into tabs (day_session_id, table_id, device_id)   -- opened_by_staff_id null: guest-web
    values (v_day, v_sess.table_id, p_device_id)
    returning * into v_tab;
  end if;

  begin
    insert into orders (tab_id, source, guest_session_id, device_id, idempotency_key)
    values (v_tab.id, 'guest_web', v_sess.id, p_device_id, p_idempotency_key)
    returning * into v_order;
  exception when unique_violation then
    if p_idempotency_key is not null then
      select * into v_order from orders where idempotency_key = p_idempotency_key;
      if found then
        if v_order.guest_session_id is distinct from v_sess.id
           and not exists (select 1 from guest_sessions gs
                            where gs.id = v_order.guest_session_id
                              and gs.auth_user_id = auth.uid()) then
          raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
            hint = 'that key belongs to another order';
        end if;
        select * into v_ticket from tickets where order_id = v_order.id;
        return jsonb_build_object('duplicate', true, 'order_id', v_order.id,
          'tab_id', v_order.tab_id, 'ticket_id', v_ticket.id, 'status', v_order.status);
      end if;
    end if;
    raise;
  end;

  v_total := app.add_order_items(v_order.id, p_items);

  insert into tickets (order_id, device_id)
  values (v_order.id, p_device_id)
  returning * into v_ticket;

  -- STOCK HOOK (0018): the tickets_consume_stock trigger consumes the order's
  -- lines ('sale_consumption') on the ticket insert above.

  -- TELEGRAM (0032): enqueue the staff-group message. Bookkeeping only — a
  -- failure here must never roll back the order.
  begin
    perform app.enqueue_telegram('order_new', v_order.id);
  exception when others then
    raise warning 'telegram enqueue failed for order %: % (%)', v_order.id, sqlerrm, sqlstate;
  end;

  return jsonb_build_object('duplicate', false, 'order_id', v_order.id,
    'tab_id', v_tab.id, 'ticket_id', v_ticket.id, 'total_iqd', v_total);
end $create_guest_order_0466$;

revoke all on function app.create_guest_order(jsonb, text, text) from public, anon;
grant execute on function app.create_guest_order(jsonb, text, text) to authenticated;
