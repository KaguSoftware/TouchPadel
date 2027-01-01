import { RefreshControl, ScrollView } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { space } from '../../src/theme';
import { Hint, Screen } from '../../src/components/ui';
import { usePullRefresh } from '../../src/lib/usePullRefresh';
import { RequireStaff } from '../../src/features/staff/RequireStaff';
import { useStaffStatus } from '../../src/features/staff/StaffStatusProvider';
import { staffKeys } from '../../src/features/staff/keys';
import { DriverBoard } from '../../src/features/staff/driver/DriverBoard';
import { DRIVER_ROLES } from '../../src/features/staff/driver/logic';

/** The deliveries on a page of their own, for someone who drives as a second job (0479). */
function DeliveriesScreen() {
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const venue = useStaffStatus().venueId ?? '';
  const pull = usePullRefresh(() => queryClient.invalidateQueries({ queryKey: staffKeys.deliveries(venue) }));
  return (
    <Screen pattern="blur" clearBar edges={[]}>
      <Stack.Screen options={{ title: t('staff.driver.rows.deliveries') }} />
      <ScrollView
        testID="staff-deliveries.list"
        contentContainerStyle={{ paddingTop: space.m, paddingBottom: 40 + insets.bottom }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      >
        {venue === '' ? <Hint>{t('staff.shell.venue.none')}</Hint> : <DriverBoard venue={venue} cash={false} />}
      </ScrollView>
    </Screen>
  );
}

export default function StaffDeliveriesRoute() {
  return (
    <RequireStaff page="staff-deliveries" roles={DRIVER_ROLES}>
      <DeliveriesScreen />
    </RequireStaff>
  );
}
