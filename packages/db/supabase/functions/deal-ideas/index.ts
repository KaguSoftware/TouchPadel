/**
 * deal-ideas (0427): the owner's "Suggest deals" on Marketing.
 *
 *   POST {action:'suggest', venue_scope?: string}   the owner's session
 *
 * 1. app.deal_idea_inputs as the CALLER (owner guard, the branch in scope:
 *    `venue_scope` is the operator's x-venue-scope value, forwarded server to server
 *    because the browser may not send that header here; the database refuses a
 *    scope the caller may not use).
 * 2. No usable group (three guests or more): 200 {count: 0, reason:
 *    'no_groups'} and no model call.
 * 3. The model from platform_settings.llm_default_model (clamped to
 *    ASSISTANT_MODELS), one structured call under the spend cap
 *    (app.llm_begin_request, then app.llm_record_usage surface 'deal_ideas',
 *    recorded even when the answer is thrown away). DEAL_IDEAS_MODEL=fake uses
 *    the fixed stand-in instead, allowed only on a local stack or with
 *    ALLOW_FAKE_IDEAS=1.
 * 4. checkIdeas (ideas.ts): known option, bounds, and no number but the idea's
 *    own percent and days. The rest go to app.deal_ideas_store (service role),
 *    which checks them again and replaces the undecided ones.
 *
 * The model never sends anything: the owner approves an idea on the page.
 * verify_jwt = true (config.toml).
 */
import { errorResponse, handle, json, KB, logError, readJsonBody } from '../_shared/http.ts';
import { requireStaffRole } from '../_shared/auth.ts';
import { callerClient, createServiceClient } from '../_shared/supabase.ts';
import { providerFromEnv, textOf } from '../_shared/assistant/provider.ts';
import {
  checkIdeas,
  DEAL_IDEAS_MAX_TOKENS,
  DEAL_IDEAS_SURFACE,
  DEAL_SCHEMA,
  DEAL_SYSTEM,
  dealUserTurn,
  fakeIdeas,
  readInputs,
  usableGroups,
  type StoredIdea,
} from './ideas.ts';

const CALL_MS = 60_000;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', 'kong', 'host.docker.internal']);

/** A local Supabase stack's URL (as receipts/index.ts reads it), so the stand-in never runs on hosted. */
function isLocalStack(url: string | undefined): boolean {
  try {
    const host = new URL(url ?? '').hostname.toLowerCase();
    return LOCAL_HOSTS.has(host) || host.startsWith('supabase_kong');
  } catch {
    return false;
  }
}

const SCOPE_RE = /^(all|all:[0-9a-f-]{36}|[0-9a-f-]{36})$/;

function fakeAllowed(): boolean {
  if ((Deno.env.get('DEAL_IDEAS_MODEL') ?? '').trim() !== 'fake') return false;
  return isLocalStack(Deno.env.get('SUPABASE_URL')) || Deno.env.get('ALLOW_FAKE_IDEAS') === '1';
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}

Deno.serve(handle('deal-ideas', async (req) => {
  if (req.method !== 'POST') return json({ error: 'BAD_REQUEST', message: 'POST only' }, 405);
  const read = await readJsonBody<{ action?: unknown; venue_scope?: unknown }>(req, {
    maxBytes: 2 * KB,
    badJson: () => json({ error: 'BAD_REQUEST', message: 'invalid JSON body' }, 400),
  });
  if (!read.ok) return read.response;
  if (read.value.action !== 'suggest') return json({ error: 'BAD_REQUEST', message: "action must be 'suggest'" }, 400);
  const vs = read.value.venue_scope;
  const scope = typeof vs === 'string' && SCOPE_RE.test(vs) ? vs : null;

  const service = createServiceClient();
  const auth = await requireStaffRole(req, service, ['owner']);
  if (auth instanceof Response) return auth;

  // 1. The input, as the owner.
  const caller = callerClient(req, scope ? { 'x-venue-scope': scope } : {});
  const inputsRes = await caller.schema('app').rpc('deal_idea_inputs');
  if (inputsRes.error) {
    const code = inputsRes.error.message?.includes('FORBIDDEN') ? 'FORBIDDEN' : 'UPSTREAM';
    if (code === 'UPSTREAM') logError('deal-ideas', inputsRes.error, 'deal_idea_inputs failed');
    return errorResponse(code, code === 'FORBIDDEN' ? 403 : 502);
  }
  const inputs = readInputs(inputsRes.data);
  if (!inputs) return errorResponse('UPSTREAM', 502);

  // 2. Nothing to suggest for.
  if (usableGroups(inputs).length === 0) return json({ count: 0, reason: 'no_groups', dropped: [] });

  // 3. The ideas.
  let ideas: StoredIdea[];
  let dropped: string[] = [];
  let source: 'model' | 'fake';
  if (fakeAllowed()) {
    ideas = fakeIdeas(inputs);
    source = 'fake';
  } else {
    const settings = await service.from('platform_settings').select('llm_default_model').eq('id', true).maybeSingle();
    const model = (settings.data as { llm_default_model?: string | null } | null)?.llm_default_model ?? null;
    const provider = providerFromEnv((n) => Deno.env.get(n), model);
    if (!provider) return errorResponse('NOT_CONFIGURED', 503);

    const budget = await service.schema('app').rpc('llm_begin_request');
    if (budget.error) {
      const msg = budget.error.message ?? '';
      if (msg.includes('LLM_DAILY_QUOTA') || msg.includes('LLM_MONTHLY_CAP')) {
        const which = msg.includes('LLM_MONTHLY_CAP') ? 'LLM_MONTHLY_CAP' : 'LLM_DAILY_QUOTA';
        return json({ error: which, code: which }, 429);
      }
      logError('deal-ideas', budget.error, 'budget gate failed');
      return errorResponse('UPSTREAM', 502);
    }

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), CALL_MS);
    let usage = { input: 0, cache_write: 0, cache_read: 0, output: 0 };
    try {
      const turn = await provider.generate({
        system: DEAL_SYSTEM,
        messages: [{ role: 'user', content: dealUserTurn(inputs) }],
        maxTokens: DEAL_IDEAS_MAX_TOKENS,
        effort: 'medium',
        schema: DEAL_SCHEMA,
        signal: abort.signal,
      });
      usage = turn.usage;
      if (turn.stop_reason === 'refusal') return errorResponse('UPSTREAM', 502);
      const checked = checkIdeas(parseJson(textOf(turn.content)), inputs);
      ideas = checked.ideas;
      dropped = checked.dropped;
    } catch (e) {
      logError('deal-ideas', e, 'model call failed');
      return errorResponse(abort.signal.aborted ? 'TIMEOUT' : 'UPSTREAM', abort.signal.aborted ? 504 : 502);
    } finally {
      clearTimeout(timer);
      // Spent is spent: recorded whatever happened to the answer.
      const rec = await service.schema('app').rpc('llm_record_usage', {
        p_model: provider.model,
        p_input: usage.input,
        p_cache_write: usage.cache_write,
        p_cache_read: usage.cache_read,
        p_output: usage.output,
        p_model_calls: 1,
        p_surface: DEAL_IDEAS_SURFACE,
      });
      if (rec.error) console.error('[deal-ideas] usage not recorded', rec.error.message);
    }
    source = 'model';
  }

  if (ideas.length === 0) return json({ count: 0, reason: 'none_kept', dropped });

  // 4. Stored (checked again by the database).
  const stored = await service.schema('app').rpc('deal_ideas_store', {
    p_venue: inputs.venueId,
    p_ideas: ideas,
    p_source: source,
  });
  if (stored.error) {
    logError('deal-ideas', stored.error, 'deal_ideas_store failed');
    return errorResponse('UPSTREAM', 502);
  }
  return json({ count: ideas.length, dropped, source });
}));
