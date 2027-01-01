/**
 * How a scanned receipt was paid (0472): from the safe, from the bank, not
 * paid yet, or already written down somewhere else, and how much. Shared by the
 * review (ReceiptReview.tsx) and the later payment of a receipt still owed
 * (BookedReceipts.tsx), which has no "not paid yet" to offer.
 *
 * The safe is said as it is now and as it will be. A payment above what it
 * holds is shown, not refused: the paper proves the money already left, and a
 * safe nobody has counted yet reads 0.
 */
import { formatIQD, isolate } from '@touch/i18n';
import { useLocale } from '../../../lib/i18n';
import { Field, inputStyle } from '../../../components/ui';
import { MessagePresenter, SegmentedControl } from '../../../components/kit';
import { PAID_FROM, parsePaid, type PaidFrom, type ReceiptDetail } from './receiptLogic';

export interface PaymentDraft {
  from: PaidFrom;
  /** As typed. */
  amount: string;
}

/** The amount to send, or null when it is missing or not one; "already recorded" needs none. */
export function paymentReady(p: PaymentDraft): boolean {
  return p.from === 'already' || parsePaid(p.amount) !== null;
}

export function PaymentFields({
  value,
  onChange,
  safeBalance,
  printed,
  allowLater = true,
  driver = null,
  disabled,
}: {
  value: PaymentDraft;
  onChange: (next: PaymentDraft) => void;
  safeBalance: number | null;
  /** The total on the paper, said when the amount typed is another one. */
  printed: number | null;
  allowLater?: boolean;
  /**
   * Filed by a driver (0478). Once its total came off their cash that is how it was paid, and only the
   * amount can be corrected; before that, their cash is one more choice.
   */
  driver?: ReceiptDetail['driver'];
  disabled: boolean;
}) {
  const { tr, locale } = useLocale();
  const amount = parsePaid(value.amount);
  const after = value.from === 'safe' && safeBalance !== null && amount !== null ? safeBalance - amount : null;
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-2)' }} data-testid="receipt.payment">
      <Field label={tr('ws.receipts.review.pay.from')} group style={{ marginBlockEnd: 0 }}>
        <SegmentedControl
          value={value.from}
          onChange={(from) => onChange({ ...value, from })}
          options={(driver === null ? PAID_FROM : driver.off_balance_iqd !== null ? (['driver'] as const) : (['driver', ...PAID_FROM] as const)).filter((f) => allowLater || f !== 'later').map((f) => ({
            value: f,
            label: tr(`ws.receipts.review.pay.${f}`),
            disabled,
            testId: `receipt.pay.${f}`,
          }))}
        />
      </Field>
      {value.from !== 'already' && (
        <Field
          label={tr(value.from === 'later' ? 'ws.receipts.review.pay.owed' : 'ws.receipts.review.pay.amount')}
          required
          style={{ marginBlockEnd: 0, maxInlineSize: '18rem' }}
          error={amount === null ? tr('ws.receipts.review.pay.amountBad') : undefined}
          hint={printed !== null && amount !== printed ? tr('ws.receipts.review.pay.printed', { amount: formatIQD(printed, locale) }) : undefined}
        >
          <input
            style={inputStyle}
            dir="ltr"
            inputMode="numeric"
            value={value.amount}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, amount: digitsOnly(e.target.value) })}
            data-testid="receipt.pay.amount"
          />
        </Field>
      )}
      {after !== null && (
        <MessagePresenter
          tone={after < 0 ? 'refused' : 'info'}
          icon="banknote"
          message={tr(after < 0 ? 'ws.receipts.review.pay.safeBelow' : 'ws.receipts.review.pay.safeAfter', {
            balance: formatIQD(safeBalance ?? 0, locale),
            after: formatIQD(after, locale),
          })}
        />
      )}
      {driver !== null && value.from === 'driver' && (
        <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr(driver.off_balance_iqd !== null ? 'ws.receipts.review.pay.driverHint' : 'ws.receipts.review.pay.driverTake', { name: isolate(driver.name) })}</p>
      )}
      {(value.from === 'later' || value.from === 'already') && (
        <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
          {tr(value.from === 'later' ? 'ws.receipts.review.pay.laterHint' : 'ws.receipts.review.pay.alreadyHint')}
        </p>
      )}
    </div>
  );
}

/** Dinars as typed, an Arabic keyboard's digits included; nothing else survives. */
function digitsOnly(v: string): string {
  return v
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[^0-9]/g, '')
    .slice(0, 10);
}
