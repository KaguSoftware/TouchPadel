import { Children, cloneElement, isValidElement, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Alert, Image, Pressable, ScrollView, View } from 'react-native';
import { SymbolGlyph } from '../src/components/SymbolGlyph';
import { Text } from '../src/i18n/text';
import { Stack } from 'expo-router';
import { useRouter } from '../src/navigation/useRouter';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatNumber, isolate, isolateLtr } from '@touch/i18n';
import { useLocale } from '../src/i18n/LocaleProvider';
import { useAuth } from '../src/features/auth/context';
import { profileGateState } from '../src/features/auth/social';
import { phoneOtpEnabled } from '../src/features/auth/phoneOtp';
import { onlinePaymentsShipped } from '../src/features/deposit/enabled';
import { supabase } from '../src/lib/supabase';
import { signOut } from '../src/features/auth/api';
import { useOwnProfile } from '../src/features/profile/hooks';
import { useBranches, useVenueSettings } from '../src/features/availability/hooks';
import { venuePhoneOf } from '../src/features/availability/assemble';
import { mapErrorToKey } from '../src/features/booking/errors';
import { callPhone } from '../src/lib/phone';
import { radius, space, useTheme } from '../src/theme';
import { setCoachPlaying } from '../src/features/coach/coachApp';
import { useIconChip } from '../src/components/iconChip';
import { Button, Card, ErrorText, Screen, SectionLabel } from '../src/components/ui';
import { MenuRow } from '../src/components/booking';
import { IOS_ROUND } from '../src/components/iosRound';
import { anyCoaching } from '../src/features/coaching/logic';
import { anyTournaments } from '../src/features/tournaments/logic';
import { useMyRanks } from '../src/features/ranks/hooks';
import { levelName } from '../src/features/ranks/logic';
import { useMyLoyalty } from '../src/features/loyalty/hooks';
import { loyaltyOn } from '../src/features/loyalty/logic';
import { coachModeEntry, useCoachStatus } from '../src/features/coach/useCoachStatus';
import {
  BackChevronIcon,
  CalendarIcon,
  ChevronIcon,
  CloseIcon,
  CupIcon,
  PhoneIcon,
  QrIcon,
  ReceiptIcon,
  TrophyIcon,
  SlidersIcon,
  TagIcon,
} from '../src/components/icons';
import { ErrorState, SkeletonList } from '../src/components/states';
import { ProfileAvatar } from '../src/components/ProfileAvatar';
import { frameOf, frameStyleOf } from '../src/features/profile/frames';
import { atUsername } from '../src/features/profile/username';
import { avatarInitialsOf } from '../src/features/profile/names';
import { GuestPreviewPill } from '../src/features/staff/GuestPreviewPill';
import { useGuestPreview } from '../src/features/staff/guestPreview';
import { useStaffStatus } from '../src/features/staff/StaffStatusProvider';
import { useToast } from '../src/components/overlays';
import { useDownToTab, useResetTo } from '../src/navigation/back';
import { clearBarOptions, useClearBarPad } from '../src/navigation/clearBar';
import { closeBookingSheetNow } from '../src/features/courtTransition/openIntent';

const LOGO_H = 40;
const LOGO_W = Math.round(LOGO_H * (900 / 332));

/**
 * One labelled card of menu rows. Rows come and go with feature switches, so
 * the divider-less `last` goes to whichever row actually renders last. Delete
 * account lives at the foot of Edit profile (app/profile-edit.tsx).
 */
function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  const { colors } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement) as ReactElement<{ last?: boolean }>[];
  if (rows.length === 0) return null;
  return (
    <View style={{ marginTop: space.xl }}>
      <SectionLabel style={{ marginBottom: space.s, paddingStart: space.xs }}>{label}</SectionLabel>
      <View
        style={{
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.line,
          // iOS Settings: a rounder group with continuous corners.
          borderRadius: radius.card,
          ...IOS_ROUND,
          overflow: 'hidden',
        }}
      >
        {rows.map((row, i) => (i === rows.length - 1 ? cloneElement(row, { last: true }) : row))}
      </View>
    </View>
  );
}

/**
 * The account page (design 2026-08-31): avatar card + menu rows when signed in;
 * the sign-in / create-account pitch when signed out (browsing is public).
 *
 * A root-stack push since 2026-10-17 (Majed): it was the bar's fifth tab, and is
 * now opened by the avatar on the trailing edge of every tab's title row
 * (components/AccountButton.tsx), so the native bar gives it its title and back.
 * The member card, Points & rewards and the view-only café menu sit together
 * here; the café menu is offered signed out too, since the menu is public.
 */
export default function ProfileScreen() {
  const { t, dir, locale } = useLocale();
  const { colors, fonts, appearance } = useTheme();
  const chip = useIconChip();
  const router = useRouter();
  // A double tap would open the edit form twice; ignore taps right after one.
  const lastEditTap = useRef(0);
  const openEdit = (params?: { section: string } | 'complete') => {
    const now = Date.now();
    if (now - lastEditTap.current < 800) return;
    lastEditTap.current = now;
    if (params === 'complete') {
      router.push({ pathname: '/complete-profile', params: { returnTo: 'back' } });
      return;
    }
    router.push(params ? { pathname: '/profile-edit', params } : '/profile-edit');
  };
  const resetTo = useResetTo();
  const downToTab = useDownToTab();
  const insets = useSafeAreaInsets();
  // The bar is clear, so the page's own ground (frosted pattern included) runs up
  // under it and the bar matches the page; the page starts below the bar.
  const barPad = useClearBarPad();
  const { session } = useAuth();
  const profile = useOwnProfile(!!session);
  const settings = useVenueSettings();
  // Coaching (docs/design/coaching/guest.md §4.8.1): "My lessons" while some
  // branch has coaching on, and coach mode for a coach whatever the switches
  // say (`coach_me` is read on this screen's mount, R45).
  const branches = useBranches();
  const coaching = anyCoaching(branches.data);
  // Tournaments (tournaments plan §5.2): "My tournaments" while some branch has them on.
  const tournaments = anyTournaments(branches.data);
  const coachEntry = coachModeEntry(useCoachStatus({ read: true }).status);
  // Loyalty (loyalty plan §5.1): the member card and Points & rewards, only while the owner has
  // loyalty on (build contracts L-1). The read is persisted, so the card is offered on a cold
  // start with no signal at the till; the card itself has its own offline copy.
  const loyalty = useMyLoyalty(!!session && !session.user.is_anonymous);
  const showLoyalty = loyaltyOn(loyalty.data);
  // The leaderboard (0364): the guest's place and level, on their account too; the row opens
  // the Rankings tab.
  const ranks = useMyRanks(!!session && !session.user.is_anonymous);
  const myRanks = ranks.data?.enabled ? ranks.data : null;
  const toast = useToast();
  // "Show guest view" (guestPreview.ts): the way back to the staff side lived over
  // the Profile tab, and lives on this page now that Profile is not a tab.
  const staff = useStaffStatus().status.kind === 'staff';
  const previewing = useGuestPreview() && staff;
  const bottomPad = insets.bottom + 24 + (previewing ? 60 : 0);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const phone = venuePhoneOf(settings.data);
  const onCallVenue = () => {
    if (!phone) {
      // Not a connectivity problem: the venue simply has no number published.
      toast(t('settings.phoneUnavailable'), 'info');
      return;
    }
    void callPhone(phone).then((ok) => {
      if (!ok) toast(t('errors.callFailed', { phone: isolate(phone) }), 'error');
    });
  };

  const onSignOut = async () => {
    setError(null);
    setSigningOut(true);
    try {
      await signOut(supabase);
      closeBookingSheetNow();
      resetTo('/(tabs)');
    } catch (err) {
      setError(t(mapErrorToKey(err)));
    } finally {
      setSigningOut(false);
    }
  };

  // Native UIAlertController (Alert.alert) for the sign-out confirmation:
  // same copy and buttons as the in-app dialog, default iOS chrome. Note it
  // follows the SYSTEM language's direction, so an Arabic app on an English
  // phone shows an LTR alert with English button order.
  const confirmSignOut = () => {
    if (signingOut) return;
    Alert.alert(t('auth.signOut'), t('auth.signOutConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('auth.signOut'), style: 'destructive', onPress: () => void onSignOut() },
    ]);
  };

  const header = <Stack.Screen options={{ title: t('profile.title'), ...clearBarOptions }} />;
  const previewPill = previewing ? <GuestPreviewPill bottom={insets.bottom + space.sm} /> : null;

  if (!session) {
    return (
      <Screen pattern="blur" edges={[]} style={barPad}>
        {header}
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingStart: 12, // + the 16 gutter = the design's 28
            paddingEnd: 12,
            paddingBottom: bottomPad,
          }}
        >
          <Image
            source={
              appearance === 'dark'
                ? require('../assets/logo-white.png')
                : require('../assets/logo.png')
            }
            resizeMode="contain"
            style={{ height: LOGO_H, width: LOGO_W }}
            accessibilityLabel={t('common.appName')}
          />
          <Text
            style={{
              fontFamily: fonts.body400,
              fontSize: 13.5,
              lineHeight: 22,
              color: colors.mut,
              marginTop: space.m,
              textAlign: 'center',
            }}
          >
            {t('auth.signedOutPitch')}
          </Text>
          <Button
            testID="profile.sign-in"
            label={t('auth.signIn')}
            variant="primary"
            // navigate, not push: a second quick tap finds the page already open
            // instead of stacking a copy of it.
            onPress={() => router.navigate('/sign-in')}
            style={{ alignSelf: 'stretch', marginTop: space.xl }}
          />
          <Button
            testID="profile.sign-up"
            label={t('auth.signUp')}
            variant="cta"
            onPress={() => router.navigate('/sign-up')}
            style={{ alignSelf: 'stretch', marginTop: 9 }}
          />
          {/* The menu is public: a guest who has not signed in can still look. */}
          <Button
            testID="profile.cafe-menu"
            label={t('profile.cafeMenu')}
            variant="ghost"
            onPress={() => downToTab({ pathname: '/club', params: { show: 'menu' } })}
            style={{ alignSelf: 'stretch', marginTop: space.l }}
          />
        </View>
        {previewPill}
      </Screen>
    );
  }

  const name = profile.data?.full_name ?? '';
  const email = session.user.email ?? '';
  const initials = avatarInitialsOf(name, email);
  // The whole identity card is LTR in BOTH locales: avatar on the left, then the
  // text column. `direction: 'ltr'` on the row stops RN's RTL layout mirroring it
  // in Arabic; LRI + writingDirection keep the values themselves LTR, since a "+"
  // prefix and an email are structurally left-to-right whatever the UI language.
  // `auto` rather than a physical 'left' (the RTL guard forbids those outside
  // ui.tsx): with writingDirection ltr it already resolves to left, which is
  // what main's version of this card used at these same three spots.
  const idStyle = { textAlign: 'auto', writingDirection: 'ltr' } as const;
  const detailLine = profile.data?.phone ? isolateLtr(profile.data.phone) : '';
  const needsUsername = !!profile.data && !profile.data.username;
  const incomplete = profileGateState(profile) === 'incomplete';

  return (
    <Screen pattern="blur" edges={[]} style={barPad}>
      {header}
      {profile.isLoading ? (
        <SkeletonList rows={2} height={90} />
      ) : profile.isError ? (
        <ErrorState
          testID="profile.error"
          title={t('errors.loadFailedTitle')}
          message={t(mapErrorToKey(profile.error))}
          retryLabel={t('common.retry')}
          onRetry={() => void profile.refetch()}
          busy={profile.isRefetching}
        />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingTop: space.s, paddingBottom: bottomPad }}
          showsVerticalScrollIndicator={false}
        >
          {/* Tapping the identity card (avatar + name) opens the edit form; there is no separate Edit profile row. */}
          <Pressable
            testID="profile.edit-profile"
            accessibilityRole="button"
            accessibilityLabel={t('profile.editProfile')}
            onPress={() => openEdit()}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
          >
          <Card style={[{ flexDirection: 'row', direction: 'ltr', gap: 13, alignItems: 'center' }, IOS_ROUND]}>
            <ProfileAvatar
              path={profile.data?.avatar_path}
              initials={initials}
              size={50}
              frame={frameOf(profile.data?.avatar_frame)}
              frameStyle={frameStyleOf(frameOf(profile.data?.avatar_frame), profile.data?.avatar_frame_style)}
            />
            {/* 'stretch' (not 'flex-start') so each line spans the full column and
                textAlign decides the edge; shrink-wrapping left the three lines at
                ragged widths instead of flush against the avatar. `gap` spaces the
                three evenly — with an explicit lineHeight on each, so the 16px name
                does not add extra leading and make its gap read wider than the
                12px lines' gap. */}
              <View style={{ flex: 1, minWidth: 0, alignItems: 'stretch', gap: 1 }}>
                <Text
                  numberOfLines={1}
                  style={{
                    fontFamily: fonts.display800,
                    fontSize: 16,
                    lineHeight: 20,
                    color: colors.ink,
                    ...idStyle,
                  }}
                >
                  {isolateLtr(name)}
                </Text>
                {/* Phase 2 (0314): the handle other players and the desk see. */}
                {profile.data?.username ? (
                  <Text
                    testID="profile.username"
                    numberOfLines={1}
                    style={{
                      fontFamily: fonts.body600,
                      fontSize: 12.5,
                      lineHeight: 16,
                      color: colors.gstrong,
                      ...idStyle,
                    }}
                  >
                    {isolateLtr(atUsername(profile.data.username))}
                  </Text>
                ) : null}
                {/* Dropped when unset (a phone sign-in has no email), like the phone line,
                  so the card does not show an empty gap. */}
                {email ? (
                  <Text
                    style={{
                      fontFamily: fonts.body400,
                      fontSize: 12,
                      lineHeight: 16,
                      color: colors.mut,
                      ...idStyle,
                    }}
                    numberOfLines={1}
                  >
                    {isolateLtr(email)}
                  </Text>
                ) : null}
                {/* Design: "{phone}" on the third line, dropped when unset. */}
                {detailLine ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      fontFamily: fonts.body400,
                      fontSize: 12,
                      lineHeight: 16,
                      color: colors.mut,
                      ...idStyle,
                    }}
                  >
                    {detailLine}
                  </Text>
                ) : null}
              </View>
              {/* The card is LTR in both locales, so the chevron must point right in
                both; the icons flip themselves in RTL, so Arabic takes the back
                chevron, which that flip turns to face right. */}
            {dir === 'rtl' ? (
              <BackChevronIcon size={16} color={colors.fnt2} />
            ) : (
              <ChevronIcon size={16} color={colors.fnt2} />
            )}
          </Card>
          </Pressable>

          {/* One nudge card for whatever the profile still lacks. D3: a social
              sign-in that left before completing its profile (amber, it gates
              booking). Phase 2 (0314): a username is required to join open
              matches. Both missing → both lines and both buttons in this card. */}
          {needsUsername || incomplete ? (
            <Card
              style={{
                marginTop: space.m,
                backgroundColor: incomplete ? colors.amb : colors.gtint,
                borderColor: incomplete ? colors.ambline : colors.gline,
              }}
            >
              {/* One sentence for whatever is missing. A phone sign-up (OTP
                  scaffold) has the phone and lacks the name; every other
                  incomplete case lacks the phone. */}
              <Text
                style={{
                  fontFamily: fonts.body600,
                  fontSize: 12.5,
                  lineHeight: 19,
                  color: incomplete ? colors.ambtext : colors.ink,
                }}
              >
                {t(
                  !incomplete
                    ? 'profile.usernameNudge'
                    : profile.data?.phone
                      ? needsUsername
                        ? 'profile.completeNameUsernameNudge'
                        : 'profile.completeNameNudge'
                      : needsUsername
                        ? 'profile.completeProfileUsernameNudge'
                        : 'profile.completeProfileNudge',
                )}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                {incomplete ? (
                  <Button
                    testID="profile.complete-profile"
                    label={t(profile.data?.phone ? 'auth.addNameLink' : 'auth.addPhoneLink')}
                    variant="secondary"
                    size="compact"
                    onPress={() => openEdit('complete')}
                    labelColor={colors.ambstrong}
                    style={{ backgroundColor: 'transparent', borderColor: colors.ambstrong }}
                  />
                ) : null}
                {needsUsername ? (
                  <Button
                    testID="profile.pick-username"
                    label={t('profile.usernameNudgeAction')}
                    variant="secondary"
                    size="compact"
                    onPress={() => openEdit({ section: 'username' })}
                    labelColor={incomplete ? colors.ambstrong : undefined}
                    style={incomplete ? { backgroundColor: 'transparent', borderColor: colors.ambstrong } : undefined}
                  />
                ) : null}
              </View>
            </Card>
          ) : null}

          {/* The member card, right under the identity card: what the guest opens at the till. */}
          {showLoyalty ? (
            <Pressable
              testID="profile.member-card"
              accessibilityRole="button"
              accessibilityLabel={t('loyalty.guest.card.profileTitle')}
              // Back down to the tabs, on the Club tab's card: Profile closes rather
              // than leaving a page to swipe back to it from (Sait, 2026-10-20).
              onPress={() => downToTab({ pathname: '/club', params: { show: 'card' } })}
              style={({ pressed }) => ({ marginTop: space.m, opacity: pressed ? 0.7 : 1 })}
            >
              <Card style={[{ flexDirection: 'row', gap: 13, alignItems: 'center' }, IOS_ROUND]}>
                <View
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: radius.cell,
                    backgroundColor: chip.fill,
                    borderWidth: 1,
                    borderColor: chip.line,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <SymbolGlyph name="qrcode" size={21} color={chip.fg} fallback={<QrIcon size={20} color={chip.fg} />} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontFamily: fonts.display800, fontSize: 15, color: colors.ink }}>
                    {t('loyalty.guest.card.profileTitle')}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={{ fontFamily: fonts.body400, fontSize: 12, lineHeight: 16, color: colors.mut }}
                  >
                    {t('loyalty.guest.card.profileBody')}
                  </Text>
                </View>
                {loyalty.data ? (
                  <Text
                    testID="profile.member-card.balance"
                    style={{
                      fontFamily: fonts.display800,
                      fontSize: 15,
                      color: colors.gstrong,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {isolateLtr(formatNumber(loyalty.data.balance, locale))}
                  </Text>
                ) : null}
                <ChevronIcon size={16} color={colors.fnt2} />
              </Card>
            </Pressable>
          ) : null}

          {/* The café side of the club, together (Majed, 2026-10-17): the points the
              till gives and takes, and the menu to look at. Ordering stays at the
              table's QR and the counter; the menu says so. */}
          <MenuGroup label={t('profile.groupCafe')}>
            {showLoyalty ? (
              <MenuRow
                testID="profile.loyalty"
                symbol="gift.fill"
                icon={<TagIcon size={15} color={colors.gstrong} />}
                label={t('loyalty.guest.home.title')}
                onPress={() => router.push('/loyalty')}
              />
            ) : null}
            <MenuRow
              testID="profile.cafe-menu"
              symbol="cup.and.saucer.fill"
              icon={<CupIcon size={15} color={colors.gstrong} />}
              label={t('profile.cafeMenu')}
              onPress={() => downToTab({ pathname: '/club', params: { show: 'menu' } })}
            />
          </MenuGroup>

          <MenuGroup label={t('profile.groupActivity')}>
            {/* My reservations left the bar for Rankings (Majed, 2026-11-12): upcoming and past
                bookings, matches and tournament entries, with the full history behind it. */}
            <MenuRow
              testID="profile.bookings"
              symbol="calendar"
              icon={<CalendarIcon size={15} color={colors.gstrong} />}
              label={t('booking.myBookings')}
              onPress={() => router.push('/bookings')}
            />
            {coachEntry ? (
              <MenuRow
                testID="profile.coach-mode"
                symbol="tennisball.fill"
                icon={<CalendarIcon size={15} color={colors.gstrong} />}
                label={t(
                  coachEntry === '/coach-mode-statements'
                    ? 'profile.coachStatements'
                    : 'profile.coachMode',
                )}
                onPress={() => {
                  // Staff who coach open it as a page (C-27); a coach goes back to their own app.
                  if (staff || coachEntry !== '/coach-mode') {
                    router.push(coachEntry);
                    return;
                  }
                  setCoachPlaying(false);
                  resetTo('/(tabs)');
                }}
              />
            ) : null}
            {coaching ? (
              <MenuRow
                testID="profile.my-lessons"
                symbol="book.fill"
                icon={<CalendarIcon size={15} color={colors.gstrong} />}
                label={t('profile.myLessons')}
                onPress={() => router.push('/my-lessons')}
              />
            ) : null}
            {myRanks ? (
              <MenuRow
                testID="profile.ranks"
                symbol="trophy.fill"
                icon={<TrophyIcon size={15} color={colors.gstrong} />}
                label={[
                  t('ranks.profileRow'),
                  myRanks.rank !== null ? isolateLtr(`#${myRanks.rank}`) : null,
                  levelName(myRanks.level, locale),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onPress={() => downToTab('/ranks')}
              />
            ) : null}
            {tournaments ? (
              <MenuRow
                testID="profile.my-tournaments"
                symbol="flag.fill"
                icon={<CalendarIcon size={15} color={colors.gstrong} />}
                label={t('tournaments.guest.entry.mine')}
                // My reservations lists the guest's tournaments (play-coaches §1).
                onPress={() => router.push('/bookings')}
              />
            ) : null}
            {/* Open matches (docs/design/open-matches/guest.md §4.16): the
              ticket wallet here, the players this guest blocked under Account. */}
            {onlinePaymentsShipped() ? (
              <MenuRow
                testID="profile.tickets"
                symbol="ticket.fill"
                icon={<ReceiptIcon size={15} color={colors.gstrong} />}
                label={t('profile.tickets')}
                onPress={() => router.push('/tickets')}
              />
            ) : null}
          </MenuGroup>

          <MenuGroup label={t('profile.groupAccount')}>
            {/* A social account with no verified number proves one here. */}
            {phoneOtpEnabled() && !session?.user.phone ? (
              <MenuRow
                testID="profile.verify-phone"
                symbol="phone.fill"
                icon={<PhoneIcon size={15} color={colors.gstrong} />}
                label={t('auth.verifyPhoneRow')}
                onPress={() => router.push({ pathname: '/phone-sign-in', params: { mode: 'link' } })}
              />
            ) : null}
            {/* Open matches ship in every build (paid at the desk without online payment). */}
            <MenuRow
              testID="profile.blocked-players"
              symbol="hand.raised.fill"
              icon={<CloseIcon size={15} color={colors.gstrong} />}
              label={t('profile.blockedPlayers')}
              onPress={() => router.push('/blocked-players')}
            />
            <MenuRow
              testID="profile.settings"
              symbol="gearshape.fill"
              icon={<SlidersIcon size={15} color={colors.gstrong} />}
              label={t('settings.title')}
              onPress={() => router.push('/settings')}
            />
          </MenuGroup>

          <MenuGroup label={t('profile.groupVenue')}>
            <MenuRow
              testID="profile.call-venue"
              symbol="phone.fill"
              icon={<PhoneIcon size={15} color={colors.gstrong} />}
              label={t('profile.callVenue')}
              onPress={onCallVenue}
              disabled={settings.isLoading}
            />
          </MenuGroup>

          <ErrorText>{error}</ErrorText>

          {/* A quiet outline, not a red one. Signing out is reversible and the
              native alert already marks it destructive; painted red it stood
              next to Delete account as a second alarm, and in dark mode coral
              text in a blue outline on navy did not read as anything (owner,
              2026-09-11). The words are red again (2026-10-13), the outline
              stays quiet. Filled with the page's ground so the blurred lines
              (Screen's `pattern`) do not show through it. */}
          <Button
            testID="profile.sign-out"
            label={t('auth.signOut')}
            variant="secondary"
            size="medium"
            onPress={confirmSignOut}
            labelColor={colors.redtext}
            style={[{ marginTop: space.m, backgroundColor: colors.bg }, IOS_ROUND]}
          />
        </ScrollView>
      )}
      {previewPill}
    </Screen>
  );
}
