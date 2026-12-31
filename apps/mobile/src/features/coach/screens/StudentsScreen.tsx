import { useRef, useState } from 'react';
import { Alert, FlatList, View } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { countPhrase, formatDate, isolate } from '@touch/i18n';
import { Text } from '../../../i18n/text';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space, useTheme } from '../../../theme';
import { Button, Card, Field, Hint, LinkText, Screen } from '../../../components/ui';
import { PhoneField } from '../../../components/phone';
import { otherPersonName } from '../../../components/fieldKeyboard';
import { EmptyState, ErrorState, SkeletonList } from '../../../components/states';
import { ConfirmAlert, useToast } from '../../../components/overlays';
import { usePullBall } from '../../../components/PullBall';
import { useTabBarHeight } from '../../../components/useTabBarHeight';
import { CoachTabHeader } from './CoachTabHeader';
import { useCoachStatus } from '../CoachStatusProvider';
import { useAddCoachStudent, useCoachStudents, useRemoveCoachStudent } from '../hooks';
import { coachErrorCode, coachErrorText } from '../errors';
import {
  DEFAULT_TZ,
  STUDENT_NAME_MAX,
  cleanName,
  searchStudents,
  type CoachMe,
  type CoachStudent,
} from '../logic';
import { DEFAULT_ISO, composePhone, validatePhone } from '../../profile/phone';
import { useBlueHeaderOptions } from '../../../navigation/blueHeader';
import { usePullRefresh } from '../../../lib/usePullRefresh';

/** A list this long gets a search field. */
const SEARCH_FROM = 8;

/**
 * My students (0461): everybody with a lesson with this coach, and the people
 * the coach typed in, one row each, with how many lessons are done and when the
 * next one is.
 *
 * A coach adds a name and, if they have it, a number. The number goes to the
 * server and never comes back (R54), and nothing here says whether it belongs
 * to an account: the add answers the same either way (C-21). Only a row the
 * coach typed can be taken off, and that never touches a lesson.
 */
export function CoachStudents({
  tab = false,
}: {
  /** A tab of the coach's app: it draws its own blue title and clears the bar. */ tab?: boolean;
}) {
  const { status } = useCoachStatus();
  if (status.kind !== 'coach') return null;
  return <CoachStudentsBody coach={status.coach} tab={tab} />;
}

function CoachStudentsBody({ coach, tab }: { coach: CoachMe; tab: boolean }) {
  const tabBar = useTabBarHeight();
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const headerOptions = useBlueHeaderOptions(t('coaching.coach.students.title'));
  const students = useCoachStudents();
  const add = useAddCoachStudent();
  const remove = useRemoveCoachStudent();
  const pull = usePullRefresh(students.refetch);
  const ball = usePullBall(pull);
  const tz = coach.branches[0]?.timezone ?? DEFAULT_TZ;

  const all = students.data ?? [];
  const [search, setSearch] = useState('');
  const rows = searchStudents(all, search);

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [iso, setIso] = useState(DEFAULT_ISO);
  const [national, setNational] = useState('');
  const [removing, setRemoving] = useState<CoachStudent | null>(null);
  // A second tap in the same frame, before the button reads busy: the add has
  // no key to tell a repeat by.
  const sending = useRef(false);

  // The platform's alert, raised per refusal, so the same one twice shows twice.
  const showError = (text: string) => Alert.alert(t('errors.title'), text);

  const closeForm = () => {
    setAdding(false);
    setName('');
    setNational('');
  };

  const onAdd = () => {
    if (sending.current) return;
    const clean = cleanName(name);
    if (!clean) {
      showError(t('coaching.coach.add.nameRequired'));
      return;
    }
    const typed = national.trim().length > 0;
    if (typed && validatePhone(iso, national) !== null) {
      showError(t('coaching.coach.add.phoneInvalid'));
      return;
    }
    sending.current = true;
    add.mutate(
      { name: clean, phone: typed ? composePhone(iso, national) : null },
      {
        onSuccess: () => {
          toast(t('coaching.coach.students.added', { name: isolate(clean) }), 'success');
          closeForm();
        },
        onError: (err) => showError(coachErrorText(err, t, { locale })),
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  const onRemove = (handId: string) => {
    if (sending.current) return;
    sending.current = true;
    remove.mutate(handId, {
      onSuccess: () => toast(t('coaching.coach.students.removed'), 'success'),
      onError: (err) =>
        // The id is this screen's own, so the server not knowing it means the
        // row went on another phone.
        coachErrorCode(err) === 'INVALID_ARGUMENT'
          ? toast(t('coaching.coach.students.gone'), 'info')
          : toast(coachErrorText(err, t, { locale }), 'error'),
      onSettled: () => {
        sending.current = false;
      },
    });
  };

  const nameOf = (s: CoachStudent) => s.name || t('coaching.coach.students.noName');
  const line = {
    fontFamily: fonts.body600,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.mut,
  } as const;

  const renderStudent = (s: CoachStudent) => (
    <Card style={{ gap: 4 }}>
      <View
        testID={`coach-mode-students.row.${s.key}`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.s }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: fonts.body800, fontSize: 15, color: colors.ink }}>
            {isolate(nameOf(s))}
          </Text>
          <Text style={line}>
            {s.lessonsDone > 0
              ? t('coaching.coach.students.done', {
                  lessons: countPhrase('coaching.coach.count.lessons', s.lessonsDone, locale),
                })
              : t('coaching.coach.students.none')}
          </Text>
          {s.nextAt ? (
            <Text style={{ ...line, color: colors.gtext }}>
              {t('coaching.coach.students.next', {
                when: formatDate(new Date(s.nextAt), locale, tz),
              })}
            </Text>
          ) : s.lastAt ? (
            <Text style={line}>
              {t('coaching.coach.students.last', {
                when: formatDate(new Date(s.lastAt), locale, tz),
              })}
            </Text>
          ) : null}
          {s.handId ? <Text style={line}>{t('coaching.coach.students.byHand')}</Text> : null}
        </View>
        {s.handId ? (
          <LinkText
            testID={`coach-mode-students.remove.${s.key}`}
            label={t('coaching.coach.students.remove')}
            color={colors.redtext}
            style={{ alignSelf: 'center' }}
            onPress={() => setRemoving(s)}
          />
        ) : null}
      </View>
    </Card>
  );

  const header = (
    <View style={{ gap: space.sm, marginBottom: space.sm }}>
      {adding ? (
        <Card style={{ gap: space.s }}>
          <Text style={{ fontFamily: fonts.body800, fontSize: 15, color: colors.ink }}>
            {t('coaching.coach.students.addTitle')}
          </Text>
          <Field
            {...otherPersonName}
            testID="coach-mode-students.name"
            label={t('coaching.coach.students.name')}
            value={name}
            maxLength={STUDENT_NAME_MAX}
            onChangeText={setName}
            dense
          />
          <PhoneField
            testID="coach-mode-students.phone"
            label={t('coaching.coach.students.phone')}
            iso={iso}
            onChangeIso={setIso}
            national={national}
            onChangeNational={setNational}
            dense
          />
          <Hint>{t('coaching.coach.students.phoneNote')}</Hint>
          <View style={{ flexDirection: 'row', gap: space.s }}>
            <Button
              testID="coach-mode-students.cancel"
              label={t('coaching.coach.students.cancel')}
              variant="secondary"
              size="medium"
              onPress={closeForm}
              style={{ flex: 1 }}
            />
            <Button
              testID="coach-mode-students.save"
              label={t('coaching.coach.students.save')}
              variant="cta"
              size="medium"
              busy={add.isPending}
              onPress={onAdd}
              style={{ flex: 1 }}
            />
          </View>
        </Card>
      ) : (
        <Button
          testID="coach-mode-students.add"
          label={t('coaching.coach.students.add')}
          variant="cta"
          size="medium"
          onPress={() => setAdding(true)}
        />
      )}
      {all.length >= SEARCH_FROM ? (
        <Field
          testID="coach-mode-students.search"
          placeholder={t('coaching.coach.students.search')}
          accessibilityLabel={t('coaching.coach.students.search')}
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          dense
        />
      ) : null}
    </View>
  );

  const empty = !students.data ? (
    students.isError ? (
      <ErrorState
        testID="coach-mode-students.error"
        title={t('coaching.coach.students.error')}
        message={coachErrorText(students.error, t, { locale })}
        retryLabel={t('common.retry')}
        onRetry={() => void students.refetch()}
        busy={students.isRefetching}
      />
    ) : (
      <SkeletonList rows={3} height={76} />
    )
  ) : all.length > 0 ? (
    <Hint>{t('coaching.coach.students.noMatch')}</Hint>
  ) : (
    <EmptyState
      testID="coach-mode-students.empty"
      title={t('coaching.coach.students.emptyTitle')}
      message={t('coaching.coach.students.empty')}
    />
  );

  return (
    <Screen edges={[]} keyboard>
      {tab ? (
        <CoachTabHeader testID="coach-students.title" bleed title={t('coaching.coach.students.title')} />
      ) : (
        <Stack.Screen options={headerOptions} />
      )}
      <View style={{ flex: 1 }} {...ball.wrapHandlers}>
        <FlatList
          testID="coach-mode-students.list"
          data={rows}
          keyExtractor={(s) => s.key}
          renderItem={({ item }) => renderStudent(item)}
          ListHeaderComponent={header}
          ListEmptyComponent={empty}
          ItemSeparatorComponent={() => <View style={{ height: space.s }} />}
          contentContainerStyle={{
            paddingTop: space.l,
            paddingBottom: tab ? tabBar + space.xl : 40 + insets.bottom,
          }}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          showsVerticalScrollIndicator={false}
          bounces={ball.bounces}
          onScroll={ball.onScroll}
          scrollEventThrottle={16}
          refreshControl={ball.refreshControl}
        />
        {ball.overlay}
      </View>
      <ConfirmAlert
        visible={removing !== null}
        title={t('coaching.coach.students.removeTitle', {
          name: isolate(removing ? nameOf(removing) : ''),
        })}
        body={t('coaching.coach.students.removeBody')}
        confirmLabel={t('coaching.coach.students.remove')}
        destructive
        onConfirm={() => {
          const id = removing?.handId;
          setRemoving(null);
          if (id) onRemove(id);
        }}
        onDismiss={() => setRemoving(null)}
      />
    </Screen>
  );
}
