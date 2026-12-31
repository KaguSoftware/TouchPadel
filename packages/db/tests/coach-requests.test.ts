/**
 * 0463 lesson_requests: a player asks for one of a coach's free times, the coach says yes or no, and
 * only a yes takes a court.
 *
 * One rolled-back transaction (coaching-core-harness.ts), two courts. Pushes are read from
 * notification_outbox; the nudge to send-push is stubbed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { stackAvailable } from './helpers';
import { COACHING_SHAPES, missingKeys } from '../../core/src/coaching/shapes';
import { dockerReachable, scenario, X, type Results } from './stores-harness';
import { at, code, data, E, FROM, R, SETUP } from './coaching-core-harness';

const up = await stackAvailable();
const docker = up && dockerReachable();

type Json = Record<string, unknown>;

/** `who` asks coach `coach` for p1 at `days`/`hours`. Key and label are the same. */
const ASK = (label: string, who: string, days: number, hours = 0, o: { coach?: string; price?: number; key?: string } = {}) =>
  E(
    label,
    who,
    `select app.lesson_request_create({{${o.coach ?? 'coach'}}}::uuid, {{p1}}::uuid, ${at(days, hours)}, 2, array['Friend'], ${o.price ?? 30000}, 'c463-${o.key ?? label}')`,
  );
const ANSWER = (label: string, request: string, yes: boolean, who = 'gc') =>
  E(label, who, `select app.coach_answer_request({{${request}}}::uuid, ${yes})`);
const REQ = (name: string, label = name) => FROM(name, label, 'request_id');
const STATUS = (label: string, request: string) =>
  R(label, `select to_jsonb(q.status) from lesson_requests q where q.id = {{${request}}}::uuid`);
const PUSHES = (label: string, who: string) =>
  R(
    label,
    `select coalesce(jsonb_agg(jsonb_build_object('key', o.payload->>'title_key', 'route', o.payload->>'route', 'kind', o.kind,
                                                  'id', o.payload->>'id') order by o.id), '[]')
       from notification_outbox o where o.profile_id = {{${who}}}::uuid`,
  );

const BODY: string[] = [
  SETUP,
  `create or replace function app.push_nudge() returns void language sql as 'select null::void';`,
  `select pg_temp.branch('v');`,
  ...['gc', 'gd', 'a', 'b', 'c'].map((g) => `select pg_temp.guest('${g}');`),
  X(`update profiles set expo_push_token = 'ExponentPushToken[' || left(replace(id::text, '-', ''), 20) || ']'
      where id in ({{gc}}::uuid, {{a}}::uuid, {{b}}::uuid)`),
  `select pg_temp.coach('coach', 'gc');`,
  `select pg_temp.coach('coach2', 'gd');`,
  `select pg_temp.lt('p1', 'private');`,
  `select pg_temp.teach('coach', 'p1');`,
  `select pg_temp.teach('coach2', 'p1');`,

  // ── asking ──────────────────────────────────────────────────────────────
  ASK('ask', 'a', 2),
  REQ('ask'),
  ASK('ask_replay', 'a', 2, 0, { key: 'ask' }),
  ASK('ask_again', 'a', 2),
  ASK('ask_price', 'a', 2, 3, { price: 1 }),
  ASK('ask_self', 'gc', 2, 3),
  ASK('ask_b', 'b', 2),
  REQ('ask_b'),
  ASK('ask_a_other', 'a', 2, 0, { coach: 'coach2' }),
  REQ('ask_a_other'),
  R('held_nothing', `select to_jsonb((select count(*) from reservations r where r.venue_id = {{v}}::uuid)
                                   + (select count(*) from lessons l where l.venue_id = {{v}}::uuid))`),
  E('coach_list', 'gc', `select app.coach_requests()`),
  E('not_coach', 'a', `select app.coach_requests()`),
  ANSWER('foreign', 'ask', true, 'gd'),
  PUSHES('push_coach', 'gc'),

  // ── yes ─────────────────────────────────────────────────────────────────
  X(`update lesson_types set price_iqd = 45000 where id = {{p1}}::uuid`),
  ANSWER('yes', 'ask', true),
  ANSWER('yes_again', 'ask', true),
  ANSWER('then_no', 'ask', false),
  X(`update lesson_types set price_iqd = 30000 where id = {{p1}}::uuid`),
  FROM('lesson', 'yes', 'lesson_id'),
  R('lesson_state', `select pg_temp.lesson_state({{lesson}}::uuid)`),
  R('place', `select to_jsonb(e) from lesson_enrolments e where e.lesson_id = {{lesson}}::uuid`),
  STATUS('st_b', 'ask_b'),
  STATUS('st_a_other', 'ask_a_other'),
  E('mine', 'a', `select app.my_lesson_requests()`),
  E('lessons', 'a', `select app.my_lessons('upcoming')`),
  ASK('ask_busy', 'b', 2),
  // The coach asks another coach: not while they teach, otherwise like anyone.
  ASK('coach_teaching', 'gc', 2, 0, { coach: 'coach2' }),
  ASK('coach_hires', 'gc', 20, 0, { coach: 'coach2' }),
  PUSHES('push_a', 'a'),
  PUSHES('push_b', 'b'),

  // ── no, and taking it back ──────────────────────────────────────────────
  ASK('ask_no', 'a', 3),
  REQ('ask_no'),
  ANSWER('no', 'ask_no', false),
  ANSWER('no_then_yes', 'ask_no', true),
  ASK('ask_back', 'a', 4),
  REQ('ask_back'),
  E('back_foreign', 'b', `select app.lesson_request_withdraw({{ask_back}}::uuid)`),
  E('back', 'a', `select app.lesson_request_withdraw({{ask_back}}::uuid)`),
  E('back_again', 'a', `select app.lesson_request_withdraw({{ask_back}}::uuid)`),
  ANSWER('yes_after_back', 'ask_back', true),

  // ── a yes with every court gone ─────────────────────────────────────────
  ASK('ask_full', 'b', 5),
  REQ('ask_full'),
  `select pg_temp.booking('v_c1', ${at(5)});`,
  `select pg_temp.booking('v_c2', ${at(5)});`,
  ANSWER('full', 'ask_full', true),
  ASK('ask_no_court', 'a', 5),

  // ── a yes the coach must put right first ────────────────────────────────
  ASK('ask_off', 'b', 6),
  REQ('ask_off'),
  X(`update coaches set status = 'paused' where id = {{coach}}::uuid`),
  ANSWER('paused', 'ask_off', true),
  STATUS('st_paused', 'ask_off'),
  X(`update coaches set status = 'active' where id = {{coach}}::uuid`),

  // ── time runs out, or the coach fills up another way ────────────────────
  X(`update lesson_requests set expires_at = now() - interval '1 minute' where id = {{ask_off}}::uuid`),
  ANSWER('too_late', 'ask_off', true),
  ASK('ask_sweep', 'b', 7),
  REQ('ask_sweep'),
  X(`update lesson_requests set expires_at = now() - interval '1 minute' where id = {{ask_sweep}}::uuid`),
  ASK('ask_taken', 'b', 8),
  REQ('ask_taken'),
  E('coach_books', 'gc', `select app.coach_book_private({{p1}}::uuid, {{v}}::uuid, ${at(8)}, 'Typed', '07712229999', 1, 'c463-own')`),
  R('swept', `select to_jsonb(app.lesson_request_sweep())`),
  STATUS('st_sweep', 'ask_sweep'),
  STATUS('st_taken', 'ask_taken'),
  R('sweep_whole', `select app.lesson_sweep()`),

  // ── caps, the switch, a deleted account ─────────────────────────────────
  ASK('cap1', 'c', 10),
  ASK('cap2', 'c', 11),
  ASK('cap3', 'c', 12),
  ASK('cap4', 'c', 13),
  E('switch_manager', 'manager', `select app.set_coaching_settings({{v}}::uuid, '{"lesson_requests_only": true}')`),
  E('book_before', 'b', `select app.lesson_book_private({{coach}}::uuid, {{p1}}::uuid, ${at(14)}, 1, '{}', 'desk', 30000, 'c463-old')`),
  E('switch', 'owner', `select app.set_coaching_settings({{v}}::uuid, '{"lesson_requests_only": true}')`),
  E('book_after', 'b', `select app.lesson_book_private({{coach}}::uuid, {{p1}}::uuid, ${at(15)}, 1, '{}', 'desk', 30000, 'c463-old2')`),
  E('gone', 'c', `select app.delete_my_account('DELETE')`),
  R('after_delete', `select jsonb_agg(distinct jsonb_build_object('s', q.status, 'f', cardinality(q.friend_names)))
                       from lesson_requests q where q.guest_id = {{c}}::uuid`),
];

describe.skipIf(!docker)('0463 lesson requests, one transaction', () => {
  let r: Results;
  beforeAll(() => {
    r = scenario('c463', BODY);
  });

  it('asks without taking a court, and tells the coach with the lesson’s own request', () => {
    expect(data(r, 'ask')).toMatchObject({ status: 'pending', duplicate: false, price_iqd: 30000, party_size: 2 });
    expect(data(r, 'ask_replay')).toMatchObject({ request_id: data<Json>(r, 'ask').request_id, duplicate: true });
    expect(data(r, 'held_nothing')).toBe(0);
    const pushes = data<Json[]>(r, 'push_coach');
    expect(pushes[0]).toEqual({
      key: 'coach.lesson_request',
      route: 'coach_request',
      kind: 'coach_update',
      id: data<Json>(r, 'ask').request_id,
    });
    expect(pushes).toHaveLength(2);
  });

  it('refuses a second ask for the same time, a stale price, and the coach themself', () => {
    expect(code(r, 'ask_again')).toBe('LESSON_REQUEST_OPEN');
    expect(code(r, 'ask_price')).toMatch(/^PRICE_CHANGED/);
    expect(code(r, 'ask_self')).toBe('ALREADY_ENROLLED:coach');
  });

  it('shows the coach who asks, for when, and never the number', () => {
    const list = data<{ pending: Json[] }>(r, 'coach_list').pending;
    expect(list).toHaveLength(2);
    // Both ask for the same time, so their order is not fixed.
    expect(list.map((q) => q.player_name).sort()).toEqual(['Test a', 'Test b']);
    expect(list[0]).toMatchObject({ party_size: 2, friend_names: ['Friend'] });
    expect(JSON.stringify(list)).not.toMatch(/phone|\+9647/);
    expect(code(r, 'not_coach')).toBe('NOT_A_COACH');
    expect(code(r, 'foreign')).toBe('LESSON_REQUEST_NOT_FOUND');
  });

  it('books on a yes: a court held, the quoted price, the player’s own booking', () => {
    expect(data(r, 'yes')).toMatchObject({ status: 'accepted', duplicate: false, court_name_en: 'C280 v court 1' });
    const lesson = data<Json>(r, 'lesson_state');
    expect(lesson).toMatchObject({ status: 'scheduled', kind: 'private', events: ['booked'] });
    expect(lesson.court_rows).toMatchObject([{ kind: 'lesson', status: 'confirmed' }]);
    expect(data(r, 'place')).toMatchObject({
      price_iqd: 30000,
      booked_by_kind: 'guest',
      payment_mode: 'desk',
      status: 'booked',
      party_size: 2,
    });
    expect(data<Json[]>(r, 'lessons')).toHaveLength(1);
    expect(data<{ requests: Json[] }>(r, 'mine').requests[0]).toMatchObject({
      status: 'accepted',
      enrolment_id: data<Json>(r, 'place').id,
    });
  });

  it('answers a second tap with what already happened', () => {
    expect(data(r, 'yes_again')).toMatchObject({ status: 'accepted', duplicate: true });
    expect(data(r, 'then_no')).toMatchObject({ status: 'accepted', duplicate: true });
    expect(data(r, 'no_then_yes')).toMatchObject({ status: 'declined', duplicate: true });
  });

  it('gives a time to one player: the other is told, and the winner’s other asks go', () => {
    expect(data(r, 'st_b')).toBe('taken');
    expect(data(r, 'st_a_other')).toBe('withdrawn');
    expect(code(r, 'ask_busy')).toMatch(/^COACH_BUSY/);
    expect(data<Json[]>(r, 'push_a').map((p) => [p.key, p.route])).toEqual([['lesson.request_accepted', 'lesson']]);
    expect(data<Json[]>(r, 'push_b').map((p) => [p.key, p.route])).toEqual([['lesson.request_declined', 'lesson_request']]);
  });

  it('lets a coach ask another coach, but not for a time they teach', () => {
    expect(code(r, 'coach_teaching')).toBe('GUEST_BUSY:teaching');
    expect(data(r, 'coach_hires')).toMatchObject({ status: 'pending' });
  });

  it('takes a no, and lets the player take a request back', () => {
    expect(data(r, 'no')).toMatchObject({ status: 'declined', duplicate: false, lesson_id: null });
    expect(code(r, 'back_foreign')).toBe('LESSON_REQUEST_NOT_FOUND');
    expect(data(r, 'back')).toMatchObject({ status: 'withdrawn', duplicate: false });
    expect(data(r, 'back_again')).toMatchObject({ status: 'withdrawn', duplicate: true });
    expect(data(r, 'yes_after_back')).toMatchObject({ status: 'withdrawn', duplicate: true });
  });

  it('says so when every court went meanwhile, and does not offer such a time', () => {
    expect(data(r, 'full')).toMatchObject({ status: 'no_court', lesson_id: null });
    expect(code(r, 'ask_no_court')).toMatch(/^NO_COURT_FREE/);
  });

  it('keeps a request waiting when the coach must first put something right', () => {
    expect(code(r, 'paused')).toBe('COACH_INACTIVE');
    expect(data(r, 'st_paused')).toBe('pending');
  });

  it('closes a request nobody answered, or whose time the coach filled', () => {
    expect(data(r, 'too_late')).toMatchObject({ status: 'expired' });
    expect(data(r, 'swept')).toBe(2);
    expect(data(r, 'st_sweep')).toBe('expired');
    expect(data(r, 'st_taken')).toBe('taken');
    expect(data(r, 'sweep_whole')).toMatchObject({ requests_closed: 0, errors: 0 });
  });

  it('holds a player to three waiting requests', () => {
    expect(data(r, 'cap3')).toMatchObject({ status: 'pending' });
    expect(code(r, 'cap4')).toBe('LESSON_REQUEST_LIMIT:open');
  });

  it('ends instant booking only where the owner says so', () => {
    expect(code(r, 'switch_manager')).toBe('FORBIDDEN');
    expect(data(r, 'book_before')).toMatchObject({ status: 'booked' });
    expect(data(r, 'switch')).toMatchObject({ lesson_requests_only: true });
    expect(code(r, 'book_after')).toBe('LESSON_REQUEST_REQUIRED');
  });

  it('takes a deleted account’s requests back and its friends’ names away', () => {
    expect(data(r, 'gone')).toMatchObject({ deleted: true });
    expect(data(r, 'after_delete')).toEqual([{ s: 'withdrawn', f: 0 }]);
  });

  it('answers with the keys the phone reads (@touch/core coaching shapes)', () => {
    for (const [label, shape] of [
      ['ask', COACHING_SHAPES.lesson_request_create],
      ['mine', COACHING_SHAPES.my_lesson_requests],
      ['coach_list', COACHING_SHAPES.coach_requests],
      ['yes', COACHING_SHAPES.coach_answer_request],
      ['switch', COACHING_SHAPES.set_coaching_settings],
    ] as const) {
      expect(missingKeys(data(r, label), shape), label).toEqual([]);
    }
  });
});
