-- 0470 (2027-01-01, percent_discounts_follow_bill)
--
-- A percent discount on a whole bill was turned into IQD once, when it was
-- applied, and never again: 50 % off 12,000 stayed 6,000 after a 6,000 item was
-- cancelled (the bill became 0, not 3,000), and a 20 % promotion stayed 2,400
-- after 6,000 more was ordered. Reports, the till and the guest's bill all read
-- the stored tab_adjustments.amount_iqd, so the stored amount is what follows
-- the bill now: whenever the goods of an open bill change, in any way, the
-- amounts that depend on them are worked out again in the same transaction.
--
--   app.tab_goods_iqd(tab)          internal: the live goods, before discounts.
--   app.tab_discounts_refresh(tab)  internal: the re-calculation.
--   triggers order_items_discounts_ins / _upd, orders_discounts_upd
--                                   call it for every bill whose goods moved.
--
-- What follows the bill: a percent a manager gave (whole bill, or one line whose
-- price was changed), the promotion (percent, amount or free item, on what its
-- scope covers) and the customer's discount. An amount a manager typed is not
-- touched. A promotion whose items are all gone, or whose minimum spend the bill
-- no longer reaches, comes off (audit promotion.drop_ineligible, as 0309).
-- Only open and awaiting_payment bills: a paid bill keeps what it carried.
--
-- 0470 holds merge_tabs (0244 no longer): when both bills have goods, a percent
-- off one of them keeps its IQD (audit discount.fix_on_merge), so merging never
-- changes what is owed.
--
-- Locks: nothing new. Every function that writes order_items or moves an order
-- already holds the tab FOR UPDATE, and the refresh writes only that tab's
-- tab_adjustments and promotion_redemptions.
--
-- Last, once: the bills open right now are brought up to date (audit
-- discount.refresh), except one where that would put the total under what has
-- already been paid.

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. The re-calculation
-- ---------------------------------------------------------------------------

create or replace function app.tab_goods_iqd(p_tab_id uuid) returns bigint
language sql stable security definer set search_path = public as $tab_goods_iqd_0470$
  select coalesce(sum(oi.line_total_iqd), 0)::bigint
    from order_items oi
    join orders o on o.id = oi.order_id
   where o.tab_id = p_tab_id and o.status <> 'voided' and not oi.voided
$tab_goods_iqd_0470$;

comment on function app.tab_goods_iqd(uuid) is
  '0470. Internal: a tab''s live goods in IQD before any discount (compute_tab_totals'' subtotal_iqd).';

revoke all on function app.tab_goods_iqd(uuid) from public, anon, authenticated;

create or replace function app.tab_discounts_refresh(p_tab_id uuid) returns void
language plpgsql security definer set search_path = public as $tab_discounts_refresh_0470$
declare
  v_goods  bigint;
  v_left   bigint;
  v_adj    tab_adjustments%rowtype;
  v_red    promotion_redemptions%rowtype;
  v_promo  promotions%rowtype;
  v_type   text;
  v_min    bigint;
  v_court  bigint;
  v_amount bigint;
begin
  -- Most bills carry no discount: one index read and out.
  if not exists (select 1 from tab_adjustments a
                  where a.tab_id = p_tab_id
                    and (a.kind = 'discount_percent' or a.promotion_id is not null
                         or a.reason_code in ('customer_discount', 'customer_discount_once'))) then
    return;
  end if;
  -- A closed or merged bill keeps what it carried.
  if not exists (select 1 from tabs t
                  where t.id = p_tab_id and t.status in ('open', 'awaiting_payment')
                    and t.merged_into_tab_id is null) then
    return;
  end if;

  v_goods := app.tab_goods_iqd(p_tab_id);

  -- 1. A manager's percent: of its line, or of all the goods (apply_discount's bases).
  update tab_adjustments a
     set amount_iqd = x.amount
    from (select b.id,
                 round(((case when b.order_item_id is null then v_goods else oi.line_total_iqd end)::numeric
                        * b.value) / 10000.0)::bigint as amount
            from tab_adjustments b
            left join order_items oi on oi.id = b.order_item_id
           where b.tab_id = p_tab_id
             and b.kind = 'discount_percent'
             and b.promotion_id is null
             and b.reason_code not in ('customer_discount', 'customer_discount_once')) x
   where a.id = x.id and a.amount_iqd is distinct from x.amount;

  -- What those, the typed amounts and the line discounts leave of the goods.
  select greatest(v_goods - coalesce(sum(a.amount_iqd), 0), 0) into v_left
    from tab_adjustments a
    left join order_items oi on oi.id = a.order_item_id
    left join orders o on o.id = oi.order_id
   where a.tab_id = p_tab_id
     and a.kind in ('discount_percent', 'discount_amount')
     and a.promotion_id is null
     and a.reason_code not in ('customer_discount', 'customer_discount_once')
     and (a.order_item_id is null
          or (o.tab_id = p_tab_id and o.status <> 'voided' and not oi.voided));

  -- 2. The promotion (one per tab), at the value it was applied with.
  select * into v_adj from tab_adjustments a where a.tab_id = p_tab_id and a.promotion_id is not null;
  if found then
    select * into v_promo from promotions p where p.id = v_adj.promotion_id;
    v_type := case when v_adj.kind = 'discount_percent' then 'percent'
                   when v_promo.type = 'free_item' then 'free_item'
                   else 'amount' end;
    v_amount := least(
      app.promotion_amount_iqd(app.promotion_base_iqd(p_tab_id, v_promo.scope), v_type,
                               case when v_type = 'percent' then v_adj.value / 100 else v_adj.value end),
      v_left);
    v_min := (v_promo.limits->>'minSpendIqd')::bigint;
    if v_amount >= 1 and v_min is not null and v_goods < v_min then
      select t.court_iqd into v_court from app.compute_tab_totals(p_tab_id) t;
      if v_goods + coalesce(v_court, 0) < v_min then   -- eligible_promotions' gross
        v_amount := 0;
      end if;
    end if;

    if v_amount < 1 then
      select * into v_red from promotion_redemptions r where r.adjustment_id = v_adj.id;
      delete from promotion_redemptions where adjustment_id = v_adj.id;
      delete from tab_adjustments where id = v_adj.id;
      perform app.write_audit('promotion.drop_ineligible', 'tab_adjustments', v_adj.id::text,
                              to_jsonb(v_adj) || jsonb_build_object('redemption', to_jsonb(v_red)),
                              null, 'promotion', null, null);
      v_amount := 0;
    elsif v_amount <> v_adj.amount_iqd then
      update tab_adjustments set amount_iqd = v_amount where id = v_adj.id;
      update promotion_redemptions set amount_iqd = v_amount where adjustment_id = v_adj.id;
    end if;
    v_left := v_left - v_amount;
  end if;

  -- 3. The customer's discount: a share of what every other one leaves
  --    (customer_tab_discount_plan's base). One row, two for a moment after a merge.
  for v_adj in
    select * from tab_adjustments a
     where a.tab_id = p_tab_id and a.order_item_id is null
       and a.reason_code in ('customer_discount', 'customer_discount_once')
     order by a.created_at, a.id
  loop
    v_amount := case when v_adj.kind = 'discount_percent' then round((v_left::numeric * v_adj.value) / 10000.0)::bigint
                     else least(v_adj.value::bigint, v_left) end;
    if v_amount <> v_adj.amount_iqd then
      update tab_adjustments set amount_iqd = v_amount where id = v_adj.id;
    end if;
    v_left := v_left - v_amount;
  end loop;
end $tab_discounts_refresh_0470$;

comment on function app.tab_discounts_refresh(uuid) is
  '0470. Internal, called by the order_items and orders triggers and by merge_tabs, the tab held FOR UPDATE by the caller: works out again the discounts of an open or awaiting_payment bill that depend on its goods. In order: a manager''s percent (of its line, or of all the goods), the promotion at the value it was applied with (its scope''s base, at most what the others leave; its redemption follows), the customer''s discount (of what every other discount leaves). An amount a manager typed stays. A promotion with nothing left to discount or under its minimum spend comes off, audited promotion.drop_ineligible; its dates and limits are not read again.';

revoke all on function app.tab_discounts_refresh(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The triggers: once per statement, only for bills whose goods moved
-- ---------------------------------------------------------------------------

create or replace function app.trg_order_items_discounts() returns trigger
language plpgsql security definer set search_path = public as $trg_order_items_discounts_0470$
declare
  v_tab uuid;
begin
  if tg_op = 'INSERT' then
    for v_tab in
      select distinct o.tab_id from new_rows n join orders o on o.id = n.order_id
       where n.line_total_iqd <> 0 and not n.voided
       order by 1
    loop
      perform app.tab_discounts_refresh(v_tab);
    end loop;
  else
    for v_tab in
      select distinct o.tab_id
        from new_rows n
        join old_rows w on w.id = n.id
        join orders o on o.id in (n.order_id, w.order_id)
       where n.line_total_iqd is distinct from w.line_total_iqd
          or n.voided is distinct from w.voided
          or n.order_id is distinct from w.order_id
       order by 1
    loop
      perform app.tab_discounts_refresh(v_tab);
    end loop;
  end if;
  return null;
end $trg_order_items_discounts_0470$;

comment on function app.trg_order_items_discounts() is
  '0470. Statement triggers on order_items: a line added, repriced, voided or moved refreshes its bill''s discounts (app.tab_discounts_refresh).';

revoke all on function app.trg_order_items_discounts() from public, anon, authenticated;

drop trigger if exists order_items_discounts_ins on order_items;
create trigger order_items_discounts_ins after insert on order_items
  referencing new table as new_rows
  for each statement execute function app.trg_order_items_discounts();

drop trigger if exists order_items_discounts_upd on order_items;
create trigger order_items_discounts_upd after update on order_items
  referencing old table as old_rows new table as new_rows
  for each statement execute function app.trg_order_items_discounts();

create or replace function app.trg_orders_discounts() returns trigger
language plpgsql security definer set search_path = public as $trg_orders_discounts_0470$
declare
  v_tab uuid;
begin
  -- A moved order refreshes the bill it lands on; the one it left is being
  -- merged away, and its discounts move next.
  for v_tab in
    select distinct n.tab_id
      from new_rows n
      join old_rows w on w.id = n.id
     where n.tab_id is distinct from w.tab_id
        or (n.status = 'voided') is distinct from (w.status = 'voided')
     order by 1
  loop
    perform app.tab_discounts_refresh(v_tab);
  end loop;
  return null;
end $trg_orders_discounts_0470$;

comment on function app.trg_orders_discounts() is
  '0470. Statement trigger on orders: an order voided, or moved to another bill, refreshes the discounts of the bill it is on (app.tab_discounts_refresh).';

revoke all on function app.trg_orders_discounts() from public, anon, authenticated;

drop trigger if exists orders_discounts_upd on orders;
create trigger orders_discounts_upd after update on orders
  referencing old table as old_rows new table as new_rows
  for each statement execute function app.trg_orders_discounts();

-- ---------------------------------------------------------------------------
-- 3. merge_tabs: re-issued from 20260927000244_shop_desk_access.sql
-- ---------------------------------------------------------------------------

create or replace function app.merge_tabs(
  p_donor_tab_id    uuid,
  p_survivor_tab_id uuid
) returns jsonb
language plpgsql security definer set search_path = public as $merge_tabs_0470$
declare
  v_venue uuid;
  v_donor    tabs%rowtype;
  v_survivor tabs%rowtype;
  v_before   jsonb;
  v_first    uuid;
  v_second   uuid;
  v_old_red  promotion_redemptions%rowtype;
  v_old_adj  tab_adjustments%rowtype;
  v_pct      tab_adjustments%rowtype;   -- 0470
  v_fixed    tab_adjustments%rowtype;   -- 0470
begin
  if not app.is_staff('cashier','court_desk','manager','owner','shop_staff') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  -- 0217: the surviving tab's branch decides the day, the rows written and who may act.
  v_venue := (select t.venue_id from tabs t where t.id = p_survivor_tab_id);
  if v_venue is not null then
    if not app.is_staff_at(v_venue, 'cashier','court_desk','manager','owner','shop_staff') then
      raise exception 'VENUE_MISMATCH' using errcode = 'P0001';
    end if;
    perform set_config('app.venue_id', v_venue::text, true);
  end if;
  if p_donor_tab_id = p_survivor_tab_id then
    raise exception 'MERGE_SELF' using errcode = 'P0001';
  end if;

  v_first  := least(p_donor_tab_id, p_survivor_tab_id);
  v_second := greatest(p_donor_tab_id, p_survivor_tab_id);
  perform 1 from tabs where id = v_first for update;
  perform 1 from tabs where id = v_second for update;

  select * into v_donor from tabs where id = p_donor_tab_id;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001', detail = p_donor_tab_id::text;
  end if;
  select * into v_survivor from tabs where id = p_survivor_tab_id;
  if not found then
    raise exception 'TAB_NOT_FOUND' using errcode = 'P0001', detail = p_survivor_tab_id::text;
  end if;

  if v_donor.status <> 'open' or v_survivor.status <> 'open' then
    raise exception 'TAB_NOT_OPEN' using errcode = 'P0001';
  end if;
  if v_donor.day_session_id <> v_survivor.day_session_id then
    raise exception 'TAB_DAY_MISMATCH' using errcode = 'P0001';
  end if;
  -- 0244: a shop sale and a café bill never become one bill.
  if coalesce(v_donor.kind, 'cafe') <> coalesce(v_survivor.kind, 'cafe') then
    raise exception 'TAB_KIND_MISMATCH' using errcode = 'P0001';
  end if;
  perform app.assert_tab_kind_role(v_survivor.kind);
  if exists (select 1 from payments where tab_id = v_donor.id) then
    raise exception 'DONOR_HAS_PAYMENTS' using errcode = 'P0001',
      hint = 'settle or refund the donor tab first';
  end if;
  -- 0106: the court fee rides on the booking tab. Merge the other way.
  if v_donor.reservation_id is not null
     and v_donor.reservation_id is distinct from v_survivor.reservation_id then
    raise exception 'BOOKING_TAB_DONOR' using errcode = 'P0001',
      hint = 'a booking''s bill cannot be merged into another bill; merge the other bill into it';
  end if;

  v_before := to_jsonb(v_donor);

  select * into v_old_red from promotion_redemptions where tab_id = v_donor.id;
  if found then
    select * into v_old_adj from tab_adjustments where id = v_old_red.adjustment_id;
    delete from promotion_redemptions where id = v_old_red.id;
    delete from tab_adjustments where tab_id = v_donor.id and promotion_id is not null;
    perform app.write_audit('promotion.drop_on_merge', 'tab_adjustments', v_old_adj.id::text,
                            to_jsonb(v_old_adj) || jsonb_build_object('redemption', to_jsonb(v_old_red)),
                            null, 'promotion', v_old_adj.authorized_by, null);
  end if;

  -- 0470: a percent off one bill was agreed for that bill. When the merge mixes
  -- the goods of two bills it is kept at the IQD it is worth now, so merging
  -- never changes what is owed in all. The surviving bill's promotion and its
  -- customer's standing discount are rules, not one bill's percent: they follow.
  if app.tab_goods_iqd(v_donor.id) > 0 and app.tab_goods_iqd(v_survivor.id) > 0 then
    for v_pct in
      select * from tab_adjustments a
       where a.order_item_id is null and a.promotion_id is null and a.kind = 'discount_percent'
         and (a.tab_id = v_donor.id
              or (a.tab_id = v_survivor.id and a.reason_code <> 'customer_discount'))
       order by a.created_at, a.id
    loop
      update tab_adjustments a
         set kind = 'discount_amount', value = a.amount_iqd::int
       where a.id = v_pct.id
      returning * into v_fixed;
      perform app.write_audit('discount.fix_on_merge', 'tab_adjustments', v_pct.id::text,
                              to_jsonb(v_pct), to_jsonb(v_fixed), v_pct.reason_code, v_pct.authorized_by, null);
    end loop;
  end if;

  update orders set tab_id = v_survivor.id where tab_id = v_donor.id;
  update tab_adjustments set tab_id = v_survivor.id where tab_id = v_donor.id;
  perform app.tab_discounts_refresh(v_survivor.id);   -- 0470: with the donor's discounts in place

  update tabs
     set status = 'void', merged_into_tab_id = v_survivor.id,
         subtotal_iqd = 0, tax_iqd = 0, discount_iqd = 0, total_iqd = 0
   where id = v_donor.id
   returning * into v_donor;

  perform app.write_audit('tab.merge', 'tabs', v_donor.id::text,
                          v_before, to_jsonb(v_donor));

  return jsonb_build_object('donor_tab_id', v_donor.id,
                            'survivor_tab_id', v_survivor.id);
end $merge_tabs_0470$;

revoke all on function app.merge_tabs(uuid, uuid) from public, anon;
grant execute on function app.merge_tabs(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Once: the bills open now
-- ---------------------------------------------------------------------------

do $open_bills_0470$
declare
  v_tab    uuid;
  v_before bigint;
  v_after  bigint;
begin
  for v_tab in
    select t.id from tabs t
     where t.status in ('open', 'awaiting_payment') and t.merged_into_tab_id is null
       and exists (select 1 from tab_adjustments a
                    where a.tab_id = t.id
                      and (a.kind = 'discount_percent' or a.promotion_id is not null))
     order by t.id
     for update
  loop
    begin
      select t.total_iqd into v_before from app.compute_tab_totals(v_tab) t;
      perform app.tab_discounts_refresh(v_tab);
      select t.total_iqd into v_after from app.compute_tab_totals(v_tab) t;
      if v_after < v_before and v_after < app.tab_net_paid(v_tab) then
        raise exception 'DISCOUNT_REQUIRES_REFUND' using errcode = 'P0001';   -- undone below
      end if;
      if v_after <> v_before then
        perform app.write_audit('discount.refresh', 'tabs', v_tab::text,
                                jsonb_build_object('total_iqd', v_before), jsonb_build_object('total_iqd', v_after),
                                'migration 0470');
      end if;
    exception when sqlstate 'P0001' then
      if sqlerrm <> 'DISCOUNT_REQUIRES_REFUND' then
        raise;
      end if;
      raise notice '0470: bill % left as it was (already paid past the new total)', v_tab;
    end;
  end loop;
end $open_bills_0470$;
