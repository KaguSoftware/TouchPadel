-- 0465 report_speed — the café reports stop slowing down with every bill sold.
--
-- Depends on: 0095 (cafe_net_lines), 0384 (the authenticator role setting).
-- Nothing a report answers changes: same rows, same dinars, only the time.
--
-- 1. app.cafe_net_lines WAS QUADRATIC. It is the allocation engine under
--    report_revenue, report_cafe, analytics_daily_sales, _hourly, _promo,
--    _courts_cafe and the shop figures. As LANGUAGE sql its p_tab_ids is an
--    unknown parameter, so the planner assumed 10 bills whatever it was
--    given, and joined the bills to their lines with nested loops: for a
--    year of 2,460 bills it threw away 9,073,710 row pairs (2.5 s of the
--    2.6 s analytics_daily_sales took). Ten times the bills is a hundred
--    times the work, against the API's 8 s limit.
--    Now LANGUAGE plpgsql with plan_cache_mode = force_custom_plan: the plan
--    is made for the real array, and the joins are hash joins. The query is
--    0095's, byte for byte. `#variable_conflict use_column` keeps its bare
--    column names (tab_id, order_item_id, …) the columns they were, since
--    plpgsql also sees the RETURNS TABLE names.
-- 2. JIT OFF FOR THE API. report_revenue's plan joins fourteen CTEs whose row
--    counts the planner cannot know; its cost estimate (4.9 million) is far
--    over jit_above_cost, so PostgreSQL compiled the plan with LLVM on every
--    call: 3.3 s of compiling for 0.04 s of work. That, not 0146's shop
--    CTEs, is the "31x regression" of PHASE-2-CHECKLIST.md (Milestone 0). Set
--    on the authenticator role, as 0384 set the pre-request hook, so a later
--    re-issue of a report cannot lose it; new API connections pick it up.
--
-- Measured on the bench seed (PostgreSQL 16, 12 months, 2,460 settled bills),
-- ms, before → after with JIT off:
--   cafe_net_lines, every bill   3,492 → 102
--   report_revenue               3,447 →  69
--   report_cafe                  2,229 → 150
--   analytics_hourly             2,364 → 112
--   analytics_daily_sales        1,595 → 161
--   analytics_promo              2,892 →  93
--   analytics_courts_cafe        5,099 → 403
-- A call for one bill costs about 2 ms more (it is planned each time).
-- Re-runnable: create or replace; alter role … set.
-- covered by packages/db/tests/report-speed.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- app.cafe_net_lines (0095) verbatim, as plpgsql with a custom plan.
-- ---------------------------------------------------------------------------
create or replace function app.cafe_net_lines(p_tab_ids uuid[])
returns table (
  tab_id            uuid,
  order_id          uuid,
  order_item_id     uuid,
  menu_item_id      uuid,
  variant_id        uuid,
  qty               int,
  gross_iqd         bigint,
  line_discount_iqd bigint,
  tab_discount_iqd  bigint,
  refund_qty        int,
  refund_iqd        bigint,
  net_iqd           bigint,
  cost_iqd          bigint,
  cost_total_iqd    bigint
) language plpgsql stable security definer
  set search_path = public
  set plan_cache_mode = force_custom_plan
as $fn_cafe_net_lines_0465$
#variable_conflict use_column
begin
  return query
  with
  lines as (
    select o.tab_id, o.id as order_id, oi.id as order_item_id, oi.menu_item_id, oi.variant_id, oi.qty,
           oi.line_total_iqd::bigint as gross, oi.cost_iqd
      from orders o
      join order_items oi on oi.order_id = o.id
     where o.tab_id = any (p_tab_ids)
       and o.status <> 'voided'
       and not oi.voided),
  ld as (
    select a.order_item_id, sum(a.amount_iqd)::bigint as amt
      from tab_adjustments a
     where a.tab_id = any (p_tab_ids)
       and a.order_item_id is not null
       and a.kind in ('discount_percent','discount_amount')
     group by a.order_item_id),
  l1 as (
    select l.*,
           least(coalesce(ld.amt, 0), l.gross)           as line_disc,
           l.gross - least(coalesce(ld.amt, 0), l.gross) as after_line
      from lines l
      left join ld on ld.order_item_id = l.order_item_id),
  sums as (
    select l1.tab_id, sum(l1.after_line)::bigint as after_sum from l1 group by l1.tab_id),
  wholetab as (
    select a.tab_id, sum(a.amount_iqd)::bigint as amt
      from tab_adjustments a
     where a.tab_id = any (p_tab_ids)
       and a.order_item_id is null
       and a.kind in ('discount_percent','discount_amount')
     group by a.tab_id),
  tabd as (
    select t.id as tab_id,
           coalesce(s.after_sum, 0) as after_sum,
           least(
             case when t.status = 'settled' and t.subtotal_iqd is not null
                  then greatest(coalesce(s.after_sum, 0) - (coalesce(t.subtotal_iqd, 0) - coalesce(t.discount_iqd, 0)), 0)
                  else coalesce(w.amt, 0) end,
             coalesce(s.after_sum, 0))::bigint as alloc
      from tabs t
      left join sums s     on s.tab_id = t.id
      left join wholetab w on w.tab_id = t.id
     where t.id = any (p_tab_ids)),
  l2 as (
    select l1.*, td.alloc,
           case when td.after_sum > 0 then floor(td.alloc::numeric * l1.after_line / td.after_sum) else 0 end::bigint as tab_floor,
           case when td.after_sum > 0 then (td.alloc::numeric * l1.after_line / td.after_sum) - floor(td.alloc::numeric * l1.after_line / td.after_sum) else 0 end as tab_frac
      from l1
      join tabd td on td.tab_id = l1.tab_id),
  l3 as (
    select l2.*,
           (l2.tab_floor
            + case when row_number() over (partition by l2.tab_id order by l2.tab_frac desc, l2.order_item_id)
                        <= l2.alloc - sum(l2.tab_floor) over (partition by l2.tab_id)
                   then 1 else 0 end)::bigint as tab_disc
      from l2),
  l4 as (
    select l3.*, (l3.after_line - l3.tab_disc)::bigint as pre from l3),
  rf as (
    select r.id as refund_id, p.tab_id, r.amount_iqd::bigint as amount,
           exists (select 1 from refund_items ri where ri.refund_id = r.id) as itemised
      from refunds r
      join payments p on p.id = r.payment_id
     where p.tab_id = any (p_tab_ids)),
  rw as (
    select rf.refund_id, rf.tab_id, rf.amount, l4.order_item_id,
           case when rf.itemised
                then least(ri.qty, l4.qty)::numeric * l4.pre / nullif(l4.qty, 0)
                else l4.pre::numeric end as w,
           case when rf.itemised then least(ri.qty, l4.qty) else 0 end as rqty
      from rf
      join l4 on l4.tab_id = rf.tab_id
      left join refund_items ri on ri.refund_id = rf.refund_id and ri.order_item_id = l4.order_item_id
     where (not rf.itemised) or ri.order_item_id is not null),
  rw2 as (
    select rw.*,
           coalesce(sum(rw.w) over (partition by rw.refund_id), 0) as wsum,
           count(*) over (partition by rw.refund_id)               as n
      from rw),
  rw3 as (
    -- A refund whose lines net to nothing (everything discounted away) splits evenly.
    select rw2.refund_id, rw2.order_item_id, rw2.amount, rw2.rqty,
           case when rw2.wsum > 0 then rw2.w / rw2.wsum else 1.0 / rw2.n end as share
      from rw2),
  rw4 as (
    select rw3.*,
           floor(rw3.amount * rw3.share)::bigint                     as rfloor,
           rw3.amount * rw3.share - floor(rw3.amount * rw3.share)    as rfrac
      from rw3),
  rw5 as (
    select rw4.order_item_id, rw4.rqty,
           rw4.rfloor
           + case when row_number() over (partition by rw4.refund_id order by rw4.rfrac desc, rw4.order_item_id)
                       <= rw4.amount - sum(rw4.rfloor) over (partition by rw4.refund_id)
                  then 1 else 0 end as ralloc
      from rw4),
  ragg as (
    select rw5.order_item_id, sum(rw5.ralloc)::bigint as refund_amt, sum(rw5.rqty)::int as refund_qty
      from rw5 group by rw5.order_item_id)
  select l4.tab_id, l4.order_id, l4.order_item_id, l4.menu_item_id, l4.variant_id, l4.qty,
         l4.gross,
         l4.line_disc::bigint,
         l4.tab_disc,
         least(coalesce(ra.refund_qty, 0), l4.qty)::int                  as refund_qty,
         least(coalesce(ra.refund_amt, 0), l4.pre)::bigint               as refund_iqd,
         (l4.pre - least(coalesce(ra.refund_amt, 0), l4.pre))::bigint    as net_iqd,
         l4.cost_iqd,
         case when l4.cost_iqd is not null
              then (l4.cost_iqd * (l4.qty - least(coalesce(ra.refund_qty, 0), l4.qty)))::bigint end as cost_total_iqd
    from l4
    left join ragg ra on ra.order_item_id = l4.order_item_id;
end $fn_cafe_net_lines_0465$;

revoke all on function app.cafe_net_lines(uuid[]) from public, anon, authenticated;
grant execute on function app.cafe_net_lines(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- No JIT on API connections.
-- ---------------------------------------------------------------------------
alter role authenticator set jit = off;
