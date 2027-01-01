/**
 * Till data layer — row shapes, the shared menu query and the tab fetchers.
 *
 * Pulled out of TillScreen so the grid, the tab panel, the open-tabs board and
 * the drawer screen read from ONE set of fetchers and ONE set of query keys:
 *   ['menu']          the till menu (categories, items, groups, modifiers, availability)
 *   ['tabs']          every open tab on the floor (rail + open-tabs board)
 *   ['tab', id]       one tab's detail (six-level join)
 *   ['taxInclusive']  venue_settings.tax_inclusive
 * `queueResults` invalidates ['tab'] / ['tabs'] on mutation acks, so the key
 * shapes here are load-bearing — do not rename them.
 */
import { rolesOf, type StaffAccess, type StaffRole } from '@touch/core';
import { supabase } from '../../lib/supabase';
import { cachedQuery } from '../../lib/refCache';
import { MATCH_RESERVATION_NAME } from '../matches/matchLogic';

// ---------------------------------------------------------------------------
// Row shapes (manual mirrors of the nested selects)
// ---------------------------------------------------------------------------
export interface CategoryRow {
  id: string;
  name_en: string;
  name_ar: string;
  sort_order: number;
  is_active: boolean;
  /** `id` and `is_active` are absent on a menu cached before they were selected. */
  tax_group: { id?: string; rate_bp: number; is_active?: boolean } | null;
  /** 0144: 'shop' for a Touch Shop section. Absent on a menu cached before 0144 (read as café). */
  kind?: 'cafe' | 'shop';
}
export interface VariantRow {
  id: string;
  item_id: string;
  name_en: string;
  name_ar: string;
  price_iqd: number;
  is_default: boolean;
  sort_order: number;
  /** 0144: Touch Shop sizes only; the barcode is what a scanner types. */
  sku?: string | null;
  barcode?: string | null;
}
export interface ModifierRow {
  id: string;
  group_id: string;
  name_en: string;
  name_ar: string;
  price_delta_iqd: number;
  is_active: boolean;
}
export interface ModifierGroupRow {
  id: string;
  name_en: string;
  name_ar: string;
  min_select: number;
  max_select: number;
}
export interface ItemRow {
  id: string;
  category_id: string;
  name_en: string;
  name_ar: string;
  is_active: boolean;
  /** Staff-marked (set_item_sold_out) — `available: false` in spec terms. */
  sold_out: boolean;
  /** Staff-marked for one business day (set_item_availability) — `available: false`. */
  unavailable_on: string | null;
  sort_order: number;
  menu_item_variants: VariantRow[];
  menu_item_modifier_groups: { group_id: string; sort_order: number }[];
}

export interface TillMenu {
  categories: CategoryRow[];
  items: ItemRow[];
  groups: ModifierGroupRow[];
  modifiers: ModifierRow[];
  /**
   * item id -> orderable, from the menu_item_availability view. A plain record,
   * not a Map: this query is persisted to localStorage for the warm start (B1)
   * and a Map round-trips through JSON as `{}` — the till then crashed on
   * `availability.get` at its first cold paint.
   */
  availability: Record<string, boolean>;
}

/**
 * The till menu — five selects, one key, shared by the grid AND the tax
 * computation (rate_bp rides on categories). staleTime 5 min with the `menu`
 * broadcast as the primary invalidation.
 */
export const TILL_MENU_QUERY = {
  queryKey: ['menu'] as const,
  staleTime: 300_000,
  refetchOnWindowFocus: false,
  queryFn: async (): Promise<TillMenu> => {
    // cachedQuery wraps only the serialisable half (SOW L671: the till keeps
    // trading from the cached menu + prices); the Map is rebuilt after.
    const raw = await cachedQuery('menu', async () => {
      const [cats, items, groups, mods, avail] = await Promise.all([
        supabase
          .from('menu_categories')
          .select('id, name_en, name_ar, sort_order, is_active, kind, tax_group:tax_groups(id, rate_bp, is_active)')
          .order('sort_order'),
        supabase
          .from('menu_items')
          .select(
            'id, category_id, name_en, name_ar, is_active, sold_out, unavailable_on, sort_order, menu_item_variants(*), menu_item_modifier_groups(group_id, sort_order)',
          )
          .order('sort_order'),
        supabase.from('modifier_groups').select('*'),
        supabase.from('modifiers').select('*').order('sort_order'),
        supabase.from('menu_item_availability').select('item_id, orderable'),
      ]);
      for (const r of [cats, items, groups, mods, avail]) if (r.error) throw r.error;
      return {
        categories: (cats.data ?? []) as unknown as CategoryRow[],
        items: (items.data ?? []) as unknown as ItemRow[],
        groups: (groups.data ?? []) as unknown as ModifierGroupRow[],
        modifiers: (mods.data ?? []) as unknown as ModifierRow[],
        availabilityRows: (avail.data ?? []) as { item_id: string; orderable: boolean }[],
      };
    });
    return {
      categories: raw.categories,
      items: raw.items,
      groups: raw.groups,
      modifiers: raw.modifiers,
      availability: Object.fromEntries(raw.availabilityRows.map((a) => [a.item_id, a.orderable])),
    };
  },
};

// ---------------------------------------------------------------------------
// Open tabs (rail + 06.12 board)
// ---------------------------------------------------------------------------
export interface TabListRow {
  id: string;
  status: string;
  label: string | null;
  opened_at: string;
  /** Stamped by the server at settlement; null while the tab is open. */
  total_iqd: number | null;
  table: { table_number: string } | null;
  reservation: {
    /** With `guest_name`, tells an open match's booking (tabAnchorLabel). Absent on a row cached before it joined the select. */
    guest_id?: string | null;
    guest_name: string | null;
    /** `id` so the board groups on the court itself, not on a localised name. */
    court: { id: string; name_en: string; name_ar: string } | null;
  } | null;
  orders: {
    source: string;
    status: string;
    /** 0352: the table this order is brought to; absent on a row cached before it joined the select. */
    deliver_table?: { table_number: string } | null;
    order_items: { id?: string; line_total_iqd: number; voided: boolean; menu_item: { category_id: string } | null }[];
  }[];
  tab_adjustments: { kind: string; amount_iqd: number; order_item_id?: string | null }[];
  payments: { amount_iqd: number }[];
}

export const OPEN_TABS_QUERY = {
  queryKey: ['tabs'] as const,
  queryFn: (): Promise<TabListRow[]> =>
    cachedQuery('open_tabs', async () => {
      const { data, error } = await supabase
        .from('tabs')
        .select(
          `id, status, label, opened_at, total_iqd,
           table:cafe_tables(table_number),
           reservation:reservations!tabs_reservation_id_fkey(guest_id, guest_name, court:courts!reservations_court_id_fkey(id, name_en, name_ar)),
           orders!orders_tab_id_fkey(source, status, deliver_table:cafe_tables!orders_deliver_table_id_fkey(table_number), order_items(id, line_total_iqd, voided, menu_item:menu_items(category_id))),
           tab_adjustments(kind, amount_iqd, order_item_id),
           payments(amount_iqd)`,
        )
        .in('status', ['open', 'awaiting_payment'])
        .is('merged_into_tab_id', null)
        .order('opened_at');
      if (error) throw error;
      return data as unknown as TabListRow[];
    }),
  // Safety net under the 'floor' broadcast. A missed realtime frame used to
  // leave the rail stale until someone navigated away and back.
  refetchInterval: 30_000,
};

/**
 * WHY a tab cannot simply be removed, or null when it can — the mirror of
 * app.cancel_tab's guard (migration 0085/0100).
 *
 * This used to answer a bare yes/no, and the board turned every no into the
 * one sentence it had: "a payment is to be made for this table". Four of the
 * five ways a tab is held are not payments — an order, a discount, a booking's
 * court fee, a tab already being settled — so the till told the cashier to
 * look for money that was not there, and the fix for the tab they were
 * actually holding went unnamed. The server has always said which branch
 * fired (`detail` on TAB_NOT_EMPTY); this is the same answer, computed early,
 * so the board can say it before the press as well as after.
 *
 * The order of the tests matches app.cancel_tab's, so the reason shown before
 * the press is the reason the server would give after it.
 *
 * The server is the authority and re-checks all of this under the tab's row
 * lock; this decides only whether the board OFFERS the control, so it must be
 * at least as strict as the server or the cashier gets a refusal where they
 * were shown a confirm. A booking counts as money because its court fee is
 * owed whether or not anything has been ordered — and the board's own total
 * cannot see the court fee, so it must not be used to make this call.
 *
 * `Array.isArray` rather than computeTabTotals' `?? []`, and the difference
 * matters. These rows come out of the persisted query cache and an older one
 * may predate an embed; `(tab.orders ?? []).length === 0` would read a MISSING
 * orders array as an empty one and offer to remove a tab that has a bill on
 * it. Absent evidence is not evidence of absence — an embed we cannot see
 * keeps the tab, under 'unknown': the honest answer is that this copy of the
 * row cannot tell, not that some particular thing is owed.
 */
export type TabRemovalBlocker = 'settling' | 'orders' | 'payments' | 'adjustments' | 'reservation' | 'unknown';

export function tabRemovalBlocker(tab: TabListRow): TabRemovalBlocker | null {
  const seen = (rows: unknown): rows is unknown[] => Array.isArray(rows);
  if (tab.status !== 'open') return 'settling';
  if (!seen(tab.orders) || !seen(tab.payments) || !seen(tab.tab_adjustments)) return 'unknown';
  if (tab.orders.length > 0) return 'orders';
  if (tab.payments.length > 0) return 'payments';
  if (tab.tab_adjustments.length > 0) return 'adjustments';
  if (tab.reservation) return 'reservation';
  return null;
}

/** True when a tab can simply be removed rather than settled. */
export function tabIsRemovable(tab: TabListRow): boolean {
  return tabRemovalBlocker(tab) === null;
}

/** True when any order on the tab arrived from the guest web menu. */
export function tabHasWebOrder(tab: Pick<TabListRow, 'orders'>): boolean {
  // `?? []` for the same reason computeTabTotals guards its arrays: a row out
  // of the persisted cache may predate this embed. See tabTotals.TotalsInput.
  return (tab.orders ?? []).some((o) => o.source === 'guest_web');
}

// ---------------------------------------------------------------------------
// One tab (06.13 detail)
// ---------------------------------------------------------------------------
export interface TabLineRow {
  id: string;
  qty: number;
  unit_price_iqd: number;
  line_total_iqd: number;
  voided: boolean;
  notes: string | null;
  menu_item: { name_en: string; name_ar: string; category_id: string } | null;
  variant: { name_en: string; name_ar: string } | null;
  order_item_modifiers: {
    qty: number;
    price_delta_iqd: number;
    modifier: { name_en: string; name_ar: string } | null;
  }[];
}

export interface TabOrderRow {
  id: string;
  status: string;
  source: string;
  placed_at: string;
  /** 0351/0352; absent on a detail cached before the columns joined the select. */
  service?: OrderService;
  /** 0456: the order's note; absent on a detail cached before the column joined the select. */
  note?: string | null;
  deliver_table_id?: string | null;
  deliver_reservation_id?: string | null;
  deliver_table?: { table_number: string } | null;
  deliver_reservation?: { id: string; court: { name_en: string; name_ar: string } | null } | null;
  order_items: TabLineRow[];
}

export interface TabAdjustmentRow {
  id: string;
  kind: string;
  amount_iqd: number;
  /** 'promotion' marks a server-applied promotion (build plan §0); anything else is a manager action. */
  reason_code: string;
  /** Set on a line discount, null on a whole-tab one (computeTabTotals spreads those pro rata). */
  order_item_id: string | null;
}

export interface TabDetail {
  id: string;
  status: string;
  /** tabs.kind ('cafe', 'court', 'lesson', 'tournament', ...); absent on a detail cached before the column joined the select. */
  kind?: string;
  label: string | null;
  /** Absent on a detail cached before the column joined the select. */
  opened_at?: string | null;
  subtotal_iqd: number | null;
  total_iqd: number | null;
  court_iqd: number;
  reservation_id: string | null;
  table: { table_number: string } | null;
  reservation: { guest_id?: string | null; guest_name: string | null; court: { name_en: string; name_ar: string } | null } | null;
  orders: TabOrderRow[];
  payments: { id: string; method: string; amount_iqd: number; change_iqd: number | null; refunds: { amount_iqd: number }[] }[];
  tab_adjustments: TabAdjustmentRow[];
}

export async function fetchTabDetail(tabId: string): Promise<TabDetail> {
  const { data, error } = await supabase
    .from('tabs')
    .select(
      `id, status, kind, label, opened_at, subtotal_iqd, total_iqd, court_iqd, reservation_id,
       table:cafe_tables(table_number),
       reservation:reservations!tabs_reservation_id_fkey(guest_id, guest_name, court:courts!reservations_court_id_fkey(name_en, name_ar)),
       orders!orders_tab_id_fkey (
         id, status, source, placed_at, service, note, deliver_table_id, deliver_reservation_id,
         deliver_table:cafe_tables!orders_deliver_table_id_fkey(table_number),
         deliver_reservation:reservations!orders_deliver_reservation_id_fkey(id, court:courts!reservations_court_id_fkey(name_en, name_ar)),
         order_items (
           id, qty, unit_price_iqd, line_total_iqd, voided, notes,
           menu_item:menu_items(name_en, name_ar, category_id),
           variant:menu_item_variants(name_en, name_ar),
           order_item_modifiers(qty, price_delta_iqd, modifier:modifiers(name_en, name_ar))
         )
       ),
       payments(id, method, amount_iqd, change_iqd, refunds(amount_iqd)),
       tab_adjustments(id, kind, amount_iqd, reason_code, order_item_id)`,
    )
    .eq('id', tabId)
    .single();
  if (error) throw error;
  return data as unknown as TabDetail;
}

export const tabDetailQuery = (tabId: string) => ({
  queryKey: ['tab', tabId] as const,
  queryFn: () => fetchTabDetail(tabId),
});

// ---------------------------------------------------------------------------
// Basket (unsent lines, priced from the cached menu for display only)
// ---------------------------------------------------------------------------
export interface BasketLine {
  key: string;
  variantId: string;
  itemName: string;
  variantName: string;
  qty: number;
  notes: string;
  unitPriceIqd: number; // display estimate only — server re-snapshots at send
  modifiers: { modifierId: string; name: string; qty: number; priceDeltaIqd: number }[];
}

/** Display estimate for one basket line (unit + modifier deltas) × qty. Never sent to the server. */
export function basketLineEstimate(l: BasketLine): number {
  return (l.unitPriceIqd + l.modifiers.reduce((s, m) => s + m.priceDeltaIqd * m.qty, 0)) * l.qty;
}

/**
 * Whether this role can read the court bookings the till offers. `reservations`
 * is readable by court_desk, manager and owner (policy reservations_staff_read,
 * 0008), and since 0106 by a cashier for tonight's bookings — any booking that
 * carries a tab or starts within a day of now (reservations_cashier_read). That
 * is exactly the window the till's picker asks for, so the cashier can open a
 * tab by court and charge a table's tab to a booking (SOW L443). Before 0106
 * the picker came back empty for a cashier whatever was booked, which is why
 * this gate exists. A UX mirror of the policies — the server stays the
 * authority, exactly as with lib/auth's permissions.
 */
/**
 * Item 8 (Majed, 2026-12-07): a court order goes only to a booking that is on
 * court right now: started, not yet ended.
 */
export function bookingActiveNow(r: { start_at: string; end_at?: string | null }, now: number = Date.now()): boolean {
  const start = Date.parse(r.start_at);
  const end = r.end_at ? Date.parse(r.end_at) : NaN;
  return start <= now && Number.isFinite(end) && now < end;
}

export function canReadBookings(who: StaffRole | StaffAccess | null | undefined): boolean {
  if (!who) return false;
  // 0345: a second job counts, as reservations_cashier_read's is_staff does.
  const roles = typeof who === 'string' ? [who] : rolesOf(who);
  return roles.some((role) => role === 'cashier' || role === 'court_desk' || role === 'manager' || role === 'owner');
}

/** A tab that is still taking orders or payment — the one tab a booking may have at a time (0106). */
const LIVE_TAB_STATUSES: ReadonlySet<string> = new Set(['open', 'awaiting_payment']);

/**
 * True when a booking can take a new tab: it has no LIVE tab. A settled tab
 * does not hold it — since 0106 a second tab charges only the court fee still
 * owed (0 once the court was paid), so drinks after a paid court are a normal
 * tab, not a double charge. A live tab does: the server allows one per booking
 * and refuses a second with BOOKING_TAB_OPEN. A missing embed reads as no tabs,
 * which is safe here: the server's unique index is the guard, the picker only
 * decides what to offer.
 */
export function bookingTakesNewTab(r: { tabs?: readonly { status: string }[] | null }): boolean {
  return !(r.tabs ?? []).some((t) => LIVE_TAB_STATUSES.has(t.status));
}

/**
 * The one line a merge donor is offered under in the Merge tabs picker.
 *
 * It exists because that picker used to end `?? t.id.slice(0, 8)` and showed a
 * raw UUID fragment. That was not a rare fallback: a tab has no `guest_name`
 * whenever the booking was made by a signed-in account (`reservations` requires
 * guest_id OR guest_name), and a booking tab with no cafe table and no free
 * label has nothing else -- so the tabs a cashier most often merges were
 * exactly the ones shown as `3f2a1b9c` (reported 2026-09-23).
 *
 * Built on `tabAnchorLabel`, which cannot return an id, then widened with the
 * court and the time so several booking tabs are told apart rather than all
 * reading "Reservation". Both extras are optional: a cafe tab has neither and
 * keeps its plain table label.
 */
export function mergeDonorLabel(
  tab: { table: { table_number: string } | null; reservation: AnchorReservation | null; label: string | null },
  words: { table: string; reservation: string; openMatch?: string },
  courtName: string | null,
  time: string | null,
): string {
  const anchor = tabAnchorLabel(tab, words.table, words.reservation, words.openMatch);
  const extra = [courtName, time].filter((x): x is string => x !== null && x !== '');
  return extra.length > 0 ? `${anchor} · ${extra.join(' · ')}` : anchor;
}

/** A tab's booking as the labels read it: `guest_id` tells an open match's (absent on an older cached row). */
type AnchorReservation = { guest_id?: string | null; guest_name: string | null };

/**
 * The label a tab is known by on the floor: table number, guest name or free
 * label. An open match's booking carries the English literal 'Open match' as
 * its name (0260); given `openMatchWord`, it reads that word in the screen's
 * language instead (open matches operator.md §5.27).
 */
export function tabAnchorLabel(
  tab: { table: { table_number: string } | null; reservation: AnchorReservation | null; label: string | null },
  tableWord: string,
  reservationWord: string,
  openMatchWord?: string,
): string {
  if (tab.table) return `${tableWord} ${tab.table.table_number}`;
  if (tab.reservation) {
    // `=== null`: a row without the column (cached before it joined) keeps its name.
    const isMatch = tab.reservation.guest_id === null && tab.reservation.guest_name === MATCH_RESERVATION_NAME;
    if (openMatchWord !== undefined && isMatch) return openMatchWord;
    return tab.reservation.guest_name ?? reservationWord;
  }
  return tab.label ?? '—';
}

/** 0351: how a send reaches the guest. */
export type OrderService = 'deliver' | 'pickup' | 'takeaway';

/**
 * Where "Bring to …" points for a tab, and what the till's choice starts on:
 * the server's own default (app.till_add_items with no p_service), so a
 * cashier who never touches it sends exactly what an older till sent. A table
 * or a booking is a spot to bring it to; a counter tab (0352, order first)
 * is not, and starts on pick up (the cashier can still choose to bring it and
 * attach the table to the order afterwards, from the tab).
 *
 * An offline tab knows only its table number and its typed name, so one with
 * no table starts on pick up: since 0352 that is almost always a counter tab
 * (a booking's bill opened offline is the rare case, and one press away).
 */
export function orderServiceFor(
  tab:
    | { kind: 'online'; table: { table_number: string } | null; reservation: { court: { name_en: string; name_ar: string } | null } | null }
    | { kind: 'offline'; tableNumber: string | null; label: string | null },
  tableWord: string,
  courtName: (court: { name_en: string; name_ar: string }) => string,
): { spot: string | null; service: OrderService } {
  if (tab.kind === 'offline') {
    if (tab.tableNumber) return { spot: `${tableWord} ${tab.tableNumber}`, service: 'deliver' };
    return { spot: null, service: 'pickup' };
  }
  if (tab.table) return { spot: `${tableWord} ${tab.table.table_number}`, service: 'deliver' };
  if (tab.reservation) return { spot: tab.reservation.court ? courtName(tab.reservation.court) : null, service: 'deliver' };
  return { spot: null, service: 'pickup' };
}

/**
 * 0352: what one sent order says about reaching the guest, for the tab panel's
 * "Bring to…" row. The order's own spot wins; with none, a deliver order goes
 * to the tab's seat (its table, its booking's court), and on a counter tab it
 * has nowhere yet.
 */
export type OrderDelivery =
  | { kind: 'pickup' }
  | { kind: 'takeaway' }
  | { kind: 'deliver'; spot: string; own: boolean }
  | { kind: 'noSpot' };

export function orderDelivery(
  order: Pick<TabOrderRow, 'service' | 'deliver_table' | 'deliver_reservation'>,
  tab: { table: { table_number: string } | null; reservation: { court: { name_en: string; name_ar: string } | null } | null },
  tableWord: string,
  courtName: (court: { name_en: string; name_ar: string }) => string,
  courtWord: string,
): OrderDelivery {
  if (order.service === 'pickup') return { kind: 'pickup' };
  // Packed to go (0456) needs no table; it used to read as one still missing.
  if (order.service === 'takeaway') return { kind: 'takeaway' };
  if (order.deliver_table) return { kind: 'deliver', spot: `${tableWord} ${order.deliver_table.table_number}`, own: true };
  if (order.deliver_reservation) {
    const court = order.deliver_reservation.court;
    return { kind: 'deliver', spot: court ? courtName(court) : courtWord, own: true };
  }
  if (tab.table) return { kind: 'deliver', spot: `${tableWord} ${tab.table.table_number}`, own: false };
  if (tab.reservation) return { kind: 'deliver', spot: tab.reservation.court ? courtName(tab.reservation.court) : courtWord, own: false };
  return { kind: 'noSpot' };
}
