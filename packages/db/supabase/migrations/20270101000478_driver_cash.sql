-- 0478_driver_cash — Kemal 2027-01-01: "The safe should have a field for the
-- money that driver holds from the safe ... It leaves the safe as the driver's
-- balance ... scanned receipts come off it, cash from deliveries adds to it, both
-- sides see what's left, and the rest is handed back or topped up."
--
-- WHAT CHANGES.
--   * New driver_cash_entries: one row per movement of one driver's cash at one
--     branch. The balance is the sum of its live deltas, as the safe's is (0343).
--     given / handed_back move cash between the safe and the driver (one safe
--     row each, kind driver_out / driver_in, source driver, same transaction);
--     delivery is cash taken at a customer's door (0479); receipt is a scanned
--     supplier receipt the driver paid; count is a manager's count.
--   * A receipt comes off the balance when the driver sends its total
--     (app.receipt_from_balance), before a manager has looked. Confirmed at
--     another total, the balance follows; set aside, it comes back.
--   * confirm_receipt (0472 no longer) takes p_paid_from driver. It writes the
--     cost row in main_cash_entries with delta 0, as a bank payment does: the
--     cash left the safe when it was given to the driver. A receipt already off a
--     balance is refused any other payment (RECEIPT_PAID_BY_DRIVER), so the same
--     paper is never paid twice.
--   * The balance may go below zero (the driver paid out of their own pocket);
--     the safe may not be asked for more than it has (SAFE_NOT_ENOUGH).
--   * Typed purchases (0166) never touch a balance.
--
-- Every write takes app.lock_main_cash for the branch, last.
-- covered by packages/db/tests/driver-cash.test.ts

set lock_timeout = '3s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 1. The ledger.
-- ---------------------------------------------------------------------------
create table if not exists driver_cash_entries (
  id                 uuid primary key default gen_random_uuid(),
  venue_id           uuid not null references venues(id),
  driver_id          uuid not null references staff(id),
  kind               text not null,
  amount_iqd         iqd not null,
  delta_iqd          iqd_signed not null,
  payment_id         uuid references payments(id),
  receipt_id         uuid references supplier_receipts(id),
  corrected_from_iqd iqd,
  note               text,
  occurred_on        date not null,
  logged_by          uuid not null references staff(id),
  logged_at          timestamptz not null default clock_timestamp(),
  voided_at          timestamptz,
  voided_by          uuid references staff(id),
  void_reason        text,
  constraint driver_cash_kind_chk check (kind in ('given','handed_back','delivery','receipt','count')),
  constraint driver_cash_amount_chk check (amount_iqd <= 1000000000 and (kind = 'count' or amount_iqd > 0)),
  constraint driver_cash_delta_chk check (case kind
    when 'given'       then delta_iqd = amount_iqd
    when 'delivery'    then delta_iqd = amount_iqd
    when 'handed_back' then delta_iqd = -amount_iqd
    when 'receipt'     then delta_iqd = -amount_iqd
    else true end),
  constraint driver_cash_source_chk check ((kind = 'delivery') = (payment_id is not null)
    and (kind = 'receipt') = (receipt_id is not null)),
  constraint driver_cash_void_chk check ((voided_at is null) = (voided_by is null)
    and (voided_at is null) = (void_reason is null)),
  constraint driver_cash_text_chk check (coalesce(length(note), 0) <= 300 and coalesce(length(void_reason), 0) <= 300)
);
create unique index if not exists driver_cash_one_per_receipt
  on driver_cash_entries (receipt_id) where receipt_id is not null and voided_at is null;
create unique index if not exists driver_cash_one_per_payment
  on driver_cash_entries (payment_id) where payment_id is not null and voided_at is null;
create index if not exists driver_cash_driver_logged on driver_cash_entries (venue_id, driver_id, logged_at);

comment on table driver_cash_entries is
  'driver_cash (0478). The club''s cash one driver holds at one branch: given from the safe, handed back, taken at a customer''s door (delivery), spent on a scanned supplier receipt, or counted. The balance is the sum of the live deltas and may be below zero (the club owes the driver). Written by the app.driver_cash_*, receipt and delivery RPCs; no client grant.';
comment on column driver_cash_entries.corrected_from_iqd is
  'receipt only: the total it replaced, when the driver or a manager corrected it. The row it replaced is voided.';

alter table driver_cash_entries enable row level security;
revoke all on driver_cash_entries from anon, authenticated;
grant all on driver_cash_entries to service_role;

drop trigger if exists zz_branch_guard on public.driver_cash_entries;
create trigger zz_branch_guard before insert or update or delete on public.driver_cash_entries
  for each row execute function app.trg_branch_guard('scoped', 'payments', 'payment_id', 'supplier_receipts', 'receipt_id');

-- ---------------------------------------------------------------------------
-- 2. The safe's side, and the receipt's.
-- ---------------------------------------------------------------------------
alter table main_cash_entries drop constraint if exists main_cash_kind_chk;
alter table main_cash_entries add constraint main_cash_kind_chk check (kind in
  ('payment','hand_in','to_drawer','owner_in','owner_out','bank_in','bank_out','count','driver_out','driver_in')) not valid;
alter table main_cash_entries validate constraint main_cash_kind_chk;

alter table main_cash_entries drop constraint if exists main_cash_delta_chk;
alter table main_cash_entries add constraint main_cash_delta_chk check (case kind
  when 'payment'    then delta_iqd = case paid_from when 'safe' then -amount_iqd else 0 end
  when 'hand_in'    then delta_iqd = amount_iqd
  when 'owner_in'   then delta_iqd = amount_iqd
  when 'bank_in'    then delta_iqd = amount_iqd
  when 'driver_in'  then delta_iqd = amount_iqd
  when 'to_drawer'  then delta_iqd = -amount_iqd
  when 'owner_out'  then delta_iqd = -amount_iqd
  when 'bank_out'   then delta_iqd = -amount_iqd
  when 'driver_out' then delta_iqd = -amount_iqd
  else true end) not valid;
alter table main_cash_entries validate constraint main_cash_delta_chk;

alter table main_cash_entries drop constraint if exists main_cash_paid_from_chk;
alter table main_cash_entries add constraint main_cash_paid_from_chk check (
  paid_from is null or paid_from in ('safe','bank') or (paid_from = 'driver' and source = 'receipt')) not valid;
alter table main_cash_entries validate constraint main_cash_paid_from_chk;

alter table main_cash_entries drop constraint if exists main_cash_source_chk;
alter table main_cash_entries add constraint main_cash_source_chk check (
  source in ('manual','day_close','wage','wage_advance','coach_pay','receipt','driver')
  and (source in ('manual','day_close')) = (source_id is null)
  and (source <> 'day_close' or (kind = 'hand_in' and day_session_id is not null))
  and (source not in ('wage','wage_advance','coach_pay','receipt') or kind = 'payment')
  and (source = 'driver') = (kind in ('driver_out','driver_in'))) not valid;
alter table main_cash_entries validate constraint main_cash_source_chk;

comment on column main_cash_entries.kind is 'payment | hand_in | to_drawer | owner_in | owner_out | bank_in | bank_out | count | driver_out (given to a driver) | driver_in (handed back by one), 0478.';
comment on column main_cash_entries.paid_from is 'payment only: safe, bank, or driver (0478: a receipt paid from a driver''s balance, delta 0).';
comment on column main_cash_entries.source_id is 'The wage_payments, wage_advances, coach_statements, supplier_receipts or driver_cash_entries row a linked row belongs to.';

alter table supplier_receipts drop constraint if exists supplier_receipts_paid_chk;
alter table supplier_receipts add constraint supplier_receipts_paid_chk check (
  (paid_from is null or (paid_from in ('safe','bank','later','already','driver') and status = 'confirmed'))
  and (paid_from is null or paid_from = 'already' or paid_iqd is not null)
  and ((paid_at is not null) = coalesce(paid_from in ('safe','bank','driver'), false))
  and (paid_at is null) = (paid_by is null)) not valid;
alter table supplier_receipts validate constraint supplier_receipts_paid_chk;
comment on column supplier_receipts.paid_from is
  'How the receipt was paid (0472): safe or bank (a main_cash_entries row, source receipt), driver (0478: off a driver''s balance, and a main_cash_entries row that takes nothing from the safe), later (still owed to the supplier: app.pay_receipt), already (paid or logged somewhere else: nothing is written). Null on an open receipt.';

-- ---------------------------------------------------------------------------
-- 3. Internals.
-- ---------------------------------------------------------------------------
create or replace function app.is_venue_driver(p_staff uuid, p_venue uuid) returns boolean
language sql stable security definer set search_path = public as $is_venue_driver_0478$
  select coalesce(p_staff = any(app.staff_ids_with_roles(p_venue, array['driver']::staff_role[])), false)
$is_venue_driver_0478$;
comment on function app.is_venue_driver(uuid, uuid) is
  'driver_cash (0478). Internal: p_staff is active, works at p_venue and is a driver there, as their job or a second one.';
revoke all on function app.is_venue_driver(uuid, uuid) from public, anon, authenticated;
grant execute on function app.is_venue_driver(uuid, uuid) to service_role;

create or replace function app.driver_cash_balance(p_venue uuid, p_driver uuid) returns bigint
language sql stable security definer set search_path = public as $driver_cash_balance_0478$
  select coalesce(sum(e.delta_iqd), 0)::bigint
    from driver_cash_entries e
   where e.venue_id = p_venue and e.driver_id = p_driver and e.voided_at is null
$driver_cash_balance_0478$;
comment on function app.driver_cash_balance(uuid, uuid) is
  'driver_cash (0478). Internal: what one driver holds at a branch, IQD; below zero when the club owes them.';
revoke all on function app.driver_cash_balance(uuid, uuid) from public, anon, authenticated;
grant execute on function app.driver_cash_balance(uuid, uuid) to service_role;

create or replace function app.driver_receipt_set(p_receipt uuid, p_venue uuid, p_driver uuid, p_amount bigint) returns void
language plpgsql security definer set search_path = public as $driver_receipt_set_0478$
declare
  v_old driver_cash_entries%rowtype;
begin
  perform app.lock_main_cash(p_venue);
  select * into v_old from driver_cash_entries where receipt_id = p_receipt and voided_at is null;
  if found and v_old.amount_iqd::bigint = p_amount then
    return;
  end if;
  if v_old.id is not null then
    update driver_cash_entries
       set voided_at = now(), voided_by = auth.uid(), void_reason = 'corrected'
     where id = v_old.id;
  end if;
  insert into driver_cash_entries (venue_id, driver_id, kind, amount_iqd, delta_iqd, receipt_id,
                                   corrected_from_iqd, occurred_on, logged_by)
  values (p_venue, p_driver, 'receipt', p_amount, -p_amount, p_receipt,
          v_old.amount_iqd, app.venue_business_date(p_venue), auth.uid());
end $driver_receipt_set_0478$;
comment on function app.driver_receipt_set(uuid, uuid, uuid, bigint) is
  'driver_cash (0478). Internal: takes a receipt''s total off a driver''s balance, replacing the total taken before when there is one.';
revoke all on function app.driver_receipt_set(uuid, uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function app.driver_receipt_set(uuid, uuid, uuid, bigint) to service_role;

create or replace function app.driver_receipt_void(p_receipt uuid, p_venue uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $driver_receipt_void_0478$
begin
  perform app.lock_main_cash(p_venue);
  update driver_cash_entries
     set voided_at = now(), voided_by = auth.uid(), void_reason = left(coalesce(p_reason, 'Set aside'), 300)
   where receipt_id = p_receipt and voided_at is null;
end $driver_receipt_void_0478$;
comment on function app.driver_receipt_void(uuid, uuid, text) is
  'driver_cash (0478). Internal: puts a receipt''s total back onto the driver''s balance when it is set aside. Nothing when it never came off one.';
revoke all on function app.driver_receipt_void(uuid, uuid, text) from public, anon, authenticated;
grant execute on function app.driver_receipt_void(uuid, uuid, text) to service_role;

create or replace function app.receipt_driver(p_receipt uuid) returns jsonb
language sql stable security definer set search_path = public as $receipt_driver_0478$
  select case
    when e.id is not null then jsonb_build_object('staff_id', e.driver_id, 'name', d.display_name,
                                                  'off_balance_iqd', e.amount_iqd)
    when app.is_venue_driver(r.uploaded_by, r.venue_id) then jsonb_build_object('staff_id', u.id,
                                                  'name', u.display_name, 'off_balance_iqd', null)
    end
    from supplier_receipts r
    join staff u on u.id = r.uploaded_by
    left join driver_cash_entries e on e.receipt_id = r.id and e.voided_at is null
    left join staff d on d.id = e.driver_id
   where r.id = p_receipt
$receipt_driver_0478$;
comment on function app.receipt_driver(uuid) is
  'driver_cash (0478). Internal: the driver a receipt came off, {staff_id, name, off_balance_iqd}; off_balance_iqd null when a driver filed it and never sent a total; null when no driver did.';
revoke all on function app.receipt_driver(uuid) from public, anon, authenticated;
grant execute on function app.receipt_driver(uuid) to service_role;

create or replace function app.driver_cash_rows(p_venue uuid, p_driver uuid) returns jsonb
language sql stable security definer set search_path = public as $driver_cash_rows_0478$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                 x.id,
           'kind',               x.kind,
           'amount_iqd',         x.amount_iqd,
           'delta_iqd',          x.delta_iqd,
           'balance_after_iqd',  x.balance_after,
           'corrected_from_iqd', x.corrected_from_iqd,
           'note',               x.note,
           'receipt_id',         x.receipt_id,
           'receipt_status',     r.status,
           'supplier_name',      coalesce(s.name, r.supplier_name_read),
           'logged_at',          x.logged_at,
           'logged_by_name',     b.display_name,
           'voided_at',          x.voided_at,
           'void_reason',        x.void_reason)
         order by x.logged_at desc, x.id desc), '[]'::jsonb)
    from (select e.*,
                 case when e.voided_at is null then
                   sum(e.delta_iqd) filter (where e.voided_at is null)
                     over (order by e.logged_at, e.id rows between unbounded preceding and current row)
                 end as balance_after
            from driver_cash_entries e
           where e.venue_id = p_venue and e.driver_id = p_driver
             -- the row a correction replaced is told by corrected_from_iqd
             and (e.voided_at is null or e.void_reason <> 'corrected')
           order by e.logged_at desc, e.id desc
           limit 200) x
    left join supplier_receipts r on r.id = x.receipt_id
    left join suppliers s on s.id = r.supplier_id
    left join staff b on b.id = x.logged_by
$driver_cash_rows_0478$;
comment on function app.driver_cash_rows(uuid, uuid) is
  'driver_cash (0478). Internal: one driver''s latest 200 entries at a branch, newest first, each with the balance after it (null on a voided one).';
revoke all on function app.driver_cash_rows(uuid, uuid) from public, anon, authenticated;
grant execute on function app.driver_cash_rows(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The manager's side: the Safe page.
-- ---------------------------------------------------------------------------
create or replace function app.driver_cash_overview(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $driver_cash_overview_0478$
declare
  v_venue uuid;
  v_rows  jsonb;
  v_total bigint;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if v_venue is null
     or not (v_venue = any(app.staff_venue_ids()) and app.is_staff_at(v_venue, 'manager', 'owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id',     x.id,
           'name',         x.display_name,
           'is_driver',    x.is_driver,
           'balance_iqd',  x.balance,
           'to_check_iqd', x.to_check)
         order by x.is_driver desc, x.display_name, x.id), '[]'::jsonb),
         coalesce(sum(x.balance), 0)::bigint
    into v_rows, v_total
    from (select s.id, s.display_name, app.is_venue_driver(s.id, v_venue) as is_driver,
                 app.driver_cash_balance(v_venue, s.id) as balance,
                 (select coalesce(sum(e.amount_iqd), 0)::bigint
                    from driver_cash_entries e
                    join supplier_receipts r on r.id = e.receipt_id
                   where e.venue_id = v_venue and e.driver_id = s.id and e.voided_at is null
                     and r.status <> 'confirmed') as to_check
            from staff s
           where s.id = any(app.staff_ids_with_roles(v_venue, array['driver']::staff_role[]))
              or s.id in (select e.driver_id from driver_cash_entries e where e.venue_id = v_venue)) x
   where x.is_driver or x.balance <> 0;

  return jsonb_build_object('drivers', v_rows, 'total_iqd', v_total);
end $driver_cash_overview_0478$;
comment on function app.driver_cash_overview(uuid) is
  'driver_cash (0478). A manager or the owner at the branch: {drivers: [{staff_id, name, is_driver, balance_iqd, to_check_iqd (receipts off the balance a manager has not confirmed)}], total_iqd}: every driver there, and anyone who no longer is one but still holds cash or is owed it. FORBIDDEN for anyone else.';
revoke all on function app.driver_cash_overview(uuid) from public, anon;
grant execute on function app.driver_cash_overview(uuid) to authenticated;

create or replace function app.driver_cash_history(p_driver_id uuid, p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $driver_cash_history_0478$
declare
  v_venue uuid;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if v_venue is null
     or not (v_venue = any(app.staff_venue_ids()) and app.is_staff_at(v_venue, 'manager', 'owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return jsonb_build_object('balance_iqd', app.driver_cash_balance(v_venue, p_driver_id),
                            'entries', app.driver_cash_rows(v_venue, p_driver_id));
end $driver_cash_history_0478$;
comment on function app.driver_cash_history(uuid, uuid) is
  'driver_cash (0478). A manager or the owner at the branch: one driver''s {balance_iqd, entries: [{id, kind (given, handed_back, delivery, receipt, count), amount_iqd, delta_iqd, balance_after_iqd, corrected_from_iqd, note, receipt_id, receipt_status, supplier_name, logged_at, logged_by_name, voided_at, void_reason}]}, newest first, at most 200. FORBIDDEN for anyone else.';
revoke all on function app.driver_cash_history(uuid, uuid) from public, anon;
grant execute on function app.driver_cash_history(uuid, uuid) to authenticated;

create or replace function app.driver_cash_move(
  p_driver_id       uuid,
  p_kind            text,
  p_amount_iqd      bigint,
  p_note            text default null,
  p_venue_id        uuid default null,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $driver_cash_move_0478$
declare
  v_venue   uuid;
  v_replay  jsonb;
  v_note    text := nullif(btrim(coalesce(app.safe_line(p_note), '')), '');
  v_balance bigint;
  v_id      uuid;
  v_delta   bigint;
  v_result  jsonb;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := app.main_cash_venue(p_venue_id);

  v_replay := app.claim_replay(p_idempotency_key, 'driver_cash_move');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_kind is null or p_kind not in ('given', 'handed_back') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'kind';
  end if;
  if p_amount_iqd is null or p_amount_iqd <= 0 or p_amount_iqd > 1000000000 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'amount';
  end if;
  if length(v_note) > 300 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'note';
  end if;

  perform app.lock_main_cash(v_venue);
  if p_kind = 'given' then
    if not app.is_venue_driver(p_driver_id, v_venue) then
      raise exception 'DRIVER_NOT_FOUND' using errcode = 'P0001';
    end if;
    v_balance := app.main_cash_balance(v_venue);
    if p_amount_iqd > v_balance then
      raise exception 'SAFE_NOT_ENOUGH' using errcode = 'P0001', hint = greatest(v_balance, 0)::text;
    end if;
    v_delta := p_amount_iqd;
  else
    -- Someone who is no longer a driver can still hand back what they hold.
    v_balance := app.driver_cash_balance(v_venue, p_driver_id);
    if p_amount_iqd > v_balance then
      raise exception 'DRIVER_NOT_ENOUGH' using errcode = 'P0001', hint = greatest(v_balance, 0)::text;
    end if;
    v_delta := -p_amount_iqd;
  end if;

  insert into driver_cash_entries (venue_id, driver_id, kind, amount_iqd, delta_iqd, note, occurred_on, logged_by)
  values (v_venue, p_driver_id, p_kind, p_amount_iqd, v_delta, v_note, app.venue_business_date(v_venue), auth.uid())
  returning id into v_id;
  insert into main_cash_entries (venue_id, kind, amount_iqd, delta_iqd, payee, note, source, source_id, occurred_on, logged_by)
  values (v_venue, case p_kind when 'given' then 'driver_out' else 'driver_in' end, p_amount_iqd, -v_delta,
          (select left(s.display_name, 80) from staff s where s.id = p_driver_id), v_note, 'driver', v_id,
          app.venue_business_date(v_venue), auth.uid());

  perform app.write_audit('driver_cash.move', 'driver_cash_entries', v_id::text, null,
                          jsonb_build_object('kind', p_kind, 'driver_id', p_driver_id));

  v_result := jsonb_build_object('id', v_id,
                                 'driver_balance_iqd', app.driver_cash_balance(v_venue, p_driver_id),
                                 'safe_balance_iqd', app.main_cash_balance(v_venue));
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $driver_cash_move_0478$;
comment on function app.driver_cash_move(uuid, text, bigint, text, uuid, text) is
  'driver_cash (0478). A manager or the owner at the branch gives a driver cash from the safe (p_kind given) or takes it back into it (handed_back): the driver''s entry and the safe''s row (driver_out, driver_in) in one transaction. Returns {id, driver_balance_iqd, safe_balance_iqd}. Idempotent by key. FORBIDDEN, DRIVER_NOT_FOUND, SAFE_NOT_ENOUGH and DRIVER_NOT_ENOUGH (hint what there is, IQD), INVALID_ARGUMENT (hint kind, amount), TEXT_TOO_LONG (hint note). Audit driver_cash.move.';
revoke all on function app.driver_cash_move(uuid, text, bigint, text, uuid, text) from public, anon;
grant execute on function app.driver_cash_move(uuid, text, bigint, text, uuid, text) to authenticated;

create or replace function app.driver_cash_count(
  p_driver_id       uuid,
  p_counted_iqd     bigint,
  p_expected_iqd    bigint,
  p_note            text default null,
  p_venue_id        uuid default null,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $driver_cash_count_0478$
declare
  v_venue   uuid;
  v_replay  jsonb;
  v_note    text := nullif(btrim(coalesce(app.safe_line(p_note), '')), '');
  v_balance bigint;
  v_id      uuid;
  v_result  jsonb;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := app.main_cash_venue(p_venue_id);

  v_replay := app.claim_replay(p_idempotency_key, 'driver_cash_count');
  if v_replay is not null then
    return v_replay;
  end if;

  if p_counted_iqd is null or p_counted_iqd < 0 or p_counted_iqd > 1000000000 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'counted';
  end if;
  if length(v_note) > 300 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'note';
  end if;
  if not app.is_venue_driver(p_driver_id, v_venue)
     and not exists (select 1 from driver_cash_entries e where e.venue_id = v_venue and e.driver_id = p_driver_id) then
    raise exception 'DRIVER_NOT_FOUND' using errcode = 'P0001';
  end if;

  perform app.lock_main_cash(v_venue);
  v_balance := app.driver_cash_balance(v_venue, p_driver_id);
  if p_expected_iqd is null or p_expected_iqd <> v_balance then
    raise exception 'DRIVER_CASH_CHANGED' using errcode = 'P0001';
  end if;
  if p_counted_iqd <> v_balance and v_note is null then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;

  insert into driver_cash_entries (venue_id, driver_id, kind, amount_iqd, delta_iqd, note, occurred_on, logged_by)
  values (v_venue, p_driver_id, 'count', p_counted_iqd, p_counted_iqd - v_balance, v_note,
          app.venue_business_date(v_venue), auth.uid())
  returning id into v_id;
  perform app.write_audit('driver_cash.count', 'driver_cash_entries', v_id::text, null,
                          jsonb_build_object('driver_id', p_driver_id, 'matches', p_counted_iqd = v_balance));

  v_result := jsonb_build_object('id', v_id, 'driver_balance_iqd', p_counted_iqd,
                                 'difference_iqd', p_counted_iqd - v_balance);
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $driver_cash_count_0478$;
comment on function app.driver_cash_count(uuid, bigint, bigint, text, uuid, text) is
  'driver_cash (0478). A manager or the owner at the branch counts the cash a driver holds: the balance becomes the count. p_expected_iqd is the balance they were shown (DRIVER_CASH_CHANGED when it moved); a count that differs needs a reason (REASON_REQUIRED). Returns {id, driver_balance_iqd, difference_iqd}. Idempotent by key. FORBIDDEN, DRIVER_NOT_FOUND, INVALID_ARGUMENT (hint counted), TEXT_TOO_LONG (hint note). Audit driver_cash.count {matches}.';
revoke all on function app.driver_cash_count(uuid, bigint, bigint, text, uuid, text) from public, anon;
grant execute on function app.driver_cash_count(uuid, bigint, bigint, text, uuid, text) to authenticated;

create or replace function app.driver_cash_void(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $driver_cash_void_0478$
declare
  v_row    driver_cash_entries%rowtype;
  v_reason text := nullif(btrim(coalesce(app.safe_line(p_reason), '')), '');
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_row from driver_cash_entries e where e.id = p_id;
  if not found or not (v_row.venue_id = any(app.staff_venue_ids())) then
    raise exception 'REF_NOT_FOUND' using errcode = 'P0001', hint = 'id';
  end if;
  perform app.main_cash_venue(v_row.venue_id);
  if v_row.kind in ('delivery', 'receipt') then
    raise exception 'MAIN_CASH_LINKED' using errcode = 'P0001', hint = v_row.kind;
  end if;
  if v_reason is null then
    raise exception 'REASON_REQUIRED' using errcode = 'P0001';
  end if;
  if length(v_reason) > 300 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'reason';
  end if;

  perform app.lock_main_cash(v_row.venue_id);
  update driver_cash_entries
     set voided_at = now(), voided_by = auth.uid(), void_reason = v_reason
   where id = p_id and voided_at is null;
  if not found then
    raise exception 'INVALID_TRANSITION' using errcode = 'P0001';
  end if;
  perform app.main_cash_void_source('driver', p_id, v_reason);
  perform app.write_audit('driver_cash.void', 'driver_cash_entries', p_id::text,
                          jsonb_build_object('status', 'live'), jsonb_build_object('status', 'voided'));
  return jsonb_build_object('id', p_id, 'status', 'voided',
                            'driver_balance_iqd', app.driver_cash_balance(v_row.venue_id, v_row.driver_id),
                            'safe_balance_iqd', app.main_cash_balance(v_row.venue_id));
end $driver_cash_void_0478$;
comment on function app.driver_cash_void(uuid, text) is
  'driver_cash (0478). A manager or the owner at the entry''s branch takes back cash given, handed back or counted in error, with a reason; the safe''s row goes with it. A delivery or a receipt is corrected where it belongs (MAIN_CASH_LINKED, hint the kind). Returns {id, status, driver_balance_iqd, safe_balance_iqd}. REF_NOT_FOUND (hint id), FORBIDDEN, REASON_REQUIRED, TEXT_TOO_LONG (hint reason), INVALID_TRANSITION (already voided). Audit driver_cash.void.';
revoke all on function app.driver_cash_void(uuid, text) from public, anon;
grant execute on function app.driver_cash_void(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The driver's side: the phone.
-- ---------------------------------------------------------------------------
create or replace function app.my_driver_cash(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $my_driver_cash_0478$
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
  return jsonb_build_object('balance_iqd', app.driver_cash_balance(v_venue, auth.uid()),
                            'entries', app.driver_cash_rows(v_venue, auth.uid()));
end $my_driver_cash_0478$;
comment on function app.my_driver_cash(uuid) is
  'driver_cash (0478). A driver at the branch: their own {balance_iqd, entries}, as app.driver_cash_history gives a manager. FORBIDDEN for anyone else.';
revoke all on function app.my_driver_cash(uuid) from public, anon;
grant execute on function app.my_driver_cash(uuid) to authenticated;

create or replace function app.receipt_from_balance(
  p_receipt_id      uuid,
  p_amount_iqd      bigint,
  p_idempotency_key text default null
) returns jsonb
language plpgsql security definer set search_path = public as $receipt_from_balance_0478$
declare
  v_replay jsonb;
  v_r      supplier_receipts%rowtype;
  v_result jsonb;
begin
  if not app.is_staff('driver') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_replay := app.claim_replay(p_idempotency_key, 'receipt_from_balance');
  if v_replay is not null then
    return v_replay;
  end if;
  select * into v_r from supplier_receipts where id = p_receipt_id for update;
  if not found or v_r.uploaded_by is distinct from auth.uid() then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_r.venue_id, 'driver') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_r.venue_id::text, true);
  if v_r.status in ('confirmed', 'rejected') then
    raise exception 'RECEIPT_ALREADY_DONE' using errcode = 'P0001';
  end if;
  if p_amount_iqd is null or p_amount_iqd not between 1 and 1000000000 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001', hint = 'paid';
  end if;
  perform app.driver_receipt_set(v_r.id, v_r.venue_id, auth.uid(), p_amount_iqd);
  perform app.write_audit('receipt.from_balance', 'supplier_receipts', v_r.id::text, null,
                          jsonb_build_object('driver_id', auth.uid()));
  v_result := jsonb_build_object('receipt_id', v_r.id,
                                 'balance_iqd', app.driver_cash_balance(v_r.venue_id, auth.uid()));
  if p_idempotency_key is not null then
    perform app.finish_replay(p_idempotency_key, v_result);
  end if;
  return v_result;
end $receipt_from_balance_0478$;
comment on function app.receipt_from_balance(uuid, bigint, text) is
  'driver_cash (0478). A driver takes the total of a receipt they filed off their own balance, before a manager checks it; sent again with another total, that one replaces it. Returns {receipt_id, balance_iqd}. Idempotent by key. RECEIPT_NOT_FOUND (also for someone else''s), RECEIPT_ALREADY_DONE, INVALID_AMOUNT (hint paid), FORBIDDEN. Audit receipt.from_balance.';
revoke all on function app.receipt_from_balance(uuid, bigint, text) from public, anon;
grant execute on function app.receipt_from_balance(uuid, bigint, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The functions that learn about a driver's balance.
-- ---------------------------------------------------------------------------
-- confirm_receipt: re-issued from 0472: paid_from driver (a driver's balance).
create or replace function app.confirm_receipt(p_id uuid, p_lines jsonb, p_supplier_id uuid DEFAULT NULL::uuid, p_supplier_name text DEFAULT NULL::text, p_location text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_paid_from text DEFAULT NULL::text, p_paid_iqd bigint DEFAULT NULL::bigint, p_not_stock uuid[] DEFAULT NULL::uuid[], p_accept_double boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $confirm_receipt_0478$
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
  v_driver   driver_cash_entries%rowtype;   -- 0478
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

  if p_paid_from is not null and p_paid_from not in ('safe','bank','later','already','driver') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'paid_from';
  end if;
  -- 0478: a receipt already off a driver's balance is paid: never again from
  -- the safe or the bank. The other way round, only a driver's own upload can
  -- be paid from a driver's balance.
  select * into v_driver from driver_cash_entries e where e.receipt_id = v_r.id and e.voided_at is null;
  if v_driver.id is not null and p_paid_from is distinct from 'driver' then
    raise exception 'RECEIPT_PAID_BY_DRIVER' using errcode = 'P0001';
  end if;
  if p_paid_from = 'driver' and v_driver.id is null and not app.is_venue_driver(v_r.uploaded_by, v_r.venue_id) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', hint = 'paid_from';
  end if;
  v_paid := coalesce(p_paid_iqd, v_driver.amount_iqd::bigint, v_r.total_iqd_read::bigint);
  if (p_paid_from in ('safe','bank','later','driver') and v_paid is null)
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

  if p_paid_from = 'driver' then   -- 0478: the driver's balance follows the total booked
    perform app.driver_receipt_set(v_r.id, v_r.venue_id, coalesce(v_driver.driver_id, v_r.uploaded_by), v_paid);
  end if;
  if p_paid_from in ('safe','bank','driver') then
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
end $confirm_receipt_0478$;

-- undo_receipt: re-issued from 0472: a driver's receipt set aside comes back onto their balance.
create or replace function app.undo_receipt(p_id uuid, p_reason text, p_then text DEFAULT 'check'::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $undo_receipt_0478$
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
  -- 0478: set aside, a driver's receipt comes back onto their balance; sent back
  -- to be checked, it stays off it, as when they sent it.
  if p_then = 'aside' then
    perform app.driver_receipt_void(v_r.id, v_r.venue_id, v_reason);
  end if;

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
end $undo_receipt_0478$;

-- reject_receipt: re-issued from 0237: a driver's receipt set aside comes back onto their balance.
create or replace function app.reject_receipt(p_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $reject_receipt_0478$
declare
  v_r      supplier_receipts%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not app.is_staff('manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select * into v_r from supplier_receipts where id = p_id for update;
  if not found or not (v_r.venue_id = any(app.staff_venue_ids())) then
    raise exception 'RECEIPT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not app.is_staff_at(v_r.venue_id, 'manager','owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  perform set_config('app.venue_id', v_r.venue_id::text, true);
  if v_r.status in ('confirmed','rejected') then
    raise exception 'RECEIPT_ALREADY_DONE' using errcode = 'P0001';
  end if;
  if length(v_reason) > 200 then
    raise exception 'TEXT_TOO_LONG' using errcode = 'P0001', hint = 'reason';
  end if;

  update supplier_receipts
     set status = 'rejected', rejected_by = auth.uid(), rejected_at = now(), rejected_reason = v_reason
   where id = p_id;
  perform app.driver_receipt_void(p_id, v_r.venue_id, coalesce(app.safe_line(v_reason), 'Set aside'));   -- 0478

  perform app.write_audit('receipt.reject', 'supplier_receipts', p_id::text,
                          jsonb_build_object('status', v_r.status),
                          jsonb_build_object('status', 'rejected', 'reason', v_reason));
end $reject_receipt_0478$;

-- receipt_detail: re-issued from 0472: management sees whose balance it came off.
create or replace function app.receipt_detail(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $receipt_detail_0478$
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
      'driver',           app.receipt_driver(v_r.id),   -- 0478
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
end $receipt_detail_0478$;

-- my_receipts: re-issued from 0239: what each receipt took off the caller's balance.
create or replace function app.my_receipts(p_venue_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $my_receipts_0478$
declare
  v_venue uuid;
  v_items jsonb;
begin
  if app.staff_role() is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not (v_venue = any(app.staff_venue_ids())) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id',                 x.id,
           'status',             x.status,
           'error_code',         x.error_code,
           'created_at',         x.created_at,
           'supplier_name_read', x.supplier_name_read,
           'total_iqd_read',     x.total_iqd_read,
           'confirmed_at',       x.confirmed_at,
           'rejected_reason',    x.rejected_reason,
           'off_balance_iqd',    x.off_balance_iqd)
         order by x.created_at desc, x.id), '[]'::jsonb)
    into v_items
    from (select r.id, r.status, r.error_code, r.created_at, r.supplier_name_read, r.total_iqd_read,
                 r.confirmed_at, r.rejected_reason,
                 (select e.amount_iqd from driver_cash_entries e
                   where e.receipt_id = r.id and e.voided_at is null) as off_balance_iqd   -- 0478
            from supplier_receipts r
           where r.venue_id = v_venue
             and r.uploaded_by = auth.uid()
             and r.created_at > now() - interval '30 days'
           order by r.created_at desc, r.id
           limit 30) x;

  return jsonb_build_object('receipts', v_items);
end $my_receipts_0478$;

-- main_cash_overview: re-issued from 0343: costs say what drivers paid.
create or replace function app.main_cash_overview(p_venue_id uuid DEFAULT NULL::uuid, p_month date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $main_cash_overview_0478$
declare
  v_venue   uuid;
  v_owner   boolean;
  v_today   date;
  v_current date;
  v_month   date;
  v_balance bigint;
  v_entries jsonb;
  v_costs   jsonb;
  v_total   bigint;
  v_today_f jsonb;
  v_count   jsonb;
  v_payees  jsonb;
  v_boxes   jsonb;
begin
  if not app.is_staff('manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if v_venue is null
     or not (v_venue = any(app.staff_venue_ids()) and app.is_staff_at(v_venue, 'manager', 'owner')) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_owner   := app.is_staff('owner');
  v_today   := app.venue_business_date(v_venue);
  v_current := date_trunc('month', v_today)::date;
  v_month   := coalesce(date_trunc('month', p_month)::date, v_current);
  v_balance := app.main_cash_balance(v_venue);

  -- The month's rows, newest first, each with the balance after it (live
  -- rows only, in the order they were logged).
  with running as (
    select e.*,
           case when e.voided_at is null then
             sum(e.delta_iqd) filter (where e.voided_at is null)
               over (order by e.logged_at, e.id rows between unbounded preceding and current row)
           end as balance_after
      from main_cash_entries e
     where e.venue_id = v_venue
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',              r.id,
           'kind',            r.kind,
           'amount_iqd',      r.amount_iqd,
           'delta_iqd',       r.delta_iqd,
           'paid_from',       r.paid_from,
           'category',        r.category,
           'payee',           case when not v_owner and r.source in ('wage','wage_advance') then null else r.payee end,
           'payee_hidden',    not v_owner and r.source in ('wage','wage_advance'),
           'note',            r.note,
           'box',             r.box,
           'source',          r.source,
           'occurred_on',     r.occurred_on,
           'logged_at',       r.logged_at,
           'logged_by_name',  (select s.display_name from staff s where s.id = r.logged_by),
           'voided_at',       r.voided_at,
           'voided_by_name',  (select s.display_name from staff s where s.id = r.voided_by),
           'void_reason',     r.void_reason,
           'balance_after_iqd', r.balance_after)
           order by r.logged_at desc, r.id desc), '[]'::jsonb)
    into v_entries
    from running r
   where r.occurred_on >= v_month and r.occurred_on < (v_month + interval '1 month')::date;

  -- Where the month's money went: live payments by category, safe and bank.
  select coalesce(jsonb_agg(jsonb_build_object('category', c.category, 'total_iqd', c.total,
                                               'count', c.n, 'from_bank_iqd', c.bank,
                                               'from_driver_iqd', c.driver)
                            order by c.total desc, c.category), '[]'::jsonb),
         coalesce(sum(c.total), 0)
    into v_costs, v_total
    from (select e.category, sum(e.amount_iqd)::bigint as total, count(*)::int as n,
                 coalesce(sum(e.amount_iqd) filter (where e.paid_from = 'bank'), 0)::bigint as bank,
                 coalesce(sum(e.amount_iqd) filter (where e.paid_from = 'driver'), 0)::bigint as driver
            from main_cash_entries e
           where e.venue_id = v_venue and e.kind = 'payment' and e.voided_at is null
             and e.occurred_on >= v_month and e.occurred_on < (v_month + interval '1 month')::date
           group by e.category) c;

  select jsonb_build_object(
           'in_iqd',  coalesce(sum(e.delta_iqd) filter (where e.delta_iqd > 0 and e.kind <> 'count'), 0),
           'out_iqd', coalesce(-sum(e.delta_iqd) filter (where e.delta_iqd < 0 and e.kind <> 'count'), 0))
    into v_today_f
    from main_cash_entries e
   where e.venue_id = v_venue and e.voided_at is null and e.occurred_on = v_today;

  select jsonb_build_object('counted_iqd', e.amount_iqd, 'difference_iqd', e.delta_iqd,
                            'at', e.logged_at,
                            'by_name', (select s.display_name from staff s where s.id = e.logged_by))
    into v_count
    from main_cash_entries e
   where e.venue_id = v_venue and e.kind = 'count' and e.voided_at is null
   order by e.logged_at desc
   limit 1;

  -- The names typed before, per category, newest first: the Pay form offers them.
  select coalesce(jsonb_agg(jsonb_build_object('category', p.category, 'payee', p.payee)
                            order by p.last_at desc), '[]'::jsonb)
    into v_payees
    from (select e.category, e.payee, max(e.logged_at) as last_at
            from main_cash_entries e
           where e.venue_id = v_venue and e.source = 'manual' and e.kind = 'payment'
             and e.voided_at is null and e.payee is not null
             and e.logged_at > now() - interval '180 days'
           group by e.category, e.payee
           order by max(e.logged_at) desc
           limit 40) p;

  -- The boxes this branch has: the café till always, the desk and the shop
  -- when a station of that mode is registered.
  select to_jsonb(array_agg(b order by o))
    into v_boxes
    from (values ('cafe', 1), ('desk', 2), ('shop', 3)) as x(b, o)
   where b = 'cafe'
      or exists (select 1 from stations s where s.venue_id = v_venue and s.retired_at is null and s.mode = x.b);

  return jsonb_build_object(
    'month',          v_month,
    'current_month',  v_current,
    'today',          v_today,
    'balance_iqd',    v_balance,
    'today_figures',  v_today_f,
    'last_count',     v_count,
    'costs',          v_costs,
    'costs_total_iqd', v_total,
    'entries',        v_entries,
    'payees',         v_payees,
    'boxes',          v_boxes,
    'is_owner',       v_owner);
end $main_cash_overview_0478$;

-- assistant_costs_summary: re-issued from 0475: costs paid from a driver's balance count.
create or replace function app.assistant_costs_summary(p_from date, p_to date, p_group text DEFAULT 'month'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $assistant_costs_summary_0478$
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
  if not app.assistant_reader() then   -- 0475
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
       and e.kind = 'payment' and e.voided_at is null and e.paid_from in ('safe', 'bank', 'driver')   -- 0478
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
      'from_drivers_iqd', (select coalesce(sum(amount_iqd), 0) from pay where paid_from = 'driver'),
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
end $assistant_costs_summary_0478$;

-- assistant_safe_summary: re-issued from 0475: cash given to and taken back from drivers.
create or replace function app.assistant_safe_summary(p_from date, p_to date, p_rows boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $assistant_safe_summary_0478$
declare
  v_rv  uuid[];
  v_out jsonb;
  v_owner boolean := app.is_staff('owner');   -- 0475: whose wage it was is the owner's, as on the safe page
begin
  if not app.assistant_reader() then   -- 0475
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
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'driver_in')::bigint as driver_in,   -- 0478
           (select coalesce(sum(i.amount_iqd), 0) from inr i where i.venue_id = v.id and i.kind = 'driver_out')::bigint as driver_out,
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
                                              'owner_in', b.owner_in, 'bank_in', b.bank_in, 'from_drivers', b.driver_in),
                    'out', jsonb_build_object('paid_from_safe', b.paid_safe, 'to_drawer', b.to_drawer,
                                              'owner_out', b.owner_out, 'bank_out', b.bank_out, 'to_drivers', b.driver_out),
                    'count_adjust_iqd',  b.count_adjust,
                    'paid_by_bank_iqd',  b.paid_bank,
                    'last_count',        b.last_count)
                    order by b.branch, b.venue_id), '[]'::jsonb) from br b),
    'totals', (select jsonb_build_object(
                 'balance_now_iqd',  coalesce(sum(b.balance_now), 0),
                 'opening_iqd',      coalesce(sum(b.opening), 0),
                 'closing_iqd',      coalesce(sum(b.closing), 0),
                 'in_iqd',           coalesce(sum(b.hin_cafe + b.hin_desk + b.hin_shop + b.owner_in + b.bank_in + b.driver_in), 0),
                 'hand_in_iqd',      coalesce(sum(b.hin_cafe + b.hin_desk + b.hin_shop), 0),
                 'out_iqd',          coalesce(sum(b.paid_safe + b.to_drawer + b.owner_out + b.bank_out + b.driver_out), 0),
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
end $assistant_safe_summary_0478$;

