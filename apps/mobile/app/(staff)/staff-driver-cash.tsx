import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDateTime, formatIQD, isolate } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { space, useTheme } from '../../src/theme';
import { Card, Hint, Screen } from '../../src/components/ui';
import { ErrorState, SkeletonList } from '../../src/components/states';
import { useRouter } from '../../src/navigation/useRouter';
import { usePullRefresh } from '../../src/lib/usePullRefresh';
import { RequireStaff } from '../../src/features/staff/RequireStaff';
import { useStaffStatus } from '../../src/features/staff/StaffStatusProvider';
import { mapStaffError } from '../../src/features/staff/edge';
import { Tag } from '../../src/features/staff/checklists/parts';
import { useDriverCash } from '../../src/features/staff/driver/hooks';
import { DRIVER_ROLES, type DriverCashEntry } from '../../src/features/staff/driver/logic';
import { CashCard } from '../../src/features/staff/driver/parts';

function EntryCard({ entry: e }: { entry: DriverCashEntry }) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const body = { fontFamily: fonts.body400, fontSize: 13, color: colors.mut };
  const plus = e.delta_iqd >= 0;
  const title = e.supplier_name ? isolate(e.supplier_name) : t(`staff.driver.cash.kinds.${e.kind}`);
  return (
    <Card style={{ padding: space.m, gap: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.s }}>
        <Text style={{ flexShrink: 1, fontFamily: fonts.body700, fontSize: 14.5, color: colors.ink }}>{title}</Text>
        <Text
          style={{
            fontFamily: fonts.body800,
            fontSize: 15,
            color: e.voided ? colors.mut : plus ? colors.gtext : colors.ink,
            textDecorationLine: e.voided ? 'line-through' : 'none',
          }}
        >
          {`${plus ? '+' : '−'}${formatIQD(Math.abs(e.delta_iqd), locale)}`}
        </Text>
      </View>
      <Text style={body}>
        {formatDateTime(new Date(e.logged_at), locale)}
        {e.balance_after_iqd !== null
          ? ` · ${t('staff.driver.cash.after', { amount: formatIQD(e.balance_after_iqd, locale) })}`
          : ''}
      </Text>
      {e.note ? <Text style={body}>{isolate(e.note)}</Text> : null}
      {e.corrected_from_iqd !== null ? (
        <Text style={body}>
          {t('staff.driver.cash.corrected', { amount: formatIQD(e.corrected_from_iqd, locale) })}
        </Text>
      ) : null}
      {e.voided ? (
        <Text style={body}>
          {t(e.kind === 'receipt' ? 'staff.driver.cash.rejected' : 'staff.driver.cash.undone', {
            reason: isolate(e.void_reason ?? ''),
          })}
        </Text>
      ) : e.kind === 'receipt' ? (
        <Tag
          tone={e.receipt_status === 'confirmed' ? 'good' : 'plain'}
          label={t(e.receipt_status === 'confirmed' ? 'staff.driver.cash.checked' : 'staff.driver.cash.waiting')}
        />
      ) : null}
    </Card>
  );
}

/** The cash the driver holds and everything that moved it (0478), the same rows the manager reads. */
function DriverCashScreen() {
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const venue = useStaffStatus().venueId ?? '';
  const cash = useDriverCash(venue);
  const pull = usePullRefresh(() => cash.refetch());
  return (
    <Screen pattern="blur" clearBar edges={[]}>
      <Stack.Screen options={{ title: t('staff.driver.cash.title') }} />
      <ScrollView
        testID="staff-driver-cash.list"
        contentContainerStyle={{ paddingTop: space.m, paddingBottom: 40 + insets.bottom, gap: space.sm }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      >
        {venue === '' ? (
          <Hint>{t('staff.shell.venue.none')}</Hint>
        ) : cash.isPending ? (
          <SkeletonList rows={4} height={72} />
        ) : cash.isError && !cash.data ? (
          <ErrorState
            testID="staff-driver-cash.error"
            title={t('errors.loadFailedTitle')}
            message={t(mapStaffError(cash.error))}
            retryLabel={t('common.retry')}
            onRetry={() => void cash.refetch()}
          />
        ) : (
          <>
            <CashCard balance={cash.data.balance_iqd} onScan={() => router.push('/staff-receipt')} />
            {cash.data.entries.length === 0 ? <Hint>{t('staff.driver.cash.empty')}</Hint> : null}
            {cash.data.entries.map((e) => (
              <EntryCard key={e.id} entry={e} />
            ))}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

export default function StaffDriverCashRoute() {
  return (
    <RequireStaff page="staff-driver-cash" roles={DRIVER_ROLES}>
      <DriverCashScreen />
    </RequireStaff>
  );
}
