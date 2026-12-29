import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useRouter } from '../../src/navigation/useRouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type AssistantScope } from '@touch/core/assistant/tools';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { radius, space, useTheme } from '../../src/theme';
import { Button, Hint, MicroLabel, Screen } from '../../src/components/ui';
import { KeyboardAvoid } from '../../src/components/KeyboardAvoid';
import { ErrorState, SkeletonList } from '../../src/components/states';
import { ClockIcon, PlusIcon, SlidersIcon, SparkIcon } from '../../src/components/icons';
import { useToast } from '../../src/components/overlays';
import { RequireStaff } from '../../src/features/staff/RequireStaff';
import { useStaffStatus } from '../../src/features/staff/StaffStatusProvider';
import {
  assistantKeys,
  fetchConversation,
  fetchMessages,
  fetchModels,
  setModel,
  setScopes,
} from '../../src/features/assistant/api';
import {
  SUGGESTIONS,
  chatCostMicros,
  isModelNotPriced,
  normaliseScopes,
  refusedScopes,
  toggleScope,
  type MessageRow,
} from '../../src/features/assistant/chat';
import { useAssistantChat } from '../../src/features/assistant/useAssistantChat';
import { useRateMessage } from '../../src/features/assistant/useRateMessage';
import { Answer, Composer, ScopeChips, StoredTurn, UserBubble } from '../../src/features/assistant/parts';
import { endingAllowsRetry, liveEnding, mergeThread, retryTextFor } from '../../src/features/assistant/thread';
import { useStickToBottom } from '../../src/features/assistant/stickToBottom';
import { SettingsSheet } from '../../src/features/assistant/SettingsSheet';
import { FreeThread } from '../../src/features/assistant/FreeThread';
import { freeFrom } from '../../src/features/assistant/free';
import { setFreeMode, useFreeMode } from '../../src/features/assistant/freeMode';
import { hasPaidAssistant } from '../../src/features/assistant/paid';
import { acceptAiConsent, useAiConsent } from '../../src/features/assistant/aiConsent';
import { useBack } from '../../src/navigation/back';
import { captureException } from '../../src/lib/telemetry';

/**
 * The assistant on the phone (docs/design/assistant). For the owner, and for a
 * manager since 0463 (Majed 2026-12-29; paid.ts), one screen: the thread, the scopes the chat may read as chips, the composer; the
 * model and what was spent sit behind the header's settings button
 * (SettingsSheet). Reached from the highlighted button on Today and the
 * floating one; the edge function (`assistant-chat`) and RLS are
 * the wall, the role check here only keeps a page from rendering a refusal. A manager's assistant reads and does what the manager may.
 *
 * The free assistant (owner call 2026-10-16): every other staff role gets
 * FreeThread and nothing else (no scopes, no models, no spend, no chat list,
 * no paid path). The owner or manager can pick "The free AI" in the settings sheet; the
 * choice is kept on this phone (freeMode.ts) and "Use the paid assistant"
 * switches back. `from` is the staff page the button was pressed on.
 *
 * The record is the database: stored rows render the thread, the live turn
 * streams over it and gives way when its stored rows arrive. A new chat holds
 * its scopes here until the first question creates the row.
 */

const T = 'staff-assistant';

function AssistantThread({
  initialId,
  settingsOpen,
  onCloseSettings,
  onChooseFree,
}: {
  initialId: string | null;
  settingsOpen: boolean;
  onCloseSettings: () => void;
  onChooseFree: () => void;
}) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const insets = useSafeAreaInsets();
  const toast = useToast();
  const qc = useQueryClient();
  const { venueId } = useStaffStatus();

  const [conversationId, setConversationId] = useState<string | null>(initialId);
  const [newScopes, setNewScopes] = useState<AssistantScope[]>([]);
  // A new chat reads nothing until the owner picks (owner call 2026-10-20, the desktop's
  // NEW_CHAT_SCOPES): the composer stays locked until a scope is on or a starter is pressed.
  const [draft, setDraft] = useState('');
  // The model a chat that has no row yet will be created with (null = venue default).
  const [newModel, setNewModel] = useState<string | null>(null);

  const conversation = useQuery({
    queryKey: assistantKeys.conversation(conversationId ?? ''),
    queryFn: () => fetchConversation(conversationId!),
    enabled: conversationId !== null,
  });
  const messages = useQuery({
    queryKey: assistantKeys.messages(conversationId ?? ''),
    queryFn: () => fetchMessages(conversationId!),
    enabled: conversationId !== null,
  });

  const scopes = useMemo<AssistantScope[]>(
    () => (conversation.data ? normaliseScopes(conversation.data.scopes) : newScopes),
    [conversation.data, newScopes],
  );

  const modelsQ = useQuery({
    queryKey: assistantKeys.models,
    queryFn: fetchModels,
    staleTime: 5 * 60_000,
  });
  const models = modelsQ.data?.models ?? [];
  const chosenModel: string | null = conversationId ? (conversation.data?.model ?? null) : newModel;

  const changeModel = useMutation({
    mutationFn: async (next: string | null) => {
      if (conversationId) await setModel(conversationId, next);
      else setNewModel(next);
      return next;
    },
    onSuccess: () => {
      if (conversationId) {
        toast(t('staff.assistant.model.chatSaved'), 'success');
        void qc.invalidateQueries({ queryKey: assistantKeys.conversation(conversationId) });
        void qc.invalidateQueries({ queryKey: assistantKeys.conversations });
      }
    },
    onError: (err) => {
      if (!isModelNotPriced(err)) captureException(err, { scope: 'assistant.setModel' });
      toast(
        isModelNotPriced(err)
          ? t('staff.assistant.errors.ASSISTANT_MODEL_NOT_PRICED')
          : t('errors.generic'),
        'error',
      );
    },
  });

  const chat = useAssistantChat({
    conversationId,
    onConversation: setConversationId,
    scopes,
    model: chosenModel,
    venueId,
    lang: locale === 'ar' ? 'ar' : 'en',
  });

  const changeScopes = useMutation({
    mutationFn: async (next: AssistantScope[]) => {
      if (conversationId) await setScopes(conversationId, next);
      else setNewScopes(next);
      return next;
    },
    onSuccess: () => {
      if (conversationId) {
        void qc.invalidateQueries({ queryKey: assistantKeys.conversation(conversationId) });
        void qc.invalidateQueries({ queryKey: assistantKeys.conversations });
      }
    },
    onError: (err) => {
      captureException(err, { scope: 'assistant.setScopes' });
      toast(t('errors.generic'), 'error');
    },
  });

  const rate = useRateMessage(conversationId, () => toast(t('staff.assistant.feedback.failed'), 'error'));

  const send = useCallback(
    (text: string, over?: readonly AssistantScope[]) => {
      setDraft('');
      void chat.ask(text, over);
    },
    [chat],
  );

  // A starter names the scopes it needs; asking it switches them on for the new
  // chat, so the chips above the composer say what the question will read.
  const ask = (text: string, needs: readonly AssistantScope[]) => {
    const next = normaliseScopes([...scopes, ...needs]);
    setNewScopes(next);
    send(text, next);
  };

  // "Cafe context is off for this chat" → Turn on Cafe → ask the same thing again.
  const [turningOn, setTurningOn] = useState(false);
  const turnOn = async (scope: AssistantScope) => {
    // Until the chat's own row is in, `scopes` is only the new-chat default, and
    // saving it would overwrite what the chat really reads.
    if (conversationId !== null && !conversation.data) {
      toast(t('errors.generic'), 'error');
      return;
    }
    setTurningOn(true);
    try {
      await changeScopes.mutateAsync(normaliseScopes([...scopes, scope]));
    } catch {
      // changeScopes.onError already told the owner (the screen's error note); do not re-ask.
      return;
    } finally {
      setTurningOn(false);
    }
    if (chat.lastQuestion) void chat.ask(chat.lastQuestion);
  };

  // The stored rows are the record; the live turn is only the part not stored yet
  // (thread.ts: it is retired as soon as its assistant row is in the list).
  const stored = useMemo<MessageRow[]>(() => messages.data ?? [], [messages.data]);
  const live = chat.live;
  const { rows, showLive } = useMemo(() => mergeThread(stored, live), [stored, live]);
  const ending = useMemo(() => (live ? liveEnding(live, chat.end) : null), [live, chat.end]);
  const { ask: askQuestion, streaming } = chat;
  const onAsk = useCallback((text: string) => void askQuestion(text), [askQuestion]);

  // Follow the newest thing only while the owner is at the bottom.
  const { ref: scrollRef, onScroll, onContentSizeChange, onLayout, follow } = useStickToBottom();
  useEffect(() => {
    if (streaming) follow();
  }, [streaming, follow]);

  const empty = conversationId === null && !live;
  const missing = conversationId !== null && conversation.isSuccess && conversation.data === null;

  return (
    // The composer's bottom padding (space.s + home indicator) tucks under the keys.
    <KeyboardAvoid footerPad={space.s + insets.bottom}>
      <ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        onContentSizeChange={onContentSizeChange}
        onLayout={onLayout}
        scrollEventThrottle={16}
        testID={`${T}.thread`}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: space.l,
          paddingTop: space.m,
          paddingBottom: space.l,
          gap: space.l,
        }}
      >
        {empty ? (
          <View style={{ gap: space.l, paddingTop: space.s }}>
            <View style={{ gap: space.s }}>
              <View
                style={{
                  width: 46,
                  height: 46,
                  borderRadius: 14,
                  backgroundColor: colors.tint,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <SparkIcon size={23} color={colors.blue} />
              </View>
              <Text
                style={{ fontFamily: fonts.display800, fontSize: 24, lineHeight: 30, color: colors.ink }}
              >
                {t('staff.assistant.empty.title')}
              </Text>
              <Text
                style={{ fontFamily: fonts.body400, fontSize: 16, lineHeight: 23, color: colors.mut }}
              >
                {t('staff.assistant.empty.body')}
              </Text>
            </View>
            <View style={{ gap: space.xs }}>
              <MicroLabel style={{ paddingStart: 4 }}>{t('staff.assistant.empty.try')}</MicroLabel>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.line,
                  borderRadius: radius.card,
                  overflow: 'hidden',
                }}
              >
                {SUGGESTIONS.map((s, i) => (
                  <Pressable
                    key={s.id}
                    testID={`${T}.suggestion.${s.id}`}
                    accessibilityRole="button"
                    disabled={chat.streaming}
                    onPress={() => ask(t(`staff.assistant.suggestions.${s.id}`), s.scopes)}
                    style={({ pressed }) => ({
                      paddingVertical: 16,
                      paddingHorizontal: space.l,
                      borderBottomWidth: i === SUGGESTIONS.length - 1 ? 0 : 1,
                      borderBottomColor: colors.sub,
                      backgroundColor: pressed ? colors.sub : 'transparent',
                    })}
                  >
                    <Text style={{ fontFamily: fonts.body600, fontSize: 16, lineHeight: 22, color: colors.ink }}>
                      {t(`staff.assistant.suggestions.${s.id}`)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
            <Hint>{t('staff.assistant.composer.billed')}</Hint>
          </View>
        ) : null}

        {conversationId !== null && messages.isPending && !live ? (
          <SkeletonList rows={3} height={72} />
        ) : null}
        {conversationId !== null && (messages.isError || conversation.isError) ? (
          <ErrorState
            testID={`${T}.error`}
            title={t('errors.loadFailedTitle')}
            message={t('staff.assistant.thread.loadFailed')}
            retryLabel={t('common.retry')}
            onRetry={() => {
              void messages.refetch();
              void conversation.refetch();
            }}
          />
        ) : null}
        {missing ? <Hint>{t('staff.assistant.thread.notFound')}</Hint> : null}

        {rows.map((m, i) => (
          <StoredTurn
            key={m.id}
            m={m}
            testID={`${T}.answer.${m.id}`}
            retryText={showLive || chat.streaming ? null : retryTextFor(rows, i)}
            onAsk={onAsk}
            onRate={rate}
          />
        ))}

        {showLive && live ? (
          <>
            <UserBubble text={live.userText} />
            <Answer
              testID={`${T}.live`}
              text={live.text}
              tools={live.tools}
              gate={live.gate}
              streaming={!live.done}
              ending={ending ?? undefined}
              turnOn={
                live.done
                  ? refusedScopes(
                      live.tools.map((tool) => tool.error),
                      scopes,
                    )
                  : []
              }
              onTurnOn={(s) => void turnOn(s)}
              turningOn={turningOn}
              onRetry={
                chat.lastQuestion && endingAllowsRetry(ending)
                  ? () => void chat.ask(chat.lastQuestion!)
                  : undefined
              }
            />
          </>
        ) : null}
      </ScrollView>

      <View style={{ gap: space.s, paddingTop: space.s, paddingBottom: space.s + insets.bottom }}>
        <ScopeChips
          testID={`${T}.scope`}
          scopes={scopes}
          // Not before the chat's own row has loaded: `scopes` is then only the new-chat default,
          // and a tap would overwrite the stored chat's scopes with it.
          disabled={
            chat.streaming ||
            changeScopes.isPending ||
            missing ||
            (conversationId !== null && !conversation.isSuccess)
          }
          onToggle={(scope) =>
            changeScopes.mutate(toggleScope(scopes, scope, conversationId === null))
          }
        />
        <Composer
          testID={`${T}.composer`}
          value={draft}
          onChange={setDraft}
          onSend={() => send(draft)}
          onStop={chat.stop}
          streaming={chat.streaming}
          locked={conversationId === null && scopes.length === 0}
        />
      </View>

      <SettingsSheet
        testID={`${T}.settings`}
        visible={settingsOpen}
        onClose={onCloseSettings}
        chatMicros={chatCostMicros(conversation.data)}
        models={models}
        defaultModel={modelsQ.data?.default_model ?? null}
        value={chosenModel}
        disabled={chat.streaming || changeModel.isPending || missing}
        onChange={(next) => {
          if (next !== chosenModel) changeModel.mutate(next);
        }}
        onChooseFree={onChooseFree}
      />
    </KeyboardAvoid>
  );
}

function AssistantScreen() {
  const { t } = useLocale();
  const { colors } = useTheme();
  const router = useRouter();
  const { status } = useStaffStatus();
  const paid = status.kind === 'staff' && hasPaidAssistant(status.staff);
  const choseFree = useFreeMode() === true;
  // Everyone but the owner and a manager has the free assistant and only that one.
  const free = !paid || choseFree;
  const params = useLocalSearchParams<{ id?: string; from?: string; n?: string }>();
  const fromParam = params.id && params.id !== '' ? params.id : null;
  const askedFrom = freeFrom(params.from);

  // The thread owns its conversation id (a first question makes the row); the
  // screen only decides when to start over: a chat picked from the list, or
  // "New chat". Bumping `epoch` remounts the thread.
  const [session, setSession] = useState({ epoch: 0, id: fromParam });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const seen = useRef(fromParam);
  // "New chat" on the chats list sends a fresh `n`: the chat on screen may already be a
  // fresh one (id '' both before and after), which the id alone would not tell apart.
  const nonce = typeof params.n === 'string' && params.n !== '' ? params.n : null;
  const seenNonce = useRef(nonce);
  useEffect(() => {
    if (fromParam !== seen.current || nonce !== seenNonce.current) {
      seen.current = fromParam;
      seenNonce.current = nonce;
      setSession((s) => ({ epoch: s.epoch + 1, id: fromParam }));
      // A stored chat is the paid assistant's: opening one leaves the free mode.
      if (fromParam && paid) setFreeMode(false);
    }
  }, [fromParam, nonce, paid]);

  const newChat = () => {
    seen.current = null;
    setSession((s) => ({ epoch: s.epoch + 1, id: null }));
    router.setParams({ id: '' });
  };

  const newChatButton = (
    <Pressable
      testID={`${T}.new-chat`}
      accessibilityRole="button"
      accessibilityLabel={t('staff.assistant.chats.new')}
      hitSlop={10}
      onPress={newChat}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <PlusIcon size={24} color={colors.blue} />
    </Pressable>
  );

  if (free) {
    return (
      <Screen pattern="blur" clearBar edges={[]} padded={false}>
        <Stack.Screen
          options={{
            title: paid ? t('staff.assistant.free.title') : t('staff.assistant.touch.title'),
            headerRight: () => (
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.m }}>
                {newChatButton}
              </View>
            ),
          }}
        />
        <FreeThread
          key={session.epoch}
          testID={T}
          from={askedFrom}
          onUsePaid={paid ? () => setFreeMode(false) : undefined}
        />
      </Screen>
    );
  }

  return (
    <Screen pattern="blur" clearBar edges={[]} padded={false}>
      <Stack.Screen
        options={{
          title: t('staff.assistant.title'),
          headerRight: () => (
            // Room at both ends: the native bar seats its right item hard against the
            // screen edge and the first icon against the title.
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: space.l,
                paddingHorizontal: space.m,
              }}
            >
              <Pressable
                testID={`${T}.settings-open`}
                accessibilityRole="button"
                accessibilityLabel={t('staff.assistant.settings.open')}
                hitSlop={10}
                onPress={() => setSettingsOpen(true)}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <SlidersIcon size={24} color={colors.blue} />
              </Pressable>
              <Pressable
                testID={`${T}.chats`}
                accessibilityRole="button"
                accessibilityLabel={t('staff.assistant.chats.open')}
                hitSlop={10}
                onPress={() => router.push('/staff-assistant-chats')}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <ClockIcon size={24} color={colors.blue} />
              </Pressable>
              {newChatButton}
            </View>
          ),
        }}
      />
      <AssistantThread
        key={session.epoch}
        initialId={session.id}
        settingsOpen={settingsOpen}
        onCloseSettings={() => setSettingsOpen(false)}
        onChooseFree={() => {
          setSettingsOpen(false);
          setFreeMode(true);
        }}
      />
    </Screen>
  );
}

/**
 * The AI notice (App Review 5.1.2(i)): until it is accepted on this phone, the page says the
 * answers are AI-written and that questions go to an outside provider, and nothing can be sent.
 * While the flag is read the page stays empty (a moment, once per launch).
 */
function AiNoticeGate({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const { colors, fonts } = useTheme();
  // Staff never reach the guest tabs: without a page behind, back is Today.
  const back = useBack('/staff');
  const consent = useAiConsent();
  if (consent === true) return <>{children}</>;
  return (
    <Screen edges={[]}>
      <Stack.Screen options={{ title: t('staff.assistant.title') }} />
      {consent === false ? (
        <ScrollView contentContainerStyle={{ padding: space.l, gap: space.m }}>
          <SparkIcon size={28} color={colors.blue} />
          <Text style={{ fontFamily: fonts.display800, fontSize: 22, color: colors.ink }}>
            {t('staff.assistant.aiNotice.title')}
          </Text>
          <Text style={{ fontFamily: fonts.body600, fontSize: 15, lineHeight: 22, color: colors.ink }}>
            {t('staff.assistant.aiNotice.body')}
          </Text>
          <Text style={{ fontFamily: fonts.body400, fontSize: 14, lineHeight: 21, color: colors.mut }}>
            {t('staff.assistant.aiNotice.data')}
          </Text>
          <Button
            testID={`${T}.ai-notice.accept`}
            label={t('staff.assistant.aiNotice.accept')}
            variant="cta"
            onPress={acceptAiConsent}
            style={{ marginTop: space.s }}
          />
          <Button
            testID={`${T}.ai-notice.later`}
            label={t('staff.assistant.aiNotice.later')}
            variant="ghost"
            onPress={back}
          />
        </ScrollView>
      ) : null}
    </Screen>
  );
}

export default function StaffAssistantRoute() {
  return (
    // Every staff role: the owner's paid assistant or anyone's free one (AssistantScreen decides).
    <RequireStaff page="staff-assistant">
      <AiNoticeGate>
        <AssistantScreen />
      </AiNoticeGate>
    </RequireStaff>
  );
}
