-- 0457 telegram_order_note (Majed, 2026-12-07, item 9): the order's note
-- (orders.note, 0456) rides on the bar's Telegram ticket, so the people who
-- make the order see it.
--
-- app.telegram_order_payload: 0039 body verbatim, plus 'note'. Same
-- signature, so create or replace keeps the grants.
set lock_timeout = '3s';
set statement_timeout = '60s';

create or replace function app.telegram_order_payload(p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $tg_op_0457$
declare
  v_order orders%rowtype;
  v_table text;
  v_items jsonb;
  v_total bigint;
begin
  select * into v_order from orders where id = p_order_id;
  if not found then
    return null;
  end if;

  select ct.table_number into v_table
    from tabs t
    left join cafe_tables ct on ct.id = t.table_id
   where t.id = v_order.tab_id;

  select coalesce(jsonb_agg(l.line order by l.line_ord), '[]'::jsonb),
         coalesce(sum(l.line_total), 0)
    into v_items, v_total
    from (
      select oi.line_no        as line_ord,      -- 0039: was oi.ctid
             oi.line_total_iqd as line_total,
             jsonb_build_object(
               'order_item_id',  oi.id,
               'qty',            oi.qty,
               'name_en',        mi.name_en,
               'name_ar',        mi.name_ar,
               'variant_en',     v.name_en,
               'variant_ar',     v.name_ar,
               'variant_count',  (select count(*) from menu_item_variants vc where vc.item_id = mi.id),
               'modifiers',      coalesce((
                 select jsonb_agg(jsonb_build_object('name_en', m.name_en,
                                                     'name_ar', m.name_ar,
                                                     'qty',     oim.qty)
                                  order by m.sort_order, m.name_en)
                   from order_item_modifiers oim
                   join modifiers m on m.id = oim.modifier_id
                  where oim.order_item_id = oi.id), '[]'::jsonb),
               'notes',          oi.notes,
               'line_total_iqd', oi.line_total_iqd,
               'discount_pct',   coalesce(oi.discount_pct, 0)
             ) as line
        from order_items oi
        join menu_items mi         on mi.id = oi.menu_item_id
        join menu_item_variants v  on v.id  = oi.variant_id
       where oi.order_id = p_order_id and not oi.voided
    ) l;

  return jsonb_build_object(
    'order_id',     v_order.id,
    'short_id',     upper(left(v_order.id::text, 8)),
    'table_number', v_table,
    'placed_at',    v_order.placed_at,
    'source',       v_order.source,
    'total_iqd',    v_total,
    'note',         v_order.note,
    'items',        v_items);
end $tg_op_0457$;
