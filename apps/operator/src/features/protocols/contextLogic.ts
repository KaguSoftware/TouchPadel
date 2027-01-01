/**
 * What each step form reads besides its own step (build-contracts-2026-09-23
 * §2.9-§2.13, §5.4 "its context read"), read defensively, and what a form
 * opens with and sends that the field list alone cannot say:
 *
 *  - release `test`: the draft's recipe per size (app.release_test_context);
 *  - release `analysis`: what each size costs to make (app.release_cost), and
 *    the proposal's names to start from;
 *  - release `launch`: the readiness checks (app.release_readiness);
 *  - tournament `feasibility`: the bookings in the plan's windows
 *    (app.tournament_feasibility); `courts` and `marketing`: the plan the desk
 *    and marketing may see (app.tournament_context);
 *  - tournament `plan` and `feasibility`: the courts the waiting plan holds and
 *    what is in the way of the rest (app.tournament_court_holds, 0471);
 *  - price/promo `numbers` and `apply`: cost, margin and the last 30 days'
 *    sales of what the change touches (app.price_promo_numbers, MGMT only);
 *    for a lesson change (coaching 0285, X28) its `lesson` block: the type's
 *    figures before and after, and the places sold in 30 days with their
 *    value. No coach pay (C-28).
 */
import { COACHING_SHAPES } from '@touch/core/coaching';
import { isLessonChange, type PriceChangeKind } from '@touch/core/protocols';
import { formatIQD, formatNumber, isolate, type Locale, type MessageKey } from '@touch/i18n';
import type { Obj } from './formModel';
import { isObj } from './protocolLogic';
import { finalizeRenames, readNumbersRenames, type NumbersRename } from './renames';
import type { AddonRow, SizeRow } from './StepForm';

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const objs = (v: unknown): Obj[] => arr(v).filter(isObj);

export interface TestContext {
  sizes: { variant_id: string; name_en: string; name_ar: string; lines: { name_en: string; name_ar: string; qty: number; unit: string }[] }[];
}

export function readTestContext(raw: unknown): TestContext {
  return {
    sizes: objs(isObj(raw) ? raw.sizes : null)
      .filter((s) => typeof s.variant_id === 'string')
      .map((s) => ({
        variant_id: s.variant_id as string,
        name_en: str(s.name_en) ?? '',
        name_ar: str(s.name_ar) ?? '',
        lines: objs(s.lines).map((l) => ({ name_en: str(l.name_en) ?? '', name_ar: str(l.name_ar) ?? '', qty: num(l.qty) ?? 0, unit: str(l.unit) ?? '' })),
      })),
  };
}

export interface CostContext {
  sizes: { variant_id: string; name_en: string; name_ar: string; cost_iqd: number | null; cost_known: boolean }[];
  unknown_lines: string[];
}

export function readCost(raw: unknown): CostContext {
  const o = isObj(raw) ? raw : {};
  return {
    sizes: objs(o.sizes)
      .filter((s) => typeof s.variant_id === 'string')
      .map((s) => ({
        variant_id: s.variant_id as string,
        name_en: str(s.name_en) ?? '',
        name_ar: str(s.name_ar) ?? '',
        cost_iqd: num(s.cost_iqd),
        cost_known: s.cost_known === true,
      })),
    unknown_lines: arr(o.unknown_lines).filter((x): x is string => typeof x === 'string'),
  };
}

export const READINESS_KEYS = ['names', 'prices', 'photo', 'recipe', 'category'] as const;
export type ReadinessKey = (typeof READINESS_KEYS)[number];

export interface Readiness {
  ready: boolean;
  checks: { key: ReadinessKey; ok: boolean }[];
  warnings: ('allergens' | 'serve_temp')[];
}

export function readReadiness(raw: unknown): Readiness {
  const o = isObj(raw) ? raw : {};
  return {
    ready: o.ready === true,
    checks: objs(o.checks)
      .filter((c) => (READINESS_KEYS as readonly unknown[]).includes(c.key))
      .map((c) => ({ key: c.key as ReadinessKey, ok: c.ok === true })),
    warnings: objs(o.warnings)
      .map((w) => w.key)
      .filter((k): k is 'allergens' | 'serve_temp' => k === 'allergens' || k === 'serve_temp'),
  };
}

export interface Feasibility {
  /**
   * One row per court of each plan range: the live bookings and their guests,
   * and (0294, DB-34; OP-21) the lessons in the window and their students.
   */
  ranges: {
    court_name_en: string;
    court_name_ar: string;
    from: string;
    to: string;
    bookings: number;
    guests: number;
    lessons: number;
    students: number;
  }[];
}

/** 0471: one court and window of the plan; held, or what is booked in it. */
export interface CourtHolds {
  held: number;
  windows: {
    court_name_en: string;
    court_name_ar: string;
    from: string;
    to: string;
    held: boolean;
    in_the_way: { kind: string; name: string | null; from: string; to: string }[];
  }[];
}

export function readCourtHolds(raw: unknown): CourtHolds {
  const windows = objs(isObj(raw) ? raw.windows : null).map((w) => ({
    court_name_en: str(w.court_name_en) ?? '',
    court_name_ar: str(w.court_name_ar) ?? '',
    from: str(w.start_at) ?? '',
    to: str(w.end_at) ?? '',
    held: w.held === true,
    in_the_way: objs(w.in_the_way).map((r) => ({
      kind: str(r.kind) ?? '',
      name: str(r.name),
      from: str(r.start_at) ?? '',
      to: str(r.end_at) ?? '',
    })),
  }));
  return { held: windows.filter((w) => w.held).length, windows };
}

export function readFeasibility(raw: unknown): Feasibility {
  return {
    ranges: objs(isObj(raw) ? raw.ranges : null).map((r) => ({
      court_name_en: str(r.court_name_en) ?? '',
      court_name_ar: str(r.court_name_ar) ?? '',
      from: str(r.from) ?? '',
      to: str(r.to) ?? '',
      bookings: num(r.bookings) ?? 0,
      guests: num(r.guests) ?? 0,
      lessons: num(r.lessons) ?? 0,
      students: num(r.students) ?? 0,
    })),
  };
}

export interface TournamentContext {
  name_en: string;
  name_ar: string;
  class: string | null;
  /** 0359: every class of the plan; a server before it sends only `class`. */
  classes: string[];
  format: string | null;
  capacity: { unit: string; count: number } | null;
  ranges: { courts: { en: string; ar: string }[]; from: string; to: string }[];
  blocked: number;
}

export function readTournamentContext(raw: unknown): TournamentContext {
  const o = isObj(raw) ? raw : {};
  const cap = isObj(o.capacity) ? o.capacity : null;
  return {
    name_en: str(o.name_en) ?? '',
    name_ar: str(o.name_ar) ?? '',
    class: str(o.class),
    classes: Array.isArray(o.classes) ? o.classes.filter((c): c is string => typeof c === 'string') : str(o.class) ? [str(o.class)!] : [],
    format: str(o.format),
    capacity: cap && typeof cap.unit === 'string' && num(cap.count) !== null ? { unit: cap.unit, count: num(cap.count)! } : null,
    ranges: objs(o.ranges).map((r) => ({
      courts: objs(r.court_names).map((c) => ({ en: str(c.en) ?? '', ar: str(c.ar) ?? '' })),
      from: str(r.from) ?? '',
      to: str(r.to) ?? '',
    })),
    blocked: arr(o.blocked).length,
  };
}

export interface NumbersSize {
  variant_id: string | null;
  name_en: string;
  name_ar: string;
  current_price_iqd: number | null;
  new_price_iqd: number | null;
  cost_iqd: number | null;
  cost_known: boolean;
  margin_before_iqd: number | null;
  margin_after_iqd: number | null;
  units_30d: number;
  revenue_30d_iqd: number;
}

export interface NumbersAddon {
  modifier_id: string;
  group_name_en: string;
  group_name_ar: string;
  name_en: string;
  name_ar: string;
  current_delta_iqd: number | null;
  new_delta_iqd: number | null;
  count_30d: number;
  revenue_30d_iqd: number;
}

export interface PriceNumbers {
  change: PriceChangeKind | null;
  sizes: NumbersSize[];
  addons: NumbersAddon[];
  /** Wave 5 (§2.2, #9): the renames riding on the change; [] for every other change. */
  renames: NumbersRename[];
  promotion: { current_value: number | null; new_value: number | null; discount_cost_30d_iqd: number; units_30d: number; revenue_30d_iqd: number } | null;
  rate: { durations: { duration_min: number; current_price_iqd: number | null; new_price_iqd: number | null }[]; bookings_30d: number; revenue_30d_iqd: number } | null;
  featured: { current_pct: number | null; new_pct: number | null; units_30d: number; discount_cost_30d_iqd: number } | null;
  /** Coaching (0285): a lesson change's block; null for every other change. */
  lesson: NumbersLesson | null;
}

/**
 * `price_promo_numbers.lesson` (COACHING_SHAPES.price_promo_numbers_lesson,
 * X28): exactly its keys. A figure the server did not send is null ("—").
 */
export interface NumbersLesson {
  lesson_type_id: string;
  /** `coach_price` only; null for a type's own price. */
  coach_id: string | null;
  kind: string;
  name_en: string;
  name_ar: string;
  /** A coach price: the coach's own now, else the type's. */
  current_price_iqd: number | null;
  /** Once applied (a removed coach price falls back to the type's). */
  new_price_iqd: number | null;
  current_court_share_iqd: number | null;
  new_court_share_iqd: number | null;
  /** Sign-ups booked in the last 30 days (of that coach, for a coach price). */
  places_30d: number | null;
  /** What they were sold at. */
  owed_30d_iqd: number | null;
}

const LESSON_NUMBERS_KEYS = COACHING_SHAPES.price_promo_numbers_lesson.nested?.lesson ?? [];
const LESSON_TEXT_KEYS = new Set(['lesson_type_id', 'kind', 'name_en', 'name_ar']);

function readNumbersLesson(raw: unknown): NumbersLesson | null {
  if (!isObj(raw)) return null;
  const out: Obj = {};
  for (const k of LESSON_NUMBERS_KEYS) {
    if (k === 'coach_id') out[k] = str(raw[k]);
    else if (LESSON_TEXT_KEYS.has(k)) out[k] = str(raw[k]) ?? '';
    else out[k] = num(raw[k]);
  }
  return out as unknown as NumbersLesson;
}

type Tr = (key: MessageKey, params?: Record<string, string | number>) => string;

/**
 * The numbers step's lines for a lesson change (operator.md §5.14.2): the
 * price, then the court share (not for a coach price, which leaves it), and
 * "{name}: places sold in the last 30 days 40 · their value 1,200,000".
 */
export function lessonNumbersLines(l: NumbersLesson, tr: Tr, locale: Locale): string[] {
  const money = (v: number | null) => (v === null ? '—' : formatIQD(v, locale));
  const lines = [tr('ws.protocols.context.numbers.lessonPrice', { now: money(l.current_price_iqd), next: money(l.new_price_iqd) })];
  if (l.coach_id === null) {
    lines.push(tr('ws.protocols.context.numbers.lessonCourtShare', { now: money(l.current_court_share_iqd), next: money(l.new_court_share_iqd) }));
  }
  lines.push(
    tr('ws.protocols.context.numbers.lessonSold', {
      name: isolate(locale === 'ar' ? l.name_ar || l.name_en : l.name_en || l.name_ar),
      places: l.places_30d === null ? '—' : formatNumber(l.places_30d, locale),
      amount: money(l.owed_30d_iqd),
    }),
  );
  return lines;
}

export function readNumbers(raw: unknown): PriceNumbers {
  const o = isObj(raw) ? raw : {};
  const p = isObj(o.promotion) ? o.promotion : null;
  const r = isObj(o.rate) ? o.rate : null;
  const f = isObj(o.featured) ? o.featured : null;
  return {
    change: (str(o.change) as PriceChangeKind | null) ?? null,
    sizes: objs(o.sizes).map((s) => ({
      variant_id: str(s.variant_id),
      name_en: str(s.name_en) ?? '',
      name_ar: str(s.name_ar) ?? '',
      current_price_iqd: num(s.current_price_iqd),
      new_price_iqd: num(s.new_price_iqd),
      cost_iqd: num(s.cost_iqd),
      cost_known: s.cost_known === true,
      margin_before_iqd: num(s.margin_before_iqd),
      margin_after_iqd: num(s.margin_after_iqd),
      units_30d: num(s.units_30d) ?? 0,
      revenue_30d_iqd: num(s.revenue_30d_iqd) ?? 0,
    })),
    addons: objs(o.addons)
      .filter((a) => typeof a.modifier_id === 'string')
      .map((a) => ({
        modifier_id: a.modifier_id as string,
        group_name_en: str(a.group_name_en) ?? '',
        group_name_ar: str(a.group_name_ar) ?? '',
        name_en: str(a.name_en) ?? '',
        name_ar: str(a.name_ar) ?? '',
        current_delta_iqd: num(a.current_delta_iqd),
        new_delta_iqd: num(a.new_delta_iqd),
        count_30d: num(a.count_30d) ?? 0,
        revenue_30d_iqd: num(a.revenue_30d_iqd) ?? 0,
      })),
    renames: readNumbersRenames(o.renames),
    promotion: p
      ? {
          current_value: num(p.current_value),
          new_value: num(p.new_value),
          discount_cost_30d_iqd: num(p.discount_cost_30d_iqd) ?? 0,
          units_30d: num(p.units_30d) ?? 0,
          revenue_30d_iqd: num(p.revenue_30d_iqd) ?? 0,
        }
      : null,
    rate: r
      ? {
          durations: objs(r.durations).map((d) => ({ duration_min: num(d.duration_min) ?? 0, current_price_iqd: num(d.current_price_iqd), new_price_iqd: num(d.new_price_iqd) })),
          bookings_30d: num(r.bookings_30d) ?? 0,
          revenue_30d_iqd: num(r.revenue_30d_iqd) ?? 0,
        }
      : null,
    featured: f
      ? { current_pct: num(f.current_pct), new_pct: num(f.new_pct), units_30d: num(f.units_30d) ?? 0, discount_cost_30d_iqd: num(f.discount_cost_30d_iqd) ?? 0 }
      : null,
    lesson: readNumbersLesson(o.lesson),
  };
}

/** The sizes a numbers step prices: the proposal's existing sizes, today's price beside each. */
export function numbersSizes(n: PriceNumbers): SizeRow[] {
  return n.sizes
    .filter((s): s is NumbersSize & { variant_id: string } => s.variant_id !== null)
    .map((s) => ({ variant_id: s.variant_id, name_en: s.name_en, name_ar: s.name_ar, current: s.current_price_iqd }));
}

export function numbersAddons(n: PriceNumbers): AddonRow[] {
  return n.addons.map((a) => ({
    modifier_id: a.modifier_id,
    name_en: a.name_en,
    name_ar: a.name_ar,
    group_en: a.group_name_en,
    group_ar: a.group_name_ar,
    current: a.current_delta_iqd,
  }));
}

// ── Prefills ────────────────────────────────────────────────────────────────

/**
 * The price step of a release opens with the proposal's names (a missing
 * language copied from the other, as the draft was made) and one blank price
 * per size of the draft.
 */
export function analysisPrefill(proposal: Obj | null, sizes: readonly { variant_id: string }[]): Obj {
  const en = str(proposal?.name_en) ?? '';
  const ar = str(proposal?.name_ar) ?? '';
  return {
    name_en: en || ar,
    name_ar: ar || en,
    prices: sizes.map((s) => ({ variant_id: s.variant_id, price_iqd: null })),
  };
}

/** The numbers step opens with the proposal's own figures, which "go" sends unchanged (the server's default). */
export function numbersPrefill(proposal: Obj | null): Obj {
  if (!proposal) return { recommendation: 'go' };
  const out: Obj = { recommendation: 'go' };
  if (Array.isArray(proposal.prices)) out.prices = proposal.prices;
  if (Array.isArray(proposal.new_sizes)) out.new_sizes = proposal.new_sizes;
  if (Array.isArray(proposal.addons)) out.addons = proposal.addons;
  if (isObj(proposal.rule) && isObj(proposal.rule.prices)) out.rule_prices = proposal.rule.prices;
  if (typeof proposal.discount_pct === 'number') out.discount_pct = proposal.discount_pct;
  if (isObj(proposal.promotion) && typeof proposal.promotion.value === 'number') out.promotion_value = proposal.promotion.value;
  // A lesson change (0285): only the figures the proposal carries.
  if (isLessonChange(proposal.change)) {
    if (typeof proposal.price_iqd === 'number') out.price_iqd = proposal.price_iqd;
    if (typeof proposal.court_share_iqd === 'number') out.court_share_iqd = proposal.court_share_iqd;
  }
  return out;
}

/**
 * The hiring `interviews` record (§2.8): every candidate of the run and the one
 * picked, by id only. The names stay in the candidates list, which is deleted
 * 90 days after the decision; the step keeps none. `state` says what is still
 * missing before it can be sent.
 */
export function interviewsRecord(candidates: readonly { id: string; picked: boolean }[]): {
  record: Obj;
  state: 'none' | 'noPick' | 'ready';
} {
  const picked = candidates.find((c) => c.picked) ?? null;
  return {
    record: { candidate_ids: candidates.map((c) => c.id), picked_id: picked?.id ?? null },
    state: candidates.length === 0 ? 'none' : picked ? 'ready' : 'noPick',
  };
}

/** The numbers step's figures: sent, and shown, only with the recommendation to change them. */
export const NUMBERS_FIGURES = [
  'prices',
  'new_sizes',
  'addons',
  'rule_prices',
  'discount_pct',
  'promotion_value',
  // A lesson change's (0285).
  'price_iqd',
  'court_share_iqd',
] as const;

/** A lesson change's two figures (0285). */
const LESSON_FIGURES = ['price_iqd', 'court_share_iqd'] as const;

/** True when the proposal carries this lesson figure (a number; a coach price removal carries none). */
function carries(proposal: Obj | null, name: string): boolean {
  return !!proposal && typeof proposal[name] === 'number';
}

/**
 * The numbers step's fields for a lesson change (OP-20): `price_iqd` and
 * `court_share_iqd` only when the proposal carries a number for them, so the
 * form never offers a figure the proposal did not touch (the server refuses
 * it). Any other change keeps every field.
 */
export function numbersFields<T extends { name: string }>(
  fields: readonly T[],
  proposal: Obj | null,
): T[] {
  if (!isLessonChange(proposal?.change)) return [...fields];
  return fields.filter(
    (f) => !(LESSON_FIGURES as readonly string[]).includes(f.name) || carries(proposal, f.name),
  );
}

/**
 * The last touches before a record is sent:
 *  - a price change sends only the sizes whose price changed;
 *  - a price or add-on price change sends its renames trimmed, and none when
 *    nothing is renamed (renames.ts);
 *  - a lesson price change sends only the figures that changed from the ones
 *    it opened with (`before`, the server refuses the stored figure as a
 *    change), and no lesson proposal sends `before`: the server writes it;
 *  - the numbers step sends its figures only with the recommendation to
 *    change them (otherwise the proposal's stand), and for a lesson change
 *    only the figures the proposal carries (`proposal`, OP-20).
 */
export function finalizeRecord(
  kind: string,
  stepKey: string | null,
  record: Obj,
  current: ReadonlyMap<string, number | null>,
  proposal: Obj | null = null,
): Obj {
  if (kind === 'price_promo' && stepKey === 'propose' && isLessonChange(record.change)) {
    const { before, ...out } = record;
    if (record.change === 'lesson_price' && isObj(before)) {
      for (const k of ['price_iqd', 'court_share_iqd'] as const) {
        if (typeof out[k] === 'number' && out[k] === before[k]) delete out[k];
      }
    }
    return out;
  }
  if (kind === 'price_promo' && stepKey === 'propose' && record.change === 'price' && Array.isArray(record.prices)) {
    return finalizeRenames({
      ...record,
      prices: (record.prices as Obj[]).filter((p) => !(typeof p.variant_id === 'string' && current.get(p.variant_id) === p.price_iqd)),
    });
  }
  if (kind === 'price_promo' && stepKey === 'propose' && (record.change === 'price' || record.change === 'addon_price')) {
    return finalizeRenames(record);
  }
  if (kind === 'price_promo' && stepKey === 'numbers' && record.recommendation !== 'change') {
    const out = { ...record };
    for (const k of NUMBERS_FIGURES) delete out[k];
    return out;
  }
  if (kind === 'price_promo' && stepKey === 'numbers' && isLessonChange(proposal?.change)) {
    const out = { ...record };
    for (const k of LESSON_FIGURES) if (!carries(proposal, k)) delete out[k];
    return out;
  }
  return record;
}
