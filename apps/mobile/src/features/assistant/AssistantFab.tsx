/**
 * The assistant, one tap from every staff screen: a round button over the
 * bottom-right corner (the bottom-left in Arabic). Every staff role gets it
 * (owner call 2026-10-16): the owner and a manager (0475) open the paid
 * assistant (or the free one, if they picked it), everyone else the free assistant only, which finds
 * pages and explains how things work and reads no data; the edge functions
 * are the wall either way (`assistant-chat` refuses everyone else). It stays off the assistant's own screens and off every screen outside the
 * staff area (sign-in, the guest tabs), where it would cover the work. The
 * main panel (`/staff`) carries it in its header instead (AssistantButton),
 * where the floating one sat over Sign out.
 *
 * It is drawn per screen, by the (staff) Stack's `screenLayout`
 * (withAssistantFab), not once over the navigator: a single overlay could only
 * follow the pathname, which changes after the navigation, so the button
 * appeared and vanished late on every push and pop (owner, 2026-10-09). Inside
 * the screen it moves with the page's own transition.
 *
 * It also stays off the "new" forms a page's header + opens (owner,
 * 2026-10-17), where it sat over the form's own Save: the routes in
 * ADD_ROUTES, and a page that opens its form in place (teachings) hides it
 * with useHideAssistantFab while the form is open.
 */
import { createContext, useContext, useEffect, useState, type ReactElement } from 'react';
import { Platform, Pressable, View, type ViewStyle } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardShown } from '../../components/KeyboardAvoid';
import { useLocale } from '../../i18n/LocaleProvider';
import { Text } from '../../i18n/text';
import { brand, radius, space, useTheme } from '../../theme';
import { SparkIcon } from '../../components/icons';
import { useStaffStatus } from '../staff/StaffStatusProvider';
import { loadFreeMode } from './freeMode';
import { hasPaidAssistant } from './paid';
import { GlassAssistantButton } from './GlassAssistantButton';

const SIZE = 56;
const EDGE = 16;
/** How far it rides up on a page that ends in a bottom action bar (Save, Request). */
const LIFT = 72;

/** The "new" forms the header + opens (src/navigation/headerAdd.tsx). */
const ADD_ROUTES = new Set([
  '/staff-start',
  '/staff-incident-report',
  '/staff-request-new',
  '/staff-suggestion-new',
  '/staff-marketing-request-new',
  '/staff-deduction-propose',
]);

/**
 * The button floats on staff pages only: not on the assistant's own, not on
 * the main panel, whose header holds it, and not on a + page's form.
 */
export function fabHidden(pathname: string): boolean {
  return (
    pathname === '/staff' ||
    pathname.startsWith('/staff-assistant') ||
    ADD_ROUTES.has(pathname) ||
    !pathname.startsWith('/staff')
  );
}

const HideFab = createContext<(hidden: boolean) => void>(() => {});

/** Hides the page's floating button while `hidden` (a form opened in place). */
export function useHideAssistantFab(hidden: boolean) {
  const setHidden = useContext(HideFab);
  useEffect(() => {
    setHidden(hidden);
    return () => setHidden(false);
  }, [hidden, setHidden]);
}

const LiftFab = createContext<(lifted: boolean) => void>(() => {});

/**
 * Raises the page's floating button while `lifted`: the page ends in a bottom
 * action bar (ScreenWithBar), which the button would sit over. Pages without
 * one keep it in the corner.
 */
export function useLiftAssistantFab(lifted: boolean) {
  const setLifted = useContext(LiftFab);
  useEffect(() => {
    setLifted(lifted);
    return () => setLifted(false);
  }, [lifted, setLifted]);
}

function FabPage({ path, children }: { path: string; children: ReactElement }) {
  const [hidden, setHidden] = useState(false);
  const [lifted, setLifted] = useState(false);
  return (
    <HideFab.Provider value={setHidden}>
      <LiftFab.Provider value={setLifted}>
        <View style={{ flex: 1 }}>
          {children}
          {hidden ? null : <AssistantFab path={path} lifted={lifted} />}
        </View>
      </LiftFab.Provider>
    </HideFab.Provider>
  );
}

/**
 * The (staff) Stack's `screenLayout` (app/(staff)/_layout.tsx): a staff page's content with the floating
 * button over it. Every other screen, and a staff sheet (the button stays on
 * the page beneath it, as before), is returned untouched.
 */
export function withAssistantFab({
  route,
  options,
  children,
}: {
  route: { name: string };
  options: { presentation?: string };
  children: ReactElement;
}): ReactElement {
  const path = `/${route.name}`;
  const sheet = options.presentation !== undefined && options.presentation !== 'card';
  if (sheet || fabHidden(path)) return children;
  return <FabPage path={path}>{children}</FabPage>;
}

/** `path` is the screen it is drawn in; without one, the current pathname. */
export function AssistantFab({ path, lifted = false }: { path?: string; lifted?: boolean }) {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  // It stays at the page's foot, so a rising keyboard left its top peeking over the keys.
  const typing = useKeyboardShown();
  if (typing || fabHidden(path ?? pathname)) return null;
  return (
    <AssistantButton
      testID="staff.assistant.fab"
      from={path ?? pathname}
      style={{ position: 'absolute', end: EDGE, bottom: EDGE + (lifted ? LIFT : 0) + insets.bottom }}
    />
  );
}

/**
 * The assistant button, in place; every staff role, like the floating one.
 * Round by default; `labelled` makes it a flat pill with the word beside the
 * spark, the shape Today's greeting card carries (owner, 2026-10-09). `from`
 * is the page it sits on, handed to the free assistant as where the question
 * was asked.
 */
export function AssistantButton({
  testID,
  size = SIZE,
  labelled = false,
  glass = false,
  from,
  style,
}: {
  testID: string;
  size?: number;
  labelled?: boolean;
  /** Today's glass header: the native round button on iOS, translucent green elsewhere. */
  glass?: boolean;
  from?: string;
  style?: ViewStyle;
}) {
  const { t } = useLocale();
  const { fonts } = useTheme();
  const { status } = useStaffStatus();
  const paid = status.kind === 'staff' && hasPaidAssistant(status.staff);
  // The paid-or-free choice, read before the tap so the screen opens on it.
  useEffect(() => {
    if (paid) loadFreeMode();
  }, [paid]);
  if (status.kind !== 'staff') return null;
  const hint = paid ? t('staff.assistant.entry.hint') : t('staff.assistant.free.entryHint');
  const open = () =>
    router.push(from ? { pathname: '/staff-assistant', params: { from } } : '/staff-assistant');
  if (glass) {
    return (
      <GlassAssistantButton
        testID={testID}
        size={size}
        label={t('staff.assistant.entry.title')}
        hint={hint}
        onPress={open}
        prominent
      />
    );
  }
  if (labelled) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={t('staff.assistant.entry.title')}
        accessibilityHint={hint}
        onPress={open}
        style={({ pressed }) => ({
          ...style,
          height: size,
          paddingStart: space.m,
          paddingEnd: space.m,
          borderRadius: radius.pill,
          backgroundColor: brand.blue,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          opacity: pressed ? 0.88 : 1,
        })}
      >
        <SparkIcon size={Math.round(size * 0.42)} color={brand.green} />
        <Text style={{ fontFamily: fonts.body800, fontSize: 13, color: brand.white }}>
          {t('staff.assistant.title')}
        </Text>
      </Pressable>
    );
  }
  // The floating button on iOS is the system's own: a native round SwiftUI
  // button, placed where the pressable would have been (Sait, 2026-11-02).
  if (Platform.OS === 'ios') {
    return (
      <View style={style}>
        <GlassAssistantButton
          testID={testID}
          size={size}
          label={t('staff.assistant.entry.title')}
          hint={hint}
          onPress={open}
          prominent
        />
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t('staff.assistant.entry.title')}
      accessibilityHint={hint}
      onPress={open}
      style={({ pressed }) => ({
        ...style,
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: brand.blue,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.88 : 1,
        elevation: 6,
        shadowColor: '#000',
        shadowOpacity: 0.25,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 3 },
      })}
    >
      <SparkIcon size={Math.round(size * 0.46)} color={brand.green} />
    </Pressable>
  );
}
