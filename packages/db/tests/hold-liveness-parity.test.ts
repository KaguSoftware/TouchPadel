/**
 * "Is this hold still holding the court?" is written three times: the two
 * sweeps that expire holds (app.expire_stale_holds, app.match_expire_holds)
 * and app.hold_is_live, which the lesson and tournament availability reads
 * use. Until now only a comment asked them to agree. If one of them changes
 * alone, a court reads as free in one place and taken in another, so the
 * latest bodies are compared here word for word.
 */
import { describe, expect, it } from 'vitest';
import { docker, scenario, Q } from './psql-scenario';

/** The body without comments, on one line, with the row alias spelled `r`. */
function plain(source: string): string {
  return source
    .replace(/--[^\n]*/g, ' ')
    .replace(/\bp_r\b/g, 'r')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')');
}

/** The online payment that keeps an over-time hold alive (its grace included). */
function paymentClause(source: string): string {
  const m = /not exists \((select 1 from booking_payments bp where .*? interval '[^']+')\)/.exec(plain(source));
  expect(m, `no booking_payments clause in: ${plain(source)}`).not.toBeNull();
  return m![1]!;
}

describe.skipIf(!docker)('hold liveness is one rule', () => {
  const r = docker
    ? scenario([
        Q('src', `select jsonb_object_agg(p.proname, p.prosrc)
                    from pg_proc p
                   where p.pronamespace = 'app'::regnamespace
                     and p.proname in ('hold_is_live', 'expire_stale_holds', 'match_expire_holds')`),
      ])
    : {};
  const src = (r.src?.data ?? {}) as Record<string, string>;

  it('has exactly one body of each of the three', () => {
    expect(Object.keys(src).sort()).toEqual(['expire_stale_holds', 'hold_is_live', 'match_expire_holds']);
  });

  it('spares a hold for the same online payment, with the same grace', () => {
    const live = paymentClause(src.hold_is_live!);
    expect(paymentClause(src.expire_stale_holds!)).toBe(live);
    expect(paymentClause(src.match_expire_holds!)).toBe(live);
  });

  it('calls the same holds over: past their time, or belonging to nobody', () => {
    const over = "(r.hold_expires_at < now() or (r.guest_id is null and r.lesson_id is null))";
    for (const sweep of ['expire_stale_holds', 'match_expire_holds']) {
      expect(plain(src[sweep]!), sweep).toContain(`r.kind = 'hold' and r.status = 'pending' and ${over}`);
    }
    // The read answers true or false for a hold with no expiry too, hence its coalesce.
    expect(plain(src.hold_is_live!)).toContain(
      "not (r.kind = 'hold' and r.status = 'pending' and " +
        '(coalesce(r.hold_expires_at < now(), false) or (r.guest_id is null and r.lesson_id is null))',
    );
  });
});
