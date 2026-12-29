/**
 * The owner assistant's ACTIONS — the one list of what the assistant may
 * change in the system (Majed 2026-12-17: "whatever the owner wants, whatever
 * the manager can do ... it can be done there"; every write confirmed first;
 * refunds and voids in, behind the confirm).
 *
 * Who (Majed 2026-12-29): the owner and a manager. A manager is offered what a
 * manager may do on the pages and nothing else: `owner_only` actions are not
 * in their list, and `managerRefusal` says in one sentence, before a card is
 * drawn, why a call would be refused (a live price, a launch, a promotion
 * switched on, more than a day's points). The database refuses the same calls
 * on its own; this only keeps a card that cannot run from being shown.
 *
 * How a write happens, and why it is cheap:
 *
 *   1. The model calls `find_actions` (this catalog, filtered in code) and
 *      `lookup` (names → handles, in code, as the owner), then
 *      `propose_action {action, args}`: one small JSON. It never writes.
 *   2. Code checks the JSON against the spec below (`checkActionArgs`),
 *      resolves handles, reads the names the preview shows and stores a
 *      proposal on the assistant message (`ActionProposal`). The chat turn
 *      ends there; the owner sees a card with exactly what will change.
 *   3. Only the owner's Confirm (the `assistant-action` edge function) runs
 *      the steps, as the owner, through the SAME `app.*` RPCs the operator
 *      calls, so every role check, lock, audit row and refusal is the page's
 *      own. Nothing here re-implements business logic.
 *
 * Every step names an RPC and maps its parameters from the action's args
 * (`{arg}`), a constant (`{value}`), an earlier step's result (`{ref}`), the
 * current value of a row (`{row}`, so an edit never blanks a field the owner
 * did not mention), or the proposal's idempotency key (`{key}`).
 * tests/assistant-actions.test.ts holds every step to the generated database
 * types: each parameter exists, every required one is given.
 *
 * Left out on purpose (owner call 2026-12-17): staff PINs and access rights,
 * retiring devices or stations, deleting customers.
 *
 * Pure: no imports, no Deno, no npm. packages/db/supabase/functions/_shared/
 * assistant/actions.ts is a byte-identical copy (Deno cannot import a
 * workspace package), pinned by the same test.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What `lookup` can find by name. Each kind reads one table as the owner. */
export const LOOKUP_KINDS = [
  'menu_category',
  'menu_item',
  'variant',
  'ingredient',
  'supplier',
  'staff',
  'court',
  'promotion',
  'customer',
  'customer_tag',
  'tax_group',
  'cafe_table',
] as const;
export type LookupKind = (typeof LOOKUP_KINDS)[number];

export interface LookupSpec {
  /** The public table read through PostgREST as the owner (RLS applies). */
  table: string;
  /** Columns selected; `id` first. Never a secret column. */
  columns: readonly string[];
  /** Columns searched with ilike, and shown as the row's name. */
  search: readonly string[];
  /** Equality filters always applied. */
  where?: Readonly<Record<string, string | boolean>>;
}

export const LOOKUPS: Readonly<Record<LookupKind, LookupSpec>> = {
  menu_category: { table: 'menu_categories', columns: ['id', 'name_en', 'name_ar', 'kind', 'is_active'], search: ['name_en', 'name_ar'] },
  menu_item: { table: 'menu_items', columns: ['id', 'name_en', 'name_ar', 'category_id', 'is_active', 'sold_out'], search: ['name_en', 'name_ar'] },
  variant: { table: 'menu_item_variants', columns: ['id', 'name_en', 'name_ar', 'item_id', 'price_iqd', 'is_default'], search: ['name_en', 'name_ar'] },
  ingredient: { table: 'ingredients', columns: ['id', 'name_en', 'name_ar', 'unit', 'kind', 'is_active'], search: ['name_en', 'name_ar'] },
  supplier: { table: 'suppliers', columns: ['id', 'name', 'phone', 'is_active'], search: ['name'] },
  staff: { table: 'staff', columns: ['id', 'display_name', 'role', 'is_active'], search: ['display_name'] },
  court: { table: 'courts', columns: ['id', 'name_en', 'name_ar', 'is_active'], search: ['name_en', 'name_ar'] },
  promotion: { table: 'promotions', columns: ['id', 'name_en', 'name_ar', 'type', 'value', 'enabled'], search: ['name_en', 'name_ar'] },
  // Customers are found through app.customer_search (the desk's own search), not a table read: see the edge runner.
  customer: { table: 'profiles', columns: ['id', 'full_name'], search: ['full_name'] },
  customer_tag: { table: 'customer_tags', columns: ['id', 'name', 'cafe_bp', 'court_bp'], search: ['name'] },
  tax_group: { table: 'tax_groups', columns: ['id', 'name_en', 'name_ar', 'rate_bp', 'is_active'], search: ['name_en', 'name_ar'] },
  cafe_table: { table: 'cafe_tables', columns: ['id', 'table_number', 'zone', 'is_active'], search: ['table_number', 'zone'] },
};

export type ActionArgType =
  | 'string' // one line
  | 'text' // a note or a reason
  | 'integer'
  | 'money' // whole IQD, > 0
  | 'number' // a quantity, decimals allowed, > 0
  | 'boolean'
  | 'id' // a uuid or a handle from lookup / an earlier tool result
  | 'enum'
  | 'date' // YYYY-MM-DD
  | 'time' // HH:MM (24 h)
  | 'timestamp' // ISO 8601 with offset
  | 'weekdays' // [0..6], 0 = Sunday
  | 'lines'; // a list of objects, each checked against `fields`

export interface ActionArg {
  type: ActionArgType;
  /** For the model. */
  description: string;
  /** For the owner's card: a few words. */
  label: string;
  required?: boolean;
  values?: readonly string[];
  min?: number;
  max?: number;
  /** For `id`: what the handle names (the card shows the name, the lookup finds it). */
  lookup?: LookupKind;
  /** For `lines`: one object's fields. */
  fields?: Readonly<Record<string, ActionArg>>;
  maxItems?: number;
}

/** Where one RPC parameter comes from. */
export type ParamSource =
  | { arg: string }
  | { value: string | number | boolean | null | readonly unknown[] }
  /** An earlier step's result: the whole result (a uuid) or one key of it. */
  | { ref: number; path?: string }
  /** The current value of a column of the row an `id` arg names (read as the owner, before anything runs). */
  | { row: { arg: string; column: string } }
  /** The proposal's idempotency key, suffixed with the step number. */
  | { key: true }
  /** A note: the person's words, or "Via the assistant" when none. */
  | { note: string; max: number };

export interface ActionStep {
  rpc: string;
  params: Readonly<Record<string, ParamSource>>;
  /** Run only when this arg was given. */
  when?: string;
}

export type ActionGroup = 'money' | 'menu' | 'stock' | 'courts' | 'customers' | 'staff' | 'marketing' | 'settings';
export type ActionRisk =
  /** Changes a setting or a record that is easy to change back. */
  | 'normal'
  /** Moves or records money. */
  | 'money'
  /** Hard to undo (a refund, a void, a cancellation). */
  | 'final';

export interface ActionSpec {
  name: string;
  group: ActionGroup;
  /** The card's title. */
  title_en: string;
  title_ar: string;
  /** For the model: what it does, when to pick it, what to ask first. */
  description: string;
  risk: ActionRisk;
  /** The card asks for a PIN (the RPC wants a manager PIN). */
  pin?: boolean;
  /** The database lets only the owner run it: never offered to a manager. */
  owner_only?: true;
  /** For the model, when it works for a manager: what the manager cannot do with it. */
  manager_limit?: string;
  args: Readonly<Record<string, ActionArg>>;
  steps: readonly ActionStep[];
}

// ---------------------------------------------------------------------------
// Shared arg pieces
// ---------------------------------------------------------------------------

const NOTE: ActionArg = { type: 'text', label: 'Note', description: 'Optional note in the owner\'s words; saved with the record.' };
const AMOUNT: ActionArg = { type: 'money', label: 'Amount (IQD)', description: 'Whole Iraqi dinars, as the owner said it. Never guess: ask when unsure.', required: true, min: 1, max: 1_000_000_000 };
const PAID_FROM: ActionArg = {
  type: 'enum',
  label: 'Paid from',
  description: "Where the money left from: 'safe' (the main cash; its balance drops) or 'bank' (listed with the costs, the safe unchanged). Ask if the owner did not say.",
  required: true,
  values: ['safe', 'bank'],
};
const MONTH: ActionArg = { type: 'date', label: 'Pay month', description: 'The first day of the pay month, YYYY-MM-01. Omit for the current month.' };
const NAME_EN: ActionArg = { type: 'string', label: 'Name (English)', description: 'English name.', required: true };
const NAME_AR: ActionArg = { type: 'string', label: 'Name (Arabic)', description: 'Arabic name. Write a natural Arabic name when the owner gave only English, and show it on the card.', required: true };

const id = (lookup: LookupKind, label: string, description: string, required = true): ActionArg => ({ type: 'id', lookup, label, description, required });

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

export const ASSISTANT_ACTIONS: readonly ActionSpec[] = [
  // ── Money ────────────────────────────────────────────────────────────────
  {
    name: 'log_cost',
    group: 'money',
    title_en: 'Log a payment out',
    title_ar: 'تسجيل مصروف',
    description:
      'Money that LEFT the business for a cost: a supplier, shopping, rent, bills, repairs, marketing, other. Recorded in the main cash (the safe) or as a bank payment. Not for wages, advances or coach pay (their own actions). If the owner says "log a payment" without saying whether money came in or went out, or what it was for, ASK first: in or out, the category, safe or bank.',
    risk: 'money',
    args: {
      amount_iqd: AMOUNT,
      category: { type: 'enum', label: 'Category', description: 'What the cost was for.', required: true, values: ['supplier', 'shopping', 'rent', 'bills', 'repairs', 'marketing', 'other'] },
      payee: { type: 'string', label: 'Paid to', description: 'Who was paid (a supplier, a shop, a person). Optional, at most 80 characters.' },
      paid_from: PAID_FROM,
      note: NOTE,
    },
    steps: [
      {
        rpc: 'main_cash_pay',
        params: {
          p_amount_iqd: { arg: 'amount_iqd' },
          p_category: { arg: 'category' },
          p_payee: { arg: 'payee' },
          p_paid_from: { arg: 'paid_from' },
          p_note: { note: 'note', max: 300 },
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'move_cash',
    group: 'money',
    title_en: 'Cash in or out of the safe',
    title_ar: 'إدخال أو إخراج نقد من الخزنة',
    description:
      "Cash that moves in or out of the main cash and is NOT a cost: 'owner_in' (the owner adds cash, the safe goes up), 'owner_out' (the owner takes cash), 'bank_in' (cash brought from the bank), 'bank_out' (cash taken to the bank), 'hand_in' (a drawer's cash handed into the safe; needs box), 'to_drawer' (a float from the safe to a drawer; needs box). Money coming IN to the business from outside a sale is usually owner_in or bank_in: ask which when unclear.",
    risk: 'money',
    args: {
      kind: { type: 'enum', label: 'Movement', description: 'Which movement (see the action description).', required: true, values: ['owner_in', 'owner_out', 'bank_in', 'bank_out', 'hand_in', 'to_drawer'] },
      amount_iqd: AMOUNT,
      box: { type: 'enum', label: 'Drawer', description: "Only for hand_in and to_drawer: the drawer 'cafe', 'desk' or 'shop'.", values: ['cafe', 'desk', 'shop'] },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'main_cash_move',
        params: {
          p_kind: { arg: 'kind' },
          p_amount_iqd: { arg: 'amount_iqd' },
          p_box: { arg: 'box' },
          p_note: { note: 'note', max: 300 },
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'count_safe',
    group: 'money',
    title_en: 'Record a count of the safe',
    title_ar: 'تسجيل جرد الخزنة',
    description: 'The owner counted the cash in the safe. expected_iqd is the balance the system showed (read it first with safe_summary); counted_iqd is what was physically counted. The difference is recorded.',
    risk: 'money',
    args: {
      counted_iqd: { type: 'integer', label: 'Counted (IQD)', description: 'What was counted, whole IQD.', required: true, min: 0, max: 10_000_000_000 },
      expected_iqd: { type: 'integer', label: 'System balance (IQD)', description: 'The safe balance the system shows now (from safe_summary).', required: true, min: -10_000_000_000, max: 10_000_000_000 },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'main_cash_count',
        params: { p_counted_iqd: { arg: 'counted_iqd' }, p_expected_iqd: { arg: 'expected_iqd' }, p_note: { note: 'note', max: 300 }, p_idempotency_key: { key: true } },
      },
    ],
  },
  {
    name: 'give_wage_advance',
    group: 'money',
    title_en: 'Give a wage advance',
    title_ar: 'إعطاء سلفة على الراتب',
    owner_only: true,
    description: "Hand a staff member part of a month's wage early. At most what is still owed for the month (the system refuses more and says the most).",
    risk: 'money',
    args: {
      staff_id: id('staff', 'Staff member', 'Who receives the advance.'),
      amount_iqd: { ...AMOUNT, max: 100_000_000 },
      paid_from: PAID_FROM,
      month: MONTH,
      note: NOTE,
    },
    steps: [
      {
        rpc: 'give_wage_advance',
        params: {
          p_staff_id: { arg: 'staff_id' },
          p_amount_iqd: { arg: 'amount_iqd' },
          p_paid_from: { arg: 'paid_from' },
          p_month: { arg: 'month' },
          p_note: { note: 'note', max: 300 },
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'refund_payment',
    group: 'money',
    title_en: 'Refund a payment',
    title_ar: 'استرداد دفعة',
    description:
      'Refund part or all of one payment (find it with payments_list; use its handle). Needs an open business day. The owner types their PIN on the card. Always say the amount and the reason back.',
    risk: 'final',
    pin: true,
    args: {
      payment_id: { type: 'id', label: 'Payment', description: 'The payment handle from payments_list.', required: true },
      amount_iqd: AMOUNT,
      reason: { type: 'string', label: 'Reason', description: 'Why, in a few words (e.g. "wrong order", "customer complaint").', required: true },
    },
    steps: [
      {
        rpc: 'refund',
        params: {
          p_payment_id: { arg: 'payment_id' },
          p_amount_iqd: { arg: 'amount_iqd' },
          p_reason_code: { arg: 'reason' },
          p_pin: { value: '' }, // replaced by the PIN typed on the card
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'void_order_item',
    group: 'money',
    title_en: 'Void a sent order line',
    title_ar: 'إلغاء صنف مُرسل',
    description: 'Void one line of an order that was already sent (find it on the tab first; use its handle). The owner types their PIN on the card.',
    risk: 'final',
    pin: true,
    args: {
      order_item_id: { type: 'id', label: 'Order line', description: 'The order line handle.', required: true },
      reason: { type: 'string', label: 'Reason', description: 'Why, in a few words.', required: true },
    },
    steps: [{ rpc: 'void_after_send', params: { p_order_item_id: { arg: 'order_item_id' }, p_reason_code: { arg: 'reason' }, p_pin: { value: '' } } }],
  },

  // ── Menu ─────────────────────────────────────────────────────────────────
  {
    name: 'add_menu_item',
    group: 'menu',
    title_en: 'Add a product to the menu',
    title_ar: 'إضافة منتج إلى القائمة',
    manager_limit: 'A manager adds shop products only, and only as a draft (live false). A new café item goes through a release on Protocols.',
    description:
      'Create a café product in one go: the item in a category, its first size with a price, optionally its recipe (ingredients and quantities per unit sold, from lookup ingredient) and its cost, and switch it on (live) or keep it as a draft. Ask for the price and the category when not given; never invent a price. Ingredient quantities are in the ingredient\'s own unit (g, ml or pc).',
    risk: 'normal',
    args: {
      category_id: id('menu_category', 'Category', 'The menu category (lookup menu_category).'),
      name_en: NAME_EN,
      name_ar: NAME_AR,
      price_iqd: { type: 'money', label: 'Price (IQD)', description: 'Selling price of the first size, whole IQD.', required: true, min: 1, max: 100_000_000 },
      size_name_en: { type: 'string', label: 'Size (English)', description: 'Name of the first size. Default "Regular".' },
      size_name_ar: { type: 'string', label: 'Size (Arabic)', description: 'Arabic name of the first size. Default "عادي".' },
      description_en: { type: 'text', label: 'Description (English)', description: 'Optional menu description.' },
      description_ar: { type: 'text', label: 'Description (Arabic)', description: 'Optional Arabic menu description.' },
      live: { type: 'boolean', label: 'Live now', description: 'true = on the menu now; false = saved as a draft. Ask when the owner did not say.', required: true },
      recipe: {
        type: 'lines',
        label: 'Recipe',
        description: 'Optional: what one unit uses.',
        maxItems: 40,
        fields: {
          ingredient_id: id('ingredient', 'Ingredient', 'The ingredient (lookup ingredient).'),
          qty: { type: 'number', label: 'Quantity', description: "Per unit sold, in the ingredient's unit.", required: true, min: 0.001, max: 100000 },
        },
      },
      cost_iqd: { type: 'money', label: 'Cost (IQD)', description: 'Optional cost per unit, whole IQD.', min: 1, max: 100_000_000 },
    },
    steps: [
      {
        rpc: 'upsert_menu_item',
        params: {
          p_category_id: { arg: 'category_id' },
          p_name_en: { arg: 'name_en' },
          p_name_ar: { arg: 'name_ar' },
          p_description_en: { arg: 'description_en' },
          p_description_ar: { arg: 'description_ar' },
          p_is_active: { arg: 'live' },
        },
      },
      {
        rpc: 'upsert_variant',
        params: {
          p_item_id: { ref: 0 },
          p_name_en: { arg: 'size_name_en' },
          p_name_ar: { arg: 'size_name_ar' },
          p_price_iqd: { arg: 'price_iqd' },
          p_is_default: { value: true },
        },
      },
      { rpc: 'set_recipe', when: 'recipe', params: { p_target: { value: 'variant' }, p_target_id: { ref: 1 }, p_lines: { arg: 'recipe' } } },
      { rpc: 'set_item_cost', when: 'cost_iqd', params: { p_item_id: { ref: 0 }, p_cost_iqd: { arg: 'cost_iqd' } } },
    ],
  },
  {
    name: 'add_menu_size',
    group: 'menu',
    title_en: 'Add a size to a product',
    title_ar: 'إضافة حجم لمنتج',
    manager_limit: 'A manager adds a size only to a product that was never on sale. On a live product it goes through a price change on Protocols.',
    description: 'Add another size (e.g. Large) with its own price to an existing menu item.',
    risk: 'normal',
    args: {
      item_id: id('menu_item', 'Product', 'The menu item (lookup menu_item).'),
      name_en: NAME_EN,
      name_ar: NAME_AR,
      price_iqd: { type: 'money', label: 'Price (IQD)', description: 'Price of this size, whole IQD.', required: true, min: 1, max: 100_000_000 },
    },
    steps: [{ rpc: 'upsert_variant', params: { p_item_id: { arg: 'item_id' }, p_name_en: { arg: 'name_en' }, p_name_ar: { arg: 'name_ar' }, p_price_iqd: { arg: 'price_iqd' }, p_is_default: { value: false } } }],
  },
  {
    name: 'change_price',
    group: 'menu',
    title_en: 'Change a price',
    title_ar: 'تغيير السعر',
    manager_limit: 'A manager changes a price directly only on a product that was never on sale. A live price goes through a price change on Protocols, which the owner approves.',
    description: "Change the price of one size of a product (lookup variant; a product's sizes carry the prices). The size keeps its names.",
    risk: 'normal',
    args: {
      variant_id: id('variant', 'Size', 'The size whose price changes (lookup variant).'),
      price_iqd: { type: 'money', label: 'New price (IQD)', description: 'The new price, whole IQD.', required: true, min: 1, max: 100_000_000 },
    },
    steps: [
      {
        rpc: 'upsert_variant',
        params: {
          p_id: { arg: 'variant_id' },
          p_item_id: { row: { arg: 'variant_id', column: 'item_id' } },
          p_name_en: { row: { arg: 'variant_id', column: 'name_en' } },
          p_name_ar: { row: { arg: 'variant_id', column: 'name_ar' } },
          p_is_default: { row: { arg: 'variant_id', column: 'is_default' } },
          p_price_iqd: { arg: 'price_iqd' },
        },
      },
    ],
  },
  {
    name: 'add_menu_category',
    group: 'menu',
    title_en: 'Add a menu category',
    title_ar: 'إضافة فئة للقائمة',
    description: 'Create a café menu category. tax_group_id: lookup tax_group (there is usually one).',
    risk: 'normal',
    args: { name_en: NAME_EN, name_ar: NAME_AR, tax_group_id: id('tax_group', 'Tax group', 'The tax group (lookup tax_group).'), live: { type: 'boolean', label: 'Live now', description: 'Shown on the menu now.', required: true } },
    steps: [{ rpc: 'upsert_menu_category', params: { p_name_en: { arg: 'name_en' }, p_name_ar: { arg: 'name_ar' }, p_tax_group_id: { arg: 'tax_group_id' }, p_is_active: { arg: 'live' } } }],
  },
  {
    name: 'set_sold_out',
    group: 'menu',
    title_en: 'Mark sold out / back in',
    title_ar: 'نفاد / إعادة توفر',
    description: 'Mark a menu item sold out (sold_out true) or back on sale (false).',
    risk: 'normal',
    args: { item_id: id('menu_item', 'Product', 'The menu item.'), sold_out: { type: 'boolean', label: 'Sold out', description: 'true = sold out, false = on sale again.', required: true } },
    steps: [{ rpc: 'set_item_sold_out', params: { p_item_id: { arg: 'item_id' }, p_sold_out: { arg: 'sold_out' } } }],
  },
  {
    name: 'set_item_available',
    group: 'menu',
    title_en: 'Show or hide a product',
    title_ar: 'إظهار أو إخفاء منتج',
    description: 'Make a menu item available (shown) or unavailable (hidden) for today.',
    risk: 'normal',
    args: { item_id: id('menu_item', 'Product', 'The menu item.'), available: { type: 'boolean', label: 'Available', description: 'true = available, false = unavailable.', required: true } },
    steps: [{ rpc: 'set_item_availability', params: { p_item_id: { arg: 'item_id' }, p_available: { arg: 'available' } } }],
  },
  {
    name: 'set_item_cost',
    group: 'menu',
    title_en: 'Set a product cost',
    title_ar: 'تحديد تكلفة منتج',
    description: 'Set the cost per unit of a menu item (used for margins).',
    risk: 'normal',
    args: { item_id: id('menu_item', 'Product', 'The menu item.'), cost_iqd: { type: 'money', label: 'Cost (IQD)', description: 'Cost per unit, whole IQD.', required: true, min: 1, max: 100_000_000 } },
    steps: [{ rpc: 'set_item_cost', params: { p_item_id: { arg: 'item_id' }, p_cost_iqd: { arg: 'cost_iqd' } } }],
  },
  {
    name: 'set_recipe',
    group: 'menu',
    title_en: 'Set a recipe',
    title_ar: 'تحديد الوصفة',
    description: "Replace the recipe of one size of a product: the ingredients and quantities one unit uses (the stock is taken from these on every sale). Quantities in each ingredient's unit.",
    risk: 'normal',
    args: {
      variant_id: id('variant', 'Size', 'The size (lookup variant).'),
      lines: {
        type: 'lines',
        label: 'Recipe',
        description: 'The whole recipe; it replaces the old one.',
        required: true,
        maxItems: 40,
        fields: {
          ingredient_id: id('ingredient', 'Ingredient', 'The ingredient (lookup ingredient).'),
          qty: { type: 'number', label: 'Quantity', description: "Per unit sold, in the ingredient's unit.", required: true, min: 0.001, max: 100000 },
        },
      },
    },
    steps: [{ rpc: 'set_recipe', params: { p_target: { value: 'variant' }, p_target_id: { arg: 'variant_id' }, p_lines: { arg: 'lines' } } }],
  },

  // ── Stock ────────────────────────────────────────────────────────────────
  {
    name: 'receive_delivery',
    group: 'stock',
    title_en: 'Receive a delivery',
    title_ar: 'استلام توريد',
    description:
      "Goods in: stock that arrived, line by line with the quantity received (in the ingredient's unit) and the cost per unit. Optionally the supplier (lookup supplier) and the store ('cafe' by default, 'bakery' or 'shop'). Does NOT record the payment: log that with log_cost if the owner paid.",
    risk: 'normal',
    args: {
      supplier_id: id('supplier', 'Supplier', 'Optional supplier (lookup supplier).', false),
      location: { type: 'enum', label: 'Store', description: "The store: 'cafe' (default), 'bakery' or 'shop'.", values: ['cafe', 'bakery', 'shop'] },
      lines: {
        type: 'lines',
        label: 'Items',
        description: 'What arrived.',
        required: true,
        maxItems: 60,
        fields: {
          ingredient_id: id('ingredient', 'Item', 'The ingredient (lookup ingredient).'),
          qty_received: { type: 'number', label: 'Quantity', description: "In the ingredient's unit.", required: true, min: 0.001, max: 10_000_000 },
          unit_cost_iqd: { type: 'integer', label: 'Cost per unit (IQD)', description: 'Cost per unit, whole IQD (0 if free).', required: true, min: 0, max: 100_000_000 },
          expiry_date: { type: 'date', label: 'Expires', description: 'Optional expiry date.' },
        },
      },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'receive_delivery',
        params: { p_lines: { arg: 'lines' }, p_supplier_id: { arg: 'supplier_id' }, p_location: { arg: 'location' }, p_notes: { note: 'note', max: 500 }, p_idempotency_key: { key: true } },
      },
    ],
  },
  {
    name: 'record_waste',
    group: 'stock',
    title_en: 'Write off stock',
    title_ar: 'شطب مخزون',
    description: "Record stock that was spilled or spoiled (waste_spill or waste_spoilage), in the ingredient's unit, with a reason.",
    risk: 'normal',
    args: {
      ingredient_id: id('ingredient', 'Item', 'The ingredient (lookup ingredient).'),
      qty: { type: 'number', label: 'Quantity', description: "In the ingredient's unit.", required: true, min: 0.001, max: 10_000_000 },
      kind: { type: 'enum', label: 'Kind', description: 'Spilled or spoiled.', required: true, values: ['waste_spill', 'waste_spoilage'] },
      reason: { type: 'string', label: 'Reason', description: 'Why, in a few words.', required: true },
      location: { type: 'enum', label: 'Store', description: "Optional store: 'cafe', 'bakery' or 'shop'.", values: ['cafe', 'bakery', 'shop'] },
    },
    steps: [
      {
        rpc: 'record_waste',
        params: { p_ingredient_id: { arg: 'ingredient_id' }, p_qty: { arg: 'qty' }, p_movement_type: { arg: 'kind' }, p_reason_code: { arg: 'reason' }, p_location: { arg: 'location' }, p_idempotency_key: { key: true } },
      },
    ],
  },
  {
    name: 'transfer_stock',
    group: 'stock',
    title_en: 'Move stock between stores',
    title_ar: 'نقل مخزون بين المخازن',
    description: "Move stock from one store to another ('cafe', 'bakery', 'shop'), line by line in the ingredient's unit.",
    risk: 'normal',
    args: {
      from: { type: 'enum', label: 'From', description: 'Source store.', required: true, values: ['cafe', 'bakery', 'shop'] },
      to: { type: 'enum', label: 'To', description: 'Destination store.', required: true, values: ['cafe', 'bakery', 'shop'] },
      lines: {
        type: 'lines',
        label: 'Items',
        description: 'What moves.',
        required: true,
        maxItems: 50,
        fields: {
          ingredient_id: id('ingredient', 'Item', 'The ingredient.'),
          qty: { type: 'number', label: 'Quantity', description: "In the ingredient's unit.", required: true, min: 0.001, max: 10_000_000 },
        },
      },
    },
    steps: [{ rpc: 'transfer_stock', params: { p_from: { arg: 'from' }, p_to: { arg: 'to' }, p_lines: { arg: 'lines' }, p_idempotency_key: { key: true } } }],
  },
  {
    name: 'add_ingredient',
    group: 'stock',
    title_en: 'Add a stock item',
    title_ar: 'إضافة صنف مخزون',
    description: "Create a stock item (an ingredient): its names, unit ('g', 'ml' or 'pc'), optionally the pack size and pack cost, the low-stock alert level and the supplier's name.",
    risk: 'normal',
    args: {
      name_en: NAME_EN,
      name_ar: NAME_AR,
      unit: { type: 'enum', label: 'Unit', description: 'Grams, millilitres or pieces.', required: true, values: ['g', 'ml', 'pc'] },
      pack_size: { type: 'number', label: 'Pack size', description: 'Units in one pack (e.g. 1000 for a 1 kg bag in g).', min: 0.001, max: 10_000_000 },
      pack_cost_iqd: { type: 'integer', label: 'Pack cost (IQD)', description: 'Cost of one pack, whole IQD.', min: 0, max: 100_000_000 },
      low_stock_threshold: { type: 'number', label: 'Low-stock alert at', description: "Alert when stock falls below this, in the unit.", min: 0, max: 10_000_000 },
      supplier_name: { type: 'string', label: 'Supplier', description: "Optional supplier's name." },
    },
    steps: [
      {
        rpc: 'upsert_ingredient',
        params: {
          p_name_en: { arg: 'name_en' },
          p_name_ar: { arg: 'name_ar' },
          p_unit: { arg: 'unit' },
          p_pack_size: { arg: 'pack_size' },
          p_pack_cost_iqd: { arg: 'pack_cost_iqd' },
          p_low_stock_threshold: { arg: 'low_stock_threshold' },
          p_supplier_name: { arg: 'supplier_name' },
        },
      },
    ],
  },
  {
    name: 'add_supplier',
    group: 'stock',
    title_en: 'Add a supplier',
    title_ar: 'إضافة مورّد',
    description: 'Create a supplier with an optional phone number and notes.',
    risk: 'normal',
    args: { name: { type: 'string', label: 'Name', description: 'Supplier name.', required: true }, phone: { type: 'string', label: 'Phone', description: 'Optional phone.' }, note: NOTE },
    steps: [{ rpc: 'upsert_supplier', params: { p_name: { arg: 'name' }, p_phone: { arg: 'phone' }, p_notes: { arg: 'note' } } }],
  },

  // ── Courts ───────────────────────────────────────────────────────────────
  {
    name: 'book_court',
    group: 'courts',
    title_en: 'Book a court',
    title_ar: 'حجز ملعب',
    description:
      "Create a court booking (kind 'booking') or block a court for maintenance (kind 'maintenance'). Times are ISO 8601 with the venue's offset. Priced by the court's rate unless price_override_iqd is given. A booking needs the guest's name (and phone when known).",
    risk: 'normal',
    args: {
      court_id: id('court', 'Court', 'The court (lookup court).'),
      kind: { type: 'enum', label: 'Kind', description: "'booking' or 'maintenance'.", required: true, values: ['booking', 'maintenance'] },
      start_at: { type: 'timestamp', label: 'Starts', description: 'Start, ISO 8601 with offset.', required: true },
      end_at: { type: 'timestamp', label: 'Ends', description: 'End, ISO 8601 with offset.', required: true },
      guest_name: { type: 'string', label: 'Guest', description: "The guest's name (for a booking)." },
      guest_phone: { type: 'string', label: 'Phone', description: "The guest's phone, if known." },
      price_override_iqd: { type: 'money', label: 'Price override (IQD)', description: 'Only when the owner names a special price.', min: 1, max: 100_000_000 },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'staff_create_reservation',
        params: {
          p_court_id: { arg: 'court_id' },
          p_kind: { arg: 'kind' },
          p_start_at: { arg: 'start_at' },
          p_end_at: { arg: 'end_at' },
          p_guest_name: { arg: 'guest_name' },
          p_guest_phone: { arg: 'guest_phone' },
          p_price_override_iqd: { arg: 'price_override_iqd' },
          p_notes: { arg: 'note' },
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'book_repeat',
    group: 'courts',
    title_en: 'Book a repeating slot',
    title_ar: 'حجز متكرر',
    description: 'A repeating booking: the same court, start time and length on chosen weekdays between two dates (e.g. every Monday and Thursday at 20:00 for 90 minutes until the end of March). Days already taken are skipped and listed.',
    risk: 'normal',
    args: {
      court_id: id('court', 'Court', 'The court.'),
      weekdays: { type: 'weekdays', label: 'Days', description: 'Weekdays, 0 = Sunday … 6 = Saturday.', required: true },
      start_time: { type: 'time', label: 'Start time', description: 'HH:MM, venue time.', required: true },
      duration_min: { type: 'integer', label: 'Length (min)', description: 'Minutes, e.g. 60 or 90.', required: true, min: 30, max: 300 },
      starts_on: { type: 'date', label: 'From', description: 'First date.', required: true },
      ends_on: { type: 'date', label: 'Until', description: 'Last date.', required: true },
      guest_name: { type: 'string', label: 'Guest', description: "The guest's name.", required: true },
      guest_phone: { type: 'string', label: 'Phone', description: "The guest's phone, if known." },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'create_series',
        params: {
          p_court_id: { arg: 'court_id' },
          p_pattern: { value: 'weekdays' },
          p_weekdays: { arg: 'weekdays' },
          p_start_time: { arg: 'start_time' },
          p_duration_min: { arg: 'duration_min' },
          p_starts_on: { arg: 'starts_on' },
          p_ends_on: { arg: 'ends_on' },
          p_guest_name: { arg: 'guest_name' },
          p_guest_phone: { arg: 'guest_phone' },
          p_notes: { arg: 'note' },
          p_idempotency_key: { key: true },
        },
      },
    ],
  },
  {
    name: 'move_booking',
    group: 'courts',
    title_en: 'Move a booking',
    title_ar: 'نقل حجز',
    description: 'Move a booking (find it with bookings_list; use its handle) to another court and/or time. The price is re-read from the rates; a price change needs a reason.',
    risk: 'normal',
    args: {
      reservation_id: { type: 'id', label: 'Booking', description: 'The booking handle.', required: true },
      court_id: id('court', 'New court', 'Optional new court.', false),
      start_at: { type: 'timestamp', label: 'New start', description: 'New start, ISO 8601 with offset.' },
      end_at: { type: 'timestamp', label: 'New end', description: 'New end, ISO 8601 with offset.' },
      reason: { type: 'string', label: 'Reason', description: 'Why it moves.' },
    },
    steps: [{ rpc: 'move_reservation', params: { p_reservation_id: { arg: 'reservation_id' }, p_court_id: { arg: 'court_id' }, p_start_at: { arg: 'start_at' }, p_end_at: { arg: 'end_at' }, p_reason: { arg: 'reason' } } }],
  },
  {
    name: 'cancel_booking',
    group: 'courts',
    title_en: 'Cancel a booking',
    title_ar: 'إلغاء حجز',
    description: 'Cancel one live court booking (find it with bookings_list; use its handle).',
    risk: 'final',
    args: { reservation_id: { type: 'id', label: 'Booking', description: 'The booking handle.', required: true }, reason: { type: 'string', label: 'Reason', description: 'Why, in a few words.', required: true } },
    steps: [{ rpc: 'cancel_reservation', params: { p_reservation_id: { arg: 'reservation_id' }, p_reason: { arg: 'reason' } } }],
  },
  {
    name: 'mark_booking',
    group: 'courts',
    title_en: 'Mark a booking',
    title_ar: 'تحديد حالة حجز',
    description: "Mark a booking 'arrived', 'no_show' or 'completed' (a no-show or completion only after it started).",
    risk: 'normal',
    args: {
      reservation_id: { type: 'id', label: 'Booking', description: 'The booking handle.', required: true },
      status: { type: 'enum', label: 'Status', description: 'The new status.', required: true, values: ['arrived', 'no_show', 'completed'] },
      reason: { type: 'string', label: 'Reason', description: 'Optional reason (useful for a no-show).' },
    },
    steps: [{ rpc: 'mark_reservation', params: { p_reservation_id: { arg: 'reservation_id' }, p_status: { arg: 'status' }, p_reason: { arg: 'reason' } } }],
  },

  // ── Customers ────────────────────────────────────────────────────────────
  {
    name: 'customer_note',
    group: 'customers',
    title_en: 'Add a note to a customer',
    title_ar: 'إضافة ملاحظة لعميل',
    description: "Add a staff-only note to a customer's record (lookup customer).",
    risk: 'normal',
    args: { customer_id: id('customer', 'Customer', 'The customer (lookup customer).'), body: { type: 'text', label: 'Note', description: 'The note.', required: true } },
    steps: [{ rpc: 'add_customer_note', params: { p_customer_id: { arg: 'customer_id' }, p_body: { arg: 'body' } } }],
  },
  {
    name: 'customer_discount',
    group: 'customers',
    title_en: "Set a customer's standing discount",
    title_ar: 'تحديد خصم دائم لعميل',
    description:
      "Set a customer's standing discount on the café and/or the court: kind 'percent' (value in basis points, 1500 = 15%) or 'amount' (value in IQD). Both kinds empty removes it. reason: sponsored, family, coach, staff or other.",
    risk: 'money',
    args: {
      customer_id: id('customer', 'Customer', 'The customer.'),
      cafe_kind: { type: 'enum', label: 'Café discount', description: 'percent or amount; omit for none.', values: ['percent', 'amount'] },
      cafe_value: { type: 'integer', label: 'Café value', description: 'Basis points (1500 = 15%) or IQD.', min: 1, max: 100_000_000 },
      court_kind: { type: 'enum', label: 'Court discount', description: 'percent or amount; omit for none.', values: ['percent', 'amount'] },
      court_value: { type: 'integer', label: 'Court value', description: 'Basis points or IQD.', min: 1, max: 100_000_000 },
      reason: { type: 'enum', label: 'Reason', description: 'Why.', required: true, values: ['sponsored', 'family', 'coach', 'staff', 'other'] },
      note: { type: 'string', label: 'Note', description: 'Optional, at most 120 characters.' },
    },
    steps: [
      {
        rpc: 'set_customer_discount',
        params: {
          p_customer_id: { arg: 'customer_id' },
          p_cafe_kind: { arg: 'cafe_kind' },
          p_cafe_value: { arg: 'cafe_value' },
          p_court_kind: { arg: 'court_kind' },
          p_court_value: { arg: 'court_value' },
          p_reason: { arg: 'reason' },
          p_note: { arg: 'note' },
        },
      },
    ],
  },
  {
    name: 'customer_ban',
    group: 'customers',
    title_en: 'Ban or unban a customer',
    title_ar: 'حظر أو رفع حظر عميل',
    description: 'Block a customer from everything (banned true) or lift the block (false), with a reason.',
    risk: 'final',
    args: { customer_id: id('customer', 'Customer', 'The customer.'), banned: { type: 'boolean', label: 'Banned', description: 'true = ban, false = lift.', required: true }, reason: { type: 'string', label: 'Reason', description: 'Why.' } },
    steps: [{ rpc: 'set_customer_ban', params: { p_customer_id: { arg: 'customer_id' }, p_banned: { arg: 'banned' }, p_reason: { arg: 'reason' } } }],
  },
  {
    name: 'loyalty_points',
    group: 'customers',
    title_en: 'Give or take loyalty points',
    title_ar: 'إضافة أو خصم نقاط ولاء',
    manager_limit: 'A manager gives at most 1,000 points in 24 hours, never to themselves or to staff; more is the owner\'s.',
    description: 'Add (positive) or remove (negative) loyalty points for a customer, with a reason. The card asks for a manager PIN.',
    risk: 'normal',
    pin: true,
    args: {
      customer_id: id('customer', 'Customer', 'The customer.'),
      points: { type: 'integer', label: 'Points', description: 'Positive to give, negative to take.', required: true, min: -1_000_000, max: 1_000_000 },
      reason: { type: 'string', label: 'Reason', description: 'Why.', required: true },
    },
    steps: [{ rpc: 'loyalty_adjust', params: { p_profile_id: { arg: 'customer_id' }, p_delta: { arg: 'points' }, p_reason: { arg: 'reason' } } }],
  },

  // ── Staff ────────────────────────────────────────────────────────────────
  {
    name: 'set_salary',
    group: 'staff',
    title_en: "Set a staff member's salary",
    title_ar: 'تحديد راتب موظف',
    owner_only: true,
    description: 'Set the monthly salary and the pay day (1–31) of a staff member, from a month on (default the current one).',
    risk: 'money',
    args: {
      staff_id: id('staff', 'Staff member', 'Who.'),
      salary_iqd: { type: 'money', label: 'Salary (IQD)', description: 'Monthly salary, whole IQD.', required: true, min: 1, max: 100_000_000 },
      pay_day: { type: 'integer', label: 'Pay day', description: 'Day of the month, 1–31.', required: true, min: 1, max: 31 },
      from_month: { type: 'date', label: 'From month', description: 'YYYY-MM-01; omit for the current month.' },
    },
    steps: [{ rpc: 'set_staff_wage', params: { p_staff_id: { arg: 'staff_id' }, p_salary_iqd: { arg: 'salary_iqd' }, p_pay_day: { arg: 'pay_day' }, p_from_month: { arg: 'from_month' } } }],
  },
  {
    name: 'record_attendance',
    group: 'staff',
    title_en: 'Record attendance',
    title_ar: 'تسجيل حضور',
    description: 'Record one day of a staff member: minutes late and minutes left early (0 if on time).',
    risk: 'normal',
    args: {
      staff_id: id('staff', 'Staff member', 'Who.'),
      date: { type: 'date', label: 'Day', description: 'The day.', required: true },
      late_minutes: { type: 'integer', label: 'Late (min)', description: 'Minutes late.', required: true, min: 0, max: 1440 },
      early_leave_minutes: { type: 'integer', label: 'Left early (min)', description: 'Minutes left early.', required: true, min: 0, max: 1440 },
      note: NOTE,
    },
    steps: [
      {
        rpc: 'record_attendance',
        params: { p_staff_id: { arg: 'staff_id' }, p_date: { arg: 'date' }, p_late_minutes: { arg: 'late_minutes' }, p_early_leave_minutes: { arg: 'early_leave_minutes' }, p_note: { arg: 'note' } },
      },
    ],
  },
  {
    name: 'salary_deduction',
    group: 'staff',
    title_en: 'Deduct from a salary',
    title_ar: 'خصم من الراتب',
    manager_limit: "A manager's deduction waits for the owner's approval; say so.",
    description: "Deduct an amount from a staff member's wage, dated within the last 60 days, with a reason. The owner's own entry is approved at once.",
    risk: 'money',
    args: {
      staff_id: id('staff', 'Staff member', 'Who.'),
      amount_iqd: { ...AMOUNT, max: 2_000_000 },
      date: { type: 'date', label: 'Date', description: 'The day it is for (within 60 days).', required: true },
      reason: { type: 'text', label: 'Reason', description: 'Why.', required: true },
    },
    steps: [{ rpc: 'propose_deduction', params: { p_staff_id: { arg: 'staff_id' }, p_amount_iqd: { arg: 'amount_iqd' }, p_date: { arg: 'date' }, p_reason: { arg: 'reason' }, p_idempotency_key: { key: true } } }],
  },

  // ── Marketing ────────────────────────────────────────────────────────────
  {
    name: 'promotion_on_off',
    group: 'marketing',
    title_en: 'Switch a promotion on or off',
    title_ar: 'تشغيل أو إيقاف عرض',
    manager_limit: 'A manager switches a promotion off, never on: switching one on goes through Protocols, which the owner approves.',
    description: 'Turn an existing promotion on or off (lookup promotion).',
    risk: 'normal',
    args: { promotion_id: id('promotion', 'Promotion', 'The promotion.'), enabled: { type: 'boolean', label: 'On', description: 'true = on, false = off.', required: true } },
    steps: [{ rpc: 'set_promotion_enabled', params: { p_id: { arg: 'promotion_id' }, p_enabled: { arg: 'enabled' } } }],
  },

  // ── Settings ─────────────────────────────────────────────────────────────
  {
    name: 'add_cafe_table',
    group: 'settings',
    title_en: 'Add a café table',
    title_ar: 'إضافة طاولة',
    description: 'Add a café table with its number, optional zone and seats.',
    risk: 'normal',
    args: {
      table_number: { type: 'string', label: 'Table', description: 'Its number or label.', required: true },
      zone: { type: 'string', label: 'Zone', description: 'Optional zone (e.g. terrace).' },
      capacity: { type: 'integer', label: 'Seats', description: 'Optional seats.', min: 1, max: 50 },
    },
    steps: [{ rpc: 'upsert_cafe_table', params: { p_table_number: { arg: 'table_number' }, p_zone: { arg: 'zone' }, p_capacity: { arg: 'capacity' }, p_is_active: { value: true } } }],
  },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function actionByName(name: string): ActionSpec | undefined {
  return ASSISTANT_ACTIONS.find((a) => a.name === name);
}

/** How long a proposal can be confirmed. */
export const ACTION_TTL_MS = 24 * 60 * 60 * 1000;
/** The note written when the person gave none; the record itself says who. */
export const ASSISTANT_NOTE = 'Via the assistant';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE_RE = /^[a-z]{1,2}[0-9]{1,6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function checkValue(path: string, arg: ActionArg, v: unknown, problems: string[]): void {
  const range = (n: number): void => {
    if ((arg.min !== undefined && n < arg.min) || (arg.max !== undefined && n > arg.max)) problems.push(`${path} out of range ${arg.min ?? ''}..${arg.max ?? ''}`);
  };
  switch (arg.type) {
    case 'string':
    case 'text':
      if (typeof v !== 'string' || v.trim() === '') problems.push(`${path} must be a non-empty string`);
      else if (v.length > (arg.type === 'string' ? 200 : 1000)) problems.push(`${path} is too long`);
      break;
    case 'integer':
      if (typeof v !== 'number' || !Number.isInteger(v)) problems.push(`${path} must be a whole number`);
      else range(v);
      break;
    case 'money':
      if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) problems.push(`${path} must be a whole number of IQD above 0`);
      else range(v);
      break;
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) problems.push(`${path} must be a number above 0`);
      else range(v);
      break;
    case 'boolean':
      if (typeof v !== 'boolean') problems.push(`${path} must be true or false`);
      break;
    case 'id':
      if (typeof v !== 'string' || !(UUID_RE.test(v) || HANDLE_RE.test(v))) problems.push(`${path} must be a handle from lookup or an earlier result`);
      break;
    case 'enum':
      if (typeof v !== 'string' || !(arg.values ?? []).includes(v)) problems.push(`${path} must be one of ${(arg.values ?? []).join(', ')}`);
      break;
    case 'date':
      if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) problems.push(`${path} must be YYYY-MM-DD`);
      break;
    case 'time':
      if (typeof v !== 'string' || !TIME_RE.test(v)) problems.push(`${path} must be HH:MM`);
      break;
    case 'timestamp':
      if (typeof v !== 'string' || !TS_RE.test(v) || Number.isNaN(Date.parse(v))) problems.push(`${path} must be ISO 8601 with an offset`);
      break;
    case 'weekdays':
      if (!Array.isArray(v) || v.length === 0 || v.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) || new Set(v).size !== v.length)
        problems.push(`${path} must be distinct weekdays 0..6`);
      break;
    case 'lines': {
      if (!Array.isArray(v) || v.length === 0) {
        problems.push(`${path} must be a non-empty list`);
        break;
      }
      if (arg.maxItems !== undefined && v.length > arg.maxItems) problems.push(`${path} has more than ${arg.maxItems} lines`);
      v.forEach((line, i) => checkObject(`${path}[${i}]`, arg.fields ?? {}, line, problems));
      break;
    }
  }
}

function checkObject(path: string, spec: Readonly<Record<string, ActionArg>>, input: unknown, problems: string[]): void {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    problems.push(`${path || 'args'} must be an object`);
    return;
  }
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) if (!(key in spec)) problems.push(`${path ? `${path}.` : ''}${key} is not an argument of this action`);
  for (const [name, arg] of Object.entries(spec)) {
    const v = obj[name];
    const p = path ? `${path}.${name}` : name;
    if (v === undefined || v === null) {
      if (arg.required) problems.push(`${p} is required`);
      continue;
    }
    checkValue(p, arg, v, problems);
  }
}

/** Every problem with a proposal's args; empty means it may become a card. */
export function checkActionArgs(spec: ActionSpec, args: unknown): string[] {
  const problems: string[] = [];
  checkObject('', spec.args, args, problems);
  // Cross-field rules the RPCs would refuse later; said now, so the model can ask.
  const a = (args ?? {}) as Record<string, unknown>;
  if (spec.name === 'move_cash' && (a.kind === 'hand_in' || a.kind === 'to_drawer') && !a.box) problems.push('box is required for hand_in and to_drawer');
  if (spec.name === 'transfer_stock' && a.from === a.to) problems.push('from and to must be different stores');
  if ((spec.name === 'book_court' || spec.name === 'move_booking') && typeof a.start_at === 'string' && typeof a.end_at === 'string' && Date.parse(a.end_at) <= Date.parse(a.start_at))
    problems.push('end_at must be after start_at');
  if (spec.name === 'book_court' && a.kind === 'booking' && !a.guest_name) problems.push("guest_name is required for a booking");
  if (spec.name === 'book_repeat' && typeof a.starts_on === 'string' && typeof a.ends_on === 'string' && a.ends_on < a.starts_on) problems.push('ends_on must not be before starts_on');
  if (spec.name === 'customer_discount') {
    if ((a.cafe_kind == null) !== (a.cafe_value == null)) problems.push('cafe_kind and cafe_value go together');
    if ((a.court_kind == null) !== (a.court_value == null)) problems.push('court_kind and court_value go together');
    for (const k of ['cafe', 'court'] as const) if (a[`${k}_kind`] === 'percent' && typeof a[`${k}_value`] === 'number' && (a[`${k}_value`] as number) > 10000) problems.push(`${k}_value above 10000 basis points`);
  }
  if (spec.name === 'move_booking' && a.court_id == null && a.start_at == null) problems.push('give a new court or a new time');
  return problems;
}

/** Who the assistant is working for: the owner, or a manager within a manager's rights. */
export type ActionAudience = 'owner' | 'manager';

/** The actions a person may be offered, in catalog order. */
export function actionsFor(audience: ActionAudience): readonly ActionSpec[] {
  return audience === 'owner' ? ASSISTANT_ACTIONS : ASSISTANT_ACTIONS.filter((a) => !a.owner_only);
}

/** What `managerRefusal` needs read first, by table and the arg that names the row. */
export interface ManagerFactRead {
  fact: 'category' | 'item' | 'variant_item' | 'promotion';
  arg: string;
}

export function managerFactReads(spec: ActionSpec): ManagerFactRead[] {
  switch (spec.name) {
    case 'add_menu_item':
      return [{ fact: 'category', arg: 'category_id' }];
    case 'add_menu_size':
      return [{ fact: 'item', arg: 'item_id' }];
    case 'change_price':
      return [{ fact: 'variant_item', arg: 'variant_id' }];
    case 'promotion_on_off':
      return [{ fact: 'promotion', arg: 'promotion_id' }];
    default:
      return [];
  }
}

export interface ManagerFacts {
  /** menu_categories.kind of the category named. */
  category_kind?: string;
  /** The item is on sale, or was once (menu_items.is_active or launched_at): its prices are locked to a manager. */
  item_sold?: boolean;
  /** The price as it stands, for a call that changes nothing. */
  price_iqd?: number;
  /** promotions.enabled. */
  promotion_enabled?: boolean;
}

/**
 * Why a manager cannot do this, in one sentence that says who can and where,
 * or null when they can. The same refusals the RPCs raise for a manager
 * (upsert_menu_item, upsert_variant, set_promotion_enabled, loyalty_adjust,
 * give_wage_advance, set_staff_wage), said before a card is drawn.
 */
export function managerRefusal(spec: ActionSpec, args: Readonly<Record<string, unknown>>, facts: ManagerFacts, userId: string | null = null): string | null {
  if (spec.owner_only) return `${spec.title_en} is the owner's alone. A manager cannot do it here or on the pages.`;
  switch (spec.name) {
    case 'add_menu_item':
      if (facts.category_kind !== 'shop') return 'A new café item goes through a release on /protocols, and the owner approves it. A manager cannot add it directly.';
      if (args.live === true) return 'A manager saves a new shop product as a draft; putting it on sale goes through /protocols. Propose it again with live false, if they want the draft.';
      return null;
    case 'add_menu_size':
      return facts.item_sold ? 'This product is or was on sale, so a new size goes through a price change on /protocols, and the owner approves it.' : null;
    case 'change_price':
      return facts.item_sold && args.price_iqd !== facts.price_iqd ? 'This product is or was on sale, so its price changes through a price change on /protocols, and the owner approves it.' : null;
    case 'promotion_on_off':
      return args.enabled === true && facts.promotion_enabled === false ? 'Switching a promotion on goes through /protocols, and the owner approves it. A manager can switch one off here.' : null;
    case 'loyalty_points':
      if (userId !== null && args.customer_id === userId) return 'Nobody can change their own points; the owner can.';
      return typeof args.points === 'number' && args.points > 1000 ? 'A manager gives at most 1,000 points in 24 hours; more than that is the owner\'s to give.' : null;
    default:
      return null;
  }
}

/** Lines a manager's card carries beside the args: what happens after Confirm that the owner's card does not need. */
export function managerLines(spec: ActionSpec): ActionLine[] {
  return spec.name === 'salary_deduction' ? [{ label: 'After you confirm', value: "Waits for the owner's approval" }] : [];
}

/** Every `id` value in the args, with the path that holds it (lines included), so handles can be resolved. */
export function idPaths(spec: ActionSpec, args: Record<string, unknown>): { path: (string | number)[]; arg: ActionArg; value: string }[] {
  const out: { path: (string | number)[]; arg: ActionArg; value: string }[] = [];
  for (const [name, arg] of Object.entries(spec.args)) {
    const v = args[name];
    if (arg.type === 'id' && typeof v === 'string') out.push({ path: [name], arg, value: v });
    if (arg.type === 'lines' && Array.isArray(v)) {
      v.forEach((line, i) => {
        if (!line || typeof line !== 'object') return;
        for (const [f, fa] of Object.entries(arg.fields ?? {})) {
          const fv = (line as Record<string, unknown>)[f];
          if (fa.type === 'id' && typeof fv === 'string') out.push({ path: [name, i, f], arg: fa, value: fv });
        }
      });
    }
  }
  return out;
}

/** Defaults filled before steps are built (sizes named Regular when the owner named none). */
export function withDefaults(spec: ActionSpec, args: Record<string, unknown>): Record<string, unknown> {
  const out = { ...args };
  if (spec.name === 'add_menu_item') {
    if (out.size_name_en == null) out.size_name_en = 'Regular';
    if (out.size_name_ar == null) out.size_name_ar = 'عادي';
  }
  return out;
}

/** One RPC call, ready to run once its refs are known. */
export interface PlannedStep {
  rpc: string;
  /** Final parameters, except refs (`{ $ref: n, path? }`) resolved at run time. */
  params: Record<string, unknown>;
}

/**
 * The calls a confirmed proposal makes, in order. `rows` holds the current
 * value of every `{row}` source, keyed `<arg>.<column>` (read before the card
 * is shown, re-read before running); `key` is the proposal's id.
 */
export function planSteps(spec: ActionSpec, args: Record<string, unknown>, rows: Readonly<Record<string, unknown>>, key: string): PlannedStep[] {
  const out: PlannedStep[] = [];
  spec.steps.forEach((step, i) => {
    if (step.when && (args[step.when] === undefined || args[step.when] === null)) return;
    const params: Record<string, unknown> = {};
    for (const [param, src] of Object.entries(step.params)) {
      if ('arg' in src) {
        const v = args[src.arg];
        if (v !== undefined && v !== null) params[param] = v;
      } else if ('value' in src) {
        params[param] = src.value;
      } else if ('ref' in src) {
        params[param] = { $ref: src.ref, ...(src.path ? { path: src.path } : {}) };
      } else if ('row' in src) {
        const v = rows[`${src.row.arg}.${src.row.column}`];
        if (v !== undefined) params[param] = v;
      } else if ('key' in src) {
        params[param] = `assistant:${key}:${i}`;
      } else if ('note' in src) {
        const own = typeof args[src.note] === 'string' ? (args[src.note] as string).trim() : '';
        params[param] = (own || ASSISTANT_NOTE).slice(0, src.max);
      }
    }
    out.push({ rpc: step.rpc, params });
  });
  return out;
}

/** The `{row}` sources a spec reads: arg → columns, and the lookup table the arg names. */
export function rowReads(spec: ActionSpec): { arg: string; table: string; columns: string[] }[] {
  const byArg = new Map<string, Set<string>>();
  for (const step of spec.steps)
    for (const src of Object.values(step.params))
      if ('row' in src) {
        if (!byArg.has(src.row.arg)) byArg.set(src.row.arg, new Set());
        byArg.get(src.row.arg)!.add(src.row.column);
      }
  return [...byArg.entries()].map(([arg, cols]) => {
    const lookup = spec.args[arg]?.lookup;
    if (!lookup) throw new Error(`row source on ${arg}, which names no lookup`);
    return { arg, table: LOOKUPS[lookup].table, columns: [...cols] };
  });
}

/** Resolve `{ $ref }` placeholders against the results of the steps that ran. */
export function resolveRefs(params: Record<string, unknown>, results: readonly unknown[]): Record<string, unknown> | string {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && '$ref' in (v as Record<string, unknown>)) {
      const r = v as { $ref: number; path?: string };
      const res = results[r.$ref];
      const val = r.path ? (res && typeof res === 'object' ? (res as Record<string, unknown>)[r.path] : undefined) : res;
      if (val === undefined || val === null) return `step ${r.$ref + 1} gave no ${r.path ?? 'id'}`;
      out[k] = val;
    } else out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The proposal (stored on the assistant message) and its card
// ---------------------------------------------------------------------------

export type ActionStatus = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled';

export interface ActionLine {
  label: string;
  value: string;
}

export interface ActionProposal {
  /** A fresh uuid: the card's id and the idempotency key's root. */
  id: string;
  action: string;
  title_en: string;
  title_ar: string;
  risk: ActionRisk;
  pin: boolean;
  /** What the card shows, in order. */
  lines: ActionLine[];
  /** Resolved args (uuids, never handles). */
  args: Record<string, unknown>;
  /** The `{row}` values read for the card; re-read and compared before running. */
  rows: Record<string, unknown>;
  status: ActionStatus;
  created_at: string;
  expires_at: string;
  /** Set once run: the step results, or the failure. */
  result?: { steps_done: number; results?: unknown[]; error?: { code: string; step: number; message?: string } };
  decided_at?: string;
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');

/** One arg as the card shows it. `names` maps a uuid to the name lookup read for it. */
export function formatValue(arg: ActionArg, v: unknown, names: Readonly<Record<string, string>>): string {
  if (v === undefined || v === null) return '';
  switch (arg.type) {
    case 'money':
      return `${fmtInt(v as number)} IQD`;
    case 'integer':
      return /\(IQD\)/.test(arg.label) ? `${fmtInt(v as number)} IQD` : String(v);
    case 'boolean':
      return v ? 'Yes' : 'No';
    case 'id':
      return names[v as string] ?? String(v);
    case 'weekdays':
      return (v as number[]).map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ');
    case 'lines':
      return (v as Record<string, unknown>[])
        .map((line) =>
          Object.entries(arg.fields ?? {})
            .filter(([f]) => line[f] !== undefined && line[f] !== null)
            .map(([f, fa]) => formatValue(fa, line[f], names))
            .join(' × '),
        )
        .join('; ');
    default:
      return String(v);
  }
}

/** The card's lines, in the spec's order; empty args are left out. */
export function previewLines(spec: ActionSpec, args: Record<string, unknown>, names: Readonly<Record<string, string>>): ActionLine[] {
  const lines: ActionLine[] = [];
  for (const [name, arg] of Object.entries(spec.args)) {
    const v = args[name];
    if (v === undefined || v === null) continue;
    lines.push({ label: arg.label, value: formatValue(arg, v, names) });
  }
  return lines;
}

/** The catalog as the model reads it from find_actions: compact, filtered by words in the query. */
export function actionCatalogFor(query: string, audience: ActionAudience = 'owner'): { name: string; group: ActionGroup; what: string; risk: ActionRisk; pin?: true; limit?: string; args: Record<string, string> }[] {
  const offered = actionsFor(audience);
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06ff_]+/)
    .filter((w) => w.length > 2);
  const describeArg = (a: ActionArg): string => {
    const req = a.required ? 'required' : 'optional';
    const extra = a.values ? ` one of ${a.values.join('|')}` : a.lookup ? ` (lookup ${a.lookup})` : '';
    const fields = a.fields ? ` lines of {${Object.entries(a.fields).map(([f, fa]) => `${f}: ${fa.type}${fa.lookup ? `/${fa.lookup}` : ''}${fa.required ? '' : '?'}`).join(', ')}}` : '';
    return `${a.type}, ${req}${extra}${fields}. ${a.description}`;
  };
  const score = (a: ActionSpec): number => {
    if (!words.length) return 1;
    const hay = `${a.name} ${a.group} ${a.title_en} ${a.title_ar} ${a.description}`.toLowerCase();
    return words.filter((w) => hay.includes(w)).length;
  };
  const ranked = offered.map((a) => ({ a, s: score(a) })).filter((x) => x.s > 0);
  ranked.sort((x, y) => y.s - x.s);
  const chosen = (ranked.length ? ranked : offered.map((a) => ({ a, s: 1 }))).slice(0, 8).map((x) => x.a);
  return chosen.map((a) => ({
    name: a.name,
    group: a.group,
    what: a.description,
    risk: a.risk,
    ...(a.pin ? { pin: true as const } : {}),
    ...(audience === 'manager' && a.manager_limit ? { limit: a.manager_limit } : {}),
    args: Object.fromEntries(Object.entries(a.args).map(([k, v]) => [k, describeArg(v)])),
  }));
}
