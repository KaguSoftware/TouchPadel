set lock_timeout = '3s';
set statement_timeout = '60s';

-- 0462 coach_directory — the club sees its coaches, their students, what
-- their profiles lack, and what it owes them.
--
-- Three reads (Kemal, 2026-12-31):
--   app.coach_directory       court desk, manager, owner: the branch's coaches,
--                             how many there are, how many students each has,
--                             and what each profile still lacks. No money, no
--                             phone (as desk_coach_schedule, 0356).
--   app.coach_students_list   the same roles: one coach's students.
--   app.report_coach_owed     manager and owner only: what the students paid,
--                             what the club keeps, and what the club still
--                             owes each coach.
-- The student definition is app.coach_student_rows (0461); the missing list is
-- app.coach_profile_missing (0460), so every screen says the same thing.
--
-- WHAT IS OWED. Students pay the club; the coach's share of a lesson is
-- share_bp of (collected - court share), as the monthly statements pay it
-- (0287; the formula is unchanged). Owed now is every approved statement not
-- paid yet, plus everything no approved or paid statement has settled:
-- app.coach_statement_plan for the current month, which holds this month so
-- far, the last month while its statement is a draft, and corrections of
-- earlier ones. A draft is inside the plan, so nothing is counted twice, and
-- earned is always paid + owed.
--
-- The rpc is report_* so the operator sends the report branch scope with it.
-- A coach's pay is money about a named person: never an assistant tool and
-- never sent to a language model (C-28, R42).

create or replace function app.coach_directory(p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $coach_directory_0462$
declare
  v_venue uuid;
  v_rows  jsonb;
begin
  -- R57: the role first, then the branch.
  if not app.is_staff('court_desk', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'court_desk', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'coach_id', c.id,
           'display_name_en', c.display_name_en,
           'display_name_ar', c.display_name_ar,
           -- Two coaches with no name yet are told apart by the email they
           -- were added with; a named coach's is never sent.
           'email', case when c.display_name_en = '' and c.display_name_ar = ''
                         then (select u.email from auth.users u where u.id = c.profile_id) end,
           'photo_path', c.photo_path,
           'bio_en', c.bio_en,
           'bio_ar', c.bio_ar,
           'levels', to_jsonb(c.levels),
           'status', c.status,
           'public_accepted', c.public_accepted_at is not null,
           'since', c.created_at,
           'lesson_types', coalesce((select jsonb_agg(jsonb_build_object(
                                              'lesson_type_id', t.id,
                                              'kind', t.kind,
                                              'name_en', t.name_en,
                                              'name_ar', t.name_ar,
                                              'duration_min', t.duration_min)
                                            order by t.sort_order, t.name_en, t.id)
                                       from coach_lesson_types ct
                                       join lesson_types t on t.id = ct.lesson_type_id and t.is_active
                                      where ct.coach_id = c.id and ct.venue_id = v_venue), '[]'::jsonb),
           'hours', coalesce((select jsonb_agg(jsonb_build_object(
                                       'weekday', h.weekday,
                                       'start_time', to_char(h.start_time, 'HH24:MI'),
                                       'end_time', case when h.end_time = time '24:00' then '24:00'
                                                        else to_char(h.end_time, 'HH24:MI') end)
                                     order by h.weekday, h.start_time)
                                from coach_hours h
                               where h.coach_id = c.id and h.venue_id = v_venue), '[]'::jsonb),
           'students', (select count(*) from app.coach_student_rows(c.id, v_venue, true)),
           'lessons_ahead', (select count(*) from lessons l
                              where l.coach_id = c.id and l.venue_id = v_venue
                                and l.status = 'scheduled' and l.start_at > now()),
           'missing', to_jsonb(app.coach_profile_missing(c.id, v_venue)))
           order by c.sort_order, c.display_name_en, c.id), '[]'::jsonb)
    into v_rows
    from coaches c
   where c.status in ('active', 'paused')
     and exists (select 1 from coach_branches b
                  where b.coach_id = c.id and b.venue_id = v_venue and b.active);

  return jsonb_build_object(
    'venue_id', v_venue,
    'server_now', now(),
    'coach_count', jsonb_array_length(v_rows),
    'incomplete_count', (select count(*) from jsonb_array_elements(v_rows) x
                          where jsonb_array_length(x->'missing') > 0),
    'coaches', v_rows);
end $coach_directory_0462$;

comment on function app.coach_directory(uuid) is
  '0462. Court desk, manager, owner (the role first, then the branch: p_venue_id, default the resolved one): FORBIDDEN. {venue_id, server_now, coach_count, incomplete_count, coaches: [{coach_id, display_name_* ('''' until filled in), email (only while both names are empty, else NULL), photo_path, bio_*, levels, status, public_accepted, since, lesson_types: [{lesson_type_id, kind, name_*, duration_min}], hours: [{weekday (0 = Sunday), start_time, end_time}], students (how many people, app.coach_student_rows at this branch plus the coach''s hand-added list), lessons_ahead, missing (app.coach_profile_missing at this branch: name | photo | bio | lessons | hours | phone | consent)}]} for the active and paused coaches active at the branch. No phone, no profile id, no money.';

revoke all on function app.coach_directory(uuid) from public, anon;
grant execute on function app.coach_directory(uuid) to authenticated;

create or replace function app.coach_students_list(p_coach_id uuid, p_venue_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $coach_students_list_0462$
declare
  v_venue uuid;
begin
  if not app.is_staff('court_desk', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  v_venue := coalesce(p_venue_id, app.current_venue());
  if not app.is_staff_at(v_venue, 'court_desk', 'manager', 'owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if not exists (select 1 from coach_branches b where b.coach_id = p_coach_id and b.venue_id = v_venue) then
    raise exception 'COACH_NOT_FOUND' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'coach_id', p_coach_id,
    'venue_id', v_venue,
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'key', md5(x.student_key),
               'name', coalesce(x.name, ''),
               'customer_id', x.profile_id,
               'added_by_hand', x.hand_id is not null,
               'lessons_done', x.lessons_done,
               'lessons_ahead', x.lessons_ahead,
               'last_at', x.last_at,
               'next_at', x.next_at)
               order by greatest(x.next_at, x.last_at, x.added_at) desc, x.student_key)
        from (select * from app.coach_student_rows(p_coach_id, v_venue, true) r
               order by greatest(r.next_at, r.last_at, r.added_at) desc, r.student_key
               limit 500) x), '[]'::jsonb));
end $coach_students_list_0462$;

comment on function app.coach_students_list(uuid, uuid) is
  '0462. Court desk, manager, owner (the role first, then the branch): the students of coach p_coach_id at the branch, one row per person (app.coach_student_rows, the club''s view), latest first, at most 500: {coach_id, venue_id, students: [{key, name, customer_id (the account, null when there is none), added_by_hand, lessons_done, lessons_ahead, last_at, next_at}]}. FORBIDDEN; COACH_NOT_FOUND (no row at the branch). No phone, no money.';

revoke all on function app.coach_students_list(uuid, uuid) from public, anon;
grant execute on function app.coach_students_list(uuid, uuid) to authenticated;

create or replace function app.report_coach_owed(p_coach_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $report_coach_owed_0462$
declare
  v_rv   uuid[] := app.report_venues();
  v_rows jsonb;
begin
  perform app.reports_guard(false);

  with pairs as (
    select b.coach_id, b.venue_id from coach_branches b
     where b.venue_id = any (v_rv) and (p_coach_id is null or b.coach_id = p_coach_id)
    union
    select s.coach_id, s.venue_id from coach_statements s
     where s.venue_id = any (v_rv) and (p_coach_id is null or s.coach_id = p_coach_id)
  ), fig as (
    select p.coach_id, p.venue_id,
           pl.collected as open_collected, pl.coach as open_coach,
           coalesce(bl.collected, 0) as booked_collected, coalesce(bl.coach, 0) as booked_coach,
           coalesce(st.paid, 0) as paid, coalesce(st.approved, 0) as approved, st.last_paid_at
      from pairs p
      join venues v on v.id = p.venue_id
      cross join lateral (
        select coalesce(sum((x->>'collected_iqd')::bigint), 0)::bigint as collected,
               coalesce(sum((x->>'coach_iqd')::bigint), 0)::bigint as coach
          from jsonb_array_elements(app.coach_statement_plan(
                 p.coach_id, p.venue_id,
                 (now() at time zone coalesce(v.timezone, 'Asia/Baghdad'))::date)) x) pl
      left join lateral (
        select sum(ln.collected_iqd)::bigint as collected, sum(ln.coach_iqd)::bigint as coach
          from coach_statements s
          join coach_statement_lines ln on ln.statement_id = s.id
         where s.coach_id = p.coach_id and s.venue_id = p.venue_id
           and s.status in ('approved', 'paid')) bl on true
      left join lateral (
        select sum(s.coach_iqd + s.adjustments_iqd) filter (where s.status = 'paid')::bigint as paid,
               sum(s.coach_iqd + s.adjustments_iqd) filter (where s.status = 'approved')::bigint as approved,
               max(s.paid_at) as last_paid_at
          from coach_statements s
         where s.coach_id = p.coach_id and s.venue_id = p.venue_id
           and s.status in ('approved', 'paid')) st on true
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'coach_id', f.coach_id,
           'coach_name_en', c.display_name_en,
           'coach_name_ar', c.display_name_ar,
           'coach_status', c.status,
           'venue_id', f.venue_id,
           'venue_name_en', v.name_en,
           'venue_name_ar', v.name_ar,
           'collected_iqd', f.booked_collected + f.open_collected,
           'club_keeps_iqd', f.booked_collected + f.open_collected - f.booked_coach - f.open_coach,
           'coach_earned_iqd', f.booked_coach + f.open_coach,
           'paid_iqd', f.paid,
           'approved_unpaid_iqd', f.approved,
           'not_settled_iqd', f.open_coach,
           'owed_iqd', f.approved + f.open_coach,
           'last_paid_at', f.last_paid_at)
           order by f.approved + f.open_coach desc, c.display_name_en, f.venue_id), '[]'::jsonb)
    into v_rows
    from fig f
    join coaches c on c.id = f.coach_id
    join venues v on v.id = f.venue_id
   where p_coach_id is not null
      or c.status <> 'retired'
      or f.approved + f.open_coach <> 0;

  return jsonb_build_object(
    'server_now', now(),
    'coaches', v_rows,
    'owed_total_iqd', (select coalesce(sum((x->>'owed_iqd')::bigint), 0)::bigint
                         from jsonb_array_elements(v_rows) x));
end $report_coach_owed_0462$;

comment on function app.report_coach_owed(uuid) is
  '0462 (C-12, C-28, R21, R42). Manager or owner (reports_guard), over the branches in the report scope: what the club owes each coach now, a row per coach and branch, biggest first; p_coach_id narrows it to one coach. {server_now, owed_total_iqd, coaches: [{coach_id, coach_name_*, coach_status, venue_id, venue_name_*, collected_iqd (kept lesson money, less refunds), club_keeps_iqd, coach_earned_iqd, paid_iqd (paid statements), approved_unpaid_iqd, not_settled_iqd (app.coach_statement_plan of the current month: every lesson no approved or paid statement has settled, a draft''s included), owed_iqd = approved_unpaid_iqd + not_settled_iqd (negative when a refund came after the payment), last_paid_at}]}. coach_earned = paid + owed. A retired coach is listed only while something is owed, or when asked for. Never an assistant tool. FORBIDDEN.';

revoke all on function app.report_coach_owed(uuid) from public, anon;
grant execute on function app.report_coach_owed(uuid) to authenticated;
