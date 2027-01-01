import { Linking, RefreshControl, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { formatIQD, formatNumber, isolate } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { space, useTheme } from '../../src/theme';
import { Button, Card, Hint, MicroLabel, Screen } from '../../src/components/ui';
import { ScreenWithBar } from '../../src/components/BottomBar';
import { ErrorState, SkeletonList } from '../../src/components/states';
import { CheckCircleIcon, ClockIcon } from '../../src/components/icons';
import { useToast } from '../../src/components/overlays';
import { callPhone } from '../../src/lib/phone';
import { usePullRefresh } from '../../src/lib/usePullRefresh';
import { RequireStaff } from '../../src/features/staff/RequireStaff';
import { useStaffStatus } from '../../src/features/staff/StaffStatusProvider';
import { mapStaffError } from '../../src/features/staff/edge';
import { useDeliveries, useDeliveryActions } from '../../src/features/staff/driver/hooks';
import { DRIVER_ROLES, deliverySteps, mapsUrl, nextAction } from '../../src/features/staff/driver/logic';
import { DeliveryTag, useMoneyLine } from '../../src/features/staff/driver/parts';

/**
 * One delivery (`?id=`, also where the push opens): where and to whom, the
 * three steps, the order, and the next step in the bottom bar. Read from the
 * list's own query, so there is nothing more to fetch.
 */
function DeliveryScreen() {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const toast = useToast();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const venue = useStaffStatus().venueId ?? '';
  const deliveries = useDeliveries(venue);
  const pull = usePullRefresh(() => deliveries.refetch());
  const { advance, busyId } = useDeliveryActions(venue);
  const money = useMoneyLine();

  const d = deliveries.data?.find((x) => x.id === id);
  const action = d ? nextAction(d) : null;
  const body = { fontFamily: fonts.body400, fontSize: 14.5, color: colors.mut };
  const strong = { fontFamily: fonts.body700, fontSize: 15, color: colors.ink };

  const openMap = async (address: string) => {
    try {
      await Linking.openURL(mapsUrl(address));
    } catch {
      toast(t('staff.driver.detail.mapFailed'), 'error');
    }
  };
  const call = async (phone: string) => {
    if (!(await callPhone(phone))) toast(t('staff.driver.detail.callFailed'), 'error');
  };

  return (
    <Screen pattern="blur" clearBar edges={[]}>
      <Stack.Screen options={{ title: t('staff.driver.detail.title') }} />
      <ScreenWithBar
        contentContainerStyle={{ paddingTop: space.m, gap: space.sm }}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        bar={
          d && action ? (
            <Button
              testID="staff-delivery.next"
              label={t(`staff.driver.action.${action}`)}
              variant="primary"
              busy={busyId === d.id}
              onPress={() => advance(d)}
            />
          ) : null
        }
      >
        {deliveries.isPending && venue !== '' ? (
          <SkeletonList rows={3} height={96} />
        ) : deliveries.isError && !deliveries.data ? (
          <ErrorState
            testID="staff-delivery.error"
            title={t('errors.loadFailedTitle')}
            message={t(mapStaffError(deliveries.error))}
            retryLabel={t('common.retry')}
            onRetry={() => void deliveries.refetch()}
          />
        ) : !d ? (
          <Hint>{t('staff.driver.detail.notFound')}</Hint>
        ) : (
          <>
            <Card style={{ padding: space.m, gap: space.sm }}>
              <DeliveryTag delivery={d} />
              <Text
                testID="staff-delivery.money"
                style={{ fontFamily: fonts.display800, fontSize: 21, color: d.cancelled ? colors.redtext : colors.gtext }}
              >
                {money(d)}
              </Text>
            </Card>

            <Card style={{ padding: space.m, gap: space.sm }}>
              <MicroLabel>{t('staff.driver.detail.address')}</MicroLabel>
              <Text selectable style={{ ...strong, fontSize: 17 }}>
                {d.address ? isolate(d.address) : ''}
              </Text>
              <Text style={body}>{d.customer_name ? isolate(d.customer_name) : ''}</Text>
              {d.note ? <Text style={body}>{`${t('staff.driver.detail.note')}: ${isolate(d.note)}`}</Text> : null}
              <View style={{ flexDirection: 'row', gap: space.s }}>
                {d.address ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      testID="staff-delivery.map"
                      label={t('staff.driver.detail.map')}
                      variant="secondary"
                      size="compact"
                      onPress={() => void openMap(d.address!)}
                    />
                  </View>
                ) : null}
                {d.phone ? (
                  <View style={{ flex: 1 }}>
                    <Button
                      testID="staff-delivery.call"
                      label={t('staff.driver.detail.call')}
                      variant="secondary"
                      size="compact"
                      onPress={() => void call(d.phone!)}
                    />
                  </View>
                ) : null}
              </View>
            </Card>

            {d.cancelled ? null : (
              <Card style={{ padding: space.m, gap: space.sm }}>
                <MicroLabel>{t('staff.driver.detail.steps')}</MicroLabel>
                {deliverySteps(d).map((s) => (
                  <View
                    key={s.key}
                    accessible
                    accessibilityState={{ checked: s.done }}
                    accessibilityRole="checkbox"
                    accessibilityLabel={t(`staff.driver.step.${s.key}`)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}
                  >
                    {s.done ? (
                      <CheckCircleIcon size={22} color={colors.gtext} />
                    ) : (
                      <ClockIcon size={22} color={colors.mut} />
                    )}
                    <Text style={{ ...strong, color: s.done ? colors.ink : colors.mut }}>
                      {t(`staff.driver.step.${s.key}`)}
                    </Text>
                  </View>
                ))}
              </Card>
            )}

            <Card style={{ padding: space.m, gap: space.sm }}>
              <MicroLabel>{t('staff.driver.detail.items')}</MicroLabel>
              {d.items.map((item, i) => (
                <View key={`${d.id}-${i}`} style={{ gap: 2 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.s }}>
                    <Text style={{ ...strong, flexShrink: 1 }}>
                      {`${formatNumber(item.qty, locale)} × ${locale === 'ar' ? item.name_ar : item.name_en}`}
                    </Text>
                    <Text style={body}>{formatIQD(item.line_total_iqd, locale)}</Text>
                  </View>
                  {item.notes ? <Text style={body}>{isolate(item.notes)}</Text> : null}
                </View>
              ))}
              <View style={{ height: 1, backgroundColor: colors.line }} />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={strong}>{t('staff.driver.detail.total')}</Text>
                <Text style={strong}>{formatIQD(d.total_iqd, locale)}</Text>
              </View>
            </Card>
          </>
        )}
      </ScreenWithBar>
    </Screen>
  );
}

export default function StaffDeliveryRoute() {
  return (
    <RequireStaff page="staff-delivery" roles={DRIVER_ROLES}>
      <DeliveryScreen />
    </RequireStaff>
  );
}
