/**
 * Day close (spec 06.22) — open-day form, then the close: counted cash and
 * the card terminal batch against server figures, blocked states with the
 * rows that cause them (DAY_OPEN_TABS → the tabs, linked into the till;
 * DAY_UNSYNCED → the queued writes), the discounts / voids / refunds / waste
 * summary with authoriser names, and a client-side CSV of the summary.
 *
 * RPCs: app.open_day (0015), app.close_day (0020), app.reopen_day (0468). Reads: day session (shared
 * QK.day), tabs, v_day_close_summary, v_day_close_adjustments.
 *
 * WHY THIS LAYOUT
 *
 * Closing the day is a short job done in a fixed order, so the left column IS
 * that order: settle the tabs, let the station sync, count the drawer, read
 * the card terminal, close. Each step says whether it is done, the way the
 * Today screen's closing card does, and the close button says which step is
 * still holding it. The previous screen scattered the same job over five
 * panels, printed the open-tabs sentence three times (badge, panel lead,
 * button), started the counted cash at 0 — so a forgotten count closed the
 * day "short by the whole drawer" — and closed without asking.
 *
 * The right column is the day's record: discounts, voids, refunds and waste,
 * each opening those entries in the audit log, then every PIN-authorised
 * adjustment in words ("10% off · whole bill") instead of `discount_percent`.
 *
 * Since the court desk takes payment (0106): the cash and card steps say how
 * much of the day's takings the desk recorded (already inside those figures —
 * the desk keeps its own cash box), an open tab that belongs to a booking also
 * opens that booking, and bookings that were played but never paid are listed
 * above the record as a WARNING. They never hold the close: nothing about them
 * reaches deriveDayCloseState or closeBlock.
 *
 * The daily checklists (0165) follow the same rule: a list with a line nobody
 * ticked on this business day is listed under "Checklists not finished"
 * (app.checklist_day_state), and the close stays open.
 *
 * Till shifts (wave5-addendum §5.2, V10) are a step of their own, the last one
 * before the close: each shift with its difference as a sign word, the cash
 * taken or paid out at a station with no shift open, and one line for refunds
 * made today for earlier days' payments, which the day's expected cash leaves
 * out (TI5) — or, on a day whose refunds are dated by their till shift
 * (C-31, R27; day_close_online.refunds_dated_by_shift), counts in. An open
 * shift is a WARNING, never a block: close_day ends it
 * uncounted, and nothing about shifts reaches deriveDayCloseState or
 * closeBlock. The CSV gains a row per shift.
 *
 * Main cash (0343, Majed 2026-10-16): once the day is closed, "Hand cash to
 * the safe" (HandInToSafe.tsx) moves each drawer box's cash into the safe, one
 * hand-in per box. The same panel sits beside "Open the day" while the last
 * closed day still has a box that took cash and was not handed in.
 *
 * Reopening (0468): a day closed by accident is put back to open from the
 * closed result, or from the message "Open the day" shows when today's day is
 * closed already (ReopenDay.tsx). The count then starts afresh.
 */
import { DayCloseShop, shopDayIsEmpty, useDayCloseShop } from '../shop/DayCloseShop';
import { DayCloseOnline, useDayCloseOnline } from './DayCloseOnline';
import { reservationNameOf } from '../matches/matchLogic';
import { useMatchStates } from '../matches/useMatches';
import { HoldReviewsDetail } from '../holds/HoldStandingPanels';
import { fetchHoldReviews, holdReviewsKey } from '../holds/holdApi';
import { currentBranchId } from '../../lib/venueScope';
import { CheckCard, CheckCardSkeleton, CloseGroup, CloseItem, DetailFrame, FrameRetry, GREEN_TABLE, IconSquare, LineFigure, LineList, LineRow, OpenTabsReview, RecordTile, TileGrid, TileSkeletons } from './DayCloseTiles';
import { HandInToSafe, useDayBoxes } from './HandInToSafe';
import { hasPendingHandIn } from './handInLogic';
import { ReopenDayDialog } from './ReopenDay';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { countPhrase, formatDate, formatIQD, formatNumber, formatTime, formatTimeRange, isolate, type MessageKey } from '@touch/i18n';
import { supabase } from '../../lib/supabase';
import { AppRpcError, appRpc } from '../../lib/appRpc';
import { deviceId } from '../../lib/idem';
import { QK, fetchOpenDay } from '../../lib/queries';
import { sendHeartbeat } from '../../lib/heartbeat';
import { errorCodeToMessageKey } from '../../lib/errors';
import { pickName, useLocale } from '../../lib/i18n';
import { usePermissions, requiredRoleFor } from '../../lib/auth';
import { touch, type QueueRowInfo } from '../../ipc/bridge';
import { AmountPad, Button, ErrorText, Field, Modal, inputStyle } from '../../components/ui';
import { Icon } from '../../components/icons';
import {
  DataTable,
  EmptyState,
  ExportButton,
  MessagePresenter,
  HeadlineFigure,
  Money,
  PageHeader,
  Panel,
  PermissionRefusedNotice,
  StatusBadge,
  type Column,
} from '../../components/kit';
import { MoneyInput, digitsOnly } from '../../components/inputs';
import { useConfirm } from '../../components/ConfirmDialog';
import { downloadWorkbook } from '../analytics/exportTables';
import { dayListKey, isOverdue, type DayStateList } from '../checklists/checklistLogic';
import { auditDrillHref } from '../ops/opsLogic';
import { CardTitle, FigureRow, MARK_FG, RowList } from '../ops/OpsVisuals';
import { fetchShiftList, tillShiftListKey } from '../tillShift/api';
import { DifferenceWords, shiftNotes } from '../tillShift/ShiftRows';
import { outcomeOf, type ListShift, type OutsideRow } from '../tillShift/tillShiftLogic';
import type {
  OPEN_TAB_KINDS} from './dayCloseLogic';
import {
  closeBlock,
  closedDayRefusal,
  crossDayKey,
  dayCloseCsv,
  deriveDayCloseState,
  describeAdjustmentKind,
  knownReason,
  queueErrorCode,
  queueWriteKey,
  tillShiftCsvRows,
  tillShiftRows,
  unfinishedChecklists,
  isMatchUnpaid,
  countOpenTabKinds,
  onlineGroupTitleKey,
  onlineIsEmpty,
  onlineMoneyOf,
  unpaidMatchLabel,
  unpaidPlayedRows,
  unpaidSeats,
  varianceMagnitude,
  varianceSign,
  type CloseResult,
  type DayAdjustmentRow,
  isFirstLoad,
  type DayCloseState,
  type DaySummaryRow,
  type TillShiftDay,
  type UnpaidPlayedBooking,
  QUEUE_STATE_GROUPS,
  countQueueStates,
  queueStateGroup,
} from './dayCloseLogic';
import { PIN_MAX, PIN_MIN } from '../../lib/pinRules';

interface OpenTabRow {
  id: string;
  status: string;
  label: string | null;
  /** Set when the tab is a booking's bill — the court desk can take it from the booking. */
  reservation_id: string | null;
  table: { table_number: string } | null;
  /** `guest_id` so a match booking's literal name reads "Open match" in the screen's language. */
  reservation: { guest_id?: string | null; guest_name: string | null } | null;
}

interface LastCloseRow {
  /** The day the "Hand cash to the safe" panel offers, while its cash is not all in the safe. */
  day_session_id: string;
  business_date: string;
  cash_variance_iqd: number | null;
}

/** The close's screens, in order. */
type Stage = 'check' | 'cash' | 'card' | 'close';
const STAGES = ['check', 'cash', 'card', 'close'] as const satisfies readonly Stage[];

/** The right column's tiles that open a dialog (the day-record figures open the audit log instead). */
type Detail = 'unpaid' | 'checklists' | 'holds' | 'shop' | 'online' | 'adjustments' | 'sync' | 'shifts';


type Tr = ReturnType<typeof useLocale>['tr'];
type Locale = ReturnType<typeof useLocale>['locale'];

const SUMMARY_COLUMNS =
  'day_session_id, business_date, status, opening_float_iqd, cash_payments_iqd, card_payments_iqd, ' +
  'cash_expected_iqd, cash_counted_iqd, cash_variance_iqd, card_expected_iqd, card_terminal_batch_iqd, ' +
  'discounts_iqd, adjustment_count, authorizer_names, voided_lines_iqd, voided_line_count, refunds_iqd, refund_count, waste_cost_iqd, ' +
  'desk_cash_iqd, desk_card_iqd';

/** Counted cash ceiling: 999,999,999,999 IQD — twelve digits, past any real drawer. */
const MAX_COUNTED_IQD = 999_999_999_999;

const STATE_TONE: Partial<Record<DayCloseState, 'success' | 'danger' | 'warn' | 'neutral'>> = {
  ready: 'success',
  busy: 'success',
  blockedByOpenTabs: 'danger',
  blockedByUnsyncedQueue: 'warn',
  closed: 'neutral',
};

const showDate = (iso: string, locale: Locale) => formatDate(new Date(`${iso}T00:00:00`), locale);

/** The last closed day (['dayLastClose']): read beside the open-day form and by the hand-in panel there. */
async function fetchLastClose(): Promise<LastCloseRow | null> {
  const { data, error } = await supabase
    .from('v_day_close_summary')
    .select('day_session_id, business_date, cash_variance_iqd')
    .eq('status', 'closed')
    .order('closed_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as unknown as LastCloseRow | null;
}

/** Day close draws its cards white (`tp-white-cards`, GlobalStyles): the trial before the whole app. */
export function DayClose() {
  return (
    <div className="tp-white-cards">
      <DayCloseBody />
    </div>
  );
}

function DayCloseBody() {
  const { tr, locale } = useLocale();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const can = usePermissions();
  const [openingFloat, setOpeningFloat] = useState(0);
  // Null until the manager enters a count: 0 is a real count, "not counted" is not.
  const [countedCash, setCountedCash] = useState<number | null>(null);
  const [cardBatch, setCardBatch] = useState<number | null>(null);
  // The close is four screens: check the blockers (open tabs, unsynced queue),
  // count the cash, enter the card total, close. The blockers had shared the
  // cash screen, and twenty open tabs pushed the count several screens down
  // (Majed 2026-12-07): they now have their own first screen, and the tabs
  // themselves open in a dialog.
  const [stage, setStage] = useState<Stage>('check');
  const [reviewOpen, setReviewOpen] = useState(false);
  // Which of the right column's tiles is open in a dialog.
  const [detail, setDetail] = useState<Detail | null>(null);
  const closeDetail = () => setDetail(null);
  const [showFigures, setShowFigures] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [closeResult, setCloseResult] = useState<CloseResult | null>(null);
  // Last night's count, batch and notes must not carry into the next day: a
  // till left on this screen showed step 3 done before anything was counted.
  function startNextDay() {
    setCloseResult(null);
    setCountedCash(null);
    setCardBatch(null);
    setNotes('');
    setStage('check');
    setShowFigures(false);
  }
  // The business date (ISO) whose reopen dialog is up.
  const [reopening, setReopening] = useState<string | null>(null);

  // Identical query to the till's — same key, same shape, deliberately shared.
  const dayQ = useQuery({ queryKey: QK.day, queryFn: fetchOpenDay });
  const day = dayQ.data ?? null;
  const daySessionId = closeResult?.day_session_id ?? day?.id ?? null;

  const openTabsQ = useQuery({
    queryKey: ['dayOpenTabs', day?.id],
    queryFn: async () => {
      const { data, error: err } = await supabase
        .from('tabs')
        .select('id, status, label, reservation_id, table:cafe_tables(table_number), reservation:reservations!tabs_reservation_id_fkey(guest_id, guest_name)')
        .eq('day_session_id', day?.id ?? '')
        .in('status', ['open', 'awaiting_payment']);
      if (err) throw err;
      return data as unknown as OpenTabRow[];
    },
    enabled: Boolean(day),
    refetchInterval: 30_000,
  });

  // Played, not paid (0106): a warning list for the open day. Never a block.
  const unpaidQ = useQuery({
    queryKey: ['unpaidPlayedBookings', day?.id],
    enabled: Boolean(day),
    refetchInterval: 60_000,
    queryFn: async () => unpaidPlayedRows(await appRpc<unknown>('unpaid_played_bookings', { p_day_session_id: day?.id ?? null })),
  });

  // Daily checklists still open on this business day (0165): a warning list.
  // The cache holds the RPC's payload as returned, so the checklists card on
  // /protocols can share the key.
  const checklistsQ = useQuery({
    queryKey: QK.checklistDayState.date(day?.business_date ?? ''),
    enabled: Boolean(day),
    refetchInterval: 60_000,
    queryFn: () => appRpc<unknown>('checklist_day_state', { p_business_date: day?.business_date ?? null }),
  });

  // Day summary (v_day_close_summary, 0020): cash / card payments so far while
  // the day is open; the reconciliation columns once it is closed.
  const summaryQ = useQuery({
    queryKey: ['dayCloseSummary', daySessionId],
    enabled: Boolean(daySessionId),
    queryFn: async (): Promise<DaySummaryRow | null> => {
      const { data, error: err } = await supabase
        .from('v_day_close_summary')
        .select(SUMMARY_COLUMNS)
        .eq('day_session_id', daySessionId ?? '')
        .maybeSingle();
      if (err) throw err;
      return data as unknown as DaySummaryRow | null;
    },
  });

  // Till shifts (wave5-addendum §5.2): the open day's, else the latest day's
  // (app.till_shift_list with no dates), narrowed to the day on screen.
  const shiftsQ = useQuery({
    queryKey: tillShiftListKey({}),
    queryFn: () => fetchShiftList(),
    enabled: Boolean(daySessionId),
    refetchInterval: 30_000,
  });
  const shiftDay = tillShiftRows(shiftsQ.data, daySessionId);
  // C-31 (coaching operator.md §5.18.1): whether this day dates its refunds by
  // their till shift, which decides the cross-day sentence. The same read as
  // the "Money outside the drawer" card, so it is fetched once.
  const onlineQ = useDayCloseOnline(day?.id ?? null, Boolean(day));
  const refundsDatedByShift = onlineQ.data?.refunds_dated_by_shift ?? null;
  // The tiles' figures: the shop's day and the guests waiting for a hold
  // review, the same reads (same keys) as the cards those tiles open.
  const shopQ = useDayCloseShop();
  const holdBranch = currentBranchId();
  const holdsQ = useQuery({
    queryKey: holdReviewsKey(holdBranch),
    queryFn: () => fetchHoldReviews(holdBranch),
    refetchInterval: 60_000,
  });

  // Main cash (0343): the closed day's drawer boxes, so "Open the next day"
  // steps back while there is still cash to hand to the safe, and the last
  // closed day beside the open-day form, whose hand-in may still be waiting.
  const closedBoxesQ = useDayBoxes(can.closeDay ? (closeResult?.day_session_id ?? null) : null);
  const handInPending = hasPendingHandIn(closedBoxesQ.data);
  const lastCloseQ = useQuery({
    queryKey: ['dayLastClose'],
    queryFn: fetchLastClose,
    enabled: dayQ.isSuccess && !day && !closeResult,
  });
  const lastClosedDayId = lastCloseQ.data?.day_session_id ?? null;

  const adjustmentsQ = useQuery({
    queryKey: ['dayCloseAdjustments', daySessionId],
    enabled: Boolean(daySessionId),
    queryFn: async (): Promise<DayAdjustmentRow[]> => {
      const { data, error: err } = await supabase
        .from('v_day_close_adjustments')
        .select('adjustment_id, tab_id, order_item_id, kind, value, amount_iqd, reason_code, created_at, applied_by_name, authorized_by_name')
        .eq('day_session_id', daySessionId ?? '')
        .order('created_at', { ascending: false });
      if (err) throw err;
      return (data ?? []) as unknown as DayAdjustmentRow[];
    },
  });

  // Client-side pre-check of the durable queue: the server refuses close_day
  // while the heartbeat reports unsynced writes (DAY_UNSYNCED, 0020) — this
  // shows WHICH rows are blocking instead of a bare error code. Browser mode
  // has no queue and returns [].
  const [queueRows, setQueueRows] = useState<QueueRowInfo[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      touch
        .getQueueRows()
        .then((rows) => {
          if (!cancelled) setQueueRows(rows);
        })
        .catch(() => {});
    };
    load();
    const unsubscribe = touch.onQueueUpdate(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // A conflict (409) or failed (deterministic 4xx) row is terminal: the worker
  // will never retry it, so left alone it holds day close shut forever — which
  // is exactly what happened on 2026-09-07 (ITEM_UNAVAILABLE + ALREADY_PAID on
  // an offline till). A manager checks the tab at the till, then dismisses the
  // row behind the same PIN gate as Quit: verify_manager_pin server-side when
  // online, the offline cache in main otherwise (touch:resolve-queue-row
  // re-checks). The row is kept as 'resolved' with who and when.
  const [dismissing, setDismissing] = useState<QueueRowInfo | null>(null);
  const [dismissPin, setDismissPin] = useState('');
  const [dismissError, setDismissError] = useState<unknown>(null);
  const [dismissBusy, setDismissBusy] = useState(false);

  function closeDismiss() {
    setDismissing(null);
    setDismissPin('');
    setDismissError(null);
  }

  async function dismissRow() {
    if (!dismissing) return;
    setDismissBusy(true);
    setDismissError(null);
    try {
      try {
        // verify_manager_pin RETURNS null for a wrong PIN (it raises only for a
        // lockout or a non-staff caller). Treating that null as success cached the
        // wrong PIN as observed and the shell's cache check then passed it: any
        // PIN opened this gate while online. Refuse here, before the cache learns it.
        const authorizer = await appRpc<string | null>('verify_manager_pin', {
          p_pin: dismissPin,
          p_device_id: touch.getStation().stationId,
        });
        if (authorizer === null) throw new AppRpcError('PIN_INVALID', 'PIN_INVALID');
        touch.pinObserved(dismissPin, authorizer);
      } catch (e) {
        // Offline: fall through to the cache check in main. A server REFUSAL
        // (PIN_INVALID / PIN_LOCKED) still surfaces.
        if (e instanceof AppRpcError && e.code !== 'UNKNOWN') throw e;
      }
      const res = await touch.resolveQueueRow({ idempotencyKey: dismissing.idempotencyKey, pin: dismissPin });
      if (!('ok' in res)) throw new Error(res.error);
      if (!res.ok) {
        if (res.error === 'pin not recognised') throw new AppRpcError('PIN_INVALID', res.error);
        throw new AppRpcError('QUEUE_ROW_NOT_RESOLVABLE', res.error);
      }
      setQueueRows(await touch.getQueueRows());
      closeDismiss();
    } catch (e) {
      setDismissError(e);
    } finally {
      setDismissBusy(false);
    }
  }

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: QK.day });
    void queryClient.invalidateQueries({ queryKey: ['dayOpenTabs'] });
    void queryClient.invalidateQueries({ queryKey: ['dayCloseSummary'] });
    void queryClient.invalidateQueries({ queryKey: ['dayCloseAdjustments'] });
    void queryClient.invalidateQueries({ queryKey: ['unpaidPlayedBookings'] });
    void queryClient.invalidateQueries({ queryKey: ['holdReviews'] });
    void queryClient.invalidateQueries({ queryKey: QK.checklistDayState.all });
    void queryClient.invalidateQueries({ queryKey: ['dayLastClose'] });
    void queryClient.invalidateQueries({ queryKey: ['tabs'] });
  }

  async function openDay() {
    setBusy(true);
    setError(null);
    try {
      await appRpc('open_day', { p_opening_float_iqd: openingFloat, p_device_id: deviceId() });
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function dayReopened() {
    setReopening(null);
    setError(null);
    startNextDay();
    refresh();
  }

  async function closeDay() {
    if (countedCash === null || !day) return;
    // Closing stops the till until someone reopens it, so it is confirmed with the
    // two figures the manager typed, where a slipped digit is still visible.
    const ok = await confirm({
      title: tr('ws.manager.dayClose.confirmTitle', { date: showDate(day.business_date, locale) }),
      body: tr('ws.manager.dayClose.confirmBody', {
        cash: formatIQD(countedCash, locale),
        card: cardBatch !== null ? formatIQD(cardBatch, locale) : tr('ws.manager.dayClose.notEntered'),
      }),
      confirmLabel: tr('ws.manager.dayClose.closeBtn'),
      kind: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      // close_day reads this station's LAST heartbeat (0020: DAY_UNSYNCED when
      // queue_depth > 0). The beat runs every 10s, so a row dismissed seconds
      // ago is still on the server as blocking — send a fresh beat with the
      // depth as it is now. Best effort: if it fails, close_day is the judge.
      try {
        const station = touch.getStation();
        await sendHeartbeat(station.stationId, station.mode === 'till', queueRows.length, station.appVersion);
      } catch {
        // The close below reports its own refusal.
      }
      const res = await appRpc<CloseResult>('close_day', {
        p_cash_counted_iqd: countedCash,
        // A batch of 0 is a reading (a cash-only night), not "not entered".
        p_card_batch_iqd: cardBatch,
        p_notes: notes || null,
        p_device_id: deviceId(),
      });
      setCloseResult(res);
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const openTabs = openTabsQ.data ?? [];
  const summary = summaryQ.data ?? null;
  const adjustments = adjustmentsQ.data ?? [];
  const state = deriveDayCloseState({
    dayLoaded: dayQ.isSuccess || dayQ.isError,
    dayOpen: Boolean(day),
    openTabCount: openTabs.length,
    queuedCount: queueRows.length,
    busy,
    closed: closeResult !== null,
    error,
  });

  const joinNames = (names: readonly string[]) => names.join(locale === 'ar' ? '، ' : ', ');

  function exportCsv() {
    const csvKey = (k: string) => tr(`ws.manager.dayClose.csv.${k}` as MessageKey);
    const bundle = dayCloseCsv(
      {
        tabFigures: csvKey('tabFigures'),
        figure: csvKey('figure'),
        value: csvKey('value'),
        count: csvKey('count'),
        authorisers: csvKey('authorisers'),
        note: csvKey('note'),
        partOf: csvKey('partOf'),
        cashExpected: tr('ws.manager.dayClose.cashExpected'),
        cashCounted: tr('ws.manager.dayClose.cashCounted'),
        variance: tr('ws.manager.dayClose.difference'),
        cardExpected: tr('ws.manager.dayClose.cardExpected'),
        cardBatch: tr('ws.manager.dayClose.cardBatchShort'),
        discounts: tr('ws.manager.dayClose.discounts'),
        voids: tr('ws.manager.dayClose.voids'),
        refunds: tr('ws.manager.dayClose.refunds'),
        waste: tr('ws.manager.dayClose.waste'),
        openingFloat: tr('ws.manager.dayClose.openingFloat'),
        cashPayments: tr('ws.manager.dayClose.cashPayments'),
        cardPayments: tr('ws.manager.dayClose.cardPayments'),
        deskCash: tr('ws.manager.dayClose.deskCash'),
        deskCard: tr('ws.manager.dayClose.deskCard'),
        adjustments: csvKey('adjustments'),
        date: csvKey('date'),
        time: csvKey('time'),
        what: csvKey('what'),
        appliesTo: csvKey('appliesTo'),
        reason: csvKey('reason'),
        amount: csvKey('amount'),
        appliedBy: csvKey('appliedBy'),
        authorisedBy: csvKey('authorisedBy'),
        tab: csvKey('tab'),
      },
      closeResult,
      summary,
      adjustments,
      joinNames,
      // The same words the adjustments table on this screen shows, one per column.
      {
        what: (a) => adjustmentKindWords(a, tr),
        scope: (a) => (a.order_item_id ? tr('ws.manager.dayClose.scopeItem') : tr('ws.manager.dayClose.scopeBill')),
        reason: (a) => reasonWords(a.reason_code, tr),
      },
      tillShiftCsvRows(shiftDay, {
        shift: (name, station) => tr('ws.tillShift.dayClose.csv.shift', { name, station }),
        shiftOpen: (name, station) => tr('ws.tillShift.dayClose.csv.shiftOpen', { name, station }),
        shiftByDay: (name, station) => tr('ws.tillShift.dayClose.csv.shiftByDay', { name, station }),
        outsideIn: (station) => tr('ws.tillShift.dayClose.csv.outsideIn', { station }),
        outsideOut: (station) => tr('ws.tillShift.dayClose.csv.outsideOut', { station }),
        crossDay: tr('ws.tillShift.dayClose.csv.crossDay'),
        noStation: tr('ws.tillShift.row.noStation'),
      }),
    );
    const date = closeResult?.business_date ?? day?.business_date ?? 'day';
    downloadWorkbook(`day-close-${date}`, locale, bundle);
  }

  // ---------------------------------------------------------------- loading
  if (state === 'loading') {
    return (
      <div>
        <PageHeader title={tr('ws.manager.dayClose.title')} />
        <Panel>
          <p style={{ color: 'var(--tp-muted-fg)' }}>{tr('common.loading')}</p>
        </Panel>
      </div>
    );
  }

  const reopenDialog = reopening && (
    <ReopenDayDialog date={showDate(reopening, locale)} onClose={() => setReopening(null)} onDone={dayReopened} />
  );

  // ------------------------------------------------------------- no open day
  if (state === 'noOpenDay') {
    const closedDay = closedDayRefusal(error);
    return (
      <div>
        <PageHeader title={tr('ws.manager.dayClose.openDayTitle')} subtitle={tr('ws.manager.dayClose.openDayLead')} />
        <ErrorText error={dayQ.error} />
        <div style={{ display: 'flex', gap: 'var(--tp-sp-4)', flexWrap: 'wrap', alignItems: 'start' }}>
          <Panel style={{ flex: '0 1 28rem', minInlineSize: 0 }}>
            <Field label={tr('ws.manager.dayClose.openingFloatInput')}>
              <input
                style={{ ...inputStyle, textAlign: 'end', fontSize: 'var(--tp-fs-xl)' }}
                dir="ltr"
                inputMode="numeric"
                // The AmountPad below is this field's touch keyboard.
                data-osk="off"
                value={openingFloat}
                onChange={(e) => setOpeningFloat(Number(digitsOnly(e.target.value)) || 0)}
              />
            </Field>
            <div style={{ display: 'flex', justifyContent: 'center', marginBlockEnd: 'var(--tp-sp-2-5)' }}>
              <AmountPad value={openingFloat} onChange={setOpeningFloat} onConfirm={() => void openDay()} disabled={busy} />
            </div>
            {closedDay ? (
              <div data-testid="day-already-closed" style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start', marginBlockEnd: 'var(--tp-sp-3)' }}>
                <MessagePresenter
                  tone="error"
                  message={
                    closedDay.nextAt
                      ? tr('ws.manager.dayClose.reopen.closedMessage', { date: showDate(closedDay.date, locale), time: formatTime(closedDay.nextAt, locale) })
                      : tr('ws.manager.dayClose.reopen.closedNoTime', { date: showDate(closedDay.date, locale) })
                  }
                />
                <Button icon="refresh" disabled={!can.closeDay} onClick={() => setReopening(closedDay.date)}>
                  {tr('ws.manager.dayClose.reopen.button')}
                </Button>
              </div>
            ) : (
              <ErrorText error={error} />
            )}
            {!can.closeDay && <PermissionRefusedNotice action={tr('ws.manager.dayClose.openDayBtn')} requiredRole={requiredRoleFor('closeDay')} style={{ marginBlockEnd: 'var(--tp-sp-2)' }} />}
            <Button kind="primary" size="lg" icon="sun" busy={busy} disabled={!can.closeDay} onClick={() => void openDay()}>
              {tr('ws.manager.dayClose.openDayBtn')}
            </Button>
          </Panel>
          <div style={{ display: 'grid', gap: 'var(--tp-sp-4)', flex: '0 1 30rem', minInlineSize: 0 }}>
            <LastClose />
            {can.closeDay && lastClosedDayId && <HandInToSafe mode="pending" daySessionId={lastClosedDayId} />}
          </div>
        </div>
        {reopenDialog}
      </div>
    );
  }

  const businessDate = closeResult?.business_date ?? day?.business_date ?? null;
  const block = closeBlock(state, countedCash);
  const stateTone = STATE_TONE[state];

  // The tiles: a section shows when it has something, or when its read failed
  // (its dialog then holds the retry), as the cards did.
  const unpaidRows = unpaidQ.data ?? [];
  const unpaidOwed = unpaidRows.reduce((sum, r) => sum + r.remaining_iqd, 0);
  const unfinished = unfinishedChecklists(checklistsQ.data);
  const holdRows = holdsQ.data ?? [];
  const showUnpaid = unpaidRows.length > 0 || unpaidQ.error != null;
  const showChecklists = unfinished.length > 0 || checklistsQ.error != null;
  const showHolds = holdRows.length > 0 || holdsQ.error != null;
  const attentionCount = unpaidRows.length + unfinished.length + holdRows.length;
  const showShop = shopQ.isError || !shopDayIsEmpty(shopQ.data);
  const online = onlineQ.data && !onlineIsEmpty(onlineQ.data) ? onlineQ.data : null;
  const onlineGroups = online ? onlineMoneyOf(online).map((g) => g.id) : [];
  // The money tiles: online and matches (everything but lessons and the
  // left-out test payments), and lessons on their own.
  const showOnline = (onlineQ.isError && !onlineQ.data) || onlineGroups.some((g) => g !== 'lessons' && g !== 'sandbox');
  const showLessons = onlineGroups.includes('lessons');
  // Until every read the cards draw from has answered once, the cards are
  // skeletons, so the page arrives whole rather than card by card.
  const firstLoad = isFirstLoad([dayQ, openTabsQ, summaryQ, unpaidQ, checklistsQ, holdsQ, shopQ, onlineQ, adjustmentsQ]);
  const linesLeft = unfinished.reduce((sum, l) => sum + Math.max(0, l.total - l.done), 0);
  // On the Check step: "Bookings 8 · Café tables 6" on one line, "Other tabs 6" under it.
  const tabCounts = countOpenTabKinds(openTabs);
  const tabKindText = (k: (typeof OPEN_TAB_KINDS)[number]) => `${tr(`ws.manager.dayClose.review.kinds.${k}`)} ${formatNumber(tabCounts[k], locale)}`;
  const tabKindLines = [
    (['booking', 'table'] as const).filter((k) => tabCounts[k] > 0).map(tabKindText).join(' · '),
    tabCounts.other > 0 ? tabKindText('other') : '',
  ].filter((line) => line !== '');
  // "Waiting to send 1 · Refused 1" on the sync card.
  const queueCounts = countQueueStates(queueRows);
  const queueKinds = QUEUE_STATE_GROUPS.filter((g) => queueCounts[g] > 0)
    .map((g) => `${tr(`ws.manager.dayClose.check.syncStates.${g}`)} ${formatNumber(queueCounts[g], locale)}`)
    .join(' · ');

  // The subtitle is the business day itself — which day, since when, with what
  // float — rather than a description of the screen.
  const subtitle = day
    ? tr('ws.manager.dayClose.subtitle', {
        date: showDate(day.business_date, locale),
        time: formatTime(new Date(day.opened_at), locale),
        float: formatIQD(day.opening_float_iqd, locale),
      })
    : undefined;

  return (
    <div>
      <PageHeader
        title={tr('ws.manager.dayClose.title')}
        subtitle={subtitle && <bdi>{subtitle}</bdi>}
        actions={<ExportButton onExport={exportCsv} disabled={!summary && !closeResult} scope={tr('ws.manager.dayClose.export')} />}
      />

      {/* The day's record, full width above the close and what needs a look (Majed 2026-12-08). */}
      <div style={{ marginBlockEnd: 'var(--tp-sp-4)' }}>
        <DaySummary
          loading={firstLoad}
          summary={summary}
          error={summaryQ.error}
          joinNames={joinNames}
          adjustmentCount={adjustments.length}
          onOpenAdjustments={() => setDetail('adjustments')}
        />
      </div>

      <div style={{ display: 'grid', gap: 'var(--tp-sp-4)', gridTemplateColumns: 'repeat(auto-fit, minmax(24rem, 1fr))', alignItems: 'start' }}>
        {/* ------------------------------------------------ the close itself */}
        {closeResult && businessDate ? (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-4)', minInlineSize: 0 }}>
            <ClosedResult result={closeResult} businessDate={businessDate} onNextDay={startNextDay} onReopen={can.closeDay ? () => setReopening(businessDate) : undefined} quietNextDay={handInPending} />
            {/* Main cash (0343): each drawer box hands its cash to the safe, once. */}
            {can.closeDay && <HandInToSafe mode="closed" daySessionId={closeResult.day_session_id} />}
          </div>
        ) : (
          <Panel
            title={<CardTitle icon="sun">{tr('ws.manager.dayClose.stepsTitle')}</CardTitle>}
            actions={stateTone && state !== 'closed' ? <StatusBadge tone={stateTone} label={tr(`ws.manager.dayClose.state.${state === 'busy' ? 'ready' : (state as 'ready' | 'blockedByOpenTabs' | 'blockedByUnsyncedQueue')}`)} /> : undefined}
          >
            <div style={{ display: 'grid', gap: 'var(--tp-sp-4)' }}>
              <StageProgress
                stage={STAGES.indexOf(stage) + 1}
                labels={STAGES.map((st) => tr(`ws.manager.dayClose.stage.${st}`))}
              />

              {/* ----------------------------------------------- 1 · check */}
              {/* Two cards, as the agreed mock-up draws them: the open tabs (red
                  while any is open) and the sync (amber while anything waits),
                  each green once clear. The tabs open in a dialog. */}
              {stage === 'check' && (
                <>
                  {/* Side by side (Majed 2026-12-08), stacked when the column is too narrow for two. */}
                  <div
                    data-testid={!firstLoad && openTabs.length === 0 && queueRows.length === 0 ? 'day-close-checks-clear' : undefined}
                    style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 1fr))', gap: 'var(--tp-sp-2-5)', alignItems: 'stretch' }}
                  >
                    {firstLoad ? (
                      <>
                        <CheckCardSkeleton />
                        <CheckCardSkeleton />
                      </>
                    ) : (
                      <>
                        <CheckCard
                          tone={openTabs.length > 0 ? 'danger' : 'ok'}
                          icon={openTabs.length > 0 ? 'receipt' : 'check'}
                          label={tr('ws.manager.dayClose.review.title')}
                          testId="day-close-check-tabs"
                          title={countPhrase('ws.manager.dayClose.check.tabsOpen', openTabs.length, locale)}
                          sub={openTabs.length > 0 ? <span data-testid="day-close-tab-kinds" style={{ display: 'grid' }}>
                                {tabKindLines.map((line) => (
                                  <span key={line}>{line}</span>
                                ))}
                              </span> : tr('ws.manager.dayClose.check.tabsClear')}
                          action={
                            openTabs.length > 0 ? (
                              // Just "Review" on the card (Majed 2026-12-08); its name still says what it opens.
                              <Button kind="primary" aria-label={tr('ws.manager.dayClose.review.open')} onClick={() => setReviewOpen(true)}>
                                {tr('ws.manager.dayClose.review.button')}
                              </Button>
                            ) : undefined
                          }
                        />
                        <CheckCard
                          tone={queueRows.length > 0 ? 'warn' : 'ok'}
                          icon={queueRows.length > 0 ? 'refresh' : 'check'}
                          label={tr('ws.manager.dayClose.check.syncLabel')}
                          testId="day-close-check-sync"
                          title={countPhrase('ws.manager.dayClose.check.syncWaiting', queueRows.length, locale)}
                          sub={queueRows.length > 0 ? <span data-testid="day-close-queue-kinds">{queueKinds}</span> : tr('ws.manager.dayClose.check.syncClear')}
                          action={
                            queueRows.length > 0 ? (
                              // The rows and what to do about them live in the pop-up (Saeed's Figma, 2026-12-08).
                              <Button kind="primary" aria-label={tr('ws.manager.dayClose.check.syncDetailsOpen')} onClick={() => setDetail('sync')}>
                                {tr('ws.manager.dayClose.check.syncDetails')}
                              </Button>
                            ) : undefined
                          }
                        />
                      </>
                    )}
                  </div>
                  <StageFooter>
                    {/* Never held here: the cash can be counted while a tab is
                        still being settled. The close button names the block. */}
                    <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
                      {openTabs.length > 0 || queueRows.length > 0 ? tr('ws.manager.dayClose.check.cashFirst') : null}
                    </span>
                    <Button kind="primary" size="lg" onClick={() => setStage('cash')}>
                      {tr('ws.manager.dayClose.next')}
                    </Button>
                  </StageFooter>
                </>
              )}

              {/* ------------------------------------------------ 2 · cash */}
              {stage === 'cash' && (
                <>
                  <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
                    <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
                      <Button size="sm" kind="ghost" aria-expanded={showFigures} onClick={() => setShowFigures((v) => !v)}>
                        {tr(showFigures ? 'ws.manager.dayClose.hideFigures' : 'ws.manager.dayClose.showFigures')}
                      </Button>
                      {showFigures && (
                        <div style={{ inlineSize: '100%' }}>
                          <RowList chevrons={false}>
                            <FigureRow label={tr('ws.manager.dayClose.openingFloat')} value={<Money amount={day?.opening_float_iqd ?? summary?.opening_float_iqd} />} />
                            <FigureRow label={tr('ws.manager.dayClose.cashPayments')} value={<Money amount={summary?.cash_payments_iqd} />} />
                            {summary?.desk_cash_iqd != null && (
                              <FigureRow label={tr('ws.manager.dayClose.deskCash')} hint={tr('ws.manager.dayClose.deskCashHint')} value={<Money amount={summary.desk_cash_iqd} />} />
                            )}
                          </RowList>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--tp-sp-4)', flexWrap: 'wrap', alignItems: 'start' }}>
                      <Field label={tr('ws.manager.dayClose.countedCash')} hint={tr('ws.manager.dayClose.countedHint')} style={{ flex: '1 1 13rem', minInlineSize: 0, marginBlockEnd: 0 }}>
                        <MoneyInput
                          value={countedCash}
                          onChange={setCountedCash}
                          allowEmpty
                          max={MAX_COUNTED_IQD}
                          disabled={busy}
                          besidePad
                          style={{ fontSize: 'var(--tp-fs-xl)' }}
                        />
                      </Field>
                      <AmountPad nullable value={countedCash} onChange={setCountedCash} max={MAX_COUNTED_IQD} disabled={busy} />
                    </div>
                  </div>
                  <StageFooter>
                    <Button onClick={() => setStage('check')}>{tr('ws.manager.dayClose.back')}</Button>
                    <Button
                      kind="primary"
                      size="lg"
                      disabled={countedCash === null}
                      disabledReason={countedCash === null ? tr('ws.manager.dayClose.block.noCount') : undefined}
                      onClick={() => setStage('card')}
                    >
                      {tr('ws.manager.dayClose.next')}
                    </Button>
                  </StageFooter>
                </>
              )}

              {/* ------------------------------------------------ 3 · card */}
              {stage === 'card' && (
                <>
                  <RowList chevrons={false}>
                    <FigureRow label={tr('ws.manager.dayClose.cardPayments')} value={<Money amount={summary?.card_payments_iqd} />} />
                    {summary?.desk_card_iqd != null && (
                      <FigureRow label={tr('ws.manager.dayClose.deskCard')} hint={tr('ws.manager.dayClose.deskCardHint')} value={<Money amount={summary.desk_card_iqd} />} />
                    )}
                  </RowList>
                  <Field label={tr('ws.manager.dayClose.cardBatch')} hint={tr('ws.manager.dayClose.cardBatchHint')} style={{ marginBlockEnd: 0 }}>
                    <MoneyInput value={cardBatch} onChange={setCardBatch} allowEmpty disabled={busy} />
                  </Field>
                  <StageFooter>
                    <Button onClick={() => setStage('cash')}>{tr('ws.manager.dayClose.back')}</Button>
                    <Button kind="primary" size="lg" onClick={() => setStage('close')}>
                      {tr('ws.manager.dayClose.next')}
                    </Button>
                  </StageFooter>
                </>
              )}

              {/* ----------------------------------------------- 4 · close */}
              {stage === 'close' && (
                <>
                  {/* Sorted by what each thing means for the close (Saeed
                      2026-12-09, option C): what holds it, what to check first,
                      and what is there for the record. Till shifts (wave5-addendum
                      §5.2) are warnings only, never a block; their full rows
                      open in a pop-up. */}
                  <CloseChecks
                    openTabCount={openTabs.length}
                    tabKindLines={tabKindLines}
                    queueCount={queueRows.length}
                    queueKinds={queueKinds}
                    countedCash={countedCash}
                    cardBatch={cardBatch}
                    openingFloat={day?.opening_float_iqd ?? summary?.opening_float_iqd ?? null}
                    cashPayments={summary?.cash_payments_iqd ?? null}
                    cardPayments={summary?.card_payments_iqd ?? null}
                    shiftDay={shiftDay}
                    shiftsLoaded={shiftsQ.data !== undefined}
                    shiftsError={shiftsQ.isError ? shiftsQ.error : null}
                    refundsDatedByShift={refundsDatedByShift}
                    onRetryShifts={() => void shiftsQ.refetch()}
                    onReviewTabs={() => setReviewOpen(true)}
                    onSyncDetails={() => setDetail('sync')}
                    onShifts={() => setDetail('shifts')}
                    onStage={setStage}
                  />
                  <Field label={tr('ws.manager.dayClose.notes')} hint={tr('ws.manager.dayClose.notesHint')} style={{ marginBlockEnd: 0 }}>
                    <input style={inputStyle} value={notes} disabled={busy} onChange={(e) => setNotes(e.target.value)} />
                  </Field>
                  <ErrorText error={error} style={{ marginBlock: 0 }} />
                  {!can.closeDay && <PermissionRefusedNotice action={tr('ws.manager.dayClose.closeBtn')} requiredRole={requiredRoleFor('closeDay')} />}
                  <StageFooter>
                    <Button disabled={busy} onClick={() => setStage('card')}>
                      {tr('ws.manager.dayClose.back')}
                    </Button>
                    <Button
                      kind={block === null ? 'danger' : 'default'}
                      size="lg"
                      icon="lock"
                      busy={busy}
                      disabled={!can.closeDay || block !== null}
                      // One reason, naming what holds the close.
                      disabledReason={block ? tr(`ws.manager.dayClose.block.${block}`) : undefined}
                      onClick={() => void closeDay()}
                    >
                      {tr('ws.manager.dayClose.closeBtn')}
                    </Button>
                  </StageFooter>
                </>
              )}
            </div>
          </Panel>
        )}

        {/* ---------------------------------- what needs a look, other money */}
        {/* Rows of tiles (Majed 2026-12-07): what asks for a look and the money
            outside the drawer; each opens its full card in a dialog. The day's
            record sits above both columns. None of it reaches
            deriveDayCloseState or closeBlock. Nothing to show, no column: the
            close takes the width. */}
        {!closeResult && (firstLoad || showUnpaid || showChecklists || showHolds || showShop || showOnline || showLessons) && (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-4)', minInlineSize: 0 }}>
          {firstLoad && (
            <Panel data-testid="day-close-tiles-loading">
              <TileSkeletons count={3} />
            </Panel>
          )}
          {!firstLoad && !closeResult && (showUnpaid || showChecklists || showHolds) && (
            <Panel
              title={tr('ws.manager.dayClose.record.attention')}
              actions={attentionCount > 0 ? <StatusBadge tone="warn" label={tr('ws.manager.dayClose.record.attentionBadge', { count: formatNumber(attentionCount, locale) })} /> : undefined}
              data-testid="day-close-attention"
            >
              <TileGrid>
                {showUnpaid && (
                  <RecordTile
                    tone="warn"
                    testId="day-close-tile-unpaid"
                    label={tr('ws.manager.dayClose.record.tiles.unpaid')}
                    value={unpaidRows.length > 0 ? formatNumber(unpaidRows.length, locale) : '—'}
                    hint={unpaidRows.length > 0 ? <Money amount={unpaidOwed} unit={false} /> : undefined}
                    onOpen={() => setDetail('unpaid')}
                  />
                )}
                {showChecklists && (
                  <RecordTile
                    tone="warn"
                    testId="day-close-tile-checklists"
                    label={tr('ws.manager.dayClose.record.tiles.checklists')}
                    value={unfinished.length > 0 ? formatNumber(unfinished.length, locale) : '—'}
                    hint={unfinished.length > 0 ? countPhrase('ws.manager.dayClose.record.linesLeft', linesLeft, locale) : undefined}
                    onOpen={() => setDetail('checklists')}
                  />
                )}
                {showHolds && (
                  <RecordTile
                    tone="warn"
                    testId="day-close-tile-holds"
                    label={tr('ws.manager.dayClose.record.tiles.holds')}
                    value={holdRows.length > 0 ? formatNumber(holdRows.length, locale) : '—'}
                    hint={holdRows.length > 0 ? tr('ws.manager.dayClose.record.reviewHint') : undefined}
                    onOpen={() => setDetail('holds')}
                  />
                )}
              </TileGrid>
            </Panel>
          )}
          {!firstLoad && !closeResult && (showShop || showOnline || showLessons) && (
            <Panel title={tr('ws.manager.dayClose.record.otherMoney')} data-testid="day-close-other-money">
              <TileGrid>
                {/* Touch Shop's own money and drawer (0246). */}
                {showShop && (
                  <RecordTile
                    testId="day-close-tile-shop"
                    label={tr('ws.manager.dayClose.record.tiles.shop')}
                    value={shopQ.data ? <Money amount={Number(shopQ.data.net_iqd)} unit={false} /> : '—'}
                    hint={shopQ.data ? tr('ws.shop.dayClose.net') : undefined}
                    onOpen={() => setDetail('shop')}
                  />
                )}
                {/* Online deposits, match tickets and open matches (0265): information only. */}
                {showOnline && (
                  <RecordTile
                    testId="day-close-tile-online"
                    label={tr('ws.manager.dayClose.record.tiles.online')}
                    value={online ? <Money amount={online.deposits.received_iqd ?? 0} unit={false} /> : '—'}
                    hint={
                      online
                        ? (online.matches.owed_iqd ?? 0) > 0
                          ? tr('ws.manager.dayClose.record.owedTotal', { amount: formatIQD(online.matches.owed_iqd ?? 0, locale) })
                          : onlineMoneyOf(online)
                              .filter((g) => g.id !== 'lessons')
                              .map((g) => tr(onlineGroupTitleKey(g.id)))
                              .join(' · ')
                        : undefined
                    }
                    onOpen={() => setDetail('online')}
                  />
                )}
                {/* The day's lesson money (0288): information only, in the same card. */}
                {showLessons && online?.lessons && (
                  <RecordTile
                    testId="day-close-tile-lessons"
                    label={tr('ws.manager.dayClose.record.tiles.lessons')}
                    value={<Money amount={(online.lessons.desk_paid_iqd ?? 0) + (online.lessons.online_received_iqd ?? 0)} unit={false} />}
                    hint={tr('ws.manager.dayClose.record.toCoaches', { amount: formatIQD(online.lessons.owed_to_coaches_iqd ?? 0, locale) })}
                    onOpen={() => setDetail('online')}
                  />
                )}
              </TileGrid>
            </Panel>
          )}
        </div>
        )}
      </div>

      {reopenDialog}
      {reviewOpen && <OpenTabsReview tabs={openTabs} nameOf={(t) => tabName(t, tr)} onClose={() => setReviewOpen(false)} />}

      {/* Each tile's pop-up, all in one frame (Majed 2026-12-07, "Day close pop-up options" A). */}
      {detail === 'unpaid' && (
        <UnpaidPlayed
          rows={unpaidRows}
          error={unpaidQ.error}
          onRetry={() => void unpaidQ.refetch()}
          onOpenBooking={(id) => void navigate({ to: '/desk/bookings/$id', params: { id } })}
          onClose={closeDetail}
        />
      )}
      {detail === 'checklists' && <ChecklistsOpen lists={unfinished} error={checklistsQ.error} onRetry={() => void checklistsQ.refetch()} onClose={closeDetail} />}
      {detail === 'holds' && <HoldReviewsDetail onClose={closeDetail} />}
      {detail === 'shop' && <DayCloseShop onClose={closeDetail} />}
      {detail === 'online' && <DayCloseOnline daySessionId={day?.id ?? null} onClose={closeDetail} />}
      {detail === 'adjustments' && (
        <DetailFrame
          title={tr('ws.manager.dayClose.adjustmentsTitle')}
          onClose={closeDetail}
          testId="day-close-adjustments"
          table={adjustments.length > 0}
          badge={adjustments.length > 0 ? <StatusBadge tone="neutral" label={formatNumber(adjustments.length, locale)} /> : undefined}
          figures={
            adjustments.length > 0
              ? [
                  { label: tr('ws.manager.dayClose.frame.entries'), value: formatNumber(adjustments.length, locale) },
                  { label: tr('ws.manager.dayClose.frame.total'), value: <Money amount={adjustments.reduce((sum, a) => sum + a.amount_iqd, 0)} unit={false} /> },
                  ...((summary?.authorizer_names ?? []).length > 0 ? [{ label: tr('ws.manager.dayClose.frame.authorisedBy'), value: <bdi>{joinNames(summary?.authorizer_names ?? [])}</bdi> }] : []),
                ]
              : undefined
          }
          note={adjustments.length > 0 ? tr('ws.manager.dayClose.adjustmentsLead') : undefined}
        >
          {adjustments.length === 0 ? (
            <EmptyState compact kind="nothingToDo" icon="shield" title={tr('ws.manager.dayClose.noAdjustments')} />
          ) : (
            <>
              <ErrorText error={adjustmentsQ.error} />
              <div style={{ ...GREEN_TABLE, flex: '0 1 auto', minBlockSize: 0, display: 'flex', flexDirection: 'column' }}>
                <DataTable<DayAdjustmentRow> fill dense rows={adjustments} rowKey={(a) => a.adjustment_id} columns={adjustmentColumns(tr, locale)} aria-label={tr('ws.manager.dayClose.adjustmentsTitle')} />
              </div>
            </>
          )}
        </DetailFrame>
      )}

      {/* Cashier shifts in full: each shift, the money taken outside a shift, the cross-day refunds. */}
      {detail === 'shifts' && (
        <ShiftsDetail day={shiftDay} refundsDatedByShift={refundsDatedByShift} error={shiftsQ.isError ? shiftsQ.error : null} onRetry={() => void shiftsQ.refetch()} onClose={closeDetail} />
      )}

      {detail === 'sync' && (
        <DetailFrame
          title={tr('ws.manager.dayClose.check.syncLabel')}
          onClose={closeDetail}
          testId="day-close-sync"
          badge={queueRows.length > 0 ? <StatusBadge tone="warn" label={tr('ws.manager.dayClose.check.syncBadge', { count: formatNumber(queueRows.length, locale) })} /> : undefined}
          note={queueRows.length > 0 ? tr('op.dayClose.unsyncedHint') : undefined}
        >
          {queueRows.length === 0 ? (
            <EmptyState compact kind="nothingToDo" icon="check" title={tr('ws.manager.dayClose.check.syncAllDone')} />
          ) : (
            <LineList testId="day-close-queue">
              {queueRows.map((row) => (
                <QueueRow
                  key={row.seq}
                  row={row}
                  canDismiss={can.closeDay}
                  onDismiss={() => {
                    setDismissError(null);
                    setDismissPin('');
                    setDismissing(row);
                  }}
                />
              ))}
            </LineList>
          )}
        </DetailFrame>
      )}

      {dismissing && (
        <Modal
          title={tr('op.dayClose.dismissTitle')}
          size="sm"
          onClose={closeDismiss}
          footer={
            <>
              <Button onClick={closeDismiss} disabled={dismissBusy}>{tr('common.cancel')}</Button>
              <Button kind="danger" busy={dismissBusy} disabled={dismissPin.length < PIN_MIN} onClick={() => void dismissRow()}>
                {tr('op.dayClose.dismissRow')}
              </Button>
            </>
          }
        >
          <p style={{ fontSize: 'var(--tp-fs-sm)', marginBlockStart: 0 }}>{tr('op.dayClose.dismissLead')}</p>
          <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
            {tr(`ws.manager.dayClose.writes.${queueWriteKey(dismissing.mutationType)}`)} · {tr(`op.queue.state.${dismissing.state}`)}
          </p>
          <Field label={tr('op.common.pin')}>
            <input
              style={inputStyle}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
              autoFocus
              value={dismissPin}
              maxLength={PIN_MAX}
              onChange={(e) => setDismissPin(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          <ErrorText error={dismissError} />
        </Modal>
      )}
    </div>
  );
}

/** Route alias for the spec name. */
export const DayCloseScreen = DayClose;

/** The close screens as a row of labels: done ones ticked, the current one underlined. */
function StageProgress({ stage, labels }: { stage: number; labels: readonly string[] }) {
  const { locale } = useLocale();
  return (
    <ol aria-label={labels.join(' / ')} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))`, gap: 'var(--tp-sp-2)' }}>
      {labels.map((label, i) => {
        const n = i + 1;
        const done = n < stage;
        const current = n === stage;
        return (
          <li
            key={label}
            aria-current={current ? 'step' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--tp-sp-2)',
              minInlineSize: 0,
              paddingBlockEnd: 'var(--tp-sp-2)',
              borderBlockEnd: `3px solid ${done ? 'var(--tp-success-mark)' : current ? 'var(--tp-accent)' : 'var(--tp-surface-3)'}`,
              fontSize: 'var(--tp-fs-sm)',
              fontWeight: 600,
              color: current ? 'var(--tp-fg)' : done ? 'var(--tp-success-fg)' : 'var(--tp-muted-fg)',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                flex: 'none',
                display: 'grid',
                placeItems: 'center',
                inlineSize: '1.5rem',
                blockSize: '1.5rem',
                borderRadius: '999px',
                fontSize: 'var(--tp-fs-xs)',
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                background: current ? 'var(--tp-accent)' : done ? 'var(--tp-success-soft)' : 'var(--tp-surface-3)',
                color: current ? 'var(--tp-accent-contrast)' : done ? 'var(--tp-success-fg)' : 'var(--tp-muted-fg)',
              }}
            >
              {done ? <Icon name="check" size={14} /> : formatNumber(n, locale)}
            </span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Back on one side, the way on on the other, under a rule. */
function StageFooter({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 'var(--tp-sp-3)',
        flexWrap: 'wrap',
        paddingBlockStart: 'var(--tp-sp-4)',
        borderBlockStart: '1px solid var(--tp-border)',
      }}
    >
      {children}
    </div>
  );
}

function tabName(t: OpenTabRow, tr: Tr): string {
  if (t.table) return tr('ws.manager.dayClose.tabTable', { number: t.table.table_number });
  return reservationNameOf(t.reservation, tr) ?? t.label ?? tr('ws.manager.dayClose.tabUnnamed');
}

/** One write this station has not synced: what it was, where it is, and — if it never will — the way out. */
function QueueRow({ row, canDismiss, onDismiss }: { row: QueueRowInfo; canDismiss: boolean; onDismiss: () => void }) {
  const { tr } = useLocale();
  const code = queueErrorCode(row.lastError);
  const refused = queueStateGroup(row.state) === 'refused';
  const errorKey = code ? errorCodeToMessageKey(code) : null;
  return (
    <LineRow
      main={tr(`ws.manager.dayClose.writes.${queueWriteKey(row.mutationType)}`)}
      sub={
        <span data-queue-row style={{ color: refused ? MARK_FG.danger : undefined }}>
          {tr(`op.queue.state.${row.state}`)}
          {refused && errorKey && errorKey !== 'errors.generic' ? ` — ${tr(errorKey)}` : ''}
        </span>
      }
      end={
        refused ? (
          <Button size="sm" kind="soft" icon="x" disabled={!canDismiss} onClick={onDismiss}>
            {tr('op.dayClose.dismissRow')}
          </Button>
        ) : undefined
      }
    />
  );
}

/**
 * Bookings played on this business day whose court fee was never taken. A
 * warning in the warn tone, not a block: the close stays open (decided
 * 2026-09-17 — refusing it would hold the whole venue's day for one guest who
 * left). Nothing to list, nothing rendered.
 */
function UnpaidPlayed({
  rows,
  error,
  onRetry,
  onOpenBooking,
  onClose,
}: {
  rows: readonly UnpaidPlayedBooking[];
  error: unknown;
  onRetry: () => void;
  onOpenBooking: (reservationId: string) => void;
  onClose: () => void;
}) {
  const { tr, locale } = useLocale();
  // A match row is named by its desk state's label (operator.md §5.18): the
  // booking itself carries only the literal 'Open match'.
  const matchIds = useMemo(() => rows.filter(isMatchUnpaid).map((r) => r.reservation_id), [rows]);
  const statesQ = useMatchStates(matchIds);
  const owed = rows.reduce((sum, r) => sum + r.remaining_iqd, 0);
  return (
    <DetailFrame
      title={tr('ws.manager.dayClose.unpaid.title')}
      onClose={onClose}
      testId="day-close-unpaid"
      badge={rows.length > 0 ? <StatusBadge tone="warn" label={tr('ws.manager.dayClose.unpaid.badge', { count: formatNumber(rows.length, locale) })} /> : undefined}
      figures={
        rows.length > 0
          ? [
              { label: tr('ws.manager.dayClose.frame.bookings'), value: formatNumber(rows.length, locale) },
              { label: tr('ws.manager.dayClose.frame.owed'), value: <Money amount={owed} unit={false} />, tone: 'warn' },
            ]
          : undefined
      }
      note={tr('ws.manager.dayClose.unpaid.lead')}
    >
      {rows.length === 0 ? (
        <FrameRetry error={error} onRetry={onRetry} />
      ) : (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
          <LineList>
            {rows.map((r) => {
              const court =
                r.court_name_en && r.court_name_ar ? pickName(locale, { name_en: r.court_name_en, name_ar: r.court_name_ar }) : (r.court_name_en ?? r.court_name_ar ?? '');
              // Open matches (operator.md §5.18): "Open match · {label}" and the seats still owing.
              const isMatch = isMatchUnpaid(r);
              const matchLabel = isMatch ? unpaidMatchLabel(statesQ.data?.[r.reservation_id]) : null;
              const title = isMatch
                ? matchLabel
                  ? tr('ws.matches.dayClose.unpaidMatch', { label: isolate(matchLabel) })
                  : tr('ws.matches.common.openMatch')
                : (r.guest_name ?? tr('ws.manager.dayClose.unpaid.noName'));
              const seats = isMatch ? unpaidSeats(r) : [];
              return (
                <LineRow
                  key={r.reservation_id}
                  main={<bdi>{title}</bdi>}
                  sub={
                    <>
                      <bdi>
                        {formatTime(new Date(r.start_at), locale)}
                        {court ? ` · ${court}` : ''}
                      </bdi>
                      {seats.map((seat) => (
                        <span key={seat.seat_no} style={{ display: 'block' }}>
                          {tr('ws.matches.dayClose.seatOwing', {
                            seat: formatNumber(seat.seat_no, locale),
                            name: isolate(seat.label?.trim() || tr('ws.matches.common.deskPlayer', { seat: formatNumber(seat.seat_no, locale) })),
                            amount: formatIQD(seat.owed_iqd, locale),
                          })}
                        </span>
                      ))}
                    </>
                  }
                  end={
                    <>
                      <LineFigure tone="warn">
                        <Money amount={r.remaining_iqd} unit={false} />
                      </LineFigure>
                      <IconSquare icon="calendar" label={`${tr('ws.manager.dayClose.openBooking')}: ${title}`} onClick={() => onOpenBooking(r.reservation_id)} />
                    </>
                  }
                />
              );
            })}
          </LineList>
          <ErrorText error={error} style={{ marginBlock: 0 }} />
        </div>
      )}
    </DetailFrame>
  );
}

/** How many stations the "outside a shift" line names before "+N". */
const OUTSIDE_STATIONS_SHOWN = 3;

/**
 * The Close step's body (Saeed 2026-12-09, "Close the day — step 4 options"
 * C): three groups sorted by what each thing means for the close.
 *
 * - Holds the close: open tabs and writes waiting to sync, the two things
 *   closeBlock names. Each has its button (Review tabs, See details).
 * - Check before you close: a card total not entered, a shift that closed
 *   short or over, a shift still open (closing the day ends it uncounted), a
 *   shift list that could not be read. None of them holds the close.
 * - For the record: the cash counted, the card total, the shifts all closed,
 *   the stations that took money outside a shift, the cross-day refunds.
 *
 * The old step said "All closed" in green over a shift that was short; here a
 * short shift is its own amber line. The figures are the server's: nothing
 * here adds money up. The expected cash is not shown because the server works
 * it out only when the day closes.
 */
function CloseChecks({
  openTabCount,
  tabKindLines,
  queueCount,
  queueKinds,
  countedCash,
  cardBatch,
  openingFloat,
  cashPayments,
  cardPayments,
  shiftDay,
  shiftsLoaded,
  shiftsError,
  refundsDatedByShift,
  onRetryShifts,
  onReviewTabs,
  onSyncDetails,
  onShifts,
  onStage,
}: {
  openTabCount: number;
  tabKindLines: readonly string[];
  queueCount: number;
  queueKinds: string;
  countedCash: number | null;
  cardBatch: number | null;
  openingFloat: number | null;
  cashPayments: number | null;
  cardPayments: number | null;
  shiftDay: TillShiftDay;
  shiftsLoaded: boolean;
  shiftsError: unknown;
  refundsDatedByShift: boolean | null;
  onRetryShifts: () => void;
  onReviewTabs: () => void;
  onSyncDetails: () => void;
  onShifts: () => void;
  onStage: (stage: Stage) => void;
}) {
  const { tr, locale } = useLocale();
  const money = (n: number) => formatIQD(n, locale);
  const k = (key: string) => `ws.manager.dayClose.closeStep.${key}` as MessageKey;
  const small = (label: string, onClick: () => void, aria?: string, primary = false) => (
    <Button size="sm" kind={primary ? 'primary' : 'default'} aria-label={aria} onClick={onClick}>
      {label}
    </Button>
  );
  const shiftsLabel = tr('ws.manager.dayClose.closeStep.shiftDetails');

  const holds: ReactNode[] = [];
  if (openTabCount > 0) {
    holds.push(
      <CloseItem
        key="tabs"
        tone="danger"
        testId="day-close-holds-tabs"
        main={countPhrase('ws.manager.dayClose.check.tabsOpen', openTabCount, locale)}
        sub={tabKindLines.length > 0 ? tabKindLines.join(' · ') : undefined}
        action={small(tr(k('reviewTabs')), onReviewTabs, tr('ws.manager.dayClose.review.open'), true)}
      />,
    );
  }
  if (queueCount > 0) {
    holds.push(
      <CloseItem
        key="sync"
        tone="danger"
        testId="day-close-holds-sync"
        main={countPhrase('ws.manager.dayClose.check.syncWaiting', queueCount, locale)}
        sub={queueKinds}
        action={small(tr('ws.manager.dayClose.check.syncDetails'), onSyncDetails, tr('ws.manager.dayClose.check.syncDetailsOpen'))}
      />,
    );
  }

  const checks: ReactNode[] = [];
  if (cardBatch === null) {
    checks.push(
      <CloseItem
        key="card"
        tone="warn"
        testId="day-close-check-card"
        main={tr(k('cardMissing'))}
        sub={cardPayments != null ? tr(k('cardPayments'), { amount: money(cardPayments) }) : undefined}
        action={small(tr(k('enter')), () => onStage('card'), tr(k('enterAria')))}
      />,
    );
  }
  if (shiftsError != null) {
    checks.push(
      <CloseItem
        key="shifts-error"
        tone="warn"
        testId="day-close-check-shifts-error"
        main={tr(k('shiftsUnread'))}
        sub={<ErrorText error={shiftsError} style={{ marginBlock: 0 }} />}
        action={small(tr('ws.tillShift.dayClose.retry'), onRetryShifts)}
      />,
    );
  }
  for (const s of shiftDay.shifts) {
    const station = isolate(s.station_id);
    const name = isolate(s.staff_name);
    if (s.closed_at === null) {
      checks.push(
        <CloseItem key={s.id} tone="warn" main={tr(k('shiftOpen'), { name })} sub={tr(k('shiftOpenSub'), { station })} action={small(tr(k('open')), onShifts, shiftsLabel)} />,
      );
      continue;
    }
    const o = outcomeOf(s.cash_variance_iqd);
    if (!o || o.sign === 'exact') continue;
    const sub = [
      tr(k('shiftSub'), { station, counted: money(s.cash_counted_iqd ?? 0), expected: money(s.cash_expected_iqd) }),
      s.closed_via === 'manager_pin' && s.authorized_by_name ? tr('ws.tillShift.row.byManager', { name: isolate(s.authorized_by_name) }) : null,
    ].filter((p): p is string => p !== null);
    checks.push(
      <CloseItem
        key={s.id}
        tone="warn"
        main={tr(o.sign === 'short' ? k('shiftShort') : k('shiftOver'), { name, amount: money(o.magnitude) })}
        sub={sub.join(' · ')}
        action={small(tr(k('open')), onShifts, shiftsLabel)}
      />,
    );
  }

  const record: ReactNode[] = [];
  record.push(
    <CloseItem
      key="cash"
      tone="ok"
      testId="day-close-record-cash"
      main={tr(k('cashCounted'), { amount: countedCash === null ? '—' : money(countedCash) })}
      sub={openingFloat != null && cashPayments != null ? tr(k('cashSub'), { float: money(openingFloat), cash: money(cashPayments) }) : undefined}
      action={small(tr(k('recount')), () => onStage('cash'), tr(k('recountAria')))}
    />,
  );
  if (cardBatch !== null) {
    record.push(
      <CloseItem
        key="card"
        tone="ok"
        main={tr(k('cardEntered'), { amount: money(cardBatch) })}
        sub={cardPayments != null ? tr(k('cardPayments'), { amount: money(cardPayments) }) : undefined}
        action={small(tr(k('edit')), () => onStage('card'), tr(k('enterAria')))}
      />,
    );
  }
  if (shiftsLoaded && shiftsError == null) {
    if (shiftDay.shifts.length === 0) {
      record.push(<CloseItem key="shifts" tone="ok" main={tr('ws.tillShift.dayClose.none')} />);
    } else if (shiftDay.openCount === 0) {
      record.push(
        <CloseItem
          key="shifts"
          tone="ok"
          main={tr(k('shiftsClosed'))}
          sub={countPhrase('ws.manager.dayClose.closeStep.shiftCount', shiftDay.shifts.length, locale)}
          action={small(tr(k('open')), onShifts, shiftsLabel)}
        />,
      );
    }
  }
  if (shiftDay.outside.length > 0) {
    const names = shiftDay.outside.map((o) => o.station_id ?? tr('ws.tillShift.row.noStation'));
    const shown = names.slice(0, OUTSIDE_STATIONS_SHOWN).map(isolate).join(', ');
    const more = names.length - OUTSIDE_STATIONS_SHOWN;
    record.push(
      <CloseItem
        key="outside"
        tone="ok"
        testId="day-close-record-outside"
        main={countPhrase('ws.manager.dayClose.closeStep.outside', names.length, locale)}
        // The stations on one line, what happens to that money on the next (Saeed 2026-12-09).
        sub={
          <span style={{ display: 'grid' }}>
            <span>{more > 0 ? tr(k('outsideSubMore'), { stations: shown, count: formatNumber(more, locale) }) : tr(k('outsideSub'), { stations: shown })}</span>
            <span>{tr(k('outsideNote'))}</span>
          </span>
        }
        action={small(tr(k('seeStations')), onShifts, shiftsLabel)}
      />,
    );
  }
  if (shiftDay.earlierDaysCashRefundsIqd !== 0) {
    record.push(<CloseItem key="cross" tone="ok" main={tr(crossDayKey(refundsDatedByShift), { amount: money(shiftDay.earlierDaysCashRefundsIqd) })} />);
  }

  return (
    <div data-testid="day-close-close-checks" style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
      {holds.length > 0 && (
        <CloseGroup tone="danger" title={tr(k('holds'))} testId="day-close-group-holds">
          {holds}
        </CloseGroup>
      )}
      {checks.length > 0 && (
        <CloseGroup tone="warn" title={tr(k('check'))} testId="day-close-group-check">
          {checks}
        </CloseGroup>
      )}
      <CloseGroup tone="ok" title={tr(k('record'))} testId="day-close-group-record">
        {record}
      </CloseGroup>
    </div>
  );
}

/**
 * The till shifts in full (wave5-addendum §5.2), the Close step's pop-up, in
 * the day close's shared frame: the counts fixed at the top, then the shifts
 * and the stations that took money outside a shift as two tables (the frame
 * has the width the staff shift report has, so the figures line up in
 * columns instead of a grey card per row). The cross-day refunds sentence is
 * the footer's note. Nothing here holds the close.
 */
function ShiftsDetail({
  day,
  refundsDatedByShift,
  error,
  onRetry,
  onClose,
}: {
  day: TillShiftDay;
  /** day_close_online's `refunds_dated_by_shift` (C-31): which cross-day sentence is true. */
  refundsDatedByShift: boolean | null;
  error: unknown;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { tr, locale } = useLocale();
  const money = (n: number) => formatIQD(n, locale);
  const k = (key: string) => `ws.manager.dayClose.closeStep.${key}` as MessageKey;
  const empty = error == null && day.shifts.length === 0 && day.outside.length === 0 && day.earlierDaysCashRefundsIqd === 0;
  const notMatching = day.shifts.filter((s) => {
    const o = s.closed_at === null ? null : outcomeOf(s.cash_variance_iqd);
    return o != null && o.sign !== 'exact';
  }).length;
  // The counts as the Day close page's headline tiles (Saeed 2026-12-09), amber while they ask for a look.
  const tiles = empty ? null : (
    <TileGrid>
      <HeadlineFigure label={tr(k('figShifts'))} value={formatNumber(day.shifts.length, locale)} data-testid="day-close-shifts-fig-shifts" />
      <HeadlineFigure label={tr(k('figOpen'))} value={formatNumber(day.openCount, locale)} tone={day.openCount > 0 ? 'warn' : 'neutral'} />
      <HeadlineFigure label={tr(k('figNotMatching'))} value={formatNumber(notMatching, locale)} tone={notMatching > 0 ? 'warn' : 'neutral'} />
      <HeadlineFigure label={tr(k('figStations'))} value={formatNumber(day.outside.length, locale)} />
    </TileGrid>
  );
  // The two sections' names, big, bold and in the page's ink (Saeed 2026-12-09).
  const heading = { margin: 0, fontSize: 'var(--tp-fs-lg)', fontWeight: 700, color: 'var(--tp-fg)' } as const;
  const shiftColumns: Column<ListShift>[] = [
    {
      key: 'who',
      header: tr(k('colCashier')),
      render: (s) => {
        const notes = shiftNotes(tr, locale, s);
        return (
          <span style={{ display: 'grid' }}>
            <bdi style={{ fontWeight: 600 }}>{s.staff_name}</bdi>
            {notes.length > 0 && <bdi style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{notes.join(' · ')}</bdi>}
          </span>
        );
      },
    },
    { key: 'station', header: tr(k('colStation')), render: (s) => <bdi>{s.station_id}</bdi> },
    {
      key: 'when',
      header: tr(k('colTime')),
      render: (s) => (
        <bdi style={{ whiteSpace: 'nowrap' }}>
          {s.closed_at === null ? tr('ws.tillShift.drawer.since', { time: formatTime(new Date(s.opened_at), locale) }) : formatTimeRange(new Date(s.opened_at), new Date(s.closed_at), locale)}
        </bdi>
      ),
    },
    { key: 'float', header: tr('ws.tillShift.figures.float'), numeric: true, render: (s) => <Money amount={s.opening_float_iqd} /> },
    { key: 'expected', header: tr(k('colExpected')), numeric: true, render: (s) => <Money amount={s.cash_expected_iqd} /> },
    { key: 'counted', header: tr('ws.tillShift.figures.counted'), numeric: true, render: (s) => (s.cash_counted_iqd === null ? '—' : <Money amount={s.cash_counted_iqd} />) },
    {
      key: 'difference',
      header: tr('ws.tillShift.figures.difference'),
      align: 'end',
      render: (s) =>
        s.closed_at === null ? (
          <StatusBadge size="sm" tone="info" label={tr('ws.tillShift.row.open')} />
        ) : s.closed_via === 'day_close' ? (
          <span style={{ color: MARK_FG.warn, fontWeight: 600 }}>{tr('ws.tillShift.row.endedWithDay')}</span>
        ) : (
          <DifferenceWords variance={s.cash_variance_iqd} />
        ),
    },
  ];
  const outsideColumns: Column<OutsideRow>[] = [
    { key: 'station', header: tr(k('colStation')), render: (o) => <bdi style={{ fontWeight: 600 }}>{o.station_id ?? tr('ws.tillShift.row.noStation')}</bdi> },
    { key: 'cashIn', header: tr('ws.tillShift.figures.cashIn'), numeric: true, render: (o) => (o.cash_payments_iqd === 0 ? '—' : <Money amount={o.cash_payments_iqd} />) },
    { key: 'cashOut', header: tr('ws.tillShift.figures.cashOut'), numeric: true, render: (o) => (o.cash_refunds_iqd === 0 ? '—' : <Money amount={o.cash_refunds_iqd} />) },
    { key: 'card', header: tr('ws.tillShift.figures.card'), numeric: true, render: (o) => (o.card_payments_iqd === 0 ? '—' : <Money amount={o.card_payments_iqd} />) },
  ];
  return (
    <DetailFrame
      title={tr('ws.tillShift.dayClose.title')}
      onClose={onClose}
      badge={day.openCount > 0 ? <StatusBadge tone="warn" label={tr('ws.tillShift.dayClose.openLeft', { count: formatNumber(day.openCount, locale) })} /> : undefined}
      top={tiles ?? undefined}
      note={day.earlierDaysCashRefundsIqd !== 0 ? tr(crossDayKey(refundsDatedByShift), { amount: money(day.earlierDaysCashRefundsIqd) }) : undefined}
    >
      {empty ? (
        <EmptyState compact kind="nothingToDo" icon="check" title={tr('ws.tillShift.dayClose.none')} />
      ) : (
        <div data-testid="day-close-shifts" style={{ display: 'grid', gap: 'var(--tp-sp-4)', alignContent: 'start' }}>
          {error != null && <FrameRetry error={error} onRetry={onRetry} />}
          {day.shifts.length > 0 && (
            <section aria-label={tr(k('figShifts'))} data-testid="day-close-shifts-table" style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
              <h3 style={heading}>{tr(k('figShifts'))}</h3>
              {day.openCount > 0 && <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-warn-fg)' }}>{tr('ws.tillShift.dayClose.openHint')}</p>}
              <div style={GREEN_TABLE}>
                <DataTable<ListShift> dense rows={day.shifts} rowKey={(s) => s.id} columns={shiftColumns} aria-label={tr('ws.tillShift.dayClose.title')} />
              </div>
            </section>
          )}
          {day.outside.length > 0 && (
            <section aria-label={tr('ws.tillShift.dayClose.outsideTitle')} data-testid="day-close-outside-table" style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
              <h3 style={heading}>{tr('ws.tillShift.dayClose.outsideTitle')}</h3>
              <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr('ws.tillShift.dayClose.outsideLead')}</p>
              <div style={GREEN_TABLE}>
                <DataTable<OutsideRow>
                  dense
                  rows={day.outside}
                  rowKey={(o) => `${o.day_session_id}:${o.station_id ?? ''}`}
                  columns={outsideColumns}
                  aria-label={tr('ws.tillShift.dayClose.outsideTitle')}
                />
              </div>
            </section>
          )}
          {day.earlierDaysCashRefundsIqd !== 0 && day.shifts.length === 0 && day.outside.length === 0 && (
            <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr(crossDayKey(refundsDatedByShift), { amount: money(day.earlierDaysCashRefundsIqd) })}</p>
          )}
        </div>
      )}
    </DetailFrame>
  );
}

/** How many of a list's open lines are named before "+N more": the list is a reminder, not the checklist. */
const OPEN_LINES_SHOWN = 3;

/**
 * The daily lists that still have a line nobody ticked. A warning in the warn
 * tone, never a block (plan §7.3): the staff tick them on their phones, and a
 * forgotten tick must not hold the venue's day. Nothing to list, nothing
 * rendered.
 */
function ChecklistsOpen({ lists, error, onRetry, onClose }: { lists: readonly DayStateList[]; error: unknown; onRetry: () => void; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const left = lists.reduce((sum, l) => sum + Math.max(0, l.total - l.done), 0);
  return (
    <DetailFrame
      title={tr('ws.supplies.dayClose.title')}
      onClose={onClose}
      testId="day-close-checklists"
      badge={lists.length > 0 ? <StatusBadge tone="warn" label={tr('ws.supplies.dayClose.badge', { count: formatNumber(lists.length, locale) })} /> : undefined}
      figures={
        lists.length > 0
          ? [
              { label: tr('ws.manager.dayClose.frame.lists'), value: formatNumber(lists.length, locale) },
              { label: tr('ws.manager.dayClose.frame.linesLeft'), value: formatNumber(left, locale), tone: 'warn' },
            ]
          : undefined
      }
      note={tr('ws.supplies.dayClose.lead')}
    >
      {lists.length === 0 ? (
        <FrameRetry error={error} onRetry={onRetry} />
      ) : (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
          <LineList>
            {lists.map((l) => {
              const shown = l.open_items.slice(0, OPEN_LINES_SHOWN);
              const more = l.open_items.length - shown.length;
              return (
                <LineRow
                  key={dayListKey(l)}
                  // The list's name, then whose copy it is (a person, else the role).
                  main={tr('ws.supplies.dayClose.list', {
                    name: isolate(pickName(locale, l) || tr(`work.checklist.slot.${l.slot}`)),
                    who: isolate(l.assignee_name ?? (l.role ? tr(`op.roles.${l.role}`) : '—')),
                  })}
                  sub={
                    <>
                      <bdi>{shown.map((i) => (locale === 'ar' ? i.text_ar : i.text_en)).join(locale === 'ar' ? '، ' : ', ')}</bdi>
                      {more > 0 ? ` ${tr('ws.supplies.dayClose.more', { count: formatNumber(more, locale) })}` : ''}
                    </>
                  }
                  end={
                    <>
                      {/* Overdue is a flag, still a warning: it never holds the close. */}
                      {isOverdue(l) && <StatusBadge size="sm" tone="danger" label={tr('ws.supplies.checklists.overdue')} />}
                      <span style={{ color: MARK_FG.warn, fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {tr('ws.supplies.dayClose.progress', { done: formatNumber(l.done, locale), total: formatNumber(l.total, locale) })}
                      </span>
                    </>
                  }
                />
              );
            })}
          </LineList>
          <ErrorText error={error} style={{ marginBlock: 0 }} />
        </div>
      )}
    </DetailFrame>
  );
}


function DaySummary({
  loading,
  summary,
  error,
  joinNames,
  adjustmentCount,
  onOpenAdjustments,
}: {
  loading: boolean;
  summary: DaySummaryRow | null;
  error: unknown;
  joinNames: (n: readonly string[]) => string;
  adjustmentCount: number;
  onOpenAdjustments: () => void;
}) {
  const { tr, locale } = useLocale();
  const navigate = useNavigate();
  const names = summary?.authorizer_names ?? [];
  const recorded = (n: number) => tr('ws.manager.dayClose.recorded', { count: formatNumber(n, locale) });
  return (
    <Panel
      title={tr('ws.manager.dayClose.record.dayRecord')}
      data-testid="day-close-record"
    >
      <ErrorText error={error} />
      {loading ? (
        <TileSkeletons count={4} />
      ) : !summary ? (
        <p style={{ color: 'var(--tp-muted-fg)' }}>{tr('common.loading')}</p>
      ) : (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-2-5)' }}>
          {/* Each figure opens those entries in the audit log. */}
          <TileGrid>
            <RecordTile
              opens="page"
              testId="day-close-tile-discounts"
              label={tr('ws.manager.dayClose.record.tiles.discounts')}
              value={<Money amount={summary.discounts_iqd} unit={false} />}
              hint={recorded(summary.adjustment_count)}
              onOpen={() => void navigate({ href: auditDrillHref('discounts') })}
            />
            <RecordTile
              opens="page"
              testId="day-close-tile-voids"
              label={tr('ws.manager.dayClose.record.tiles.voids')}
              value={<Money amount={summary.voided_lines_iqd} unit={false} />}
              hint={recorded(summary.voided_line_count)}
              onOpen={() => void navigate({ href: auditDrillHref('voids') })}
            />
            {/* Refunds and waste share a tile; it opens the refunds. */}
            <RecordTile
              opens="page"
              testId="day-close-tile-refunds"
              label={tr('ws.manager.dayClose.record.tiles.refundsWaste')}
              value={
                <>
                  <Money amount={summary.refunds_iqd} unit={false} /> · <Money amount={summary.waste_cost_iqd} unit={false} />
                </>
              }
              hint={recorded(summary.refund_count)}
              onOpen={() => void navigate({ href: auditDrillHref('refunds') })}
            />
            {/* The PIN-authorised adjustments, and who entered the PINs. */}
            <RecordTile
              testId="day-close-open-adjustments"
              label={tr('ws.manager.dayClose.record.tiles.adjustments')}
              value={formatNumber(adjustmentCount, locale)}
              hint={names.length > 0 ? <bdi>{joinNames(names)}</bdi> : tr('ws.manager.dayClose.noAuthoriser')}
              onOpen={onOpenAdjustments}
            />
          </TileGrid>
        </div>
      )}
    </Panel>
  );
}

/** The screen after a successful close: the server's final figures, then the way on. */
function ClosedResult({
  result,
  businessDate,
  onNextDay,
  onReopen,
  quietNextDay,
}: {
  result: CloseResult;
  businessDate: string;
  onNextDay: () => void;
  /** 0468: put this day back to open; absent for who may not. */
  onReopen?: () => void;
  /** The cash is not in the safe yet: the hand-in below is the next thing to do, so this steps back. */
  quietNextDay?: boolean;
}) {
  const { tr, locale } = useLocale();
  return (
    <Panel
      title={<CardTitle icon="checkCircle">{tr('ws.manager.dayClose.closedTitle', { date: showDate(businessDate, locale) })}</CardTitle>}
      actions={<StatusBadge tone="neutral" icon="check" label={tr('ws.manager.dayClose.state.closed')} />}
    >
      <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', marginBlockEnd: 'var(--tp-sp-2)' }}>{tr('ws.manager.dayClose.closedLead')}</p>
      <RowList chevrons={false}>
        <FigureRow label={tr('ws.manager.dayClose.cashExpected')} value={<Money amount={result.cash_expected_iqd} />} />
        <FigureRow label={tr('ws.manager.dayClose.cashCounted')} value={<Money amount={result.cash_counted_iqd} />} />
        <FigureRow label={tr('ws.manager.dayClose.difference')} value={<VarianceText variance={result.cash_variance_iqd} />} />
        <FigureRow label={tr('ws.manager.dayClose.cardExpected')} value={<Money amount={result.card_expected_iqd} />} />
        <FigureRow label={tr('ws.manager.dayClose.cardBatchShort')} value={<Money amount={result.card_terminal_batch_iqd} />} />
      </RowList>
      <div style={{ marginBlockStart: 'var(--tp-sp-3)', display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
        <Button kind={quietNextDay ? 'default' : 'primary'} icon="sun" onClick={onNextDay}>
          {tr('ws.manager.dayClose.nextDay')}
        </Button>
        {onReopen && (
          <Button icon="refresh" onClick={onReopen}>
            {tr('ws.manager.dayClose.reopen.button')}
          </Button>
        )}
      </div>
    </Panel>
  );
}

/**
 * Beside the open-day form: how the last day ended. A manager opening the
 * morning wants to know whether last night's drawer was short before they
 * count a new float into it.
 */
function LastClose() {
  const { tr, locale } = useLocale();
  const lastQ = useQuery({
    queryKey: ['dayLastClose'],
    queryFn: fetchLastClose,
  });
  if (lastQ.isPending || lastQ.isError) return null;
  const last = lastQ.data;
  return (
    <Panel title={<CardTitle icon="clock">{tr('ws.manager.dayClose.lastClose')}</CardTitle>} style={{ flex: '0 1 22rem', minInlineSize: 0 }}>
      {last ? (
        <RowList chevrons={false}>
          <FigureRow label={tr('ws.manager.dayClose.lastCloseLine', { date: showDate(last.business_date, locale) })} value={last.cash_variance_iqd === null ? null : <VarianceText variance={last.cash_variance_iqd} />} />
        </RowList>
      ) : (
        <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr('ws.manager.dayClose.lastCloseNone')}</p>
      )}
    </Panel>
  );
}

/** "10% off", "whole bill", "Complimentary" — the three things a row of tab_adjustments says. */
/** "10% off", "Amount off the bill", "Price changed by hand". */
function adjustmentKindWords(a: DayAdjustmentRow, tr: Tr): string {
  const { kind, percent } = describeAdjustmentKind(a);
  return kind === 'percent' && percent !== null ? tr('ws.manager.dayClose.kind.percent', { percent }) : tr(`ws.manager.dayClose.kind.${kind === 'percent' ? 'other' : kind}`);
}

function adjustmentWords(a: DayAdjustmentRow, tr: Tr): string[] {
  const scope = a.order_item_id ? tr('ws.manager.dayClose.scopeItem') : tr('ws.manager.dayClose.scopeBill');
  return [adjustmentKindWords(a, tr), scope, reasonWords(a.reason_code, tr)].filter((s): s is string => Boolean(s));
}

function reasonWords(code: string | null, tr: Tr): string | null {
  if (!code) return null;
  if (code === 'promotion') return tr('ws.manager.dayClose.reasonPromotion');
  // 0410: the free add-ons of a member's card, the server's own rows.
  if (code === 'loyalty_tier_perk') return tr('ws.manager.dayClose.reasonCardPerk');
  const known = knownReason(code);
  return known ? tr(`op.reasons.${known}`) : code;
}

function adjustmentColumns(tr: Tr, locale: Locale): Column<DayAdjustmentRow>[] {
  return [
    { key: 'time', header: tr('ws.manager.dayClose.time'), render: (a) => <bdi>{formatTime(new Date(a.created_at), locale)}</bdi> },
    {
      key: 'what',
      header: tr('ws.manager.dayClose.what'),
      render: (a) => {
        const [what, scope] = adjustmentWords({ ...a, reason_code: null }, tr);
        return (
          <span style={{ display: 'grid' }}>
            <span>{what}</span>
            <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{scope}</span>
          </span>
        );
      },
    },
    { key: 'amount', header: tr('ws.manager.dayClose.amount'), numeric: true, render: (a) => <Money amount={a.amount_iqd} /> },
    { key: 'reason', header: tr('ws.manager.dayClose.reason'), render: (a) => reasonWords(a.reason_code, tr) ?? '—' },
    {
      key: 'who',
      header: tr('ws.manager.dayClose.who'),
      render: (a) => (
        <span style={{ display: 'grid' }}>
          <bdi>{a.applied_by_name ?? '—'}</bdi>
          {/* The PIN holder only when it was someone else: the same name twice
              in two columns made every row look like two people. */}
          {a.authorized_by_name && a.authorized_by_name !== a.applied_by_name && (
            <bdi style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr('ws.manager.dayClose.pinBy', { name: a.authorized_by_name })}</bdi>
          )}
        </span>
      ),
    },
  ];
}

function VarianceText({ variance }: { variance: number }) {
  const { tr, locale } = useLocale();
  const sign = varianceSign(variance);
  const amount = formatIQD(varianceMagnitude(variance), locale);
  // Status is the word, never the colour alone.
  if (sign === 'exact') return <span style={{ color: MARK_FG.success, fontWeight: 700 }}>{tr('ws.manager.dayClose.varianceExact')}</span>;
  return (
    <span style={{ color: sign === 'short' ? MARK_FG.danger : MARK_FG.warn, fontWeight: 700 }}>
      <bdi>{sign === 'short' ? tr('ws.manager.dayClose.varianceShort', { amount }) : tr('ws.manager.dayClose.varianceOver', { amount })}</bdi>
    </span>
  );
}
