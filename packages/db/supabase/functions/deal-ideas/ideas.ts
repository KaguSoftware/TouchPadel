/**
 * deal-ideas, the pure part (0427): what the model reads, the shape it must
 * answer in, the checks every idea passes before it is stored, and the
 * stand-in for local runs and CI.
 *
 * The rules this file holds the model to:
 *   - it only sees groups as counts and averages (app.deal_idea_inputs), never
 *     a person (SEC-29);
 *   - it picks a group by the option id it was shown and never invents one: the
 *     stored rule is the input's rule for that option, not anything it wrote;
 *   - every number in its words must be the idea's own percent or days (Latin
 *     or Arabic digits). A sentence quoting a spend, a count or a date it was
 *     not given would be believed, so the idea is dropped instead.
 *
 * Imported by index.ts and by packages/db/tests/deal-ideas.test.ts.
 */

export const DEAL_IDEAS_SURFACE = 'deal_ideas';
export const DEAL_IDEAS_MAX_TOKENS = 3000;
export const MAX_IDEAS = 4;

export interface GroupInput {
  option: string;
  rule: Record<string, unknown>;
  guests: number;
  reachable: number;
  notOptedIn: number;
  noDevice: number;
  avgSpend30Iqd: number;
  avgVisits30: number;
  cafeSharePct: number;
}

export interface DealInputs {
  venueId: string;
  today: string;
  optedIn: number;
  groups: GroupInput[];
  running: Array<{ rule: Record<string, unknown>; percent: number; endsAt: string | null }>;
}

export interface StoredIdea {
  rule: Record<string, unknown>;
  percent: number;
  validDays: number;
  sendHour: number;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  whyEn: string;
  whyAr: string;
}

/** Reads app.deal_idea_inputs defensively; null when it is not that shape. */
export function readInputs(raw: unknown): DealInputs | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.venueId !== 'string' || !Array.isArray(r.groups)) return null;
  const groups: GroupInput[] = [];
  for (const g of r.groups as unknown[]) {
    if (!g || typeof g !== 'object') continue;
    const o = g as Record<string, unknown>;
    if (typeof o.option !== 'string' || !o.rule || typeof o.rule !== 'object') continue;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    groups.push({
      option: o.option,
      rule: o.rule as Record<string, unknown>,
      guests: num(o.guests),
      reachable: num(o.reachable),
      notOptedIn: num(o.notOptedIn),
      noDevice: num(o.noDevice),
      avgSpend30Iqd: num(o.avgSpend30Iqd),
      avgVisits30: num(o.avgVisits30),
      cafeSharePct: num(o.cafeSharePct),
    });
  }
  return {
    venueId: r.venueId,
    today: typeof r.today === 'string' ? r.today : '',
    optedIn: typeof r.optedIn === 'number' ? r.optedIn : 0,
    groups,
    running: Array.isArray(r.running) ? (r.running as DealInputs['running']) : [],
  };
}

/** Groups worth suggesting for: at least three guests (a deal for one or two is a person, not a group). */
export function usableGroups(inputs: DealInputs): GroupInput[] {
  return inputs.groups.filter((g) => g.guests >= 3);
}

export const DEAL_SYSTEM = `You suggest deals for the guests of Touch Padel, a padel club with a café in Iraq. Money is Iraqi dinar (IQD).

You get groups of guests as counts and averages: who they are (a rule), how many there are, how many said yes to deal notifications and have the app ("reachable"), their average spend and visits in the last 30 days, and how much of their spend is café. You never see a person.

Suggest up to ${MAX_IDEAS} deals, each for ONE group, picked by its option id. A deal is a percent off the café bill (never the court fee), once per guest, running a few days from the send. For each: why this group and this deal (one or two short sentences for the owner), the percent (5 to 30; smaller for big spenders who come anyway, bigger to bring slipping or new guests back), the days it runs (3 to 14), the hour to send (10 to 21, when people decide where to go), and the notification: a short title and one sentence, in English and in natural Iraqi-friendly Modern Standard Arabic.

Rules:
- Skip a group that already has a running deal for the same rule, and groups with fewer than 3 guests.
- Prefer groups with reachable guests; if a group has none reachable, you may still suggest it but say so in why.
- Do not repeat the same group twice.
- The ONLY numbers you may write in any text are the deal's own percent and its own number of days. No spend, no counts, no dates, no prices, no other figures, in any digits.
- No names, no emojis, no exclamation marks in a row, no pressure tactics or false urgency. Warm, short, direct.
- Title at most 40 characters, the sentence at most 140, why at most 250, per language.`;

export function dealUserTurn(inputs: DealInputs): string {
  return JSON.stringify({
    today: inputs.today,
    guestsReachableAtAll: inputs.optedIn,
    groups: usableGroups(inputs),
    running: inputs.running,
  });
}

const TEXT = (max: number) => ({ type: 'string', maxLength: max });

export const DEAL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['ideas'],
  properties: {
    ideas: {
      type: 'array',
      maxItems: MAX_IDEAS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['option', 'percent', 'validDays', 'sendHour', 'titleEn', 'titleAr', 'bodyEn', 'bodyAr', 'whyEn', 'whyAr'],
        properties: {
          option: { type: 'string' },
          percent: { type: 'integer' },
          validDays: { type: 'integer' },
          sendHour: { type: 'integer' },
          titleEn: TEXT(60),
          titleAr: TEXT(60),
          bodyEn: TEXT(160),
          bodyAr: TEXT(160),
          whyEn: TEXT(300),
          whyAr: TEXT(300),
        },
      },
    },
  },
};

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** Every number written in a text, Latin, Arabic-Indic or Persian digits, as integers. */
export function numbersIn(text: string): number[] {
  const latin = text.replace(/[٠-٩۰-۹]/g, (d) => {
    const a = ARABIC_DIGITS.indexOf(d);
    return String(a >= 0 ? a : PERSIAN_DIGITS.indexOf(d));
  });
  return [...latin.replace(/(\d)[,٬](\d{3})/g, '$1$2').matchAll(/\d+/g)].map((m) => Number(m[0]));
}

function clean(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/**
 * The model's answer → the ideas that may be stored. Each must name a usable
 * option once, keep to the bounds, and quote no number but its percent and days.
 */
export function checkIdeas(raw: unknown, inputs: DealInputs): { ideas: StoredIdea[]; dropped: string[] } {
  const dropped: string[] = [];
  const ideas: StoredIdea[] = [];
  const byOption = new Map(usableGroups(inputs).map((g) => [g.option, g]));
  const seen = new Set<string>();
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { ideas?: unknown }).ideas)
    ? ((raw as { ideas: unknown[] }).ideas)
    : [];
  for (const item of list.slice(0, MAX_IDEAS)) {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const group = typeof o.option === 'string' ? byOption.get(o.option) : undefined;
    if (!group || seen.has(group.option)) {
      dropped.push('unknown_or_repeated_option');
      continue;
    }
    const int = (v: unknown, lo: number, hi: number) =>
      typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
    const percent = int(o.percent, 5, 30);
    const validDays = int(o.validDays, 3, 14);
    const sendHour = int(o.sendHour, 10, 21);
    const texts = {
      titleEn: clean(o.titleEn, 60), titleAr: clean(o.titleAr, 60),
      bodyEn: clean(o.bodyEn, 160), bodyAr: clean(o.bodyAr, 160),
      whyEn: clean(o.whyEn, 300), whyAr: clean(o.whyAr, 300),
    };
    if (percent === null || validDays === null || sendHour === null || Object.values(texts).some((t) => t === null)) {
      dropped.push('out_of_bounds');
      continue;
    }
    const allowed = new Set([percent, validDays]);
    if (Object.values(texts).some((t) => numbersIn(t as string).some((n) => !allowed.has(n)))) {
      dropped.push('unsupported_number');
      continue;
    }
    seen.add(group.option);
    ideas.push({ rule: group.rule, percent, validDays, sendHour, ...(texts as Record<keyof typeof texts, string>) });
  }
  return { ideas, dropped };
}

/**
 * The stand-in (DEAL_IDEAS_MODEL=fake on a local stack or with
 * ALLOW_FAKE_IDEAS=1): one fixed idea for each of the first three usable
 * groups, so the page, the approval and the queue can be exercised without a
 * key or a bill.
 */
export function fakeIdeas(inputs: DealInputs): StoredIdea[] {
  const words: Record<string, Omit<StoredIdea, 'rule'>> = {
    big_spenders: {
      percent: 10, validDays: 7, sendHour: 14,
      titleEn: 'A thank-you from Touch', titleAr: 'شكرًا من تاتش',
      bodyEn: 'You are one of our regulars: 10% off your café bill for the next 7 days.',
      bodyAr: 'أنت من ضيوفنا الدائمين: خصم 10% على فاتورة المقهى خلال الأيام 7 القادمة.',
      whyEn: 'Your best guests already come often; a small thank-you keeps them close without giving much away.',
      whyAr: 'أفضل ضيوفك يأتون كثيرًا أصلًا؛ شكر صغير يبقيهم قريبين دون أن تتنازل عن الكثير.',
    },
    slipping: {
      percent: 20, validDays: 7, sendHour: 17,
      titleEn: 'We miss you on court', titleAr: 'اشتقنا لك في الملعب',
      bodyEn: 'Come back this week: 20% off your café bill for 7 days.',
      bodyAr: 'عد إلينا هذا الأسبوع: خصم 20% على فاتورة المقهى لمدة 7 أيام.',
      whyEn: 'They used to come often and have gone quiet; a clear reason to come back this week.',
      whyAr: 'كانوا يأتون كثيرًا ثم توقفوا؛ سبب واضح للعودة هذا الأسبوع.',
    },
    new_guests: {
      percent: 15, validDays: 10, sendHour: 18,
      titleEn: 'Your second visit is on us, partly', titleAr: 'زيارتك الثانية علينا، جزئيًا',
      bodyEn: 'Thanks for trying Touch: 15% off your café bill on your next visit within 10 days.',
      bodyAr: 'شكرًا لتجربتك تاتش: خصم 15% على فاتورة المقهى في زيارتك القادمة خلال 10 أيام.',
      whyEn: 'New guests who come a second time tend to stay; this nudges that second visit.',
      whyAr: 'الضيوف الجدد الذين يعودون مرة ثانية غالبًا يستمرون؛ هذا يشجع الزيارة الثانية.',
    },
    court_only: {
      percent: 15, validDays: 7, sendHour: 16,
      titleEn: 'After the match, the café', titleAr: 'بعد المباراة، المقهى',
      bodyEn: 'Stay a little after you play: 15% off the café for 7 days.',
      bodyAr: 'ابقَ قليلًا بعد اللعب: خصم 15% في المقهى لمدة 7 أيام.',
      whyEn: 'They play but never order; a café deal turns a booking into a longer visit.',
      whyAr: 'يلعبون ولا يطلبون من المقهى؛ عرض المقهى يحوّل الحجز إلى زيارة أطول.',
    },
    cafe_only: {
      percent: 10, validDays: 7, sendHour: 15,
      titleEn: 'Your café, now with courts', titleAr: 'مقهاك، ومعه الملاعب',
      bodyEn: 'Thanks for coming to the café: 10% off your café bill for 7 days.',
      bodyAr: 'شكرًا لزيارتك المقهى: خصم 10% على فاتورة المقهى لمدة 7 أيام.',
      whyEn: 'They come for the café; keeping them coming is the first step to a first game.',
      whyAr: 'يأتون من أجل المقهى؛ استمرار زياراتهم أول خطوة نحو أول مباراة.',
    },
  };
  const out: StoredIdea[] = [];
  const segs = new Set<string>();
  for (const g of usableGroups(inputs)) {
    const seg = String(g.rule.segment);
    if (segs.has(seg) || !words[seg]) continue;
    segs.add(seg);
    out.push({ rule: g.rule, ...words[seg] });
    if (out.length === 3) break;
  }
  return out;
}
