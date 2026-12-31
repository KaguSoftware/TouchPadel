/**
 * Coaches, as a coach sees it (Kemal, 2026-12-31): every public coach at the
 * branch with the price of each lesson, and a way to ask for one. A coach asks
 * another coach the way a player does (0463: a request the other coach answers,
 * paid at the desk), through the same pages.
 *
 * The prices are the ones `coaching_public` shows everybody: what a student
 * pays. What a coach earns is never here (C-28). By name, no ranking, and the
 * reader's own card last, with no button (R56).
 */
import { FlatList, View } from 'react-native';
import { formatIQD, isolate } from '@touch/i18n';
import { Text } from '../../../i18n/text';
import { useLocale } from '../../../i18n/LocaleProvider';
import { radius, space, useTheme } from '../../../theme';
import { Button, Card, Hint, Screen } from '../../../components/ui';
import { CoachAvatar } from '../../../components/coachMode';
import { ShowcaseLink } from '../../../components/coachShowcase';
import { CalendarIcon } from '../../../components/icons';
import { EmptyState, ErrorState, SkeletonList } from '../../../components/states';
import { usePullBall } from '../../../components/PullBall';
import { useTabBarHeight } from '../../../components/useTabBarHeight';
import { useRouter } from '../../../navigation/useRouter';
import { usePullRefresh } from '../../../lib/usePullRefresh';
import { BranchPicker } from '../../availability/BranchPicker';
import { useCoachingBranch, useCoachingPublic } from '../../coaching/hooks';
import { lessonErrorText } from '../../coaching/errors';
import {
  coachPriceRows,
  coachesAt,
  coachesByName,
  displayCoachName,
  pick,
  type PublicCoach,
} from '../../coaching/logic';
import { useCoachStatus } from '../CoachStatusProvider';
import { coachPhotoUrl } from '../logic';
import { CoachTabHeader } from './CoachTabHeader';

export function CoachesForCoach() {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const router = useRouter();
  const tabBar = useTabBarHeight();
  const ownId = useCoachStatus().coach?.id ?? null;

  const { guest, settings, on } = useCoachingBranch();
  const venueId = guest.venueId;
  const pub = useCoachingPublic(on ? venueId : null);
  const pull = usePullRefresh(pub.refetch);
  const ball = usePullBall(pull);

  const off = !!settings.data && (!on || pub.data?.off === true);
  const coaches =
    pub.data && venueId && !off ? coachesByName(coachesAt(pub.data, venueId), ownId, locale) : [];
  const types = pub.data?.lessonTypes ?? [];

  const card = (c: PublicCoach) => {
    const own = c.id === ownId;
    const name = displayCoachName(c, locale);
    const rows = coachPriceRows(c, types, venueId ?? '');
    const asks = rows.some((r) => r.type.kind === 'private');
    const open = () =>
      router.push({ pathname: '/coach/[id]', params: { id: c.id, venueId: venueId ?? '' } });
    return (
      <Card style={{ gap: space.sm }}>
        <View testID={`coaches.coach.${c.id}`} style={{ gap: space.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <CoachAvatar
              name={name}
              photoUrl={coachPhotoUrl(c.photoPath, process.env.EXPO_PUBLIC_SUPABASE_URL)}
              size={48}
            />
            <Text style={{ flex: 1, fontFamily: fonts.body800, fontSize: 16, color: colors.ink }}>
              {isolate(name)}
            </Text>
            {own ? (
              <View
                style={{
                  backgroundColor: colors.gtint,
                  borderRadius: radius.pill,
                  paddingStart: 10,
                  paddingEnd: 10,
                  paddingTop: 4,
                  paddingBottom: 4,
                }}
              >
                <Text style={{ fontFamily: fonts.body700, fontSize: 12, color: colors.gtext }}>
                  {t('coaching.coach.others.you')}
                </Text>
              </View>
            ) : null}
          </View>
          {rows.map(({ type, priceIqd }) => (
            <View
              key={type.id}
              testID={`coaches.price.${c.id}.${type.id}`}
              style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.s }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.body700, fontSize: 14, color: colors.ink }}>
                  {isolate(pick(type.nameEn, type.nameAr, locale))}
                </Text>
                <Text style={{ fontFamily: fonts.body600, fontSize: 12.5, color: colors.mut }}>
                  {`${t(`coaching.common.kinds.${type.kind!}`)} · ${t('coaching.common.durationMin', { minutes: type.durationMin })}`}
                </Text>
              </View>
              <Text style={{ fontFamily: fonts.body800, fontSize: 14, color: colors.ink }}>
                {priceIqd === null
                  ? t('coaching.coach.others.askPrice')
                  : isolate(formatIQD(priceIqd, locale))}
              </Text>
            </View>
          ))}
          {own || rows.length === 0 ? null : (
            <Button
              testID={`coaches.request.${c.id}`}
              label={t(asks ? 'coaching.coach.others.request' : 'coaching.coach.others.view')}
              variant={asks ? 'cta' : 'secondary'}
              size="medium"
              onPress={open}
            />
          )}
        </View>
      </Card>
    );
  };

  const failed = guest.query.isError || settings.isError || pub.isError;
  const empty = off ? (
    <Hint>{t('coaching.common.errors.off')}</Hint>
  ) : pub.data ? (
    <EmptyState
      testID="coaches.empty"
      title={t('coaching.coach.others.emptyTitle')}
      message={t('coaching.coach.others.empty')}
    />
  ) : failed ? (
    <ErrorState
      testID="coaches.error"
      title={t('errors.loadFailedTitle')}
      message={
        pub.isError ? lessonErrorText(pub.error, t, { locale }) : t('coaching.guest.coaches.error')
      }
      retryLabel={t('common.retry')}
      onRetry={() => {
        if (guest.query.isError) void guest.query.refetch();
        if (settings.isError) void settings.refetch();
        if (pub.isError) void pub.refetch();
      }}
      busy={pub.isRefetching}
    />
  ) : (
    <SkeletonList rows={3} height={150} />
  );

  return (
    <Screen edges={[]}>
      <CoachTabHeader testID="coaches.title" bleed title={t('coaching.coach.others.title')} />
      <View style={{ flex: 1 }} {...ball.wrapHandlers}>
        <FlatList
          testID="coaches.for-coach"
          data={coaches}
          keyExtractor={(c) => c.id}
          renderItem={({ item }) => card(item)}
          ListHeaderComponent={
            <View style={{ gap: space.sm, marginBottom: space.sm }}>
              {guest.showPicker ? <BranchPicker testID="coaches.branch" /> : null}
              <Hint>{t('coaching.coach.others.lead')}</Hint>
              <ShowcaseLink
                testID="coaches.my-lessons"
                icon={<CalendarIcon size={16} color={colors.gstrong} />}
                title={t('coaching.coach.others.mine')}
                sub={t('coachShowcase.myLessonsSub')}
                onPress={() => router.push('/my-lessons')}
              />
            </View>
          }
          ListEmptyComponent={empty}
          ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
          contentContainerStyle={{ paddingTop: space.l, paddingBottom: tabBar + space.xl }}
          showsVerticalScrollIndicator={false}
          bounces={ball.bounces}
          onScroll={ball.onScroll}
          scrollEventThrottle={16}
          refreshControl={ball.refreshControl}
        />
        {ball.overlay}
      </View>
    </Screen>
  );
}
