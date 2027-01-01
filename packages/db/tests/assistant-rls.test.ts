/**
 * 0108–0112 — who may touch the assistant's tables and RPCs.
 *
 * Owner-only by decision 5, until 0475 gave a manager the assistant too, over
 * their own chats. Guest (anonymous session) and cashier get FORBIDDEN from
 * every granted RPC; they and a manager see RLS silence on the owner's rows;
 * the owner reads, inserts a conversation, archives it, sets scopes, and may
 * call each granted function. Messages and calls have no update/delete grant
 * for anyone; jobs are written by the service role only. Since 0329 messages
 * and calls have no client INSERT grant either (the owner's included): the
 * edge functions write them as the service role. Since 0405 conversations
 * have no client UPDATE grant (the owner's included) either: scopes, model
 * and archiving go through definer RPCs, the rest through the service role.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  stackAvailable,
  serviceClient,
  signedInClient,
  anonymousSessionClient,
  appRpc,
  outcome,
  SEED_STAFF,
  SEED_STAFF_IDS,
} from './helpers';

const up = await stackAvailable();
const NIL = '00000000-0000-4000-8000-000000000000';
const TABLES = ['assistant_conversations', 'assistant_messages', 'assistant_calls', 'assistant_jobs'] as const;

/** Every function 0108–0112 grants to authenticated, with owner-safe arguments. */
const GRANTED: { name: string; args: Record<string, unknown>; ownerOk: RegExp | null; ownerOnly?: true }[] = [
  { name: 'assistant_archive_conversation', args: { p_id: NIL }, ownerOk: /CONVERSATION_NOT_FOUND/ },
  { name: 'assistant_set_scopes', args: { p_id: NIL, p_scopes: ['howto'] }, ownerOk: /CONVERSATION_NOT_FOUND/ },
  { name: 'assistant_run_tool', args: { p_tool: 'list_staff', p_args: {} }, ownerOk: null },
  { name: 'assistant_count', args: { p_tool: 'list_staff', p_args: {} }, ownerOk: null },
  { name: 'assistant_search', args: { p_query: 'day close', p_embedding: null, p_kinds: null, p_limit: 3 }, ownerOk: null },
  { name: 'llm_price_micros', args: { p_model: 'claude-opus-5', p_input: 1, p_cache_write: 0, p_cache_read: 0, p_output: 0 }, ownerOk: null, ownerOnly: true },
  { name: 'assistant_usage', args: {}, ownerOk: null },
  { name: 'assistant_job_cancel', args: { p_id: NIL }, ownerOk: /JOB_NOT_FOUND/ },
];

describe.skipIf(!up)('assistant tables and RPCs: the owner, and a manager on their own chats (0475)', () => {
  let svc: SupabaseClient;
  let owner: SupabaseClient;
  let manager: SupabaseClient;
  let cashier: SupabaseClient;
  let guest: SupabaseClient;
  let conversationId: string;
  let jobId: string;

  beforeAll(async () => {
    svc = serviceClient();
    owner = await signedInClient(SEED_STAFF.owner);
    manager = await signedInClient(SEED_STAFF.manager);
    cashier = await signedInClient(SEED_STAFF.cashier);
    guest = await anonymousSessionClient();

    // Plant one of everything under the service role so "silence" is provable.
    const { data: conv, error: cErr } = await svc
      .from('assistant_conversations')
      .insert({ owner_id: SEED_STAFF_IDS.owner, title: 'rls probe', scopes: ['howto'] })
      .select('id')
      .single();
    if (cErr) throw new Error(cErr.message);
    conversationId = (conv as { id: string }).id;

    const { data: msg, error: mErr } = await svc
      .from('assistant_messages')
      .insert({ conversation_id: conversationId, seq: 1, role: 'user', content: [{ type: 'text', text: 'hi' }] })
      .select('id')
      .single();
    if (mErr) throw new Error(mErr.message);
    const messageId = (msg as { id: string }).id;

    const { error: kErr } = await svc
      .from('assistant_calls')
      .insert({ message_id: messageId, call_no: 1, model: 'claude-opus-5', input_tokens: 10, output_tokens: 5 });
    if (kErr) throw new Error(kErr.message);

    const { data: job, error: jErr } = await svc
      .from('assistant_jobs')
      .insert({ conversation_id: conversationId, message_id: messageId, plan: { question: 'q', calls: [] }, estimate: { rows: 0 } })
      .select('id')
      .single();
    if (jErr) throw new Error(jErr.message);
    jobId = (job as { id: string }).id;
  });

  afterAll(async () => {
    await svc.from('assistant_conversations').delete().eq('id', conversationId); // cascades
    await svc.from('assistant_conversations').delete().eq('title', 'rls owner insert');
    await Promise.all([owner, manager, cashier, guest].map((c) => c.auth.signOut()));
  });

  // ── tables ────────────────────────────────────────────────────────────────

  for (const table of TABLES) {
    it(`${table}: guest, cashier and manager get RLS silence; the owner sees rows`, async () => {
      for (const [who, c] of [['guest', guest], ['cashier', cashier], ['manager', manager]] as const) {
        const { data, error } = await c.from(table).select('id');
        expect(error, `${who} ${table}`).toBeNull();
        expect(data ?? [], `${who} ${table} should be empty`).toHaveLength(0);
      }
      const { data, error } = await owner.from(table).select('id');
      expect(error).toBeNull();
      expect((data ?? []).length).toBeGreaterThan(0);
    });
  }

  it('the manager cannot insert a conversation; the owner can, for their own account only', async () => {
    const { error: mErr } = await manager
      .from('assistant_conversations')
      .insert({ owner_id: SEED_STAFF_IDS.manager, title: 'rls manager insert' });
    expect(mErr).not.toBeNull();

    const { error: forgedErr } = await owner
      .from('assistant_conversations')
      .insert({ owner_id: SEED_STAFF_IDS.manager, title: 'rls forged owner' });
    expect(forgedErr, 'owner_id must be the caller').not.toBeNull();

    const { data, error } = await owner
      .from('assistant_conversations')
      .insert({ owner_id: SEED_STAFF_IDS.owner, title: 'rls owner insert' })
      .select('id, scopes')
      .single();
    expect(error).toBeNull();
    expect((data as { scopes: string[] }).scopes).toEqual(['howto']);
  });

  it('0405: nobody, the owner included, may update a conversation directly; nobody deletes one', async () => {
    // 0108 granted UPDATE (title, scopes, range, handles, tokens, updated_at):
    // an owner session could rewrite the chat's spend or its handle table.
    // Scopes move through app.assistant_set_scopes; the rest is the service role's.
    const { data: before } = await svc.from('assistant_conversations').select('scopes, tokens, handles, title').eq('id', conversationId).single();
    for (const [who, c] of [['owner', owner], ['manager', manager], ['guest', guest]] as const) {
      for (const patch of [{ scopes: ['howto', 'money'] }, { tokens: { cost_micros: 0 } }, { handles: { r1: NIL } }, { title: 'rewritten' }]) {
        const { error } = await c.from('assistant_conversations').update(patch).eq('id', conversationId);
        expect(error, `${who} update ${Object.keys(patch)[0]}`).not.toBeNull();
        expect(error?.code, `${who} update ${Object.keys(patch)[0]}`).toBe('42501');
      }
    }
    const { data: after } = await svc.from('assistant_conversations').select('scopes, tokens, handles, title').eq('id', conversationId).single();
    expect(after).toEqual(before);
    const { error: dErr, count } = await owner
      .from('assistant_conversations')
      .delete({ count: 'exact' })
      .eq('id', conversationId);
    // No delete grant: PostgREST answers permission denied.
    expect(dErr !== null || count === 0).toBe(true);
    const { data } = await svc.from('assistant_conversations').select('id').eq('id', conversationId);
    expect(data).toHaveLength(1);
  });

  it('messages and calls cannot be updated or deleted by the owner; jobs cannot be inserted', async () => {
    const { error: mErr } = await owner.from('assistant_messages').update({ seq: 99 }).eq('conversation_id', conversationId);
    expect(mErr).not.toBeNull();
    const { error: kErr } = await owner.from('assistant_calls').delete().gt('id', 0);
    expect(kErr).not.toBeNull();
    const { error: jErr } = await owner
      .from('assistant_jobs')
      .insert({ conversation_id: conversationId, plan: {}, estimate: {} });
    expect(jErr).not.toBeNull();
  });

  it('0329: nobody, the owner included, may insert a message or a call', async () => {
    // A planted message would reach the model's history and the gate's
    // trusted figures; a planted call would falsify the spend (0329 header).
    const { data: anyMsg } = await svc.from('assistant_messages').select('id').eq('conversation_id', conversationId).limit(1).single();
    const messageId = (anyMsg as { id: string }).id;
    for (const [who, c] of [['owner', owner], ['manager', manager], ['guest', guest]] as const) {
      const { error: mErr } = await c.from('assistant_messages').insert({
        conversation_id: conversationId, seq: 50, role: 'assistant',
        content: [{ type: 'text', text: 'planted' }], gate: { numbers: [123456] },
      });
      expect(mErr, `${who} assistant_messages insert`).not.toBeNull();
      expect(mErr?.code, `${who} assistant_messages insert`).toBe('42501');
      const { error: kErr } = await c.from('assistant_calls').insert({ message_id: messageId, call_no: 9, model: 'claude-opus-5-5', input_tokens: 1 });
      expect(kErr, `${who} assistant_calls insert`).not.toBeNull();
      expect(kErr?.code, `${who} assistant_calls insert`).toBe('42501');
    }
    const { data: planted } = await svc.from('assistant_messages').select('id').eq('conversation_id', conversationId).eq('seq', 50);
    expect(planted).toHaveLength(0);
  });

  it('app.assistant_readable_columns is readable by the owner and silent for the manager', async () => {
    const { data: ownerRows, error } = await owner.schema('app').from('assistant_readable_columns').select('table_name').limit(5);
    expect(error).toBeNull();
    expect((ownerRows ?? []).length).toBeGreaterThan(0);
    const { data: mgrRows, error: mErr } = await manager.schema('app').from('assistant_readable_columns').select('table_name').limit(5);
    expect(mErr).toBeNull();
    expect(mgrRows ?? []).toHaveLength(0);
  });

  // ── granted RPCs ──────────────────────────────────────────────────────────

  for (const fn of GRANTED) {
    it(`app.${fn.name}: ${fn.ownerOnly ? 'guest, cashier and manager' : 'guest and cashier'} get FORBIDDEN; the owner${fn.ownerOnly ? '' : ' and a manager'} passes the guard`, async () => {
      const refused = [['guest', guest], ['cashier', cashier], ...(fn.ownerOnly ? [['manager', manager] as const] : [])] as const;
      for (const [who, c] of refused) {
        const res = await appRpc(c, fn.name, fn.args).then(outcome);
        expect(res.ok, `${who} must not pass ${fn.name}`).toBe(false);
        expect(res.errorMessage, `${who} ${fn.name}`).toMatch(/FORBIDDEN/);
      }
      const res = await appRpc(owner, fn.name, fn.args).then(outcome);
      if (fn.ownerOk) {
        expect(res.ok).toBe(false);
        expect(res.errorMessage).toMatch(fn.ownerOk);
      } else {
        expect(res.ok, res.errorMessage).toBe(true);
      }
    });
  }

  it('assistant_set_scopes validates scopes and returns the row; archive stamps archived_at', async () => {
    const bad = await appRpc(owner, 'assistant_set_scopes', { p_id: conversationId, p_scopes: ['money', 'everything'] }).then(outcome);
    expect(bad.ok).toBe(false);
    expect(bad.errorMessage).toMatch(/ASSISTANT_UNKNOWN_SCOPE/);

    const badRange = await appRpc(owner, 'assistant_set_scopes', {
      p_id: conversationId, p_scopes: ['money'], p_range: { from: '2026-09-10', to: '2026-09-01' },
    }).then(outcome);
    expect(badRange.ok).toBe(false);
    expect(badRange.errorMessage).toMatch(/INVALID_RANGE/);

    const ok = await appRpc(owner, 'assistant_set_scopes', {
      p_id: conversationId, p_scopes: ['money', 'cafe', 'money'], p_range: { from: '2026-09-01', to: '2026-09-10' },
    }).then(outcome);
    expect(ok.ok, ok.errorMessage).toBe(true);
    const row = ok.data as { id: string; scopes: string[]; range: { from: string } };
    expect(row.id).toBe(conversationId);
    expect(row.scopes).toEqual(['cafe', 'money']);
    expect(row.range.from).toBe('2026-09-01');

    const arch = await appRpc(owner, 'assistant_archive_conversation', { p_id: conversationId }).then(outcome);
    expect(arch.ok, arch.errorMessage).toBe(true);
    expect((arch.data as { archived_at: string | null }).archived_at).not.toBeNull();
  });

  it('the service-only functions are not reachable by the owner', async () => {
    for (const [fn, args] of [
      ['assistant_job_transition', { p_id: jobId, p_status: 'accepted' }],
      ['claim_due_index', { p_limit: 1 }],
      ['assistant_upsert_chunk', { p: {} }],
      ['assistant_chunk_source', { p_kind: 'note', p_ref: NIL }],
      ['llm_record_usage', { p_model: 'x', p_input: 1, p_cache_write: 0, p_cache_read: 0, p_output: 0, p_model_calls: 1 }],
      ['assistant_bookings_list', { p_from: '2026-09-01', p_to: '2026-09-02' }],
      ['assistant_table_read', { p_table: 'courts' }],
      // 0405
      ['assistant_conversation_persist', { p_conversation_id: conversationId, p_handles: {}, p_usage: { input: 1 } }],
      ['assistant_job_claim_tick', { p_seconds: 60 }],
    ] as const) {
      const res = await appRpc(owner, fn, args as Record<string, unknown>).then(outcome);
      expect(res.ok, `${fn} must not be callable by the owner directly`).toBe(false);
      expect(res.errorMessage, fn).toMatch(/permission denied|not find the function|PGRST202/i);
    }
  });
});
