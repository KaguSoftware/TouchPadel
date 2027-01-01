/** The pieces the driver's Today, list and pages share: the cash card and one delivery's card. */
import { Pressable, View } from 'react-native';
import { formatIQD, isolate } from '@touch/i18n';
import { Text } from '../../../i18n/text';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space, useTheme } from '../../../theme';
import { Button, Card, MicroLabel } from '../../../components/ui';
import { ChevronIcon } from '../../../components/icons';
import { Tag } from '../checklists/parts';
import { deliveryState, nextAction, type Delivery, type DeliveryState } from './logic';

const TONE: Record<DeliveryState, 'info' | 'warn' | 'good' | 'bad'> = {
  assigned: 'info',
  on_the_way: 'info',
  delivered: 'warn',
  paid: 'good',
  cancelled: 'bad',
};

/** What to collect, or how it was paid: one line, the same words everywhere. */
export function useMoneyLine(): (d: Delivery) => string {
  const { t, locale } = useLocale();
  return (d) => {
    if (d.cancelled) return t('staff.driver.card.cancelled');
    if (!d.paid) return t('staff.driver.card.collect', { amount: formatIQD(d.due_iqd, locale) });
    if (d.step !== 'delivered') return t('staff.driver.card.alreadyPaid');
    return t(d.paid_by === 'card' ? 'staff.driver.card.paidCard' : 'staff.driver.card.paidCash', {
      amount: formatIQD(d.total_iqd, locale),
    });
  };
}

export function DeliveryTag({ delivery }: { delivery: Delivery }) {
  const { t } = useLocale();
  const state = deliveryState(delivery);
  return <Tag tone={TONE[state]} label={t(`staff.driver.step.${state}`)} />;
}

export function DeliveryCard({
  delivery,
  busy,
  onOpen,
  onAdvance,
}: {
  delivery: Delivery;
  busy: boolean;
  onOpen: () => void;
  onAdvance: () => void;
}) {
  const { t } = useLocale();
  const { colors, fonts } = useTheme();
  const money = useMoneyLine();
  const action = nextAction(delivery);
  return (
    <Card style={{ padding: space.m, gap: space.sm }}>
      <Pressable
        testID={`delivery.open.${delivery.id}`}
        accessibilityRole="button"
        onPress={onOpen}
        style={{ gap: 4 }}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.s }}>
          <DeliveryTag delivery={delivery} />
          <ChevronIcon size={16} color={colors.mut} />
        </View>
        <Text style={{ fontFamily: fonts.body700, fontSize: 16, color: colors.ink }}>
          {delivery.address ? isolate(delivery.address) : ''}
        </Text>
        <Text style={{ fontFamily: fonts.body400, fontSize: 13.5, color: colors.mut }}>
          {delivery.customer_name ? isolate(delivery.customer_name) : ''}
        </Text>
        <Text style={{ fontFamily: fonts.body700, fontSize: 15, color: delivery.cancelled ? colors.redtext : colors.gtext }}>
          {money(delivery)}
        </Text>
      </Pressable>
      {action ? (
        <Button
          testID={`delivery.next.${delivery.id}`}
          label={t(`staff.driver.action.${action}`)}
          variant="primary"
          busy={busy}
          onPress={onAdvance}
        />
      ) : null}
    </Card>
  );
}

/** What the driver holds. Below zero it is the club's debt, said so and shown without a minus. */
export function CashCard({
  balance,
  onOpen,
  onScan,
}: {
  balance: number | null;
  onOpen?: () => void;
  onScan?: () => void;
}) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const owed = balance !== null && balance < 0;
  return (
    <Card style={{ padding: space.m, gap: space.sm }}>
      <Pressable
        testID="driver.cash"
        accessibilityRole={onOpen ? 'button' : undefined}
        disabled={!onOpen}
        onPress={onOpen}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <MicroLabel>{t(owed ? 'staff.driver.board.owed' : 'staff.driver.board.cash')}</MicroLabel>
          <Text
            testID="driver.cash.amount"
            style={{ fontFamily: fonts.display800, fontSize: 26, color: owed ? colors.ambtext : colors.ink }}
          >
            {balance === null ? '…' : formatIQD(Math.abs(balance), locale)}
          </Text>
        </View>
        {onOpen ? <ChevronIcon size={18} color={colors.mut} /> : null}
      </Pressable>
      {onScan ? (
        <Button testID="driver.scan" label={t('staff.driver.board.scan')} variant="secondary" size="compact" onPress={onScan} />
      ) : null}
    </Card>
  );
}
