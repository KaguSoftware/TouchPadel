/**
 * Reopen today's closed business day (app.reopen_day, 0468): a reason, then a
 * manager PIN, both kept in the audit log. A day closed by accident in the
 * afternoon otherwise stopped every sale until the next one.
 *
 * appRpc proves the PIN first (reopen_day is in PIN_GATED_RPCS). A PIN refusal
 * stays on the PIN prompt; every other one comes back to this dialog. When the
 * day's cash is already in the safe (DAY_CASH_HANDED_IN), the way to the Safe
 * page sits under the message: that entry is taken back there first.
 */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { appRpc } from '../../lib/appRpc';
import { deviceId } from '../../lib/idem';
import { useLocale } from '../../lib/i18n';
import { Button, ErrorText, Field, Modal, inputStyle } from '../../components/ui';
import { PinPromptOverlay } from '../../components/kit';
import { useToast } from '../../components/toast';
import { errorCodeOf, isPinRefusal } from './dayCloseLogic';

/** app.reopen_day's ceiling for the reason. */
const REASON_MAX = 300;

export function ReopenDayDialog({ date, onClose, onDone }: { /** The day as shown, already formatted. */ date: string; onClose: () => void; onDone: () => void }) {
  const { tr } = useLocale();
  const navigate = useNavigate();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pinError, setPinError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const missing = reason.trim() === '';

  function next() {
    setTried(true);
    setError(null);
    if (missing) return;
    setPinError(null);
    setPinOpen(true);
  }

  async function submit(pin: string) {
    setBusy(true);
    setPinError(null);
    try {
      await appRpc('reopen_day', { p_pin: pin, p_reason: reason.trim(), p_device_id: deviceId() });
      toast.ok(tr('ws.manager.dayClose.reopen.toast', { date }));
      onDone();
    } catch (e) {
      if (isPinRefusal(e)) {
        setPinError(e);
      } else {
        setPinOpen(false);
        setError(e);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        title={tr('ws.manager.dayClose.reopen.title', { date })}
        size="sm"
        dismissible={!busy}
        onClose={onClose}
        footer={(close) => (
          <>
            <Button onClick={close} disabled={busy}>
              {tr('common.cancel')}
            </Button>
            <Button kind="primary" icon="lock" busy={busy} onClick={next}>
              {tr('ws.manager.dayClose.reopen.confirm')}
            </Button>
          </>
        )}
      >
        <p style={{ marginBlockStart: 0, fontSize: 'var(--tp-fs-sm)' }}>{tr('ws.manager.dayClose.reopen.lead')}</p>
        <Field label={tr('ws.manager.dayClose.reopen.reason')} error={tried && missing ? tr('op.errors.REASON_REQUIRED') : undefined} required>
          <input
            style={inputStyle}
            value={reason}
            maxLength={REASON_MAX}
            dir="auto"
            autoComplete="off"
            autoFocus
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && next()}
          />
        </Field>
        <ErrorText error={error} />
        {errorCodeOf(error) === 'DAY_CASH_HANDED_IN' && (
          <Button kind="soft" icon="banknote" iconEnd="arrowUpRight" onClick={() => void navigate({ href: '/safe' })}>
            {tr('ws.manager.dayClose.reopen.openSafe')}
          </Button>
        )}
      </Modal>
      {pinOpen && (
        <PinPromptOverlay
          action={tr('ws.manager.dayClose.reopen.pinAction', { date })}
          busy={busy}
          error={pinError}
          onSubmit={(pin) => void submit(pin)}
          onCancel={() => setPinOpen(false)}
        />
      )}
    </>
  );
}
