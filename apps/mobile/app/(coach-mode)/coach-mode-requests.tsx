import { useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { countPhrase, formatDateTime, formatTimeRange, isolate } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { radius, space, useTheme } from '../../src/theme';
import { Button, Card, LinkText, Screen, SectionLabel } from '../../src/components/ui';
import { EmptyState, ErrorState, SkeletonList } from '../../src/components/states';
import { ConfirmAlert } from '../../src/components/overlays';
import { usePullBall } from '../../src/components/PullBall';
import { RequireCoach } from '../../src/features/coach/RequireCoach';
import { useCoachStatus } from '../../src/features/coach/CoachStatusProvider';
import {
  useAnswerRequest,
  useCoachRequests,
  useRefetchOnFocus,
} from '../../src/features/coach/hooks';
import { coachErrorText } from '../../src/features/coach/errors';
import { pickName, type CoachMe } from '../../src/features/coach/logic';
import {
  answeredStatusKey,
  outcomeKey,
  type AnswerResult,
  type CoachRequest,
} from '../../src/features/coach/requests';
import { requestStatusNow, requestWhen } from '../../src/features/coaching/requests';
import { useBlueHeaderOptions } from '../../src/navigation/blueHeader';
import { useRouter } from '../../src/navigation/useRouter';
import { usePullRefresh } from '../../src/lib/usePullRefresh';

/**
 * Lesson requests, the coach's side (0463). A player asked for one of the
 * coach's free times; here the coach sees who, when and what, and says yes or
 * no. The push "Lesson request" opens this screen.
 *
 * ASKED TWICE. Yes and No only open a second question that repeats the lesson,
 * the player, the date and the time; nothing is sent before that is confirmed,
 * and one confirm sends once. A yes takes a court at that moment, so the answer
 * can also be that somebody else got the time or that no court is free: what
 * the server says happened stays on top until the next answer. A refusal (the
 * coach is busy then, a dropped connection) is an alert, and leaves the request
 * waiting.
 */
function CoachRequestsScreen() {
  const { status } = useCoachStatus();
  if (status.kind !== 'coach') return null;
  return <CoachRequestsBody coach={status.coach} />;
}

function CoachRequestsBody({ coach }: { coach: CoachMe }) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const headerOptions = useBlueHeaderOptions(t('coaching.coach.requests.title'));
  const requests = useCoachRequests();
  useRefetchOnFocus(requests);
  const answer = useAnswerRequest();
  const pull = usePullRefresh(requests.refetch);
  const ball = usePullBall(pull);

  const [asking, setAsking] = useState<{ request: CoachRequest; yes: boolean } | null>(null);
  const [outcome, setOutcome] = useState<AnswerResult | null>(null);
  const sending = useRef(false);

  const now = new Date();
  // Answered a moment ago: off the waiting list before the list is read again.
  const pending = (requests.data?.pending ?? []).filter((r) => r.requestId !== outcome?.requestId);
  const answered = requests.data?.answered ?? [];

  const typeOf = (r: CoachRequest) => isolate(pickName(r.typeNameEn, r.typeNameAr, locale));
  const playerOf = (r: CoachRequest) =>
    isolate(r.playerName || t('coaching.coach.requests.player'));

  const ask = (request: CoachRequest, yes: boolean) => {
    if (sending.current) return;
    setAsking({ request, yes });
  };
  const send = (request: CoachRequest, yes: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setOutcome(null);
    answer.mutate(
      { requestId: request.requestId, yes },
      {
        onSuccess: setOutcome,
        onError: (err) => Alert.alert(t('errors.title'), coachErrorText(err, t, { locale })),
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  const line = {
    fontFamily: fonts.body600,
    fontSize: 13,
    lineHeight: 19,
    color: colors.mut2,
  } as const;

  const facts = (r: CoachRequest) => (
    <View style={{ gap: 2 }}>
      <Text style={{ fontFamily: fonts.body800, fontSize: 16, color: colors.ink }}>
        {playerOf(r)}
      </Text>
      <Text style={{ fontFamily: fonts.body800, fontSize: 14, color: colors.blue }}>
        {requestWhen(r, locale)}
      </Text>
      <Text style={line}>
        {[
          typeOf(r),
          formatTimeRange(new Date(r.startAt), new Date(r.endAt), locale, r.timezone),
          countPhrase('coaching.coach.count.people', r.partySize, locale),
        ].join(' · ')}
      </Text>
      {r.friendNames.length > 0 ? (
        <Text style={line}>
          {t('coaching.coach.requests.with', {
            names: r.friendNames.map((n) => isolate(n)).join(locale === 'ar' ? '، ' : ', '),
          })}
        </Text>
      ) : null}
      {coach.branches.length > 1 ? (
        <Text style={line}>{isolate(pickName(r.venueNameEn, r.venueNameAr, locale))}</Text>
      ) : null}
    </View>
  );

  const busyWith = answer.isPending ? answer.variables : null;
  const renderPending = (r: CoachRequest) => {
    const open = requestStatusNow(r, now) === 'pending';
    const busy = busyWith?.requestId === r.requestId ? busyWith : null;
    return (
      <Card key={r.requestId} style={{ gap: space.sm }}>
        <View testID={`coach-mode-requests.request.${r.requestId}`} style={{ gap: space.sm }}>
          {facts(r)}
          {open && r.expiresAt ? (
            <Text style={{ ...line, color: colors.ambtext }}>
              {t('coaching.coach.requests.until', {
                when: formatDateTime(new Date(r.expiresAt), locale, r.timezone),
              })}
            </Text>
          ) : null}
          {open ? (
            <View style={{ flexDirection: 'row', gap: space.s }}>
              <Button
                testID={`coach-mode-requests.no.${r.requestId}`}
                label={t('coaching.coach.requests.no')}
                variant="secondary"
                size="medium"
                busy={busy?.yes === false}
                disabled={answer.isPending}
                onPress={() => ask(r, false)}
                style={{ flex: 1 }}
              />
              <Button
                testID={`coach-mode-requests.yes.${r.requestId}`}
                label={t('coaching.coach.requests.yes')}
                variant="cta"
                size="medium"
                busy={busy?.yes === true}
                disabled={answer.isPending}
                onPress={() => ask(r, true)}
                style={{ flex: 1 }}
              />
            </View>
          ) : (
            <Text style={{ ...line, color: colors.mut }}>{t(answeredStatusKey('expired'))}</Text>
          )}
        </View>
      </Card>
    );
  };

  const court = outcome ? pickName(outcome.courtNameEn, outcome.courtNameAr, locale) : '';
  const good = outcome?.status === 'accepted';
  const openLesson = (id: string) =>
    router.push({ pathname: '/coach-mode-lesson', params: { id } });

  const askWords = asking
    ? {
        type: typeOf(asking.request),
        name: playerOf(asking.request),
        when: requestWhen(asking.request, locale),
      }
    : { type: '', name: '', when: '' };

  return (
    <Screen edges={[]}>
      <Stack.Screen options={headerOptions} />
      <View style={{ flex: 1 }} {...ball.wrapHandlers}>
        <ScrollView
          testID="coach-mode-requests.list"
          contentContainerStyle={{
            paddingTop: space.l,
            paddingBottom: 40 + insets.bottom,
            gap: space.sm,
          }}
          showsVerticalScrollIndicator={false}
          bounces={ball.bounces}
          onScroll={ball.onScroll}
          scrollEventThrottle={16}
          refreshControl={ball.refreshControl}
        >
          {outcome ? (
            <View
              testID="coach-mode-requests.outcome"
              accessibilityLiveRegion="polite"
              style={{
                backgroundColor: good ? colors.gtint : colors.amb,
                borderRadius: radius.card,
                padding: space.m,
                gap: space.s,
              }}
            >
              <Text
                style={{
                  fontFamily: fonts.body700,
                  fontSize: 14,
                  lineHeight: 20,
                  color: good ? colors.gtext : colors.ambtext,
                }}
              >
                {t(outcomeKey(outcome), {
                  when: requestWhen(outcome, locale),
                  court: isolate(court),
                })}
              </Text>
              {good && outcome.lessonId ? (
                <LinkText
                  testID="coach-mode-requests.open-lesson"
                  label={t('coaching.coach.requests.openLesson')}
                  color={colors.gtext}
                  onPress={() => openLesson(outcome.lessonId!)}
                />
              ) : null}
            </View>
          ) : null}

          {!requests.data ? (
            requests.isError ? (
              <ErrorState
                testID="coach-mode-requests.error"
                title={t('coaching.coach.requests.error')}
                message={coachErrorText(requests.error, t, { locale })}
                retryLabel={t('common.retry')}
                onRetry={() => void requests.refetch()}
                busy={requests.isRefetching}
              />
            ) : (
              <SkeletonList rows={2} height={150} />
            )
          ) : pending.length > 0 ? (
            <>
              <SectionLabel>{t('coaching.coach.requests.waiting')}</SectionLabel>
              {pending.map(renderPending)}
            </>
          ) : (
            <EmptyState
              testID="coach-mode-requests.empty"
              title={t('coaching.coach.requests.emptyTitle')}
              message={t('coaching.coach.requests.empty')}
            />
          )}

          {answered.length > 0 ? (
            <>
              <SectionLabel style={{ marginTop: space.m }}>
                {t('coaching.coach.requests.answered')}
              </SectionLabel>
              {answered.map((r) => (
                <Card key={r.requestId} style={{ gap: space.s }}>
                  <View
                    testID={`coach-mode-requests.answered.${r.requestId}`}
                    style={{ gap: space.s }}
                  >
                    {facts(r)}
                    <Text
                      style={{
                        fontFamily: fonts.body700,
                        fontSize: 13,
                        color: r.status === 'accepted' ? colors.gtext : colors.mut,
                      }}
                    >
                      {t(answeredStatusKey(r.status))}
                    </Text>
                    {r.status === 'accepted' && r.lessonId ? (
                      <LinkText
                        testID={`coach-mode-requests.lesson.${r.requestId}`}
                        label={t('coaching.coach.requests.openLesson')}
                        onPress={() => openLesson(r.lessonId!)}
                      />
                    ) : null}
                  </View>
                </Card>
              ))}
            </>
          ) : null}
        </ScrollView>
        {ball.overlay}
      </View>
      <ConfirmAlert
        visible={asking !== null}
        title={t(
          asking?.yes ? 'coaching.coach.requests.yesTitle' : 'coaching.coach.requests.noTitle',
        )}
        body={t(
          asking?.yes ? 'coaching.coach.requests.yesBody' : 'coaching.coach.requests.noBody',
          askWords,
        )}
        confirmLabel={t(
          asking?.yes ? 'coaching.coach.requests.yesConfirm' : 'coaching.coach.requests.noConfirm',
        )}
        cancelLabel={t('coaching.coach.requests.back')}
        destructive={asking?.yes === false}
        onConfirm={() => {
          const a = asking;
          setAsking(null);
          if (a) send(a.request, a.yes);
        }}
        onDismiss={() => setAsking(null)}
      />
    </Screen>
  );
}

export default function CoachModeRequestsRoute() {
  return (
    <RequireCoach>
      <CoachRequestsScreen />
    </RequireCoach>
  );
}
