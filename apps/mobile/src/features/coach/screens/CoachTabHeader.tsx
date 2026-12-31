/**
 * The blue title of a tab in the coach's app. A tab has no native bar, so this
 * is the bar coach mode's pages wear (navigation/blueHeader.ts): brand blue in
 * both themes, under a light status bar while the tab has focus.
 */
import { useCallback } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { setStatusBarStyle } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../../../i18n/text';
import { brand, space, useTheme } from '../../../theme';

export function CoachTabHeader({
  testID,
  title,
  bleed = false,
}: {
  testID: string;
  title: string;
  /** On a padded Screen: reach over its gutter, edge to edge. */
  bleed?: boolean;
}) {
  const { appearance, fonts } = useTheme();
  const safeTop = useSafeAreaInsets().top;

  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle('light');
      return () => setStatusBarStyle(appearance === 'dark' ? 'light' : 'dark');
    }, [appearance]),
  );

  return (
    <View
      style={{
        backgroundColor: brand.blue,
        paddingTop: safeTop + space.sm,
        paddingBottom: space.sm,
        paddingStart: space.l,
        paddingEnd: space.l,
        ...(bleed ? { marginStart: -space.l, marginEnd: -space.l } : null),
        // The page scrolls under it.
        zIndex: 1,
      }}
    >
      <Text
        testID={testID}
        accessibilityRole="header"
        numberOfLines={1}
        style={{ fontFamily: fonts.display800, fontSize: 24, lineHeight: 32, color: brand.white }}
      >
        {title}
      </Text>
    </View>
  );
}
