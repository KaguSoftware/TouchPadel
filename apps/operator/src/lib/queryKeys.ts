/**
 * Query-key registry — every shared key in one place, so a collision is visible.
 *
 * A key is SHARED when more than one module spells it: two screens reading the
 * same rows, or a screen reading and the durable write path (queueResults.ts)
 * invalidating. The families the queue fans out to were registered on
 * 2026-09-20; until then queueResults spelled them as literals next to the
 * screens' own literals, and a rename on either side would have invalidated
 * nothing, with no error anywhere.
 *
 * A family carries `all`, its invalidation ROOT: React Query matches keys by
 * prefix, so invalidating ['tab'] refetches every mounted ['tab', id] without
 * knowing the ids. Feature-private subtrees (stock's SK, the analytics and
 * assistant trees, ['profilesSearch', q]) stay in their own modules, nested
 * under a root registered here when the write path needs to reach them.
 *
 * This file is a LEAF on purpose — type imports only. queries.ts re-exports it
 * next to the fetchers, but queries.ts also pulls refCache → mutate →
 * queueResults, and queueResults reads QK at module scope; a registry that
 * lived inside that loop would be in its temporal dead zone for whichever
 * module the bundler happened to evaluate first.
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query';

export const QK = {
  /** venue_settings, the branch in scope's row: timezone + hours + closed dates. */
  venueSettings: ['venueSettings'] as const satisfies QueryKey,
  /** Active courts, ordered for display. */
  courts: ['courts'] as const satisfies QueryKey,
  /** court_gender_rules of the branch in scope, on and off (0353): Gender hours and the desk calendar's kept bands. */
  genderRules: ['genderRules'] as const satisfies QueryKey,
  /** The open (or closing) day session, or null. */
  day: ['day'] as const satisfies QueryKey,
  /** ACTIVE cafe tables only — the till's table picker. */
  activeCafeTables: ['cafeTables', 'active'] as const satisfies QueryKey,
  /** ALL cafe tables including inactive — the QR admin's editor. */
  allCafeTables: ['cafeTables', 'all'] as const satisfies QueryKey,

  /** venue_settings.tax_inclusive — half of the till's tax context (till/useTaxContext.ts). */
  taxInclusive: ['taxInclusive'] as const satisfies QueryKey,
  /** Every open tab on the floor: the rail and the open-tabs board (till/tillData.ts OPEN_TABS_QUERY). */
  tabs: ['tabs'] as const satisfies QueryKey,
  /** One tab's detail, the six-level join (till/tillData.ts tabDetailQuery). */
  tab: {
    all: ['tab'] as const satisfies QueryKey,
    one: (tabId: string) => ['tab', tabId] as const satisfies QueryKey,
  },
  /** Waiter calls awaiting the floor (till/WaiterCallsPanel.tsx). */
  waiterCalls: ['waiterCalls'] as const satisfies QueryKey,
  /** Reservations on one business date, the desk grid (desk/useTradingNight.ts). */
  reservations: {
    all: ['reservations'] as const satisfies QueryKey,
    day: (date: string) => ['reservations', date] as const satisfies QueryKey,
  },
  /** Per-day booking counts for one month, the calendar's month view (desk/calendar/useMonthCounts.ts). */
  reservationsMonth: {
    all: ['reservationsMonth'] as const satisfies QueryKey,
    month: (monthStart: string) => ['reservationsMonth', monthStart] as const satisfies QueryKey,
  },
  /** One booking's full record (desk/BookingDetail.tsx). */
  reservation: {
    all: ['reservation'] as const satisfies QueryKey,
    one: (reservationId: string) => ['reservation', reservationId] as const satisfies QueryKey,
  },
  /** What one booking owes — app.booking_bill (desk/payment/useBookingBill.ts). */
  bookingBill: {
    all: ['bookingBill'] as const satisfies QueryKey,
    one: (reservationId: string) => ['bookingBill', reservationId] as const satisfies QueryKey,
  },
  /** Paid / unpaid state per booking for the board — app.booking_bill_states, ids sorted (useBookingBill.ts). */
  bookingBillStates: {
    all: ['bookingBillStates'] as const satisfies QueryKey,
    of: (sortedIds: readonly string[]) => ['bookingBillStates', sortedIds] as const satisfies QueryKey,
  },
  /** Root of the stock tree; the keys themselves are feature-private in stock/stockKeys.ts (SK). */
  stock: {
    all: ['stock'] as const satisfies QueryKey,
  },

  // Protocols and the staff phone (build-contracts-2026-09-23 §5.2). Each is
  // read by more than one screen; the protocols page's own keys (PK) sit in
  // features/protocols/keys.ts under the same ['protocols'] root, so
  // invalidating that root refreshes the page and the waiting count together.
  /** What waits on the caller (app.protocols_waiting_count): Protocols, /ops, Observe home and the rail badge. */
  protocolsWaiting: ['protocols', 'waiting'] as const satisfies QueryKey,
  /** The driver's purchases not yet received as stock: /ops and Goods in (app.purchases_to_receive). */
  purchasesToReceive: ['purchases', 'toReceive'] as const satisfies QueryKey,
  /** How far each daily checklist got on one business date (app.checklist_day_state): day close and the checklists card. */
  checklistDayState: {
    all: ['checklists', 'dayState'] as const satisfies QueryKey,
    date: (date: string) => ['checklists', 'dayState', date] as const satisfies QueryKey,
  },

  // The role spec (build-contracts-2026-09-23 §5.2). Each holds its RPC's
  // payload as returned, called with no argument but the ones named here, so
  // any screen that shares the key reads the same shape; a screen that needs
  // another filter or page keeps its own key under the same root.
  /** app.suggestions_page, filter 'new', first page: the rail badge (new_count) and the page's New tab. */
  suggestionsNew: ['suggestions', 'new'] as const satisfies QueryKey,
  /** app.recipe_changes_page, filter 'waiting': the Recipe changes card on /protocols. */
  recipeChangesWaiting: ['recipeChanges', 'waiting'] as const satisfies QueryKey,
  /** app.release_ideas_to_review: the New item card, /tasks and the My tasks count. */
  ideasToReview: ['ideas', 'toReview'] as const satisfies QueryKey,

  // Wave 5, people records (wave5-addendum-2026-09-25 §5.2). Each holds the
  // first page of its list's waiting filter as returned: the count in it is
  // the rail badge and the "waiting on you" rows, and the page's own tab
  // reads the same key. Every other read of a list sits under the same root.
  /** app.deductions_page, filter 'waiting', first page: waiting_count (MGMT). */
  deductionsWaiting: ['deductions', 'waiting'] as const satisfies QueryKey,
  /** app.incidents_page, filter 'open', first page: open_count (MGMT; the desk and the till never read it). */
  incidentsOpen: ['incidents', 'open'] as const satisfies QueryKey,
  /** app.content_page, filter 'waiting', first page: waiting_count (the owner's badge; marketing reads it too). */
  contentWaiting: ['content', 'waiting'] as const satisfies QueryKey,
  /**
   * app.marketing_plan for the branch's current month (0362): marketing's
   * to-do badge, and its waiting_months the owner's badge and Needs-you row.
   * Under the ['plan'] root, so every plan write refreshes it.
   */
  planNow: ['plan', 'now'] as const satisfies QueryKey,
  /**
   * app.wages_due as returned: every unpaid pay month due now or overdue (the
   * owner's Wages badge, the "Due now" strip and the panel card). Under the
   * ['wages'] root, so one invalidation after a pay write refreshes it too.
   */
  wagesDue: ['wages', 'due'] as const satisfies QueryKey,

  // Wave 5, till shifts (wave5-addendum-2026-09-25 §5.2). The station's shift
  // as app.till_shift_status reads it: the rail row, the payment gate, the
  // drawer card and the leaving guard share it. Refetched every 30 s and on
  // focus; the shift writes invalidate ['tillShift'].
  /** app.till_shift_status for one station (the device id every till money write carries). */
  tillShift: {
    all: ['tillShift'] as const satisfies QueryKey,
    station: (station: string) => ['tillShift', station] as const satisfies QueryKey,
  },

  // Open matches (docs/design/open-matches/operator.md §5.4). One family so one
  // root refreshes every match read: the reservation and bill writes in
  // queueResults.ts name the root, and so does the 'courts' broadcast.
  /** Every open-match read at the desk (features/matches/useMatches.ts). */
  deskMatches: {
    all: ['deskMatches'] as const satisfies QueryKey,
    /** app.desk_open_matches over one trading night's window. */
    open: (fromIso: string, toIso: string) => ['deskMatches', 'open', fromIso, toIso] as const satisfies QueryKey,
    /** app.desk_match_states, reservation ids sorted. */
    states: (sortedIds: readonly string[]) => ['deskMatches', 'states', sortedIds] as const satisfies QueryKey,
    /** app.desk_match_detail for one match. */
    one: (matchId: string) => ['deskMatches', 'one', matchId] as const satisfies QueryKey,
    /** app.guest_tickets for one customer: the record's Tickets panel. */
    tickets: (customerId: string) => ['deskMatches', 'tickets', customerId] as const satisfies QueryKey,
    /** app.match_reports_open for the branch in scope: the Ops reports queue. */
    reports: (branchId: string | null) => ['deskMatches', 'reports', branchId ?? ''] as const satisfies QueryKey,
    /** app.match_settings for the branch in scope: Venue details. */
    settings: (branchId: string | null) => ['deskMatches', 'settings', branchId ?? ''] as const satisfies QueryKey,
  },

  // Coaching (docs/design/coaching/operator.md §5.4). One family so one root
  // refreshes every coaching read: the till's queued refund (queueResults.ts)
  // and the 'courts' broadcast name the root. NEVER persisted (lib/persist.ts
  // PERSISTED_ROOTS leaves 'coaching' out) and never wrapped in cachedQuery:
  // the rosters and desk_lessons.label carry student names and phones (P15).
  /** Every coaching read at the desk, on the record and in setup (features/coaching/useCoaching.ts). */
  coaching: {
    all: ['coaching'] as const satisfies QueryKey,
    /**
     * app.desk_lessons over one trading night's window (the desk's envelope,
     * R20). Every window sits under ['coaching', 'desk'], which
     * features/coaching/useCoaching.ts invalidates as COACHING_DESK_ROOT.
     */
    desk: (fromIso: string, toIso: string) => ['coaching', 'desk', fromIso, toIso] as const satisfies QueryKey,
    /** app.desk_lesson_detail for one lesson. */
    lesson: (lessonId: string) => ['coaching', 'lesson', lessonId] as const satisfies QueryKey,
    /** app.customer_lessons for one customer: the record's Lessons panel. */
    customer: (customerId: string) => ['coaching', 'customer', customerId] as const satisfies QueryKey,
    /** app.coaches_admin for the branch in scope: /admin/coaches and the Setup card. */
    admin: (branchId: string | null) => ['coaching', 'admin', branchId ?? ''] as const satisfies QueryKey,
    /** app.coach_directory (0462) for the branch in scope: counts, profiles and what each lacks. */
    directory: (branchId: string | null) => ['coaching', 'directory', branchId ?? ''] as const satisfies QueryKey,
    /** app.coach_students_list (0462): one coach's students at the branch in scope. */
    students: (coachId: string, branchId: string | null) =>
      ['coaching', 'students', coachId, branchId ?? ''] as const satisfies QueryKey,
    /** app.coaching_settings for the branch in scope: Venue details. */
    settings: (branchId: string | null) => ['coaching', 'settings', branchId ?? ''] as const satisfies QueryKey,
    /** app.desk_coach_schedule (0356): the Coaches tab's night, under the desk root so a booking refreshes it. */
    schedule: (fromIso: string, toIso: string) => ['coaching', 'desk', 'schedule', fromIso, toIso] as const satisfies QueryKey,
    /** app.coach_slots: one coach, one lesson type, one local day. */
    slots: (coachId: string, typeId: string, fromIso: string, toIso: string) =>
      ['coaching', 'slots', coachId, typeId, fromIso, toIso] as const satisfies QueryKey,
    /** app.lesson_refunds_due for the branch in scope: Ops and the lesson screen. */
    refundsDue: (branchId: string | null) => ['coaching', 'refundsDue', branchId ?? ''] as const satisfies QueryKey,
    /** app.coach_statement_detail for one statement. */
    statement: (statementId: string) => ['coaching', 'statement', statementId] as const satisfies QueryKey,
  },

  // Tournaments (docs/design/tournaments/build-contracts-2026-10-03.md §1.11).
  // One family so one root refreshes every tournament read. NEVER persisted
  // (lib/persist.ts PERSISTED_ROOTS leaves 'tournaments' out), as coaching:
  // the detail carries players' names and phones.
  /** Every tournament read at the desk (features/tournaments/useTournaments.ts). */
  tournaments: {
    all: ['tournaments'] as const satisfies QueryKey,
    /** app.desk_tournaments over a window; every window sits under ['tournaments', 'desk']. */
    desk: (fromIso: string, toIso: string) => ['tournaments', 'desk', fromIso, toIso] as const satisfies QueryKey,
    /** app.desk_tournament_detail for one tournament. */
    one: (tournamentId: string) => ['tournaments', 'one', tournamentId] as const satisfies QueryKey,
    /** venue_settings.tournaments_enabled for the branch in scope: Venue details. */
    settings: (branchId: string | null) => ['tournaments', 'settings', branchId ?? ''] as const satisfies QueryKey,
  },
} as const;

/**
 * The two reservation lists the desk keeps warm: the day grid and the month
 * counts. Every reservation write must refresh both, and nine call sites spell
 * the pair out by hand — one forgotten second line and the month view keeps
 * yesterday's counts. One list, one helper; the write path uses the list.
 */
export const RESERVATION_LIST_KEYS = [QK.reservations.all, QK.reservationsMonth.all] as const;

export function invalidateReservations(queryClient: QueryClient): void {
  for (const queryKey of RESERVATION_LIST_KEYS) void queryClient.invalidateQueries({ queryKey });
}
