/**
 * The pure half of Goods in ▸ "Scanned receipts" (ReceiptsPanel.tsx,
 * ReceiptReview.tsx; 0236/0237): the payloads of app.receipts_to_review and
 * app.receipt_detail read defensively, a read line turned into a Goods in
 * draft (the receipt's own unit converted to the ingredient's base unit, and
 * the cost per base unit from the printed total), how sure a match is, and the
 * confirm payload. No React here, so the node test beside it covers every
 * branch.
 */
import { isBlankLine, lineProblem, parseQty, unitCostFromPack, type DeliveryLineDraft, type LineProblem } from '../stockLogic';

export type ReceiptStatus = 'uploaded' | 'reading' | 'read' | 'failed' | 'confirmed' | 'rejected';
export type MatchSource = 'alias' | 'trigram' | 'manual' | 'none';
export type LineFlag = 'ARITHMETIC' | 'NO_PRICE' | 'TOTAL_MISMATCH' | 'UNCLEAR' | 'SMALL_AMOUNT' | 'TRUNCATED';

export interface ReceiptSummary {
  id: string;
  status: ReceiptStatus;
  error_code: string | null;
  source: 'phone' | 'operator';
  storage_path: string;
  uploaded_by_name: string | null;
  created_at: string;
  supplier_name_read: string | null;
  total_iqd_read: number | null;
  line_count: number;
  matched_count: number;
}

export interface ReceiptLine {
  id: string;
  line_no: number;
  text_read: string;
  qty_read: number | null;
  unit_read: string | null;
  unit_price_iqd_read: number | null;
  line_total_iqd_read: number | null;
  expiry_read: string | null;
  flags: LineFlag[];
  ingredient_id: string | null;
  match_source: MatchSource;
  confidence: number | null;
  /** Said not to be stock when the receipt was confirmed before (0472). */
  not_stock: boolean;
}

/** How a receipt was paid (0472): later = still owed, already = paid or written down somewhere else. */
export type PaidFrom = 'safe' | 'bank' | 'later' | 'already' | 'driver';
/** What a manager chooses from. `driver` (0478) joins them only for a receipt a driver filed. */
export const PAID_FROM: readonly PaidFrom[] = ['safe', 'bank', 'later', 'already'];

/** Something this receipt may be a second copy of (app.receipt_doubles). */
export interface ReceiptDouble {
  kind: 'receipt' | 'purchase' | 'safe';
  id: string;
  /** Already in stock or in the safe; false for another receipt still waiting. */
  booked: boolean;
  at: string;
  name: string | null;
  total_iqd: number | null;
}

/** One receipt already confirmed (app.receipts_booked). */
export interface BookedReceipt {
  id: string;
  supplier_name: string | null;
  confirmed_at: string;
  confirmed_by_name: string | null;
  total_iqd: number | null;
  paid_from: PaidFrom | null;
  owed: boolean;
  line_count: number;
}

export interface ReceiptDetail {
  id: string;
  status: ReceiptStatus;
  error_code: string | null;
  source: 'phone' | 'operator';
  storage_path: string;
  created_at: string;
  read_at: string | null;
  /** When the current or last reading started (0240), and the database clock then. */
  reading_started_at: string | null;
  server_now: string | null;
  model: string | null;
  supplier_name_read: string | null;
  supplier_id: string | null;
  receipt_date: string | null;
  total_iqd_read: number | null;
  delivery_id: string | null;
  paid_from: PaidFrom | null;
  paid_iqd: number | null;
  /** What the safe holds now; null when the server did not say. */
  safe_balance_iqd: number | null;
  /** The driver who paid it, and what came off their cash (0478): null while they have not sent its total. */
  driver: { name: string; off_balance_iqd: number | null } | null;
  /** The last price paid per base unit, by ingredient. */
  last_costs: ReadonlyMap<string, number>;
  doubles: ReceiptDouble[];
  lines: ReceiptLine[];
}

const STATUSES: readonly ReceiptStatus[] = ['uploaded', 'reading', 'read', 'failed', 'confirmed', 'rejected'];
const SOURCES: readonly MatchSource[] = ['alias', 'trigram', 'manual', 'none'];
const FLAGS: readonly LineFlag[] = ['ARITHMETIC', 'NO_PRICE', 'TOTAL_MISMATCH', 'UNCLEAR', 'SMALL_AMOUNT', 'TRUNCATED'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const oneOf = <T extends string>(v: unknown, list: readonly T[], dflt: T): T =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : dflt;

const paidFrom = (v: unknown): PaidFrom | null => [...PAID_FROM, 'driver' as const].find((p) => p === v) ?? null;

/** app.receipts_to_review as returned; anything else reads as none. */
export function readReceipts(payload: unknown): ReceiptSummary[] {
  if (!isObject(payload) || !Array.isArray(payload.receipts)) return [];
  return payload.receipts
    .filter((r): r is Record<string, unknown> => isObject(r) && typeof r.id === 'string')
    .map((r) => ({
      id: r.id as string,
      status: oneOf(r.status, STATUSES, 'uploaded'),
      error_code: str(r.error_code),
      source: r.source === 'operator' ? 'operator' : 'phone',
      storage_path: str(r.storage_path) ?? '',
      uploaded_by_name: str(r.uploaded_by_name),
      created_at: str(r.created_at) ?? '',
      supplier_name_read: str(r.supplier_name_read),
      total_iqd_read: num(r.total_iqd_read),
      line_count: num(r.line_count) ?? 0,
      matched_count: num(r.matched_count) ?? 0,
    }));
}

/** app.receipt_detail as returned; null when it is not one. */
export function readReceiptDetail(payload: unknown): ReceiptDetail | null {
  if (!isObject(payload) || typeof payload.id !== 'string') return null;
  const lines = (Array.isArray(payload.lines) ? payload.lines : [])
    .filter((l): l is Record<string, unknown> => isObject(l) && typeof l.id === 'string')
    .map((l) => ({
      id: l.id as string,
      line_no: num(l.line_no) ?? 0,
      text_read: str(l.text_read) ?? '',
      qty_read: num(l.qty_read),
      unit_read: str(l.unit_read),
      unit_price_iqd_read: num(l.unit_price_iqd_read),
      line_total_iqd_read: num(l.line_total_iqd_read),
      expiry_read: str(l.expiry_read),
      flags: (Array.isArray(l.flags) ? l.flags : []).filter((f): f is LineFlag => FLAGS.includes(f as LineFlag)),
      ingredient_id: str(l.ingredient_id),
      match_source: oneOf(l.match_source, SOURCES, 'none'),
      confidence: num(l.confidence),
      not_stock: l.not_stock === true,
    }))
    .sort((a, b) => a.line_no - b.line_no);
  return {
    id: payload.id,
    status: oneOf(payload.status, STATUSES, 'uploaded'),
    error_code: str(payload.error_code),
    source: payload.source === 'operator' ? 'operator' : 'phone',
    storage_path: str(payload.storage_path) ?? '',
    created_at: str(payload.created_at) ?? '',
    read_at: str(payload.read_at),
    reading_started_at: str(payload.reading_started_at),
    server_now: str(payload.server_now),
    model: str(payload.model),
    supplier_name_read: str(payload.supplier_name_read),
    supplier_id: str(payload.supplier_id),
    receipt_date: str(payload.receipt_date),
    total_iqd_read: num(payload.total_iqd_read),
    delivery_id: str(payload.delivery_id),
    paid_from: paidFrom(payload.paid_from),
    paid_iqd: num(payload.paid_iqd),
    safe_balance_iqd: num(payload.safe_balance_iqd),
    driver: isObject(payload.driver) ? { name: str(payload.driver.name) ?? '', off_balance_iqd: num(payload.driver.off_balance_iqd) } : null,
    last_costs: new Map(
      Object.entries(isObject(payload.last_costs) ? payload.last_costs : {}).flatMap(([id, v]) => {
        const cost = isObject(v) ? num(v.cost) : null;
        return cost !== null && cost > 0 ? [[id, cost] as const] : [];
      }),
    ),
    doubles: readDoubles(payload.doubles),
    lines,
  };
}

/** What app.receipt_doubles or app.purchase_receipts found; anything else reads as none. */
export function readDoubles(v: unknown): ReceiptDouble[] {
  return (Array.isArray(v) ? v : [])
    .filter((d): d is Record<string, unknown> => isObject(d) && typeof d.id === 'string')
    .map((d) => ({
      kind: oneOf(d.kind, ['receipt', 'purchase', 'safe'] as const, 'receipt'),
      id: d.id as string,
      booked: d.booked === true,
      at: str(d.at) ?? '',
      name: str(d.name),
      total_iqd: num(d.total_iqd),
    }));
}

/** app.receipts_booked as returned; anything else reads as none. */
export function readBooked(payload: unknown): BookedReceipt[] {
  if (!isObject(payload) || !Array.isArray(payload.receipts)) return [];
  return payload.receipts
    .filter((r): r is Record<string, unknown> => isObject(r) && typeof r.id === 'string')
    .map((r) => ({
      id: r.id as string,
      supplier_name: str(r.supplier_name),
      confirmed_at: str(r.confirmed_at) ?? '',
      confirmed_by_name: str(r.confirmed_by_name),
      total_iqd: num(r.total_iqd),
      paid_from: paidFrom(r.paid_from),
      owed: r.owed === true,
      line_count: num(r.line_count) ?? 0,
    }));
}

// ---------------------------------------------------------------------------
// A read line -> a Goods in draft
// ---------------------------------------------------------------------------

type ReadUnit = 'g' | 'kg' | 'ml' | 'l' | 'count' | 'dozen' | 'pack';

/**
 * A unit or wording as the tables below spell it: lower case, Arabic-Indic
 * digits folded, hamza seats, taa marbuta, alif maqsura, tatweel and harakat
 * evened out (as app.search_norm does on the server), dots dropped.
 */
export function unitNorm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[ـً-ْٰ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىی]/g, 'ي')
    // Letters Iraqi hands write and Persian keyboards (and the reader) return: گونية, کارتون, پاكيت.
    .replace(/[گک]/g, 'ك')
    .replace(/پ/g, 'ب')
    .replace(/٫/g, '.')
    .trim();
}

// Receipt units as printed, English and Arabic (Iraqi wording), singular and
// plural, before unitNorm; the table is normalised once below.
const UNIT_WORDS_RAW: Record<ReadUnit, readonly string[]> = {
  g: ['g', 'gr', 'grm', 'grs', 'gm', 'gram', 'grams', 'gramme', 'grammes', 'غ', 'غم', 'غرام', 'غرامات', 'جرام', 'جم', 'جرامات'],
  kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'كغ', 'كغم', 'كيلو', 'كيلوات', 'كيلوغرام', 'كيلوغرامات', 'كيلوجرام', 'كلغ', 'كيلوغرام'],
  ml: ['ml', 'mls', 'millilitre', 'milliliter', 'millilitres', 'milliliters', 'مل', 'ملل', 'مليلتر', 'ميلي'],
  l: ['l', 'lt', 'ltr', 'ltrs', 'litre', 'liter', 'litres', 'liters', 'لتر', 'ليتر', 'لترات', 'ليترات'],
  count: ['pc', 'pcs', 'piece', 'pieces', 'ea', 'each', 'unit', 'units', 'no', 'nos', 'btl', 'btls', 'bottle', 'bottles', 'can', 'cans',
          'egg', 'eggs', 'حبة', 'حبات', 'حبه', 'قطعة', 'قطع', 'عدد', 'قنينة', 'قناني', 'بطل', 'بطالة', 'بيضة', 'بيضات', 'علبة صغيرة',
          'قوطية', 'قواطي', 'شيشة', 'شيش', 'بطولة', 'رول', 'رولات', 'لفة', 'لفات', 'roll', 'rolls', 'jar', 'jars', 'tin', 'tins', 'tub', 'tubs'],
  dozen: ['dozen', 'dozens', 'doz', 'dz', 'درزن', 'دزينة', 'دزينه', 'درازن'],
  pack: ['pack', 'packs', 'pk', 'pkt', 'pkts', 'packet', 'packets', 'box', 'boxes', 'bx', 'carton', 'cartons', 'ctn', 'ctns', 'case', 'cases',
         'crate', 'crates', 'bag', 'bags', 'sack', 'sacks', 'tray', 'trays', 'عبوة', 'عبوات', 'علبة', 'علب', 'كرتون', 'كرتونة', 'كراتين',
         'كيس', 'اكياس', 'صندوق', 'صناديق', 'باكيت', 'باكيتات', 'طبقة', 'طبق', 'طبقات', 'شدة', 'ربطة', 'جونية', 'شوال', 'تنكة', 'سطل',
         'كارتون', 'كارتونة', 'كارتونات', 'كاتون', 'كرتونات', 'كونية', 'كواني', 'گونية', 'بوكس', 'باكت', 'باكيتة', 'ربطات', 'شدات', 'كروص', 'كروس',
         'دبة', 'دبات', 'جليكان', 'جليكانات', 'كالون', 'كالونات', 'تنكات', 'سطول', 'اكياس', 'سلة', 'gallon', 'gallons', 'jerrycan', 'drum', 'drums',
         'bucket', 'buckets', 'bundle', 'bundles', 'sleeve', 'sleeves'],
};
const UNIT_WORDS: [ReadUnit, Set<string>][] = (Object.entries(UNIT_WORDS_RAW) as [ReadUnit, readonly string[]][]).map(
  ([kind, words]) => [kind, new Set(words.map((w) => unitNorm(w).replace(/\./g, '')))],
);

function kindOfWord(word: string): ReadUnit | null {
  for (const [kind, words] of UNIT_WORDS) if (words.has(word)) return kind;
  return null;
}

/**
 * The kind of a printed unit: "Kg.", "5kg", "كيلو غرام", "2 كرتونة". A word
 * nobody knows ("bunch") is null, never guessed.
 */
export function readUnit(unit: string | null): ReadUnit | null {
  if (!unit) return null;
  const u = unitNorm(unit).replace(/\./g, '').replace(/[0-9]+([.,][0-9]+)?/g, ' ').replace(/(^|\s)[x×*](?=\s|$)/g, ' ').trim();
  if (u === '') return null;
  const whole = kindOfWord(u) ?? kindOfWord(u.replace(/\s+/g, ''));
  if (whole) return whole;
  const words = u.split(/\s+/).map((w) => kindOfWord(w)).filter((k): k is ReadUnit => k !== null);
  return words.length > 0 && words.every((k) => k === words[0]) ? words[0]! : null;
}

const NUM = String.raw`([0-9]+(?:[.,][0-9]+)?)`;

/**
 * What the item wording says about one pack: a weight or volume ("كيس طحين
 * 25 كيلو", "Milk 1L") or how many pieces ("Pepsi 330ml x24", "بيض طبقة 30",
 * "24 حبة"). Read only to size a PACK the receipt names, so "Sugar 5 kg"
 * bought as 5 kg is never multiplied twice.
 */
export function printedPack(text: string | null): { measure: { kind: 'g' | 'ml'; size: number } | null; count: number | null } {
  const t = unitNorm(text ?? '').replace(/(\d),(\d{3})\b/g, '$1$2');
  let measure: { kind: 'g' | 'ml'; size: number } | null = null;
  let count: number | null = null;
  /** Where the numbers that are a weight or volume stand: "كيس 25 كيلو" is one sack of 25 kg, never 25 of them. */
  const weighed = new Set<number>();
  const tokens = [...t.matchAll(new RegExp(`${NUM}\\s*([^\\s0-9.,x×*()]+)`, 'g'))];
  for (const m of tokens) {
    const n = Number(m[1]!.replace(',', '.'));
    const kind = kindOfWord(m[2]!.replace(/\./g, ''));
    if (!Number.isFinite(n) || n <= 0 || kind === null) continue;
    if (kind === 'g' || kind === 'kg' || kind === 'ml' || kind === 'l') weighed.add(m.index);
    if (!measure && (kind === 'g' || kind === 'kg')) measure = { kind: 'g', size: kind === 'kg' ? n * 1000 : n };
    else if (!measure && (kind === 'ml' || kind === 'l')) measure = { kind: 'ml', size: kind === 'l' ? n * 1000 : n };
    else if (count === null && kind === 'count' && Number.isInteger(n)) count = n;
    else if (count === null && kind === 'dozen' && Number.isInteger(n)) count = n * 12;
  }
  if (count === null) {
    // "x24", "×24", "24x", or a pack word followed by its number ("طبقة 30", "carton 24").
    const times = /(?:^|\s)[x×*]\s*([0-9]+)\b|\b([0-9]+)\s*[x×*](?:\s|$)/.exec(t);
    const packWord = [...t.matchAll(/([^\s0-9]+)\s*([0-9]+)(?![.,]?[0-9])/g)].find(
      (m) => kindOfWord(m[1]!.replace(/\./g, '')) === 'pack' && !weighed.has(m.index + m[0].length - m[2]!.length),
    );
    const raw = times ? (times[1] ?? times[2]) : packWord ? packWord[2] : undefined;
    const n = raw === undefined ? NaN : Number(raw);
    if (Number.isInteger(n) && n >= 2 && n <= 1000) count = n;
  }
  return { measure, count };
}

export interface StockIngredient {
  id: string;
  unit: 'g' | 'ml' | 'pc';
  pack_size: number | null;
  pack_cost_iqd: number | null;
  name_en?: string;
  name_ar?: string;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface Conversion {
  how: 'measure' | 'pieces' | 'packs';
  /** Base units per receipt unit: 1000 for kg -> g, 12 for a dozen, 30 for a box of eggs. */
  factor: number;
  /** For packs: the size came from the receipt's own wording, not the item's set box size. */
  printed: boolean;
}

/**
 * The receipt's unit: the one printed, else one written inside the wording
 * ("سكر 5 كيلو" with no unit read). A printed word nobody knows stays unknown.
 */
function unitKind(unit: string | null, text: string | null): ReadUnit | null {
  if ((unit ?? '').trim() !== '') return readUnit(unit);
  const words = unitNorm(text ?? '').replace(/\./g, '').split(/[\s0-9.,x×*()]+/).filter(Boolean);
  for (const w of words) {
    const k = kindOfWord(w);
    if (k) return k;
  }
  return null;
}

/**
 * How the receipt's quantity becomes the ingredient's base unit, and by how
 * much: by weight or volume (kg -> g, L -> ml), as pieces (a dozen is 12), as
 * packs (a box, bag, tray or bottle) sized by the receipt's wording when it
 * says ("كيس 25 كيلو", "x24"), else by the item's own box size, or not at all.
 * Weight never becomes volume or pieces, and a unit word nobody knows is never
 * guessed: the manager types it.
 *
 * With the quantity: fewer than one printed pack holds ("كيس طحين 25 كيلو", 2,
 * read with the unit kilo) counts packs, 2 sacks of 25 kg and not 2 kg; the
 * weight itself (25, 50) stays the weight.
 */
export function conversionOf(unit: string | null, ing: StockIngredient, text: string | null = null, qty: number | null = null): Conversion | null {
  const kind = unitKind(unit, text);
  const printedUnit = (unit ?? '').trim() !== '';
  const pack = ing.pack_size !== null && ing.pack_size > 0 ? Number(ing.pack_size) : null;
  if (ing.unit !== 'pc' && qty !== null && Number.isInteger(qty) && (kind === 'g' || kind === 'kg' || kind === 'ml' || kind === 'l')) {
    const said = printedPack(text);
    if (said.measure && said.measure.kind === ing.unit) {
      const each = said.measure.size * (said.count ?? 1);
      const asWeight = qty * (kind === 'kg' || kind === 'l' ? 1000 : 1);
      if (asWeight < said.measure.size || (said.count !== null && qty < said.count && asWeight !== each)) {
        return { how: 'packs', factor: round3(each), printed: true };
      }
    }
  }
  if (ing.unit === 'g' && (kind === 'g' || kind === 'kg')) return { how: 'measure', factor: kind === 'kg' ? 1000 : 1, printed: false };
  if (ing.unit === 'ml' && (kind === 'ml' || kind === 'l')) return { how: 'measure', factor: kind === 'l' ? 1000 : 1, printed: false };
  if (ing.unit === 'pc' && kind === 'count') return { how: 'pieces', factor: 1, printed: false };
  if (ing.unit === 'pc' && kind === 'dozen') return { how: 'pieces', factor: 12, printed: false };
  if (ing.unit === 'pc' && kind === null && !printedUnit) return { how: 'pieces', factor: 1, printed: false };
  if (kind === 'pack' || kind === 'count') {
    const said = printedPack(text);
    if (ing.unit !== 'pc' && said.measure && said.measure.kind === ing.unit) {
      // "Pepsi 330ml x24" by the carton: 24 cans of 330 ml each.
      const each = kind === 'pack' && said.count !== null ? said.count : 1;
      return { how: 'packs', factor: round3(said.measure.size * each), printed: true };
    }
    if (ing.unit === 'pc' && kind === 'pack' && said.count !== null) return { how: 'packs', factor: said.count, printed: true };
    if (pack !== null && !(ing.unit === 'pc' && kind === 'count')) return { how: 'packs', factor: pack, printed: false };
    // "كريمة سائلة (علبة)" bought by the علبة: the pack is the piece it is counted in.
    if (ing.unit === 'pc' && printedUnit && nameWords(ing).includes(unitNorm(unit!).replace(/\./g, ''))) {
      return { how: 'pieces', factor: 1, printed: false };
    }
  }
  return null;
}

/** conversionOf's kind alone (the review's "pack assumed" note reads it). */
export function conversion(unit: string | null, ing: StockIngredient, text: string | null = null): 'measure' | 'pieces' | 'packs' | null {
  return conversionOf(unit, ing, text)?.how ?? null;
}

/** The receipt's quantity in the ingredient's base unit, or null when the units cannot be reconciled. */
export function baseQty(qty: number | null, unit: string | null, ing: StockIngredient, text: string | null = null): number | null {
  if (qty === null || qty <= 0) return null;
  const c = conversionOf(unit, ing, text, qty);
  return c === null ? null : round3(qty * c.factor);
}

export interface CostCheck {
  /** What a base unit cost: the last delivery's price, else the item's set pack price. */
  usual: number;
  from: 'last' | 'pack';
  /** This price over that one: 1.25 is a quarter dearer. */
  ratio: number;
  /** Twice or half and beyond: the manager has to say the price is right before the receipt goes in. */
  mustConfirm: boolean;
}

/**
 * A line's cost against what the item cost last time. A unit mix-up is the
 * worst mistake here (a kg read as g is a thousand times off, a box read as one
 * egg thirty) and a misread digit the most common, and both show as a jump in
 * the price; so does a real rise, which the manager wants to see anyway. Under
 * a fifth either way says nothing.
 */
export function costCheck(perBase: number | null, ing: StockIngredient | null, lastCosts: ReadonlyMap<string, number> = new Map()): CostCheck | null {
  if (perBase === null || perBase <= 0 || !ing) return null;
  const last = lastCosts.get(ing.id) ?? null;
  const usual = last ?? unitCostFromPack(ing.pack_size, ing.pack_cost_iqd);
  if (usual === null || usual <= 0) return null;
  const ratio = perBase / usual;
  if (ratio < 1.2 && ratio > 0.8) return null;
  return { usual, from: last !== null ? 'last' : 'pack', ratio, mustConfirm: ratio >= 2 || ratio <= 0.5 };
}

/** What the line cost as printed: its total, else unit price x quantity. */
export function lineCost(l: Pick<ReceiptLine, 'qty_read' | 'unit_price_iqd_read' | 'line_total_iqd_read'>): number | null {
  if (l.line_total_iqd_read !== null) return l.line_total_iqd_read;
  if (l.unit_price_iqd_read !== null && l.qty_read !== null) return Math.round(l.unit_price_iqd_read * l.qty_read);
  return null;
}

/**
 * A draft for Goods in's line editor from one read line: quantity in the base
 * unit and cost per base unit from the receipt when they reconcile, else the
 * pack price, else blank for the manager to fill.
 */
export function draftFromLine(
  l: ReceiptLine,
  ing: StockIngredient | null,
): Pick<DeliveryLineDraft, 'ingredientId' | 'qtyReceived' | 'unitCostIqd' | 'expiryDate'> {
  if (!ing) return { ingredientId: '', qtyReceived: '', unitCostIqd: '', expiryDate: l.expiry_read ?? '' };
  const base = baseQty(l.qty_read, l.unit_read, ing, l.text_read);
  const cost = lineCost(l);
  const perBase = base !== null && base > 0 && cost !== null ? round4(cost / base) : unitCostFromPack(ing.pack_size, ing.pack_cost_iqd);
  return {
    ingredientId: ing.id,
    qtyReceived: base === null ? '' : String(base),
    unitCostIqd: perBase === null ? '' : String(perBase),
    expiryDate: l.expiry_read ?? '',
  };
}

export type MatchTone = 'sure' | 'check' | 'none';

/** The words of an item's two names, normalised, brackets dropped. */
function nameWords(item: { name_en?: string; name_ar?: string }): string[] {
  return unitNorm(`${item.name_en ?? ''} ${item.name_ar ?? ''}`).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The same word, give or take a letter: "فانلا" and "فانيلا", "syrup" and "sirup". */
function alike(a: string, b: string): boolean {
  if (a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)))) return true;
  const pairs = (w: string) => Array.from({ length: Math.max(0, w.length - 1) }, (_, i) => w.slice(i, i + 2));
  const x = pairs(a);
  const y = pairs(b);
  return x.length + y.length > 0 && (2 * x.filter((p) => y.includes(p)).length) / (x.length + y.length) >= 0.5;
}

/**
 * A confirmed wording or a close name is sure; a looser one asks to be checked.
 * So does a wording that says more than the item's name does: "سيروب فانيلا"
 * holds the whole name of the powder "فانيلا" and scores high, but the word left
 * over is the one that matters.
 */
export function matchTone(
  l: Pick<ReceiptLine, 'match_source' | 'confidence' | 'ingredient_id'> & { text_read?: string },
  item: { name_en?: string; name_ar?: string } | null = null,
): MatchTone {
  if (!l.ingredient_id || l.match_source === 'none') return 'none';
  if (l.match_source === 'alias' || l.match_source === 'manual') return 'sure';
  if (item && l.text_read !== undefined) {
    const names = nameWords(item);
    const said = unitNorm(itemName(l.text_read)).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
    if (said.some((w) => !names.some((n) => alike(w, n) || alike(w.replace(/^ال/, ''), n)))) return 'check';
  }
  return (l.confidence ?? 0) >= 0.7 ? 'sure' : 'check';
}

/** What the drafted lines come to, in IQD (quantity x cost per base unit). */
export function draftsTotal(drafts: readonly Pick<DeliveryLineDraft, 'qtyReceived' | 'unitCostIqd'>[]): number {
  return Math.round(
    drafts.reduce((sum, d) => {
      const q = parseQty(d.qtyReceived);
      const c = parseQty(d.unitCostIqd);
      return q !== null && c !== null ? sum + q * c : sum;
    }, 0),
  );
}

/** The drafts differ from the printed total by more than one dinar per line. */
export function totalOff(drafted: number, printed: number | null, lines: number): boolean {
  return printed !== null && Math.abs(drafted - printed) > Math.max(1, lines);
}

export interface ReviewDraft extends DeliveryLineDraft {
  key: string;
  /** The read line it came from; null for a line the manager added. */
  lineId: string | null;
  /** The manager said the read line is not stock (a delivery fee): paid for, never booked. */
  notStock: boolean;
  /** The cost the manager said is right although it is far from the last one; another cost asks again. */
  costOkFor: string | null;
}

/**
 * What stops one line of the review, first problem only. A read line nobody
 * matched is a problem and not a blank to skip: until 0472 it was dropped
 * without a word, and what was bought never reached stock.
 */
export type ReviewProblem = Exclude<LineProblem, null> | 'unmatched' | 'price';

export function reviewProblem(
  d: ReviewDraft,
  today: string,
  ing: StockIngredient | null,
  lastCosts: ReadonlyMap<string, number> = new Map(),
): ReviewProblem | null {
  if (d.notStock) return null;
  if (!d.ingredientId && d.lineId !== null) return 'unmatched';
  if (isBlankLine(d)) return null;
  const p = lineProblem(d, today);
  if (p !== null) return p;
  return costCheck(parseQty(d.unitCostIqd), ing, lastCosts)?.mustConfirm && d.costOkFor !== d.unitCostIqd ? 'price' : null;
}

/** The lines that go into stock: neither blank nor said not to be stock. */
export function stockDrafts(drafts: readonly ReviewDraft[]): ReviewDraft[] {
  return drafts.filter((d) => !d.notStock && !isBlankLine(d));
}

/** What the lines said not to be stock came to on the paper. */
export function notStockTotal(drafts: readonly ReviewDraft[], lines: readonly ReceiptLine[]): number {
  const out = new Set(drafts.filter((d) => d.notStock).map((d) => d.lineId));
  return lines.reduce((sum, l) => (out.has(l.id) ? sum + (lineCost(l) ?? 0) : sum), 0);
}

/** app.confirm_receipt's p_lines. */
export function confirmLines(drafts: readonly ReviewDraft[]) {
  return drafts.map((d) => ({
    line_id: d.lineId,
    ingredient_id: d.ingredientId,
    qty_received: Number(d.qtyReceived),
    unit_cost_iqd: Number(d.unitCostIqd),
    expiry_date: d.expiryDate || null,
  }));
}

/** app.confirm_receipt's p_not_stock. */
export function notStockLines(drafts: readonly ReviewDraft[]): string[] {
  return drafts.flatMap((d) => (d.notStock && d.lineId !== null ? [d.lineId] : []));
}

// ---------------------------------------------------------------------------
// The payment
// ---------------------------------------------------------------------------

/** The most one safe row may hold (0343's CHECK). */
export const PAID_MAX = 1_000_000_000;

/** What was typed as paid, or null when it is not an amount the safe takes. Digits only: dinars have no fractions. */
export function parsePaid(v: string): number | null {
  const t = v.replace(/[,٬\s]/g, '');
  if (!/^[0-9]+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= PAID_MAX ? n : null;
}

// ---------------------------------------------------------------------------
// A new item from a line that matched nothing
// ---------------------------------------------------------------------------

export interface NewItemDraft {
  nameEn: string;
  nameAr: string;
  unit: 'g' | 'ml' | 'pc';
  /** Base units in one pack, as the wording says; '' when it does not. */
  packSize: string;
  /** What one pack cost on this paper; null when the pack is not known. */
  packCost: number | null;
}

/** The wording without its numbers, units and pack words: "سكر كيس 25 كيلو" -> "سكر". */
export function itemName(text: string): string {
  const kept = text
    .replace(/[0-9٠-٩۰-۹]+(?:[.,٫٬][0-9٠-٩۰-۹]+)*/g, ' ')
    .replace(/[×*()[\]/\\|:;،,+=-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w !== '' && w.toLowerCase() !== 'x' && kindOfWord(unitNorm(w).replace(/\./g, '')) === null);
  const name = kept.join(' ').trim();
  return (name === '' ? text.trim() : name).slice(0, 80);
}

/** What the new-item form starts with, from the line's own wording, unit and price. */
export function newItemFrom(l: Pick<ReceiptLine, 'text_read' | 'qty_read' | 'unit_read' | 'unit_price_iqd_read' | 'line_total_iqd_read'>): NewItemDraft {
  const said = printedPack(l.text_read);
  const kind = unitKind(l.unit_read, l.text_read);
  const unit = said.measure ? said.measure.kind : kind === 'g' || kind === 'kg' ? 'g' : kind === 'ml' || kind === 'l' ? 'ml' : 'pc';
  const size = said.measure ? said.measure.size * (said.count ?? 1) : unit === 'pc' ? said.count : null;
  const name = itemName(l.text_read);
  const arabic = /[\u0600-\u06FF]/.test(name);
  const cost = lineCost(l);
  // Only a line counted in those packs says what one pack costs.
  const inPacks = size !== null && conversionOf(l.unit_read, { id: '', unit, pack_size: size, pack_cost_iqd: null }, l.text_read, l.qty_read)?.how === 'packs';
  return {
    nameEn: arabic ? '' : name,
    nameAr: arabic ? name : '',
    unit,
    packSize: size === null ? '' : String(round3(size)),
    packCost: inPacks && cost !== null && l.qty_read !== null && l.qty_read > 0 ? Math.round(cost / l.qty_read) : null,
  };
}

/** An item that already has this name, in either language: matched instead of made twice. */
export function sameNamed<T extends { name_en: string; name_ar: string }>(items: readonly T[], nameEn: string, nameAr: string): T | null {
  const key = (v: string) => unitNorm(v).replace(/\s+/g, ' ');
  const wanted = [key(nameEn), key(nameAr)].filter((v) => v !== '');
  return items.find((i) => wanted.includes(key(i.name_en)) || wanted.includes(key(i.name_ar))) ?? null;
}
