/**
 * deal_offer (0427): a deal notification the owner approved on Marketing.
 *
 * Unlike every other kind, the words are not a key into a string table: the
 * owner wrote (or kept) them in both languages, app.approve_deal_idea checked
 * their length and ran them through app.safe_line, and
 * app.marketing_push_release copied them into the payload. This picks the
 * reader's language, refuses a payload that lost a field (terminal, never
 * retried), and opens the Deals screen on a tap.
 *
 * Pure: imported by send-push/index.ts and by packages/db/tests/deal-ideas.test.ts.
 */
export type DealLang = 'en' | 'ar';

export type DealMessage =
  | { ok: true; title: string; body: string; data: Record<string, string> }
  | { ok: false; error: string };

const TITLE_MAX = 60;
const BODY_MAX = 160;

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

export function dealMessage(lang: DealLang, payload: Record<string, unknown>): DealMessage {
  const title = text(payload[`title_${lang}`], TITLE_MAX);
  const body = text(payload[`body_${lang}`], BODY_MAX);
  if (!title || !body) return { ok: false, error: 'DEAL_TEXT_MISSING' };
  if (payload.route !== 'deals') return { ok: false, error: 'BAD_ROUTE' };
  const data: Record<string, string> = { kind: 'deal_offer', route: 'deals' };
  if (typeof payload.promotion_id === 'string') data.id = payload.promotion_id;
  return { ok: true, title, body, data };
}
