/**
 * An action the assistant proposed (Majed 2026-12-17: the assistant does the
 * owner's errands, every one confirmed first; a manager's too since 0463). The card lists exactly what
 * will change, read by the server from the records themselves; nothing runs
 * until Confirm, which calls assistant-action and runs the steps as
 * whoever pressed, through the same RPCs the pages call. A PIN card (a refund,
 * a void) takes their PIN here; it goes to the server once and is never kept.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ActionProposal } from '@touch/core/assistant/actions';
import { useLocale } from '../../lib/i18n';
import { Button, inputStyle } from '../../components/ui';
import { digitsOnly } from '../../components/inputs';
import { errorToMessageKey, errorCodeToMessageKey } from '../../lib/errors';
import { QK, decideAction } from './api';
import { cardView, pinOk, statusKey } from './actionCardLogic';

export function ActionCard({ messageId, conversationId, proposal }: { messageId: string; conversationId: string | null; proposal: ActionProposal }) {
  const { tr, locale } = useLocale();
  const qc = useQueryClient();
  // The answer of this view's own press, ahead of the refetched row.
  const [shown, setShown] = useState<ActionProposal>(proposal);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const current = shown.status === 'proposed' && proposal.status !== 'proposed' ? proposal : shown;
  const view = cardView(current, Date.now());

  const press = async (decision: 'confirm' | 'cancel') => {
    setBusy(decision);
    setError(null);
    try {
      const res = await decideAction(messageId, current.id, decision, view.needsPin && decision === 'confirm' ? pin.trim() : undefined);
      setShown(res.proposal);
      setPin('');
      // What changed may be on any page; the chat's own rows first.
      if (conversationId) void qc.invalidateQueries({ queryKey: QK.messages(conversationId) });
      // A run that stopped half-way changed something too.
      if (decision === 'confirm') void qc.invalidateQueries();
    } catch (e) {
      setError(e);
      if (conversationId) void qc.invalidateQueries({ queryKey: QK.messages(conversationId) });
    } finally {
      setBusy(null);
    }
  };

  const title = locale === 'ar' ? current.title_ar : current.title_en;
  const border = current.risk === 'normal' ? 'var(--tp-border-strong)' : current.risk === 'money' ? 'var(--tp-warn-mark)' : 'var(--tp-danger)';
  return (
    <section
      data-action-card={current.action}
      aria-label={title}
      style={{
        border: `1px solid ${border}`,
        borderInlineStartWidth: 4,
        borderRadius: 'var(--tp-radius-panel)',
        background: 'var(--tp-surface-2)',
        paddingBlock: 'var(--tp-sp-3)',
        paddingInline: 'var(--tp-sp-3)',
        display: 'grid',
        gap: 'var(--tp-sp-2)',
      }}
    >
      <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'baseline', flexWrap: 'wrap' }}>
        <h3 style={{ fontSize: 'var(--tp-fs-md)', fontWeight: 700, margin: 0 }}>{title}</h3>
        {current.risk !== 'normal' && (
          <span style={{ fontSize: 'var(--tp-fs-xs)', fontWeight: 600, color: current.risk === 'money' ? 'var(--tp-warn-mark)' : 'var(--tp-danger-fg)' }}>
            {tr(current.risk === 'money' ? 'ws.owner.assistant.action.riskMoney' : 'ws.owner.assistant.action.riskFinal')}
          </span>
        )}
        <span style={{ marginInlineStart: 'auto', fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr(statusKey(view.state))}</span>
      </div>

      <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(7rem, max-content) 1fr', columnGap: 'var(--tp-sp-3)', rowGap: '0.2rem', margin: 0, fontSize: 'var(--tp-fs-sm)' }}>
        {current.lines.map((l, i) => (
          <div key={i} style={{ display: 'contents' }}>
            <dt style={{ color: 'var(--tp-muted-fg)' }} dir="auto">
              {l.label}
            </dt>
            <dd style={{ margin: 0, fontWeight: 600 }} dir="auto">
              {l.value}
            </dd>
          </div>
        ))}
      </dl>

      {view.state === 'done' && <p style={{ fontSize: 'var(--tp-fs-sm)', margin: 0 }}>{tr('ws.owner.assistant.action.done')}</p>}
      {view.failure && (
        <div role="alert" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-danger-fg)', display: 'grid', gap: '0.15rem' }}>
          <span>{tr(errorCodeToMessageKey(view.failure.code))}</span>
          <span style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.action.failed', { step: String(view.failure.step), total: String(view.failure.total) })}</span>
          {view.failure.done > 0 && <span style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.action.partial', { done: String(view.failure.done) })}</span>}
        </div>
      )}

      {view.canDecide && (
        <>
          <p style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', margin: 0 }}>{tr('ws.owner.assistant.action.lead')}</p>
          {view.needsPin && (
            <label style={{ display: 'grid', gap: '0.2rem', fontSize: 'var(--tp-fs-sm)', maxInlineSize: '12rem' }}>
              {tr('ws.owner.assistant.action.pinLabel')}
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={pin}
                onChange={(e) => setPin(digitsOnly(e.target.value).slice(0, 12))}
                style={inputStyle}
              />
            </label>
          )}
          {error !== null && (
            <p role="alert" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-danger-fg)', margin: 0 }}>
              {tr(errorToMessageKey(error))}
            </p>
          )}
          <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
            <Button kind={current.risk === 'final' ? 'danger' : 'primary'} onClick={() => void press('confirm')} busy={busy === 'confirm'} disabled={busy !== null || (view.needsPin && !pinOk(pin))}>
              {tr('ws.owner.assistant.action.confirm')}
            </Button>
            <Button kind="ghost" onClick={() => void press('cancel')} busy={busy === 'cancel'} disabled={busy !== null}>
              {tr('ws.owner.assistant.action.cancel')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
