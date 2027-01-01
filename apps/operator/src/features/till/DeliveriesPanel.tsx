/**
 * Deliveries on the till (0479): the service rail's list of the open day's
 * deliveries with the driver, the step and the money, and the block on the
 * bill itself that says where it goes, with its edit window.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatIQD } from '@touch/i18n';
import { useLocale } from '../../lib/i18n';
import { Button, ErrorText, Modal } from '../../components/ui';
import { Money, StatusBadge } from '../../components/kit';
import { DELIVERIES_QUERY, DK, deliveryBlock, deliveryState, saveDelivery, sortDeliveries, type CustomerDelivery, type DeliveryDraft } from './deliveries';
import { DeliveryFields } from './DeliveryFields';
import { muted, touchTarget } from './tillStyles';

const TONE = { assigned: 'info', on_the_way: 'info', delivered: 'warn', paid: 'success', cancelled: 'neutral' } as const;

function StepBadge({ delivery }: { delivery: CustomerDelivery }) {
  const { tr } = useLocale();
  const state = deliveryState(delivery);
  return <StatusBadge size="sm" tone={TONE[state]} label={tr(`ws.cashier.customerDelivery.steps.${state}`)} />;
}

export function DeliveriesPanel({ onPick }: { onPick: (tabId: string) => void }) {
  const { tr } = useLocale();
  const q = useQuery({ ...DELIVERIES_QUERY });
  const rows = sortDeliveries(q.data ?? []);
  return (
    <section aria-label={tr('ws.cashier.customerDelivery.rail')} style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
      {q.isSuccess && rows.length === 0 && <p style={{ opacity: 0.8, margin: 0 }}>{tr('ws.cashier.customerDelivery.none')}</p>}
      {rows.map((d) => (
        <button
          key={d.id}
          type="button"
          className="tp-tile"
          // A finished bill is no longer on the till; Past orders has it.
          disabled={d.paid || d.cancelled}
          onClick={() => onPick(d.tab_id)}
          data-testid={`deliveries.row.${d.id}`}
          style={{
            ...touchTarget,
            display: 'grid',
            gap: 'var(--tp-sp-1)',
            textAlign: 'start',
            padding: 'var(--tp-sp-3)',
            border: '1px solid var(--tp-border)',
            borderRadius: 'var(--tp-radius-panel)',
            background: 'var(--tp-surface)',
            color: 'var(--tp-fg)',
            font: 'inherit',
            minInlineSize: 0,
          }}
        >
          <span style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-2)' }}>
            <strong style={{ minInlineSize: 0, overflowWrap: 'anywhere' }}>
              <bdi>{d.customer_name}</bdi>
            </strong>
            <Money amount={d.paid ? d.total_iqd : d.due_iqd} strong />
          </span>
          <span style={{ ...muted, overflowWrap: 'anywhere' }}>
            <bdi>{d.address}</bdi>
          </span>
          <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--tp-sp-2)' }}>
            <span style={muted}>
              <bdi>{d.driver_name}</bdi>
            </span>
            <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-1)' }}>
              {d.paid && d.step !== 'delivered' && <StatusBadge size="sm" tone="success" label={tr('ws.cashier.customerDelivery.steps.paid')} />}
              <StepBadge delivery={d} />
            </span>
          </span>
        </button>
      ))}
      <ErrorText error={q.error} style={{ marginBlock: 0 }} />
    </section>
  );
}

/** Where a delivery's bill goes, at the top of the bill. */
export function DeliveryInfo({ delivery: d }: { delivery: CustomerDelivery }) {
  const { tr, locale } = useLocale();
  const [editing, setEditing] = useState(false);
  return (
    <div
      data-testid="tab-delivery"
      style={{ display: 'grid', gap: 'var(--tp-sp-1)', padding: 'var(--tp-sp-2-5)', borderRadius: 'var(--tp-radius-ctl)', background: 'var(--tp-surface-2)' }}
    >
      <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--tp-sp-2)' }}>
        <StepBadge delivery={d} />
        {d.step !== 'delivered' && !d.cancelled && (
          <Button size="sm" kind="ghost" onClick={() => setEditing(true)} data-testid="tab-delivery.edit">
            {tr('ws.cashier.customerDelivery.edit')}
          </Button>
        )}
      </span>
      <strong style={{ overflowWrap: 'anywhere' }}>
        <bdi>{d.address}</bdi>
      </strong>
      <span style={muted}>
        <bdi>{d.customer_name}</bdi> · <bdi dir="ltr">{d.phone}</bdi>
      </span>
      {d.note && (
        <span style={{ ...muted, overflowWrap: 'anywhere' }}>
          <bdi>{d.note}</bdi>
        </span>
      )}
      <span style={muted}>{tr('ws.cashier.customerDelivery.with', { name: d.driver_name })}</span>
      {d.due_iqd > 0 && <span style={muted}>{tr('ws.cashier.customerDelivery.driverCollects', { amount: formatIQD(d.due_iqd, locale) })}</span>}
      {editing && <EditDialog delivery={d} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditDialog({ delivery: d, onClose }: { delivery: CustomerDelivery; onClose: () => void }) {
  const { tr } = useLocale();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<DeliveryDraft>({ name: d.customer_name, phone: d.phone, address: d.address, note: d.note ?? '', driverId: d.driver_id });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const block = deliveryBlock(draft);

  async function save() {
    if (busy || block) return;
    setBusy(true);
    setError(null);
    try {
      await saveDelivery(d.tab_id, draft);
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    } finally {
      void qc.invalidateQueries({ queryKey: DK.all });
    }
  }

  return (
    <Modal
      title={tr('ws.cashier.customerDelivery.editTitle')}
      size="sm"
      dismissible={!busy}
      onClose={onClose}
      footer={(close) => (
        <>
          <Button onClick={close} disabled={busy}>
            {tr('common.cancel')}
          </Button>
          <Button
            kind="primary"
            busy={busy}
            disabled={block !== null}
            disabledReason={block ? tr(`ws.cashier.customerDelivery.block.${block}`) : undefined}
            onClick={() => void save()}
            data-testid="delivery.save"
          >
            {tr('common.save')}
          </Button>
        </>
      )}
    >
      <DeliveryFields value={draft} onChange={setDraft} disabled={busy} />
      {d.step === 'on_the_way' && draft.driverId !== d.driver_id && <p style={muted}>{tr('ws.cashier.customerDelivery.driverRestart')}</p>}
      {error ? <ErrorText error={error} /> : null}
    </Modal>
  );
}
