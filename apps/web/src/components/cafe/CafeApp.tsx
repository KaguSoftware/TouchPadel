'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeT, type Locale } from '@touch/i18n';
import type {
  CafeSettings,
  MenuCategory,
  MenuItem,
  VenueBranch,
  VenueOpeningHours,
} from '@/lib/menu';
import type { MenuStatus } from '@/lib/menu.server';
import type { ItemSource } from '@/lib/analytics/track';
import { track } from '@/lib/analytics/track';
import { AnalyticsProvider } from '@/lib/analytics/AnalyticsProvider';
import { tap } from '@/lib/haptics';
import {
  useBasket,
  useBasketReconcile,
  useMenu,
  useOnline,
  useOrders,
  useScrollSpy,
  useSessionChannel,
  useSupabase,
  useTableSession,
  useVenueMode,
  useWaiterCall,
  type BasketToast,
} from '@/hooks/cafe';
import { useToasts } from '@/hooks/cafe/useToasts';
import { OfflineBanner } from './OfflineBanner/OfflineBanner';
import { TopBar } from './TopBar/TopBar';
import { Hero } from './Hero/Hero';
import { CategoryPills } from './CategoryPills/CategoryPills';
import { OrdersStrip } from './OrdersStrip/OrdersStrip';
import { EarnChip } from './EarnChip/EarnChip';
import { MenuStage } from './MenuStage/MenuStage';
import { MenuUnavailable } from './MenuUnavailable/MenuUnavailable';
import { Footer } from './Footer/Footer';
import { BranchBar } from './BranchBar/BranchBar';
import { ScrollTopFab } from './ScrollTopFab/ScrollTopFab';
import { WaiterButton } from './WaiterButton/WaiterButton';
import { CafeOverlays } from './CafeOverlays';
import { hasSeenBellTutorial } from './BellTutorial/BellTutorial';
import { useCafeActions } from './useCafeActions';
import { reportEvent } from '@/lib/monitoring';

/** How often order status is re-read while the session channel is down (it is live otherwise). */
const ORDERS_FALLBACK_POLL_MS = 30_000;

/**
 * Guest app orchestrator. It owns OVERLAY STATE ONLY — data lives in the
 * `hooks/cafe` hooks, actions live in `useCafeActions`, pixels live in the
 * presentational components. The menu arrives server-rendered (`initialMenu`)
 * and is readable before any of this runs; table binding, basket, orders and
 * realtime layer on top of it.
 */
export interface CafeAppProps {
  locale: Locale;
  /**
   * Whether the request carried a `tp-table` cookie for this branch: true = bind the table
   * in the background, false = browsing without a table (a walk-in on `/{locale}/menu`).
   * Never the token itself: it stays on the server (F-42, src/lib/cafe/tableSession.ts).
   */
  hasTable: boolean;
  initialMenu: MenuCategory[];
  menuStatus: MenuStatus;
  settings: CafeSettings;
  venue: VenueOpeningHours | null;
  /**
   * The branch the server rendered the menu for (`initialMenu`, `settings`):
   * the walk-in's `?b=` choice, the only open branch, or, for a table guest
   * while several are open, the default one until the bound session names the
   * table's own branch. Null = unfiltered (the branch list could not be read).
   */
  venueId?: string | null;
  /** Every open branch (oldest first); empty when the list could not be read. */
  branches?: readonly VenueBranch[];
}

const SCROLL_TOP_FAB_AT = 320;

export function CafeApp({
  locale,
  hasTable,
  initialMenu,
  menuStatus,
  settings: initialSettings,
  venue,
  venueId = null,
  branches = [],
}: CafeAppProps) {
  const supabase = useSupabase();
  const online = useOnline();
  const toasts = useToasts();

  const table = useTableSession(hasTable, locale);
  // Multi-venue slice 4: the menu, the café settings and the degraded check
  // follow the bound table's branch; until then (and for a walk-in) the branch
  // the server rendered.
  const branchId = table.session?.venueId ?? venueId;
  const branch = branches.find((b) => b.id === branchId) ?? null;
  const menu = useMenu(
    { menu: initialMenu, status: menuStatus },
    initialSettings,
    supabase,
    branchId,
  );
  const basket = useBasket(table.session?.tableId ?? null, menu.featured);
  const { show: showToast } = toasts;
  const onBasketChange = useCallback(
    (change: BasketToast) => showToast(makeT(locale)(`cafe.${change}`)),
    [locale, showToast],
  );
  useBasketReconcile(basket, menu, table.session?.tableId ?? null, branchId, onBasketChange);
  const { degraded } = useVenueMode(supabase, branchId);
  const orders = useOrders(supabase, table.session?.sessionId ?? null);
  const waiter = useWaiterCall(supabase, table.session);

  const { connected: sessionLive } = useSessionChannel(supabase, table.session?.sessionId ?? null, {
    onOrderStatus: (p) => orders.applyStatus(p.order_id, p.status),
    onWaiterCallStatus: waiter.applyStatus,
    // The channel came back, the tab is visible again, or the network
    // returned: any status broadcast meanwhile is lost, so re-read both.
    onRecover: () => {
      void orders.reload();
      void waiter.refresh();
    },
  });

  // While the channel is down and an order is still in progress, the live
  // status has no carrier: read it on a slow clock until the channel is back.
  const reloadOrders = orders.reload;
  const ordersInFlight = orders.live.length > 0;
  const sessionBound = table.session !== null;
  useEffect(() => {
    if (sessionLive || !sessionBound || !ordersInFlight) return;
    const id = setInterval(() => void reloadOrders(), ORDERS_FALLBACK_POLL_MS);
    return () => clearInterval(id);
  }, [sessionLive, sessionBound, ordersInFlight, reloadOrders]);

  // A failed menu read reaches dev monitoring (F-43), once per failure, not per render. An
  // empty menu is not an error and is not reported.
  const menuFailed = menu.status === 'error';
  useEffect(() => {
    if (!menuFailed) return;
    void reportEvent({
      level: 'error',
      kind: 'web_error',
      message: 'Café menu could not be loaded',
      detail: { where: 'menu', venueId: branchId, client: supabase ? 'ok' : 'missing' },
    });
  }, [menuFailed, branchId, supabase]);

  // ------------------------------------------------------------ overlay state
  const [sheetItem, setSheetItem] = useState<MenuItem | null>(null);

  const [basketOpen, setBasketOpen] = useState(false);
  const [waiterOpen, setWaiterOpen] = useState(false);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [qrRequired, setQrRequired] = useState<'order' | 'waiter' | null>(null);
  const [sending, setSending] = useState(false);
  const [footerVisible, setFooterVisible] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const sourceRef = useRef<ItemSource>('list');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLButtonElement | null>(null);

  const categoryIds = useMemo(() => menu.menu.map((c) => c.id), [menu.menu]);
  const spy = useScrollSpy(scrollRef, categoryIds);
  // A closing sheet is still mounted and still counts here; SheetShell marks
  // <html data-sheet-closing> so the page un-dims during the exit (layout.css).
  const anySheet =
    sheetItem !== null || basketOpen || waiterOpen || ordersOpen || qrRequired !== null;

  /** Read inside the coach-mark effect without making it a dependency. */
  const anySheetRef = useRef(anySheet);
  anySheetRef.current = anySheet;

  const actions = useCafeActions({
    locale,
    supabase,
    table,
    menu,
    basket,
    orders,
    waiter,
    toasts,
    sourceRef,
    setSheetItem,
    setBasketOpen,
    setWaiterOpen,
    setQrRequired,
    setSending,
    setTutorialOpen,
  });

  // Retry that really retries (F-43): a client read when there is a Supabase client, else a
  // reload, so the server reads the menu again (its cache never keeps a failed read).
  const refreshMenu = menu.refresh;
  const retryMenu = useCallback(() => {
    if (supabase) {
      void refreshMenu();
      return;
    }
    try {
      window.location.reload();
    } catch {
      /* nothing left to try: the hint under the button says what to do */
    }
  }, [supabase, refreshMenu]);

  // Coach mark: bound table + live bell + operator switch on, once per browser
  // session, and never over a sheet (web-slice §2).
  //
  // `anySheet` is deliberately NOT a dependency. It belongs in the guard — the
  // mark must not open over a sheet — but re-running on it turned suppression
  // into deferral: with a sheet open the effect bailed, and the moment the
  // guest closed it the coach mark opened, dropping a full-screen spotlight
  // scrim over the menu right as they came back to it. The mark is for a guest
  // arriving at the menu, so it is only ever offered while nothing is open.
  useEffect(() => {
    if (
      table.state !== 'bound' ||
      !table.bellEnabled ||
      !menu.settings.bell_tutorial_enabled ||
      anySheetRef.current ||
      hasSeenBellTutorial()
    ) {
      return;
    }
    setTutorialOpen(true);
    // Deliberately not depending on the sheet ref (see above): opening a sheet
    // must not schedule the coach mark for when it closes.
  }, [table.state, table.bellEnabled, menu.settings.bell_tutorial_enabled]);

  const dismissTutorial = useCallback(() => setTutorialOpen(false), []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) setScrolled(el.scrollTop > SCROLL_TOP_FAB_AT);
  }, []);

  const openBasket = useCallback(() => {
    setBasketOpen(true);
    track.basketOpened({
      item_count: basket.count,
      total_iqd: basket.total,
      has_table: table.session !== null,
    });
  }, [basket.count, basket.total, table.session]);

  return (
    <div className="tp-app" data-theme="cafe">
      <AnalyticsProvider locale={locale} tableNumber={table.session?.tableNumber ?? null} />
      <OfflineBanner locale={locale} online={online} />

      <TopBar
        locale={locale}
        sessionState={table.state}
        session={table.session}
        basketCount={basket.count}
        basketTotal={basket.total}
        onOpenBasket={openBasket}
        onNeedsRescan={() => actions.requireQr('order')}
      />

      {/* The ONLY scroller in the app (the shell is position: fixed). */}
      <div className="tp-app__scroll" ref={scrollRef} onScroll={onScroll} inert={anySheet}>
        {/* <main> opens above the hero: the hero carries the page's h1 ("THE MENU"), which
            sat outside every landmark when main started at the menu stage (a11y review
            2026-09-24, axe "region"). The footer stays outside it. */}
        <main>
          {!hasTable && branches.length > 1 && branch ? (
            <BranchBar locale={locale} branch={branch} />
          ) : null}
          <Hero
            locale={locale}
            settings={menu.settings}
            featured={menu.featured}
            onOpenFeatured={(item) => {
              track.featuredItemClicked({ item_id: item.id });
              actions.openItem(item, 'featured');
            }}
          />

          <CategoryPills
            locale={locale}
            categories={menu.menu}
            activeId={spy.activeId}
            onSelect={(cat) => {
              tap();
              spy.jumpTo(cat.id);
              track.categorySelected({ category_id: cat.id, category_name_en: cat.name_en });
            }}
          />

          {/* No page gutter here: every section carries the design's own 24 px. */}
          <OrdersStrip locale={locale} live={orders.live} onOpen={() => setOrdersOpen(true)} />
          {/* Loyalty (plan §5.2): a bound table only; renders nothing until it knows the account. */}
          <EarnChip locale={locale} cafe={supabase} sessionId={table.session?.sessionId ?? null} />
          {menu.status === 'ok' ? (
            <MenuStage
              locale={locale}
              categories={menu.menu}
              onOpenItem={(item) => actions.openItem(item, 'list')}
            />
          ) : (
            <MenuUnavailable
              locale={locale}
              status={menu.status === 'empty' ? 'empty' : 'error'}
              retrying={menu.refreshing}
              canRefresh={supabase !== null}
              onRetry={retryMenu}
            />
          )}
        </main>

        <Footer locale={locale} venue={branch ?? venue} onVisibilityChange={setFooterVisible} />
      </div>

      <WaiterButton
        ref={bellRef}
        locale={locale}
        visible={(table.bellEnabled || table.state === 'none') && !anySheet && !footerVisible}
        phase={waiter.phase}
        cooldownLeftMs={waiter.cooldownLeftMs}
        onClick={actions.bellTapped}
      />
      <ScrollTopFab
        locale={locale}
        visible={scrolled && !footerVisible && !anySheet}
        onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
      />
      <CafeOverlays
        locale={locale}
        settings={menu.settings}
        itemsById={menu.itemsById}
        categoryNames={menu.categoryNames}
        item={sheetItem}
        basketOpen={basketOpen}
        waiterOpen={waiterOpen}
        ordersOpen={ordersOpen}
        qrRequired={qrRequired}
        tutorialOpen={tutorialOpen}
        lines={basket.lines}
        note={basket.note}
        subtotal={basket.subtotal}
        discountTotal={basket.discountTotal}
        total={basket.total}
        sending={sending}
        degraded={degraded || !online}
        tableBound={table.state === 'bound'}
        waiterPhase={waiter.phase}
        cooldownLeftMs={waiter.cooldownLeftMs}
        liveOrders={orders.live}
        earlierOrders={orders.earlier}
        toast={toasts.toast}
        bellRef={bellRef}
        onCloseItem={() => setSheetItem(null)}
        onAddLine={actions.addLine}
        onOpenSuggested={(item) => {
          if (sheetItem)
            track.suggestedItemClicked({ item_id: item.id, from_item_id: sheetItem.id });
          actions.openItem(item, 'suggested');
        }}
        onItemViewed={actions.itemViewed}
        onItemAbandoned={actions.itemAbandoned}
        onCloseBasket={() => setBasketOpen(false)}
        onSetQty={basket.setQty}
        onRemoveLine={actions.removeLine}
        onSetNote={basket.setNote}
        onSubmit={() => void actions.submit()}
        onPickReason={(reason) => void actions.raiseCall(reason)}
        onCloseWaiter={() => setWaiterOpen(false)}
        onCloseOrders={() => setOrdersOpen(false)}
        onCloseQr={() => setQrRequired(null)}
        onDismissTutorial={dismissTutorial}
        onDismissToast={toasts.dismiss}
      />
    </div>
  );
}
