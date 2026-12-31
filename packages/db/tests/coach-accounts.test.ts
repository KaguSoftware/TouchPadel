/**
 * 0460 coach_accounts + 0462 coach_directory: a coach is made with an email and a password, starts
 * with an empty profile, fills it in from the phone, and the club sees what is still missing.
 *
 * One rolled-back transaction (coaching-core-harness.ts). The account itself (auth.users) is the
 * coach-admin edge function's; here it is a planted guest, as coach_register finds it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { stackAvailable } from './helpers';
import { COACHING_SHAPES, missingKeys } from '../../core/src/coaching/shapes';
import { dockerReachable, scenario, X, type Results } from './stores-harness';
import { code, data, E, FROM, K, R, SETUP } from './coaching-core-harness';

const up = await stackAvailable();
const docker = up && dockerReachable();

type Json = Record<string, unknown>;

const REG = (label: string, profile: string, actor: string, venue = 'v') =>
  `select pg_temp.e('${label}', null, $q$select app.coach_register({{${profile}}}::uuid, {{${venue}}}::uuid, {{${actor}}}::uuid)$q$);`;

const STAMP = (label: string, who: string) =>
  R(label, `select coalesce(u.raw_app_meta_data->'coach', 'null'::jsonb) from auth.users u where u.id = {{${who}}}`);

const PHOTO = "'coaches/' || {{folder}} || '/me.jpg'";

const BODY: string[] = [
  SETUP,
  `select pg_temp.branch('v');`,
  `select pg_temp.branch('w', true, false);`,
  `select pg_temp.guest('gc', '{"phone": null}');`,
  `select pg_temp.guest('gd');`,
  `select pg_temp.guest('plain');`,
  `select pg_temp.guest('moved');`,
  `select pg_temp.lt('p1', 'private');`,
  `select pg_temp.lt('p2', 'group');`,
  `select pg_temp.lt('off', 'private', 'v', '{"is_active": false}');`,
  `select pg_temp.lt('other', 'private', 'w');`,
  K('folder', 'select gen_random_uuid()'),

  // ── who may make a coach ────────────────────────────────────────────────
  REG('by_desk', 'gc', 'desk'),
  REG('by_guest', 'gc', 'plain'),
  REG('elsewhere', 'gc', 'manager', 'w'),
  REG('team', 'desk', 'manager'),
  REG('made', 'gc', 'manager'),
  REG('again', 'gc', 'manager'),
  FROM('coach', 'made', 'coach_id'),
  REG('by_owner', 'gd', 'owner', 'w'),
  E('no_client', 'manager', `select app.coach_me()`),

  // ── the empty profile ───────────────────────────────────────────────────
  E('me_new', 'gc', `select app.coach_me()`),
  E('dir_new', 'desk', `select app.coach_directory({{v}}::uuid)`),
  E('public_new', null, `select app.coaching_public({{v}}::uuid)`),
  E('accept_unnamed', 'gc', `select app.coach_accept_public()`),

  // ── the coach fills it in ───────────────────────────────────────────────
  E('not_coach', 'plain', `select app.coach_save_my_profile('{"display_name_en": "X"}')`),
  E('name_blank', 'gc', `select app.coach_save_my_profile('{"display_name_en": "  "}')`),
  E('key_bad', 'gc', `select app.coach_save_my_profile('{"slug": "me"}')`),
  E('name', 'gc', `select app.coach_save_my_profile('{"display_name_en": "Sara Ali", "bio_ar": "مدربة", "levels": ["advanced", "beginner"]}')`),
  E('slug', null, `select to_jsonb(app.coach_id_for_slug('sara-ali'))`),
  R('slug_row', `select to_jsonb(slug) from coaches where id = {{coach}}::uuid`),
  E('accept_no_lessons', 'gc', `select app.coach_accept_public()`),
  E('photo_foreign', 'gc', `select app.coach_save_my_profile(jsonb_build_object('photo_path', ${PHOTO}))`),
  E('upload_coach', 'gc', `select to_jsonb(app.coach_photo_upload_ok(${PHOTO}))`),
  E('upload_guest', 'plain', `select to_jsonb(app.coach_photo_upload_ok(${PHOTO}))`),
  E('upload_video', 'gc', `select to_jsonb(app.coach_photo_upload_ok('coaches/' || {{folder}} || '/me.mp4'))`),
  X(`insert into storage.objects (bucket_id, name, owner_id) values ('menu-media', ${PHOTO}, {{gc}})`),
  E('upload_taken', 'gc', `select to_jsonb(app.coach_photo_upload_ok('coaches/' || {{folder}} || '/two.jpg'))`),
  E('photo', 'gc', `select app.coach_save_my_profile(jsonb_build_object('photo_path', ${PHOTO}))`),
  E('types_off', 'gc', `select app.set_my_coach_lesson_types({{v}}::uuid, array[{{off}}::uuid])`),
  E('types_elsewhere', 'gc', `select app.set_my_coach_lesson_types({{w}}::uuid, array[{{other}}::uuid])`),
  E('types', 'gc', `select app.set_my_coach_lesson_types({{v}}::uuid, array[{{p1}}, {{p2}}]::uuid[])`),
  X(`insert into coach_prices (coach_id, lesson_type_id, venue_id, price_iqd)
     select {{coach}}::uuid, {{p2}}::uuid, {{v}}::uuid, 20000`),
  E('types_locked', 'gc', `select app.set_my_coach_lesson_types({{v}}::uuid, array[{{p1}}]::uuid[])`),
  E('types_less', 'gc', `select app.set_my_coach_lesson_types({{v}}::uuid, array[{{p2}}]::uuid[])`),
  E('hours', 'gc', `select app.set_my_coach_hours({{v}}::uuid, '[{"weekday": 1, "start_time": "10:00", "end_time": "14:00"}]')`),
  E('me_mid', 'gc', `select app.coach_me()`),
  E('accept', 'gc', `select app.coach_accept_public()`),
  E('dir_done', 'manager', `select app.coach_directory({{v}}::uuid)`),
  E('dir_guest', 'plain', `select app.coach_directory({{v}}::uuid)`),
  E('dir_elsewhere', 'desk', `select app.coach_directory({{w}}::uuid)`),
  E('owed_desk', 'desk', `select app.report_coach_owed(null)`),
  R('audit', `select jsonb_agg(distinct action) from audit_log where entity = 'coaches' and entity_id = {{coach}}`),

  // ── a retired coach comes back ──────────────────────────────────────────
  X(`update coaches set status = 'retired', retired_at = now() where id = {{coach}}::uuid`),
  REG('revived', 'gc', 'owner'),
  E('me_back', 'gc', `select app.coach_me()`),

  // ── the sign-in's stamp, whatever made the coach ────────────────────────
  STAMP('stamp_made', 'gc'),
  STAMP('stamp_before', 'plain'),
  E('promoted', 'manager', `select app.coach_promote({{plain}}::uuid, 'Lina', 'لينا', '', '', null, array[{{v}}]::uuid[])`),
  STAMP('stamp_promoted', 'plain'),
  // What an account merge does: the coach moves to the account that stays.
  X(`update coaches set profile_id = {{moved}} where profile_id = {{plain}}`),
  STAMP('stamp_moved', 'moved'),
];

describe.skipIf(!docker)('0460 coach accounts, one transaction', () => {
  let r: Results;
  beforeAll(() => {
    r = scenario('c460', BODY);
  });
  const me = (label: string) => data<{ coach: Json }>(r, label).coach;
  const row = (label: string) =>
    data<{ coaches: Json[] }>(r, label).coaches.find((c) => c.coach_id === data<Json>(r, 'made').coach_id)!;

  it('lets a manager at the branch and the owner make a coach, nobody else', () => {
    expect(code(r, 'by_desk')).toBe('FORBIDDEN');
    expect(code(r, 'by_guest')).toBe('FORBIDDEN');
    expect(code(r, 'elsewhere')).toBe('FORBIDDEN');
    expect(code(r, 'team')).toBe('STAFF_ACCOUNT');
    expect(data(r, 'made')).toMatchObject({ status: 'active', revived: false });
    expect(code(r, 'again')).toBe(`ALREADY_COACH:${data<Json>(r, 'made').coach_id}`);
    expect(data(r, 'by_owner')).toMatchObject({ status: 'active' });
  });

  it('stamps the sign-in of every coach, so the phone opens the coach’s app', () => {
    expect(data(r, 'stamp_made')).toBe(true);
    expect(data(r, 'stamp_before')).toBeNull();
    expect(data(r, 'promoted')).toMatchObject({ status: 'active' });
    expect(data(r, 'stamp_promoted')).toBe(true);
    expect(data(r, 'stamp_moved')).toBe(true);
  });

  it('starts empty, hidden from guests, and says everything that is missing', () => {
    expect(me('me_new')).toMatchObject({ display_name_en: '', display_name_ar: '', lesson_types: [] });
    expect(me('me_new').missing).toEqual(['name', 'photo', 'bio', 'lessons', 'hours', 'phone', 'consent']);
    expect((me('me_new').type_options as Json[]).map((t) => t.linked)).toEqual([false, false]);
    expect(row('dir_new').missing).toEqual(['name', 'photo', 'bio', 'lessons', 'hours', 'phone', 'consent']);
    expect(data(r, 'dir_new')).toMatchObject({ coach_count: 1, incomplete_count: 1 });
    expect(data<{ coaches: Json[] }>(r, 'public_new').coaches).toEqual([]);
  });

  it('goes public only with a name and a lesson', () => {
    expect(code(r, 'accept_unnamed')).toBe('COACH_PROFILE_INCOMPLETE:name');
    expect(code(r, 'accept_no_lessons')).toBe('COACH_PROFILE_INCOMPLETE:lessons');
    expect(data(r, 'accept')).toMatchObject({ ok: true, duplicate: false });
  });

  it('saves the coach’s own fields: one name fills both, the link follows the first name', () => {
    expect(code(r, 'not_coach')).toBe('NOT_A_COACH');
    expect(code(r, 'name_blank')).toBe('INVALID_ARGUMENT:display_name_en');
    expect(code(r, 'key_bad')).toBe('INVALID_ARGUMENT:slug');
    expect(data(r, 'name')).toMatchObject({
      display_name_en: 'Sara Ali',
      display_name_ar: 'Sara Ali',
      bio_ar: 'مدربة',
      levels: ['beginner', 'advanced'],
    });
    expect(data(r, 'slug_row')).toMatch(/^sara-ali(-\d+)?$/);
  });

  it('takes only a photo the coach uploaded, into an empty folder', () => {
    expect(code(r, 'photo_foreign')).toBe('INVALID_ARGUMENT:photo_path');
    expect(data(r, 'upload_coach')).toBe(true);
    expect(data(r, 'upload_guest')).toBe(false);
    expect(data(r, 'upload_video')).toBe(false);
    expect(data(r, 'upload_taken')).toBe(false);
    expect(data<Json>(r, 'photo').photo_path).toMatch(/^coaches\/[0-9a-f-]{36}\/me\.jpg$/);
  });

  it('lets the coach pick lessons, but never drop one the owner priced', () => {
    expect(code(r, 'types_off')).toMatch(/^LESSON_TYPE_NOT_FOUND:/);
    expect(code(r, 'types_elsewhere')).toBe('COACH_NOT_AT_BRANCH');
    expect(data<Json>(r, 'types').lesson_type_ids).toHaveLength(2);
    expect(code(r, 'types_locked')).toMatch(/^LESSON_TYPE_LOCKED:/);
    expect(data<Json>(r, 'types_less').lesson_type_ids).toHaveLength(1);
    const options = me('me_mid').type_options as Json[];
    expect(options.find((t) => t.locked)).toMatchObject({ linked: true });
    expect(options.filter((t) => !t.linked)).toHaveLength(1);
  });

  it('clears the warnings as the profile fills up', () => {
    expect(me('me_mid').missing).toEqual(['phone', 'consent']);
    expect(row('dir_done').missing).toEqual(['phone']);
    expect(row('dir_done')).toMatchObject({ display_name_en: 'Sara Ali', students: 0, public_accepted: true });
  });

  it('shows the desk the coaches but never the money', () => {
    expect(code(r, 'dir_guest')).toBe('FORBIDDEN');
    expect(code(r, 'dir_elsewhere')).toBe('FORBIDDEN');
    expect(code(r, 'owed_desk')).toBe('FORBIDDEN');
    expect(JSON.stringify(data(r, 'dir_done'))).not.toMatch(/_iqd|"phone":|profile_id/);
  });

  it('records who made the coach and what the coach changed', () => {
    expect(data(r, 'audit')).toEqual(
      expect.arrayContaining(['coaching.coach.register', 'coaching.coach.update_self', 'coaching.coach.types']),
    );
  });

  it('brings a retired coach back with their profile, and asks the consent again', () => {
    expect(data(r, 'revived')).toMatchObject({ status: 'active', revived: true });
    expect(me('me_back')).toMatchObject({ display_name_en: 'Sara Ali', public_accepted: false });
  });

  it('answers with the keys the apps read (@touch/core coaching shapes)', () => {
    expect(missingKeys(data(r, 'me_new'), COACHING_SHAPES.coach_me)).toEqual([]);
    expect(missingKeys(data(r, 'me_mid'), COACHING_SHAPES.coach_me)).toEqual([]);
    expect(missingKeys(data(r, 'dir_new'), COACHING_SHAPES.coach_directory)).toEqual([]);
    expect(missingKeys(data(r, 'dir_done'), COACHING_SHAPES.coach_directory)).toEqual([]);
  });
});
