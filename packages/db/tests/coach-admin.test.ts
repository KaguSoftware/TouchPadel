/**
 * coach-admin over HTTP (0460), when the edge runtime serves it: who may call it, the account a
 * manager makes with an email and a password, the sign-in that follows, and an email that already
 * signs in to something. Skipped otherwise, as every served-function test here is.
 *
 * Every account made is deleted in afterAll.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  ANON_KEY,
  anonClient,
  appRpc,
  DEV_PASSWORD,
  VENUE_A_ID,
  SEED_STAFF,
  serviceClient,
  signedInClient,
  stackAvailable,
  SUPABASE_URL,
} from './helpers';

const up = await stackAvailable();

async function serves(): Promise<boolean> {
  if (!up) return false;
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/coach-admin`, { method: 'POST', signal: AbortSignal.timeout(5_000) });
    await res.text();
    return res.status === 401;
  } catch {
    return false;
  }
}
const served = await serves();

describe.skipIf(!served)('coach-admin', () => {
  const svc = serviceClient();
  const run = Date.now().toString(36);
  const users: string[] = [];
  const PASSWORD = 'coach-pass-1234';

  afterAll(async () => {
    for (const id of users) {
      await svc.from('coaches').delete().eq('profile_id', id);
      await svc.auth.admin.deleteUser(id);
    }
  });

  async function call(as: string, body: Record<string, unknown>) {
    const c = await signedInClient(as);
    const token = (await c.auth.getSession()).data.session?.access_token;
    const res = await fetch(`${SUPABASE_URL}/functions/v1/coach-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it('is a manager\'s and the owner\'s: the court desk is refused, and no account is left', async () => {
    const email = `coach-desk-${run}@example.test`;
    const res = await call(SEED_STAFF.court_desk, { action: 'create', email, password: PASSWORD, venue_id: VENUE_A_ID });
    expect(res.status).toBe(403);
    const { error } = await anonClient().auth.signInWithPassword({ email, password: PASSWORD });
    expect(error).not.toBeNull();
  });

  it('refuses a short password and a missing branch', async () => {
    const email = `coach-bad-${run}@example.test`;
    expect((await call(SEED_STAFF.manager, { action: 'create', email, password: 'short', venue_id: VENUE_A_ID })).status).toBe(400);
    expect((await call(SEED_STAFF.manager, { action: 'create', email, password: PASSWORD })).status).toBe(400);
  });

  it('makes a coach who signs in at once and is asked for the whole profile', async () => {
    const email = `coach-new-${run}@example.test`;
    const res = await call(SEED_STAFF.manager, { action: 'create', email: ` ${email.toUpperCase()} `, password: PASSWORD, venue_id: VENUE_A_ID });
    expect(res.status, JSON.stringify(res.json)).toBe(201);

    const coach = anonClient();
    const { data, error } = await coach.auth.signInWithPassword({ email, password: PASSWORD });
    expect(error).toBeNull();
    users.push(data.user!.id);
    expect(data.user!.app_metadata.coach).toBe(true);
    const me = await appRpc(coach, 'coach_me', {});
    expect(JSON.stringify(me)).toContain('"missing"');
    expect(JSON.stringify(me)).toContain('"name"');

    const again = await call(SEED_STAFF.owner, { action: 'create', email, password: 'another-pass-99', venue_id: VENUE_A_ID });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('ALREADY_COACH');
    // The typed password was not set on the account.
    expect((await anonClient().auth.signInWithPassword({ email, password: PASSWORD })).error).toBeNull();
  });

  it('names a customer\'s account, links it on the second call, and leaves its password alone', async () => {
    const email = `coach-guest-${run}@example.test`;
    const made = await svc.auth.admin.createUser({ email, password: DEV_PASSWORD, email_confirm: true });
    const id = made.data.user!.id;
    users.push(id);

    const first = await call(SEED_STAFF.manager, { action: 'create', email, password: PASSWORD, venue_id: VENUE_A_ID });
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ code: 'EMAIL_IN_USE', account: { profile_id: id } });
    expect((await svc.from('coaches').select('id').eq('profile_id', id)).data).toEqual([]);

    const linked = await call(SEED_STAFF.manager, { action: 'link', profile_id: id, venue_id: VENUE_A_ID });
    expect(linked.status, JSON.stringify(linked.json)).toBe(200);
    expect((await svc.from('coaches').select('status').eq('profile_id', id)).data).toHaveLength(1);
    const { data, error } = await anonClient().auth.signInWithPassword({ email, password: DEV_PASSWORD });
    expect(error).toBeNull();
    expect(data.user!.app_metadata.coach).toBe(true);
  });

  it('refuses an account of the team', async () => {
    const res = await call(SEED_STAFF.owner, { action: 'create', email: SEED_STAFF.cashier, password: PASSWORD, venue_id: VENUE_A_ID });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('STAFF_ACCOUNT');
  });
});
