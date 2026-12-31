/**
 * Edge-function client (operator-slice.md §6). Functions run server-side with
 * the caller's JWT; PostHog/Groq keys never reach the renderer.
 *
 * - 30 s in-memory cache of SUCCESSFUL responses keyed by `cacheKey ?? fn + body`.
 * - Status → HTTP class map; one automatic retry on 5xx (never on 503 NOT_CONFIGURED).
 * - A deadline per attempt (EDGE_TIMEOUT_MS, else 15 s): RequestTimeoutError.
 * - Throws `EdgeError`, whose `code` is the server's own code when the error
 *   catalogue knows it and `EDGE_<class>` otherwise; lib/errors.ts maps it like
 *   an RPC's code.
 */
import { isErrorCode } from '@touch/i18n';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  LONG_REQUEST_TIMEOUT_MS,
  RequestTimeoutError,
  normalizeTimeout,
  startDeadline,
} from '@touch/core';
import { supabase, supabaseAnonKey, supabaseUrl } from './supabase';
import { parseSseChunk, parseSseData } from '@touch/core/assistant/sse';

export type EdgeFunctionName =
  | 'analytics-posthog'
  | 'analytics-insights'
  | 'staff-admin'
  // Add coach (0460): makes a coach's sign-in, manager and owner.
  | 'coach-admin'
  | 'desk-customer-create'
  | 'telegram-diagnose'
  | 'assistant-chat'
  | 'assistant-index'
  | 'assistant-job'
  // The owner's Confirm on an assistant action card (2026-12-17).
  | 'assistant-action'
  | 'assistant-component'
  // The free AI (owner call 2026-10-16): Groq, every staff role, no business data.
  | 'assistant-free'
  // The owner's Launch of a new item (build-contracts-2026-09-23 §2.20, §5.3).
  | 'protocol-action'
  // Goods in's scanned receipts (0237): reads one with the connected model.
  | 'receipt-scan';

/** The HTTP class of a failed edge call (statusToEdgeCode). */
export type EdgeErrorCode =
  'NOT_CONFIGURED' | 'FORBIDDEN' | 'AUTH_REQUIRED' | 'UPSTREAM' | 'RATE_LIMITED' | 'UNKNOWN';

export class EdgeError extends Error {
  readonly status: number;
  /** The HTTP class, whatever the body said: what a screen tests (`kind === 'NOT_CONFIGURED'`). */
  readonly kind: EdgeErrorCode;
  /**
   * The code the JSON body named (`code`, or an upper-snake `error`), known to
   * the catalogue or not; null when the body had none. Never shown raw.
   */
  readonly serverCode: string | null;
  /**
   * The refusal as the error catalogue (@touch/i18n ERROR_CODE_KEYS) knows it:
   * the server's code when the catalogue has it (a SQL refusal the function
   * passed through, or its own, such as EMAIL_IN_USE or DUPLICATE_PHONE), else
   * `EDGE_<kind>`. Read like AppRpcError.code.
   */
  readonly code: string;
  /**
   * The JSON refusal body itself, when there was one: for the fields a caller
   * reads beyond the code (`assistant-free`'s 429 carries `scope` and
   * `retry_after_s`). Never shown raw.
   */
  readonly body: unknown;

  constructor(status: number, kind: EdgeErrorCode, message: string, serverCode?: string | null, body?: unknown) {
    super(message);
    this.name = 'EdgeError';
    this.status = status;
    this.kind = kind;
    this.serverCode = serverCode ?? null;
    this.body = body ?? null;
    this.code = serverCode && isErrorCode(serverCode) ? serverCode : `EDGE_${kind}`;
  }
}

export const EDGE_CACHE_TTL_MS = 30_000;

interface CacheEntry {
  expires: number;
  value: unknown;
}
const cache = new Map<string, CacheEntry>();

/** Drop cached responses; with a prefix only keys starting with it ("recheck"). */
export function invalidateEdgeCache(prefix?: string): void {
  if (prefix === undefined) {
    cache.clear();
    return;
  }
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

/** JSON with object keys sorted so equal bodies produce equal cache keys. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function bodyCode(body: unknown): string | undefined {
  if (body !== null && typeof body === 'object' && 'code' in body) {
    const code = (body as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  // staff-admin / desk-customer-create answer `{ error: 'DUPLICATE_PHONE', message }`:
  // an upper-snake `error` IS the code (a prose `error` string is not).
  if (body !== null && typeof body === 'object' && 'error' in body) {
    const err = (body as { error?: unknown }).error;
    return typeof err === 'string' && /^[A-Z][A-Z0-9_]*$/.test(err) ? err : undefined;
  }
  return undefined;
}

function bodyMessage(body: unknown): string | undefined {
  if (body !== null && typeof body === 'object') {
    const b = body as { message?: unknown; error?: unknown; reason?: unknown };
    for (const v of [b.message, b.error, b.reason]) if (typeof v === 'string') return v;
  }
  return undefined;
}

/** HTTP status (+ optional JSON body) → EdgeErrorCode. */
export function statusToEdgeCode(status: number, body?: unknown): EdgeErrorCode {
  if (status === 401) return 'AUTH_REQUIRED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503 && bodyCode(body) === 'NOT_CONFIGURED') return 'NOT_CONFIGURED';
  if (status >= 500) return 'UPSTREAM';
  return 'UNKNOWN';
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

export interface CallEdgeOptions {
  /** Override the cache key (default `${fn}:${stableStringify(body)}`). */
  cacheKey?: string;
  /** Cache TTL; 0 disables caching for this call. */
  ttlMs?: number;
  /**
   * Retry once on a 5xx. Defaults to on only for cacheable calls (ttlMs > 0):
   * an uncached call is a write or a billed model call, and a 502 from the
   * gateway can arrive after the function has committed — the retry then got
   * DUPLICATE_PHONE, or billed the model twice, for a call that had worked.
   */
  retry?: boolean;
  signal?: AbortSignal;
  /**
   * Deadline for one attempt, in ms; null for none. Default: EDGE_TIMEOUT_MS
   * for the function, else 15 s. A miss throws RequestTimeoutError (a
   * retryable TypeError: lib/errors.ts shows it as a connection problem).
   */
  timeoutMs?: number | null;
}

/**
 * The functions that are slow by nature: model calls, PostHog queries, the
 * Telegram round trip, the receipt reader (whose caller also brings its own
 * signal, scanReading.ts). Every other function gets the 15 s default.
 * streamEdge has no overall deadline (the owner's Stop button is the deadline),
 * only a stall watchdog: STREAM_STALL_MS with no byte at all.
 */
export const EDGE_TIMEOUT_MS: Partial<Record<EdgeFunctionName, number | null>> = {
  'analytics-posthog': LONG_REQUEST_TIMEOUT_MS,
  'analytics-insights': 90_000,
  'assistant-chat': LONG_REQUEST_TIMEOUT_MS,
  'assistant-component': 90_000,
  // Above the server's wall: a live job runs inside the accept request for up
  // to 50 s (jobRunner WALL_MS), so a shorter deadline called a job that was
  // still running and billing a failure.
  'assistant-job': 65_000,
  // A card runs up to four RPCs in a row as the owner.
  'assistant-action': 45_000,
  'assistant-index': 120_000,
  'telegram-diagnose': 30_000,
  'receipt-scan': 90_000,
};

/** The deadline a call to `fn` gets when its caller names none. */
export function edgeTimeoutMs(fn: EdgeFunctionName): number | null {
  const own = EDGE_TIMEOUT_MS[fn];
  return own === undefined ? DEFAULT_REQUEST_TIMEOUT_MS : own;
}

/**
 * One request under its deadline, the body read included (a function that
 * sends its headers and then stalls is cut at the same deadline). The caller's
 * own signal still aborts it, and that is not called a timeout.
 */
async function attempt(
  fn: EdgeFunctionName,
  url: string,
  init: RequestInit,
  timeoutMs: number | null,
  parent: AbortSignal | undefined,
): Promise<{ res: Response; payload: unknown }> {
  if (timeoutMs === null) {
    const res = await fetch(url, init);
    return { res, payload: await parseBody(res) };
  }
  const deadline = startDeadline(timeoutMs, parent);
  try {
    const res = await fetch(url, { ...init, signal: deadline.signal });
    return { res, payload: await parseBody(res) };
  } catch (error) {
    if (deadline.timedOut()) throw new RequestTimeoutError(timeoutMs, fn);
    throw error;
  } finally {
    deadline.clear();
  }
}

export function edgeCacheKey(fn: EdgeFunctionName, body: unknown): string {
  return `${fn}:${stableStringify(body)}`;
}

/** POST JSON to `/functions/v1/{fn}` with the staff JWT; resolves to the parsed JSON body. */
export async function callEdge<Req, Res>(
  fn: EdgeFunctionName,
  body: Req,
  opts: CallEdgeOptions = {},
): Promise<Res> {
  const key = opts.cacheKey ?? edgeCacheKey(fn, body);
  const ttl = opts.ttlMs ?? EDGE_CACHE_TTL_MS;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as Res;
  if (hit) cache.delete(key);

  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new EdgeError(401, 'AUTH_REQUIRED', 'no staff session');

  const url = `${supabaseUrl}/functions/v1/${fn}`;
  const init: RequestInit = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: supabaseAnonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body ?? {}),
    signal: opts.signal,
  };
  const timeoutMs = normalizeTimeout(opts.timeoutMs, edgeTimeoutMs(fn));

  let retried = !(opts.retry ?? ttl > 0);
  for (;;) {
    const { res, payload } = await attempt(fn, url, init, timeoutMs, opts.signal);
    if (res.ok) {
      if (ttl > 0) cache.set(key, { expires: Date.now() + ttl, value: payload });
      return payload as Res;
    }
    const code = statusToEdgeCode(res.status, payload);
    if (res.status >= 500 && code !== 'NOT_CONFIGURED' && !retried) {
      retried = true;
      continue;
    }
    throw new EdgeError(
      res.status,
      code,
      bodyMessage(payload) ?? `edge ${fn} failed with ${res.status}`,
      bodyCode(payload),
    );
  }
}

// ---------------------------------------------------------------------------
// streamEdge — the assistant's `text/event-stream` door (contracts §Lane D)
// ---------------------------------------------------------------------------

export interface StreamEdgeOptions {
  /** Called once per SSE event, in order, with the JSON-parsed `data`. */
  onEvent: (name: string, data: unknown) => void;
  /** The Stop button: aborting rejects the fetch with an AbortError. */
  signal?: AbortSignal;
  /** Longest wait with no byte at all before the stream is called dead (default STREAM_STALL_MS). */
  stallMs?: number;
}

/**
 * The assistant functions send a heartbeat comment every 15 s (assistant-chat;
 * 10 s for assistant-free), so three missed heartbeats with no byte at all
 * means the connection is gone even if the socket never says so.
 */
export const STREAM_STALL_MS = 45_000;

/**
 * The stream went silent for `stallMs` (no answer headers, no event, no
 * heartbeat) and was cut. The request was aborted; the server may still store
 * what it had. A TypeError like a network failure, which it is.
 */
export class StreamStalledError extends TypeError {
  readonly stallMs: number;
  constructor(stallMs: number) {
    super(`the stream sent nothing for ${stallMs} ms`);
    this.name = 'StreamStalledError';
    this.stallMs = stallMs;
  }
}

/** `p`, unless `ms` pass first: then `onStall` runs and the result is a StreamStalledError. */
function within<T>(p: Promise<T>, ms: number, onStall: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onStall();
      reject(new StreamStalledError(ms));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * POST to `/functions/v1/{fn}` and read the response as server-sent events.
 * Same JWT header and error mapping as `callEdge`: a non-2xx response is a
 * plain JSON body (the edge refuses auth and quota before it starts to stream)
 * and becomes an `EdgeError` through `statusToEdgeCode`. Never cached, never
 * retried: a stream that broke half-way already showed the owner half an
 * answer, and repeating a billed model call behind their back is not a retry.
 */
export async function streamEdge<Req>(fn: EdgeFunctionName, body: Req, opts: StreamEdgeOptions): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new EdgeError(401, 'AUTH_REQUIRED', 'no staff session');

  // One signal for the request: the caller's Stop, or the stall watchdog.
  const stallMs = opts.stallMs ?? STREAM_STALL_MS;
  const ac = new AbortController();
  const parent = opts.signal;
  const onParentAbort = () => ac.abort();
  if (parent?.aborted) ac.abort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  try {
    await readStream(fn, token, body, opts, ac, stallMs);
  } finally {
    parent?.removeEventListener('abort', onParentAbort);
  }
}

async function readStream<Req>(fn: EdgeFunctionName, token: string, body: Req, opts: StreamEdgeOptions, ac: AbortController, stallMs: number): Promise<void> {
  const res = await within(
    fetch(`${supabaseUrl}/functions/v1/${fn}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: supabaseAnonKey,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body ?? {}),
      signal: ac.signal,
    }),
    stallMs,
    () => ac.abort(),
  );

  if (!res.ok) {
    const payload = await parseBody(res);
    throw new EdgeError(
      res.status,
      statusToEdgeCode(res.status, payload),
      bodyMessage(payload) ?? `edge ${fn} failed with ${res.status}`,
      bodyCode(payload),
      payload,
    );
  }

  const emit = (events: readonly { event: string; data: string }[]) => {
    for (const ev of events) opts.onEvent(ev.event, parseSseData(ev.data));
  };

  if (!res.body) {
    // A 2xx with no streaming body (a test double, or a proxy that buffered
    // the whole thing): treat the text as one chunk.
    const text = await res.text();
    emit(parseSseChunk(text.endsWith('\n\n') ? text : `${text}\n\n`).events);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    // Any byte (an event or a heartbeat comment) resets the watchdog.
    const { value, done } = await within(reader.read(), stallMs, () => {
      ac.abort();
      void reader.cancel().catch(() => {});
    });
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseChunk(buffer);
    buffer = parsed.rest;
    emit(parsed.events);
  }
  buffer += decoder.decode();
  // A final event the server did not terminate with a blank line still counts.
  if (buffer.trim() !== '') emit(parseSseChunk(`${buffer}\n\n`).events);
}
