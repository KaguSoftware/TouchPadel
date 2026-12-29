/**
 * Staff auth — email/password against seeded staff accounts. The role read
 * from the staff row drives NAV FILTERING ONLY; RLS + in-RPC role guards are
 * the real wall (design §3.2).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, supabaseAnonKey, supabaseUrl } from './supabase';
import { touch } from '../ipc/bridge';
import { setMutateStaffId } from './mutate';
import { sendSignedOutPing } from './useActivityPing';
import { areaOfRouteKey, blockedAreasOf, rolesOf, type StaffAccess } from '@touch/core';
import {
  ROLE_RECHECK_MS,
  STAFF_ROLES,
  nextStaff,
  resolveStaffRow,
  shouldDropRealtime,
  type RoleResolution,
  type StaffInfo,
  type StaffRole,
} from './roleResolution';

// Defined in the pure roleResolution module so the SEC-35 policy can be tested
// under plain node; re-exported so every existing import site is unchanged.
export type { StaffInfo, StaffRole };
export { STAFF_ROLES };

interface AuthContextValue {
  session: Session | null;
  staff: StaffInfo | null;
  loading: boolean;
  /** Set when the auth user has no active staff row ('op.signIn.notStaff'). */
  notStaff: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * SEC-35. Resolve the caller's staff row into active / revoked / unknown.
 *
 * This used to collapse all three into `null`, which meant a two-second network
 * blip threw a trading till onto the "you are not staff" screen — and, because
 * that was unacceptable, nothing re-ran the lookup, so a deactivated staff
 * member kept a live Realtime feed until their access token expired an hour
 * later. See roleResolution.ts.
 */
async function resolveStaff(userId: string): Promise<RoleResolution> {
  try {
    const { data, error } = await supabase
      .from('staff')
      .select('id, display_name, role, is_active, extra_roles, blocked_areas')
      .eq('id', userId)
      .maybeSingle();
    return resolveStaffRow(data, error);
  } catch (error) {
    // A thrown fetch is a transport failure, never an answer about the account.
    return resolveStaffRow(null, error ?? new Error('staff lookup threw'));
  }
}

/**
 * SEC-35, the actual drop.
 *
 * Realtime authorises a PRIVATE topic when the channel subscribes and does not
 * re-authorise one that is already open, so a channel opened before the
 * deactivation keeps delivering kds / floor / courts traffic for as long as the
 * signed JWT stays valid. Removing the channels is the only thing that stops
 * it from the client side.
 *
 * Order matters. `removeAllChannels` first, so nothing is left subscribed;
 * `setAuth(undefined)` after, so any later subscribe attempt carries the anon
 * key rather than the revoked staff token. Both are best-effort: this runs on
 * the path where the account is already gone, and throwing here would leave the
 * provider mid-update with the channels still up — the exact state it is
 * trying to leave.
 */
async function dropRealtime(): Promise<void> {
  try {
    await supabase.removeAllChannels();
  } catch {
    /* best effort — the setAuth below still de-privileges the socket */
  }
  try {
    await supabase.realtime.setAuth();
  } catch {
    /* nothing further to try */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [staff, setStaff] = useState<StaffInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [notStaff, setNotStaff] = useState(false);

  useEffect(() => {
    let cancelled = false;
    /**
     * Whose session it is now. A role lookup is a round trip, and on a shared
     * till the person can sign out (and the next one in) before it answers: an
     * answer about anyone else is dropped, or it put the last person's name and
     * role back on the screen.
     */
    let currentUid: string | null = null;

    async function applySession(next: Session | null) {
      if (cancelled) return;
      currentUid = next?.user.id ?? null;
      // The main-process sync worker replays the durable queue AS this staff
      // session (design-arch §2.2). Every auth change flows through here —
      // SIGNED_IN, TOKEN_REFRESHED, SIGNED_OUT — so the pushed token is always
      // the freshest one. No-op in browser mode.
      touch.pushAuthState(
        next
          ? {
              accessToken: next.access_token,
              staffId: next.user.id,
              supabaseUrl,
              anonKey: supabaseAnonKey,
            }
          : null,
      );
      setMutateStaffId(next?.user.id ?? null);
      if (next) {
        // Private realtime channels (kds/floor/courts) need realtime auth.
        supabase.realtime.setAuth(next.access_token);
        // The session is published only once its role is known. Set before
        // the lookup, a fresh sign-in rendered "session, no staff" for one
        // round trip, which the shell reads as NotStaffScreen: an error page
        // that flashed and then gave way to the home screen.
        const resolution = await resolveStaff(next.user.id);
        if (cancelled || currentUid !== next.user.id) return;
        await applyResolution(resolution);
        if (cancelled || currentUid !== next.user.id) return;
        setSession(next);
      } else {
        setSession(null);
        setStaff(null);
        setNotStaff(false);
      }
      setLoading(false);
    }

    /**
     * Apply one resolution. 'unknown' deliberately changes NOTHING — not the
     * staff info, not the notStaff flag — so a blip on the venue's wifi cannot
     * evict a cashier mid-sale.
     */
    async function applyResolution(resolution: RoleResolution) {
      if (cancelled) return;
      if (shouldDropRealtime(resolution)) await dropRealtime();
      if (cancelled) return;
      setStaff((prev) => nextStaff(prev, resolution));
      if (resolution.kind !== 'unknown') setNotStaff(resolution.kind === 'revoked');
    }

    /**
     * SEC-35. Re-resolve the role on a timer and whenever the window is
     * brought back to the front.
     *
     * Without this the role is only ever re-read on an auth state change, and
     * the next one is the token refresh — up to jwt_expiry away. That is the
     * whole hour 0081's header calls out as its honest limit. The visibility
     * hook is the cheap half: a manager deactivating somebody usually walks
     * over to that till next, and switching to it re-checks immediately.
     */
    async function recheck() {
      if (cancelled) return;
      const { data } = await supabase.auth.getSession();
      const uid = data.session?.user.id;
      if (!uid || cancelled) return;
      const resolution = await resolveStaff(uid);
      if (currentUid !== uid) return;
      await applyResolution(resolution);
    }

    supabase.auth.getSession().then(({ data }) => void applySession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      void applySession(next);
    });

    const timer = setInterval(() => void recheck(), ROLE_RECHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void recheck();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      sub.subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }, []);

  const signOut = useCallback(async () => {
    // The activity monitor's "signed out" (0341): best effort, 1.5 s at most,
    // and never a reason not to sign out.
    await sendSignedOutPing();
    await supabase.auth.signOut();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ session, staff, loading, notStaff, signIn, signOut }),
    [session, staff, loading, notStaff, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

/**
 * Route -> roles allowed. Resolved by LONGEST-PREFIX match, and a route that
 * matches no prefix is DENIED (operator-slice.md §1.3 — closes the old
 * default-allow hole). Sub-routes inherit the parent's roles unless listed
 * explicitly ('/admin/telegram' and '/admin/staff' are owner-only).
 */
export const ROUTE_ROLES: Record<string, readonly StaffRole[]> = {
  '/till': ['cashier', 'manager', 'owner'],
  '/desk': ['court_desk', 'manager', 'owner'],
  // Customers are shared between the desk and the till (spec 06.8: attach to booking OR tab).
  '/desk/customers': ['court_desk', 'cashier', 'manager', 'owner'],
  '/desk/customers/new': ['court_desk', 'manager', 'owner'],
  // Tournaments (docs/design/tournaments/build-contracts-2026-10-03.md §1.11):
  // the list and, by prefix, one tournament. The desk's roles, named on their
  // own so the assistant map and the rail know the page (the cashier takes an
  // entry fee from the customer record, not here).
  '/desk/tournaments': ['court_desk', 'manager', 'owner'],
  // The open matches list (Courts › Open matches): the desk's roles; one match (`/desk/matches/$id`) inherits `/desk`.
  '/desk/matches': ['court_desk', 'manager', 'owner'],
  '/stock': ['manager', 'owner'],
  // Touch Shop's own desk (0243–0246): the shop assistant works here and
  // nowhere else; management opens it too.
  '/shop': ['shop_staff', 'manager', 'owner'],
  '/admin': ['manager', 'owner'],
  '/admin/telegram': ['owner'],
  '/admin/staff': ['owner'],
  // Multi-venue slice 4: the branches. Since 2026-10-18 a branch card is the
  // way into its branch details, so a manager sees the list too (their own
  // branches); opening, closing and "Open a new branch" stay the owner's
  // (manageBranches).
  '/admin/branches': ['manager', 'owner'],
  // Setup › Loyalty (loyalty build contracts §5): points, tiers and rewards
  // are business-wide and the owner's (set_loyalty_settings is owner-only).
  '/admin/loyalty': ['owner'],
  // Player ranks (0364): the owner sets the rules and levels; a manager reads
  // them and works the results (void). The court desk records a result from a
  // booking's screen (recordRanks), not here.
  '/admin/ranks': ['manager', 'owner'],
  // Setup's settings pages (management rebuild, 2026-10-17). One stays the
  // owner's, as it was before it became a page: what analytics leaves out
  // (its tab was hidden from a manager).
  '/admin/settings/analytics': ['owner'],
  '/analytics': ['owner'],
  '/ops': ['manager', 'owner'],
  '/panel': ['owner'],
  '/reports': ['manager', 'owner'],
  '/reports/revenue': ['owner'],
  // The Setup section's landing screen. Its destinations are all under
  // /admin, which manager shares; the section itself is the owner's.
  '/setup': ['owner'],
  // Management's other two sections. Same shape as /setup: the landing screen
  // is the owner's even where individual destinations (day close, bookings,
  // the audit log) are shared with the manager through their own keys.
  '/financial': ['owner'],
  '/observation': ['owner'],
  // Campaigns move money and speak to guests in the venue's name, so this is
  // the owner's alone — not manager, the way /admin/telegram already is.
  '/marketing': ['owner'],
  // Insights (0360): the whole place as levels, trends and rounded shares,
  // never an amount or an exact count (app.marketing_insights). Marketing
  // works from it; the owner opens it to see what marketing sees.
  '/insights': ['marketing', 'owner'],
  // Marketing's month content plan (0362): marketing writes it, the owner
  // approves it there. Sent for approval is marketing's queue of posts and
  // results (0199); the owner decides those on /marketing.
  '/plan': ['marketing', 'owner'],
  '/posts': ['marketing'],
  // The owner assistant (docs/design/assistant, decision 5): the tool guards,
  // the audit access and the money figures it reads are all owner-level.
  '/assistant': ['owner'],
  // The workspace picker. Since 0345 also anyone with a second job (canAccess):
  // they hold two workspaces and switch like a manager.
  '/workspaces': ['manager', 'owner'],
  // Every hireable role that is not management works its protocol steps here
  // as well as on the phone (build-contracts-2026-09-23 §5.1, Q2): the
  // driver's, marketing's and the waiter's landing screen, a rail row for the
  // till and the desk, and the bar and kitchen's own landing screen.
  // Manager and owner work theirs on /protocols; prep gets nothing new.
  '/tasks': [
    'prep',
    'cashier',
    'waiter',
    'court_desk',
    'head_barista',
    'barista',
    'assistant_barista',
    'head_chef',
    'chef',
    'driver',
    'marketing',
  ],
  // Starting, deciding and shaping protocols is management's; every other
  // actor works its steps from /tasks or the phone (build-contracts-2026-09-23 §5.1).
  '/protocols': ['manager', 'owner'],
  // The staff suggestion box (role spec #63): everyone posts on the phone,
  // management reads here.
  '/suggestions': ['manager', 'owner'],
  // Wave 5, people records (wave5-addendum-2026-09-25 §5.2). Pay deductions
  // are proposed by management (heads propose on the phone) and decided by the
  // owner (0272); incidents are reported at the desk and the till as well as
  // reviewed by management.
  '/deductions': ['manager', 'owner'],
  '/incidents': ['court_desk', 'cashier', 'manager', 'owner'],
  // Wages (0270–0272): salaries, pay days and payments are the owner's alone;
  // a manager records late arrivals and early leaves, and sets the rule that
  // turns them into a penalty.
  '/wages': ['owner'],
  '/attendance': ['manager', 'owner'],
  // Staff rewards (0332–0333): setting and ending rewards, and reading every
  // person's count, are the owner's alone (app.staff_rewards_board).
  '/rewards': ['owner'],
  // The main cash (0343): managers and the owner log costs and moves.
  '/safe': ['manager', 'owner'],
  // Files (0354): managers and the owner keep documents; an owner_only file
  // is the owner's alone (app.venue_files_list).
  '/files': ['manager', 'owner'],
  // Dev monitoring (0392/0393): every app's crashes and errors, edge function
  // and cron failures. The dev role's own page; the owner may open it too.
  '/monitoring': ['dev', 'owner'],
};

/** Every known sub-route per layout prefix — drives the admin sub-nav. */
export const SUB_ROUTES = {
  '/admin': [
    '/admin/menu',
    '/admin/categories',
    '/admin/addons',
    '/admin/suggested',
    '/admin/hero',
    '/admin/qr',
    '/admin/courts',
    // Coaching (docs/design/coaching/operator.md §5.3.2): coaches, lesson types, hours.
    '/admin/coaches',
    // Gender hours (0353): courts kept for women or men at set times.
    '/admin/gender-hours',
    '/admin/hours',
    '/admin/promotions',
    '/admin/day-close',
    '/admin/telegram',
    '/admin/settings',
    // Setup's settings pages (management rebuild, 2026-10-17).
    '/admin/settings/day',
    '/admin/settings/analytics',
    '/admin/settings/booking',
    '/admin/settings/deposit',
    '/admin/settings/matches',
    '/admin/settings/tournaments',
    '/admin/settings/devices',
    '/admin/settings/stations',
    '/admin/settings/offline',
    '/admin/staff',
    '/admin/branches',
    '/admin/loyalty',
    '/admin/ranks',
    '/admin/audit',
  ],
  // The shop desk's pages (0243–0246), in rail order.
  '/shop': [
    '/shop/drawer',
    '/shop/stock',
    '/shop/receive',
    '/shop/counts',
    '/shop/products',
    '/shop/suppliers',
  ],
  '/stock': [
    '/stock/ingredients',
    '/stock/receive',
    // Wave 5 (wave5-addendum-2026-09-25 §5.2): moving stock between the stores.
    '/stock/moves',
    '/stock/waste',
    '/stock/recipes',
    '/stock/counts',
    '/stock/variance',
    '/stock/margins',
    '/stock/alerts',
    '/stock/expiry',
  ],
} as const satisfies Record<string, readonly string[]>;
export type SubRoutePrefix = keyof typeof SUB_ROUTES;

/** Strip query/hash and trailing slashes so '/admin/menu/?x' matches '/admin/menu'. */
function normalizeRoute(route: string): string {
  const bare = route.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return bare === '' ? '/' : bare;
}

/** Longest ROUTE_ROLES key equal to the route or one of its path ancestors. */
function matchRouteKey(route: string): string | undefined {
  const target = normalizeRoute(route);
  let best: string | undefined;
  for (const key of Object.keys(ROUTE_ROLES)) {
    if (target === key || target.startsWith(`${key}/`)) {
      if (best === undefined || key.length > best.length) best = key;
    }
  }
  return best;
}

/**
 * Who a permission is asked about: a bare role (the guard's own tables, a
 * refusal naming the smallest role), or a signed-in person with their second
 * jobs and blocked pages (0345, `StaffInfo` is one). Pass the person wherever
 * there is one, so a second job opens its screens and a block keeps them shut.
 */
export type StaffWho = StaffRole | StaffAccess | null | undefined;

function accessOf(who: StaffWho): StaffAccess | null {
  if (!who) return null;
  return typeof who === 'string' ? { role: who } : who;
}

export function canAccess(who: StaffWho, route: string): boolean {
  const access = accessOf(who);
  if (!access) return false;
  const key = matchRouteKey(route);
  if (key === undefined) return false;
  // A blocked page stays shut whatever role would open it (owners have none).
  const area = areaOfRouteKey(key);
  if (area && blockedAreasOf(access).has(area)) return false;
  const allowed = ROUTE_ROLES[key];
  const roles = rolesOf(access);
  if (key === '/workspaces' && roles.length > 1) return true;
  return allowed !== undefined && roles.some((r) => allowed.includes(r));
}

/** True when the person's jobs open the route and only the owner's block keeps them out (0345). */
export function isBlockedRoute(who: StaffWho, route: string): boolean {
  const access = accessOf(who);
  if (!access?.blockedAreas?.length) return false;
  return canAccess({ ...access, blockedAreas: [] }, route) && !canAccess(access, route);
}

/** Top-level routes (single path segment) the person may open — sidebar filtering. */
export function allowedRoutes(who: StaffWho): string[] {
  return Object.keys(ROUTE_ROLES)
    .filter((route) => route.lastIndexOf('/') === 0)
    .filter((route) => canAccess(who, route));
}

/** Sub-routes of a layout prefix the person may open — sub-nav filtering. */
export function allowedSubRoutes(who: StaffWho, prefix: SubRoutePrefix): string[] {
  return SUB_ROUTES[prefix].filter((route) => canAccess(who, route));
}

/**
 * Capabilities gated INSIDE a screen the role can otherwise open.
 *
 * These were inline `staff?.role === 'owner'` comparisons scattered through
 * two components, which is exactly the thing SOW L185 says must not happen:
 * "One codebase, one deployment, one place to change a permission." A route
 * matrix that only covers routes is not one place.
 *
 * Like ROUTE_ROLES this is UX only — the RPCs enforce these same rules
 * server-side, and that is the wall. What it buys is that a manager is not
 * shown a button that will refuse them.
 */
export const CAPABILITY_ROLES = {
  /** Rotate a table QR token — retires every printed card for that table. */
  rotateTableToken: ['owner'],
  /** Business-day start hour: moves every historical daily figure. */
  setBusinessDayStart: ['owner'],
  /** The Touch Shop sales reward percent (0355): it changes what people are paid. */
  setShopReward: ['owner'],
  /** Exclude menu items from analytics. */
  setAnalyticsExclusions: ['owner'],
  /** Engagement floor: the date before which engagement data is ignored. */
  setEngagementFloor: ['owner'],
  /** Venue name, phone and booking rules (app.set_venue_details, 0104). */
  editVenueDetails: ['owner'],
  /** Open a new branch, its checklist, Open to guests and Close (app.create_branch / open_branch / close_branch). */
  manageBranches: ['owner'],
  /** The idle-lock timeout (cafe setting till_idle_lock_seconds, F-48): how long every station waits before it locks. */
  setIdleLock: ['owner'],
  /** Register this machine as a station of the branch (app.register_station; F-49: again, after it was retired). */
  registerStation: ['manager', 'owner'],
  /** 0454: which stock item is the water a padel booking includes, and how many (app.set_checkin_water). */
  setCheckinWater: ['manager', 'owner'],

  // Protocols (build-contracts-2026-09-23 §5.1). Row-level buttons on a run or
  // a step follow the RPC's own `can` answer; these gate the screen-level ones.
  /** How it works (app.save_protocol_template) and one run's own steps and items. */
  editProtocols: ['owner'],
  /** The daily checklist templates. */
  editChecklists: ['owner'],
  /** "Propose a new item": start a product release. */
  startProtocolRelease: ['head_barista', 'head_chef', 'manager', 'owner'],
  /** "Price or promo change": start one. Marketing is never offered `shop_launch`. */
  startProtocolPriceChange: ['marketing', 'manager', 'owner'],
  /**
   * Edit a price already on sale directly: menu sizes, shop products, add-ons,
   * (the shop assistant: shop products only, 0246 — the server scopes it and
   * no café price screen is theirs),
   * and the hero's featured discount and Featured tile. Anyone else changes it
   * through a price or promo change (PRICE_VIA_PROTOCOL).
   */
  editLaunchedPrices: ['owner', 'shop_staff'],
  /**
   * Put something on sale without a protocol: a new cafe item, switching on a
   * never-launched item, a new shop product or paid add-on saved switched on
   * (ITEM_VIA_RELEASE, LAUNCH_VIA_PROTOCOL).
   */
  launchDirectly: ['owner', 'shop_staff'],

  // The role spec (build-contracts-2026-09-23 §5.1, plan #61–#74).
  /** "Start a tournament" on /tasks: the court desk's plan waits for a manager (#67). */
  startProtocolTournament: ['court_desk', 'manager', 'owner'],
  /** Review the team's new-item ideas: start one as a release, or decline it (#65). */
  reviewIdeas: ['head_barista', 'head_chef', 'manager', 'owner'],
  /** Write teachings for a team (#64). The phone is where they are written. */
  writeTeachings: ['head_barista', 'head_chef', 'manager', 'owner'],
  /** Approve or decline a head's recipe change; the manager only reads (#71). */
  decideRecipeChanges: ['owner'],

  // Who decides a step (§2.7 "Who decides"), mirrored so a form asks a decider
  // for what a decision carries (a new item's menu section, §2.8) and says
  // when a start passes at once. The engine's `can` still gates every button.
  /** Decide a step whose "Needs my OK" is off. */
  decideSteps: ['manager', 'owner'],
  /** Decide a step whose "Needs my OK" is on. */
  decideOwnerOkSteps: ['owner'],
  /** Title a run in both languages (TEXT_BOTH_LANGUAGES_REQUIRED); staff may type one (Q10). */
  titleRunsInBoth: ['owner'],

  // /tasks' read-only copies of the phone's pages (§5.4). Each is the guard of
  // the read behind it, so a copy is never offered to a role its read refuses.
  /** The kitchen's production today (app.production_today). */
  readProduction: ['head_chef', 'chef', 'manager', 'owner'],
  /** The shopping list (app.shopping_list). */
  readShoppingList: ['head_barista', 'barista', 'head_chef', 'chef', 'driver', 'manager', 'owner'],
  /** The driver's purchases (app.my_purchases). */
  readPurchases: ['driver', 'manager', 'owner'],
  /** A team's teachings (app.teachings_for_me, #64; the assistant barista's since wave 5). */
  readTeachings: ['head_barista', 'barista', 'assistant_barista', 'head_chef', 'chef', 'manager', 'owner'],
  /** Stock by quantity (app.staff_stock_view, #68): the heads' cafe, the shop assistant's shop (the desk's until 0245); the waiter's by store since wave 5. */
  readStaffStock: ['head_barista', 'head_chef', 'shop_staff', 'waiter', 'manager', 'owner'],
  /** Recipes by ingredient name (app.recipe_view, #72; the assistant barista's since wave 5). */
  readRecipes: ['head_barista', 'barista', 'assistant_barista', 'head_chef', 'chef', 'manager', 'owner'],
  /**
   * Today in the stores (app.stock_today, wave 5 M2): the day's moves, what was
   * added and the phone counts. Its guard is MOVE ∪ LOG ∪ COUNT.
   */
  readStoreToday: ['head_barista', 'head_chef', 'chef', 'cashier', 'shop_staff', 'waiter', 'manager', 'owner'],
  // A role's own work, which the owner does not do: its RPC refuses the owner.
  /** Marketing's own pages: its take, campaign drafts, results and the requests inbox (#73). */
  marketingWork: ['marketing'],
  /** Ask the owner for a recipe change (app.request_recipe_change, #71). */
  requestRecipeChanges: ['head_barista', 'head_chef'],
  /** Send a new-item idea to the team's head (app.submit_release_idea, #65). */
  sendIdeas: ['barista', 'chef'],

  // Wave 5, people records (wave5-addendum-2026-09-25 §5.2). Each is the guard
  // of the RPC behind it; a row's own buttons still follow the RPC's can_*.
  /** Propose a pay deduction (app.propose_deduction; the heads on the phone, MGMT here too). */
  proposeDeductions: ['head_barista', 'head_chef', 'manager', 'owner'],
  /** Approve or decline one (app.decide_deduction): the owner only since 0272, never their own proposal. */
  decideDeductions: ['owner'],
  /** Take back an approval, with a reason (app.cancel_deduction). */
  cancelDeductions: ['owner'],
  /** Set salaries and pay days, mark wages paid, read the reminder (app.set_staff_wage, app.wages_due, 0271). */
  manageWages: ['owner'],
  /** File an incident report on the operator (every role files on the phone, app.submit_incident). */
  reportIncidents: ['court_desk', 'cashier', 'manager', 'owner'],
  /** Review a report with a note the reporter reads (app.review_incident, app.incidents_page). */
  reviewIncidents: ['manager', 'owner'],
  /** Replace a report's text now (app.redact_incident). */
  redactIncidents: ['owner'],
  /** Send content for the owners' approval (app.submit_content, revise, withdraw). */
  submitContent: ['marketing'],
  /** Approve, ask for changes or decline content (app.decide_content). Managers never read it (§8 Q14). */
  decideContent: ['owner'],
  /** Write the month's content plan and send it (app.save_plan_idea, send_marketing_plan, 0362). */
  editPlan: ['marketing'],
  /** Approve the month's plan or ask for changes (app.decide_marketing_plan). Managers never read it. */
  decidePlan: ['owner'],

  // Wave 5, till shifts (wave5-addendum-2026-09-25 §5.2, §8 Q30).
  /**
   * Take payment on a drawer that is not one's own shift, with a banner saying
   * whose, and never be asked to start a shift first. Everyone else in SHIFT
   * (permissions.takeCourtPayment) closes the other person's shift first.
   */
  payOnOthersShift: ['manager', 'owner'],
  /**
   * Quit and Exit forced full screen on a locked station with no manager PIN
   * (owner call, 2026-09-27). Marketing too (owner call, 2026-10-21): an
   * outside agency on its own machine, whose window main does not keep in
   * kiosk at all. The manager too (owner call, 2026-12-06). Main confirms the
   * role with the server itself
   * (operator-shell main/owner-exit.ts) and asks for the PIN when it cannot.
   */
  leaveStationWithoutPin: ['owner', 'manager', 'marketing'],

  // Open matches (docs/design/open-matches/operator.md §5.3, R1). Screen-level
  // buttons only: a row's own buttons follow the `can` objects of
  // app.desk_match_detail, and every RPC re-checks its roles.
  /**
   * Start, add, remove, cancel, the seat marks, call-off, the invite link and
   * the gender correction; the record's Tickets panel and Matches list
   * (app.guest_tickets has these roles).
   */
  runMatches: ['court_desk', 'manager', 'owner'],
  /**
   * Take share, Take several and Assign (app.match_seat_settle,
   * app.match_link_payment). Never permissions.takeCourtPayment, which also
   * holds the shop assistant: no seat money is theirs.
   */
  takeSeatPayment: ['cashier', 'court_desk', 'manager', 'owner'],
  /** Write off a seat's share (app.match_seat_write_off); a manager's PIN authorises it (R1). */
  writeOffSeat: ['court_desk', 'manager', 'owner'],
  /** Cash out a purchase's unused tickets (app.ticket_cashout, R13). */
  cashOutTickets: ['manager', 'owner'],
  /** Ban from open matches and lift a ban on the record (app.set_match_ban; chain-wide, R40). */
  banFromMatches: ['manager', 'owner'],
  /** 0449: ban a customer from everything, or lift it (app.set_customer_ban). */
  banCustomers: ['court_desk', 'manager', 'owner'],
  /** 0449: set up the club's customer tags and their discount (app.save_customer_tag). */
  manageCustomerTags: ['manager', 'owner'],
  /** The Ops player-reports queue (app.match_reports_open, app.resolve_match_report). */
  reviewMatchReports: ['manager', 'owner'],
  /**
   * The hold ladder (0252): lift a guest's wait, suspension or ban, or ban them
   * from holding courts in the app. The day close and the customer record both
   * show the standing; only MGMT decides (app.hold_standing_decide).
   */
  decideHoldStanding: ['manager', 'owner'],

  // Coaching (docs/design/coaching/operator.md §5.3.1). Screen-level buttons
  // only: a row's own buttons follow the `can` objects of
  // app.desk_lesson_detail and app.coach_statement_detail, and every RPC
  // re-checks its roles first (R57).
  /**
   * New lesson (all three kinds), Add student, the cancels, Reschedule, Move
   * court, Arrived / No-show / Undo, the record's Lessons panel and "Book a
   * lesson", the Today group's New lesson (the app.desk_* lesson writes).
   */
  runLessons: ['court_desk', 'manager', 'owner'],
  /**
   * Take payment for a lesson (app.lesson_settle), on the lesson screen and on
   * the customer record (the cashier's way in, R20). Never
   * permissions.takeCourtPayment, which also holds the shop assistant.
   */
  takeLessonPayment: ['cashier', 'court_desk', 'manager', 'owner'],
  /** /admin/coaches writes, "Make coach" and "Open in Coaches" on the record, the Setup card's line. */
  manageCoaches: ['manager', 'owner'],
  /** Coach pay (/reports/coaches): Recount, Approve, Void, Redraft, Mark paid. */
  settleCoaches: ['manager', 'owner'],

  // Tournaments (docs/design/tournaments/build-contracts-2026-10-03.md §1.6,
  // §1.11). Screen-level buttons only: a row's own buttons follow the `can`
  // object of app.desk_tournament_detail, and every RPC re-checks its roles
  // first (R57).
  /** Add a walk-in, remove, no-show and substitute, draw the rounds, enter and correct scores. */
  runTournaments: ['court_desk', 'manager', 'owner'],
  /** "Publish as tournament" on a done run, and cancelling a tournament (app.tournament_publish, app.tournament_cancel). */
  publishTournaments: ['manager', 'owner'],
  /** Take an entry fee (app.tournament_settle). Never permissions.takeCourtPayment, which also holds the shop assistant. */
  takeTournamentPayment: ['cashier', 'court_desk', 'manager', 'owner'],

  // Loyalty (docs/design/loyalty/build-contracts-2026-10-05.md §1.3). Each is the
  // guard of the RPC behind it; the server re-checks every one.
  /**
   * Member on a bill, Use points, Rewards and Undo (app.loyalty_identify,
   * set_tab_customer, loyalty_redeem, loyalty_unredeem), and the record's panel
   * (app.loyalty_customer). The shop assistant too: a shop sale earns.
   */
  attachMember: ['cashier', 'shop_staff', 'court_desk', 'manager', 'owner'],
  /** Settings and rewards as the till reads them (app.loyalty_admin). */
  readLoyaltyAdmin: ['manager', 'owner'],
  /** Adjust points on the record (app.loyalty_adjust), behind a manager PIN. */
  adjustLoyalty: ['manager', 'owner'],
  /** Setup › Loyalty writes (set_loyalty_settings, the tier and reward upserts, delete_loyalty_tier). */
  editLoyalty: ['owner'],

  // Player ranks (0364). Each is the guard of the RPC behind it; the server re-checks every one.
  /** The rules and levels as they stand (app.ranks_admin). */
  readRanksAdmin: ['manager', 'owner'],
  /** Rules, levels and points by hand (set_ranks_settings, set_ranks_levels, ranks_adjust). */
  editRanks: ['owner'],
  /**
   * Confirm a player's real level and fill in their age band (0368,
   * app.staff_set_customer_level / staff_set_customer_age_band; Majed
   * 2026-10-24: "coach or manager or desk staff"). A coach may too, through
   * the same RPC, but a coach is a guest account and never signs in here.
   */
  judgePlayerLevel: ['court_desk', 'manager', 'owner'],
  /** Record a result, confirmed at once (app.ranks_desk_record), and read the results list. */
  recordRanks: ['court_desk', 'manager', 'owner'],
  /** Void a pending or confirmed result (app.ranks_void). */
  voidRanks: ['manager', 'owner'],
} as const satisfies Record<string, readonly StaffRole[]>;

export type Capability = keyof typeof CAPABILITY_ROLES;

/**
 * Default-deny, exactly like `canAccess`: no role, no capability. A second job
 * brings its capabilities (the server's is_staff counts it too); a blocked
 * page takes none away, because a block is about pages.
 */
export function can(who: StaffWho, capability: Capability): boolean {
  const access = accessOf(who);
  if (!access) return false;
  const allowed = CAPABILITY_ROLES[capability] as readonly StaffRole[];
  return rolesOf(access).some((r) => allowed.includes(r));
}

/** The screen a freshly signed-in staff member lands on (spec §04 workspace map). */
export function homeRoute(role: StaffRole): string {
  switch (role) {
    case 'cashier':
      return '/till';
    case 'court_desk':
      return '/desk/today';
    case 'manager':
      return '/ops';
    case 'owner':
      return '/panel';
    // Marketing opens on its month's content plan (0362).
    case 'marketing':
      return '/plan';
    case 'driver':
    case 'waiter':
    // The bar and kitchen family lost its screen: My
    // tasks is theirs, and the retired prep role's too, so it lands somewhere.
    case 'prep':
    case 'head_barista':
    case 'barista':
    case 'assistant_barista':
    case 'head_chef':
    case 'chef':
      return '/tasks';
    case 'shop_staff':
      return '/shop';
    // The developer lands on Monitoring (0393), the one page the role has.
    case 'dev':
      return '/monitoring';
  }
}

/**
 * Where this person lands (0345): their main job's screen, or, when the owner
 * blocked it, the first of their second jobs' screens they may open. With
 * every one blocked it is still the main job's, where the guard says why.
 */
export function homeRouteFor(who: StaffAccess): string {
  const homes = rolesOf(who).map(homeRoute);
  return homes.find((route) => canAccess(who, route)) ?? homeRoute(who.role);
}

/**
 * Spec §03 `Permissions` — the `can.*` map every screen receives. Screens
 * render a refused control with PermissionRefusedNotice instead of hiding it
 * (R9); they never compare roles themselves. UX only, like ROUTE_ROLES: the
 * RPCs re-check every one of these server-side.
 */
export interface Permissions {
  takePayment: boolean;
  /**
   * Take payment for a court booking and the cafe bill charged to it, from the
   * booking screen (0106). The court desk has this without the till.
   */
  takeCourtPayment: boolean;
  discount: boolean;
  override: boolean;
  void: boolean;
  refund: boolean;
  adjustStock: boolean;
  closeDay: boolean;
  editMenu: boolean;
  editRates: boolean;
  /**
   * Gender hours (0353): keep a court, or every court, for women or men at set
   * times. Not a price, so the manager saves too (app.upsert_court_gender_rule).
   */
  editGenderRules: boolean;
  editPromotions: boolean;
  manageStaff: boolean;
  viewReports: boolean;
  viewFinancials: boolean;
  /**
   * The cash drawer's activity log (every cash payment and hand opening today).
   * A cashier's drawer screen is the one thing they do there, recording a hand
   * opening; the log is for whoever counts the drawer. Parsa, 2026-09-22.
   */
  viewDrawerLog: boolean;
}

const MANAGEMENT: readonly StaffRole[] = ['manager', 'owner'];
/**
 * The till surface wherever a sale is rung up: the café cashier and the shop
 * assistant (0244; each on their own kind of tab, which the server enforces).
 */
const SELLER_UP: readonly StaffRole[] = ['cashier', 'shop_staff', 'manager', 'owner'];

export function permissionsFor(who: StaffWho): Permissions {
  const access = accessOf(who);
  const mine = access ? rolesOf(access) : [];
  const is = (roles: readonly StaffRole[]) => mine.some((r) => roles.includes(r));
  return {
    takePayment: is(SELLER_UP),
    // Also the SHIFT list (who holds a drawer): the shop assistant holds the
    // shop PC's (0244). No court booking is theirs: /desk is not.
    takeCourtPayment: is(['cashier', 'court_desk', 'shop_staff', 'manager', 'owner']),
    // A cashier may START a discount; the manager PIN prompt authorises it.
    discount: is(SELLER_UP),
    override: is(SELLER_UP),
    void: is(SELLER_UP),
    refund: is(MANAGEMENT),
    // The shop assistant adjusts the shop store only (0245); the café's Stock is not theirs.
    adjustStock: is([...MANAGEMENT, 'shop_staff']),
    closeDay: is(MANAGEMENT),
    editMenu: is(MANAGEMENT),
    // The owner's since price_promo (#57): a manager proposes a rate or a
    // promotion as a price or promo change, and keeps a promotion's off switch.
    editRates: is(['owner']),
    editGenderRules: is(MANAGEMENT),
    editPromotions: is(['owner']),
    manageStaff: is(['owner']),
    viewReports: is(MANAGEMENT),
    viewFinancials: is(['owner']),
    viewDrawerLog: is(MANAGEMENT),
  };
}

/** The role a refused permission needs — for PermissionRefusedNotice copy. */
export function requiredRoleFor(permission: keyof Permissions): StaffRole {
  switch (permission) {
    case 'manageStaff':
    case 'viewFinancials':
    case 'editRates':
    case 'editPromotions':
      return 'owner';
    case 'takeCourtPayment':
      return 'court_desk';
    case 'takePayment':
    case 'discount':
    case 'override':
    case 'void':
      return 'cashier';
    default:
      return 'manager';
  }
}

/** Convenience hook: the signed-in role's permission map. */
export function usePermissions(): Permissions {
  const { staff } = useAuth();
  return useMemo(() => permissionsFor(staff), [staff]);
}
