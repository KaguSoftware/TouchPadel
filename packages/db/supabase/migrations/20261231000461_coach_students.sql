set lock_timeout = '3s';
set statement_timeout = '60s';

-- 0461 coach_students — a coach adds a student by hand, and a lesson waits
-- for its student's account.
--
-- Two holes (Kemal, 2026-12-31):
--   * a coach could only name a student while booking a lesson. Now they keep
--     a list of their own (coach_students), name and an optional number;
--   * a typed number was matched to an account once, when it was typed
--     (app.lesson_link_by_phone). Somebody who signed up later never saw the
--     lessons they had taken. Now app.phone_claim_internal, which runs when
--     an account proves a number by code, hands over every lesson place
--     typed with it (app.lesson_link_waiting).
--
-- C-21 ("Is this you?") stays for a number that already had an account when it
-- was typed: the wrong person could be asked. A place still unlinked had no
-- account behind its number, and the person who now holds the SIM proved it by
-- code, so it is linked already confirmed. A place somebody answered "Not me"
-- to is never linked again (link_declined_at).
--
-- The coach is still never told whether a number has an account (R10, R44):
-- app.my_coach_students merges people only by what the coach already sees.
--
-- Contents:
--   1. lesson_enrolments.link_declined_at, backfilled from the audit log
--   2. coach_students (chain-wide, like coach_time_off: no branch)
--   3. app.coach_student_rows   internal: who a coach's students are
--   4. app.coach_student_add, app.coach_student_remove, app.my_coach_students
--   5. app.lesson_link_waiting; phone_claim_internal, lesson_link_confirm,
--      lesson_typed_purge and coach_book_private re-issued
--   6. the backfill: people who signed up after they were added
-- delete_my_account takes the number off coaches' lists in 0463, where it is
-- re-issued once for this and for lesson requests.

-- ===========================================================================
-- 1. "Not me" is remembered
-- ===========================================================================
alter table lesson_enrolments add column if not exists link_declined_at timestamptz;

comment on column lesson_enrolments.link_declined_at is
  '0461. When the account this typed number matched answered "Not me" (lesson_link_confirm) or was deleted with the question open. app.lesson_link_waiting skips the row for good.';

update lesson_enrolments e
   set link_declined_at = a.at
  from (select entity_id, max(at) as at from audit_log
         where entity = 'lesson_enrolments' and action = 'coaching.link.decline'
         group by entity_id) a
 where a.entity_id = e.id::text
   and e.guest_id is null
   and e.link_declined_at is null;

-- ===========================================================================
-- 2. coach_students
-- ===========================================================================
create table if not exists coach_students (
  id         uuid primary key default gen_random_uuid(),
  coach_id   uuid not null references coaches(id),
  name       text not null,
  phone      text,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  constraint coach_students_name  check (char_length(name) between 1 and 80),
  constraint coach_students_phone check (phone is null
                                         or coalesce(app.phone_digits(phone), '') ~ '^[0-9]{7,15}$'),
  -- One live row per coach and number (btree_gist lives in extensions, 0069).
  constraint coach_students_one_phone exclude using btree
    (coach_id with =, app.phone_canon(phone) with =) where (removed_at is null and phone is not null)
);

comment on table coach_students is
  '0461. Students a coach added by hand (name, optional number), outside any lesson. Chain-wide: the coach''s list, not a branch''s. Carries no account on purpose: whether the number has one is never the coach''s to know (R10). No client grant; written by app.coach_student_add and app.coach_student_remove. The number goes 365 days after it was typed, a removed row after 30 days (app.lesson_typed_purge).';

alter table coach_students enable row level security;
revoke all on coach_students from anon, authenticated;
grant all on coach_students to service_role;

create or replace function app.trg_sanitise_coach_student() returns trigger
language plpgsql security definer set search_path = public as $trg_sanitise_coach_student_0461$
begin
  new.name := app.safe_line(new.name);
  new.phone := nullif(app.safe_line(new.phone), '');
  return new;
end $trg_sanitise_coach_student_0461$;

revoke all on function app.trg_sanitise_coach_student() from public, anon, authenticated;

drop trigger if exists coach_students_sanitise on coach_students;
create trigger coach_students_sanitise before insert or update of name, phone on coach_students
  for each row execute function app.trg_sanitise_coach_student();

-- ===========================================================================
-- 3. Who a coach's students are
-- ===========================================================================

-- One row per person: everyone on a booked place of one of the coach's
-- lessons that was not cancelled, and everyone the coach added by hand.
--   p_staff true   the club's view: one row per account, the account found by
--                  the place's link or by the typed number (profiles.phone_key).
--   p_staff false  the coach's view: a guest's own booking counts by account,
--                  a typed student by the number as typed. A link is never
--                  used, so the list never says a number has an account.
-- Someone with neither (a name alone) is a row of their own. p_venue_id
-- narrows the lessons to one branch; the hand-added list has no branch.
create or replace function app.coach_student_rows(p_coach_id uuid, p_venue_id uuid, p_staff boolean)
returns table (student_key text, name text, profile_id uuid, hand_id uuid, booking_id uuid,
               lessons_done int, lessons_ahead int, last_at timestamptz, next_at timestamptz, added_at timestamptz)
language sql stable security definer set search_path = public as $coach_student_rows_0461$
  with places as (
    select e.id, e.guest_id, e.guest_name, e.guest_phone, e.booked_by_kind, e.booked_by_profile_id,
           e.link_confirmed_at, e.created_at,
           count(*) filter (where l.end_at <= now())::int as done,
           count(*) filter (where l.end_at > now())::int as ahead,
           max(l.start_at) filter (where l.end_at <= now()) as last_at,
           min(l.start_at) filter (where l.end_at > now()) as next_at
      from lessons l
      join lesson_enrolments e
        on e.lesson_id = l.id
           or (e.course_id = l.course_id
               and l.session_no between e.first_session_no and e.first_session_no + e.sessions_covered - 1)
     where l.coach_id = p_coach_id
       and (p_venue_id is null or l.venue_id = p_venue_id)
       and l.status not in ('cancelled', 'expired')
       and e.status = 'booked'
     group by e.id
  ), people as (
    select case when x.pid is not null then 'a:' || x.pid::text
                when app.phone_canon(p.guest_phone) is not null then 'p:' || app.phone_canon(p.guest_phone)
                else 'e:' || p.id::text end as k,
           case when p.booked_by_kind = 'guest' then pr.full_name else p.guest_name end as typed,
           x.pid, null::uuid as hand_id,
           case when p.booked_by_kind = 'coach' and p.guest_phone is not null
                     and p.booked_by_profile_id = (select c.profile_id from coaches c where c.id = p_coach_id)
                then p.id end as booking_id,
           p.done, p.ahead, p.last_at, p.next_at, p.created_at
      from places p
      cross join lateral (select case
             when p.booked_by_kind = 'guest' then p.guest_id
             when p_staff then coalesce(p.guest_id,
                                        (select q.id from profiles q
                                          where q.phone_key = app.phone_canon(p.guest_phone)
                                            and q.deleted_at is null)) end as pid) x
      left join profiles pr on pr.id = p.guest_id
    union all
    select case when x.pid is not null then 'a:' || x.pid::text
                when app.phone_canon(s.phone) is not null then 'p:' || app.phone_canon(s.phone)
                else 's:' || s.id::text end,
           s.name, x.pid, s.id, null, 0, 0, null, null, s.created_at
      from coach_students s
      cross join lateral (select case when p_staff then
                                   (select q.id from profiles q
                                     where q.phone_key = app.phone_canon(s.phone) and q.deleted_at is null)
                                 end as pid) x
     where s.coach_id = p_coach_id and s.removed_at is null
  )
  select k,
         -- The coach's own hand-typed name first, then the newest one.
         (array_agg(typed order by (hand_id is null), created_at desc) filter (where typed <> ''))[1],
         (array_agg(pid) filter (where pid is not null))[1],
         (array_agg(hand_id) filter (where hand_id is not null))[1],
         (array_agg(booking_id order by created_at desc) filter (where booking_id is not null))[1],
         sum(done)::int, sum(ahead)::int, max(last_at), min(next_at), min(created_at)
    from people
   group by k
$coach_student_rows_0461$;

comment on function app.coach_student_rows(uuid, uuid, boolean) is
  '0461. Internal: the one definition of a coach''s students, a row per person: booked places on the coach''s lessons not cancelled (a course place: its covered sessions), at p_venue_id or everywhere, plus the live coach_students rows. p_staff true groups by account (the place''s link, else profiles.phone_key of the typed number) and answers profile_id; false groups a typed student by the typed number only, so nothing tells the coach that a number has an account (R10). hand_id: the coach_students row; booking_id: the newest of the coach''s own bookings that still holds a number. The counts, the coach''s list and the operator''s list all read this.';

revoke all on function app.coach_student_rows(uuid, uuid, boolean) from public, anon, authenticated;

-- ===========================================================================
-- 4. The coach's own list
-- ===========================================================================

create or replace function app.coach_student_add(p_name text, p_phone text default null) returns jsonb
language plpgsql security definer set search_path = public as $coach_student_add_0461$
declare
  v_c     coaches%rowtype := app.coach_self();
  v_name  text := app.safe_line(p_name);
  v_phone text := nullif(app.safe_line(p_phone), '');
  v_id    uuid;
  v_n     int;
begin
  if v_name is null or char_length(v_name) not between 1 and 80 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_name';
  end if;
  if v_phone is not null
     and (app.phone_canon(v_phone) is null or coalesce(app.phone_digits(v_phone), '') !~ '^[0-9]{7,15}$') then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_phone';
  end if;

  -- The coach's own principal, as every coach add takes (CD-9).
  perform app.lock_principal('coach_students', v_c.id);
  if v_phone is not null then
    select s.id into v_id from coach_students s
     where s.coach_id = v_c.id and s.removed_at is null
       and app.phone_canon(s.phone) = app.phone_canon(v_phone);
    if v_id is not null then
      -- Added twice: the newer name wins, nothing else changes.
      update coach_students set name = v_name where id = v_id;
      return jsonb_build_object('key', v_id, 'name', v_name, 'has_phone', true, 'duplicate', true);
    end if;
  end if;
  select count(*) into v_n from coach_students s
   where s.coach_id = v_c.id and s.created_at > now() - interval '24 hours';
  if v_n >= 30 then
    raise exception 'COACH_ADD_LIMIT' using errcode = 'P0001', detail = 'day';
  end if;

  insert into coach_students (coach_id, name, phone) values (v_c.id, v_name, v_phone) returning id into v_id;
  perform app.write_audit('coaching.student.add', 'coach_students', v_id::text, null,
                          jsonb_build_object('coach_id', v_c.id, 'student_id', v_id, 'phone', v_phone is not null));
  return jsonb_build_object('key', v_id, 'name', v_name, 'has_phone', v_phone is not null, 'duplicate', false);
end $coach_student_add_0461$;

comment on function app.coach_student_add(text, text) is
  '0461. Coach (app.coach_self first): add a student by hand, a name (1..80) and an optional number; nothing else is asked and no account is needed. INVALID_ARGUMENT p_name | p_phone; COACH_ADD_LIMIT detail day (30 in 24 hours). A number already on the list renames that row (duplicate: true). The answer is the same whether or not the number has an account (R10). Audited coaching.student.add with ids only. Returns {key, name, has_phone, duplicate}.';

revoke all on function app.coach_student_add(text, text) from public, anon;
grant execute on function app.coach_student_add(text, text) to authenticated;

create or replace function app.coach_student_remove(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $coach_student_remove_0461$
declare
  v_c  coaches%rowtype := app.coach_self();
  v_id uuid;
begin
  if p_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_id';
  end if;
  perform app.lock_principal('coach_students', v_c.id);
  update coach_students set removed_at = now()
   where id = p_id and coach_id = v_c.id and removed_at is null
  returning id into v_id;
  if v_id is not null then
    perform app.write_audit('coaching.student.remove', 'coach_students', v_id::text, null,
                            jsonb_build_object('coach_id', v_c.id, 'student_id', v_id));
  elsif not exists (select 1 from coach_students s where s.id = p_id and s.coach_id = v_c.id) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_id';
  end if;
  return jsonb_build_object('removed', true, 'duplicate', v_id is null);
end $coach_student_remove_0461$;

comment on function app.coach_student_remove(uuid) is
  '0461. Coach (app.coach_self first): take a hand-added student (app.my_coach_students'' hand_id) off the caller''s list. Lessons are untouched: someone with lessons stays listed by them. INVALID_ARGUMENT p_id (not the caller''s). Again: duplicate true. Audited coaching.student.remove. Returns {removed, duplicate}.';

revoke all on function app.coach_student_remove(uuid) from public, anon;
grant execute on function app.coach_student_remove(uuid) to authenticated;

create or replace function app.my_coach_students() returns jsonb
language plpgsql stable security definer set search_path = public as $my_coach_students_0461$
declare
  v_c coaches%rowtype := app.coach_self();
begin
  return jsonb_build_object('students', coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', coalesce(x.book_key, x.hand_id, md5(x.student_key)::uuid),
             'name', coalesce(x.name, ''),
             'book_key', x.book_key,
             'hand_id', x.hand_id,
             'lessons_done', x.lessons_done,
             'lessons_ahead', x.lessons_ahead,
             'last_at', x.last_at,
             'next_at', x.next_at)
             order by greatest(x.next_at, x.last_at, x.added_at) desc, x.student_key)
      from (select r.*,
                   -- What coach_book_private takes as p_saved_student: a row that holds a number.
                   coalesce(case when hs.phone is not null then r.hand_id end, r.booking_id) as book_key
              from app.coach_student_rows(v_c.id, null, false) r
              left join coach_students hs on hs.id = r.hand_id
             order by greatest(r.next_at, r.last_at, r.added_at) desc, r.student_key
             limit 300) x), '[]'::jsonb));
end $my_coach_students_0461$;

comment on function app.my_coach_students() is
  '0461 (R10, R54). Coach (app.coach_self first): the caller''s students, latest first, at most 300: {students: [{key (stable, for the list only), name, book_key (coach_book_private''s p_saved_student, null when no number is held), hand_id (coach_student_remove''s id, null for someone known only by lessons), lessons_done, lessons_ahead, last_at, next_at}]}. Never a number, a profile id or whether a number has an account.';

revoke all on function app.my_coach_students() from public, anon;
grant execute on function app.my_coach_students() to authenticated;

-- ===========================================================================
-- 5. A lesson finds its student later
-- ===========================================================================

-- Every place typed with the number account p_user has just proved, still
-- without an account and never answered "Not me", becomes theirs: past ones
-- too, already confirmed. Each row in its own block: a place that cannot be
-- linked (the person holds another place in the same lesson, or is banned) is
-- left as typed, and nothing here ever fails a sign-up. No coach lock: the
-- link changes no lesson state (as merge_profiles_internal, 0307), and a
-- sign-up must not queue behind a coach's booking; a short lock_timeout keeps
-- a busy row from holding it either.
create or replace function app.lesson_link_waiting(p_user uuid) returns int
language plpgsql security definer set search_path = public as $lesson_link_waiting_0461$
declare
  v_phone text;
  v_canon text;
  v_venue text := current_setting('app.venue_id', true);
  v_lock  text := current_setting('lock_timeout', true);
  v_r     record;
  v_n     int := 0;
begin
  select u.phone into v_phone from auth.users u where u.id = p_user and u.phone_confirmed_at is not null;
  v_canon := app.phone_canon(v_phone);
  -- The one live account that proved the number, as an add would match it.
  if v_canon is null or app.lesson_link_by_phone(v_phone, null) is distinct from p_user then
    return 0;
  end if;
  perform set_config('lock_timeout', '2s', true);
  for v_r in
    select e.id, e.venue_id
      from lesson_enrolments e
     where e.guest_id is null
       and e.guest_phone is not null
       and e.link_declined_at is null
       and e.booked_by_kind <> 'guest'
       and e.status = 'booked'
       and app.phone_canon(e.guest_phone) = v_canon
       -- R56: a coach is never a student of their own lesson.
       and not exists (select 1 from coaches c
                        where c.profile_id = p_user
                          and c.id in ((select l.coach_id from lessons l where l.id = e.lesson_id),
                                       (select co.coach_id from courses co where co.id = e.course_id)))
     order by e.created_at, e.id
     limit 500
  loop
    begin
      perform set_config('app.venue_id', v_r.venue_id::text, true);
      update lesson_enrolments
         set guest_id = p_user, link_confirmed_at = now(), updated_at = now()
       where id = v_r.id and guest_id is null and link_declined_at is null;
      if found then
        v_n := v_n + 1;
      end if;
    exception when others then
      raise warning 'lesson_link_waiting: place % left as typed: % (%)', v_r.id, sqlerrm, sqlstate;
    end;
  end loop;
  perform set_config('lock_timeout', coalesce(v_lock, '0'), true);
  if v_n > 0 then
    perform app.write_audit('coaching.link.waiting', 'profiles', p_user::text, null,
                            jsonb_build_object('linked', v_n));
  end if;
  perform set_config('app.venue_id', coalesce(v_venue, ''), true);
  return v_n;
exception when others then
  raise warning 'lesson_link_waiting: % skipped: % (%)', p_user, sqlerrm, sqlstate;
  return 0;
end $lesson_link_waiting_0461$;

comment on function app.lesson_link_waiting(uuid) is
  '0461 (amends C-21). Internal, called by app.phone_claim_internal when account p_user proves a number by code: every booked place a coach or the desk typed with that number, still without an account and never declined, past or upcoming, takes the account with link_confirmed_at now(). The number had no account when it was typed (lesson_link_by_phone), so nobody is asked "Is this you?". The person''s own lessons as a coach are left out (R56). At most 500; each in its own block, a refused one left as typed. Never raises, takes no coach lock, tells the coach nothing. Audited once, coaching.link.waiting {linked}. Returns the places linked.';

revoke all on function app.lesson_link_waiting(uuid) from public, anon, authenticated;

-- Re-issued from 0307:1012; only the call before the return is new.
create or replace function app.phone_claim_internal(p_user uuid) returns text
language plpgsql security definer set search_path = public as $phone_claim_internal_0461$
declare
  v_u         auth.users%rowtype;
  v_key       text;
  v_holder    uuid;
  v_keyed     boolean := false;
  v_claimable boolean;
  v_out       text := 'none';
begin
  select * into v_u from auth.users where id = p_user;
  if not found or coalesce(v_u.is_anonymous, false) then
    return 'none';
  end if;
  if not exists (select 1 from profiles where id = p_user and deleted_at is null) then
    return 'none';
  end if;

  v_key := case when v_u.phone_confirmed_at is not null
                 and coalesce(app.phone_digits(v_u.phone), '') ~ '^[0-9]{7,15}$'
                then app.phone_canon(v_u.phone) end;

  if v_key is not null then
    select p.id into v_holder
      from profiles p
     where p.phone_key = v_key and p.deleted_at is null and p.id <> p_user
     order by p.created_at, p.id
     limit 1;
    v_keyed := v_holder is not null;
    if v_holder is null then
      -- c20: a desk walk-in that lost its key (an earlier claim failed, or a
      -- verified owner's edit reclaimed it) is still the person the desk
      -- registered with this number: found by that number, so every later
      -- confirmation retries the claim. Never one anybody has signed in to.
      select p.id into v_holder
        from audit_log a
        join profiles p on p.id::text = a.entity_id
       where a.entity = 'profiles' and a.action = 'customer.create'
         and app.phone_canon(a.after->>'phone') = v_key
         and p.id <> p_user and p.deleted_at is null and p.phone_key is null
         and app.phone_canon(p.phone) = v_key
         and app.profile_is_desk_walkin(p.id, v_key)
       order by p.created_at, p.id
       limit 1;
    end if;
    if v_holder is not null then
      if v_keyed and app.phone_verified_owner(v_holder, v_key) then
        v_out := 'held';
      else
        -- A desk walk-in registered with this number, that never signed in
        -- and is no staff or coach, is the person: merged in. Anything else
        -- keeps its history and its phone text, and gives the key up.
        v_claimable := app.profile_is_desk_walkin(v_holder, v_key)
                       and not exists (select 1 from staff s where s.id = v_holder)
                       and not exists (select 1 from coaches c where c.profile_id = v_holder)
                       and not exists (select 1 from auth.users hu
                                        where hu.id = v_holder and hu.last_sign_in_at is not null);
        if v_claimable then
          begin
            perform app.merge_profiles_internal(p_user, v_holder, 'walkin_claim');
            v_out := 'claimed';
          exception when others then
            -- c20: recorded, whatever the error (a refusal, a lock timeout, a
            -- deadlock). The walk-in keeps its phone text and the number the
            -- desk registered, so the next confirmation finds it again (above)
            -- and the owner's list (duplicate_account_groups, phone_unproven)
            -- shows the pair to merge by hand meanwhile.
            insert into app.profile_merges (keep_id, drop_id, reason, moved)
            values (p_user, v_holder, 'walkin_claim_failed',
                    jsonb_build_object('key', v_key, 'code', sqlerrm, 'sqlstate', sqlstate));
            v_out := 'claim_failed';
          end;
        end if;
        if v_out <> 'claimed' and v_keyed then
          update profiles set phone_key = null where id = v_holder and phone_key = v_key;
          insert into app.profile_merges (keep_id, drop_id, reason, moved)
          values (p_user, v_holder, 'phone_reclaimed', jsonb_build_object('key', v_key));
          if v_out = 'none' then
            v_out := 'reclaimed';
          end if;
        end if;
      end if;
    end if;
  end if;

  -- The account's own profile: the confirmed number when it has no phone,
  -- then its key recomputed (set when proven and free, cleared when not).
  update profiles
     set phone = case when v_key is not null and v_out <> 'held'
                       and nullif(btrim(coalesce(phone, '')), '') is null
                      then '+' || app.phone_digits(v_u.phone) else phone end
   where id = p_user and deleted_at is null;

  -- 0461: the lessons a coach or the desk typed this number for before the
  -- account existed become the account's. Never fails a confirmation.
  if v_key is not null and v_out <> 'held' then
    perform app.lesson_link_waiting(p_user);
  end if;
  return v_out;
end $phone_claim_internal_0461$;

comment on function app.phone_claim_internal(uuid) is
  '0307 (c1, c20, c21), 0461. Internal. Runs when an account''s auth phone is confirmed or changes: the live profile holding the confirmed number''s key, or else an unkeyed desk walk-in the desk registered with that number (so a failed claim is retried by the next confirmation), that is a desk walk-in for the number, never signed in and no staff or coach is merged in (walkin_claim; any failure is recorded walkin_claim_failed); any other keyed holder that is not a verified owner gives the key up (phone_reclaimed, its phone text stays). Then the account''s own profile takes the number when it has no phone, and its key is recomputed. 0461: unless the number is held, the lesson places typed with it become the account''s (app.lesson_link_waiting). Returns none | held | claimed | claim_failed | reclaimed.';

revoke all on function app.phone_claim_internal(uuid) from public, anon, authenticated;

-- Re-issued from 0291:337; "Not me" also stamps link_declined_at.
create or replace function app.lesson_link_confirm(p_enrolment_id uuid, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = public as $lesson_link_confirm_0461$
declare
  v_p     profiles%rowtype;
  v_e     lesson_enrolments%rowtype;
  v_coach uuid;
begin
  v_p := app.lesson_guest(false);
  if p_enrolment_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_enrolment_id';
  end if;
  if p_yes is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_yes';
  end if;
  select * into v_e from lesson_enrolments where id = p_enrolment_id;
  if v_e.id is null or v_e.guest_id is distinct from v_p.id or v_e.booked_by_kind = 'guest' then
    raise exception 'ENROLMENT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_e.link_confirmed_at is not null then
    if p_yes then
      return jsonb_build_object('enrolment_id', v_e.id, 'linked', true, 'duplicate', true);
    end if;
    raise exception 'INVALID_TRANSITION' using errcode = 'P0001', detail = 'confirmed';
  end if;

  select coalesce((select l.coach_id from lessons l where l.id = v_e.lesson_id),
                  (select co.coach_id from courses co where co.id = v_e.course_id))
    into v_coach;
  -- Level H.
  perform app.lock_coach(v_coach);
  select * into v_e from lesson_enrolments where id = p_enrolment_id;
  if v_e.guest_id is distinct from v_p.id then
    raise exception 'ENROLMENT_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_e.link_confirmed_at is not null then
    if p_yes then
      return jsonb_build_object('enrolment_id', v_e.id, 'linked', true, 'duplicate', true);
    end if;
    raise exception 'INVALID_TRANSITION' using errcode = 'P0001', detail = 'confirmed';
  end if;
  -- 0291 (DB-13): "yes" links a live place only: held or booked, and its
  -- lesson (a course place: its last covered session) not yet ended. "Not
  -- me" is always allowed.
  if p_yes
     and (v_e.status not in ('held', 'booked')
          or (v_e.lesson_id is not null
              and exists (select 1 from lessons l where l.id = v_e.lesson_id and l.end_at <= now()))
          or (v_e.course_id is not null
              and not exists (select 1 from lessons s
                               where s.course_id = v_e.course_id and s.end_at > now()
                                 and s.session_no between v_e.first_session_no
                                                      and v_e.first_session_no + v_e.sessions_covered - 1))) then
    raise exception 'INVALID_TRANSITION' using errcode = 'P0001', detail = 'status';
  end if;

  perform set_config('app.venue_id', v_e.venue_id::text, true);
  if p_yes then
    update lesson_enrolments set link_confirmed_at = now(), updated_at = now()
     where id = v_e.id and guest_id = v_p.id and link_confirmed_at is null;
    perform app.write_audit('coaching.link.confirm', 'lesson_enrolments', v_e.id::text, null,
                            jsonb_build_object('enrolment_id', v_e.id));
  else
    -- 0461: remembered, so app.lesson_link_waiting never links it again.
    update lesson_enrolments set guest_id = null, link_declined_at = now(), updated_at = now()
     where id = v_e.id and guest_id = v_p.id and link_confirmed_at is null;
    perform app.write_audit('coaching.link.decline', 'lesson_enrolments', v_e.id::text, null,
                            jsonb_build_object('enrolment_id', v_e.id));
  end if;
  return jsonb_build_object('enrolment_id', v_e.id, 'linked', p_yes, 'duplicate', false);
end $lesson_link_confirm_0461$;

comment on function app.lesson_link_confirm(uuid, boolean) is
  '0283 (db.md §4.7.5; C-21, R44), 0461. Guest: answer "Is this you?" for a place a coach or the desk added from a phone that matched the caller''s verified phone. lesson_guest(false); INVALID_ARGUMENT p_enrolment_id | p_yes; ENROLMENT_NOT_FOUND unless the place names the caller and was not booked by them; already confirmed: yes -> {duplicate: true}, no -> INVALID_TRANSITION detail confirmed (cancel it instead). Under the coach lock: 0291 (DB-13) yes on a place that is no longer live (not held or booked, or its lesson, or a course place''s last covered session, has ended) -> INVALID_TRANSITION detail status, while no is always allowed; yes stamps link_confirmed_at; no sets guest_id NULL (a walk-in again) and link_declined_at, so app.lesson_link_waiting never links it. No lesson_events row, no push (the coach is never told); audited coaching.link.confirm | decline with ids only. Returns {enrolment_id, linked, duplicate}.';

revoke all on function app.lesson_link_confirm(uuid, boolean) from public, anon;
grant execute on function app.lesson_link_confirm(uuid, boolean) to authenticated;

-- Re-issued from 0286:250; the coach_students lines are new.
create or replace function app.lesson_typed_purge(p_limit int default 500)
returns int
language plpgsql security definer set search_path = public as $lesson_typed_purge_0461$
declare
  c_marker constant text := 'Walk-in';
  v_n      int;
begin
  with due as (
    select e.id
      from lesson_enrolments e
     where (e.guest_phone is not null
            or cardinality(e.friend_names) > 0
            or (e.booked_by_kind <> 'guest' and e.guest_name <> 'Walk-in'
                and e.guest_name <> 'Deleted account'))
       and e.created_at < now() - interval '365 days'
       and coalesce((select l.end_at from lessons l where l.id = e.lesson_id),
                    (select max(s.end_at) from lessons s
                      where s.course_id = e.course_id
                        and s.session_no between e.first_session_no
                                             and e.first_session_no + e.sessions_covered - 1))
           < now() - interval '365 days'
     order by e.created_at
     limit greatest(coalesce(p_limit, 500), 1)
  )
  update lesson_enrolments e
     set guest_phone  = null,
         friend_names = '{}'::text[],
         guest_name   = case when e.booked_by_kind <> 'guest' and e.guest_name <> 'Deleted account'
                             then c_marker else e.guest_name end,
         updated_at   = now()
    from due
   where e.id = due.id;
  get diagnostics v_n = row_count;

  -- 0461: a number typed on a coach's own student list goes on the same clock,
  -- from the day it was typed; the name is the coach's list and stays until
  -- they remove it. A row they removed goes whole.
  update coach_students set phone = null
   where phone is not null and created_at < now() - interval '365 days';
  delete from coach_students where removed_at < now() - interval '30 days';
  return v_n;
end $lesson_typed_purge_0461$;

comment on function app.lesson_typed_purge(int) is
  '0286 (db.md §4.9.3 phase 3; CD-8, R44), 0461. Internal, run once an hour by lesson_sweep. At most p_limit enrolments whose lesson (a course: the last covered session) ended more than 365 days ago lose the typed phone and the friend names, and a coach- or staff-booked row''s typed name becomes the fixed marker ''Walk-in'' (never NULL; a ''Deleted account'' marker stays). 0461: a coach_students number goes 365 days after it was typed, a removed row after 30 days. No status change, no event, no lock. Returns the enrolments purged.';

revoke all on function app.lesson_typed_purge(int) from public, anon, authenticated;

-- Re-issued from 0335:96; p_saved_student also takes a hand-added student.
create or replace function app.coach_book_private(
  p_lesson_type_id  uuid,
  p_venue_id        uuid,
  p_start_at        timestamptz,
  p_student_name    text,
  p_student_phone   text,
  p_party_size      int,
  p_idempotency_key text,
  p_friend_names    text[] default '{}',
  p_friend_phones   text[] default '{}',
  p_saved_student   uuid   default null
) returns jsonb
language plpgsql security definer set search_path = public as $coach_book_private_0461$
declare
  v_c       coaches%rowtype;
  v_name    text := app.safe_line(p_student_name);
  v_phone   text := nullif(app.safe_line(p_student_phone), '');
  v_e       lesson_enrolments%rowtype;
  v_t       lesson_types%rowtype;
  v_rules   jsonb;
  v_end     timestamptz;
  v_period  tstzrange;
  v_price   bigint;
  v_locked  uuid[];
  v_l       lessons%rowtype;
  v_gid     uuid;
  v_count   int;
  v_f       text;
  v_friends text[] := '{}';
  v_fphones text[] := '{}';
  v_i       int;
begin
  -- 1.
  v_c := app.coach_self();
  -- 2.
  if p_lesson_type_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_lesson_type_id';
  end if;
  if p_venue_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_venue_id';
  end if;
  if p_start_at is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_start_at';
  end if;
  if v_name is null or char_length(v_name) not between 1 and 80 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_student_name';
  end if;
  -- 0335: a past student booked again brings their phone with them; the
  -- coach never sees it (R54).
  if p_saved_student is not null then
    select e.guest_phone into v_f
      from lesson_enrolments e
     where e.id = p_saved_student
       and e.booked_by_kind = 'coach' and e.booked_by_profile_id = v_c.profile_id
       and e.guest_phone is not null;
    -- 0461: or a student the coach added by hand (app.my_coach_students' key).
    if v_f is null then
      select s.phone into v_f
        from coach_students s
       where s.id = p_saved_student and s.coach_id = v_c.id and s.removed_at is null;
    end if;
    if v_f is null then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_saved_student';
    end if;
    v_phone := coalesce(v_phone, v_f);
    v_f := null;
  end if;
  -- 0335: the phone is required.
  if v_phone is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_student_phone';
  end if;
  if app.phone_canon(v_phone) is null or coalesce(app.phone_digits(v_phone), '') !~ '^[0-9]{7,15}$' then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_student_phone';
  end if;
  if p_party_size is null or p_party_size not between 1 and 4 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_party_size';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 1 and 200 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_idempotency_key';
  end if;
  -- 0335: the other students, as lesson_book_private takes friends.
  foreach v_f in array coalesce(p_friend_names, '{}'::text[]) loop
    v_f := app.safe_line(v_f);
    if v_f is null or char_length(v_f) not between 1 and 40 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
    end if;
    v_friends := v_friends || v_f;
  end loop;
  if cardinality(v_friends) > least(p_party_size - 1, 3) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_names';
  end if;
  if cardinality(coalesce(p_friend_phones, '{}'::text[])) > cardinality(v_friends) then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_phones';
  end if;
  for v_i in 1 .. cardinality(coalesce(p_friend_phones, '{}'::text[])) loop
    v_f := coalesce(app.safe_line(p_friend_phones[v_i]), '');
    if v_f <> '' and (app.phone_canon(v_f) is null
                      or coalesce(app.phone_digits(v_f), '') !~ '^[0-9]{7,15}$') then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_friend_phones';
    end if;
    v_fphones := v_fphones || v_f;
  end loop;
  if v_fphones <> '{}'::text[] and array_to_string(v_fphones, '') = '' then
    v_fphones := '{}';
  end if;

  -- 3. The coach's own principal (CD-9 counted under it); the replay first,
  -- so a retried booking never meets its own cap.
  perform app.lock_principal('coach_students', v_c.id);
  select * into v_e from lesson_enrolments where idempotency_key = p_idempotency_key;
  if v_e.id is not null then
    if v_e.booked_by_kind <> 'coach' or v_e.booked_by_profile_id is distinct from v_c.profile_id
       or v_e.lesson_id is null then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001', hint = 'that key belongs to another booking';
    end if;
    return app.lesson_private_answer(v_e.id, true);
  end if;
  select count(*) into v_count
    from lesson_enrolments e
   where e.booked_by_kind = 'coach' and e.booked_by_profile_id = v_c.profile_id
     and e.created_at > now() - interval '24 hours';
  if v_count >= 30 then
    raise exception 'COACH_ADD_LIMIT' using errcode = 'P0001', detail = 'day';
  end if;

  -- 4.
  select * into v_t from lesson_types where id = p_lesson_type_id and venue_id = p_venue_id;
  if v_t.id is null or v_t.kind <> 'private' then
    raise exception 'LESSON_TYPE_NOT_FOUND' using errcode = 'P0001';
  end if;
  if not (p_venue_id = any (app.open_venue_ids()))
     or not exists (select 1 from coach_branches b
                     where b.coach_id = v_c.id and b.venue_id = p_venue_id and b.active) then
    raise exception 'COACH_NOT_AT_BRANCH' using errcode = 'P0001';
  end if;
  v_rules := app.coaching_rules(p_venue_id);
  if not coalesce((v_rules->>'coaching_enabled')::boolean, false) then
    raise exception 'COACHING_OFF' using errcode = 'P0001';
  end if;
  if v_c.status = 'paused' then
    raise exception 'COACH_INACTIVE' using errcode = 'P0001';
  end if;
  if not v_t.is_active then
    raise exception 'LESSON_TYPE_INACTIVE' using errcode = 'P0001';
  end if;
  if not exists (select 1 from coach_lesson_types ct where ct.coach_id = v_c.id and ct.lesson_type_id = v_t.id) then
    raise exception 'LESSON_TYPE_NOT_OFFERED' using errcode = 'P0001';
  end if;
  if p_party_size > v_t.max_places then
    raise exception 'PARTY_TOO_LARGE' using errcode = 'P0001', detail = v_t.max_places::text;
  end if;

  -- 5. (No horizon for a coach.)
  v_end := p_start_at + make_interval(mins => v_t.duration_min);
  v_period := tstzrange(p_start_at, v_end, '[)');
  perform app.lesson_check_start(p_venue_id, p_start_at, v_end, null);
  perform app.assert_not_degraded_for(p_start_at, p_venue_id);
  -- 6.
  if not app.coach_in_hours(v_c.id, p_venue_id, v_period) then
    raise exception 'COACH_UNAVAILABLE' using errcode = 'P0001';
  end if;
  v_price := app.lesson_price_for(v_c.id, v_t.id);
  if v_price is null then
    raise exception 'LESSON_TYPE_INACTIVE' using errcode = 'P0001';
  end if;

  -- 7.
  perform app.lock_coach(v_c.id);
  select * into v_e from lesson_enrolments where idempotency_key = p_idempotency_key;
  if v_e.id is not null then
    if v_e.booked_by_kind <> 'coach' or v_e.booked_by_profile_id is distinct from v_c.profile_id
       or v_e.lesson_id is null then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001', hint = 'that key belongs to another booking';
    end if;
    return app.lesson_private_answer(v_e.id, true);
  end if;
  -- 0291 (DB-08): the coach's status (paused COACH_INACTIVE, retired
  -- NOT_A_COACH), the type link and the price again, under the lock.
  v_price := app.lesson_assert_coach_bookable(v_c.id, v_t.id, 'coach');
  -- C-24, R56: no court hoarding.
  select count(*) into v_count
    from lessons l
   where l.coach_id = v_c.id and l.venue_id = p_venue_id and l.kind = 'private' and l.booked_by_kind = 'coach'
     and l.status in ('held', 'scheduled') and l.start_at > now();
  if v_count >= coalesce((v_rules->>'coach_max_open_private')::int, 10) then
    raise exception 'COACH_ADD_LIMIT' using errcode = 'P0001', detail = 'live';
  end if;
  perform app.lesson_coach_free(v_c.id, p_venue_id, v_period, null, null);

  -- 8.
  v_locked := app.lesson_lock_branch_courts(p_venue_id);
  perform app.match_expire_holds(p_venue_id, v_period);

  -- 9, 10. The match (R10): the same work whatever it finds.
  v_gid := app.lesson_link_by_phone(v_phone, v_c.profile_id);
  begin
    v_l := app.lesson_create_internal(v_c.id, v_t.id, p_start_at, null, null, v_price, false, 'coach',
                                      v_c.profile_id, null, null, v_locked);
    perform set_config('app.venue_id', p_venue_id::text, true);
    insert into lesson_enrolments (venue_id, lesson_id, guest_id, guest_name, guest_phone, party_size,
                                   friend_names, friend_phones, booked_by_kind,
                                   booked_by_profile_id, price_iqd, payment_mode, status, idempotency_key)
    values (p_venue_id, v_l.id, v_gid, v_name, v_phone, p_party_size, v_friends, v_fphones, 'coach',
            v_c.profile_id, v_price, 'desk', 'booked', p_idempotency_key)
    returning * into v_e;
  exception when unique_violation then
    select * into v_e from lesson_enrolments where idempotency_key = p_idempotency_key;
    if v_e.id is not null and v_e.booked_by_kind = 'coach' and v_e.booked_by_profile_id = v_c.profile_id
       and v_e.lesson_id is not null then
      return app.lesson_private_answer(v_e.id, true);
    end if;
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode = 'P0001', hint = 'that key belongs to another booking';
  end;

  -- 11.
  perform app.lesson_event(p_venue_id, v_l.id, null, v_e.id, 'booked', 'coach', v_c.profile_id, null, null,
                           jsonb_build_object('court_id', (select r.court_id from reservations r
                                                            where r.lesson_id = v_l.id
                                                              and r.status in ('pending', 'confirmed')
                                                            limit 1),
                                              'party_size', p_party_size, 'lesson_id', v_l.id));
  perform app.lesson_event(p_venue_id, v_l.id, null, v_e.id, 'added', 'coach', v_c.profile_id, null, null,
                           jsonb_build_object('lesson_id', v_l.id));
  perform app.write_audit('coaching.lesson.book', 'lessons', v_l.id::text, null,
                          jsonb_build_object('lesson_id', v_l.id, 'enrolment_id', v_e.id, 'kind', 'private',
                                             'by', 'coach', 'linked', v_gid is not null));
  return app.lesson_private_answer(v_e.id, false);
end $coach_book_private_0461$;

comment on function app.coach_book_private(uuid, uuid, timestamptz, text, text, int, text, text[], text[], uuid) is
  '0283, 0291, 0335, 0461 (db.md §4.7.4; C-8, C-21, C-24, CD-1, CD-9, R10, R15, R44, R54, R56). Coach: book a private lesson for a student (name 1..80, phone required since 0335, party 1..4) and up to three more (p_friend_names, each 1..40, at most party_size - 1; p_friend_phones by position, '''' or a valid number, at most one per name), desk-paid. p_saved_student (0335): one of the caller''s own past coach bookings with a phone (app.coach_saved_students'' key) or, since 0461, a student they added by hand with a number (app.my_coach_students'' book_key), whose phone is used when p_student_phone is empty; never returned. coach_self; INVALID_ARGUMENT (detail p_student_phone when missing or invalid, p_saved_student, p_friend_names, p_friend_phones, ...); lock_principal(coach_students), replay, COACH_ADD_LIMIT detail day (30 coach adds in 24 h); LESSON_TYPE_NOT_FOUND (a private type at p_venue_id), COACH_NOT_AT_BRANCH, COACHING_OFF, COACH_INACTIVE, LESSON_TYPE_INACTIVE, LESSON_TYPE_NOT_OFFERED, PARTY_TOO_LARGE; SLOT_NOT_ON_GRID, SLOT_IN_PAST, CLOSED_DATE, OUTSIDE_HOURS, DEGRADED_LOCKOUT; COACH_UNAVAILABLE; under the coach lock the replay, app.lesson_assert_coach_bookable (0291, DB-08: COACH_INACTIVE, NOT_A_COACH, LESSON_TYPE_NOT_OFFERED, LESSON_TYPE_INACTIVE; the price read again), COACH_ADD_LIMIT detail live (coach_max_open_private upcoming coach-booked private lessons at the branch), COACH_BUSY; every court; NO_COURT_FREE. A typed phone matching a verified account links it pending (C-21); one matching none waits for its account (app.lesson_link_waiting); the answer, the work and the refusals are the same either way (R10). Events booked and added; audit coaching.lesson.book. Returns {duplicate, lesson_id, enrolment_id, start_at, end_at, court_id, court_name_en, court_name_ar, price_iqd, ...}.';

revoke all on function app.coach_book_private(uuid, uuid, timestamptz, text, text, int, text, text[], text[], uuid) from public, anon;
grant execute on function app.coach_book_private(uuid, uuid, timestamptz, text, text, int, text, text[], text[], uuid) to authenticated;

-- ===========================================================================
-- 6. The people who signed up after they were added
-- ===========================================================================
do $link_waiting_backfill_0461$
declare
  v_u uuid;
  v_n int := 0;
begin
  for v_u in
    select distinct u.id
      from lesson_enrolments e
      join auth.users u on u.phone_confirmed_at is not null
                       and app.phone_canon(u.phone) = app.phone_canon(e.guest_phone)
     where e.guest_id is null and e.guest_phone is not null and e.link_declined_at is null
       and e.booked_by_kind <> 'guest' and e.status = 'booked'
  loop
    v_n := v_n + app.lesson_link_waiting(v_u);
  end loop;
  raise notice '0461: % lesson places linked to accounts made after them', v_n;
end $link_waiting_backfill_0461$;
