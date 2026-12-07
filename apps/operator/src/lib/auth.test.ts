import { describe, expect, it } from 'vitest';
import { ACCESS_AREAS, areaOfRouteKey } from '@touch/core';
import {
  CAPABILITY_ROLES,
  ROUTE_ROLES,
  STAFF_ROLES,
  SUB_ROUTES,
  allowedRoutes,
  allowedSubRoutes,
  can,
  canAccess,
  homeRoute,
  homeRouteFor,
  isBlockedRoute,
  permissionsFor,
  type Capability,
  type StaffRole,
} from './auth';

const ALL_ROLES: readonly StaffRole[] = STAFF_ROLES;
/** Bar and kitchen (0155, the assistant barista since wave 5): prep's access exactly, and nothing more. */
const KITCHEN_FAMILY = ['head_barista', 'barista', 'assistant_barista', 'head_chef', 'chef'] as const;
/** The any-staff baseline plus My tasks (the waiter since wave 5). */
const TEAM = ['driver', 'marketing', 'waiter'] as const;

describe('canAccess — longest-prefix match, default deny', () => {
  it('denies every role on a route that matches no prefix', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, '/nowhere')).toBe(false);
      expect(canAccess(role, '/')).toBe(false);
      expect(canAccess(role, '')).toBe(false);
    }
  });

  it('denies when there is no role at all', () => {
    expect(canAccess(undefined, '/till')).toBe(false);
    expect(canAccess(undefined, '/admin/menu')).toBe(false);
  });

  it('only matches on path-segment boundaries (a sibling is not a prefix)', () => {
    expect(canAccess('owner', '/adminx')).toBe(false);
    expect(canAccess('owner', '/analytics-old')).toBe(false);
    expect(canAccess('owner', '/tills')).toBe(false);
  });

  it('allows /admin/menu via the /admin prefix for manager and owner only', () => {
    expect(canAccess('manager', '/admin/menu')).toBe(true);
    expect(canAccess('owner', '/admin/menu')).toBe(true);
    expect(canAccess('cashier', '/admin/menu')).toBe(false);
    expect(canAccess('prep', '/admin/menu')).toBe(false);
    expect(canAccess('court_desk', '/admin/menu')).toBe(false);
  });

  it('lets an explicit deeper entry override the /admin prefix (owner-only sections)', () => {
    expect(canAccess('manager', '/admin/telegram')).toBe(false);
    expect(canAccess('manager', '/admin/staff')).toBe(false);
    expect(canAccess('owner', '/admin/telegram')).toBe(true);
    expect(canAccess('owner', '/admin/staff')).toBe(true);
    // Deeper paths inherit the longest matching prefix, not the shortest.
    expect(canAccess('manager', '/admin/telegram/outbox')).toBe(false);
    expect(canAccess('owner', '/admin/telegram/outbox')).toBe(true);
  });

  it('gives /protocols to management alone', () => {
    // Every other actor works its steps from /tasks or the phone
    // (build-contracts-2026-09-23 §5.1).
    expect(canAccess('manager', '/protocols')).toBe(true);
    expect(canAccess('owner', '/protocols')).toBe(true);
    expect(canAccess('manager', '/protocols?start=price_promo&change=price')).toBe(true);
    for (const role of ALL_ROLES.filter((r) => r !== 'manager' && r !== 'owner')) {
      expect(canAccess(role, '/protocols'), role).toBe(false);
    }
  });

  it('keeps /analytics owner-only', () => {
    expect(canAccess('owner', '/analytics')).toBe(true);
    for (const role of ALL_ROLES.filter((r) => r !== 'owner')) {
      expect(canAccess(role, '/analytics')).toBe(false);
    }
  });

  it('tolerates trailing slashes, query strings and hashes', () => {
    expect(canAccess('manager', '/admin/menu/')).toBe(true);
    expect(canAccess('manager', '/admin/menu?tab=items')).toBe(true);
    expect(canAccess('manager', '/admin#top')).toBe(true);
    expect(canAccess('manager', '/admin/telegram/?x=1')).toBe(false);
  });

  it('keeps the legacy top-level matrix intact', () => {
    expect(canAccess('cashier', '/till')).toBe(true);
    expect(canAccess('court_desk', '/desk')).toBe(true);
    expect(canAccess('court_desk', '/admin')).toBe(false);
    expect(canAccess('manager', '/stock')).toBe(true);
  });

  it('gives the bar and kitchen family My tasks, and only that', () => {
    for (const role of KITCHEN_FAMILY) {
      // /tasks is their landing (§5.1); every other route answers
      // exactly as it does for prep, which gets nothing new.
      expect(canAccess(role, '/tasks'), role).toBe(true);
      for (const route of Object.keys(ROUTE_ROLES).filter((r) => r !== '/tasks')) {
        expect(canAccess(role, route), `${role} ${route}`).toBe(canAccess('prep', route));
      }
    }
  });

  it('gives driver, marketing and the waiter My tasks, marketing Insights (0360) and its plan and posts (0362) too, and nothing else', () => {
    for (const role of TEAM) {
      const own = role === 'marketing' ? ['/tasks', '/insights', '/plan', '/posts'] : ['/tasks'];
      for (const route of own) expect(canAccess(role, route), `${role} ${route}`).toBe(true);
      for (const route of Object.keys(ROUTE_ROLES).filter((r) => !own.includes(r))) {
        expect(canAccess(role, route), `${role} ${route}`).toBe(false);
      }
    }
  });

  it('opens My tasks to every hireable role but management, and to the retired prep role, which has no other page (§5.1)', () => {
    const TASKS = [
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
    ];
    for (const role of ALL_ROLES) {
      expect(canAccess(role, '/tasks'), role).toBe(TASKS.includes(role));
    }
  });

  it('gives the suggestion box to management alone (#63)', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, '/suggestions'), role).toBe(role === 'manager' || role === 'owner');
    }
  });

  it('leaves pay deductions to management and opens incidents to the desk, the till and management (wave5-addendum §5.2)', () => {
    for (const role of ALL_ROLES) {
      expect(canAccess(role, '/deductions'), role).toBe(role === 'manager' || role === 'owner');
      expect(canAccess(role, '/incidents'), role).toBe(['court_desk', 'cashier', 'manager', 'owner'].includes(role));
    }
  });
});

describe('allowedRoutes — top-level entries only', () => {
  it('never returns a nested route', () => {
    for (const role of ALL_ROLES) {
      for (const route of allowedRoutes(role)) {
        expect(route.lastIndexOf('/')).toBe(0);
      }
    }
  });

  it('filters by role', () => {
    // Wave 5: the till reports incidents (wave5-addendum-2026-09-25 §5.2).
    expect(allowedRoutes('cashier')).toEqual(['/till', '/tasks', '/incidents']);
    expect(allowedRoutes('prep')).toEqual(['/tasks']);
    expect(allowedRoutes('chef')).toEqual(['/tasks']);
    expect(allowedRoutes('driver')).toEqual(['/tasks']);
    expect(allowedRoutes('assistant_barista')).toEqual(['/tasks']);
    expect(allowedRoutes('waiter')).toEqual(['/tasks']);
    expect(allowedRoutes('manager')).toContain('/admin');
    expect(allowedRoutes('manager')).not.toContain('/analytics');
    expect(allowedRoutes('owner')).toContain('/analytics');
    expect(allowedRoutes('manager')).toContain('/protocols');
    expect(allowedRoutes('owner')).toContain('/protocols');
  });
});

describe('allowedSubRoutes', () => {
  it('hides owner-only sections from a manager', () => {
    const manager = allowedSubRoutes('manager', '/admin');
    expect(manager).toContain('/admin/menu');
    expect(manager).toContain('/admin/day-close');
    expect(manager).not.toContain('/admin/telegram');
    expect(manager).not.toContain('/admin/staff');
  });

  it('shows everything to the owner and nothing to a cashier', () => {
    expect(allowedSubRoutes('owner', '/admin')).toEqual([...SUB_ROUTES['/admin']]);
    expect(allowedSubRoutes('cashier', '/admin')).toEqual([]);
  });

  it('offers Move stock to management only, beside the other stock screens (wave 5 §5.2)', () => {
    expect(allowedSubRoutes('manager', '/stock')).toContain('/stock/moves');
    expect(allowedSubRoutes('owner', '/stock')).toContain('/stock/moves');
    // The waiter moves stock on the phone; the operator has no stock screen for him.
    expect(canAccess('waiter', '/stock/moves')).toBe(false);
    expect(allowedSubRoutes('cashier', '/stock')).toEqual([]);
  });

  it('keeps SUB_ROUTES and ROUTE_ROLES consistent', () => {
    for (const route of SUB_ROUTES['/admin']) expect(route.startsWith('/admin/')).toBe(true);
    for (const key of Object.keys(ROUTE_ROLES).filter((k) => k.startsWith('/admin/'))) {
      expect(SUB_ROUTES['/admin']).toContain(key);
    }
  });
});

describe('homeRoute', () => {
  it('lands each role on its module', () => {
    // Spec §04 workspace map: each role signs into its own landing screen.
    expect(homeRoute('cashier')).toBe('/till');
    expect(homeRoute('prep')).toBe('/tasks');
    expect(homeRoute('court_desk')).toBe('/desk/today');
    expect(homeRoute('manager')).toBe('/ops');
    expect(homeRoute('owner')).toBe('/panel');
    for (const role of KITCHEN_FAMILY) expect(homeRoute(role), role).toBe('/tasks');
    // Marketing opens on its month's content plan (0362).
    for (const role of TEAM) expect(homeRoute(role), role).toBe(role === 'marketing' ? '/plan' : '/tasks');
  });

  it('lands every role on a screen it may open', () => {
    for (const role of ALL_ROLES) expect(canAccess(role, homeRoute(role)), role).toBe(true);
  });
});

describe('capability matrix', () => {
  // The first five were inline `staff?.role === 'owner'` comparisons inside two
  // components. SOW L185 promises "one place to change a permission", and a
  // route matrix that only covers routes is not one place.
  const ALL_CAPS = Object.keys(CAPABILITY_ROLES) as Capability[];
  /**
   * The capabilities a role besides the owner holds, each with exactly its
   * roles: the protocol starts, the heads' role-spec work, deciding a step,
   * and the reads behind /tasks' phone copies (each its RPC's guard).
   */
  const SHARED: Partial<Record<Capability, readonly StaffRole[]>> = {
    startProtocolRelease: ['head_barista', 'head_chef', 'manager', 'owner'],
    startProtocolPriceChange: ['marketing', 'manager', 'owner'],
    // Owner, manager and marketing leave a locked station without a PIN (owner-exit.ts).
    leaveStationWithoutPin: ['owner', 'manager', 'marketing'],
    // app.register_station's guard (0222): a manager or the owner registers a machine (F-49).
    registerStation: ['manager', 'owner'],
    setCheckinWater: ['manager', 'owner'],
    startProtocolTournament: ['court_desk', 'manager', 'owner'],
    reviewIdeas: ['head_barista', 'head_chef', 'manager', 'owner'],
    writeTeachings: ['head_barista', 'head_chef', 'manager', 'owner'],
    decideSteps: ['manager', 'owner'],
    readProduction: ['head_chef', 'chef', 'manager', 'owner'],
    readShoppingList: ['head_barista', 'barista', 'head_chef', 'chef', 'driver', 'manager', 'owner'],
    readPurchases: ['driver', 'manager', 'owner'],
    readTeachings: ['head_barista', 'barista', 'assistant_barista', 'head_chef', 'chef', 'manager', 'owner'],
    readStaffStock: ['head_barista', 'head_chef', 'shop_staff', 'waiter', 'manager', 'owner'],
    readRecipes: ['head_barista', 'barista', 'assistant_barista', 'head_chef', 'chef', 'manager', 'owner'],
    // Wave 5 (M2): app.stock_today's guard, MOVE ∪ LOG ∪ COUNT.
    readStoreToday: ['head_barista', 'head_chef', 'chef', 'cashier', 'shop_staff', 'waiter', 'manager', 'owner'],
    // Touch Shop own desk (0246): the shop assistant prices and launches shop
    // products directly; the server keeps it to shop items.
    editLaunchedPrices: ['shop_staff', 'owner'],
    launchDirectly: ['shop_staff', 'owner'],
    // Wave 5, people records (§5.2): each the guard of the RPC behind it.
    proposeDeductions: ['head_barista', 'head_chef', 'manager', 'owner'],
    reportIncidents: ['court_desk', 'cashier', 'manager', 'owner'],
    reviewIncidents: ['manager', 'owner'],
    // Wave 5, till shifts (§5.2, §8 Q30): management works anyone's drawer.
    payOnOthersShift: ['manager', 'owner'],
    // Open matches (operator.md §5.3, R1): each the guard of the RPC behind it.
    runMatches: ['court_desk', 'manager', 'owner'],
    takeSeatPayment: ['cashier', 'court_desk', 'manager', 'owner'],
    writeOffSeat: ['court_desk', 'manager', 'owner'],
    cashOutTickets: ['manager', 'owner'],
    banFromMatches: ['manager', 'owner'],
    // 0449: the customer ban and the club's customer tags.
    banCustomers: ['court_desk', 'manager', 'owner'],
    manageCustomerTags: ['manager', 'owner'],
    reviewMatchReports: ['manager', 'owner'],
    // 0252: lift or ban a guest on the hold ladder.
    decideHoldStanding: ['manager', 'owner'],
    // Coaching (coaching operator.md §5.3.1): each the guard of the RPC behind it.
    runLessons: ['court_desk', 'manager', 'owner'],
    takeLessonPayment: ['cashier', 'court_desk', 'manager', 'owner'],
    manageCoaches: ['manager', 'owner'],
    settleCoaches: ['manager', 'owner'],
    // Tournaments (build-contracts-2026-10-03 §1.11): each the guard of the RPC behind it.
    runTournaments: ['court_desk', 'manager', 'owner'],
    publishTournaments: ['manager', 'owner'],
    takeTournamentPayment: ['cashier', 'court_desk', 'manager', 'owner'],
    // Loyalty (build-contracts-2026-10-05 §1.3): editLoyalty is the owner's alone.
    attachMember: ['cashier', 'shop_staff', 'court_desk', 'manager', 'owner'],
    readLoyaltyAdmin: ['manager', 'owner'],
    adjustLoyalty: ['manager', 'owner'],
    // Player ranks (0364): editRanks is the owner's alone.
    readRanksAdmin: ['manager', 'owner'],
    recordRanks: ['court_desk', 'manager', 'owner'],
    voidRanks: ['manager', 'owner'],
    // 0368 (Majed 2026-10-24: "coach or manager or desk staff"): a coach may
    // too, through the same RPC, but a coach never signs in to the operator.
    judgePlayerLevel: ['court_desk', 'manager', 'owner'],
  };
  /** A role's own work, which the owner does not do: the RPC refuses the owner too. */
  const OWN_WORK: Partial<Record<Capability, readonly StaffRole[]>> = {
    marketingWork: ['marketing'],
    requestRecipeChanges: ['head_barista', 'head_chef'],
    sendIdeas: ['barista', 'chef'],
    // Wave 5: marketing sends content; the owner decides it (decideContent).
    submitContent: ['marketing'],
    // 0362: marketing writes the month's plan; the owner decides it (decidePlan).
    editPlan: ['marketing'],
  };
  const OWNER_ONLY = ALL_CAPS.filter((c) => !(c in SHARED) && !(c in OWN_WORK));

  it('is default-deny for a signed-out caller', () => {
    for (const capability of ALL_CAPS) expect(can(undefined, capability)).toBe(false);
  });

  it('grants every listed capability to the owner, but another role’s own work', () => {
    for (const capability of ALL_CAPS) expect(can('owner', capability), capability).toBe(!(capability in OWN_WORK));
  });

  it('withholds every owner-only capability from every other role', () => {
    for (const role of ALL_ROLES.filter((r) => r !== 'owner')) {
      for (const capability of OWNER_ONLY) {
        expect(can(role, capability), `${role} / ${capability}`).toBe(false);
      }
    }
  });

  it('gates the controls that actually need it', () => {
    // Named explicitly so deleting one from the matrix fails here rather
    // than silently exposing the control.
    expect(ALL_CAPS.sort()).toEqual(
      [
        'decideOwnerOkSteps',
        'decideRecipeChanges',
        'decideSteps',
        'editChecklists',
        'editLaunchedPrices',
        'editProtocols',
        'editVenueDetails',
        'launchDirectly',
        'leaveStationWithoutPin',
        'manageBranches',
        // The idle-lock timeout (F-48) and registering a station again (F-49).
        'setIdleLock',
        'registerStation',
        // 0454: the water a padel booking includes.
        'setCheckinWater',
        'marketingWork',
        'readProduction',
        'readPurchases',
        'readRecipes',
        'readShoppingList',
        'readStaffStock',
        'readStoreToday',
        'readTeachings',
        'requestRecipeChanges',
        'reviewIdeas',
        'rotateTableToken',
        'setAnalyticsExclusions',
        'setBusinessDayStart',
        'setEngagementFloor',
        'startProtocolPriceChange',
        'startProtocolRelease',
        'startProtocolTournament',
        'sendIdeas',
        'titleRunsInBoth',
        'writeTeachings',
        // Wave 5, people records (wave5-addendum-2026-09-25 §5.2).
        'proposeDeductions',
        'decideDeductions',
        'decideHoldStanding',
        'cancelDeductions',
        // Wages (0270–0272).
        'manageWages',
        'reportIncidents',
        'reviewIncidents',
        'redactIncidents',
        'submitContent',
        'decideContent',
        // Marketing's content plan (0362).
        'editPlan',
        'decidePlan',
        // Wave 5, till shifts (wave5-addendum-2026-09-25 §5.2).
        'payOnOthersShift',
        // Open matches (docs/design/open-matches/operator.md §5.3).
        'runMatches',
        'takeSeatPayment',
        'writeOffSeat',
        'cashOutTickets',
        'banFromMatches',
        // The customer ban and customer tags (0449).
        'banCustomers',
        'manageCustomerTags',
        'reviewMatchReports',
        // Coaching (docs/design/coaching/operator.md §5.3.1).
        'runLessons',
        'takeLessonPayment',
        'manageCoaches',
        'settleCoaches',
        // Tournaments (build-contracts-2026-10-03 §1.11).
        'runTournaments',
        'publishTournaments',
        'takeTournamentPayment',
        // Loyalty (build-contracts-2026-10-05 §1.3).
        'attachMember',
        'readLoyaltyAdmin',
        'adjustLoyalty',
        'editLoyalty',
        // Touch Shop sales reward (0355).
        'setShopReward',
        // Player ranks (0364).
        'readRanksAdmin',
        'editRanks',
        'judgePlayerLevel',
        'recordRanks',
        'voidRanks',
      ].sort(),
    );
  });

  it('lets the desk record a result, management void one and read the rules, the owner change them (0364)', () => {
    expect(can('court_desk', 'judgePlayerLevel')).toBe(true);
    expect(can('cashier', 'judgePlayerLevel')).toBe(false);
    expect(can('court_desk', 'recordRanks')).toBe(true);
    expect(can('cashier', 'recordRanks')).toBe(false);
    expect(can('court_desk', 'voidRanks')).toBe(false);
    expect(can('manager', 'voidRanks')).toBe(true);
    expect(can('manager', 'editRanks')).toBe(false);
    expect(canAccess('manager', '/admin/ranks')).toBe(true);
    expect(canAccess('court_desk', '/admin/ranks')).toBe(false);
  });

  it('gives the Touch Shop sales reward percent to the owner alone (0355)', () => {
    expect(can('owner', 'setShopReward')).toBe(true);
    expect(can('manager', 'setShopReward')).toBe(false);
    expect(can('shop_staff', 'setShopReward')).toBe(false);
  });

  it('gives the member on a bill to every till and the desk, adjustments to management, Setup › Loyalty to the owner (loyalty §1.3)', () => {
    expect(can('shop_staff', 'attachMember')).toBe(true);
    expect(can('cashier', 'attachMember')).toBe(true);
    expect(can('waiter', 'attachMember')).toBe(false);
    expect(can('cashier', 'adjustLoyalty')).toBe(false);
    expect(can('manager', 'adjustLoyalty')).toBe(true);
    expect(can('manager', 'editLoyalty')).toBe(false);
    expect(canAccess('owner', '/admin/loyalty')).toBe(true);
    expect(canAccess('manager', '/admin/loyalty')).toBe(false);
  });

  it('gives the open-match controls to the desk, seat money to the cashier too, and never to the shop (operator.md §5.3, R1)', () => {
    // R1: the desk starts a write-off; the manager PIN authorises it.
    expect(can('court_desk', 'writeOffSeat')).toBe(true);
    expect(can('cashier', 'writeOffSeat')).toBe(false);
    // The shop assistant holds a drawer (takeCourtPayment) but no seat money.
    expect(permissionsFor('shop_staff').takeCourtPayment).toBe(true);
    expect(can('shop_staff', 'takeSeatPayment')).toBe(false);
    expect(can('cashier', 'takeSeatPayment')).toBe(true);
    // The cashier takes seat money but runs no match (no /desk).
    expect(can('cashier', 'runMatches')).toBe(false);
    expect(can('court_desk', 'runMatches')).toBe(true);
    // Cash-out, bans and the reports queue are management's.
    for (const capability of ['cashOutTickets', 'banFromMatches', 'reviewMatchReports'] as const) {
      expect(can('court_desk', capability), capability).toBe(false);
      expect(can('manager', capability), capability).toBe(true);
      expect(can('owner', capability), capability).toBe(true);
    }
  });

  it('gives lessons to the desk, lesson money to the cashier too, and never to the shop (coaching operator.md §5.3.1)', () => {
    // The cashier takes lesson money from the record (R20) but runs no lesson (no /desk).
    expect(can('cashier', 'takeLessonPayment')).toBe(true);
    expect(can('cashier', 'runLessons')).toBe(false);
    // The shop assistant holds a drawer (takeCourtPayment) but no lesson money.
    expect(permissionsFor('shop_staff').takeCourtPayment).toBe(true);
    expect(can('shop_staff', 'takeLessonPayment')).toBe(false);
    expect(can('court_desk', 'runLessons')).toBe(true);
    expect(can('court_desk', 'takeLessonPayment')).toBe(true);
    // Coaches, their prices and hours, and coach pay are management's.
    for (const capability of ['manageCoaches', 'settleCoaches'] as const) {
      expect(can('court_desk', capability), capability).toBe(false);
      expect(can('cashier', capability), capability).toBe(false);
      expect(can('manager', capability), capability).toBe(true);
      expect(can('owner', capability), capability).toBe(true);
    }
    // /admin/coaches inherits /admin; the lesson screen inherits /desk; Coach pay inherits /reports.
    expect(canAccess('manager', '/admin/coaches')).toBe(true);
    expect(canAccess('court_desk', '/admin/coaches')).toBe(false);
    expect(canAccess('court_desk', '/desk/lessons/x')).toBe(true);
    expect(canAccess('cashier', '/desk/lessons/x')).toBe(false);
    expect(canAccess('manager', '/reports/coaches')).toBe(true);
    expect(allowedSubRoutes('manager', '/admin')).toContain('/admin/coaches');
  });

  it('gives tournaments to the desk, publishing to management, entry fees to the cashier too, never to the shop (tournaments §1.11)', () => {
    expect(can('court_desk', 'runTournaments')).toBe(true);
    expect(can('court_desk', 'publishTournaments')).toBe(false);
    expect(can('manager', 'publishTournaments')).toBe(true);
    expect(can('cashier', 'takeTournamentPayment')).toBe(true);
    expect(can('cashier', 'runTournaments')).toBe(false);
    for (const capability of ['runTournaments', 'publishTournaments', 'takeTournamentPayment'] as const) {
      expect(can('shop_staff', capability), capability).toBe(false);
    }
    // The list is its own key with the desk's roles; one tournament inherits it.
    expect(canAccess('court_desk', '/desk/tournaments')).toBe(true);
    expect(canAccess('court_desk', '/desk/tournaments/x')).toBe(true);
    expect(canAccess('cashier', '/desk/tournaments')).toBe(false);
    expect(canAccess('shop_staff', '/desk/tournaments/x')).toBe(false);
  });

  it('keeps deciding and cancelling a deduction, wages, redacting a report and deciding content with the owner (wave5-addendum §2.5-§2.7, §8 Q14; 0272)', () => {
    for (const capability of ['decideDeductions', 'cancelDeductions', 'manageWages', 'redactIncidents', 'decideContent'] as const) {
      expect(can('owner', capability), capability).toBe(true);
      expect(can('manager', capability), capability).toBe(false);
    }
    // Marketing sends content; the owner never does, and no manager reads it.
    expect(can('marketing', 'submitContent')).toBe(true);
    expect(can('owner', 'submitContent')).toBe(false);
    expect(can('manager', 'submitContent')).toBe(false);
    // The heads propose on their phones; the barista and chef under them do not.
    expect(can('head_barista', 'proposeDeductions')).toBe(true);
    expect(can('barista', 'proposeDeductions')).toBe(false);
    expect(can('head_barista', 'decideDeductions')).toBe(false);
  });

  it('lets only management take payment on a drawer that is not their own shift (wave5-addendum §5.2, §8 Q30)', () => {
    for (const role of ALL_ROLES) {
      expect(can(role, 'payOnOthersShift'), role).toBe(role === 'manager' || role === 'owner');
    }
    // The cashier and the desk hold shifts (the settle_tab list) but close the
    // other person's first.
    expect(permissionsFor('cashier').takeCourtPayment).toBe(true);
    expect(permissionsFor('court_desk').takeCourtPayment).toBe(true);
  });

  it('leaves the venue details to the owner, as app.set_venue_details does', () => {
    expect(can('owner', 'editVenueDetails')).toBe(true);
    expect(can('manager', 'editVenueDetails')).toBe(false);
  });

  it('lets exactly the proposing roles start a release or a price change (§5.1)', () => {
    for (const [capability, roles] of Object.entries({ ...SHARED, ...OWN_WORK }) as [Capability, readonly StaffRole[]][]) {
      for (const role of ALL_ROLES) {
        expect(can(role, capability), `${role} / ${capability}`).toBe(roles.includes(role));
      }
    }
    // The heads propose; the barista and chef under them, the retired
    // kitchen role and the till do not.
    for (const role of ['barista', 'chef', 'prep', 'cashier', 'court_desk', 'driver'] as const) {
      expect(can(role, 'startProtocolRelease'), role).toBe(false);
      expect(can(role, 'startProtocolPriceChange'), role).toBe(false);
    }
  });

  it('lets only the owner, the manager and marketing leave a locked station without a manager PIN', () => {
    expect(can('owner', 'leaveStationWithoutPin')).toBe(true);
    expect(can('manager', 'leaveStationWithoutPin')).toBe(true);
    expect(can('marketing', 'leaveStationWithoutPin')).toBe(true);
    for (const role of ['head_barista', 'cashier', 'court_desk', 'barista', 'chef'] as const) {
      expect(can(role, 'leaveStationWithoutPin'), role).toBe(false);
    }
  });

  it('keeps launched prices and launching itself with the owner, never the manager (#51-#53)', () => {
    // (and the shop assistant for shop products only, 0246)
    expect(can('manager', 'editLaunchedPrices')).toBe(false);
    expect(can('manager', 'launchDirectly')).toBe(false);
    expect(can('manager', 'editProtocols')).toBe(false);
    expect(can('manager', 'editChecklists')).toBe(false);
  });

  it('leaves a recipe change to the owner and ideas to the heads above the team (#65, #71)', () => {
    expect(can('manager', 'decideRecipeChanges')).toBe(false);
    for (const role of ['barista', 'assistant_barista', 'chef', 'prep', 'cashier', 'court_desk', 'driver', 'marketing', 'waiter'] as const) {
      expect(can(role, 'reviewIdeas'), role).toBe(false);
      expect(can(role, 'writeTeachings'), role).toBe(false);
    }
    expect(can('court_desk', 'startProtocolTournament')).toBe(true);
    expect(can('cashier', 'startProtocolTournament')).toBe(false);
  });

  it('gives the assistant barista the bar’s teachings and recipe names, and no shopping list (wave 5 §2.1.6)', () => {
    // The two /tasks copies follow app.teachings_for_me and app.recipe_view,
    // which assistant_barista_waiter_access opens to him; the shopping list's
    // read does not name him (addendum §8 Q1), and the waiter joins no team.
    expect(can('assistant_barista', 'readTeachings')).toBe(true);
    expect(can('assistant_barista', 'readRecipes')).toBe(true);
    expect(can('assistant_barista', 'readShoppingList')).toBe(false);
    for (const capability of ['readTeachings', 'readRecipes', 'readShoppingList'] as const) {
      expect(can('waiter', capability), capability).toBe(false);
    }
  });

  it('never lists an unknown role', () => {
    for (const roles of Object.values(CAPABILITY_ROLES)) {
      for (const role of roles) expect(ALL_ROLES).toContain(role);
    }
  });
});

describe('permissionsFor (spec §03 can.*)', () => {
  it('is default-deny with no role', async () => {
    const { permissionsFor } = await import('./auth');
    expect(Object.values(permissionsFor(undefined)).every((v) => v === false)).toBe(true);
  });
  it('separates cashier, management and owner powers', async () => {
    const { permissionsFor } = await import('./auth');
    const cashier = permissionsFor('cashier');
    expect(cashier.takePayment).toBe(true);
    expect(cashier.refund).toBe(false);
    expect(cashier.closeDay).toBe(false);
    // The drawer screen gives a cashier the action, not the log (2026-09-22).
    expect(cashier.viewDrawerLog).toBe(false);
    const manager = permissionsFor('manager');
    expect(manager.viewDrawerLog).toBe(true);
    expect(manager.refund).toBe(true);
    expect(manager.manageStaff).toBe(false);
    expect(manager.viewFinancials).toBe(false);
    const owner = permissionsFor('owner');
    expect(owner.manageStaff).toBe(true);
    expect(owner.viewFinancials).toBe(true);
  });
  it('gives the six 0155 roles no permission at all', async () => {
    const { permissionsFor } = await import('./auth');
    for (const role of [...KITCHEN_FAMILY, ...TEAM]) {
      expect(Object.values(permissionsFor(role)).every((v) => v === false), role).toBe(true);
    }
  });
  it('lets the court desk take court payment without the till (0106)', async () => {
    const { permissionsFor, canAccess, requiredRoleFor } = await import('./auth');
    const desk = permissionsFor('court_desk');
    expect(desk.takeCourtPayment).toBe(true);
    expect(desk.takePayment).toBe(false);
    expect(desk.refund).toBe(false);
    expect(canAccess('court_desk', '/till')).toBe(false);
    expect(permissionsFor('prep').takeCourtPayment).toBe(false);
    expect(permissionsFor('cashier').takeCourtPayment).toBe(true);
    expect(requiredRoleFor('takeCourtPayment')).toBe('court_desk');
  });
  it('new workspace routes are default-deny for the wrong role', async () => {
    const { canAccess } = await import('./auth');
    expect(canAccess('cashier', '/ops')).toBe(false);
    expect(canAccess('manager', '/panel')).toBe(false);
    expect(canAccess('manager', '/reports/revenue')).toBe(false);
    expect(canAccess('manager', '/reports/courts')).toBe(true);
    expect(canAccess('cashier', '/desk/customers')).toBe(true);
    expect(canAccess('cashier', '/desk/customers/new')).toBe(false);
    expect(canAccess('court_desk', '/workspaces')).toBe(false);
  });
});

describe('per-person access (0345)', () => {
  const cashierOnDesk = { role: 'cashier', extraRoles: ['court_desk'] } as const;

  it('a second job opens its pages and capabilities, and nothing above them', () => {
    expect(canAccess('cashier', '/desk/today')).toBe(false);
    expect(canAccess(cashierOnDesk, '/desk/today')).toBe(true);
    expect(canAccess(cashierOnDesk, '/till')).toBe(true);
    expect(canAccess(cashierOnDesk, '/ops')).toBe(false);
    expect(can('cashier', 'runMatches')).toBe(false);
    expect(can(cashierOnDesk, 'runMatches')).toBe(true);
    expect(canAccess(cashierOnDesk, '/workspaces')).toBe(true);
    expect(permissionsFor(cashierOnDesk).refund).toBe(false);
    expect(permissionsFor({ role: 'barista', extraRoles: ['cashier'] }).takePayment).toBe(true);
  });

  it('a blocked page stays shut whatever role opens it; its neighbours stay open', () => {
    const blocked = { role: 'court_desk', blockedAreas: ['desk'] } as const;
    expect(canAccess(blocked, '/desk/today')).toBe(false);
    expect(canAccess(blocked, '/desk/customers')).toBe(true);
    expect(canAccess({ role: 'manager', blockedAreas: ['reports'] }, '/reports/cafe')).toBe(false);
    expect(canAccess({ role: 'manager', blockedAreas: ['reports'] }, '/stock')).toBe(true);
    expect(isBlockedRoute(blocked, '/desk/today')).toBe(true);
    expect(isBlockedRoute(blocked, '/ops')).toBe(false);
    // Capabilities are not pages: a block takes none away.
    expect(can(blocked, 'runMatches')).toBe(true);
  });

  it('an owner ignores both lists', () => {
    const owner = { role: 'owner', extraRoles: ['driver'], blockedAreas: ['reports'] } as const;
    expect(canAccess(owner, '/reports')).toBe(true);
    expect(canAccess(owner, '/tasks')).toBe(false);
  });

  it('lands on the first home that is not blocked', () => {
    expect(homeRouteFor(cashierOnDesk)).toBe('/till');
    expect(homeRouteFor({ ...cashierOnDesk, blockedAreas: ['till'] })).toBe('/desk/today');
    expect(homeRouteFor({ role: 'cashier', blockedAreas: ['till'] })).toBe('/till');
  });

  // A management-only page may go without an area (a manager is blocked from
  // the ones listed); a page a front-line job opens may not, or a second job
  // or a role would open it with no box to untick.
  it('every page a front-line job can open belongs to exactly one area', () => {
    const owned = Object.values(ACCESS_AREAS).flat();
    expect(new Set(owned).size).toBe(owned.length);
    for (const [key, roles] of Object.entries(ROUTE_ROLES)) {
      if (key === '/workspaces') continue;
      // The dev role (0392) is no front-line job: never a second job, and its
      // one page (/monitoring) is not the owner's to block.
      if (roles.every((r) => r === 'owner' || r === 'manager' || r === 'dev')) continue;
      expect(areaOfRouteKey(key), key).not.toBeNull();
    }
    for (const key of owned) expect(Object.keys(ROUTE_ROLES), key).toContain(key);
  });
});
