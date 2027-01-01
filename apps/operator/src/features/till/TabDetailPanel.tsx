/**
 * TabDetailScreen (spec 06.13) — one tab, its lines and everything done to it
 * before payment. Hosts the payment pane (06.14), split (06.15), merge (06.16),
 * charge-to-booking (06.17) and refund (06.18) dialogs.
 *
 * Money: `computeTabTotals` is the tested display mirror of
 * app.compute_tab_totals; the server re-stamps every figure at settlement and
 * the change shown after a cash payment is the server's echo.
 *
 * The court fee is the one figure the mirror cannot work out (0106: it is what
 * is still OWED on the booking, which depends on the booking's other tabs). A
 * booking tab reads it from app.booking_bill while open and from the stamped
 * `court_iqd` once settled. Until the bill has loaded, Cash, Card, Split and
 * the bill are held with a reason rather than offering a total short by the
 * court. A booking tab's settle carries the server's own total as
 * `expectedTotalIqd`, so a price that moved since the bill was read is refused
 * (TOTAL_CHANGED) and re-read instead of silently charging a different sum.
 *
 * States: loading · ready · busy · error · voidRefused (VOID_REQUIRES_REFUND —
 * the void control stays visible with the refusal beside it) · partiallyPaid ·
 * settled.
 *
 * Layout: three fixed zones — identity header, scrolling body, pay footer. The
 * cashier must be able to read WHICH tab this is and reach Pay without
 * scrolling, on a tab with two lines and on one with forty; and the pay target
 * must not move between those two tabs, or between any of the states above.
 *
 * What the body leaves out, on purpose:
 *  - An "Open" badge on an open tab (the only kind the till selects). The
 *    header says when the tab was opened and where its orders came from.
 *  - A standing paragraph about voiding sent lines. The void dialog states the
 *    consequence at the moment it applies.
 *  - Two always-visible icon buttons on every line. A line opens its own
 *    "Change price / Void" row when pressed: rare actions, one press away.
 *  - The promotion box. It took a third of the panel on every tab and is used
 *    on a few; it opens from "Promotion" among the actions.
 *  - "Due" twice. The amount still to pay after a part payment is said once,
 *    in the pay footer beside the buttons that take it.
 *
 * The customer's own discount (0342, features/discounts) has its own row and
 * its own button beside the manager's Discount, with no PIN. While the tab is
 * open the customer's standing discount is brought onto it automatically and
 * re-worked as lines are added (useAutoCustomerDiscount); a court discount
 * shows as a note under the court fee, which the server already reduced.
 *
 * What the member's card gives (0410, features/loyalty): the free add-ons of
 * their card land on the bill by themselves (useMemberBenefits, beside the
 * customer discount's refresh) and have their own totals row, out of the
 * manager figure. The card, its privileges and the deal the member picked in
 * the app show in the member block; the deal's Apply is this panel's own
 * applyPromotion with no code (the server takes the picked deal first).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatIQD, formatTime } from '@touch/i18n';
import { appRpc, AppRpcError } from '../../lib/appRpc';
import { deviceId } from '../../lib/idem';
import { mutate } from '../../lib/mutate';
import { resultErrorCode } from '../../lib/queueResults';
import { usePendingResults } from '../../lib/pendingResults';
import { QK } from '../../lib/queries';
import { touch } from '../../ipc/bridge';
import { useLocale, pickName } from '../../lib/i18n';
import { useAuth, usePermissions } from '../../lib/auth';
import { Button, ErrorText, Field, PinReasonModal, Skeleton, inputStyle } from '../../components/ui';
import { Kbd, MessagePresenter, Money, ReasonCodePrompt, SegmentedControl, StatusBadge, TabStatusIndicator } from '../../components/kit';
import { Icon } from '../../components/icons';
import { holdQueuedSettle, holdQueuedWrite, useQueuedSettleHeld, useQueuedWrites } from '../desk/payment/queuedSettles';
import { computeTabTotals, discountBreakdown, liveLines } from './tabTotals';
import { useTaxContext } from './useTaxContext';
import { BillView, billReceiptHtml } from './BillView';
import { PrintStatus, usePrint, useReceiptCopies } from '../../components/PrintStatus';
import { printsByItself } from '../../lib/print';
import { MergeTabsDialog, OverridePriceDialog, RefundDialog } from './ManagerActions';
import { SplitBillDialog } from './SplitBillDialog';
import { ChargeToBookingDialog } from './ChargeToBookingDialog';
import { PaymentPane, type PaymentMethod, type SettleResult } from './PaymentPane';
import { UnsentLinesGuard } from './UnsentLinesGuard';
import { chargeToBookingShown, payPressTarget } from './payGuards';
import { canReadBookings, orderDelivery, tabDetailQuery, tabAnchorLabel, tabHasWebOrder, type OrderDelivery, type TabLineRow } from './tillData';
import { DeliveryDialog } from './DeliveryDialog';
import { DELIVERIES_QUERY, DK, canDeliver } from './deliveries';
import { DeliveryInfo } from './DeliveriesPanel';
import { actionButton, actionGrid, kvRow, muted, numeric, sectionTitle } from './tillStyles';
import { DRAWER_REASONS } from './drawerReasons';
import { useTillShiftOptional } from '../tillShift/shiftContext';
import { MemberAttach } from '../loyalty/MemberAttach';
import { useCourtReward, useMemberBenefits } from '../loyalty/useLoyalty';
import { lineReasons, type PerkLineReason } from '../loyalty/loyaltyLogic';
import { lineReasonLabel } from '../loyalty/MemberBenefits';
import { loyaltyDiscountIqd } from '../loyalty/loyaltyLogic';
import { LOCAL_TAB_PREFIX } from '../../lib/offlineTabs';
import { BillDiscountDialog } from '../discounts/BillDiscountDialog';
import { canDiscount, rpcMissing, useAutoCustomerDiscount, useBillDiscount } from '../discounts/useCustomerDiscount';
import { useDiscountWords } from '../discounts/useDiscountWords';

/** The part of app.booking_bill (0106) the till reads. Every figure is the server's. */
interface TillBookingBill {
  reservation: { court_name_en: string | null; court_name_ar: string | null } | null;
  live_tab: { id: string; court_iqd: number; total_iqd: number } | null;
  court_paid_iqd: number;
  court_remaining_iqd: number;
}

type Overlay =
  | { kind: 'none' }
  | { kind: 'pay'; method: PaymentMethod }
  /** F-32: Cash, Card or Split pressed with basket lines not sent to this tab — asked first. */
  | { kind: 'unsent'; then: { kind: 'pay'; method: PaymentMethod } | { kind: 'split' } }
  | { kind: 'split' }
  | { kind: 'discount' }
  | { kind: 'customerDiscount' }
  | { kind: 'void'; lineId: string }
  | { kind: 'override'; lineId: string }
  | { kind: 'bill' }
  | { kind: 'refund' }
  | { kind: 'merge' }
  | { kind: 'charge' }
  | { kind: 'drawer' };

export function TabDetailPanel({
  tabId,
  unsentCount = 0,
  onClosedTab,
  onSwitchTab,
}: {
  tabId: string;
  /** Lines in the till's basket not yet sent to this tab — they are not on its bill (F-32). */
  unsentCount?: number;
  onClosedTab: () => void;
  /** The tab was merged into / replaced by another one — select that instead. */
  onSwitchTab: (id: string) => void;
}) {
  const { tr, locale, dir } = useLocale();
  const receipts = usePrint('till_bill', () => null, 'document', useReceiptCopies());
  /** The tab whose receipts the status below is about. */
  const [receiptTab, setReceiptTab] = useState<string | null>(null);
  const can = usePermissions();
  const { staff } = useAuth();
  const tillShift = useTillShiftOptional();
  const bookingsVisible = canReadBookings(staff);
  const [promoOpen, setPromoOpen] = useState(false);
  const [openLineId, setOpenLineId] = useState<string | null>(null);
  /** 0352: the sent order whose "Bring to…" dialog is open. */
  const [deliveryOrderId, setDeliveryOrderId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' });
  const [discountKind, setDiscountKind] = useState<'discount_percent' | 'discount_amount'>('discount_percent');
  const [discountValue, setDiscountValue] = useState(10);
  const [promoCode, setPromoCode] = useState('');
  const [promoNotice, setPromoNotice] = useState<{ tone: 'success' | 'refused'; text: string } | null>(null);
  /** Where the last promotion press came from: its answer shows there (the promotion box, or the member's deal). */
  const [promoFrom, setPromoFrom] = useState<'box' | 'deal'>('box');
  /** The server took the tab's promotion off after items were cancelled; the cashier is told. */
  const [promoDropped, setPromoDropped] = useState(false);
  /** The tab last seen with a promotion on it, or null. */
  const promoSeenOn = useRef<string | null>(null);
  const [drawerNoted, setDrawerNoted] = useState(false);
  const [voidRefused, setVoidRefused] = useState(false);
  /**
   * Voids that went onto the durable queue (item 9, 0120): line id -> the
   * envelope's localId, until the server answers. A pending line shows its
   * badge and hides its actions (held outside this screen: queuedWrites
   * below); the ack refetches the tab (the line comes back voided), a refusal
   * lands where the synchronous one would have — VOID_REQUIRES_REFUND beside
   * the lines, anything else as the action error. (The root also toasts it.)
   */
  const pendingVoids = usePendingResults<string>((_lineId, r) => {
    const code = resultErrorCode(r) ?? 'UNKNOWN';
    if (code === 'VOID_REQUIRES_REFUND') setVoidRefused(true);
    else setActionError(new AppRpcError(code, code));
  });
  /**
   * Refunds on the queue, unanswered: payment id -> localId. The "saved on
   * this station" notice shows while any is held (queuedWrites below) and goes
   * with the ack (the payments list refetches then) or the refusal (shown as
   * the action error).
   */
  const pendingRefunds = usePendingResults<string>((_paymentId, r) => {
    const code = resultErrorCode(r) ?? 'UNKNOWN';
    const detail = (r.serverResult as { details?: unknown } | null)?.details;
    setActionError(new AppRpcError(code, code, undefined, typeof detail === 'string' ? detail : undefined));
  });
  /**
   * Payments on the queue, unanswered: localId -> localId, so a refusal shows
   * as this screen's error. While any is held (settlePending below) the due on
   * screen is stale (the server has not taken it yet), so the pay buttons wait
   * and a notice says why. A queued settle used to close the pane with no word,
   * and the cashier took the same payment again.
   */
  const pendingSettles = usePendingResults<string>((_localId, r) => {
    const code = resultErrorCode(r) ?? 'UNKNOWN';
    setActionError(new AppRpcError(code, code));
  });
  // The hold itself is kept outside this screen (queuedSettles): opening another
  // tab and coming back used to drop it, and the pay buttons with the old due
  // were back while the payment still waited on the queue.
  const settlePending = useQueuedSettleHeld(tabId);
  // Queued voids and refunds, by line and payment id, for the same reason.
  const queuedWrites = useQueuedWrites();
  const { clear: clearPendingVoids } = pendingVoids;
  const { clear: clearPendingRefunds } = pendingRefunds;
  const { clear: clearPendingSettles } = pendingSettles;
  const [actionError, setActionError] = useState<unknown>(null);
  const [pinError, setPinError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [lastChange, setLastChange] = useState<number | null>(null);

  const tabQ = useQuery(tabDetailQuery(tabId));

  // 0479: a counter bill that goes to an address, and who takes it there.
  const deliveriesQ = useQuery({ ...DELIVERIES_QUERY, enabled: canDeliver(staff) && !tabId.startsWith(LOCAL_TAB_PREFIX) });
  const customerDelivery = deliveriesQ.data?.find((d) => d.tab_id === tabId);

  const taxCtx = useTaxContext();

  const tab = tabQ.data;
  const settled = tab?.status === 'settled';
  const reservationId = tab?.reservation_id ?? null;

  // The court fee still owed, from the server (see the header). Keyed like the
  // desk's booking bill so the two screens share one read and one invalidation.
  const billQ = useQuery({
    queryKey: ['bookingBill', reservationId],
    enabled: Boolean(reservationId) && tab !== undefined && !settled,
    queryFn: () => appRpc<TillBookingBill>('booking_bill', { p_reservation_id: reservationId }),
  });
  const bill = billQ.data;
  // 0403: a free court hour from points on this booking: the fee above already has it off, so the
  // bill says why (a fee it covered whole prints no court row at all otherwise).
  const freeHour = useCourtReward(reservationId ? tabId : null).data?.reward ?? null;
  // A change to the tab (a line sent, a discount) changes the bill's totals
  // too; re-read it so the expected total sent with a payment is current.
  const lastTabUpdate = useRef(0);
  useEffect(() => {
    const prev = lastTabUpdate.current;
    lastTabUpdate.current = tabQ.dataUpdatedAt;
    if (prev !== 0 && prev !== tabQ.dataUpdatedAt && reservationId) {
      void queryClient.invalidateQueries({ queryKey: ['bookingBill', reservationId] });
    }
  }, [tabQ.dataUpdatedAt, reservationId, queryClient]);

  const liveBillTab = bill?.live_tab && bill.live_tab.id === tabId ? bill.live_tab : null;
  // null = a booking tab whose court fee has not arrived yet.
  const court: number | null = !reservationId
    ? 0
    : settled
      ? (tab?.court_iqd ?? 0)
      : bill
        ? (liveBillTab?.court_iqd ?? bill.court_remaining_iqd)
        : null;
  const courtPending = tab !== undefined && court === null;
  const expectedTotalIqd = !settled && liveBillTab ? liveBillTab.total_iqd : undefined;

  const totals = useMemo(() => computeTabTotals(tab ?? null, taxCtx, court), [tab, taxCtx, court]);
  const discounts = useMemo(() => discountBreakdown(tab?.tab_adjustments ?? []), [tab]);
  // Points used on the bill (loyalty_redeem writes a discount row) get their own row, out of the manager figure.
  const loyaltyOff = useMemo(() => loyaltyDiscountIqd(tab?.tab_adjustments ?? []), [tab]);
  const due = totals.due;

  // The customer's own discount (0342). The version is this tab's own figures:
  // when the goods or the other discounts move, the state is asked again and a
  // percent is re-worked.
  const discountAllowed = canDiscount(staff);
  const discountLive = tab !== undefined && !settled && !tabId.startsWith(LOCAL_TAB_PREFIX) && (tab.status === 'open' || tab.status === 'awaiting_payment');
  const discountVersion = `${totals.subtotal}|${liveLines(tab?.orders).length}|${discounts.manager}|${discounts.promotion}|${discounts.customer}|${discounts.perks}|${totals.paid}`;
  const billDiscQ = useBillDiscount({ tabId, reservationId, version: discountVersion, enabled: discountAllowed && discountLive });
  const billDisc = billDiscQ.data;
  useAutoCustomerDiscount({ tabId, reservationId, state: billDisc, version: discountVersion, enabled: discountAllowed && discountLive });
  const discountWords = useDiscountWords();
  const customerDiscountShown = discountAllowed && discountLive && billDisc !== undefined && !rpcMissing(billDiscQ.error);
  // What the member's card gives (0410): read with the same version, and its free add-ons
  // brought onto the bill by themselves, as the customer's discount is just above.
  const benefits = useMemberBenefits({ tabId, version: discountVersion, enabled: discountAllowed && discountLive });

  // F4/F5 from anywhere on the till OPEN the pane (TillScreen dispatches);
  // money is confirmed by click only. Registered before any early return.
  const hotkeyGate = useRef({ settled: true, due: 0, held: true });
  // Held while the court fee is loading or a payment is still on the queue.
  hotkeyGate.current = { settled: Boolean(settled), due, held: courtPending || settlePending };
  const unsentRef = useRef(unsentCount);
  unsentRef.current = unsentCount;
  useEffect(() => {
    function onHotkey(e: Event) {
      if (hotkeyGate.current.settled || hotkeyGate.current.held || hotkeyGate.current.due <= 0) return;
      const method = (e as CustomEvent<PaymentMethod>).detail;
      setLastChange(null);
      setActionError(null);
      setOverlay(payPressTarget({ kind: 'pay', method }, unsentRef.current));
    }
    window.addEventListener('till-settle-hotkey', onHotkey);
    return () => window.removeEventListener('till-settle-hotkey', onHotkey);
  }, []);

  // A fresh tab id resets the one-shot notices.
  useEffect(() => {
    setLastChange(null);
    setPromoNotice(null);
    setPromoDropped(false);
    promoSeenOn.current = null;
    setVoidRefused(false);
    setDrawerNoted(false);
    setActionError(null);
    setOverlay({ kind: 'none' });
    setPromoOpen(false);
    setOpenLineId(null);
    clearPendingVoids();
    clearPendingRefunds();
    clearPendingSettles();
  }, [tabId, clearPendingVoids, clearPendingRefunds, clearPendingSettles]);

  // Cancelling items can leave the promotion with nothing to take off, or the bill under
  // its minimum, and the server then removes it. The total goes up, so say why.
  // Below the reset above on purpose: a tab already loaded is marked after the reset, not before.
  useEffect(() => {
    if (!tab || tab.id !== tabId) return;
    if (tab.tab_adjustments.some((a) => a.reason_code === 'promotion')) {
      promoSeenOn.current = tab.id;
      setPromoDropped(false);
    } else if (promoSeenOn.current === tab.id) {
      promoSeenOn.current = null;
      setPromoDropped(true);
      setPromoNotice((n) => (n?.tone === 'success' ? null : n));
    }
  }, [tab, tabId]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['tab', tabId] });
    void queryClient.invalidateQueries({ queryKey: ['tabs'] });
    void queryClient.invalidateQueries({ queryKey: DK.today });
  }
  const close = () => setOverlay({ kind: 'none' });

  /**
   * Takes one payment and says how it went; the CALLER decides what closes.
   * The pay pane closes on any success, while a split closes only once the
   * tab is settled, since its other shares are still to be taken.
   */
  async function settle(method: PaymentMethod, amountIqd: number | null, tenderedIqd: number | null): Promise<SettleResult> {
    setBusy(true);
    setActionError(null);
    // A card payment records what the terminal charged: the amount on this
    // screen. "Whatever is due" let the server record a different figure when
    // the bill moved under a stale panel (another station took cash, a waiter
    // added a line): 20,000 recorded against a 30,000 charge (audit finding
    // 21). If the bill grew, the rest stays owed; if it shrank, the server
    // refuses and the panel re-reads.
    if (amountIqd == null && method === 'card') amountIqd = due;
    try {
      const outcome = await mutate<{ status: string; change_iqd: number | null }>('tab.settle', {
        tabId,
        method,
        ...(amountIqd != null ? { amountIqd } : {}),
        ...(tenderedIqd != null ? { tenderedIqd } : {}),
        // Only a SERVER total is sent as the expectation. The mirror follows
        // compute_tab_totals, but it reads a cached menu and can lag a price
        // change; sending it could refuse a tab the server would take.
        ...(expectedTotalIqd != null ? { expectedTotalIqd } : {}),
      });
      if (outcome.result) {
        // The change shown is the SERVER's figure.
        setLastChange(outcome.result.change_iqd ?? null);
        refresh();
        if (printsByItself()) void printPaid(method, amountIqd ?? due, false);
        if (outcome.result.status === 'settled') {
          // 0456: paid first, then the till asks where it goes: a table (which
          // stays busy until marked empty), pickup or takeaway. A delivery's address is already known.
          const last = [...liveOrders].filter((o) => ['sent', 'preparing', 'ready'].includes(o.status)).sort((a, b) => b.placed_at.localeCompare(a.placed_at))[0];
          if (last && !customerDelivery) setDeliveryOrderId(last.id);
          return 'settled';
        }
        return 'partial';
      }
      // Queued offline: durably recorded, replays on reconnect. No server
      // echo yet, so no change figure is claimed, and the pay buttons hold.
      setLastChange(null);
      pendingSettles.add(outcome.localId, outcome.localId);
      holdQueuedSettle(tabId, outcome.localId);
      refresh();
      if (printsByItself()) void printPaid(method, amountIqd ?? due, true);
      return 'queued';
    } catch (e) {
      if (e instanceof AppRpcError && (e.code === 'TOTAL_CHANGED' || e.code === 'INVALID_AMOUNT')) {
        // The bill moved under the payment (a price change, a line added
        // elsewhere). Nothing was taken; re-read both and let them press again.
        void queryClient.invalidateQueries({ queryKey: ['tab', tabId] });
        if (reservationId) void queryClient.invalidateQueries({ queryKey: ['bookingBill', reservationId] });
      }
      setActionError(e);
      return 'failed';
    } finally {
      setBusy(false);
    }
  }

  /**
   * The customer's and the venue's receipt, by themselves, after every payment.
   * They read the tab again, so the paper carries the server's figures; with no
   * answer (or a payment still on the queue) they print what this screen knows
   * with the payment added.
   */
  async function printPaid(method: PaymentMethod, paidIqd: number, queued: boolean) {
    if (!tab) return;
    setReceiptTab(tabId);
    const fresh = queued ? null : await queryClient.fetchQuery({ ...tabDetailQuery(tabId), staleTime: 0 }).catch(() => null);
    const paidTab = fresh ?? { ...tab, payments: [...tab.payments, { id: 'just-paid', method, amount_iqd: paidIqd }] };
    await receipts.print((copy) =>
      billReceiptHtml(
        {
          venueName: tr('common.appName'),
          heading: label,
          orders: paidTab.orders,
          totals: computeTabTotals(paidTab, taxCtx, fresh?.status === 'settled' ? fresh.court_iqd : court),
          courtLabel,
          delivery: customerDelivery,
          payments: paidTab.payments,
          taxInclusive: Boolean(taxCtx?.taxInclusive),
          note: queued ? tr('ws.kit.print.waitingSync') : undefined,
        },
        { tr, locale, dir },
        copy,
      ),
    );
  }

  async function recordDrawerOpen(reasonCode: string) {
    setBusy(true);
    setActionError(null);
    try {
      await appRpc('record_drawer_open', { p_reason_code: reasonCode, p_device_id: deviceId(), p_tab_id: tabId });
      setDrawerNoted(true);
      close();
    } catch (e) {
      setActionError(e);
    } finally {
      setBusy(false);
    }
  }

  async function applyDiscount(pin: string, reasonCode: string) {
    setBusy(true);
    setPinError(null);
    try {
      // The PIN rides in the payload and is re-verified server-side at replay.
      const outcome = await mutate('adjustment.apply', {
        kind: discountKind,
        tabId,
        value: discountKind === 'discount_percent' ? discountValue * 100 : discountValue,
        pin,
        reasonCode,
      });
      if (!outcome.queued) touch.pinObserved(pin);
      close();
      refresh();
    } catch (e) {
      setPinError(e);
    } finally {
      setBusy(false);
    }
  }

  async function voidLine(lineId: string, pin: string, reasonCode: string) {
    setBusy(true);
    setPinError(null);
    setVoidRefused(false);
    try {
      // Item 9 (0120): the void rides the durable queue; the PIN travels in the
      // payload and is proved at replay. Online, VOID_REQUIRES_REFUND still
      // throws here inside the call, exactly as the direct RPC did.
      const outcome = await mutate<{ duplicate: boolean; order_item_id: string }>('order_item.void', {
        orderItemId: lineId,
        pin,
        reasonCode,
      });
      if (!outcome.queued) touch.pinObserved(pin);
      else {
        pendingVoids.add(lineId, outcome.localId);
        holdQueuedWrite(lineId, outcome.localId);
      }
      close();
      refresh();
    } catch (e) {
      if (e instanceof AppRpcError && e.code === 'VOID_REQUIRES_REFUND') {
        setVoidRefused(true);
        close();
      } else {
        setPinError(e);
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * `code` null: the best promotion that applies, which is the deal the member picked in the
   * app when there is one (0410: the picked deal goes first). `from` is where the answer shows.
   */
  async function applyPromotion(code: string | null = promoCode.trim() || null, from: 'box' | 'deal' = 'box') {
    setBusy(true);
    setActionError(null);
    setPromoNotice(null);
    setPromoDropped(false);
    setPromoFrom(from);
    try {
      const res = await appRpc<{ promotionId: string | null; amountIqd: number; refused?: string }>('apply_best_promotion', {
        p_tab_id: tabId,
        p_code: code,
        p_idempotency_key: crypto.randomUUID(),
        p_device_id: deviceId(),
      });
      // 0309 (c7): the tab's promotion no longer qualified and was dropped; nothing
      // replaced it, so the refusal comes back in the result (raising would undo the drop).
      if (res?.refused) {
        promoSeenOn.current = null; // this answer already says why it came off
        setPromoNotice({ tone: 'refused', text: tr(res.refused === 'CODE_NOT_ELIGIBLE' ? 'ws.cashier.detail.promoCodeNotEligible' : 'ws.cashier.detail.promoNone') });
        refresh();
        return;
      }
      setPromoNotice({ tone: 'success', text: tr('ws.cashier.detail.promoApplied', { amount: formatIQD(Number(res?.amountIqd ?? 0), locale) }) });
      setPromoCode('');
      refresh();
    } catch (e) {
      if (e instanceof AppRpcError && e.code === 'NO_ELIGIBLE_PROMOTION') {
        setPromoNotice({ tone: 'refused', text: tr('ws.cashier.detail.promoNone') });
      } else if (e instanceof AppRpcError && e.code === 'CODE_INVALID') {
        setPromoNotice({ tone: 'refused', text: tr('ws.cashier.detail.promoCodeInvalid') });
      } else if (e instanceof AppRpcError && e.code === 'CODE_NOT_ELIGIBLE') {
        // A REAL code that this tab does not qualify for (0067). It used to
        // fall to the generic error line, which reads as the till failing
        // rather than the offer not applying -- and left the cashier with
        // nothing to tell the guest.
        setPromoNotice({ tone: 'refused', text: tr('ws.cashier.detail.promoCodeNotEligible') });
      } else {
        setActionError(e);
      }
    } finally {
      setBusy(false);
    }
  }

  // ---- render ---------------------------------------------------------------
  if (tabQ.isError && !tab) {
    return (
      <section aria-label={tr('ws.cashier.till.regionTab')} style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start', paddingBlock: 'var(--tp-sp-3)' }}>
        <ErrorText error={tabQ.error} style={{ marginBlock: 0 }} />
        <Button icon="refresh" onClick={() => void tabQ.refetch()}>
          {tr('ws.kit.async.retry')}
        </Button>
      </section>
    );
  }
  if (!tab) {
    return (
      // The skeleton stands where the panel will: an identity line, the body,
      // and the pay block's own reserved height at the end (rulebook 9.1).
      <section
        aria-label={tr('ws.cashier.till.regionTab')}
        aria-busy="true"
        style={{ flex: '1 1 auto', blockSize: '100%', minBlockSize: 0, display: 'flex', flexDirection: 'column', gap: 'var(--tp-sp-3)', paddingBlock: 'var(--tp-sp-3)' }}
      >
        <Skeleton lines={1} blockSize="var(--tp-fs-2xl)" />
        <div style={{ flex: 1, minBlockSize: 0 }}>
          <Skeleton lines={6} />
        </div>
        <Skeleton lines={1} blockSize="var(--tp-tile-min-block)" />
      </section>
    );
  }

  const label = tabAnchorLabel(tab, tr('op.till.table'), tr('op.till.forReservation'), tr('ws.matches.common.openMatch'));
  const liveOrders = tab.orders.filter((o) => o.status !== 'voided');
  const allLines = liveOrders.flatMap((o) => o.order_items);
  // 0445: why a line is free (the member's card), only from the benefits read for this bill.
  const benefitsHere = benefits && benefits.tab_id === tabId ? benefits : null;
  /* Voided lines are waste, not the order: they used to sit in place among the
     lines with a "Voided" tag on each, so a long tab read as a mix of what the
     guest is having and what was thrown away. They are collected into their
     own section below instead, where the heading says it once. */
  const voidedLines = allLines.filter((l) => l.voided);
  const partiallyPaid = !settled && !courtPending && totals.paid > 0 && due > 0;
  const overrideLine = overlay.kind === 'override' ? allLines.find((l) => l.id === overlay.lineId) : undefined;
  const deliveryOrder = deliveryOrderId ? liveOrders.find((o) => o.id === deliveryOrderId) : undefined;
  const web = tabHasWebOrder(tab);

  // Rulebook 4.3 — no dead ends. Only STATE gets a reason here: `busy` is
  // already spoken by the spinner on the control the operator just pressed.
  const nothingDue = due <= 0;
  const courtReason = courtPending
    ? billQ.isError
      ? tr('ws.cashier.payment.courtFailed')
      : tr('ws.cashier.payment.courtLoading')
    : undefined;
  const payHeld = courtPending || nothingDue || settlePending;
  /* An empty tab says so already — the lines list is empty and the total is
     0 IQD — so the pay buttons are simply disabled without a line of text
     repeating it under them. A court fee still pending IS worth stating. */
  const payBlockedReason = courtReason ?? (settlePending ? tr('ws.cashier.detail.settleQueued') : undefined);
  const courtName = tab.reservation?.court
    ? pickName(locale, tab.reservation.court)
    : bill?.reservation?.court_name_en && bill.reservation.court_name_ar
      ? pickName(locale, { name_en: bill.reservation.court_name_en, name_ar: bill.reservation.court_name_ar })
      : '';
  const courtLabel = courtName ? tr('ws.cashier.detail.courtFeeRow', { court: courtName }) : tr('ws.cashier.detail.courtFee');
  // A drinks tab after the court was paid on an earlier bill charges no court;
  // said once, so the cashier does not go looking for a missing fee.
  const courtPaidEarlier = Boolean(reservationId) && !settled && court === 0 && (bill?.court_paid_iqd ?? 0) > 0;

  return (
    /*
     * Three fixed zones (rulebook 5.1), and the outer flex column is what makes
     * them fixed: the identity header and the pay footer are siblings of the
     * scroller, not passengers inside it.
     */
    <section
      aria-label={tr('ws.cashier.till.regionTab')}
      aria-busy={busy || undefined}
      style={{ flex: '1 1 auto', blockSize: '100%', minBlockSize: 0, minInlineSize: 0, display: 'flex', flexDirection: 'column' }}
    >
      {/* ---- zone 1: identity, always on screen (rulebook 5.2) ---- */}
      <header
        style={{
          flex: '0 0 auto',
          display: 'grid',
          gap: 'var(--tp-sp-1)',
          paddingBlock: 'var(--tp-sp-3)',
          borderBlockEnd: '1px solid var(--tp-border)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--tp-sp-2)' }}>
          <h2 style={{ fontSize: 'var(--tp-fs-lg)', fontWeight: 700, minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <bdi>{label}</bdi>
          </h2>
          {tab.status !== 'open' && <TabStatusIndicator status={tab.status} size="sm" />}
        </div>
        <span style={{ ...muted, display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-1-5)', flexWrap: 'wrap' }}>
          {tab.opened_at && <span>{tr('ws.cashier.detail.openedAt', { time: formatTime(new Date(tab.opened_at), locale) })}</span>}
          {web && <StatusBadge tone="info" icon="globe" dot={false} size="sm" label={tr('ws.cashier.tabs.sourceWeb')} />}
          {tab.reservation_id && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
              <Icon name="calendar" size={13} /> {tr('ws.cashier.detail.chargedTo')}
              {tab.reservation?.court && (
                <>
                  {' · '}
                  <bdi>{pickName(locale, tab.reservation.court)}</bdi>
                </>
              )}
            </span>
          )}
        </span>
      </header>

      {/* ---- zone 2: everything that grows ---- */}
      <div style={{ flex: 1, minBlockSize: 0, overflowY: 'auto', display: 'grid', gap: 'var(--tp-sp-3)', alignContent: 'start', paddingBlock: 'var(--tp-sp-3)' }}>
        {customerDelivery && <DeliveryInfo delivery={customerDelivery} />}
        {/* ---- lines (sent = not editable, void = waste) ---- */}
        <div style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
          <h3 style={sectionTitle}>{tr('ws.cashier.detail.linesTitle')}</h3>
          {allLines.length === 0 && <p style={muted}>{tr('ws.cashier.detail.noLines')}</p>}
          {liveOrders.map((o) => {
            const active = o.order_items.filter((l) => !l.voided);
            if (active.length === 0) return null;
            return (
            <div key={o.id} style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
            {/* 0352: how this order reaches the guest, changeable while it is live. */}
            <OrderDeliveryRow
              delivery={orderDelivery(o, tab, tr('op.till.table'), (c) => pickName(locale, c), tr('op.till.court'))}
              editable={!customerDelivery && ['sent', 'preparing', 'ready'].includes(o.status)}
              onEdit={() => setDeliveryOrderId(o.id)}
            />
            {o.note && (
              <p style={{ ...muted, margin: 0, fontSize: 'var(--tp-fs-sm)' }} data-testid="tab-order-note">
                {tr('ws.cashier.detail.orderNote')}: <bdi>{o.note}</bdi>
              </p>
            )}
            {/* Cards need air between them; 2px was spacing for bare text rows. */}
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
              {active.map((line) => (
                <TabLine
                  key={line.id}
                  line={line}
                  reasons={benefitsHere ? lineReasons(line.id, benefitsHere.lines, benefitsHere.perks) : undefined}
                  settled={Boolean(settled)}
                  busy={busy}
                  pending={!line.voided && queuedWrites.has(line.id)}
                  open={openLineId === line.id}
                  onToggle={() => setOpenLineId((cur) => (cur === line.id ? null : line.id))}
                  onOverride={() => setOverlay({ kind: 'override', lineId: line.id })}
                  onVoid={() => {
                    setVoidRefused(false);
                    setPinError(null);
                    setOverlay({ kind: 'void', lineId: line.id });
                  }}
                />
              ))}
            </ul>
            </div>
            );
          })}
          {voidRefused && <MessagePresenter tone="refused" message={tr('ws.cashier.detail.voidRefused')} />}
          {promoDropped && !settled && <MessagePresenter tone="info" message={tr('ws.cashier.detail.promoDropped')} />}
          {tab.payments.some((p) => queuedWrites.has(p.id)) && <MessagePresenter tone="info" icon="wifiOff" message={tr('ws.cashier.detail.refundQueued')} />}
          {settlePending && <MessagePresenter tone="info" icon="wifiOff" message={tr('ws.cashier.detail.settleQueued')} />}
        </div>

        {/* ---- voided (waste, kept visible: it was on the tab once) ---- */}
        {voidedLines.length > 0 && (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
            <h3 style={sectionTitle}>{tr('ws.cashier.detail.voidedTitle')}</h3>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
              {voidedLines.map((line) => (
                <TabLine
                  key={line.id}
                  line={line}
                  settled={Boolean(settled)}
                  busy={busy}
                  open={false}
                  onToggle={() => {}}
                  onOverride={() => {}}
                  onVoid={() => {}}
                />
              ))}
            </ul>
          </div>
        )}

        {/* ---- totals ---- */}
        <div style={{ display: 'grid', gap: 'var(--tp-sp-0)', borderBlockStart: '1px solid var(--tp-border)', paddingBlockStart: 'var(--tp-sp-2)' }}>
          <Row label={tr('common.subtotal')} amount={totals.subtotal} />
          {discounts.manager - loyaltyOff > 0 && <Row label={tr('ws.cashier.detail.managerDiscount')} amount={-(discounts.manager - loyaltyOff)} />}
          {loyaltyOff > 0 && <Row label={tr('ws.loyalty.redeem.billRow')} amount={-loyaltyOff} />}
          {discounts.customer > 0 && (
            <Row
              label={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }} data-testid="customer-discount-row">
                  <Icon name="user" size={13} /> {tr('ws.discounts.bill.row')}
                  {billDisc?.cafe && <> · {discountWords.billLabel(billDisc.cafe, billDisc.standing?.reason)}</>}
                </span>
              }
              amount={-discounts.customer}
            />
          )}
          {billDisc?.cafe_waived && billDisc.standing?.cafe && (
            <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }} data-testid="cafe-waived-note">
              {tr('ws.discounts.bill.cafeWaived')}
            </span>
          )}
          {/* 0410: the free add-ons of the member's card, the server's own rows: no button undoes them. */}
          {discounts.perks > 0 && (
            <Row
              label={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }} data-testid="card-perks-row">
                  <Icon name="star" size={13} /> {tr('ws.loyalty.benefits.billRow')}
                </span>
              }
              amount={-discounts.perks}
            />
          )}
          {discounts.promotion > 0 && (
            <Row
              label={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
                  <Icon name="tag" size={13} /> {tr('ws.cashier.detail.promoAppliedRow')}
                </span>
              }
              amount={-discounts.promotion}
            />
          )}
          {totals.tax > 0 && <Row label={taxCtx?.taxInclusive ? tr('op.till.taxIncluded') : tr('op.till.tax')} amount={totals.tax} />}
          {courtPending ? (
            <Row label={courtLabel} amount={null} />
          ) : totals.court > 0 ? (
            <>
              <Row label={courtLabel} amount={totals.court} />
              {/* The fee above already has it taken off (0342): said, not subtracted twice. */}
              {billDisc?.court && billDisc.court.amount_iqd > 0 && (
                <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }}>
                  {tr('ws.discounts.bill.courtNote', {
                    label: discountWords.billLabel(billDisc.court, billDisc.standing?.reason),
                    amount: formatIQD(billDisc.court.amount_iqd, locale),
                  })}
                </span>
              )}
              {billDisc?.court_waived && billDisc.standing?.court && (
                <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }} data-testid="court-waived-note">
                  {tr('ws.discounts.bill.courtWaived')}
                </span>
              )}
            </>
          ) : courtPaidEarlier ? (
            <div style={{ ...kvRow, ...muted }}>
              <span>{courtLabel}</span>
              <span>{tr('ws.cashier.detail.courtPaidEarlier')}</span>
            </div>
          ) : null}
          {/* 0445: the court hour a card gift took off this bill's booking (the fee above already has it off). */}
          {benefitsHere?.court_gift && !courtPending && (
            <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }} data-testid="court-card-gift-note">
              {tr('ws.loyalty.benefits.courtGift', {
                name: pickName(locale, { name_en: benefitsHere.court_gift.name_en ?? '', name_ar: benefitsHere.court_gift.name_ar ?? '' }) || tr('ws.loyalty.benefits.courtGiftPlain'),
                amount: formatIQD(benefitsHere.court_gift.amount_iqd, locale),
              })}
            </span>
          )}
          {freeHour && !courtPending && (
            <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }} data-testid="court-free-hour-note">
              {tr('ws.loyalty.redeem.courtRow', { amount: formatIQD(freeHour.amount_iqd, locale) })}
            </span>
          )}
          {/* No total while the court fee is unknown: a figure short by the court is the defect this replaces. */}
          <Row label={tr('common.total')} amount={courtPending ? null : totals.total} strong />
          {totals.paid > 0 && <Row label={tr('ws.cashier.detail.paid')} amount={-totals.paid} />}
          {lastChange != null && lastChange > 0 && <Row label={tr('op.till.change')} amount={lastChange} strong tone="success" />}
        </div>

        {/* The member on this bill (loyalty build contracts §5): scan or phone, Use points,
            Rewards. A scan at the till (TillScreen's wedge) opens it pre-filled. */}
        {!settled && (
          <MemberAttach
            tabId={tabId}
            remainingIqd={courtPending ? null : due}
            listenScans
            benefits={benefits}
            deal={{
              apply: () => void applyPromotion(null, 'deal'),
              busy,
              notice: promoFrom === 'deal' ? promoNotice : null,
            }}
          />
        )}

        {courtPending && billQ.isError && (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', justifyItems: 'start' }}>
            <ErrorText error={billQ.error} style={{ marginBlock: 0 }} />
            <Button size="sm" icon="refresh" onClick={() => void billQ.refetch()}>
              {tr('ws.kit.async.retry')}
            </Button>
          </div>
        )}
        {settled && <MessagePresenter tone="success" message={tr('op.till.paidInFull')} />}
        {receiptTab === tabId && <PrintStatus printer={receipts} />}
        {drawerNoted && <MessagePresenter tone="success" icon="drawer" message={tr('op.till.drawerNoted')} />}
        <ErrorText error={actionError} />
      </div>

      {/* The actions sit with the pay row, not at the end of the scrolling
          body: they used to be reachable only after scrolling past every line
          of a long tab, while Cash and Card stayed pinned. Above the footer's
          own rule, so the line still reads as the boundary of the pay zone. */}
      <div style={{ flex: '0 0 auto', display: 'grid', gap: 'var(--tp-sp-1-5)', paddingBlockEnd: 'var(--tp-sp-2-5)' }}>
        {/* ---- actions, most-used first ---- */}
        <div style={{ display: 'grid', gap: 'var(--tp-sp-1-5)' }}>
          <h3 style={sectionTitle}>{tr('ws.cashier.detail.actionsTitle')}</h3>
          {/* Three to a row (two on a narrow panel, actionGrid), so the set reads as a block of equal choices and
              each button lands where the cashier last saw it. A wrapping flex
              row sized every button to its own label, so the grid reflowed and
              the buttons moved whenever one appeared or dropped out. The count
              varies with the tab's state; the last row simply fills from the
              start. */}
          <div style={actionGrid} data-testid="tab-actions">
            <Button icon="receipt" style={actionButton} disabled={busy || courtPending} disabledReason={courtReason} onClick={() => setOverlay({ kind: 'bill' })}>
              {tr('op.till.bill')}
            </Button>
            {!settled && (
              <>
                <Button
                  icon="split"
                  style={actionButton}
                  disabled={payHeld || busy}
                  disabledReason={courtReason}
                  // Split takes payments too, so it meets the shift gate first
                  // (wave5-addendum §5.1); Cash and Card meet it in the pane.
                  onClick={() => {
                    const open = () => setOverlay(payPressTarget({ kind: 'split' as const }, unsentCount));
                    if (tillShift) tillShift.withShift(open);
                    else open();
                  }}
                >
                  {tr('ws.cashier.detail.split')}
                </Button>
                <Button icon="tag" style={actionButton} disabled={busy} onClick={() => { setPinError(null); setOverlay({ kind: 'discount' }); }}>
                  {tr('ws.cashier.detail.discount')}
                </Button>
                {/* The customer's own price (0342): beside the manager's Discount, and no PIN. */}
                {customerDiscountShown && (
                  <Button icon="user" style={{ ...actionButton, fontSize: 'var(--tp-fs-sm)' }} disabled={busy} data-testid="customer-discount-button" onClick={() => setOverlay({ kind: 'customerDiscount' })}>
                    {tr('ws.discounts.action')}
                  </Button>
                )}
                {/* Clearing the notice is part of the toggle, like the discount
                    button's setPinError(null) above: a refusal describes ONE
                    press against ONE snapshot of a tab, and this one used to
                    outlive both -- closing the panel moved the warning OUT of
                    it and stranded it on the tab until the cashier opened a
                    different one. */}
                {allLines.length > 0 && (
                  <Button
                    icon="spark"
                    style={actionButton}
                    aria-pressed={promoOpen}
                    disabled={busy}
                    onClick={() => {
                      setPromoNotice(null);
                      setPromoFrom('box');
                      setPromoOpen((v) => !v);
                    }}
                  >
                    {tr('ws.cashier.detail.promoTitle')}
                  </Button>
                )}
                <Button icon="merge" style={actionButton} disabled={busy} onClick={() => setOverlay({ kind: 'merge' })}>
                  {tr('ws.cashier.detail.merge')}
                </Button>
                <Button icon="drawer" style={actionButton} disabled={busy} onClick={() => setOverlay({ kind: 'drawer' })}>
                  {tr('op.till.openDrawer')}
                </Button>
              </>
            )}
            {/* F-32: only an unsettled tab with no booking of its own can be charged to one. */}
            {chargeToBookingShown({ settled: Boolean(settled), hasBooking: Boolean(tab.reservation_id), bookingsVisible }) && (
              /* Spans the last two columns: it is the widest label of the set
                 and the one action that reaches outside this tab, so it gets
                 the room rather than being squeezed into a third. */
              <Button
                icon="calendar"
                style={{ ...actionButton, gridColumn: 'span 2' }}
                disabled={busy}
                onClick={() => setOverlay({ kind: 'charge' })}
              >
                {tr('ws.cashier.detail.chargeBooking')}
              </Button>
            )}
            {tab.payments.length > 0 && (
              // The dialog says who may refund when this role may not; the
              // same notice under the buttons said it twice.
              <Button kind="danger" icon="undo" style={actionButton} disabled={busy} onClick={() => setOverlay({ kind: 'refund' })}>
                {tr('op.till.refund')}
              </Button>
            )}
          </div>
        </div>

        {/* ---- promotion (opened from the actions; the server chooses it) ---- */}
        {promoOpen && !settled && allLines.length > 0 && (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', padding: 'var(--tp-sp-2-5)', borderRadius: 'var(--tp-radius-ctl)', background: 'var(--tp-surface-2)' }}>
            {/* Stacked: side by side in a 20rem column the label wrapped and
                the placeholder was cut to "Leave empty for". */}
            <div style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', justifyItems: 'start' }}>
              <Field label={tr('ws.cashier.detail.promoCode')} style={{ marginBlockEnd: 0, inlineSize: '100%' }}>
                <input
                  style={inputStyle}
                  value={promoCode}
                  maxLength={32}
                  disabled={busy}
                  autoFocus
                  placeholder={tr('ws.cashier.detail.promoCodePlaceholder')}
                  onChange={(e) => setPromoCode(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && !busy && void applyPromotion()}
                />
              </Field>
              <Button kind="primary" busy={busy} onClick={() => void applyPromotion()}>
                {tr('ws.cashier.detail.promoApply')}
              </Button>
            </div>
            {promoNotice && promoFrom === 'box' && <MessagePresenter tone={promoNotice.tone} message={promoNotice.text} />}
            <p style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }}>{tr('ws.cashier.detail.promoHint')}</p>
          </div>
        )}
      </div>

      {/*
        ---- zone 3: the pay footer, pinned ----
        Cash and Card land on the same coordinates on every tab in every state:
        anything that appears in the footer appears ABOVE them, and the footer
        grows upward from the bottom edge. The row also reserves the height of a
        disabled-reason line, so stating the reason cannot move the button.
      */}
      <div style={{ flex: '0 0 auto', borderBlockStart: '1px solid var(--tp-border)', paddingBlock: 'var(--tp-sp-2-5)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 'var(--tp-sp-1-5)' }}>
        {!settled ? (
          <>
            {partiallyPaid && (
              <div style={{ ...kvRow, fontWeight: 700 }}>
                <span>{tr('ws.cashier.payment.stillToPay')}</span>
                <Money amount={due} strong />
              </div>
            )}
            {/* The row reserves the taller height ONLY while a reason could
                actually appear under Cash — the buttons are 3.5rem and the
                reservation was a flat 5rem, so every tab with nothing blocking
                it carried 1.5rem of empty footer below the pay row. The reason
                still cannot move the buttons: the height is already reserved by
                the time one can be shown. */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                gap: 'var(--tp-sp-1-5)',
                alignItems: 'start',
                minBlockSize: (payHeld || busy) && payBlockedReason !== undefined ? '5rem' : undefined,
              }}
            >
              <Button
                kind="primary"
                size="xl"
                icon="banknote"
                disabled={payHeld || busy}
                disabledReason={payBlockedReason}
                title="F4"
                aria-label={tr('op.till.payCash')}
                style={{ inlineSize: '100%' }}
                onClick={() => {
                  setLastChange(null);
                  setActionError(null);
                  setOverlay(payPressTarget({ kind: 'pay', method: 'cash' }, unsentCount));
                }}
              >
                {tr('op.till.payCash')} <Kbd>F4</Kbd>
              </Button>
              <Button
                size="xl"
                icon="card"
                disabled={payHeld || busy}
                // F-32: Card says why it is held, as Cash does.
                disabledReason={payBlockedReason}
                title="F5"
                aria-label={tr('op.till.payCard')}
                style={{ inlineSize: '100%' }}
                onClick={() => {
                  setLastChange(null);
                  setActionError(null);
                  setOverlay(payPressTarget({ kind: 'pay', method: 'card' }, unsentCount));
                }}
              >
                {tr('op.till.payCard')} <Kbd>F5</Kbd>
              </Button>
            </div>
          </>
        ) : (
          <Button kind="primary" size="lg" icon="x" onClick={onClosedTab} style={{ inlineSize: '100%' }}>
            {tr('ws.cashier.detail.close')}
          </Button>
        )}
      </div>

      {/* ---- overlays ---- */}
      {overlay.kind === 'unsent' && <UnsentLinesGuard count={unsentCount} onCancel={close} onProceed={() => setOverlay(overlay.then)} />}
      {overlay.kind === 'pay' && (
        <PaymentPane mode={overlay.method} due={due} busy={busy} error={actionError} onCancel={close} onSettle={(m, a, t) => void settle(m, a, t).then((r) => r !== 'failed' && close())} />
      )}
      {overlay.kind === 'split' && (
        <SplitBillDialog
          tabId={tabId}
          lines={allLines}
          due={due}
          busy={busy}
          settleError={actionError}
          onSettleShare={async (amount, method, tendered) => {
            const r = await settle(method, amount, method === 'cash' ? (tendered ?? amount) : null);
            if (r === 'settled' || r === 'queued') close();
            return r !== 'failed';
          }}
          onClose={close}
        />
      )}
      {overlay.kind === 'bill' && (
        <BillView
          venueName={tr('common.appName')}
          heading={label}
          orders={tab.orders}
          totals={totals}
          courtLabel={courtLabel}
          delivery={customerDelivery}
          payments={tab.payments}
          taxInclusive={Boolean(taxCtx?.taxInclusive)}
          onClose={close}
        />
      )}
      {overlay.kind === 'refund' && (
        <RefundDialog
          payments={tab.payments}
          lines={allLines}
          canRefund={can.refund}
          moneyKind={tab.kind === 'tournament' ? 'tournament' : undefined}
          onDone={(outcome, paymentId) => {
            close();
            refresh();
            // A refund moves the day's takings; the day panel reads QK.day.
            void queryClient.invalidateQueries({ queryKey: [...QK.day] });
            if (outcome.queued) {
              pendingRefunds.add(paymentId, outcome.localId);
              holdQueuedWrite(paymentId, outcome.localId);
            }
          }}
          onClose={close}
        />
      )}
      {overlay.kind === 'merge' && (
        <MergeTabsDialog
          survivorTabId={tabId}
          survivorLabel={label}
          onDone={() => {
            close();
            refresh();
          }}
          onClose={close}
        />
      )}
      {overlay.kind === 'charge' && (
        <ChargeToBookingDialog
          tabId={tabId}
          tabLabel={label}
          onDone={(newId) => {
            close();
            void queryClient.invalidateQueries({ queryKey: ['tabs'] });
            void queryClient.invalidateQueries({ queryKey: ['openTabReservations'] });
            onSwitchTab(newId);
          }}
          onClose={close}
        />
      )}
      {overlay.kind === 'drawer' && (
        <ReasonCodePrompt action={tr('ws.cashier.payment.drawerAction')} reasonCodes={DRAWER_REASONS} busy={busy} error={actionError} onSubmit={(code, note) => void recordDrawerOpen(note ? `${code}: ${note}` : code)} onCancel={close}>
          <p style={{ ...muted, marginBlockEnd: 'var(--tp-sp-3)' }}>{tr('ws.cashier.drawer.openHint')}</p>
        </ReasonCodePrompt>
      )}
      {overrideLine && (
        <OverridePriceDialog
          orderItemId={overrideLine.id}
          label={`${overrideLine.qty}× ${pickName(locale, overrideLine.menu_item)}`}
          currentUnitPriceIqd={overrideLine.unit_price_iqd}
          onDone={() => {
            close();
            refresh();
          }}
          onClose={close}
        />
      )}
      {overlay.kind === 'discount' && (
        <PinReasonModal
          title={tr('op.till.discount')}
          busy={busy}
          error={pinError}
          onClose={() => {
            close();
            setPinError(null);
          }}
          onSubmit={(pin, reason) => void applyDiscount(pin, reason)}
        >
          <div style={{ marginBlockEnd: 'var(--tp-sp-3)' }}>
            <SegmentedControl<typeof discountKind>
              value={discountKind}
              onChange={(k) => {
                // A value typed for one kind means nothing in the other: 10%
                // must not quietly become 10 IQD.
                setDiscountKind(k);
                setDiscountValue(10);
              }}
              aria-label={tr('op.till.discount')}
              options={[
                { value: 'discount_percent', label: tr('op.till.discountPercent') },
                { value: 'discount_amount', label: tr('op.till.discountAmount') },
              ]}
            />
          </div>
          <Field label={discountKind === 'discount_percent' ? tr('op.till.discountPercentLabel') : tr('op.till.discountAmountLabel')} hint={tr('op.till.discountPinHint')}>
            <input
              style={{ ...inputStyle, ...numeric, textAlign: 'end' }}
              type="number"
              dir="ltr"
              min={1}
              max={discountKind === 'discount_percent' ? 100 : undefined}
              value={discountValue}
              // `max` only styles the field; typing 150 still reached the payload as 15000 bp.
              onChange={(e) => {
                const v = Math.max(1, Math.floor(Number(e.target.value)) || 1);
                setDiscountValue(discountKind === 'discount_percent' ? Math.min(v, 100) : v);
              }}
            />
          </Field>
        </PinReasonModal>
      )}
      {overlay.kind === 'customerDiscount' && billDisc && <BillDiscountDialog tabId={tabId} reservationId={reservationId} state={billDisc} onClose={close} />}
      {overlay.kind === 'void' && (
        <PinReasonModal
          title={tr('op.till.voidTitle')}
          busy={busy}
          error={pinError}
          reasons={['wrong_item', 'changed_mind', 'quality', 'spill', 'staff_error', 'other']}
          onClose={() => {
            close();
            setPinError(null);
          }}
          onSubmit={(pin, reason) => void voidLine(overlay.lineId, pin, reason)}
        >
          <MessagePresenter tone="refused" icon="alert" message={tr('ws.cashier.detail.voidConsequence')} style={{ marginBlockEnd: 'var(--tp-sp-3)' }} />
        </PinReasonModal>
      )}
      {deliveryOrder && (
        <DeliveryDialog
          order={deliveryOrder}
          tabId={tabId}
          seatLabel={tab.table ? `${tr('op.till.table')} ${tab.table.table_number}` : tab.reservation ? (courtName ?? tr('op.till.court')) : null}
          onClose={() => setDeliveryOrderId(null)}
        />
      )}
    </section>
  );
}

/**
 * 0352: one sent order's "Bring to…" line. A counter order to be brought over
 * with no table yet is the one that needs the cashier, so it alone is tinted
 * and its button says what to do; the rest say where it goes and offer Change.
 */
function OrderDeliveryRow({ delivery, editable, onEdit }: { delivery: OrderDelivery; editable: boolean; onEdit: () => void }) {
  const { tr } = useLocale();
  const waiting = delivery.kind === 'noSpot';
  return (
    <div
      data-testid="order-delivery"
      data-kind={delivery.kind}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--tp-sp-2)',
        minBlockSize: 'var(--tp-row-h-dense)',
        paddingInline: waiting ? 'var(--tp-sp-2)' : 0,
        borderRadius: 'var(--tp-radius-ctl)',
        background: waiting ? 'var(--tp-warn-soft)' : undefined,
        color: waiting ? 'var(--tp-warn-fg)' : undefined,
        fontSize: 'var(--tp-fs-sm)',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)', minInlineSize: 0, ...(waiting ? {} : muted) }}>
        <Icon name={delivery.kind === 'pickup' || delivery.kind === 'takeaway' ? 'package' : 'arrowEnd'} size={13} />
        <bdi style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {delivery.kind === 'pickup'
            ? tr('ws.cashier.till.basket.pickup')
            : delivery.kind === 'takeaway'
              ? tr('ws.cashier.till.basket.takeaway')
            : delivery.kind === 'deliver'
              ? tr('ws.cashier.till.basket.deliverTo', { spot: delivery.spot })
              : tr('ws.cashier.delivery.rowNoSpot')}
        </bdi>
      </span>
      {editable && (
        <Button size="sm" kind={waiting ? 'primary' : 'ghost'} onClick={onEdit} data-testid="order-delivery-edit">
          {waiting ? tr('ws.cashier.delivery.choose') : tr('ws.cashier.delivery.change')}
        </Button>
      )}
    </div>
  );
}

/**
 * One sent line. Pressing it opens its own row of actions — change the price,
 * void it — rather than every line carrying two unlabelled icons all shift.
 */
function TabLine({
  line,
  reasons,
  settled,
  busy,
  pending = false,
  open,
  onToggle,
  onOverride,
  onVoid,
}: {
  line: TabLineRow;
  /** 0445: what the member's card frees on this line, and why (lineReasons). */
  reasons?: PerkLineReason[];
  settled: boolean;
  busy: boolean;
  /** A void for this line is on the durable queue, unanswered (item 9). */
  pending?: boolean;
  open: boolean;
  onToggle: () => void;
  onOverride: () => void;
  onVoid: () => void;
}) {
  const { tr, locale } = useLocale();
  const name = `${line.qty}× ${pickName(locale, line.menu_item)}${line.variant ? ` (${pickName(locale, line.variant)})` : ''}`;
  const actionable = !line.voided && !settled && !pending;
  const body = (
    <>
      <span style={{ minInlineSize: 0, flex: 1, textAlign: 'start' }}>
        <bdi style={{ textDecoration: line.voided ? 'line-through' : 'none' }}>{name}</bdi>
        {pending && (
          <span style={{ marginInlineStart: '0.4rem', display: 'inline-block', verticalAlign: 'middle' }}>
            <StatusBadge tone="info" icon="wifiOff" size="sm" label={tr('ws.cashier.detail.voidQueued')} />
          </span>
        )}
        {line.order_item_modifiers.length > 0 && (
          <span style={{ display: 'block', ...muted, fontSize: 'var(--tp-fs-xs)' }}>
            {line.order_item_modifiers.map((m) => pickName(locale, m.modifier)).filter(Boolean).join(' · ')}
          </span>
        )}
        {line.notes && (
          <span style={{ display: 'block', ...muted, fontSize: 'var(--tp-fs-xs)', fontStyle: 'italic' }}>
            <bdi>{line.notes}</bdi>
          </span>
        )}
        {/* 0445: the card's reason this line is free, in whole or part (the bill's "Card privileges" row carries the sum). */}
        {!line.voided && reasons && reasons.length > 0 && (
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-1)', marginBlockStart: 'var(--tp-sp-0)' }} data-testid="line-perk-reasons">
            {reasons.map((r) => (
              <span key={`${r.kind}:${r.perk?.name_en ?? ''}`} data-kind={r.kind}>
                <StatusBadge tone="success" size="sm" dot={false} icon={r.kind === 'gift' ? 'gift' : 'star'} label={lineReasonLabel(r, line.qty, tr, locale)} />
              </span>
            ))}
          </span>
        )}
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)', flexShrink: 0 }}>
        <Money amount={line.line_total_iqd} style={line.voided ? { textDecoration: 'line-through' } : undefined} />
        {actionable && <Icon name="chevronDown" size={14} style={{ color: 'var(--tp-muted-fg)', transform: open ? 'rotate(180deg)' : undefined }} />}
      </span>
    </>
  );
  /* A card per line, same as the basket's unsent lines: the two lists sit on
     the same screen and a sent line should not read as a different kind of
     thing from one still in the basket. The negative inline margin is gone
     with it — a card that bled past the panel's padding looked like a
     mistake. */
  const rowStyle = {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 'var(--tp-sp-2)',
    alignItems: 'center',
    inlineSize: '100%',
    paddingBlock: 'var(--tp-sp-1)',
    paddingInline: 'var(--tp-sp-2)',
    boxSizing: 'border-box',
    background: 'var(--tp-surface)',
    border: '1px solid var(--tp-border)',
    borderRadius: 'var(--tp-radius-ctl)',
    color: line.voided ? 'var(--tp-muted-fg)' : 'inherit',
  } as const;
  return (
    <li>
      {actionable ? (
        <button
          type="button"
          className="tp-tile"
          aria-expanded={open}
          aria-label={tr('ws.cashier.detail.lineActions', { name })}
          onClick={onToggle}
          style={{
            ...rowStyle,
            background: open ? 'var(--tp-surface-2)' : rowStyle.background,
            ...(open
              ? { borderEndStartRadius: 0, borderEndEndRadius: 0, borderBlockEnd: 'none' }
              : null),
            font: 'inherit',
          }}
        >
          {body}
        </button>
      ) : (
        <div style={rowStyle}>{body}</div>
      )}
      {actionable && open && (
        /* Continues the open row's own card rather than sitting on the bare
           panel: same tinted surface, and the two are JOINED — the row above
           keeps its top corners, this keeps its bottom ones, and the border
           between them is dropped — so the buttons read as belonging to the
           line they act on rather than floating under it. */
        <div
          style={{
            display: 'flex',
            gap: 'var(--tp-sp-1-5)',
            flexWrap: 'wrap',
            paddingBlock: 'var(--tp-sp-1-5)',
            paddingInline: 'var(--tp-sp-2)',
            background: 'var(--tp-surface-2)',
            border: '1px solid var(--tp-border)',
            borderBlockStart: 'none',
            borderEndStartRadius: 'var(--tp-radius-ctl)',
            borderEndEndRadius: 'var(--tp-radius-ctl)',
          }}
        >
          <Button size="sm" icon="tag" disabled={busy} aria-label={`${tr('op.till.override')} — ${name}`} onClick={onOverride}>
            {tr('op.till.override')}
          </Button>
          <Button size="sm" kind="danger" icon="ban" disabled={busy} aria-label={`${tr('ws.cashier.detail.voidLine')} — ${name}`} onClick={onVoid}>
            {tr('ws.cashier.detail.voidLine')}
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * One totals row: <span>label</span><span>amount</span> — the e2e change assertion anchors on this shape.
 * `amount` null is a figure the server has not sent yet: "—", never a made-up number.
 */
function Row({ label, amount, strong, tone }: { label: React.ReactNode; amount: number | null; strong?: boolean; tone?: 'success' }) {
  const { locale } = useLocale();
  const negative = amount !== null && amount < 0;
  return (
    <div style={{ ...kvRow, fontWeight: strong ? 700 : 400, color: tone === 'success' ? 'var(--tp-success-fg)' : undefined }}>
      <span>{label}</span>
      <span dir="ltr" style={{ ...numeric, color: amount === null ? 'var(--tp-muted-fg)' : undefined }}>
        {amount === null ? '—' : negative ? `−${formatIQD(-amount, locale)}` : formatIQD(amount, locale)}
      </span>
    </div>
  );
}
