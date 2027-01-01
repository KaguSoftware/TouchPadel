-- 0472_receipt_payment — Majed 2026-12-29: "staff take a picture of the receipt
-- ... it is matched into the stock ... it automatically adds and deducts the
-- price from the safe ... this feature must be very solid."
--
-- WHY. 0237 put a scanned receipt's lines into stock and stopped there: no
-- money moved, so the safe had to be typed by hand on another page (or was
-- forgotten); a line the manager left unmatched vanished without a word; the
-- same paper photographed twice, or bought by the driver and scanned later,
-- was booked twice; and a wrong confirm could not be taken back.
--
-- WHAT CHANGES.
--   * supplier_receipts: paid_from (safe, bank, later, already), paid_iqd,
--     paid_at, paid_by, and shop_delivery_id (the shop half of a mixed
--     receipt); supplier_receipt_lines.not_stock (a delivery fee, a tip);
--     deliveries.undone_at. A confirmed receipt may have no delivery (every
--     line not stock), but then nothing of it is missing either.
--   * main_cash_entries takes source receipt (one live row per receipt, by the
--     index 0343 already has).
--   * app.confirm_receipt (0240 no longer) books stock AND the payment in one
--     transaction. New callers name p_paid_from; then every read line must be
--     booked or named in p_not_stock (RECEIPT_LINES_LEFT), and a receipt that
--     looks already booked is refused (RECEIPT_LOOKS_DOUBLE) until the manager
--     says it is another one (p_accept_double). A call without p_paid_from (a
--     station not yet updated) books stock as before and leaves the payment to
--     app.pay_receipt.
--     Unlike wages and advances (main_cash_record_payment, 0387) a payment
--     from the safe above its balance is NOT refused: the money already left,
--     and the paper proves it. The screen says the safe goes below zero, as
--     main_cash_pay allows by hand.
--   * app.receive_delivery_internal (0389 no longer): a receipt's shop lines go
--     to the shop store, as Goods in's already did (source receipt was refused).
--   * app.receipt_detail (0240 no longer): for MGMT also what each item cost the
--     last time, the safe's balance, and what this receipt looks like a copy of.
--   * New: app.pay_receipt (a receipt taken on credit is paid later),
--     app.undo_receipt (stock and payment taken back together, with a reason),
--     app.receipts_booked (the last 30 days, and everything still unpaid).
--   * app.stock_today (0404 no longer): a delivery that was undone is not in
--     the day's log.
--
-- covered by packages/db/tests/receipt-payment.test.ts (stack), and
-- receipts.test.ts for what did not change.

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Columns and constraints.
-- ---------------------------------------------------------------------------
alter table supplier_receipts
  add column if not exists paid_from        text,
  add column if not exists paid_iqd         iqd,
  add column if not exists paid_at          timestamptz,
  add column if not exists paid_by          uuid references staff(id),
  add column if not exists shop_delivery_id uuid references deliveries(id);

alter table supplier_receipts drop constraint if exists supplier_receipts_confirmed_chk;
alter table supplier_receipts add constraint supplier_receipts_confirmed_chk check (
  (status = 'confirmed') = (confirmed_at is not null)
  and (status = 'confirmed' or (delivery_id is null and shop_delivery_id is null))) not valid;
alter table supplier_receipts validate constraint supplier_receipts_confirmed_chk;

alter table supplier_receipts drop constraint if exists supplier_receipts_paid_chk;
alter table supplier_receipts add constraint supplier_receipts_paid_chk check (
  (paid_from is null or (paid_from in ('safe','bank','later','already') and status = 'confirmed'))
  and (paid_from is null or paid_from = 'already' or paid_iqd is not null)
  and ((paid_at is not null) = coalesce(paid_from in ('safe','bank'), false))
  and (paid_at is null) = (paid_by is null)) not valid;
alter table supplier_receipts validate constraint supplier_receipts_paid_chk;

comment on column supplier_receipts.paid_from is
  'How the receipt was paid (0472): safe or bank (a main_cash_entries row, source receipt), later (still owed to the supplier: app.pay_receipt), already (paid or logged somewhere else: nothing is written). Null on an open receipt, and on one confirmed by a station older than 0472.';
comment on column supplier_receipts.paid_iqd is
  'What was paid, or is owed for paid_from later: the paper''s total, which includes the lines that are not stock.';
comment on column supplier_receipts.shop_delivery_id is
  'The shop store''s own delivery when a receipt mixed café and Touch Shop products (0472); delivery_id is the café''s.';

alter table supplier_receipt_lines add column if not exists not_stock boolean not null default false;
comment on column supplier_receipt_lines.not_stock is
  'The manager said this line is not stock (a delivery fee, a tip): paid for with the receipt, never booked (0472).';

alter table deliveries add column if not exists undone_at timestamptz;
comment on column deliveries.undone_at is
  'When app.undo_receipt took this delivery back out of stock (0472). Its lines stay as the record; its cost is no longer the last price paid.';

alter table main_cash_entries drop constraint if exists main_cash_source_chk;
alter table main_cash_entries add constraint main_cash_source_chk check (
  source in ('manual','day_close','wage','wage_advance','coach_pay','receipt')
  and (source in ('manual','day_close')) = (source_id is null)
  and (source <> 'day_close' or (kind = 'hand_in' and day_session_id is not null))
  and (source not in ('wage','wage_advance','coach_pay','receipt') or kind = 'payment')) not valid;
alter table main_cash_entries validate constraint main_cash_source_chk;

-- A receipt links two deliveries now: both are checked to be its own branch's.
drop trigger if exists zz_branch_guard on supplier_receipts;
create trigger zz_branch_guard before insert or update or delete on supplier_receipts
  for each row execute function app.trg_branch_guard('scoped', 'suppliers', 'supplier_id',
    'deliveries', 'delivery_id', 'deliveries', 'shop_delivery_id');

-- ---------------------------------------------------------------------------
-- 2. app.receive_delivery_internal — a receipt's shop products go to the shop.
-- ---------------------------------------------------------------------------
create or replace function app.receive_delivery_internal(p_venue uuid, p_location stock_location, p_lines jsonb, p_supplier_name text, p_notes text, p_device_id text, p_supplier_id uuid, p_source text) returns jsonb
language plpgsql SECURITY DEFINER set search_path = public as $receive_delivery_internal_0472$
declare
  v_delivery deliveries%rowtype;
  v_line     jsonb;
  v_ing      ingredients%rowtype;
  v_dl_id    uuid;
  v_batch_id uuid;
  v_expiry   date;
  v_qty      numeric;
  v_cost     numeric;
  v_csource  text;
  v_batches  uuid[] := '{}';
  v_retail   jsonb;
  v_rest     jsonb;
  v_shop     jsonb;
begin
  if p_venue is null or p_location is null or p_source is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'location';
  end if;

  -- 0389 (F-36): a shop product bought with the café's goods (a driver
  -- purchase, a scanned receipt, Goods in) goes into the shop store, never a
  -- refusal. All the lines shop products: the whole delivery is the shop's;
  -- some of them: they become their own shop delivery, booked first, and the
  -- rest stay here. The shop store itself still takes only shop products, and
  -- a staff log (p_source staff_log) still books only into its own store.
  if p_source in ('goods_in', 'receipt') and p_location <> 'shop' and p_lines is not null and jsonb_typeof(p_lines) = 'array' then
    select coalesce(jsonb_agg(l.e order by l.n) filter (where i.kind = 'retail'), '[]'::jsonb),
           coalesce(jsonb_agg(l.e order by l.n) filter (where i.kind is distinct from 'retail'), '[]'::jsonb)
      into v_retail, v_rest
      from jsonb_array_elements(p_lines) with ordinality l(e, n)
      left join ingredients i
        on i.id = case when (l.e->>'ingredient_id') ~ '^[0-9a-fA-F-]{36}$' then (l.e->>'ingredient_id')::uuid end
       and i.venue_id = p_venue;
    if jsonb_array_length(v_retail) > 0 then
      if jsonb_array_length(v_rest) = 0 then
        p_location := 'shop';
      else
        v_shop := app.receive_delivery_internal(p_venue, 'shop', v_retail, p_supplier_name, p_notes,
                                                p_device_id, p_supplier_id, p_source);
        p_lines := v_rest;
      end if;
    end if;
  end if;

  -- The count lock (M5, V19), shared: a manager's count at this store waits
  -- for this receipt, and this receipt never lands in the middle of one.
  perform pg_advisory_xact_lock_shared(
    hashtextextended('stock_count:' || p_venue::text || ':' || p_location::text, 0));
  if exists (select 1 from stock_counts
              where venue_id = p_venue and location = p_location
                and source = 'operator' and finalized_at is null) then
    raise exception 'STORE_BEING_COUNTED' using errcode = 'P0001', hint = p_location::text;
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'EMPTY_DELIVERY' using errcode = 'P0001';
  end if;

  insert into deliveries (venue_id, location, source, received_by, supplier_name, supplier_id, notes)
  values (p_venue, p_location, p_source, auth.uid(), p_supplier_name, p_supplier_id, p_notes)
  returning * into v_delivery;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into v_ing from ingredients
     where id = (v_line->>'ingredient_id')::uuid and is_active and venue_id = p_venue;
    if not found then
      raise exception 'INGREDIENT_NOT_FOUND' using errcode = 'P0001',
        detail = coalesce(v_line->>'ingredient_id', '(missing ingredient_id)');
    end if;
    -- 0245: shop stock lives in the shop store only, and the shop store holds only shop stock.
    perform app.assert_store_for_kind(v_ing.kind, p_location);

    v_qty  := (v_line->>'qty_received')::numeric;
    v_cost := (v_line->>'unit_cost_iqd')::numeric;
    if v_qty is null or v_qty < 0 or v_cost is null or v_cost < 0 then
      raise exception 'INVALID_LINE' using errcode = 'P0001', detail = v_line::text;
    end if;
    v_csource := coalesce(v_line->>'cost_source', 'entered');
    if v_csource not in ('entered', 'last_batch', 'pack', 'none') then
      raise exception 'INVALID_LINE' using errcode = 'P0001', detail = v_line::text;
    end if;

    -- Expiry: captured per line, else derived from shelf_life_days, else null.
    v_expiry := coalesce(
      (v_line->>'expiry_date')::date,
      case when v_ing.shelf_life_days is not null
           then current_date + v_ing.shelf_life_days end);

    insert into delivery_lines (delivery_id, ingredient_id, qty_expected, qty_received, unit_cost_iqd, expiry_date,
                                cost_source)
    values (v_delivery.id, v_ing.id, (v_line->>'qty_expected')::numeric, v_qty, v_cost, v_expiry,
            v_csource)
    returning id into v_dl_id;

    if v_qty > 0 then
      insert into stock_batches (ingredient_id, delivery_line_id, expiry_date, qty_received, qty_remaining, unit_cost_iqd,
                                 venue_id, location)
      values (v_ing.id, v_dl_id, v_expiry, v_qty, v_qty, v_cost,
              p_venue, p_location)
      returning id into v_batch_id;
      v_batches := v_batches || v_batch_id;

      insert into stock_movements (ingredient_id, batch_id, movement_type, qty_delta,
                                   unit_cost_iqd, delivery_line_id, staff_id, device_id, venue_id, location)
      values (v_ing.id, v_batch_id, 'goods_in', v_qty, v_cost, v_dl_id, auth.uid(), p_device_id, p_venue, p_location);
    end if;
  end loop;

  return jsonb_build_object('delivery_id', v_delivery.id, 'batch_ids', to_jsonb(v_batches))
         || case when v_shop is null then '{}'::jsonb
                 else jsonb_build_object('shop_delivery_id', v_shop->'delivery_id',
                                         'shop_batch_ids', v_shop->'batch_ids') end;
end $receive_delivery_internal_0472$;

comment on function app.receive_delivery_internal(uuid, stock_location, jsonb, text, text, text, uuid, text) is
  'stock_locations (D4), 0472. Internal: books one delivery into a store (p_source goods_in, receipt or staff_log): a delivery line, a batch and a goods_in movement per line, each naming the venue and the store; a line may carry cost_source (default entered). 0389, and 0472 for a receipt: shop products (kind retail) delivered to another store go to the shop store: the whole delivery when every line is one, else their own shop delivery first (shop_delivery_id, shop_batch_ids in the answer). Takes the store''s count lock shared first. Returns {delivery_id, batch_ids[, shop_delivery_id, shop_batch_ids]}. STORE_BEING_COUNTED (hint the store), EMPTY_DELIVERY, INGREDIENT_NOT_FOUND (inactive, unknown or another venue''s), INVALID_ARGUMENT (hint kind: a café item into the shop store), INVALID_LINE. Reached through receive_delivery, receive_purchase (via receive_delivery), confirm_receipt, log_stock and create_shop_product; the caller guards, claims and audits.';
revoke all on function app.receive_delivery_internal(uuid, stock_location, jsonb, text, text, text, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. app.receipt_doubles — internal: what a receipt looks like a copy of.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_doubles(p_receipt uuid, p_total bigint, p_supplier uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $receipt_doubles_0472$
declare
  v_r     supplier_receipts%rowtype;
  v_total bigint;
  v_sup   uuid;
  v_day   date;
  v_out   jsonb;
begin
  select * into v_r from supplier_receipts where id = p_receipt;
  if not found then
    return '[]'::jsonb;
  end if;
  v_total := coalesce(p_total, v_r.total_iqd_read::bigint);
  v_sup   := coalesce(p_supplier, v_r.supplier_id);
  v_day   := coalesce(v_r.receipt_date, v_r.created_at::date);

  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', x.kind, 'id', x.id, 'booked', x.booked, 'at', x.at,
           'name', x.name, 'total_iqd', x.total) order by x.booked desc, x.at desc, x.id), '[]'::jsonb)
    into v_out
    from (
      -- The same paper photographed twice: one total, no two different
      -- suppliers, and one date. A supplier who brings the same milk for the
      -- same price every day prints a new date, so printed dates that differ
      -- count only within a few hours (one of them misread); with a date
      -- missing, within three days. No total on one of them: supplier and date
      -- have to agree.
      select 'receipt' as kind, r.id, r.status = 'confirmed' as booked,
             coalesce(r.confirmed_at, r.created_at) as at,
             coalesce(s.name, r.supplier_name_read) as name,
             coalesce(r.paid_iqd, r.total_iqd_read)::bigint as total
        from supplier_receipts r
        left join suppliers s on s.id = r.supplier_id
       where r.venue_id = v_r.venue_id and r.id <> v_r.id
         and r.status in ('read', 'confirmed')
         and r.created_at > v_r.created_at - interval '60 days'
         and coalesce(r.supplier_id = v_sup, true)
         and case when r.receipt_date is not null and v_r.receipt_date is not null
                  then r.receipt_date = v_r.receipt_date
                       or abs(extract(epoch from r.created_at - v_r.created_at)) < 6 * 3600
                  else abs(coalesce(r.receipt_date, r.created_at::date) - v_day) <= 3 end
         and (coalesce(r.paid_iqd, r.total_iqd_read)::bigint = v_total
              or ((v_total is null or coalesce(r.paid_iqd, r.total_iqd_read) is null)
                  and r.supplier_id = v_sup and r.receipt_date = v_r.receipt_date))
      union all
      -- The driver typed the same shopping in (record_purchase).
      select 'purchase', p.id, true, p.bought_at, p.shop_name, p.total_iqd::bigint
        from purchases p
       where p.venue_id = v_r.venue_id and p.total_iqd::bigint = v_total
         and p.bought_at between v_r.created_at - interval '7 days' and v_r.created_at + interval '7 days'
      union all
      -- Somebody already wrote the payment on the Safe page by hand.
      select 'safe', e.id, true, e.logged_at, e.payee, e.amount_iqd::bigint
        from main_cash_entries e
       where e.venue_id = v_r.venue_id and e.kind = 'payment' and e.source = 'manual'
         and e.voided_at is null and e.amount_iqd::bigint = v_total
         and e.category in ('supplier', 'shopping', 'other')
         and e.logged_at between v_r.created_at - interval '7 days' and v_r.created_at + interval '7 days'
       limit 20) x;
  return v_out;
end $receipt_doubles_0472$;

comment on function app.receipt_doubles(uuid, bigint, uuid) is
  'receipt_payment (0472). Internal: what a receipt may be a second copy of, newest booked first: [{kind receipt|purchase|safe, id, booked, at, name, total_iqd}]. receipt: another one with the same total and date (within 3 days when a date is missing, within 6 hours when two printed dates differ) unless their suppliers differ, or the same supplier and date when a total is missing (60 days back); purchase: the driver''s, same total, within 7 days; safe: a payment typed on the Safe page, same amount, within 7 days. booked false: still waiting to be checked. Reached through receipt_detail and confirm_receipt.';
revoke all on function app.receipt_doubles(uuid, bigint, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. app.receipt_write_payment — internal: the receipt's one safe row.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_write_payment(p_receipt uuid, p_venue uuid, p_paid_from text, p_amount bigint, p_payee text) returns uuid
language plpgsql security definer set search_path = public as $receipt_write_payment_0472$
declare
  v_id uuid;
begin
  -- After every stock lock, as wages and coach pay take it last (0343).
  perform app.lock_main_cash(p_venue);
  insert into main_cash_entries (venue_id, kind, amount_iqd, delta_iqd, paid_from, category, payee,
                                 source, source_id, occurred_on, logged_by)
  values (p_venue, 'payment', p_amount,
          case p_paid_from when 'safe' then -p_amount else 0 end,
          p_paid_from, 'supplier', left(nullif(btrim(coalesce(app.safe_line(p_payee), '')), ''), 80),
          'receipt', p_receipt, app.venue_business_date(p_venue), auth.uid())
  returning id into v_id;
  return v_id;
end $receipt_write_payment_0472$;

comment on function app.receipt_write_payment(uuid, uuid, text, bigint, text) is
  'receipt_payment (0472). Internal: writes a receipt''s payment to the safe ledger (category supplier, source receipt; the unique index keeps one live row per receipt). From the safe it may take the balance below zero, as main_cash_pay does: the money is already gone. Reached through confirm_receipt and pay_receipt, which guard, check and audit.';
revoke all on function app.receipt_write_payment(uuid, uuid, text, bigint, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. app.confirm_receipt — stock and the payment, together. The six-argument
--    one goes, or a call that names no payment would fit both.
-- ---------------------------------------------------------------------------
drop function if exists app.confirm_receipt(uuid, jsonb, uuid, text, text, text);
create or replace function app.confirm_receipt(p_id uuid, p_lines jsonb, p_supplier_id uuid default null, p_supplier_name text default null, p_location text default null, p_idempotency_key text default null, p_paid_from text default null, p_paid_iqd bigint default null, p_not_stock uuid[] default null, p_accept_double boolean default false) returns jsonb
language plpgsql SECURITY DEFINER set search_path = public as $confirm_receipt_0472$
declare
  c_uuid     constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_replay   jsonb;
  v_r        supplier_receipts%rowtype;
  v_loc      stock_location;
  v_sname    text := nullif(btrim(coalesce(p_supplier_name, '')), '');
  v_el       jsonb;
  v_lid      uuid;
  v_ing      uuid;
  v_line     supplier_receipt_lines%rowtype;
  v_seen     uuid[] := '{}';
  v_payload  jsonb := '[]'::jsonb;
  v_learn    jsonb := '[]'::jsonb;
  v_delivery jsonb;
  v_result   jsonb;
  v_alias    text;
  v_supplier uuid := p_supplier_id;
  v_prev     uuid;
  v_skip     uuid[] := coalesce(p_not_stock, '{}'::uuid[]);
  v_paid     bigint;
  v_left     int;
  v_entry    uuid;
  v_cafe     uuid;
  v_shop     uuid;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_loc := app.parse_stock_location(p_location, 'cafe');

  -- Claimed before the receipt's state is read (receive_purchase, 0200): a
  -- retry under the same key returns the first delivery; a new key finds the
  -- receipt confirmed.
  v_replay := app.claim_replay(p_idempotency_key, 'confirm_receipt');
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_r from supplier_receipts where id = p_id for update;
  if not found or not (v_r.venue_id = any(app.staff_venue_ids())) then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_r.venue_id, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- receive_delivery_internal's inserts and the branch guard read it.
  perform set_config('app.venue_id', v_r.venue_id::text, true);

  if v_r.status in ('confirmed','rejected') then
    raise exception 'RECEIPT_ALREADY_DONE' using errcode = 'P0001';
  end if;
  if v_r.status = 'reading' and v_r.reading_started_at > now() - interval '3 minutes' then
    raise exception 'RECEIPT_BUSY' using errcode = 'P0001';
  end if;
  if length(v_sname) > 80 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'supplier_name';
  end if;
  if p_supplier_id is not null then
    select coalesce(v_sname, s.name) into v_sname
      from suppliers s where s.id = p_supplier_id and s.venue_id = v_r.venue_id;
    if not found then
      raise exception 'SUPPLIER_NOT_FOUND' using errcode = 'P0001';
    end if;
  elsif v_sname is null and v_r.supplier_id is not null then
    -- No supplier chosen and no name typed: the one guessed from the
    -- reading, so the delivery and the aliases keep it (0240).
    select s.id, s.name into v_supplier, v_sname
      from suppliers s where s.id = v_r.supplier_id and s.venue_id = v_r.venue_id;
  end if;

  if p_paid_from is not null and p_paid_from not in ('safe','bank','later','already') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'paid_from';
  end if;
  v_paid := coalesce(p_paid_iqd, v_r.total_iqd_read::bigint);
  if (p_paid_from in ('safe','bank','later') and v_paid is null)
     or (p_paid_from is not null and v_paid is not null and v_paid not between 1 and 1000000000) then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'paid';
  end if;
  if exists (select 1 from unnest(v_skip) x
              where x is null
                 or not exists (select 1 from supplier_receipt_lines l where l.id = x and l.receipt_id = v_r.id)) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'not_stock';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array'
     -- Nothing for stock is a receipt only when its lines were said to be
     -- something else (gas, a repair part) and how it was paid is known.
     or (jsonb_array_length(p_lines) = 0 and (p_paid_from is null or cardinality(v_skip) = 0)) then
    raise exception 'EMPTY_DELIVERY' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_lines) > 200 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
  end if;
  for v_el in select e from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_el) <> 'object' or coalesce(v_el->>'ingredient_id', '') !~ c_uuid then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
    end if;
    v_ing := (v_el->>'ingredient_id')::uuid;
    if v_el ? 'line_id' and v_el->>'line_id' is not null then
      if v_el->>'line_id' !~ c_uuid then
        raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
      end if;
      v_lid := (v_el->>'line_id')::uuid;
      select * into v_line from supplier_receipt_lines where id = v_lid and receipt_id = v_r.id;
      if not found or v_lid = any(v_seen) or v_lid = any(v_skip) then
        raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'lines';
      end if;
      v_seen := v_seen || v_lid;
      v_learn := v_learn || jsonb_build_array(jsonb_build_object(
                   'line_id', v_lid, 'ingredient_id', v_ing,
                   'manual', v_line.ingredient_id is distinct from v_ing));
    end if;
    v_payload := v_payload || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                   'ingredient_id', v_ing,
                   'qty_received',  v_el->'qty_received',
                   'unit_cost_iqd', v_el->'unit_cost_iqd',
                   'expiry_date',   v_el->'expiry_date',
                   'cost_source',   'entered')));
  end loop;

  if p_paid_from is not null then
    -- Every line of the paper is stock or said not to be: none is lost.
    select count(*) into v_left
      from supplier_receipt_lines l
     where l.receipt_id = v_r.id and not (l.id = any(v_seen)) and not (l.id = any(v_skip));
    if v_left > 0 then
      raise exception 'RECEIPT_LINES_LEFT' using errcode = 'P0001', hint = v_left::text;
    end if;
    -- One confirm at a time per branch, so two copies of one paper confirmed
    -- together see each other.
    perform pg_advisory_xact_lock(hashtextextended('receipt_confirm:' || v_r.venue_id::text, 0));
    if not coalesce(p_accept_double, false)
       and jsonb_path_exists(app.receipt_doubles(v_r.id, v_paid, v_supplier), '$[*] ? (@.booked == true)') then
      raise exception 'RECEIPT_LOOKS_DOUBLE' using errcode = 'P0001';
    end if;
  end if;

  if jsonb_array_length(v_payload) > 0 then
    v_delivery := app.receive_delivery_internal(v_r.venue_id, v_loc, v_payload, v_sname,
                                                'receipt ' || v_r.id::text, null, v_supplier, 'receipt');
    v_cafe := (v_delivery->>'delivery_id')::uuid;
    v_shop := (v_delivery->>'shop_delivery_id')::uuid;
  end if;

  update supplier_receipt_lines
     set not_stock     = (id = any(v_skip)),
         ingredient_id = case when id = any(v_skip) then null else ingredient_id end,
         match_source  = case when id = any(v_skip) then 'none' else match_source end,
         confidence    = case when id = any(v_skip) then null else confidence end
   where receipt_id = v_r.id and (not_stock or id = any(v_skip));

  -- What the manager accepted becomes the line's match, and its wording an
  -- alias of that ingredient (this supplier's when one was chosen).
  for v_el in select e from jsonb_array_elements(v_learn) e loop
    v_lid := (v_el->>'line_id')::uuid;
    v_ing := (v_el->>'ingredient_id')::uuid;
    update supplier_receipt_lines
       set ingredient_id = v_ing,
           match_source  = case when (v_el->>'manual')::boolean then 'manual' else match_source end,
           confidence    = case when (v_el->>'manual')::boolean then null else confidence end
     where id = v_lid;
    select left(app.search_norm(text_read), 200) into v_alias
      from supplier_receipt_lines where id = v_lid;
    continue when coalesce(v_alias, '') = '';
    -- A wording that already meant another ingredient is re-pointed, and
    -- the re-point audited (0240): only managers confirm, so it is theirs.
    select a.ingredient_id into v_prev
      from ingredient_aliases a
     where a.venue_id = v_r.venue_id
       and coalesce(a.supplier_id, '00000000-0000-0000-0000-000000000000'::uuid)
           = coalesce(v_supplier, '00000000-0000-0000-0000-000000000000'::uuid)
       and a.alias_norm = v_alias;
    insert into ingredient_aliases (venue_id, supplier_id, alias_norm, ingredient_id, created_by)
    values (v_r.venue_id, v_supplier, v_alias, v_ing, auth.uid())
    on conflict (venue_id, (coalesce(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid)), alias_norm)
    do update set ingredient_id = excluded.ingredient_id,
                  uses          = case when ingredient_aliases.ingredient_id = excluded.ingredient_id
                                       then ingredient_aliases.uses + 1 else 1 end,
                  last_used_at  = now();
    if v_prev is not null and v_prev <> v_ing then
      perform app.write_audit('ingredient_alias.repoint', 'ingredient_aliases', v_alias,
                              jsonb_build_object('ingredient_id', v_prev, 'supplier_id', v_supplier),
                              jsonb_build_object('ingredient_id', v_ing, 'receipt_id', v_r.id));
    end if;
  end loop;

  if p_paid_from in ('safe','bank') then
    v_entry := app.receipt_write_payment(v_r.id, v_r.venue_id, p_paid_from, v_paid,
                                         coalesce(v_sname, v_r.supplier_name_read));
  end if;

  update supplier_receipts
     set status           = 'confirmed',
         delivery_id      = v_cafe,
         shop_delivery_id = v_shop,
         confirmed_by     = auth.uid(),
         confirmed_at     = now(),
         supplier_id      = coalesce(v_supplier, supplier_id),
         paid_from        = p_paid_from,
         paid_iqd         = case when p_paid_from is not null then v_paid end,
         paid_at          = case when v_entry is not null then now() end,
         paid_by          = case when v_entry is not null then auth.uid() end
   where id = v_r.id;

  perform app.write_audit('receipt.confirm', 'supplier_receipts', v_r.id::text,
                          jsonb_build_object('status', v_r.status),
                          jsonb_build_object('status', 'confirmed',
                                             'delivery_id', v_cafe,
                                             'lines', jsonb_array_length(v_payload),
                                             'not_stock', cardinality(v_skip),
                                             'paid_from', p_paid_from,
                                             'accepted_double', coalesce(p_accept_double, false),
                                             'supplier_id', v_supplier,
                                             'location', v_loc));

  v_result := jsonb_build_object('receipt_id', v_r.id,
                                 'delivery_id', v_cafe,
                                 'batch_ids', coalesce(v_delivery->'batch_ids', '[]'::jsonb)
                                              || coalesce(v_delivery->'shop_batch_ids', '[]'::jsonb),
                                 'paid_from', p_paid_from,
                                 'safe_balance_iqd', case when v_entry is not null
                                                          then app.main_cash_balance(v_r.venue_id) end);
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $confirm_receipt_0472$;

comment on function app.confirm_receipt(uuid, jsonb, uuid, text, text, text, text, bigint, uuid[], boolean) is
  'receipt_payment (0472; 0237, 0240 before). MGMT at the receipt''s branch: books the manager''s lines [{line_id?, ingredient_id, qty_received (base unit), unit_cost_iqd (per base unit), expiry_date?}] as one delivery (source receipt, into p_location, default cafe; Touch Shop products as their own shop delivery), records each line''s accepted ingredient and learns its wording as an alias, and writes the payment, all or nothing. p_paid_from: safe or bank (a safe ledger row, source receipt, p_paid_iqd or the paper''s total; the safe may go below zero), later (owed; app.pay_receipt), already (paid elsewhere, nothing written). With p_paid_from every read line must be in p_lines or in p_not_stock (else RECEIPT_LINES_LEFT, hint how many), p_lines may be empty when all are not stock, and a receipt that looks booked already is RECEIPT_LOOKS_DOUBLE unless p_accept_double. Without it (an older station) stock is booked as before and no payment is written. Returns {receipt_id, delivery_id, batch_ids, paid_from, safe_balance_iqd}. Idempotent by key. RECEIPT_NOT_FOUND, RECEIPT_ALREADY_DONE, RECEIPT_BUSY, SUPPLIER_NOT_FOUND, TEXT_TOO_LONG (hint supplier_name), EMPTY_DELIVERY, INVALID_AMOUNT (hint paid), INVALID_ARGUMENT (hint lines, not_stock, paid_from), and receive_delivery_internal''s STORE_BEING_COUNTED, INGREDIENT_NOT_FOUND, INVALID_LINE. Audit receipt.confirm.';
revoke all on function app.confirm_receipt(uuid, jsonb, uuid, text, text, text, text, bigint, uuid[], boolean) from public, anon;
grant execute on function app.confirm_receipt(uuid, jsonb, uuid, text, text, text, text, bigint, uuid[], boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. app.receipt_detail — what the manager needs to say yes.
-- ---------------------------------------------------------------------------
create or replace function app.receipt_detail(p_id uuid) returns jsonb
language plpgsql stable SECURITY DEFINER set search_path = public as $receipt_detail_0472$
declare
  v_r     supplier_receipts%rowtype;
  v_lines jsonb;
  v_mgmt  boolean;
  v_extra jsonb := '{}'::jsonb;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_r from supplier_receipts where id = p_id;
  if not found
     or not ((v_r.uploaded_by = auth.uid() and v_r.venue_id = any(app.staff_venue_ids()))
             or app.is_staff_at(v_r.venue_id, 'manager','owner')) then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  l.id,
           'line_no',             l.line_no,
           'text_read',           l.text_read,
           'qty_read',            l.qty_read,
           'unit_read',           l.unit_read,
           'unit_price_iqd_read', l.unit_price_iqd_read,
           'line_total_iqd_read', l.line_total_iqd_read,
           'expiry_read',         l.expiry_read,
           'flags',               to_jsonb(l.flags),
           'ingredient_id',       l.ingredient_id,
           'match_source',        l.match_source,
           'confidence',          l.confidence,
           'not_stock',           l.not_stock,
           'name_en',             i.name_en,
           'name_ar',             i.name_ar,
           'unit',                i.unit,
           'pack_size',           i.pack_size,
           'kind',                i.kind)
         order by l.line_no), '[]'::jsonb)
    into v_lines
    from supplier_receipt_lines l
    left join ingredients i on i.id = l.ingredient_id
   where l.receipt_id = p_id;

  -- Prices, the safe and other receipts are management's: a driver reading
  -- their own upload gets none of it.
  v_mgmt := app.is_staff_at(v_r.venue_id, 'manager','owner');
  if v_mgmt then
    v_extra := jsonb_build_object(
      'paid_from',        v_r.paid_from,
      'paid_iqd',         v_r.paid_iqd,
      'safe_balance_iqd', app.main_cash_balance(v_r.venue_id),
      'doubles',          case when v_r.status in ('confirmed','rejected') then '[]'::jsonb
                               else app.receipt_doubles(v_r.id, null, null) end,
      'last_costs',       (select coalesce(jsonb_object_agg(c.ingredient_id, jsonb_build_object(
                                    'cost', c.unit_cost_iqd, 'at', c.received_at)), '{}'::jsonb)
                             from (select distinct on (dl.ingredient_id)
                                          dl.ingredient_id, dl.unit_cost_iqd, d.received_at
                                     from delivery_lines dl
                                     join deliveries d on d.id = dl.delivery_id
                                    where d.venue_id = v_r.venue_id and d.undone_at is null
                                      and dl.qty_received > 0 and dl.unit_cost_iqd > 0
                                    order by dl.ingredient_id, d.received_at desc, dl.id) c));
  end if;

  return v_extra || jsonb_build_object(
    'id',                 v_r.id,
    'venue_id',           v_r.venue_id,
    'status',             v_r.status,
    'error_code',         v_r.error_code,
    'source',             v_r.source,
    'storage_path',       v_r.storage_path,
    'created_at',         v_r.created_at,
    'read_at',            v_r.read_at,
    'reading_started_at', v_r.reading_started_at,
    'server_now',         now(),
    'model',              v_r.model,
    'supplier_name_read', v_r.supplier_name_read,
    'supplier_id',        v_r.supplier_id,
    'receipt_date',       v_r.receipt_date,
    'total_iqd_read',     v_r.total_iqd_read,
    'delivery_id',        v_r.delivery_id,
    'lines',              v_lines);
end $receipt_detail_0472$;

comment on function app.receipt_detail(uuid) is
  'receipt_scan (0237), re-issued by scan_hardening (0240) and receipt_payment (0472). MGMT at the receipt''s branch, or the staff member who filed it while still staff there: {id, venue_id, status, error_code, source, storage_path, created_at, read_at, reading_started_at, server_now (the database clock, for the three-minute reading deadline), model, supplier_name_read, supplier_id, receipt_date, total_iqd_read, delivery_id, lines: [{id, line_no, text_read, qty_read, unit_read, unit_price_iqd_read, line_total_iqd_read, expiry_read, flags, ingredient_id, match_source, confidence, not_stock, name_en, name_ar, unit, pack_size, kind}]}; for MGMT also paid_from, paid_iqd, safe_balance_iqd, last_costs {ingredient_id: {cost (per base unit, the last delivery with a price), at}} and doubles (app.receipt_doubles). RECEIPT_NOT_FOUND for anyone else (and for an unknown id); FORBIDDEN for a caller who is not staff.';
revoke all on function app.receipt_detail(uuid) from public, anon;
grant execute on function app.receipt_detail(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. app.pay_receipt — a receipt taken on credit, paid.
-- ---------------------------------------------------------------------------
create or replace function app.pay_receipt(
  p_id              uuid,
  p_paid_from       text,
  p_paid_iqd        bigint default null,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $pay_receipt_0472$
declare
  v_replay jsonb;
  v_r      supplier_receipts%rowtype;
  v_amount bigint;
  v_name   text;
  v_result jsonb;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key, 'pay_receipt');
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_r from supplier_receipts where id = p_id for update;
  if not found or not (v_r.venue_id = any(app.staff_venue_ids())) then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_r.venue_id, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_r.venue_id::text, true);
  if v_r.status <> 'confirmed' then
    raise exception 'RECEIPT_NOT_BOOKED' using errcode = 'P0001';
  end if;
  if v_r.paid_from is not null and v_r.paid_from <> 'later' then
    raise exception 'RECEIPT_ALREADY_PAID' using errcode = 'P0001';
  end if;
  if p_paid_from is null or p_paid_from not in ('safe','bank','already') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'paid_from';
  end if;
  v_amount := coalesce(p_paid_iqd, v_r.paid_iqd::bigint, v_r.total_iqd_read::bigint);
  if (v_amount is null and p_paid_from <> 'already') or v_amount not between 1 and 1000000000 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'paid';
  end if;

  if p_paid_from in ('safe','bank') then
    select coalesce((select s.name from suppliers s where s.id = v_r.supplier_id),
                    (select d.supplier_name from deliveries d where d.id = coalesce(v_r.delivery_id, v_r.shop_delivery_id)),
                    v_r.supplier_name_read) into v_name;
    perform app.receipt_write_payment(v_r.id, v_r.venue_id, p_paid_from, v_amount, v_name);
  end if;
  update supplier_receipts
     set paid_from = p_paid_from,
         paid_iqd  = v_amount,
         paid_at   = case when p_paid_from in ('safe','bank') then now() end,
         paid_by   = case when p_paid_from in ('safe','bank') then auth.uid() end
   where id = v_r.id;

  perform app.write_audit('receipt.pay', 'supplier_receipts', v_r.id::text,
                          jsonb_build_object('paid_from', v_r.paid_from),
                          jsonb_build_object('paid_from', p_paid_from));
  v_result := jsonb_build_object('receipt_id', v_r.id, 'paid_from', p_paid_from,
                                 'safe_balance_iqd', app.main_cash_balance(v_r.venue_id));
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $pay_receipt_0472$;

comment on function app.pay_receipt(uuid, text, bigint, text) is
  'receipt_payment (0472). MGMT at the receipt''s branch: pays a confirmed receipt that is still owed (paid_from later, or null from a station older than 0472): safe or bank writes the safe ledger row (source receipt, p_paid_iqd or what is owed), already only closes it. Returns {receipt_id, paid_from, safe_balance_iqd}. Idempotent by key. RECEIPT_NOT_FOUND, RECEIPT_NOT_BOOKED (not confirmed), RECEIPT_ALREADY_PAID, INVALID_AMOUNT (hint paid), INVALID_ARGUMENT (hint paid_from). Audit receipt.pay.';
revoke all on function app.pay_receipt(uuid, text, bigint, text) from public, anon;
grant execute on function app.pay_receipt(uuid, text, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. app.undo_receipt — stock and payment taken back together.
-- ---------------------------------------------------------------------------
create or replace function app.undo_receipt(
  p_id              uuid,
  p_reason          text,
  p_then            text default 'check',
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $undo_receipt_0472$
declare
  v_replay  jsonb;
  v_r       supplier_receipts%rowtype;
  v_reason  text := nullif(btrim(coalesce(app.safe_line(p_reason), '')), '');
  v_ids     uuid[];
  v_loc     stock_location;
  v_b       record;
  v_used    jsonb;
  v_el      jsonb;
  v_counted uuid[] := '{}';
  v_status  text;
  v_result  jsonb;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key, 'undo_receipt');
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_r from supplier_receipts where id = p_id for update;
  if not found or not (v_r.venue_id = any(app.staff_venue_ids())) then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_r.venue_id, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_r.venue_id::text, true);
  if v_r.status <> 'confirmed' then
    raise exception 'RECEIPT_NOT_BOOKED' using errcode = 'P0001';
  end if;
  if p_then is null or p_then not in ('check','aside') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'then';
  end if;
  if v_reason is null then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if length(v_reason) > 200 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'reason';
  end if;

  v_ids := array_remove(array[v_r.delivery_id, v_r.shop_delivery_id], null);

  -- The count locks, shared, as receive_delivery_internal takes them.
  for v_loc in select distinct d.location from deliveries d where d.id = any(v_ids) order by 1 loop
    perform pg_advisory_xact_lock_shared(
      hashtextextended('stock_count:' || v_r.venue_id::text || ':' || v_loc::text, 0));
    if exists (select 1 from stock_counts
                where venue_id = v_r.venue_id and location = v_loc
                  and source = 'operator' and finalized_at is null) then
      raise exception 'STORE_BEING_COUNTED' using errcode = 'P0001', hint = v_loc::text;
    end if;
  end loop;

  -- An item counted since the receipt was booked is already right on the
  -- shelf: taking the receipt out again would make it wrong. Its stock stays,
  -- and then the receipt cannot go back to be booked a second time either.
  select coalesce(array_agg(distinct dl.ingredient_id), '{}') into v_counted
    from delivery_lines dl
    join deliveries d on d.id = dl.delivery_id
    join stock_count_lines cl on cl.ingredient_id = dl.ingredient_id
    join stock_counts c on c.id = cl.count_id and c.venue_id = v_r.venue_id and c.location = d.location
   where d.id = any(v_ids) and c.finalized_at > v_r.confirmed_at;
  if cardinality(v_counted) > 0 and p_then = 'check' then
    raise exception 'RECEIPT_COUNTED_SINCE' using errcode = 'P0001', hint = cardinality(v_counted)::text;
  end if;

  perform app.lock_stock_ingredients(array(
    select dl.ingredient_id from delivery_lines dl where dl.delivery_id = any(v_ids)));
  perform 1 from stock_batches b
   where b.qty_remaining > 0
     and b.ingredient_id in (select dl.ingredient_id from delivery_lines dl where dl.delivery_id = any(v_ids))
   order by b.ingredient_id, b.expiry_date asc nulls last, b.received_at, b.id
     for update;

  -- What was already used of this receipt's batches, before they are emptied.
  select coalesce(jsonb_agg(jsonb_build_object('ing', u.ingredient_id, 'loc', u.location, 'qty', u.qty)
                            order by u.ingredient_id, u.location), '[]'::jsonb) into v_used
    from (select b.ingredient_id, b.location, sum(b.qty_received - b.qty_remaining) as qty
            from stock_batches b
            join delivery_lines dl on dl.id = b.delivery_line_id
           where dl.delivery_id = any(v_ids) and b.origin_batch_id is null
             and not (b.ingredient_id = any(v_counted))
           group by b.ingredient_id, b.location
          having sum(b.qty_received - b.qty_remaining) > 0) u;

  -- First what is left of them goes ...
  for v_b in
    select b.id, b.ingredient_id, b.location, b.qty_remaining, b.unit_cost_iqd, b.delivery_line_id
      from stock_batches b
      join delivery_lines dl on dl.id = b.delivery_line_id
     where dl.delivery_id = any(v_ids) and b.origin_batch_id is null and b.qty_remaining > 0
       and not (b.ingredient_id = any(v_counted))
     order by b.ingredient_id, b.id
  loop
    update stock_batches set qty_remaining = 0 where id = v_b.id;
    insert into stock_movements (ingredient_id, batch_id, movement_type, qty_delta, unit_cost_iqd,
                                 delivery_line_id, staff_id, reason_code, venue_id, location)
    values (v_b.ingredient_id, v_b.id, 'goods_in', -v_b.qty_remaining, v_b.unit_cost_iqd,
            v_b.delivery_line_id, auth.uid(), 'receipt_undo', v_r.venue_id, v_b.location);
  end loop;
  -- ... then what was already used of them, out of the item's other stock (it
  -- was really taken from there), or short, which alerts as any sale would.
  for v_el in select e from jsonb_array_elements(v_used) e loop
    perform app.consume_fefo_at((v_el->>'loc')::stock_location, (v_el->>'ing')::uuid, (v_el->>'qty')::numeric, 'goods_in',
                                p_staff => auth.uid(), p_reason_code => 'receipt_undo');
  end loop;
  update deliveries set undone_at = now() where id = any(v_ids);

  -- The money, last. Paid from the safe: it is back in the balance.
  perform app.main_cash_void_source('receipt', v_r.id, v_reason);

  v_status := case when p_then = 'aside' then 'rejected' when v_r.read_at is not null then 'read' else 'uploaded' end;
  update supplier_receipts
     set status           = v_status,
         delivery_id      = null,
         shop_delivery_id = null,
         confirmed_by     = null,
         confirmed_at     = null,
         paid_from        = null,
         paid_iqd         = null,
         paid_at          = null,
         paid_by          = null,
         rejected_by      = case when p_then = 'aside' then auth.uid() end,
         rejected_at      = case when p_then = 'aside' then now() end,
         rejected_reason  = case when p_then = 'aside' then v_reason end
   where id = v_r.id;

  perform app.write_audit('receipt.undo', 'supplier_receipts', v_r.id::text,
                          jsonb_build_object('status', v_r.status, 'delivery_id', v_r.delivery_id,
                                             'shop_delivery_id', v_r.shop_delivery_id, 'paid_from', v_r.paid_from),
                          jsonb_build_object('status', v_status, 'reason', v_reason,
                                             'stock_left_as_counted', cardinality(v_counted)));
  v_result := jsonb_build_object('receipt_id', v_r.id, 'status', v_status,
                                 'left_as_counted', cardinality(v_counted),
                                 'safe_balance_iqd', app.main_cash_balance(v_r.venue_id));
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $undo_receipt_0472$;

comment on function app.undo_receipt(uuid, text, text, text) is
  'receipt_payment (0472). MGMT at the receipt''s branch: takes a confirmed receipt back, all or nothing: its stock leaves again (goods_in movements below zero, reason receipt_undo: what is left of its own batches, then the part already used from the item''s other stock, else short with the negative_stock alert), its safe or bank payment is voided with the reason, its deliveries are marked undone, and it returns to be checked (p_then check, the default) or is set aside (aside). An item counted since keeps the counted stock, and then only aside is allowed (RECEIPT_COUNTED_SINCE, hint how many). Returns {receipt_id, status, left_as_counted, safe_balance_iqd}. Idempotent by key. RECEIPT_NOT_FOUND, RECEIPT_NOT_BOOKED, REASON_REQUIRED, TEXT_TOO_LONG (hint reason), STORE_BEING_COUNTED, INVALID_ARGUMENT (hint then). Audit receipt.undo.';
revoke all on function app.undo_receipt(uuid, text, text, text) from public, anon;
grant execute on function app.undo_receipt(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. app.receipts_booked — done receipts, and the ones still owed.
-- ---------------------------------------------------------------------------
create or replace function app.receipts_booked(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $receipts_booked_0472$
declare
  v_venue uuid;
  v_items jsonb;
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                x.id,
           'supplier_name',     x.supplier_name,
           'confirmed_at',      x.confirmed_at,
           'confirmed_by_name', x.confirmed_by_name,
           'total_iqd',         x.total_iqd,
           'paid_from',         x.paid_from,
           'owed',              x.owed,
           'storage_path',      x.storage_path,
           'line_count',        x.line_count)
         order by x.owed desc, x.confirmed_at desc, x.id), '[]'::jsonb)
    into v_items
    from (select r.id, r.confirmed_at, s.display_name as confirmed_by_name, r.paid_from, r.storage_path,
                 coalesce(sp.name, d.supplier_name, r.supplier_name_read) as supplier_name,
                 coalesce(r.paid_iqd, r.total_iqd_read) as total_iqd,
                 coalesce(r.paid_from, 'later') = 'later' as owed,
                 (select count(*) from delivery_lines dl
                   where dl.delivery_id in (r.delivery_id, r.shop_delivery_id)) as line_count
            from supplier_receipts r
            left join staff s on s.id = r.confirmed_by
            left join suppliers sp on sp.id = r.supplier_id
            left join deliveries d on d.id = coalesce(r.delivery_id, r.shop_delivery_id)
           where r.venue_id = v_venue and r.status = 'confirmed'
             and (r.confirmed_at > now() - interval '30 days' or coalesce(r.paid_from, 'later') = 'later')
           order by (coalesce(r.paid_from, 'later') = 'later') desc, r.confirmed_at desc, r.id
           limit 200) x;
  return jsonb_build_object('receipts', v_items);
end $receipts_booked_0472$;

comment on function app.receipts_booked(uuid) is
  'receipt_payment (0472). MGMT at the branch: {receipts: [{id, supplier_name, confirmed_at, confirmed_by_name, total_iqd (paid, owed or printed), paid_from, owed (later, or no payment recorded), storage_path, line_count}]}: every receipt still owed first, then the ones confirmed in the last 30 days, newest first, at most 200.';
revoke all on function app.receipts_booked(uuid) from public, anon;
grant execute on function app.receipts_booked(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. app.stock_today — an undone delivery is not in the day's log.
-- ---------------------------------------------------------------------------
create or replace function app.stock_today(p_venue_id uuid default null) returns jsonb
language plpgsql stable SECURITY DEFINER set search_path = public as $stock_today_0472$
declare
  v_roles     staff_role[] := app.my_staff_roles();   -- 0383: every job, a second job too
  v_venue     uuid;
  v_tz        text;
  v_start     int := coalesce(app.cafe_setting_int('analytics_business_day_start_hour'), 4);
  v_day       date;
  v_from      timestamptz;
  v_kinds     text[];
  v_stores    stock_location[];
  v_transfers jsonb;
  v_logs      jsonb;
  v_waiting   int;
  v_counts    jsonb;
begin
  if not app.is_staff('head_barista','head_chef','chef','cashier','shop_staff','waiter','manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not (v_venue = any(app.staff_venue_ids())
          and app.is_staff_at(v_venue, 'head_barista','head_chef','chef','cashier','shop_staff','waiter','manager','owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_tz   := coalesce((select v.timezone from venues v where v.id = v_venue), 'Asia/Baghdad');
  v_day  := app.venue_business_date(v_venue, now());
  v_from := (v_day + make_interval(hours => v_start)) at time zone v_tz;

  if v_roles && array['waiter','manager','owner']::staff_role[] then
    select coalesce(jsonb_agg(jsonb_build_object(
             'transfer_id',   t.id,
             'from',          t.from_location,
             'to',            t.to_location,
             'moved_by_name', s.display_name,
             'moved_at',      t.moved_at,
             'lines',         (select coalesce(jsonb_agg(jsonb_build_object(
                                        'ingredient_id', l.ingredient_id,
                                        'name_en',       i.name_en,
                                        'name_ar',       i.name_ar,
                                        'unit',          i.unit,
                                        'qty',           l.qty)
                                      order by lower(i.name_en), i.id), '[]'::jsonb)
                                 from stock_transfer_lines l
                                 join ingredients i on i.id = l.ingredient_id
                                where l.transfer_id = t.id))
           order by t.moved_at desc, t.id), '[]'::jsonb)
      into v_transfers
      from stock_transfers t
      join staff s on s.id = t.moved_by
     where t.venue_id = v_venue
       and t.moved_at >= v_from and t.moved_at < v_from + interval '1 day';
  end if;

  -- 0245: the LOG list follows log_stock (shop_staff for court_desk, the cashier purchased only).
  if v_roles && array['head_barista','head_chef','cashier','shop_staff','manager','owner']::staff_role[] then
    v_kinds := app.stock_log_kinds(v_roles);
    select coalesce(jsonb_agg(d.row order by d.received_at desc, d.id), '[]'::jsonb)
      into v_logs
      from (select dv.id, dv.received_at,
                   jsonb_build_object('delivery_id',      dv.id,
                                      'location',         dv.location,
                                      'source',           dv.source,
                                      'received_by_name', s.display_name,
                                      'received_at',      dv.received_at,
                                      'lines',            ln.lines) as row
              from deliveries dv
              join staff s on s.id = dv.received_by
              cross join lateral (
                select jsonb_agg(jsonb_build_object('ingredient_id', dl.ingredient_id,
                                                    'name_en',       i.name_en,
                                                    'name_ar',       i.name_ar,
                                                    'unit',          i.unit,
                                                    'qty',           dl.qty_received,
                                                    'expiry_date',   dl.expiry_date)
                                 order by lower(i.name_en), i.id) as lines
                  from delivery_lines dl
                  join ingredients i on i.id = dl.ingredient_id
                 where dl.delivery_id = dv.id and i.kind::text = any(v_kinds)) ln
             where dv.venue_id = v_venue
               and dv.undone_at is null
               and dv.received_at >= v_from and dv.received_at < v_from + interval '1 day'
               and ln.lines is not null) d;

    -- 0245: the driver buys for the cafe; the shop assistant has none waiting.
    if not (v_roles <@ array['shop_staff']::staff_role[]) then
      select count(*) into v_waiting
        from purchases p
       where p.venue_id = v_venue and p.delivered_at is not null and p.status = 'to_receive';
    end if;
  end if;

  if v_roles && array['head_chef','chef','shop_staff','manager','owner']::staff_role[] then
    v_stores := array(select l from unnest(enum_range(null::stock_location)) l
                       where app.stock_may_count_at(v_roles, l));
    select coalesce(jsonb_agg(jsonb_build_object(
             'count_id',        c.id,
             'location',        c.location,
             'status',          case when c.finalized_at is null then 'waiting' else 'applied' end,
             'counted_by_name', s.display_name,
             'submitted_at',    c.started_at,
             'applied_at',      c.finalized_at,
             'lines',           (select coalesce(jsonb_agg(jsonb_build_object(
                                          'ingredient_id', l.ingredient_id,
                                          'name_en',       i.name_en,
                                          'name_ar',       i.name_ar,
                                          'unit',          i.unit,
                                          'counted_qty',   l.counted_qty)
                                        order by lower(i.name_en), i.id), '[]'::jsonb)
                                   from stock_count_lines l
                                   join ingredients i on i.id = l.ingredient_id
                                  where l.count_id = c.id))
           order by c.started_at desc, c.id), '[]'::jsonb)
      into v_counts
      from stock_counts c
      join staff s on s.id = c.counted_by
     where c.venue_id = v_venue
       and c.source = 'phone'
       and c.location = any(v_stores)
       and c.started_at >= now() - interval '30 days';
  end if;

  return jsonb_build_object('business_date',             v_day,
                            'transfers',                 v_transfers,
                            'logs',                      v_logs,
                            'driver_deliveries_waiting', v_waiting,
                            'counts',                    v_counts);
end $stock_today_0472$;

comment on function app.stock_today(uuid) is
  'stock_store_reads (wave 5 §2.8.5), re-issued by receipt_payment (0472). MOVE, LOG or COUNT at the venue, for the business day: {business_date, transfers (MOVE: [{transfer_id, from, to, moved_by_name, moved_at, lines: [{ingredient_id, name_en, name_ar, unit, qty}]}]), logs (LOG: every delivery of the day not undone, cut to the kinds the caller may log, [{delivery_id, location, source, received_by_name, received_at, lines: [{ingredient_id, name_en, name_ar, unit, qty, expiry_date}]}]), driver_deliveries_waiting (LOG: purchases delivered and still to receive), counts (COUNT: phone counts of the last 30 days at the stores the caller counts, [{count_id, location, status waiting|applied, counted_by_name, submitted_at, applied_at, lines: [{ingredient_id, name_en, name_ar, unit, counted_qty}]}])}; a section outside the caller''s roles is null. No cost, supplier, note, theoretical or variance. FORBIDDEN for anyone else.';
revoke all on function app.stock_today(uuid) from public, anon;
grant execute on function app.stock_today(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 11. The new RPCs belong to the pages that show them (0384).
-- ---------------------------------------------------------------------------
insert into app.access_area_rpcs (area, rpc) values
  ('stock', 'pay_receipt'), ('stock', 'undo_receipt'), ('stock', 'receipts_booked'),
  ('shop', 'pay_receipt'), ('shop', 'undo_receipt'), ('shop', 'receipts_booked')
on conflict do nothing;
