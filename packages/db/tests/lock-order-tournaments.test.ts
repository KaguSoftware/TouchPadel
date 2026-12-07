/**
 * The lock-order gate after the tournaments migrations (docs/design/tournaments/
 * build-contracts-2026-10-03.md §1.4, §1.12 S8; plan §7 DB-B).
 *
 * The walker ranks only its ORDER list (scripts/lib/lock-order.mjs). Since 0310 (c42) two
 * tournament tables are in it, between the coach mutex and tabs: `tournaments` (FOR UPDATE, and
 * FOR SHARE in tournament_settle: a share-ranked table) then `tournament_entries`. Rounds and
 * matches stay unranked: they are only written under the tournament row. The sweep's
 * `tournaments ... FOR UPDATE SKIP LOCKED` never waits and is not emitted.
 * What is pinned here:
 *
 *   * the walker, pure: releasing blocks is courts then the reservations write (the 0174 pair);
 *     two releases in one body would put the reservations trigger's mutex and tickets before a
 *     second court lock, an inversion. That is why the sweep cancels at most one tournament per
 *     tick and its finish releases nothing (every block has started by ends_at + 6 h);
 *   * the gate over the local stack (stack-gated): it passes; the printed sequences of the
 *     tournament RPCs are the ones §1.4 declares; the sweep is on the service-role walk list.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyse,
  createWalker,
  ORDER,
  printedSequence,
  SERVICE_WALK,
  SHARE_RANKED,
  SKIP_LOCKED_UNEMITTED,
} from '../scripts/lib/lock-order.mjs';
import { stackAvailable } from './helpers';
import { dockerReachable } from './stores-harness';

const execFileP = promisify(execFile);

const up = await stackAvailable();
const docker = up && dockerReachable();

// ── synthetic bodies, shaped like the real ones ─────────────────────────────
const lock_court = `begin perform pg_advisory_xact_lock(hashtextextended('app.reservations:court:' || p, 0)); end`;
const lock_match_venue = `begin perform pg_advisory_xact_lock(hashtextextended('app.matches:venue:' || p, 0)); end`;
const ticket_lock = `begin perform 1 from match_tickets where id = any (p) order by id for update; end`;
const trg_reservation_match = `begin perform app.lock_match_venue(v); perform app.ticket_lock(a, b); end`;
// tournament_release_blocks: the courts in court-id order, then the status write.
const tournament_release_blocks = `begin
  for v in select distinct r.court_id from reservations r where r.protocol_run_id = x order by 1
  loop perform app.lock_court(v); end loop;
  for v_res in update reservations r set status = 'cancelled' where r.protocol_run_id = x returning r.*
  loop perform app.write_audit('reservation.cancel'); end loop;
end`;
const BASE = [
  { name: 'lock_court', src: lock_court },
  { name: 'lock_match_venue', src: lock_match_venue },
  { name: 'ticket_lock', src: ticket_lock },
  { name: 'trg_reservation_match', src: trg_reservation_match },
  { name: 'tournament_release_blocks', src: tournament_release_blocks },
];
const TRIGGER = [{ tbl: 'reservations', fn: 'trg_reservation_match' }];

describe('the walker over synthetic tournament catalogs (pure)', () => {
  it('a release is the courts, then the reservations trigger', () => {
    const w = createWalker({ fns: BASE, triggers: TRIGGER });
    expect(printedSequence(w, 'tournament_release_blocks')).toEqual([
      'court_advisory',
      'match_venue_advisory',
      'match_tickets',
    ]);
  });

  it('one release per body is in order; two would invert (why the sweep cancels one per tick)', () => {
    const one = {
      name: 'sweepish',
      src: `begin select 1 from tournaments for update skip locked; perform app.tournament_release_blocks(t); end`,
    };
    const ok = analyse({ fns: [...BASE, one], triggers: TRIGGER, callable: ['sweepish'] });
    expect(ok.violations).toEqual([]);
    const two = {
      name: 'sweepish',
      src: `begin perform app.tournament_release_blocks(t); perform app.tournament_release_blocks(u); end`,
    };
    const bad = analyse({ fns: [...BASE, two], triggers: TRIGGER, callable: ['sweepish'] });
    expect(bad.violations.join('\n')).toMatch(
      /sweepish: takes match_tickets before court_advisory/,
    );
  });

  it('ranks tournaments then tournament_entries between the coach mutex and tabs', () => {
    const at = (t: string) => ORDER.indexOf(t);
    expect(at('tournaments')).toBeGreaterThan(at('coach_advisory'));
    expect(at('tournament_entries')).toBe(at('tournaments') + 1);
    expect(at('tabs')).toBe(at('tournament_entries') + 1);
    expect(SHARE_RANKED.has('tournaments')).toBe(true);
    expect(SKIP_LOCKED_UNEMITTED.has('tournaments')).toBe(true);
  });

  it('a tournament after a tab, or after its entries, is an inversion', () => {
    const bad = {
      name: 'bad',
      src: `begin
        select * into t from tabs where id = p for update;
        select * into v from tournaments where id = x for update;
      end`,
    };
    const late = {
      name: 'late',
      src: `begin
        perform 1 from tournament_entries where tournament_id = x order by id for update;
        select * into v from tournaments where id = x for share;
      end`,
    };
    const out = analyse({
      fns: [...BASE, bad, late],
      triggers: TRIGGER,
      callable: ['bad', 'late'],
    });
    const v = out.violations.join('\n');
    expect(v).toContain('bad: takes tabs before tournaments');
    expect(v).toContain('late: takes tournament_entries before tournaments');
  });

  it('settle shape: the tournament FOR SHARE, the entry, then the tab, in order', () => {
    const settle = {
      name: 'settle',
      src: `begin
        select * into v from tournaments where id = x for share;
        select * into e from tournament_entries where id = y for no key update;
        select * into t from tabs where id = p for update;
      end`,
    };
    const w = createWalker({ fns: [...BASE, settle], triggers: TRIGGER });
    expect(printedSequence(w, 'settle')).toEqual(['tournaments', 'tournament_entries', 'tabs']);
  });

  it('a sweep visiting many tournaments SKIP LOCKED is no inversion', () => {
    const sweep = {
      name: 'sweep',
      src: `begin
        select * into v from tournaments where id = a for update skip locked;
        perform 1 from tournament_entries where tournament_id = a order by id for update;
        select * into v from tournaments where id = b for update skip locked;
        perform 1 from tournament_entries where tournament_id = b order by id for update;
      end`,
    };
    const w = createWalker({ fns: [...BASE, sweep], triggers: TRIGGER });
    expect(printedSequence(w, 'sweep')).toEqual(['tournament_entries']);
    expect(
      analyse({ fns: [...BASE, sweep], triggers: TRIGGER, callable: ['sweep'] }).violations,
    ).toEqual([]);
  });

  it('walks the sweep as a service-role path', () => {
    expect(SERVICE_WALK).toContain('tournament_sweep');
  });
});

// ── the gate over the local stack ────────────────────────────────────────────
const SCRIPT = path.resolve(import.meta.dirname, '../scripts/check-lock-order.mjs');

async function runGate(show: string[]): Promise<{ code: number; out: string }> {
  try {
    const { stdout } = await execFileP('node', [SCRIPT, `--show=${show.join(',')}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, out: stdout };
  } catch (e) {
    const err = e as { code?: number | string; stdout?: string; stderr?: string };
    return { code: typeof err.code === 'number' ? err.code : 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

/** The printed sequence of one row, or undefined when the function is not printed. */
function rowOf(out: string, fn: string): string | undefined {
  const line = out
    .split('\n')
    .find((l) => l.trimStart().startsWith(`${fn} `) && l.startsWith('  '));
  return line?.trim().slice(fn.length).trim();
}

// The gate takes ~3 min on CI. It runs as an async child process (vitest 3 times out a worker
// whose event loop a sync child blocks), under a timeout that fits it (vitest 3 also enforces
// the timeout on synchronous tests, which vitest 2 never did).
describe.skipIf(!docker)('check:locks over the local stack (tournaments)', { timeout: 400_000 }, () => {
  it('passes and prints the §1.4 orders of the tournament RPCs', async () => {
    const gate = await runGate([
      'tournament_release_blocks',
      'tournament_cancel_internal',
      'tournament_promote_internal',
      'tournament_notify',
      'trg_tournament_block_guard',
    ]);
    expect(gate.code, gate.out).toBe(0);
    expect(gate.out).toContain('no lock-order violations');
    const walked = gate.out.slice(0, gate.out.indexOf('internal sequences'));
    const internal = gate.out.slice(gate.out.indexOf('internal sequences'));
    // Loyalty 0308 (c5): a cancel refunds online money, so the deferred earn/clawback trigger on
    // booking_payments takes loyalty_accounts at commit.
    const RELEASE = 'court_advisory -> match_venue_advisory -> match_tickets -> loyalty_accounts';
    // publish: the courts, then the adopted blocks FOR UPDATE.
    expect(rowOf(walked, 'tournament_publish')).toBe('court_advisory -> reservations');
    // cancel, finish (0310) and the finishing score: the tournament row, then the release.
    expect(rowOf(walked, 'tournament_cancel')).toBe(`tournaments -> ${RELEASE}`);
    expect(rowOf(walked, 'tournament_finish')).toBe(`tournaments -> ${RELEASE}`);
    expect(rowOf(walked, 'tournament_score')).toBe(`tournaments -> ${RELEASE}`);
    // The sweep's tournament rows are SKIP LOCKED (never wait, not emitted): the entries a close
    // or a promotion takes, then the one cancel's release.
    expect(rowOf(walked, 'tournament_sweep')).toBe(`tournament_entries -> ${RELEASE}`);
    // settle: the tournament FOR SHARE, the entry, the till, then, at commit, the deferred loyalty
    // earn trigger on the settled tab (0305). day_sessions' share is not ranked.
    expect(rowOf(walked, 'tournament_settle')).toBe(
      'tournaments -> tournament_entries -> tabs -> loyalty_accounts',
    );
    // 0310 (c41): a refund of a tournament tab reads the tournament and the entry before the tab.
    expect(rowOf(walked, 'refund')).toContain('tournaments -> tournament_entries -> tabs');
    // The owner's merge (0307, c11): the tournaments in id order, then the entries.
    expect(rowOf(walked, 'merge_accounts')).toBe(
      'tournaments -> tournament_entries -> loyalty_accounts',
    );
    // block_courts_for_event keeps 0174's order.
    expect(rowOf(walked, 'block_courts_for_event')).toBe(
      'court_advisory -> reservations -> match_venue_advisory -> match_tickets -> loyalty_accounts',
    );
    // Entries and no-shows: the tournament row, then its entries; rounds and close the row only.
    for (const fn of [
      'tournament_register',
      'tournament_withdraw',
      'tournament_add_entry',
      'tournament_remove_entry',
      'tournament_mark_no_show',
    ]) {
      expect(rowOf(walked, fn), fn).toBe('tournaments -> tournament_entries');
    }
    expect(rowOf(walked, 'tournament_set_rounds')).toBe('tournaments');
    expect(rowOf(walked, 'tournament_close')).toBe('tournaments');
    // The reads and the switch take nothing ranked.
    for (const fn of [
      'set_tournaments_enabled',
      'desk_tournaments',
      'desk_tournament_detail',
      'tournaments_public',
      'tournament_public',
    ]) {
      expect(rowOf(walked, fn), fn).toBeUndefined();
    }
    expect(rowOf(internal, 'tournament_release_blocks')).toBe(RELEASE);
    expect(rowOf(internal, 'tournament_cancel_internal')).toBe(RELEASE);
    expect(rowOf(internal, 'tournament_promote_internal')).toBe('tournament_entries');
    expect(rowOf(internal, 'tournament_notify')).toBe('(no locks)');
    expect(rowOf(internal, 'trg_tournament_block_guard')).toBe('(no locks)');
  });
});
