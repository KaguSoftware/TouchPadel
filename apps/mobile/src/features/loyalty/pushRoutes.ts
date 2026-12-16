/**
 * The deal push route and kind (0427): a deal the owner approved on Marketing reaches the guests
 * of its group who said yes to deal notifications (`profiles.offers_push`, features/profile/
 * offersPush.ts). send-push puts `{kind: 'deal_offer', route: 'deals', id: <promotion id>}` in
 * its data. PURE (vitest).
 *
 * The route is appended last to the guest routes (features/matches/pushRoutes.ts), as
 * packages/db/supabase/functions/_shared/guest-push.json appends it, and
 * `__tests__/pushRoutes.test.ts` holds the two equal. The KIND is not in the JSON's `kinds`
 * (send-push words a deal from its own message, send-push/dealMessage.ts), so it stays out of
 * GUEST_PUSH_KINDS and is known here alone: a deal in the foreground refreshes the deals, nothing
 * else. A tap opens Points & rewards, where the private deal is listed (`my_deals`).
 */

export const DEAL_PUSH_ROUTES = ['deals'] as const;
export type DealPushRoute = (typeof DEAL_PUSH_ROUTES)[number];

export const DEAL_PUSH_KIND = 'deal_offer';

export function isDealPushKind(value: unknown): value is typeof DEAL_PUSH_KIND {
  return value === DEAL_PUSH_KIND;
}
