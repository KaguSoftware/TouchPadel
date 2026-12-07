/**
 * Shared query keys and the fetchers that own them.
 *
 * WHY THIS FILE EXISTS. The app has one global `QueryClient` with a 10-second
 * `staleTime`, and three keys were being used from two features each with
 * DIFFERENT filters and column sets. Whichever screen you visited first won,
 * and the second screen silently rendered the first one's rows:
 *
 *   ['cafeTables'] — the till selected 2 columns WHERE is_active = true; the QR
 *     admin selected 5 columns including inactive rows. Visit QR admin, then
 *     open the till: the new-tab table picker offers tables that are switched
 *     off.
 *   ['settings'] — the desk calendar needs `timezone`; the opening-hours editor
 *     did not select it. Prime the cache from the editor and the calendar reads
 *     `timezone` as undefined and silently falls back to a hard-coded constant —
 *     the whole grid renders in the wrong timezone, with no error anywhere.
 *   ['courts'] — the desk calendar orders by `sort_order`; the rate editor did
 *     not select it.
 *
 * The rule this file enforces: **one key, one shape.** Where two screens want
 * the same rows they share a fetcher here (selecting the union of the columns,
 * which costs nothing on tables this size). Where they genuinely want different
 * rows, they get different keys.
 */
import type { OpeningHours } from '@touch/core';
import { supabase } from './supabase';
import { currentBranchId } from './venueScope';
import { cachedQuery } from './refCache';

// ---------------------------------------------------------------------------
// Key registry. The keys live in queryKeys.ts (a leaf module, so the write
// path can read them without joining this file's refCache → mutate import
// loop) and are re-exported here, where every screen already imports them.
// ---------------------------------------------------------------------------
export { QK, RESERVATION_LIST_KEYS, invalidateReservations } from './queryKeys';

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface VenueSettingsRow {
  timezone: string;
  opening_hours: OpeningHours;
  closed_dates: string[] | null;
}

export interface CourtRow {
  id: string;
  name_en: string;
  name_ar: string;
  duration_options: number[];
  sort_order: number;
}

export interface DaySessionRow {
  id: string;
  status: string;
  business_date: string;
  opened_at: string;
  opening_float_iqd: number;
}

// ---------------------------------------------------------------------------
// Fetchers — pass to useQuery as { queryKey, queryFn }
// ---------------------------------------------------------------------------

/**
 * The venue's timezone, opening hours and closed dates. `timezone` is in the
 * select on purpose even for callers that do not need it: it is the column the
 * desk calendar silently lost when a narrower query shared this key.
 */
export async function fetchVenueSettings(): Promise<VenueSettingsRow> {
  // One row per branch since 0208: this station's (or the switcher's). The
  // table, not venue_settings_public: staff RLS (0226) narrows it to the branch
  // in scope, and it holds a branch that is still preparing, which the public
  // view (open branches only) does not — a new branch's hours are a readiness
  // item and must be editable before it opens.
  const branch = currentBranchId();
  let q = supabase.from('venue_settings').select('timezone, opening_hours, closed_dates');
  if (branch) q = q.eq('venue_id', branch);
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('VENUE_REQUIRED');
  return data as unknown as VenueSettingsRow;
}

export async function fetchActiveCourts(): Promise<CourtRow[]> {
  // cachedQuery: the desk keeps its court list through an outage (SOW L671).
  return cachedQuery('courts', async () => {
    const { data, error } = await supabase
      .from('courts')
      .select('id, name_en, name_ar, duration_options, sort_order')
      .eq('is_active', true)
      .order('sort_order');
    if (error) throw error;
    return data as unknown as CourtRow[];
  });
}

/**
 * A Gender hours rule (0353, `court_gender_rules`): a court, or every court
 * (`court_id` null), kept for women or men in a clock window on some weekdays.
 */
export interface GenderRuleRow {
  id: string;
  name: string;
  gender: 'female' | 'male';
  court_id: string | null;
  days_of_week: number[];
  /** 'HH:MM:SS'; an end at or before the start runs past midnight. */
  start_time: string;
  end_time: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
}

/**
 * Every rule of the branch in scope, switched off ones too: the Gender hours
 * page lists them all and the desk calendar keeps only the active ones
 * (slotGenderRules ignores the rest). The server narrows to the branch.
 */
export async function fetchGenderRules(): Promise<GenderRuleRow[]> {
  const { data, error } = await supabase
    .from('court_gender_rules')
    .select('id, name, gender, court_id, days_of_week, start_time, end_time, valid_from, valid_to, is_active')
    .order('created_at');
  if (error) throw error;
  return data as unknown as GenderRuleRow[];
}

/** The day session the till and day-close screen both work against.
 *  cachedQuery: "no business day is open" must mean the day is closed, never
 *  that the network died — the till keeps trading against the cached day. */
export async function fetchOpenDay(): Promise<DaySessionRow | null> {
  return cachedQuery('day', async () => {
    const { data, error } = await supabase
      .from('day_sessions')
      .select('id, status, business_date, opened_at, opening_float_iqd')
      .in('status', ['open', 'closing'])
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data as DaySessionRow | null;
  });
}

export interface ActiveTableRow {
  id: string;
  table_number: string;
  /** 0456: a paid order was sent here; busy until a staff member marks it empty. */
  occupied_since?: string | null;
}

/**
 * `table_number` is TEXT ('9', 'T12' — it is printed on the QR card), so
 * Postgres' `order by` is lexical: 1, 10, 11, 12, 2. The cashier reads the
 * picker as a numbered list of tables, so it has to count like one. A numeric
 * collator is what `app.table_qr_tokens()` approximates server-side with
 * `order by length(table_number), table_number`, and it also puts 'T2' before
 * 'T10' — which the length trick only manages while every prefix is equal.
 */
const tableCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function compareTableNumbers(a: string, b: string): number {
  return tableCollator.compare(a, b) || a.localeCompare(b);
}

/** Tables a guest could actually be seated at — the till's picker. */
export async function fetchActiveCafeTables(): Promise<ActiveTableRow[]> {
  return cachedQuery('tables', async () => {
    const { data, error } = await supabase
      .from('cafe_tables')
      .select('id, table_number, occupied_since')
      .eq('is_active', true);
    if (error) throw error;
    return (data as ActiveTableRow[])
      .slice()
      .sort((x, y) => compareTableNumbers(x.table_number, y.table_number));
  });
}
