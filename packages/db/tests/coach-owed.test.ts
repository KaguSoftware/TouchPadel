/**
 * 0462 report_coach_owed: what the club owes each coach now, over a paid month, an approved one, a
 * draft and the month in progress (or, on the 1st, nothing yet for it).
 *
 * One rolled-back transaction (coaching-plant.ts PLANT, venue A). Every lesson costs the student
 * 40,000 with a court share of 10,000 and 60% of the rest to the coach: 18,000 a lesson.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { SEED_STAFF_IDS, stackAvailable, VENUE_A_ID } from './helpers';
import { dockerReachable, KEEP, ok, Q, refused, scenario, T, X, type Results } from './stores-harness';
import { GUEST, PLANT } from './coaching-plant';
import { COACHING_SHAPES, missingKeys } from '../../core/src/coaching/shapes';

const up = await stackAvailable();
const docker = up && dockerReachable();

type Row = Record<string, unknown>;

const LESSON = (name: string, months: number, day: number) => [
  KEEP(
    name,
    `select pg_temp.lesson(jsonb_build_object('coach_id', {{c}}, 'lesson_type_id', {{t}}, 'status', 'completed',
       'completed_at', now(), 'start_at', pg_temp.at(${months}, ${day}, 18), 'end_at', pg_temp.at(${months}, ${day}, 19)))`,
  ),
  KEEP(`${name}_e`, `select pg_temp.genrol({{g}}, jsonb_build_object('lesson_id', {{${name}}}))`),
  KEEP(`${name}_p`, `select pg_temp.paid({{${name}_e}})`),
];
/** The statement of a month, drafted as the cron does it, then left as `status`. */
const STATEMENT = (name: string, months: number, status: 'draft' | 'approved' | 'paid') => [
  KEEP(name, `select app.coach_statement_build({{c}}::uuid, '${VENUE_A_ID}'::uuid, pg_temp.mon(${months}))`),
  ...(status === 'draft'
    ? []
    : [
        X(`update coach_statements set status = '${status}', approved_by = '${SEED_STAFF_IDS.manager}', approved_at = now()
             ${status === 'paid' ? `, paid_by = '${SEED_STAFF_IDS.owner}', paid_at = now(), paid_reference = 'R-1'` : ''}
            where id = {{${name}}}::uuid`),
      ]),
];
const OWED = (label: string, who: string, coach = '{{c}}::uuid') =>
  T(label, who, `select app.report_coach_owed(${coach})`);

const BODY: string[] = [
  PLANT,
  GUEST('g'),
  GUEST('gc'),
  KEEP('c', `select pg_temp.coach({{gc}})`),
  KEEP('t', `select pg_temp.ltype()`),
  OWED('nothing', 'manager'),
  ...LESSON('paid1', -3, 5),
  ...LESSON('paid2', -3, 6),
  ...STATEMENT('s_paid', -3, 'paid'),
  ...LESSON('appr1', -2, 5),
  ...STATEMENT('s_appr', -2, 'approved'),
  OWED('approved', 'manager'),
  ...LESSON('last1', -1, 5),
  ...LESSON('last2', -1, 6),
  OWED('undrafted', 'manager'),
  ...STATEMENT('s_draft', -1, 'draft'),
  OWED('drafted', 'owner'),
  // Money of a lesson already paid out goes back: the club is owed it.
  X(`select pg_temp.refunded({{paid2_p}}, 40000)`),
  OWED('refunded', 'manager'),
  OWED('all', 'manager', 'null'),
  OWED('desk', 'desk'),
  OWED('cashier', 'cashier'),
  Q('refund_check', `select to_jsonb(app.lesson_collected({{paid2}}::uuid))`),
];

describe.skipIf(!docker)('0462 what the club owes a coach, one transaction', () => {
  let r: Results;
  beforeAll(() => {
    r = scenario('c462', BODY);
  });
  const row = (label: string) => ok<{ coaches: Row[] }>(r, label).coaches[0]!;

  it('owes nothing before a lesson', () => {
    expect(row('nothing')).toMatchObject({ collected_iqd: 0, coach_earned_iqd: 0, paid_iqd: 0, owed_iqd: 0 });
  });

  it('owes an approved statement until it is paid', () => {
    expect(row('approved')).toMatchObject({
      collected_iqd: 120000,
      coach_earned_iqd: 54000,
      club_keeps_iqd: 66000,
      paid_iqd: 36000,
      approved_unpaid_iqd: 18000,
      not_settled_iqd: 0,
      owed_iqd: 18000,
    });
  });

  it('counts lessons no statement has settled once, drafted or not', () => {
    const want = { paid_iqd: 36000, approved_unpaid_iqd: 18000, not_settled_iqd: 36000, owed_iqd: 54000 };
    expect(row('undrafted')).toMatchObject(want);
    expect(row('drafted')).toMatchObject(want);
  });

  it('takes back the share of a lesson refunded after it was paid out', () => {
    expect(ok(r, 'refund_check')).toBe(0);
    expect(row('refunded')).toMatchObject({ owed_iqd: 36000, coach_earned_iqd: 72000, paid_iqd: 36000 });
  });

  it('always adds up: earned is paid plus owed, and the club keeps the rest', () => {
    for (const label of ['nothing', 'approved', 'undrafted', 'drafted', 'refunded']) {
      const x = row(label) as Record<string, number>;
      expect(x.coach_earned_iqd, label).toBe(x.paid_iqd! + x.owed_iqd!);
      expect(x.club_keeps_iqd, label).toBe(x.collected_iqd! - x.coach_earned_iqd!);
    }
    const all = ok<{ coaches: Array<Record<string, number>>; owed_total_iqd: number }>(r, 'all');
    expect(all.owed_total_iqd).toBe(all.coaches.reduce((n, c) => n + c.owed_iqd!, 0));
  });

  it('is the managers’ and the owner’s only', () => {
    expect(refused(r, 'desk')).toBe('FORBIDDEN');
    expect(refused(r, 'cashier')).toBe('FORBIDDEN');
  });

  it('answers with the keys the operator reads (@touch/core coaching shapes)', () => {
    expect(missingKeys(ok(r, 'all'), COACHING_SHAPES.report_coach_owed)).toEqual([]);
  });
});
