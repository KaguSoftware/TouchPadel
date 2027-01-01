-- 0479_customer_deliveries — Kemal 2027-01-01: "driver role should see an order
-- with an address reaches the driver's phone, moves through the three steps, and
-- shows when the payment is final (on the way, delivered, paid). People pay when
-- its arrived."
--
-- WHAT CHANGES.
--   * New customer_deliveries: a café counter bill that goes to a customer's
--     address with one driver (not `deliveries`, which is supplier stock, and not
--     order_service 'deliver', which is a table or a court). One per bill. Paid
--     and cancelled are the bill's own state and are never stored twice.
--   * The till makes it (delivery_open) or puts an address on an open counter
--     bill (delivery_save, which also changes the address or the driver). The
--     driver is told when the first order is sent, never by what the push says.
--   * The driver moves it: delivery_step (on_the_way, delivered), then
--     delivery_pay, cash or card, once delivered.
--   * settle_tab's body (0281) is now app.settle_tab_core, internal, so both ways
--     of paying a bill are one piece of code. settle_tab keeps its guard and its
--     signature; a driver still cannot call it.
--   * payments.held_by: the driver holding that cash. It adds to their balance
--     (driver_cash_entries, 0478) and is left out of every drawer figure
--     (close_day, main_cash_day_boxes, ops_overview, assistant_cash_closes); it
--     is still a sale of the day. A refund of it is paid by the till, so it does
--     come out of the drawer.
--   * The name, phone, address and note go 90 days after the order (delivery_purge_due).
--
-- Lock order: tabs, then payments, then customer_deliveries, app.lock_main_cash last.
-- covered by packages/db/tests/customer-deliveries.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Tables.
-- ---------------------------------------------------------------------------
create table if not exists customer_deliveries (
  id            uuid primary key default gen_random_uuid(),
  venue_id      uuid not null references venues(id),
  tab_id        uuid not null unique references tabs(id),
  driver_id     uuid not null references staff(id),
  customer_name text,
  phone         text,
  address       text,
  note          text,
  created_at    timestamptz not null default now(),
  created_by    uuid not null references staff(id),
  notified_at   timestamptz,
  on_the_way_at timestamptz,
  on_the_way_by uuid references staff(id),
  delivered_at  timestamptz,
  delivered_by  uuid references staff(id),
  purged_at     timestamptz,
  constraint customer_deliveries_text_chk check (
    (purged_at is not null or (customer_name is not null and phone is not null and address is not null))
    and coalesce(length(customer_name), 0) <= 80 and coalesce(length(phone), 0) <= 30
    and coalesce(length(address), 0) <= 300 and coalesce(length(note), 0) <= 300),
  constraint customer_deliveries_steps_chk check (
    (on_the_way_at is null) = (on_the_way_by is null)
    and (delivered_at is null) = (delivered_by is null)
    and (delivered_at is null or on_the_way_at is not null))
);
create index if not exists customer_deliveries_driver on customer_deliveries (driver_id, created_at);
create index if not exists customer_deliveries_venue on customer_deliveries (venue_id, created_at);

comment on table customer_deliveries is
  'customer_deliveries (0479). A café bill brought to a customer''s address by one driver. Steps: assigned, on the way, delivered; paid and cancelled are read from the bill (tabs.status settled, void). Name, phone, address and note are personal data staff type, emptied 90 days after the order (app.delivery_purge_due). Written and read only through the app.delivery_* RPCs; no client grant.';

alter table customer_deliveries enable row level security;
revoke all on customer_deliveries from anon, authenticated;
grant all on customer_deliveries to service_role;

drop trigger if exists zz_branch_guard on public.customer_deliveries;
create trigger zz_branch_guard before insert or update or delete on public.customer_deliveries
  for each row execute function app.trg_branch_guard('scoped', 'tabs', 'tab_id');

alter table payments add column if not exists held_by uuid;
alter table payments drop constraint if exists payments_held_by_fkey;
alter table payments add constraint payments_held_by_fkey foreign key (held_by) references staff(id) not valid;
alter table payments validate constraint payments_held_by_fkey;
alter table payments drop constraint if exists payments_held_by_cash;
alter table payments add constraint payments_held_by_cash check (held_by is null or method = 'cash') not valid;
alter table payments validate constraint payments_held_by_cash;
comment on column payments.held_by is
  'The driver who took this cash at a customer''s door and holds it (0479); null for money in a drawer. Not part of any drawer''s expected cash.';

-- ---------------------------------------------------------------------------
-- 2. One way to pay a bill.
-- ---------------------------------------------------------------------------
-- settle_tab_core: re-issued from 0281 settle_tab: its body, without the guard, and who holds the cash.
create or replace function app.settle_tab_core(p_tab_id uuid, p_method payment_method, p_tendered_iqd bigint DEFAULT NULL::bigint, p_amount_iqd bigint DEFAULT NULL::bigint, p_idempotency_key text DEFAULT NULL::text, p_device_id text DEFAULT NULL::text, p_expected_total_iqd bigint DEFAULT NULL::bigint, p_held_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $settle_tab_core_0479$
declare
  v_tab      tabs%rowtype;
  v_totals   record;
  v_paid     bigint;
  v_due      bigint;
  v_amount   bigint;
  v_change   bigint;
  v_payment  payments%rowtype;
begin
  if p_idempotency_key is not null then
    select * into v_payment from payments where idempotency_key = p_idempotency_key;
    if found then
      if v_payment.recorded_by is distinct from auth.uid() then
        raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
          hint = 'that key belongs to another payment';
      end if;
      select * into v_tab from tabs where id = v_payment.tab_id;
      return jsonb_build_object('duplicate', true, 'payment_id', v_payment.id,
        'tab_id', v_tab.id, 'status', v_tab.status, 'change_iqd', v_payment.change_iqd);
    end if;
  end if;

  select * into v_tab from tabs where id = p_tab_id for update;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_held_by is null then
    perform app.assert_tab_kind_role(v_tab.kind);   -- 0244
  end if;
  if v_tab.merged_into_tab_id is not null then
    raise exception 'TAB_MERGED' using errcode = 'P0001', detail = v_tab.merged_into_tab_id::text;
  end if;
  if v_tab.status not in ('open','awaiting_payment') then
    raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
  end if;

  select * into v_totals from app.compute_tab_totals(p_tab_id);

  -- 0106 (D4): the bill moved under the clerk (a line added, a booking
  -- extended). Refused BEFORE the stamp, so the row is left exactly as it was.
  if p_expected_total_iqd is not null and p_expected_total_iqd <> v_totals.total_iqd then
    raise exception 'TOTAL_CHANGED' using errcode = 'P0001',
      detail = format('expected %s, now %s', p_expected_total_iqd, v_totals.total_iqd),
      hint = 'the bill changed since it was shown; read it again before taking payment';
  end if;

  update tabs
     set subtotal_iqd = v_totals.subtotal_iqd,
         discount_iqd = v_totals.discount_iqd,
         tax_iqd      = v_totals.tax_iqd,
         court_iqd    = v_totals.court_iqd,
         total_iqd    = v_totals.total_iqd,
         lesson_iqd   = v_totals.lesson_iqd   -- 0281
   where id = p_tab_id
   returning * into v_tab;

  v_paid := app.tab_net_paid(p_tab_id);
  v_due := v_tab.total_iqd - v_paid;
  if v_due <= 0 then
    raise exception 'ALREADY_PAID' using errcode = 'P0001',
      hint = 'nothing is owed on this tab; close it with app.settle_zero_tab';
  end if;

  v_amount := coalesce(p_amount_iqd, v_due);
  if v_amount < 1 or v_amount > v_due then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001',
      detail = format('due %s, got %s', v_due, v_amount);
  end if;

  if p_method = 'cash' then
    if p_tendered_iqd is null or p_tendered_iqd < v_amount then
      raise exception 'TENDER_SHORT' using errcode = 'P0001';
    end if;
    v_change := p_tendered_iqd - v_amount;
  else
    if p_tendered_iqd is not null then
      raise exception 'TENDER_CARD' using errcode = 'P0001',
        hint = 'tendered/change are cash-only fields';
    end if;
    v_change := null;
  end if;

  begin
    insert into payments (tab_id, day_session_id, method, amount_iqd, tendered_iqd,
                          change_iqd, recorded_by, device_id, idempotency_key, held_by)
    values (p_tab_id, v_tab.day_session_id, p_method, v_amount, p_tendered_iqd,
            v_change, auth.uid(), p_device_id, p_idempotency_key,
            case when p_method = 'cash' then p_held_by end)
    returning * into v_payment;
  exception when unique_violation then
    if p_idempotency_key is not null then
      select * into v_payment from payments where idempotency_key = p_idempotency_key;
      if found then
        if v_payment.recorded_by is distinct from auth.uid() then
          raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001',
            hint = 'that key belongs to another payment';
        end if;
        return jsonb_build_object('duplicate', true, 'payment_id', v_payment.id,
          'tab_id', v_tab.id, 'status', v_tab.status, 'change_iqd', v_payment.change_iqd);
      end if;
    end if;
    raise;
  end;

  if v_paid + v_amount >= v_tab.total_iqd then
    update tabs set status = 'settled', settled_at = now()
     where id = p_tab_id returning * into v_tab;
    perform app.write_audit('tab.settle', 'tabs', v_tab.id::text,
                            null, to_jsonb(v_tab), null, null, p_device_id);
  else
    update tabs set status = 'awaiting_payment'
     where id = p_tab_id returning * into v_tab;
  end if;

  return jsonb_build_object('duplicate', false, 'payment_id', v_payment.id,
    'tab_id', v_tab.id, 'status', v_tab.status,
    'subtotal_iqd', v_tab.subtotal_iqd, 'discount_iqd', v_tab.discount_iqd,
    'tax_iqd', v_tab.tax_iqd, 'court_iqd', v_tab.court_iqd, 'lesson_iqd', v_tab.lesson_iqd,   -- 0281
    'total_iqd', v_tab.total_iqd,
    'amount_iqd', v_amount, 'change_iqd', v_change,
    'remaining_iqd', greatest(v_tab.total_iqd - v_paid - v_amount, 0));
end $settle_tab_core_0479$;

comment on function app.settle_tab_core(uuid, payment_method, bigint, bigint, text, text, bigint, uuid) is
  'customer_deliveries (0479). Internal: the body of app.settle_tab (0281), for settle_tab and delivery_pay. The caller has checked who may pay and asserted app.venue_id. p_held_by: the driver who keeps the cash (payments.held_by).';
revoke all on function app.settle_tab_core(uuid, payment_method, bigint, bigint, text, text, bigint, uuid) from public, anon, authenticated;
grant execute on function app.settle_tab_core(uuid, payment_method, bigint, bigint, text, text, bigint, uuid) to service_role;

create or replace function app.settle_tab(
  p_tab_id             uuid,
  p_method             payment_method,
  p_tendered_iqd       bigint default null,
  p_amount_iqd         bigint default null,
  p_idempotency_key    text   default null,
  p_device_id          text   default null,
  p_expected_total_iqd bigint default null
) returns jsonb
language plpgsql security definer set search_path = public as $settle_tab_0479$
declare
  v_venue uuid;
begin
  if not app.is_staff('cashier','court_desk','manager','owner','shop_staff') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0217: the tab's branch decides the day, the rows written and who may act.
  v_venue := (select t.venue_id from tabs t where t.id = p_tab_id);
  if v_venue is not null then
    if not app.is_staff_at(v_venue, 'cashier','court_desk','manager','owner','shop_staff') then
      raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
    end if;
    perform set_config('app.venue_id', v_venue::text, true);
  end if;
  return app.settle_tab_core(p_tab_id, p_method, p_tendered_iqd, p_amount_iqd, p_idempotency_key,
                             p_device_id, p_expected_total_iqd, null);
end $settle_tab_0479$;

-- ---------------------------------------------------------------------------
-- 3. Cash a driver holds is in no drawer.
-- ---------------------------------------------------------------------------
-- close_day: re-issued from 0281: expected cash leaves out what a driver holds.
create or replace function app.close_day(p_cash_counted_iqd bigint, p_card_batch_iqd bigint DEFAULT NULL::bigint, p_notes text DEFAULT NULL::text, p_device_id text DEFAULT NULL::text, p_venue_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $close_day_0479$
declare
  v_day           day_sessions%rowtype;
  v_before        jsonb;
  v_cash_in       bigint;
  v_cash_refunds  bigint;
  v_card_in       bigint;
  v_card_refunds  bigint;
  v_cash_expected bigint;
  v_card_expected bigint;
  v_shift         till_shifts%rowtype;
  v_shifts_closed int := 0;
  v_venue         uuid;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0216: one branch: the argument, else the station on the request or the
  -- caller's only membership.
  v_venue := coalesce(p_venue_id, app.current_venue(p_device_id));
  if not app.is_staff_at(v_venue, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_cash_counted_iqd is null or p_cash_counted_iqd < 0 then
    raise exception 'INVALID_COUNT' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  select * into v_day from day_sessions
   where venue_id = v_venue
     and status in ('open','closing')
   order by opened_at desc limit 1
   for update;
  if not found then
    raise exception 'NO_OPEN_DAY' using errcode = 'P0001';
  end if;

  -- Guard 1: every tab settled or voided before the day closes.
  if exists (select 1 from tabs
              where day_session_id = v_day.id and status in ('open','awaiting_payment')) then
    raise exception 'DAY_OPEN_TABS' using errcode = 'P0001',
      hint = 'settle or void every open tab before closing the day';
  end if;

  -- Guard 2: no till may still hold queued (unreplayed) writes. Queue depth is
  -- reported by app.heartbeat (0021); a device silent since before the day
  -- opened does not block.
  if exists (select 1 from device_heartbeats
              where venue_id = v_venue
                and queue_depth > 0 and last_seen_at >= v_day.opened_at) then
    raise exception 'DAY_UNSYNCED' using errcode = 'P0001',
      hint = 'a till still has queued offline writes; let it finish replaying';
  end if;

  -- till_shifts: no shift outlives its day. Each one still open ends here,
  -- in this transaction, with its figures stamped and no count.
  perform 1 from till_shifts where day_session_id = v_day.id and closed_at is null for update;
  for v_shift in
    select * from till_shifts
     where day_session_id = v_day.id and closed_at is null
     order by opened_at
  loop
    perform app.close_till_shift_internal(v_shift, null, null, 'day_close', null, p_device_id);
    v_shifts_closed := v_shifts_closed + 1;
  end loop;

  v_before := to_jsonb(v_day);

  select coalesce(sum(p.amount_iqd), 0) into v_cash_in
    from payments p where p.day_session_id = v_day.id and p.method = 'cash'
     and p.held_by is null;   -- 0479: not cash a driver holds
  select coalesce(sum(r.amount_iqd), 0) into v_cash_refunds
    from refunds r join payments p on p.id = r.payment_id
   where coalesce((select ts.day_session_id from till_shifts ts where ts.id = r.till_shift_id), p.day_session_id) = v_day.id   -- 0281 (C-31, R27)
     and p.method = 'cash';
  select coalesce(sum(p.amount_iqd), 0) into v_card_in
    from payments p where p.day_session_id = v_day.id and p.method = 'card';
  select coalesce(sum(r.amount_iqd), 0) into v_card_refunds
    from refunds r join payments p on p.id = r.payment_id
   where coalesce((select ts.day_session_id from till_shifts ts where ts.id = r.till_shift_id), p.day_session_id) = v_day.id   -- 0281 (C-31, R27)
     and p.method = 'card';

  v_cash_expected := v_day.opening_float_iqd + v_cash_in - v_cash_refunds;
  v_card_expected := v_card_in - v_card_refunds;

  update day_sessions
     set status                  = 'closed',
         closed_at               = now(),
         closed_by               = auth.uid(),
         cash_expected_iqd       = v_cash_expected,
         cash_counted_iqd        = p_cash_counted_iqd,
         cash_variance_iqd       = p_cash_counted_iqd - v_cash_expected,
         card_expected_iqd       = v_card_expected,
         card_terminal_batch_iqd = p_card_batch_iqd,
         notes                   = coalesce(p_notes, notes)
   where id = v_day.id
   returning * into v_day;

  perform app.write_audit('day.close', 'day_sessions', v_day.id::text,
                          v_before, to_jsonb(v_day), null, null, p_device_id);

  return jsonb_build_object(
    'day_session_id',    v_day.id,
    'business_date',     v_day.business_date,
    'cash_expected_iqd', v_day.cash_expected_iqd,
    'cash_counted_iqd',  v_day.cash_counted_iqd,
    'cash_variance_iqd', v_day.cash_variance_iqd,
    'card_expected_iqd', v_day.card_expected_iqd,
    'card_terminal_batch_iqd', v_day.card_terminal_batch_iqd,
    'shifts_closed_with_day', v_shifts_closed);
end $close_day_0479$;

-- main_cash_day_boxes: re-issued from 0343: the same.
create or replace function app.main_cash_day_boxes(p_day_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $main_cash_day_boxes_0479$
declare
  v_day   day_sessions%rowtype;
  v_boxes jsonb;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_day from day_sessions d where d.id = p_day_session_id;
  if not found or not (v_day.venue_id = any(app.staff_venue_ids()))
     or not app.is_staff_at(v_day.venue_id, 'manager', 'owner') then
    raise exception 'REF_NOT_FOUND' using errcode = 'P0001', hint = 'day';
  end if;

  -- Cash taken by box (the station it was taken at) and cash handed back by
  -- box (the station of the refund, else of its payment), counted under the
  -- day as close_day counts them (0281).
  with takings as (
    select app.main_cash_box(p.device_id) as box, sum(p.amount_iqd)::bigint as cash_in, 0::bigint as cash_out
      from payments p
     where p.day_session_id = v_day.id and p.method = 'cash' and p.held_by is null   -- 0479
     group by 1
    union all
    select app.main_cash_box(coalesce(r.device_id, p.device_id)), 0, sum(r.amount_iqd)::bigint
      from refunds r join payments p on p.id = r.payment_id
     where coalesce((select ts.day_session_id from till_shifts ts where ts.id = r.till_shift_id),
                    p.day_session_id) = v_day.id
       and p.method = 'cash'
     group by 1
  ), boxes as (
    select x.b as box, x.o
      from (values ('cafe', 1), ('desk', 2), ('shop', 3)) as x(b, o)
     where x.b in ('cafe', 'desk')
        or exists (select 1 from stations s where s.venue_id = v_day.venue_id and s.retired_at is null and s.mode = x.b)
        or exists (select 1 from takings t where t.box = x.b)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'box',             b.box,
           'cash_in_iqd',     coalesce((select sum(t.cash_in) from takings t where t.box = b.box), 0),
           'cash_out_iqd',    coalesce((select sum(t.cash_out) from takings t where t.box = b.box), 0),
           'net_iqd',         coalesce((select sum(t.cash_in) - sum(t.cash_out) from takings t where t.box = b.box), 0),
           'handed_in_iqd',   (select e.amount_iqd from main_cash_entries e
                                where e.day_session_id = v_day.id and e.box = b.box
                                  and e.source = 'day_close' and e.voided_at is null))
           order by b.o), '[]'::jsonb)
    into v_boxes
    from boxes b;

  return jsonb_build_object(
    'day_session_id', v_day.id,
    'business_date',  v_day.business_date,
    'status',         v_day.status,
    'opening_float_iqd', v_day.opening_float_iqd,
    'boxes',          v_boxes);
end $main_cash_day_boxes_0479$;

-- ops_overview: re-issued from 0447: the same.
create or replace function app.ops_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $ops_overview_0479$
declare
  v_rv uuid[] := app.report_venues();
  v_now      timestamptz := now();
  v_today    date;
  v_b        record;
  v_day      day_sessions%rowtype;
  v_bookings jsonb;
  v_cafe     jsonb;
  v_stock    jsonb;
  v_staff    jsonb;
  v_exc      jsonb;
  v_close    jsonb;
begin
  perform app.reports_guard(false);

  v_today := app.business_date(v_now);
  select * into strict v_b from app.analytics_bounds(v_today, v_today);

  -- Bookings ---------------------------------------------------------------
  with r as (
    select *
      from reservations
     where reservations.venue_id = any(v_rv) and kind = 'booking'
       and start_at >= v_b.ts_from and start_at < v_b.ts_to)
  select jsonb_build_object(
           'today',          (select count(*) from r where status in ('confirmed','arrived','completed')),
           'arrived',        (select count(*) from r where status = 'arrived'),
           'upcoming',       (select count(*) from r where status = 'confirmed' and start_at > v_now),
           'noShows',        (select count(*) from r where status = 'no_show'),
           'cancelledToday', (select count(*) from reservations
                               where reservations.venue_id = any(v_rv) and kind = 'booking' and status = 'cancelled'
                                 and cancelled_at >= v_b.ts_from and cancelled_at < v_b.ts_to),
           'nextArrival',    (select jsonb_build_object(
                                       'reservationId', r.id,
                                       'startAt',       r.start_at,
                                       'courtNameEn',   c.name_en,
                                       'courtNameAr',   c.name_ar,
                                       'guestName',     coalesce(r.guest_name, pr.full_name))
                                from r
                                join courts c on c.id = r.court_id
                                left join profiles pr on pr.id = r.guest_id
                               where c.venue_id = any(v_rv) and r.status = 'confirmed' and r.end_at > v_now
                               order by r.start_at, r.id
                               limit 1))
    into v_bookings;

  -- Cafe -------------------------------------------------------------------
  select jsonb_build_object(
           'openTabs',         (select count(*) from tabs where tabs.venue_id = any(v_rv) and status in ('open','awaiting_payment')),
           'waiterCallsOpen',  (select count(*) from waiter_calls where waiter_calls.venue_id = any(v_rv) and status in ('raised','acknowledged')),
           'ordersToday',      (select count(*) from orders
                                 where orders.venue_id = any(v_rv) and placed_at >= v_b.ts_from and placed_at < v_b.ts_to
                                   and status <> 'voided'))
    into v_cafe;

  -- Stock ------------------------------------------------------------------
  select jsonb_build_object(
           'low',          (select count(*) from v_ingredient_on_hand
                             where ingredient_id in (select i0.id from ingredients i0 where i0.venue_id = any(v_rv))
                               and is_active and low_stock_threshold is not null
                               and on_hand <= low_stock_threshold),
           'belowPar',     (select count(*) from v_ingredient_on_hand
                             where ingredient_id in (select i0.id from ingredients i0 where i0.venue_id = any(v_rv))
                               and is_active and par_level is not null and on_hand < par_level),
           'expiringSoon', (select count(*) from v_expiring_soon where venue_id = any(v_rv)),
           'expired',      (select count(*) from v_expired where ingredient_id in (select i0.id from ingredients i0 where i0.venue_id = any(v_rv))),
           'lastCountAt',  (select max(finalized_at) from stock_counts where stock_counts.venue_id = any(v_rv) and venue_id = any(v_rv)),
           'openAlerts',   (select count(*) from manager_alerts where manager_alerts.venue_id = any(v_rv) and acknowledged_at is null))
    into v_stock;

  -- Staff activity today (activity, not a ranking: ordered by name) ---------
  with
  ord as (
    select o.placed_by_staff_id as staff_id, count(*) as n
      from orders o
     where o.venue_id = any(v_rv) and o.placed_at >= v_b.ts_from and o.placed_at < v_b.ts_to
       and o.status <> 'voided' and o.placed_by_staff_id is not null
     group by 1),
  bk as (
    select r.created_by_staff_id as staff_id, count(*) as n
      from reservations r
     where r.venue_id = any(v_rv) and r.kind = 'booking' and r.created_by_staff_id is not null
       and r.created_at >= v_b.ts_from and r.created_at < v_b.ts_to
     group by 1),
  pay as (
    select p.recorded_by as staff_id, count(*) as n
      from payments p
     where p.venue_id = any(v_rv) and p.created_at >= v_b.ts_from and p.created_at < v_b.ts_to
     group by 1),
  ids as (
    select staff_id from ord union select staff_id from bk union select staff_id from pay)
  select coalesce(jsonb_agg(jsonb_build_object(
           'staffId',         s.id,
           'name',            s.display_name,
           'role',            s.role,
           'ordersTaken',     coalesce(ord.n, 0),
           'bookingsCreated', coalesce(bk.n, 0),
           'paymentsTaken',   coalesce(pay.n, 0)
         ) order by s.display_name, s.id), '[]'::jsonb)
    into v_staff
    from ids
    join staff s on s.id = ids.staff_id
    left join ord on ord.staff_id = s.id
    left join bk  on bk.staff_id  = s.id
    left join pay on pay.staff_id = s.id;

  -- Exceptions today -------------------------------------------------------
  select jsonb_build_object(
           'discounts', (select jsonb_build_object('count', count(*), 'amountIqd', coalesce(sum(amount_iqd), 0)::bigint)
                           from tab_adjustments
                          where created_at >= v_b.ts_from and created_at < v_b.ts_to),
           'voids',     (select jsonb_build_object('count', count(*),
                                                   'amountIqd', coalesce(sum((after ->> 'line_total_iqd')::bigint), 0)::bigint)
                           from audit_log
                          where audit_log.venue_id = any(v_rv) and action = 'order_item.void'
                            and at >= v_b.ts_from and at < v_b.ts_to),
           'refunds',   (select jsonb_build_object('count', count(*), 'amountIqd', coalesce(sum(amount_iqd), 0)::bigint)
                           from refunds
                          where refunds.venue_id = any(v_rv) and created_at >= v_b.ts_from and created_at < v_b.ts_to),
           'waste',     (select jsonb_build_object('count', count(*),
                                                   'costIqd', coalesce(round(sum(-qty_delta * coalesce(unit_cost_iqd, 0))), 0)::bigint)
                           from stock_movements
                          where stock_movements.venue_id = any(v_rv) and movement_type in ('waste_spill','waste_spoilage','void_after_send','expired_writeoff')
                            and qty_delta < 0
                            and at >= v_b.ts_from and at < v_b.ts_to))
    into v_exc;

  -- Day close --------------------------------------------------------------
  select * into v_day from day_sessions
   where day_sessions.venue_id = any(v_rv) and status in ('open','closing')
   order by opened_at desc limit 1;

  if found then
    select jsonb_build_object(
             'open',            true,
             'businessDate',    v_day.business_date,
             'openedAt',        v_day.opened_at,
             'openingFloatIqd', v_day.opening_float_iqd::bigint,
             -- 0292 (DB-17): the tab's own columns in WHERE, the joined rows'
             -- venue checks in their ON clauses.
             'blockingTabs',    coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id',          t.id,
                        'kind',        t.kind,
                        'label',       t.label,
                        'tableNumber', ct.table_number,
                        'guestName',   coalesce(r.guest_name, pr.full_name,
                                                case when le.booked_by_kind = 'guest'
                                                     then coalesce(lp.full_name, le.guest_name)
                                                     else le.guest_name end)
                      ) order by t.opened_at, t.id)
                 from tabs t
                 left join cafe_tables ct        on ct.id = t.table_id and ct.venue_id = any(v_rv)
                 left join reservations r        on r.id = t.reservation_id and r.venue_id = any(v_rv)
                 left join profiles pr           on pr.id = r.guest_id
                 left join lesson_enrolments le  on le.id = t.lesson_enrolment_id
                 left join profiles lp           on lp.id = le.guest_id
                where t.venue_id = any(v_rv) and t.day_session_id = v_day.id
                  and t.status in ('open','awaiting_payment')), '[]'::jsonb),
             'expectedCashIqd', (
               v_day.opening_float_iqd
               + coalesce((select sum(p.amount_iqd) from payments p
                            where p.venue_id = any(v_rv) and p.day_session_id = v_day.id and p.method = 'cash'
                              and p.held_by is null), 0)   -- 0479
               - coalesce((select sum(rf.amount_iqd) from refunds rf
                             join payments p on p.id = rf.payment_id
                            where p.venue_id = any(v_rv) and rf.venue_id = any(v_rv)
                              and coalesce((select ts.day_session_id from till_shifts ts where ts.id = rf.till_shift_id), p.day_session_id) = v_day.id   -- 0281 (C-31, R71)
                              and p.method = 'cash'), 0))::bigint)
      into v_close;
  else
    v_close := jsonb_build_object(
      'open', false, 'businessDate', null, 'openedAt', null, 'openingFloatIqd', null,
      'blockingTabs', '[]'::jsonb, 'expectedCashIqd', null);
  end if;

  return jsonb_build_object(
    'businessDate',  v_today,
    'asOf',          v_now,
    'bookings',      v_bookings,
    'cafe',          v_cafe,
    'stock',         v_stock,
    'staffActivity', v_staff,
    'exceptions',    v_exc,
    'dayClose',      v_close);
end $ops_overview_0479$;

-- assistant_cash_closes: re-issued from 0475: the same.
create or replace function app.assistant_cash_closes(p_from date, p_to date, p_detail text DEFAULT 'days'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $assistant_cash_closes_0479$
declare
  v_rv     uuid[];
  v_detail text := coalesce(p_detail, 'days');
  v_out    jsonb;
begin
  if not app.assistant_reader() then   -- 0475
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  if v_detail not in ('days', 'shifts', 'none') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_detail', hint = 'days, shifts or none';
  end if;
  v_rv := app.report_venues();

  with
  ds as materialized (
    select d.*, v.name_en as branch
      from day_sessions d
      join venues v on v.id = d.venue_id
     where d.venue_id = any(v_rv)
       and d.business_date between p_from and p_to),
  sh as materialized (
    select t.*, ds.business_date, ds.branch, app.main_cash_box(t.station_id) as box
      from till_shifts t
      join ds on ds.id = t.day_session_id),
  -- Cash each drawer box took less the cash refunds counted under the day, as
  -- main_cash_day_boxes (0343) counts them.
  takings as (
    select p.day_session_id as day_id, app.main_cash_box(p.device_id) as box, p.amount_iqd::bigint as amt
      from payments p
      join ds on ds.id = p.day_session_id
     where p.method = 'cash' and p.held_by is null   -- 0479
    union all
    select x.day_id, x.box, -x.amt
      from (select coalesce(ts.day_session_id, p.day_session_id) as day_id,
                   app.main_cash_box(coalesce(r.device_id, p.device_id)) as box,
                   r.amount_iqd::bigint as amt
              from refunds r
              join payments p on p.id = r.payment_id
              left join till_shifts ts on ts.id = r.till_shift_id
             where p.method = 'cash'
               and (p.day_session_id in (select id from ds) or ts.day_session_id in (select id from ds))) x
     where x.day_id in (select id from ds)),
  boxnet as (select day_id, box, sum(amt)::bigint as net from takings group by 1, 2),
  hand as (
    select e.day_session_id as day_id, e.box, sum(e.amount_iqd)::bigint as handed
      from main_cash_entries e
      join ds on ds.id = e.day_session_id
     where e.source = 'day_close' and e.kind = 'hand_in' and e.voided_at is null
     group by 1, 2),
  dbox as materialized (
    select coalesce(b.day_id, h.day_id) as day_id, coalesce(b.box, h.box) as box,
           coalesce(b.net, 0) as net, h.handed
      from boxnet b
      full join hand h on h.day_id = b.day_id and h.box = b.box),
  closed as (select * from ds where status = 'closed'),
  boxes as (select x.b as box, x.o from (values ('cafe', 1), ('desk', 2), ('shop', 3)) as x(b, o))
  select jsonb_build_object(
    'from', p_from,
    'to',   p_to,
    'totals', jsonb_build_object(
      'days_closed',  (select count(*) from closed),
      'days_open',    (select count(*) from ds where status <> 'closed'),
      'expected_iqd', (select coalesce(sum(cash_expected_iqd), 0) from closed),
      'counted_iqd',  (select coalesce(sum(cash_counted_iqd), 0) from closed),
      'variance_iqd', (select coalesce(sum(cash_variance_iqd), 0) from closed),
      'short_days',   (select count(*) from closed where cash_variance_iqd < 0),
      'short_iqd',    (select coalesce(-sum(cash_variance_iqd), 0) from closed where cash_variance_iqd < 0),
      'over_days',    (select count(*) from closed where cash_variance_iqd > 0),
      'over_iqd',     (select coalesce(sum(cash_variance_iqd), 0) from closed where cash_variance_iqd > 0),
      'card_gap_iqd', (select coalesce(sum(card_terminal_batch_iqd - card_expected_iqd), 0) from closed
                        where card_terminal_batch_iqd is not null),
      'shifts',              (select count(*) from sh),
      'shifts_uncounted',    (select count(*) from sh where cash_counted_iqd is null),
      'shift_variance_iqd',  (select coalesce(sum(cash_variance_iqd), 0) from sh),
      'handover_difference_iqd', (select coalesce(sum(handover_difference_iqd), 0) from sh),
      'handed_in_iqd',       (select coalesce(sum(handed), 0) from dbox),
      -- what the closed days' boxes took (net of cash refunds) and no day-close hand-in carried
      'hand_in_gap_iqd',     (select coalesce(sum(b.net - coalesce(b.handed, 0)), 0) from dbox b
                               where b.day_id in (select id from closed))),
    'by_box', (select coalesce(jsonb_agg(jsonb_build_object(
                 'box',           bx.box,
                 'shifts',        (select count(*) from sh where sh.box = bx.box),
                 'variance_iqd',  (select coalesce(sum(sh.cash_variance_iqd), 0) from sh where sh.box = bx.box),
                 'net_cash_iqd',  (select coalesce(sum(b.net), 0) from dbox b where b.box = bx.box),
                 'handed_in_iqd', (select coalesce(sum(b.handed), 0) from dbox b where b.box = bx.box))
                 order by bx.o), '[]'::jsonb)
                 from boxes bx
                where exists (select 1 from sh where sh.box = bx.box)
                   or exists (select 1 from dbox b where b.box = bx.box)))
    || case when v_detail in ('days', 'shifts') then jsonb_build_object(
         'days_total', (select count(*) from ds),
         -- the latest 100 days, listed in date order
         'days', (select coalesce(jsonb_agg(jsonb_build_object(
                    'business_date',  d.business_date,
                    'branch',         d.branch,
                    'status',         d.status,
                    'expected',       d.cash_expected_iqd,
                    'counted',        d.cash_counted_iqd,
                    'variance',       d.cash_variance_iqd,
                    'card_expected',  d.card_expected_iqd,
                    'card_batch',     d.card_terminal_batch_iqd,
                    'closed_by_name', (select s.display_name from staff s where s.id = d.closed_by),
                    'notes',          d.notes,
                    'boxes',          (select coalesce(jsonb_agg(jsonb_build_object('box', b.box, 'net', b.net, 'handed_in', b.handed)
                                                                 order by bx.o), '[]'::jsonb)
                                         from dbox b join boxes bx on bx.box = b.box where b.day_id = d.id))
                    order by d.business_date, d.branch, d.id), '[]'::jsonb)
                    from (select * from ds order by business_date desc, branch, id limit 100) d))
       else '{}'::jsonb end
    || case when v_detail = 'shifts' then jsonb_build_object(
         'shifts_total', (select count(*) from sh),
         -- the latest 200 shifts, listed in time order
         'shifts', (select coalesce(jsonb_agg(jsonb_build_object(
                      'business_date', t.business_date,
                      'branch',        t.branch,
                      'station',       t.station_id,
                      'box',           t.box,
                      'staff_id',      t.staff_id,
                      'staff_name',    (select s.display_name from staff s where s.id = t.staff_id),
                      'opened_at',     t.opened_at,
                      'closed_at',     t.closed_at,
                      'closed_via',    t.closed_via,
                      'expected',      t.cash_expected_iqd,
                      'counted',       t.cash_counted_iqd,
                      'variance',      t.cash_variance_iqd,
                      'handover_difference_iqd', t.handover_difference_iqd)
                      order by t.opened_at, t.id), '[]'::jsonb)
                      from (select * from sh order by opened_at desc, id limit 200) t))
       else '{}'::jsonb end
    into v_out;

  return v_out;
end $assistant_cash_closes_0479$;

-- ---------------------------------------------------------------------------
-- 4. Internals: one delivery as the apps read it; the push; the bill's guard.
-- ---------------------------------------------------------------------------
create or replace function app.delivery_json(p_id uuid, p_items boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $delivery_json_0479$
declare
  v_d     customer_deliveries%rowtype;
  v_t     tabs%rowtype;
  v_total bigint;
  v_paid  bigint;
  v_out   jsonb;
begin
  select * into v_d from customer_deliveries where id = p_id;
  if not found then
    return null;
  end if;
  select * into v_t from tabs where id = v_d.tab_id;
  v_total := case when v_t.status = 'settled' then v_t.total_iqd::bigint
                  else (select c.total_iqd from app.compute_tab_totals(v_t.id) c) end;
  v_paid := app.tab_net_paid(v_t.id);
  v_out := jsonb_build_object(
    'id',            v_d.id,
    'tab_id',        v_d.tab_id,
    'venue_id',      v_d.venue_id,
    'driver_id',     v_d.driver_id,
    'driver_name',   (select s.display_name from staff s where s.id = v_d.driver_id),
    'customer_name', v_d.customer_name,
    'phone',         v_d.phone,
    'address',       v_d.address,
    'note',          v_d.note,
    'step',          case when v_d.delivered_at is not null then 'delivered'
                          when v_d.on_the_way_at is not null then 'on_the_way'
                          else 'assigned' end,
    'paid',          v_t.status = 'settled',
    'cancelled',     v_t.status = 'void',
    'paid_by',       case when v_t.status = 'settled' then
                       (select p.method from payments p where p.tab_id = v_t.id order by p.created_at desc, p.id limit 1) end,
    'has_order',     exists (select 1 from orders o where o.tab_id = v_t.id and o.status <> 'voided'),
    'total_iqd',     coalesce(v_total, 0),
    'due_iqd',       case when v_t.status in ('open','awaiting_payment') then greatest(coalesce(v_total, 0) - v_paid, 0) else 0 end,
    'created_at',    v_d.created_at,
    'on_the_way_at', v_d.on_the_way_at,
    'delivered_at',  v_d.delivered_at,
    'paid_at',       case when v_t.status = 'settled' then v_t.settled_at end);
  if p_items then
    v_out := v_out || jsonb_build_object('items', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'name_en', mi.name_en, 'name_ar', mi.name_ar, 'qty', oi.qty,
               'line_total_iqd', oi.line_total_iqd, 'notes', oi.notes)
             order by o.placed_at, oi.id), '[]'::jsonb)
        from orders o
        join order_items oi on oi.order_id = o.id
        join menu_items mi on mi.id = oi.menu_item_id
       where o.tab_id = v_t.id and o.status <> 'voided' and not oi.voided));
  end if;
  return v_out;
end $delivery_json_0479$;
comment on function app.delivery_json(uuid, boolean) is
  'customer_deliveries (0479). Internal: one delivery as the till and the driver read it: who, where, driver, step (assigned, on_the_way, delivered), paid, cancelled, paid_by, has_order, total_iqd, due_iqd and the times; with p_items its lines.';
revoke all on function app.delivery_json(uuid, boolean) from public, anon, authenticated;
grant execute on function app.delivery_json(uuid, boolean) to service_role;

create or replace function app.delivery_notify(p_id uuid) returns void
language plpgsql security definer set search_path = public as $delivery_notify_0479$
declare
  v_driver uuid;
begin
  select driver_id into v_driver from customer_deliveries where id = p_id;
  perform app.notify_staff(array[v_driver], 'staff_task',
    jsonb_build_object('route', 'staff-delivery', 'id', p_id, 'title_key', 'delivery_new'),
    'delivery:' || p_id::text || ':' || v_driver::text);
end $delivery_notify_0479$;
comment on function app.delivery_notify(uuid) is
  'customer_deliveries (0479). Internal: tells a delivery''s driver about it. The push names neither the customer nor the address.';
revoke all on function app.delivery_notify(uuid) from public, anon, authenticated;
grant execute on function app.delivery_notify(uuid) to service_role;

create or replace function app.trg_orders_delivery_notify() returns trigger
language plpgsql security definer set search_path = public as $trg_orders_delivery_notify_0479$
declare
  v_id uuid;
begin
  update customer_deliveries set notified_at = now()
   where tab_id = new.tab_id and notified_at is null
  returning id into v_id;
  if v_id is not null then
    begin
      perform app.delivery_notify(v_id);
    exception when others then
      -- A push that cannot be queued never stops an order.
      perform app.monitor('db', 'error', 'delivery_notify_failed', sqlerrm,
                          jsonb_build_object('delivery_id', v_id, 'sqlstate', sqlstate));
    end;
  end if;
  return null;
end $trg_orders_delivery_notify_0479$;
comment on function app.trg_orders_delivery_notify() is
  'customer_deliveries (0479). AFTER INSERT on orders: the first order of a delivery''s bill tells its driver, once.';
revoke all on function app.trg_orders_delivery_notify() from public, anon, authenticated;
drop trigger if exists orders_delivery_notify on public.orders;
create trigger orders_delivery_notify after insert on public.orders
  for each row execute function app.trg_orders_delivery_notify();

create or replace function app.trg_tabs_delivery_no_merge() returns trigger
language plpgsql security definer set search_path = public as $trg_tabs_delivery_no_merge_0479$
begin
  if exists (select 1 from customer_deliveries d where d.tab_id in (new.id, new.merged_into_tab_id)) then
    raise exception 'DELIVERY_NO_MERGE' using errcode = 'P0001';
  end if;
  return new;
end $trg_tabs_delivery_no_merge_0479$;
comment on function app.trg_tabs_delivery_no_merge() is
  'customer_deliveries (0479). A bill with an address is never merged: the driver collects exactly its total.';
revoke all on function app.trg_tabs_delivery_no_merge() from public, anon, authenticated;
drop trigger if exists tabs_delivery_no_merge on public.tabs;
create trigger tabs_delivery_no_merge before update of merged_into_tab_id on public.tabs
  for each row when (new.merged_into_tab_id is not null and old.merged_into_tab_id is null)
  execute function app.trg_tabs_delivery_no_merge();

-- ---------------------------------------------------------------------------
-- 5. The till.
-- ---------------------------------------------------------------------------
create or replace function app.delivery_drivers(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $delivery_drivers_0479$
declare
  v_venue uuid;
begin
  if not app.is_staff('cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object('drivers', (
    select coalesce(jsonb_agg(jsonb_build_object('staff_id', s.id, 'name', s.display_name)
                              order by s.display_name, s.id), '[]'::jsonb)
      from staff s where s.id = any(app.staff_ids_with_roles(v_venue, array['driver']::staff_role[]))));
end $delivery_drivers_0479$;
comment on function app.delivery_drivers(uuid) is
  'customer_deliveries (0479). Cashier, manager, owner at the branch: {drivers: [{staff_id, name}]}, who can take a delivery there (driver as their job or a second one).';
revoke all on function app.delivery_drivers(uuid) from public, anon;
grant execute on function app.delivery_drivers(uuid) to authenticated;

create or replace function app.delivery_save(
  p_tab_id        uuid,
  p_driver_id     uuid,
  p_customer_name text,
  p_phone         text,
  p_address       text,
  p_note          text default null
) returns jsonb
language plpgsql security definer set search_path = public as $delivery_save_0479$
declare
  v_venue  uuid;
  v_tab    tabs%rowtype;
  v_d      customer_deliveries%rowtype;
  v_name   text := nullif(btrim(coalesce(app.safe_line(p_customer_name), '')), '');
  v_phone  text := nullif(btrim(coalesce(app.safe_line(p_phone), '')), '');
  v_addr   text := nullif(btrim(coalesce(app.safe_line(p_address), '')), '');
  v_note   text := nullif(btrim(coalesce(app.safe_line(p_note), '')), '');
  v_digits int;
  v_moved  boolean := false;
begin
  if not app.is_staff('cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := (select t.venue_id from tabs t where t.id = p_tab_id);
  if v_venue is null then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_venue, 'cashier', 'manager', 'owner') then
    raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);

  if v_name is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'customer_name';
  end if;
  v_digits := length(regexp_replace(translate(coalesce(v_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g'));
  if v_digits not between 7 and 15 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'phone';
  end if;
  if v_addr is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'address';
  end if;
  if length(v_name) > 80 or length(v_phone) > 30 or length(v_addr) > 300 or length(v_note) > 300 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001';
  end if;
  if not app.is_venue_driver(p_driver_id, v_venue) then
    raise exception 'DRIVER_NOT_FOUND' using errcode = 'P0001';
  end if;

  select * into v_tab from tabs where id = p_tab_id for update;
  select * into v_d from customer_deliveries where tab_id = p_tab_id for update;
  if v_d.id is null then
    if v_tab.status not in ('open', 'awaiting_payment') or v_tab.merged_into_tab_id is not null then
      raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
    end if;
    if v_tab.kind <> 'cafe' or v_tab.table_id is not null or v_tab.reservation_id is not null then
      raise exception 'DELIVERY_COUNTER_ONLY' using errcode = 'P0001';
    end if;
    insert into customer_deliveries (venue_id, tab_id, driver_id, customer_name, phone, address, note, created_by, notified_at)
    values (v_venue, p_tab_id, p_driver_id, v_name, v_phone, v_addr, v_note, auth.uid(),
            case when exists (select 1 from orders o where o.tab_id = p_tab_id) then now() end)
    returning * into v_d;
    v_moved := v_d.notified_at is not null;
  else
    if v_tab.status = 'void' or v_d.delivered_at is not null then
      raise exception 'DELIVERY_DONE' using errcode = 'P0001';
    end if;
    v_moved := v_d.driver_id <> p_driver_id and v_d.notified_at is not null;
    update customer_deliveries
       set customer_name = v_name, phone = v_phone, address = v_addr, note = v_note,
           -- Another driver starts from the beginning.
           on_the_way_at = case when driver_id = p_driver_id then on_the_way_at end,
           on_the_way_by = case when driver_id = p_driver_id then on_the_way_by end,
           driver_id = p_driver_id
     where id = v_d.id;
  end if;
  if v_moved then
    perform app.delivery_notify(v_d.id);
  end if;
  perform app.write_audit('delivery.save', 'customer_deliveries', v_d.id::text,
                          null, jsonb_build_object('tab_id', p_tab_id, 'driver_id', p_driver_id));
  return app.delivery_json(v_d.id);
end $delivery_save_0479$;
comment on function app.delivery_save(uuid, uuid, text, text, text, text) is
  'customer_deliveries (0479). Cashier, manager, owner at the bill''s branch: puts an address and a driver on an open café counter bill, or changes them until it is delivered. A new driver starts over and is told. Returns the delivery (app.delivery_json). TAB_NOT_FOUND, VENUE_MISMATCH, TAB_NOT_OPEN, DELIVERY_COUNTER_ONLY (a table, a booking, the shop), DELIVERY_DONE, DRIVER_NOT_FOUND, INVALID_ARGUMENT (hint customer_name, phone, address), TEXT_TOO_LONG. Audit delivery.save, without the customer.';
revoke all on function app.delivery_save(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function app.delivery_save(uuid, uuid, text, text, text, text) to authenticated;

create or replace function app.delivery_open(
  p_driver_id       uuid,
  p_customer_name   text,
  p_phone           text,
  p_address         text,
  p_note            text default null,
  p_venue_id        uuid default null,
  p_idempotency_key text default null,
  p_device_id       text default null
) returns jsonb
language plpgsql security definer set search_path = public as $delivery_open_0479$
declare
  v_venue  uuid;
  v_replay jsonb;
  v_tab    jsonb;
  v_result jsonb;
begin
  if not app.is_staff('cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue(p_device_id));
  if not app.is_staff_at(v_venue, 'cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_venue::text, true);
  v_replay := app.claim_replay(p_idempotency_key, 'delivery_open');
  if v_replay is not null then
    return v_replay;
  end if;
  v_tab := app.open_tab(null, left(app.safe_line(p_customer_name), 80), null, null, p_device_id, 'cafe');
  v_result := app.delivery_save((v_tab->>'tab_id')::uuid, p_driver_id, p_customer_name, p_phone, p_address, p_note)
              || jsonb_build_object('label', v_tab->>'label');
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $delivery_open_0479$;
comment on function app.delivery_open(uuid, text, text, text, text, uuid, text, text) is
  'customer_deliveries (0479). Cashier, manager, owner at the branch: opens a counter bill (app.open_tab) with its address and driver (app.delivery_save), both or neither. Online only. Returns the delivery and the bill''s label. Idempotent by key. NO_OPEN_DAY and delivery_save''s refusals.';
revoke all on function app.delivery_open(uuid, text, text, text, text, uuid, text, text) from public, anon;
grant execute on function app.delivery_open(uuid, text, text, text, text, uuid, text, text) to authenticated;

create or replace function app.deliveries_today(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $deliveries_today_0479$
declare
  v_venue uuid;
begin
  if not app.is_staff('cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'cashier', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object('deliveries', (
    select coalesce(jsonb_agg(app.delivery_json(x.id) order by x.created_at desc, x.id), '[]'::jsonb)
      from (select d.id, d.created_at
              from customer_deliveries d
              join tabs t on t.id = d.tab_id
              join day_sessions ds on ds.id = t.day_session_id
             where d.venue_id = v_venue and ds.status in ('open', 'closing')
             order by d.created_at desc, d.id
             limit 200) x));
end $deliveries_today_0479$;
comment on function app.deliveries_today(uuid) is
  'customer_deliveries (0479). Cashier, manager, owner at the branch: {deliveries: [app.delivery_json]} of the open day, paid and cancelled ones too, newest first, at most 200.';
revoke all on function app.deliveries_today(uuid) from public, anon;
grant execute on function app.deliveries_today(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The driver.
-- ---------------------------------------------------------------------------
create or replace function app.my_deliveries(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $my_deliveries_0479$
declare
  v_venue uuid;
begin
  if not app.is_staff('driver') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'driver') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object('deliveries', (
    select coalesce(jsonb_agg(app.delivery_json(x.id, true) order by x.created_at, x.id), '[]'::jsonb)
      from (select d.id, d.created_at
              from customer_deliveries d
              join tabs t on t.id = d.tab_id
             where d.driver_id = auth.uid() and d.venue_id = v_venue
               and d.created_at > now() - interval '7 days'
               and exists (select 1 from orders o where o.tab_id = d.tab_id)
               -- Finished ones leave the phone, and the address with them, after a day.
               and case when t.status = 'void' then d.created_at > now() - interval '24 hours'
                        when t.status = 'settled' and d.delivered_at is not null
                          then greatest(d.delivered_at, t.settled_at) > now() - interval '24 hours'
                        else true end
             order by d.created_at desc, d.id
             limit 100) x));
end $my_deliveries_0479$;
comment on function app.my_deliveries(uuid) is
  'customer_deliveries (0479). A driver at the branch: {deliveries: [app.delivery_json with items]}, their own alone, oldest first: everything still to do, and what was finished or cancelled in the last 24 hours. A bill with nothing sent yet is left out.';
revoke all on function app.my_deliveries(uuid) from public, anon;
grant execute on function app.my_deliveries(uuid) to authenticated;

create or replace function app.delivery_step(p_delivery_id uuid, p_step text) returns jsonb
language plpgsql security definer set search_path = public as $delivery_step_0479$
declare
  v_d      customer_deliveries%rowtype;
  v_status tab_status;
  v_tab    uuid;
begin
  if not app.is_staff('driver', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_d from customer_deliveries where id = p_delivery_id;
  if not found
     or not ((v_d.driver_id = auth.uid() and app.is_staff_at(v_d.venue_id, 'driver'))
             or app.is_staff_at(v_d.venue_id, 'manager', 'owner')) then
    raise exception 'DELIVERY_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_step is null or p_step not in ('on_the_way', 'delivered') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'step';
  end if;
  perform set_config('app.venue_id', v_d.venue_id::text, true);
  v_tab := v_d.tab_id;
  select t.status into v_status from tabs t where t.id = v_tab for update;
  select * into v_d from customer_deliveries where id = p_delivery_id for update;
  -- Given to someone else while this phone waited for the lock.
  if v_d.driver_id <> auth.uid() and not app.is_staff_at(v_d.venue_id, 'manager', 'owner') then
    raise exception 'DELIVERY_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_status = 'void' then
    raise exception 'DELIVERY_CANCELLED' using errcode = 'P0001';
  end if;
  -- A step already taken answers as it did: a retry after a lost signal.
  if (p_step = 'on_the_way' and v_d.on_the_way_at is not null)
     or (p_step = 'delivered' and v_d.delivered_at is not null) then
    return app.delivery_json(v_d.id, true);
  end if;
  if p_step = 'on_the_way' then
    if not exists (select 1 from orders o where o.tab_id = v_tab and o.status <> 'voided') then
      raise exception 'DELIVERY_EMPTY' using errcode = 'P0001';
    end if;
    update customer_deliveries set on_the_way_at = now(), on_the_way_by = auth.uid() where id = v_d.id;
  else
    if v_d.on_the_way_at is null then
      raise exception 'INVALID_TRANSITION' using errcode = 'P0001';
    end if;
    update customer_deliveries set delivered_at = now(), delivered_by = auth.uid() where id = v_d.id;
  end if;
  perform app.write_audit('delivery.step', 'customer_deliveries', v_d.id::text, null,
                          jsonb_build_object('step', p_step));
  return app.delivery_json(v_d.id, true);
end $delivery_step_0479$;
comment on function app.delivery_step(uuid, text) is
  'customer_deliveries (0479). Its driver, or a manager or the owner at the branch: on_the_way, then delivered. A step already taken changes nothing. Returns the delivery with its items. DELIVERY_NOT_FOUND (also for another driver''s), DELIVERY_CANCELLED, DELIVERY_EMPTY (nothing sent yet), INVALID_TRANSITION (delivered before on_the_way), INVALID_ARGUMENT (hint step). Audit delivery.step.';
revoke all on function app.delivery_step(uuid, text) from public, anon;
grant execute on function app.delivery_step(uuid, text) to authenticated;

create or replace function app.delivery_pay(
  p_delivery_id        uuid,
  p_method             payment_method,
  p_expected_total_iqd bigint,
  p_idempotency_key    text
) returns jsonb
language plpgsql security definer set search_path = public as $delivery_pay_0479$
declare
  v_d       customer_deliveries%rowtype;
  v_due     bigint;
  v_result  jsonb;
  v_payment payments%rowtype;
begin
  if not app.is_staff('driver') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_d from customer_deliveries where id = p_delivery_id;
  if not found or v_d.driver_id <> auth.uid() or not app.is_staff_at(v_d.venue_id, 'driver') then
    raise exception 'DELIVERY_NOT_FOUND' using errcode = 'P0001';
  end if;
  if p_method is null or p_expected_total_iqd is null or nullif(btrim(coalesce(p_idempotency_key, '')), '') is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'payment';
  end if;
  perform set_config('app.venue_id', v_d.venue_id::text, true);

  perform 1 from tabs t where t.id = v_d.tab_id for update;
  -- Given to someone else while this phone waited for the lock.
  select * into v_d from customer_deliveries where id = p_delivery_id for update;
  if v_d.driver_id <> auth.uid() then
    raise exception 'DELIVERY_NOT_FOUND' using errcode = 'P0001';
  end if;
  if (select t.status from tabs t where t.id = v_d.tab_id) = 'void' then
    raise exception 'DELIVERY_CANCELLED' using errcode = 'P0001';
  end if;
  if v_d.delivered_at is null then
    raise exception 'DELIVERY_NOT_DELIVERED' using errcode = 'P0001';
  end if;
  v_due := (select c.total_iqd from app.compute_tab_totals(v_d.tab_id) c) - app.tab_net_paid(v_d.tab_id);
  -- All that is owed, exactly: the bill is closed or nothing happens.
  v_result := app.settle_tab_core(v_d.tab_id, p_method, case when p_method = 'cash' then v_due end, null,
                                  p_idempotency_key, null, p_expected_total_iqd, auth.uid());

  if p_method = 'cash' and not (v_result->>'duplicate')::boolean then
    select * into v_payment from payments where id = (v_result->>'payment_id')::uuid;
    perform app.lock_main_cash(v_d.venue_id);
    insert into driver_cash_entries (venue_id, driver_id, kind, amount_iqd, delta_iqd, payment_id, occurred_on, logged_by)
    values (v_d.venue_id, auth.uid(), 'delivery', v_payment.amount_iqd, v_payment.amount_iqd, v_payment.id,
            app.venue_business_date(v_d.venue_id), auth.uid());
  end if;
  return app.delivery_json(v_d.id, true)
         || jsonb_build_object('balance_iqd', app.driver_cash_balance(v_d.venue_id, auth.uid()));
end $delivery_pay_0479$;
comment on function app.delivery_pay(uuid, payment_method, bigint, text) is
  'customer_deliveries (0479). Its driver, once delivered: takes everything still owed, cash or card, and closes the bill. Cash is added to the driver''s balance and is in no drawer. p_expected_total_iqd is the bill''s total they were shown (TOTAL_CHANGED). Returns the delivery with its items and balance_iqd. Idempotent by key (required). DELIVERY_NOT_FOUND (also for another driver''s), DELIVERY_NOT_DELIVERED, DELIVERY_CANCELLED, ALREADY_PAID and TAB_NOT_OPEN (paid at the till meanwhile), FORBIDDEN. Audit tab.settle.';
revoke all on function app.delivery_pay(uuid, payment_method, bigint, text) from public, anon;
grant execute on function app.delivery_pay(uuid, payment_method, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. The customer's details go after 90 days.
-- ---------------------------------------------------------------------------
create or replace function app.delivery_purge_due() returns int
language plpgsql security definer set search_path = public as $delivery_purge_due_0479$
declare
  v_n int;
begin
  update customer_deliveries
     set customer_name = null, phone = null, address = null, note = null, purged_at = now()
   where purged_at is null and created_at < now() - interval '90 days';
  get diagnostics v_n = row_count;
  return v_n;
end $delivery_purge_due_0479$;
comment on function app.delivery_purge_due() is
  'customer_deliveries (0479). Service role (cron tp_delivery_purge, nightly): empties the name, phone, address and note of every delivery older than 90 days. Returns how many.';
revoke all on function app.delivery_purge_due() from public, anon, authenticated;
grant execute on function app.delivery_purge_due() to service_role;

do $delivery_cron_0479$
begin
  perform app.ensure_cron('tp_delivery_purge', '20 2 * * *', 'select app.delivery_purge_due();');
end $delivery_cron_0479$;
