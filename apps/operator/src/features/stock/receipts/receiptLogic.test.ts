import { describe, expect, it } from 'vitest';
import {
  baseQty,
  conversion,
  conversionOf,
  printedPack,
  costCheck,
  itemName,
  newItemFrom,
  notStockLines,
  notStockTotal,
  parsePaid,
  readBooked,
  reviewProblem,
  sameNamed,
  stockDrafts,
  confirmLines,
  draftFromLine,
  draftsTotal,
  lineCost,
  matchTone,
  readReceiptDetail,
  readReceipts,
  readUnit,
  totalOff,
  type ReceiptLine,
  type ReviewDraft,
  type StockIngredient,
} from './receiptLogic';

// The pure half of Goods in ▸ "Scanned receipts" (ReceiptsPanel.tsx, ReceiptReview.tsx).

const milk: StockIngredient = { id: 'milk', unit: 'ml', pack_size: 1000, pack_cost_iqd: 1500 };
const sugar: StockIngredient = { id: 'sugar', unit: 'g', pack_size: 1000, pack_cost_iqd: 2000 };
const eggs: StockIngredient = { id: 'eggs', unit: 'pc', pack_size: 30, pack_cost_iqd: 6000 };
const syrup: StockIngredient = { id: 'syrup', unit: 'ml', pack_size: 750, pack_cost_iqd: null };

const line = (over: Partial<ReceiptLine>): ReceiptLine => ({
  id: 'l1',
  line_no: 1,
  text_read: 'Milk 1L',
  qty_read: 12,
  unit_read: 'L',
  unit_price_iqd_read: 1500,
  line_total_iqd_read: 18000,
  expiry_read: null,
  flags: [],
  ingredient_id: 'milk',
  match_source: 'trigram',
  confidence: 0.8,
  not_stock: false,
  ...over,
});

describe('reading the payloads', () => {
  it('reads the list defensively', () => {
    expect(readReceipts(null)).toEqual([]);
    expect(readReceipts({ receipts: [{ id: 'r1', status: 'bogus', line_count: '3' }, { nope: 1 }] })).toEqual([
      {
        id: 'r1', status: 'uploaded', error_code: null, source: 'phone', storage_path: '', uploaded_by_name: null,
        created_at: '', supplier_name_read: null, total_iqd_read: null, line_count: 3, matched_count: 0,
      },
    ]);
  });

  it('reads one receipt, lines in order, unknown flags dropped', () => {
    const d = readReceiptDetail({
      id: 'r1', status: 'read', source: 'operator', total_iqd_read: '58000',
      lines: [
        { id: 'b', line_no: 2, text_read: 'Sugar', flags: ['NO_PRICE', 'WHAT'], match_source: 'alias', confidence: 1 },
        { id: 'a', line_no: 1, text_read: 'Milk', match_source: 'weird' },
      ],
    });
    expect(d?.status).toBe('read');
    expect(d?.source).toBe('operator');
    expect(d?.total_iqd_read).toBe(58000);
    expect(d?.lines.map((l) => [l.id, l.flags, l.match_source])).toEqual([['a', [], 'none'], ['b', ['NO_PRICE'], 'alias']]);
    expect(readReceiptDetail({ lines: [] })).toBeNull();
  });
});

describe('a read line into a draft', () => {
  it('knows receipt units in English and Arabic', () => {
    expect(readUnit(' Kg. ')).toBe('kg');
    expect(readUnit('كيلو')).toBe('kg');
    expect(readUnit('لتر')).toBe('l');
    expect(readUnit('كرتون')).toBe('pack');
    expect(readUnit('حبة')).toBe('count');
    expect(readUnit('bunch')).toBeNull();
    expect(readUnit(null)).toBeNull();
  });

  it('converts to the base unit, or gives up', () => {
    expect(baseQty(12, 'L', milk)).toBe(12000);
    expect(baseQty(500, 'ml', milk)).toBe(500);
    expect(baseQty(5, 'كيلو', sugar)).toBe(5000);
    expect(baseQty(2, 'box', eggs)).toBe(60);
    expect(baseQty(24, null, eggs)).toBe(24);
    expect(baseQty(6, 'btl', syrup)).toBe(4500); // a bottle of a ml ingredient is one pack
    expect(baseQty(3, 'bunch', sugar)).toBeNull();
    expect(baseQty(3, null, sugar)).toBeNull();
    expect(baseQty(0, 'kg', sugar)).toBeNull();
    expect(baseQty(1, 'pack', { ...sugar, pack_size: null })).toBeNull();
    // A dozen is twelve; a unit word nobody knows is never taken as pieces.
    expect(baseQty(2, 'dozen', eggs)).toBe(24);
    expect(baseQty(2, 'درزن', eggs)).toBe(24);
    expect(baseQty(2, 'bunch', eggs)).toBeNull();
    expect(baseQty(24, '  ', eggs)).toBe(24);
    expect(conversion('box', eggs)).toBe('packs');
    expect(conversion('btl', syrup)).toBe('packs');
    expect(conversion(null, eggs)).toBe('pieces');
    expect(conversion('kg', sugar)).toBe('measure');
    expect(conversion('dozen', eggs)).toBe('pieces');
    expect(conversion('bunch', eggs)).toBeNull();
  });

  it('reads units however they are written: plurals, glued numbers, two words', () => {
    expect(readUnit('5kg')).toBe('kg');
    expect(readUnit('كيلو غرام')).toBe('kg');
    expect(readUnit('كيلوات')).toBe('kg');
    expect(readUnit('لترات')).toBe('l');
    expect(readUnit('كراتين')).toBe('pack');
    expect(readUnit('طبقة')).toBe('pack');
    expect(readUnit('طبقه')).toBe('pack');
    expect(readUnit('حبات')).toBe('count');
    expect(readUnit('٣ قطع')).toBe('count');
    expect(readUnit('Cartons')).toBe('pack');
    expect(readUnit('kg box')).toBeNull(); // two kinds at once: not guessed
  });

  it('sizes a pack from the receipt wording before the item box size', () => {
    const flour: StockIngredient = { id: 'flour', unit: 'g', pack_size: 1000, pack_cost_iqd: 1500 };
    const pepsi: StockIngredient = { id: 'pepsi', unit: 'pc', pack_size: 12, pack_cost_iqd: 6000 };
    // Two 25 kg sacks are 50 kg, not two of the 1 kg packs the item is usually bought in.
    expect(baseQty(2, 'كيس', flour, 'كيس طحين 25 كيلو')).toBe(50000);
    expect(conversionOf('كيس', flour, 'كيس طحين 25 كيلو')).toEqual({ how: 'packs', factor: 25000, printed: true });
    // A carton of 24 cans, whatever the item's usual 12.
    expect(baseQty(2, 'carton', pepsi, 'Pepsi 330ml x24')).toBe(48);
    expect(baseQty(3, 'كرتون', pepsi, 'بيبسي')).toBe(36);
    // Cans counted one by one stay pieces.
    expect(baseQty(48, 'can', pepsi, 'Pepsi 330ml x24')).toBe(48);
    // A box of milk cartons for an item kept in ml: 12 x 1 L each.
    expect(baseQty(1, 'box', milk, 'حليب 1 لتر × 12')).toBe(12000);
    // Eggs by the tray: the tray's own 30.
    expect(baseQty(2, null, eggs, 'بيض طبقة 30')).toBe(60);
    expect(baseQty(2, 'طبقة', eggs, 'بيض')).toBe(60);
    // No unit read, but written in the wording.
    expect(baseQty(5, null, sugar, 'سكر 5 كيلو')).toBe(5000);
    expect(baseQty(500, '', sugar, 'سكر ناعم 500 غرام')).toBe(500);
    // Weight never becomes volume or pieces.
    expect(baseQty(5, 'kg', milk, 'Milk')).toBeNull();
    expect(baseQty(5, 'kg', eggs, 'Eggs')).toBeNull();
    // A measure in the wording does not multiply a measured quantity twice.
    expect(baseQty(5, 'kg', sugar, 'Sugar 5 kg')).toBe(5000);
    expect(printedPack('Pepsi 330ml x24')).toEqual({ measure: { kind: 'ml', size: 330 }, count: 24 });
    expect(printedPack('wax 3')).toEqual({ measure: null, count: null });
  });

  it('a sack of 25 kg is 25 kg, not 25 sacks of it', () => {
    const flour: StockIngredient = { id: 'flour', unit: 'g', pack_size: 1000, pack_cost_iqd: 1500 };
    const oil: StockIngredient = { id: 'oil', unit: 'ml', pack_size: null, pack_cost_iqd: null };
    // Each of these came to twelve to twenty-five times too much before (found 2026-12-29).
    expect(baseQty(1, 'كيس', sugar, 'سكر كيس 25 كيلو')).toBe(25_000);
    expect(baseQty(2, 'bag', flour, 'Flour bag 25 kg')).toBe(50_000);
    expect(baseQty(1, 'كرتون', milk, 'حليب كرتون 12 لتر')).toBe(12_000);
    expect(baseQty(1, 'تنكة', oil, 'زيت تنكة 16 لتر')).toBe(16_000);
    // A carton that says both how many and how big still multiplies them.
    expect(baseQty(2, 'كرتون', milk, 'حليب كرتون 12 × 1 لتر')).toBe(24_000);
    expect(baseQty(1, 'كرتون', syrup, 'سيروب كرتون 6 × 750 مل')).toBe(4500);
    expect(printedPack('سكر كيس 25 كيلو')).toEqual({ measure: { kind: 'g', size: 25_000 }, count: null });
    expect(printedPack('بيض طبقة 30')).toEqual({ measure: null, count: 30 });
  });

  it('the reader puts the weight\'s unit beside the number of sacks: still sacks', () => {
    const flour: StockIngredient = { id: 'flour', unit: 'g', pack_size: 1000, pack_cost_iqd: 1500 };
    expect(baseQty(2, 'كيلو', flour, 'كيس طحين 25 كيلو')).toBe(50_000);
    expect(conversionOf('كيلو', flour, 'كيس طحين 25 كيلو', 2)).toEqual({ how: 'packs', factor: 25_000, printed: true });
    // The weight itself, one sack's or two's, is the weight.
    expect(baseQty(25, 'كيلو', flour, 'كيس طحين 25 كيلو')).toBe(25_000);
    expect(baseQty(50, 'كيلو', flour, 'كيس طحين 25 كيلو')).toBe(50_000);
    expect(baseQty(1, 'لتر', milk, 'حليب 1 لتر × 12')).toBe(12_000);
    expect(baseQty(12, 'لتر', milk, 'حليب 1 لتر × 12')).toBe(12_000);
    expect(baseQty(12, 'L', milk, 'Milk 1L')).toBe(12_000);
  });

  it('knows how Iraqi suppliers write cartons, cans, sacks and jerrycans', () => {
    for (const w of ['كارتون', 'کارتون', 'كارتونة', 'كاتون', 'گونية', 'كونية', 'بوكس', 'باكت', 'پاكيت', 'دبة', 'جليكان', 'گالون', 'bucket']) {
      expect(readUnit(w), w).toBe('pack');
    }
    for (const w of ['قوطية', 'قواطي', 'شيشة', 'رول', 'jar', 'tin']) expect(readUnit(w), w).toBe('count');
    const pepsi: StockIngredient = { id: 'pepsi', unit: 'pc', pack_size: 24, pack_cost_iqd: null };
    expect(baseQty(3, 'كارتون', pepsi, 'بيبسي')).toBe(72);
    expect(baseQty(24, 'قوطية', pepsi, 'بيبسي')).toBe(24);
    // Counted by the tin itself, as its name says; another item's tin is not guessed.
    const cream: StockIngredient = { id: 'cream', unit: 'pc', pack_size: null, pack_cost_iqd: null, name_en: 'Liquid cream (pack)', name_ar: 'كريمة سائلة (علبة)' };
    expect(baseQty(6, 'علبة', cream, 'كريمة سائلة')).toBe(6);
    expect(baseQty(6, 'علبة', { ...cream, name_ar: 'كريمة سائلة', name_en: 'Liquid cream' }, 'كريمة سائلة')).toBeNull();
  });

  it('compares a cost with the last one paid, else the pack price', () => {
    const last = new Map([['sugar', 2]]);
    // A kg read as a gram, an egg priced as its box: far off, the manager has to say so.
    expect(costCheck(2000, sugar, last)).toMatchObject({ usual: 2, from: 'last', ratio: 1000, mustConfirm: true });
    expect(costCheck(6000, eggs)).toMatchObject({ usual: 200, from: 'pack', mustConfirm: true });
    expect(costCheck(1, sugar, last)).toMatchObject({ ratio: 0.5, mustConfirm: true });
    // A real rise is shown, not held.
    expect(costCheck(2.5, sugar, last)).toMatchObject({ ratio: 1.25, mustConfirm: false });
    expect(costCheck(2.2, sugar, last)).toBeNull();
    // The last price wins over the pack price; with neither there is nothing to say.
    expect(costCheck(1500, eggs, new Map([['eggs', 1400]]))).toBeNull();
    expect(costCheck(5, syrup)).toBeNull();
    expect(costCheck(null, sugar, last)).toBeNull();
    expect(costCheck(0, sugar, last)).toBeNull();
  });

  it('costs per base unit from the printed total, else the pack price, else blank', () => {
    expect(lineCost(line({ line_total_iqd_read: null }))).toBe(18000);
    expect(lineCost(line({ line_total_iqd_read: null, unit_price_iqd_read: null }))).toBeNull();
    expect(draftFromLine(line({}), milk)).toEqual({ ingredientId: 'milk', qtyReceived: '12000', unitCostIqd: '1.5', expiryDate: '' });
    // Units that do not reconcile: the quantity is the manager's, the cost the pack's.
    expect(draftFromLine(line({ unit_read: 'bunch', expiry_read: '2027-01-01' }), milk))
      .toEqual({ ingredientId: 'milk', qtyReceived: '', unitCostIqd: '1.5', expiryDate: '2027-01-01' });
    expect(draftFromLine(line({ unit_read: 'bunch' }), syrup).unitCostIqd).toBe('');
    expect(draftFromLine(line({}), null)).toEqual({ ingredientId: '', qtyReceived: '', unitCostIqd: '', expiryDate: '' });
  });

  it('says how sure a match is', () => {
    expect(matchTone(line({ match_source: 'alias', confidence: 1 }))).toBe('sure');
    expect(matchTone(line({ match_source: 'manual', confidence: null }))).toBe('sure');
    expect(matchTone(line({ confidence: 0.72 }))).toBe('sure');
    expect(matchTone(line({ confidence: 0.5 }))).toBe('check');
    expect(matchTone(line({ ingredient_id: null, match_source: 'none' }))).toBe('none');
    // A word the item's name does not have is the one to look at, however well the rest scores.
    const at = (text_read: string, name_en: string, name_ar: string) => matchTone(line({ text_read, confidence: 0.9 }), { name_en, name_ar });
    expect(at('سيروب فانيلا', 'Vanilla', 'فانيلا')).toBe('check');
    expect(at('سيروب فانيلا 1 لتر', 'vanilla syrup', 'سيروب فانلا')).toBe('sure');
    expect(at('طحين كيس 25 كيلو', 'Flour', 'طحين')).toBe('sure');
    expect(at('Whole milk 1L', 'milk', 'حليب كامل الدسم')).toBe('check');
    expect(at('السكر الابيض', 'White sugar', 'سكر أبيض')).toBe('sure');
    expect(at('ريد بول 24 قوطية', 'Red Bull (can)', 'ريد بول (قوطية)')).toBe('sure');
  });
});

describe('totals and the confirm payload', () => {
  const base = { notStock: false, costOkFor: null };
  const drafts = [
    { ...base, key: 'a', lineId: 'l1', ingredientId: 'milk', qtyExpected: '', qtyReceived: '12000', unitCostIqd: '1.5', expiryDate: '' },
    { ...base, key: 'b', lineId: null, ingredientId: 'sugar', qtyExpected: '', qtyReceived: '5000', unitCostIqd: '2', expiryDate: '2027-01-01' },
    { ...base, key: 'c', lineId: null, ingredientId: '', qtyExpected: '', qtyReceived: 'x', unitCostIqd: '', expiryDate: '' },
  ];
  it('adds up the drafts and compares them with the receipt', () => {
    expect(draftsTotal(drafts)).toBe(28000);
    expect(totalOff(28000, 28001, 2)).toBe(false);
    expect(totalOff(28000, 30000, 2)).toBe(true);
    expect(totalOff(28000, null, 2)).toBe(false);
  });
  it('builds p_lines', () => {
    expect(confirmLines(drafts.slice(0, 2))).toEqual([
      { line_id: 'l1', ingredient_id: 'milk', qty_received: 12000, unit_cost_iqd: 1.5, expiry_date: null },
      { line_id: null, ingredient_id: 'sugar', qty_received: 5000, unit_cost_iqd: 2, expiry_date: '2027-01-01' },
    ]);
  });
});

describe('nothing on the paper is lost', () => {
  const today = '2026-12-29';
  const draft = (over: Partial<ReviewDraft>): ReviewDraft => ({
    key: 'k', lineId: 'l1', ingredientId: '', qtyExpected: '', qtyReceived: '', unitCostIqd: '', expiryDate: '', notStock: false, costOkFor: null, ...over,
  });
  it('a read line that matched nothing holds the receipt until it is matched or said not to be stock', () => {
    expect(reviewProblem(draft({}), today, null)).toBe('unmatched');
    expect(reviewProblem(draft({ notStock: true }), today, null)).toBeNull();
    // A line the manager added and left empty is only empty.
    expect(reviewProblem(draft({ lineId: null }), today, null)).toBeNull();
    expect(reviewProblem(draft({ ingredientId: 'sugar' }), today, sugar)).toBe('received');
    expect(reviewProblem(draft({ ingredientId: 'sugar', qtyReceived: '5' }), today, sugar)).toBe('cost');
  });
  it('a cost far from the last one holds it until the manager says that very cost is right', () => {
    const last = new Map([['sugar', 2]]);
    const d = draft({ ingredientId: 'sugar', qtyReceived: '5', unitCostIqd: '2000' });
    expect(reviewProblem(d, today, sugar, last)).toBe('price');
    expect(reviewProblem({ ...d, costOkFor: '2000' }, today, sugar, last)).toBeNull();
    expect(reviewProblem({ ...d, costOkFor: '2000', unitCostIqd: '3000' }, today, sugar, last)).toBe('price');
  });
  it('splits the drafts into stock and not stock, and counts both against the paper', () => {
    const ds = [
      draft({ key: 'a', lineId: 'a', ingredientId: 'sugar', qtyReceived: '1', unitCostIqd: '2' }),
      draft({ key: 'b', lineId: 'b', notStock: true }),
      draft({ key: 'c', lineId: null }),
    ];
    expect(stockDrafts(ds).map((d) => d.key)).toEqual(['a']);
    expect(notStockLines(ds)).toEqual(['b']);
    expect(notStockTotal(ds, [line({ id: 'a' }), line({ id: 'b', line_total_iqd_read: 3000 })])).toBe(3000);
  });
});

describe('a new item from a line', () => {
  it('takes the name out of the wording, and the pack and its price from the line', () => {
    expect(itemName('سكر كيس 25 كيلو')).toBe('سكر');
    expect(itemName('Paper cups 8oz x50')).toBe('Paper cups oz');
    expect(itemName('24')).toBe('24');
    expect(newItemFrom(line({ text_read: 'سيروب بندق 750 مل', unit_read: 'شيشة', qty_read: 6, line_total_iqd_read: 90_000 }))).toEqual({
      nameEn: '', nameAr: 'سيروب بندق', unit: 'ml', packSize: '750', packCost: 15_000,
    });
    expect(newItemFrom(line({ text_read: 'Croissant box x12', unit_read: 'box', qty_read: 2, line_total_iqd_read: 24_000 }))).toEqual({
      nameEn: 'Croissant', nameAr: '', unit: 'pc', packSize: '12', packCost: 12_000,
    });
    // Bought by weight: no pack, so no pack price.
    expect(newItemFrom(line({ text_read: 'لوز', unit_read: 'كيلو', qty_read: 3, line_total_iqd_read: 45_000 }))).toEqual({
      nameEn: '', nameAr: 'لوز', unit: 'g', packSize: '', packCost: null,
    });
  });
  it('finds an item that already has the name', () => {
    const items = [{ name_en: 'Sugar', name_ar: 'سكّر' }];
    expect(sameNamed(items, '', 'سكر')).toBe(items[0]);
    expect(sameNamed(items, 'sugar ', '')).toBe(items[0]);
    expect(sameNamed(items, 'Brown sugar', '')).toBeNull();
    expect(sameNamed(items, '', '')).toBeNull();
  });
});

describe('the payment', () => {
  it('takes whole dinars only', () => {
    expect(parsePaid('67000')).toBe(67_000);
    expect(parsePaid('67,000')).toBe(67_000);
    for (const bad of ['', '0', '-5', '1.5', 'abc', '1000000001']) expect(parsePaid(bad), bad).toBeNull();
  });
  it('reads what the server says about money, doubles and booked receipts', () => {
    const d = readReceiptDetail({
      id: 'r1', status: 'read', safe_balance_iqd: 5000, last_costs: { sugar: { cost: '2.5' }, x: { cost: 0 }, y: 3 },
      doubles: [{ kind: 'purchase', id: 'p1', booked: true, at: 'T', name: 'Shop', total_iqd: 9 }, { nope: 1 }], paid_from: 'pocket', lines: [],
    });
    expect(d?.safe_balance_iqd).toBe(5000);
    expect([...d!.last_costs]).toEqual([['sugar', 2.5]]);
    expect(d?.doubles).toEqual([{ kind: 'purchase', id: 'p1', booked: true, at: 'T', name: 'Shop', total_iqd: 9 }]);
    expect(d?.paid_from).toBeNull();
    // A server older than 0472 says none of it.
    expect(readReceiptDetail({ id: 'r1', status: 'read', lines: [] })).toMatchObject({ safe_balance_iqd: null, doubles: [] });
    expect(readBooked(null)).toEqual([]);
    expect(readBooked({ receipts: [{ id: 'r', owed: true, paid_from: 'later', total_iqd: '100', line_count: 2, confirmed_at: 'T' }, {}] })).toEqual([
      { id: 'r', supplier_name: null, confirmed_at: 'T', confirmed_by_name: null, total_iqd: 100, paid_from: 'later', owed: true, line_count: 2 },
    ]);
  });
});
