/**
 * Deal ideas (0427): the shapes app.deal_ideas_overview and
 * app.deal_idea_preview return, read defensively, plus the pure helpers the
 * panel and its tests share. Every count, money figure and time on the page is
 * the server's; this file only words them and checks the owner's edits before
 * they are sent (the server checks them again).
 */

export const DEAL_IDEAS_KEY = ['marketing', 'deal-ideas'] as const;

export type Segment = 'big_spenders' | 'slipping' | 'new_guests' | 'court_only' | 'cafe_only';
export const SEGMENTS: readonly Segment[] = ['big_spenders', 'slipping', 'new_guests', 'court_only', 'cafe_only'];

export interface DealRule {
  segment: Segment;
  days?: number;
  minSpendIqd?: number;
  quietDays?: number;
  minVisits?: number;
  lookbackDays?: number;
}

export interface Reach {
  guests: number;
  reachable: number;
  notOptedIn: number;
  noDevice: number;
}

export interface DealIdea extends Reach {
  id: string;
  rule: DealRule;
  percent: number;
  validDays: number;
  sendHour: number;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  whyEn: string;
  whyAr: string;
  source: 'model' | 'fake';
  createdAt: string;
}

export type SendStatus = 'draft' | 'scheduled' | 'live' | 'ended' | 'cancelled';

export interface DealSend {
  campaignId: string;
  promotionId: string | null;
  titleEn: string;
  titleAr: string;
  status: SendStatus;
  sendAt: string;
  endsAt: string | null;
  percent: number | null;
  perMinute: number;
  rule: DealRule | null;
  queued: number;
  pending: number;
  sent: number;
  skipped: number;
  cancelled: number;
  redemptions: number;
  dealOn: boolean;
}

export interface DealOverview {
  ideas: DealIdea[];
  sends: DealSend[];
  optedIn: number;
  lastSuggestedAt: string | null;
}

export interface DealPreview extends Reach {
  rule: DealRule;
  sendAt: string;
  perMinute: number;
  minutes: number;
  lastAt: string;
}

export interface DealApproved extends DealPreview {
  campaignId: string;
  promotionId: string;
  endsAt: string;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

export function readRule(raw: unknown): DealRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!SEGMENTS.includes(r.segment as Segment)) return null;
  const out: DealRule = { segment: r.segment as Segment };
  for (const k of ['days', 'minSpendIqd', 'quietDays', 'minVisits', 'lookbackDays'] as const) {
    if (typeof r[k] === 'number' && Number.isInteger(r[k])) out[k] = r[k] as number;
  }
  return out;
}

function readReach(r: Record<string, unknown>): Reach {
  return { guests: num(r.guests), reachable: num(r.reachable), notOptedIn: num(r.notOptedIn), noDevice: num(r.noDevice) };
}

export function readOverview(raw: unknown): DealOverview {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ideas: DealIdea[] = [];
  for (const x of Array.isArray(r.ideas) ? r.ideas : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    const rule = readRule(o.rule);
    if (typeof o.id !== 'string' || !rule) continue;
    ideas.push({
      id: o.id, rule, ...readReach(o),
      percent: num(o.percent), validDays: num(o.validDays), sendHour: num(o.sendHour, 14),
      titleEn: str(o.titleEn), titleAr: str(o.titleAr), bodyEn: str(o.bodyEn), bodyAr: str(o.bodyAr),
      whyEn: str(o.whyEn), whyAr: str(o.whyAr),
      source: o.source === 'fake' ? 'fake' : 'model', createdAt: str(o.createdAt),
    });
  }
  const sends: DealSend[] = [];
  for (const x of Array.isArray(r.sends) ? r.sends : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.campaignId !== 'string') continue;
    sends.push({
      campaignId: o.campaignId,
      promotionId: typeof o.promotionId === 'string' ? o.promotionId : null,
      titleEn: str(o.titleEn), titleAr: str(o.titleAr),
      status: (['draft', 'scheduled', 'live', 'ended', 'cancelled'] as const).includes(o.status as SendStatus) ? (o.status as SendStatus) : 'scheduled',
      sendAt: str(o.sendAt), endsAt: typeof o.endsAt === 'string' ? o.endsAt : null,
      percent: typeof o.percent === 'number' ? o.percent : null, perMinute: num(o.perMinute, 100),
      rule: readRule(o.rule),
      queued: num(o.queued), pending: num(o.pending), sent: num(o.sent), skipped: num(o.skipped),
      cancelled: num(o.cancelled), redemptions: num(o.redemptions), dealOn: o.dealOn !== false,
    });
  }
  return {
    ideas, sends, optedIn: num(r.optedIn),
    lastSuggestedAt: typeof r.lastSuggestedAt === 'string' ? r.lastSuggestedAt : null,
  };
}

export function readPreview(raw: unknown): DealPreview | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rule = readRule(r.rule);
  if (!rule) return null;
  return { rule, ...readReach(r), sendAt: str(r.sendAt), perMinute: num(r.perMinute, 100), minutes: num(r.minutes, 1), lastAt: str(r.lastAt) };
}

// ---------------------------------------------------------------------------
// What the owner may edit in a group, by segment, with the server's bounds
// (app.deal_rule_norm). The segment itself never changes in a review.
// ---------------------------------------------------------------------------
export type RuleField = 'minSpendIqd' | 'days' | 'minVisits' | 'quietDays' | 'lookbackDays';

export const RULE_FIELDS: Record<Segment, readonly { key: RuleField; min: number; max: number }[]> = {
  big_spenders: [{ key: 'minSpendIqd', min: 1000, max: 100_000_000 }, { key: 'days', min: 7, max: 180 }],
  slipping: [{ key: 'minVisits', min: 2, max: 50 }, { key: 'lookbackDays', min: 30, max: 365 }, { key: 'quietDays', min: 7, max: 180 }],
  new_guests: [{ key: 'days', min: 7, max: 90 }],
  court_only: [{ key: 'minVisits', min: 1, max: 50 }, { key: 'days', min: 14, max: 180 }],
  cafe_only: [{ key: 'minVisits', min: 1, max: 50 }, { key: 'days', min: 14, max: 180 }],
};

/** The draft's text fields → a rule, or the fields that are not whole numbers inside their bounds. */
export function ruleFromDraft(
  segment: Segment,
  draft: Partial<Record<RuleField, string>>,
): { ok: true; rule: DealRule } | { ok: false; bad: RuleField[] } {
  const rule: DealRule = { segment };
  const bad: RuleField[] = [];
  for (const f of RULE_FIELDS[segment]) {
    const t = (draft[f.key] ?? '').replace(/[,\s٬]/g, '').trim();
    const n = /^\d+$/.test(t) ? Number(t) : NaN;
    if (!Number.isInteger(n) || n < f.min || n > f.max) bad.push(f.key);
    else rule[f.key] = n;
  }
  return bad.length ? { ok: false, bad } : { ok: true, rule };
}

export function draftFromRule(rule: DealRule): Partial<Record<RuleField, string>> {
  const out: Partial<Record<RuleField, string>> = {};
  for (const f of RULE_FIELDS[rule.segment]) {
    const v = rule[f.key];
    if (typeof v === 'number') out[f.key] = String(v);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The deal, the words and the time
// ---------------------------------------------------------------------------
export const TITLE_MAX = 60;
export const BODY_MAX = 160;
export const PACES = [50, 100, 200] as const;

export function wholeIn(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

export function textProblems(t: { titleEn: string; titleAr: string; bodyEn: string; bodyAr: string }): 'missing' | 'long' | null {
  const vals = [t.titleEn, t.titleAr, t.bodyEn, t.bodyAr].map((v) => v.trim());
  if (vals.some((v) => v === '')) return 'missing';
  if (vals[0]!.length > TITLE_MAX || vals[1]!.length > TITLE_MAX || vals[2]!.length > BODY_MAX || vals[3]!.length > BODY_MAX) return 'long';
  return null;
}

/** 'YYYY-MM-DD' one day after `iso`. */
export function nextDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The hours offered for a send, 08:00 to 23:00 on the hour, as minutes of the day. */
export const SEND_MINUTES: readonly number[] = Array.from({ length: 16 }, (_, i) => (8 + i) * 60);

/** A send hour the model gave, clamped into the offered list. */
export function defaultSendMinutes(hour: number): number {
  const h = Math.min(23, Math.max(8, Math.round(hour)));
  return h * 60;
}

/** "HH:MM" for minutes of the day. */
export function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Where a send stands, for its line and its badge. */
export type SendPhase = 'scheduled' | 'sending' | 'sent' | 'stopped';

export function sendPhase(s: Pick<DealSend, 'status' | 'pending' | 'sent' | 'cancelled'>, nowMs: number, sendAtMs: number): SendPhase {
  if (s.status === 'cancelled' || (s.cancelled > 0 && s.pending === 0)) return 'stopped';
  if (s.pending === 0) return 'sent';
  if (s.status === 'live' || sendAtMs <= nowMs) return 'sending';
  return 'scheduled';
}
