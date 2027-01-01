/** The driver's two reads and the three steps of a delivery, shared by Today's board and the pages. */
import { Alert } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatIQD } from '@touch/i18n';
import { useLocale } from '../../../i18n/LocaleProvider';
import { useToast } from '../../../components/overlays';
import { clearStaffIntentKey, staffIntentKey } from '../../../lib/idempotency';
import { mapStaffError } from '../edge';
import { staffKeys } from '../keys';
import { fetchDeliveries, fetchDriverCash, moveDelivery, payDelivery } from './api';
import { nextAction, type Delivery, type DeliveryMethod } from './logic';

const POLL_MS = 30_000;

export function useDeliveries(venue: string) {
  return useQuery({
    queryKey: staffKeys.deliveries(venue),
    queryFn: () => fetchDeliveries(venue),
    enabled: venue !== '',
    refetchInterval: POLL_MS,
  });
}

export function useDriverCash(venue: string) {
  return useQuery({
    queryKey: staffKeys.driverCash(venue),
    queryFn: () => fetchDriverCash(venue),
    enabled: venue !== '',
    refetchInterval: POLL_MS,
  });
}

/** `advance` does what the delivery asks for next; taking the payment asks how, then asks again. */
export function useDeliveryActions(venue: string) {
  const { t, locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: staffKeys.deliveries(venue) }),
      queryClient.invalidateQueries({ queryKey: staffKeys.driverCash(venue) }),
    ]);

  const step = useMutation({
    mutationKey: staffKeys.mutation('delivery_pay'),
    mutationFn: (v: { id: string; step: 'on_the_way' | 'delivered' }) => moveDelivery(v.id, v.step),
    onError: (err) => toast(t(mapStaffError(err)), 'error'),
    // A refusal means the list on screen is old: read it again either way.
    onSettled: refresh,
  });

  const pay = useMutation({
    mutationKey: staffKeys.mutation('delivery_pay'),
    mutationFn: async (v: { id: string; method: DeliveryMethod; total: number }) => {
      const intent = `delivery_pay:${v.id}:${v.method}:${v.total}`;
      await payDelivery(v.id, v.method, v.total, staffIntentKey(intent, 'delivery_pay'));
      clearStaffIntentKey(intent);
    },
    onSuccess: () => toast(t('staff.driver.pay.done'), 'success'),
    onError: (err) => toast(t(mapStaffError(err)), 'error'),
    onSettled: refresh,
  });

  const confirm = (d: Delivery, method: DeliveryMethod) => {
    const amount = formatIQD(d.due_iqd, locale);
    Alert.alert(
      t(method === 'cash' ? 'staff.driver.pay.cashConfirm' : 'staff.driver.pay.cardConfirm', { amount }),
      t(method === 'cash' ? 'staff.driver.pay.cashBody' : 'staff.driver.pay.cardBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('staff.driver.pay.yes'),
          onPress: () => pay.mutate({ id: d.id, method, total: d.total_iqd }),
        },
      ],
    );
  };

  const advance = (d: Delivery) => {
    if (step.isPending || pay.isPending) return;
    const action = nextAction(d);
    if (action === 'on_the_way' || action === 'delivered') {
      step.mutate({ id: d.id, step: action });
    } else if (action === 'paid') {
      Alert.alert(t('staff.driver.pay.title', { amount: formatIQD(d.due_iqd, locale) }), undefined, [
        { text: t('staff.driver.pay.cash'), onPress: () => confirm(d, 'cash') },
        { text: t('staff.driver.pay.card'), onPress: () => confirm(d, 'card') },
        { text: t('common.cancel'), style: 'cancel' },
      ]);
    }
  };

  const busyId = step.isPending ? step.variables.id : pay.isPending ? pay.variables.id : null;
  return { advance, busyId };
}
