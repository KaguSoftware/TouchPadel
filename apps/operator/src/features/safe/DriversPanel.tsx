/**
 * Drivers' cash on the Safe page (0478; Kemal, 2027-01-01): who holds how
 * much, giving and topping up, taking it back, counting it, and what moved it.
 * The phone shows the driver the same balance and the same entries.
 *
 * Giving leaves the safe and handing back returns to it in the same write, so
 * the two never disagree. Deliveries paid in cash and scanned receipts arrive
 * by themselves.
 */
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDateTime, formatIQD, isolate } from '@touch/i18n';
import { appRpc } from '../../lib/appRpc';
import { refusalCode } from '../protocols/errors';
import { keyForValues } from '../../lib/valueKeys';
import { useLocale } from '../../lib/i18n';
import { useToast } from '../../components/toast';
import { Button, ErrorText, Field, Modal, Skeleton, inputStyle } from '../../components/ui';
import { MoneyInput } from '../../components/inputs';
import { Money, Panel, StatusBadge, ViewMore, useListCap } from '../../components/kit';
import { SK, useSafeBalance } from './api';
import { NOTE_MAX } from './safeLogic';
import { canTakeBack, driverBlock, readDriverHistory, readDrivers, type DriverAction, type DriverBalance, type DriverEntry } from './driversLogic';

const muted = { color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' } as const;

export function useDriversCash() {
  return useQuery({
    queryKey: SK.drivers,
    queryFn: async () => readDrivers(await appRpc<unknown>('driver_cash_overview', {})),
    refetchInterval: 60_000,
  });
}

/** A balance as a person says it: what they hold, or what the club owes them. */
function Balance({ iqd }: { iqd: number }) {
  const { tr } = useLocale();
  return (
    <span style={{ display: 'grid', justifyItems: 'end' }}>
      <Money amount={Math.abs(iqd)} strong />
      {iqd < 0 && <span style={{ ...muted, color: 'var(--tp-warn-fg)' }}>{tr('ws.safe.drivers.owed')}</span>}
    </span>
  );
}

export function DriversPanel() {
  const { tr, locale } = useLocale();
  const q = useDriversCash();
  const [open, setOpen] = useState<{ driver: DriverBalance; action: DriverAction | 'history' } | null>(null);
  const drivers = q.data?.drivers ?? [];
  const act = (driver: DriverBalance, action: DriverAction | 'history') => () => setOpen({ driver, action });
  return (
    <Panel
      title={tr('ws.safe.drivers.title')}
      actions={q.data && drivers.length > 0 ? <span style={{ ...muted, fontWeight: 600 }}>{formatIQD(q.data.totalIqd, locale)}</span> : undefined}
    >
      {q.isLoading ? (
        <Skeleton lines={2} />
      ) : q.isSuccess && drivers.length === 0 ? (
        <p style={{ ...muted, margin: 0 }}>{tr('ws.safe.drivers.none')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-4)' }} data-testid="safe.drivers">
          {drivers.map((d) => (
            <li key={d.staffId} data-testid={`safe.driver.${d.staffId}`} style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
                <span style={{ display: 'grid', minInlineSize: 0 }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>
                    <bdi>{d.name}</bdi>
                  </strong>
                  {d.toCheckIqd > 0 && <span style={muted}>{tr('ws.safe.drivers.toCheck', { amount: formatIQD(d.toCheckIqd, locale) })}</span>}
                </span>
                <Balance iqd={d.balanceIqd} />
              </span>
              <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-1-5)' }}>
                {d.isDriver && (
                  <Button size="sm" kind="soft" onClick={act(d, 'given')} data-testid={`safe.driver.give.${d.staffId}`}>
                    {tr('ws.safe.drivers.actions.given')}
                  </Button>
                )}
                <Button size="sm" disabled={d.balanceIqd <= 0} onClick={act(d, 'handed_back')} data-testid={`safe.driver.back.${d.staffId}`}>
                  {tr('ws.safe.drivers.actions.handed_back')}
                </Button>
                <Button size="sm" kind="ghost" onClick={act(d, 'count')} data-testid={`safe.driver.count.${d.staffId}`}>
                  {tr('ws.safe.drivers.actions.count')}
                </Button>
                <Button size="sm" kind="ghost" onClick={act(d, 'history')} data-testid={`safe.driver.history.${d.staffId}`}>
                  {tr('ws.safe.drivers.actions.history')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={q.error} style={{ marginBlock: 0 }} />
      {open &&
        (open.action === 'history' ? (
          <HistoryDialog driver={open.driver} onClose={() => setOpen(null)} />
        ) : (
          // The live row, not the one pressed: a balance that moves under the dialog is shown.
          <ActionDialog
            driver={drivers.find((d) => d.staffId === open.driver.staffId) ?? open.driver}
            action={open.action}
            onClose={() => setOpen(null)}
          />
        ))}
    </Panel>
  );
}

function ActionDialog({ driver, action, onClose }: { driver: DriverBalance; action: DriverAction; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const safe = useSafeBalance(action === 'given');
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const keys = useRef(new Map<string, string>());
  const block = driverBlock(action, amount, note, driver.balanceIqd, safe);
  const name = isolate(driver.name);

  const run = useMutation({
    mutationFn: () => {
      const key = keyForValues(keys.current, [action, amount, note, driver.balanceIqd], () => `driver_cash.${action}:${crypto.randomUUID()}`);
      const common = { p_driver_id: driver.staffId, p_note: note.trim() || null, p_idempotency_key: key };
      return action === 'count'
        ? appRpc<unknown>('driver_cash_count', { ...common, p_counted_iqd: amount, p_expected_iqd: driver.balanceIqd })
        : appRpc<unknown>('driver_cash_move', { ...common, p_kind: action, p_amount_iqd: amount });
    },
    onSuccess: () => {
      toast.ok(tr(`ws.safe.drivers.done.${action}`, { amount: formatIQD(amount ?? 0, locale), name }));
      void qc.invalidateQueries({ queryKey: SK.all });
      onClose();
    },
    onError: (e) => ['DRIVER_CASH_CHANGED', 'DRIVER_NOT_ENOUGH', 'SAFE_NOT_ENOUGH'].includes(refusalCode(e) ?? '') && void qc.invalidateQueries({ queryKey: SK.all }),
  });

  return (
    <Modal
      title={tr(`ws.safe.drivers.titles.${action}`, { name })}
      size="sm"
      onClose={onClose}
      dismissible={!run.isPending}
      footer={(close) => (
        <>
          <Button onClick={close} disabled={run.isPending}>
            {tr('common.cancel')}
          </Button>
          <Button
            kind="primary"
            icon="check"
            busy={run.isPending}
            disabled={block !== null}
            disabledReason={block ? tr(`ws.safe.drivers.block.${block}`) : undefined}
            onClick={() => run.mutate()}
            data-testid="safe.driver.confirm"
          >
            {tr(`ws.safe.drivers.actions.${action}`)}
          </Button>
        </>
      )}
    >
      <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
          <span style={muted}>{tr('ws.safe.drivers.holds')}</span>
          <Balance iqd={driver.balanceIqd} />
        </div>
        {action === 'given' && safe !== null && (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
            <span style={muted}>{tr('ws.safe.balance.label')}</span>
            <Money amount={safe} strong />
          </div>
        )}
        <Field label={tr(action === 'count' ? 'ws.safe.counting.counted' : 'ws.safe.move.amount')} required style={{ marginBlockEnd: 0 }}>
          <MoneyInput allowEmpty value={amount} onChange={setAmount} max={1_000_000_000} disabled={run.isPending} />
        </Field>
        <Field label={tr(action === 'count' ? 'ws.safe.drivers.reason' : 'ws.safe.move.note')} optional={action !== 'count'} style={{ marginBlockEnd: 0 }}>
          <input
            style={inputStyle}
            value={note}
            maxLength={NOTE_MAX}
            disabled={run.isPending}
            onChange={(e) => setNote(e.target.value)}
            data-testid="safe.driver.note"
          />
        </Field>
        <ErrorText error={run.error} style={{ marginBlock: 0 }} />
      </div>
    </Modal>
  );
}

function HistoryDialog({ driver, onClose }: { driver: DriverBalance; onClose: () => void }) {
  const { tr } = useLocale();
  const q = useQuery({
    queryKey: SK.driverHistory(driver.staffId),
    queryFn: async () => readDriverHistory(await appRpc<unknown>('driver_cash_history', { p_driver_id: driver.staffId })),
  });
  const cap = useListCap(q.data ?? []);
  return (
    <Modal title={tr('ws.safe.drivers.titles.history', { name: isolate(driver.name) })} onClose={onClose}>
      {q.isLoading ? (
        <Skeleton lines={4} />
      ) : q.isSuccess && q.data.length === 0 ? (
        <p style={{ ...muted, margin: 0 }}>{tr('ws.safe.drivers.noEntries')}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} data-testid="safe.driver.entries">
          {cap.shown.map((e) => (
            <HistoryRow key={e.id} entry={e} />
          ))}
        </ul>
      )}
      <ViewMore hidden={cap.hidden} open={cap.open} onToggle={cap.toggle} />
      <ErrorText error={q.error} />
    </Modal>
  );
}

function HistoryRow({ entry: e }: { entry: DriverEntry }) {
  const { tr, locale } = useLocale();
  const qc = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => appRpc<unknown>('driver_cash_void', { p_id: e.id, p_reason: (reason ?? '').trim() }),
    onSuccess: () => {
      setReason(null);
      void qc.invalidateQueries({ queryKey: SK.all });
    },
  });
  const meta = [
    formatDateTime(new Date(e.loggedAt), locale),
    e.loggedByName ? tr('ws.safe.ledger.by', { name: isolate(e.loggedByName) }) : null,
    e.note ? isolate(e.note) : null,
    e.correctedFromIqd !== null ? tr('ws.safe.drivers.corrected', { amount: formatIQD(e.correctedFromIqd, locale) }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <li data-testid={`safe.driver.entry.${e.id}`} style={{ display: 'grid', gap: 'var(--tp-sp-1)', paddingBlock: 'var(--tp-sp-2-5)', borderBlockEnd: '1px solid var(--tp-border)', opacity: e.voided ? 0.7 : undefined }}>
      <span style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
        <span style={{ fontWeight: 600, overflowWrap: 'anywhere', textDecoration: e.voided ? 'line-through' : undefined }}>
          {tr(`ws.safe.drivers.kinds.${e.kind}`)}
          {e.supplierName && (
            <>
              {' · '}
              <bdi>{e.supplierName}</bdi>
            </>
          )}
        </span>
        <span dir="ltr" style={{ fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', textDecoration: e.voided ? 'line-through' : undefined, color: !e.voided && e.deltaIqd > 0 ? 'var(--tp-success-fg)' : undefined }}>
          {e.deltaIqd > 0 ? '+' : e.deltaIqd < 0 ? '−' : ''}
          {formatIQD(Math.abs(e.deltaIqd), locale)}
        </span>
      </span>
      <span style={{ ...muted, overflowWrap: 'anywhere' }}>{meta}</span>
      <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
        {e.voided ? (
          <span style={{ ...muted, color: 'var(--tp-danger-fg)' }}>{tr('ws.safe.drivers.voided', { reason: isolate(e.voidReason ?? '') })}</span>
        ) : (
          <span style={muted}>{e.balanceAfterIqd !== null && tr('ws.safe.ledger.balanceAfter', { amount: formatIQD(e.balanceAfterIqd, locale) })}</span>
        )}
        {!e.voided && e.kind === 'receipt' && e.receiptStatus !== 'confirmed' && <StatusBadge size="sm" tone="warn" label={tr('ws.safe.drivers.notChecked')} />}
        {canTakeBack(e) && reason === null && (
          <Button size="sm" kind="ghost" icon="undo" onClick={() => setReason('')} data-testid={`safe.driver.void.${e.id}`}>
            {tr('ws.safe.ledger.void.action')}
          </Button>
        )}
      </span>
      {reason !== null && (
        <span style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'center' }}>
          <input
            style={{ ...inputStyle, flex: 1 }}
            autoFocus
            aria-label={tr('ws.safe.ledger.void.reason')}
            placeholder={tr('ws.safe.ledger.void.reason')}
            value={reason}
            maxLength={NOTE_MAX}
            onChange={(ev) => setReason(ev.target.value)}
            data-testid="safe.driver.void.reason"
          />
          <Button size="sm" kind="danger" busy={run.isPending} disabled={!reason.trim()} onClick={() => run.mutate()} data-testid="safe.driver.void.confirm">
            {tr('ws.safe.ledger.void.confirm')}
          </Button>
        </span>
      )}
      <ErrorText error={run.error} style={{ marginBlock: 0 }} />
    </li>
  );
}
