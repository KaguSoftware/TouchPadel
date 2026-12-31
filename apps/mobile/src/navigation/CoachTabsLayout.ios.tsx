import { NativeTabs } from 'expo-router/native-tabs';
import { useLocale } from '../i18n/LocaleProvider';
import { brand, useTheme } from '../theme';

const { Icon, Label } = NativeTabs.Trigger;

/**
 * The coach's tab bar (Kemal, 2026-12-31): Schedule, Students, Free times,
 * Coaches, Account, over the same app/(tabs) group as the player's bar
 * (TabsLayout.ios.tsx, which says how the system draws it). The first tab is
 * the group's `index`, so everything that lands on `/(tabs)` opens the
 * schedule. A route with no trigger here is not in the bar.
 */
export default function CoachTabsLayoutIOS() {
  const { t } = useLocale();
  const { appearance, colors, fonts } = useTheme();
  const selected = appearance === 'dark' ? brand.green : brand.blue;

  return (
    <NativeTabs
      blurEffect="systemChromeMaterial"
      minimizeBehavior="onScrollDown"
      labelStyle={{
        default: { fontFamily: fonts.display600, fontSize: 10, color: colors.fnt2 },
        selected: { fontFamily: fonts.display800, fontSize: 10, color: selected },
      }}
      iconColor={{ default: colors.fnt2, selected }}
    >
      <NativeTabs.Trigger name="index">
        <Icon sf="calendar" />
        <Label>{t('coaching.coach.tabs.schedule')}</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="coach-students">
        <Icon sf="person.2.fill" />
        <Label>{t('coaching.coach.tabs.students')}</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="coach-times">
        <Icon sf="clock.fill" />
        <Label>{t('coaching.coach.tabs.times')}</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="coaches">
        <Icon sf="graduationcap" />
        <Label>{t('tabs.coaches')}</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="coach-account">
        <Icon sf="person.crop.circle" />
        <Label>{t('coaching.coach.tabs.account')}</Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
