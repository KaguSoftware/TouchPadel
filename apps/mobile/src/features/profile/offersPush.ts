/**
 * Deal notifications (0427; App Store 4.5.4): a promotional push needs the guest's own yes and a
 * way to say no again inside the app. Off by default (Majed, 2026-11-15); the guest turns it on
 * from Settings ("Deals and offers"), the one-time question on Points & rewards, or the box on
 * sign-up. The server's three columns on the guest's own profile row are the only truth:
 * `offers_push`, when it last changed, and `offers_push_asked_at` (null until the guest first
 * answered yes or no, which is what lets the question be asked once).
 *
 * A deal reaches a phone only when `offers_push` is on AND the profile has a push token, so a yes
 * also asks the OS for permission (features/profile/useOffersPush.ts); what that ends in is
 * `offersOnNotice`. PURE (vitest).
 */
import type { PushOutcome } from './pushSync';

export interface OffersPush {
  on: boolean;
  /** When the guest last turned it on or off (server time). */
  at: string | null;
  /** When the guest first answered (server time); null = never asked. */
  askedAt: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * The profile row's three columns or `set_offers_push`'s answer (the same names). Anything that
 * is not an object reads as null: not known, so nothing is shown.
 */
export function parseOffersPush(raw: unknown): OffersPush | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    on: r.offers_push === true,
    at: str(r.offers_push_at),
    askedAt: str(r.offers_push_asked_at),
  };
}

/**
 * Whether Points & rewards asks "Get deals by notification?": only for an account (an anonymous
 * café session has no profile to hold the answer), only once the answer is read (a server
 * without 0427 or a failed read is never a question), and only while it was never answered.
 */
export function shouldAskOffers(args: { member: boolean; prefs: OffersPush | null | undefined }): boolean {
  return args.member && !!args.prefs && args.prefs.askedAt === null;
}

/**
 * What the guest is told after a yes, from the push registration that follows it. The yes is
 * saved either way (it is the guest's answer); this only says whether a deal can reach them.
 *   registered   nothing more to say
 *   denied       notifications are off for the app in the phone's settings: say so plainly
 *   unavailable  this phone cannot take push (simulator, Expo Go)
 *   failed       a fault (no network, a token mint that threw)
 */
export type OffersNotice = 'denied' | 'unavailable' | 'error' | null;

export function offersOnNotice(outcome: PushOutcome): OffersNotice {
  switch (outcome) {
    case 'registered':
      return null;
    case 'denied':
      return 'denied';
    case 'unavailable':
      return 'unavailable';
    case 'failed':
      return 'error';
  }
}
