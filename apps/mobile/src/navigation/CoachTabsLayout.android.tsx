import { Tabs } from 'expo-router';
import { Pressable } from 'react-native';
import { ScreenContext } from 'react-native-screens';
import { useLocale } from '../i18n/LocaleProvider';
import { brand, useTheme } from '../theme';
import {
  CalendarIcon,
  ClockIcon,
  PeopleIcon,
  PersonIcon,
  TabCoachesIcon,
} from '../components/icons';
import {
  RIPPLE,
  StableOrderScreen,
  TabLabel,
  androidTabOptions,
  tabButton,
} from './TabsLayout.android';
import { PLAYER_ONLY_TABS } from './coachTabs';

/** The coach's five tabs; see CoachTabsLayout.ios.tsx. Icons are drawn at the bar's 21 pt. */
const TABS = [
  {
    name: 'index',
    id: 'tabs.coach-schedule',
    label: 'coaching.coach.tabs.schedule',
    icon: CalendarIcon,
    edge: 'first',
  },
  {
    name: 'coach-students',
    id: 'tabs.coach-students',
    label: 'coaching.coach.tabs.students',
    icon: PeopleIcon,
    edge: 'inner',
  },
  {
    name: 'coach-times',
    id: 'tabs.coach-times',
    label: 'coaching.coach.tabs.times',
    icon: ClockIcon,
    edge: 'inner',
  },
  {
    name: 'coaches',
    id: 'tabs.coaches',
    label: 'tabs.coaches',
    icon: TabCoachesIcon,
    edge: 'inner',
  },
  {
    name: 'coach-account',
    id: 'tabs.coach-account',
    label: 'coaching.coach.tabs.account',
    icon: PersonIcon,
    edge: 'last',
  },
] as const;

/** The player's bar in every respect but its tabs (TabsLayout.android.tsx). */
export default function CoachTabsLayoutAndroid() {
  const { t } = useLocale();
  const { colors, appearance } = useTheme();
  return (
    <ScreenContext.Provider value={StableOrderScreen}>
      <Tabs detachInactiveScreens={false} screenOptions={androidTabOptions(colors, appearance)}>
        {TABS.map((tab) => (
          <Tabs.Screen
            key={tab.name}
            name={tab.name}
            options={{
              tabBarButton: ({ href: _href, ref: _ref, ...props }) => (
                <Pressable
                  {...props}
                  testID={tab.id}
                  android_ripple={RIPPLE(colors.line)}
                  style={[props.style, tabButton(tab.edge)]}
                />
              ),
              tabBarIcon: ({ focused, color }) => (
                <tab.icon size={21} color={focused ? brand.green : String(color)} />
              ),
              tabBarLabel: ({ focused }) => <TabLabel text={t(tab.label)} focused={focused} />,
            }}
          />
        ))}
        {PLAYER_ONLY_TABS.map((name) => (
          <Tabs.Screen key={name} name={name} options={{ href: null }} />
        ))}
      </Tabs>
    </ScreenContext.Provider>
  );
}
