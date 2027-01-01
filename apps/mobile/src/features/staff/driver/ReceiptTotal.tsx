/**
 * A scanned receipt's total, taken off the driver's cash (0478): filled in from
 * the reading when it arrives, unless the driver has typed already.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { formatIQD } from '@touch/i18n';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space } from '../../../theme';
import { Button, Card, ErrorText, Field, Hint, MicroLabel } from '../../../components/ui';
import { useToast } from '../../../components/overlays';
import { clearStaffIntentKey, staffIntentKey } from '../../../lib/idempotency';
import { mapStaffError } from '../edge';
import { staffKeys } from '../keys';
import { takeReceiptOffCash } from './api';
import { parseTotal } from './logic';

export function ReceiptTotal({
  venue,
  receiptId,
  readTotal,
  reading,
  onDone,
}: {
  venue: string;
  receiptId: string;
  readTotal: number | null;
  reading: boolean;
  onDone: () => void;
}) {
  const { t, locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = typed ?? (readTotal !== null ? String(readTotal) : '');

  const send = useMutation({
    mutationKey: staffKeys.mutation('receipt_balance'),
    mutationFn: async (amount: number) => {
      const intent = `receipt_balance:${receiptId}:${amount}`;
      const left = await takeReceiptOffCash(receiptId, amount, staffIntentKey(intent, 'receipt_balance'));
      clearStaffIntentKey(intent);
      return left;
    },
    onSuccess: (left) => {
      toast(t('staff.driver.receipt.sent', { amount: formatIQD(left, locale) }), 'success');
      void queryClient.invalidateQueries({ queryKey: staffKeys.myReceipts(venue) });
      void queryClient.invalidateQueries({ queryKey: staffKeys.driverCash(venue) });
      onDone();
    },
    onError: (err) => setError(t(mapStaffError(err))),
  });

  const onSend = () => {
    const amount = parseTotal(value);
    setError(amount === null ? t('staff.driver.receipt.invalid') : null);
    if (amount !== null) send.mutate(amount);
  };

  return (
    <Card style={{ padding: space.m, gap: space.sm }}>
      <MicroLabel>{t('staff.driver.receipt.title')}</MicroLabel>
      <Hint>{t(reading && value === '' ? 'staff.driver.receipt.reading' : 'staff.driver.receipt.hint')}</Hint>
      <Field
        testID="driver.receipt.amount"
        label={t('staff.driver.receipt.amount')}
        unit={t('staff.driver.receipt.iqd')}
        keyboardType="numeric"
        value={value}
        onChangeText={setTyped}
      />
      <ErrorText>{error}</ErrorText>
      <Button
        testID="driver.receipt.send"
        label={t('staff.driver.receipt.send')}
        variant="cta"
        busy={send.isPending}
        onPress={onSend}
      />
    </Card>
  );
}
