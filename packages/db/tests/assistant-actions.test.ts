/**
 * The owner assistant's actions (core/src/assistant/actions.ts) against the
 * database they call. Pure: reads the catalog and src/types.gen.ts, no stack.
 *
 *   * every step names a client-callable `app.*` function in the generated
 *     types, every parameter it passes exists there, and every parameter the
 *     function requires is passed (so a renamed or added RPC parameter fails
 *     here, not on the owner's Confirm);
 *   * every lookup reads a table and columns that exist, never a secret column;
 *   * the edge-function copy is byte-identical to the core module;
 *   * the pure helpers: argument checks, defaults, step planning, refs, the card.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  ASSISTANT_ACTIONS,
  LOOKUPS,
  LOOKUP_KINDS,
  actionByName,
  actionCatalogFor,
  checkActionArgs,
  idPaths,
  planSteps,
  previewLines,
  resolveRefs,
  rowReads,
  withDefaults,
} from '../../core/src/assistant/actions';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = readFileSync(path.resolve(HERE, '../src/types.gen.ts'), 'utf8');
const CORE = path.resolve(HERE, '../../core/src/assistant/actions.ts');
const EDGE = path.resolve(HERE, '../supabase/functions/_shared/assistant/actions.ts');

/** The block of one schema's section (`Tables` or `Functions`) in types.gen.ts. */
function section(schema: 'app' | 'public', kind: 'Tables' | 'Functions'): string {
  const start = TYPES.indexOf(`\n  ${schema}: {\n`);
  expect(start, `schema ${schema}`).toBeGreaterThan(-1);
  const open = TYPES.indexOf(`\n    ${kind}: {\n`, start);
  const close = TYPES.indexOf('\n    }\n', open + 1);
  return TYPES.slice(open, close);
}

/** Each overload's args of `app.<name>`: param → required. */
function fnArgs(name: string): Map<string, boolean>[] {
  const fns = section('app', 'Functions');
  const at = fns.indexOf(`\n      ${name}:`);
  if (at < 0) return [];
  const next = fns.slice(at + 1).search(/\n {6}[a-z_0-9]+:/);
  const block = next < 0 ? fns.slice(at) : fns.slice(at, at + 1 + next);
  const out: Map<string, boolean>[] = [];
  for (const m of block.matchAll(/Args:\s*(\{[\s\S]*?\}|never)/g)) {
    const map = new Map<string, boolean>();
    if (m[1] !== 'never') for (const p of m[1]!.matchAll(/(p_[a-z_0-9]+)(\??):/g)) map.set(p[1]!, p[2] !== '?');
    out.push(map);
  }
  return out;
}

function tableColumns(table: string): string[] {
  const tables = section('public', 'Tables');
  const at = tables.indexOf(`\n      ${table}: {\n        Row: {`);
  if (at < 0) return [];
  const end = tables.indexOf('\n        }', at);
  return [...tables.slice(at, end).matchAll(/\n {10}([a-z_0-9]+):/g)].map((m) => m[1]!);
}

describe('assistant actions ↔ the database', () => {
  it('the types reader itself works (a known signature, a known table)', () => {
    const [pay] = fnArgs('main_cash_pay');
    expect(pay?.get('p_amount_iqd')).toBe(true);
    expect(pay?.get('p_note')).toBe(false);
    expect(fnArgs('no_such_function_here')).toEqual([]);
    expect(tableColumns('menu_item_variants')).toEqual(expect.arrayContaining(['item_id', 'name_en', 'price_iqd']));
  });

  it('names are unique and every action has a step', () => {
    const names = ASSISTANT_ACTIONS.map((a) => a.name);
    expect(new Set(names).size).toBe(names.length);
    for (const a of ASSISTANT_ACTIONS) expect(a.steps.length, a.name).toBeGreaterThan(0);
  });

  for (const action of ASSISTANT_ACTIONS) {
    it(`${action.name}: every step matches its RPC's parameters`, () => {
      action.steps.forEach((step, i) => {
        const overloads = fnArgs(step.rpc);
        expect(overloads.length, `${action.name} step ${i}: app.${step.rpc} not in types.gen.ts`).toBeGreaterThan(0);
        const given = Object.keys(step.params);
        const fits = overloads.some((args) => given.every((p) => args.has(p)) && [...args].every(([p, req]) => !req || given.includes(p)));
        expect(fits, `${action.name} step ${i} (${step.rpc}) gives [${given.join(', ')}]; types: ${overloads.map((o) => JSON.stringify([...o])).join(' | ')}`).toBe(true);
        for (const src of Object.values(step.params)) {
          if ('arg' in src) expect(action.args, `${action.name}: ${src.arg}`).toHaveProperty(src.arg);
          if ('note' in src) expect(action.args, `${action.name}: ${src.note}`).toHaveProperty(src.note);
          if ('ref' in src) expect(src.ref, `${action.name}: a ref points backwards`).toBeLessThan(i);
          if ('row' in src) expect(action.args[src.row.arg]?.lookup, `${action.name}: row on ${src.row.arg}`).toBeTruthy();
        }
        if (step.when) expect(action.args, `${action.name}: when ${step.when}`).toHaveProperty(step.when);
      });
      // A required arg the steps never read would be asked for and dropped.
      const read = new Set(action.steps.flatMap((s) => Object.values(s.params).flatMap((src) => ('arg' in src ? [src.arg] : 'note' in src ? [src.note] : 'row' in src ? [src.row.arg] : []))));
      for (const name of Object.keys(action.args)) expect(read, `${action.name}: arg ${name} is never used`).toContain(name);
    });
  }

  it('every row source reads a column of its lookup table', () => {
    for (const action of ASSISTANT_ACTIONS)
      for (const r of rowReads(action)) {
        const cols = tableColumns(r.table);
        for (const c of r.columns) expect(cols, `${action.name}: ${r.table}.${c}`).toContain(c);
      }
  });

  it('every lookup reads columns that exist, and never a secret one', () => {
    for (const kind of LOOKUP_KINDS) {
      const spec = LOOKUPS[kind];
      if (kind === 'customer') continue; // through app.customer_search, not a table read
      const cols = tableColumns(spec.table);
      expect(cols.length, spec.table).toBeGreaterThan(0);
      for (const c of [...spec.columns, ...spec.search, ...Object.keys(spec.where ?? {})]) expect(cols, `${spec.table}.${c}`).toContain(c);
      for (const c of spec.columns) expect(c, `${spec.table}.${c}`).not.toMatch(/pin|hash|token|secret|password|phone_key/);
    }
    expect(fnArgs('customer_search').length).toBeGreaterThan(0);
  });

  it('the edge-function copy is byte-identical to the core module', () => {
    expect(readFileSync(EDGE).equals(readFileSync(CORE))).toBe(true);
  });

  it('leaves out what the owner kept for people (PINs, access, devices, deleting customers)', () => {
    const rpcs = new Set(ASSISTANT_ACTIONS.flatMap((a) => a.steps.map((s) => s.rpc)));
    for (const r of ['set_staff_pin', 'set_staff_access', 'set_staff_role', 'retire_device', 'retire_station', 'delete_my_account', 'merge_accounts', 'set_staff_active'])
      expect(rpcs.has(r), r).toBe(false);
  });
});

describe('assistant actions: the pure helpers', () => {
  const logCost = actionByName('log_cost')!;
  const addItem = actionByName('add_menu_item')!;
  const changePrice = actionByName('change_price')!;

  it('checkActionArgs accepts a good call and names every problem in a bad one', () => {
    expect(checkActionArgs(logCost, { amount_iqd: 2_000_000, category: 'supplier', paid_from: 'safe', payee: 'Al-Noor' })).toEqual([]);
    const bad = checkActionArgs(logCost, { amount_iqd: 0, category: 'wages', extra: 1 });
    expect(bad.join('|')).toMatch(/amount_iqd/);
    expect(bad.join('|')).toMatch(/category must be one of/);
    expect(bad.join('|')).toMatch(/paid_from is required/);
    expect(bad.join('|')).toMatch(/extra is not an argument/);
    expect(checkActionArgs(logCost, null)).toEqual(['args must be an object']);
  });

  it('checks lines field by field and the cross-field rules', () => {
    const recipe = actionByName('set_recipe')!;
    expect(checkActionArgs(recipe, { variant_id: 'r1', lines: [{ ingredient_id: 'i2', qty: 18 }] })).toEqual([]);
    expect(checkActionArgs(recipe, { variant_id: 'r1', lines: [{ ingredient_id: 'x', qty: -1 }] }).join('|')).toMatch(/lines\[0\]\.ingredient_id.*\|.*lines\[0\]\.qty/);
    expect(checkActionArgs(actionByName('move_cash')!, { kind: 'hand_in', amount_iqd: 5 })).toContain('box is required for hand_in and to_drawer');
    expect(checkActionArgs(actionByName('transfer_stock')!, { from: 'cafe', to: 'cafe', lines: [{ ingredient_id: 'i1', qty: 1 }] })).toContain('from and to must be different stores');
    expect(
      checkActionArgs(actionByName('book_court')!, { court_id: 'c1', kind: 'booking', start_at: '2026-12-20T20:00:00+03:00', end_at: '2026-12-20T19:00:00+03:00' }),
    ).toEqual(expect.arrayContaining(['end_at must be after start_at', 'guest_name is required for a booking']));
  });

  it('idPaths finds ids in args and inside lines', () => {
    const args = { category_id: 'r1', name_en: 'x', name_ar: 'y', price_iqd: 1, live: true, recipe: [{ ingredient_id: 'i4', qty: 2 }] };
    expect(idPaths(addItem, args).map((p) => p.path)).toEqual([['category_id'], ['recipe', 0, 'ingredient_id']]);
  });

  it('planSteps maps args, skips steps whose arg is missing, keys idempotency and writes the note', () => {
    const args = withDefaults(addItem, { category_id: 'c', name_en: 'Oat latte', name_ar: 'لاتيه شوفان', price_iqd: 6000, live: true });
    const steps = planSteps(addItem, args, {}, 'abc');
    expect(steps.map((s) => s.rpc)).toEqual(['upsert_menu_item', 'upsert_variant']);
    expect(steps[1]!.params).toMatchObject({ p_item_id: { $ref: 0 }, p_name_en: 'Regular', p_name_ar: 'عادي', p_price_iqd: 6000, p_is_default: true });
    const cost = planSteps(logCost, { amount_iqd: 5, category: 'other', paid_from: 'bank' }, {}, 'k1');
    expect(cost[0]!.params).toMatchObject({ p_note: 'Via the owner assistant', p_idempotency_key: 'assistant:k1:0' });
    expect(cost[0]!.params).not.toHaveProperty('p_payee');
  });

  it('change_price keeps the size names from the row it read', () => {
    const steps = planSteps(changePrice, { variant_id: 'v', price_iqd: 7000 }, { 'variant_id.item_id': 'it', 'variant_id.name_en': 'Large', 'variant_id.name_ar': 'كبير', 'variant_id.is_default': false }, 'k');
    expect(steps[0]!.params).toEqual({ p_id: 'v', p_item_id: 'it', p_name_en: 'Large', p_name_ar: 'كبير', p_is_default: false, p_price_iqd: 7000 });
  });

  it('resolveRefs fills a ref from an earlier result, or says which is missing', () => {
    expect(resolveRefs({ p_item_id: { $ref: 0 }, p_x: 1 }, ['uuid-1'])).toEqual({ p_item_id: 'uuid-1', p_x: 1 });
    expect(resolveRefs({ p_id: { $ref: 0, path: 'id' } }, [{ id: 'u2' }])).toEqual({ p_id: 'u2' });
    expect(resolveRefs({ p_id: { $ref: 1 } }, ['u'])).toBe('step 2 gave no id');
  });

  it('previewLines shows names, money and lines the way the owner reads them', () => {
    const lines = previewLines(addItem, { category_id: 'c', name_en: 'Oat latte', name_ar: 'ش', price_iqd: 6000, live: true, recipe: [{ ingredient_id: 'i', qty: 18 }] }, { c: 'Coffee', i: 'Oat milk' });
    expect(lines).toContainEqual({ label: 'Category', value: 'Coffee' });
    expect(lines).toContainEqual({ label: 'Price (IQD)', value: '6,000 IQD' });
    expect(lines).toContainEqual({ label: 'Live now', value: 'Yes' });
    expect(lines).toContainEqual({ label: 'Recipe', value: 'Oat milk × 18' });
  });

  it('find_actions ranks by the words asked and always answers', () => {
    expect(actionCatalogFor('log a supplier payment').map((a) => a.name)[0]).toBe('log_cost');
    expect(actionCatalogFor('add product to the menu').map((a) => a.name)).toContain('add_menu_item');
    expect(actionCatalogFor('zzzz').length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// The Confirm (actionRun.ts) and the tool catalog's side of it
// ---------------------------------------------------------------------------
import { confirmRefusal, proposalIn, runAction, withProposal, type ActionRunDeps } from '../supabase/functions/_shared/assistant/actionRun.ts';
import { toolByName } from '../../core/src/assistant/tools';
import type { ActionProposal } from '../../core/src/assistant/actions';

function proposal(over: Partial<ActionProposal> = {}): ActionProposal {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    action: 'log_cost',
    title_en: 'Log a payment out',
    title_ar: 'تسجيل مصروف',
    risk: 'money',
    pin: false,
    lines: [],
    args: { amount_iqd: 2_000_000, category: 'supplier', paid_from: 'safe', payee: 'Al-Noor' },
    rows: {},
    status: 'proposed',
    created_at: '2026-12-17T10:00:00Z',
    expires_at: '2026-12-18T10:00:00Z',
    ...over,
  };
}

function fakeDeps(script: Record<string, { data?: unknown; error?: { code: string } }> = {}, row: Record<string, unknown> | null = null) {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const deps: ActionRunDeps = {
    rpc: async (name, params) => {
      calls.push({ name, params });
      const s = script[name];
      return { data: s?.data ?? null, error: s?.error ?? null };
    },
    readRow: async () => row,
  };
  return { deps, calls };
}

describe('assistant actions: Confirm', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');

  it('the tool catalog offers the three action tools, and lookup kinds match the catalog', () => {
    for (const t of ['find_actions', 'lookup', 'propose_action']) expect(toolByName(t)?.kind, t).toBe('meta');
    expect([...(toolByName('lookup')!.args.kind!.values ?? [])].sort()).toEqual([...LOOKUP_KINDS].sort());
  });

  it('confirmRefusal: only a proposed, unexpired card; a PIN card needs a PIN', () => {
    expect(confirmRefusal(proposal(), null, now)).toBeNull();
    expect(confirmRefusal(proposal({ status: 'done' }), null, now)).toBe('ACTION_NOT_PENDING');
    expect(confirmRefusal(proposal(), null, Date.parse('2026-12-19T00:00:00Z'))).toBe('ACTION_EXPIRED');
    expect(confirmRefusal(proposal({ action: 'refund_payment', pin: true }), null, now)).toBe('PIN_REQUIRED');
    expect(confirmRefusal(proposal({ action: 'refund_payment', pin: true }), '12ab', now)).toBe('PIN_REQUIRED');
    expect(confirmRefusal(proposal({ action: 'refund_payment', pin: true }), '4321', now)).toBeNull();
    expect(confirmRefusal(proposal({ action: 'gone' }), null, now)).toBe('ACTION_UNKNOWN');
  });

  it('runs one step with the owner-facing note and the idempotency key', async () => {
    const { deps, calls } = fakeDeps({ main_cash_pay: { data: { id: 'e1', balance_iqd: 5 } } });
    const r = await runAction(proposal(), null, deps);
    expect(r).toMatchObject({ status: 'done', steps_done: 1, results: [{ id: 'e1', balance_iqd: 5 }] });
    expect(calls).toEqual([
      {
        name: 'main_cash_pay',
        params: { p_amount_iqd: 2_000_000, p_category: 'supplier', p_payee: 'Al-Noor', p_paid_from: 'safe', p_note: 'Via the owner assistant', p_idempotency_key: 'assistant:11111111-1111-4111-8111-111111111111:0' },
      },
    ]);
  });

  it('chains a new product: the item id feeds the size, the size id feeds the recipe', async () => {
    const p = proposal({
      action: 'add_menu_item',
      args: { category_id: 'cat', name_en: 'Oat latte', name_ar: 'لاتيه', price_iqd: 6000, live: true, size_name_en: 'Regular', size_name_ar: 'عادي', recipe: [{ ingredient_id: 'ing', qty: 18 }], cost_iqd: 1500 },
    });
    const { deps, calls } = fakeDeps({ upsert_menu_item: { data: 'item-1' }, upsert_variant: { data: 'var-1' } });
    const r = await runAction(p, null, deps);
    expect(r.status).toBe('done');
    expect(calls.map((c) => c.name)).toEqual(['upsert_menu_item', 'upsert_variant', 'set_recipe', 'set_item_cost']);
    expect(calls[1]!.params.p_item_id).toBe('item-1');
    expect(calls[2]!.params).toEqual({ p_target: 'variant', p_target_id: 'var-1', p_lines: [{ ingredient_id: 'ing', qty: 18 }] });
    expect(calls[3]!.params).toEqual({ p_item_id: 'item-1', p_cost_iqd: 1500 });
  });

  it('stops at the first refusal and says which step', async () => {
    const p = proposal({ action: 'add_menu_item', args: { category_id: 'cat', name_en: 'X', name_ar: 'س', price_iqd: 1, live: true, size_name_en: 'Regular', size_name_ar: 'عادي' } });
    const { deps, calls } = fakeDeps({ upsert_menu_item: { data: 'item-1' }, upsert_variant: { error: { code: 'INVALID_PRICE' } } });
    const r = await runAction(p, null, deps);
    expect(r).toMatchObject({ status: 'failed', steps_done: 1, error: { code: 'INVALID_PRICE', step: 1 } });
    expect(calls).toHaveLength(2);
  });

  it('passes the PIN to the RPC and nowhere else', async () => {
    const p = proposal({ action: 'refund_payment', pin: true, args: { payment_id: 'pay', amount_iqd: 5000, reason: 'wrong order' } });
    const { deps, calls } = fakeDeps({ refund: { data: { refund_id: 'r' } } });
    const r = await runAction(p, '4321', deps);
    expect(calls[0]!.params.p_pin).toBe('4321');
    expect(JSON.stringify(r)).not.toContain('4321');
  });

  it('refuses to run an edit when the row changed since the card was drawn', async () => {
    const rows = { 'variant_id.item_id': 'it', 'variant_id.name_en': 'Large', 'variant_id.name_ar': 'كبير', 'variant_id.is_default': false };
    const p = proposal({ action: 'change_price', args: { variant_id: 'v', price_iqd: 7000 }, rows });
    const same = fakeDeps({}, { id: 'v', item_id: 'it', name_en: 'Large', name_ar: 'كبير', is_default: false });
    expect((await runAction(p, null, same.deps)).status).toBe('done');
    const renamed = fakeDeps({}, { id: 'v', item_id: 'it', name_en: 'XL', name_ar: 'كبير', is_default: false });
    const r = await runAction(p, null, renamed.deps);
    expect(r).toMatchObject({ status: 'failed', steps_done: 0, error: { code: 'ACTION_STALE' } });
    expect(renamed.calls).toHaveLength(0);
  });

  it('a thrown call is a failed step, never a throw', async () => {
    const deps: ActionRunDeps = { rpc: async () => Promise.reject(new Error('socket')), readRow: async () => null };
    expect(await runAction(proposal(), null, deps)).toMatchObject({ status: 'failed', error: { code: 'UPSTREAM', step: 0 } });
  });

  it('withProposal replaces one card and keeps every other source item; proposalIn finds it', () => {
    const p = proposal();
    const sources = [{ name: 'lookup', call_id: 'a' }, { action: p }, { action: { ...p, id: 'other' } }];
    const next = withProposal(sources, { ...p, status: 'done' });
    expect(next[0]).toEqual(sources[0]);
    expect((next[1] as { action: ActionProposal }).action.status).toBe('done');
    expect(next[2]).toEqual(sources[2]);
    expect(proposalIn(next, p.id)?.status).toBe('done');
    expect(proposalIn(next, 'nope')).toBeNull();
    expect(proposalIn(null, p.id)).toBeNull();
  });
});
