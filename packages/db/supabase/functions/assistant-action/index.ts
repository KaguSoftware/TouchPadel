/**
 * assistant-action — the owner's Confirm or Cancel on an action card
 * (Majed 2026-12-17; catalog and rules: _shared/assistant/actions.ts, the run:
 * _shared/assistant/actionRun.ts).
 *
 * Request  POST { action: 'confirm' | 'cancel', message_id: uuid, proposal_id: uuid, pin?: string, venue_scope?: uuid }
 *          owner session only.
 * Response JSON { status: 'done' | 'failed' | 'cancelled', proposal }   (the card as stored after the press)
 *          400 INVALID_REQUEST | PIN_REQUIRED · 401 AUTH_REQUIRED · 403 FORBIDDEN · 404 NOT_FOUND ·
 *          409 ACTION_NOT_PENDING | ACTION_EXPIRED · 500 INTERNAL
 *
 * The proposal lives on its assistant message (`sources[].action`), which only
 * the service role writes (0329), so the owner cannot plant or edit one. A
 * press CLAIMS it first: one UPDATE that matches only while the stored status
 * is still `proposed`, so two presses (two devices, a double tap) run it once.
 * The steps then run as the OWNER's own session through the same `app.*` RPCs
 * the operator calls: the database checks the role, locks, audits (the owner
 * is the actor) and refuses exactly as on the page. No business rule lives
 * here. The PIN goes to the RPC and nowhere else.
 */
import { callerClient, createServiceClient } from '../_shared/supabase.ts';
import { requireStaffRole } from '../_shared/auth.ts';
import { handle, isUuid, json, KB, logError, mapPgError, readJsonBody } from '../_shared/http.ts';
import type { ActionProposal } from '../_shared/assistant/actions.ts';
import { confirmRefusal, proposalIn, runAction, withProposal } from '../_shared/assistant/actionRun.ts';

const MAX_BODY = 2 * KB;
const WHERE = 'assistant-action';

const bad = (message: string) => json({ error: 'INVALID_REQUEST', code: 'INVALID_REQUEST', message }, 400);

Deno.serve(handle(WHERE, async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED', code: 'METHOD_NOT_ALLOWED', message: 'POST only' }, 405);
  const service = createServiceClient();

  const read = await readJsonBody<{ action?: unknown; message_id?: unknown; proposal_id?: unknown; pin?: unknown; venue_scope?: unknown }>(req, {
    maxBytes: MAX_BODY,
    badJson: () => bad('invalid JSON body'),
  });
  if (!read.ok) return read.response;
  const body = read.value;
  if (body.action !== 'confirm' && body.action !== 'cancel') return bad('action must be confirm or cancel');
  if (!isUuid(body.message_id)) return bad('message_id must be a uuid');
  if (!isUuid(body.proposal_id)) return bad('proposal_id must be a uuid');
  if (body.venue_scope !== undefined && body.venue_scope !== null && !isUuid(body.venue_scope)) return bad('venue_scope must be a uuid');
  const pin = typeof body.pin === 'string' && body.pin.trim() ? body.pin.trim() : null;

  const auth = await requireStaffRole(req, service, ['owner']);
  if (auth instanceof Response) return auth;

  const { data: msg, error: msgErr } = await service.from('assistant_messages').select('id, conversation_id, role, sources').eq('id', body.message_id).maybeSingle();
  if (msgErr) {
    logError(WHERE, msgErr, 'message read failed');
    return json({ error: 'INTERNAL', code: 'INTERNAL' }, 500);
  }
  const row = msg as { id: string; conversation_id: string; role: string; sources: unknown } | null;
  const proposal = row && row.role === 'assistant' ? proposalIn(row.sources, body.proposal_id) : null;
  if (!row || !proposal) return json({ error: 'NOT_FOUND', code: 'NOT_FOUND', message: 'no such action card' }, 404);
  const { data: conv, error: convErr } = await service.from('assistant_conversations').select('owner_id').eq('id', row.conversation_id).maybeSingle();
  if (convErr) {
    logError(WHERE, convErr, 'conversation read failed');
    return json({ error: 'INTERNAL', code: 'INTERNAL' }, 500);
  }
  if (!conv || (conv as { owner_id: string }).owner_id !== auth.userId) return json({ error: 'FORBIDDEN', code: 'FORBIDDEN', message: 'not your chat' }, 403);

  if (body.action === 'confirm') {
    const refusal = confirmRefusal(proposal, pin, Date.now());
    if (refusal) {
      const status = refusal === 'PIN_REQUIRED' ? 400 : refusal === 'ACTION_UNKNOWN' ? 404 : 409;
      return json({ error: refusal, code: refusal, proposal }, status);
    }
  } else if (proposal.status !== 'proposed') {
    return json({ error: 'ACTION_NOT_PENDING', code: 'ACTION_NOT_PENDING', proposal }, 409);
  }

  // The claim: matches only while this card is still `proposed` on the stored row.
  const decided: ActionProposal = { ...proposal, status: body.action === 'confirm' ? 'running' : 'cancelled', decided_at: new Date().toISOString() };
  const claim = await service
    .from('assistant_messages')
    .update({ sources: withProposal(row.sources, decided) })
    .eq('id', row.id)
    .contains('sources', [{ action: { id: proposal.id, status: 'proposed' } }])
    .select('id');
  if (claim.error) {
    logError(WHERE, claim.error, 'claim failed');
    return json({ error: 'INTERNAL', code: 'INTERNAL' }, 500);
  }
  if (!claim.data?.length) return json({ error: 'ACTION_NOT_PENDING', code: 'ACTION_NOT_PENDING' }, 409);
  if (body.action === 'cancel') return json({ status: 'cancelled', proposal: decided });

  const venueScope = typeof body.venue_scope === 'string' ? body.venue_scope : null;
  const asOwner = callerClient(req, venueScope ? { 'x-venue-scope': venueScope } : {});
  const result = await runAction(proposal, pin, {
    rpc: async (name, params) => {
      const { data, error } = await asOwner.schema('app').rpc(name, params);
      if (!error) return { data, error: null };
      // Our refusals keep their code; anything else is a mapped code, its raw text only in the log.
      const mapped = mapPgError(error);
      if (error.code !== 'P0001') logError(WHERE, error, `step ${name}`);
      return { data: null, error: { code: mapped.code, ...(error.code === 'P0001' && error.hint ? { message: String(error.hint).slice(0, 120) } : {}) } };
    },
    readRow: async (table, id, columns) => {
      const { data, error } = await asOwner.from(table).select(['id', ...columns].join(',')).eq('id', id).maybeSingle();
      return error ? null : ((data as Record<string, unknown> | null) ?? null);
    },
  });

  // Store how it went; re-read first so a card the same message gained meanwhile is kept.
  const done: ActionProposal = { ...decided, status: result.status, result: { steps_done: result.steps_done, results: result.results, error: result.error } };
  const { data: again } = await service.from('assistant_messages').select('sources').eq('id', row.id).maybeSingle();
  const store = await service
    .from('assistant_messages')
    .update({ sources: withProposal((again as { sources?: unknown } | null)?.sources ?? row.sources, done) })
    .eq('id', row.id);
  if (store.error) logError(WHERE, store.error, `action ${proposal.id} ran (${result.status}) but its card was not updated`);
  return json({ status: result.status, proposal: done });
}));
