import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import { isolate, isolateLtr, type MessageKey } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { radius, space, useTheme } from '../../src/theme';
import {
  Button,
  Card,
  Field,
  FormScreen,
  Hint,
  Screen,
  SectionLabel,
} from '../../src/components/ui';
import { FilterChip } from '../../src/components/booking';
import { CheckIcon, ChevronIcon, LockIcon, WarningIcon } from '../../src/components/icons';
import { CoachAvatar } from '../../src/components/coachMode';
import { useToast } from '../../src/components/overlays';
import { otherPersonName } from '../../src/components/fieldKeyboard';
import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { useCoachStatus } from '../../src/features/coach/CoachStatusProvider';
import { useAcceptPublic, useSaveProfile, useSetCoachPhoto } from '../../src/features/coach/hooks';
import { coachErrorText } from '../../src/features/coach/errors';
import {
  canGoPublic,
  coachPhotoUrl,
  pickName,
  type CoachMe,
  type CoachTypeOption,
  type ProfileGap,
} from '../../src/features/coach/logic';
import {
  COACH_BIO_MAX,
  COACH_NAME_MAX,
  formOf,
  hasChanges,
  nameMissing,
  profileChanges,
  toggleType,
  type ProfileForm,
} from '../../src/features/coach/profile';
import { COACH_PHOTO_EDGE } from '../../src/features/coach/photo';
import { COACH_LEVELS_BY_TYPE, type CoachLevel } from '../../src/features/coaching/logic';
import { choosePhotoAction } from '../../src/features/profile/choosePhoto';
import { PhotoError, pickAvatarPhoto } from '../../src/features/staff/photo';
import { useBackGuard } from '../../src/navigation/back';
import { useBlueHeaderOptions } from '../../src/navigation/blueHeader';
import { useRouter } from '../../src/navigation/useRouter';

/**
 * The coach's own profile (0460): what guests see on the coach page, filled in
 * by the coach. The office makes the account with an email and a password and
 * nothing more, so a coach's first sign-in lands here (usePostAuthContinue)
 * while `coach_me` says something is missing; later it is a tile in coach mode.
 *
 * Top to bottom: what is still missing, by the server's word; the photo, saved
 * the moment it is picked; the names, bio, levels and lessons, one Save for all
 * four; the hours and the phone number, each on the screen that already keeps
 * it; and going public, the coach's own yes (R61), which waits for a name, a
 * lesson and a saved form. A lesson the venue priced for this coach stays
 * (LESSON_TYPE_LOCKED): only the venue can take it off.
 */
const GAP_LABEL: Record<ProfileGap, MessageKey> = {
  name: 'coaching.coach.profile.gaps.name',
  photo: 'coaching.coach.profile.gaps.photo',
  bio: 'coaching.coach.profile.gaps.bio',
  lessons: 'coaching.coach.profile.gaps.lessons',
  hours: 'coaching.coach.profile.gaps.hours',
  phone: 'coaching.coach.profile.gaps.phone',
  consent: 'coaching.coach.profile.gaps.consent',
};

function CoachProfileScreen() {
  const { status } = useCoachStatus();
  if (status.kind !== 'coach') return null;
  return <CoachProfileBody coach={status.coach} />;
}

function CoachProfileBody({ coach }: { coach: CoachMe }) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const router = useRouter();
  const toast = useToast();
  const headerOptions = useBlueHeaderOptions(t('coaching.coach.profile.title'));
  const { retry } = useCoachStatus();
  const save = useSaveProfile();
  const setPhoto = useSetCoachPhoto();
  const accept = useAcceptPublic();

  // The number is added on complete-profile, outside coach mode's reads: ask
  // again on the way back. RequireCoach has just read it for the first focus.
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) retry();
      focusedOnce.current = true;
    }, [retry]),
  );

  // Only what was typed, over what the server holds: a save that keeps half
  // leaves the other half here, and a name the server copied shows as saved.
  const [edits, setEdits] = useState<Partial<ProfileForm>>({});
  const form: ProfileForm = { ...formOf(coach), ...edits };
  const changes = profileChanges(coach, form);
  const dirty = hasChanges(changes);
  // The platform's alert, raised per refusal, so the same one twice shows twice.
  const showError = (text: string) => Alert.alert(t('errors.title'), text);
  const edit = (patch: Partial<ProfileForm>) => setEdits((e) => ({ ...e, ...patch }));

  useBackGuard({
    when: dirty,
    onBlocked: (leave) =>
      Alert.alert(
        t('coaching.coach.profile.discardTitle'),
        t('coaching.coach.profile.discardBody'),
        [
          { text: t('coaching.coach.hours.keepEditing'), style: 'cancel' },
          { text: t('coaching.coach.hours.discard'), style: 'destructive', onPress: () => leave() },
        ],
      ),
  });

  const onSave = () => {
    if (!dirty || save.isPending) return;
    if (nameMissing(form)) {
      showError(t('coaching.coach.profile.nameRequired'));
      return;
    }
    save.mutate(changes, {
      onSuccess: () => {
        setEdits({});
        toast(t('coaching.coach.profile.saved'), 'success');
      },
      onError: (err) => showError(coachErrorText(err, t, { locale })),
    });
  };

  const name = pickName(coach.displayNameEn, coach.displayNameAr, locale);
  const photoUrl = coachPhotoUrl(coach.photoPath, process.env.EXPO_PUBLIC_SUPABASE_URL);
  const hasPhoto = coach.photoPath !== null;
  const picking = useRef(false);
  const onPhoto = async () => {
    if (picking.current || setPhoto.isPending) return;
    picking.current = true;
    try {
      const choice = await choosePhotoAction(t, hasPhoto);
      if (!choice) return;
      if (choice === 'remove') {
        await setPhoto.mutateAsync(null);
        toast(t('coaching.coach.profile.photoRemoved'), 'success');
        return;
      }
      const photo = await pickAvatarPhoto(choice, COACH_PHOTO_EDGE);
      if (!photo) return;
      await setPhoto.mutateAsync(photo.uri);
      toast(t('coaching.coach.profile.photoSaved'), 'success');
    } catch (err) {
      if (err instanceof PhotoError) {
        toast(
          t(err.code === 'permission' ? 'profile.photoCameraOff' : 'profile.photoUnavailable'),
          'error',
        );
      } else {
        toast(t('coaching.coach.profile.photoFailed'), 'error');
      }
    } finally {
      picking.current = false;
    }
  };

  const toggleLevel = (level: CoachLevel) =>
    edit({
      levels: form.levels.includes(level)
        ? form.levels.filter((l) => l !== level)
        : [...form.levels, level],
    });

  const ready = canGoPublic(coach);
  const onAccept = () => {
    if (accept.isPending || dirty || !ready) return;
    accept.mutate(undefined, {
      onSuccess: () => toast(t('coaching.coach.accept.done'), 'success'),
      onError: (err) => toast(coachErrorText(err, t, { locale }), 'error'),
    });
  };

  const missing = coach.missing;
  const note = {
    fontFamily: fonts.body400,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.mut,
  } as const;
  const section = (title: MessageKey, body: ReactNode) => (
    <View style={{ gap: space.s }}>
      <SectionLabel>{t(title)}</SectionLabel>
      <Card style={{ gap: space.sm }}>{body}</Card>
    </View>
  );
  const linkRow = (id: string, label: string, onPress: () => void) => (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 44,
        gap: space.s,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Text style={{ flex: 1, fontFamily: fonts.body700, fontSize: 14, color: colors.blue }}>
        {label}
      </Text>
      <ChevronIcon size={16} color={colors.blue} />
    </Pressable>
  );

  const typeRow = (o: CoachTypeOption) => {
    const on = form.typeIds.includes(o.id);
    const fixed = on && o.locked;
    return (
      <Pressable
        key={o.id}
        testID={`coach-mode-profile.type.${o.id}`}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on, disabled: fixed }}
        disabled={fixed}
        onPress={() => edit({ typeIds: toggleType(form.typeIds, o) })}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          minHeight: 48,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 7,
            borderWidth: 1.5,
            borderColor: on ? colors.gstrong : colors.line2,
            backgroundColor: on ? colors.gtint : colors.card,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {on ? <CheckIcon size={14} color={colors.gtext} strokeWidth={3} /> : null}
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: fonts.body700, fontSize: 14, color: colors.ink }}>
            {isolate(pickName(o.nameEn, o.nameAr, locale))}
          </Text>
          <Text style={note}>
            {`${t(`coaching.common.kinds.${o.kind}`)} · ${t('coaching.common.durationMin', {
              minutes: isolateLtr(String(o.durationMin)),
            })}`}
          </Text>
          {fixed ? <Text style={note}>{t('coaching.coach.profile.locked')}</Text> : null}
        </View>
        {fixed ? <LockIcon size={16} color={colors.mut} /> : null}
      </Pressable>
    );
  };

  return (
    <Screen edges={[]} keyboard>
      <Stack.Screen options={headerOptions} />
      <FormScreen contentStyle={{ gap: space.l, paddingTop: space.l }}>
        <Hint>{t('coaching.coach.profile.intro')}</Hint>

        <View
          testID="coach-mode-profile.checklist"
          style={{
            backgroundColor: missing.length > 0 ? colors.amb : colors.gtint,
            borderWidth: 1,
            borderColor: missing.length > 0 ? colors.ambline : colors.gtint,
            borderRadius: radius.card,
            padding: space.m,
            gap: space.s,
          }}
        >
          <Text
            style={{
              fontFamily: fonts.body800,
              fontSize: 14,
              color: missing.length > 0 ? colors.ambtext : colors.gtext,
            }}
          >
            {t(
              missing.length > 0
                ? 'coaching.coach.profile.checklist'
                : 'coaching.coach.profile.allDone',
            )}
          </Text>
          {missing.map((g) => (
            <View
              key={g}
              testID={`coach-mode-profile.gap.${g}`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}
            >
              <WarningIcon size={15} color={colors.ambstrong} />
              <Text style={{ fontFamily: fonts.body600, fontSize: 13, color: colors.ambtext }}>
                {t(GAP_LABEL[g])}
              </Text>
            </View>
          ))}
        </View>

        {section(
          'coaching.coach.profile.photo',
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
            <CoachAvatar name={name} photoUrl={photoUrl} size={72} />
            <Button
              testID="coach-mode-profile.photo"
              label={t(
                hasPhoto ? 'coaching.coach.profile.photoChange' : 'coaching.coach.profile.photoAdd',
              )}
              variant="secondary"
              size="medium"
              busy={setPhoto.isPending}
              onPress={() => void onPhoto()}
              style={{ flex: 1 }}
            />
          </View>,
        )}

        {section(
          'coaching.coach.profile.name',
          <>
            <Field
              {...otherPersonName}
              testID="coach-mode-profile.name-en"
              label={t('coaching.coach.profile.nameEn')}
              value={form.nameEn}
              maxLength={COACH_NAME_MAX}
              onChangeText={(nameEn) => edit({ nameEn })}
              dense
            />
            <Field
              {...otherPersonName}
              testID="coach-mode-profile.name-ar"
              label={t('coaching.coach.profile.nameAr')}
              value={form.nameAr}
              maxLength={COACH_NAME_MAX}
              onChangeText={(nameAr) => edit({ nameAr })}
              dense
            />
            <Text style={note}>{t('coaching.coach.profile.nameNote')}</Text>
          </>,
        )}

        {section(
          'coaching.coach.profile.bio',
          <>
            <Field
              testID="coach-mode-profile.bio-en"
              label={t('coaching.coach.profile.bioEn')}
              value={form.bioEn}
              maxLength={COACH_BIO_MAX}
              onChangeText={(bioEn) => edit({ bioEn })}
              multiline
              style={{ minHeight: 88, textAlignVertical: 'top' }}
              dense
            />
            <Field
              testID="coach-mode-profile.bio-ar"
              label={t('coaching.coach.profile.bioAr')}
              value={form.bioAr}
              maxLength={COACH_BIO_MAX}
              onChangeText={(bioAr) => edit({ bioAr })}
              multiline
              style={{ minHeight: 88, textAlignVertical: 'top' }}
              dense
            />
            <Text style={note}>{t('coaching.coach.profile.bioNote')}</Text>
          </>,
        )}

        {section(
          'coaching.coach.profile.levels',
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.s }}>
              {COACH_LEVELS_BY_TYPE.map((l) => (
                <FilterChip
                  key={l}
                  testID={`coach-mode-profile.level.${l}`}
                  label={t(`coaching.coach.profile.level.${l}`)}
                  selected={form.levels.includes(l)}
                  onPress={() => toggleLevel(l)}
                />
              ))}
            </View>
            <Text style={note}>{t('coaching.coach.profile.levelsNote')}</Text>
          </>,
        )}

        {section(
          'coaching.coach.profile.lessons',
          <>
            {coach.branches.length === 0 ? (
              <Text style={note}>{t('coaching.coach.profile.noBranches')}</Text>
            ) : null}
            {coach.branches.map((b) => {
              const options = coach.typeOptions.filter((o) => o.venueId === b.venueId);
              return (
                <View key={b.venueId} style={{ gap: 4 }}>
                  {coach.branches.length > 1 ? (
                    <Text style={{ fontFamily: fonts.body800, fontSize: 13, color: colors.mut2 }}>
                      {isolate(pickName(b.nameEn, b.nameAr, locale))}
                    </Text>
                  ) : null}
                  {options.length === 0 ? (
                    <Text style={note}>{t('coaching.coach.profile.lessonsNone')}</Text>
                  ) : (
                    options.map(typeRow)
                  )}
                </View>
              );
            })}
            <Text style={note}>{t('coaching.coach.profile.lessonsNote')}</Text>
          </>,
        )}

        <Button
          testID="coach-mode-profile.save"
          label={t('coaching.coach.profile.save')}
          variant="cta"
          busy={save.isPending}
          disabled={!dirty}
          onPress={onSave}
        />

        {section(
          'coaching.coach.profile.hours',
          <>
            {linkRow('coach-mode-profile.hours', t('coaching.coach.profile.hoursOpen'), () =>
              router.push('/coach-mode-hours'),
            )}
            <Text style={note}>{t('coaching.coach.profile.hoursNote')}</Text>
          </>,
        )}

        {missing.includes('phone')
          ? section(
              'coaching.coach.profile.phone',
              <>
                {linkRow('coach-mode-profile.phone', t('coaching.coach.profile.phoneOpen'), () =>
                  router.push({ pathname: '/complete-profile', params: { returnTo: 'back' } }),
                )}
                <Text style={note}>{t('coaching.coach.profile.phoneNote')}</Text>
              </>,
            )
          : null}

        {section(
          'coaching.coach.profile.public',
          coach.publicAccepted ? (
            <Text testID="coach-mode-profile.public-on" style={{ ...note, color: colors.gtext }}>
              {t('coaching.coach.profile.publicOn')}
            </Text>
          ) : (
            <>
              <Text style={note}>{t('coaching.coach.profile.publicNote')}</Text>
              {dirty || !ready ? (
                <Text
                  testID="coach-mode-profile.public-wait"
                  style={{ ...note, color: colors.ambtext }}
                >
                  {t(
                    dirty
                      ? 'coaching.coach.profile.publicSaveFirst'
                      : 'coaching.coach.profile.publicNeeds',
                  )}
                </Text>
              ) : null}
              <Button
                testID="coach-mode-profile.accept"
                label={t('coaching.coach.profile.publicAccept')}
                variant="primary"
                busy={accept.isPending}
                disabled={dirty || !ready}
                onPress={onAccept}
              />
            </>
          ),
        )}
      </FormScreen>
    </Screen>
  );
}

export default function CoachModeProfileRoute() {
  return (
    <RequireCoach>
      <CoachProfileScreen />
    </RequireCoach>
  );
}
