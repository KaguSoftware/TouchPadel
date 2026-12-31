import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { Stack } from 'expo-router';
import { useRouter } from '../../src/navigation/useRouter';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { countPhrase, formatDateTime, isolate } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { RequireSession } from '../../src/features/auth/RequireSession';
import { useBranches } from '../../src/features/availability/hooks';
import { branchName } from '../../src/features/availability/branch';
import {
  useConfirmLessonLink,
  useMyLessonRequests,
  useMyLessons,
  useWithdrawRequest,
} from '../../src/features/coaching/hooks';
import { lessonErrorCode, lessonErrorText } from '../../src/features/coaching/errors';
import { lessonStateOf, moneyLineOf, stateLine } from '../../src/features/coaching/state';
import {
  DEFAULT_TZ,
  displayCoachName,
  holdLive,
  lessonTitle,
  pick,
  type MyLessonRow,
} from '../../src/features/coaching/logic';
import {
  myRequestStatusKey,
  requestStatusNow,
  requestTitle,
  requestWhen,
  type MyLessonRequest,
} from '../../src/features/coaching/requests';
import type { LessonScope } from '../../src/features/coaching/keys';
import { useDownToTab } from '../../src/navigation/back';
import { usePullRefresh } from '../../src/lib/usePullRefresh';
import { space, useTheme } from '../../src/theme';
import {
  Card,
  Hint,
  LinkText,
  Screen,
  SectionLabel,
  SegmentedControl,
} from '../../src/components/ui';
import { EmptyState, ErrorState, SkeletonList } from '../../src/components/states';
import { LessonRow, LinkConfirmCard } from '../../src/components/coaching';
import { ConfirmAlert, useToast } from '../../src/components/overlays';
import { usePullBall } from '../../src/components/PullBall';

/**
 * My lessons (docs/design/coaching/guest.md §4.8.8): Upcoming, Past and
 * Cancelled, one `my_lessons` read each. The one place past and cancelled
 * lessons are listed (Bookings keeps the upcoming ones beside the courts), and
 * the place C-21's question is asked: on Upcoming, every lesson a coach or the
 * desk linked by a typed phone is an "Is this you?" card above the list,
 * never a plain row (R44).
 *
 * Above those on Upcoming, the private lessons the guest asked a coach for
 * (0463): waiting, with Take it back, and the last week's answers. An accepted
 * one leads to its lesson, which is a plain row below as well. The requests are
 * their own read: when it fails, the lessons still show, with a line about it.
 */
function MyLessonsScreen() {
  const { t, locale } = useLocale();
  const { colors } = useTheme();
  const router = useRouter();
  const downToTab = useDownToTab();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [scope, setScope] = useState<LessonScope>('upcoming');
  const mine = useMyLessons(scope);
  const asked = useMyLessonRequests({ enabled: scope === 'upcoming' });
  const pull = usePullRefresh(() =>
    Promise.all([mine.refetch(), scope === 'upcoming' ? asked.refetch() : null]),
  );
  const ball = usePullBall(pull);
  const branches = useBranches();
  const confirm = useConfirmLessonLink();
  const [removing, setRemoving] = useState<string | null>(null);

  const rows = mine.data ?? [];
  const confirms = scope === 'upcoming' ? rows.filter((r) => r.confirmNeeded) : [];
  const list = rows.filter((r) => !r.confirmNeeded);
  const now = new Date();

  const branchOf = (venueId: string | null) => {
    const b = branches.data?.find((x) => x.venue_id === venueId);
    return b ? branchName(b, locale) : '';
  };
  const tzOf = (venueId: string | null) =>
    branches.data?.find((x) => x.venue_id === venueId)?.timezone ?? DEFAULT_TZ;

  const onConfirm = (enrolmentId: string, yes: boolean) => {
    confirm.mutate(
      { enrolmentId, yes },
      {
        onSuccess: () =>
          toast(
            t(yes ? 'coaching.guest.confirm.added' : 'coaching.guest.confirm.removed'),
            'success',
          ),
        onError: (err) => {
          // A repeated "Not me" answers ENROLMENT_NOT_FOUND: it is done either way.
          if (!yes && lessonErrorCode(err) === 'ENROLMENT_NOT_FOUND') {
            toast(t('coaching.guest.confirm.removed'), 'success');
            return;
          }
          toast(lessonErrorText(err, t, { locale }), 'error');
        },
      },
    );
  };

  const filter = (
    <SegmentedControl<LessonScope>
      testID="my-lessons.filter"
      options={[
        { value: 'upcoming', label: t('coaching.guest.mine.upcoming') },
        { value: 'past', label: t('coaching.guest.mine.past') },
        { value: 'cancelled', label: t('coaching.guest.mine.cancelled') },
      ]}
      value={scope}
      onChange={setScope}
      activeColor={colors.gstrong}
    />
  );

  const confirmCards = confirms.map((r) => (
    <LinkConfirmCard
      key={r.enrolmentId}
      testID={`my-lessons.confirm.${r.enrolmentId}`}
      body={t(
        r.bookedBy === 'staff'
          ? 'coaching.guest.confirm.byStaff'
          : 'coaching.guest.confirm.byCoach',
      )}
      details={[
        displayCoachName(r.coach, locale),
        lessonTitle(r, locale),
        formatDateTime(new Date(r.startAt), locale, tzOf(r.venueId)),
        branchOf(r.venueId),
      ]}
      yesLabel={t('coaching.guest.confirm.yes')}
      noLabel={t('coaching.guest.confirm.no')}
      busy={
        confirm.isPending && confirm.variables?.enrolmentId === r.enrolmentId
          ? confirm.variables.yes
            ? 'yes'
            : 'no'
          : null
      }
      onYes={() => onConfirm(r.enrolmentId, true)}
      onNo={() => setRemoving(r.enrolmentId)}
    />
  ));

  const requests = scope === 'upcoming' ? (asked.data ?? []) : [];
  const requestsFailed = scope === 'upcoming' && !asked.data && asked.isError;
  const requestCards =
    requests.length > 0 || requestsFailed ? (
      <View key="requests" testID="my-lessons.requests" style={{ gap: space.s }}>
        <SectionLabel>{t('coaching.guest.request.section')}</SectionLabel>
        {requestsFailed ? <Hint>{t('coaching.guest.request.error')}</Hint> : null}
        {requests.map((r) => (
          <RequestCard key={r.requestId} request={r} now={now} />
        ))}
      </View>
    ) : null;
  const topCards = requestCards ? [requestCards, ...confirmCards] : confirmCards;

  const emptyLine =
    scope === 'past'
      ? t('coaching.guest.mine.emptyPast')
      : scope === 'cancelled'
        ? t('coaching.guest.mine.emptyCancelled')
        : t('coaching.guest.mine.emptyUpcoming');

  const renderRow = (r: MyLessonRow) => {
    const tz = tzOf(r.venueId);
    const state = lessonStateOf(r, now);
    const action = holdLive(r, now.getTime()) ? t('coaching.guest.bookings.finish') : null;
    return (
      <LessonRow
        testID={`my-lessons.row.${r.enrolmentId}`}
        title={lessonTitle(r, locale)}
        coachName={displayCoachName(r.coach, locale)}
        photoPath={r.coach?.photoPath ?? null}
        when={formatDateTime(new Date(r.startAt), locale, tz)}
        state={stateLine(state, { t, locale, tz, now })}
        money={moneyLineOf(r, state, { t, locale })}
        action={action}
        onPress={() => router.push({ pathname: '/lesson/[id]', params: { id: r.enrolmentId } })}
      />
    );
  };

  const body = (() => {
    if (!mine.data) {
      if (mine.isError) {
        return (
          <ErrorState
            testID="my-lessons.error"
            title={t('errors.loadFailedTitle')}
            message={lessonErrorText(mine.error, t, { locale })}
            retryLabel={t('common.retry')}
            onRetry={() => void mine.refetch()}
            busy={mine.isRefetching}
          />
        );
      }
      return <SkeletonList rows={3} height={84} />;
    }
    return (
      <View style={{ flex: 1 }} {...ball.wrapHandlers}>
<FlatList
        data={list}
        keyExtractor={(r) => r.enrolmentId}
        ListHeaderComponent={
          topCards.length > 0 ? (
            <View style={{ gap: space.s, marginBottom: space.sm }}>{topCards}</View>
          ) : undefined
        }
        ListEmptyComponent={
          topCards.length > 0 ? undefined : (
            <EmptyState
              testID="my-lessons.empty"
              actionTestID="my-lessons.find"
              title={t('coaching.guest.mine.emptyTitle')}
              message={emptyLine}
              actionLabel={t('coaching.guest.mine.find')}
              onAction={() => downToTab('/coaches')}
            />
          )
        }
        ItemSeparatorComponent={() => <View style={{ height: space.s }} />}
        contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        showsVerticalScrollIndicator={false}
        bounces={ball.bounces}
onScroll={ball.onScroll}
scrollEventThrottle={16}
refreshControl={ball.refreshControl}
        renderItem={({ item }) => renderRow(item)}
      />
{ball.overlay}
</View>
    );
  })();

  return (
    <Screen edges={[]}>
      <Stack.Screen options={{ title: t('coaching.guest.mine.title') }} />
      <View style={{ paddingTop: space.sm, paddingBottom: space.sm }}>{filter}</View>
      {body}
      <ConfirmAlert
        visible={removing !== null}
        title={t('coaching.guest.confirm.removeTitle')}
        body={t('coaching.guest.confirm.removeBody')}
        confirmLabel={t('coaching.guest.confirm.remove')}
        destructive
        onConfirm={() => {
          const id = removing;
          setRemoving(null);
          if (id) onConfirm(id, false);
        }}
        onDismiss={() => setRemoving(null)}
      />
    </Screen>
  );
}

/**
 * One request to a coach: who, when, and where it stands. Waiting: until when
 * the coach can answer, and Take it back (asked once more first). Accepted: the
 * lesson. Anything else booked nothing, and says so.
 */
function RequestCard({ request: r, now }: { request: MyLessonRequest; now: Date }) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const router = useRouter();
  const toast = useToast();
  const withdraw = useWithdrawRequest();
  const [asking, setAsking] = useState(false);
  const status = requestStatusNow(r, now);
  const title = requestTitle(r, locale);
  const when = requestWhen(r, locale);
  const tone =
    status === 'accepted' ? colors.gtext : status === 'pending' ? colors.ambtext : colors.mut;
  const line = { fontFamily: fonts.body600, fontSize: 12.5, lineHeight: 18, color: colors.mut } as const;

  const onWithdraw = () => {
    if (withdraw.isPending) return;
    withdraw.mutate(r.requestId, {
      // The coach may have answered first: the card shows what happened.
      onSuccess: (after) =>
        after.status === 'withdrawn'
          ? toast(t('coaching.guest.request.withdrawn'), 'success')
          : toast(t('coaching.guest.request.already'), 'info'),
      onError: (err) => toast(lessonErrorText(err, t, { locale }), 'error'),
    });
  };

  return (
    <Card style={{ gap: 4 }}>
      <View testID={`my-lessons.request.${r.requestId}`} style={{ gap: 4 }}>
        <Text style={{ fontFamily: fonts.body800, fontSize: 13, color: tone }}>
          {t(myRequestStatusKey(status))}
        </Text>
        <Text style={{ fontFamily: fonts.body800, fontSize: 15, color: colors.ink }}>{title}</Text>
        <Text style={{ fontFamily: fonts.body700, fontSize: 13, color: colors.mut2 }}>{when}</Text>
        <Text style={line}>
          {[
            isolate(pick(r.venueNameEn, r.venueNameAr, locale)),
            countPhrase('coaching.common.count.people', r.partySize, locale),
          ].join(' · ')}
        </Text>
        {status === 'pending' && r.expiresAt ? (
          <Text style={line}>
            {t('coaching.guest.request.until', {
              when: formatDateTime(new Date(r.expiresAt), locale, r.timezone),
            })}
          </Text>
        ) : null}
        {status !== 'pending' && status !== 'accepted' ? (
          <Text style={line}>{t('coaching.guest.request.tryAgain')}</Text>
        ) : null}
        {status === 'pending' ? (
          <LinkText
            testID={`my-lessons.request.${r.requestId}.withdraw`}
            label={t('coaching.guest.request.withdraw')}
            color={colors.redtext}
            onPress={() => {
              if (!withdraw.isPending) setAsking(true);
            }}
          />
        ) : null}
        {status === 'accepted' && r.enrolmentId ? (
          <LinkText
            testID={`my-lessons.request.${r.requestId}.view`}
            label={t('coaching.guest.request.view')}
            onPress={() =>
              router.push({ pathname: '/lesson/[id]', params: { id: r.enrolmentId! } })
            }
          />
        ) : null}
      </View>
      <ConfirmAlert
        visible={asking}
        title={t('coaching.guest.request.withdrawTitle')}
        body={t('coaching.guest.request.withdrawBody', { title, when })}
        confirmLabel={t('coaching.guest.request.withdraw')}
        cancelLabel={t('coaching.guest.request.withdrawKeep')}
        destructive
        onConfirm={() => {
          setAsking(false);
          onWithdraw();
        }}
        onDismiss={() => setAsking(false)}
      />
    </Card>
  );
}

/** Session-gated: the guest's own lessons (RequireSession). */
export default function GuardedMyLessonsScreen() {
  return (
    <RequireSession>
      <MyLessonsScreen />
    </RequireSession>
  );
}
