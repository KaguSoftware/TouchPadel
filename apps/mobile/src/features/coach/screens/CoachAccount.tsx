/**
 * Account, the last tab of the coach's app: the coach profile players see and
 * what the club pays them, the way to the player's app, and the account itself.
 * It stands in for app/profile.tsx, whose rows lead to the player's tabs.
 */
import { useState, type ReactNode } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { isolate } from '@touch/i18n';
import { Text } from '../../../i18n/text';
import { useLocale } from '../../../i18n/LocaleProvider';
import { radius, space, useTheme } from '../../../theme';
import { Button, ErrorText, Hint, Screen, SectionLabel } from '../../../components/ui';
import { MenuRow } from '../../../components/booking';
import { CoachAvatar } from '../../../components/coachMode';
import {
  PencilIcon,
  PersonIcon,
  SlidersIcon,
  SlipIcon,
  TabBookIcon,
} from '../../../components/icons';
import { useTabBarHeight } from '../../../components/useTabBarHeight';
import { useResetTo } from '../../../navigation/back';
import { useRouter } from '../../../navigation/useRouter';
import { mapErrorToKey } from '../../booking/errors';
import { supabase } from '../../../lib/supabase';
import { signOut } from '../../auth/api';
import { closeBookingSheetNow } from '../../courtTransition/openIntent';
import { useCoachStatus } from '../CoachStatusProvider';
import { setCoachPlaying } from '../coachApp';
import { coachPhotoUrl, pickName } from '../logic';
import { CoachTabHeader } from './CoachTabHeader';

function Group({ label, children }: { label: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: space.s }}>
      <SectionLabel>{label}</SectionLabel>
      <View
        style={{
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          borderRadius: radius.card,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </View>
  );
}

export function CoachAccount() {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const router = useRouter();
  const resetTo = useResetTo();
  const tabBar = useTabBarHeight();
  const { status } = useCoachStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status.kind !== 'coach') return null;
  const { coach } = status;
  const name = pickName(coach.displayNameEn, coach.displayNameAr, locale);

  const onSignOut = async () => {
    setError(null);
    setBusy(true);
    try {
      await signOut(supabase);
      closeBookingSheetNow();
      resetTo('/(tabs)');
    } catch (err) {
      setError(t(mapErrorToKey(err)));
    } finally {
      setBusy(false);
    }
  };
  const confirmSignOut = () =>
    Alert.alert(t('auth.signOut'), t('auth.signOutConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('auth.signOut'), style: 'destructive', onPress: () => void onSignOut() },
    ]);

  const icon = { size: 15, color: colors.gstrong } as const;
  return (
    <Screen edges={[]}>
      <CoachTabHeader testID="coach-account.title" bleed title={t('coaching.coach.tabs.account')} />
      <ScrollView
        testID="coach-account.scroll"
        contentContainerStyle={{
          paddingTop: space.l,
          paddingBottom: tabBar + space.xl,
          gap: space.xl,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <CoachAvatar
            name={name}
            photoUrl={coachPhotoUrl(coach.photoPath, process.env.EXPO_PUBLIC_SUPABASE_URL)}
            size={56}
          />
          <Text style={{ flex: 1, fontFamily: fonts.display800, fontSize: 20, color: colors.ink }}>
            {isolate(name)}
          </Text>
        </View>

        <Group label={t('coaching.coach.account.groupCoach')}>
          <MenuRow
            testID="coach-account.profile"
            symbol="pencil"
            icon={<PencilIcon {...icon} />}
            label={t('coaching.coach.account.profile')}
            onPress={() => router.push('/coach-mode-profile')}
          />
          <MenuRow
            testID="coach-account.statements"
            symbol="doc.text.fill"
            icon={<SlipIcon {...icon} />}
            label={t('coaching.coach.home.statements')}
            onPress={() => router.push('/coach-mode-statements')}
            last
          />
        </Group>

        <View style={{ gap: space.s }}>
          <Group label={t('coaching.coach.account.groupPlay')}>
            <MenuRow
              testID="coach-account.play"
              symbol="tennisball.fill"
              icon={<TabBookIcon {...icon} />}
              label={t('coaching.coach.account.play')}
              onPress={() => {
                setCoachPlaying(true);
                resetTo('/(tabs)');
              }}
              last
            />
          </Group>
          <Hint>{t('coaching.coach.account.playNote')}</Hint>
        </View>

        <Group label={t('coaching.coach.account.groupAccount')}>
          <MenuRow
            testID="coach-account.personal"
            symbol="person.fill"
            icon={<PersonIcon {...icon} />}
            label={t('coaching.coach.account.personal')}
            onPress={() => router.push('/profile-edit')}
          />
          <MenuRow
            testID="coach-account.settings"
            symbol="gearshape.fill"
            icon={<SlidersIcon {...icon} />}
            label={t('settings.title')}
            onPress={() => router.push('/settings')}
            last
          />
        </Group>

        <ErrorText>{error}</ErrorText>
        <Button
          testID="coach-account.sign-out"
          label={t('auth.signOut')}
          variant="secondary"
          busy={busy}
          onPress={confirmSignOut}
        />
      </ScrollView>
    </Screen>
  );
}
