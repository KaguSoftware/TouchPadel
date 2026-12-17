/**
 * 0459 scan_match_key: the part of a scanned wording that names the item,
 * with numbers, multipliers, units, pack words and a leading ال set aside, so
 * "سكر 5 كيلو" meets "سكر" and a wording learned once matches its next
 * delivery in another size. The matchers that use it (match_receipt_lines,
 * match_slip_lines) are exercised end to end by receipts.test.ts and
 * order-slips.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { stackAvailable } from './helpers';

const up = await stackAvailable();
const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_touchpadel';

function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}
function dockerReachable(): boolean {
  try {
    return psql('select 1') === '1';
  } catch {
    return false;
  }
}
const docker = up && dockerReachable();

describe.skipIf(!docker)('app.scan_match_key (0459)', () => {
  it('keeps the words that name the item', () => {
    const cases: [string, string][] = [
      ['بيض طبقة 30', 'بيض'],
      ['البيض', 'بيض'],
      ['سكر 5 كيلو', 'سكر'],
      ['Pepsi 330ml x24', 'pepsi'],
      ['كيس طحين 25 كيلو', 'طحين'],
      ['حليب المراعي 1 لتر', 'حليب مراعي'],
      ['Milk Powder 2.5kg', 'milk powder'],
      ['٢ لاتيه', 'لاتيه'],
      ['كرتونة ماء (12 × 500 مل)', 'ماء'],
    ];
    const sql = cases
      .map(([t]) => `select coalesce(app.scan_match_key($q$${t}$q$), '<null>');`)
      .join('\n');
    expect(psql(sql).split('\n')).toEqual(cases.map(([, k]) => k));
  });
});
