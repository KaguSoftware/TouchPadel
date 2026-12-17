-- 0459_scan_match_key — Majed 2026-12-17: fewer wrong matches between what a
-- scanned paper says and the stock item or menu item it means, settled in
-- code before any model is asked.
--
-- WHY. 0237 and 0239 compared the WHOLE wording with the item names, numbers
-- and units included: "سكر 5 كيلو" against "سكر" scored low (the "5 كيلو"
-- dilutes the trigrams), a learned wording only matched letter for letter
-- ("حليب 1 لتر" taught on Monday did not match "حليب 2 لتر" on Tuesday), and
-- the best trigram won even when a second item scored nearly the same ("milk"
-- vs "milk powder"), which is how a wrong item gets a confident match.
--
-- WHAT CHANGES.
--   * app.scan_match_key(text): app.search_norm, then punctuation, numbers,
--     multipliers (x24, ×), unit and pack words (kg, كيلو, لتر, حبة, كرتون,
--     طبقة, box, can ...) and a leading Arabic article (ال on a word of at
--     least three more letters) set aside. "بيض طبقة 30" and "البيض" share
--     the key "بيض". Immutable, internal.
--   * app.match_receipt_lines (0237 no longer): a learned wording matches by
--     key too (this supplier's first, then any), but only when every wording
--     with that key means ONE ingredient; the trigram score is the best of the
--     whole wording and the key, against names keyed the same way, plus 0.9 x
--     word similarity (the name inside a longer wording); and the best item
--     must beat the next one by 0.08, else the line is left for the manager.
--   * app.match_slip_lines (0239 no longer): the same for order slips and the
--     menu (a cashier's wording that already went out once, by key; the
--     clear-winner rule between variants of different items).
-- Thresholds stay 0.45 (stock) and 0.4 (menu).
--
-- covered by packages/db/tests/scan-match-key.test.ts (stack), and the 0237 /
-- 0239 suites (receipts.test.ts, order-slips.test.ts).

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. app.scan_match_key — internal, immutable.
-- ---------------------------------------------------------------------------
create or replace function app.scan_match_key(p_text text) returns text
language plpgsql immutable set search_path = public as $scan_match_key_0459$
declare
  -- Unit and pack words as app.search_norm leaves them (ة -> ه, أ/إ/آ -> ا).
  c_words constant text[] := array[
    'g','gr','grm','grs','gm','gram','grams','kg','kgs','kilo','kilos','kilogram','kilograms',
    'ml','mls','l','lt','ltr','ltrs','litre','liter','litres','liters',
    'pc','pcs','piece','pieces','ea','each','unit','units','nos','btl','btls','bottle','bottles','can','cans',
    'dozen','doz','dz','pack','packs','pk','pkt','pkts','packet','packets','box','boxes','bx',
    'carton','cartons','ctn','ctns','case','cases','crate','crates','bag','bags','sack','sacks','tray','trays',
    'x','×',
    'غ','غم','غرام','غرامات','جرام','جم','كغ','كغم','كلغ','كيلو','كيلوات','كيلوغرام','كيلوجرام',
    'مل','ملل','مليلتر','لتر','ليتر','لترات','ليترات',
    'حبه','حبات','قطعه','قطع','عدد','قنينه','قناني','بطل',
    'درزن','دزينه','درازن',
    'عبوه','عبوات','علبه','علب','كرتون','كرتونه','كراتين','كيس','اكياس','صندوق','صناديق',
    'باكيت','باكيتات','طبقه','طبق','طبقات','شده','ربطه','جونيه','شوال','تنكه','سطل'];
  v_t   text;
  v_out text;
begin
  v_t := app.search_norm(p_text);
  -- Punctuation, then numbers (with their decimals), then a glued multiplier.
  v_t := regexp_replace(v_t, '[-_.,;:/\\|()\[\]{}"''`!?#%&+*=~<>،؛×]', ' ', 'g');
  v_t := regexp_replace(v_t, '[0-9]+', ' ', 'g');
  select coalesce(string_agg(w.word, ' ' order by w.ord), '')
    into v_out
    from (select case when s.tok ~ '^ال.{3,}$' then substr(s.tok, 3) else s.tok end as word, s.ord
            from regexp_split_to_table(v_t, '\s+') with ordinality as s(tok, ord)
           where s.tok <> ''
             and not (s.tok = any(c_words))) w;
  return btrim(v_out);
end
$scan_match_key_0459$;

comment on function app.scan_match_key(text) is
  'scan_match_key (0459). Internal, immutable. A wording reduced to what names the item: app.search_norm, then punctuation, numbers, multipliers, unit and pack words (English and Arabic) and a leading ال set aside. Used by app.match_receipt_lines and app.match_slip_lines on both the wording and the names.';

revoke all on function app.scan_match_key(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. app.match_receipt_lines — internal (0237 no longer).
-- ---------------------------------------------------------------------------
create or replace function app.match_receipt_lines(p_id uuid)
returns int
language plpgsql security definer set search_path = public, extensions as $match_receipt_lines_0459$
declare
  v_r       supplier_receipts%rowtype;
  v_matched int;
begin
  select * into v_r from supplier_receipts where id = p_id;
  if not found then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;

  update supplier_receipt_lines l
     set ingredient_id = m.ingredient_id,
         match_source  = coalesce(m.src, 'none'),
         confidence    = m.conf
    from (select l2.id, best.ingredient_id, best.src, best.conf
            from supplier_receipt_lines l2
            cross join lateral (select app.search_norm(l2.text_read) as t,
                                       app.scan_match_key(l2.text_read) as k) n
            left join lateral (
              select x.ingredient_id, x.src, x.conf
                from (
                      -- 1. the same wording, letter for letter (this supplier's first)
                      select a.ingredient_id, 'alias'::text as src, 1.000::numeric as conf,
                             case when a.supplier_id is not null then 0 else 1 end as pri
                        from ingredient_aliases a
                        join ingredients i on i.id = a.ingredient_id and i.is_active
                       where a.venue_id = v_r.venue_id
                         and a.alias_norm = n.t
                         and (a.supplier_id is null or a.supplier_id = v_r.supplier_id)
                      union all
                      -- 2. the same wording once numbers and units are set aside,
                      --    when every such wording means one ingredient
                      select a.ingredient_id, 'alias'::text, 1.000::numeric,
                             case when a.supplier_id is not null then 2 else 3 end
                        from ingredient_aliases a
                        join ingredients i on i.id = a.ingredient_id and i.is_active
                       where a.venue_id = v_r.venue_id
                         and n.k <> ''
                         and (a.supplier_id is null or a.supplier_id = v_r.supplier_id)
                         and app.scan_match_key(a.alias_norm) = n.k
                         and not exists (
                               select 1
                                 from ingredient_aliases a2
                                 join ingredients i2 on i2.id = a2.ingredient_id and i2.is_active
                                where a2.venue_id = v_r.venue_id
                                  and (a2.supplier_id is null or a2.supplier_id = v_r.supplier_id)
                                  and a2.ingredient_id <> a.ingredient_id
                                  and app.scan_match_key(a2.alias_norm) = n.k)
                      union all
                      -- 3. the closest name, only when it clearly beats the next one
                      select c.ingredient_id, 'trigram'::text, c.score, 4
                        from (select s.ingredient_id, s.score,
                                     lead(s.score) over (order by s.score desc, s.ingredient_id) as next_score,
                                     row_number() over (order by s.score desc, s.ingredient_id) as rn
                                from (select i.id as ingredient_id,
                                             round(least(1, greatest(
                                               similarity(n.t, app.search_norm(i.name_en)),
                                               similarity(n.t, app.search_norm(i.name_ar)),
                                               similarity(n.k, app.scan_match_key(i.name_en)),
                                               similarity(n.k, app.scan_match_key(i.name_ar)),
                                               0.9 * word_similarity(app.scan_match_key(i.name_en), n.k),
                                               0.9 * word_similarity(app.scan_match_key(i.name_ar), n.k)))::numeric, 3) as score
                                        from ingredients i
                                       where i.venue_id = v_r.venue_id
                                         and i.is_active
                                         and i.kind in ('purchased','retail')) s) c
                       where c.rn = 1
                         and c.score >= 0.45
                         and (c.next_score is null or c.score - c.next_score >= 0.08)) x
               order by x.pri, x.conf desc, x.ingredient_id
               limit 1) best on true
           where l2.receipt_id = p_id
             and l2.match_source <> 'manual') m
   where l.id = m.id;

  select count(*) into v_matched
    from supplier_receipt_lines
   where receipt_id = p_id and ingredient_id is not null;
  return v_matched;
end $match_receipt_lines_0459$;

comment on function app.match_receipt_lines(uuid) is
  'receipt_scan (0237), re-issued by scan_match_key (0459). Internal: matches every line of a receipt that was not matched by hand to a stock ingredient of its branch: a confirmed alias letter for letter (the receipt''s supplier first, then any supplier; confidence 1), else a confirmed alias with the same app.scan_match_key when all such aliases mean one ingredient, else the active purchased or retail ingredient whose name is most similar (pg_trgm on the whole wording and on the keys, or 0.9 x word similarity of the keyed name inside the keyed wording; at least 0.45, and at least 0.08 above the next ingredient), else none. Returns how many lines are matched.';

revoke all on function app.match_receipt_lines(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. app.match_slip_lines — internal (0239 no longer).
-- ---------------------------------------------------------------------------
create or replace function app.match_slip_lines(p_id uuid)
returns int
language plpgsql security definer set search_path = public, extensions as $match_slip_lines_0459$
declare
  v_s       order_slips%rowtype;
  v_matched int;
begin
  select * into v_s from order_slips where id = p_id;
  if not found then
    raise exception 'SLIP_NOT_FOUND' using errcode = 'P0001';
  end if;

  update order_slip_lines l
     set variant_id   = m.variant_id,
         match_source = coalesce(m.src, 'none'),
         confidence   = m.conf
    from (select l2.id, best.variant_id, best.src, best.conf
            from order_slip_lines l2
            cross join lateral (select app.search_norm(l2.text_read) as t,
                                       app.scan_match_key(l2.text_read) as k) n
            left join lateral (
              select x.variant_id, x.src, x.conf
                from (
                      -- 1. a wording a cashier sent before, letter for letter
                      select a.variant_id, 'alias'::text as src, 1.000::numeric as conf, 0 as pri
                        from menu_aliases a
                        join menu_item_variants v on v.id = a.variant_id
                        join menu_items mi on mi.id = v.item_id and mi.is_active
                       where a.venue_id = v_s.venue_id
                         and a.alias_norm = n.t
                      union all
                      -- 2. the same once numbers are set aside, when all such wordings mean one variant
                      select a.variant_id, 'alias'::text, 1.000::numeric, 1
                        from menu_aliases a
                        join menu_item_variants v on v.id = a.variant_id
                        join menu_items mi on mi.id = v.item_id and mi.is_active
                       where a.venue_id = v_s.venue_id
                         and n.k <> ''
                         and app.scan_match_key(a.alias_norm) = n.k
                         and not exists (
                               select 1
                                 from menu_aliases a2
                                 join menu_item_variants v2 on v2.id = a2.variant_id
                                 join menu_items mi2 on mi2.id = v2.item_id and mi2.is_active
                                where a2.venue_id = v_s.venue_id
                                  and a2.variant_id <> a.variant_id
                                  and app.scan_match_key(a2.alias_norm) = n.k)
                      union all
                      -- 3. the closest menu name, only when it clearly beats the next one
                      select c.variant_id, 'trigram'::text, round(least(1, c.score)::numeric, 3), 2
                        from (select s.variant_id, s.score,
                                     lead(s.score) over (order by s.score desc, s.variant_id) as next_score,
                                     row_number() over (order by s.score desc, s.variant_id) as rn
                                from (select v.id as variant_id,
                                             greatest(
                                               -- the item's own name picks its default variant
                                               case when v.is_default then
                                                 greatest(similarity(n.t, app.search_norm(mi.name_en)),
                                                          similarity(n.t, app.search_norm(mi.name_ar)),
                                                          similarity(n.k, app.scan_match_key(mi.name_en)),
                                                          similarity(n.k, app.scan_match_key(mi.name_ar)),
                                                          0.9 * word_similarity(n.t, app.search_norm(mi.name_en)),
                                                          0.9 * word_similarity(n.t, app.search_norm(mi.name_ar)))
                                               else 0 end,
                                               -- item and variant together pick that variant
                                               similarity(n.t, app.search_norm(mi.name_en || ' ' || v.name_en)),
                                               similarity(n.t, app.search_norm(mi.name_ar || ' ' || v.name_ar)),
                                               similarity(n.k, app.scan_match_key(mi.name_en || ' ' || v.name_en)),
                                               similarity(n.k, app.scan_match_key(mi.name_ar || ' ' || v.name_ar))) as score
                                        from menu_items mi
                                        join menu_categories cat on cat.id = mi.category_id
                                        join menu_item_variants v on v.item_id = mi.id
                                       where mi.venue_id = v_s.venue_id
                                         and mi.is_active
                                         and cat.is_active
                                         and cat.kind = 'cafe') s) c
                       where c.rn = 1
                         and c.score >= 0.4
                         and (c.next_score is null or c.score - c.next_score >= 0.08)) x
               order by x.pri, x.conf desc, x.variant_id
               limit 1) best on true
           where l2.slip_id = p_id
             and l2.match_source <> 'manual') m
   where l.id = m.id;

  select count(*) into v_matched
    from order_slip_lines
   where slip_id = p_id and variant_id is not null;
  return v_matched;
end $match_slip_lines_0459$;

comment on function app.match_slip_lines(uuid) is
  'order_slip_rpcs (0239), re-issued by scan_match_key (0459). Internal: matches every line of a slip that was not matched by hand to a menu variant of its branch: a wording a cashier sent before (letter for letter, else by app.scan_match_key when all such wordings mean one variant; confidence 1), else by pg_trgm on app.search_norm and app.scan_match_key names (the item name for its default variant, or item + variant name; similarity, or 0.9 x word similarity; at least 0.4 and at least 0.08 above the next variant), active items in active cafe categories only, else none. Returns how many lines are matched.';

revoke all on function app.match_slip_lines(uuid) from public, anon, authenticated;
