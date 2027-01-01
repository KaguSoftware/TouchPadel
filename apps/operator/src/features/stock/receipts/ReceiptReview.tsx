/**
 * Goods in opened on one scanned receipt (/stock/receive?receipt=<id>; Phase 2
 * Milestone 4b, 0237). The photo on one side, the lines on the other: each read
 * line shows what the receipt printed (wording, quantity and unit, total), how
 * sure the match is and any check that failed, above Goods in's own line
 * editor, prefilled in the ingredient's base unit with the cost per that unit
 * (receiptLogic.draftFromLine).
 *
 * Nothing on the paper is lost (0472): a read line is matched, added to the
 * stock list as a new item (NewItemDialog.tsx) or marked "Not stock" (a
 * delivery fee), and the receipt waits until every line is one of them. A cost
 * far from the last one paid waits for the manager's yes, since that is what a
 * misread quantity looks like. A receipt that looks already entered says of
 * what, and waits for the manager to say it is another one.
 *
 * The confirm (app.confirm_receipt) then does everything at once: ONE delivery
 * into stock, the payment out of the safe or the bank (or owed, or already
 * written down), and the wording taught to the matcher. "Set aside" rejects
 * the receipt; "Read again" asks receipt-scan once more. Taking a confirmed
 * one back is BookedReceipts.tsx.
 *
 * With no model connected, or when the reading failed, the editor starts with
 * one blank line and the manager types from the photo; the reason is said
 * above it. While a reading runs the screen polls and holds the editor, up to
 * the server's own three minutes (lib/scanReading.ts, on the server's clock);
 * past that the reading is stuck, and Read again and Set aside are open.
 * Set aside is never held by a reading. A reading that lands while the
 * manager is editing waits for them to choose it.
 *
 * Online-only like the rest of Goods in, with one idempotency key per confirm
 * (a new one after a failure: the receipt itself refuses a second booking).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, formatDateTime, formatNumber, formatIQD, isolate } from '@touch/i18n';
import { appRpc, AppRpcError } from '../../../lib/appRpc';
import { useLocale } from '../../../lib/i18n';
import { readingState, requestReading, scanErrorKey, serverOffset } from '../../../lib/scanReading';
import { useToast } from '../../../components/toast';
import { useConfirm } from '../../../components/ConfirmDialog';
import { Button, ErrorText, Field, Skeleton } from '../../../components/ui';
import { EmptyState, MessagePresenter, Money, Panel, StatusBadge, type Tone } from '../../../components/kit';
import { Switch } from '../../../components/Switch';
import { StaffPhoto } from '../../checklists/StaffPhoto';
import { todayIso } from '../../admin/menu/availability';
import { LineEditor } from '../ReceiveDelivery';
import { StoreCountedNotice, StorePicker, useStockFormat } from '../stockUi';
import { parseQty, unitCostFromPack } from '../stockLogic';
import { SK, fetchIngredients, fetchSuppliers, fetchUnfinishedCounts, type IngredientRow } from '../stockKeys';
import { SupplierField } from '../SupplierField';
import { bakeryRefused, beingCounted, type StockLocation } from '../storeLogic';
import {
  confirmLines,
  conversionOf,
  costCheck,
  draftFromLine,
  draftsTotal,
  matchTone,
  notStockLines,
  notStockTotal,
  parsePaid,
  readReceiptDetail,
  reviewProblem,
  stockDrafts,
  totalOff,
  type PaidFrom,
  type ReceiptDouble,
  type ReceiptLine,
  type ReviewDraft,
  type StockIngredient,
} from './receiptLogic';
import { NewItemDialog } from './NewItemDialog';
import { PaymentFields, paymentReady, type PaymentDraft } from './PaymentFields';

const MATCH_TONE: Record<'sure' | 'check' | 'none', Tone> = { sure: 'success', check: 'warn', none: 'neutral' };

const blank = (): ReviewDraft => ({
  key: crypto.randomUUID(),
  lineId: null,
  ingredientId: '',
  qtyExpected: '',
  qtyReceived: '',
  unitCostIqd: '',
  expiryDate: '',
  notStock: false,
  costOkFor: null,
});

/** The reading's state on the server's clock, from a detail query's data. */
function stateOf(data: unknown, receivedAt: number, now: number) {
  const d = readReceiptDetail(data);
  return readingState(d, now + serverOffset(d?.server_now ?? null, receivedAt));
}

export function ReceiptReview({ receiptId, onBack }: { receiptId: string; onBack: () => void }) {
  const { tr, locale } = useLocale();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const q = useQuery({
    queryKey: SK.receipt(receiptId),
    queryFn: () => appRpc<unknown>('receipt_detail', { p_id: receiptId }),
    refetchInterval: (query) => {
      const st = stateOf(query.state.data, query.state.dataUpdatedAt, Date.now());
      // Stuck: the sweeper ends it within a minute; look now and then.
      return st === 'reading' || st === 'waiting' ? 3_000 : st === 'stale' ? 15_000 : false;
    },
  });
  const detail = useMemo(() => readReceiptDetail(q.data), [q.data]);
  // The clock the reading state is judged by, moved on while a reading runs.
  const [tick, setTick] = useState(() => Date.now());
  const state = readingState(detail, tick + serverOffset(detail?.server_now ?? null, q.dataUpdatedAt));
  const live = state === 'reading' || state === 'waiting';
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setTick(Date.now()), 5_000);
    return () => clearInterval(t);
  }, [live]);
  const ingredientsQ = useQuery({ queryKey: SK.ingredients, queryFn: fetchIngredients });
  const suppliersQ = useQuery({ queryKey: SK.suppliers, queryFn: fetchSuppliers });
  const countsQ = useQuery({ queryKey: SK.unfinishedCounts, queryFn: fetchUnfinishedCounts, refetchInterval: 60_000 });
  const suppliers = (suppliersQ.data ?? []).filter((s) => s.is_active);
  const deliverable = (ingredientsQ.data ?? []).filter((i) => i.is_active && (i.kind === 'purchased' || i.kind === 'retail'));
  const byId = useMemo(() => new Map(deliverable.map((i) => [i.id, i])), [deliverable]);

  const [drafts, setDrafts] = useState<ReviewDraft[]>([]);
  /** The reading the drafts were seeded from ('none' before any): a new reading re-seeds them. */
  const [seededFrom, setSeededFrom] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [supplier, setSupplier] = useState('');
  const [location, setLocation] = useState<StockLocation>('cafe');
  const [idemKey, setIdemKey] = useState(() => `receipt.confirm:${crypto.randomUUID()}`);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The manager changed the lines since they were seeded: a new reading asks first. */
  const [dirty, setDirty] = useState(false);
  /** From the safe unless the manager says otherwise; '' until the amount is typed or the paper gave one. */
  const [pay, setPay] = useState<PaymentDraft>({ from: 'safe', amount: '' });
  /** The manager typed the amount: the lines' sum no longer follows into it. */
  const [payTouched, setPayTouched] = useState(false);
  /** What the manager chose it was paid from; null while the receipt itself says (0478). */
  const [payFrom, setPayFrom] = useState<PaidFrom | null>(null);
  /** "This is a different receipt": for exactly the look-alikes shown when it was said. */
  const [differentFrom, setDifferentFrom] = useState<string | null>(null);
  /** The line being added to the stock list. */
  const [adding, setAdding] = useState<string | null>(null);

  // Seed the editor once per reading, when the ingredients are known
  // (the documented "adjust state while rendering" pattern, no effect).
  const seedKey =
    detail && !live && ingredientsQ.isSuccess && suppliersQ.isSuccess ? (detail.read_at ?? 'none') : null;
  const newReading = seedKey !== null && seededFrom !== null && seedKey !== seededFrom && dirty;
  if (seedKey !== null && seedKey !== seededFrom && detail && !newReading) {
    setSeededFrom(seedKey);
    setDirty(false);
    setDrafts(
      detail.lines.length === 0
        ? [blank()]
        : detail.lines.map((l) => ({
            key: l.id,
            lineId: l.id,
            qtyExpected: '',
            notStock: l.not_stock,
            costOkFor: null,
            ...draftFromLine(l, l.ingredient_id && !l.not_stock ? (byId.get(l.ingredient_id) ?? null) : null),
          })),
    );
    setPay((p) => ({ ...p, amount: detail.total_iqd_read ? String(detail.total_iqd_read) : '' }));
    setPayTouched(false);
    setPayFrom(null);
    if (detail.supplier_id && suppliers.some((s) => s.id === detail.supplier_id)) {
      setSupplierId(detail.supplier_id);
      setSupplier('');
    } else if (detail.supplier_name_read) {
      setSupplierId('');
      setSupplier(detail.supplier_name_read.slice(0, 80));
    }
  }

  if (q.isPending) {
    return (
      <Panel>
        <Skeleton lines={4} />
      </Panel>
    );
  }
  if (!detail || detail.status === 'confirmed' || detail.status === 'rejected') {
    const notFound = q.error instanceof AppRpcError && q.error.code === 'RECEIPT_NOT_FOUND';
    if (!detail && q.isError && !notFound) {
      return (
        <Panel>
          <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
            <ErrorText error={q.error} style={{ marginBlock: 0 }} />
            <Button size="sm" icon="refresh" busy={q.isFetching} onClick={() => void q.refetch()}>
              {tr('ws.kit.async.retry')}
            </Button>
          </div>
        </Panel>
      );
    }
    return (
      <Panel>
        <EmptyState
          icon="receipt"
          title={tr('ws.receipts.review.gone')}
          body={tr('ws.receipts.review.goneBody')}
          action={
            <Button icon="chevronStart" onClick={onBack}>
              {tr('ws.receipts.review.back')}
            </Button>
          }
        />
      </Panel>
    );
  }

  const today = todayIso();
  const lineById = new Map(detail.lines.map((l) => [l.id, l]));
  const ingredients = location === 'bakery' ? deliverable.filter((i) => i.kind !== 'retail') : deliverable;
  const started = stockDrafts(drafts);
  const skipped = notStockLines(drafts);
  const problems = drafts.filter((d) => reviewProblem(d, today, byId.get(d.ingredientId) ?? null, detail.last_costs) !== null);
  const shopOnForm = bakeryRefused(started.map((d) => byId.get(d.ingredientId)?.kind));
  const counted = beingCounted(countsQ.data, location);
  const reading = scanning || live;
  const drafted = draftsTotal(started);
  // Everything the paper charged for: what goes into stock and what does not.
  const paperTotal = drafted + notStockTotal(drafts, detail.lines);
  // No total was read: the lines' own sum, until the manager types another.
  const off = detail.driver?.off_balance_iqd ?? null;
  const payment: PaymentDraft = {
    // A driver's own receipt came out of their cash (0478), unless the manager says otherwise.
    from: off !== null ? 'driver' : (payFrom ?? (detail.driver ? 'driver' : 'safe')),
    amount:
      payTouched ? pay.amount
      : off !== null ? String(off)
      : detail.total_iqd_read ? pay.amount
      : paperTotal > 0 && problems.length === 0 ? String(paperTotal) : '',
  };
  const booked = detail.doubles.filter((d) => d.booked);
  const doublesKey = booked.map((d) => `${d.kind}:${d.id}`).join(' ');
  const isDouble = booked.length > 0 && differentFrom !== doublesKey;
  const blockReason =
    started.length === 0 && skipped.length === 0
      ? tr('ws.receipts.review.noLines')
      : problems.length > 0
        ? tr('ws.receipts.review.linesLeft', { count: formatNumber(problems.length, locale) })
      : counted
        ? tr('ws.stores.picker.held')
        : location === 'bakery' && shopOnForm
          ? tr('ws.stores.picker.shopCafeOnly')
          : isDouble
            ? tr('ws.receipts.review.doubles.title')
            : !paymentReady(payment)
              ? tr('ws.receipts.review.pay.amountBad')
              : undefined;
  const canConfirm = !reading && blockReason === undefined;

  function edit(next: (ds: ReviewDraft[]) => ReviewDraft[]) {
    setDirty(true);
    setDrafts(next);
  }

  function patch(key: string, part: Partial<ReviewDraft>) {
    edit((ds) => ds.map((d) => (d.key === key ? { ...d, ...part } : d)));
  }

  function choose(d: ReviewDraft, id: string, made: StockIngredient | null = null) {
    const ing: StockIngredient | null = made ?? byId.get(id) ?? null;
    const read = d.lineId ? lineById.get(d.lineId) : undefined;
    if (read && ing) {
      // The receipt's own numbers, in this ingredient's unit.
      const next = draftFromLine(read, ing);
      patch(d.key, { ...next, expiryDate: d.expiryDate || next.expiryDate });
      return;
    }
    const packUnitCost = ing ? unitCostFromPack(ing.pack_size, ing.pack_cost_iqd) : null;
    patch(d.key, {
      ingredientId: id,
      unitCostIqd: d.unitCostIqd.trim() === '' && packUnitCost !== null ? String(packUnitCost) : d.unitCostIqd,
    });
  }

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: SK.receipts });
  }

  /** The line's own words are the item: make it, know it, match the line to it. */
  async function matched(d: ReviewDraft, id: string, made: Pick<StockIngredient, 'unit' | 'pack_size' | 'pack_cost_iqd'> | null) {
    if (made) {
      toast.ok(tr('ws.receipts.review.newItem.saved'));
      // The picker has to hold the new item before the line points at it.
      await queryClient.invalidateQueries({ queryKey: SK.ingredients });
    }
    choose(d, id, made ? { id, ...made } : null);
  }

  /** One write at a time: a double click never sends twice. */
  async function once(run: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await run();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /** Done elsewhere (another station, or a reply that was lost): show what the receipt is now. */
  function refusedAsDone(e: unknown) {
    if (e instanceof AppRpcError && e.code === 'RECEIPT_ALREADY_DONE') {
      void q.refetch();
      refresh();
    }
  }

  async function putIntoStock() {
    if (!canConfirm) return;
    await once(async () => {
      try {
      const paid = parsePaid(payment.amount);
      await appRpc('confirm_receipt', {
        p_id: receiptId,
        p_lines: confirmLines(started),
        p_supplier_id: supplierId || null,
        p_supplier_name: supplierId ? null : supplier.trim() || null,
        p_location: location,
        p_idempotency_key: idemKey,
        p_paid_from: payment.from,
        p_paid_iqd: paid,
        p_not_stock: skipped,
        p_accept_double: booked.length > 0,
      });
      setIdemKey(`receipt.confirm:${crypto.randomUUID()}`);
      toast.ok(
        payment.from === 'safe' && paid !== null
          ? tr('ws.receipts.review.confirmedPaidSafe', { amount: formatIQD(paid, locale) })
          : tr('ws.receipts.review.confirmed'),
      );
      refresh();
      void queryClient.invalidateQueries({ queryKey: ['stock'] });
      void queryClient.invalidateQueries({ queryKey: ['main-cash'] });
      onBack();
      } catch (e) {
        setError(e);
        // A fresh key for the next try: if this one was booked after all, the
        // receipt refuses a second booking (RECEIPT_ALREADY_DONE), and edits
        // made since are never answered with the first try's replay.
        setIdemKey(`receipt.confirm:${crypto.randomUUID()}`);
        if (e instanceof AppRpcError && e.code === 'STORE_BEING_COUNTED') void countsQ.refetch();
        // Its twin was entered since this screen opened: show it, and ask.
        if (e instanceof AppRpcError && e.code === 'RECEIPT_LOOKS_DOUBLE') void q.refetch();
        refusedAsDone(e);
      }
    });
  }

  async function setAside() {
    const ok = await confirm({
      title: tr('ws.receipts.review.rejectTitle'),
      body: tr('ws.receipts.review.rejectBody'),
      confirmLabel: tr('ws.receipts.review.reject'),
      kind: 'danger',
    });
    if (!ok) return;
    await once(async () => {
      try {
        await appRpc('reject_receipt', { p_id: receiptId, p_reason: null });
        toast.ok(tr('ws.receipts.review.rejected'));
        refresh();
        onBack();
      } catch (e) {
        setError(e);
        refusedAsDone(e);
      }
    });
  }

  async function readAgain() {
    if (inFlight.current) return;
    setScanning(true);
    setError(null);
    try {
      const refused = await requestReading({ receipt_id: receiptId });
      if (refused) setError(refused);
      // The manager asked for this reading: it replaces the lines.
      setDirty(false);
      await q.refetch();
      refresh();
    } finally {
      setScanning(false);
    }
  }

  const errorKey = scanErrorKey(detail.error_code);
  const addingDraft = adding === null ? undefined : drafts.find((d) => d.key === adding);
  const addingLine = addingDraft?.lineId ? lineById.get(addingDraft.lineId) : undefined;

  return (
    <div
      style={{
        display: 'grid',
        gap: 'var(--tp-sp-4)',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))',
        alignItems: 'start',
      }}
    >
      <Panel title={tr('ws.receipts.review.photo')} style={{ position: 'sticky', insetBlockStart: 0 }}>
        <StaffPhoto path={detail.storage_path} alt={tr('ws.receipts.review.photo')} />
        {(detail.supplier_name_read || detail.receipt_date) && (
          <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', margin: 0, marginBlockStart: 'var(--tp-sp-2)' }}>
            {detail.supplier_name_read && <bdi>{tr('ws.receipts.review.supplierRead', { name: isolate(detail.supplier_name_read) })}</bdi>}
            {detail.supplier_name_read && detail.receipt_date && ' · '}
            {detail.receipt_date && tr('ws.receipts.review.dated', { date: formatDate(new Date(`${detail.receipt_date}T12:00:00Z`), locale) })}
          </p>
        )}
      </Panel>

      <Panel
        title={tr('ws.manager.stock.goodsIn.linesTitle')}
        actions={
          <Button size="sm" kind="ghost" icon="refresh" busy={scanning} disabled={busy || reading} onClick={() => void readAgain()} data-testid="receipt.read-again">
            {tr('ws.receipts.review.readAgain')}
          </Button>
        }
        data-testid="receipt-review"
      >
        {reading ? (
          <MessagePresenter tone="info" icon="hourglass" message={tr('ws.receipts.review.reading')} />
        ) : !ingredientsQ.isSuccess || !suppliersQ.isSuccess ? (
          ingredientsQ.isError || suppliersQ.isError ? (
            <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
              <ErrorText error={ingredientsQ.error ?? suppliersQ.error} style={{ marginBlock: 0 }} />
              <Button
                size="sm"
                icon="refresh"
                busy={ingredientsQ.isFetching || suppliersQ.isFetching}
                onClick={() => {
                  void ingredientsQ.refetch();
                  void suppliersQ.refetch();
                }}
              >
                {tr('ws.kit.async.retry')}
              </Button>
            </div>
          ) : (
            <Skeleton lines={3} />
          )
        ) : (
          <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
            {state === 'stale' && (
              <MessagePresenter tone="refused" icon="hourglass" message={tr('ws.receipts.review.stale')} />
            )}
            {newReading && (
              <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }} data-testid="receipt.new-reading">
                <MessagePresenter tone="info" message={tr('ws.receipts.review.newReading')} />
                <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
                  <Button size="sm" kind="soft" onClick={() => setDirty(false)}>
                    {tr('ws.receipts.review.useNewReading')}
                  </Button>
                  <Button size="sm" kind="ghost" onClick={() => setSeededFrom(seedKey)}>
                    {tr('ws.receipts.review.keepMine')}
                  </Button>
                </div>
              </div>
            )}
            {errorKey && <MessagePresenter tone="refused" message={tr(errorKey)} />}
            <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', margin: 0 }}>
              {tr(detail.lines.length > 0 ? 'ws.receipts.review.lead' : 'ws.receipts.review.manualLead')}
            </p>
            <StorePicker
              label={tr('ws.stores.picker.putIn')}
              value={location}
              onChange={setLocation}
              disabled={busy}
              bakeryOff={shopOnForm ? tr('ws.stores.picker.shopCafeOnly') : undefined}
              data-testid="receipt-store"
            />
            {counted && <StoreCountedNotice store={location} />}
            {detail.doubles.length > 0 && (
              <Doubles
                items={detail.doubles}
                different={!isDouble}
                onDifferent={(yes) => setDifferentFrom(yes ? doublesKey : null)}
                disabled={busy}
              />
            )}

            <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-2)' }}>
              {drafts.map((d, i) => {
                const read = d.lineId ? lineById.get(d.lineId) : undefined;
                if (read && d.notStock) {
                  return <NotStockRow key={d.key} line={read} busy={busy} onBack={() => patch(d.key, { notStock: false })} />;
                }
                const ing = byId.get(d.ingredientId) ?? null;
                return (
                  <LineEditor
                    key={d.key}
                    index={i}
                    line={d}
                    today={today}
                    ingredients={ingredients}
                    ingredient={ing}
                    busy={busy}
                    // What the paper says is matched, added or marked, never dropped.
                    removable={!read}
                    hideRemove={!!read}
                    onChoose={(id) => choose(d, id)}
                    onPatch={(part) => patch(d.key, part)}
                    onRemove={() => edit((ds) => ds.filter((x) => x.key !== d.key))}
                    header={
                      read ? (
                        <ReadStrip
                          line={read}
                          chosen={d.ingredientId}
                          ingredient={ing}
                          busy={busy}
                          onNew={() => setAdding(d.key)}
                          onNotStock={() => patch(d.key, { notStock: true })}
                        />
                      ) : undefined
                    }
                    footer={
                      <CostNote
                        draft={d}
                        ingredient={ing}
                        lastCosts={detail.last_costs}
                        busy={busy}
                        onOk={(yes) => patch(d.key, { costOkFor: yes ? d.unitCostIqd : null })}
                      />
                    }
                  />
                );
              })}
            </ol>

            <div>
              <Button icon="plus" disabled={busy} onClick={() => edit((ds) => [...ds, blank()])}>
                {tr('ws.receipts.review.addLine')}
              </Button>
            </div>

            {paperTotal > 0 && (
              <MessagePresenter
                tone={totalOff(paperTotal, detail.total_iqd_read, drafts.length) ? 'refused' : 'info'}
                icon="scale"
                message={
                  totalOff(paperTotal, detail.total_iqd_read, drafts.length)
                    ? tr('ws.receipts.review.totalOff', {
                        drafted: formatIQD(paperTotal, locale),
                        printed: formatIQD(detail.total_iqd_read ?? 0, locale),
                      })
                    : tr('ws.receipts.review.total', { drafted: formatIQD(paperTotal, locale) })
                }
              />
            )}

            <Field label={tr('ws.manager.stock.goodsIn.supplier')} optional>
              <SupplierField
                suppliers={suppliers}
                supplierId={supplierId}
                name={supplier}
                disabled={busy}
                onChange={(id, name) => {
                  setSupplierId(id);
                  setSupplier(name);
                }}
              />
            </Field>

            <section aria-label={tr('ws.receipts.review.pay.title')} style={{ borderBlockStart: '1px solid var(--tp-border)', paddingBlockStart: 'var(--tp-sp-3)' }}>
              <PaymentFields
                value={payment}
                onChange={(next) => {
                  if (next.amount !== payment.amount) setPayTouched(true);
                  if (next.from !== payment.from) setPayFrom(next.from);
                  setPay(next);
                }}
                safeBalance={detail.safe_balance_iqd}
                printed={detail.total_iqd_read}
                driver={detail.driver}
                disabled={busy}
              />
            </section>
          </div>
        )}

        <ErrorText error={error} />
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-2)', flexWrap: 'wrap', marginBlockStart: 'var(--tp-sp-3)' }}>
          <Button kind="ghost" icon="ban" disabled={busy} onClick={() => void setAside()} data-testid="receipt.reject">
            {tr('ws.receipts.review.reject')}
          </Button>
          <Button
            kind="primary"
            icon="box"
            busy={busy}
            disabled={!canConfirm}
            disabledReason={reading ? undefined : blockReason}
            onClick={() => void putIntoStock()}
            data-testid="receipt.confirm"
          >
            {tr(
              payment.from !== 'safe' && payment.from !== 'bank'
                ? 'ws.receipts.review.confirm'
                : started.length === 0 && skipped.length > 0
                  ? 'ws.receipts.review.confirmOnlyPay'
                  : 'ws.receipts.review.confirmPay',
            )}
          </Button>
        </div>
      </Panel>
      {addingLine && addingDraft && (
        <NewItemDialog
          line={addingLine}
          supplierName={(supplierId ? suppliers.find((s) => s.id === supplierId)?.name : supplier.trim()) || null}
          items={ingredientsQ.data ?? []}
          onMatch={(id, made) => matched(addingDraft, id, made)}
          onClose={() => setAdding(null)}
        />
      )}
    </div>
  );
}

/** A read line that is not stock: still on the receipt and still paid for, with the way back. */
function NotStockRow({ line, busy, onBack }: { line: ReceiptLine; busy: boolean; onBack: () => void }) {
  const { tr } = useLocale();
  return (
    <li
      data-testid="receipt.not-stock-line"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--tp-sp-2)',
        flexWrap: 'wrap',
        paddingBlock: 'var(--tp-sp-2)',
        paddingInline: 'var(--tp-sp-2-5)',
        borderRadius: 'var(--tp-radius-ctl)',
        border: '1px dashed var(--tp-border)',
        fontSize: 'var(--tp-fs-sm)',
      }}
    >
      <span style={{ display: 'grid', flex: '1 1 12rem', minInlineSize: 0 }}>
        <bdi style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{line.text_read}</bdi>
        <span style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.receipts.review.notStock.body')}</span>
      </span>
      {line.line_total_iqd_read !== null && <Money amount={line.line_total_iqd_read} />}
      <StatusBadge tone="neutral" label={tr('ws.receipts.review.notStock.badge')} />
      <Button size="sm" kind="ghost" icon="undo" disabled={busy} onClick={onBack}>
        {tr('ws.receipts.review.notStock.back')}
      </Button>
    </li>
  );
}

/** How this line's cost compares with the last one paid; far off, it waits for the manager's yes. */
function CostNote({
  draft,
  ingredient,
  lastCosts,
  busy,
  onOk,
}: {
  draft: ReviewDraft;
  ingredient: IngredientRow | null;
  lastCosts: ReadonlyMap<string, number>;
  busy: boolean;
  onOk: (yes: boolean) => void;
}) {
  const { tr } = useLocale();
  const fmt = useStockFormat();
  const cost = parseQty(draft.unitCostIqd);
  const c = costCheck(cost, ingredient, lastCosts);
  if (!c || !ingredient) return null;
  const dir = c.ratio > 1 ? 'up' : 'down';
  const ok = draft.costOkFor === draft.unitCostIqd;
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-1)', fontSize: 'var(--tp-fs-sm)' }} data-testid="receipt.cost-note">
      <span style={{ color: c.mustConfirm && !ok ? 'var(--tp-danger-fg)' : 'var(--tp-warn-fg)', fontWeight: c.mustConfirm && !ok ? 600 : undefined }}>
        {tr(`ws.receipts.review.cost.${dir}${c.from === 'last' ? 'Last' : 'Pack'}`, {
          cost: fmt.cost(cost),
          unit: fmt.one(ingredient.unit),
          usual: fmt.cost(c.usual),
          percent: fmt.num(Math.round(Math.abs(c.ratio - 1) * 100)),
        })}
        {c.mustConfirm && !ok && ` ${tr('ws.receipts.review.cost.check')}`}
      </span>
      {c.mustConfirm && <Switch checked={ok} onChange={onOk} disabled={busy} label={tr('ws.receipts.review.cost.ok')} />}
    </div>
  );
}

/** What this receipt may be a second copy of. One already in stock or in the safe has to be answered. */
export function Doubles({
  items,
  different,
  onDifferent,
  disabled,
  differentLabel,
  children,
}: {
  differentLabel?: string;
  children?: ReactNode;
  items: readonly ReceiptDouble[];
  different: boolean;
  onDifferent: (yes: boolean) => void;
  disabled: boolean;
}) {
  const { tr, locale } = useLocale();
  const booked = items.some((d) => d.booked);
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }} data-testid="receipt.doubles">
      <MessagePresenter
        tone={booked ? 'refused' : 'info'}
        icon="receipt"
        message={
          <span style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
            <strong>{tr(booked ? 'ws.receipts.review.doubles.title' : 'ws.receipts.review.doubles.waiting')}</strong>
            {items.map((d) => (
              <bdi key={`${d.kind}:${d.id}`}>
                {tr(`ws.receipts.review.doubles.${d.kind !== 'receipt' ? d.kind : d.booked ? 'receiptBooked' : 'receiptWaiting'}`, {
                  name: isolate(d.name ?? tr('ws.receipts.review.doubles.noName')),
                  amount: d.total_iqd === null ? tr('ws.receipts.review.doubles.noAmount') : formatIQD(d.total_iqd, locale),
                  at: d.at ? formatDateTime(new Date(d.at), locale) : '—',
                })}
              </bdi>
            ))}
          </span>
        }
      />
      {booked && <Switch checked={different} onChange={onDifferent} disabled={disabled} label={differentLabel ?? tr('ws.receipts.review.doubles.different')} />}
      {children}
    </div>
  );
}

/** What the receipt printed for one line, how sure the match is, and any check that failed. */
function ReadStrip({
  line,
  chosen,
  ingredient,
  busy,
  onNew,
  onNotStock,
}: {
  line: ReceiptLine;
  chosen: string;
  ingredient: IngredientRow | null;
  busy: boolean;
  onNew: () => void;
  onNotStock: () => void;
}) {
  const { tr, locale } = useLocale();
  const fmt = useStockFormat();
  // The manager's own pick counts as sure; the matcher's keeps its tone until changed.
  const picked = chosen !== '' && chosen !== line.ingredient_id;
  const tone = picked ? 'sure' : matchTone({ ...line, ingredient_id: chosen || null }, ingredient);
  const label = picked
    ? tr('ws.receipts.review.match.manual')
    : tone === 'sure' && line.match_source === 'alias'
      ? tr('ws.receipts.review.match.alias')
      : tr(`ws.receipts.review.match.${tone}`);
  const qty = line.qty_read === null ? null : formatNumber(line.qty_read, locale);
  // How this line reaches the item's unit.
  const conv = ingredient ? conversionOf(line.unit_read, ingredient, line.text_read, line.qty_read) : null;
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-1)', fontSize: 'var(--tp-fs-sm)' }} data-testid="receipt.read-line">
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
        <span style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.receipts.review.onReceipt')}</span>
        <bdi style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{line.text_read}</bdi>
        {qty !== null && (
          <span dir="auto">
            {line.unit_read
              ? tr('ws.receipts.review.qtyUnit', { qty, unit: isolate(line.unit_read) })
              : tr('ws.receipts.review.qty', { qty })}
          </span>
        )}
        {line.line_total_iqd_read !== null && (
          <span>
            <Money amount={line.line_total_iqd_read} />
          </span>
        )}
        <StatusBadge tone={MATCH_TONE[tone]} label={label} />
        {ingredient && tone !== 'none' && !picked && (
          <span style={{ color: 'var(--tp-muted-fg)' }}>
            {locale === 'ar' ? '←' : '→'} <bdi>{locale === 'ar' ? ingredient.name_ar : ingredient.name_en}</bdi> ({fmt.unit(ingredient.unit)})
          </span>
        )}
      </div>
      {ingredient && line.qty_read !== null && conv?.how === 'packs' && (
        <span style={{ color: 'var(--tp-warn-fg)' }} data-testid="receipt.pack-assumed">
          {conv.printed && line.unit_read
            ? tr('ws.receipts.review.packPrinted', {
                unitRead: isolate(line.unit_read),
                size: formatNumber(conv.factor, locale),
                unit: fmt.unit(ingredient.unit),
              })
            : tr('ws.receipts.review.packAssumed', {
                size: formatNumber(conv.factor, locale),
                unit: fmt.unit(ingredient.unit),
              })}
        </span>
      )}
      {line.flags.length > 0 && (
        <ul style={{ margin: 0, paddingInlineStart: 'var(--tp-sp-4)', color: 'var(--tp-warn-fg)' }}>
          {line.flags.map((f) => (
            <li key={f}>{tr(`ws.receipts.review.flag.${f}`)}</li>
          ))}
        </ul>
      )}
      <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
        {chosen === '' && (
          <Button size="sm" kind="soft" icon="plus" disabled={busy} onClick={onNew} data-testid="receipt.new-item">
            {tr('ws.receipts.review.newItem.add')}
          </Button>
        )}
        <Button size="sm" kind="ghost" icon="ban" disabled={busy} onClick={onNotStock} data-testid="receipt.not-stock">
          {tr('ws.receipts.review.notStock.mark')}
        </Button>
      </div>
    </div>
  );
}
