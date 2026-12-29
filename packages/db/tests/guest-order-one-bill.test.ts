/**
 * 0466 one_guest_bill_per_table: friends at one table who press Send at the
 * same moment get one bill.
 *
 * app.create_guest_order looks up the table's open tab FOR UPDATE and opens
 * one when there is none. A lookup that finds nothing locks nothing, so two
 * phones at a fresh table each opened a tab. It now takes app.lock_table_bill
 * first: a second session cannot take the same table's key until the first
 * ends, and another table's guests never wait. Two real sessions; nothing is
 * written.
 */
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { docker, psql } from './psql-scenario';

const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_touchpadel';

function holdOpen(sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt']);
    let err = '';
    p.stderr.on('data', (d) => (err += String(d)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err))));
    p.stdin.end(sql);
  });
}

describe.skipIf(!docker)('0466 one guest bill per table', () => {
  it('holds the table until the order commits, and no other table', async () => {
    const [table, other] = psql('select gen_random_uuid(); select gen_random_uuid();').split('\n') as [string, string];
    const key = (id: string) => `hashtextextended('app.table_bill:' || '${id}', 0)`;

    const first = holdOpen(`begin; select app.lock_table_bill('${table}'::uuid); select pg_sleep(3); rollback;`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(psql(`select pg_try_advisory_xact_lock(${key(table)});`)).toBe('f');
    expect(psql(`select pg_try_advisory_xact_lock(${key(other)});`)).toBe('t');
    await first;
    expect(psql(`select pg_try_advisory_xact_lock(${key(table)});`)).toBe('t');
  }, 15_000);

  it('is taken by create_guest_order after the day and before it looks for the tab', () => {
    const body = psql(`select prosrc from pg_proc where oid = 'app.create_guest_order(jsonb,text,text)'::regprocedure`);
    const day = body.indexOf('app.current_open_day_locked(');
    const lock = body.indexOf('app.lock_table_bill(v_sess.table_id)');
    const lookup = body.indexOf('from tabs');
    expect(day).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(day);
    expect(lookup).toBeGreaterThan(lock);
  });

  it('is closed to the client roles', () => {
    const can = (role: string) =>
      psql(`select has_function_privilege('${role}', 'app.lock_table_bill(uuid)', 'EXECUTE')`);
    expect(can('anon')).toBe('f');
    expect(can('authenticated')).toBe('f');
  });
});
