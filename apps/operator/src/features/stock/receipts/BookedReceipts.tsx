/**
 * Goods in ▸ "Done receipts" (0460): what app.receipts_booked returns, the
 * receipts still owed first and then the last 30 days. Each one says what it
 * was paid from, can be paid when it was not (app.pay_receipt), and can be
 * taken back whole, stock and money together (app.undo_receipt), either to be
 * checked again or set aside. The Safe page points here for a receipt's row,
 * since a payment is never taken back there without its stock.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { formatDateTime, formatIQD, formatNumber, isolate } from '@touch/i18n';
import { appRpc } from '../../../lib/appRpc';
import { useLocale } from '../../../lib/i18n';
import { useToast } from '../../../components/toast';
import { Button, ErrorText, Field, Modal, inputStyle } from '../../../components/ui';
import { Money, Panel, SegmentedControl, StatusBadge, ViewMore, useListCap } from '../../../components/kit';
import { CardTitle } from '../../ops/OpsVisuals';
import { SK } from '../stockKeys';
import { PaymentFields, paymentReady, type PaymentDraft } from './PaymentFields';
import { parsePaid, readBooked, type BookedReceipt } from './receiptLogic';

const REASON_MAX = 200;

export function fetchBooked(): Promise<unknown> {
  return appRpc<unknown>('receipts_booked', { p_venue_id: null });
}

/** Everything a receipt's payment or undo changes: the lists, the stock and the safe. */
export function useReceiptChanged() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['stock'] });
    void queryClient.invalidateQueries({ queryKey: ['main-cash'] });
  };
}

export function BookedReceipts() {
  const { tr, locale } = useLocale();
  const q = useQuery({ queryKey: SK.receiptsBooked, queryFn: fetchBooked, refetchInterval: 60_000 });
  const receipts = useMemo(() => readBooked(q.data), [q.data]);
  const cap = useListCap(receipts);
  const [paying, setPaying] = useState<BookedReceipt | null>(null);
  const [undoing, setUndoing] = useState<BookedReceipt | null>(null);
  const owed = receipts.filter((r) => r.owed).length;

  return (
    <Panel
      title={<CardTitle icon="checkCircle">{tr('ws.receipts.booked.title')}</CardTitle>}
      actions={owed > 0 ? <StatusBadge tone="warn" label={tr('ws.receipts.booked.owedBadge', { count: formatNumber(owed, locale) })} /> : undefined}
      data-testid="booked-receipts"
    >
      <p style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', margin: 0, marginBlockEnd: 'var(--tp-sp-2)' }}>
        {q.isSuccess && receipts.length === 0 ? tr('ws.receipts.booked.empty') : tr('ws.receipts.booked.lead')}
      </p>
      <ErrorText error={q.error} />
      {receipts.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
          {cap.shown.map((r) => (
            <li
              key={r.id}
              data-testid="booked-receipts.row"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--tp-sp-2)',
                flexWrap: 'wrap',
                paddingBlock: 'var(--tp-sp-1-5)',
                paddingInline: 'var(--tp-sp-2)',
                borderRadius: 'var(--tp-radius-ctl)',
                background: 'var(--tp-surface-2)',
              }}
            >
              <span style={{ display: 'grid', flex: '1 1 14rem', minInlineSize: 0 }}>
                <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  <bdi>{r.supplier_name ?? tr('ws.receipts.booked.noSupplier')}</bdi>
                </span>
                <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
                  <bdi>
                    {tr('ws.receipts.booked.by', {
                      name: isolate(r.confirmed_by_name ?? '—'),
                      time: r.confirmed_at ? formatDateTime(new Date(r.confirmed_at), locale) : '—',
                    })}
                  </bdi>
                  {' · '}
                  {tr('ws.receipts.booked.lines', { count: formatNumber(r.line_count, locale) })}
                </span>
              </span>
              <StatusBadge tone={r.owed ? 'warn' : 'success'} label={tr(`ws.receipts.booked.paid.${r.paid_from ?? 'none'}`)} />
              {r.total_iqd !== null && <Money amount={r.total_iqd} strong />}
              {r.owed && (
                <Button size="sm" kind="soft" icon="banknote" onClick={() => setPaying(r)} data-testid="booked-receipts.pay">
                  {tr('ws.receipts.booked.pay.action')}
                </Button>
              )}
              <Button size="sm" kind="ghost" icon="undo" onClick={() => setUndoing(r)} data-testid="booked-receipts.undo">
                {tr('ws.receipts.booked.undo.action')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ViewMore hidden={cap.hidden} open={cap.open} onToggle={cap.toggle} />
      {paying && <PayDialog receipt={paying} onClose={() => setPaying(null)} />}
      {undoing && <UndoDialog receipt={undoing} onClose={() => setUndoing(null)} />}
    </Panel>
  );
}

/** Pay a receipt taken on credit. The safe's balance is read with the receipt, as the review does. */
function PayDialog({ receipt, onClose }: { receipt: BookedReceipt; onClose: () => void }) {
  const { tr } = useLocale();
  const toast = useToast();
  const changed = useReceiptChanged();
  const [idemKey] = useState(() => `receipt.pay:${crypto.randomUUID()}`);
  const [pay, setPay] = useState<PaymentDraft>({ from: 'safe', amount: receipt.total_iqd === null ? '' : String(receipt.total_iqd) });
  const detailQ = useQuery({ queryKey: SK.receipt(receipt.id), queryFn: () => appRpc<unknown>('receipt_detail', { p_id: receipt.id }) });
  const balance = (detailQ.data as { safe_balance_iqd?: unknown } | undefined)?.safe_balance_iqd;
  const run = useMutation({
    mutationFn: () =>
      appRpc('pay_receipt', { p_id: receipt.id, p_paid_from: pay.from, p_paid_iqd: parsePaid(pay.amount), p_idempotency_key: idemKey }),
    onSuccess: () => {
      toast.ok(tr('ws.receipts.booked.pay.done'));
      changed();
      onClose();
    },
    // Paid from another station meanwhile: show the list as it is now.
    onError: changed,
  });
  return (
    <Modal
      title={tr('ws.receipts.booked.pay.title')}
      subtitle={<bdi>{receipt.supplier_name ?? tr('ws.receipts.booked.noSupplier')}</bdi>}
      onClose={onClose}
      dismissible={!run.isPending}
      footer={(close) => (
        <>
          <Button onClick={close} disabled={run.isPending}>
            {tr('common.cancel')}
          </Button>
          <Button kind="primary" icon="banknote" busy={run.isPending} disabled={!paymentReady(pay)} onClick={() => run.mutate()} data-testid="booked-receipts.pay.confirm">
            {tr('ws.receipts.booked.pay.action')}
          </Button>
        </>
      )}
    >
      <PaymentFields
        value={pay}
        onChange={setPay}
        safeBalance={typeof balance === 'number' ? balance : null}
        printed={receipt.total_iqd}
        allowLater={false}
        disabled={run.isPending}
      />
      <ErrorText error={run.error} />
    </Modal>
  );
}

type Then = 'check' | 'aside';

function UndoDialog({ receipt, onClose }: { receipt: BookedReceipt; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const navigate = useNavigate();
  const changed = useReceiptChanged();
  const [idemKey, setIdemKey] = useState(() => `receipt.undo:${crypto.randomUUID()}`);
  const [reason, setReason] = useState('');
  const [then, setThen] = useState<Then>('check');
  const run = useMutation({
    mutationFn: () =>
      appRpc<{ left_as_counted: number }>('undo_receipt', { p_id: receipt.id, p_reason: reason.trim(), p_then: then, p_idempotency_key: idemKey }),
    onSuccess: (r) => {
      toast.ok(
        r.left_as_counted > 0
          ? tr('ws.receipts.booked.undo.doneCounted', { count: formatNumber(r.left_as_counted, locale) })
          : tr('ws.receipts.booked.undo.done'),
      );
      changed();
      onClose();
      if (then === 'check') void navigate({ to: '/stock/receive', search: { receipt: receipt.id } });
    },
    onError: () => {
      // "Set aside" after a refusal is another request, never the first one's replay.
      setIdemKey(`receipt.undo:${crypto.randomUUID()}`);
      changed();
    },
  });
  const ready = reason.trim().length > 0 && reason.trim().length <= REASON_MAX;
  return (
    <Modal
      title={tr('ws.receipts.booked.undo.title')}
      subtitle={
        <bdi>
          {receipt.supplier_name ?? tr('ws.receipts.booked.noSupplier')}
          {receipt.total_iqd !== null && ` · ${formatIQD(receipt.total_iqd, locale)}`}
        </bdi>
      }
      onClose={onClose}
      dismissible={!run.isPending}
      footer={(close) => (
        <>
          <Button onClick={close} disabled={run.isPending}>
            {tr('ws.receipts.booked.undo.keep')}
          </Button>
          <Button kind="danger" icon="undo" busy={run.isPending} disabled={!ready} onClick={() => run.mutate()} data-testid="booked-receipts.undo.confirm">
            {tr('ws.receipts.booked.undo.confirm')}
          </Button>
        </>
      )}
    >
      <p style={{ marginBlockStart: 0 }}>{tr('ws.receipts.booked.undo.body')}</p>
      <Field label={tr('ws.receipts.booked.undo.then')} group hint={tr(then === 'check' ? 'ws.receipts.booked.undo.checkHint' : 'ws.receipts.booked.undo.asideHint')}>
        <SegmentedControl
          value={then}
          onChange={setThen}
          options={(['check', 'aside'] as const).map((v) => ({ value: v, label: tr(`ws.receipts.booked.undo.${v}`), disabled: run.isPending, testId: `booked-receipts.undo.${v}` }))}
        />
      </Field>
      <Field label={tr('ws.receipts.booked.undo.reason')} required style={{ marginBlockEnd: 0 }}>
        <input
          style={inputStyle}
          autoFocus
          value={reason}
          maxLength={REASON_MAX}
          disabled={run.isPending}
          placeholder={tr('ws.receipts.booked.undo.reasonPlaceholder')}
          onChange={(e) => setReason(e.target.value)}
          data-testid="booked-receipts.undo.reason"
        />
      </Field>
      <ErrorText error={run.error} />
    </Modal>
  );
}
