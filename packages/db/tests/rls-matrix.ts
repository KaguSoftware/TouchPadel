/**
 * Declarative RLS role matrix — the "written role test" deliverable
 * (design-data.md §6.2). This file is data: the runner (rls-matrix.test.ts)
 * executes it, and it can be exported to markdown for Mustafa's sign-off.
 *
 * DROP 1 covers the 0004–0008 surface. Later drops APPEND entries (menu,
 * sessions, tabs/orders, stock, day close) — never restructure this file,
 * only add rules with a higher `drop` number.
 */

export const PRINCIPALS = [
  'anon',
  'guest_account',
  'guest_anon_session',
  'cashier',
  'prep',
  'court_desk',
  'manager',
  'owner',
  // F-67 (2026-11-01): every hireable role is checked against every rule, plus
  // a manager who works only at another branch. The runner creates these
  // accounts (createStaffOfRole); their expectations follow the real guards.
  'waiter',
  'head_barista',
  'barista',
  'assistant_barista',
  'head_chef',
  'chef',
  'shop_staff',
  'marketing',
  'dev',
  /** A manager filed only at a second, preparing branch (not venue A). */
  'branch_b_manager',
] as const;
export type Principal = (typeof PRINCIPALS)[number];

/**
 * Select expectations:
 *  - 'rows'    — grant + policy admit the probe row(s): error null, length > 0
 *  - 'silence' — grant exists but RLS hides everything: error null, ZERO rows
 *                (RLS silence, not an error — per the matrix's named cases)
 *  - 'denied'  — no grant (or no column grant): permission error
 */
export type SelectExpectation = 'rows' | 'silence' | 'denied';

/** Write expectations: 'denied' = permission/RLS error. Drop-1 business writes are RPC-only. */
export type WriteExpectation = 'allowed' | 'denied';

/**
 * RPC expectations:
 *  - 'execute' — grant admits the call; it may still fail business validation
 *                (anything except permission-denied / role-guard)
 *  - 'guarded' — grant admits the call but the in-function role/auth guard
 *                raises FORBIDDEN / AUTH_REQUIRED / ACCOUNT_REQUIRED
 *  - 'denied'  — no EXECUTE grant: permission denied (42501)
 */
export type RpcExpectation = 'execute' | 'guarded' | 'denied';

export interface SelectRule {
  kind: 'select';
  /** table or view name in schema public */
  name: string;
  /** explicit column list (needed where column-level grants apply, e.g. staff) */
  columns?: string;
  expect: Record<Principal, SelectExpectation>;
  note?: string;
  drop: number;
}

export interface WriteRule {
  kind: 'write';
  name: string;
  op: 'insert' | 'update' | 'delete';
  /** payload for insert / update attempts (kept invalid-but-typed on purpose) */
  payload?: Record<string, unknown>;
  expect: Record<Principal, WriteExpectation>;
  note?: string;
  drop: number;
}

export interface RpcRule {
  kind: 'rpc';
  schema: 'app';
  name: string;
  /** args chosen to fail fast AFTER the permission/guard layer */
  args: Record<string, unknown>;
  expect: Record<Principal, RpcExpectation>;
  note?: string;
  drop: number;
}

export type MatrixRule = SelectRule | WriteRule | RpcRule;

/** Build a full principal record from a default plus overrides. */
export function ex<T extends string>(
  def: T,
  overrides: Partial<Record<Principal, T>> = {},
): Record<Principal, T> {
  return Object.fromEntries(PRINCIPALS.map((p) => [p, overrides[p] ?? def])) as Record<
    Principal,
    T
  >;
}

const NIL_UUID = '00000000-0000-4000-8000-000000000000';
/** The default venue (migration 0122) — the only ACTIVE venue while this file runs. */
const VENUE_A = 'c0000000-0000-4000-8000-000000000001';
const FUTURE = new Date(Date.now() + 14 * 24 * 3600_000).toISOString();

// Drop 7. A settled date range in the past: the reports and analytics family
// read over it and must return calmly rather than fail on the range itself.
const DAY_FROM = '2026-01-01';
const DAY_TO = '2026-01-31';
const TS_FROM = '2026-01-01T00:00:00Z';
const TS_TO = '2026-01-31T23:59:59Z';

/**
 * The seeded manager PIN (supabase/seed.sql, mirrored by DEV_PINS in
 * helpers.ts). Inlined rather than imported so this file stays pure data that
 * the markdown export can read without pulling in a Supabase client.
 *
 * It is the CORRECT pin deliberately — see the override_price rule below.
 */
const MANAGER_PIN = '380517';

// ── shared expectation shapes for drop 7 ────────────────────────────────────
// 'guarded' = the in-function role check raises FORBIDDEN; 'execute' = the
// principal passes the guard and fails on the arguments instead.
const OWNER_ONLY = ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' });
// F-67: a manager of another branch passes the same role guard (is_staff is
// chain-wide); with these nil arguments the call fails past the guard.
const MANAGER_UP = ex<RpcExpectation>('guarded', {
  anon: 'denied', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
});
const CASHIER_UP = ex<RpcExpectation>('guarded', {
  anon: 'denied', cashier: 'execute', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
});
/** The till surface plus the court desk (0106: the desk takes court payment). */
const CASHIER_DESK_UP = ex<RpcExpectation>('guarded', {
  anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
  branch_b_manager: 'execute',
});
/** Any active staff role (0105 breaks; 0156: `staff_role() is null` guards): guests are refused, anon has no grant. */
const STAFF_ANY = ex<RpcExpectation>('guarded', {
  anon: 'denied', cashier: 'execute', prep: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
  // F-67: every other role holds a staff row too, and so does another branch's manager.
  waiter: 'execute', head_barista: 'execute', barista: 'execute', assistant_barista: 'execute',
  head_chef: 'execute', chef: 'execute', shop_staff: 'execute', marketing: 'execute', dev: 'execute',
  branch_b_manager: 'execute',
});
/** Granted to `authenticated` only; answers about the caller alone. */
const SELF_AUTHED = ex<RpcExpectation>('execute', { anon: 'denied' });
/** Granted to `anon` too: the menu surface, before any identity exists. */
const SELF_ANON_OK = ex<RpcExpectation>('execute');
/**
 * Coaching (0282, 0283): a guest or a coach. Every account executes past the guard (a guest
 * who is not a coach gets NOT_A_COACH, not a refusal); the anonymous café session has no
 * profile (ACCOUNT_REQUIRED); anon has no grant.
 */
const GUEST_OR_COACH = ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' });
/** Coaching desk writes (0283): the court desk, managers and the owner (not the till, R57). */
const DESK_UP = ex<RpcExpectation>('guarded', {
  anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
});

export const matrix: MatrixRule[] = [
  // ── profiles ──────────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'profiles',
    // Explicit column list since 0077: the table-wide SELECT grant was replaced
    // by a column grant, so `select *` is now permission-denied for everyone.
    columns: 'id, full_name, phone, preferred_lang',
    // every authenticated principal owns exactly one profile row except the
    // anonymous-session guest (signup trigger skips anonymous users);
    // court_desk/manager/owner additionally see all rows (walk-in lookup).
    expect: ex<SelectExpectation>('rows', { anon: 'denied', guest_anon_session: 'silence' }),
    drop: 1,
  },
  {
    kind: 'select',
    name: 'profiles',
    columns: 'expo_push_token',
    expect: ex<SelectExpectation>('denied'),
    note:
      'CRITICAL (SEC-21, 0077): the push token is never client-readable — a column ' +
      'grant test, exactly as staff.pin_hash is. 0004 granted SELECT on the WHOLE ' +
      'table to `authenticated`, and profiles_select admits court_desk/manager/owner, ' +
      'so every desk session could read every guest\'s token: the one credential ' +
      'needed to push an arbitrary notification to that guest\'s phone. Denied to the ' +
      'OWNING guest too — nothing in the app ever read it back, only registers it.',
    drop: 6,
  },
  {
    kind: 'write',
    name: 'profiles',
    op: 'insert',
    payload: { id: NIL_UUID, full_name: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'profile creation is signup-trigger-only',
    drop: 1,
  },

  // ── staff ─────────────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'staff',
    columns: 'id, display_name, role, is_active',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows', // own row
      prep: 'rows',
      court_desk: 'rows',
      manager: 'rows', // all rows
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows', branch_b_manager: 'rows',
    }),
    drop: 1,
  },
  {
    kind: 'select',
    name: 'staff',
    columns: 'pin_hash',
    expect: ex<SelectExpectation>('denied'),
    note: 'CRITICAL: pin_hash column is never client-readable (column grant test)',
    drop: 1,
  },
  {
    kind: 'write',
    name: 'staff',
    op: 'insert',
    payload: { id: NIL_UUID, display_name: 'x', role: 'cashier' },
    expect: ex<WriteExpectation>('denied'),
    note: 'staff administration is owner-RPC-only (later drop)',
    drop: 1,
  },

  // ── audit_log ─────────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'audit_log',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      manager: 'rows',
      owner: 'rows',
    }),
    drop: 1,
  },
  {
    kind: 'write',
    name: 'audit_log',
    op: 'insert',
    payload: { action: 'x', entity: 'x', entity_id: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'append-only via definer RPC; also guarded by app.forbid_mutation',
    drop: 1,
  },
  {
    kind: 'write',
    name: 'audit_log',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    note: 'append-only for EVERY principal including manager/owner',
    drop: 1,
  },

  // ── venue settings ────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'venue_settings',
    columns: 'venue_id, timezone, opening_hours, tax_inclusive',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      prep: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows',
    }),
    note: 'the settings row is staff-only; since 0297 the grant is per column (the two coach columns are not granted, so * is denied)',
    drop: 1,
  },
  {
    kind: 'select',
    name: 'venue_settings_public',
    expect: ex<SelectExpectation>('rows'),
    note: 'the ONLY settings surface for anon (opening hours, horizon, policy windows)',
    drop: 1,
  },
  {
    kind: 'write',
    name: 'venue_settings',
    op: 'update',
    payload: { hold_ttl_seconds: 1 },
    expect: ex<WriteExpectation>('denied'),
    drop: 1,
  },

  // ── tax groups ────────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'tax_groups',
    expect: ex<SelectExpectation>('rows', { anon: 'rows', branch_b_manager: 'silence' }),
    note: 'active groups public; retired groups visible to staff only (probe: Standard is active)',
    drop: 1,
  },

  // ── courts / rates ────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'courts',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    note: 'active courts are public reads',
    drop: 1,
  },
  {
    kind: 'write',
    name: 'courts',
    op: 'insert',
    payload: { name_en: 'x', name_ar: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'court admin is manager/owner RPC-only (later drop)',
    drop: 1,
  },
  {
    kind: 'select',
    name: 'rate_rules',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    drop: 1,
  },
  {
    kind: 'select',
    name: 'rate_rule_prices',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    drop: 1,
  },
  {
    kind: 'write',
    name: 'rate_rule_prices',
    op: 'update',
    payload: { price_iqd: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: nobody writes a price directly',
    drop: 1,
  },

  // ── reservations ──────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'reservations',
    // probe row belongs to no principal: guests see RLS silence (zero rows,
    // not an error), desk roles see it.
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
    }),
    // 0106 reservations_cashier_read: a cashier reads bookings that carry a tab
    // or start within a day of now. The suite seeds one starting in two hours
    // (rows); the named case below proves the weeks-out probe stays hidden.
    note: 'guests see only their own rows; prep never; cashier only near-now or tabbed bookings (0106)',
    drop: 1,
  },
  {
    kind: 'write',
    name: 'reservations',
    op: 'insert',
    payload: {
      court_id: NIL_UUID,
      kind: 'booking',
      start_at: FUTURE,
      end_at: FUTURE,
      source: 'mobile',
      guest_name: 'x',
    },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: reservation writes are RPC-only for every principal',
    drop: 1,
  },
  {
    kind: 'select',
    name: 'court_availability',
    expect: ex<SelectExpectation>('rows'),
    note: 'no-PII availability view is public',
    drop: 1,
  },

  // ── RPCs (grant + guard layers) ───────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'hold_slot',
    args: { p_court_id: NIL_UUID, p_start_at: FUTURE, p_duration_min: 60 },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note:
      'CRITICAL (0048/C1): an ACCOUNT is required. This row previously read ' +
      '"any authenticated principal may hold" and that is exactly how C1 shipped: ' +
      'a Supabase anonymous sign-in IS `authenticated`, so it held courts under ' +
      'guest_id = NULL -- unreadable, unconfirmable and uncancellable by its own ' +
      'creator, yet still occupying the exclusion constraint against real guests. ' +
      'Anonymous sessions are cafe guests; they never book courts.',
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'confirm_booking',
    args: { p_hold_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'cancel_reservation',
    args: { p_reservation_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'staff_create_reservation',
    args: {
      p_court_id: NIL_UUID,
      p_kind: 'booking',
      p_start_at: FUTURE,
      p_end_at: FUTURE,
      p_guest_name: 'x',
    },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'move_reservation',
    args: { p_reservation_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'extend_reservation',
    args: { p_reservation_id: NIL_UUID, p_new_end_at: FUTURE },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'mark_reservation',
    args: { p_reservation_id: NIL_UUID, p_status: 'arrived' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'expire_stale_holds',
    args: {},
    expect: ex<RpcExpectation>('denied'),
    note: '0268: no client EXECUTE — the chain-wide sweep is the cron and hold_slot (as definer), never a guest',
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_staff_pin',
    args: { p_staff_id: NIL_UUID, p_pin: '123456' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'owner-only; owner call fails STAFF_NOT_FOUND on the nil uuid',
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'price_slot',
    args: { p_court_id: NIL_UUID, p_start_at: FUTURE, p_duration_min: 60 },
    expect: ex<RpcExpectation>('execute'),
    note: 'public pricing read (guests need live prices)',
    drop: 1,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'is_degraded',
    args: {},
    expect: ex<RpcExpectation>('execute'),
    drop: 1,
  },
  // verify_manager_pin is exercised in a dedicated test (wrong-PIN lockout needs
  // stateful attempts and unique device ids) — see rls-matrix.test.ts.

  // ═══════════════════════════════════════════════════════════════════════════
  // DROP 2+3 — menu / tables / tabs / orders / stock / day / degraded surface
  // (0013–0021, 0024). Probe rows: helpers.ensureCafeProbeData (ee57 prefix).
  // ═══════════════════════════════════════════════════════════════════════════

  // ── menu (anon reads active rows; writes RPC-only) ────────────────────────
  {
    kind: 'select',
    name: 'menu_categories',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    note: 'active categories are public (guest QR menu)',
    drop: 2,
  },
  {
    kind: 'select',
    name: 'menu_items',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'menu_item_variants',
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'modifiers',
    expect: ex<SelectExpectation>('rows'),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'menu_item_availability',
    // FIXED by 0025: the 0018 view called app.item_required_ingredients /
    // app.ingredient_on_hand, whose EXECUTE was revoked from anon/authenticated
    // (Postgres checks function EXECUTE against the CALLING role even in a
    // security_invoker=off view) — every client got "permission denied". 0025
    // wraps the logic in ONE granted SECURITY DEFINER function
    // (app.menu_availability) and points the view at it; the internal helpers
    // stay revoked. Design intent (§1.4) restored: public 'rows'.
    expect: ex<SelectExpectation>('rows', { branch_b_manager: 'silence' }),
    note: 'stock-aware availability is public (0025 wrapper fn; internal helpers stay revoked)',
    drop: 3,
  },
  {
    kind: 'write',
    name: 'menu_items',
    op: 'update',
    payload: { name_en: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'menu management is manager/owner RPC-only — no direct write for anyone',
    drop: 2,
  },

  // ── cafe tables / guest sessions (isolation) ──────────────────────────────
  {
    kind: 'select',
    name: 'cafe_tables',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      prep: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows',
    }),
    note: 'guests learn their table from open_table_session, never from the table',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'cafe_tables',
    op: 'insert',
    payload: { table_number: 'RLS-W-1' },
    expect: ex<WriteExpectation>('denied'),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'guest_sessions',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
    }),
    note: 'guests see only their own session (probe row belongs to nobody); prep/desk none',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'guest_sessions',
    op: 'insert',
    payload: { table_id: NIL_UUID, auth_user_id: NIL_UUID, expires_at: FUTURE },
    expect: ex<WriteExpectation>('denied'),
    note: 'sessions exist only via app.open_table_session',
    drop: 2,
  },

  // ── tabs / orders / order_items (guest sees only own session's) ───────────
  // kitchen_money_reads (build-contracts §2.23): prep reads none of the three.
  {
    kind: 'select',
    name: 'tabs',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    note: 'guest sees a tab only via own-session orders — probe tab is silence',
    drop: 2,
  },
  {
    kind: 'select',
    name: 'orders',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'order_items',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'tickets',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      prep: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows',
    }),
    note: 'KDS + till read tickets; court_desk does not',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'tickets',
    op: 'update',
    payload: { status: 'ready' },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: no client updates tickets directly (set_ticket_status is gone with the kitchen screen, 0447)',
    drop: 2,
  },

  // ── money surfaces: append-only for EVERYONE including manager/owner ──────
  {
    kind: 'select',
    name: 'payments',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    note: 'money reads are till + management; guests and prep never',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'payments',
    op: 'insert',
    payload: {
      tab_id: NIL_UUID,
      day_session_id: NIL_UUID,
      method: 'cash',
      amount_iqd: 1,
      recorded_by: NIL_UUID,
    },
    expect: ex<WriteExpectation>('denied'),
    note: 'payments are settle_tab-only',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'payments',
    op: 'update',
    payload: { amount_iqd: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: append-only for every principal incl. manager — corrections are refunds',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'payments',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 2,
  },
  {
    kind: 'select',
    name: 'refunds',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    drop: 2,
  },
  {
    kind: 'write',
    name: 'refunds',
    op: 'update',
    payload: { reason_code: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'refunds are final — append-only for everyone',
    drop: 2,
  },
  {
    kind: 'select',
    name: 'tab_adjustments',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
    }),
    drop: 2,
  },
  {
    kind: 'write',
    name: 'tab_adjustments',
    op: 'insert',
    payload: {
      tab_id: NIL_UUID,
      kind: 'discount_amount',
      value: 1,
      amount_iqd: 1,
      applied_by: NIL_UUID,
      authorized_by: NIL_UUID,
      reason_code: 'x',
    },
    expect: ex<WriteExpectation>('denied'),
    note: 'discounts/overrides land only through the PIN-gated RPCs',
    drop: 2,
  },

  // ── waiter calls ──────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'waiter_calls',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows',
    }),
    note: 'guest reads own-session calls only (probe call is not theirs)',
    drop: 2,
  },
  {
    kind: 'write',
    name: 'waiter_calls',
    op: 'insert',
    payload: { table_id: NIL_UUID, guest_session_id: NIL_UUID, reason: 'water' },
    expect: ex<WriteExpectation>('denied'),
    note: 'raise/ack/resolve are RPC-only',
    drop: 2,
  },

  // ── stock: staff-role gradient — cashier NO, manager/owner YES ────────────
  {
    kind: 'select',
    name: 'ingredients',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows', shop_staff: 'rows' }),
    note: 'stock is management-only; cashier/prep/desk get RLS silence',
    drop: 3,
  },
  {
    kind: 'select',
    name: 'recipe_lines',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows', shop_staff: 'rows' }),
    drop: 3,
  },
  {
    kind: 'select',
    name: 'stock_batches',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows', shop_staff: 'rows' }),
    drop: 3,
  },
  {
    kind: 'select',
    name: 'stock_movements',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows', shop_staff: 'rows' }),
    drop: 3,
  },
  {
    kind: 'write',
    name: 'stock_movements',
    op: 'insert',
    payload: { ingredient_id: NIL_UUID, movement_type: 'goods_in', qty_delta: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: the ledger is append-only via definer functions exclusively',
    drop: 3,
  },
  {
    kind: 'write',
    name: 'stock_movements',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 3,
  },
  {
    kind: 'select',
    name: 'manager_alerts',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    drop: 3,
  },
  {
    kind: 'write',
    name: 'manager_alerts',
    op: 'update',
    payload: { acknowledged_at: FUTURE },
    expect: ex<WriteExpectation>('denied'),
    note: 'acknowledge via app.acknowledge_alert only',
    drop: 3,
  },

  // ── day sessions / degraded bookkeeping / outbox ──────────────────────────
  {
    kind: 'select',
    name: 'day_sessions',
    // 0106: the desk reads the day row to say "the trading day is not open".
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      shop_staff: 'rows',
    }),
    drop: 2,
  },
  {
    kind: 'write',
    name: 'day_sessions',
    op: 'update',
    payload: { notes: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'open/close are RPC-only; the stamped close is immutable from clients',
    drop: 2,
  },
  {
    kind: 'select',
    name: 'device_heartbeats',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    drop: 3,
  },
  {
    kind: 'select',
    name: 'sync_replays',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }), // 0400 (F-27): no branch column, the owner's alone
    drop: 3,
  },
  {
    kind: 'select',
    name: 'notification_outbox',
    expect: ex<SelectExpectation>('denied'),
    note: 'CRITICAL: nobody reads the push outbox — service role only (payloads name other guests)',
    drop: 3,
  },
  {
    kind: 'write',
    name: 'notification_outbox',
    op: 'insert',
    payload: { profile_id: NIL_UUID, kind: 'booking_confirmed', payload: {} },
    expect: ex<WriteExpectation>('denied'),
    drop: 3,
  },

  // ── RPCs: admin guards ────────────────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'upsert_menu_item',
    args: { p_category_id: NIL_UUID, p_name_en: 'x', p_name_ar: 'س' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'menu editor is manager/owner; nil category then fails CATEGORY_NOT_FOUND',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'generate_table_token',
    args: { p_table_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'rotate_table_token',
    args: { p_table_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'rotation is owner-ONLY (manager stays guarded)',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'open_day',
    args: { p_opening_float_iqd: -1 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'negative float fails INVALID_FLOAT past the guard — no side effect',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'reopen_day',
    args: { p_pin: MANAGER_PIN, p_reason: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      branch_b_manager: 'execute',
    }),
    note: '0468: an empty reason fails REASON_REQUIRED past the guard and before any grant is spent — no side effect',
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'close_day',
    args: { p_cash_counted_iqd: -1 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'receive_delivery',
    args: { p_lines: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'record_production',
    args: { p_ingredient_id: NIL_UUID, p_qty: -1 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'acknowledge_alert',
    args: { p_alert_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 3,
  },

  // ── RPCs: till guards (cashier allowed) ───────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'open_tab',
    args: { p_table_id: NIL_UUID },
    expect: CASHIER_DESK_UP,
    note: 'nil table fails NO_OPEN_DAY/TABLE_NOT_FOUND past the guard — no side effect',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'till_add_items',
    args: { p_tab_id: NIL_UUID, p_items: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'order_set_delivery',
    args: { p_order_id: NIL_UUID, p_service: 'pickup' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0352: a nil order is ORDER_NOT_FOUND past the guard — no side effect',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'settle_tab',
    args: { p_tab_id: NIL_UUID, p_method: 'cash' },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'prep can SEE tabs/orders but can NOT settle; the court desk can (0106)',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'split_evenly',
    args: { p_tab_id: NIL_UUID, p_n: 2 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'apply_discount',
    args: {
      p_tab_id: NIL_UUID,
      p_kind: 'discount_percent',
      p_value: 100,
      // 0115: the helper proves the PIN to verify_manager_pin BEFORE the call, so
      // a placeholder PIN never reaches the role guard (PIN_INVALID for everyone).
      p_pin: MANAGER_PIN,
      p_reason_code: '',
    },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: 'empty reason fails REASON_REQUIRED before the PIN is ever checked',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'refund',
    args: { p_payment_id: NIL_UUID, p_amount_iqd: 1, p_pin: MANAGER_PIN, p_reason_code: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'cashiers can NOT refund (manager/owner only); the helper proves the PIN first (0115), then the role guard, then the reason check',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'record_waste',
    args: { p_ingredient_id: NIL_UUID, p_qty: 1, p_reason_code: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: 'the ONE cashier stock path; prep/desk stay guarded',
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'ack_waiter_call',
    args: { p_call_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      waiter: 'execute', branch_b_manager: 'execute',
    }),
    drop: 2,
  },

  // ── RPCs: guest guards ────────────────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'open_table_session',
    args: { p_token: 'not-a-real-token' },
    expect: ex<RpcExpectation>('execute', { anon: 'guarded' }),
    note: 'the single anon-granted RPC; anon (no auth.uid) hits AUTH_REQUIRED, others fail TOKEN_INVALID',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'create_guest_order',
    args: { p_items: [] },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: 'without a live table session EVERY caller stops at SESSION_EXPIRED — no principal orders sessionless',
    drop: 2,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'raise_waiter_call',
    args: { p_reason: 'water' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: 'same session guard as guest ordering',
    drop: 2,
  },

  // ── RPCs: degraded / sync / outbox ────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'heartbeat',
    args: { p_device_id: 'PROBE-RLS' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      prep: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      waiter: 'execute', head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute', marketing: 'execute', dev: 'execute', branch_b_manager: 'execute',
    }),
    note: 'staff devices only; PROBE device id never flips degraded mode',
    drop: 3,
  },
  // app.log_replay: dropped in 0114 (S5) — sync_replays is written only by the
  // replay edge function as the service role; no client-callable rule remains.
  {
    kind: 'rpc',
    schema: 'app',
    name: 'venue_mode',
    args: {},
    expect: ex<RpcExpectation>('execute'),
    note: 'public degraded/horizon poll (numbers only)',
    drop: 3,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'claim_due_notifications',
    args: { p_limit: 1 },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL: outbox claim is service-role only — no client EXECUTE at all',
    drop: 3,
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // DROP 4 — cafe rebuild (0027–0034): menu extensions / reveals / settings /
  // tables+storage / telegram / analytics. Probe rows: helpers.
  // ensureCafeProbeDataDrop4 (ee57 prefix, called by ensureCafeProbeData).
  // ═══════════════════════════════════════════════════════════════════════════

  // ── cafe settings: base table staff-only, public view for everyone ────────
  {
    kind: 'select',
    name: 'cafe_settings',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    note: 'private keys (telegram_*, analytics_*) never leave manager/owner',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'cafe_settings_public',
    expect: ex<SelectExpectation>('rows'),
    note: 'the ONLY settings surface for anon / guests / the till (is_public rows only)',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'cafe_settings',
    op: 'update',
    payload: { value: true },
    expect: ex<WriteExpectation>('denied'),
    note: 'writes are app.set_cafe_setting-only for everyone',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'cafe_settings',
    op: 'insert',
    payload: { key: 'rls_probe_key', value: true, is_public: false },
    expect: ex<WriteExpectation>('denied'),
    drop: 4,
  },

  // ── menu extensions ───────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'modifier_reveals',
    expect: ex<SelectExpectation>('rows'),
    note: 'conditional-group links are public menu structure (ids only)',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'modifier_reveals',
    op: 'insert',
    payload: { modifier_id: NIL_UUID, group_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'app.set_modifier_reveals is the only writer (depth invariant)',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'menu_item_costs',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    note: 'CRITICAL: unit cost is management-only; cashier/prep/guests get RLS silence (spec deviation: cost lives in its own table, not a menu_items column)',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'menu_item_costs',
    op: 'update',
    payload: { cost_iqd: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: 'app.set_item_cost only',
    drop: 4,
  },

  // ── telegram ──────────────────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'telegram_outbox',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    note: 'operator Telegram page lists deliveries; nobody else',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'telegram_outbox',
    op: 'insert',
    payload: { kind: 'test', chat_id: '-1', payload: {} },
    expect: ex<WriteExpectation>('denied'),
    note: 'enqueue is internal (app.enqueue_telegram) — no client insert',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'telegram_actions',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    drop: 4,
  },
  {
    kind: 'write',
    name: 'telegram_actions',
    op: 'insert',
    payload: { action: 'o:seen', ref_id: NIL_UUID, tg_user_id: 1, tg_first_name: 'x', result: 'applied' },
    expect: ex<WriteExpectation>('denied'),
    note: 'the tap ledger is written only by app.telegram_apply_action (service role)',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'telegram_staff',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }), // 0400 (F-27): no branch column, the owner's alone
    note: '0039 allowlist: who may drive the bot, and who may void from it',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'telegram_staff',
    op: 'insert',
    payload: { tg_user_id: 999001, staff_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'RPC-only (app.set_telegram_staff, owner) — a client insert would be a self-grant',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'telegram_chats',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }), // 0400 (F-27): no branch column, the owner's alone
    note: '0091 detected groups: the operator picks the staff group from these',
    drop: 7,
  },
  {
    kind: 'write',
    name: 'telegram_chats',
    op: 'insert',
    payload: { chat_id: '-570092', type: 'group', bot_status: 'member' },
    expect: ex<WriteExpectation>('denied'),
    note: 'written only by telegram-callback (service role) — a client insert could plant a group the owner then picks',
    drop: 7,
  },

  // ── analytics LLM tables: owner reads only, RPC-only writes ───────────────
  {
    kind: 'select',
    name: 'analytics_insights',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: 'owner-only (manager included in the silence)',
    drop: 4,
  },
  {
    kind: 'write',
    name: 'analytics_insights',
    op: 'insert',
    payload: { range_from: '2001-01-01', range_to: '2001-01-02', insights: [] },
    expect: ex<WriteExpectation>('denied'),
    note: 'app.save_analytics_insights only',
    drop: 4,
  },
  {
    kind: 'select',
    name: 'analytics_patterns',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    drop: 4,
  },
  {
    kind: 'select',
    name: 'analytics_insight_rejections',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    drop: 4,
  },
  {
    kind: 'write',
    name: 'analytics_insight_rejections',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    note: 'unreject is app.unreject_insight only (owner, audited)',
    drop: 4,
  },

  // ── RPCs: manager|owner admin guards ──────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_cafe_setting',
    args: { p_key: 'hero_mode', p_value: 'not-a-mode' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'content key: manager may write; the bogus enum value fails INVALID_SETTING_VALUE past the guard — nothing stored',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_modifier_reveals',
    args: { p_modifier_id: NIL_UUID, p_group_ids: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil modifier fails MODIFIER_NOT_FOUND past the guard',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_item_photo',
    args: { p_item_id: NIL_UUID, p_photo_path: 'items/probe/x.webp' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'valid path, nil item -> ITEM_NOT_FOUND past the guard',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_item_sold_out',
    args: { p_item_id: NIL_UUID, p_sold_out: true },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_item_cost',
    args: { p_item_id: NIL_UUID, p_cost_iqd: 1 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_table_bell',
    args: { p_table_id: NIL_UUID, p_enabled: false },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil table fails TABLE_NOT_FOUND past the guard',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'upsert_cafe_table',
    args: { p_table_number: '   ' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'blank number fails INVALID_TABLE_NUMBER past the guard — no side effect',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'table_qr_tokens',
    args: {},
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'QR export is manager|owner (0014 tier); one audit row per successful call',
    drop: 4,
  },

  // ── RPCs: owner-only ──────────────────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'telegram_send_test',
    args: {},
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'owner-ONLY (manager guarded); owner then hits TELEGRAM_NOT_CONFIGURED or enqueues a test row',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'analytics_daily_sales',
    args: { p_from: '2001-01-02', p_to: '2001-01-01' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'every analytics_* surface is owner-only; inverted range fails INVALID_RANGE past the guard',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'save_analytics_insights',
    args: {
      p_range_from: '2001-01-01',
      p_range_to: '2001-01-02',
      p_compare_basis: 'not-a-basis',
      p_locale: 'ar',
      p_insights: [],
    },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'bogus basis fails INVALID_ARGUMENT past the guard — nothing stored',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'reject_insight',
    args: { p_text: '!!! ... ???' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', owner: 'execute' }),
    note: 'text with no letters/digits fails INVALID_ARGUMENT past the guard — nothing stored',
    drop: 4,
  },

  // ── RPCs: service-role only (edge functions) ──────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'claim_due_telegram',
    args: { p_limit: 1 },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL: the Telegram outbox claim has no client EXECUTE at all',
    drop: 4,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'telegram_apply_action',
    args: { p_action: 'o:seen', p_ref_id: NIL_UUID, p_actor: { tg_user_id: 1 } },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL: the callback write-back is service-role only — a client could otherwise move tickets unguarded',
    drop: 4,
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // DROP 5 — 0065 customers (customer_notes / customer_flags + desk RPCs).
  // Probe rows: helpers.ensureCustomerProbeData (ee57 prefix, one note + one
  // flag on a probe guest profile).
  // ═══════════════════════════════════════════════════════════════════════════

  // ── customer_notes: STAFF ONLY. Spec 06.9 "never rendered on any guest-
  //    facing surface" — a booking guest and a café guest are `authenticated`
  //    and get RLS silence; prep has no customer surface. Writes RPC-only. ──
  {
    kind: 'select',
    name: 'customer_notes',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'rows',
    }),
    note: 'CRITICAL: staff-only notes — guest_account / guest_anon_session must read ZERO rows',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'customer_notes',
    op: 'insert',
    payload: { customer_id: NIL_UUID, body: 'x', author_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'notes are written only through app.add_customer_note / edit_customer_note',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'customer_notes',
    op: 'update',
    payload: { body: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'an edit must stamp edited_at/edited_by and be audited — RPC-only for every principal',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'customer_notes',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 5,
  },

  // ── customer_flags: same wall as notes ──────────────────────────────────
  {
    kind: 'select',
    name: 'customer_flags',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'rows',
    }),
    note: 'flags surface wherever the customer appears on STAFF screens; never to guests',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'customer_flags',
    op: 'insert',
    payload: { customer_id: NIL_UUID, type: 'vip', created_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'flags are replaced only through app.set_customer_flags',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'customer_flags',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 5,
  },

  // ── RPCs: desk reads (cashier included), desk writes (cashier excluded) ──
  {
    kind: 'rpc',
    schema: 'app',
    name: 'customer_search',
    args: { p_query: 'zz' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'search is court_desk|cashier|manager|owner; guests are refused before the query is read',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'customer_directory',
    args: { p_limit: 1 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'the Customers list (0148) is court_desk|cashier|manager|owner, the same roles as customer_search',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'customer_record',
    args: { p_customer_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil customer fails CUSTOMER_NOT_FOUND past the guard',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'add_customer_note',
    args: { p_customer_id: NIL_UUID, p_body: 'x' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'cashier reads notes but does not write them; nil customer fails CUSTOMER_NOT_FOUND past the guard',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'edit_customer_note',
    args: { p_note_id: NIL_UUID, p_body: 'x' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil note fails NOTE_NOT_FOUND past the guard',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_customer_flags',
    args: { p_customer_id: NIL_UUID, p_flags: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil customer fails CUSTOMER_NOT_FOUND past the guard — nothing replaced',
    drop: 5,
  },

  // ── RPCs: service-role only (desk-customer-create edge function) ─────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'find_customer_by_phone',
    args: { p_phone: '0000000' },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL: the digits-only phone lookup has no client EXECUTE — it would otherwise be a phone-to-account oracle',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'desk_register_customer',
    args: {
      p_customer_id: NIL_UUID,
      p_full_name: 'x',
      p_phone: '0000000',
      p_preferred_lang: 'en',
      p_actor_id: NIL_UUID,
    },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL: profile registration is service-role only (the edge function names the actor)',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'desk_complete_customer',
    args: { p_customer_id: NIL_UUID, p_phone: '0000000', p_actor_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: 'CRITICAL (0448): adding the number to a name-only customer is service-role only, like the registration',
    drop: 5,
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // DROP 5 — 0066 reservation series (reservation_series, reservations.series_id).
  // Probe row: the runner plants one reservation_series row beside its probe
  // reservation (belongs to no guest).
  // ═══════════════════════════════════════════════════════════════════════════

  // ── reservation_series: staff read (cashier included: the till charges to a
  //    booking), the owning guest reads own; writes RPC-only for everyone ───
  {
    kind: 'select',
    name: 'reservation_series',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
    }),
    note: 'probe series belongs to no guest: guests get RLS silence; prep has no booking surface',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'reservation_series',
    op: 'insert',
    payload: {
      court_id: NIL_UUID,
      pattern: 'weekly',
      start_time: '10:00',
      duration_min: 60,
      starts_on: '2001-01-01',
      ends_on: '2001-01-01',
      guest_name: 'x',
    },
    expect: ex<WriteExpectation>('denied'),
    note: 'CRITICAL: a series exists only via app.create_series (-> staff_create_reservation)',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'reservation_series',
    op: 'update',
    payload: { cancelled_at: FUTURE },
    expect: ex<WriteExpectation>('denied'),
    note: 'cancel is app.cancel_series only (reason required, audited per row)',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'reservations',
    op: 'update',
    payload: { series_id: null },
    expect: ex<WriteExpectation>('denied'),
    note: 'series membership is stamped inside app.create_series only',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'preview_series',
    args: {
      p_court_id: NIL_UUID,
      p_pattern: 'weekly',
      p_weekdays: null,
      p_start_time: '10:00',
      p_duration_min: 60,
      p_starts_on: '2001-01-01',
      p_ends_on: '2001-01-01',
    },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'read-only desk surface; nil court fails COURT_NOT_FOUND past the guard',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'create_series',
    args: {
      p_court_id: NIL_UUID,
      p_pattern: 'weekly',
      p_weekdays: null,
      p_start_time: '10:00',
      p_duration_min: 60,
      p_starts_on: '2001-01-01',
      p_ends_on: '2001-01-01',
      p_guest_name: 'x',
    },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil court fails COURT_NOT_FOUND past the guard — nothing written, no lock taken',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'series_detail',
    args: { p_series_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note:
      'ownership-guarded like cancel_reservation: any ACCOUNT may ask and gets SERIES_NOT_FOUND ' +
      'for a series it does not own; an anonymous cafe session has no account (ACCOUNT_REQUIRED)',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'cancel_series',
    args: { p_series_id: NIL_UUID, p_scope: 'future', p_reason_code: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'empty reason fails REASON_REQUIRED past the guard — no side effect',
    drop: 5,
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // DROP 5 — 0067 promotions (promotions, promotion_redemptions,
  // tab_adjustments.promotion_id). Probe rows: helpers.ensurePromotionProbeData
  // — promotion ee57…701 is DISABLED so it can never reach a real tab.
  // ═══════════════════════════════════════════════════════════════════════════
  {
    kind: 'select',
    name: 'promotions',
    expect: ex<SelectExpectation>('rows', {
      anon: 'denied',
      guest_account: 'silence',
      guest_anon_session: 'silence',
      // 0212 (MV2) promotions_staff_read: staff read their own branches'
      // promotions and chain-wide ones (venue_id NULL). Every promotion in the
      // probe data runs at venue A, so another branch's manager sees none.
      // multi-venue-slices makes a promotion chain-wide and puts it back at
      // venue A when it ends, so no chain-wide row outlives that file.
      branch_b_manager: 'silence',
    }),
    note: 'every staff role reads its branch\'s promotions and chain-wide ones (the till needs names); guests never do in phase 1',
    drop: 5,
  },
  {
    kind: 'select',
    name: 'promotion_redemptions',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
    }),
    note: 'money surface: same audience as tab_adjustments',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotions',
    op: 'insert',
    payload: { name_en: 'x', name_ar: 'س', type: 'percent', value: 10, created_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'RPC-only: app.upsert_promotion',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotions',
    op: 'update',
    payload: { enabled: false },
    expect: ex<WriteExpectation>('denied'),
    note: 'RPC-only: app.set_promotion_enabled — and no delete exists anywhere (06.26)',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotions',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotion_redemptions',
    op: 'insert',
    payload: {
      promotion_id: NIL_UUID,
      tab_id: NIL_UUID,
      adjustment_id: NIL_UUID,
      amount_iqd: 1,
      redeemed_by: NIL_UUID,
    },
    expect: ex<WriteExpectation>('denied'),
    note: 'written only by app.apply_best_promotion',
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotion_redemptions',
    op: 'update',
    payload: { amount_iqd: 1 },
    expect: ex<WriteExpectation>('denied'),
    drop: 5,
  },
  {
    kind: 'write',
    name: 'promotion_redemptions',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'upsert_promotion',
    args: {},
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'the guard admits manager|owner; since price_promo (#57) a manager is refused PRICE_VIA_PROTOCOL past it on every save (a promotion is proposed through a price or promotion change), the owner fails NAME_REQUIRED on empty args — no side effect',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_promotion_enabled',
    args: { p_id: NIL_UUID, p_enabled: false },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil id fails PROMOTION_NOT_FOUND past the guard; since price_promo (#57) a manager\'s switch-on of a promotion that is off is PRICE_VIA_PROTOCOL, a switch-off passes',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'generate_promo_code',
    args: { p_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'the owner fails PROMOTION_NOT_FOUND on a nil id past the guard; since price_promo (#57) a manager is refused PRICE_VIA_PROTOCOL past it (a code travels in the change\'s record)',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'eligible_promotions',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'till roles only (prep/desk guarded); nil tab fails TAB_NOT_FOUND past the guard',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'apply_best_promotion',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'cashier+ apply; nil tab fails TAB_NOT_FOUND past the guard — nothing written',
    drop: 5,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'send_test_push',
    args: {},
    expect: ex<RpcExpectation>('execute', {
      anon: 'denied',
    }),
    note:
      '0070 self-service: takes NO arguments, so the caller cannot name a profile — it can only ever ' +
      'enqueue for auth.uid(). Every signed-in principal reaches the body and stops at NO_PUSH_TOKEN ' +
      '(no Expo token on a test profile), which is business validation, not a role guard. anon has no ' +
      'grant at all. The security property under test is that there is no reachable path to another ' +
      "person's device.",
    drop: 5,
  },
  // ── drop 6 · 0072 staff requests · 0073 marketing · 0074 court delete ───────
  //
  // Eleven RPCs granted to `authenticated` landed on 2026-09-07 with no rule
  // here and no registry entry — the same gap migration 0070 left the day
  // before. Every one carries a role guard on its FIRST line, and check:authz
  // probes all of them as a real anonymous guest, so what these rules add is the
  // per-ROLE shape: which staff tier may call each, asserted rather than assumed.
  // Arguments are chosen to fail AFTER the guard and BEFORE any write.
  {
    kind: 'rpc',
    schema: 'app',
    name: 'submit_staff_request',
    args: { p_kind: '__not_a_kind__' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      prep: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      waiter: 'execute', head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute', marketing: 'execute', dev: 'execute', branch_b_manager: 'execute',
    }),
    note: 'any staff may ask; guests refused by staff_role() is null. Bad kind fails BAD_KIND past the guard — nothing inserted',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'withdraw_staff_request',
    args: { p_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      prep: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      waiter: 'execute', head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute', marketing: 'execute', dev: 'execute', branch_b_manager: 'execute',
    }),
    note: 'own request only; nil id fails past the guard',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'staff_requests_page',
    args: {},
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      cashier: 'execute',
      prep: 'execute',
      court_desk: 'execute',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      waiter: 'execute', head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute', marketing: 'execute', dev: 'execute', branch_b_manager: 'execute',
    }),
    note: 'read-only; a guest cannot list staff requests at all',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'decide_staff_request',
    args: { p_id: NIL_UUID, p_approve: false },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      owner: 'execute',
    }),
    note: 'OWNER ONLY — approving leave or an advance is not a manager power; nil id fails past the guard',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'delete_court',
    args: { p_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'nil id fails past the guard — no court is removed',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'marketing_overview',
    args: {},
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      owner: 'execute',
    }),
    note: 'owner-only read',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'marketing_audience_reach',
    args: { p_rule: {} },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'counts an audience; returns a number, never guest identifiers',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'marketing_campaign_performance',
    args: { p_campaign: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      manager: 'execute',
      owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'read-only; nil campaign returns nothing',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'save_marketing_audience',
    args: { p_id: NIL_UUID, p_name_en: '', p_name_ar: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      owner: 'execute',
    }),
    note: 'owner-only write; blank names fail NAME_REQUIRED before the insert/update',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'save_marketing_campaign',
    args: { p_id: NIL_UUID, p_name_en: '', p_name_ar: '', p_channel: '' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      owner: 'execute',
    }),
    note: 'owner-only write; blank names fail past the guard before anything is written',
    drop: 6,
  },
  {
    kind: 'rpc',
    schema: 'app',
    name: 'set_campaign_status',
    args: { p_id: NIL_UUID, p_status: '__not_a_status__' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',
      owner: 'execute',
    }),
    note: 'owner-only; bad status fails BAD_STATUS before the campaign is even looked up',
    drop: 6,
  },

  // ── account deletion (0077) ───────────────────────────────────────────────
  {
    kind: 'rpc',
    schema: 'app',
    name: 'delete_my_account',
    // NO p_confirm. That is deliberate and load-bearing: this matrix EXECUTES
    // every rule as all eight principals, so a rule carrying the confirmation
    // token would delete the suite's own guest_account on every run. Without it
    // the call stops at CONFIRMATION_REQUIRED — past the guard layer, which is
    // exactly what 'execute' asserts, and short of doing anything.
    args: {},
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied',              // no EXECUTE grant to anon
      guest_account: 'execute',    // a real account gets as far as the confirmation
    }),
    note:
      'A cafe guest holds `authenticated` exactly as staff do, so the guards ARE ' +
      'the boundary: an anonymous session has no account to delete ' +
      '(ACCOUNT_REQUIRED) and a staff member is deactivated rather than deleted ' +
      '(FORBIDDEN — staff.id -> auth.users is ON DELETE RESTRICT, so without the ' +
      'guard the call would reach the delete and fail there with a raw 23503).',
    drop: 6,
  },
  // ══════════════════════════════════════════════════════════════════════════
  // DROP 7 — Phase 3 authorization sweep (SEC-12).
  //
  // Closes the gap §07 named: 67 granted RPCs had no realistic-argument rule,
  // so the ONLY thing asserting them was check-rpc-authz.mjs, which calls
  // everything with NULL as a single anonymous principal. That proves ROLE and
  // nothing else. These rules run the same functions as all eight principals
  // with arguments shaped to fail AFTER the guard.
  //
  // THE ARGUMENTS ARE THE SAFETY MECHANISM. Every principal expected to
  // 'execute' really does call the function, so each rule below is built to die
  // on a lookup or a validation check BEFORE anything is written — a NIL_UUID
  // foreign key, a blank name, a min>max range, an inverted date range. Every
  // one was read out of the function body first; they are not guesses.
  //
  // Guards, read from the live catalog 2026-09-07:
  //   app.analytics_guard()      -> is_staff('owner')
  //   app.reports_guard(true)    -> is_staff('owner')
  //   app.reports_guard(false)   -> is_staff('manager','owner')
  //
  // TWO ARE DELIBERATELY NOT COVERED, and this is the reason:
  //
  //   verify_manager_pin, verify_own_pin — the PIN limiter is 5 failures per
  //     CALLER per 5 minutes, in one shared app.pin_attempts table. Probing
  //     them as five staff principals every run would collide with the suites
  //     that assert on that limiter: hardening.test.ts drives `prep` to lockout
  //     and asserts `court_desk` is NOT collateral damage, and idle-lock.test.ts
  //     drives `owner` to lockout. hardening.test.ts:228 already names this
  //     coupling. Both RPCs are covered there, deliberately and in more depth
  //     than a matrix row could manage.
  //
  //   (start_count was a third until wave 5: it now takes p_location, and
  //     'matrix-never' fails INVALID_ARGUMENT past the guard. Its row is in
  //     the wave-5 lane S block.)
  // ══════════════════════════════════════════════════════════════════════════

  // ── owner only: the analytics family (app.analytics_guard) ────────────────
  { kind: 'rpc', schema: 'app', name: 'analytics_best_sellers', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_bought_together', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_hourly', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_item_margins', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_menu_snapshot', args: {}, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_price_bands', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_promo', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'analytics_sold_items', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },

  // ── owner only: the Courts analytics family (0093, app.analytics_guard) ──
  // DROP 8. Same guard, same prologue; p_court_id is optional and unknown
  // ids yield empty sections, so the date pair alone is a safe probe.
  { kind: 'rpc', schema: 'app', name: 'analytics_courts_cafe', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  { kind: 'rpc', schema: 'app', name: 'analytics_courts_demand', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  { kind: 'rpc', schema: 'app', name: 'analytics_courts_endings', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  { kind: 'rpc', schema: 'app', name: 'analytics_courts_guests', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  { kind: 'rpc', schema: 'app', name: 'analytics_courts_summary', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  // 0346: the shop block of the Courts tab, same guard and prologue.
  { kind: 'rpc', schema: 'app', name: 'analytics_shop', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 8 },
  {
    kind: 'rpc', schema: 'app', name: 'save_analytics_patterns',
    // Inverted range -> INVALID_RANGE, so owner never reaches the INSERT.
    args: { p_range_from: DAY_TO, p_range_to: DAY_FROM, p_locale: 'en', p_patterns: [] },
    expect: OWNER_ONLY, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'unreject_insight', args: { p_id: NIL_UUID }, expect: OWNER_ONLY, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'llm_usage_summary',
    // 0079/SEC-29. Spend is the owner's business and nobody else's — a manager
    // reading the model bill learns the venue's cost base.
    args: {}, expect: OWNER_ONLY, drop: 7,
  },

  // ── owner only: staff administration ──────────────────────────────────────
  { kind: 'rpc', schema: 'app', name: 'clear_staff_pin', args: { p_staff_id: NIL_UUID }, expect: OWNER_ONLY, drop: 7 },
  {
    // 0086/SEC-13. Releases a staff member locked out by five failed PIN
    // attempts. MANAGER_UP, not OWNER_ONLY: the lockout happens mid-service and
    // the owner is not always on the floor — an unclearable lock is why the
    // shift lead ends up sharing a PIN, which is the outcome the whole PIN
    // regime exists to prevent. It is audited, which is what makes delegating
    // it safe. Probed with NIL_UUID: every principal that passes the role guard
    // then meets STAFF_NOT_FOUND, which counts as 'execute'.
    kind: 'rpc', schema: 'app', name: 'clear_pin_lockout',
    args: { p_staff_id: NIL_UUID }, expect: MANAGER_UP, drop: 8,
  },
  { kind: 'rpc', schema: 'app', name: 'rename_staff', args: { p_staff_id: NIL_UUID, p_display_name: 'matrix probe' }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'set_staff_active', args: { p_staff_id: NIL_UUID, p_active: false }, expect: OWNER_ONLY, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'set_staff_role',
    // p_role must be a REAL staff_role: an unknown label fails at argument
    // coercion, before the function body, so no principal would reach the guard
    // and every 'guarded' expectation here would silently stop meaning anything.
    args: { p_staff_id: NIL_UUID, p_role: 'cashier' },
    expect: OWNER_ONLY, drop: 7,
  },
  {
    // 0345: probed with NIL_UUID, so every principal past the owner guard meets
    // STAFF_NOT_FOUND and nothing is written.
    kind: 'rpc', schema: 'app', name: 'set_staff_access',
    args: { p_staff_id: NIL_UUID, p_extra_roles: ['court_desk'], p_blocked_areas: [] },
    expect: OWNER_ONLY, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'set_telegram_staff', args: { p_tg_user_id: 1, p_staff_id: NIL_UUID }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'retry_telegram_outbox', args: { p_id: 9_999_999_999 }, expect: OWNER_ONLY, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'set_venue_details',
    // The timezone is not an editable key -> INVALID_ARGUMENT before anything
    // is written. A valid patch here would rewrite the live venue on every run.
    args: { p_patch: { timezone: 'UTC' } }, expect: OWNER_ONLY, drop: 7,
  },

  // ── owner only: the money-facing reports (app.reports_guard(true)) ────────
  { kind: 'rpc', schema: 'app', name: 'panel_headline', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_revenue', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: OWNER_ONLY, drop: 7 },

  // ── manager + owner: reports and the audit trail (reports_guard(false)) ───
  { kind: 'rpc', schema: 'app', name: 'audit_log_page', args: { p_from: TS_FROM, p_to: TS_TO }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'ops_overview', args: {}, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_cafe', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_courts', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP, drop: 7 },
  // An unknown report -> INVALID_ARGUMENT after the guard (0103).
  { kind: 'rpc', schema: 'app', name: 'report_compare', args: { p_report: '__nope__', p_from: DAY_FROM, p_to: DAY_TO, p_compare: 'previousPeriod' }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_drill', args: { p_figure: '__not_a_figure__', p_key: 'x', p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_staff_activity', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'report_stock', args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'list_staff', args: {}, expect: MANAGER_UP, drop: 7 },

  // ── manager + owner: menu, courts, stock and venue configuration ──────────
  { kind: 'rpc', schema: 'app', name: 'finalize_count', args: { p_count_id: NIL_UUID }, expect: { ...MANAGER_UP, shop_staff: 'execute' }, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'link_item_modifier_group', args: { p_item_id: NIL_UUID, p_group_id: NIL_UUID }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'reorder_courts', args: { p_ids: [NIL_UUID] }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'reorder_menu_categories', args: { p_ids: [NIL_UUID] }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'reorder_menu_items', args: { p_ids: [NIL_UUID] }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'reorder_modifiers', args: { p_ids: [NIL_UUID] }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'set_addon_suggestions', args: { p_item_id: NIL_UUID, p_suggested_item_ids: [] }, expect: MANAGER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'set_cafe_settings',
    // A JSON ARRAY, not an object -> INVALID_SETTINGS before anything is saved.
    args: { p_settings: [] }, expect: MANAGER_UP, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'set_category_photo', args: { p_category_id: NIL_UUID, p_photo_path: 'matrix/probe.png' }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'set_item_availability', args: { p_item_id: NIL_UUID, p_available: false }, expect: MANAGER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'set_opening_hours',
    // Array, not object -> INVALID_HOURS. Passing nothing would UPDATE venue_settings.
    args: { p_opening_hours: [] }, expect: MANAGER_UP, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'set_recipe', args: { p_target: '__not_a_target__', p_target_id: NIL_UUID, p_lines: [] }, expect: MANAGER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'set_waiter_call_cooldown',
    // Below the 30-second floor -> INVALID_COOLDOWN. A VALID number here would
    // rewrite the live venue setting on every run of the suite.
    args: { p_seconds: 1 }, expect: MANAGER_UP, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'upsert_court', args: { p_name_en: '', p_name_ar: '', p_indoor: true }, expect: MANAGER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_ingredient',
    // Blank names -> NAME_REQUIRED. p_unit must still be a REAL stock_unit or
    // the call dies at coercion and never reaches the guard.
    args: { p_name_en: '', p_name_ar: '', p_unit: 'g' }, expect: MANAGER_UP, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'upsert_menu_category', args: { p_name_en: 'x', p_name_ar: 'x', p_tax_group_id: NIL_UUID }, expect: MANAGER_UP, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'upsert_modifier', args: { p_group_id: NIL_UUID, p_name_en: 'x', p_name_ar: 'x' }, expect: MANAGER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_modifier_group',
    // min > max -> INVALID_SELECT_RANGE; this one has no foreign key to miss on.
    args: { p_name_en: 'x', p_name_ar: 'x', p_min_select: 5, p_max_select: 1 },
    expect: MANAGER_UP, drop: 7,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_rate_rule',
    // A named court that does not exist -> COURT_NOT_FOUND. Leaving p_court_id
    // null would make it a VENUE-WIDE rule and it would be created for real.
    args: {
      p_name: 'matrix probe', p_days_of_week: [1], p_start_time: '10:00', p_end_time: '11:00',
      p_prices: {}, p_court_id: NIL_UUID,
    },
    note: 'the owner fails COURT_NOT_FOUND past the guard; since price_promo (#57) a manager is refused PRICE_VIA_PROTOCOL past it on every save (a court rate changes through a rate change)',
    expect: MANAGER_UP, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'upsert_variant', args: { p_item_id: NIL_UUID, p_name_en: 'x', p_name_ar: 'x', p_price_iqd: 1000 }, expect: MANAGER_UP, drop: 7 },

  // ── cashier + manager + owner: the till surface ───────────────────────────
  { kind: 'rpc', schema: 'app', name: 'merge_tabs', args: { p_donor_tab_id: NIL_UUID, p_survivor_tab_id: NIL_UUID }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' }, drop: 7 },
  // Nil tab stops at NO_OPEN_DAY/TAB_NOT_FOUND past the guard — nothing is voided.
  // The reason is mandatory (0100), so it is supplied here: without it every
  // allowed role would stop at REASON_REQUIRED and the row would prove nothing
  // about the guard it exists to test.
  { kind: 'rpc', schema: 'app', name: 'cancel_tab', args: { p_tab_id: NIL_UUID, p_reason_code: 'matrix' }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' }, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'override_price',
    // The CORRECT manager PIN on purpose. A wrong one writes a failed row to
    // app.pin_attempts, and five of those in five minutes lock that caller out
    // of every PIN path — which is shared state the hardening and idle-lock
    // suites assert on. A successful check writes success=true and counts
    // toward nothing. The NIL line id then stops it at ITEM_NOT_FOUND.
    args: { p_order_item_id: NIL_UUID, p_new_unit_price_iqd: 1000, p_pin: MANAGER_PIN, p_reason_code: 'matrix' },
    expect: { ...CASHIER_UP, shop_staff: 'execute' }, drop: 7,
  },
  {
    kind: 'rpc', schema: 'app', name: 'record_drawer_open',
    args: { p_reason_code: '' }, // REASON_REQUIRED — nothing is recorded
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' }, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'resolve_waiter_call', args: { p_call_id: NIL_UUID }, expect: { ...CASHIER_UP, waiter: 'execute' }, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'split_by_item', args: { p_tab_id: NIL_UUID, p_groups: [] }, expect: CASHIER_UP, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'void_after_send',
    args: { p_order_item_id: NIL_UUID, p_pin: MANAGER_PIN, p_reason_code: 'matrix' },
    expect: CASHIER_UP, drop: 7,
  },
  {
    kind: 'rpc', schema: 'app', name: 'write_off_expired',
    args: { p_batch_id: NIL_UUID, p_pin: MANAGER_PIN, p_reason_code: 'expired' },
    expect: CASHIER_UP, drop: 7,
  },

  // ── ownership-guarded, not role-guarded ───────────────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'release_hold',
    args: { p_reservation_id: NIL_UUID },
    // An ACCOUNT is required, exactly as for hold_slot (0048/C1): an anonymous
    // cafe session has no profiles row and is turned away with ACCOUNT_REQUIRED.
    // Everyone else passes the guard and stops at HOLD_NOT_FOUND; ownership
    // itself is proved by hold-release.test.ts with two real accounts.
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    drop: 7,
  },

  // ── tell-me-about-myself helpers: no role guard, and none needed ──────────
  // Each answers only about the CALLER, or about data that is public before any
  // identity exists. They are listed in check-rpc-authz's PUBLIC_BY_DESIGN; these
  // rows are what proves the claim across all eight principals rather than one.
  { kind: 'rpc', schema: 'app', name: 'is_media_path', args: { p: 'menu-media/x.png' }, expect: SELF_ANON_OK, drop: 7 },
  {
    kind: 'rpc', schema: 'app', name: 'is_staff',
    // VARIADIC roles staff_role[]. PostgREST needs the array under its real
    // parameter name — an empty body 404s with PGRST202 ("without parameters")
    // and would read as un-probed rather than as covered.
    args: { roles: ['owner'] },
    expect: SELF_ANON_OK, drop: 7,
  },
  { kind: 'rpc', schema: 'app', name: 'menu_availability', args: {}, expect: SELF_ANON_OK, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'staff_role', args: {}, expect: SELF_ANON_OK, drop: 7 },
  {
    // 0087/SEC-34. Self-answering, like staff_role beside it: no argument, so
    // every principal may call it and each learns one boolean about itself.
    // anon and both guest shapes get a plain `false` rather than a refusal —
    // there is nothing to refuse when the answer is about the caller.
    kind: 'rpc', schema: 'app', name: 'has_own_pin',
    args: {}, expect: SELF_ANON_OK, drop: 8,
  },
  { kind: 'rpc', schema: 'app', name: 'is_own_session', args: { p_session_id: NIL_UUID }, expect: SELF_AUTHED, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'item_active_groups', args: { p_item_id: NIL_UUID, p_chosen_modifier_ids: [] }, expect: SELF_AUTHED, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'order_is_callers', args: { p_order_id: NIL_UUID }, expect: SELF_AUTHED, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'tab_is_callers', args: { p_tab_id: NIL_UUID }, expect: SELF_AUTHED, drop: 7 },
  { kind: 'rpc', schema: 'app', name: 'verify_table_token', args: { p_token: 'not-a-real-token' }, expect: SELF_AUTHED, drop: 7 },

  // ── 0105: staff breaks with cover ─────────────────────────────────────────
  // Every staff role takes breaks (a prep cook has a rail-less screen, but the
  // RPC does not know that), so the guard is "active staff", not a role tier.
  // The arguments are chosen to fail BEFORE the PIN check for every principal:
  // start_break refuses an empty station id, end_break and cover_station find
  // no open break. A PIN comparison here would write pin_attempts rows under
  // five principals every run and collide with the limiter suites.
  {
    kind: 'rpc', schema: 'app', name: 'break_status',
    args: { p_device_id: 'TILL-MATRIX' }, expect: STAFF_ANY, drop: 9,
  },
  {
    kind: 'rpc', schema: 'app', name: 'start_break',
    args: { p_pin: '000000', p_device_id: '' }, expect: STAFF_ANY, drop: 9,
  },
  {
    kind: 'rpc', schema: 'app', name: 'end_break',
    args: { p_pin: '000000', p_device_id: 'TILL-MATRIX' }, expect: STAFF_ANY, drop: 9,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cover_station',
    args: { p_staff_id: NIL_UUID, p_pin: '000000', p_device_id: 'TILL-MATRIX' }, expect: STAFF_ANY, drop: 9,
  },
  // Assigning cover is a floor matter: manager and owner, not owner alone.
  {
    kind: 'rpc', schema: 'app', name: 'set_station_staff',
    args: { p_staff_id: NIL_UUID, p_station_ids: [] }, expect: MANAGER_UP, drop: 9,
  },

  // ── 0106: the court desk takes court payment ─────────────────────────────
  // Nil ids stop every allowed principal past the guard with nothing written:
  // settle_zero_tab at NO_OPEN_DAY/TAB_NOT_FOUND (the reason is supplied so it
  // is not REASON_REQUIRED that answers), booking_bill at RESERVATION_NOT_FOUND,
  // booking_bill_states on an empty list, unpaid_played_bookings on a day that
  // does not exist.
  {
    kind: 'rpc', schema: 'app', name: 'settle_zero_tab',
    args: { p_tab_id: NIL_UUID, p_reason_code: 'matrix' }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' }, drop: 10,
  },
  { kind: 'rpc', schema: 'app', name: 'booking_bill', args: { p_reservation_id: NIL_UUID }, expect: CASHIER_DESK_UP, drop: 10 },
  { kind: 'rpc', schema: 'app', name: 'booking_bill_states', args: { p_reservation_ids: [] }, expect: CASHIER_DESK_UP, drop: 10 },
  { kind: 'rpc', schema: 'app', name: 'unpaid_played_bookings', args: { p_day_session_id: NIL_UUID }, expect: MANAGER_UP, drop: 10 },

  // ── 0108–0112: the assistant ─────────────────────────────────────────────
  // Owner-only by decision (plan §12 DECIDE 5) until 0475 gave a manager the
  // same calls, held to their own chats, branches and pages (what they read is
  // pinned in assistant-manager.test.ts). Nil ids and an unknown tool
  // name stop the owner past the guard with nothing written: CONVERSATION_NOT_FOUND,
  // ASSISTANT_UNKNOWN_TOOL / ASSISTANT_NOT_COUNTABLE, JOB_NOT_FOUND; search,
  // pricing and the meter are pure reads.
  {
    kind: 'rpc', schema: 'app', name: 'assistant_archive_conversation',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_set_scopes',
    args: { p_id: NIL_UUID, p_scopes: ['howto'] }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_run_tool',
    args: { p_tool: 'matrix_probe', p_args: {} }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_count',
    args: { p_tool: 'matrix_probe', p_args: {} }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_search',
    args: { p_query: 'matrix probe', p_embedding: null, p_kinds: null, p_limit: 1 }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'llm_price_micros',
    args: { p_model: 'matrix', p_input: 0, p_cache_write: 0, p_cache_read: 0, p_output: 0 }, expect: OWNER_ONLY, drop: 11,
  },
  { kind: 'rpc', schema: 'app', name: 'assistant_usage', args: {}, expect: MANAGER_UP, drop: 11 },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_job_cancel',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP, drop: 11,
  },
  // 0140: the model switch. A nil chat id stops the owner at NOT_FOUND; an
  // unpriced model name at ASSISTANT_MODEL_NOT_PRICED; the list is a pure read.
  { kind: 'rpc', schema: 'app', name: 'assistant_models', args: {}, expect: MANAGER_UP, drop: 11 },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_set_model',
    args: { p_id: NIL_UUID, p_model: null }, expect: MANAGER_UP, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_set_default_model',
    args: { p_model: 'matrix-probe-model' }, expect: OWNER_ONLY, drop: 11,
  },
  // 0149: the monthly cap. A negative figure stops the owner at
  // INVALID_ARGUMENT, so the probe writes nothing.
  {
    kind: 'rpc', schema: 'app', name: 'assistant_set_monthly_cap',
    args: { p_cap_micros: -1 }, expect: OWNER_ONLY, drop: 11,
  },
  // 0141: analytics components. An unknown key stops the owner at
  // COMPONENT_NOT_FOUND; an empty tool list at INVALID_ARGUMENT; nothing written.
  {
    kind: 'rpc', schema: 'app', name: 'analytics_component',
    args: { p_key: 'matrix_probe_component', p_params: {} }, expect: OWNER_ONLY, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_pin_component',
    args: { p_key: 'matrix_probe_component', p_question: 'probe', p_tools: [], p_output_schema: { type: 'object' }, p_default_params: {} },
    expect: OWNER_ONLY, drop: 11,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_archive_component',
    args: { p_key: 'matrix_probe_component' }, expect: OWNER_ONLY, drop: 11,
  },

  // ── drop 12 · Phase 2 milestone 0 (criticals) ───────────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'phone_digits',
    args: { p_phone: '٠٧٧٠ ١٢٣ ٤٥٦٧' },
    expect: ex<RpcExpectation>('execute'),
    note: '0116/S7: pure text folding, granted to anon+authenticated because the profiles_phone_format CHECK evaluates it as the writing role',
    drop: 12,
  },
  {
    kind: 'rpc', schema: 'app', name: 'retire_device',
    args: { p_device_id: 'PROBE-RLS-NEVER' }, expect: OWNER_ONLY,
    note: '0118/C2: owner ends a stale till hold on degraded mode; an unknown id fails DEVICE_NOT_FOUND past the guard',
    drop: 12,
  },

  // ── drop 13 · Phase 2 milestone 1 slice 1 (multi-venue foundation) ─────────
  // Only ONE venue is active while this file runs; venue B lives and dies
  // inside tests/multi-venue.test.ts. Cross-venue isolation is proved there,
  // with two real B principals — this declarative loop selects with no filter
  // and could not tell A's rows from B's.
  {
    kind: 'select',
    name: 'venues',
    note: '0122: the venue list is public — the guest menu and the booking app name the venue before any identity exists, so venues_read admits everyone while is_active',
    expect: ex<SelectExpectation>('rows'),
    drop: 13,
  },
  {
    kind: 'select',
    name: 'staff_venues',
    note: '0123/0139: granted to authenticated only. A staffer reads their own membership (staff_venues_read_own); manager/owner read the rows of THEIR venues (staff_venues_read_mgmt, venue-scoped since 0139; the owner holds every active venue); a guest sees nothing rather than an error',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows', prep: 'rows', court_desk: 'rows', manager: 'rows', owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows', branch_b_manager: 'rows',
    }),
    drop: 13,
  },
  {
    kind: 'select',
    name: 'stations',
    note: '0124/0139: the device registry is staff-only and venue-scoped (stations_read_staff, venue conjunct since 0139). ensureStationProbe plants TILL-PROBE-A at venue A so the five staff have a row to see',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows', prep: 'rows', court_desk: 'rows', manager: 'rows', owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows',
    }),
    drop: 13,
  },
  {
    kind: 'write',
    name: 'venues',
    op: 'insert',
    payload: { id: NIL_UUID, slug: 'matrix-probe', name_en: 'Matrix probe', name_ar: 'فحص المصفوفة' },
    note: '0122: venues are migration-written. A second ACTIVE venue before slice 3 makes every guest insert raise VENUE_REQUIRED, so no client may create one',
    expect: ex<WriteExpectation>('denied'),
    drop: 13,
  },
  {
    kind: 'write',
    name: 'staff_venues',
    op: 'insert',
    payload: { staff_id: NIL_UUID, venue_id: VENUE_A, role: 'cashier' },
    note: '0123: membership is written by the staff trigger and by app.register_staff, never by a client — granting yourself a venue is granting yourself its data',
    expect: ex<WriteExpectation>('denied'),
    drop: 13,
  },
  {
    kind: 'write',
    name: 'staff_venues',
    op: 'update',
    payload: { role: 'owner' },
    note: '0123: the same argument for the role column — an editable membership row is a role escalation',
    expect: ex<WriteExpectation>('denied'),
    drop: 13,
  },
  {
    kind: 'write',
    name: 'stations',
    op: 'insert',
    payload: { id: 'MATRIX-PROBE-NEVER', venue_id: VENUE_A, is_till: false },
    note: '0124/0130/0229: a station is registered on purpose through app.register_station (a heartbeat never registers one since 0229), which checks the branch and audits it; a direct insert would file a device wherever it liked',
    expect: ex<WriteExpectation>('denied'),
    drop: 13,
  },
  // The venue resolvers. Every one is granted to anon as well as authenticated
  // (0125/0123/0137): each is named by a column default, a policy or a CHECK,
  // and those evaluate as the WRITING role — the 0121 trap. None of them
  // answers about anything but the caller's own context. 0228 withdrew
  // current_venue and current_venue_or_default from anon: no anon role writes
  // a table directly, and both answered too much to anyone.
  {
    kind: 'rpc', schema: 'app', name: 'current_venue',
    note: '0125: resolves station -> single membership -> single active venue, else raises VENUE_REQUIRED. A refusal is still an execute: it is a business answer, not a permission one. 0228: not anon (every guest insert runs in a definer body; step (1) answered station-id probes)',
    args: { p_station_id: null }, expect: SELF_AUTHED, drop: 13,
  },
  {
    kind: 'rpc', schema: 'app', name: 'current_venue_or_default',
    note: '0125: the cron/service_role shape — falls back to the default venue rather than raising, and is the default on the eight D tables. 0228: not anon (it handed the default branch to anyone)',
    args: {}, expect: SELF_AUTHED, drop: 13,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_venue_ids',
    note: '0123: the caller\'s own active memberships (every active venue for an owner). A guest gets an empty array, not a refusal',
    args: {}, expect: SELF_ANON_OK, drop: 13,
  },
  {
    kind: 'rpc', schema: 'app', name: 'is_staff_at',
    // VARIADIC roles staff_role[] after a named argument — same shape as the
    // is_staff rule in drop 7: PostgREST needs the array under its real name.
    note: '0123/0139: "is the caller one of these roles AT this venue". Called by no policy in slice 1 (0136 scopes on staff_venue_ids()); kept for slice 2 per-venue roles. 0139 revoked anon: it is authenticated-only',
    args: { p_venue: VENUE_A, roles: ['owner'] }, expect: SELF_AUTHED, drop: 13,
  },
  {
    kind: 'rpc', schema: 'app', name: 'is_degraded',
    note: '0137: the per-venue overload. The zero-arg form (drop 1) delegates through current_venue_or_default so the pre-identity guest menu can never be made to raise',
    args: { p_venue: VENUE_A }, expect: SELF_ANON_OK, drop: 13,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_mode',
    note: '0137: the per-venue overload of the mode banner the guest app polls before sign-in',
    args: { p_venue: VENUE_A }, expect: SELF_ANON_OK, drop: 13,
  },

  // ── drop 14 · Phase 2 item 5 (Touch Shop, 0143–0146) ──────────────────────
  {
    kind: 'select',
    name: 'suppliers',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows', shop_staff: 'rows' }),
    note: '0144: suppliers are management data, venue-scoped like ingredients; the till never reads them',
    drop: 14,
  },
  {
    kind: 'write',
    name: 'suppliers',
    op: 'insert',
    payload: { venue_id: VENUE_A, name: 'MATRIX-PROBE-NEVER' },
    note: '0144: written only through app.upsert_supplier (duplicate-spelling check, audit)',
    expect: ex<WriteExpectation>('denied'),
    drop: 14,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_category_kind',
    args: { p_id: NIL_UUID, p_kind: 'shop' }, expect: MANAGER_UP,
    note: '0145: cafe <-> shop on an empty section; an unknown id fails CATEGORY_NOT_FOUND past the guard',
    drop: 14,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_supplier',
    args: { p_name: '' }, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0145: a blank name fails INVALID_ARGUMENT past the guard',
    drop: 14,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_retail_variant',
    args: { p_item_id: NIL_UUID, p_name_en: 'x', p_name_ar: 'x', p_price_iqd: 1 }, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0145: variant + its own retail stock row in one transaction; an unknown item fails ITEM_NOT_FOUND past the guard',
    drop: 14,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_reservations',
    args: { p_reservation_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    note:
      '0150: ownership-guarded like cancel_reservation, but it FILTERS rather than raising \u2014 any ' +
      'account may ask and gets back only rows whose guest_id is its own, so an id it does not own ' +
      'returns the empty set. anon holds no grant at all.',
    drop: 15,
  },

  // ── terms consent (0153) ──────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'profiles',
    columns: 'terms_version, terms_accepted_at',
    expect: ex<SelectExpectation>('rows', { anon: 'denied', guest_anon_session: 'silence' }),
    note: '0153: the app gate reads the caller’s own acceptance; same row visibility as the other profile columns',
    drop: 16,
  },
  {
    kind: 'write',
    name: 'profiles',
    op: 'update',
    payload: { terms_version: '2000-01-01', terms_accepted_at: '2000-01-01T00:00:00Z' },
    expect: ex<WriteExpectation>('denied'),
    note: '0153: no UPDATE grant on the consent columns — app.accept_terms is the only write path, so the timestamp is the server’s',
    drop: 16,
  },
  {
    kind: 'rpc', schema: 'app', name: 'accept_terms',
    // No p_version: every principal that passes the guard stops at
    // VERSION_INVALID, so the matrix never records an acceptance.
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note:
      '0153: any account may accept for itself; an anonymous café session has no profile and is ' +
      'refused with ACCOUNT_REQUIRED. anon holds no grant.',
    drop: 16,
  },

  // ── work photos (staff_media_bucket, build-contracts §2.3) ──────────────────
  {
    kind: 'select',
    name: 'staff_media_uploads',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note:
      'upload slots: each staff member reads only the slots minted for them (uploader = auth.uid()), ' +
      'and none of the matrix principals holds one while it runs; a guest sees nothing. ' +
      'tests/staff-media.test.ts proves the own-row read with real slots',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'staff_media_uploads',
    op: 'insert',
    payload: { path: 'matrix-probe-never', venue_id: VENUE_A, folder: 'steps', uploader: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'slots are minted only by app.staff_media_slot, which checks the venue and the hourly limit',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_media_slot',
    args: { p_venue_id: VENUE_A, p_folder: 'matrix-never', p_ext: 'jpg' }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue; an unknown folder fails INVALID_ARGUMENT past the guard, so no slot is minted',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'is_staff_media_path',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: 'pure text, never raises; granted to anon because the staff-media storage policies evaluate it as the reading role',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_media_venue',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: 'pure text: NULL for a name that is not a staff-media path; policy-evaluated, hence the anon grant',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_media_folder',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: 'pure text: NULL for a name that is not a staff-media path; policy-evaluated, hence the anon grant',
    drop: 17,
  },

  // ── ingredient names for the staff phone (staff_ingredient_options, §2.5) ──
  {
    kind: 'rpc', schema: 'app', name: 'staff_ingredient_options',
    args: { p_venue_id: VENUE_A, p_query: 'matrix-never' }, expect: { ...MANAGER_UP, head_barista: 'execute', barista: 'execute', head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note:
      'the bar and kitchen family, the driver and MGMT (the new roles are not in this matrix: ' +
      'tests/staff-ingredient-options.test.ts); names, unit, kind and pack size only, no cost',
    drop: 17,
  },

  // ── protocol engine (protocols_engine_tables / _rpcs, §2.6, §2.7) ─────────
  // Select rules for the two template tables only: the seed gives MGMT rows to
  // read. The run-side tables have no probe row here, so their reads (MGMT
  // rows, everyone else silence) are proven in tests/protocols-roles.test.ts
  // against a probe run; every one of the seven refuses a client write.
  {
    kind: 'select',
    name: 'protocol_templates',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    note: 'MGMT at the venue; everyone else reads protocols through the definer RPCs',
    drop: 17,
  },
  {
    kind: 'select',
    name: 'protocol_template_steps',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', manager: 'rows', owner: 'rows' }),
    note: 'MGMT at the venue, by exists on the template',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_templates',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC (start_protocol, submit_step, save_protocol_template, …)',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_template_steps',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_template_items',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_runs',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_run_steps',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_submissions',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'protocol_run_items',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: definer RPCs only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'start_protocol',
    args: { p_kind: 'price_promo' }, expect: { ...MANAGER_UP, marketing: 'execute' },
    note:
      'starters by kind (product_release adds the heads, price_promo marketing; not in this matrix); ' +
      'no title and no first record, so a caller past the guard stops at TEXT_REQUIRED or RECORD_INVALID',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'submit_step',
    args: { p_run_step_id: NIL_UUID, p_record: {} }, expect: STAFF_ANY,
    note: 'any active staff member; then who may act on the step. An unknown step is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_step',
    args: { p_submission_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the sender only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decide_step',
    args: { p_submission_id: NIL_UUID, p_decision: 'approve' }, expect: STAFF_ANY,
    note: 'any active staff member; then the step’s decider (NOT_DECIDER), never on their own submission',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'skip_step',
    args: { p_run_step_id: NIL_UUID, p_note: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then the step’s decider, on an optional step',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tick_run_item',
    args: { p_item_id: NIL_UUID, p_done: true }, expect: STAFF_ANY,
    note: 'any active staff member; then who may act on the open step',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_protocol',
    args: { p_run_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the starter, before any decision',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'stop_protocol',
    args: { p_run_id: NIL_UUID, p_note: 'matrix' }, expect: MANAGER_UP,
    note: 'MGMT at the run’s venue',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_schedule',
    args: { p_run_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then who may act on the terminal step',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'edit_run_items',
    args: { p_run_step_id: NIL_UUID, p_items: [] }, expect: OWNER_ONLY,
    note: 'the owner’s per-run edit (Q11)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_run_step',
    args: { p_run_id: NIL_UUID, p_after_run_step_id: NIL_UUID, p_step: {} }, expect: OWNER_ONLY,
    note: 'the owner’s per-run edit (Q11)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_protocol_template',
    args: { p_template_id: NIL_UUID, p_expected_version: 1, p_name_en: 'x', p_name_ar: 'x', p_steps: [] },
    expect: OWNER_ONLY,
    note: 'How it works is the owner’s',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocol_template_detail',
    args: { p_template_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the template’s venue',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocols_overview',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: the Protocols cards',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocol_runs_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue (MGMT every run, others the runs they are in); an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocol_run_detail',
    args: { p_run_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; MGMT or involved, else PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocol_step_detail',
    args: { p_run_step_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; MGMT or involved, else PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_protocol_work',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: their To do, waiting, decided and to decide',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'protocols_waiting_count',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: the badge counts',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_media_is_evidence',
    args: { p_name: 'items/matrix/probe.webp' }, expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    note:
      'the staff_media_delete policy\'s helper (0240): answers false for a name that is not evidence, never ' +
      'raises; authenticated only, as the policy is. Which photos are evidence is tests/scan-hardening.test.ts',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_media_visible',
    args: { p_name: 'items/matrix/probe.webp' }, expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    note:
      'the staff_media_read policy\'s helper (re-issued here from 0159): answers false, never raises, so a ' +
      'menu-media name passes through; authenticated only, as the policy is. Who reads a claimed photo is ' +
      'tests/protocols-engine-flow.test.ts',
    drop: 17,
  },

  // ── staff-page DB, lane C (checklists, shopping_purchases, staff_production,
  //    marketing_staff; build-contracts §2.14-§2.17) ────────────────────────
  // Every new table refuses a client write. Their reads (MGMT rows, a driver's
  // own purchases, everyone else silence) are proven against rolled-back probe
  // rows in tests/{checklists,shopping-purchases,staff-production,
  // marketing-staff}.test.ts: this matrix has no probe row in them. Driver,
  // marketing and the bar and kitchen family are not among the eight
  // principals; their cases live in those files too.
  // checklists (§2.14)
  {
    kind: 'write',
    name: 'checklist_templates',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'checklist_template_items',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'checklist_runs',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'checklist_run_items',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_checklists_today',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: their own role\'s lists for today (opens a list that has lines)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'mark_checklist_item',
    args: { p_item_id: NIL_UUID, p_done: true, p_photo_path: null }, expect: STAFF_ANY,
    note: 'any active staff member; then the list\'s role or MGMT. An unknown line is CHECKLIST_NOT_FOUND. Since checklist_photos the four-argument signature (p_photo_path); a three-argument call still resolves (tests/checklist-photos.test.ts)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'checklist_board',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: every list and its day',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_checklist_template',
    args: { p_venue_id: VENUE_A, p_role: 'prep', p_slot: 'open', p_expected_version: 0, p_name_en: 'x',
            p_name_ar: 'x', p_items: [] },
    expect: OWNER_ONLY,
    note: 'the owner writes the lists; prep is refused INVALID_ROLE past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'checklist_day_state',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: day close\'s checklist warning',
    drop: 17,
  },
  // shopping_purchases (§2.15)
  {
    kind: 'write',
    name: 'shopping_items',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'purchases',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'purchase_lines',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'shopping_list',
    args: { p_venue_id: VENUE_A, p_status: 'matrix-never' }, expect: { ...MANAGER_UP, head_barista: 'execute', barista: 'execute', head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the bar and kitchen family, the driver and MGMT (not in this matrix: tests/shopping-purchases.test.ts); an unknown status fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_shopping_item',
    args: { p_venue_id: VENUE_A, p_ingredient_id: null, p_label: null, p_qty: 1, p_unit: 'pc' },
    expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head barista, the head chef and MGMT; since shopping_head_approval (#66) the chef too, whose line waits as pending for the head chef\'s OK (tests/shopping-head-approval.test.ts); no ingredient and no label stops at SHOPPING_LABEL_REQUIRED',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_shopping_item',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the requester or MGMT. An unknown line is SHOPPING_ITEM_NOT_OPEN',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'record_purchase',
    args: { p_venue_id: VENUE_A, p_lines: [], p_total_iqd: 0, p_shop: null, p_receipt_path: null },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'the driver and MGMT; no lines stops at INVALID_ARGUMENT',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_purchases',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'the driver (own purchases) and MGMT (every purchase)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'purchases_to_receive',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: Goods in\'s "Bought by the driver"',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'receive_purchase',
    args: { p_purchase_id: NIL_UUID, p_lines: [] }, expect: MANAGER_UP,
    note: 'MGMT at the purchase\'s venue; an unknown purchase is PURCHASE_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'acknowledge_purchase_line',
    args: { p_line_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the purchase\'s venue; an unknown line is PURCHASE_NOT_FOUND',
    drop: 17,
  },
  // staff_production (§2.16)
  {
    kind: 'rpc', schema: 'app', name: 'record_batch',
    args: { p_ingredient_id: NIL_UUID, p_qty: 1, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head chef, the chef and MGMT (the chefs: tests/staff-production.test.ts); an unknown ingredient is INGREDIENT_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'production_today',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head chef, the chef and MGMT: what to make, no cost',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'production_log_today',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head chef, the chef and MGMT: made today, no cost',
    drop: 17,
  },
  // marketing_staff (§2.17). Marketing is not among the eight principals, so
  // its own RPCs refuse all of them (tests/marketing-staff.test.ts runs it).
  {
    kind: 'write',
    name: 'marketing_notes',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'suggest_campaign',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: 'marketing at the venue only; the owner saves campaigns through save_marketing_campaign',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_campaign_drafts',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: 'marketing at the venue only: its own suggestions',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_suggestions',
    args: { p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: 'the owner: which campaigns came from marketing',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_marketing_note',
    args: { p_venue_id: VENUE_A, p_subject_kind: 'item', p_subject_id: NIL_UUID, p_body: 'matrix' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: 'marketing at the venue only: its own take',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_notes_for',
    args: { p_subject_kind: 'item', p_subject_id: NIL_UUID }, expect: { ...MANAGER_UP, marketing: 'execute' },
    note: 'MGMT and marketing at the subject\'s venue; an unknown subject is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_marketing_notes',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: 'marketing at the venue only: its own notes',
    drop: 17,
  },

  // ── tournaments and hiring, lane F (event_court_blocks, hiring, §2.11,
  // §2.12). The driver and marketing are not among the eight principals:
  // their refusals are in tests/{event-court-blocks,hiring}.test.ts, and so
  // are hiring_candidates' reads (MGMT rows, everyone else silence), proven
  // against a probe run. ─────────────────────────────────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'block_courts_for_event',
    args: { p_run_id: NIL_UUID, p_blocks: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: 'the court desk and MGMT at the run\'s venue, while the courts step is open; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_context',
    args: { p_run_step_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the actor of the courts or marketing step, or MGMT (NOT_STEP_ACTOR). An unknown step is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_court_holds',
    args: { p_run_id: NIL_UUID }, expect: STAFF_ANY,
    note: '0471: MGMT at the run\'s venue, and whoever started the run: courts held and what is in the way',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_feasibility',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue: bookings and guests in the plan\'s windows',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'hiring_candidates',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: save_hiring_candidate and delete_hiring_candidate only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'hiring_candidates',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue: candidate names and phones; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_hiring_candidate',
    args: { p_run_id: NIL_UUID, p_candidate: {} }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue, while the interviews step is open; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delete_hiring_candidate',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue, while the interviews step is open; an unknown candidate is CANDIDATE_NOT_FOUND',
    drop: 17,
  },

  // ── product release, lane E (product_release, release_post_launch, §2.9,
  // §2.10). The heads, the barista, the chef, the driver and marketing are not
  // among the eight principals: their cases, the service-role functions'
  // refusals and the tables' MGMT-only reads (no probe row here) are in
  // tests/{product-release,release-post-launch,release-review,protocol-action}.test.ts.
  // upsert_menu_item and upsert_variant keep their rows above: the release
  // rules raise past the guard. ────────────────────────────────────────────
  {
    kind: 'write',
    name: 'release_ideas',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: submit_release_idea, withdraw_release_idea, decline_release_idea and the start hook only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'release_notes',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: add_release_note only',
    drop: 17,
  },
  {
    kind: 'write',
    name: 'release_reviews',
    op: 'insert',
    payload: { run_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: release_review_save, service role only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'submit_release_idea',
    args: { p_record: {}, p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', barista: 'execute', chef: 'execute' }),
    note: 'the barista and the chef (chef assistant) at the venue only (#65); every principal here is refused',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_release_idea',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the author only. An unknown idea is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decline_release_idea',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then the head of the idea\'s team or MGMT. An unknown idea is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_ideas_to_review',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head barista, the head chef and MGMT at the venue (the heads: tests/product-release.test.ts)',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_release_ideas',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', barista: 'execute', chef: 'execute' }),
    note: 'the barista and the chef at the venue only: their own ideas',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_readiness',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_cost',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue: cost to make each size; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_test_context',
    args: { p_run_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the test step\'s assignee or MGMT, no cost. An unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_notes_for_me',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: new items in their 30-day note window',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_notes_for_item',
    args: { p_menu_item_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member at the item\'s venue; an item no release launched is ITEM_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_release_note',
    args: { p_menu_item_id: NIL_UUID, p_body: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member at the item\'s venue, in its 30-day window; an unknown item is ITEM_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'release_review',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue only (#54): the starter and every other role are FORBIDDEN; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },

  // ── price and promotion changes, lane F (price_promo, §2.13). Marketing and
  // the driver are not among the eight principals: marketing's targets (every
  // kind but shop_launch) and both refusals are in tests/price-promo.test.ts,
  // as are the manager locks. upsert_variant, upsert_modifier,
  // upsert_promotion, set_promotion_enabled, generate_promo_code,
  // upsert_rate_rule and set_cafe_setting keep their rows above: each lock
  // raises past the guard. ─────────────────────────────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'price_promo_targets',
    args: { p_change: 'price', p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, marketing: 'execute', branch_b_manager: 'guarded' },
    note: 'manager, marketing and owner at the venue (shop_launch: MGMT only): list prices, rules and discounts, no cost and no sales',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'price_promo_numbers',
    args: { p_run_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the run\'s venue: cost, margin and 30-day sales of a change\'s targets; an unknown run is PROTOCOL_NOT_FOUND',
    drop: 17,
  },

  // ── role extras, lane J (build-contracts §2.24). staff_push_keys and
  // staff_media_folders grant no new RPC, so they have no rows here. Every
  // new table refuses a client write; their reads (MGMT rows, everyone else
  // silence) are proven against rolled-back probe rows in each lane file's
  // read_* cases: this matrix has no probe row in them. The heads, the
  // barista, the chef, the driver and marketing are not among the eight
  // principals; their cases live in those files too. ──────────────────────
  // teachings (§2.24.3)
  {
    kind: 'write',
    name: 'teachings',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: save_teaching and archive_teaching only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_teaching',
    args: { p_title: '', p_body: '', p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', branch_b_manager: 'guarded' },
    note: 'a new teaching: the head barista and the head chef for their own team (tests/teachings.test.ts), MGMT for either; MGMT with no team stops at INVALID_ARGUMENT (hint team), so nothing is written',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'archive_teaching',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the author or MGMT at its venue. An unknown teaching is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'teachings_for_me',
    args: { p_venue_id: VENUE_A, p_team: 'matrix-never' }, expect: { ...MANAGER_UP, head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the bar and kitchen teams (their own team) and MGMT at the venue; an unknown team fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  // suggestions (§2.24.4)
  {
    kind: 'write',
    name: 'staff_suggestions',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: add_suggestion and mark_suggestion_seen only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_suggestion',
    args: { p_body: '', p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue; an empty body stops at TEXT_REQUIRED, so nothing is written',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_suggestions',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: their own suggestions',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'suggestions_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: every suggestion with its author; an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'mark_suggestion_seen',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then MGMT at the suggestion\'s venue. An unknown suggestion is REF_NOT_FOUND',
    drop: 17,
  },
  // staff_stock_view (§2.24.5)
  {
    kind: 'rpc', schema: 'app', name: 'staff_stock_view',
    args: { p_venue_id: VENUE_A, p_kind: 'matrix-never' },
    expect: { ...MANAGER_UP, waiter: 'execute', head_barista: 'execute', head_chef: 'execute', shop_staff: 'execute', branch_b_manager: 'guarded' },
    note: 'the head barista, the head chef, the waiter and the shop assistant (not in this matrix) and MGMT at the venue: quantities only, no cost; the court desk lost its shop-stock view in 0245; an unknown kind fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  // recipe_view (§2.24.6)
  {
    kind: 'rpc', schema: 'app', name: 'recipe_view',
    args: { p_venue_id: VENUE_A, p_menu_item_id: NIL_UUID }, expect: { ...MANAGER_UP, head_barista: 'execute', barista: 'execute', assistant_barista: 'execute', head_chef: 'execute', chef: 'execute' },
    note: 'the bar and kitchen family (not in this matrix) and MGMT: ingredient names, no quantity; an unknown item is REF_NOT_FOUND',
    drop: 17,
  },
  // recipe_change_requests (§2.24.7)
  {
    kind: 'write',
    name: 'recipe_change_requests',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: request_recipe_change, withdraw_recipe_change and decide_recipe_change only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'request_recipe_change',
    args: { p_target: 'variant', p_target_id: NIL_UUID, p_ops: [], p_venue_id: VENUE_A },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', head_barista: 'execute', head_chef: 'execute' }),
    note: 'the head barista and the head chef at the venue only (#71); every principal here is refused',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_recipe_change',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the requester only. An unknown request is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decide_recipe_change',
    args: { p_id: NIL_UUID, p_approve: false }, expect: STAFF_ANY,
    note: 'any active staff member; then the owner at the request\'s venue, never on their own request. An unknown request is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'recipe_changes_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue (the manager reads, the owner decides); an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_recipe_changes',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', head_barista: 'execute', head_chef: 'execute' }),
    note: 'the head barista and the head chef at the venue only: their own requests, no current quantity',
    drop: 17,
  },
  // shopping_head_approval (§2.24.9). add_shopping_item keeps its row above:
  // the chef it admits is not among the eight principals.
  {
    kind: 'rpc', schema: 'app', name: 'decide_shopping_item',
    args: { p_id: NIL_UUID, p_approve: false }, expect: STAFF_ANY,
    note: 'any active staff member; then the head chef or MGMT at the line\'s venue. An unknown line is SHOPPING_ITEM_NOT_OPEN',
    drop: 17,
  },
  // purchase_delivery_confirm (§2.24.10)
  {
    kind: 'rpc', schema: 'app', name: 'confirm_purchase_delivery',
    args: { p_purchase_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the purchase\'s buyer or MGMT at its venue. An unknown purchase is PURCHASE_NOT_FOUND',
    drop: 17,
  },
  // marketing_requests (§2.24.11). Marketing is not among the eight
  // principals: its answer, its page and its results are in
  // tests/marketing-requests.test.ts.
  {
    kind: 'write',
    name: 'marketing_requests',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: add_marketing_request, withdraw_marketing_request and answer_marketing_request only',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_marketing_request',
    args: { p_title: '', p_body: '', p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'the manager and the owner at the venue (0249; was any staff but marketing); an empty title stops at TEXT_REQUIRED, so nothing is written',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_marketing_request',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the requester only. An unknown request is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'answer_marketing_request',
    args: { p_id: NIL_UUID, p_outcome: 'done', p_answer: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then marketing at the request\'s venue. An unknown request is REF_NOT_FOUND',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_marketing_requests',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, marketing: 'guarded', branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue except marketing: their own requests',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_requests_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...MANAGER_UP, marketing: 'execute', branch_b_manager: 'guarded' },
    note: 'marketing and MGMT at the venue; an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 17,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_campaign_results',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, marketing: 'execute', branch_b_manager: 'guarded' },
    note: 'marketing and MGMT at the venue: the venue\'s campaigns with send and redemption counts, no money',
    drop: 17,
  },

  // ── wave 5, lane P: people records (wave5-addendum-2026-09-25 §2.5-§2.7,
  // §2.12). staff_push_keys_wave5 and staff_media_incidents grant no new RPC,
  // so they have no rows here. Every new table refuses a client write, and
  // its reads are proven against rolled-back rows in its own test file: this
  // matrix has no probe row in them. The heads, the bar and kitchen staff,
  // the driver, marketing and the two wave-5 roles are not among the eight
  // principals; their cases live in those files too. ─────────────────────
  // salary_deductions (§2.5): MGMT rows, everyone else silence
  // (salary-deductions.test.ts).
  {
    kind: 'write',
    name: 'salary_deductions',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: propose_deduction, withdraw_deduction, decide_deduction and cancel_deduction only',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deduction_targets',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the head barista and the head chef (their own team, not in this matrix) and MGMT at the venue',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'propose_deduction',
    args: { p_staff_id: NIL_UUID, p_amount_iqd: 0, p_date: DAY_FROM, p_reason: 'matrix', p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the heads (not in this matrix) and MGMT at the venue; an amount of 0 stops at INVALID_AMOUNT before the target check, so nothing is written',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_deduction',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the proposer only. An unknown deduction is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decide_deduction',
    args: { p_id: NIL_UUID, p_approve: true }, expect: OWNER_ONLY,
    note: '0272: the owner only, never on their own proposal or one against themselves. An unknown deduction is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_deduction',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then the owner. An unknown deduction is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deductions_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue; an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deductions_month',
    args: { p_venue_id: VENUE_A, p_month: DAY_FROM }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue: one pay month by person',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_deduction_proposals',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_barista: 'execute', head_chef: 'execute', branch_b_manager: 'guarded' },
    note: 'the heads (not in this matrix) and MGMT at the venue: their own proposals',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_deductions',
    args: { p_venue_id: VENUE_A, p_month: DAY_FROM }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: their own approved and cancelled deductions',
    drop: 18,
  },
  // incident_reports (§2.6): MGMT rows, everyone else silence
  // (incident-reports.test.ts).
  {
    kind: 'write',
    name: 'incident_reports',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: submit_incident, review_incident and redact_incident only',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'submit_incident',
    args: { p_kind: 'matrix-never', p_occurred_at: TS_FROM, p_place: 'cafe', p_description: 'matrix', p_venue_id: VENUE_A },
    expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue; an unknown kind fails INVALID_ARGUMENT past the guard, so nothing is written',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'review_incident',
    args: { p_id: NIL_UUID, p_note: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then MGMT at the report\'s venue, never the reporter. An unknown report is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'redact_incident',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the owner. An unknown report is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_incidents',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member at the venue: their own reports',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'incidents_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the venue; an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 18,
  },
  // marketing_content (§2.7). The two tables are the owners' alone (V4), so a
  // manager gets silence like everyone else; marketing is not among the eight
  // principals (marketing-content.test.ts).
  {
    kind: 'select',
    name: 'marketing_content',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: 'the owners at the venue only (V4, §8 Q14); no content row is seeded, so the owner sees none here either. tests/marketing-content.test.ts proves the owner read and the manager silence against a real item',
    drop: 18,
  },
  {
    kind: 'select',
    name: 'marketing_content_versions',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: 'the owners at the venue only (V4), through the parent row; never a manager',
    drop: 18,
  },
  {
    kind: 'write',
    name: 'marketing_content',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: submit_content, revise_content, withdraw_content and decide_content only',
    drop: 18,
  },
  {
    kind: 'write',
    name: 'marketing_content_versions',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: versions are written by submit_content, revise_content and decide_content',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'submit_content',
    args: { p_title: '', p_channel: 'instagram', p_planned_for: DAY_FROM, p_body: '', p_venue_id: VENUE_A },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: 'marketing at the venue only; every principal here, the manager and the owner included, is refused',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'revise_content',
    args: { p_id: NIL_UUID, p_body: 'matrix' }, expect: STAFF_ANY,
    note: 'any active staff member; then marketing at the item\'s venue. An unknown item is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'withdraw_content',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then marketing at the item\'s venue. An unknown item is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decide_content',
    args: { p_id: NIL_UUID, p_version: 1, p_decision: 'approve' }, expect: STAFF_ANY,
    note: 'any active staff member; then the owner. An unknown item is REF_NOT_FOUND',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'content_page',
    args: { p_venue_id: VENUE_A, p_filter: 'matrix-never' }, expect: { ...OWNER_ONLY, marketing: 'execute' },
    note: 'marketing (not in this matrix) and the owners at the venue, never a manager (§8 Q14); an unknown filter fails INVALID_ARGUMENT past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'content_detail',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then marketing or the owner at the item\'s venue. An unknown item is REF_NOT_FOUND',
    drop: 18,
  },

  // ── wave 5, lane T: till shifts (wave5-addendum-2026-09-25 §2.9, §2.12).
  // SHIFT is the settle_tab list: cashier, court desk, manager, owner. Each
  // call below stops past the guard on an argument or an unknown station, so
  // nothing is written and no PIN attempt is counted. The table is MGMT at the
  // venue; this matrix seeds no shift, so its reads (MGMT rows, everyone else
  // silence, venue B hidden) are proven in till-shifts.test.ts T13. ──────────
  {
    kind: 'write',
    name: 'till_shifts',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: open_till_shift, close_till_shift, close_till_shift_for and close_day only',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'open_till_shift',
    args: { p_opening_float_iqd: 0, p_device_id: 'MATRIX-NEVER' }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'the till, the desk and MGMT; an unregistered station stops at STATION_UNKNOWN, so nothing is written',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'close_till_shift',
    args: { p_till_shift_id: NIL_UUID, p_counted_iqd: -1, p_pin: '000000', p_device_id: 'MATRIX-NEVER' },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'the till, the desk and MGMT; a negative count stops at INVALID_COUNT before the PIN is read, so no attempt is counted',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'close_till_shift_for',
    args: { p_till_shift_id: NIL_UUID, p_counted_iqd: -1, p_device_id: 'MATRIX-NEVER' }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'the till, the desk and MGMT, with a manager-PIN grant; a negative count stops at INVALID_COUNT',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'till_shift_status',
    args: { p_device_id: 'matrix never' }, expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'the till, the desk and MGMT; a malformed station id fails INVALID_STATION past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'till_shift_list',
    args: { p_from: DAY_FROM, p_to: '2026-12-31' }, expect: MANAGER_UP,
    note: 'MGMT at the venue; a range over 62 days fails INVALID_ARGUMENT (hint range) past the guard',
    drop: 18,
  },

  // ── wave 5, lane S: the stores (wave5-addendum-2026-09-25 §2.8, §2.12).
  // stock_transfer_movement grants nothing. Both new tables refuse a client
  // write; their MGMT-only reads are proven against rolled-back moves in
  // stock-transfers.test.ts (this matrix has no probe move). Every RPC below
  // is shaped to stop past its guard on an argument ('matrix-never' as the
  // store or the purpose, an empty line list, a nil id), so nothing is
  // written. The waiter, the heads and the chefs are not among the eight
  // principals: their cases are in the stock-*.test.ts files. ─────────────
  // stock_counts_by_location: start_count now takes p_location, so it has a row at last.
  {
    kind: 'rpc', schema: 'app', name: 'start_count',
    args: { p_location: 'matrix-never', p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, shop_staff: 'execute', branch_b_manager: 'guarded' },
    note: 'MGMT at the venue; an unknown store fails INVALID_ARGUMENT (hint location) before any count is opened',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'submit_stock_count',
    args: { p_location: 'matrix-never', p_lines: [], p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, head_chef: 'execute', chef: 'execute', shop_staff: 'execute', branch_b_manager: 'guarded' },
    note: 'the head chef and the chef (not in this matrix) and MGMT at the venue; an unknown store fails INVALID_ARGUMENT (hint location) past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'discard_count',
    args: { p_count_id: NIL_UUID }, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: 'MGMT at the count\'s venue; an unknown count is COUNT_NOT_FOUND',
    drop: 18,
  },
  // stock_transfers.
  {
    kind: 'write',
    name: 'stock_transfers',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: transfer_stock only',
    drop: 18,
  },
  {
    kind: 'write',
    name: 'stock_transfer_lines',
    op: 'insert',
    payload: { transfer_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: transfer_stock only',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'transfer_stock',
    args: { p_from: 'matrix-never', p_to: 'cafe', p_lines: [], p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, waiter: 'execute', branch_b_manager: 'guarded' },
    note: 'the waiter (not in this matrix) and MGMT at the venue; an unknown store fails INVALID_ARGUMENT (hint location) past the guard',
    drop: 18,
  },
  // stock_logs.
  {
    kind: 'rpc', schema: 'app', name: 'log_stock',
    args: { p_location: 'matrix-never', p_lines: [], p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, head_barista: 'execute', head_chef: 'execute', shop_staff: 'execute', branch_b_manager: 'guarded' },
    note: 'the heads and the shop assistant (not in this matrix), the cashier and MGMT at the venue (the desk until 0245); an unknown store fails INVALID_ARGUMENT (hint location) past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'price_logged_stock',
    args: { p_delivery_id: NIL_UUID, p_lines: [] }, expect: MANAGER_UP,
    note: 'MGMT at the delivery\'s venue; an unknown delivery is REF_NOT_FOUND (hint delivery)',
    drop: 18,
  },
  // stock_store_reads.
  {
    kind: 'rpc', schema: 'app', name: 'stock_pick_list',
    args: { p_purpose: 'matrix-never', p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, waiter: 'execute', head_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute' },
    note: 'LOG, MOVE or COUNT at the venue (of these principals the cashier and MGMT; the desk until 0245); an unknown purpose fails INVALID_ARGUMENT (hint purpose) past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'stock_today',
    args: { p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, waiter: 'execute', head_barista: 'execute', head_chef: 'execute', chef: 'execute', shop_staff: 'execute', branch_b_manager: 'guarded' },
    note: 'LOG, MOVE or COUNT at the venue: a read, each section only for its roles, no cost (the desk until 0245)',
    drop: 18,
  },

  // ── wave 5, lane R: the waiter answers guests' calls (wave5-addendum-2026-09-25
  // §2.1.8, §8 Q3). assistant_barista_waiter_access adds the waiter to the
  // waiter_calls read and to both call RPCs, and gives the RPCs a venue
  // check. The waiter is not among the eight principals, and this matrix has
  // no second venue: his cases, and another venue's call, are in
  // assistant-barista-waiter.test.ts. These rows re-state drop 2's and drop
  // 7's for the eight. ──────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'waiter_calls',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows',
    }),
    note: 'the cashier, the waiter (not in this matrix) and MGMT at the call\'s venue; a guest reads own-session calls only (the probe call is not theirs)',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ack_waiter_call',
    args: { p_call_id: NIL_UUID }, expect: { ...CASHIER_UP, waiter: 'execute' },
    note: 'the cashier, the waiter (not in this matrix) and MGMT; an unknown call, or one at another venue, is CALL_NOT_FOUND past the guard',
    drop: 18,
  },
  {
    kind: 'rpc', schema: 'app', name: 'resolve_waiter_call',
    args: { p_call_id: NIL_UUID }, expect: { ...CASHIER_UP, waiter: 'execute' },
    note: 'the cashier, the waiter (not in this matrix) and MGMT; an unknown call, or one at another venue, is CALL_NOT_FOUND past the guard',
    drop: 18,
  },

  // ── drop 19: multi-venue slice 2 (0207+) ────────────────────────────────
  // platform_settings (0207, MV5): the chain's own settings (currency, the
  // LLM budget and price list, the per-guest hold cap). Any active staff
  // member reads it, like venue_settings; no client writes it.
  {
    kind: 'select',
    name: 'platform_settings',
    expect: ex<SelectExpectation>('silence', {
      anon: 'denied',
      cashier: 'rows',
      prep: 'rows',
      court_desk: 'rows',
      manager: 'rows',
      owner: 'rows',
      // F-67 (real guard / policy outcome):
      waiter: 'rows', head_barista: 'rows', barista: 'rows', assistant_barista: 'rows', head_chef: 'rows', chef: 'rows', shop_staff: 'rows', marketing: 'rows', dev: 'rows', branch_b_manager: 'rows',
    }),
    note: 'the chain row is staff-only; guests reach nothing here',
    drop: 19,
  },
  {
    kind: 'write',
    name: 'platform_settings',
    op: 'update',
    payload: { llm_daily_request_limit: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: assistant_set_default_model and assistant_set_monthly_cap only',
    drop: 19,
  },
  // 0212 (MV2): the owner's chain-wide switch for a promotion. An unknown
  // promotion stops the owner at PROMOTION_NOT_FOUND; nothing written.
  {
    kind: 'rpc', schema: 'app', name: 'set_promotion_venue',
    args: { p_promotion_id: NIL_UUID, p_venue_id: null }, expect: OWNER_ONLY,
    note: 'owner only; an unknown promotion is PROMOTION_NOT_FOUND past the guard',
    drop: 19,
  },
  // 0218: the owner assigns a staff member's branches. An unknown staff id
  // stops the owner at STAFF_NOT_FOUND; nothing written.
  {
    kind: 'rpc', schema: 'app', name: 'set_staff_venues',
    args: { p_staff_id: NIL_UUID, p_venue_ids: [] }, expect: OWNER_ONLY,
    note: 'owner only; an unknown staff member is STAFF_NOT_FOUND past the guard',
    drop: 19,
  },
  // 0222: stations. An empty name stops a manager at INVALID_STATION and an
  // unknown one at STATION_UNKNOWN; nothing written.
  {
    kind: 'rpc', schema: 'app', name: 'register_station',
    args: { p_id: '', p_venue_id: 'c0000000-0000-4000-8000-000000000001', p_mode: 'till' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'manager or owner at the branch; an empty name is INVALID_STATION past the guard',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'retire_station',
    args: { p_id: 'MATRIX-NEVER' }, expect: MANAGER_UP,
    note: 'manager or owner; an unknown station is STATION_UNKNOWN past the guard',
    drop: 19,
  },
  // 0223: "Open a new branch". Every probe stops past the guard with nothing written.
  {
    kind: 'rpc', schema: 'app', name: 'create_branch',
    args: { p_source_venue: NIL_UUID, p_slug: 'x', p_name_en: 'x', p_name_ar: 'x' }, expect: OWNER_ONLY,
    note: 'owner only; an unknown source is VENUE_NOT_FOUND past the guard',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'branch_readiness',
    args: { p_venue: 'c0000000-0000-4000-8000-000000000001' }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'manager or owner at the branch; read-only',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'open_branch',
    args: { p_venue: NIL_UUID }, expect: OWNER_ONLY,
    note: 'owner only; an unknown branch is VENUE_NOT_FOUND past the guard',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'close_branch',
    args: { p_venue: NIL_UUID }, expect: OWNER_ONLY,
    note: 'owner only; an unknown branch is VENUE_NOT_FOUND past the guard',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'storage_path_in_use',
    args: { p_path: 'items/none.png' }, expect: STAFF_ANY,
    note: 'any staff member; read-only',
    drop: 19,
  },
  // 0227: one staff member's branches, for the owner's staff record.
  {
    kind: 'rpc', schema: 'app', name: 'staff_memberships',
    args: { p_staff_id: NIL_UUID }, expect: OWNER_ONLY,
    note: 'owner only; read-only',
    drop: 19,
  },
  // 0225: a table QR's open branch, before any session (public by design).
  {
    kind: 'rpc', schema: 'app', name: 'table_branch',
    args: { p_token: 'not-a-token' }, expect: SELF_ANON_OK,
    note: 'anyone; an invalid token returns null',
    drop: 19,
  },
  // 0225/0226: the two venue helpers the read policies call (public by design).
  {
    kind: 'rpc', schema: 'app', name: 'open_venue_ids',
    args: {}, expect: SELF_ANON_OK,
    note: 'the open branches, which guests already see; granted because the guest read policies call it',
    drop: 19,
  },
  {
    kind: 'rpc', schema: 'app', name: 'visible_venue_ids',
    args: {}, expect: SELF_ANON_OK,
    note: 'the caller’s own scoped branches; a guest gets an empty array, not a refusal',
    drop: 19,
  },
  // receipt_scan (0236/0237): the driver's and MGMT's photographed receipts,
  // reviewed and confirmed on Goods in (the driver: tests/receipts.test.ts).
  {
    kind: 'write',
    name: 'supplier_receipts',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC or receipt-scan',
    drop: 20,
  },
  {
    kind: 'write',
    name: 'supplier_receipt_lines',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: lines are written by receipt-scan (service role)',
    drop: 20,
  },
  {
    kind: 'write',
    name: 'ingredient_aliases',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: aliases are learned by confirm_receipt',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'create_receipt',
    args: { p_venue_id: VENUE_A, p_storage_path: null }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'the driver and MGMT; no photo stops at PHOTO_PATH_INVALID',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'receipts_to_review',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the branch: Goods in\'s "Scanned receipts"',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'receipt_detail',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then MGMT at the receipt\'s branch or its uploader. An unknown receipt is RECEIPT_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'confirm_receipt',
    args: { p_id: NIL_UUID, p_lines: [] }, expect: MANAGER_UP,
    note: 'MGMT at the receipt\'s branch; an unknown receipt is RECEIPT_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'reject_receipt',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP,
    note: 'MGMT at the receipt\'s branch; an unknown receipt is RECEIPT_NOT_FOUND',
    drop: 20,
  },
  // receipt_payment (0472): the receipt's money, and taking it back.
  {
    kind: 'rpc', schema: 'app', name: 'receipts_booked',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'MGMT at the branch: the receipts put into stock, and the ones still owed',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'pay_receipt',
    args: { p_id: NIL_UUID, p_paid_from: 'safe' }, expect: MANAGER_UP,
    note: 'MGMT at the receipt\'s branch; an unknown receipt is RECEIPT_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'undo_receipt',
    args: { p_id: NIL_UUID, p_reason: 'x' }, expect: MANAGER_UP,
    note: 'MGMT at the receipt\'s branch; an unknown receipt is RECEIPT_NOT_FOUND',
    drop: 20,
  },
  // order_slip (0238/0239): waiters' photographed order slips, sent from the
  // till (the waiter and the driver: tests/order-slips.test.ts).
  {
    kind: 'write',
    name: 'order_slips',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: every write is a definer RPC or receipt-scan',
    drop: 20,
  },
  {
    kind: 'write',
    name: 'order_slip_lines',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: lines are written by receipt-scan (service role)',
    drop: 20,
  },
  {
    kind: 'write',
    name: 'menu_aliases',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'no client write grant: aliases are learned by send_order_slip',
    drop: 20,
  },
  {
    kind: 'write',
    name: 'scan_reads',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'service role only (0240): readings are recorded by *_begin_reading, never by a client',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'create_order_slip',
    args: { p_venue_id: VENUE_A, p_storage_path: null }, expect: { ...CASHIER_UP, waiter: 'execute', branch_b_manager: 'guarded' },
    note: 'the waiter, the cashier and MGMT; no photo stops at PHOTO_PATH_INVALID',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'slips_to_send',
    args: { p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, branch_b_manager: 'guarded' },
    note: 'the cashier and MGMT at the branch: the till\'s "Scanned orders"',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'slip_detail',
    args: { p_id: NIL_UUID }, expect: STAFF_ANY,
    note: 'any active staff member; then the cashier set at the slip\'s branch or its uploader. An unknown slip is SLIP_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'send_order_slip',
    args: { p_id: NIL_UUID, p_items: [] }, expect: CASHIER_UP,
    note: 'the cashier and MGMT at the slip\'s branch; an unknown slip is SLIP_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'reject_order_slip',
    args: { p_id: NIL_UUID }, expect: CASHIER_UP,
    note: 'the cashier and MGMT at the slip\'s branch; an unknown slip is SLIP_NOT_FOUND',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_order_slips',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member: their own slips of the last 24 hours',
    drop: 20,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_receipts',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: 'any active staff member: their own supplier receipts of the last 30 days',
    drop: 20,
  },

  // ── 0241–0242: the online deposit (Qi Card) ─────────────────────────────
  // Nil ids stop every allowed principal past the guard with nothing written:
  // deposit_quote at HOLD_NOT_FOUND, deposit_status / the refund actions at
  // PAYMENT_NOT_FOUND, set_deposit_settings at INVALID_ARGUMENT (an empty
  // patch). The guest pair is ownership-guarded, so every signed-in principal
  // executes and learns nothing about anyone else's payment.
  {
    kind: 'rpc', schema: 'app', name: 'deposit_quote',
    args: { p_hold_id: NIL_UUID }, expect: SELF_AUTHED,
    note: 'the caller\'s own hold only (FORBIDDEN otherwise); an unknown hold is HOLD_NOT_FOUND',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_status',
    args: { p_request_id: NIL_UUID }, expect: SELF_AUTHED,
    note: 'the caller\'s own payment, or court desk / MGMT at its branch; anything else reads as PAYMENT_NOT_FOUND',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_settings',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'manager and owner read the branch\'s deposit rules',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_deposit_settings',
    args: { p_patch: {}, p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: 'owner only; an empty patch is INVALID_ARGUMENT, so nothing changes',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_attention',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'online refunds a person must look at',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_refund_retry',
    args: { p_payment_id: NIL_UUID }, expect: MANAGER_UP,
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_refund_request',
    args: { p_payment_id: NIL_UUID }, expect: MANAGER_UP,
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deposit_refund_manual',
    args: { p_payment_id: NIL_UUID, p_pin: MANAGER_PIN, p_note: 'matrix' }, expect: MANAGER_UP,
    note: 'the helper proves the PIN first (0115), then the role guard; an unknown payment is PAYMENT_NOT_FOUND before any grant is spent',
    drop: 21,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_shop_category',
    args: { p_name_en: '', p_name_ar: '', p_tax_group_id: NIL_UUID }, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0246: the shop assistant, manager or owner make or edit a shop section (shop_staff is not a matrix principal); a blank name fails INVALID_ARGUMENT past the guard',
    drop: 22,
  },
  {
    kind: 'rpc', schema: 'app', name: 'day_close_shop',
    args: { p_day_session_id: NIL_UUID }, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0246: the day close Shop block for the shop assistant and MGMT; an unknown day fails DAY_NOT_FOUND past the guard',
    drop: 22,
  },
  // 0250: batch sizes for prepared items; 0251: placing an order from the
  // staff phone (tests/staff-production.test.ts, tests/floor-orders.test.ts).
  {
    kind: 'rpc', schema: 'app', name: 'set_batch_yield',
    args: { p_ingredient_id: NIL_UUID, p_batch_yield: 1 }, expect: MANAGER_UP,
    note: '0250: the manager or the owner set how much one batch makes; an unknown ingredient fails INGREDIENT_NOT_FOUND past the guard',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'floor_tables',
    args: { p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, waiter: 'execute', branch_b_manager: 'guarded' },
    note: '0251: the waiter, the cashier and MGMT read the tables and their open tabs, no money (the waiter is not a matrix principal)',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'floor_menu',
    args: { p_venue_id: VENUE_A }, expect: { ...CASHIER_UP, waiter: 'execute', branch_b_manager: 'guarded' },
    note: '0251: the waiter, the cashier and MGMT read the café menu the phone orders from',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'place_floor_order',
    args: { p_table_id: NIL_UUID }, expect: { ...CASHIER_UP, waiter: 'execute' },
    note: '0251: the waiter, the cashier and MGMT open a tab or add to one from the phone; an unknown table fails TABLE_NOT_FOUND past the guard, so nothing is written',
    drop: 23,
  },

  // ── 0253–0265: open matches (docs/design/open-matches) ──────────────────
  // 0256: a guest says once whether they are a woman or a man. 'x' fails
  // INVALID_ARGUMENT past the guard, so no principal writes anything; the
  // anonymous café session has no profile (ACCOUNT_REQUIRED).
  {
    kind: 'rpc', schema: 'app', name: 'set_my_gender',
    args: { p_gender: 'x' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0256: the caller\'s own profile only; an invalid value is INVALID_ARGUMENT, so nothing is written',
    drop: 24,
  },
  // 0257: the open-match rules. The role is checked before the branch (R33).
  {
    kind: 'rpc', schema: 'app', name: 'match_settings',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0257: manager and owner read the branch\'s and the chain\'s open-match rules',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_match_settings',
    args: { p_patch: {}, p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: '0257: owner only; an empty patch is INVALID_ARGUMENT, so nothing changes',
    drop: 24,
  },
  // 0259: open-match tickets. The wallet is the caller's own (the anonymous
  // café session has no profile); the desk's Tickets panel is court desk,
  // manager and owner at any branch (a nil customer is CUSTOMER_NOT_FOUND past
  // the guard); cash-out is manager and owner (a nil purchase is
  // PAYMENT_NOT_FOUND past the guard, so nothing is refunded).
  {
    kind: 'rpc', schema: 'app', name: 'my_tickets',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0259: the caller's own tickets only",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'guest_tickets',
    args: { p_customer_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0259: chain data, like customer_flags; money.md owns the shape',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ticket_cashout',
    args: { p_customer_id: NIL_UUID, p_purchase_payment_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0259: any branch (chain money); not PIN-gated, the refund goes back to the card it came from',
    drop: 24,
  },
  // 0258: the open-match tables and Money's payment_match_seats. No client
  // grant on any of them: every read and write is a definer RPC (0260 on).
  {
    kind: 'select',
    name: 'matches',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'matches',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_requests',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_requests',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_seats',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_seats',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_tickets',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_tickets',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_ticket_events',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_ticket_events',
    op: 'insert',
    payload: { ticket_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_events',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_events',
    op: 'insert',
    payload: { match_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_blocks',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_blocks',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_reports',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_reports',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'match_exclusions',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'match_exclusions',
    op: 'insert',
    payload: { match_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  {
    kind: 'select',
    name: 'payment_match_seats',
    expect: ex<SelectExpectation>('denied'),
    note: '0258: no client grant; guests and staff read open matches only through definer RPCs',
    drop: 24,
  },
  {
    kind: 'write',
    name: 'payment_match_seats',
    op: 'insert',
    payload: { payment_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0258: no client write grant; every write is a definer RPC',
    drop: 24,
  },
  // 0261: the guest's open-match RPCs. Every one is the caller's own (a
  // profile is required: the anonymous café session is ACCOUNT_REQUIRED at the
  // guard); nil ids answer their own not-found past the guard, and a guest or a
  // staff member without a phone, the terms or a gender fails eligibility
  // there, so nothing is written (the hold_slot row form).
  {
    kind: 'rpc', schema: 'app', name: 'match_quote',
    args: { p_venue_id: VENUE_A, p_court_id: NIL_UUID, p_start_at: FUTURE, p_duration_min: 60 },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: a read about the caller; an unknown court is COURT_NOT_FOUND',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'open_matches',
    args: { p_venue_id: NIL_UUID, p_from: FUTURE, p_to: new Date(Date.now() + 15 * 24 * 3600_000).toISOString() },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: the branch list, no names; an unknown branch lists nothing',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_detail',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: a nil match is MATCH_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_matches',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: the caller's own matches only",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_match_blocks',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: the caller's own blocks only",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_start',
    args: {
      p_venue_id: VENUE_A, p_court_id: NIL_UUID, p_start_at: FUTURE, p_duration_min: 60,
      p_category: 'open', p_visibility: 'public', p_join_policy: 'open',
    },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: eligibility (phone, terms, gender) then a required idempotency key and an unknown court refuse it past the guard; nothing is written',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_join',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: eligibility, then a nil match is MATCH_NOT_FOUND; nothing is written',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_request',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: eligibility, then a nil match is MATCH_NOT_FOUND; nothing is written',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_withdraw',
    args: { p_request_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: only the caller's own request; a nil one is REQUEST_NOT_FOUND",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_decide',
    args: { p_request_id: NIL_UUID, p_approve: false },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: the organiser only; a nil request is REQUEST_NOT_FOUND before NOT_ORGANISER",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_leave',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: the caller's own seats only; a nil match is MATCH_NOT_FOUND",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_remove_player',
    args: { p_match_id: NIL_UUID, p_seat_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: the organiser only; a nil match is MATCH_NOT_FOUND before NOT_ORGANISER',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_cancel',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: the organiser only; a nil match is MATCH_NOT_FOUND before NOT_ORGANISER',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_post_message',
    args: { p_match_id: NIL_UUID, p_code: 'on_my_way' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: participants only; a nil match is MATCH_NOT_FOUND before FORBIDDEN',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_report',
    args: { p_match_id: NIL_UUID, p_reason: 'other', p_seat_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: a player of a match the caller is in; a nil target is REPORT_TARGET_INVALID',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_block',
    args: { p_match_id: NIL_UUID, p_seat_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0261: a player of a match the caller is in; a nil target is BLOCK_TARGET_INVALID',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_unblock',
    args: { p_block_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0261: only the caller's own block; a nil one unblocks nothing",
    drop: 24,
  },
  // 0261, public by design (fixtures/rpc-allowlist.json): the Book tab's chips
  // and the web invite carry no ids, names or money; anon reads them.
  {
    kind: 'rpc', schema: 'app', name: 'match_slots',
    args: { p_venue_id: VENUE_A, p_from: FUTURE, p_to: new Date(Date.now() + 15 * 24 * 3600_000).toISOString() },
    expect: SELF_ANON_OK,
    note: '0261: counts of public listable matches at an open branch, no ids, names or money (DF-9)',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_invite',
    args: { p_token: 'AAAAAAAAAAAAAAAAAAAAAA' },
    expect: SELF_ANON_OK,
    note: '0261: an unknown token answers {status: closed} and nothing else (no oracle, DF-9)',
    drop: 24,
  },
  // 0262 (lane DB, db.md §4.7): the desk's open-match RPCs. The role is checked
  // first; every args set fails past the guard, so no principal writes
  // anything. Staff reads and writes treat a sandbox match as not found (D-10).
  {
    kind: 'rpc', schema: 'app', name: 'desk_open_matches',
    args: { p_from: TS_FROM, p_to: TS_TO },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: "0262: the desk's open matches; a window over 3 days is INVALID_ARGUMENT past the guard",
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_match_states',
    args: { p_reservation_ids: [NIL_UUID] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: match facts by booking; an unknown booking answers {}',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_match_detail',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: one match with names and phones; MATCH_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_start_match',
    args: { p_start_at: FUTURE, p_duration_min: 90, p_category: 'open', p_visibility: 'public', p_join_policy: 'open',
            p_venue_id: VENUE_A },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: no key is INVALID_ARGUMENT p_idempotency_key, so nothing is written',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_add_seat',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: MATCH_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_decide_request',
    args: { p_request_id: NIL_UUID, p_approve: false },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0372: REQUEST_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_remove_seat',
    args: { p_seat_id: NIL_UUID, p_reason: 'other' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: SEAT_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_cancel_match',
    args: { p_match_id: NIL_UUID, p_reason: 'other' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: MATCH_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'mark_match_seats',
    args: { p_seat_ids: [NIL_UUID], p_attendance: 'attended' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: SEAT_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_call_off_short',
    args: { p_match_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: MATCH_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_set_customer_gender',
    args: { p_customer_id: NIL_UUID, p_gender: 'x' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: INVALID_ARGUMENT past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_match_ban',
    args: { p_customer_id: NIL_UUID, p_banned: true, p_reason: 'conduct' }, expect: MANAGER_UP,
    note: '0262: chain-wide (R40); CUSTOMER_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_reports_open',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0262: the role, then the branch (R33)',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'resolve_match_report',
    args: { p_report_id: NIL_UUID, p_outcome: 'dismissed' }, expect: MANAGER_UP,
    note: '0262: REPORT_NOT_FOUND past the guard',
    drop: 24,
  },
  // 0262 (lane Money, money.md §6.4–§6.6): Take share, Assign, the manager write-off.
  {
    kind: 'rpc', schema: 'app', name: 'match_seat_settle',
    args: { p_seat_ids: [NIL_UUID], p_method: 'cash', p_expected_owed_iqd: 10000, p_tendered_iqd: 10000,
            p_idempotency_key: 'matrix-match-seat-settle' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: the till and the court desk (not shop_staff); a nil seat is SEAT_NOT_FOUND before the key is claimed',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_link_payment',
    args: { p_payment_id: NIL_UUID, p_allocations: [], p_idempotency_key: 'matrix-match-link-payment' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262: the till and the court desk (not shop_staff); a nil payment is PAYMENT_NOT_FOUND before the key is claimed',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'match_seat_write_off',
    args: { p_seat_id: NIL_UUID, p_reason: 'other', p_pin: MANAGER_PIN },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0262 (R1): the helper proves the PIN first (0115), then the role guard; a nil seat is SEAT_NOT_FOUND before any grant is spent',
    drop: 24,
  },
  // 0265: the money outside the drawer at day close and the Courts report's
  // Matches view (tests/matches-reports.test.ts). Both only read.
  {
    kind: 'rpc', schema: 'app', name: 'day_close_online',
    args: { p_day_session_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0265: the day close\'s money outside the drawer (deposits, tickets, open matches); an unknown day fails DAY_NOT_FOUND past the guard',
    drop: 24,
  },
  {
    kind: 'rpc', schema: 'app', name: 'report_matches',
    args: { p_from: DAY_FROM, p_to: DAY_TO }, expect: MANAGER_UP,
    note: '0265: the Courts report\'s Matches view, behind the reports guard as report_courts',
    drop: 24,
  },
  // ── 0252: the hold ladder ─────────────────────────────────────────────────
  {
    kind: 'select',
    name: 'hold_standing',
    expect: ex<SelectExpectation>('denied'),
    note: '0252: no client grant; staff read it through app.hold_reviews and app.guest_hold_standing',
    drop: 23,
  },
  {
    kind: 'select',
    name: 'hold_strikes',
    expect: ex<SelectExpectation>('denied'),
    note: '0252: the ledger has no client grant',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'hold_reviews',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0252: the day close list of guests the hold ladder suspended at the branch',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'hold_standing_decide',
    args: { p_standing_id: NIL_UUID, p_decision: 'lift' }, expect: MANAGER_UP,
    note: '0252: lift or ban; an unknown standing fails HOLD_STANDING_NOT_FOUND past the guard',
    drop: 23,
  },
  {
    kind: 'rpc', schema: 'app', name: 'guest_hold_standing',
    args: { p_customer_id: NIL_UUID }, expect: CASHIER_DESK_UP,
    note: '0252: the customer record staff read a guest\'s hold-ladder standing (null when none)',
    drop: 23,
  },

  // ── 0270–0272: wages and attendance (wages.test.ts) ─────────────────────
  // Money about a named person: the owner reads wages and payments, MGMT the
  // attendance days. Every table refuses a client write; the matrix has no
  // probe row in them, so a read rule would prove nothing beyond the policy
  // the stack test already runs against rolled-back rows.
  {
    kind: 'write',
    name: 'staff_wages',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0270: no client write grant: app.set_staff_wage only',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'wage_payments',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0270: no client write grant: app.mark_wage_paid and app.undo_wage_paid only',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'staff_attendance',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0270: no client write grant: app.record_attendance and app.clear_attendance only',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'wages_month',
    args: { p_venue_id: VENUE_A, p_month: DAY_FROM }, expect: OWNER_ONLY,
    note: '0271: the owner at the branch: one pay month, person by person',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'wages_due',
    args: { p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: '0271: the owner at the branch: the wages to pay now (the reminder)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_staff_wage',
    args: { p_staff_id: NIL_UUID, p_salary_iqd: -1, p_pay_day: 1, p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: '0271: the owner; a negative salary stops at INVALID_AMOUNT before the target check, so nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'mark_wage_paid',
    args: { p_staff_id: NIL_UUID, p_month: '2099-01-01', p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: '0271: the owner; a month past next month stops at INVALID_ARGUMENT:month before the person check, so nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'undo_wage_paid',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: OWNER_ONLY,
    note: '0271: the owner; an unknown payment is REF_NOT_FOUND',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'attendance_month',
    args: { p_venue_id: VENUE_A, p_month: DAY_FROM }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0271: MGMT at the branch: one month of recorded days, never a day about the caller',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'record_attendance',
    args: { p_staff_id: NIL_UUID, p_date: DAY_FROM, p_late_minutes: 5, p_early_leave_minutes: 0, p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0271: MGMT at the branch; a date outside the 60-day window stops at INVALID_ARGUMENT:date before the target check',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'clear_attendance',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0271: MGMT at the branch; an unknown day is REF_NOT_FOUND',
    drop: 25,
  },

  // ── coaching (docs/design/coaching), the migrations from reservation_kind_lesson on ──────────────────────────
  // coaching_settings: the branch's coaching rules. The role is checked before the branch
  // (R57); an empty patch is INVALID_ARGUMENT past the owner's guard, so
  // nothing changes.
  {
    kind: 'rpc', schema: 'app', name: 'coaching_settings',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'coaching_settings: manager and owner read the branch\'s coaching rules and whether online lesson payment is available',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coaching_settings',
    args: { p_venue_id: VENUE_A, p_patch: {} }, expect: OWNER_ONLY,
    note: 'coaching_settings: owner only; an empty patch is INVALID_ARGUMENT, so nothing changes',
    drop: 25,
  },
  // coaching_tables: the sixteen coaching tables. RLS on, no policy, no client grant:
  // every read and write goes through a definer RPC (coaching_admin onward).
  {
    kind: 'select',
    name: 'coaches',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coaches',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_branches',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_branches',
    op: 'insert',
    payload: { coach_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_time_off',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_time_off',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_hours',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_hours',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lesson_types',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lesson_types',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_lesson_types',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_lesson_types',
    op: 'insert',
    payload: { coach_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_prices',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_prices',
    op: 'insert',
    payload: { coach_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'courses',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'courses',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lessons',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lessons',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lesson_enrolments',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lesson_enrolments',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lesson_attendance',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lesson_attendance',
    op: 'insert',
    payload: { lesson_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lesson_strikes',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lesson_strikes',
    op: 'insert',
    payload: { enrolment_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'lesson_events',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'lesson_events',
    op: 'insert',
    payload: { lesson_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_statements',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_statements',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_statement_lines',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_statement_lines',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  {
    kind: 'select',
    name: 'coach_photo_purges',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaching_tables: no client grant; guests, coaches and staff read coaching only through definer RPCs',
    drop: 25,
  },
  {
    kind: 'write',
    name: 'coach_photo_purges',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaching_tables: no client write grant; every write is a definer RPC',
    drop: 25,
  },
  // ── coaching 0281: lesson_money (money.md §5.10, §5.11, R75) ─────────────
  {
    kind: 'rpc', schema: 'app', name: 'lesson_settle',
    args: { p_enrolment_id: NIL_UUID, p_method: 'cash', p_expected_owed_iqd: 10000, p_tendered_iqd: 10000,
            p_idempotency_key: 'matrix-lesson-settle' },
    expect: CASHIER_DESK_UP,
    note: 'lesson_money: the till and the court desk; a nil enrolment is ENROLMENT_NOT_FOUND before the key is claimed',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_refunds_due',
    args: {},
    expect: MANAGER_UP,
    note: 'lesson_money: manager and owner read the lesson money their branch owes back (the role before the branch, R57)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_blocked_refund_record',
    args: { p_enrolment_id: NIL_UUID, p_amount_iqd: 1000, p_reference: 'matrix', p_pin: MANAGER_PIN,
            p_idempotency_key: 'matrix-lesson-blocked-refund' },
    expect: MANAGER_UP,
    note: 'lesson_money (R75): the helper proves the PIN first (0115), then the role guard; a nil enrolment is ENROLMENT_NOT_FOUND before the key is claimed (0293, DB-23) or any grant is spent',
    drop: 25,
  },
  // ── coaching 0282: coaching_admin, staff (manager and owner; the role first, R57) ──
  {
    kind: 'rpc', schema: 'app', name: 'coaches_admin',
    args: { p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'coaching_admin: the coaches and lesson types of a branch (X19)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_promote',
    args: { p_profile_id: NIL_UUID, p_display_name_en: 'x', p_display_name_ar: 'x', p_bio_en: '', p_bio_ar: '',
            p_photo_path: null, p_venue_ids: [VENUE_A] },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil profile is CUSTOMER_NOT_FOUND past the guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_update',
    args: { p_coach_id: NIL_UUID, p_patch: {} },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coach_branches',
    args: { p_coach_id: NIL_UUID, p_venue_ids: [VENUE_A] },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coach_lesson_types',
    args: { p_coach_id: NIL_UUID, p_venue_id: VENUE_A, p_lesson_type_ids: [] },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_lesson_type',
    args: { p_venue_id: VENUE_A, p_id: NIL_UUID, p_patch: {} },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'coaching_admin: a nil type is LESSON_TYPE_NOT_FOUND past the guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coach_price',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_price_iqd: 1000 },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard (a manager is PRICE_VIA_PROTOCOL further on)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coach_hours',
    args: { p_coach_id: NIL_UUID, p_venue_id: VENUE_A, p_windows: [] },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_coach_time_off',
    args: { p_coach_id: NIL_UUID, p_starts_at: TS_FROM, p_ends_at: TS_TO, p_reason: '' },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_coach_time_off',
    args: { p_id: NIL_UUID },
    expect: MANAGER_UP,
    note: 'coaching_admin: a nil id is INVALID_ARGUMENT p_id past the guard (X31)',
    drop: 25,
  },
  // ── coaching 0282: coach mode (app.coach_self first; a guest who is not a coach is
  // NOT_A_COACH, past the guard; the anonymous café session has no profile) ──
  {
    kind: 'rpc', schema: 'app', name: 'coach_hours_mine',
    args: {},
    expect: GUEST_OR_COACH,
    note: "coaching_admin: the caller's own hours and time off; NOT_A_COACH for a non-coach",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_coach_hours',
    args: { p_venue_id: VENUE_A, p_windows: [] },
    expect: GUEST_OR_COACH,
    note: 'coaching_admin: NOT_A_COACH for a non-coach; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'add_my_time_off',
    args: { p_starts_at: TS_FROM, p_ends_at: TS_TO, p_reason: '' },
    expect: GUEST_OR_COACH,
    note: 'coaching_admin: NOT_A_COACH for a non-coach; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_my_time_off',
    args: { p_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: 'coaching_admin: NOT_A_COACH for a non-coach',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_me',
    args: {},
    expect: SELF_AUTHED,
    note: 'coaching_admin: publicByDesign (R12); answers only about the caller ({coach: null} for anyone not a coach), never raises',
    drop: 25,
  },
  // ── coaching 0283: guest (app.lesson_guest first) and coach (app.coach_self first) writes:
  // every profile passes the guard; a nil id fails on not-found (a non-coach: NOT_A_COACH) ──
  {
    kind: 'rpc', schema: 'app', name: 'lesson_book_private',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_start_at: FUTURE, p_party_size: 1,
            p_friend_names: [], p_payment_mode: 'desk', p_expected_price_iqd: 0,
            p_idempotency_key: 'matrix-lesson-book' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_join',
    args: { p_lesson_id: NIL_UUID, p_payment_mode: 'desk', p_expected_price_iqd: 0,
            p_idempotency_key: 'matrix-lesson-join' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'course_join',
    args: { p_course_id: NIL_UUID, p_payment_mode: 'desk', p_expected_price_iqd: 0,
            p_idempotency_key: 'matrix-course-join' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_cancel_mine',
    args: { p_enrolment_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_link_confirm',
    args: { p_enrolment_id: NIL_UUID, p_yes: true },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_accept_public',
    args: {},
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_book_private',
    args: { p_lesson_type_id: NIL_UUID, p_venue_id: VENUE_A, p_start_at: FUTURE,
            p_student_name: 'Matrix', p_student_phone: '9647711112222', p_party_size: 1,
            p_idempotency_key: 'matrix-coach-book' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_create_group',
    args: { p_lesson_type_id: NIL_UUID, p_venue_id: VENUE_A, p_start_at: FUTURE,
            p_idempotency_key: 'matrix-coach-group' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_create_course',
    args: { p_lesson_type_id: NIL_UUID, p_venue_id: VENUE_A, p_starts: [FUTURE], p_title_en: '',
            p_title_ar: '', p_idempotency_key: 'matrix-coach-course' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_add_student',
    args: { p_lesson_id: NIL_UUID, p_course_id: null, p_name: 'Matrix', p_phone: null,
            p_idempotency_key: 'matrix-coach-add' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_remove_student',
    args: { p_enrolment_id: NIL_UUID, p_reason: 'other' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_mark_attendance',
    args: { p_lesson_id: NIL_UUID, p_enrolment_id: NIL_UUID, p_status: 'attended' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_cancel_lesson',
    args: { p_lesson_id: NIL_UUID, p_reason: 'other' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_cancel_course',
    args: { p_course_id: NIL_UUID, p_reason: 'other' },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_reschedule_session',
    args: { p_lesson_id: NIL_UUID, p_start_at: FUTURE },
    expect: GUEST_OR_COACH,
    note: 'lesson_booking: a guest or coach write; nothing is written',
    drop: 25,
  },
  // ── coaching 0283: desk writes (court_desk, manager, owner; the role first, R57) ──
  {
    kind: 'rpc', schema: 'app', name: 'desk_book_lesson',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_start_at: FUTURE, p_customer_id: null,
            p_name: 'Matrix', p_phone: null, p_party_size: 1, p_idempotency_key: 'matrix-desk-book' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_create_group',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_start_at: FUTURE,
            p_idempotency_key: 'matrix-desk-group' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_create_course',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_starts: [FUTURE], p_title_en: '',
            p_title_ar: '', p_idempotency_key: 'matrix-desk-course' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_add_student',
    args: { p_lesson_id: NIL_UUID, p_course_id: null, p_customer_id: null, p_name: 'Matrix',
            p_phone: null, p_idempotency_key: 'matrix-desk-add' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_cancel_enrolment',
    args: { p_enrolment_id: NIL_UUID, p_reason: 'other' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_cancel_lesson',
    args: { p_lesson_id: NIL_UUID, p_reason: 'other' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_cancel_course',
    args: { p_course_id: NIL_UUID, p_reason: 'other' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_reschedule_session',
    args: { p_lesson_id: NIL_UUID, p_start_at: FUTURE },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_move_lesson_court',
    args: { p_lesson_id: NIL_UUID, p_court_id: NIL_UUID },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_mark_attendance',
    args: { p_lesson_id: NIL_UUID, p_enrolment_id: NIL_UUID, p_status: 'attended' },
    expect: DESK_UP,
    note: 'lesson_booking: a desk write; a nil id is not found past the role guard; nothing is written',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_coach_status',
    args: { p_coach_id: NIL_UUID, p_status: 'paused', p_reason: null },
    expect: MANAGER_UP,
    note: 'lesson_booking (R16, R45): pause, resume or retire a coach; a nil coach is COACH_NOT_FOUND past the guard',
    drop: 25,
  },
  // ── coaching 0283: the reads. Public by design (R12): the four anonymous reads ──
  {
    kind: 'rpc', schema: 'app', name: 'coaching_public',
    args: {},
    expect: SELF_ANON_OK,
    note: 'lesson_booking: accepted coaches, lesson types with prices and open sessions of the open branches with coaching on; {off: true} otherwise; no student, phone, profile or court id (C-11, R43)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_profile',
    args: { p_coach_id: NIL_UUID },
    expect: SELF_ANON_OK,
    note: "lesson_booking: one accepted coach's public card (R17); a nil coach is COACH_NOT_FOUND",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_id_for_slug',
    args: { p_slug: 'matrix-probe-no-coach' },
    expect: SELF_ANON_OK,
    note: "0337 coach_slugs: a share link's slug to the id of a coach who accepted going public; NULL for anything else, never raises",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_slug_ok',
    args: { p_slug: 'omar-karim' },
    expect: ex<RpcExpectation>('execute'),
    note: '0337 coach_slugs: pure text, granted to anon+authenticated because the coaches_slug_chk CHECK evaluates it as the writing role',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_slots',
    args: {
      p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID,
      p_from: FUTURE, p_to: new Date(Date.now() + 15 * 24 * 3600_000).toISOString(),
    },
    expect: SELF_ANON_OK,
    note: 'lesson_booking: free 30-minute starts of one coach and private type; a nil type is LESSON_TYPE_NOT_FOUND; no court ids, names or money (X3, R51)',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_offer',
    args: { p_lesson_id: NIL_UUID },
    expect: SELF_ANON_OK,
    note: 'lesson_booking: one group session or course (X4); a nil id is LESSON_NOT_FOUND; places as a count, never names',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_lessons',
    args: {},
    expect: GUEST_OR_COACH,
    note: "lesson_booking: the caller's own lesson places only (X7)",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_lesson',
    args: { p_enrolment_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: "lesson_booking: one of the caller's places; anyone else's is ENROLMENT_NOT_FOUND (X8)",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_schedule',
    args: { p_from: FUTURE, p_to: new Date(Date.now() + 15 * 24 * 3600_000).toISOString() },
    expect: GUEST_OR_COACH,
    note: "lesson_booking: the coach's own lessons; a guest who is not a coach gets NOT_A_COACH (not a refusal)",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_saved_students',
    args: {},
    expect: GUEST_OR_COACH,
    note: "coach_book_students (0335): the coach's own past students, names only (R54); NOT_A_COACH for anyone else",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_lesson',
    args: { p_lesson_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: "lesson_booking: one of the coach's own lessons with its roster (C-16, R44, R54); NOT_A_COACH for anyone else",
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_lessons',
    args: { p_venue_id: VENUE_A, p_from: TS_FROM, p_to: TS_TO },
    expect: CASHIER_DESK_UP,
    note: 'lesson_booking: the desk envelope (R20); a window over 7 days is INVALID_ARGUMENT past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_lesson_detail',
    args: { p_lesson_id: NIL_UUID },
    expect: CASHIER_DESK_UP,
    note: 'lesson_booking: one lesson as the desk sees it (X17); a nil id is LESSON_NOT_FOUND past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'customer_lessons',
    args: { p_customer_id: NIL_UUID },
    expect: CASHIER_DESK_UP,
    note: "lesson_booking: a customer's lessons on the record (X18); a nil customer is CUSTOMER_NOT_FOUND past the guard",
    drop: 25,
  },
  // ── coaching 0287: coach statements (money.md §7.6) ──────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'report_coach_statements',
    args: { p_month: null },
    expect: MANAGER_UP,
    note: 'coach_statements: a person-money report (C-28, R42), manager and owner',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_statement_detail',
    args: { p_statement_id: NIL_UUID },
    expect: MANAGER_UP,
    note: 'coach_statements: an unknown statement is INVALID_ARGUMENT p_statement_id past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_statement_refresh',
    args: { p_statement_id: NIL_UUID },
    expect: MANAGER_UP,
    note: 'coach_statements: an unknown statement is INVALID_ARGUMENT p_statement_id past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_statement_approve',
    args: { p_statement_id: NIL_UUID },
    expect: MANAGER_UP,
    note: 'coach_statements: an unknown statement is INVALID_ARGUMENT p_statement_id past the guard',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_statement_void',
    args: { p_statement_id: NIL_UUID, p_reason: 'matrix' },
    expect: MANAGER_UP,
    note: 'coach_statements: no p_pin (a void from draft needs none); an unknown statement is refused before any grant',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_statement_mark_paid',
    args: { p_statement_id: NIL_UUID, p_reference: 'matrix', p_pin: MANAGER_PIN },
    expect: MANAGER_UP,
    note: 'coach_statements: the helper proves the PIN first (0115, R4), then the role guard; an unknown statement is INVALID_ARGUMENT before any grant is spent',
    drop: 25,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_coach_statements',
    args: { p_month: null },
    expect: GUEST_OR_COACH,
    note: 'coach_statements (R45, R70): an anonymous session is ACCOUNT_REQUIRED, a profile that is no coach NOT_A_COACH',
    drop: 25,
  },
  // ── coaching 0288: the Lessons report ────────────────────────────────────────
  {
    kind: 'rpc', schema: 'app', name: 'report_lessons',
    args: { p_from: '2026-01-01', p_to: '2026-01-31' },
    expect: MANAGER_UP,
    note: 'lesson_reports: a person-money report (R42), manager and owner',
    drop: 25,
  },
  // ── coaching 0297: venue_settings column grants (DB-46) ──────────────────────
  {
    kind: 'select',
    name: 'venue_settings',
    columns: 'coach_share_bp',
    expect: ex<SelectExpectation>('denied'),
    note: '0297 (DB-46): no column grant; managers and the owner read it through app.coaching_settings',
    drop: 26,
  },
  {
    kind: 'select',
    name: 'venue_settings',
    columns: 'coach_max_open_private',
    expect: ex<SelectExpectation>('denied'),
    note: '0297 (DB-46): no column grant; read through app.coaching_settings',
    drop: 26,
  },
  {
    kind: 'select',
    name: 'venue_settings',
    expect: ex<SelectExpectation>('denied'),
    note: '0297 (DB-46): select * names the two ungranted coach columns, so every principal is refused',
    drop: 26,
  },
  // ── tournaments (docs/design/tournaments/build-contracts-2026-10-03.md §1.2, §1.5, §1.6) ──
  // Written in the scaffold from the frozen list, so no lane appends to this tail. The five
  // tables have RLS on, no policy and no client grant: every read and write is a definer RPC.
  {
    kind: 'select',
    name: 'tournaments',
    expect: ex<SelectExpectation>('denied'),
    note: 'tournaments_schema_money: no client grant; read only through definer RPCs',
    drop: 27,
  },
  {
    kind: 'write',
    name: 'tournaments',
    op: 'insert',
    payload: { protocol_run_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'tournaments_schema_money: no client write grant; tournament_publish writes it',
    drop: 27,
  },
  {
    kind: 'select',
    name: 'tournament_entries',
    expect: ex<SelectExpectation>('denied'),
    note: 'tournaments_schema_money: no client grant; read only through definer RPCs',
    drop: 27,
  },
  {
    kind: 'write',
    name: 'tournament_entries',
    op: 'insert',
    payload: { tournament_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'tournaments_schema_money: no client write grant; register and the desk RPCs write it',
    drop: 27,
  },
  {
    kind: 'select',
    name: 'tournament_rounds',
    expect: ex<SelectExpectation>('denied'),
    note: 'tournaments_schema_money: no client grant; read only through definer RPCs',
    drop: 27,
  },
  {
    kind: 'write',
    name: 'tournament_rounds',
    op: 'insert',
    payload: { tournament_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'tournaments_schema_money: no client write grant; tournament_set_rounds writes it',
    drop: 27,
  },
  {
    kind: 'select',
    name: 'tournament_matches',
    expect: ex<SelectExpectation>('denied'),
    note: 'tournaments_schema_money: no client grant; read only through definer RPCs',
    drop: 27,
  },
  {
    kind: 'write',
    name: 'tournament_matches',
    op: 'insert',
    payload: { tournament_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'tournaments_schema_money: no client write grant; set_rounds and score write it',
    drop: 27,
  },
  {
    kind: 'select',
    name: 'tournament_score_events',
    expect: ex<SelectExpectation>('denied'),
    note: 'tournaments_schema_money: no client grant; the correction audit is read through the desk detail',
    drop: 27,
  },
  {
    kind: 'write',
    name: 'tournament_score_events',
    op: 'insert',
    payload: { match_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'tournaments_schema_money: no client write grant; append-only, tournament_score writes it',
    drop: 27,
  },
  // ── tournaments: lifecycle (manager and owner publish and cancel; the role first, R57) ──
  {
    kind: 'rpc', schema: 'app', name: 'tournament_publish',
    args: { p_run_id: NIL_UUID, p_settings: {}, p_idempotency_key: 'matrix-tournament-publish' },
    expect: MANAGER_UP,
    note: 'tournaments_lifecycle: a nil run is PROTOCOL_NOT_FOUND before the key is claimed',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_cancel',
    args: { p_tournament_id: NIL_UUID, p_reason: 'matrix' },
    expect: MANAGER_UP,
    note: 'tournaments_lifecycle: a nil tournament is TOURNAMENT_NOT_FOUND past the guard',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_register',
    args: { p_tournament_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: 'tournaments_lifecycle: match_guest(true) eligibility, then a nil tournament is TOURNAMENT_NOT_FOUND; nothing is written',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_withdraw',
    args: { p_tournament_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: 'tournaments_lifecycle: match_guest(false), then no live entry is TOURNAMENT_ENTRY_NOT_FOUND',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_add_entry',
    args: { p_tournament_id: NIL_UUID, p_guest_id: NIL_UUID },
    expect: DESK_UP,
    note: 'tournaments_lifecycle: the court desk, managers and the owner; a nil tournament is TOURNAMENT_NOT_FOUND',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_remove_entry',
    args: { p_entry_id: NIL_UUID, p_reason: 'matrix' },
    expect: DESK_UP,
    note: 'tournaments_lifecycle: a nil entry is TOURNAMENT_ENTRY_NOT_FOUND past the guard',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_tournaments_enabled',
    args: { p_venue_id: VENUE_A, p_enabled: null },
    expect: OWNER_ONLY,
    note: 'tournaments_lifecycle: the owner alone (role before branch); a null switch is INVALID_ARGUMENT, nothing is written',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_tournaments',
    args: { p_venue_id: VENUE_A, p_from: TS_FROM, p_to: TS_TO },
    expect: STAFF_ANY,
    note: 'tournaments_lifecycle: any staff at a visible branch; a past range answers an empty list',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournaments_public',
    args: { p_venue_id: null },
    expect: SELF_ANON_OK,
    note: 'tournaments_lifecycle: public by design; {off: true} or the listed tournaments, no names, no court ids, never raises',
    drop: 27,
  },
  // ── tournaments: play (the court desk, managers and the owner) ──
  {
    kind: 'rpc', schema: 'app', name: 'tournament_set_rounds',
    args: { p_tournament_id: NIL_UUID, p_payload: {}, p_idempotency_key: 'matrix-tournament-rounds' },
    expect: DESK_UP,
    note: 'tournaments_play: a nil tournament is TOURNAMENT_NOT_FOUND before the key is claimed',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_score',
    args: { p_match_id: NIL_UUID, p_points_a: 12, p_points_b: 12, p_expected_revision: 0, p_reason: null },
    expect: DESK_UP,
    note: 'tournaments_play: a nil match is TOURNAMENT_NOT_FOUND past the guard',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_mark_no_show',
    args: { p_entry_id: NIL_UUID, p_substitute_entry_id: null, p_substitute_guest_id: null },
    expect: DESK_UP,
    note: 'tournaments_play: a nil entry is TOURNAMENT_ENTRY_NOT_FOUND past the guard',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_tournament_detail',
    args: { p_tournament_id: NIL_UUID },
    expect: CASHIER_DESK_UP,
    note: 'tournaments_play: the cashier, the court desk, managers and the owner (it carries names and phones, as desk_lesson_detail does); a nil tournament is TOURNAMENT_NOT_FOUND past the guard',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_public',
    args: { p_id: NIL_UUID },
    expect: SELF_ANON_OK,
    note: 'tournaments_play: public by design; {missing: true} for a nil id, never raises',
    drop: 27,
  },
  // ── tournaments: money (the till and the court desk, not shop_staff) ──
  {
    kind: 'rpc', schema: 'app', name: 'tournament_settle',
    args: { p_entry_id: NIL_UUID, p_method: 'cash', p_expected_owed_iqd: 10000, p_tendered_iqd: 10000,
            p_idempotency_key: 'matrix-tournament-settle', p_device_id: null },
    expect: CASHIER_DESK_UP,
    note: 'tournaments_schema_money: a nil entry is TOURNAMENT_ENTRY_NOT_FOUND before the key is claimed',
    drop: 27,
  },
  // ── tournaments: internals (no client grant) ──
  {
    kind: 'rpc', schema: 'app', name: 'tournament_entry_money',
    args: { p_entry_id: NIL_UUID, p_exclude_tab_id: null },
    expect: ex<RpcExpectation>('denied'),
    note: 'tournaments_schema_money: internal, service_role only (the money suites)',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_standings',
    args: { p_tournament_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: 'tournaments_play: internal, service_role only (the parity suite); clients read standings in the detail reads',
    drop: 27,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_sweep',
    args: {},
    expect: ex<RpcExpectation>('denied'),
    note: 'tournaments_lifecycle: the cron tick, service_role only',
    drop: 27,
  },
  // ── 0302: profile photo and date of birth (Edit profile) ──────────────
  // The guest's own profile only. A nil path is INVALID_ARGUMENT and NULL
  // clears an unset value, so no principal changes anything; the anonymous
  // café session has no profile (ACCOUNT_REQUIRED).
  {
    kind: 'rpc', schema: 'app', name: 'set_my_avatar',
    args: { p_path: `${NIL_UUID}/${NIL_UUID}.png` },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0302: the caller\'s own profile only; a path outside their folder is INVALID_ARGUMENT, so nothing is written',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_birth_date',
    args: { p_birth_date: '1899-01-01' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0302: the caller\'s own profile only; a date before 1900 is INVALID_ARGUMENT, so nothing is written',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_birth_date',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0302: the caller\'s own date of birth only; read-only',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'is_avatar_path',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0302: pure text, never raises; granted to anon because the avatars storage policies evaluate it as the reading role',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'avatar_owner',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0302: pure text: NULL for a name that is not an avatar path; policy-evaluated, hence the anon grant',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'avatar_upload_room',
    args: {}, expect: SELF_ANON_OK,
    note: '0302: whether the caller may add one more object to their own avatars folder; read-only, policy-evaluated',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'avatar_purge_due',
    args: { p_limit: 1 },
    expect: ex<RpcExpectation>('denied'),
    note: '0302: storage housekeeping, service_role only (protocol-action)',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'avatar_purged',
    args: { p_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: '0302: storage housekeeping, service_role only (protocol-action)',
    drop: 28,
  },
  {
    kind: 'rpc', schema: 'app', name: 'avatar_in_use',
    args: { p_path: `${NIL_UUID}/${NIL_UUID}.png` },
    expect: ex<RpcExpectation>('denied'),
    note: '0302: storage housekeeping, service_role only (protocol-action)',
    drop: 28,
  },
  {
    kind: 'select',
    name: 'avatar_purges',
    expect: ex<SelectExpectation>('denied'),
    note: '0302: no client grant; storage housekeeping only protocol-action reads',
    drop: 28,
  },
  {
    kind: 'write',
    name: 'avatar_purges',
    op: 'insert',
    payload: { path: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0302: no client write grant; the definers and the tombstone trigger queue rows',
    drop: 28,
  },
  // ── loyalty and account identity (Phase 2 M3, docs/design/loyalty/build-contracts-2026-10-05.md §1.1, §1.3) ──
  // 0305: the six loyalty tables have RLS on, no policy and no client grant; every read and
  // write is a definer RPC. app.profile_merges (0303) lives in schema app, which this runner
  // does not address, so its manager/owner read is a named case in rls-matrix.test.ts.
  {
    kind: 'select',
    name: 'loyalty_settings',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305): no client grant; read through loyalty_admin, loyalty_till_terms, loyalty_public',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_settings',
    op: 'update',
    payload: { enabled: true },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): no client write grant; the owner writes it through set_loyalty_settings',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_tiers',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305): no client grant; read through my_loyalty and loyalty_admin',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_tiers',
    op: 'insert',
    payload: { name_en: 'x', name_ar: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): no client write grant; upsert_loyalty_tier writes it',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_rewards',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305): no client grant; read through my_loyalty, loyalty_till_terms and loyalty_admin',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_rewards',
    op: 'insert',
    payload: { name_en: 'x', name_ar: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): no client write grant; upsert_loyalty_reward writes it',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_cards',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305, L-4): CRITICAL, the TOTP secret is never table-readable; the owning guest reads it through my_member_card only',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_cards',
    op: 'insert',
    payload: { profile_id: NIL_UUID, member_code: 'AAAAAAAA' },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): no client write grant; my_member_card creates the card, rotate_member_card replaces the secret',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_ledger',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305): no client grant; history reaches the guest through my_loyalty and the desk through loyalty_customer',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_ledger',
    op: 'insert',
    payload: { profile_id: NIL_UUID, delta: 1, kind: 'adjust', source_kind: 'adjust', source_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): no client write grant; append-only, written by the earn and clawback triggers and the loyalty RPCs',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_accounts',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0305): no client grant; the ledger cache, read through my_loyalty, loyalty_identify and loyalty_customer',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_accounts',
    op: 'update',
    payload: { balance: 1000000 },
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0305): CRITICAL, no client can set a balance; app.loyalty_recompute alone maintains it',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'loyalty_token_attempts',
    expect: ex<SelectExpectation>('denied'),
    note: 'loyalty (0308, c3): the member-code throttle; no client grant, written by loyalty_identify and link_guest_session only',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'loyalty_token_attempts',
    op: 'delete',
    expect: ex<WriteExpectation>('denied'),
    note: 'loyalty (0308, c3): CRITICAL, nobody clears their own failed tries to lift the throttle',
    drop: 29,
  },
  // ── account identity (0303): the owner's duplicate review and merge ──
  {
    kind: 'rpc', schema: 'app', name: 'duplicate_account_groups',
    args: {},
    expect: OWNER_ONLY,
    note: 'account_identity (0303): the owner alone; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'merge_accounts',
    args: { p_keep: null, p_drop: null, p_reason: 'matrix' },
    expect: OWNER_ONLY,
    note: 'account_identity (0303): the owner alone; null ids are INVALID_ARGUMENT before the PIN grant is spent, nothing is written',
    drop: 29,
  },
  // ── loyalty: the guest's own card and points ──
  {
    kind: 'rpc', schema: 'app', name: 'my_loyalty',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: 'loyalty (0305): the caller\'s own points only; the anonymous café session has no profile (ACCOUNT_REQUIRED); read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_member_card',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: 'loyalty (0305): the caller\'s own card only (created on first call, idempotent after); ACCOUNT_REQUIRED for the anonymous café session',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'rotate_member_card',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: 'loyalty (0305): rotates the CALLER\'s own card secret only (no argument names another profile); ACCOUNT_REQUIRED for the anonymous café session',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'link_guest_session',
    args: { p_member_token: 'TP-00000000-000000' },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: 'loyalty (0305): an anonymous café session with a live table session only; a signed-in account is FORBIDDEN and the matrix\'s anonymous session has no table session (SESSION_EXPIRED); nothing is written',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_public',
    args: {},
    expect: SELF_ANON_OK,
    note: 'loyalty (0305): public by design; {enabled} only, never raises',
    drop: 29,
  },
  // ── loyalty: the desk (cashier, shop_staff, court_desk, manager, owner) ──
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_identify',
    args: { p_code: 'TP-00000000-000000', p_venue_id: null },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0305; 0308): an unknown member code is answered {error: MEMBER_CODE_INVALID} past the guard (the miss is counted); the audit row is written only on a match',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_tab_customer',
    args: { p_tab_id: NIL_UUID, p_customer_id: null },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0305): a nil tab is TAB_NOT_FOUND past the guard',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_redeem',
    args: {
      p_tab_id: NIL_UUID,
      p_points: null,
      p_reward_id: null,
      p_idempotency_key: 'matrix-loyalty-redeem',
      p_member_token: null,
    },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0305; 0308 p_member_token): neither points nor a reward is INVALID_ARGUMENT before the key is claimed and before any token or PIN grant is spent',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_unredeem',
    args: { p_adjustment_id: NIL_UUID },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0305): a nil adjustment is INVALID_ARGUMENT (not a loyalty redemption) past the guard',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_till_terms',
    args: { p_venue_id: VENUE_A },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (integration): the till\'s terms and active rewards; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_court_reward',
    args: { p_tab_id: NIL_UUID },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0403): the free court hour on a tab\'s booking; a nil tab is TAB_NOT_FOUND past the guard; read-only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_customer',
    args: { p_profile_id: NIL_UUID },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0305; 0308 c43): the desk roles, as every other loyalty desk read; a nil profile is MEMBER_NOT_FOUND past the guard',
    drop: 29,
  },
  // ── loyalty: management ──
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_adjust',
    args: { p_profile_id: NIL_UUID, p_delta: 1, p_reason: null },
    expect: MANAGER_UP,
    note: 'loyalty (0305): managers and the owner; no reason is REASON_REQUIRED, nothing is written',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_admin',
    args: {},
    expect: MANAGER_UP,
    note: 'loyalty (0305): managers and the owner; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_loyalty_settings',
    args: { p_patch: null },
    expect: OWNER_ONLY,
    note: 'loyalty (0305): the owner alone; a null patch is INVALID_ARGUMENT, nothing is written',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_loyalty_tier',
    args: { p_tier: null },
    expect: OWNER_ONLY,
    note: 'loyalty (0305): the owner alone; a null tier is INVALID_ARGUMENT',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delete_loyalty_tier',
    args: { p_tier_id: NIL_UUID },
    expect: OWNER_ONLY,
    note: 'loyalty (0305): the owner alone; a nil tier is INVALID_ARGUMENT',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_loyalty_reward',
    args: { p_reward: null },
    expect: OWNER_ONLY,
    note: 'loyalty (0305): the owner alone; a null reward is INVALID_ARGUMENT',
    drop: 29,
  },
  // ── loyalty and account identity: internals (no client grant) ──
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_nightly',
    args: {},
    expect: ex<RpcExpectation>('denied'),
    note: 'loyalty_promotions (0306): the tp_loyalty_nightly cron body, service_role only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_recompute',
    args: { p_profile: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: 'loyalty (0305): internal; the ledger trigger and the nightly run call it',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_token_profile',
    args: { p_token: 'TP-00000000-000000' },
    expect: ex<RpcExpectation>('denied'),
    note: 'loyalty (0305): internal; a client never resolves a token to a profile id directly',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'merge_profiles_internal',
    args: { p_keep: NIL_UUID, p_drop: NIL_UUID, p_reason: 'matrix' },
    expect: ex<RpcExpectation>('denied'),
    note: 'account_identity (0303): internal; only merge_accounts, the sign-up claim and the 0303 run call it',
    drop: 29,
  },  // ── 0310 tournaments_money_lifecycle (the role first, then a nil tournament) ──
  {
    kind: 'rpc', schema: 'app', name: 'tournament_close',
    args: { p_tournament_id: NIL_UUID },
    expect: DESK_UP,
    note: '0310 (c24): the court desk, managers and the owner; a nil tournament is TOURNAMENT_NOT_FOUND before the row lock',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_finish',
    args: { p_tournament_id: NIL_UUID, p_reason: 'matrix' },
    expect: MANAGER_UP,
    note: '0310 (c28): managers and the owner; a nil tournament is TOURNAMENT_NOT_FOUND before the row lock',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_refunds_due',
    args: {},
    expect: MANAGER_UP,
    note: '0310 (c9): managers and the owner read the tournament entry money their branch owes back (the role before the branch, R57)',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_close_internal',
    args: { p_tournament_id: NIL_UUID, p_by: 'staff' },
    expect: ex<RpcExpectation>('denied'),
    note: '0310 (c24): internal; the sweep and tournament_close call it',
    drop: 30,
  },
  // ── 0314: usernames and photo frames (Edit profile, Phase 2) ─────────────
  // The caller's own profile only. Each probe is refused past the guard
  // (an invalid name, an unknown frame) or only reads, so nothing is written;
  // the anonymous café session has no profile (ACCOUNT_REQUIRED).
  {
    kind: 'rpc', schema: 'app', name: 'username_check',
    args: { p_username: 'matrix-probe' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0314: answers about one name for the caller; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'suggest_username',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0314: a free name built from the caller\'s own name; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_username',
    args: { p_username: 'a' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0314: the caller\'s own username; a one-letter name is USERNAME_INVALID, so nothing is written',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_frames',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0314: the caller\'s own frame picker; read-only',
    drop: 29,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_frame',
    args: { p_frame: 'matrix-never' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0314: the caller\'s own frame; an unknown id is FRAME_INVALID, so nothing is written',
    drop: 29,
  },
  {
    kind: 'select',
    name: 'username_holds',
    expect: ex<SelectExpectation>('denied'),
    note: '0314: no client grant; only the username definers read it',
    drop: 29,
  },
  {
    kind: 'write',
    name: 'username_holds',
    op: 'insert',
    payload: { username: 'matrix', profile_id: NIL_UUID, released_at: '2030-01-01T00:00:00Z', reason: 'changed' },
    expect: ex<WriteExpectation>('denied'),
    note: '0314: no client write grant; the username definers and the tombstone trigger write it',
    drop: 29,
  },
  // ── 0313 staff_screenshot_report ──
  {
    kind: 'rpc', schema: 'app', name: 'log_staff_screenshot',
    args: { p_venue_id: NIL_UUID, p_route: '/staff' },
    expect: STAFF_ANY,
    note: '0313: any active staff member reports a screenshot; a nil branch is VENUE_MISMATCH past the guard, nothing is written',
    drop: 30,
  },
  // ── 0322 shop_price_watch ──
  {
    kind: 'rpc', schema: 'app', name: 'set_shop_price_watch',
    args: { p_variant_id: NIL_UUID, p_url: 'https://supplier.example.com/p/1' },
    expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0322: shop assistant, manager, owner (shop_staff is not a matrix principal); a nil size is VARIANT_NOT_FOUND past the guard, nothing is written',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'record_shop_supplier_price',
    args: { p_variant_id: NIL_UUID, p_url: 'https://supplier.example.com/p/1', p_price_iqd: null, p_error: 'matrix-never' },
    expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0322: the shop desk PC reports a read; an error outside the closed list is INVALID_ARGUMENT past the guard, nothing is written',
    drop: 30,
  },
  {
    kind: 'select',
    name: 'shop_price_watches',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0322: managers, the owner and the shop assistants of the branch read it; no probe row is planted, so management reads silence too',
    drop: 30,
  },
  {
    kind: 'write',
    name: 'shop_price_watches',
    op: 'insert',
    payload: { variant_id: NIL_UUID, url: 'https://supplier.example.com/p/1' },
    expect: ex<WriteExpectation>('denied'),
    note: '0322: no client write grant; app.set_shop_price_watch and app.record_shop_supplier_price only',
    drop: 30,
  },
  // ── 0323 checklist_schedules ──
  {
    kind: 'rpc', schema: 'app', name: 'save_checklist',
    args: { p_venue_id: VENUE_A, p_template_id: null, p_expected_version: 0, p_spec: {} },
    expect: OWNER_ONLY,
    note: '0323: the owner writes a scheduled list; an empty spec is TEXT_BOTH_LANGUAGES_REQUIRED past the guard, nothing is written',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'archive_checklist',
    args: { p_template_id: NIL_UUID, p_expected_version: 1 },
    expect: OWNER_ONLY,
    note: '0323: the owner archives a list; a nil list is CHECKLIST_NOT_FOUND past the guard, nothing is written',
    drop: 30,
  },
  {
    kind: 'rpc', schema: 'app', name: 'checklist_staff_options',
    args: { p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0323: MGMT at the branch: the people a list can be for (the editor\'s picker)',
    drop: 30,
  },
  {
    kind: 'select',
    name: 'checklist_assignees',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0323: MGMT at the branch read a people list\'s names; no probe row is planted, so management reads silence too (tests/checklists.test.ts)',
    drop: 30,
  },
  {
    kind: 'write',
    name: 'checklist_assignees',
    op: 'insert',
    payload: { template_id: NIL_UUID, staff_id: NIL_UUID, venue_id: VENUE_A },
    expect: ex<WriteExpectation>('denied'),
    note: '0323: no client write grant; app.save_checklist replaces the people whole',
    drop: 30,
  },
  // ── 0325 assistant_search_recall ──
  {
    kind: 'rpc', schema: 'app', name: 'search_fold',
    args: { p_text: 'الحجز ٤٥' }, expect: SELF_ANON_OK,
    note: '0325: pure text folding, never raises; granted to anon+authenticated because the assistant_chunks.tsv generated column evaluates it as the writing role',
    drop: 30,
  },
  // ── 0329 assistant_writes_service_only ──
  {
    kind: 'write',
    name: 'assistant_messages',
    op: 'insert',
    payload: { conversation_id: NIL_UUID, seq: 1, role: 'user', content: [] },
    expect: ex<WriteExpectation>('denied'),
    note: '0329: no client INSERT grant, owner included (0108 granted it): a planted row could put text into the model\'s history or figures into the gate; the edge functions write it as the service role. Not discriminating for the owner: the NIL_UUID conversation fails the FK (23503) even with the grant, and runWrite reads any error as denied; the real guard is tests/assistant-rls.test.ts ("0329: nobody, the owner included…"), which inserts into a real conversation and asserts 42501',
    drop: 30,
  },
  {
    kind: 'write',
    name: 'assistant_calls',
    op: 'insert',
    payload: { message_id: NIL_UUID, call_no: 1, model: 'claude-opus-5-5' },
    expect: ex<WriteExpectation>('denied'),
    note: '0329: no client INSERT grant, owner included (0108 granted it): a planted call falsifies the spend the usage page and the cost ceiling read. Not discriminating for the owner: the NIL_UUID message fails the FK (23503) even with the grant, and runWrite reads any error as denied; the real guard is tests/assistant-rls.test.ts ("0329: nobody, the owner included…"), which inserts into a real message and asserts 42501',
    drop: 30,
  },
  // ── 0331 legacy_reports ──
  {
    kind: 'select',
    name: 'legacy_reports',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0331: only the owner reads the pre-system monthly reports; the runner plants the real ones (scripts/lib/legacy-reports.mjs)',
    drop: 30,
  },
  {
    kind: 'select',
    name: 'legacy_report_figures',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0331: as legacy_reports',
    drop: 30,
  },
  {
    kind: 'write',
    name: 'legacy_reports',
    op: 'insert',
    payload: { id: NIL_UUID, venue_id: NIL_UUID, department: 'padel' },
    expect: ex<WriteExpectation>('denied'),
    note: '0331: no client write grant, owner included; the service role loads them (scripts/db-legacy-reports.mjs)',
    drop: 30,
  },
  {
    kind: 'write',
    name: 'legacy_report_figures',
    op: 'insert',
    payload: { report_id: NIL_UUID, venue_id: NIL_UUID, source: 'table', position: 1, category: 'total', label_stated: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: '0331: no client write grant, owner included',
    drop: 30,
  },
  // ── 0332 staff_rewards (staff-rewards.test.ts) ──
  // Money about a named person: the owner reads the table; each person reads
  // only their own count and rewards through app.my_rewards. No client write.
  {
    kind: 'write',
    name: 'staff_rewards',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0332: no client write grant: app.set_staff_reward and app.end_staff_reward only',
    drop: 31,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_rewards',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: '0332: any active staff member at the branch: their own order count and rewards this business month, never anyone else\'s',
    drop: 31,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_rewards_board',
    args: { p_venue_id: VENUE_A }, expect: OWNER_ONLY,
    note: '0332: the owner at the branch: every waiter, cashier and manager by name with their count and rewards',
    drop: 31,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_staff_reward',
    args: { p_venue_id: VENUE_A, p_staff_id: NIL_UUID, p_target: 1, p_reward_iqd: 1000 }, expect: OWNER_ONLY,
    note: '0332: the owner; an unknown person stops at REWARD_STAFF_INVALID, so nothing is written',
    drop: 31,
  },
  {
    kind: 'rpc', schema: 'app', name: 'end_staff_reward',
    args: { p_id: NIL_UUID }, expect: OWNER_ONLY,
    note: '0332: the owner; an unknown reward is REF_NOT_FOUND',
    drop: 31,
  },
  // ── 0333 reward_wages (reward-wages.test.ts) ──
  // The bonuses a closed month earned: the owner reads them (no probe row is
  // planted, so the owner reads silence too); the unlock bookkeeping is read
  // by no client. Only app.reward_sweep (service role) writes either.
  {
    kind: 'select',
    name: 'staff_reward_earnings',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0333: the owner at the branch reads the earned bonuses; no probe row is planted, so everyone reads silence (tests/reward-wages.test.ts reads real rows)',
    drop: 32,
  },
  {
    kind: 'write',
    name: 'staff_reward_earnings',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0333: no client write grant: app.reward_sweep (service role) only',
    drop: 32,
  },
  {
    kind: 'select',
    name: 'staff_reward_unlocks',
    expect: ex<SelectExpectation>('denied'),
    note: '0333: push bookkeeping, no client grant at all',
    drop: 32,
  },
  {
    kind: 'write',
    name: 'staff_reward_unlocks',
    op: 'insert',
    payload: { reward_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0333: no client write grant: app.reward_sweep (service role) only',
    drop: 32,
  },
  // ── 0334 play_profile_coach_levels (play-profile-coach-levels.test.ts) ──
  // The play survey's writer: the caller's own profile only. An anonymous café
  // session has no profile (ACCOUNT_REQUIRED); everyone else is refused the bad
  // level (INVALID_PLAY_PROFILE), so nothing is written.
  {
    kind: 'rpc', schema: 'app', name: 'set_my_play_profile',
    args: { p_level: 'pro', p_years: null, p_wants: null },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0334: the caller\'s own profile only; an unknown level is INVALID_PLAY_PROFILE, so nothing is written',
    drop: 33,
  },
  // ── 0340 online_payments_paused (online-payments-paused.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'online_payments_live',
    args: {},
    expect: SELF_AUTHED,
    note: '0340: publicByDesign; a harmless boolean (the platform lock on online payments), never raises',
    drop: 33,
  },  // ── 0370 open_matches_pay_at_desk (matches-pay-at-desk.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'match_pay_at_desk',
    args: {},
    expect: SELF_AUTHED,
    note: '0370: publicByDesign; a harmless boolean (open-match seats are paid at the desk), never raises',
    drop: 33,
  },
  // ── 0341 staff_activity (staff-activity.test.ts) ──
  // Who is on which app and what they last did: the owner reads it through
  // app.staff_activity_board only. No client reads or writes the table.
  {
    kind: 'select',
    name: 'staff_activity',
    expect: ex<SelectExpectation>('denied'),
    note: '0341: no client grant at all; app.staff_activity_board (owner) reads it',
    drop: 33,
  },
  {
    kind: 'write',
    name: 'staff_activity',
    op: 'insert',
    payload: { staff_id: NIL_UUID, surface: 'operator' },
    expect: ex<WriteExpectation>('denied'),
    note: '0341: no client write grant: app.staff_activity_ping and the audit_log trigger only',
    drop: 33,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_activity_ping',
    args: { p_surface: 'operator', p_state: 'bogus', p_screen: null, p_app_version: null }, expect: STAFF_ANY,
    note: '0341: any active staff member, for their own row only; an unknown state is INVALID_ARGUMENT, so nothing is written',
    drop: 33,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_activity_board',
    args: {}, expect: OWNER_ONLY,
    note: '0341: the owner: every active staff member at the branches in scope with their operator and mobile activity',
    drop: 33,
  },
  // ── 0342 customer_discounts (customer-discounts.test.ts) ──
  // A customer's standing discount and a booking's court discount: no client
  // grant on either table; the till and desk read and write them through the
  // RPCs below, with no PIN. A nil id fails past the role guard.
  {
    kind: 'select',
    name: 'customer_discounts',
    expect: ex<SelectExpectation>('denied'),
    note: '0342: no client grant; app.customer_discount and app.bill_customer_discount read it',
    drop: 34,
  },
  {
    kind: 'write',
    name: 'customer_discounts',
    op: 'insert',
    payload: { customer_id: NIL_UUID, cafe_kind: 'percent', cafe_value: 10000, reason: 'other', set_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0342: no client write grant: app.set_customer_discount only',
    drop: 34,
  },
  {
    kind: 'select',
    name: 'reservation_court_discounts',
    expect: ex<SelectExpectation>('denied'),
    note: '0342: no client grant; app.bill_customer_discount reads it, court_fee_remaining subtracts it',
    drop: 34,
  },
  {
    kind: 'write',
    name: 'reservation_court_discounts',
    op: 'insert',
    payload: { reservation_id: NIL_UUID, kind: 'percent', value: 10000, reason: 'other', standing: false, applied_by: NIL_UUID, authorized_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0342: no client write grant: app.apply_customer_court_discount only',
    drop: 34,
  },
  {
    kind: 'select',
    name: 'reservation_loyalty_rewards',
    expect: ex<SelectExpectation>('denied'),
    note: '0403: no client grant; app.loyalty_court_reward reads it, court_fee_remaining subtracts it',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'reservation_loyalty_rewards',
    op: 'insert',
    payload: { reservation_id: NIL_UUID, tab_id: NIL_UUID, profile_id: NIL_UUID, reward_id: NIL_UUID, points: 1, amount_iqd: 1, applied_by: NIL_UUID, authorized_by: NIL_UUID, proof: 'pin' },
    expect: ex<WriteExpectation>('denied'),
    note: '0403: no client write grant: app.loyalty_redeem only',
    drop: 38,
  },
  {
    kind: 'select',
    name: 'customer_discount_waivers',
    expect: ex<SelectExpectation>('denied'),
    note: '0342: no client grant; the two apply RPCs and app.bill_customer_discount read it',
    drop: 34,
  },
  {
    kind: 'write',
    name: 'customer_discount_waivers',
    op: 'insert',
    payload: { tab_id: NIL_UUID, waived_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0342: no client write grant: apply_customer_discount / apply_customer_court_discount with p_kind none only',
    drop: 34,
  },
  {
    kind: 'rpc', schema: 'app', name: 'customer_discount',
    args: { p_customer_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: '0342: court_desk|cashier|shop_staff|manager|owner; nil customer fails CUSTOMER_NOT_FOUND past the guard',
    drop: 34,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_customer_discount',
    args: { p_customer_id: NIL_UUID, p_cafe_kind: 'percent', p_cafe_value: 10000, p_reason: 'other' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: '0342: any till or desk staff, no PIN; nil customer fails CUSTOMER_NOT_FOUND past the guard, nothing written',
    drop: 34,
  },
  {
    kind: 'rpc', schema: 'app', name: 'apply_customer_discount',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: '0342: any till or desk staff, no PIN; nil tab fails TAB_NOT_FOUND past the guard',
    drop: 34,
  },
  {
    kind: 'rpc', schema: 'app', name: 'apply_customer_court_discount',
    args: { p_reservation_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      branch_b_manager: 'execute',
    }),
    note: '0342: court_desk|cashier|manager|owner, no PIN; nil booking fails RESERVATION_NOT_FOUND past the guard',
    drop: 34,
  },
  {
    kind: 'rpc', schema: 'app', name: 'bill_customer_discount',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', manager: 'execute', owner: 'execute',
      // F-67 (real guard / policy outcome):
      shop_staff: 'execute', branch_b_manager: 'execute',
    }),
    note: '0342: court_desk|cashier|shop_staff|manager|owner; nil tab fails TAB_NOT_FOUND past the guard',
    drop: 34,
  },
  // ── 0478–0479: the cash drivers hold and customers' deliveries (driver-cash.test.ts, customer-deliveries.test.ts) ──
  // No client grant on either table. The matrix has no driver among its
  // principals: the driver's own RPCs refuse everyone here, and the two tests
  // above prove what a driver gets. Every probe stops before it writes.
  {
    kind: 'select',
    name: 'driver_cash_entries',
    expect: ex<SelectExpectation>('denied'),
    note: '0478: no client grant; the app.driver_cash_*, receipt and delivery RPCs only',
    drop: 36,
  },
  {
    kind: 'write',
    name: 'driver_cash_entries',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0478: no client grant; the app.driver_cash_*, receipt and delivery RPCs only',
    drop: 36,
  },
  {
    kind: 'select',
    name: 'customer_deliveries',
    expect: ex<SelectExpectation>('denied'),
    note: '0479: no client grant; names, phones and addresses, through the app.delivery_* RPCs only',
    drop: 36,
  },
  {
    kind: 'write',
    name: 'customer_deliveries',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0479: no client grant; names, phones and addresses, through the app.delivery_* RPCs only',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'driver_cash_overview',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0478: MGMT at the branch',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'driver_cash_history',
    args: { p_driver_id: NIL_UUID, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0478: MGMT at the branch; an unknown person has no entries',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'driver_cash_move',
    args: { p_driver_id: NIL_UUID, p_kind: 'matrix', p_amount_iqd: 1, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0478: MGMT at the branch; an unknown kind is INVALID_ARGUMENT:kind past the guard',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'driver_cash_count',
    args: { p_driver_id: NIL_UUID, p_counted_iqd: -1, p_expected_iqd: 0, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0478: MGMT at the branch; a count below 0 is INVALID_ARGUMENT:counted past the guard',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'driver_cash_void',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: MANAGER_UP,
    note: '0478: MGMT at the entry\'s branch; an unknown entry is REF_NOT_FOUND',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_driver_cash',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0478: a driver alone, their own',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'receipt_from_balance',
    args: { p_receipt_id: NIL_UUID, p_amount_iqd: 1 }, expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0478: a driver alone, a receipt they filed',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delivery_drivers',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', cashier: 'execute', manager: 'execute', owner: 'execute' }),
    note: '0479: cashier|manager|owner at the branch',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delivery_open',
    args: { p_driver_id: NIL_UUID, p_customer_name: '', p_phone: '', p_address: '', p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', cashier: 'execute', manager: 'execute', owner: 'execute' }),
    note: '0479: cashier|manager|owner at the branch; no name is INVALID_ARGUMENT past the guard, nothing written',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delivery_save',
    args: { p_tab_id: NIL_UUID, p_driver_id: NIL_UUID, p_customer_name: 'x', p_phone: '0', p_address: 'x' }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', cashier: 'execute', manager: 'execute', owner: 'execute', branch_b_manager: 'execute' }),
    note: '0479: cashier|manager|owner at the bill\'s branch; an unknown bill is TAB_NOT_FOUND',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'deliveries_today',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', cashier: 'execute', manager: 'execute', owner: 'execute' }),
    note: '0479: cashier|manager|owner at the branch',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_deliveries',
    args: { p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0479: a driver alone, their own',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delivery_step',
    args: { p_delivery_id: NIL_UUID, p_step: 'on_the_way' }, expect: MANAGER_UP,
    note: '0479: its driver, or MGMT at the branch; an unknown one is DELIVERY_NOT_FOUND',
    drop: 36,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delivery_pay',
    args: { p_delivery_id: NIL_UUID, p_method: 'cash', p_expected_total_iqd: 0, p_idempotency_key: 'matrix' }, expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0479: its driver alone',
    drop: 36,
  },
  // ── 0343–0344: the main cash (the safe) and wage advances (main-cash.test.ts) ──
  // The safe is read and written through RPCs only (manager and owner); an
  // advance is the owner's, money about a named person like a wage payment.
  // Every probe below stops at a validation error past the guard, so nothing
  // is written.
  {
    kind: 'select',
    name: 'main_cash_entries',
    expect: ex<SelectExpectation>('denied'),
    note: '0343: no client grant; app.main_cash_overview reads it',
    drop: 35,
  },
  {
    kind: 'write',
    name: 'main_cash_entries',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0343: no client write grant: the app.main_cash_* RPCs and the wage, advance and coach pay RPCs only',
    drop: 35,
  },
  {
    kind: 'write',
    name: 'wage_advances',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0344: no client write grant: app.give_wage_advance and app.undo_wage_advance only',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_overview',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0343: MGMT at the branch: the balance, the month\'s rows and costs; a wage row\'s person hidden from a manager',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_pay',
    args: { p_amount_iqd: 0, p_category: 'other', p_payee: 'matrix', p_paid_from: 'safe', p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0343: MGMT at the branch; an amount of 0 is INVALID_ARGUMENT:amount past the guard, nothing written',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_move',
    args: { p_kind: 'matrix', p_amount_iqd: 1, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0343: MGMT at the branch; an unknown kind is INVALID_ARGUMENT:kind past the guard, nothing written',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_count',
    args: { p_counted_iqd: -1, p_expected_iqd: 0, p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0343: MGMT at the branch; a count below 0 is INVALID_ARGUMENT:counted past the guard, nothing written',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_void',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: MANAGER_UP,
    note: '0343: MGMT at the row\'s branch; an unknown row is REF_NOT_FOUND',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_day_boxes',
    args: { p_day_session_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0343: MGMT at the day\'s branch; an unknown day is REF_NOT_FOUND:day',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'main_cash_hand_in_day',
    args: { p_day_session_id: NIL_UUID, p_boxes: [] }, expect: MANAGER_UP,
    note: '0343: MGMT at the day\'s branch; an unknown day is REF_NOT_FOUND:day, nothing written',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'give_wage_advance',
    args: { p_staff_id: NIL_UUID, p_amount_iqd: 1, p_paid_from: 'safe', p_month: '2099-01-01', p_venue_id: VENUE_A },
    expect: OWNER_ONLY,
    note: '0344: the owner; a month past next month is INVALID_ARGUMENT:month before the person check, nothing written',
    drop: 35,
  },
  {
    kind: 'rpc', schema: 'app', name: 'undo_wage_advance',
    args: { p_id: NIL_UUID, p_reason: 'matrix' }, expect: OWNER_ONLY,
    note: '0344: the owner; an unknown advance is REF_NOT_FOUND',
    drop: 35,
  },
  // ── 0353 court_gender_rules ──
  {
    kind: 'rpc', schema: 'app', name: 'upsert_court_gender_rule',
    // A named court that does not exist -> COURT_NOT_FOUND. Leaving p_court_id
    // null would make it a rule for every court, created for real.
    args: {
      p_name: 'matrix probe', p_gender: 'female', p_days_of_week: [1], p_start_time: '10:00',
      p_end_time: '11:00', p_court_id: NIL_UUID,
    },
    expect: MANAGER_UP,
    note: '0353: manager or owner; a nil court is COURT_NOT_FOUND past the guard, nothing is written',
    drop: 36,
  },
  {
    kind: 'select',
    name: 'court_gender_rules',
    expect: ex<SelectExpectation>('silence'),
    note: '0353: guests read the active rules of open branches, staff their branches\'; no probe row is planted, so every principal reads silence',
    drop: 36,
  },
  {
    kind: 'write',
    name: 'court_gender_rules',
    op: 'insert',
    payload: { name: 'matrix', gender: 'female', days_of_week: [1], start_time: '10:00', end_time: '11:00' },
    expect: ex<WriteExpectation>('denied'),
    note: '0353: no client write grant; app.upsert_court_gender_rule only',
    drop: 36,
  },
  // ── 0354 venue_files (venue-files.test.ts) ──
  // The Files page: management at the branch, an owner_only file the owner's
  // alone. Every probe stops at a validation or not-found error past the
  // guard, so nothing is recorded; the storage helpers answer false.
  {
    kind: 'select',
    name: 'venue_files',
    expect: ex<SelectExpectation>('denied'),
    note: '0354: no client grant; app.venue_files_list reads it, the storage rules through definer helpers',
    drop: 37,
  },
  {
    kind: 'write',
    name: 'venue_files',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0354: no client write grant; app.venue_file_begin / finish / update / delete only',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_files_list',
    args: { p_venue_id: VENUE_A }, expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0354: manager or owner at the branch; read only',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_begin',
    args: {
      p_name: 'matrix.pdf', p_mime: 'application/pdf', p_size_bytes: 1, p_stored_bytes: 1,
      p_encoding: 'matrix', p_venue_id: VENUE_A,
    },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0354: manager or owner at the branch; an unknown encoding is INVALID_ARGUMENT past the guard, nothing recorded',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_finish',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0354: the uploader\'s own unfinished file; a nil id is FILE_NOT_FOUND',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_update',
    args: { p_id: NIL_UUID, p_name: 'matrix' }, expect: MANAGER_UP,
    note: '0354: manager or owner; a nil id is FILE_NOT_FOUND',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_delete',
    args: { p_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0354: the owner, or the manager who added it; a nil id is FILE_NOT_FOUND',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_files_list',
    args: { p_limit: 1 }, expect: OWNER_ONLY,
    note: '0354: owner only, reached through app.assistant_run_tool (tool files_list); read only',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_file_get',
    args: { p_file_id: NIL_UUID }, expect: OWNER_ONLY,
    note: '0354: owner only (tool file_read); a nil id is FILE_NOT_FOUND',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'is_venue_file_path',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0354: pure text, never raises; granted to anon because the venue-files storage policies evaluate it as the reading role',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_object_readable',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0354: false for a name that is not a stored file; policy-evaluated, hence the anon grant',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_object_uploadable',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0354: false for a name nobody was given; policy-evaluated, hence the anon grant',
    drop: 37,
  },
  {
    kind: 'rpc', schema: 'app', name: 'venue_file_object_removable',
    args: { p_name: 'items/matrix/probe.webp' }, expect: SELF_ANON_OK,
    note: '0354: false for a name that is not a stored file; policy-evaluated, hence the anon grant',
    drop: 37,
  },
  // ── 0355 shop_sale_rewards (shop-sale-rewards.test.ts) ──
  // The shop's reward view; the frozen rates are read by no client and the
  // earnings by the owner only (no probe row is planted, so everyone reads
  // silence). Only the settle trigger and app.shop_reward_sweep write them.
  {
    kind: 'rpc', schema: 'app', name: 'shop_reward_info',
    args: {}, expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0355: shop assistant, manager, owner at the branch (shop_staff is not a matrix principal): the percent, each shop size\'s price, cost and reward, and the caller\'s own month',
    drop: 38,
  },
  {
    kind: 'select',
    name: 'shop_sale_reward_rates',
    expect: ex<SelectExpectation>('denied'),
    note: '0355: no client grant at all; written by the tabs_shop_sale_reward trigger',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'shop_sale_reward_rates',
    op: 'insert',
    payload: { tab_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0355: no client write grant: the settle trigger only',
    drop: 38,
  },
  {
    kind: 'select',
    name: 'shop_sale_reward_earnings',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0355: the owner at the branch reads the shop sales rewards; no probe row is planted, so everyone reads silence (tests/shop-sale-rewards.test.ts reads real rows)',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'shop_sale_reward_earnings',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0355: no client write grant: app.shop_reward_sweep (service role) only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'desk_coach_schedule',
    args: { p_venue_id: VENUE_A, p_from: TS_FROM, p_to: TS_TO },
    expect: DESK_UP,
    note: "0356: the court desk's Coaches tab (hours, time off, busy); a window over 7 days is INVALID_ARGUMENT past the guard",
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_insights',
    args: { p_from: DAY_FROM, p_to: DAY_TO, p_cmp_from: '2025-12-01', p_cmp_to: '2025-12-31' },
    expect: { ...OWNER_ONLY, marketing: 'execute' },
    note: '0360: marketing and the owner (marketing is not among the eight principals; tests/marketing-insights.test.ts runs it)',
    drop: 38,
  },
  // ── 0363 protocol_watch (protocol-watch.test.ts) ──
  // A person's push settings: read and written only through the owner's two
  // RPCs; no client grant on the table at all.
  {
    kind: 'select',
    name: 'staff_push_prefs',
    expect: ex<SelectExpectation>('denied'),
    note: '0363: no client grant at all: app.my_push_prefs reads it',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'staff_push_prefs',
    op: 'insert',
    payload: { staff_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0363: no client write grant: app.set_my_push_prefs only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_push_prefs',
    args: {}, expect: OWNER_ONLY,
    note: '0363: the owner, about themselves: {protocol_updates}',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_push_prefs',
    args: { p_protocol_updates: true }, expect: OWNER_ONLY,
    note: '0363: the owner turns their protocol status pushes on or off (state-idempotent)',
    drop: 38,
  },
  // 0362 marketing_plan: the month's content plan. The tables are the owners'
  // alone, as marketing_content; marketing reads through app.marketing_plan.
  {
    kind: 'select',
    name: 'marketing_plans',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0362: the owners at the branch only; no plan is seeded, so the owner sees none here either. tests/marketing-plan.test.ts proves the owner read and the manager silence',
    drop: 38,
  },
  {
    kind: 'select',
    name: 'marketing_plan_ideas',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0362: the owners at the branch only; never a manager',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'marketing_plans',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0362: no client write grant: save_plan_idea, send_marketing_plan, take_back_marketing_plan and decide_marketing_plan only',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'marketing_plan_ideas',
    op: 'insert',
    payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0362: no client write grant: save_plan_idea, remove_plan_idea and decide_marketing_plan only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'marketing_plan',
    args: { p_month: DAY_FROM, p_venue_id: VENUE_A }, expect: { ...OWNER_ONLY, marketing: 'execute' },
    note: '0362: marketing (not in this matrix) and the owners at the branch, never a manager',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_plan_idea',
    args: { p_id: null, p_days: [DAY_FROM], p_title: '', p_venue_id: VENUE_A },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: '0362: marketing at the branch only; every principal here, the manager and the owner included, is refused',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'remove_plan_idea',
    args: { p_id: NIL_UUID }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: '0362: marketing only; every principal here is refused before the idea is looked up',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'send_marketing_plan',
    args: { p_month: DAY_FROM, p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: '0362: marketing at the branch only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'take_back_marketing_plan',
    args: { p_month: DAY_FROM, p_venue_id: VENUE_A }, expect: ex<RpcExpectation>('guarded', { anon: 'denied', marketing: 'execute' }),
    note: '0362: marketing at the branch only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'decide_marketing_plan',
    args: { p_id: NIL_UUID, p_decision: 'approve' }, expect: STAFF_ANY,
    note: '0362: any active staff member; then the owner at the plan\'s branch. An unknown plan is REF_NOT_FOUND',
    drop: 38,
  },
  // ── 0364 ranks_leaderboard (ranks-leaderboard.test.ts) ──
  // The four tables have RLS on and no client grant: every read and write goes
  // through the RPCs below. The board is anon-readable by design (top board_size
  // names "First L." only); the player's own RPCs take any signed-in caller and
  // guard by auth.uid() and row ownership; the desk, manager and owner RPCs by role.
  {
    kind: 'select', name: 'ranks_settings', expect: ex<SelectExpectation>('denied'),
    note: '0364: no client grant at all; read through ranks_board, my_ranks, ranks_desk_results and ranks_admin',
    drop: 38,
  },
  {
    kind: 'write', name: 'ranks_settings', op: 'insert', payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0364: no client write grant: the ranks_* RPCs and the tournament score trigger only',
    drop: 38,
  },
  {
    kind: 'select', name: 'ranks_levels', expect: ex<SelectExpectation>('denied'),
    note: '0364: no client grant at all; read through ranks_board, my_ranks, ranks_desk_results and ranks_admin',
    drop: 38,
  },
  {
    kind: 'write', name: 'ranks_levels', op: 'insert', payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0364: no client write grant: the ranks_* RPCs and the tournament score trigger only',
    drop: 38,
  },
  {
    kind: 'select', name: 'game_results', expect: ex<SelectExpectation>('denied'),
    note: '0364: no client grant at all; read through ranks_board, my_ranks, ranks_desk_results and ranks_admin',
    drop: 38,
  },
  {
    kind: 'write', name: 'game_results', op: 'insert', payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0364: no client write grant: the ranks_* RPCs and the tournament score trigger only',
    drop: 38,
  },
  {
    kind: 'select', name: 'ranks_ledger', expect: ex<SelectExpectation>('denied'),
    note: '0364: no client grant at all; read through ranks_board, my_ranks, ranks_desk_results and ranks_admin',
    drop: 38,
  },
  {
    kind: 'write', name: 'ranks_ledger', op: 'insert', payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0364: no client write grant: the ranks_* RPCs and the tournament score trigger only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_board', args: {}, expect: SELF_ANON_OK,
    note: '0364: public by design, anon included: the top board_size rows only, rank, "First L.", points, level',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_ranks', args: {}, expect: SELF_AUTHED,
    note: '0364: the caller\'s own points, rank, level and results; anon has no grant',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_find_player',
    args: { p_username: 'matrix-no-such-user' }, expect: SELF_AUTHED,
    note: '0364: an exact username lookup (no list); NULL for an unknown one',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_report',
    args: { p_reservation_id: NIL_UUID, p_partner: 'a', p_opponent1: 'b', p_opponent2: 'c', p_won: true, p_score: null },
    expect: SELF_AUTHED,
    note: '0364: guarded by booking ownership, not by role: a booking that is not the caller\'s is RANKS_NOT_ELIGIBLE',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_confirm',
    args: { p_result_id: NIL_UUID, p_accept: true }, expect: SELF_AUTHED,
    note: '0364: guarded by the result\'s side B, not by role: anyone else is RANKS_NOT_YOURS',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_desk_record',
    args: { p_reservation_id: null, p_a1: NIL_UUID, p_a2: null, p_b1: NIL_UUID, p_b2: null, p_winner: 'a', p_score: null },
    expect: DESK_UP,
    note: '0364: court desk, manager, owner; an unknown player is RANKS_PLAYER_NOT_FOUND past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_desk_results',
    args: { p_status: null, p_limit: 1 }, expect: DESK_UP,
    note: '0364: court desk, manager, owner: the latest results at the branches in scope',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_void',
    args: { p_result_id: NIL_UUID, p_reason: 'matrix probe' }, expect: MANAGER_UP,
    note: '0364: manager or owner; an unknown result is NOT_FOUND past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_admin', args: {}, expect: MANAGER_UP,
    note: '0364: manager or owner: the rules and the levels',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_ranks_settings',
    args: { p_patch: { matrix_probe: 1 } }, expect: OWNER_ONLY,
    note: '0364: owner only; an unknown key is INVALID_ARGUMENT, so the probe changes nothing',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_ranks_levels',
    args: { p_levels: [] }, expect: OWNER_ONLY,
    note: '0364: owner only; an empty list is INVALID_VALUE, so the probe changes nothing',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_adjust',
    args: { p_profile_id: NIL_UUID, p_delta: 0, p_note: 'matrix probe' }, expect: OWNER_ONLY,
    note: '0364: owner only; a zero delta is INVALID_VALUE past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'branch_counts',
    args: {}, expect: MANAGER_UP,
    note: "0366: the Branches cards' courts and café tables, per branch the caller manages; read-only",
    drop: 38,
  },
  // ── 0368 customer_facts (customer-facts.test.ts) ──
  // Who the customer is: the guest's own age band, the desk's correction of it,
  // the level a coach, the desk or a manager confirms, and the queue of players
  // whose measured level disagrees with their claim.
  {
    kind: 'rpc', schema: 'app', name: 'set_my_age_band',
    args: { p_band: 'x' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: "0368: the caller's own profile only; an unknown band is INVALID_AGE_BAND, so nothing is written",
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_set_customer_age_band',
    args: { p_customer_id: NIL_UUID, p_band: 'x' }, expect: DESK_UP,
    note: '0368: INVALID_AGE_BAND past the guard, so the probe writes nothing',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_set_customer_level',
    args: { p_customer_id: NIL_UUID, p_level: 'x', p_note: null }, expect: DESK_UP,
    note: '0368, 0401: court desk, manager, owner (no longer a coach: F-70); INVALID_PLAY_PROFILE past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'customer_level_reviews',
    args: { p_limit: 1 }, expect: DESK_UP,
    note: '0368: court desk, manager, owner (and a coach): the players whose games disagree with their claim; read-only',
    drop: 38,
  },
  // ── 0369 customer_analytics (customer-analytics.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'analytics_customers',
    args: { p_from: '2026-10-01', p_to: '2026-10-07' }, expect: OWNER_ONLY,
    note: '0369: app.analytics_guard — the owner, or the transaction of marketing_insights; read-only',
    drop: 38,
  },
  // ── 0375 checklist_live_lines (checklist-live-lines.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'my_checklist_history',
    args: { p_venue_id: VENUE_A }, expect: { ...STAFF_ANY, branch_b_manager: 'guarded' },
    note: "0375: any active staff member at the venue: their own past lists (own copies, their role's shared lists, lists they ticked); read-only",
    drop: 38,
  },
  // ── 0395 queued_rpc (queued-rpc.test.ts) ──
  // An admin save queued offline, replayed exactly once. The dispatcher is
  // security invoker: the guard a guest meets is the claim's; a staff caller
  // with a malformed key is INVALID_ARGUMENT before anything runs.
  {
    kind: 'rpc', schema: 'app', name: 'queued_rpc',
    args: { p_fn: 'set_venue_details', p_args: { p_patch: {} }, p_idempotency_key: 'matrix-never' },
    expect: STAFF_ANY,
    note: '0395: the claim is any active staff; a malformed key is INVALID_ARGUMENT, so nothing runs',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'queued_rpc_claim',
    args: { p_key: 'matrix-never', p_fn: 'set_venue_details' }, expect: STAFF_ANY,
    note: '0395: any active staff; a malformed key is INVALID_ARGUMENT past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'queued_rpc_finish',
    args: { p_key: 'matrix-never', p_result: {} }, expect: STAFF_ANY,
    note: "0395: any active staff; only the caller's own unanswered queued claim, so the probe changes nothing",
    drop: 38,
  },
  // ── 0382 branch_isolation / 0383 second_jobs / 0384 blocked_areas_enforced (LANE DB) ──
  {
    kind: 'rpc', schema: 'app', name: 'shares_branch_with',
    args: { p_staff_id: NIL_UUID }, expect: SELF_ANON_OK,
    note: "0382 (F-28): whether the CALLER shares a branch with that staff id; false for a guest, reveals no row",
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_staff_roles',
    args: {}, expect: SELF_ANON_OK,
    note: "0383 (F-18): the caller's own jobs (main role and second jobs); an empty array for a guest",
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'area_blocked_rpc',
    args: { p_rpc: 'split_evenly' }, expect: SELF_ANON_OK,
    note: "0384 (F-16): whether the caller's own blocked pages cover the RPC; false for a guest and an owner",
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'pre_request',
    args: {}, expect: SELF_ANON_OK,
    note: '0384 (F-16): the PostgREST pre-request hook; returns nothing, raises AREA_BLOCKED only for the caller\'s own blocked pages',
    drop: 38,
  },
  // ── 0393 monitoring_events (monitoring.test.ts) ──
  // Every app reports through app.report_event, signed in or not; it never
  // raises, so every principal executes it (an invalid source is dropped
  // silently, so the probe stores nothing). The panel's reads are the dev
  // role's and the owner's; no matrix principal is a dev.
  {
    kind: 'rpc', schema: 'app', name: 'report_event',
    args: { p_source: 'probe', p_level: 'error', p_kind: 'probe', p_message: 'rls-matrix probe' }, expect: SELF_ANON_OK,
    note: '0393: publicByDesign, anon included; never raises; a source other than operator, mobile or web from a client is dropped, so nothing is written',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'monitoring_events_page',
    args: { p_limit: 1 }, expect: { ...OWNER_ONLY, dev: 'execute' },
    note: '0393: the dev role and the owner: the Monitoring page\'s events, newest first; read-only',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'monitoring_summary',
    args: { p_bucket: 'hour' }, expect: { ...OWNER_ONLY, dev: 'execute' },
    note: '0393: the dev role and the owner: the Monitoring page\'s counts; read-only',
    drop: 38,
  },
  // ── 0389–0391 OP-BACK (F-36, F-40, F-51, F-61) ──
  {
    kind: 'rpc', schema: 'app', name: 'create_shop_product',
    args: { p_category_id: NIL_UUID, p_name_en: 'Matrix', p_name_ar: 'مصفوفة', p_size_name_en: 'One', p_size_name_ar: 'واحد', p_price_iqd: 1 },
    expect: { ...MANAGER_UP, shop_staff: 'execute' },
    note: '0389 (F-36): shop assistant, manager, owner; with no idempotency key it is INVALID_ARGUMENT past the guard, so nothing is written',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'tournament_confirm_entry',
    args: { p_entry_id: NIL_UUID }, expect: DESK_UP,
    note: '0390 (F-40): court desk, manager, owner; the nil entry is TOURNAMENT_ENTRY_NOT_FOUND past the guard',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'closed_day_bookings',
    args: { p_dates: [] }, expect: MANAGER_UP,
    note: '0390 (F-51): manager or owner at the resolved branch; a read, no dates lists nothing',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'discard_staff_media',
    args: { p_paths: [] }, expect: STAFF_ANY,
    note: '0391 (F-61): any active staff, only their own unclaimed uploads; no paths marks nothing',
    drop: 38,
  },
  // ── 0401 coach_student_level (coach-student-level.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'coach_set_student_level',
    args: { p_enrolment_id: NIL_UUID, p_level: 'x', p_note: null },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0401 (F-70): a coach only (app.coach_self), which no matrix principal is: FORBIDDEN for every account, staff included; a coach with a nil enrolment would be REF_NOT_FOUND, nothing written',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_visible_to_me',
    args: { p_staff_id: NIL_UUID }, expect: SELF_ANON_OK,
    note: "0400 (F-27): whether the CALLER may see that staff row; false for a guest, reveals no row",
    drop: 38,
  },
  // ── 0405 assistant_concurrency ──
  {
    kind: 'write',
    name: 'assistant_conversations',
    op: 'update',
    payload: { tokens: { cost_micros: 0 } },
    expect: ex<WriteExpectation>('denied'),
    note: '0405: no client UPDATE grant, owner included (0108 granted title, scopes, range, handles, tokens, updated_at): an owner session could rewrite the chat\'s spend or its handle table; scopes, model and archiving move through definer RPCs, the rest through the service role. Discriminating: with the old column grant every authenticated principal got RLS silence on the NIL_UUID row (no error, read as allowed); without it PostgREST answers 42501. tests/assistant-rls.test.ts ("0405: nobody, the owner included…") updates a real conversation',
    drop: 38,
  },
  // ── 0422 assistant_feedback_monitoring (assistant-feedback.test.ts, assistant-weekly.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'assistant_rate_message',
    args: { p_message_id: NIL_UUID, p_rating: 1 }, expect: MANAGER_UP,
    note: '0422, a manager too since 0475: rates an answer of their own chat; the nil message is ASSISTANT_MESSAGE_NOT_FOUND past the guard, nothing written',
    drop: 38,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_weekly_page',
    args: { p_weeks: 1 }, expect: { ...OWNER_ONLY, dev: 'execute' },
    note: '0422: the dev role and the owner: the Monitoring page\'s assistant weeks, computed live; read-only',
    drop: 38,
  },
  {
    kind: 'select',
    name: 'assistant_feedback',
    expect: ex<SelectExpectation>('silence', { anon: 'denied' }),
    note: '0422: granted to authenticated; the policy shows the owner only the rows they rated (no probe row is planted, so the owner reads silence too); anon has no grant',
    drop: 38,
  },
  {
    kind: 'write',
    name: 'assistant_feedback',
    op: 'insert',
    payload: { message_id: NIL_UUID, rated_by: NIL_UUID, rating: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: '0422: no client write grant, owner included: app.assistant_rate_message is the only writer. Not discriminating for the owner (the NIL_UUID message fails the FK too); tests/assistant-feedback.test.ts asserts 42501 on insert, update and delete',
    drop: 38,
  },
  // ── 0410 loyalty_deals_perks (loyalty-deals-perks.test.ts) ──
  {
    kind: 'select',
    name: 'loyalty_tier_perks',
    expect: ex<SelectExpectation>('denied'),
    note: '0410: no client grant; read through loyalty_admin, my_loyalty and loyalty_tab_benefits',
    drop: 39,
  },
  {
    kind: 'write',
    name: 'loyalty_tier_perks',
    op: 'insert',
    payload: { kind: 'custom', name_en: 'x', name_ar: 'x' },
    expect: ex<WriteExpectation>('denied'),
    note: '0410: no client write grant; the owner writes a tier privilege through upsert_loyalty_tier_perk',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_deals',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0410: the listed deals and the caller\'s own pick only; the anonymous café session has no profile (ACCOUNT_REQUIRED); read-only',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'pick_deal',
    args: { p_promotion_id: null },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0410: writes the CALLER\'s own member card only (no argument names another profile); null clears a pick, and no matrix principal holds one, so nothing is written; ACCOUNT_REQUIRED for the anonymous café session',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_promotion_app',
    args: { p_id: NIL_UUID, p_in_app: true, p_blurb_en: null, p_blurb_ar: null },
    expect: OWNER_ONLY,
    note: '0410: the owner alone lists a promotion in the app; the nil promotion is PROMOTION_NOT_FOUND past the guard, nothing is written',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'upsert_loyalty_tier_perk',
    args: { p_perk: null },
    expect: OWNER_ONLY,
    note: '0410: the owner alone; a null privilege is INVALID_ARGUMENT',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delete_loyalty_tier_perk',
    args: { p_perk_id: NIL_UUID },
    expect: OWNER_ONLY,
    note: '0410: the owner alone; a nil privilege is INVALID_ARGUMENT, nothing is deleted',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_tab_benefits',
    args: { p_tab_id: NIL_UUID },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: '0410: what the tab customer\'s card gives on a bill, for the desk roles; a nil tab is TAB_NOT_FOUND past the guard; read-only',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_perks_refresh',
    args: { p_tab_id: NIL_UUID, p_device_id: null },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: '0410: the desk roles bring a member\'s free add-ons in line with the bill; a nil tab is TAB_NOT_FOUND past the guard, nothing is written',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_perks_plan',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: '0410: internal; loyalty_perks_refresh and loyalty_tab_benefits call it',
    drop: 39,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_picked_deal',
    args: { p_profile: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: '0410: internal; nobody reads another member\'s picked deal directly',
    drop: 39,
  },
  // ── 0412 legacy_cafe_history (legacy-cafe.test.ts) ──
  // The old café till's sales: the owner reads them, nobody writes them
  // (migration 0413 loads the rows on every database, so 'rows' is real).
  {
    kind: 'select',
    name: 'legacy_cafe_hours',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0412: only the owner reads the old till\'s day-hours',
    drop: 40,
  },
  {
    kind: 'select',
    name: 'legacy_cafe_item_days',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0412: as legacy_cafe_hours',
    drop: 40,
  },
  {
    kind: 'select',
    name: 'legacy_cafe_products',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0412: as legacy_cafe_hours; the owner\'s stated costs are his alone',
    drop: 40,
  },
  {
    kind: 'select',
    name: 'legacy_cafe_days',
    expect: ex<SelectExpectation>('silence', { anon: 'denied', owner: 'rows' }),
    note: '0412: a security_invoker view over legacy_cafe_hours, so the same rule',
    drop: 40,
  },
  {
    kind: 'write',
    name: 'legacy_cafe_hours',
    op: 'insert',
    payload: { venue_id: NIL_UUID, day: '2001-01-01', hour: 1, item_lines: 0, units: 0, items_gross_iqd: 0, tickets: 0 },
    expect: ex<WriteExpectation>('denied'),
    note: '0412: no client write grant, owner included; migration 0413 loads the rows',
    drop: 40,
  },
  {
    kind: 'write',
    name: 'legacy_cafe_item_days',
    op: 'insert',
    payload: { venue_id: NIL_UUID, day: '2001-01-01', product: 'x', unit_price_iqd: 1, units: 1 },
    expect: ex<WriteExpectation>('denied'),
    note: '0412: no client write grant, owner included',
    drop: 40,
  },
  {
    kind: 'write',
    name: 'legacy_cafe_products',
    op: 'insert',
    payload: { venue_id: NIL_UUID, product: 'x', unit_price_iqd: 1, group_key: 'other' },
    expect: ex<WriteExpectation>('denied'),
    note: '0412: no client write grant, owner included (a planted cost would falsify the margins)',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'analytics_cafe_history',
    args: { p_from: '2026-10-01', p_to: '2026-10-07' }, expect: OWNER_ONLY,
    note: '0412: app.analytics_guard — the owner; read-only',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'legacy_cafe_totals',
    args: { p_venues: [NIL_UUID], p_from: '2026-10-01', p_to: '2026-10-07' },
    expect: ex<RpcExpectation>('denied'),
    note: '0412: internal; panel_headline and analytics_cafe_history call it',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'phone_sign_up_status',
    args: { p_phone: '+9647700000099' },
    expect: SELF_ANON_OK,
    note: '0414: the Create account number check, anon by design (taken | free | unknown); throttled per caller, never raises',
    drop: 40,
  },
  {
    kind: 'select',
    name: 'loyalty_reward_vouchers',
    expect: ex<SelectExpectation>('denied'),
    note: '0415: no client grant; the code is a bearer credential; app.my_reward_vouchers reads the caller\'s own',
    drop: 40,
  },
  {
    kind: 'write',
    name: 'loyalty_reward_vouchers',
    op: 'insert',
    payload: { profile_id: NIL_UUID, reward_id: NIL_UUID, code: 'TPV-000000000000', points: 1, expires_at: '2030-01-01T00:00:00Z' },
    expect: ex<WriteExpectation>('denied'),
    note: '0415: no client write grant: redeem_reward, cancel_reward_voucher, use_reward_voucher and the sweep only',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'redeem_reward',
    args: { p_reward_id: NIL_UUID, p_idempotency_key: null },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0415: spends the CALLER\'s own points on a voucher (no argument names another profile); the nil reward is REWARD_NOT_FOUND (or LOYALTY_OFF) past the guard, nothing is written; ACCOUNT_REQUIRED for the anonymous café session',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_reward_voucher',
    args: { p_voucher_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0415: the caller\'s own voucher only (another\'s is VOUCHER_NOT_FOUND); the nil voucher writes nothing; ACCOUNT_REQUIRED for the anonymous café session',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_reward_vouchers',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0415: the caller\'s own vouchers only; it expires the caller\'s own late ones (no matrix principal holds one); ACCOUNT_REQUIRED for the anonymous café session',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'use_reward_voucher',
    args: { p_tab_id: NIL_UUID, p_code: 'TPV-000000000000', p_idempotency_key: null },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: 'loyalty (0415): the till scans a reward voucher, the roles of loyalty_redeem; a nil tab is TAB_NOT_FOUND (or LOYALTY_OFF) past the guard, nothing is written',
    drop: 40,
  },

  // ── staff clock (0442): logging in and out at the club, set hours ─────────────────────────
  // Five tables, RLS on, no client grant: read and written through the RPCs below only.
  ...(['staff_clock_places', 'station_clock_keys', 'staff_shifts', 'staff_clock_devices', 'staff_clock_events'] as const).map(
    (name): MatrixRule => ({
      kind: 'select',
      name,
      expect: ex<SelectExpectation>('denied'),
      note: '0442: no client grant; app.my_clock, app.clock_day, app.clock_setup and app.staff_shifts_get read it',
      drop: 42,
    }),
  ),
  {
    kind: 'rpc', schema: 'app', name: 'my_clock',
    args: { p_venue_id: VENUE_A },
    expect: { ...STAFF_ANY, owner: 'guarded', branch_b_manager: 'guarded' },
    note: '0442: any staff member of the branch but the owner (who never logs); another branch\'s manager is FORBIDDEN:venue_id',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'clock_punch',
    args: {
      p_venue_id: VENUE_A, p_kind: 'matrix', p_code: '000000', p_lat: 0, p_lng: 0, p_accuracy_m: 10,
      p_fix_at: TS_FROM, p_mocked: false, p_device_id: 'matrix-device', p_platform: 'android',
    },
    expect: { ...STAFF_ANY, owner: 'guarded', branch_b_manager: 'guarded' },
    note: '0442: as my_clock; the bad kind stops at INVALID_ARGUMENT:kind past the guard, before any attempt is kept',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'clock_setup',
    args: { p_venue_id: VENUE_A },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0442: MGMT at the branch: the place and the stations, never a secret',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_clock_place',
    args: { p_venue_id: VENUE_A, p_lat: 0, p_lng: 0, p_radius_m: 120, p_max_accuracy_m: 60 },
    expect: OWNER_ONLY,
    note: '0442: the owner; the 0,0 point stops at INVALID_ARGUMENT:location, nothing is written',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'issue_station_clock_key',
    args: { p_station_id: 'MATRIX-NONE' },
    expect: MANAGER_UP,
    note: '0442: MGMT; an unknown station is REF_NOT_FOUND:station_id before the branch check, nothing is written',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'staff_shifts_get',
    args: { p_venue_id: VENUE_A, p_staff_id: NIL_UUID },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0442: MGMT at the branch; the nil person is REF_NOT_FOUND',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_staff_shifts',
    args: { p_venue_id: VENUE_A, p_staff_id: NIL_UUID, p_shifts: [] },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0442: the owner, a manager for anyone but themselves, at the branch; the nil person is REF_NOT_FOUND, nothing is written',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'clock_day',
    args: { p_venue_id: VENUE_A, p_date: '2000-01-01' },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0442: MGMT at the branch; a day outside the 60-day window is INVALID_ARGUMENT:date',
    drop: 42,
  },
  {
    kind: 'rpc', schema: 'app', name: 'clock_reset_device',
    args: { p_venue_id: VENUE_A, p_staff_id: NIL_UUID },
    expect: { ...MANAGER_UP, branch_b_manager: 'guarded' },
    note: '0442: MGMT at the branch, never their own phone; the nil person is REF_NOT_FOUND, nothing is written',
    drop: 42,
  },
  // ── 0443 ranks_touch_level, 0444 ranks_boards (ranks-touch-level.test.ts) ──
  // The Touch Level and the Season Race: derived tables with no client grant, read through
  // ranks_board, my_ranks and the staff reads below.
  {
    kind: 'select', name: 'ranks_level_checks', expect: ex<SelectExpectation>('denied'),
    note: '0443: no client grant at all; read through ranks_board, my_ranks, ranks_admin and ranks_level_checks_list',
    drop: 40,
  },
  {
    kind: 'write', name: 'ranks_level_checks', op: 'insert', payload: { id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0443: no client write grant: written only by the Level check trigger and app.ranks_rebuild',
    drop: 40,
  },
  {
    kind: 'select', name: 'ranks_player_levels', expect: ex<SelectExpectation>('denied'),
    note: '0443: no client grant at all; read through ranks_board, my_ranks, ranks_admin and ranks_level_checks_list',
    drop: 40,
  },
  {
    kind: 'write', name: 'ranks_player_levels', op: 'insert', payload: { profile_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0443: no client write grant: written only by the Level check trigger and app.ranks_rebuild',
    drop: 40,
  },
  {
    kind: 'select', name: 'ranks_result_scores', expect: ex<SelectExpectation>('denied'),
    note: '0443: no client grant at all; read through ranks_board, my_ranks, ranks_admin and ranks_level_checks_list',
    drop: 40,
  },
  {
    kind: 'write', name: 'ranks_result_scores', op: 'insert', payload: { result_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0443: no client write grant: written only by the Level check trigger and app.ranks_rebuild',
    drop: 40,
  },
  {
    kind: 'select', name: 'ranks_rebuild_state', expect: ex<SelectExpectation>('denied'),
    note: '0443: no client grant at all; read through ranks_board, my_ranks, ranks_admin and ranks_level_checks_list',
    drop: 40,
  },
  {
    kind: 'write', name: 'ranks_rebuild_state', op: 'insert', payload: { id: true },
    expect: ex<WriteExpectation>('denied'),
    note: '0443: no client write grant: written only by the Level check trigger and app.ranks_rebuild',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_ranks_rules',
    args: { p_rules: { matrix_probe: 1 } }, expect: OWNER_ONLY,
    note: '0444: owner only; an unknown key is INVALID_ARGUMENT, so the probe changes nothing',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_level_checks_list',
    args: { p_limit: 1 }, expect: MANAGER_UP,
    note: '0444: manager or owner: the Level checks, who gave them and how the players did after; read-only',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_results_to_check',
    args: { p_days: 7 }, expect: DESK_UP,
    note: '0444: court desk, manager, owner: results where the same two pairs flipped the winner within 7 days; read-only',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_staff_confirm',
    args: { p_result_id: NIL_UUID }, expect: DESK_UP,
    note: '0444: court desk, manager, owner confirm a waiting player report; a nil result is NOT_FOUND past the guard',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_edit_result',
    args: { p_result_id: NIL_UUID, p_a1: NIL_UUID, p_a2: null, p_b1: NIL_UUID, p_b2: null, p_winner: 'a', p_score: null, p_reason: 'matrix probe' },
    expect: DESK_UP,
    note: '0444: court desk, manager, owner correct a result; an unknown player is RANKS_PLAYER_NOT_FOUND past the guard, nothing written',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'ranks_coach_record',
    args: { p_a1: 'matrix-no-such-user', p_a2: null, p_b1: 'matrix-no-such-user', p_b2: null, p_winner: 'a', p_score: null },
    expect: ex<RpcExpectation>('guarded', { anon: 'denied' }),
    note: '0444: a coach only (app.coach_self), which no matrix principal is: FORBIDDEN for every account, staff included',
    drop: 40,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_play_level',
    args: { p_level: 'pro' },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0444: the caller\'s own type only; an unknown level is INVALID_PLAY_PROFILE, so nothing is written',
    drop: 40,
  },
  // ── 0445 loyalty_card_gifts (loyalty-card-gifts.test.ts) ──
  {
    kind: 'select',
    name: 'loyalty_stamps',
    expect: ex<SelectExpectation>('denied'),
    note: '0445: the drink card ledger has no client grant; read through my_card_extras and loyalty_card_extras',
    drop: 41,
  },
  {
    kind: 'select',
    name: 'loyalty_perk_lines',
    expect: ex<SelectExpectation>('denied'),
    note: '0445: what a card frees on a bill, no client grant; the till reads it through loyalty_tab_benefits',
    drop: 41,
  },
  {
    kind: 'select',
    name: 'reservation_card_gifts',
    expect: ex<SelectExpectation>('denied'),
    note: '0445: the court hour a card gift took off a booking, no client grant; court_fee_remaining counts it',
    drop: 41,
  },
  {
    kind: 'select',
    name: 'loyalty_stamp_card',
    expect: ex<SelectExpectation>('denied'),
    note: '0445: the drink card settings, no client grant; read through stamp_card_settings',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'stamp_card_settings',
    args: {},
    expect: MANAGER_UP,
    note: '0445: manager or owner read the drink card for Setup › Loyalty; read-only',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_stamp_card',
    args: { p_card: null },
    expect: OWNER_ONLY,
    note: '0445: the owner alone sets the drink card; a null card is INVALID_ARGUMENT past the guard, nothing is written',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_card_extras',
    args: { p_venue_id: null },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0445: the caller\'s own drink card and birthday gifts only (no argument names another profile); ACCOUNT_REQUIRED for the anonymous café session; read-only',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_card_extras',
    args: { p_profile_id: NIL_UUID },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: '0445: a member\'s drink card and the birthday gifts open today (no birth date), for the desk roles; a nil profile is INVALID_ARGUMENT past the guard; read-only',
    drop: 41,
  },
  {
    kind: 'select',
    name: 'loyalty_reward_claims',
    expect: ex<SelectExpectation>('denied'),
    note: '0445 (Redeem in the app): a member\'s Redeem press, no client grant; written by claim_card_reward / claim_card_reward_for_tab, read through the extras',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'claim_card_reward',
    args: { p_kind: 'stamp', p_perk_id: null, p_venue_id: null },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0445 (Redeem in the app): the caller\'s own free drink or gift only (no argument names another profile); ACCOUNT_REQUIRED for the anonymous café session; no principal has a full drink card, so it is REWARD_NOT_READY past the guard and nothing is written',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'claim_card_reward_for_tab',
    args: { p_tab_id: NIL_UUID, p_kind: 'gift', p_perk_id: null, p_device_id: null },
    expect: { ...CASHIER_DESK_UP, shop_staff: 'execute' },
    note: '0445 (Redeem in the app): the desk roles press Redeem for the tab\'s member; a nil tab is TAB_NOT_FOUND past the guard, nothing is written',
    drop: 41,
  },
  {
    kind: 'select',
    name: 'loyalty_deal_vouchers',
    expect: ex<SelectExpectation>('denied'),
    note: '0445 (a deal\'s own QR): a member\'s 15-minute deal code, no client grant; read through my_deal_vouchers',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_deal_vouchers',
    args: {},
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0445 (a deal\'s own QR): the caller\'s own deal codes only; ACCOUNT_REQUIRED for the anonymous café session; read-only',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'redeem_deal',
    args: { p_promotion_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0445 (a deal\'s own QR): the caller\'s own code for a listed deal; a nil deal is DEAL_UNAVAILABLE past the guard, nothing is written',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'cancel_deal_voucher',
    args: { p_voucher_id: NIL_UUID },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_anon_session: 'guarded' }),
    note: '0445 (a deal\'s own QR): cancels only the caller\'s own live code; a nil id changes nothing',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'use_deal_voucher',
    args: { p_tab_id: NIL_UUID, p_code: 'TPD-0000', p_idempotency_key: null, p_device_id: null },
    expect: CASHIER_UP,
    note: '0445 (a deal\'s own QR): the till scans a deal code; a nil tab is TAB_NOT_FOUND past the guard, nothing is written',
    drop: 41,
  },
  {
    kind: 'rpc', schema: 'app', name: 'loyalty_perks_detail',
    args: { p_tab_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: '0445: internal; loyalty_perks_plan and loyalty_perks_refresh call it',
    drop: 41,
  },
  // ── 0449 customer ban + customer tags (customer-ban-tags.test.ts) ──
  // No client grant on either tag table; the record reads and writes them
  // through the RPCs below. A nil id fails past the role guard, nothing is
  // written.
  {
    kind: 'select',
    name: 'customer_tags',
    expect: ex<SelectExpectation>('denied'),
    note: '0449: no client grant; app.customer_ban_and_tags reads it',
    drop: 43,
  },
  {
    kind: 'write',
    name: 'customer_tags',
    op: 'insert',
    payload: { name: 'x', created_by: NIL_UUID, updated_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0449: app.save_customer_tag only',
    drop: 43,
  },
  {
    kind: 'select',
    name: 'customer_tag_members',
    expect: ex<SelectExpectation>('denied'),
    note: '0449: no client grant; app.customer_ban_and_tags reads it',
    drop: 43,
  },
  {
    kind: 'write',
    name: 'customer_tag_members',
    op: 'insert',
    payload: { customer_id: NIL_UUID, tag_id: NIL_UUID, set_by: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: '0449: app.set_customer_tags only',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_customer_ban',
    args: { p_customer_id: NIL_UUID, p_banned: true, p_reason: 'probe' },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', court_desk: 'execute', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0449: the court desk, a manager, the owner ban or lift; a nil customer is CUSTOMER_NOT_FOUND past the guard',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'customer_ban_and_tags',
    args: { p_customer_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', shop_staff: 'execute',
      manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0449: the 0342 discount roles read the ban, tags and catalogue; a nil customer is CUSTOMER_NOT_FOUND',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_customer_tags',
    args: { p_customer_id: NIL_UUID, p_tag_ids: [] },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute', shop_staff: 'execute',
      manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0449: the 0342 discount roles put tags on a customer; a nil customer is CUSTOMER_NOT_FOUND',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'save_customer_tag',
    args: { p_tag_id: null, p_name: '', p_cafe_bp: null, p_court_bp: null },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0449: a manager or the owner sets up tags; an empty name is NAME_LENGTH past the guard',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'delete_customer_tag',
    args: { p_tag_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0449: a manager or the owner; a nil tag is TAG_NOT_FOUND',
    drop: 43,
  },
  {
    kind: 'rpc', schema: 'app', name: 'customer_player_insights',
    args: { p_customer_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', court_desk: 'execute',
      manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0451: the customer_record roles ask for the Player card facts on demand; a nil customer is CUSTOMER_NOT_FOUND past the guard',
    drop: 44,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_checkin_water',
    args: { p_venue_id: null, p_ingredient_id: null, p_qty: 0 },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0454: a manager or the owner sets the water a padel booking includes, at their own branch; a qty of 0 is INVALID_QTY past the guard',
    drop: 45,
  },  {
    kind: 'rpc', schema: 'app', name: 'set_table_free',
    args: { p_table_id: NIL_UUID },
    expect: ex<RpcExpectation>('guarded', {
      anon: 'denied', cashier: 'execute', waiter: 'execute', manager: 'execute', owner: 'execute', branch_b_manager: 'execute',
    }),
    note: '0456: the waiter, the cashier and MGMT mark a busy table empty; a nil table is TABLE_NOT_FOUND past the guard',
    drop: 45,
  },
  {
    kind: 'rpc', schema: 'app', name: 'orders_today',
    args: { p_venue_id: null, p_mine: true },
    expect: ex<RpcExpectation>('execute', { anon: 'denied', guest_account: 'guarded', guest_anon_session: 'guarded' }),
    note: '0456: any staff reads their own orders of the open day (their notes); every order only for the bar, kitchen and MGMT',
    drop: 45,
  },
  // ── coach accounts, students and lesson requests (0460-0463, 2026-12-31) ──
  {
    kind: 'select',
    name: 'coach_students',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaches (0461, 0463): no client grant; read only through definer RPCs',
    drop: 46,
  },
  {
    kind: 'write',
    name: 'coach_students',
    op: 'insert',
    payload: { coach_id: NIL_UUID, name: 'Matrix' },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaches (0461, 0463): no client write grant; every write is a definer RPC',
    drop: 46,
  },
  {
    kind: 'select',
    name: 'lesson_requests',
    expect: ex<SelectExpectation>('denied'),
    note: 'coaches (0461, 0463): no client grant; read only through definer RPCs',
    drop: 46,
  },
  {
    kind: 'write',
    name: 'lesson_requests',
    op: 'insert',
    payload: { coach_id: NIL_UUID },
    expect: ex<WriteExpectation>('denied'),
    note: 'coaches (0461, 0463): no client write grant; every write is a definer RPC',
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_save_my_profile',
    args: { p_patch: {} },
    expect: GUEST_OR_COACH,
    note: "0460: the caller's own coach profile; NOT_A_COACH for a non-coach; nothing is written",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'set_my_coach_lesson_types',
    args: { p_venue_id: VENUE_A, p_ids: [] },
    expect: GUEST_OR_COACH,
    note: "0460: the caller's own lesson types at a branch; NOT_A_COACH for a non-coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_photo_upload_ok',
    args: { p_name: 'coaches/none/none.jpg' },
    expect: SELF_AUTHED,
    note: "0460: a plain yes or no for the storage policy; false for anyone who is not a working coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_student_add',
    args: { p_name: 'Matrix', p_phone: null },
    expect: GUEST_OR_COACH,
    note: "0461: a coach's own list; NOT_A_COACH for a non-coach; nothing is written",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_student_remove',
    args: { p_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: "0461: a coach's own list; NOT_A_COACH for a non-coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_coach_students',
    args: {},
    expect: GUEST_OR_COACH,
    note: "0461: the coach's own students, names only (R54); NOT_A_COACH for a non-coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_directory',
    args: { p_venue_id: VENUE_A },
    expect: { ...DESK_UP, branch_b_manager: 'guarded' },
    note: "0462: a branch's coaches, counts and what each profile lacks, no money",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_students_list',
    args: { p_coach_id: NIL_UUID, p_venue_id: VENUE_A },
    expect: { ...DESK_UP, branch_b_manager: 'guarded' },
    note: "0462: one coach's students at a branch; a nil coach is COACH_NOT_FOUND past the guard",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'report_coach_owed',
    args: { p_coach_id: null },
    expect: MANAGER_UP,
    note: "0462: what the club owes its coaches (C-28, R42), manager and owner only",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_request_create',
    args: { p_coach_id: NIL_UUID, p_lesson_type_id: NIL_UUID, p_start_at: FUTURE, p_party_size: 1,
            p_friend_names: [], p_expected_price_iqd: 0, p_idempotency_key: 'matrix-lesson-request' },
    expect: GUEST_OR_COACH,
    note: "0463: a player asks a coach for a time; nothing is written",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'lesson_request_withdraw',
    args: { p_id: NIL_UUID },
    expect: GUEST_OR_COACH,
    note: "0463: the caller's own request; a nil one is LESSON_REQUEST_NOT_FOUND",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'my_lesson_requests',
    args: {},
    expect: GUEST_OR_COACH,
    note: "0463: the caller's own requests only",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_requests',
    args: {},
    expect: GUEST_OR_COACH,
    note: "0463: what players asked the calling coach; NOT_A_COACH for a non-coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_answer_request',
    args: { p_id: NIL_UUID, p_yes: false },
    expect: GUEST_OR_COACH,
    note: "0463: a coach answers their own request; NOT_A_COACH for a non-coach",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_register',
    args: { p_profile_id: NIL_UUID, p_venue_id: VENUE_A, p_actor_id: NIL_UUID },
    expect: ex<RpcExpectation>('denied'),
    note: "0460: service role only (the coach-admin edge function)",
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'coach_account_by_email',
    args: { p_email: 'nobody@example.invalid' },
    expect: ex<RpcExpectation>('denied'),
    note: "0460: service role only: no session may ask whose an email is",
    drop: 46,
  },
  // ── 0475–0476 assistant_manager, assistant_action_notice (assistant-manager.test.ts) ──
  {
    kind: 'rpc', schema: 'app', name: 'assistant_user',
    args: {}, expect: ex<RpcExpectation>('execute', { anon: 'denied' }),
    note: '0475: true for the owner and a manager, false for everyone else: tells the caller about the caller; the assistant tables\' policies read it',
    drop: 46,
  },
  {
    kind: 'rpc', schema: 'app', name: 'assistant_action_done',
    args: { p_message_id: NIL_UUID, p_proposal_id: NIL_UUID }, expect: MANAGER_UP,
    note: '0476: tells the owner what a manager\'s confirmed card did; a nil message is ASSISTANT_MESSAGE_NOT_FOUND past the guard, nothing written',
    drop: 46,
  },
];

// ── 0446 (2026-11-20, Majed): every barista is also a cashier ──────────────
// The trigger staff_barista_cashier keeps cashier as a second job on the bar
// team (head_barista, barista, assistant_barista), and every guard counts a
// second job. So wherever the cashier gets further than a bar-team principal,
// the bar-team principal gets the cashier's result. A guard that reads the
// main role alone would show here as a mismatch.
{
  const OPENNESS: Record<string, number> = { denied: 0, guarded: 1, silence: 1, execute: 2, rows: 2, allowed: 2 };
  const BAR_TEAM = ['head_barista', 'barista', 'assistant_barista'] as const;
  for (const rule of matrix) {
    const e = { ...rule.expect } as Record<Principal, string>;
    for (const p of BAR_TEAM) if (OPENNESS[e.cashier]! > OPENNESS[e[p]]!) e[p] = e.cashier;
    (rule as { expect: Record<Principal, string> }).expect = e;
  }
}
