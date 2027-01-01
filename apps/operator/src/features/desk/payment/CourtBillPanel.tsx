/**
 * The court fee and bill for one booking, on the booking screen (0106).
 *
 * The desk takes the payment here — court fee plus any cafe items charged to
 * the booking — without the till. Every figure is app.booking_bill's; this
 * panel decides which ONE sentence describes the booking and offers the one
 * action that fits it (deskPaymentLogic.panelStateOf):
 *
 *   not charged / owed again  → Cash · Card (opens the booking's bill first)
 *   bill open                 → breakdown, Cash · Card
 *   nothing owed on a bill    → Close the bill (so the day can close)
 *   more paid than owed       → a manager refunds at the till
 *   paid / ended / no fee     → a sentence, and the payments taken
 *   deposit paid online       → "Paid online · X", and the rest by Cash · Card
 *
 * An online deposit (Qi Card, build-contracts-2026-09-27) is not a till
 * payment: it is never offered at Cash · Card, and it reaches this panel only
 * as app.booking_bill's `online_paid_iqd` (already inside court_paid_iqd, so
 * every figure below is the rest) and `online_payments`, which the payments
 * list shows beside the desk's own with what became of any refund.
 *
 * Cash and card go through the till's own PaymentPane and mutate('tab.settle'),
 * carrying the total the clerk was shown: if the bill moved in between (an item
 * added at the till, the booking extended) the server refuses with
 * TOTAL_CHANGED and the panel shows the new figure instead of taking the old.
 *
 * An open match's booking (docs/design/open-matches/operator.md §5.14) keeps
 * this panel as its booking-level truth: players' shares are taken under
 * Players, and money taken here (the offline path, a DF-4 price rise) stays
 * unassigned until the desk assigns it there. So the panel adds the sentence
 * of what the players owe, rows for a write-off, a price change and money
 * not yet assigned, the seats each payment went to, and no "Add cafe bill"
 * (DF-16). Cash and Card stay.
 *
 * While the booking has an open bill the member block sits under the sentence (loyalty build
 * contracts §5): the booking's guest already earns on it (app.tab_customer), and the desk can
 * attach a different member or use their points before taking the payment.
 *
 * The customer's own discount (0342, features/discounts): a plain booking
 * brings its customer's standing discount onto the court fee (and onto the
 * café items of its open bill) by itself, and "Customer discount" beside Cash
 * and Card sets or changes it with no PIN. The court fee shown is already the
 * discounted one, so the discount is said under it, never subtracted again.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { formatDateTime, formatIQD, formatNumber, formatTime, VENUE_TZ, type MessageKey } from '@touch/i18n';
import { mutate } from '../../../lib/mutate';
import { printsByItself } from '../../../lib/print';
import { AppRpcError } from '../../../lib/appRpc';
import { QK } from '../../../lib/queryKeys';
import { resultErrorCode } from '../../../lib/queueResults';
import { usePendingResults } from '../../../lib/pendingResults';
import { holdQueuedSettle, useQueuedSettleHeld } from './queuedSettles';
import { canAccess, permissionsFor, useAuth } from '../../../lib/auth';
import { useLocale } from '../../../lib/i18n';
import { useToast } from '../../../components/toast';
import { Button, ErrorText, Modal } from '../../../components/ui';
import { MessagePresenter, Money, Panel, StatusBadge, ViewMore, useListCap, type Tone } from '../../../components/kit';
import { PaymentPane } from '../../till/PaymentPane';
import { AddCafeBillDialog } from './AddCafeBillDialog';
import { CourtReceiptPrint, useCourtReceipt } from './CourtReceiptPrint';
import { withQueuedPayment } from './courtReceipt';
import { MemberAttach } from '../../loyalty/MemberAttach';
import { useCourtReward, useMemberBenefits } from '../../loyalty/useLoyalty';
import {
  canAddCafeBill,
  canTakePayment,
  closeBillPlan,
  isMatchBill,
  matchBillRows,
  matchBillSentence,
  onlinePaymentsTaken,
  onlineRefundState,
  panelStateOf,
  paymentMethodKey,
  paymentSeatNumbers,
  type BookingBill,
  type OnlineRefundState,
} from './deskPaymentLogic';
import { useBookingBill } from './useBookingBill';
import { BillDiscountDialog } from '../../discounts/BillDiscountDialog';
import { canDiscount, rpcMissing, useAutoCustomerDiscount, useBillDiscount } from '../../discounts/useCustomerDiscount';
import { useDiscountWords } from '../../discounts/useDiscountWords';

type Method = 'cash' | 'card';

export function CourtBillPanel({
  reservationId,
  tz = VENUE_TZ,
  match = false,
}: {
  reservationId: string;
  tz?: string;
  /** The booking screen knows the booking is an open match's (before the bill says so, 0262). */
  match?: boolean;
}) {
  const billQ = useBookingBill(reservationId);
  const { tr } = useLocale();
  const title = tr('ws.courtDesk.payment.title');

  if (billQ.isError && !billQ.data) {
    return (
      <Panel title={title}>
        <MessagePresenter tone="error" message={tr('ws.courtDesk.payment.error')} />
        <Button size="sm" style={{ marginBlockStart: 'var(--tp-sp-2)' }} onClick={() => void billQ.refetch()}>
          {tr('ws.courtDesk.payment.retry')}
        </Button>
      </Panel>
    );
  }
  if (!billQ.data) {
    return (
      <Panel title={title}>
        <p style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.courtDesk.payment.loading')}</p>
      </Panel>
    );
  }
  if (billQ.data.reservation.kind !== 'booking') return null;
  return <CourtBillView bill={billQ.data} tz={tz} match={match} onRefetch={() => billQ.refetch()} />;
}

export function CourtBillView({
  bill,
  tz,
  match = false,
  onRefetch,
}: {
  bill: BookingBill;
  tz: string;
  /** An open match's booking, known from the booking screen; the bill's own `match` also says so. */
  match?: boolean;
  onRefetch: () => Promise<unknown>;
}) {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { staff } = useAuth();
  const allowed = permissionsFor(staff).takeCourtPayment;
  const canOpenTill = canAccess(staff, '/till');

  const receipt = useCourtReceipt(tz);
  const [paying, setPaying] = useState<Method | null>(null);
  // What the last settle did, kept on screen until the clerk chooses where to
  // go next. A toast could not carry those two choices — toast.ok() takes a
  // message and nothing else — and it took the confirmation away after three
  // seconds, which is the moment the clerk looks up from the cash drawer.
  const [settled, setSettled] = useState<{ changeIqd: number; queued: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [addingCafe, setAddingCafe] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  /**
   * A close that went onto the durable queue (item 9, 0120) and has not been
   * answered yet: tab id -> the envelope's localId. The Close button stays off
   * until the result lands — the ack refetches the bill, a refusal (TAB_NOT_EMPTY:
   * an item reached the bill first) is shown here, where the synchronous one
   * would have been, and the bill re-read. (The root also toasts it.)
   */
  const pendingCloses = usePendingResults<string>((_tabId, r) => {
    const code = resultErrorCode(r) ?? 'UNKNOWN';
    const detail = (r.serverResult as { details?: unknown } | null)?.details;
    setNotice(null);
    setError(new AppRpcError(code, code, undefined, typeof detail === 'string' ? detail : undefined));
    void onRefetch();
  });

  const state = panelStateOf(bill);
  const tab = bill.live_tab;
  // 0403: the free court hour from points on this booking (read through any of its tabs, the open
  // one first), for the bill's note and the sentence once the bill has settled.
  const rewardTabId = tab?.id ?? bill.settled_tabs.at(-1)?.tab_id ?? null;
  const freeHour = useCourtReward(rewardTabId, !match && !isMatchBill(bill)).data?.reward ?? null;
  const closePending = tab ? pendingCloses.pending.has(tab.id) : false;
  // A payment for this bill is on the station's queue: the due on screen is
  // stale until it lands, so the pay buttons wait (audit finding 22).
  const settleQueued = useQueuedSettleHeld(tab?.id);
  const amount = (n: number) => formatIQD(n, locale);

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['bookingBill'] });
    void queryClient.invalidateQueries({ queryKey: ['bookingBillStates'] });
    void queryClient.invalidateQueries({ queryKey: ['tabs'] });
    // A match's unassigned money and its seats' owed move with this bill.
    void queryClient.invalidateQueries({ queryKey: QK.deskMatches.all });
  }

  /** The booking's open bill, opening one when there is none yet. */
  async function ensureTab(): Promise<string | null> {
    if (tab) return tab.id;
    try {
      const opened = await mutate<{ tab_id: string }>('tab.open', { reservationId: bill.reservation.id });
      if (opened.queued || !opened.result) {
        setNotice(tr('ws.courtDesk.payment.openQueued'));
        return null;
      }
      return opened.result.tab_id;
    } catch (e) {
      if (e instanceof AppRpcError && e.code === 'BOOKING_TAB_OPEN' && e.details) return e.details;
      throw e;
    }
  }

  async function startPayment(method: Method) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const id = await ensureTab();
      if (!id) return;
      if (!tab) await onRefetch();
      setPaying(method);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function settle(method: Method, amountIqd: number | null, tenderedIqd: number | null) {
    if (!tab) return;
    setBusy(true);
    setError(null);
    try {
      const out = await mutate<{ change_iqd: number | null; status: string }>('tab.settle', {
        tabId: tab.id,
        method,
        ...(amountIqd != null ? { amountIqd } : {}),
        ...(tenderedIqd != null ? { tenderedIqd } : {}),
        expectedTotalIqd: tab.total_iqd,
      });
      setPaying(null);
      if (out.queued) holdQueuedSettle(tab.id, out.localId);
      setSettled({ changeIqd: out.result?.change_iqd ?? 0, queued: out.queued === true });
      invalidate();
      if (printsByItself()) void printPaid(out.queued === true, amountIqd ?? tab.due_iqd);
    } catch (e) {
      setError(e);
      // The bill moved under the clerk: show the new figure in the same pane.
      if (e instanceof AppRpcError && e.code === 'TOTAL_CHANGED') void onRefetch();
    } finally {
      setBusy(false);
    }
  }

  /** The customer's and the venue's receipt, as soon as the payment is in. */
  async function printPaid(queued: boolean, paidIqd: number) {
    if (queued) return receipt.printBill(withQueuedPayment(bill, paidIqd), tr('ws.kit.print.waitingSync'));
    const read = await onRefetch().catch(() => null);
    const fresh = (read as { data?: BookingBill; isError?: boolean } | null) ?? null;
    // Paid but not re-read: what this screen knows, with the payment on it.
    return receipt.printBill(fresh?.data && !fresh.isError ? fresh.data : withQueuedPayment(bill, paidIqd));
  }

  async function closeBill() {
    const plan = closeBillPlan(bill);
    if (!plan || !tab) return;
    setBusy(true);
    setError(null);
    try {
      // Item 9 (0120): both closes ride the durable queue, as the payment does.
      // Online the server answers inside the call and a refusal throws here;
      // offline the close is safe on disk and the panel waits for the ack.
      const out = await mutate(plan.mutation, { tabId: tab.id, reasonCode: plan.reason });
      setConfirmClose(false);
      if (out.queued) {
        pendingCloses.add(tab.id, out.localId);
        setNotice(tr('ws.courtDesk.payment.closeQueued'));
        toast.info(tr('ws.courtDesk.payment.closeQueuedToast'));
      } else {
        toast.ok(tr('ws.courtDesk.payment.closedToast'));
      }
      invalidate();
    } catch (e) {
      setError(e);
      void onRefetch();
    } finally {
      setBusy(false);
    }
  }

  // A function, called at render: the noFee sentence reads the card's court gift (benefits, below).
  const sentenceFor = () => {
    switch (state) {
      case 'notCharged':
        return tr('ws.courtDesk.payment.notCharged', { amount: amount(bill.court_remaining_iqd) });
      case 'owedAgain':
        return tr('ws.courtDesk.payment.owedAgain', { amount: amount(bill.court_remaining_iqd) });
      case 'depositRest':
        return tr('ws.courtDesk.payment.depositRest', { amount: amount(bill.court_remaining_iqd) });
      case 'billOpen':
        return tr('ws.courtDesk.payment.billOpen', { amount: amount(tab?.due_iqd ?? 0) });
      case 'closeBill':
        return tr('ws.courtDesk.payment.closeBill');
      case 'refundDue':
        return tr('ws.courtDesk.payment.refundDue', { amount: amount(Math.max(bill.court_refund_due_iqd, tab?.over_paid_iqd ?? 0)) });
      case 'paid':
        return tr('ws.courtDesk.payment.paid');
      case 'noFee':
        // 0403: a fee a free hour from points covered whole is not "no court fee".
        return freeHour
          ? tr('ws.loyalty.redeem.courtCovered', { amount: amount(freeHour.amount_iqd) })
          : courtGift
            ? tr('ws.loyalty.benefits.courtGiftCovered', { name: courtGiftName, amount: amount(courtGift.amount_iqd) })
            : tr('ws.courtDesk.payment.noFee');
      case 'ended':
        return tr('ws.courtDesk.payment.ended', { status: tr(`ws.kit.bookingStatus.${bill.reservation.status as 'cancelled'}`) });
    }
  };
  // Owing money is the normal course of a booking, not a refusal: it reads as
  // information with a bill glyph. Only money owed BACK asks for attention.
  const sentenceTone = state === 'paid' ? 'success' : state === 'refundDue' ? 'refused' : 'info';
  const sentenceIcon = state === 'refundDue' ? 'alert' : state === 'closeBill' ? 'checkCircle' : canTakePayment(state) ? 'receipt' : undefined;

  const payable = allowed && canTakePayment(state);
  const dayBlocked = !bill.day_open;
  const payments = bill.settled_tabs.flatMap((t) => t.payments);
  const online = onlinePaymentsTaken(bill);
  const onlinePaid = bill.online_paid_iqd ?? 0;
  // Earliest first: the deposit is usually paid days before the desk sees the guest.
  const matchBooking = match || isMatchBill(bill);
  const playersOwe = matchBillSentence(bill);
  const matchRows = matchBillRows(bill);

  // The customer's own discount (0342): plain bookings only (an open match prices its seats).
  const discountAllowed = canDiscount(staff);
  const discountLive = !matchBooking && (tab !== null || bill.live);
  const discountVersion = [
    tab?.id,
    tab?.subtotal_iqd,
    tab?.item_count,
    tab?.discount_iqd,
    tab?.court_iqd,
    tab?.paid_iqd,
    bill.court_remaining_iqd,
    bill.court_paid_iqd,
  ].join('|');
  const billDiscQ = useBillDiscount({ tabId: tab?.id ?? null, reservationId: bill.reservation.id, version: discountVersion, enabled: discountAllowed && discountLive });
  const billDisc = billDiscQ.data;
  useAutoCustomerDiscount({ tabId: tab?.id ?? null, reservationId: bill.reservation.id, state: billDisc, version: discountVersion, enabled: discountAllowed && discountLive });
  const discountWords = useDiscountWords();
  const discountShown = discountAllowed && discountLive && billDisc !== undefined && !rpcMissing(billDiscQ.error) && (billDisc.court_allowed || tab !== null);
  // The café part of the bill's discount, out of the server's discount figure into its own row.
  const cafeCustomerOff = tab && billDisc?.cafe && billDisc.cafe.amount_iqd <= tab.discount_iqd ? billDisc.cafe.amount_iqd : 0;
  // 0410: what the member's card gives on the café bill, and its free add-ons brought on by
  // themselves; they too come out of the discount figure into a row of their own.
  const benefits = useMemberBenefits({ tabId: tab?.id ?? null, version: discountVersion, enabled: discountAllowed && discountLive && tab !== null });
  // 0445: the court hour a card gift took off this booking (court_fee_remaining already has it off).
  const courtGift = tab && benefits && benefits.tab_id === tab.id ? (benefits.court_gift ?? null) : null;
  const courtGiftName = courtGift
    ? (locale === 'ar' ? courtGift.name_ar || courtGift.name_en : courtGift.name_en || courtGift.name_ar) || tr('ws.loyalty.benefits.courtGiftPlain')
    : '';
  const cardPerksOff = tab && benefits && benefits.tab_id === tab.id && benefits.addons.on_bill_iqd <= tab.discount_iqd - cafeCustomerOff ? benefits.addons.on_bill_iqd : 0;
  const courtNote =
    billDisc?.court && billDisc.court.amount_iqd > 0
      ? tr('ws.discounts.bill.courtNote', { label: discountWords.billLabel(billDisc.court, billDisc.standing?.reason), amount: amount(billDisc.court.amount_iqd) })
      : null;
  // "Remove from this bill" waived their standing discount on this booking or its bill.
  const courtWaived = Boolean(billDisc?.court_waived && billDisc.standing?.court);
  const cafeWaived = Boolean(tab && billDisc?.cafe_waived && billDisc.standing?.cafe);
  const seatsOf = (p: BookingBill['settled_tabs'][number]['payments'][number]) => {
    const nos = paymentSeatNumbers(p);
    return nos.length > 0 ? tr('ws.matches.bill.seats', { list: nos.map((n) => formatNumber(n, locale)).join(tr('ws.matches.bill.listSeparator')) }) : null;
  };
  const history = [
    ...online.map((p) => ({ kind: 'online' as const, at: p.succeeded_at ?? '', p })),
    ...payments.map((p) => ({ kind: 'desk' as const, at: p.created_at, p })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const historyCap = useListCap(history);

  return (
    <Panel title={tr('ws.courtDesk.payment.title')}>
      <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
        {settled && (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
            <MessagePresenter
              tone="success"
              message={
                settled.queued
                  ? tr('ws.courtDesk.payment.queuedToast')
                  : settled.changeIqd > 0
                    ? tr('ws.courtDesk.payment.paidChangeToast', { amount: amount(settled.changeIqd) })
                    : tr('ws.courtDesk.payment.paidToast')
              }
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-2)' }}>
              <Button kind="primary" icon="today" onClick={() => void navigate({ to: '/desk/today' })}>
                {tr('ws.courtDesk.payment.goToToday')}
              </Button>
              <Button icon="repeat" onClick={() => setSettled(null)}>
                {tr('ws.courtDesk.payment.resume')}
              </Button>
            </div>
          </div>
        )}
        <MessagePresenter tone={sentenceTone} icon={sentenceIcon} message={sentenceFor()} />
        {!tab && courtNote && canTakePayment(state) && (
          <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }} data-testid="court-discount-note">
            {courtNote}
          </p>
        )}
        {canTakePayment(state) && (courtWaived || cafeWaived) && (
          <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }} data-testid="discount-waived-note">
            {[courtWaived ? tr('ws.discounts.bill.courtWaived') : null, cafeWaived ? tr('ws.discounts.bill.cafeWaived') : null].filter(Boolean).join(' · ')}
          </p>
        )}
        {playersOwe && <MessagePresenter tone="info" icon="users" message={tr(playersOwe.key, { amount: amount(playersOwe.amount) })} />}
        {dayBlocked && (canTakePayment(state) || state === 'closeBill') && <MessagePresenter tone="refused" icon="lock" message={tr('ws.courtDesk.payment.dayClosed')} />}
        {notice && <MessagePresenter tone="refused" message={notice} />}
        <ErrorText error={paying || confirmClose ? null : error} />
        {/* 0403: also while it owes nothing, so a free hour that covered the fee keeps its Undo. */}
        {tab && (state === 'billOpen' || state === 'closeBill') && !matchBooking && (
          // No promotion apply on the desk's bill: a deal picked in the app is named, not applied here.
          <MemberAttach tabId={tab.id} remainingIqd={Math.min(tab.due_iqd, tab.subtotal_iqd)} benefits={benefits} />
        )}

        {onlinePaid > 0 && (
          <dl style={{ margin: 0 }} data-testid="paid-online">
            {/* The server leaves test payments out of this figure; they show, marked, in the list below. */}
            <BillRow label={tr('ws.courtDesk.payment.paidOnline')} amount={onlinePaid} />
          </dl>
        )}

        {matchRows.length > 0 && (
          <dl style={{ margin: 0, display: 'grid', gap: 'var(--tp-sp-1)' }} data-testid="match-bill-rows">
            {matchRows.map((row) => (
              <BillRow key={row.key} label={tr(row.key)} amount={row.amount} />
            ))}
          </dl>
        )}

        {tab && (
          // A bill reads like a receipt: what each line is, and its amount on
          // the far edge, with the total set apart and what is left to pay last.
          <dl style={{ margin: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
            <BillRow label={tr(onlinePaid > 0 ? 'ws.courtDesk.payment.courtFeeRest' : 'ws.courtDesk.payment.courtFee')} amount={tab.court_iqd} />
            {courtNote && (
              <div data-testid="court-discount-note">
                <dt className="tp-sr-only">{tr('ws.discounts.bill.row')}</dt>
                <dd style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{courtNote}</dd>
              </div>
            )}
            {freeHour && (
              <div data-testid="court-free-hour-note">
                <dt className="tp-sr-only">{tr('ws.loyalty.rewards.title')}</dt>
                <dd style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>
                  {tr('ws.loyalty.redeem.courtRow', { amount: amount(freeHour.amount_iqd) })}
                </dd>
              </div>
            )}
            {courtGift && (
              <div data-testid="court-card-gift-note">
                <dt className="tp-sr-only">{tr('ws.loyalty.benefits.courtGiftPlain')}</dt>
                <dd style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>
                  {tr('ws.loyalty.benefits.courtGift', { name: courtGiftName, amount: amount(courtGift.amount_iqd) })}
                </dd>
              </div>
            )}
            {tab.item_count > 0 && <BillRow label={tr('ws.courtDesk.payment.cafeItems', { count: formatNumber(tab.item_count, locale) })} amount={tab.subtotal_iqd} />}
            {tab.discount_iqd - cafeCustomerOff - cardPerksOff > 0 && (
              <BillRow label={tr('ws.courtDesk.payment.discount')} amount={-(tab.discount_iqd - cafeCustomerOff - cardPerksOff)} />
            )}
            {cardPerksOff > 0 && <BillRow label={tr('ws.loyalty.benefits.billRow')} amount={-cardPerksOff} />}
            {cafeCustomerOff > 0 && billDisc?.cafe && (
              <BillRow label={`${tr('ws.discounts.bill.row')} · ${discountWords.billLabel(billDisc.cafe, billDisc.standing?.reason)}`} amount={-cafeCustomerOff} />
            )}
            {tab.tax_iqd > 0 && <BillRow label={tr('ws.courtDesk.payment.tax')} amount={tab.tax_iqd} />}
            <BillRow label={tr('ws.courtDesk.payment.total')} amount={tab.total_iqd} strong divider />
            {tab.paid_iqd > 0 && <BillRow label={tr('ws.courtDesk.payment.paidSoFar')} amount={tab.paid_iqd} />}
            {tab.paid_iqd > 0 && <BillRow label={tr('ws.courtDesk.payment.due')} amount={tab.due_iqd} strong />}
          </dl>
        )}

        {allowed && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-2)' }}>
            {canTakePayment(state) && (
              <>
                <Button kind="primary" size="lg" icon="banknote" busy={busy && paying === null} disabled={!payable || dayBlocked || busy || settleQueued} disabledReason={settleQueued ? tr('ws.cashier.detail.settleQueued') : tr('ws.courtDesk.payment.dayClosedReason')} onClick={() => void startPayment('cash')}>
                  {tr('ws.courtDesk.payment.cash')}
                </Button>
                <Button size="lg" icon="card" disabled={!payable || dayBlocked || busy || settleQueued} disabledReason={settleQueued ? tr('ws.cashier.detail.settleQueued') : tr('ws.courtDesk.payment.dayClosedReason')} onClick={() => void startPayment('card')}>
                  {tr('ws.courtDesk.payment.card')}
                </Button>
              </>
            )}
            {/* The customer's own price (0342), no PIN: the court fee, and the café items on the bill. */}
            {discountShown && canTakePayment(state) && (
              <Button icon="user" disabled={busy} data-testid="customer-discount-button" onClick={() => setDiscountOpen(true)}>
                {tr('ws.discounts.action')}
              </Button>
            )}
            {state === 'closeBill' && (
              <Button
                kind="primary"
                icon="checkCircle"
                disabled={dayBlocked || busy || closePending}
                disabledReason={closePending ? tr('ws.courtDesk.payment.closeQueued') : tr('ws.courtDesk.payment.dayClosedReason')}
                onClick={() => setConfirmClose(true)}
              >
                {tr('ws.courtDesk.payment.closeBillAction')}
              </Button>
            )}
            {/* DF-16: cafe orders never go on an open match's booking. */}
            {canAddCafeBill(bill) && !matchBooking && (
              <Button icon="plus" disabled={busy} onClick={() => setAddingCafe(true)}>
                {tr('ws.courtDesk.payment.addCafeBill')}
              </Button>
            )}
            {state === 'refundDue' && canOpenTill && tab && (
              <Button icon="receipt" onClick={() => void navigate({ to: '/till', search: { tab: tab.id } as never })}>
                {tr('ws.courtDesk.payment.openTill')}
              </Button>
            )}
          </div>
        )}

        {/* F-30: the desk prints its own receipt, with Print again. */}
        <CourtReceiptPrint bill={bill} receipt={receipt} />

        {history.length > 0 && (
          <section>
            <h3 style={{ fontSize: 'var(--tp-fs-sm)', fontWeight: 700, marginBlockEnd: 'var(--tp-sp-1)' }}>{tr('ws.courtDesk.payment.history')}</h3>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
              {historyCap.shown.map((h) =>
                h.kind === 'desk' ? (
                  <li key={h.p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)', flexWrap: 'wrap', fontSize: 'var(--tp-fs-sm)' }}>
                    <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap', minInlineSize: 0 }}>
                      <bdi style={{ color: 'var(--tp-muted-fg)' }}>
                        {tr('ws.courtDesk.payment.historyRow', {
                          time: formatTime(new Date(h.p.created_at), locale, tz),
                          method: tr(`ws.courtDesk.payment.${paymentMethodKey(h.p.method)}`),
                          name: h.p.recorded_by_name ?? tr('ws.courtDesk.payment.someone'),
                        })}
                      </bdi>
                      {seatsOf(h.p) && <bdi style={{ fontWeight: 600 }}>{seatsOf(h.p)}</bdi>}
                    </span>
                    <Money amount={h.p.amount_iqd} />
                  </li>
                ) : (
                  <li key={h.p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--tp-sp-3)', flexWrap: 'wrap', fontSize: 'var(--tp-fs-sm)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-2)', flexWrap: 'wrap', minInlineSize: 0 }}>
                      {/* A deposit can be days old, so it carries its date as well as its time. */}
                      <bdi style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.courtDesk.payment.historyOnline', { time: formatDateTime(new Date(h.at), locale, tz) })}</bdi>
                      <OnlineRefundBadge state={onlineRefundState(h.p)} refundIqd={h.p.refund_amount_iqd} />
                      {h.p.sandbox && <TestMarker />}
                    </span>
                    <Money amount={h.p.amount_iqd} />
                  </li>
                ),
              )}
            </ul>
            <ViewMore hidden={historyCap.hidden} open={historyCap.open} onToggle={historyCap.toggle} />
          </section>
        )}
      </div>

      {paying && tab && (
        <PaymentPane mode={paying} due={tab.due_iqd} busy={busy} error={error} onCancel={() => { setPaying(null); setError(null); }} onSettle={(m, a, t) => void settle(m, a, t)} />
      )}

      {confirmClose && (
        <Modal
          title={tr('ws.courtDesk.payment.closeBillTitle')}
          dismissible={!busy}
          onClose={() => setConfirmClose(false)}
          size="sm"
          footer={
            <>
              <Button onClick={() => setConfirmClose(false)} disabled={busy}>
                {tr('ws.courtDesk.cafeBill.cancel')}
              </Button>
              <Button kind="primary" busy={busy} onClick={() => void closeBill()}>
                {tr('ws.courtDesk.payment.closeBillAction')}
              </Button>
            </>
          }
        >
          <p>{tr('ws.courtDesk.payment.closeBillBody')}</p>
          <ErrorText error={error} />
        </Modal>
      )}

      {discountOpen && billDisc && <BillDiscountDialog tabId={tab?.id ?? null} reservationId={bill.reservation.id} state={billDisc} onClose={() => setDiscountOpen(false)} />}

      {addingCafe && (
        <AddCafeBillDialog
          reservationId={bill.reservation.id}
          liveTabId={tab?.id ?? null}
          tz={tz}
          onClose={() => setAddingCafe(false)}
          onAdded={() => {
            setAddingCafe(false);
            void onRefetch();
          }}
        />
      )}
    </Panel>
  );
}

const REFUND_BADGE: Record<Exclude<OnlineRefundState, 'none'>, { tone: Tone; key: MessageKey }> = {
  kept: { tone: 'neutral', key: 'ws.courtDesk.payment.onlineKept' },
  pending: { tone: 'warn', key: 'ws.courtDesk.payment.onlineRefundPending' },
  failed: { tone: 'danger', key: 'ws.courtDesk.payment.onlineRefundFailed' },
  refunded: { tone: 'neutral', key: 'ws.courtDesk.payment.onlineRefunded' },
  refundedPart: { tone: 'neutral', key: 'ws.courtDesk.payment.onlineRefundedPart' },
};

/** What became of an online deposit's refund, beside its line in the payments list. */
function OnlineRefundBadge({ state, refundIqd }: { state: OnlineRefundState; refundIqd: number | null }) {
  const { tr, locale } = useLocale();
  if (state === 'none') return null;
  const b = REFUND_BADGE[state];
  return <StatusBadge tone={b.tone} size="sm" label={tr(b.key, { amount: formatIQD(refundIqd ?? 0, locale) })} />;
}

/** A sandbox payment (the app-review account): shown, never mistaken for money. */
function TestMarker() {
  const { tr } = useLocale();
  return <StatusBadge tone="neutral" size="sm" dot={false} label={tr('ws.courtDesk.payment.test')} title={tr('ws.courtDesk.payment.testHint')} />;
}

function BillRow({ label, amount, strong, divider }: { label: string; amount: number; strong?: boolean; divider?: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 'var(--tp-sp-3)',
        paddingBlockStart: divider ? 'var(--tp-sp-1-5)' : undefined,
        marginBlockStart: divider ? 'var(--tp-sp-1)' : undefined,
        borderBlockStart: divider ? '1px solid var(--tp-border)' : undefined,
        fontWeight: strong ? 700 : undefined,
      }}
    >
      <dt style={{ color: strong ? 'var(--tp-fg)' : 'var(--tp-muted-fg)' }}>
        <bdi>{label}</bdi>
      </dt>
      <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
        <Money amount={amount} strong={strong} />
      </dd>
    </div>
  );
}
