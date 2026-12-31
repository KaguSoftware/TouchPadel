/**
 * 0461 coach_students: a coach adds a student by hand, and a lesson typed for a number with no
 * account reaches the account made later.
 *
 * One rolled-back transaction (coaching-core-harness.ts). An account proves its number the way the
 * app does it: auth.users.phone with phone_confirmed_at set, whose trigger runs
 * app.phone_claim_internal.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { stackAvailable } from './helpers';
import { COACHING_SHAPES, missingKeys } from '../../core/src/coaching/shapes';
import { dockerReachable, scenario, X, type Results } from './stores-harness';
import { at, code, data, E, FROM, R, SETUP } from './coaching-core-harness';

const up = await stackAvailable();
const docker = up && dockerReachable();

type Json = Record<string, unknown>;

/** The coach books a private lesson for a typed student, `days` from now. */
const BOOK = (label: string, name: string, phone: string | null, days: number, saved: string | null = null) =>
  E(
    label,
    'gc',
    `select app.coach_book_private({{p1}}::uuid, {{v}}::uuid, ${at(days)}, '${name}', ${phone === null ? 'null' : `'${phone}'`}, 1,
       'c461-${label}', '{}', '{}', ${saved === null ? 'null' : `{{${saved}}}::uuid`})`,
  );
const CONFIRM = (guest: string, digits: string) =>
  X(`update auth.users set phone = '${digits}', phone_confirmed_at = now() where id = {{${guest}}}::uuid`);
const PLACE = (label: string, key: string) =>
  R(
    label,
    `select jsonb_build_object('mine', e.guest_id = {{late}}::uuid, 'guest', e.guest_id, 'confirmed', e.link_confirmed_at is not null,
                               'declined', e.link_declined_at is not null)
       from lesson_enrolments e where e.idempotency_key = 'c461-${key}'`,
  );

const BODY: string[] = [
  SETUP,
  `select pg_temp.branch('v');`,
  `select pg_temp.guest('gc');`,
  `select pg_temp.guest('plain');`,
  `select pg_temp.guest('late', '{"phone": null}');`,
  `select pg_temp.guest('known', '{"phone": "+9647712220002", "verified": "9647712220002"}');`,
  `select pg_temp.coach('coach', 'gc');`,
  `select pg_temp.lt('p1', 'private');`,
  `select pg_temp.teach('coach', 'p1');`,

  // ── the coach's list ────────────────────────────────────────────────────
  E('add_plain', 'plain', `select app.coach_student_add('Ali', null)`),
  E('add_blank', 'gc', `select app.coach_student_add(' ', null)`),
  E('add_bad_phone', 'gc', `select app.coach_student_add('Ali', '12')`),
  E('add_name', 'gc', `select app.coach_student_add('Only Name', null)`),
  E('add_new', 'gc', `select app.coach_student_add('Hana', '0771 222 0009')`),
  E('add_known', 'gc', `select app.coach_student_add('Known One', '07712220002')`),
  E('add_twice', 'gc', `select app.coach_student_add('Hana K', '+9647712220009')`),
  FROM('hana', 'add_new', 'key'),
  FROM('named', 'add_name', 'key'),
  BOOK('from_list', 'Hana K', null, 6, 'hana'),
  BOOK('from_name_only', 'Only Name', null, 7, 'named'),

  // ── lessons typed with a number nobody has an account for ───────────────
  BOOK('past', 'Late One', '07712220001', 2),
  BOOK('next', 'Late One', '+964 771 222 0001', 3),
  BOOK('declined', 'Somebody', '07712220002', 4),
  X(`update lessons set status = 'completed', completed_at = now(), start_at = now() - interval '3 days',
            end_at = now() - interval '3 days' + interval '1 hour'
      where id = (select lesson_id from lesson_enrolments where idempotency_key = 'c461-past')`),
  FROM('dec_e', 'declined', 'enrolment_id'),
  E('not_me', 'known', `select app.lesson_link_confirm({{dec_e}}::uuid, false)`),
  E('list_before', 'gc', `select app.my_coach_students()`),
  E('mine_before', 'late', `select app.my_lessons('past')`),

  // ── the number gets its account ─────────────────────────────────────────
  // Another place in a lesson the person will already hold: that one row is refused.
  X(`insert into lesson_enrolments (venue_id, lesson_id, guest_id, booked_by_kind, booked_by_profile_id, link_confirmed_at,
                                    price_iqd, payment_mode, status, guest_name, guest_phone, idempotency_key, created_at)
     select venue_id, lesson_id, null, 'coach', {{gc}}::uuid, null, 0, 'desk', 'booked', 'Twice', '07712220001', 'c461-clash',
            now() + interval '1 second'
       from lesson_enrolments where idempotency_key = 'c461-past'`),
  CONFIRM('late', '9647712220001'),
  PLACE('p_past', 'past'),
  PLACE('p_next', 'next'),
  PLACE('p_clash', 'clash'),
  PLACE('p_declined', 'declined'),
  E('mine_past', 'late', `select app.my_lessons('past')`),
  E('mine_next', 'late', `select app.my_lessons('upcoming')`),
  R('claim', `select to_jsonb(p.phone_key) from profiles p where p.id = {{late}}::uuid`),
  CONFIRM('known', '9647712220003'),
  CONFIRM('known', '9647712220002'),
  PLACE('p_declined_again', 'declined'),
  E('list_after', 'gc', `select app.my_coach_students()`),
  E('staff_list', 'desk', `select app.coach_students_list({{coach}}::uuid, {{v}}::uuid)`),
  E('dir', 'desk', `select app.coach_directory({{v}}::uuid)`),
  E('remove', 'gc', `select app.coach_student_remove({{named}}::uuid)`),
  E('remove_again', 'gc', `select app.coach_student_remove({{named}}::uuid)`),
  E('remove_foreign', 'gc', `select app.coach_student_remove({{gc}}::uuid)`),
  X(`update coach_students set created_at = now() - interval '366 days' where id = {{hana}}::uuid`),
  R('purge', `select to_jsonb(app.lesson_typed_purge())`),
  R('purged', `select jsonb_build_object('phone', phone, 'name', name) from coach_students where id = {{hana}}::uuid`),
  // The coach leaves: their typed list goes with them.
  E('coach_leaves', 'gc', `select app.delete_my_account('DELETE')`),
  R('list_gone', `select to_jsonb(count(*)) from coach_students s where s.coach_id = {{coach}}::uuid`),
];

describe.skipIf(!docker)('0461 coach students, one transaction', () => {
  let r: Results;
  beforeAll(() => {
    r = scenario('c461', BODY);
  });
  const students = (label: string) => data<{ students: Json[] }>(r, label).students;

  it('adds a student with a name alone, or with a number, whether or not it has an account', () => {
    expect(code(r, 'add_plain')).toBe('NOT_A_COACH');
    expect(code(r, 'add_blank')).toBe('INVALID_ARGUMENT:p_name');
    expect(code(r, 'add_bad_phone')).toBe('INVALID_ARGUMENT:p_phone');
    expect(data(r, 'add_name')).toMatchObject({ has_phone: false, duplicate: false });
    const { key: a, ...unknown } = data<Json>(r, 'add_new');
    const { key: b, ...known } = data<Json>(r, 'add_known');
    expect(a).not.toBe(b);
    expect({ ...unknown, name: 0 }).toEqual({ ...known, name: 0 });
    expect(data(r, 'add_twice')).toMatchObject({ key: a, name: 'Hana K', duplicate: true });
  });

  it('books from the list, and asks for a number when the list has none', () => {
    expect(data(r, 'from_list')).toMatchObject({ duplicate: false });
    expect(code(r, 'from_name_only')).toBe('INVALID_ARGUMENT:p_saved_student');
  });

  it('gives a new account the lessons typed with its number, past and upcoming, already confirmed', () => {
    expect(data(r, 'mine_before')).toEqual([]);
    expect(data(r, 'p_past')).toMatchObject({ mine: true, confirmed: true });
    expect(data(r, 'p_next')).toMatchObject({ mine: true, confirmed: true });
    expect(data<Json[]>(r, 'mine_past')).toHaveLength(1);
    const next = data<Json[]>(r, 'mine_next');
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ confirm_needed: false });
  });

  it('leaves a place it cannot link as typed, and the sign-up still goes through', () => {
    expect(data(r, 'p_clash')).toMatchObject({ guest: null, confirmed: false });
    expect(data(r, 'claim')).toBe('7712220001');
  });

  it('never links a place somebody answered "Not me" to', () => {
    expect(data(r, 'p_declined')).toMatchObject({ guest: null, declined: true });
    expect(data(r, 'p_declined_again')).toMatchObject({ guest: null, declined: true });
  });

  it('never tells the coach that a number has an account', () => {
    // Hana, the name-only student, the known number and the late one: a row each.
    expect(students('list_after')).toHaveLength(4);
    const text = JSON.stringify(data(r, 'list_after'));
    expect(text).not.toMatch(/phone|profile|customer|771222/);
    expect(students('list_before')).toHaveLength(4);
  });

  it('counts the same people for the club, by account', () => {
    const list = students('staff_list');
    const dir = data<{ coaches: Json[] }>(r, 'dir').coaches[0]!;
    expect(dir.students).toBe(list.length);
    expect(list.filter((s) => s.customer_id).length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(list)).not.toMatch(/phone|771222/);
  });

  it('removes a hand-added student, and forgets a number after a year', () => {
    expect(data(r, 'remove')).toEqual({ removed: true, duplicate: false });
    expect(data(r, 'remove_again')).toEqual({ removed: true, duplicate: true });
    expect(code(r, 'remove_foreign')).toBe('INVALID_ARGUMENT:p_id');
    expect(data(r, 'purged')).toEqual({ phone: null, name: 'Hana K' });
  });

  it('answers with the keys the apps read (@touch/core coaching shapes)', () => {
    expect(missingKeys(data(r, 'list_before'), COACHING_SHAPES.my_coach_students)).toEqual([]);
    expect(missingKeys(data(r, 'add_new'), COACHING_SHAPES.coach_student_add)).toEqual([]);
    expect(missingKeys(data(r, 'staff_list'), COACHING_SHAPES.coach_students_list)).toEqual([]);
  });

  it('takes the typed list away with the coach’s account', () => {
    expect(data(r, 'coach_leaves')).toMatchObject({ deleted: true });
    expect(data(r, 'list_gone')).toBe(0);
  });
});
