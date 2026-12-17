/**
 * What an action card shows and allows (the owner assistant's writes, Majed
 * 2026-12-17; the proposal itself is @touch/core/assistant/actions). Pure, so
 * the node tests pin it; ActionCard.tsx draws it.
 */
import type { ActionProposal } from '@touch/core/assistant/actions';

export type CardState = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired';

export interface CardView {
  state: CardState;
  /** Confirm and Cancel are drawn (a card still waiting, not expired). */
  canDecide: boolean;
  /** The PIN box is drawn. */
  needsPin: boolean;
  /** For a failed card: the step it stopped at (1-based), of how many, and how many ran first. */
  failure: { code: string; step: number; total: number; done: number } | null;
}

/** The steps a finished run counted: the run's own record, never a guess from the catalog. */
function totalOf(p: ActionProposal): number {
  const r = p.result;
  if (!r) return 0;
  return Math.max(r.steps_done, (r.error?.step ?? -1) + 1, r.results?.length ?? 0);
}

export function cardView(p: ActionProposal, now: number): CardView {
  const expired = p.status === 'proposed' && Date.parse(p.expires_at) <= now;
  const state: CardState = expired ? 'expired' : p.status;
  const err = p.status === 'failed' ? p.result?.error : undefined;
  return {
    state,
    canDecide: state === 'proposed',
    needsPin: state === 'proposed' && p.pin,
    failure: err ? { code: err.code, step: err.step + 1, total: Math.max(totalOf(p), err.step + 1), done: p.result?.steps_done ?? 0 } : null,
  };
}

/** A PIN the server will take: 4 to 12 digits (0381). */
export function pinOk(pin: string): boolean {
  return /^\d{4,12}$/.test(pin.trim());
}

/** The card's status words, as a catalog key under ws.owner.assistant.action.status. */
export function statusKey(state: CardState): `ws.owner.assistant.action.status.${CardState}` {
  return `ws.owner.assistant.action.status.${state}`;
}
