/**
 * The action card's logic on the desktop: @touch/core/assistant/actionCard
 * (shared with the phone since 2026-12-29) plus this app's catalog keys.
 */
import type { CardState } from '@touch/core/assistant/actionCard';

export { cardView, pinOk, type CardState, type CardView } from '@touch/core/assistant/actionCard';

/** The card's status words, as a catalog key under ws.owner.assistant.action.status. */
export function statusKey(state: CardState): `ws.owner.assistant.action.status.${CardState}` {
  return `ws.owner.assistant.action.status.${state}`;
}
