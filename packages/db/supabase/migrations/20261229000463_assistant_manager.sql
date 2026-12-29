-- 0463_assistant_manager — Majed 2026-12-29: the manager runs the place day to
-- day, so the manager gets the owner's assistant, questions and actions both,
-- within a manager's rights.
--
-- WHY. Every assistant function, its chat rows and the owner reports it reads
-- were `is_staff('owner')`. A manager could not open it at all.
--
-- WHAT CHANGES.
--   1. app.assistant_user(): who may use the assistant (the owner; a manager).
--      app.assistant_reader(): who may read through its inner functions: the
--      owner, or a manager while `app.assistant_read` is on. That flag is
--      transaction-local and only assistant_run_tool and assistant_count set
--      it (the 0360 app.marketing_read rule), so a manager calling
--      analytics_*, report_revenue, marketing_overview or an assistant_* list
--      directly is refused as before.
--   2. A manager stays inside their own branches: app.report_venues() already
--      holds most tools to them; the four that read every branch
--      (settings_read, system_status, courts_and_rates, stock_view), the
--      table reader and the search now do too. The owner's answers do not
--      change by a row.
--   3. What stays the owner's: the wages tool, the wage rows of the audit log,
--      whose wage a safe row paid (as on the safe page since 0364), files
--      marked owner only, and the tables app.assistant_manager_scope does not
--      name (refused ASSISTANT_OWNER_ONLY, never answered "no rows"; a new
--      table starts closed). Setting the default model and the monthly cap,
--      pinned components and the weekly page stay the owner's too (untouched
--      here); what the assistant has cost, a manager reads.
--   4. Chats: a manager reads, renames, re-scopes, rates, cancels and archives
--      their own only. An owner's rights over chats do not change.
--   5. The page `assistant` joins the pages the owner can block for a person
--      (Staff > Access): core ACCESS_AREAS, staff_blocked_areas_chk,
--      app.set_staff_access, app.access_area_rpcs. A tool that reads a page
--      the owner blocked for this manager is refused too (AREA_BLOCKED): the
--      request hook only sees the path /rpc/assistant_run_tool.
--
-- The function bodies below are their latest ones, unchanged but for the lines
-- marked 0463. This file now HOLDS: assistant_run_tool, assistant_count (0424
-- and 0421 no longer), the assistant_* readers listed in section 4,
-- assistant_search, the chat functions of section 6, analytics_guard,
-- reports_guard, marketing_overview, set_staff_access (0447 no longer).
--
-- covered by packages/db/tests/assistant-manager.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. Who may use it, who may read through it
-- ---------------------------------------------------------------------------
create or replace function app.assistant_user() returns boolean
language sql stable security definer set search_path = public as $assistant_user_0463$
  select app.is_staff('manager', 'owner')
$assistant_user_0463$;

comment on function app.assistant_user() is
  'assistant_manager (0463). True for the owner and a manager: who may open the assistant, whole. What a manager reads and does in it is narrower (app.assistant_reader, app.assistant_manager_scope, core managerRefusal).';
revoke all on function app.assistant_user() from public, anon;
grant execute on function app.assistant_user() to authenticated;

create or replace function app.assistant_reader() returns boolean
language sql stable security definer set search_path = public as $assistant_reader_0463$
  select app.is_staff('owner')
      or (coalesce(current_setting('app.assistant_read', true), '') = 'on' and app.is_staff('manager'))
$assistant_reader_0463$;

comment on function app.assistant_reader() is
  'assistant_manager (0463). Internal. True for the owner, and for a manager inside a read that app.assistant_run_tool or app.assistant_count opened (transaction-local app.assistant_read, the 0360 app.marketing_read rule).';
revoke all on function app.assistant_reader() from public, anon, authenticated;

-- What a manager may read of one table or view: null = the owner's; '' = open
-- (a venue_id of its own is filtered by the reader); else the predicate that
-- holds it to the branches in %1$L.
create or replace function app.assistant_manager_scope(p_rel text) returns text
language plpgsql immutable set search_path = public as $assistant_manager_scope_0463$
begin
  case p_rel
    -- the row's own venue_id is the filter (assistant_table_read adds it)
    when
      'cafe_settings', 'cafe_settings_public', 'cafe_tables', 'checklist_assignees', 'checklist_runs',
      'checklist_templates', 'coach_branches', 'coach_hours', 'coach_lesson_types', 'coach_prices',
      'courses', 'court_gender_rules', 'courts', 'day_sessions', 'degraded_periods', 'deliveries',
      'device_heartbeats', 'guest_sessions', 'ingredients', 'lesson_types', 'lessons', 'manager_alerts',
      'marketing_audiences', 'marketing_campaigns', 'marketing_notes', 'marketing_requests', 'match_seats',
      'matches', 'menu_categories', 'menu_items', 'modifier_groups', 'orders', 'payments', 'promotions',
      'protocol_runs', 'protocol_templates', 'purchases', 'rate_rules', 'recipe_change_requests',
      'refunds', 'release_ideas', 'release_notes', 'release_reviews', 'reservation_series', 'reservations',
      'shopping_items', 'staff_breaks', 'staff_venues', 'station_staff', 'stations', 'stock_batches',
      'stock_counts', 'stock_movements', 'stock_transfers', 'suppliers', 'tabs', 'tax_groups', 'teachings',
      'telegram_actions', 'telegram_outbox', 'tickets', 'till_shifts', 'v_expiring_soon',
      'v_stock_by_location', 'venue_settings', 'venue_settings_public', 'waiter_calls'
    then
      return '';
    -- the club's, not one branch's: a manager reads them on any page
    when
      'allergens', 'coaches', 'customer_flags', 'customer_notes', 'platform_settings', 'profiles'
    then
      return '';
    when 'addon_suggestions', 'menu_item_allergens', 'menu_item_availability', 'menu_item_costs', 'menu_item_modifier_groups', 'menu_item_variants', 'v_item_cogs', 'v_item_margin' then
      return 'item_id in (select id from public.menu_items where venue_id = any(%1$L::uuid[]))';
    when 'audit_log' then
      return 'action not like ''staff.wage.%%''';
    when 'checklist_run_items' then
      return 'run_id in (select id from public.checklist_runs where venue_id = any(%1$L::uuid[]))';
    when 'checklist_template_items' then
      return 'template_id in (select id from public.checklist_templates where venue_id = any(%1$L::uuid[]))';
    when 'court_availability' then
      return 'court_id in (select id from public.courts where venue_id = any(%1$L::uuid[]))';
    when 'delivery_lines' then
      return 'delivery_id in (select id from public.deliveries where venue_id = any(%1$L::uuid[]))';
    when 'marketing_sends' then
      return 'campaign_id in (select id from public.marketing_campaigns where venue_id = any(%1$L::uuid[]))';
    when 'modifier_reveals', 'modifiers' then
      return 'group_id in (select id from public.modifier_groups where venue_id = any(%1$L::uuid[]))';
    when 'order_item_modifiers' then
      return 'order_item_id in (select oi.id from public.order_items oi join public.orders o on o.id = oi.order_id where o.venue_id = any(%1$L::uuid[]))';
    when 'order_items' then
      return 'order_id in (select id from public.orders where venue_id = any(%1$L::uuid[]))';
    when 'promotion_redemptions', 'tab_adjustments' then
      return 'tab_id in (select id from public.tabs where venue_id = any(%1$L::uuid[]))';
    when 'protocol_run_items' then
      return 'run_step_id in (select s.id from public.protocol_run_steps s join public.protocol_runs r on r.id = s.run_id where r.venue_id = any(%1$L::uuid[]))';
    when 'protocol_run_steps', 'protocol_submissions' then
      return 'run_id in (select id from public.protocol_runs where venue_id = any(%1$L::uuid[]))';
    when 'protocol_template_items' then
      return 'step_id in (select s.id from public.protocol_template_steps s join public.protocol_templates t on t.id = s.template_id where t.venue_id = any(%1$L::uuid[]))';
    when 'protocol_template_steps' then
      return 'template_id in (select id from public.protocol_templates where venue_id = any(%1$L::uuid[]))';
    when 'purchase_lines' then
      return 'purchase_id in (select id from public.purchases where venue_id = any(%1$L::uuid[]))';
    when 'rate_rule_prices' then
      return 'rule_id in (select id from public.rate_rules where venue_id = any(%1$L::uuid[]))';
    when 'recipe_lines', 'v_expired', 'v_ingredient_on_hand', 'v_variance_report' then
      return 'ingredient_id in (select id from public.ingredients where venue_id = any(%1$L::uuid[]))';
    when 'refund_items' then
      return 'refund_id in (select id from public.refunds where venue_id = any(%1$L::uuid[]))';
    when 'staff' then
      return 'app.staff_visible_to_me(id)';
    when 'staff_requests' then
      return 'app.shares_branch_with(staff_id)';
    when 'stock_count_lines' then
      return 'count_id in (select id from public.stock_counts where venue_id = any(%1$L::uuid[]))';
    when 'stock_transfer_lines' then
      return 'transfer_id in (select id from public.stock_transfers where venue_id = any(%1$L::uuid[]))';
    when 'v_day_close_adjustments' then
      return 'day_session_id in (select id from public.day_sessions where venue_id = any(%1$L::uuid[]))';
    when 'venues' then
      return 'id = any(%1$L::uuid[])';
    else
      return null;   -- the owner's: closed to a manager (a new table starts here)
  end case;
end
$assistant_manager_scope_0463$;

comment on function app.assistant_manager_scope(text) is
  'assistant_manager (0463). Internal. How the assistant''s table reader holds a manager to their rights: null = only the owner reads this relation, '''' = open, else a predicate with %1$L for the branches. A relation it does not name is closed.';
revoke all on function app.assistant_manager_scope(text) from public, anon, authenticated;

-- An indexed row a manager may find. The map kinds (pages, rules, documents)
-- are the same for everyone; a finding is the owner's page.
create or replace function app.assistant_chunk_visible(p_kind text, p_ref text) returns boolean
language plpgsql stable security definer set search_path = public as $assistant_chunk_visible_0463$
declare
  v_id     uuid;
  v_venues uuid[];
begin
  if p_kind in ('finding', 'rejection') then
    return false;
  end if;
  if p_kind not in ('menu_item', 'promotion', 'alert', 'note', 'request') then
    return true;
  end if;
  begin
    v_id := split_part(p_ref, '#', 1)::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  v_venues := app.visible_venue_ids();
  return case p_kind
    when 'note'      then true   -- customers are the club's, not a branch's
    when 'request'   then exists (select 1 from staff_requests r where r.id = v_id and app.shares_branch_with(r.staff_id))
    when 'alert'     then exists (select 1 from manager_alerts a where a.id = v_id and a.venue_id = any (v_venues))
    when 'menu_item' then exists (select 1 from menu_items m where m.id = v_id and m.venue_id = any (v_venues))
    when 'promotion' then exists (select 1 from promotions p where p.id = v_id and (p.venue_id is null or p.venue_id = any (v_venues)))
  end;
end
$assistant_chunk_visible_0463$;

comment on function app.assistant_chunk_visible(text, text) is
  'assistant_manager (0463). Internal. Whether a manager may find one assistant_chunks row: findings and rejections are the owner''s, a row of another branch is hidden, the map and documents are open.';
revoke all on function app.assistant_chunk_visible(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The guards of the owner's figures
-- ---------------------------------------------------------------------------
create or replace function app.analytics_guard() returns void
language plpgsql stable security definer set search_path = public as $analytics_guard_0463$
begin
  if app.assistant_reader() then   -- 0463: the owner, or a manager inside the assistant's read
    return;
  end if;
  if coalesce(current_setting('app.marketing_read', true), '') = 'on' and app.is_staff('marketing') then
    return;
  end if;
  raise exception 'FORBIDDEN' using errcode = 'P0001';
end $analytics_guard_0463$;

create or replace function app.reports_guard(p_owner_only boolean DEFAULT false) returns void
language plpgsql stable security definer set search_path = public as $reports_guard_0463$
begin
  if p_owner_only then
    if not app.assistant_reader() then   -- 0463
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
  elsif not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
end $reports_guard_0463$;

create or replace function app.marketing_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $marketing_overview_0463$
declare
  v_campaigns jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(row order by row.sort_status, row.starts_at desc nulls last), '[]'::jsonb)
    into v_campaigns
    from (
      select c.id, c.name_en, c.name_ar, c.channel::text as channel, c.status::text as status,
             c.starts_at, c.ends_at, c.promotion_id, c.audience_id,
             a.name_en as audience_en, a.name_ar as audience_ar,
             p.name_en as promotion_en, p.name_ar as promotion_ar,
             case when a.rule is null then null
                  else app.marketing_audience_reach(a.rule) end as reach,
             app.marketing_campaign_performance(c.id) as performance,
             -- Live first, then scheduled, then draft, then finished.
             case c.status when 'live' then 0 when 'scheduled' then 1
                           when 'draft' then 2 when 'ended' then 3 else 4 end as sort_status
        from marketing_campaigns c
        left join marketing_audiences a on a.id = c.audience_id
        left join promotions p          on p.id = c.promotion_id
    ) row;

  return jsonb_build_object(
    'campaigns', v_campaigns,
    'audiences', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', a.id, 'nameEn', a.name_en, 'nameAr', a.name_ar,
               'rule', a.rule, 'reach', app.marketing_audience_reach(a.rule))
             order by a.name_en), '[]'::jsonb)
        from marketing_audiences a),
    'counts', (
      select jsonb_build_object(
               'live',      count(*) filter (where status = 'live'),
               'scheduled', count(*) filter (where status = 'scheduled'),
               'draft',     count(*) filter (where status = 'draft'))
        from marketing_campaigns));
end $marketing_overview_0463$;

-- ---------------------------------------------------------------------------
-- 3. The dispatcher and the counter
-- ---------------------------------------------------------------------------
create or replace function app.assistant_run_tool(p_tool text, p_args jsonb DEFAULT '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_run_tool_0463$
declare
  a           jsonb := coalesce(p_args, '{}'::jsonb);
  v_result    jsonb;
  v_path      text;                 -- the catalog's rows_path for this tool
  v_count     int;
  v_truncated boolean;
  v_scope     text;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if not app.is_staff('owner') then   -- 0463: a manager, within a manager's rights
    if p_tool = any (array['assistant_wages_summary', 'wages_summary']) then
      raise exception 'ASSISTANT_OWNER_ONLY' using errcode = 'P0001', detail = p_tool,
        hint = 'only the owner reads this';
    end if;
    if app.area_blocked_rpc(p_tool) then
      raise exception 'AREA_BLOCKED' using errcode = 'P0001', detail = p_tool,
        hint = 'the owner blocked this page for this person (Staff > Access)';
    end if;
    perform set_config('app.assistant_read', 'on', true);
  end if;

  -- The wall. STABLE is a promise; this is the enforcement: from here to the
  -- end of the transaction any INSERT/UPDATE/DELETE/DDL reached through a
  -- dispatched RPC fails with 25006 read_only_sql_transaction.
  perform set_config('transaction_read_only', 'on', true);
  perform set_config('statement_timeout', '8000', true);

  if jsonb_typeof(a) <> 'object' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_args', hint = 'an object of p_* keys';
  end if;

  case p_tool
    -- ── Money and headline ────────────────────────────────────────────────
    when 'panel_headline' then
      v_path := 'figures';
      v_result := app.panel_headline((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_compare', 'none'));
    when 'report_revenue' then
      v_path := 'rows';
      v_result := app.report_revenue((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                     coalesce(a ->> 'p_group', 'day'), coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'report_compare' then
      v_result := app.report_compare(a ->> 'p_report', (a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                     a ->> 'p_compare', coalesce(a ->> 'p_group', 'day'),
                                     coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'report_drill' then
      -- The RPC's row array is 'transactions' (the catalog says 'rows'; the
      -- dispatcher follows the RPC so row_count is real, and the mismatch is
      -- reported to the catalog's owner).
      v_path := 'transactions';
      v_result := app.report_drill(a ->> 'p_figure', a ->> 'p_key', (a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'assistant_payments_list' then
      v_path := 'rows';
      v_result := app.assistant_payments_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, a ->> 'p_method',
                                              (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);
    -- 0421: day closes, costs and the cash result, the safe
    when 'assistant_cash_closes' then
      v_path := 'days';
      v_result := app.assistant_cash_closes((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_detail', 'days'));
    when 'assistant_costs_summary' then
      v_path := 'by_category';
      v_result := app.assistant_costs_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_group', 'month'));
    when 'assistant_safe_summary' then
      v_path := 'rows';
      v_result := app.assistant_safe_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce((a ->> 'p_rows')::boolean, false));

    -- ── Cafe ──────────────────────────────────────────────────────────────
    when 'report_cafe' then
      v_result := app.report_cafe((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'analytics_daily_sales' then
      v_path := '$';
      v_result := app.analytics_daily_sales((a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'analytics_sold_items' then
      v_path := '$';
      v_result := app.analytics_sold_items((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_basis', 'settled'));
    when 'analytics_best_sellers' then
      v_path := '$';
      v_result := app.analytics_best_sellers((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                             coalesce((a ->> 'p_limit')::int, 20), coalesce(a ->> 'p_basis', 'settled'));
    when 'analytics_item_margins' then
      v_result := app.analytics_item_margins((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_basis', 'settled'));
    when 'analytics_price_bands' then
      v_path := '$';
      v_result := app.analytics_price_bands((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a ->> 'p_basis', 'settled'));
    when 'analytics_hourly' then
      v_path := '$';
      v_result := app.analytics_hourly((a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'analytics_bought_together' then
      v_path := '$';
      -- The RPC's basket scope is 'order' | 'tab'; anything else falls back to
      -- its default rather than failing the whole turn.
      v_scope := case when a ->> 'p_scope' in ('order', 'tab') then a ->> 'p_scope' else 'order' end;
      v_result := app.analytics_bought_together((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                                coalesce((a ->> 'p_min_support')::int, 3),
                                                coalesce((a ->> 'p_limit')::int, 30), v_scope);
    when 'analytics_menu_snapshot' then
      v_result := app.analytics_menu_snapshot();
    when 'analytics_cafe_history' then   -- 0424: the old café till (0412)
      v_path := 'products';
      v_result := app.analytics_cafe_history((a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'assistant_tabs_list' then
      v_path := 'rows';
      v_result := app.assistant_tabs_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, a ->> 'p_status',
                                          (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);

    -- ── Courts ────────────────────────────────────────────────────────────
    when 'report_courts' then
      v_result := app.report_courts((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'analytics_courts_summary' then
      v_result := app.analytics_courts_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid);
    when 'analytics_courts_demand' then
      v_result := app.analytics_courts_demand((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid);
    when 'analytics_courts_endings' then
      v_result := app.analytics_courts_endings((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid);
    when 'analytics_courts_guests' then
      v_result := app.analytics_courts_guests((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid);
    when 'analytics_courts_cafe' then
      v_result := app.analytics_courts_cafe((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid);
    when 'assistant_bookings_list' then
      v_path := 'rows';
      v_result := app.assistant_bookings_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid,
                                              a ->> 'p_status', (a ->> 'p_customer_id')::uuid,
                                              (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);
    when 'assistant_unpaid_played_bookings' then   -- 0420
      v_path := 'rows';
      v_result := app.assistant_unpaid_played_bookings((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_limit')::int);
    when 'booking_bill' then
      v_result := app.booking_bill((a ->> 'p_reservation_id')::uuid);
    when 'series_detail' then
      v_result := app.series_detail((a ->> 'p_series_id')::uuid);
    when 'assistant_courts_and_rates' then
      v_result := app.assistant_courts_and_rates();

    -- ── Stock ─────────────────────────────────────────────────────────────
    when 'report_stock' then
      v_result := app.report_stock((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'assistant_stock_view' then
      v_path := 'rows';
      v_result := app.assistant_stock_view(a ->> 'p_view', (a ->> 'p_limit')::int, (a ->> 'p_offset')::int);

    -- ── Staff and ops ─────────────────────────────────────────────────────
    when 'ops_overview' then
      v_result := app.ops_overview();
    when 'list_staff' then
      v_path := '$';
      select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) into v_result from app.list_staff() s;
    when 'staff_requests_page' then
      v_path := 'requests';   -- the RPC returns {requests, total, pending}; the catalog says the same
      v_result := app.staff_requests_page(a ->> 'p_status', coalesce((a ->> 'p_limit')::int, 50),
                                          coalesce((a ->> 'p_offset')::int, 0));
    when 'report_staff_activity' then
      v_path := 'rows';
      v_result := app.report_staff_activity((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_staff_id')::uuid);
    when 'assistant_break_history' then
      v_path := 'rows';
      v_result := app.assistant_break_history((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_staff_id')::uuid,
                                              (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);
    -- 0421: wages and attendance
    when 'assistant_wages_summary' then
      v_path := 'people';
      v_result := app.assistant_wages_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce((a ->> 'p_detail')::boolean, false));
    when 'assistant_attendance_summary' then
      v_path := 'people';
      v_result := app.assistant_attendance_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date);

    -- ── Audit ─────────────────────────────────────────────────────────────
    when 'assistant_audit_page' then
      v_path := 'rows';
      v_result := app.assistant_audit_page((a ->> 'p_from')::timestamptz, (a ->> 'p_to')::timestamptz,
                                           (a ->> 'p_actor_id')::uuid, a ->> 'p_action_prefix', a ->> 'p_text',
                                           (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);

    -- ── Customers ─────────────────────────────────────────────────────────
    when 'customer_search' then
      v_path := '$';
      select coalesce(jsonb_agg(x), '[]'::jsonb) into v_result
        from app.customer_search(a ->> 'p_query', coalesce((a ->> 'p_limit')::int, 12)) x;
    when 'customer_record' then
      v_result := app.customer_record((a ->> 'p_customer_id')::uuid);

    -- ── Marketing ─────────────────────────────────────────────────────────
    when 'analytics_promo' then
      v_result := app.analytics_promo((a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'marketing_overview' then
      v_result := app.marketing_overview();
    when 'marketing_campaign_performance' then
      v_result := app.marketing_campaign_performance((a ->> 'p_campaign')::uuid);

    -- ── Tournaments, open matches, loyalty (0328) ────────────────────────
    when 'assistant_tournaments_summary' then
      v_path := 'tournaments';
      v_result := app.assistant_tournaments_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date);
    when 'report_matches' then
      v_path := 'byDay';
      v_result := app.report_matches((a ->> 'p_from')::date, (a ->> 'p_to')::date, coalesce(a -> 'p_filters', '{}'::jsonb));
    when 'assistant_loyalty_summary' then
      v_path := 'tiers';
      v_result := app.assistant_loyalty_summary((a ->> 'p_from')::date, (a ->> 'p_to')::date);

    -- ── Stored daily figures (0330) ───────────────────────────────────────
    when 'assistant_history_figures' then
      v_path := 'rows';
      v_result := app.assistant_history_figures((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                                coalesce(a ->> 'p_group', 'day'), coalesce((a ->> 'p_extra')::boolean, false));
    when 'assistant_history_items' then
      v_path := 'rows';
      v_result := app.assistant_history_items((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                              coalesce((a ->> 'p_limit')::int, 10), coalesce(a ->> 'p_order', 'revenue'));
    when 'assistant_history_courts' then
      v_path := 'rows';
      v_result := app.assistant_history_courts((a ->> 'p_from')::date, (a ->> 'p_to')::date,
                                               coalesce(a ->> 'p_group', 'range'), coalesce((a ->> 'p_hours')::boolean, false));
    when 'assistant_history_staff' then
      v_path := 'rows';
      v_result := app.assistant_history_staff((a ->> 'p_from')::date, (a ->> 'p_to')::date);

    -- ── Files (0354) ──────────────────────────────────────────────────────
    when 'assistant_files_list' then
      v_path := 'files';
      v_result := app.assistant_files_list(a ->> 'p_query', coalesce((a ->> 'p_limit')::int, 50));
    when 'assistant_file_get' then
      v_result := app.assistant_file_get((a ->> 'p_file_id')::uuid);

    -- ── Settings, system, any table ───────────────────────────────────────
    when 'assistant_settings_read' then
      v_result := app.assistant_settings_read();
    when 'assistant_system_status' then
      v_result := app.assistant_system_status();
    when 'assistant_table_read' then
      v_path := 'rows';
      v_result := app.assistant_table_read(
                    a ->> 'p_table',
                    case when a ? 'p_columns' and jsonb_typeof(a -> 'p_columns') = 'array'
                         then array(select jsonb_array_elements_text(a -> 'p_columns')) end,
                    a -> 'p_filters', a ->> 'p_order',
                    (a ->> 'p_limit')::int, (a ->> 'p_offset')::int, false);

    -- ── Meter (0111) ──────────────────────────────────────────────────────
    when 'assistant_usage' then
      v_path := 'days';
      v_result := app.assistant_usage((a ->> 'p_from')::date, (a ->> 'p_to')::date);

    else
      raise exception 'ASSISTANT_UNKNOWN_TOOL' using errcode = 'P0001', detail = coalesce(p_tool, 'null');
  end case;

  -- row_count: the length of the array rows_path points at, when known.
  v_count := case
               when v_path = '$' and jsonb_typeof(v_result) = 'array' then jsonb_array_length(v_result)
               when v_path is not null and v_path <> '$' and jsonb_typeof(v_result -> v_path) = 'array'
                 then jsonb_array_length(v_result -> v_path)
             end;
  -- truncated: a paged list whose total exceeds what this page returned.
  v_truncated := case
                   when v_count is not null and jsonb_typeof(v_result) = 'object' and (v_result ->> 'total') ~ '^\d+$'
                     then (v_result ->> 'total')::bigint > coalesce((v_result ->> 'offset')::bigint, coalesce((a ->> 'p_offset')::bigint, 0)) + v_count
                   else false
                 end;

  return jsonb_build_object('tool', p_tool, 'data', v_result, 'row_count', v_count, 'truncated', v_truncated);
end $assistant_run_tool_0463$;

create or replace function app.assistant_count(p_tool text, p_args jsonb DEFAULT '{}'::jsonb) returns bigint
language plpgsql stable security definer set search_path = public as $assistant_count_0463$
declare
  a jsonb := coalesce(p_args, '{}'::jsonb);
  r jsonb;
  n bigint;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if not app.is_staff('owner') then   -- 0463: a manager, within a manager's rights
    if p_tool = any (array['assistant_wages_summary', 'wages_summary']) then
      raise exception 'ASSISTANT_OWNER_ONLY' using errcode = 'P0001', detail = p_tool,
        hint = 'only the owner reads this';
    end if;
    if app.area_blocked_rpc(p_tool) then
      raise exception 'AREA_BLOCKED' using errcode = 'P0001', detail = p_tool,
        hint = 'the owner blocked this page for this person (Staff > Access)';
    end if;
    perform set_config('app.assistant_read', 'on', true);
  end if;
  perform set_config('transaction_read_only', 'on', true);
  perform set_config('statement_timeout', '8000', true);

  -- p_tool is the CATALOG tool name (COUNTABLE_TOOL_NAMES), not the rpc name.
  case p_tool
    when 'bookings_list' then
      r := app.assistant_bookings_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_court_id')::uuid,
                                       a ->> 'p_status', (a ->> 'p_customer_id')::uuid, 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'tabs_list' then
      r := app.assistant_tabs_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, a ->> 'p_status', 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'payments_list' then
      r := app.assistant_payments_list((a ->> 'p_from')::date, (a ->> 'p_to')::date, a ->> 'p_method', 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'break_history' then
      r := app.assistant_break_history((a ->> 'p_from')::date, (a ->> 'p_to')::date, (a ->> 'p_staff_id')::uuid, 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'audit_page' then
      r := app.assistant_audit_page((a ->> 'p_from')::timestamptz, (a ->> 'p_to')::timestamptz, (a ->> 'p_actor_id')::uuid,
                                    a ->> 'p_action_prefix', a ->> 'p_text', 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'table_read' then
      r := app.assistant_table_read(a ->> 'p_table',
                                    case when a ? 'p_columns' and jsonb_typeof(a -> 'p_columns') = 'array'
                                         then array(select jsonb_array_elements_text(a -> 'p_columns')) end,
                                    a -> 'p_filters', null, 1, 0, true);
      n := (r ->> 'total')::bigint;
    when 'stock_view' then
      r := app.assistant_stock_view(a ->> 'p_view', 1, 0);
      n := (r ->> 'total')::bigint;
    -- The four list tools that wrap RPCs without a count flag: count what they return.
    when 'staff_requests_page' then
      r := app.staff_requests_page(a ->> 'p_status', 1, 0);
      n := (r ->> 'total')::bigint;
    when 'report_drill' then
      r := app.report_drill(a ->> 'p_figure', a ->> 'p_key', (a ->> 'p_from')::date, (a ->> 'p_to')::date);
      n := case when jsonb_typeof(r -> 'transactions') = 'array' then jsonb_array_length(r -> 'transactions') else 0 end;
    when 'list_staff' then
      select count(*) into n from app.list_staff();
    when 'customer_search' then
      select count(*) into n from app.customer_search(a ->> 'p_query', coalesce((a ->> 'p_limit')::int, 50));
    else
      raise exception 'ASSISTANT_NOT_COUNTABLE' using errcode = 'P0001', detail = coalesce(p_tool, 'null');
  end case;

  return coalesce(n, 0);
end $assistant_count_0463$;

-- ---------------------------------------------------------------------------
-- 4. The readers behind it
-- ---------------------------------------------------------------------------
create or replace function app.assistant_attendance_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_attendance_summary_0463$
declare
  v_rv  uuid[];
  v_out jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  v_rv := app.report_venues();

  with
  rec as materialized (
    select a.*
      from staff_attendance a
     where a.venue_id = any(v_rv) and a.work_date between p_from and p_to),
  per as (
    select r.staff_id, s.display_name, s.role,
           count(*)                                  as days,
           coalesce(sum(r.late_minutes), 0)          as late,
           coalesce(sum(r.early_leave_minutes), 0)   as early,
           count(*) filter (where r.penalty_iqd > 0) as pen_days,
           coalesce(sum(r.penalty_iqd), 0)           as pen
      from rec r
      join staff s on s.id = r.staff_id
     group by r.staff_id, s.display_name, s.role),
  pres as (
    select t.staff_id, s.display_name,
           count(distinct d.business_date) as shift_days,
           min(t.opened_at) as first_open,
           max(t.closed_at) as last_close
      from till_shifts t
      join day_sessions d on d.id = t.day_session_id
      join staff s on s.id = t.staff_id
     where d.venue_id = any(v_rv) and d.business_date between p_from and p_to
     group by t.staff_id, s.display_name)
  select jsonb_build_object(
    'from', p_from,
    'to',   p_to,
    'coverage', 'Only lateness and early leaving a manager typed in exist (staff_attendance); there is no clock-in and no rota, so a day with no record is unknown, not on time. presence is cash staff only, from till shift open and close times. Breaks stopped being recorded on 2026-11-01.',
    'totals', jsonb_build_object(
      'days_recorded',       (select count(*) from rec),
      'people',              (select count(distinct staff_id) from rec),
      'late_minutes',        (select coalesce(sum(late_minutes), 0) from rec),
      'early_leave_minutes', (select coalesce(sum(early_leave_minutes), 0) from rec),
      'penalty_days',        (select count(*) from rec where penalty_iqd > 0),
      'penalties_iqd',       (select coalesce(sum(penalty_iqd), 0) from rec)),
    'people_total', (select count(*) from per),
    -- name order, never by a figure (docs/PRODUCT.md: nothing grades staff)
    'people', (select coalesce(jsonb_agg(jsonb_build_object(
                 'staff_id', p.staff_id, 'staff_name', p.display_name, 'role', p.role, 'days', p.days,
                 'late_minutes', p.late, 'early_leave_minutes', p.early,
                 'penalty_days', p.pen_days, 'penalties_iqd', p.pen)
                 order by p.display_name, p.staff_id), '[]'::jsonb)
                 from (select * from per order by display_name, staff_id limit 300) p),
    'presence_total', (select count(*) from pres),
    'presence', (select coalesce(jsonb_agg(jsonb_build_object(
                   'staff_id', x.staff_id, 'staff_name', x.display_name, 'shift_days', x.shift_days,
                   'first_open', x.first_open, 'last_close', x.last_close)
                   order by x.display_name, x.staff_id), '[]'::jsonb)
                   from (select * from pres order by display_name, staff_id limit 300) x))
    into v_out;

  return v_out;
end $assistant_attendance_summary_0463$;

create or replace function app.assistant_bookings_list(p_from date, p_to date, p_court_id uuid default null, p_status text default null, p_customer_id uuid default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_bookings_list_0463$
declare
  v_b      record;
  v_status reservation_status;
  v_page   record;
  v_total  bigint;
  v_rows   jsonb;
  v_rv     uuid[];
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_rv := app.report_venues();  -- 0406: the branches in scope, as the reports read them
  select * into strict v_b from app.analytics_bounds(p_from, p_to);
  if p_status is not null then
    begin
      v_status := p_status::reservation_status;
    exception when invalid_text_representation then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_status';
    end;
  end if;
  select * into v_page from app.assistant_page(p_limit, p_offset);

  select count(*) into v_total
    from reservations r
   where r.venue_id = any(v_rv)
     and r.kind = 'booking'
     and r.start_at >= v_b.ts_from and r.start_at < v_b.ts_to
     and (p_court_id is null or r.court_id = p_court_id)
     and (v_status is null or r.status = v_status)
     and (p_customer_id is null or r.guest_id = p_customer_id);

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                  x.id,
           'court_id',            x.court_id,
           'court_name_en',       c.name_en,
           'court_name_ar',       c.name_ar,
           'kind',                x.kind,
           'status',              x.status,
           'start_at',            x.start_at,
           'end_at',              x.end_at,
           'guest_id',            x.guest_id,
           'guest_name',          coalesce(x.guest_name, pr.full_name),
           'guest_phone',         coalesce(x.guest_phone, pr.phone),
           'price_iqd',           x.price_iqd,
           'source',              x.source,
           'series_id',           x.series_id,
           'created_by_staff_id', x.created_by_staff_id,
           'created_at',          x.created_at,
           'cancelled_at',        x.cancelled_at,
           'cancellation_reason', x.cancellation_reason
         ) order by x.start_at, x.id), '[]'::jsonb)
    into v_rows
    from (
      select r.*
        from reservations r
       where r.venue_id = any(v_rv)
         and r.kind = 'booking'
         and r.start_at >= v_b.ts_from and r.start_at < v_b.ts_to
         and (p_court_id is null or r.court_id = p_court_id)
         and (v_status is null or r.status = v_status)
         and (p_customer_id is null or r.guest_id = p_customer_id)
       order by r.start_at, r.id
       limit v_page.o_limit offset v_page.o_offset) x
    left join courts   c  on c.id  = x.court_id
    left join profiles pr on pr.id = x.guest_id;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_bookings_list_0463$;

create or replace function app.assistant_break_history(p_from date, p_to date, p_staff_id uuid default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_break_history_0463$
declare
  v_b     record;
  v_page  record;
  v_total bigint;
  v_rows  jsonb;
  v_rv    uuid[];
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_rv := app.report_venues();  -- 0406: the branches in scope, as the reports read them
  select * into strict v_b from app.analytics_bounds(p_from, p_to);
  select * into v_page from app.assistant_page(p_limit, p_offset);

  select count(*) into v_total
    from staff_breaks b
   where b.venue_id = any(v_rv)
     and b.business_date between p_from and p_to
     and (p_staff_id is null or b.staff_id = p_staff_id);

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',              x.id,
           'staff_id',        x.staff_id,
           'staff_name',      s.display_name,
           'station_id',      x.station_id,
           'business_date',   x.business_date,
           'started_at',      x.started_at,
           'ended_at',        x.ended_at,
           'minutes',         round(extract(epoch from (coalesce(x.ended_at, now()) - x.started_at)) / 60)::int,
           'covered_by',      x.covered_by,
           'covered_by_name', c.display_name
         ) order by x.started_at, x.id), '[]'::jsonb)
    into v_rows
    from (
      select b.*
        from staff_breaks b
       where b.venue_id = any(v_rv)
         and b.business_date between p_from and p_to
         and (p_staff_id is null or b.staff_id = p_staff_id)
       order by b.started_at, b.id
       limit v_page.o_limit offset v_page.o_offset) x
    left join staff s on s.id = x.staff_id
    left join staff c on c.id = x.covered_by;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_break_history_0463$;

create or replace function app.assistant_cash_closes(p_from date, p_to date, p_detail text DEFAULT 'days'::text) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_cash_closes_0463$
declare
  v_rv     uuid[];
  v_detail text := coalesce(p_detail, 'days');
  v_out    jsonb;
begin
  if not app.assistant_reader() then   -- 0463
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
     where p.method = 'cash'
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
end $assistant_cash_closes_0463$;

create or replace function app.assistant_costs_summary(p_from date, p_to date, p_group text DEFAULT 'month'::text) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_costs_summary_0463$
declare
  v_rv       uuid[];
  v_group    text := coalesce(p_group, 'month');
  v_buckets  int;
  v_ph       jsonb;
  v_revenue  bigint;
  v_legacy   boolean;
  v_oldtill  bigint;   -- 0424: the old café till's net inside v_revenue (null: no old-till day)
  v_since    date;
  v_out      jsonb;
  v_note     text;
  -- 0343's categories, in the Safe page's order
  v_cats     text[] := array['shopping','supplier','rent','bills','repairs','marketing','other','wages','advance','coach_pay'];
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  if v_group not in ('day', 'week', 'month') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_group', hint = 'day, week or month';
  end if;
  select count(distinct case v_group when 'day' then d::date
                                     when 'week' then date_trunc('week', d)::date
                                     else date_trunc('month', d)::date end)
    into v_buckets
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d;
  if v_buckets > 31 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = format('%s buckets; at most 31 (use group week or month for a longer range)', v_buckets);
  end if;
  v_rv := app.report_venues();

  -- Revenue exactly as the management panel shows it for the same range and branches.
  v_ph := app.panel_headline(p_from, p_to, 'none');
  select (f ->> 'value')::bigint into v_revenue
    from jsonb_array_elements(v_ph -> 'figures') f
   where f ->> 'key' = 'revenue';
  v_legacy := jsonb_array_length(coalesce(v_ph #> '{history,period,included}', '[]'::jsonb)) > 0;
  -- 0424: the old café till's days (0412) are revenue with no costs, like the reports.
  v_oldtill := case when coalesce((v_ph #>> '{history,period,cafe,days}')::int, 0) > 0
                    then (v_ph #>> '{history,period,cafe,net}')::bigint end;
  select min(e.occurred_on) into v_since from main_cash_entries e where e.venue_id = any(v_rv);

  with
  pay as materialized (
    select e.*, v.name_en as branch,
           case v_group when 'day' then e.occurred_on
                        when 'week' then date_trunc('week', e.occurred_on)::date
                        else date_trunc('month', e.occurred_on)::date end as b
      from main_cash_entries e
      join venues v on v.id = e.venue_id
     where e.venue_id = any(v_rv)
       and e.kind = 'payment' and e.voided_at is null and e.paid_from in ('safe', 'bank')
       and e.occurred_on between p_from and p_to),
  buckets as (
    select distinct case v_group when 'day' then d::date
                                 when 'week' then date_trunc('week', d)::date
                                 else date_trunc('month', d)::date end as b
      from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d)
  select jsonb_build_object(
    'from',  p_from,
    'to',    p_to,
    'group', v_group,
    'basis', 'cash',
    'totals', jsonb_build_object(
      'total_iqd',      (select coalesce(sum(amount_iqd), 0) from pay),
      'from_safe_iqd',  (select coalesce(sum(amount_iqd), 0) from pay where paid_from = 'safe'),
      'from_bank_iqd',  (select coalesce(sum(amount_iqd), 0) from pay where paid_from = 'bank'),
      'count',          (select count(*) from pay),
      'revenue_iqd',    v_revenue,
      'old_till_revenue_iqd', coalesce(v_oldtill, 0),   -- 0424
      -- No cost recorded at all for these branches: revenue minus nothing is not a
      -- result, so none is given (the note says why).
      'cash_result_iqd', case when v_legacy or v_oldtill is not null or v_revenue is null or v_since is null then null   -- 0424: + v_oldtill
                              else v_revenue - (select coalesce(sum(amount_iqd), 0) from pay) end),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', c.cat, 'total_iqd', c.total, 'count', c.n)
                                              order by c.ord), '[]'::jsonb)
                      from (select u.cat, u.ord, sum(p.amount_iqd)::bigint as total, count(*)::int as n
                              from unnest(v_cats) with ordinality as u(cat, ord)
                              join pay p on p.category = u.cat
                             group by u.cat, u.ord) c),
    'by_branch', (select coalesce(jsonb_agg(jsonb_build_object('branch', x.branch, 'total_iqd', x.total)
                                            order by x.branch), '[]'::jsonb)
                    from (select branch, sum(amount_iqd)::bigint as total from pay group by branch) x),
    'by_bucket', (select coalesce(jsonb_agg(jsonb_build_object(
                           'period', bk.b,
                           'total_iqd', coalesce((select sum(p.amount_iqd) from pay p where p.b = bk.b), 0))
                           order by bk.b), '[]'::jsonb)
                    from buckets bk),
    'costs_recorded_from', v_since)
    into v_out;

  if v_legacy then
    v_note := 'revenue_iqd includes pre-system monthly reports, which carry revenue but no costs, so no cash result is given for this range';
  end if;
  if v_oldtill is not null then   -- 0424
    v_note := concat_ws('; ', v_note,
      'revenue_iqd includes the old café till''s days (2 June to 31 October 2026, old_till_revenue_iqd), which carry revenue but no costs, so no cash result is given for this range');
  end if;
  if v_since is null or v_since > p_from then
    v_note := concat_ws('; ', v_note,
      case when v_since is null then 'no cost is recorded in the safe for these branches yet, so no cash result is given'
           else format('costs are recorded in the safe from %s; earlier days in the range have revenue but no recorded costs', v_since) end);
  end if;
  if v_note is not null then
    v_out := v_out || jsonb_build_object('note', v_note);
  end if;

  return v_out;
end $assistant_costs_summary_0463$;

create or replace function app.assistant_detail_collect(p_family text, p_from date, p_to date, p_group text) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_detail_collect_0463$
declare
  v_rv      uuid[];
  v_scope   text;
  v_cfg     assistant_cache_config%rowtype;
  v_enabled boolean;
  v_edge    date;
  v_live    jsonb := '[]'::jsonb;
  isl       record;
  v_buckets int;
  v_out     jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  if p_group not in ('range', 'day', 'week', 'month') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_group', hint = 'range, day, week or month';
  end if;
  select count(distinct case p_group when 'range' then p_from when 'day' then d::date
                                     when 'week' then date_trunc('week', d)::date else date_trunc('month', d)::date end)
    into v_buckets
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d;
  if v_buckets > 31 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = format('%s buckets; at most 31 (use group week or month for a longer range)', v_buckets);
  end if;

  v_rv    := app.report_venues();
  v_scope := app.assistant_cache_scope(v_rv);
  select * into v_cfg from assistant_cache_config where id;
  v_enabled := coalesce(v_cfg.enabled, false);
  v_edge    := app.business_date(now()) - coalesce(v_cfg.freeze_days, 3);

  for isl in
    select x.b, min(x.d) as lo, max(x.d) as hi, count(*)::int as n
      from (select c.b, c.d, c.d - (row_number() over (partition by c.b order by c.d))::int as g
              from (select gr.d, gr.b, f.data
                      from (select d::date as d,
                                   case p_group when 'range' then p_from when 'day' then d::date
                                                when 'week' then date_trunc('week', d)::date
                                                else date_trunc('month', d)::date end as b
                              from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d) gr
                      left join assistant_day_detail f
                        on v_enabled and f.scope = v_scope and f.family = p_family and f.business_date = gr.d and gr.d <= v_edge) c
             where c.data is null) x
     group by x.b, x.g
  loop
    v_live := v_live || jsonb_build_array(jsonb_build_object('b', isl.b, 'n', isl.n, 'data', app.assistant_detail_compute(p_family, isl.lo, isl.hi)));
  end loop;

  with stored as (
    select gr.d, gr.b, f.data
      from (select d::date as d,
                   case p_group when 'range' then p_from when 'day' then d::date
                                when 'week' then date_trunc('week', d)::date
                                else date_trunc('month', d)::date end as b
              from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d) gr
      left join assistant_day_detail f
        on v_enabled and f.scope = v_scope and f.family = p_family and f.business_date = gr.d and gr.d <= v_edge),
  parts as (
    select s.b, 1 as n, s.data from stored s where s.data is not null
    union all
    select (e ->> 'b')::date, (e ->> 'n')::int, e -> 'data' from jsonb_array_elements(v_live) e),
  per as (
    select p.b, sum(p.n)::int as days, app.assistant_detail_merge(p_family, jsonb_agg(p.data)) as data
      from parts p group by p.b)
  select jsonb_build_object(
           'buckets', coalesce((select jsonb_agg(jsonb_build_object('b', per.b, 'days', per.days, 'data', per.data) order by per.b) from per), '[]'::jsonb),
           'total',   app.assistant_detail_merge(p_family, (select jsonb_agg(p.data) from parts p)),
           'cache',   jsonb_build_object('on', v_enabled,
                                         'days_from_cache', (select count(*) from stored s where s.data is not null),
                                         'days_read_live',  (select count(*) from stored s where s.data is null),
                                         'newest_cached_day', (select max(s.d) from stored s where s.data is not null)))
    into v_out;
  return v_out;
end $assistant_detail_collect_0463$;

create or replace function app.assistant_history_figures(p_from date, p_to date, p_group text DEFAULT 'day'::text, p_extra boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_history_figures_0463$
declare
  v_rv      uuid[];
  v_scope   text;
  v_cfg     assistant_cache_config%rowtype;
  v_enabled boolean;
  v_edge    date;
  v_group   text := coalesce(p_group, 'day');
  v_keys    text[] := array['revenue','padelRevenue','cafeRevenue','cafeNet','cash','card','bookings','orders','discounts','refunds','waste','noShows'];
  v_more    text[] := array['onlineDeposits','depositForfeits','ticketSales','ticketRefunds','ticketForfeits','matchWrittenOff','lessonRevenue','owedToCoaches'];
  v_live    jsonb := '[]'::jsonb;
  isl       record;
  v_buckets int;
  v_days    int;
  v_cached  int;
  v_newest  date;
  v_rows    jsonb;
  v_tot     jsonb;
  v_lg      jsonb;  -- 0420: the pre-system monthly reports, as panel_headline reads them
  v_inrows  int := 0;  -- 0420: how many of them the rows carry
  v_lc      jsonb;     -- 0424: the old café till's days in the range, as panel_headline reads them
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  if v_group not in ('day', 'week', 'month') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_group', hint = 'day, week or month';
  end if;
  if coalesce(p_extra, false) then
    v_keys := v_keys || v_more;
  end if;

  select count(distinct case v_group when 'day' then d::date
                                     when 'week' then date_trunc('week', d)::date
                                     else date_trunc('month', d)::date end)
    into v_buckets
    from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d;
  if v_buckets > 31 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = format('%s buckets; at most 31 (use group week or month for a longer range)', v_buckets);
  end if;

  v_rv    := app.report_venues();
  v_scope := app.assistant_cache_scope(v_rv);
  select * into v_cfg from assistant_cache_config where id;
  v_enabled := coalesce(v_cfg.enabled, false);
  v_edge    := app.business_date(now()) - coalesce(v_cfg.freeze_days, 3);

  -- The days not kept (cache off, empty, or inside the freeze lag), in runs
  -- per bucket: each run is one reports_figures call.
  for isl in
    select x.b, min(x.d) as lo, max(x.d) as hi, count(*)::int as n
      from (select c.b, c.d, c.d - (row_number() over (partition by c.b order by c.d))::int as g
              from (select gr.d, gr.b, f.facts
                      from (select d::date as d,
                                   case v_group when 'day' then d::date
                                                when 'week' then date_trunc('week', d)::date
                                                else date_trunc('month', d)::date end as b
                              from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d) gr
                      left join assistant_day_facts f
                        on v_enabled and f.scope = v_scope and f.business_date = gr.d and gr.d <= v_edge) c
             where c.facts is null) x
     group by x.b, x.g
  loop
    v_live := v_live || jsonb_build_array(jsonb_build_object('b', isl.b, 'n', isl.n, 'facts', app.reports_figures(isl.lo, isl.hi)));
  end loop;

  with cached as (
    select gr.d, gr.b, f.facts
      from (select d::date as d,
                   case v_group when 'day' then d::date
                                when 'week' then date_trunc('week', d)::date
                                else date_trunc('month', d)::date end as b
              from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d) gr
      left join assistant_day_facts f
        on v_enabled and f.scope = v_scope and f.business_date = gr.d and gr.d <= v_edge),
  parts as (
    select c.b, 1 as n, c.facts from cached c where c.facts is not null
    union all
    select (e ->> 'b')::date, (e ->> 'n')::int, e -> 'facts' from jsonb_array_elements(v_live) e),
  per_key as (
    select p.b, k.key, sum((p.facts ->> k.key)::bigint) as v
      from parts p cross join unnest(v_keys) as k(key)
     group by p.b, k.key),
  per_b as (select p.b, sum(p.n)::int as days from parts p group by p.b),
  rowsq as (
    select pb.b, pb.days, jsonb_object_agg(pk.key, pk.v) as vals
      from per_b pb join per_key pk on pk.b = pb.b
     group by pb.b, pb.days),
  tot as (select jsonb_object_agg(t.key, t.v) as vals from (select key, sum(v) as v from per_key group by key) t)
  select (select coalesce(jsonb_agg(jsonb_build_object('period', r.b, 'days', r.days) || r.vals
                 || jsonb_build_object('avgOrderValue', case when (r.vals ->> 'orders')::bigint > 0
                                                              then round((r.vals ->> 'cafeRevenue')::numeric / (r.vals ->> 'orders')::bigint)::bigint
                                                              else 0 end)
                 order by r.b), '[]'::jsonb) from rowsq r),
         (select t.vals || jsonb_build_object('avgOrderValue', case when (t.vals ->> 'orders')::bigint > 0
                                                                     then round((t.vals ->> 'cafeRevenue')::numeric / (t.vals ->> 'orders')::bigint)::bigint
                                                                     else 0 end) from tot t),
         (select count(*)::int from cached c where c.facts is not null),
         (select max(c.d) from cached c where c.facts is not null),
         (select count(*)::int from cached c)
    into v_rows, v_tot, v_cached, v_newest, v_days;

  -- 0420: the pre-system monthly reports whose whole period lies in the range
  -- count in the totals exactly as in panel_headline (0349). With group month a
  -- counted report inside one calendar month also counts in that month's row;
  -- day and week rows stay the system's own (nothing is split into days).
  v_lg  := app.legacy_report_totals(v_rv, p_from, p_to);
  v_tot := app.legacy_add_to_figures(v_tot, v_lg);
  if v_group = 'month' and jsonb_array_length(v_lg -> 'included') > 0 then
    select coalesce(jsonb_agg(app.legacy_add_to_figures(r.e, m.lg) order by r.ord), '[]'::jsonb),
           coalesce(sum(jsonb_array_length(m.lg -> 'included')), 0)::int
      into v_rows, v_inrows
      from jsonb_array_elements(v_rows) with ordinality as r(e, ord)
      cross join lateral (
        select app.legacy_report_totals(v_rv, greatest(p_from, (r.e ->> 'period')::date),
                                        least(p_to, ((r.e ->> 'period')::date + interval '1 month' - interval '1 day')::date)) as lg) m;
  end if;

  -- 0424: the old café till's days (0412) count in the totals exactly as in
  -- panel_headline (0412:547), day by day, so a range may cut a month. The
  -- till has days, so every row gains its own bucket's days too, the bucket
  -- clipped to the range; one helper call per bucket, and none at all when
  -- the range holds no old-till day.
  v_lc  := app.legacy_cafe_totals(v_rv, p_from, p_to);
  v_tot := app.legacy_cafe_add_to_figures(v_tot, v_lc);
  if coalesce((v_lc ->> 'days')::int, 0) > 0 then
    select coalesce(jsonb_agg(app.legacy_cafe_add_to_figures(r.e, app.legacy_cafe_totals(v_rv, k.lo, k.hi)) order by r.ord), '[]'::jsonb)
      into v_rows
      from jsonb_array_elements(v_rows) with ordinality as r(e, ord)
      cross join lateral (
        select greatest(p_from, (r.e ->> 'period')::date) as lo,
               least(p_to, case v_group when 'day'  then (r.e ->> 'period')::date
                                        when 'week' then (r.e ->> 'period')::date + 6
                                        else ((r.e ->> 'period')::date + interval '1 month' - interval '1 day')::date end) as hi) k;
  end if;

  return jsonb_build_object(
    'group', v_group,
    'from',  p_from,
    'to',    p_to,
    'cache', jsonb_build_object('on', v_enabled, 'days_from_cache', v_cached, 'days_read_live', v_days - v_cached, 'newest_cached_day', v_newest),
    'rows',  coalesce(v_rows, '[]'::jsonb),
    'totals', coalesce(v_tot, '{}'::jsonb),
    -- 0420: null when no report touches the range; inRows: the rows carry every counted report.
    -- 0424: also present when only old café till days are in the range; cafe is
    -- the legacy_cafe_totals object plus inRows (always true: every row carries
    -- its bucket's old-till days), null when the range holds none.
    'history', case when jsonb_array_length(v_lg -> 'included') + jsonb_array_length(v_lg -> 'partial') > 0
                         or coalesce((v_lc ->> 'days')::int, 0) > 0   -- 0424
                    then v_lg || jsonb_build_object('inRows', v_inrows = jsonb_array_length(v_lg -> 'included'))
                         || jsonb_build_object('cafe', case when coalesce((v_lc ->> 'days')::int, 0) > 0   -- 0424
                                                            then v_lc || jsonb_build_object('inRows', true) end) end);
end $assistant_history_figures_0463$;

create or replace function app.assistant_loyalty_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_loyalty_summary_0463$
declare
  v_settings record;
  v_points   jsonb;
  v_members  jsonb;
  v_tiers    jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_RANGE' using errcode = 'P0001';
  end if;

  select enabled, point_value_iqd, iqd_per_point into v_settings from loyalty_settings where id;

  select jsonb_build_object(
           'earned',      coalesce(sum(l.delta) filter (where l.kind = 'earn'), 0),
           'redeemed',    coalesce(-sum(l.delta) filter (where l.kind in ('redeem', 'reward', 'redeem_void')), 0),
           'clawedBack',  coalesce(-sum(l.delta) filter (where l.kind = 'clawback'), 0),
           'expired',     coalesce(-sum(l.delta) filter (where l.kind = 'expire'), 0),
           'adjusted',    coalesce(sum(l.delta) filter (where l.kind = 'adjust'), 0),
           'activeMembers', count(distinct l.profile_id) filter (where l.kind not in ('expire', 'merge_in')),
           'redeemingMembers', count(distinct l.profile_id) filter (where l.kind in ('redeem', 'reward')))
    into v_points
    from loyalty_ledger l
   where app.business_date(l.created_at) between p_from and p_to;

  select jsonb_build_object(
           'members',          count(*),
           'newMembers',       count(*) filter (where f.first_day between p_from and p_to),
           'balancePoints',    coalesce(sum(a.balance), 0),
           'balanceValueIqd',  coalesce(sum(a.balance), 0)::bigint * coalesce(v_settings.point_value_iqd, 0))
    into v_members
    from loyalty_accounts a
    left join lateral (select app.business_date(min(l.created_at)) as first_day
                         from loyalty_ledger l where l.profile_id = a.profile_id) f on true;

  select coalesce(jsonb_agg(jsonb_build_object(
           'tier',          t.name_en,
           'minPoints12m',  t.min_points_12m,
           'members',       (select count(*) from loyalty_accounts a where a.tier_id = t.id)) order by t.sort), '[]'::jsonb)
    into v_tiers
    from loyalty_tiers t;

  return jsonb_build_object(
    'period',        jsonb_build_object('from', p_from, 'to', p_to),
    'enabled',       coalesce(v_settings.enabled, false),
    'pointValueIqd', v_settings.point_value_iqd,
    'iqdPerPoint',   v_settings.iqd_per_point,
    'chainWide',     true,
    'members',       v_members,
    'points',        v_points,
    'tiers',         v_tiers);
end $assistant_loyalty_summary_0463$;

create or replace function app.assistant_payments_list(p_from date, p_to date, p_method text default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_payments_list_0463$
declare
  v_b      record;
  v_method payment_method;
  v_page   record;
  v_total  bigint;
  v_rows   jsonb;
  v_rv     uuid[];
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_rv := app.report_venues();  -- 0406: the branches in scope, as the reports read them
  select * into strict v_b from app.analytics_bounds(p_from, p_to);
  if p_method is not null then
    begin
      v_method := p_method::payment_method;
    exception when invalid_text_representation then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_method';
    end;
  end if;
  select * into v_page from app.assistant_page(p_limit, p_offset);

  select count(*) into v_total
    from payments p
    join day_sessions ds on ds.id = p.day_session_id
   where p.venue_id = any(v_rv)
     and ds.business_date between p_from and p_to
     and (v_method is null or p.method = v_method);

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',               x.id,
           'tab_id',           x.tab_id,
           'day_session_id',   x.day_session_id,
           'method',           x.method,
           'amount_iqd',       x.amount_iqd,
           'tendered_iqd',     x.tendered_iqd,
           'change_iqd',       x.change_iqd,
           'recorded_by',      x.recorded_by,
           'recorded_by_name', s.display_name,
           'created_at',       x.created_at,
           'refunded_iqd',     coalesce(rf.refunded_iqd, 0)
         ) order by x.created_at, x.id), '[]'::jsonb)
    into v_rows
    from (
      select p.*
        from payments p
        join day_sessions ds on ds.id = p.day_session_id
       where p.venue_id = any(v_rv)
         and ds.business_date between p_from and p_to
         and (v_method is null or p.method = v_method)
       order by p.created_at, p.id
       limit v_page.o_limit offset v_page.o_offset) x
    left join staff s on s.id = x.recorded_by
    left join lateral (
      select sum(r.amount_iqd) as refunded_iqd from refunds r where r.payment_id = x.id) rf on true;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_payments_list_0463$;

create or replace function app.assistant_tabs_list(p_from date, p_to date, p_status text default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_tabs_list_0463$
declare
  v_b      record;
  v_status tab_status;
  v_page   record;
  v_total  bigint;
  v_rows   jsonb;
  v_rv     uuid[];
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_rv := app.report_venues();  -- 0406: the branches in scope, as the reports read them
  select * into strict v_b from app.analytics_bounds(p_from, p_to);
  if p_status is not null then
    begin
      v_status := p_status::tab_status;
    exception when invalid_text_representation then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_status';
    end;
  end if;
  select * into v_page from app.assistant_page(p_limit, p_offset);

  select count(*) into v_total
    from tabs t
    join day_sessions ds on ds.id = t.day_session_id
   where t.venue_id = any(v_rv)
     and ds.business_date between p_from and p_to
     and (v_status is null or t.status = v_status);

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                 x.id,
           'day_session_id',     x.day_session_id,
           'business_date',      x.business_date,
           'status',             x.status,
           'table_id',           x.table_id,
           'table_label',        ct.table_number,
           'reservation_id',     x.reservation_id,
           'label',              x.label,
           'opened_by_staff_id', x.opened_by_staff_id,
           'opened_by_name',     s.display_name,
           'subtotal_iqd',       x.subtotal_iqd,
           'tax_iqd',            x.tax_iqd,
           'discount_iqd',       x.discount_iqd,
           'court_iqd',          x.court_iqd,
           'total_iqd',          x.total_iqd,
           'opened_at',          x.opened_at,
           'settled_at',         x.settled_at
         ) order by x.opened_at, x.id), '[]'::jsonb)
    into v_rows
    from (
      select t.*, ds.business_date
        from tabs t
        join day_sessions ds on ds.id = t.day_session_id
       where t.venue_id = any(v_rv)
         and ds.business_date between p_from and p_to
         and (v_status is null or t.status = v_status)
       order by t.opened_at, t.id
       limit v_page.o_limit offset v_page.o_offset) x
    left join cafe_tables ct on ct.id = x.table_id
    left join staff       s  on s.id  = x.opened_by_staff_id;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_tabs_list_0463$;

create or replace function app.assistant_tournaments_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_tournaments_summary_0463$
declare
  v_rv    uuid[];
  v_today date;
  v_rows  jsonb;
  v_tot   jsonb;
  v_last  jsonb;
  v_next  jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_RANGE' using errcode = 'P0001';
  end if;

  v_rv := app.report_venues();
  v_today := app.business_date(now());

  with t as (
    select t.*, v.name_en as branch,
           (select count(*) from tournament_entries e where e.tournament_id = t.id and e.status = 'registered') as registered,
           (select count(*) from tournament_entries e where e.tournament_id = t.id and e.status = 'waitlisted') as waitlisted,
           (select count(*) from tournament_entries e where e.tournament_id = t.id and e.status = 'no_show')    as no_shows,
           (select count(*) from tournament_entries e where e.tournament_id = t.id and e.status = 'withdrawn')  as withdrawn
      from tournaments t
      join venues v on v.id = t.venue_id
     where t.venue_id = any(v_rv)
       and app.business_date(t.starts_at) between p_from and p_to
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',           t.id,
           'name',         t.name_en,
           'branch',       t.branch,
           'status',       t.status,
           'format',       t.format,
           'category',     t.category,
           'class',        t.class,
           'classes',      to_jsonb(t.classes),
           'startDate',    app.business_date(t.starts_at),
           'endDate',      app.business_date(t.ends_at),
           'entryFeeIqd',  t.entry_fee_iqd,
           'maxEntries',   t.max_entries,
           'minEntries',   t.min_entries,
           'registered',   t.registered,
           'waitlisted',   t.waitlisted,
           'noShows',      t.no_shows,
           'withdrawn',    t.withdrawn) order by t.starts_at), '[]'::jsonb),
         jsonb_build_object(
           'tournaments', count(*),
           'finished',    count(*) filter (where t.status = 'finished'),
           'cancelled',   count(*) filter (where t.status = 'cancelled'),
           'registered',  coalesce(sum(t.registered), 0),
           'noShows',     coalesce(sum(t.no_shows), 0),
           'places',      coalesce(sum(t.max_entries) filter (where t.status <> 'cancelled'), 0))
    into v_rows, v_tot
    from t;

  -- Distinct entrants across the range, and how many had entered a tournament before it.
  v_tot := v_tot || (
    select jsonb_build_object(
             'distinctPlayers', count(distinct e.guest_id),
             'returningPlayers', count(distinct e.guest_id) filter (where exists (
                select 1 from tournament_entries p join tournaments pt on pt.id = p.tournament_id
                 where p.guest_id = e.guest_id and p.status in ('registered', 'no_show')
                   and pt.status <> 'cancelled' and app.business_date(pt.starts_at) < p_from)))
      from tournament_entries e
      join tournaments t on t.id = e.tournament_id
     where t.venue_id = any(v_rv)
       and t.status <> 'cancelled'
       and e.status in ('registered', 'no_show')
       and app.business_date(t.starts_at) between p_from and p_to);

  select jsonb_build_object('name', t.name_en, 'branch', v.name_en,
                            'finishedDate', app.business_date(t.finished_at),
                            'daysSince', v_today - app.business_date(t.finished_at))
    into v_last
    from tournaments t join venues v on v.id = t.venue_id
   where t.venue_id = any(v_rv) and t.status = 'finished' and t.finished_at is not null
   order by t.finished_at desc
   limit 1;

  select jsonb_build_object('name', t.name_en, 'branch', v.name_en, 'status', t.status,
                            'startDate', app.business_date(t.starts_at),
                            'daysUntil', app.business_date(t.starts_at) - v_today)
    into v_next
    from tournaments t join venues v on v.id = t.venue_id
   where t.venue_id = any(v_rv) and t.status in ('open', 'closed', 'running') and t.ends_at >= now()
   order by t.starts_at
   limit 1;

  return jsonb_build_object(
    'period',         jsonb_build_object('from', p_from, 'to', p_to),
    'totals',         v_tot,
    'lastFinished',   v_last,
    'nextScheduled',  v_next,
    'tournaments',    v_rows);
end $assistant_tournaments_summary_0463$;

create or replace function app.assistant_unpaid_played_bookings(p_from date, p_to date, p_limit integer DEFAULT 50) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_unpaid_played_bookings_0463$
declare
  v_b   record;
  v_rv  uuid[];
  v_n   int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_out jsonb;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 92 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 92 days';
  end if;
  v_rv := app.report_venues();  -- the branches in scope, as the reports and 0406's list tools read them
  select * into strict v_b from app.analytics_bounds(p_from, p_to);

  with
  -- Each branch's own business-day rule (app.venue_business_date: its clock and day start).
  vv as materialized (
    select v.id,
           coalesce(v.timezone, 'Asia/Baghdad') as tz,
           coalesce(app.cafe_setting_int('analytics_business_day_start_hour', v.id), 4) as start_hour
      from venues v
     where v.id = any(v_rv)),
  -- unpaid_played_bookings' predicate (0265), over a range instead of one day
  -- session. A sargable window a day wider on each side than the analysed
  -- branch's bounds, then the exact business date per row; court_fee_remaining
  -- runs once per played, priced row and never on the rest.
  played as materialized (
    select r.id, r.court_id, r.status, r.start_at, r.end_at, r.price_iqd, r.guest_id, r.guest_name,
           app.business_date(r.start_at, vv.tz, vv.start_hour) as d
      from reservations r
      join vv on vv.id = r.venue_id
     where r.kind = 'booking'
       and r.start_at >= v_b.ts_from - interval '1 day'
       and r.start_at <  v_b.ts_to + interval '1 day'
       and r.price_iqd > 0
       and (r.status in ('arrived','completed') or (r.status = 'confirmed' and r.end_at <= now()))),
  owed as materialized (
    select p.*, app.court_fee_remaining(p.id, null) as remaining
      from played p
     where p.d between p_from and p_to),
  due as (select * from owed where remaining > 0)
  select jsonb_build_object(
           'from',          p_from,
           'to',            p_to,
           'total',         (select count(*) from due),
           'remaining_iqd', (select coalesce(sum(remaining), 0) from due),
           'limit',         v_n,
           'rows', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id',            x.id,
                      'business_date', x.d,
                      'start_at',      x.start_at,
                      'end_at',        x.end_at,
                      'status',        x.status,
                      'court_name_en', c.name_en,
                      'court_name_ar', c.name_ar,
                      'guest_name',    coalesce(x.guest_name, pr.full_name),
                      'price_iqd',     x.price_iqd,
                      'remaining_iqd', x.remaining)
                    order by x.remaining desc, x.start_at, x.id)
               from (select * from due order by remaining desc, start_at, id limit v_n) x
               left join courts   c  on c.id  = x.court_id
               left join profiles pr on pr.id = x.guest_id), '[]'::jsonb))
    into v_out;

  return v_out;
end $assistant_unpaid_played_bookings_0463$;

create or replace function app.assistant_audit_page(p_from timestamp with time zone default null, p_to timestamp with time zone default null, p_actor_id uuid default null, p_action_prefix text default null, p_text text default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_audit_page_0463$
declare
  v_page  record;
  v_total bigint;
  v_rows  jsonb;
  v_q     tsquery;
  v_rv    uuid[];
  v_owner boolean := app.is_staff('owner');   -- 0463
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_rv := app.report_venues();  -- 0406: the branches in scope, as the reports read them
  if p_from is not null and p_to is not null and p_to < p_from then
    raise exception 'INVALID_RANGE' using errcode = 'P0001';
  end if;
  select * into v_page from app.assistant_page(p_limit, p_offset);
  if nullif(btrim(p_text), '') is not null then
    v_q := websearch_to_tsquery('simple', p_text);
  end if;

  select count(*) into v_total
    from audit_log l
   where l.venue_id = any(v_rv)
     and (v_owner or l.action not like 'staff.wage.%')   -- 0463: wages are the owner's
     and (p_from is null or l.at >= p_from)
     and (p_to   is null or l.at <  p_to)
     and (p_actor_id is null or l.actor_id = p_actor_id or l.authorizer_id = p_actor_id)
     and (p_action_prefix is null or l.action like p_action_prefix || '%')
     and (v_q is null or l.search_text @@ v_q);

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',             x.id,
           'at',             x.at,
           'actorId',        x.actor_id,
           'actorRole',      x.actor_role,
           'actorName',      coalesce(sa.display_name, pa.full_name),
           'authorizerId',   x.authorizer_id,
           'authorizerName', su.display_name,
           'action',         x.action,
           'entity',         x.entity,
           'entityId',       x.entity_id,
           'reasonCode',     x.reason_code,
           'deviceId',       x.device_id,
           'changed_keys',   coalesce((
              select array_agg(k order by k)
                from (
                  select jsonb_object_keys(case when jsonb_typeof(x.before) = 'object' then x.before else '{}'::jsonb end) k
                  union
                  select jsonb_object_keys(case when jsonb_typeof(x.after)  = 'object' then x.after  else '{}'::jsonb end)
                ) ks
               where (x.before -> k) is distinct from (x.after -> k)), '{}'::text[])
         ) order by x.at desc, x.id desc), '[]'::jsonb)
    into v_rows
    from (
      select l.*
        from audit_log l
       where l.venue_id = any(v_rv)
         and (v_owner or l.action not like 'staff.wage.%')   -- 0463
         and (p_from is null or l.at >= p_from)
         and (p_to   is null or l.at <  p_to)
         and (p_actor_id is null or l.actor_id = p_actor_id or l.authorizer_id = p_actor_id)
         and (p_action_prefix is null or l.action like p_action_prefix || '%')
         and (v_q is null or l.search_text @@ v_q)
       order by l.at desc, l.id desc
       limit v_page.o_limit offset v_page.o_offset) x
    left join staff    sa on sa.id = x.actor_id
    left join profiles pa on pa.id = x.actor_id
    left join staff    su on su.id = x.authorizer_id;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_audit_page_0463$;

create or replace function app.assistant_safe_summary(p_from date, p_to date, p_rows boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_safe_summary_0463$
declare
  v_rv  uuid[];
  v_out jsonb;
  v_owner boolean := app.is_staff('owner');   -- 0463: whose wage it was is the owner's, as on the safe page
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from + 1 > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001', hint = 'from..to must be at most 400 days';
  end if;
  v_rv := app.report_venues();

  with
  live as materialized (
    select e.*
      from main_cash_entries e
     where e.venue_id = any(v_rv) and e.voided_at is null),
  inr as (select * from live where occurred_on between p_from and p_to),
  br as (
    select v.id as venue_id, v.name_en as branch,
           (select coalesce(sum(l.delta_iqd), 0) from live l where l.venue_id = v.id)::bigint as balance_now,
           (select coalesce(sum(l.delta_iqd), 0) from live l where l.venue_id = v.id and l.occurred_on < p_from)::bigint as opening,
           (select coalesce(sum(l.delta_iqd), 0) from live l where l.venue_id = v.id and l.occurred_on <= p_to)::bigint as closing,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'hand_in' and i.box = 'cafe')::bigint as hin_cafe,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'hand_in' and i.box = 'desk')::bigint as hin_desk,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'hand_in' and i.box = 'shop')::bigint as hin_shop,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'owner_in')::bigint as owner_in,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'bank_in')::bigint as bank_in,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'payment' and i.paid_from = 'safe')::bigint as paid_safe,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'to_drawer')::bigint as to_drawer,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'owner_out')::bigint as owner_out,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'bank_out')::bigint as bank_out,
           (select coalesce(sum(i.delta_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'count')::bigint as count_adjust,
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'payment' and i.paid_from = 'bank')::bigint as paid_bank,
           (select jsonb_build_object('counted', c.amount_iqd, 'difference', c.delta_iqd, 'at', c.logged_at)
              from live c where c.venue_id = v.id and c.kind = 'count' and c.occurred_on <= p_to
             order by c.occurred_on desc, c.logged_at desc, c.id desc limit 1) as last_count
      from venues v
     where v.id = any(v_rv)
       and exists (select 1 from main_cash_entries e where e.venue_id = v.id))
  select jsonb_build_object(
    'from', p_from,
    'to',   p_to,
    'by_branch', (select coalesce(jsonb_agg(jsonb_build_object(
                    'branch',          b.branch,
                    'balance_now_iqd', b.balance_now,
                    'opening_iqd',     b.opening,
                    'closing_iqd',     b.closing,
                    'in',  jsonb_build_object('hand_in_by_box', jsonb_build_object('cafe', b.hin_cafe, 'desk', b.hin_desk, 'shop', b.hin_shop),
                                              'owner_in', b.owner_in, 'bank_in', b.bank_in),
                    'out', jsonb_build_object('paid_from_safe', b.paid_safe, 'to_drawer', b.to_drawer,
                                              'owner_out', b.owner_out, 'bank_out', b.bank_out),
                    'count_adjust_iqd',  b.count_adjust,
                    'paid_by_bank_iqd',  b.paid_bank,
                    'last_count',        b.last_count)
                    order by b.branch, b.venue_id), '[]'::jsonb) from br b),
    'totals', (select jsonb_build_object(
                 'balance_now_iqd',  coalesce(sum(b.balance_now), 0),
                 'opening_iqd',      coalesce(sum(b.opening), 0),
                 'closing_iqd',      coalesce(sum(b.closing), 0),
                 'in_iqd',           coalesce(sum(b.hin_cafe + b.hin_desk + b.hin_shop + b.owner_in + b.bank_in), 0),
                 'hand_in_iqd',      coalesce(sum(b.hin_cafe + b.hin_desk + b.hin_shop), 0),
                 'out_iqd',          coalesce(sum(b.paid_safe + b.to_drawer + b.owner_out + b.bank_out), 0),
                 'paid_from_safe_iqd', coalesce(sum(b.paid_safe), 0),
                 'count_adjust_iqd', coalesce(sum(b.count_adjust), 0),
                 'paid_by_bank_iqd', coalesce(sum(b.paid_bank), 0),
                 'rows_in_range',    (select count(*) from inr),
                 'voided_rows_in_range', (select count(*) from main_cash_entries e
                                           where e.venue_id = any(v_rv) and e.voided_at is not null
                                             and e.occurred_on between p_from and p_to))
                 from br b))
    || case when coalesce(p_rows, false) then jsonb_build_object(
         'rows_total', (select count(*) from inr),
         -- the latest 200 live rows, listed in date order
         'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                    'occurred_on',    r.occurred_on,
                    'branch',         v.name_en,
                    'kind',           r.kind,
                    'category',       r.category,
                    'box',            r.box,
                    'amount',         r.amount_iqd,
                    'delta',          r.delta_iqd,
                    'paid_from',      r.paid_from,
                    'payee',          case when r.source in ('wage', 'wage_advance') and not v_owner then null else r.payee end,
                    'note',           case when r.source in ('wage', 'wage_advance') and not v_owner then null else r.note end,
                    'logged_by_name', (select s.display_name from staff s where s.id = r.logged_by),
                    'source',         r.source)
                    order by r.occurred_on, r.logged_at, r.id), '[]'::jsonb)
                    from (select * from inr order by occurred_on desc, logged_at desc, id desc limit 200) r
                    join venues v on v.id = r.venue_id))
       else '{}'::jsonb end
    into v_out;

  return v_out;
end $assistant_safe_summary_0463$;

create or replace function app.assistant_files_list(p_query text default null, p_limit integer DEFAULT 50) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_files_list_0463$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_files jsonb;
  v_total int;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  with hits as (
    select f.*, v.name_en as branch
      from venue_files f
      join venues v on v.id = f.venue_id
     where f.status = 'ready'
       and f.venue_id = any((select app.visible_venue_ids())::uuid[])
       and (not f.owner_only or app.is_staff('owner'))   -- 0463
       and (v_query is null
            or f.name ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%'
            or f.note ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%')
  )
  select (select count(*) from hits),
         coalesce((select jsonb_agg(x.j order by x.ready_at desc)
                     from (select h.ready_at,
                                  jsonb_build_object(
                                    'id',         h.id,
                                    'name',       h.name,
                                    'note',       h.note,
                                    'type',       h.mime,
                                    'size_kb',    ceil(h.size_bytes / 1024.0)::bigint,
                                    'readable',   h.text_path is not null,
                                    'text_chars', h.text_chars,
                                    'owner_only', h.owner_only,
                                    'branch',     h.branch,
                                    'added_by',   (select s.display_name from staff s where s.id = h.uploaded_by),
                                    'added_at',   h.ready_at) as j
                             from hits h
                            order by h.ready_at desc
                            limit v_limit) x), '[]'::jsonb)
    into v_total, v_files;

  return jsonb_build_object('files', v_files, 'total', v_total);
end $assistant_files_list_0463$;

create or replace function app.assistant_file_get(p_file_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_file_get_0463$
declare
  r record;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select f.*, v.name_en as branch into r
    from venue_files f
    join venues v on v.id = f.venue_id
   where f.id = p_file_id
     and f.status = 'ready'
     and f.venue_id = any((select app.visible_venue_ids())::uuid[])
     and (not f.owner_only or app.is_staff('owner'));   -- 0463
  if not found then
    raise exception 'FILE_NOT_FOUND' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'id',         r.id,
    'name',       r.name,
    'note',       r.note,
    'type',       r.mime,
    'size_kb',    ceil(r.size_bytes / 1024.0)::bigint,
    'text_path',  r.text_path,
    'text_chars', r.text_chars,
    'owner_only', r.owner_only,
    'branch',     r.branch,
    'added_by',   (select s.display_name from staff s where s.id = r.uploaded_by),
    'added_at',   r.ready_at);
end $assistant_file_get_0463$;

create or replace function app.assistant_settings_read() returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_settings_read_0463$
declare
  v_mine uuid[] := case when app.is_staff('owner') then null else app.visible_venue_ids() end;   -- 0463: a manager's own branches
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'platform',   (select to_jsonb(ps) from platform_settings ps where ps.id),
    'venues',     (select coalesce(jsonb_agg(to_jsonb(vs) || jsonb_build_object(
                             'venue_name_en', v.name_en, 'venue_name_ar', v.name_ar,
                             'cafe', (select coalesce(jsonb_object_agg(cs.key, cs.value), '{}'::jsonb)
                                        from cafe_settings cs where cs.venue_id = v.id))
                           order by v.created_at), '[]'::jsonb)
                     from venue_settings vs join venues v on v.id = vs.venue_id
                    where (v_mine is null or vs.venue_id = any(v_mine))),
    'cafe',       (select coalesce(jsonb_object_agg(cs.key, cs.value), '{}'::jsonb)
                     from cafe_settings cs where cs.venue_id = app.current_venue_or_default()),
    'tax_groups', (select coalesce(jsonb_agg(to_jsonb(tg) order by tg.name_en), '[]'::jsonb) from tax_groups tg
                    where (v_mine is null or tg.venue_id = any(v_mine))));
end $assistant_settings_read_0463$;

create or replace function app.assistant_system_status() returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_system_status_0463$
declare
  v_mine uuid[] := case when app.is_staff('owner') then null else app.visible_venue_ids() end;   -- 0463: a manager's own branches
  v_cron    jsonb := '[]'::jsonb;
  v_index_q bigint := null;
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- 0110 creates the index queue; until then the depth is null, not an error.
  if to_regclass('public.assistant_index_queue') is not null then
    execute 'select count(*) from public.assistant_index_queue where claimed_at is null' into v_index_q;
  end if;

  -- pg_cron keeps its ledger in the cron schema, absent on some stacks.
  if to_regclass('cron.job_run_details') is not null then
    execute $cron$
      select coalesce(jsonb_agg(jsonb_build_object(
               'jobname', j.jobname, 'schedule', j.schedule,
               'last_run', d.start_time, 'status', d.status) order by j.jobname), '[]'::jsonb)
        from cron.job j
        left join lateral (
          select r.start_time, r.status from cron.job_run_details r
           where r.jobid = j.jobid order by r.start_time desc limit 1) d on true
    $cron$ into v_cron;
  end if;

  return jsonb_build_object(
    'venue_mode',  app.venue_mode(),
    'is_degraded', app.is_degraded(),
    'venues',      (select coalesce(jsonb_agg(jsonb_build_object(
                       'venue_id',    v.id,
                       'name_en',     v.name_en,
                       'venue_mode',  app.venue_mode(v.id),
                       'is_degraded', app.is_degraded(v.id)) order by v.created_at), '[]'::jsonb)
                      from venues v where v.is_active and (v_mine is null or v.id = any(v_mine))),
    'day_session', (select to_jsonb(ds) from day_sessions ds
                     where ds.status <> 'closed' and (v_mine is null or ds.venue_id = any(v_mine))
                     order by ds.opened_at desc limit 1),
    'day_sessions', (select coalesce(jsonb_agg(to_jsonb(ds) order by ds.opened_at desc), '[]'::jsonb)
                       from day_sessions ds where ds.status <> 'closed' and (v_mine is null or ds.venue_id = any(v_mine))),
    'heartbeats',  (select coalesce(jsonb_agg(jsonb_build_object(
                       'device_id',    h.device_id,
                       'venue_id',     h.venue_id,
                       'last_seen_at', h.last_seen_at,
                       'stale',        h.last_seen_at < now() - make_interval(secs => coalesce(vs.heartbeat_stale_seconds, 45)),
                       'is_till',      h.is_till,
                       'queue_depth',  h.queue_depth,
                       'app_version',  h.app_version,
                       'staff_id',     h.staff_id,
                       'staff_name',   s.display_name) order by h.device_id), '[]'::jsonb)
                      from device_heartbeats h
                      left join staff s on s.id = h.staff_id
                      left join venue_settings vs on vs.venue_id = h.venue_id
                     where (v_mine is null or h.venue_id = any(v_mine))),
    'outbox', jsonb_build_object(
       'push_pending',    (select count(*) from notification_outbox where sent_at is null),
       'telegram_queued', (select count(*) from telegram_outbox where status = 'queued'),
       'index_queued',    v_index_q),
    'cron', v_cron,
    'server_time', now());
end $assistant_system_status_0463$;

create or replace function app.assistant_courts_and_rates() returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_courts_and_rates_0463$
declare
  v_mine uuid[] := case when app.is_staff('owner') then null else app.visible_venue_ids() end;   -- 0463: a manager's own branches
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'courts', (select coalesce(jsonb_agg(to_jsonb(c) order by c.sort_order, c.name_en), '[]'::jsonb) from courts c
                where (v_mine is null or c.venue_id = any(v_mine))),
    'rate_rules', (
      select coalesce(jsonb_agg(
               to_jsonb(rr) || jsonb_build_object(
                 'court_name_en', c.name_en,
                 'prices', coalesce((
                   select jsonb_agg(jsonb_build_object('duration_min', p.duration_min, 'price_iqd', p.price_iqd)
                                    order by p.duration_min)
                     from rate_rule_prices p where p.rule_id = rr.id), '[]'::jsonb))
               order by rr.priority desc, rr.name), '[]'::jsonb)
        from rate_rules rr
        left join courts c on c.id = rr.court_id
       where (v_mine is null or rr.venue_id = any(v_mine))));
end $assistant_courts_and_rates_0463$;

create or replace function app.assistant_stock_view(p_view text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_stock_view_0463$
declare
  v_name  text;
  v_order text;
  v_page  record;
  v_total bigint;
  v_rows  jsonb;
  v_where text := '';   -- 0463: a manager reads their own branches' stock
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  case p_view
    when 'on_hand'       then v_name := 'v_ingredient_on_hand'; v_order := 'name_en';
    when 'variance'      then v_name := 'v_variance_report';    v_order := 'period_end desc, name_en';
    when 'item_margin'   then v_name := 'v_item_margin';        v_order := 'margin_percent asc nulls last, item_name_en';
    when 'expiring_soon' then v_name := 'v_expiring_soon';      v_order := 'expiry_date, name_en';
    when 'expired'       then v_name := 'v_expired';            v_order := 'expiry_date, name_en';
    else
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_view',
        hint = 'on_hand, variance, item_margin, expiring_soon, expired';
  end case;
  if not app.is_staff('owner') then
    v_where := ' where ' || format(app.assistant_manager_scope(v_name), app.visible_venue_ids());
  end if;
  select * into v_page from app.assistant_page(p_limit, p_offset);

  execute format('select count(*) from public.%I%s', v_name, v_where) into v_total;
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from (select * from public.%I%s order by %s limit %s offset %s) x',
    v_name, v_where, v_order, v_page.o_limit, v_page.o_offset) into v_rows;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'view', v_name,
                            'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_stock_view_0463$;

create or replace function app.assistant_table_read(p_table text, p_columns text[] default null, p_filters jsonb default null, p_order text default null, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_count_only boolean DEFAULT false) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_table_read_0463$
declare
  v_cols   text[];
  v_col    text;
  v_parts  text[] := '{}';
  v_where  text := '';
  v_order  text := '';
  v_ord    text[];
  v_key    text;
  v_val    jsonb;
  v_op     text;
  v_opv    jsonb;
  v_page   record;
  v_total  bigint;
  v_rows   jsonb;
  v_list   text;
  v_rv     uuid[];
  v_scope  text;   -- 0463
begin
  if not app.assistant_reader() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- The table: validated before it goes anywhere near format('%I').
  if p_table is null or not exists (
       select 1 from app.assistant_readable_columns rc where rc.table_name = p_table) then
    raise exception 'ASSISTANT_UNKNOWN_TABLE' using errcode = 'P0001',
      detail = coalesce(p_table, 'null'),
      hint   = 'a table or view listed in app.assistant_readable_columns';
  end if;

  -- 0463: a manager reads what the pages show them. The owner's tables are
  -- refused by name, never answered with "no rows"; a table with no venue_id
  -- of its own is held to the manager's branches through its parent.
  if not app.is_staff('owner') then
    v_scope := app.assistant_manager_scope(p_table);
    if v_scope is null then
      raise exception 'ASSISTANT_OWNER_ONLY' using errcode = 'P0001', detail = p_table,
        hint = 'only the owner reads this table';
    end if;
    if v_scope <> '' then
      v_parts := v_parts || ('(' || format(v_scope, app.report_venues()) || ')');
    end if;
  end if;

  -- The columns: the defaults, or every requested name checked one by one.
  if p_columns is null then
    select array_agg(rc.column_name order by rc.ordinal, rc.column_name) into v_cols
      from app.assistant_readable_columns rc
     where rc.table_name = p_table and rc.is_default;
  else
    foreach v_col in array p_columns loop
      if v_col is null or not exists (
           select 1 from app.assistant_readable_columns rc
            where rc.table_name = p_table and rc.column_name = v_col) then
        raise exception 'ASSISTANT_UNKNOWN_COLUMN' using errcode = 'P0001',
          detail = p_table || '.' || coalesce(v_col, 'null');
      end if;
    end loop;
    select array_agg(distinct c) into v_cols from unnest(p_columns) c;
  end if;
  if v_cols is null or cardinality(v_cols) = 0 then
    raise exception 'ASSISTANT_UNKNOWN_COLUMN' using errcode = 'P0001',
      detail = p_table || ': no default columns; name them in p_columns';
  end if;

  -- The filters: {"col": scalar} = eq; {"col": {"op": value}} with
  -- eq|neq|gt|gte|lt|lte|in|is_null; {"col": null} = is null; {"col": [..]} = in.
  if p_filters is not null then
    if jsonb_typeof(p_filters) <> 'object' then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_filters',
        hint = '{"column": value} or {"column": {"op": value}}';
    end if;
    for v_key, v_val in select * from jsonb_each(p_filters) loop
      if not exists (select 1 from app.assistant_readable_columns rc
                      where rc.table_name = p_table and rc.column_name = v_key) then
        raise exception 'ASSISTANT_UNKNOWN_COLUMN' using errcode = 'P0001',
          detail = p_table || '.' || v_key;
      end if;
      case jsonb_typeof(v_val)
        when 'null' then
          v_parts := v_parts || format('%I is null', v_key);
        when 'array' then
          v_parts := v_parts || app.assistant_in_list(v_key, v_val);
        when 'object' then
          for v_op, v_opv in select * from jsonb_each(v_val) loop
            case v_op
              when 'eq'  then v_parts := v_parts || format('%I = %L',  v_key, v_opv #>> '{}');
              when 'neq' then v_parts := v_parts || format('%I <> %L', v_key, v_opv #>> '{}');
              when 'gt'  then v_parts := v_parts || format('%I > %L',  v_key, v_opv #>> '{}');
              when 'gte' then v_parts := v_parts || format('%I >= %L', v_key, v_opv #>> '{}');
              when 'lt'  then v_parts := v_parts || format('%I < %L',  v_key, v_opv #>> '{}');
              when 'lte' then v_parts := v_parts || format('%I <= %L', v_key, v_opv #>> '{}');
              when 'in'  then
                if jsonb_typeof(v_opv) <> 'array' then
                  raise exception 'INVALID_ARGUMENT' using errcode = 'P0001',
                    detail = v_key || '.in', hint = 'an array of values';
                end if;
                v_parts := v_parts || app.assistant_in_list(v_key, v_opv);
              when 'is_null' then
                v_parts := v_parts || format(case when v_opv = 'false'::jsonb then '%I is not null' else '%I is null' end, v_key);
              else
                raise exception 'INVALID_ARGUMENT' using errcode = 'P0001',
                  detail = v_key || '.' || v_op,
                  hint   = 'eq, neq, gt, gte, lt, lte, in, is_null';
            end case;
          end loop;
        else
          v_parts := v_parts || format('%I = %L', v_key, v_val #>> '{}');
      end case;
    end loop;
  end if;
  if cardinality(v_parts) > 0 then   -- 0463: moved out of the filters' own block, for the manager's scope
    v_where := ' where ' || array_to_string(v_parts, ' and ');
  end if;

  -- 0406: a relation with a venue_id column is read for the branches in scope
  -- only, as the reports read them (app.report_venues()). NULL stays in: on
  -- promotions it means every branch (0212); elsewhere the column is NOT NULL.
  -- p_table is already validated against the allowlist; the identifier goes
  -- through %I and the branch list through %L.
  if exists (select 1 from pg_attribute a
              where a.attrelid = to_regclass(format('public.%I', p_table))
                and a.attname = 'venue_id' and a.attnum > 0 and not a.attisdropped) then
    v_rv := app.report_venues();
    v_parts := v_parts || format('(%I is null or %I = any(%L::uuid[]))', 'venue_id', 'venue_id', v_rv);
    v_where := ' where ' || array_to_string(v_parts, ' and ');
  end if;

  -- The order: "col" or "col desc".
  if nullif(btrim(p_order), '') is not null then
    v_ord := regexp_split_to_array(btrim(p_order), '\s+');
    if cardinality(v_ord) > 2
       or not exists (select 1 from app.assistant_readable_columns rc
                       where rc.table_name = p_table and rc.column_name = v_ord[1]) then
      raise exception 'ASSISTANT_UNKNOWN_COLUMN' using errcode = 'P0001',
        detail = p_table || '.' || v_ord[1];
    end if;
    if cardinality(v_ord) = 2 and lower(v_ord[2]) not in ('asc', 'desc') then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_order',
        hint = '"column" or "column desc"';
    end if;
    v_order := format(' order by %I %s', v_ord[1], coalesce(lower(v_ord[2]), 'asc'));
  end if;

  select * into v_page from app.assistant_page(p_limit, p_offset);

  execute format('select count(*) from public.%I%s', p_table, v_where) into v_total;

  if p_count_only then
    return jsonb_build_object('rows', '[]'::jsonb, 'total', v_total, 'columns', to_jsonb(v_cols));
  end if;

  select string_agg(format('%I', c), ', ') into v_list from unnest(v_cols) c;
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from (select %s from public.%I%s%s limit %s offset %s) x',
    v_list, p_table, v_where, v_order, v_page.o_limit, v_page.o_offset) into v_rows;

  return jsonb_build_object('rows', v_rows, 'total', v_total, 'columns', to_jsonb(v_cols),
                            'limit', v_page.o_limit, 'offset', v_page.o_offset);
end $assistant_table_read_0463$;

-- ---------------------------------------------------------------------------
-- 5. The search
-- ---------------------------------------------------------------------------
create or replace function app.assistant_search(p_query text, p_embedding extensions.vector DEFAULT NULL::extensions.vector, p_kinds text[] default null, p_limit integer DEFAULT 12) returns jsonb
language plpgsql stable security definer set search_path = public, 'extensions' as $assistant_search_0463$
declare
  v_q     tsquery;
  v_limit int := least(greatest(coalesce(p_limit, 12), 1), 50);
  v_out   jsonb;
  v_owner boolean := app.is_staff('owner');   -- 0463
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if nullif(btrim(p_query), '') is not null then
    v_q := app.assistant_tsquery(p_query);
  end if;
  if v_q is null and p_embedding is null then
    return '[]'::jsonb;
  end if;
  -- Not a SET clause (header): `postgres` may not store one for pgvector's
  -- placeholder GUC. Transaction-local, set only when the HNSW scan will run.
  if p_embedding is not null then
    perform set_config('hnsw.ef_search', '200', true);
  end if;

  with sem as (
    select c.id, row_number() over (order by c.embedding <=> p_embedding) as rnk
      from assistant_chunks c
     where p_embedding is not null and c.embedding is not null
       and (v_owner or app.assistant_chunk_visible(c.kind, c.ref))   -- 0463
       and (p_kinds is null or c.kind = any (p_kinds))
     order by c.embedding <=> p_embedding
     limit 50
  ), lex as (
    select c.id, row_number() over (order by ts_rank_cd(c.tsv, v_q, 1) desc, c.id) as rnk
      from assistant_chunks c
     where v_q is not null and c.tsv @@ v_q
       and (v_owner or app.assistant_chunk_visible(c.kind, c.ref))   -- 0463
       and (p_kinds is null or c.kind = any (p_kinds))
     order by ts_rank_cd(c.tsv, v_q, 1) desc, c.id
     limit 50
  ), fused as (
    select id, sum(1.0 / (60 + rnk)) as score
      from (select id, rnk from sem union all select id, rnk from lex) u
     group by id
     order by score desc, id
     limit v_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                c.id,
           'kind',              c.kind,
           'ref',               c.ref,
           'lang',              c.lang,
           'title',             c.title,
           'snippet',           left(c.body, 1200),
           'route',             c.route,
           'score',             round(f.score::numeric, 6),
           'source_updated_at', c.source_updated_at
         ) order by f.score desc, c.id), '[]'::jsonb)
    into v_out
    from fused f
    join assistant_chunks c on c.id = f.id;

  return v_out;
end $assistant_search_0463$;

-- ---------------------------------------------------------------------------
-- 6. The chats: a manager's own
-- ---------------------------------------------------------------------------
create or replace function app.assistant_archive_conversation(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $assistant_archive_conversation_0463$
declare
  v_row assistant_conversations%rowtype;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_id';
  end if;

  update assistant_conversations
     set archived_at = coalesce(archived_at, now()),
         updated_at  = now()
   where id = p_id
     and (app.is_staff('owner') or owner_id = auth.uid())   -- 0463: a manager's own chats only
  returning * into v_row;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0001';
  end if;

  return to_jsonb(v_row);
end $assistant_archive_conversation_0463$;

create or replace function app.assistant_set_scopes(p_id uuid, p_scopes text[], p_range jsonb default null) returns assistant_conversations
language plpgsql security definer set search_path = public as $assistant_set_scopes_0463$
declare
  -- The catalog's ASSISTANT_SCOPES (packages/core/src/assistant/tools.ts), in order.
  -- 0421: + engagement, files (tests/assistant-catalog.test.ts pins this list to the catalog).
  v_known text[] := array['cafe','courts','money','stock','staff','customers','audit',
                          'marketing','engagement','settings','system','howto','docs','tables','files'];
  v_bad   text;
  v_row   assistant_conversations%rowtype;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_id';
  end if;
  if p_scopes is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_scopes';
  end if;

  select s into v_bad from unnest(p_scopes) s where s is null or not (s = any (v_known)) limit 1;
  if v_bad is not null or exists (select 1 from unnest(p_scopes) s where s is null) then
    raise exception 'ASSISTANT_UNKNOWN_SCOPE' using errcode = 'P0001',
      detail = coalesce(v_bad, 'null'),
      hint   = 'one of ' || array_to_string(v_known, ', ');
  end if;

  if p_range is not null then
    if jsonb_typeof(p_range) <> 'object' then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_range',
        hint = '{"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}';
    end if;
    begin
      if (p_range ->> 'from') is not null and (p_range ->> 'to') is not null
         and (p_range ->> 'to')::date < (p_range ->> 'from')::date then
        raise exception 'INVALID_RANGE' using errcode = 'P0001';
      end if;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_range',
        hint = 'dates as YYYY-MM-DD';
    end;
  end if;

  update assistant_conversations
     set scopes     = (select coalesce(array_agg(distinct s order by s), '{}') from unnest(p_scopes) s),
         range      = p_range,
         updated_at = now()
   where id = p_id
     and (app.is_staff('owner') or owner_id = auth.uid())   -- 0463: a manager's own chats only
  returning * into v_row;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND' using errcode = 'P0001';
  end if;

  return v_row;
end $assistant_set_scopes_0463$;

create or replace function app.assistant_set_model(p_id uuid, p_model text) returns assistant_conversations
language plpgsql security definer set search_path = public as $assistant_set_model_0463$
declare
  v_row assistant_conversations;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_model is not null and not app.assistant_model_allowed(p_model) then
    raise exception 'ASSISTANT_MODEL_NOT_PRICED' using errcode = 'P0001',
      detail = p_model, hint = 'add the model''s four rates to platform_settings.llm_pricing first';
  end if;
  update assistant_conversations
     set model = p_model, updated_at = now()
   where id = p_id and owner_id = auth.uid() and archived_at is null
  returning * into v_row;
  if v_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001', detail = 'conversation';
  end if;
  return v_row;
end $assistant_set_model_0463$;

create or replace function app.assistant_models() returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_models_0463$
declare
  v_out jsonb;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select jsonb_build_object(
           'default_model', ps.llm_default_model,
           'models',        coalesce((select jsonb_agg(k order by k)
                                        from jsonb_object_keys(ps.llm_pricing) k
                                       where k in ('claude-opus-5-5', 'claude-sonnet-5-5')), '[]'::jsonb))
    into v_out
    from platform_settings ps
   where ps.id;
  return coalesce(v_out, jsonb_build_object('default_model', null, 'models', '[]'::jsonb));
end $assistant_models_0463$;

create or replace function app.assistant_rate_message(p_message_id uuid, p_rating integer, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $assistant_rate_message_0463$
declare
  v_uid  uuid := auth.uid();
  v_msg  record;
  v_note text;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select m.role, m.tokens, m.sources, c.owner_id
    into v_msg
    from assistant_messages m
    join assistant_conversations c on c.id = m.conversation_id
   where m.id = p_message_id;
  -- Another owner's message reads as missing: its id is not confirmed.
  if not found or v_msg.owner_id is distinct from v_uid then
    raise exception 'ASSISTANT_MESSAGE_NOT_FOUND' using errcode = 'P0001';
  end if;
  -- Only an answer the owner read: not their own question, not a failed turn
  -- (its words are our error sentence), not a job's answer (a job is judged
  -- on the job card).
  if v_msg.role <> 'assistant'
     or coalesce(v_msg.tokens ? 'error_code', false)
     or jsonb_path_exists(coalesce(v_msg.sources, '[]'::jsonb), '$[*].job_id') then
    raise exception 'ASSISTANT_NOT_RATEABLE' using errcode = 'P0001';
  end if;

  if p_rating is null or p_rating not in (-1, 0, 1) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_rating', hint = '-1, 0 or 1';
  end if;

  -- 0 clears the rating.
  if p_rating = 0 then
    delete from assistant_feedback where message_id = p_message_id;
    return jsonb_build_object('messageId', p_message_id, 'rating', 0, 'note', null);
  end if;

  -- The note is one line (0080) and is kept only beside a thumbs down.
  v_note := case when p_rating = -1 then nullif(app.safe_line(p_note), '') end;
  if char_length(v_note) > 280 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_note', hint = '280 characters at most';
  end if;

  insert into assistant_feedback (message_id, rated_by, rating, note)
  values (p_message_id, v_uid, p_rating, v_note)
  on conflict (message_id) do update
     set rating     = excluded.rating,
         note       = excluded.note,
         rated_by   = excluded.rated_by,
         updated_at = now();

  return jsonb_build_object('messageId', p_message_id, 'rating', p_rating, 'note', v_note);
end
$assistant_rate_message_0463$;

create or replace function app.assistant_usage(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_usage_0463$
declare
  v_today date;
  v_from  date;
  v_to    date;
  v_ps    platform_settings%rowtype;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select * into v_ps from platform_settings where id;
  v_today := (now() at time zone v_ps.timezone)::date;
  v_to    := coalesce(p_to, v_today);
  v_from  := coalesce(p_from, date_trunc('month', v_to)::date);
  if v_to < v_from or (v_to - v_from) > 400 then
    raise exception 'INVALID_RANGE' using errcode = 'P0001',
      hint = 'p_from <= p_to and at most 400 days apart';
  end if;

  return jsonb_build_object(
    'range', jsonb_build_object('from', v_from, 'to', v_to),
    'days', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'usage_date',         u.usage_date,
               'requests',           u.requests,
               'model_calls',        u.model_calls,
               'input_tokens',       u.prompt_tokens,
               'cache_write_tokens', u.cache_write_tokens,
               'cache_read_tokens',  u.cache_read_tokens,
               'output_tokens',      u.completion_tokens,
               'web_searches',       u.web_searches,
               'cost_micros',        u.cost_micros) order by u.usage_date), '[]'::jsonb)
        from llm_usage u where u.usage_date between v_from and v_to),
    'month', (
      select jsonb_build_object(
               'from',               date_trunc('month', v_today)::date,
               'to',                 v_today,
               'requests',           coalesce(sum(u.requests), 0),
               'model_calls',        coalesce(sum(u.model_calls), 0),
               'input_tokens',       coalesce(sum(u.prompt_tokens), 0),
               'cache_write_tokens', coalesce(sum(u.cache_write_tokens), 0),
               'cache_read_tokens',  coalesce(sum(u.cache_read_tokens), 0),
               'output_tokens',      coalesce(sum(u.completion_tokens), 0),
               'web_searches',       coalesce(sum(u.web_searches), 0),
               'cost_micros',        coalesce(sum(u.cost_micros), 0))
        from llm_usage u
       where u.usage_date >= date_trunc('month', v_today)::date and u.usage_date <= v_today),
    'cap', jsonb_build_object(
      'usage_date',        v_today,
      'requests_today',    coalesce((select requests from llm_usage where usage_date = v_today), 0),
      'daily_limit',       v_ps.llm_daily_request_limit,
      'monthly_cap_micros', v_ps.llm_monthly_cost_cap_micros,
      'month_cost_micros', coalesce((select sum(cost_micros) from llm_usage
                                      where usage_date >= date_trunc('month', v_today)::date
                                        and usage_date <= v_today), 0)),
    'pricing',                  v_ps.llm_pricing,
    'fallback_micros_per_mtok', v_ps.llm_cost_micros_per_mtok,
    'web_search_micros',        v_ps.llm_web_search_micros);
end $assistant_usage_0463$;

create or replace function app.assistant_job_cancel(p_id uuid) returns assistant_jobs
language plpgsql security definer set search_path = public as $assistant_job_cancel_0463$
declare
  v_job assistant_jobs%rowtype;
begin
  if not app.assistant_user() then   -- 0463
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_id';
  end if;

  select * into v_job from assistant_jobs j where j.id = p_id
     and (app.is_staff('owner') or exists (select 1 from assistant_conversations c
           where c.id = j.conversation_id and c.owner_id = auth.uid()))   -- 0463: a manager's own jobs only
     for update;
  if not found then
    raise exception 'JOB_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.assistant_job_allowed(v_job.status, 'cancelled') then
    raise exception 'INVALID_TRANSITION' using errcode = 'P0001',
      detail = v_job.status || ' -> cancelled';
  end if;

  update assistant_jobs j
     set status = 'cancelled', finished_at = now(), status_at = now()
   where j.id = p_id
  returning j.* into v_job;

  return v_job;
end $assistant_job_cancel_0463$;

create policy assistant_conversations_select_manager on assistant_conversations for select to authenticated
  using (owner_id = (select auth.uid()) and (select app.is_staff('manager')));
create policy assistant_messages_select_manager on assistant_messages for select to authenticated
  using ((select app.is_staff('manager'))
         and exists (select 1 from assistant_conversations c
                      where c.id = assistant_messages.conversation_id and c.owner_id = (select auth.uid())));
create policy assistant_jobs_select_manager on assistant_jobs for select to authenticated
  using ((select app.is_staff('manager'))
         and exists (select 1 from assistant_conversations c
                      where c.id = assistant_jobs.conversation_id and c.owner_id = (select auth.uid())));
create policy assistant_feedback_manager_read on assistant_feedback for select to authenticated
  using ((select app.is_staff('manager')) and rated_by = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- 7. The page the owner can block
-- ---------------------------------------------------------------------------
alter table app.access_area_rpcs drop constraint if exists access_area_rpcs_area_chk;
alter table app.access_area_rpcs
  add constraint access_area_rpcs_area_chk
    check (area in ('till', 'desk', 'customers', 'tournaments', 'shop', 'tasks',
                    'insights', 'content', 'incidents', 'ops', 'stock', 'admin', 'reports',
                    'protocols', 'suggestions', 'deductions', 'attendance', 'assistant')) not valid;
alter table app.access_area_rpcs validate constraint access_area_rpcs_area_chk;

alter table staff drop constraint if exists staff_blocked_areas_chk;
alter table staff add constraint staff_blocked_areas_chk
  check (blocked_areas <@ array['till', 'desk', 'customers', 'tournaments',
                                'shop', 'tasks', 'insights', 'content', 'incidents', 'ops', 'stock', 'admin',
                                'reports', 'protocols', 'suggestions', 'deductions',
                                'attendance', 'assistant']::text[]
         and cardinality(blocked_areas) <= 18) not valid;
alter table staff validate constraint staff_blocked_areas_chk;

create or replace function app.set_staff_access(p_staff_id uuid, p_extra_roles staff_role[], p_blocked_areas text[]) returns jsonb
language plpgsql security definer set search_path = public as $set_staff_access_0463$
declare
  v_before staff%rowtype;
  v_after  staff%rowtype;
  v_extra  staff_role[];
  v_block  text[];
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_staff_id = auth.uid() then
    raise exception 'CANNOT_EDIT_SELF' using errcode = 'P0001',
      hint = 'another owner must change your own access';
  end if;

  select * into v_before from staff where id = p_staff_id for update;
  if not found then
    raise exception 'STAFF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_before.role = 'owner' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001',
      hint = 'an owner opens everything';
  end if;

  -- Sorted and once each, without the main role: the row reads the same
  -- however the boxes were ticked, and an audit diff shows only real changes.
  select coalesce(array_agg(distinct r order by r), '{}'::staff_role[]) into v_extra
    from unnest(coalesce(p_extra_roles, '{}'::staff_role[])) r
   where r is not null and r <> v_before.role;
  select coalesce(array_agg(distinct a order by a), '{}'::text[]) into v_block
    from unnest(coalesce(p_blocked_areas, '{}'::text[])) a
   where a is not null;

  if not (v_extra <@ array['cashier', 'waiter', 'court_desk', 'shop_staff',
                           'barista', 'chef', 'driver', 'marketing']::staff_role[]) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'extra_roles';
  end if;
  if not (v_block <@ array['till', 'desk', 'customers', 'tournaments',
                           'shop', 'tasks', 'insights', 'content', 'incidents', 'ops', 'stock', 'admin',
                           'reports', 'protocols', 'suggestions', 'deductions',
                           'attendance', 'assistant']::text[]) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'blocked_areas';
  end if;

  update staff
     set extra_roles   = v_extra,
         blocked_areas = v_block
   where id = p_staff_id
   returning * into v_after;

  perform app.write_audit('staff.access_set', 'staff', p_staff_id::text,
                          jsonb_build_object('extra_roles', v_before.extra_roles,
                                             'blocked_areas', v_before.blocked_areas),
                          jsonb_build_object('extra_roles', v_after.extra_roles,
                                             'blocked_areas', v_after.blocked_areas),
                          null);

  return jsonb_build_object('id', v_after.id, 'role', v_after.role,
                            'extra_roles', v_after.extra_roles,
                            'blocked_areas', v_after.blocked_areas);
end $set_staff_access_0463$;

-- The page's own calls, and the assistant's readers under the page each one
-- belongs to: a manager kept out of Reports does not get them here instead.
insert into app.access_area_rpcs (area, rpc) values
  ('assistant', 'assistant_archive_conversation'), ('assistant', 'assistant_count'),
  ('assistant', 'assistant_job_cancel'), ('assistant', 'assistant_models'),
  ('assistant', 'assistant_rate_message'), ('assistant', 'assistant_run_tool'),
  ('assistant', 'assistant_search'), ('assistant', 'assistant_set_model'),
  ('assistant', 'assistant_set_scopes'), ('assistant', 'assistant_usage'),
  ('reports', 'panel_headline'),
  ('reports', 'assistant_payments_list'), ('till', 'assistant_payments_list'),
  ('reports', 'assistant_tabs_list'), ('till', 'assistant_tabs_list'),
  ('reports', 'assistant_costs_summary'), ('reports', 'assistant_history_figures'),
  ('reports', 'assistant_history_items'), ('reports', 'assistant_history_courts'),
  ('reports', 'assistant_history_staff'), ('reports', 'analytics_cafe_history'),
  ('reports', 'assistant_tournaments_summary'), ('tournaments', 'assistant_tournaments_summary'),
  ('reports', 'assistant_bookings_list'), ('desk', 'assistant_bookings_list'),
  ('reports', 'assistant_unpaid_played_bookings'), ('desk', 'assistant_unpaid_played_bookings'),
  ('stock', 'assistant_stock_view'),
  ('attendance', 'assistant_attendance_summary'),
  ('admin', 'assistant_audit_page'), ('admin', 'assistant_settings_read'),
  ('admin', 'assistant_cash_closes')
on conflict (rpc, area) do nothing;
