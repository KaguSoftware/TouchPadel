/**
 * actionRunners.ts — the chat's three action tools, as the owner (Majed
 * 2026-12-17; the catalog and its rules are actions.ts):
 *
 *   find_actions    the catalog filtered by the owner's words; pure, no read;
 *   lookup          names → handles, one table read (or app.customer_search)
 *                   through `ctx.asOwner`, so RLS decides what is found;
 *   propose_action  the args checked against the spec, handles resolved, every
 *                   named record read back for the card (a handle that names
 *                   nothing is refused here, not on Confirm), and a proposal
 *                   returned on `Dispatched.action`. The turn ends with it
 *                   (turn.ts `action_proposed`) and persist stores it on the
 *                   message. NOTHING is written here: assistant-action runs it
 *                   when the owner presses Confirm.
 *
 * A manager (0475) is offered a manager's actions only, and a call the pages
 * would refuse them is refused here in one sentence (actions.ts
 * managerRefusal), so no card is drawn that Confirm could not run.
 *
 * Every result reaches the model through clean.ts like any other tool.
 * Deno-only (it takes the supabase client type); imported by assistant-chat.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { safePgMessage } from '../http.ts';
import { ACTION_TTL_MS, LOOKUPS, LOOKUP_KINDS, actionByName, actionCatalogFor, checkActionArgs, idPaths, managerFactReads, managerLines, managerRefusal, previewLines, rowReads, withDefaults, type ActionProposal, type ActionSpec, type LookupKind, type ManagerFacts } from './actions.ts';
import { clean, cleanedNotice, sourceForTool } from './clean.ts';
import { isUnknownHandle, resolveHandle } from './handles.ts';
import type { ToolSpec } from './tools.ts';
import type { DispatchCtx } from './runners.ts';
import type { Dispatched } from './turn.ts';

const LOOKUP_LIMIT = 10;

const notice = (text: string, isError = true): Dispatched => ({ cleaned: cleanedNotice(text), isError, row_count: null });

/** `find_actions`: the catalog entries the owner's words point at (at most 8), with their arguments. */
export function runFindActions(ctx: DispatchCtx, spec: ToolSpec, input: Record<string, unknown>): Dispatched {
  const actions = actionCatalogFor(String(input.query ?? ''), ctx.audience ?? 'owner');
  const cleaned = clean(sourceForTool(spec), { actions }, { tz: ctx.tz, lang: ctx.lang, handles: ctx.handles });
  return { cleaned, isError: false, row_count: actions.length };
}

/** A safe ilike pattern: the words only, no wildcards of the owner's. */
function likeOf(query: string): string | null {
  const q = query.replace(/[%_\\,()*]/g, ' ').trim();
  return q ? `%${q.replace(/\s+/g, '%')}%` : null;
}

/** `lookup`: up to 10 records of one kind whose name matches, active ones first. */
export async function runLookup(ctx: DispatchCtx, spec: ToolSpec, input: Record<string, unknown>): Promise<Dispatched> {
  const kind = String(input.kind ?? '') as LookupKind;
  if (!(LOOKUP_KINDS as readonly string[]).includes(kind)) return notice(`kind must be one of ${LOOKUP_KINDS.join(', ')}`);
  const query = typeof input.query === 'string' ? input.query : '';
  let rows: unknown[] = [];
  if (kind === 'customer') {
    if (!query.trim()) return notice('a customer lookup needs a name or a phone number');
    const { data, error } = await ctx.asOwner.schema('app').rpc('customer_search', { p_query: query.trim(), p_limit: LOOKUP_LIMIT });
    if (error) return notice(safePgMessage(error, 'assistant-chat'));
    rows = ((data ?? []) as Record<string, unknown>[]).map((r) => ({ id: r.id, full_name: r.full_name, phone: r.phone }));
  } else {
    const l = LOOKUPS[kind];
    let q = ctx.asOwner.from(l.table).select(l.columns.join(','));
    for (const [k, v] of Object.entries(l.where ?? {})) q = q.eq(k, v);
    const like = likeOf(query);
    if (like) q = q.or(l.search.map((c) => `${c}.ilike.${like}`).join(','));
    if (l.columns.includes('is_active')) q = q.order('is_active', { ascending: false });
    const { data, error } = await q.order(l.search[0]!, { ascending: true }).limit(LOOKUP_LIMIT);
    if (error) return notice(safePgMessage(error, 'assistant-chat'));
    rows = data ?? [];
  }
  const payload = { kind, rows, note: rows.length ? undefined : `No ${kind.replace('_', ' ')} matches "${query}".` };
  const cleaned = clean(sourceForTool(spec), payload, { tz: ctx.tz, lang: ctx.lang, handles: ctx.handles });
  return { cleaned, isError: false, row_count: rows.length };
}

/** Set `value` at `path` inside a deep copy's container. */
function setAt(root: Record<string, unknown>, path: (string | number)[], value: unknown): void {
  let cur: unknown = root;
  for (let i = 0; i < path.length - 1; i++) cur = (cur as Record<string | number, unknown>)[path[i]!];
  (cur as Record<string | number, unknown>)[path[path.length - 1]!] = value;
}

/**
 * The names the card shows for the ids it names, read as the owner, and the
 * ids that name nothing (a record of another branch, a deleted one, a handle
 * of the wrong kind).
 */
async function readNames(client: SupabaseClient, wanted: Map<LookupKind, Set<string>>): Promise<{ names: Record<string, string>; missing: string[] }> {
  const names: Record<string, string> = {};
  const missing: string[] = [];
  for (const [kind, set] of wanted) {
    const ids = [...set];
    const table = kind === 'customer' ? 'profiles' : LOOKUPS[kind].table;
    const label = kind === 'customer' ? ['full_name'] : LOOKUPS[kind].search;
    const { data, error } = await client.from(table).select(['id', ...label].join(',')).in('id', ids);
    if (error) {
      // A table the owner cannot read by id (profiles under some policies): the card shows the kind, the RPC still checks the id.
      for (const id of ids) names[id] = kind.replace('_', ' ');
      continue;
    }
    const found = new Map(((data ?? []) as unknown as Record<string, unknown>[]).map((r) => [String(r.id), label.map((c) => r[c]).filter((v) => typeof v === 'string' && v).join(' / ')]));
    for (const id of ids) {
      if (found.has(id)) names[id] = found.get(id) || kind.replace('_', ' ');
      else if (kind !== 'customer') missing.push(`${kind.replace('_', ' ')} ${id}`);
      else names[id] = 'customer';
    }
  }
  return { names, missing };
}

/**
 * What managerRefusal needs to know, read as the manager. A row that cannot be
 * read leaves its fact out: the refusal then errs on the side of the page's
 * own rule (a café item, a product on sale), and the database decides anyway.
 */
async function readManagerFacts(client: SupabaseClient, spec: ActionSpec, args: Record<string, unknown>): Promise<ManagerFacts> {
  const facts: ManagerFacts = {};
  for (const { fact, arg } of managerFactReads(spec)) {
    const id = String(args[arg]);
    if (fact === 'category') {
      const { data } = await client.from('menu_categories').select('kind').eq('id', id).maybeSingle();
      facts.category_kind = (data as { kind?: string } | null)?.kind;
    } else if (fact === 'promotion') {
      const { data } = await client.from('promotions').select('enabled').eq('id', id).maybeSingle();
      facts.promotion_enabled = (data as { enabled?: boolean } | null)?.enabled;
    } else {
      let itemId: string | undefined = id;
      if (fact === 'variant_item') {
        const { data } = await client.from('menu_item_variants').select('item_id, price_iqd').eq('id', id).maybeSingle();
        const v = data as { item_id?: string; price_iqd?: number } | null;
        itemId = v?.item_id;
        facts.price_iqd = v?.price_iqd;
      }
      const { data } = await client.from('menu_items').select('is_active, launched_at').eq('id', itemId ?? '').maybeSingle();
      const item = data as { is_active?: boolean; launched_at?: string | null } | null;
      facts.item_sold = !item || item.is_active === true || item.launched_at != null;
    }
  }
  return facts;
}

/** `propose_action`: a checked, resolved, named proposal for the owner's card; nothing runs. */
export async function runProposeAction(ctx: DispatchCtx, input: Record<string, unknown>): Promise<Dispatched> {
  const name = String(input.action ?? '');
  const action = actionByName(name);
  if (!action) return notice(`No action named ${name}; call find_actions to see what can be done`);
  const raw = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? (input.args as Record<string, unknown>) : null;
  if (!raw) return notice('args must be an object of the action\'s arguments');
  const who = ctx.audience ?? 'owner';
  if (who === 'manager' && action.owner_only) return notice(managerRefusal(action, raw, {})!);
  const problems = checkActionArgs(action, raw);
  if (problems.length) return notice(`${problems.join('; ')}. Fix the arguments, or ask the ${who} for what is missing.`);

  // Handles → uuids, everywhere an id can sit (lines included).
  const args = withDefaults(action, structuredClone(raw));
  const wanted = new Map<LookupKind, Set<string>>();
  const handleOf: Record<string, string> = {};
  for (const p of idPaths(action, args)) {
    if (isUnknownHandle(ctx.handles, p.value)) return notice(`Unknown handle ${p.value}; use a handle from lookup or an earlier result in this chat`);
    const uuid = resolveHandle(ctx.handles, p.value);
    handleOf[uuid] = p.value;
    setAt(args, p.path, uuid);
    if (p.arg.lookup) {
      if (!wanted.has(p.arg.lookup)) wanted.set(p.arg.lookup, new Set());
      wanted.get(p.arg.lookup)!.add(uuid);
    }
  }

  const { names, missing } = await readNames(ctx.asOwner, wanted);
  if (missing.length) return notice(`Not found (or not at this branch): ${missing.map((m) => m.replace(/[0-9a-f-]{36}/, (u) => handleOf[u] ?? u)).join(', ')}. Look it up again.`);
  // Ids with no lookup (a payment, a booking, an order line) show their handle; the model's sentence says what they are.
  for (const p of idPaths(action, args)) if (!p.arg.lookup) names[p.value] = handleOf[p.value] ?? p.value;

  if (who === 'manager') {
    const refused = managerRefusal(action, args, await readManagerFacts(ctx.asOwner, action, args), ctx.userId ?? null);
    if (refused) return notice(refused);
  }

  // The current values an edit keeps (change_price keeps the size's names).
  const rows: Record<string, unknown> = {};
  for (const r of rowReads(action)) {
    const id = args[r.arg] as string;
    const { data, error } = await ctx.asOwner.from(r.table).select(['id', ...r.columns].join(',')).eq('id', id).maybeSingle();
    if (error || !data) return notice(`Could not read the ${r.arg.replace('_id', '')} to change; look it up again`);
    for (const c of r.columns) rows[`${r.arg}.${c}`] = (data as unknown as Record<string, unknown>)[c];
  }

  const lines = previewLines(action, args, names);
  // change_price: say what the price was.
  if (action.name === 'change_price' && typeof rows['variant_id.name_en'] === 'string') {
    const { data } = await ctx.asOwner.from('menu_item_variants').select('price_iqd').eq('id', args.variant_id as string).maybeSingle();
    const was = (data as { price_iqd?: number } | null)?.price_iqd;
    if (typeof was === 'number') lines.splice(1, 0, { label: 'Price now (IQD)', value: `${Math.round(was).toLocaleString('en-US')} IQD` });
  }
  if (who === 'manager') lines.push(...managerLines(action));
  const now = new Date();
  const proposal: ActionProposal = {
    id: crypto.randomUUID(),
    action: action.name,
    title_en: action.title_en,
    title_ar: action.title_ar,
    risk: action.risk,
    pin: action.pin === true,
    lines,
    args,
    rows,
    status: 'proposed',
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + ACTION_TTL_MS).toISOString(),
  };
  const card = { proposed: action.title_en, lines: lines.map((l) => `${l.label}: ${l.value}`), status: `waiting for the ${who} to confirm on the card; nothing has run yet` };
  return {
    cleaned: clean({ kind: 'tool', name: 'propose_action', rows_path: null, id_keys: [], columns: '*', tool_kind: 'meta', route: null }, card, { tz: ctx.tz, lang: ctx.lang, handles: ctx.handles }),
    isError: false,
    row_count: 1,
    action: proposal,
  };
}
