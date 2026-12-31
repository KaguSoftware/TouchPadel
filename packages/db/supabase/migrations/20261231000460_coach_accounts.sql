set lock_timeout = '3s';
set statement_timeout = '60s';

-- 0460 coach_accounts — a coach is made with an email and a password, and
-- fills in their own profile.
--
-- Until now a coach was a customer a manager promoted (coach_promote, 0290),
-- and only a manager could write the profile (C-7). From here (Kemal,
-- 2026-12-31) the Coaches tab makes the account: the coach-admin edge
-- function creates the sign-in, then app.coach_register makes the coach with
-- no name, no lessons and no hours. The coach signs in to the phone app and
-- fills the rest in through the RPCs below. C-7 now reads: managers AND the
-- coach edit the coach's profile; prices, branches, the link name and the
-- order stay the club's.
--
-- Contents:
--   1. coaches_names            0..60: a coach may exist without a name
--   2. app.coach_profile_missing  internal: the one list of what is missing
--   3. app.coach_register       service role: make (or bring back) a coach
--      app.coach_account_by_email  service role: whose account an email is
--   4. app.coach_save_my_profile, app.set_my_coach_lesson_types  the coach
--   5. app.coach_me, app.coach_accept_public  re-issued
--   6. app.coach_photo_upload_ok and the menu-media policy for coaches
--   7. the app_metadata.coach stamp for the coaches made before this
-- Re-runnable: create or replace; the CHECK and the policy are dropped first.

-- ===========================================================================
-- 1. A coach may exist without a name
-- ===========================================================================
-- An empty name is "not filled in yet", never public: coach_accept_public
-- refuses it (below) and no public read shows a coach who has not accepted.
alter table coaches drop constraint if exists coaches_names;
alter table coaches
  add constraint coaches_names check (char_length(display_name_en) <= 60 and char_length(display_name_ar) <= 60)
  not valid;

do $validate_coaches_names_0460$
begin
  if exists (select 1 from pg_constraint
              where conname = 'coaches_names' and conrelid = 'public.coaches'::regclass and not convalidated) then
    alter table coaches validate constraint coaches_names;
  end if;
end $validate_coaches_names_0460$;

-- app.safe_line answers NULL for nothing typed; the column is NOT NULL.
create or replace function app.trg_sanitise_coach() returns trigger
language plpgsql security definer set search_path = public as $trg_sanitise_coach_0460$
begin
  new.display_name_en := coalesce(app.safe_line(new.display_name_en), '');
  new.display_name_ar := coalesce(app.safe_line(new.display_name_ar), '');
  new.bio_en := coalesce(app.safe_text(new.bio_en), '');
  new.bio_ar := coalesce(app.safe_text(new.bio_ar), '');
  return new;
end $trg_sanitise_coach_0460$;

revoke all on function app.trg_sanitise_coach() from public, anon, authenticated;

-- ===========================================================================
-- 2. What a coach's profile still lacks
-- ===========================================================================

-- The one list every warning reads: the coach's own screen (coach_me), the
-- operator's two Coaches tabs and the coach's profile there. In the order the
-- screens show them. lessons and hours are judged per active, not-closed
-- branch: at p_venue_id, or at any of them when it is NULL.
create or replace function app.coach_profile_missing(p_coach_id uuid, p_venue_id uuid) returns text[]
language sql stable security definer set search_path = public as $coach_profile_missing_0460$
  select coalesce(array_agg(x.code order by x.ord), '{}'::text[])
    from coaches c
    join profiles p on p.id = c.profile_id
    cross join lateral (values
      (1, 'name', c.display_name_en = '' or c.display_name_ar = ''),
      (2, 'photo', c.photo_path is null),
      (3, 'bio', c.bio_en = '' and c.bio_ar = ''),
      (4, 'lessons', exists (select 1 from coach_branches b
                               join venues v on v.id = b.venue_id and v.status <> 'closed'
                              where b.coach_id = c.id and b.active
                                and (p_venue_id is null or b.venue_id = p_venue_id)
                                and not exists (select 1 from coach_lesson_types ct
                                                  join lesson_types t on t.id = ct.lesson_type_id and t.is_active
                                                 where ct.coach_id = c.id and ct.venue_id = b.venue_id))),
      (5, 'hours', exists (select 1 from coach_branches b
                             join venues v on v.id = b.venue_id and v.status <> 'closed'
                            where b.coach_id = c.id and b.active
                              and (p_venue_id is null or b.venue_id = p_venue_id)
                              and not exists (select 1 from coach_hours h
                                               where h.coach_id = c.id and h.venue_id = b.venue_id))),
      (6, 'phone', nullif(btrim(coalesce(p.phone, '')), '') is null),
      (7, 'consent', c.public_accepted_at is null)
    ) as x(ord, code, is_missing)
   where c.id = p_coach_id
     and c.status <> 'retired'
     and x.is_missing
$coach_profile_missing_0460$;

comment on function app.coach_profile_missing(uuid, uuid) is
  '0460. Internal: what coach p_coach_id''s profile still lacks, in screen order: name (either language), photo, bio (both languages empty), lessons (an active branch where the coach teaches no active type), hours (an active branch with no weekly hours), phone (the account''s), consent (not accepted going public, C-22). p_venue_id judges lessons and hours at that branch only; NULL at every active, not-closed branch. {} for a retired or unknown coach.';

revoke all on function app.coach_profile_missing(uuid, uuid) from public, anon, authenticated;

-- ===========================================================================
-- 3. app.coach_register (service role: the coach-admin edge function)
-- ===========================================================================

-- Makes the account p_profile_id a coach at p_venue_id, named by nobody yet.
-- The edge function has no auth.uid(), so it names the actor, and the actor's
-- job at that branch is checked here: the owner anywhere, a manager (main or
-- second job, 0345) where they work.
create or replace function app.coach_register(p_profile_id uuid, p_venue_id uuid, p_actor_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $coach_register_0460$
declare
  v_actor   staff%rowtype;
  v_venue   uuid;
  v_c       coaches%rowtype;
  v_revived boolean := false;
  v_v       uuid;
begin
  select * into v_actor from staff s where s.id = p_actor_id and s.is_active;
  if not found or not ((v_actor.role || v_actor.extra_roles) && array['manager', 'owner']::staff_role[]) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if p_profile_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_profile_id';
  end if;
  select v.id into v_venue from venues v where v.id = p_venue_id and v.status <> 'closed';
  if v_venue is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_venue_id';
  end if;
  if v_actor.role <> 'owner'
     and not exists (select 1 from staff_venues sv
                      where sv.staff_id = v_actor.id and sv.venue_id = v_venue) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- As coach_promote (0290, DB-03): a deletion in flight is waited for.
  perform 1 from profiles p where p.id = p_profile_id and p.deleted_at is null for share;
  if not found then
    raise exception 'CUSTOMER_NOT_FOUND' using errcode = 'P0001';
  end if;
  -- An account of the team signs in to the staff area, not to coach mode.
  if exists (select 1 from staff s where s.id = p_profile_id) then
    raise exception 'STAFF_ACCOUNT' using errcode = 'P0001';
  end if;

  select * into v_c from coaches c where c.profile_id = p_profile_id;
  if found and v_c.status <> 'retired' then
    raise exception 'ALREADY_COACH' using errcode = 'P0001', detail = v_c.id::text;
  end if;
  if found then
    -- A retired coach comes back with the profile they had; going public is
    -- asked again (R61), and only this branch is active.
    perform app.lock_coach(v_c.id);
    update coaches
       set status = 'active', retired_at = null, public_accepted_at = null, updated_at = now()
     where id = v_c.id and status = 'retired'
    returning * into v_c;
    if v_c.id is null then
      raise exception 'ALREADY_COACH' using errcode = 'P0001';
    end if;
    v_revived := true;
    for v_v in select b.venue_id from coach_branches b
                where b.coach_id = v_c.id and b.active and b.venue_id <> v_venue
                order by b.venue_id loop
      perform set_config('app.venue_id', v_v::text, true);
      update coach_branches set active = false where coach_id = v_c.id and venue_id = v_v;
      delete from coach_hours where coach_id = v_c.id and venue_id = v_v;
    end loop;
  else
    begin
      insert into coaches (profile_id, display_name_en, display_name_ar, status, created_by_staff_id)
      values (p_profile_id, '', '', 'active', v_actor.id)
      returning * into v_c;
    exception when unique_violation then
      raise exception 'ALREADY_COACH' using errcode = 'P0001';
    end;
  end if;

  perform set_config('app.venue_id', v_venue::text, true);
  insert into coach_branches (coach_id, venue_id, active)
  values (v_c.id, v_venue, true)
  on conflict (coach_id, venue_id) do update set active = true;

  insert into audit_log (actor_id, actor_role, action, entity, entity_id, before, after)
  values (v_actor.id, v_actor.role::text, 'coaching.coach.register', 'coaches', v_c.id::text, null,
          jsonb_build_object('coach_id', v_c.id, 'profile_id', p_profile_id, 'venue_id', v_venue,
                             'revived', v_revived));
  return jsonb_build_object('coach_id', v_c.id, 'profile_id', p_profile_id, 'venue_id', v_venue,
                            'status', v_c.status, 'revived', v_revived);
end $coach_register_0460$;

comment on function app.coach_register(uuid, uuid, uuid) is
  '0460. Service role only (the coach-admin edge function, which names the actor): make the account p_profile_id a coach at branch p_venue_id with an empty profile the coach fills in, or bring a retired coach back with the profile they had, public_accepted_at cleared (R61) and only that branch active. FORBIDDEN unless p_actor_id is active staff: the owner, or a manager (main or second job) working at the branch; INVALID_ARGUMENT p_profile_id | p_venue_id (unknown or closed); CUSTOMER_NOT_FOUND; STAFF_ACCOUNT (an account of the team); ALREADY_COACH (detail the coach id). Audited coaching.coach.register under the actor. Returns {coach_id, profile_id, venue_id, status, revived}.';

revoke all on function app.coach_register(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function app.coach_register(uuid, uuid, uuid) to service_role;

-- Whose account an email is, for coach-admin's 409: the manager typed an email
-- that already has a sign-in, and decides from the name whether it is the same
-- person. Service role only: no session may ask this about any email.
create or replace function app.coach_account_by_email(p_email text) returns jsonb
language sql stable security definer set search_path = public as $coach_account_by_email_0460$
  select jsonb_build_object(
           'profile_id', p.id,
           'name', p.full_name,
           'is_staff', exists (select 1 from staff s where s.id = p.id),
           'coach_id', c.id,
           'coach_status', c.status)
    from auth.users u
    join profiles p on p.id = u.id and p.deleted_at is null
    left join coaches c on c.profile_id = p.id
   where lower(u.email) = lower(btrim(p_email))
   limit 1
$coach_account_by_email_0460$;

revoke all on function app.coach_account_by_email(text) from public, anon, authenticated;
grant execute on function app.coach_account_by_email(text) to service_role;

comment on function app.coach_account_by_email(text) is
  '0460. Service role only (the coach-admin edge function): the account an email signs in to, as {profile_id, name, is_staff, coach_id, coach_status}, or NULL. Asked only after createUser said the email is taken, so a manager can choose to make that account a coach.';

-- ===========================================================================
-- 4. The coach's own writes
-- ===========================================================================

-- The validation is coach_update's (0337); the club keeps the link name and
-- the order. One language of the name fills the other when that one is empty.
create or replace function app.coach_save_my_profile(p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $coach_save_my_profile_0460$
declare
  v_c       coaches%rowtype := app.coach_self();
  v_id      uuid := v_c.id;
  v_new     coaches;
  v_key     text;
  v_text    text;
  v_old_dir text;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_patch';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if not (v_key = any (array['display_name_en', 'display_name_ar', 'bio_en', 'bio_ar', 'photo_path', 'levels'])) then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = v_key;
    end if;
    if v_key <> 'levels' and jsonb_typeof(p_patch->v_key) not in ('string', 'null') then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = v_key;
    end if;
  end loop;

  perform app.lock_coach(v_id);
  select * into v_c from coaches c where c.id = v_id for update;
  if v_c.status = 'retired' then
    raise exception 'NOT_A_COACH' using errcode = 'P0001';
  end if;
  v_new := v_c;

  if p_patch ? 'display_name_en' or p_patch ? 'display_name_ar' then
    if p_patch ? 'display_name_en' then
      v_new.display_name_en := coalesce(app.safe_line(p_patch->>'display_name_en'), '');
    end if;
    if p_patch ? 'display_name_ar' then
      v_new.display_name_ar := coalesce(app.safe_line(p_patch->>'display_name_ar'), '');
    end if;
    v_new.display_name_en := coalesce(nullif(v_new.display_name_en, ''), v_new.display_name_ar);
    v_new.display_name_ar := coalesce(nullif(v_new.display_name_ar, ''), v_new.display_name_en);
    if char_length(v_new.display_name_en) not between 1 and 60 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'display_name_en';
    end if;
    if char_length(v_new.display_name_ar) not between 1 and 60 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'display_name_ar';
    end if;
    -- The share link was named before the coach was: name it now, once.
    if v_c.display_name_en = '' and v_c.slug ~ '^coach(-[0-9]+)?$' then
      v_new.slug := app.coach_slug_free(v_new.display_name_en, v_id);
    end if;
  end if;
  if p_patch ? 'bio_en' then
    v_new.bio_en := coalesce(app.safe_text(p_patch->>'bio_en'), '');
    if char_length(v_new.bio_en) > 1000 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'bio_en';
    end if;
  end if;
  if p_patch ? 'bio_ar' then
    v_new.bio_ar := coalesce(app.safe_text(p_patch->>'bio_ar'), '');
    if char_length(v_new.bio_ar) > 1000 then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'bio_ar';
    end if;
  end if;
  if p_patch ? 'photo_path' then
    v_text := nullif(btrim(coalesce(p_patch->>'photo_path', '')), '');
    -- R43, and only a photo this coach uploaded: a path naming another
    -- coach's photo would share its folder, and its purge.
    if v_text is distinct from v_c.photo_path
       and (not app.coach_photo_path_ok(v_text)
            or (v_text is not null
                and not exists (select 1 from storage.objects o
                                 where o.bucket_id = 'menu-media' and o.name = v_text
                                   and o.owner_id = auth.uid()::text))) then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'photo_path';
    end if;
    v_new.photo_path := v_text;
  end if;
  if p_patch ? 'levels' then
    if jsonb_typeof(p_patch->'levels') <> 'array'
       or exists (select 1 from jsonb_array_elements(p_patch->'levels') x
                   where jsonb_typeof(x) <> 'string'
                      or x #>> '{}' not in ('beginner', 'intermediate', 'advanced')) then
      raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'levels';
    end if;
    v_new.levels := array(select l.v
                            from unnest(array['beginner', 'intermediate', 'advanced']::text[])
                                 with ordinality l(v, o)
                           where exists (select 1 from jsonb_array_elements_text(p_patch->'levels') y(v)
                                          where y.v = l.v)
                           order by l.o);
  end if;

  update coaches
     set display_name_en = v_new.display_name_en,
         display_name_ar = v_new.display_name_ar,
         slug = v_new.slug,
         bio_en = v_new.bio_en,
         bio_ar = v_new.bio_ar,
         photo_path = v_new.photo_path,
         levels = v_new.levels,
         updated_at = now()
   where id = v_id
  returning * into v_new;

  -- 0290 (R43): a replaced photo's folder is queued for removal.
  v_old_dir := substring(v_c.photo_path from '^(coaches/[0-9a-f-]{36})/');
  if v_old_dir is not null
     and v_old_dir is distinct from substring(v_new.photo_path from '^(coaches/[0-9a-f-]{36})/') then
    insert into coach_photo_purges (coach_id, folder) values (v_id, v_old_dir);
  end if;

  perform app.write_audit('coaching.coach.update_self', 'coaches', v_id::text,
                          jsonb_build_object('display_name_en', v_c.display_name_en,
                                             'display_name_ar', v_c.display_name_ar,
                                             'photo_path', v_c.photo_path, 'levels', to_jsonb(v_c.levels),
                                             'bio_changed', false),
                          jsonb_build_object('display_name_en', v_new.display_name_en,
                                             'display_name_ar', v_new.display_name_ar,
                                             'photo_path', v_new.photo_path, 'levels', to_jsonb(v_new.levels),
                                             'bio_changed', v_new.bio_en is distinct from v_c.bio_en
                                                            or v_new.bio_ar is distinct from v_c.bio_ar));
  return jsonb_build_object(
    'coach_id', v_new.id,
    'display_name_en', v_new.display_name_en,
    'display_name_ar', v_new.display_name_ar,
    'bio_en', v_new.bio_en,
    'bio_ar', v_new.bio_ar,
    'photo_path', v_new.photo_path,
    'levels', to_jsonb(v_new.levels),
    'missing', to_jsonb(app.coach_profile_missing(v_id, null)));
end $coach_save_my_profile_0460$;

comment on function app.coach_save_my_profile(jsonb) is
  '0460 (amends C-7). Coach (app.coach_self first): save the caller''s own coach profile. p_patch holds any of display_name_en, display_name_ar (1..60; one of them empty takes the other), bio_en, bio_ar (<= 1000), photo_path (coaches/<fresh uuid>/<file> the caller uploaded, or null; R43), levels (beginner | intermediate | advanced; [] = every level); anything else, the link name and the order included, is INVALID_ARGUMENT with the key as detail. The first name also names the share link. A replaced photo''s folder is queued for removal. Audited coaching.coach.update_self. Returns the saved fields and missing (app.coach_profile_missing).';

revoke all on function app.coach_save_my_profile(jsonb) from public, anon;
grant execute on function app.coach_save_my_profile(jsonb) to authenticated;

-- What the coach teaches at one branch, picked from the branch's own list.
-- Never a price: a type linked here starts from the type's price, and a type
-- the owner priced for this coach is unlinked by the club only (R46: the
-- price would go with it).
create or replace function app.set_my_coach_lesson_types(p_venue_id uuid, p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = public as $set_my_coach_lesson_types_0460$
declare
  v_c       coaches%rowtype := app.coach_self();
  v_id      uuid := v_c.id;
  v_ids     uuid[];
  v_t       uuid;
  v_added   uuid[];
  v_removed uuid[];
begin
  if p_venue_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_venue_id';
  end if;
  if p_ids is null or array_position(p_ids, null) is not null or cardinality(p_ids) > 100 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001', detail = 'p_ids';
  end if;

  perform app.lock_coach(v_id);
  if not exists (select 1 from coach_branches b
                  where b.coach_id = v_id and b.venue_id = p_venue_id and b.active) then
    raise exception 'COACH_NOT_AT_BRANCH' using errcode = 'P0001';
  end if;
  v_ids := array(select distinct x from unnest(p_ids) x order by x);
  v_removed := array(select ct.lesson_type_id from coach_lesson_types ct
                      where ct.coach_id = v_id and ct.venue_id = p_venue_id
                        and not (ct.lesson_type_id = any (v_ids))
                      order by ct.lesson_type_id);
  v_added := array(select x from unnest(v_ids) x
                    where not exists (select 1 from coach_lesson_types ct
                                       where ct.coach_id = v_id and ct.lesson_type_id = x)
                    order by x);
  foreach v_t in array v_added loop
    if not exists (select 1 from lesson_types lt
                    where lt.id = v_t and lt.venue_id = p_venue_id and lt.is_active) then
      raise exception 'LESSON_TYPE_NOT_FOUND' using errcode = 'P0001', detail = v_t::text;
    end if;
  end loop;
  select cp.lesson_type_id into v_t from coach_prices cp
   where cp.coach_id = v_id and cp.lesson_type_id = any (v_removed)
   order by cp.lesson_type_id limit 1;
  if v_t is not null then
    raise exception 'LESSON_TYPE_LOCKED' using errcode = 'P0001', detail = v_t::text;
  end if;

  perform set_config('app.venue_id', p_venue_id::text, true);
  -- DB-04: a price that outlived an earlier unlink never comes back.
  delete from coach_prices where coach_id = v_id and lesson_type_id = any (v_added);
  delete from coach_lesson_types where coach_id = v_id and lesson_type_id = any (v_removed);
  insert into coach_lesson_types (coach_id, lesson_type_id, venue_id)
  select v_id, x, p_venue_id from unnest(v_added) x
  on conflict (coach_id, lesson_type_id) do nothing;

  if cardinality(v_added) > 0 or cardinality(v_removed) > 0 then
    perform app.write_audit('coaching.coach.types', 'coaches', v_id::text, null,
                            jsonb_build_object('venue_id', p_venue_id, 'added', to_jsonb(v_added),
                                               'removed', to_jsonb(v_removed), 'set_by', 'coach'));
  end if;
  return jsonb_build_object(
    'coach_id', v_id,
    'venue_id', p_venue_id,
    'lesson_type_ids', (select coalesce(jsonb_agg(ct.lesson_type_id order by ct.lesson_type_id), '[]'::jsonb)
                          from coach_lesson_types ct where ct.coach_id = v_id and ct.venue_id = p_venue_id),
    'missing', to_jsonb(app.coach_profile_missing(v_id, null)));
end $set_my_coach_lesson_types_0460$;

comment on function app.set_my_coach_lesson_types(uuid, uuid[]) is
  '0460 (amends C-7). Coach (app.coach_self first): the lesson types the caller teaches at branch p_venue_id, replaced by p_ids, picked from that branch''s active types (one already linked may stay whatever its state). Never sets a price. Under the coach lock: INVALID_ARGUMENT p_venue_id | p_ids; COACH_NOT_AT_BRANCH; LESSON_TYPE_NOT_FOUND (detail the id); LESSON_TYPE_LOCKED (detail the id: the owner set this coach''s own price for a type being dropped, R46). Lessons already made are untouched. Audited coaching.coach.types with set_by coach. Returns {coach_id, venue_id, lesson_type_ids, missing}.';

revoke all on function app.set_my_coach_lesson_types(uuid, uuid[]) from public, anon;
grant execute on function app.set_my_coach_lesson_types(uuid, uuid[]) to authenticated;

-- ===========================================================================
-- 5. app.coach_me (re-issued from 0282:288), app.coach_accept_public (0283:2084)
-- ===========================================================================

-- 0460: + levels, missing and type_options; everything else as 0282.
create or replace function app.coach_me() returns jsonb
language plpgsql stable security definer set search_path = public as $coach_me_0460$
declare
  v_c        coaches%rowtype := app.coach_of_caller();
  v_branches jsonb;
  v_types    jsonb;
  v_options  jsonb;
  v_adds     int;
  v_open     int;
  v_cap      int;
begin
  if v_c.id is null then
    return jsonb_build_object('coach', null, 'server_now', now());
  end if;
  if v_c.status = 'retired' then
    -- R45, C-25: the card and nothing else.
    return jsonb_build_object(
      'coach', jsonb_build_object('id', v_c.id, 'status', 'retired',
                                  'display_name_en', v_c.display_name_en,
                                  'display_name_ar', v_c.display_name_ar),
      'server_now', now());
  end if;

  -- Every branch, not closed, where the coach is active, whatever its
  -- switch: coach mode shows "Lessons are switched off at {branch}" rather
  -- than hiding (R45). open_private / open_private_cap are the R56 count and
  -- cap of that branch.
  select coalesce(jsonb_agg(jsonb_build_object(
           'venue_id', x.id,
           'name_en', x.name_en,
           'name_ar', x.name_ar,
           'timezone', x.tz,
           'coaching_enabled', x.enabled,
           'open_private', x.open_n,
           'open_private_cap', x.cap)
           order by x.name_en, x.id), '[]'::jsonb),
         coalesce(sum(x.open_n), 0)::int,
         min(x.cap)::int
    into v_branches, v_open, v_cap
    from (select v.id, v.name_en, v.name_ar,
                 coalesce(vs.timezone, v.timezone) as tz,
                 coalesce(vs.coaching_enabled, false) and v.is_active as enabled,
                 coalesce(vs.coach_max_open_private, 10) as cap,
                 (select count(*) from lessons l
                   where l.coach_id = v_c.id and l.venue_id = v.id and l.kind = 'private'
                     and l.booked_by_kind = 'coach' and l.status in ('held', 'scheduled')
                     and l.start_at > now())::int as open_n
            from coach_branches b
            join venues v on v.id = b.venue_id and v.status <> 'closed'
            left join venue_settings vs on vs.venue_id = v.id
           where b.coach_id = v_c.id and b.active) x;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id,
           'venue_id', t.venue_id,
           'kind', t.kind,
           'name_en', t.name_en,
           'name_ar', t.name_ar,
           'duration_min', t.duration_min,
           'max_places', t.max_places,
           'min_places', t.min_places,
           'sessions_count', t.sessions_count,
           'cutoff_hours', t.cutoff_hours,
           'price_iqd', app.lesson_price_for(v_c.id, t.id),
           'is_active', t.is_active)
           order by t.venue_id, t.sort_order, t.name_en, t.id), '[]'::jsonb)
    into v_types
    from coach_lesson_types ct
    join lesson_types t on t.id = ct.lesson_type_id
    join coach_branches b on b.coach_id = ct.coach_id and b.venue_id = t.venue_id and b.active
    join venues v on v.id = t.venue_id and v.status <> 'closed'
   where ct.coach_id = v_c.id;

  -- 0460: what the coach can pick from at their branches: every active type,
  -- and any already linked. locked: the owner set this coach's own price for
  -- it, so only the club unlinks it (set_my_coach_lesson_types).
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id,
           'venue_id', t.venue_id,
           'kind', t.kind,
           'name_en', t.name_en,
           'name_ar', t.name_ar,
           'duration_min', t.duration_min,
           'linked', ct.coach_id is not null,
           'locked', ct.coach_id is not null
                     and exists (select 1 from coach_prices cp
                                  where cp.coach_id = v_c.id and cp.lesson_type_id = t.id))
           order by t.venue_id, t.sort_order, t.name_en, t.id), '[]'::jsonb)
    into v_options
    from coach_branches b
    join venues v on v.id = b.venue_id and v.status <> 'closed'
    join lesson_types t on t.venue_id = b.venue_id
    left join coach_lesson_types ct on ct.coach_id = b.coach_id and ct.lesson_type_id = t.id
   where b.coach_id = v_c.id and b.active and (t.is_active or ct.coach_id is not null);

  -- CD-9: what the coach added in the last 24 hours, whatever became of it.
  select count(*) into v_adds
    from lesson_enrolments e
   where e.booked_by_kind = 'coach'
     and e.booked_by_profile_id = v_c.profile_id
     and e.created_at > now() - interval '24 hours';

  return jsonb_build_object(
    'coach', jsonb_build_object(
      'id', v_c.id,
      'status', v_c.status,
      'display_name_en', v_c.display_name_en,
      'display_name_ar', v_c.display_name_ar,
      'bio_en', v_c.bio_en,
      'bio_ar', v_c.bio_ar,
      'photo_path', v_c.photo_path,
      'levels', to_jsonb(v_c.levels),
      -- 0460: what the profile still lacks, across the coach's branches.
      'missing', to_jsonb(app.coach_profile_missing(v_c.id, null)),
      'type_options', v_options,
      'public_accepted', v_c.public_accepted_at is not null,
      'public_accepted_at', v_c.public_accepted_at,
      'branches', v_branches,
      'lesson_types', v_types,
      'adds_today', v_adds,
      'add_cap', 30,
      'private_open', coalesce(v_open, 0),
      'private_cap', v_cap),
    'server_now', now());
end $coach_me_0460$;

comment on function app.coach_me() is
  '0282 (db.md §4.6.1; X9, R45, R61, R81; publicByDesign), 0460 (levels, missing, type_options). Authenticated, never raises: {coach: null} for a caller who is not a coach; {coach: {id, status: retired, display_name_en, display_name_ar}} for a retired coach (C-25); else {coach: {id, status, display_name_* ('''' until the coach fills it in), bio_*, photo_path, levels, missing (app.coach_profile_missing over every branch), type_options: [{id, venue_id, kind, name_*, duration_min, linked, locked}] (the active types of the coach''s branches, and any linked; locked = the owner priced it for this coach), public_accepted, public_accepted_at, branches: [{venue_id, name_*, timezone, coaching_enabled, open_private, open_private_cap}], lesson_types: [{id, venue_id, kind, name_*, duration_min, max_places, min_places, sessions_count, cutoff_hours, price_iqd, is_active}], adds_today, add_cap: 30, private_open, private_cap}, server_now}. Branches are every not-closed branch where the coach is active, whatever its switch (R45); private_open sums them and private_cap is the lowest branch cap. Reads no coaching switch and no staff status (C-27). Never the profile''s phone.';

revoke all on function app.coach_me() from public, anon;
grant execute on function app.coach_me() to authenticated;

create or replace function app.coach_accept_public() returns jsonb
language plpgsql security definer set search_path = public as $coach_accept_public_0460$
declare
  v_c  coaches%rowtype := app.coach_self();
  v_id uuid := v_c.id;
  v_at timestamptz;
begin
  if v_c.public_accepted_at is not null then
    return jsonb_build_object('ok', true, 'duplicate', true, 'public_accepted_at', v_c.public_accepted_at);
  end if;
  -- 0460: a coach made with an email and a password starts with no name and no
  -- lessons; nothing is public until both are there. The code says which.
  if v_c.display_name_en = '' or v_c.display_name_ar = '' then
    raise exception 'COACH_PROFILE_INCOMPLETE' using errcode = 'P0001', detail = 'name';
  end if;
  if not exists (select 1 from coach_lesson_types ct
                   join coach_branches b on b.coach_id = ct.coach_id and b.venue_id = ct.venue_id and b.active
                  where ct.coach_id = v_id) then
    raise exception 'COACH_PROFILE_INCOMPLETE' using errcode = 'P0001', detail = 'lessons';
  end if;
  update coaches set public_accepted_at = now(), updated_at = now()
   where id = v_id and public_accepted_at is null
  returning public_accepted_at into v_at;
  if v_at is null then
    select c.public_accepted_at into v_at from coaches c where c.id = v_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'public_accepted_at', v_at);
  end if;
  perform app.write_audit('coaching.coach.accept_public', 'coaches', v_id::text, null,
                          jsonb_build_object('coach_id', v_id, 'public_accepted_at', v_at));
  return jsonb_build_object('ok', true, 'duplicate', false, 'public_accepted_at', v_at);
end $coach_accept_public_0460$;

comment on function app.coach_accept_public() is
  '0283 (db.md §4.7.5; C-22, R61), 0460 (COACH_PROFILE_INCOMPLETE). Coach (app.coach_self first): accept that the coach profile is public on the app and the website (coaches.public_accepted_at). Until then no public read or guest listing shows the coach; desk- and coach-booked lessons work. COACH_PROFILE_INCOMPLETE detail name | lessons while the coach has no name, or teaches nothing at any active branch. Already accepted: {ok: true, duplicate: true, public_accepted_at}. Audited coaching.coach.accept_public. Returns {ok, duplicate, public_accepted_at}.';

revoke all on function app.coach_accept_public() from public, anon;
grant execute on function app.coach_accept_public() to authenticated;

-- ===========================================================================
-- 6. The coach's own photo (storage)
-- ===========================================================================

-- The insert policy's one question: may the caller put this object here? A
-- coach (active or paused), a coaches/<fresh uuid>/<file> path in a folder
-- nothing is in yet, an image, and at most 10 uploads a day. Says nothing about anyone
-- else: a taken folder reads like a bad path.
create or replace function app.coach_photo_upload_ok(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $coach_photo_upload_ok_0460$
begin
  if p_name is null or (app.coach_self(false)).id is null
     or p_name !~* '\.(jpg|jpeg|png|webp)$' or not app.coach_photo_path_ok(p_name) then
    return false;
  end if;
  return not exists (select 1 from storage.objects o
                      where o.bucket_id = 'menu-media'
                        and o.name like substring(p_name from '^coaches/[0-9a-f-]{36}/') || '%')
     and (select count(*) from storage.objects o
           where o.bucket_id = 'menu-media' and o.name like 'coaches/%'
             and o.owner_id = auth.uid()::text
             and o.created_at > now() - interval '24 hours') < 10;
end $coach_photo_upload_ok_0460$;

comment on function app.coach_photo_upload_ok(text) is
  '0460 (R43). Read by the storage policy menu_media_coach_insert as the caller: true when the caller is a coach (not retired), p_name is coaches/<uuid>/<file> whose folder is no profile''s, no coach''s and empty, and the caller uploaded fewer than 10 coach photos in 24 hours. Never raises.';

revoke all on function app.coach_photo_upload_ok(text) from public, anon;
grant execute on function app.coach_photo_upload_ok(text) to authenticated;

-- Degrades to a NOTICE where the migration role may not touch storage.objects
-- (the 0278 shape): check storage.objects after a hosted push.
do $menu_media_coach_0460$
begin
  begin
    drop policy if exists menu_media_coach_insert on storage.objects;
    create policy menu_media_coach_insert on storage.objects as permissive for insert to authenticated
      with check (bucket_id = 'menu-media'
                  and (storage.foldername(name))[1] = 'coaches'
                  and app.coach_photo_upload_ok(name));
  exception when insufficient_privilege then
    raise notice 'cannot create menu_media_coach_insert as % - add it via Dashboard > Storage > Policies', current_user;
  end;
end $menu_media_coach_0460$;

-- ===========================================================================
-- 7. Every coach's sign-in carries the stamp
-- ===========================================================================
-- app_metadata.coach is how the phone knows, from the session alone, to open
-- the coach's app and to ask coach_me. It opens nothing on the server: every
-- coach RPC reads coaches. coach-admin sets it on the sign-in it makes; the
-- trigger covers the other ways in (coach_promote, an account merge that moves
-- the coach). It is never taken off: a retired coach's coach_me answers so, and
-- a coach who comes back has it already.
create or replace function app.coach_stamp_sign_in() returns trigger
language plpgsql security definer set search_path = public as $coach_stamp_sign_in_0460$
begin
  update auth.users u
     set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || '{"coach": true}'::jsonb
   where u.id = new.profile_id
     and coalesce(u.raw_app_meta_data->>'coach', '') <> 'true';
  return null;
end $coach_stamp_sign_in_0460$;
revoke all on function app.coach_stamp_sign_in() from public, anon, authenticated;

drop trigger if exists coaches_stamp_sign_in on coaches;
create trigger coaches_stamp_sign_in
  after insert or update of profile_id on coaches
  for each row execute function app.coach_stamp_sign_in();

-- The coaches made before this, the retired ones too.
do $stamp_coaches_0460$
begin
  update auth.users u
     set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || '{"coach": true}'::jsonb
   where u.id in (select c.profile_id from coaches c where c.profile_id is not null)
     and coalesce(u.raw_app_meta_data->>'coach', '') <> 'true';
end $stamp_coaches_0460$;
