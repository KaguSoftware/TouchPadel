/**
 * The pure half of Goods in ▸ "Scanned receipts" (ReceiptsPanel.tsx,
 * ReceiptReview.tsx; 0236/0237): the payloads of app.receipts_to_review and
 * app.receipt_detail read defensively, a read line turned into a Goods in
 * draft (the receipt's own unit converted to the ingredient's base unit, and
 * the cost per base unit from the printed total), how sure a match is, and the
 * confirm payload. No React here, so the node test beside it covers every
 * branch.
 */
import { parseQty, unitCostFromPack, type DeliveryLineDraft } from '../stockLogic';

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
    lines,
  };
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
    .replace(/ى/g, 'ي')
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
          'egg', 'eggs', 'حبة', 'حبات', 'حبه', 'قطعة', 'قطع', 'عدد', 'قنينة', 'قناني', 'بطل', 'بطالة', 'بيضة', 'بيضات', 'علبة صغيرة'],
  dozen: ['dozen', 'dozens', 'doz', 'dz', 'درزن', 'دزينة', 'دزينه', 'درازن'],
  pack: ['pack', 'packs', 'pk', 'pkt', 'pkts', 'packet', 'packets', 'box', 'boxes', 'bx', 'carton', 'cartons', 'ctn', 'ctns', 'case', 'cases',
         'crate', 'crates', 'bag', 'bags', 'sack', 'sacks', 'tray', 'trays', 'عبوة', 'عبوات', 'علبة', 'علب', 'كرتون', 'كرتونة', 'كراتين',
         'كيس', 'اكياس', 'صندوق', 'صناديق', 'باكيت', 'باكيتات', 'طبقة', 'طبق', 'طبقات', 'شدة', 'ربطة', 'جونية', 'شوال', 'تنكة', 'سطل'],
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
  const tokens = [...t.matchAll(new RegExp(`${NUM}\\s*([^\\s0-9.,x×*()]+)`, 'g'))];
  for (const m of tokens) {
    const n = Number(m[1]!.replace(',', '.'));
    const kind = kindOfWord(m[2]!.replace(/\./g, ''));
    if (!Number.isFinite(n) || n <= 0 || kind === null) continue;
    if (!measure && (kind === 'g' || kind === 'kg')) measure = { kind: 'g', size: kind === 'kg' ? n * 1000 : n };
    else if (!measure && (kind === 'ml' || kind === 'l')) measure = { kind: 'ml', size: kind === 'l' ? n * 1000 : n };
    else if (count === null && kind === 'count' && Number.isInteger(n)) count = n;
    else if (count === null && kind === 'dozen' && Number.isInteger(n)) count = n * 12;
  }
  if (count === null) {
    // "x24", "×24", "24x", or a pack word followed by its number ("طبقة 30", "carton 24").
    const times = /(?:^|\s)[x×*]\s*([0-9]+)\b|\b([0-9]+)\s*[x×*](?:\s|$)/.exec(t);
    const packWord = [...t.matchAll(/([^\s0-9]+)\s*([0-9]+)(?![.,]?[0-9])/g)].find((m) => kindOfWord(m[1]!.replace(/\./g, '')) === 'pack');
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
 */
export function conversionOf(unit: string | null, ing: StockIngredient, text: string | null = null): Conversion | null {
  const kind = unitKind(unit, text);
  const printedUnit = (unit ?? '').trim() !== '';
  const pack = ing.pack_size !== null && ing.pack_size > 0 ? Number(ing.pack_size) : null;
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
  const c = conversionOf(unit, ing, text);
  return c === null ? null : round3(qty * c.factor);
}

/**
 * A cost per base unit far from what the item usually costs (its pack price):
 * five times or more either way. That is what a unit mix-up looks like (a kg
 * read as g is a thousand times off, a box read as one egg thirty), so the
 * review asks the manager to check the line before it reaches stock.
 */
export function unitLooksWrong(perBase: number | null, ing: StockIngredient | null): boolean {
  if (perBase === null || perBase <= 0 || !ing) return false;
  const usual = unitCostFromPack(ing.pack_size, ing.pack_cost_iqd);
  if (usual === null || usual <= 0) return false;
  const ratio = perBase / usual;
  return ratio >= 5 || ratio <= 0.2;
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

/** A confirmed wording or a close name is sure; a looser one asks to be checked. */
export function matchTone(l: Pick<ReceiptLine, 'match_source' | 'confidence' | 'ingredient_id'>): MatchTone {
  if (!l.ingredient_id || l.match_source === 'none') return 'none';
  if (l.match_source === 'alias' || l.match_source === 'manual') return 'sure';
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
