/**
 * actionRun.ts — what the owner's Confirm does with a stored proposal
 * (actions.ts), with every database call injected so vitest drives it.
 * assistant-action/index.ts is the request, the owner check, the claim and
 * the store; this file decides:
 *
 *   * a proposal is confirmable only while `proposed` and not expired;
 *   * a PIN action needs the PIN typed on the card, and the PIN is passed to
 *     the RPC only: never stored, never in a result;
 *   * the rows an edit keeps (`{row}` sources) are re-read: when one changed
 *     since the card was drawn, nothing runs (ACTION_STALE), so a Confirm
 *     never writes back a value someone else changed meanwhile;
 *   * the steps run in order as the owner; a step's result feeds the later
 *     ones (`{ref}`); the first refusal stops the run and is kept with its
 *     step number. Steps that ran stay done (each RPC is its own
 *     transaction), and the card says which.
 *
 * Pure: imports only actions.ts.
 */
import { actionByName, planSteps, resolveRefs, rowReads, type ActionProposal } from './actions.ts';

export interface RpcError {
  /** Our P0001 code (`raise exception 'CODE'`) or the mapped code. */
  code: string;
  message?: string;
}

export interface ActionRunDeps {
  /** One `app.*` RPC as the owner. */
  rpc(name: string, params: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
  /** The current values of `columns` of one row of `table`, as the owner; null when gone. */
  readRow(table: string, id: string, columns: readonly string[]): Promise<Record<string, unknown> | null>;
}

export type ConfirmRefusal = 'ACTION_NOT_PENDING' | 'ACTION_EXPIRED' | 'PIN_REQUIRED' | 'ACTION_UNKNOWN';

/** Why a stored proposal cannot be confirmed now, or null when it can. */
export function confirmRefusal(p: ActionProposal, pin: string | null, now: number): ConfirmRefusal | null {
  if (!actionByName(p.action)) return 'ACTION_UNKNOWN';
  if (p.status !== 'proposed') return 'ACTION_NOT_PENDING';
  if (Date.parse(p.expires_at) <= now) return 'ACTION_EXPIRED';
  if (p.pin && !(pin && /^\d{4,12}$/.test(pin))) return 'PIN_REQUIRED';
  return null;
}

/** What a typed PIN is worth: null when it proved a manager's, else the refusal. */
export type PinRefusal = 'PIN_INVALID' | 'PIN_LOCKED' | 'UPSTREAM';

/**
 * Prove the card's PIN before anything is claimed or run (0463). The money
 * RPCs do not read `p_pin`: they take the single-use grant that
 * app.verify_manager_pin mints in its own transaction (0115), as the pages
 * do. Without this call every PIN card ended PIN_GRANT_REQUIRED. A wrong PIN
 * leaves the card waiting, so it can be typed again; the lockout after five is
 * the database's.
 */
export async function provePin(pin: string, rpc: ActionRunDeps['rpc']): Promise<PinRefusal | null> {
  let out: { data: unknown; error: RpcError | null };
  try {
    out = await rpc('verify_manager_pin', { p_pin: pin });
  } catch {
    return 'UPSTREAM';
  }
  if (out.error) return out.error.code === 'PIN_LOCKED' ? 'PIN_LOCKED' : 'UPSTREAM';
  return typeof out.data === 'string' && out.data ? null : 'PIN_INVALID'; // it RETURNS null for a wrong PIN
}

/** The parameters that carry a PIN: filled from the card, never stored. */
const PIN_PARAMS = new Set(['p_pin']);

/** Run a confirmed proposal's steps. Never throws: a thrown call is a failure of its step. */
export async function runAction(p: ActionProposal, pin: string | null, deps: ActionRunDeps): Promise<NonNullable<ActionProposal['result']> & { status: 'done' | 'failed' }> {
  const spec = actionByName(p.action);
  if (!spec) return { status: 'failed', steps_done: 0, error: { code: 'ACTION_UNKNOWN', step: 0 } };

  // What the card showed must still be true for the fields an edit keeps.
  for (const r of rowReads(spec)) {
    const id = p.args[r.arg];
    const now = typeof id === 'string' ? await deps.readRow(r.table, id, r.columns).catch(() => null) : null;
    if (!now) return { status: 'failed', steps_done: 0, error: { code: 'ACTION_STALE', step: 0, message: `${r.arg} no longer exists` } };
    for (const c of r.columns) {
      if (JSON.stringify(now[c] ?? null) !== JSON.stringify(p.rows[`${r.arg}.${c}`] ?? null)) {
        return { status: 'failed', steps_done: 0, error: { code: 'ACTION_STALE', step: 0, message: `${r.arg}.${c} changed since the card was made` } };
      }
    }
  }

  const steps = planSteps(spec, p.args, p.rows, p.id);
  const results: unknown[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const params = resolveRefs(step.params, results);
    if (typeof params === 'string') return { status: 'failed', steps_done: i, results, error: { code: 'STEP_INPUT_MISSING', step: i, message: params } };
    for (const k of Object.keys(params)) if (PIN_PARAMS.has(k)) params[k] = pin ?? '';
    let out: { data: unknown; error: RpcError | null };
    try {
      out = await deps.rpc(step.rpc, params);
    } catch {
      out = { data: null, error: { code: 'UPSTREAM' } };
    }
    if (out.error) return { status: 'failed', steps_done: i, results, error: { code: out.error.code, step: i, ...(out.error.message ? { message: out.error.message } : {}) } };
    results.push(out.data ?? null);
  }
  return { status: 'done', steps_done: steps.length, results };
}

/** The stored message's `sources` with one proposal replaced (the rest untouched, in order). */
export function withProposal(sources: unknown, next: ActionProposal): unknown[] {
  const list = Array.isArray(sources) ? sources : [];
  return list.map((item) => (item && typeof item === 'object' && 'action' in item && (item as { action?: { id?: unknown } }).action?.id === next.id ? { action: next } : item));
}

/** The proposal `id` stored on a message, or null. */
export function proposalIn(sources: unknown, id: string): ActionProposal | null {
  if (!Array.isArray(sources)) return null;
  for (const item of sources) {
    const a = item && typeof item === 'object' ? (item as { action?: unknown }).action : null;
    if (a && typeof a === 'object' && (a as { id?: unknown }).id === id) return a as ActionProposal;
  }
  return null;
}
