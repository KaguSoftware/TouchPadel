/**
 * The assistant's calls from the phone (the owner's, and a manager's since 0463).
 *
 *  - Reads go straight through `supabase.from('assistant_*')` under RLS (0108;
 *    a manager reads their own chats alone, 0463).
 *  - A scope change is the one RPC, `app.assistant_set_scopes`.
 *  - A question is `POST /functions/v1/assistant-chat`, answered as
 *    `text/event-stream`. React Native's own `fetch` buffers a whole response;
 *    `expo/fetch` streams the body, which is what lets the answer grow word by
 *    word. Same JWT header and refusal mapping as the operator's `streamEdge`;
 *    never cached, never retried (repeating a billed model call behind the
 *    owner's back is not a retry).
 *  - A press on an action card is `POST /functions/v1/assistant-action`, a plain
 *    JSON answer (decideAction).
 *  - The free guide is `POST /functions/v1/assistant-free` (sendFreeQuestion),
 *    the same stream for any staff role; it reads no data and stores nothing.
 *
 * No deadline: the Stop button is the deadline, and the function itself ends a
 * runaway turn at 50 s with an `error` event. A stream that ends without
 * `done`/`error`, or sends nothing for 45 s, is a lost connection (stream.ts).
 */
import { fetch as streamingFetch } from 'expo/fetch';
import type { ActionProposal } from '@touch/core/assistant/actions';
import type { AssistantScope } from '@touch/core/assistant/tools';
import { FREE_ASSISTANT_FN, type FreeAskBody } from '@touch/core/assistant/free';
import { asModelsPayload, refusalCode, type ModelsPayload } from '@touch/core/assistant/client';
import { freeRefusal } from '@touch/core/assistant/free-client';
import { supabase } from '../../lib/supabase';
import {
  AssistantStreamError,
  asUsageSummary,
  type ConversationRow,
  type UsageSummary,
  type MessageRow,
} from './chat';
import { FreeStreamError } from './free';
import { linkedController, readEvents, textReader } from './stream';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const assistantKeys = {
  all: ['assistant'] as const,
  conversations: ['assistant', 'conversations'] as const,
  conversation: (id: string) => ['assistant', 'conversation', id] as const,
  messages: (id: string) => ['assistant', 'messages', id] as const,
  models: ['assistant', 'models'] as const,
  usage: ['assistant', 'usage'] as const,
};

const CONVERSATION_COLUMNS = 'id, title, scopes, model, tokens, updated_at, created_at';

/**
 * The person's own chats, newest first. Always asked by person: the owner may
 * read a manager's chats under RLS (0463), and this list is not where they go.
 */
export async function fetchConversations(): Promise<ConversationRow[]> {
  const { data: auth } = await supabase.auth.getSession();
  const { data, error } = await supabase
    .from('assistant_conversations')
    .select(CONVERSATION_COLUMNS)
    .eq('owner_id', auth.session?.user.id ?? '')
    .is('archived_at', null)
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as ConversationRow[];
}

export async function fetchConversation(id: string): Promise<ConversationRow | null> {
  const { data, error } = await supabase
    .from('assistant_conversations')
    .select(CONVERSATION_COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as ConversationRow | null;
}

export async function fetchMessages(conversationId: string): Promise<MessageRow[]> {
  const { data, error } = await supabase
    .from('assistant_messages')
    .select(
      // `feedback`: the owner's thumb (assistant_feedback, 0422), a one-to-one embed; null = not rated.
      'id, conversation_id, seq, role, content, sources, gate, tokens, created_at, feedback:assistant_feedback(rating,note)',
    )
    .eq('conversation_id', conversationId)
    .order('seq', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as MessageRow[];
}

/**
 * `assistant_rate_message` (0422): the owner's thumb on a stored answer; `rating` 0 clears.
 * Refused as FORBIDDEN, ASSISTANT_MESSAGE_NOT_FOUND, ASSISTANT_NOT_RATEABLE or INVALID_ARGUMENT.
 * The generated `Database` type does not have it until 0422 is regenerated, so the call goes
 * through an untyped view of `rpc` (the pattern of playProfile/api.ts).
 */
export async function rateMessage(
  messageId: string,
  rating: -1 | 0 | 1,
  note: string | null = null,
): Promise<void> {
  const app = supabase.schema('app');
  const rpc = app.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
  const { error } = await rpc.call(app, 'assistant_rate_message', {
    p_message_id: messageId,
    p_rating: rating,
    p_note: note,
  });
  if (error) throw error;
}

/** `assistant_set_scopes` (0108): validates against the catalog and returns the row. */
export async function setScopes(
  conversationId: string,
  scopes: readonly AssistantScope[],
): Promise<void> {
  const { error } = await supabase
    .schema('app')
    .rpc('assistant_set_scopes', { p_id: conversationId, p_scopes: [...scopes] });
  if (error) throw error;
}

/** The venue default and every model with rates (0114). */
export async function fetchModels(): Promise<ModelsPayload> {
  const { data, error } = await supabase.schema('app').rpc('assistant_models');
  if (error) throw error;
  return asModelsPayload(data);
}

/** The month's spend so far and the cap (`assistant_usage`, read-only). */
export async function fetchUsage(): Promise<UsageSummary> {
  const { data, error } = await supabase.schema('app').rpc('assistant_usage', {});
  if (error) throw error;
  return asUsageSummary(data);
}

/** This chat's model; `null` follows the venue default. Refused with ASSISTANT_MODEL_NOT_PRICED when unpriced. */
export async function setModel(conversationId: string, model: string | null): Promise<void> {
  // The generated type says `string`; the function takes null as "follow the default" (0114).
  const { error } = await supabase
    .schema('app')
    .rpc('assistant_set_model', { p_id: conversationId, p_model: model as string });
  if (error) throw error;
}

export interface ChatRequest {
  conversation_id: string | null;
  text: string;
  lang: 'en' | 'ar';
  /** A new chat carries its checked set; an existing row already has its own. */
  scopes?: readonly AssistantScope[];
  /** A new chat carries its chosen model (null = venue default); an existing row has its own. */
  model?: string;
  /** The branch the owner is looking at (the staff venue picker); forwarded server to server. */
  venue_scope?: string;
}

export interface StreamOptions {
  /** Called once per SSE event, in order, with the JSON-parsed `data`. */
  onEvent: (name: string, data: unknown) => void;
  /** The Stop button. Whether it was pressed is read from `signal.aborted`, not from the error. */
  signal?: AbortSignal;
}

async function readJson(res: { text(): Promise<string> }): Promise<unknown> {
  const text = await res.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

/** One question. Events arrive through `onEvent`; resolves when the stream ends. */
export async function sendMessage(req: ChatRequest, opts: StreamOptions): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new AssistantStreamError('AUTH_REQUIRED', 'no session');

  const link = linkedController(opts.signal);
  const res = await streamingFetch(`${supabaseUrl}/functions/v1/assistant-chat`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: supabaseAnonKey,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(req),
    signal: link.signal,
  });

  if (!res.ok) {
    // Auth and quota refuse as plain JSON before the stream starts.
    throw new AssistantStreamError(refusalCode(res.status, await readJson(res)));
  }
  await readStream(res, opts, link);
}

/** A press on a card is a handful of RPCs; past this the stored card is read again instead. */
const ACTION_TIMEOUT_MS = 60_000;

/** `assistant-action` said no. `code` is the server's own, so mapErrorToKey finds its words. */
export class ActionRefused extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'ActionRefused';
    this.code = code;
  }
}

/**
 * A press on an action card. Confirm runs the card's steps as the person who
 * pressed; Cancel closes it. Answers the card as stored after the press.
 * Refused with ACTION_NOT_PENDING when another press won, ACTION_EXPIRED after
 * a day, PIN_REQUIRED, PIN_INVALID (the card keeps waiting) or PIN_LOCKED.
 * Never retried: the card itself says whether the first press went through.
 */
export async function decideAction(press: {
  messageId: string;
  proposalId: string;
  decision: 'confirm' | 'cancel';
  pin?: string;
  venueId: string | null;
}): Promise<{ status: string; proposal: ActionProposal }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ActionRefused('AUTH_REQUIRED');

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ACTION_TIMEOUT_MS);
  try {
    const res = await streamingFetch(`${supabaseUrl}/functions/v1/assistant-action`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: press.decision,
        message_id: press.messageId,
        proposal_id: press.proposalId,
        ...(press.pin ? { pin: press.pin } : {}),
        ...(press.venueId ? { venue_scope: press.venueId } : {}),
      }),
      signal: ac.signal,
    });
    const body = (await readJson(res)) as { code?: unknown; status?: unknown; proposal?: unknown } | null;
    if (!res.ok) throw new ActionRefused(typeof body?.code === 'string' ? body.code : 'INTERNAL');
    return body as { status: string; proposal: ActionProposal };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One question to the free assistant (`assistant-free`, owner call
 * 2026-10-16): any staff role, Groq's free tier, no business data, nothing
 * stored. Same header, stream and Stop as `sendMessage`; a refusal before the
 * stream throws FreeStreamError with its scope and wait. Never retried.
 */
export async function sendFreeQuestion(body: FreeAskBody, opts: StreamOptions): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new FreeStreamError({ code: 'AUTH_REQUIRED' }, 'no session');

  const link = linkedController(opts.signal);
  const res = await streamingFetch(`${supabaseUrl}/functions/v1/${FREE_ASSISTANT_FN}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: supabaseAnonKey,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal: link.signal,
  });

  if (!res.ok) throw new FreeStreamError(freeRefusal(res.status, await readJson(res)));
  await readStream(res, opts, link);
}

type StreamResponse = Awaited<ReturnType<typeof streamingFetch>>;

/**
 * Hand every SSE event of a 2xx answer to `onEvent`, in order. A body that ends
 * without `done`/`error`, or goes 45 s without a byte, throws StreamLostError
 * (stream.ts); `link` is the request's own controller, which the watchdog aborts.
 */
async function readStream(res: StreamResponse, opts: StreamOptions, link: AbortController): Promise<void> {
  const reader = res.body ? res.body.getReader() : textReader(await res.text());
  await readEvents(reader, opts.onEvent, { abort: () => link.abort() });
}
