/**
 * The top of a driver's Today (Kemal, 2027-01-01): the cash they hold, what is
 * to deliver with the next step on each order, and what was finished in the
 * last day. Also the whole of app/(staff)/staff-deliveries.tsx, which someone
 * who drives as a second job opens, there without the cash card.
 */
import { View } from 'react-native';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space } from '../../../theme';
import { Hint, MicroLabel } from '../../../components/ui';
import { ErrorState, SkeletonList } from '../../../components/states';
import { useRouter } from '../../../navigation/useRouter';
import { mapStaffError } from '../edge';
import { useDeliveries, useDeliveryActions, useDriverCash } from './hooks';
import { deliveryDone } from './logic';
import { CashCard, DeliveryCard } from './parts';

export function DriverBoard({ venue, cash = true }: { venue: string; cash?: boolean }) {
  const { t } = useLocale();
  const router = useRouter();
  const deliveries = useDeliveries(venue);
  const balance = useDriverCash(cash ? venue : '');
  const { advance, busyId } = useDeliveryActions(venue);
  const all = deliveries.data ?? [];
  const todo = all.filter((d) => !deliveryDone(d));
  // The newest first: what was just finished is what gets looked at.
  const done = all.filter(deliveryDone).reverse();
  const card = (d: (typeof all)[number]) => (
    <DeliveryCard
      key={d.id}
      delivery={d}
      busy={busyId === d.id}
      onOpen={() => router.push({ pathname: '/staff-delivery', params: { id: d.id } })}
      onAdvance={() => advance(d)}
    />
  );
  return (
    <View testID="driver.board" style={{ gap: space.sm }}>
      {cash ? (
        <CashCard
          balance={balance.data?.balance_iqd ?? null}
          onOpen={() => router.push('/staff-driver-cash')}
          onScan={() => router.push('/staff-receipt')}
        />
      ) : null}
      <MicroLabel style={{ paddingStart: 4 }}>{t('staff.driver.board.deliveries')}</MicroLabel>
      {deliveries.isPending && venue !== '' ? (
        <SkeletonList rows={2} height={110} />
      ) : deliveries.isError && !deliveries.data ? (
        <ErrorState
          testID="driver.error"
          title={t('errors.loadFailedTitle')}
          message={t(mapStaffError(deliveries.error))}
          retryLabel={t('common.retry')}
          onRetry={() => void deliveries.refetch()}
        />
      ) : todo.length === 0 ? (
        <Hint>{t('staff.driver.board.none')}</Hint>
      ) : (
        todo.map(card)
      )}
      {done.length > 0 ? (
        <>
          <MicroLabel style={{ paddingStart: 4 }}>{t('staff.driver.board.finished')}</MicroLabel>
          {done.map(card)}
        </>
      ) : null}
    </View>
  );
}
