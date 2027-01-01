/**
 * TillScreen (spec 06.11) — the cashier's landing screen and the fastest
 * surface in the app. Two views, one after the other:
 *
 *   floor   what the till opens on (FloorView): a plan of the café where a
 *           table with a live tab is green, and the courts behind their own
 *           button. Tap a green table to add to its tab; tap a free one to open
 *           a tab there (SpotDialog: a short confirm with an optional name).
 *           Beside the plan: waiter calls and any open tab the plan does not
 *           draw, so every live tab is one tap away.
 *   order   once a tab is chosen: filter, category strip (1–9), item grid and
 *           basket, and the tab itself (lines, totals, promotion, payment,
 *           actions). "Floor" goes back. Everything the till could do before
 *           the plan it still does here, unchanged.
 *
 * Every write is an app.* RPC through mutate(); prices always come back from
 * the server. Offline: tabs opened while disconnected live in the durable
 * queue (lib/offlineTabs) and show on the plan until their open replays.
 *
 * States: loading (menu skeleton) · ready · error (menu unreachable, retry) ·
 * busy (sending — the basket's button carries it).
 *
 * Keymap: keymap.ts (one table feeds the handler and the help popover).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFoldedBasketHeight } from './useFoldedBasketHeight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { isElectron, mutate } from '../../lib/mutate';
import { isStationOffline } from '../../lib/connectivity';
import { LOCAL_TAB_PREFIX, appendOfflineLines, listOfflineTabs, offlineTabState, subscribeOfflineTabs } from '../../lib/offlineTabs';
import { QK, fetchActiveCafeTables, fetchOpenDay } from '../../lib/queries';
import { useBroadcast } from '../../lib/realtime';
import { chime, StartShiftBanner } from '../../lib/audio';
import { TillShiftPanel } from '../tillShift/TillShiftPanel';
import { useConfirm } from '../../components/ConfirmDialog';
import { useLocale, pickName } from '../../lib/i18n';
import { formatNumber } from '@touch/i18n';
import { Button, Skeleton, inputStyle } from '../../components/ui';
import { AsyncStateWrapper, EmptyState, Kbd, SegmentedControl } from '../../components/kit';
import { WAITER_CALLS_QUERY, WaiterCallsPanel } from './WaiterCallsPanel';
import { FloorView, OtherTabsList, type OtherTab } from './FloorView';
import { useTaxContext } from './useTaxContext';
import { computeTabTotals } from './tabTotals';
import { offlineTabTotals } from './offlineTotals';
import { SpotDialog, type SpotTarget } from './SpotDialog';
import { DeliveriesPanel } from './DeliveriesPanel';
import { DELIVERIES_QUERY, canDeliver, deliveryState } from './deliveries';
import { useAuth } from '../../lib/auth';
import { otherOpenTabs, placeCafe, type CafeSpot } from './floorPlan';
import { CategoryStrip, MenuItemGrid, TileLegend } from './TillGrid';
import { Basket } from './Basket';
import { ItemSheet } from './ItemSheet';
import { LineNoteDialog } from './LineNoteDialog';
import { NewTabDialog } from './NewTabDialog';
import { TabDetailPanel } from './TabDetailPanel';
import { OfflineTabPanel } from './OfflineTabPanel';
import { KeymapHelp } from './KeymapHelp';
import { mergeQuickLine, quickVariant } from './quickAdd';
import { resolveTillKey, type TillAction } from './keymap';
import { BarcodeWedge } from './barcodeWedge';
import { MemberAttach, dispatchMemberScan } from '../loyalty/MemberAttach';
import { isLoyaltyScan } from '../loyalty/loyaltyLogic';
import { deriveTileState, tileInteractive } from './tileState';
import { useTillClock } from './useTillClock';
import { useCafeSettings } from '../../lib/settings';
import { normalizeBusinessDayStart } from '@touch/core';
import { OPEN_TABS_QUERY, TILL_MENU_QUERY, basketLineEstimate, fetchTabDetail, orderServiceFor, tabAnchorLabel, type BasketLine, type ItemRow, type OrderService } from './tillData';
import type { TillSearch } from './tillSearch';
import { ScannedSlipsPanel } from './slips/ScannedSlipsPanel';
import { SLIPS_KEY } from './slips/SlipReview';
import { muted } from './tillStyles';
import { isModalOpen } from '../../lib/overlay';

export function TillScreen() {
  const basketSlot = useFoldedBasketHeight();
  const { tr, locale } = useLocale();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as TillSearch;

  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sheetItem, setSheetItem] = useState<ItemRow | null>(null);
  /** Basket line key whose note dialog is open — the line itself is read from `basket`. */
  const [noteLineKey, setNoteLineKey] = useState<string | null>(null);
  const [basket, setBasket] = useState<BasketLine[]>([]);
  /* The basket is open by default, and opens again whenever a line lands, so
     the cashier sees each addition arrive without reaching for the chevron;
     they can still fold it to give the item grid the screen. */
  const [basketExpanded, setBasketExpanded] = useState(true);
  const [sendError, setSendError] = useState<unknown>(null);
  const [sending, setSending] = useState(false);
  /** F-32: an offline send says at once that it is being saved on the queue, not after mutate()'s 8 s wait. */
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  /* Pick up or bring it (0351), as the cashier set it for one tab. Keyed on
     the tab so moving to another tab starts that tab on its own default
     rather than carrying a choice made for someone else. */
  const [serviceChoice, setServiceChoice] = useState<{ tabId: string; service: OrderService } | null>(null);
  const [orderNote, setOrderNote] = useState('');
  const [railView, setRailView] = useState<'calls' | 'tabs' | 'deliveries'>('calls');
  const [newTab, setNewTab] = useState<{ reservationId?: string; table?: { id: string; tableNumber: string } } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [spotTarget, setSpotTarget] = useState<SpotTarget | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  // The clock and the venue's business date, both moving on by themselves: a
  // till left running past midnight used to keep the date it mounted on, so
  // the tiles' "unavailable today" read yesterday's pauses (useTillClock.ts).
  const { settings: cafeSettings } = useCafeSettings();
  const { today } = useTillClock(normalizeBusinessDayStart(cafeSettings.analytics_business_day_start_hour));

  // Tabs opened while disconnected — durable in the queue, shown on the plan.
  const offlineTabs = useSyncExternalStore(subscribeOfflineTabs, listOfflineTabs);

  // When a selected offline tab's open replays (acked) its entry retires and
  // the server tab takes its place in the rail — drop the dangling selection.
  useEffect(() => {
    if (!selectedTabId?.startsWith(LOCAL_TAB_PREFIX)) return;
    const key = selectedTabId.slice(LOCAL_TAB_PREFIX.length);
    if (!offlineTabs.some((t) => t.idemKey === key)) setSelectedTabId(null);
  }, [offlineTabs, selectedTabId]);

  // ---- data -----------------------------------------------------------------
  const dayQ = useQuery({ queryKey: QK.day, queryFn: fetchOpenDay });
  const menuQ = useQuery({ ...TILL_MENU_QUERY });
  const tabsQ = useQuery({ ...OPEN_TABS_QUERY });
  const tablesQ = useQuery({ queryKey: QK.activeCafeTables, queryFn: fetchActiveCafeTables });
  const callsQ = useQuery({ ...WAITER_CALLS_QUERY });
  // 0479: orders that go to an address, with their driver.
  const { staff } = useAuth();
  const delivers = canDeliver(staff);
  const deliveriesQ = useQuery({ ...DELIVERIES_QUERY, enabled: delivers });
  const deliveriesLive = (deliveriesQ.data ?? []).filter((d) => !['paid', 'cancelled'].includes(deliveryState(d))).length;

  useBroadcast({ topic: 'menu', isPrivate: false, events: ['menu_changed'], invalidateKeys: [['menu']] });
  // Scanned order slips (0238) ride the same topic; each new slip chimes once,
  // however many states (uploaded, reading, read) it passes through.
  const chimedSlips = useRef(new Set<string>());
  const { status: floorStatus } = useBroadcast({
    topic: 'floor',
    isPrivate: true,
    events: ['waiter_call', 'order_slip'],
    invalidateKeys: [['tabs'], ['waiterCalls'], [...SLIPS_KEY]],
    // chime() is a no-op until audio is armed (StartShiftBanner / Electron autoplay policy).
    onEvent: (e, p) => {
      const payload = p as { status?: string; slip_id?: string } | null;
      if (e === 'waiter_call') {
        if (payload?.status === 'raised') chime('call');
        return;
      }
      if (e === 'order_slip' && payload?.slip_id && !chimedSlips.current.has(payload.slip_id)
          && (payload.status === 'uploaded' || payload.status === 'read')) {
        chimedSlips.current.add(payload.slip_id);
        chime('call');
      }
    },
  });

  // The café's sections only: Touch Shop sells at its own desk (0244), so its
  // sections and products never reach this till.
  const categories = useMemo(
    () => (menuQ.data?.categories ?? []).filter((c) => c.is_active && c.kind !== 'shop'),
    [menuQ.data],
  );
  const cafeCategoryIds = useMemo(() => new Set(categories.map((c) => c.id)), [categories]);
  const activeCategory = categoryId ?? categories[0]?.id ?? null;

  const visibleItems = useMemo(() => {
    const items = (menuQ.data?.items ?? []).filter((i) => i.is_active && cafeCategoryIds.has(i.category_id));
    const q = filter.trim().toLowerCase();
    if (q) return items.filter((i) => i.name_en.toLowerCase().includes(q) || i.name_ar.includes(filter.trim()));
    return items.filter((i) => i.category_id === activeCategory);
  }, [menuQ.data, filter, activeCategory, cafeCategoryIds]);

  const prefetchTab = useCallback(
    (id: string) => {
      void queryClient.prefetchQuery({ queryKey: ['tab', id], queryFn: () => fetchTabDetail(id), staleTime: 10_000 });
    },
    [queryClient],
  );

  // ---- deep links: /till?tab=<id> · /till?reservation=<id> ------------------
  useEffect(() => {
    if (!search.tab && !search.reservation) return;
    if (search.tab) {
      setSelectedTabId(search.tab);
      setBasket([]);
      prefetchTab(search.tab);
    }
    if (search.reservation) setNewTab({ reservationId: search.reservation });
    // Consume the params so a reload or Back does not re-apply them.
    void navigate({ to: '/till', search: {}, replace: true });
  }, [search.tab, search.reservation, navigate, prefetchTab]);

  // ---- quick add / tab switching -------------------------------------------
  const hasActiveTab = selectedTabId !== null;

  function addOrOpen(item: ItemRow) {
    const state = deriveTileState({
      orderable: menuQ.data?.availability[item.id],
      soldOut: item.sold_out,
      unavailableOn: item.unavailable_on,
      hasActiveTab,
      today,
    });
    if (!tileInteractive(state)) return;
    const v = quickVariant(item);
    if (!v) {
      setSheetItem(item);
      return;
    }
    setBasketExpanded(true);
    setBasket((b) =>
      mergeQuickLine(b, {
        key: crypto.randomUUID(),
        variantId: v.id,
        itemName: pickName(locale, item),
        variantName: pickName(locale, v),
        qty: 1,
        notes: '',
        unitPriceIqd: v.price_iqd,
        modifiers: [],
      }),
    );
  }

  /** Leaving a tab discards its unsent basket — never silently. True: go ahead. */
  async function mayLeaveBasket(): Promise<boolean> {
    if (basket.length === 0) return true;
    return confirm({
      title: tr('op.till.discardBasketTitle'),
      body: tr('op.till.discardBasketBody', { count: basket.length }),
      kind: 'danger',
    });
  }

  async function selectTab(id: string | null) {
    if (id !== selectedTabId && !(await mayLeaveBasket())) return;
    setSelectedTabId(id);
    setBasket([]);
    setSendError(null);
  }

  /**
   * The new-tab window (F6, the button). It asks about unsent lines BEFORE the
   * window opens, since the tab it opens starts on an empty basket; the lines
   * stay until then, so closing the window without opening a tab loses nothing.
   */
  async function openNewTab() {
    if (await mayLeaveBasket()) setNewTab({});
  }

  // ---- the floor ------------------------------------------------------------
  const spots = useMemo(
    () => placeCafe(tablesQ.data ?? [], tabsQ.data ?? [], offlineTabs, callsQ.data ?? []),
    [tablesQ.data, tabsQ.data, offlineTabs, callsQ.data],
  );
  const taxCtx = useTaxContext();
  const others = useMemo<OtherTab[]>(() => {
    const ids = otherOpenTabs(tabsQ.data ?? [], offlineTabs, spots, []);
    return ids.flatMap((id): OtherTab[] => {
      if (id.startsWith(LOCAL_TAB_PREFIX)) {
        const ot = offlineTabs.find((t) => `${LOCAL_TAB_PREFIX}${t.idemKey}` === id);
        return ot ? [{ id, label: ot.label ?? '—', status: 'open', offline: true, openedAt: ot.openedAt, offlineState: offlineTabState(ot), total: taxCtx ? offlineTabTotals(ot, taxCtx).total : null }] : [];
      }
      const t = (tabsQ.data ?? []).find((x) => x.id === id);
      return t ? [{ id, label: tabAnchorLabel(t, tr('op.till.table'), tr('op.till.forReservation')), status: t.status, offline: false, openedAt: t.opened_at, offlineState: null, total: t.total_iqd ?? computeTabTotals(t, taxCtx).total }] : [];
    });
  }, [tabsQ.data, offlineTabs, spots, tr, taxCtx]);

  /** One tab on the table: straight to it. None, or several: the spot dialog asks. */
  function pressTable(spot: CafeSpot) {
    if (spot.tabs.length === 1) {
      const id = spot.tabs[0]!.id;
      if (!spot.tabs[0]!.offline) prefetchTab(id);
      void selectTab(id);
      return;
    }
    setSpotTarget({ kind: 'table', spot });
  }


  /** A tab was opened (plan or dialog): go to it, and let the plan catch up. */
  function openedTab(tabId: string) {
    setSelectedTabId(tabId);
    setBasket([]);
    setSendError(null);
    void queryClient.invalidateQueries({ queryKey: ['tabs'] });
    void queryClient.invalidateQueries({ queryKey: ['tillCourts'] });
    void queryClient.invalidateQueries({ queryKey: ['openTabReservations'] });
  }

  /**
   * Quantity stops at ONE. Taking the last one off used to delete the line
   * outright, so a mis-aimed − removed a drink the cashier only meant to count
   * down — and silently, with the row gone before they could see it. Removing
   * is the × button's job, which is the one that asks.
   */
  function bumpBasketQty(key: string, delta: number) {
    setBasket((b) => b.map((l) => (l.key === key ? { ...l, qty: Math.max(1, l.qty + delta) } : l)));
  }

  function setLineNotes(key: string, notes: string) {
    setBasket((b) => b.map((l) => (l.key === key ? { ...l, notes } : l)));
  }

  // ---- pick up or bring it (0351) ---------------------------------------------
  // Where "Bring to …" points and what the choice starts on: the server's own
  // default for this tab, so a cashier who never touches it sends what an
  // older till sent.
  const serviceTarget = (() => {
    if (!selectedTabId) return null;
    if (selectedTabId.startsWith(LOCAL_TAB_PREFIX)) {
      const ot = offlineTabs.find((t) => `${LOCAL_TAB_PREFIX}${t.idemKey}` === selectedTabId);
      return ot ? orderServiceFor({ kind: 'offline', tableNumber: ot.tableNumber, label: ot.label }, tr('op.till.table'), (c) => pickName(locale, c)) : null;
    }
    const t = (tabsQ.data ?? []).find((x) => x.id === selectedTabId);
    return t ? orderServiceFor({ kind: 'online', table: t.table, reservation: t.reservation }, tr('op.till.table'), (c) => pickName(locale, c)) : null;
  })();
  const service: OrderService =
    serviceChoice && serviceChoice.tabId === selectedTabId ? serviceChoice.service
      : // A delivery is packed to go, never brought to a table.
        deliveriesQ.data?.some((d) => d.tab_id === selectedTabId) ? 'takeaway' : (serviceTarget?.service ?? 'deliver');

  // ---- send basket ----------------------------------------------------------
  async function sendBasket() {
    if (!selectedTabId || basket.length === 0 || sending) return;
    setSending(true);
    setSendError(null);
    // Offline, mutate() only answers once its wait runs out (the write is on
    // the queue long before that): say so at once rather than spin for 8 s.
    const offline = isElectron() && isStationOffline();
    setSendNotice(offline ? tr('ws.cashier.offlinePay.sendQueuing') : null);
    try {
      const part = basket;
      const note = orderNote.trim();
      const items = part.map((l) => ({
        variantId: l.variantId,
        qty: l.qty,
        ...(l.notes ? { notes: l.notes } : {}),
        modifiers: l.modifiers.map((m) => ({ modifierId: m.modifierId, qty: m.qty })),
      }));
      // Single write path: queued durably in Electron, direct RPC in browser mode.
      if (selectedTabId.startsWith(LOCAL_TAB_PREFIX)) {
        const idemKey = selectedTabId.slice(LOCAL_TAB_PREFIX.length);
        await mutate('order.add_items', { tabIdemKey: idemKey, items, service, ...(note ? { note } : {}) });
        // The category rides along so the offline bill taxes it the way the server will (F-06).
        const categoryOf = new Map((menuQ.data?.items ?? []).flatMap((i) => i.menu_item_variants.map((v) => [v.id, i.category_id] as const)));
        appendOfflineLines(
          idemKey,
          part.map((l) => ({ name: `${l.itemName} (${l.variantName})`, qty: l.qty, priceIqd: basketLineEstimate(l) / l.qty, categoryId: categoryOf.get(l.variantId) ?? null })),
        );
      } else {
        await mutate('order.add_items', { tabId: selectedTabId, items, service, ...(note ? { note } : {}) });
      }
      setSendNotice(null);
      setOrderNote('');
      const sent = new Set(part.map((l) => l.key));
      setBasket((b) => b.filter((l) => !sent.has(l.key)));
      void queryClient.invalidateQueries({ queryKey: ['tab', selectedTabId] });
      void queryClient.invalidateQueries({ queryKey: ['tabs'] });
    } catch (e) {
      setSendNotice(null);
      setSendError(e);
    } finally {
      setSending(false);
    }
  }

  // The queued notice belongs to the tab it was sent to.
  useEffect(() => setSendNotice(null), [selectedTabId]);

  // ---- keyboard (spec R11) ----------------------------------------------------
  const latest = useRef({ visibleItems, categories, sendBasket, addOrOpen, openNewTab, selectedTabId });
  latest.current = { visibleItems, categories, sendBasket, addOrOpen, openNewTab, selectedTabId };

  useEffect(() => {
    let flushTimer: number | undefined;
    // A member card scanned at the till (loyalty build contracts §5), or a reward voucher (0415,
    // TPV-…) or a deal's code (0445, TPD-…), the same route (the member block gives the reward or
    // puts the deal on, isLoyaltyScan): the USB scanner types
    // TP-<code>-<otp> and Enter (barcodeWedge.ts). In 'idle' a leading digit is held while it
    // may start a burst and replayed when it does not; a burst that starts with T goes through
    // the filter as typing does, and its Enter opens the member field on the selected tab
    // (TabDetailPanel's MemberAttach, MEMBER_SCAN_EVENT) instead of the quick add.
    const wedge = new BarcodeWedge();

    /** Hand back a held key that turned out not to be a scan: one digit is its category, more is filter text. */
    function replayHeld(held: string | null) {
      if (held === null) return;
      if (held.length === 1) {
        const action = resolveTillKey({ key: held, inField: false, inFilter: false, overlayOpen: isModalOpen(), modifier: false });
        if (action !== null) run(action, null);
        return;
      }
      setFilter((f) => f + held);
      filterRef.current?.focus();
    }

    /** One action, from a key press (`e`) or replayed from a held key (`e` null). */
    function run(action: TillAction, e: KeyboardEvent | null) {
      const { visibleItems: visible, categories: cats, sendBasket: send, addOrOpen: add, openNewTab: openTab } = latest.current;
      if (typeof action === 'object') {
        const cat = cats[action.index];
        if (cat) {
          e?.preventDefault();
          setCategoryId(cat.id);
          setFilter('');
        }
        return;
      }
      switch (action) {
        case 'send':
          e?.preventDefault();
          void send();
          return;
        case 'cash':
        case 'card':
          // Opens the settle pane only — money is never CONFIRMED by keyboard.
          e?.preventDefault();
          window.dispatchEvent(new CustomEvent('till-settle-hotkey', { detail: action }));
          return;
        case 'newTab':
          e?.preventDefault();
          void openTab();
          return;
        case 'focusFilter':
          e?.preventDefault();
          filterRef.current?.focus();
          filterRef.current?.select();
          return;
        case 'help':
          e?.preventDefault();
          setHelpOpen(true);
          return;
        case 'quickAddFromFilter':
          // Type "wat", Enter, done — when exactly one visible item needs no choices.
          if (visible.length === 1 && quickVariant(visible[0]!)) {
            e?.preventDefault();
            add(visible[0]!);
            setFilter('');
          }
          return;
        case 'typeToFilter':
          filterRef.current?.focus();
          return;
      }
    }

    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inField = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'));
      const inFilter = target === filterRef.current;
      const overlayOpen = isModalOpen();
      const modifier = e.ctrlKey || e.metaKey || e.altKey;

      if (overlayOpen || modifier || (inField && !inFilter)) {
        wedge.reset();
      } else {
        // A held key whose burst went quiet before this one is replayed first, in order.
        const quiet = wedge.flush(e.timeStamp);
        if (quiet !== null) {
          window.clearTimeout(flushTimer);
          replayHeld(quiet);
        }
        const w = wedge.feed(e.key, e.timeStamp, inFilter ? 'filter' : 'idle');
        if (w.kind === 'swallow') {
          e.preventDefault();
          window.clearTimeout(flushTimer);
          flushTimer = window.setTimeout(() => replayHeld(wedge.flush(performance.now())), wedge.maxGapMs + 5);
          return;
        }
        window.clearTimeout(flushTimer);
        if (w.kind === 'scan' && isLoyaltyScan(w.code)) {
          // The burst typed itself into the filter on its way: clear it, never quick-add it.
          e.preventDefault();
          setFilter('');
          filterRef.current?.blur();
          const tab = latest.current.selectedTabId;
          if (tab && !tab.startsWith(LOCAL_TAB_PREFIX)) dispatchMemberScan(w.code.trim().toUpperCase());
          return;
        }
      }

      const action = resolveTillKey({ key: e.key, inField, inFilter, overlayOpen, modifier });
      if (action === null) return;
      run(action, e);
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(flushTimer);
    };
  }, []);

  // ---- render ---------------------------------------------------------------
  if (dayQ.isSuccess && !dayQ.data) {
    return (
      <div style={{ maxInlineSize: 'var(--tp-measure-form)' }}>
        <h1 style={{ fontSize: 'var(--tp-fs-xl)', fontWeight: 700, marginBlockEnd: 'var(--tp-sp-3)' }}>{tr('till.title')}</h1>
        <EmptyState icon="sun" title={tr('op.till.noOpenDay')} />
      </div>
    );
  }

  const menuStatus = menuQ.isError && !menuQ.data ? 'error' : menuQ.data ? 'ready' : 'loading';
  const filtering = filter.trim().length > 0;
  const selectedIsOffline = selectedTabId?.startsWith(LOCAL_TAB_PREFIX) ?? false;
  // Derived, not held: removing the line (or clearing the basket, or switching
  // tabs) under an open note dialog closes it rather than leaving a dialog
  // editing a line that no longer exists.
  const noteLine = basket.find((l) => l.key === noteLineKey) ?? null;
  // The legend names the two unavailable looks. It printed under every
  // category, including the ones with nothing unavailable in them, where it
  // explained a look the cashier could not see.
  const showLegend = visibleItems.some((i) => {
    const state = deriveTileState({ orderable: menuQ.data?.availability[i.id], soldOut: i.sold_out, unavailableOn: i.unavailable_on, hasActiveTab: true, today });
    return state === 'unavailable' || state === 'blockedByStock';
  });
  // Which tab the basket will land on, named where the basket is — the tab
  // panel saying so from the far side of the screen is not enough.
  const selectedLabel = (() => {
    if (!selectedTabId) return null;
    if (selectedIsOffline) {
      const ot = offlineTabs.find((t) => `${LOCAL_TAB_PREFIX}${t.idemKey}` === selectedTabId);
      return ot ? (ot.tableNumber ? `${tr('op.till.table')} ${ot.tableNumber}` : (ot.label ?? null)) : null;
    }
    const t = (tabsQ.data ?? []).find((x) => x.id === selectedTabId);
    return t ? tabAnchorLabel(t, tr('op.till.table'), tr('op.till.forReservation')) : null;
  })();

  const overlays = (
    <>
      {sheetItem && menuQ.data && (
        <ItemSheet
          item={sheetItem}
          groups={menuQ.data.groups}
          modifiers={menuQ.data.modifiers}
          onClose={() => setSheetItem(null)}
          onAdd={(line) => {
            setBasket((b) => [...b, line]);
            setBasketExpanded(true);
            setSheetItem(null);
          }}
        />
      )}
      {noteLine && (
        <LineNoteDialog
          line={noteLine}
          onClose={() => setNoteLineKey(null)}
          onSave={(notes) => {
            setLineNotes(noteLine.key, notes);
            setNoteLineKey(null);
          }}
        />
      )}
      {spotTarget && (
        <SpotDialog
          target={spotTarget}
          onClose={() => setSpotTarget(null)}
          onPickTab={(tabId) => {
            setSpotTarget(null);
            void selectTab(tabId);
          }}
          onOpened={(tabId) => {
            setSpotTarget(null);
            openedTab(tabId);
          }}
          onNewOrder={(table) => {
            setSpotTarget(null);
            setNewTab({ table });
          }}
        />
      )}
      {newTab && (
        <NewTabDialog
          initialReservationId={newTab.reservationId}
          table={newTab.table}
          onClose={() => setNewTab(null)}
          onOpened={(tabId) => {
            setNewTab(null);
            openedTab(tabId);
          }}
        />
      )}
      {helpOpen && <KeymapHelp onClose={() => setHelpOpen(false)} />}
    </>
  );

  // ---- floor view -------------------------------------------------------------
  if (!selectedTabId) {
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) minmax(15rem, 21rem)',
          // Row 1: floor heading and legend | New tab. Row 2: the plan | calls.
          gridTemplateRows: 'auto minmax(0, 1fr)',
          columnGap: 'var(--tp-sp-4)',
          rowGap: 'var(--tp-sp-3)',
          blockSize: '100%',
          minBlockSize: 0,
          alignItems: 'stretch',
        }}
      >
        <FloorView
          spots={spots}
          tablesStatus={tablesQ.isError && !tablesQ.data ? 'error' : tablesQ.data ? 'ready' : 'loading'}
          onRetryTables={() => void tablesQ.refetch()}
          onTable={pressTable}
        />
        {/* The screen's own action, top of the end column like every page's
            header button, with the calls to answer right under it. */}
        <span style={{ gridColumn: 2, gridRow: 1, alignSelf: 'start', justifySelf: 'end', display: 'inline-flex', alignItems: 'center' }}>
          <Button kind="primary" size="lg" icon="plus" onClick={() => void openNewTab()} aria-keyshortcuts="F6">
            {tr('ws.cashier.till.rail.newTab')}
            <Kbd>F6</Kbd>
          </Button>
        </span>
        {/* The service rail (owner's pick, 2026-10-13): where the work waiting
            on the floor lives, drawn in blue mode's palette on either
            appearance, on its deepest blue, so it reads apart from the plan
            and from a blue page alike. Everything inside takes the palette
            from the two attributes; a dialog opened from here resets to the
            app's own (Modal). */}
        <aside
          className="tp-till-rail"
          data-theme="operator"
          data-mode="blue"
          style={{
            gridColumn: 2,
            gridRow: 2,
            minBlockSize: 0,
            minInlineSize: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--tp-sp-3)',
            background: 'var(--tp-rail)',
            color: 'var(--tp-fg)',
            borderRadius: 'var(--tp-radius-panel)',
            padding: 'var(--tp-sp-3)',
          }}
        >
          <SegmentedControl<'calls' | 'tabs' | 'deliveries'>
            block
            value={railView}
            onChange={setRailView}
            aria-label={tr('ws.cashier.floor.railSwitch')}
            options={[
              { value: 'calls', label: tr('ws.cashier.floor.railCalls'), icon: 'bell' },
              {
                value: 'tabs',
                icon: 'receipt',
                label: (
                  <>
                    {tr('ws.cashier.floor.railTabs')}{' '}
                    <span style={{ fontVariantNumeric: 'tabular-nums', opacity: 0.8 }}>{formatNumber(others.length, locale)}</span>
                  </>
                ),
              },
              ...(delivers
                ? [
                    {
                      value: 'deliveries' as const,
                      icon: 'pin' as const,
                      testId: 'till.rail.deliveries',
                      label: (
                        <>
                          {tr('ws.cashier.customerDelivery.rail')}{' '}
                          <span style={{ fontVariantNumeric: 'tabular-nums', opacity: 0.8 }}>{formatNumber(deliveriesLive, locale)}</span>
                        </>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {railView === 'deliveries' ? (
            <DeliveriesPanel onPick={(id) => void selectTab(id)} />
          ) : railView === 'calls' ? (
            <>
              <WaiterCallsPanel status={floorStatus} />
              <ScannedSlipsPanel />
              {/* Wave 5 (§5.1): the till shift's start panel while none is open, else the sound strip. */}
              <TillShiftPanel fallback={<StartShiftBanner />} />
            </>
          ) : others.length > 0 ? (
            <OtherTabsList tabs={others} onPick={(id) => void selectTab(id)} />
          ) : (
            <p style={{ opacity: 0.8, margin: 0 }}>{tr('ws.cashier.floor.railNoTabs')}</p>
          )}
        </aside>
        {overlays}
      </div>
    );
  }

  // ---- order view -------------------------------------------------------------
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--tp-sp-3)', blockSize: '100%', minBlockSize: 0 }}>
      <TillShiftPanel fallback={<StartShiftBanner />} />
      <WaiterCallsPanel status={floorStatus} layout="strip" />
      <ScannedSlipsPanel layout="strip" />
      <div
        style={{
          display: 'grid',
          // Proportional, so the tab column gives way with the menu rather than
          // before it. At 1100px a fixed 20–23rem side left the menu and basket
          // ~280px and Send ran over the pay column.
          gridTemplateColumns: 'minmax(17rem, 1.6fr) minmax(16rem, 1fr)',
          gap: 'var(--tp-sp-4)',
          flex: 1,
          minBlockSize: 0,
          /* ONE row, as tall as the strip and no taller. Without this the row
             was implicit and `auto`, so it took the height of whichever pane
             was taller — and the basket opening made the menu pane that pane,
             which pushed the row, both panes and the buttons on their bottom
             edges down the screen. A definite row is what lets the item grid
             absorb the basket's two heights instead. */
          gridTemplateRows: 'minmax(0, 1fr)',
          alignItems: 'stretch',
        }}
      >
        {/* ---- menu: back, filter, categories, grid, basket ---- */}
        {/* `blockSize: 100%` is what pins the basket to the bottom of the pane.
            Without it the column sized to its CONTENT, so the item grid's
            `flex: 1` had no fixed height to divide and the basket's two
            reserved heights simply made the whole pane taller or shorter —
            which is what moved Send up and down on every press of the
            chevron. With a definite height the grid absorbs the difference and
            the bottom edge, and everything sitting on it, never moves. */}
        <section aria-label={tr('ws.cashier.till.regionMenu')} style={{ blockSize: '100%', minBlockSize: 0, minInlineSize: 0, display: 'flex', flexDirection: 'column', gap: 'var(--tp-sp-2-5)', position: 'relative' }}>
          <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'center' }}>
            <Button icon="chevronStart" onClick={() => void selectTab(null)} aria-label={tr('ws.cashier.floor.backLabel')} style={{ minBlockSize: 'var(--tp-touch)', flexShrink: 0 }}>
              {tr('ws.cashier.floor.back')}
            </Button>
            <input
              ref={filterRef}
              style={{ ...inputStyle, flex: 1, minBlockSize: 'var(--tp-touch)' }}
              aria-label={tr('ws.cashier.till.filterLabel')}
              placeholder={tr('ws.cashier.till.filterPlaceholder')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && filter) {
                  e.stopPropagation();
                  setFilter('');
                }
              }}
            />
            <Button icon="keyboard" onClick={() => setHelpOpen(true)} aria-label={tr('ws.cashier.till.help.open')} title={tr('ws.cashier.till.help.open')} style={{ minBlockSize: 'var(--tp-touch)' }}>
              <Kbd>?</Kbd>
            </Button>
          </div>

          <AsyncStateWrapper
            status={menuStatus}
            onRetry={() => void menuQ.refetch()}
            error={menuQ.error}
            skeleton={
              <div style={{ display: 'grid', gap: 'var(--tp-sp-2-5)' }} aria-busy="true">
                <p style={muted}>{tr('ws.cashier.till.loadingMenu')}</p>
                {/* The skeleton stands on the same two physical tokens the real
                    strip and tiles do, so the menu does not resize on arrival. */}
                <Skeleton lines={1} blockSize="var(--tp-touch)" />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(10rem, 1fr))', gap: 'var(--tp-sp-1-5)' }}>
                  {Array.from({ length: 8 }, (_, i) => (
                    <Skeleton key={i} lines={1} blockSize="var(--tp-tile-min-block)" />
                  ))}
                </div>
              </div>
            }
          >
            <CategoryStrip
              categories={categories}
              activeId={activeCategory}
              filtering={filtering}
              onSelect={(id) => {
                setCategoryId(id);
                setFilter('');
              }}
            />
            {/* `overflow-y: auto` makes the box clip on BOTH axes, and the
                focus ring is drawn 2px OUTSIDE the tile it belongs to, so a
                tile in the first or last column had the outer half of its ring
                sliced off by the scroll edge. The padding is the room the ring
                needs; the negative margin keeps the grid itself as wide as it
                was, so the tile count per row does not change. */}
            <div
              style={{
                flex: 1,
                minBlockSize: 0,
                overflowY: 'auto',
                padding: 'var(--tp-focus-room)',
                margin: 'calc(-1 * var(--tp-focus-room))',
              }}
            >
              <MenuItemGrid
                items={visibleItems}
                availability={menuQ.data?.availability ?? {}}
                hasActiveTab={hasActiveTab}
                today={today}
                onPick={addOrOpen}
                onOpenSheet={setSheetItem}
                emptyText={filtering ? tr('ws.cashier.till.noMatches', { query: filter.trim() }) : tr('ws.cashier.till.noItems')}
              />
              {showLegend && <TileLegend />}
            </div>
          </AsyncStateWrapper>

          {/* Two boxes. The SLOT is the column's last flow item and exactly as
              tall as the folded basket, measured (useFoldedBasketHeight), so
              the item grid (`flex: 1` above) stops where the folded basket
              starts and no tile is drawn under it, whatever rows the basket
              gains (0351's service row and 0456's order note each outgrew the
              hand-added BASKET_BLOCK_SIZE this replaced). The BOX is pinned to
              the slot's bottom edge and grows UPWARD when the lines open, over
              the grid (the list is capped at min(BASKET_LIST_OPEN, 50vh)), so
              Send never moves and the open list keeps its room on a short
              window, where an in-flow list was squeezed to nothing. The grid
              never resizes while lines land (rulebook 11.5). */}
          <div style={{ flex: '0 0 auto', position: 'relative', blockSize: basketSlot.height, marginBlockStart: 'auto' }}>
          <div
            ref={basketSlot.boxRef}
            style={{
              position: 'absolute',
              insetInline: 0,
              insetBlockEnd: 0,
              display: 'flex',
              flexDirection: 'column',
              background: 'var(--tp-bg)',
              borderBlockStart: '1px solid var(--tp-border)',
              /* Padded at BOTH ends like the pay footer opposite it: with a
                 start pad only, Send sat flush to the window edge while Cash
                 and Card floated 0.625rem above it, and the three buttons that
                 are meant to read as one family sat on two different lines. */
              paddingBlock: 'var(--tp-sp-2-5)',
            }}
          >
            <Basket
              expanded={basketExpanded}
              onToggleExpanded={() => setBasketExpanded((v) => !v)}
              lines={basket}
              forLabel={selectedLabel}
              service={selectedTabId ? service : null}
              serviceSpot={serviceTarget?.spot ?? null}
              onService={(s) => selectedTabId && setServiceChoice({ tabId: selectedTabId, service: s })}
              orderNote={orderNote}
              onOrderNote={setOrderNote}
              sending={sending}
              error={sendError}
              notice={sendNotice}
              canSend={basket.length > 0}
              onBump={bumpBasketQty}
              onNote={setNoteLineKey}
              onRemove={(key) => setBasket((b) => b.filter((x) => x.key !== key))}
              onClear={() => setBasket([])}
              onSend={() => void sendBasket()}
            />
          </div>
          </div>
        </section>

        {/*
          ---- the tab ----
          The column does NOT scroll: TabDetailPanel scrolls inside itself so its
          identity header and its pay footer stay pinned (rulebook 5.2 and 11.5).
          A scroll here would let the Cash button drift with the line count.
        */}
        <aside
          style={{
            minBlockSize: 0,
            minInlineSize: 0,
            display: 'flex',
            flexDirection: 'column',
            borderInlineStart: '1px solid var(--tp-border)',
            paddingInline: 'var(--tp-sp-3)',
          }}
        >
          {!selectedIsOffline && (
            <TabDetailPanel
              tabId={selectedTabId}
              unsentCount={basket.length}
              onClosedTab={() => {
                setSelectedTabId(null);
                void queryClient.invalidateQueries({ queryKey: ['tabs'] });
                void queryClient.invalidateQueries({ queryKey: ['tillCourts'] });
              }}
              // The tab was charged to a booking and its bill moved there: same
              // guest, so lines not sent yet move with it rather than vanish.
              onSwitchTab={(id) => {
                setSelectedTabId(id);
                setSendError(null);
              }}
            />
          )}
          {selectedIsOffline && (
            <div style={{ minBlockSize: 0, overflowY: 'auto' }}>
              <OfflineTabPanel idemKey={selectedTabId.slice(LOCAL_TAB_PREFIX.length)} unsentCount={basket.length} onSettled={() => setSelectedTabId(null)} />
              {/* Off with its hint until the open replays: loyalty calls are online only. */}
              <MemberAttach tabId={selectedTabId} remainingIqd={null} />
            </div>
          )}
        </aside>
      </div>
      {overlays}
    </div>
  );
}
