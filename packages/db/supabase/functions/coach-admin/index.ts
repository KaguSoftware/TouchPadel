/**
 * coach-admin: make a coach's account (0460).
 *
 * The Coaches tab's "Add coach" asks for an email and a password and nothing
 * else. The coach signs in to the phone app with them and fills in their own
 * profile there. Creating a sign-in needs the GoTrue admin API, which is
 * service-role only and so cannot be an RPC:
 *
 *   POST { action: 'create', email, password, venue_id }
 *   POST { action: 'link',   profile_id, venue_id }
 *
 * `create` makes the sign-in, then app.coach_register makes the coach (an
 * empty profile at that branch). If that is refused, the sign-in is deleted
 * again: an account that is neither a customer nor a coach would be a login
 * nobody can explain.
 *
 * `link` is for an email that already has an account. The first call answers
 * 409 EMAIL_IN_USE with whose it is; the manager confirms, and that account
 * becomes a coach with the password it already has. The typed password is
 * never set on an existing account: that would lock its owner out, and let a
 * manager take over any customer's login by typing its email. An account of
 * the team is refused (STAFF_ACCOUNT): it signs in to the staff area.
 *
 * `app_metadata.coach` tells the phone at sign-in that this account owes a
 * coach profile, so no guest's sign-in pays for asking. It grants nothing:
 * every coach RPC reads the coaches row (app.coach_self).
 *
 * The caller must be an active manager or owner (requireStaffRole);
 * coach_register checks again, and that they work at the branch.
 */
import { createServiceClient } from '../_shared/supabase.ts';
import { requireStaffRole } from '../_shared/auth.ts';
import { handle, isUuid, json, KB, logError, pgErrorBody, readJsonBody } from '../_shared/http.ts';

const MAX_BODY = 16 * KB;

/** staff-admin's rule: long enough to be worth typing once; bcrypt cuts beyond 72. */
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 72;

interface CreateBody {
  action: 'create';
  email: string;
  password: string;
  venue_id: string;
}

interface LinkBody {
  action: 'link';
  profile_id: string;
  venue_id: string;
}

type Service = ReturnType<typeof createServiceClient>;

function badRequest(message: string): Response {
  return json({ error: 'BAD_REQUEST', message }, 400);
}

Deno.serve(handle('coach-admin', async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);

  const service = createServiceClient();
  const caller = await requireStaffRole(req, service, ['manager', 'owner'], { areas: ['admin'] });
  if (caller instanceof Response) return caller;

  const read = await readJsonBody<CreateBody | LinkBody>(req, { maxBytes: MAX_BODY, badJson: () => badRequest('body must be JSON') });
  if (!read.ok) return read.response;
  const body = read.value;

  if (body?.action !== 'create' && body?.action !== 'link') {
    return badRequest("action must be 'create' or 'link'");
  }
  // The branch is always named: a coach filed at the wrong one is a coach
  // whose lessons land on the wrong courts.
  if (!isUuid(body.venue_id)) return badRequest('venue_id must be a uuid');

  if (body.action === 'link') {
    if (!isUuid(body.profile_id)) return badRequest('profile_id must be a uuid');
    const registered = await register(service, body.profile_id, body.venue_id, caller.userId);
    if (registered instanceof Response) return registered;
    await markCoach(service, body.profile_id);
    return json({ result: 'linked', coach: registered.coach }, 200);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return badRequest('a valid email is required');
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    return badRequest(`password must be ${MIN_PASSWORD}-${MAX_PASSWORD} characters`);
  }

  // email_confirm: the club hands the coach their login in person; an
  // unconfirmed account could not sign in at all.
  const created = await service.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { coach: true },
  });
  if (created.error || !created.data.user) {
    const message = created.error?.message ?? 'could not create the account';
    if (!/already/i.test(message)) {
      logError('coach-admin', created.error ?? message, 'createUser failed');
      return json({ error: 'INTERNAL' }, 500);
    }
    return emailInUse(service, email);
  }

  const userId = created.data.user.id;
  const registered = await register(service, userId, body.venue_id, caller.userId);
  if (registered instanceof Response) {
    await rollBackUser(service, userId);
    return registered;
  }
  return json({ result: 'created', coach: registered.coach }, 201);
}));

async function register(
  service: Service,
  profileId: string,
  venueId: string,
  actorId: string,
): Promise<{ coach: unknown } | Response> {
  const { data, error } = await service.schema('app').rpc('coach_register', {
    p_profile_id: profileId,
    p_venue_id: venueId,
    p_actor_id: actorId,
  });
  if (error) {
    const refused = pgErrorBody(error, 'coach-admin');
    return json(refused.body, refused.status);
  }
  return { coach: data };
}

interface EmailAccount {
  profile_id: string;
  name: string | null;
  is_staff: boolean;
  coach_id: string | null;
  coach_status: string | null;
}

/**
 * The email already signs in to something. An account of the team or a working
 * coach is refused outright; anyone else is named, so the manager can decide.
 */
async function emailInUse(service: Service, email: string): Promise<Response> {
  const { data, error } = await service.schema('app').rpc('coach_account_by_email', { p_email: email });
  if (error) logError('coach-admin', error, 'account lookup failed');
  const account = error ? null : (data as EmailAccount | null);
  if (account?.is_staff) return json({ error: 'STAFF_ACCOUNT', message: 'STAFF_ACCOUNT', code: 'STAFF_ACCOUNT' }, 409);
  if (account?.coach_id && account.coach_status !== 'retired') {
    return json({ error: 'ALREADY_COACH', message: 'ALREADY_COACH', code: 'ALREADY_COACH', coach_id: account.coach_id }, 409);
  }
  return json(
    {
      error: 'EMAIL_IN_USE',
      message: 'this email is already registered',
      code: 'EMAIL_IN_USE',
      account: account ? { profile_id: account.profile_id, name: account.name } : null,
    },
    409,
  );
}

/** The phone's sign-in hint on an existing account. The coach row is what counts: a failure is logged, not undone. */
async function markCoach(service: Service, userId: string): Promise<void> {
  try {
    const { error } = await service.auth.admin.updateUserById(userId, { app_metadata: { coach: true } });
    if (error) logError('coach-admin', error, `coach flag not set on ${userId}`);
  } catch (e) {
    logError('coach-admin', e, `coach flag not set on ${userId}`);
  }
}

/** Delete an auth user created moments ago; the admin API reports a failure as { error }, never a throw. */
async function rollBackUser(service: Service, userId: string): Promise<void> {
  try {
    const { error } = await service.auth.admin.deleteUser(userId);
    if (error) logError('coach-admin', error, `ROLLBACK FAILED: auth user ${userId} is no coach; delete it by hand`);
  } catch (e) {
    logError('coach-admin', e, `ROLLBACK FAILED: auth user ${userId} is no coach; delete it by hand`);
  }
}
