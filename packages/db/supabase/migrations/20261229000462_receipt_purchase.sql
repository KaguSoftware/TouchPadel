-- 0462_receipt_purchase — Majed 2026-12-29, the scanned receipt and the safe,
-- the other direction. 0460 warns when a receipt is the driver's purchase over
-- again; a purchase still waiting on Goods in after its receipt was scanned
-- said nothing, and could only be received, which put the same goods into
-- stock twice. Now the purchase carries the receipts that look like it, and
-- its lines may be marked checked instead of received while there is one.

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. app.purchase_receipts — internal: the receipts a purchase looks like.
-- ---------------------------------------------------------------------------
create or replace function app.purchase_receipts(p_purchase uuid) returns jsonb
language sql stable security definer set search_path = public as $purchase_receipts_0462$
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', 'receipt', 'id', r.id, 'booked', true, 'at', r.confirmed_at,
           'name', coalesce(s.name, r.supplier_name_read),
           'total_iqd', coalesce(r.paid_iqd, r.total_iqd_read)::bigint) order by r.confirmed_at desc, r.id), '[]'::jsonb)
    from purchases p
    join supplier_receipts r on r.venue_id = p.venue_id and r.status = 'confirmed'
     and coalesce(r.paid_iqd, r.total_iqd_read)::bigint = p.total_iqd::bigint
     and r.created_at between p.bought_at - interval '7 days' and p.bought_at + interval '7 days'
    left join suppliers s on s.id = r.supplier_id
   where p.id = p_purchase;
$purchase_receipts_0462$;

comment on function app.purchase_receipts(uuid) is
  'receipt_purchase (0462). Internal: the confirmed receipts a driver''s purchase looks like (same total, within 7 days, as app.receipt_doubles sees it from the other side): [{kind receipt, id, booked true, at, name, total_iqd}], newest first. Reached through purchases_to_receive and acknowledge_purchase_line.';
revoke all on function app.purchase_receipts(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The list says so, and the purchase can be closed without receiving it.
-- ---------------------------------------------------------------------------
create or replace function app.purchases_to_receive(p_venue_id uuid default null) returns jsonb
language plpgsql stable SECURITY DEFINER set search_path = public as $purchases_to_receive_0462$
declare
  v_venue uuid;
  v_rows  jsonb;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not (v_venue = any(app.staff_venue_ids()) and app.is_staff_at(v_venue, 'manager', 'owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                p.id,
           'staff_name',        s.display_name,
           'bought_at',         p.bought_at,
           'shop_name',         p.shop_name,
           'total_iqd',         p.total_iqd,
           'receipt_path',      p.receipt_path,
           'delivered_at',      p.delivered_at,
           'delivered_by_name', d.display_name,
           'doubles',           app.purchase_receipts(p.id),
           'lines',             (select coalesce(jsonb_agg(jsonb_build_object(
                                          'id',            pl.id,
                                          'ingredient_id', pl.ingredient_id,
                                          -- false: switched off since it was bought,
                                          -- so acknowledged rather than received.
                                          'ingredient_active', case when pl.ingredient_id is not null then i.is_active end,
                                          'name_en',       i.name_en,
                                          'name_ar',       i.name_ar,
                                          'unit',          coalesce(i.unit::text, si.unit),
                                          'pack_size',     i.pack_size,
                                          'label',         pl.label,
                                          'qty',           pl.qty,
                                          'price_iqd',     pl.price_iqd,
                                          'status',        pl.status)
                                        order by coalesce(i.name_en, pl.label), pl.id), '[]'::jsonb)
                                   from purchase_lines pl
                                   left join ingredients i on i.id = pl.ingredient_id
                                   left join shopping_items si on si.id = pl.shopping_item_id
                                  where pl.purchase_id = p.id))
         order by p.bought_at, p.id), '[]'::jsonb)
    into v_rows
    from purchases p
    left join staff s on s.id = p.staff_id
    left join staff d on d.id = p.delivered_by
   where p.venue_id = v_venue
     and p.status = 'to_receive';

  return jsonb_build_object('count', jsonb_array_length(v_rows), 'purchases', v_rows);
end $purchases_to_receive_0462$;

comment on function app.purchases_to_receive(uuid) is
  'shopping_purchases (§2.15), re-issued by purchase_delivery_confirm (§2.24.10) and receipt_purchase (0462). MGMT at the venue: {count, purchases: [{id, staff_name, bought_at, shop_name, total_iqd, receipt_path, delivered_at, delivered_by_name, doubles (app.purchase_receipts), lines: [{id, ingredient_id, ingredient_active, name_en, name_ar, unit, pack_size, label, qty, price_iqd, status}]}]}, the purchases still to receive, oldest first; ingredient_active false marks a stock line whose ingredient was switched off since (acknowledged, not received); delivered_at NULL means the buyer has not confirmed the delivery yet. FORBIDDEN for anyone else.';
revoke all on function app.purchases_to_receive(uuid) from public, anon;
grant execute on function app.purchases_to_receive(uuid) to authenticated;

create or replace function app.acknowledge_purchase_line(p_line_id uuid) returns void
language plpgsql SECURITY DEFINER set search_path = public as $acknowledge_purchase_line_0462$
declare
  v_p      purchases%rowtype;
  v_line   purchase_lines%rowtype;
  v_status text;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- The purchase first, then the line: receive_purchase's lock order.
  select p.* into v_p
    from purchases p
   where p.id = (select pl.purchase_id from purchase_lines pl where pl.id = p_line_id)
   for update;
  if not found or not (v_p.venue_id = any(app.staff_venue_ids())) then
    raise exception 'PURCHASE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_p.venue_id, 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_p.venue_id::text, true);

  select * into v_line from purchase_lines where id = p_line_id for update;
  if v_line.ingredient_id is not null
     and exists (select 1 from ingredients i where i.id = v_line.ingredient_id and i.is_active)
     and app.purchase_receipts(v_p.id) = '[]'::jsonb then
    -- A stock line is received (receive_purchase), never acknowledged; one
    -- whose ingredient has been switched off since cannot be booked, so it is
    -- closed here like a line that is not stock, and so is one whose goods a
    -- scanned receipt already put into stock.
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'line';
  end if;
  if v_line.status <> 'to_receive' then
    raise exception 'PURCHASE_ALREADY_RECEIVED' using errcode = 'P0001';
  end if;

  update purchase_lines set status = 'acknowledged' where id = p_line_id;
  if v_line.shopping_item_id is not null then
    update shopping_items set status = 'acknowledged'
     where id = v_line.shopping_item_id and status = 'bought';
  end if;

  v_status := case when exists (select 1 from purchase_lines
                                 where purchase_id = v_p.id and status = 'to_receive')
                   then 'to_receive' else 'done' end;
  if v_status = 'done' then
    update purchases
       set status      = 'done',
           received_by = coalesce(received_by, auth.uid()),
           received_at = coalesce(received_at, now())
     where id = v_p.id;
  end if;

  perform app.write_audit('purchase.acknowledge', 'purchase', v_p.id::text,
                          jsonb_build_object('line_id', p_line_id, 'status', 'to_receive'),
                          jsonb_build_object('line_id', p_line_id, 'status', 'acknowledged',
                                             'purchase_status', v_status));
end $acknowledge_purchase_line_0462$;

comment on function app.acknowledge_purchase_line(uuid) is
  'shopping_purchases (§2.15), re-issued by receipt_purchase (0462). MGMT at the purchase''s venue: acknowledges a purchase line that is not stock, or a stock line whose ingredient was switched off since it was bought or whose purchase a confirmed receipt already covers (app.purchase_receipts) (its shopping-list line becomes acknowledged); the purchase is done once no line is left to receive. PURCHASE_NOT_FOUND, PURCHASE_ALREADY_RECEIVED, INVALID_ARGUMENT (hint line: a stock line of an active ingredient, with no such receipt, is received, not acknowledged). Audit purchase.acknowledge.';
revoke all on function app.acknowledge_purchase_line(uuid) from public, anon;
grant execute on function app.acknowledge_purchase_line(uuid) to authenticated;
