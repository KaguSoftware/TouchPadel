/**
 * One conversation, end to end (plan §5.2): the stored turns, the live turn
 * streaming in, any job estimate or running job, the scope strip above the
 * composer, and the composer. The drawer and the full page both render this;
 * `compact` is the only thing that changes between them.
 *
 * The record is the database. The live turn is shown until it has ended and
 * the messages query carries its stored answer, whatever the outcome
 * (threadLogic.reconcileLive); a turn the server never stored (a refusal
 * before the stream) stays with its error sentence until the next question.
 * Each answer says how it ended (stopped, cut short, declined, failed) the
 * same way live and stored. A job estimate is rebuilt from its stored row
 * while the job waits for a press, so the owner never pays for it twice; a job
 * that ended is rebuilt from its row too (threadLogic.jobCards, 2026-11-12):
 * once when it ended while the owner was away, and for as long as a failure
 * has no stored message of its own.
 *
 * Layout since 2026-10-20 (owner picked C for a new chat, D for the rest):
 * an open chat has one toolbar on top (the caller's controls and the cost),
 * the Reads and Model buttons sit in a row under the composer in both, a new chat opens on the ready questions
 * (StartScreen), and the newest answer ends with "Ask next" buttons. A new
 * chat reads nothing until the owner picks, so its composer stays locked.
 */
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ASSISTANT_SCOPES, type AssistantScope } from '@touch/core/assistant/tools';
import { VENUE_TZ } from '@touch/i18n';
import { QK as SHARED_QK, fetchVenueSettings } from '../../lib/queries';
import { useLocale } from '../../lib/i18n';
import { canAccess, useAuth } from '../../lib/auth';
import { useToast } from '../../components/toast';
import { ErrorText, Spinner } from '../../components/ui';
import { Icon } from '../../components/icons';
import type { PricingMap } from '../../lib/assistantPricing';
import { formatTokens, formatUsd, priceFor, totalTokens } from '../../lib/assistantPricing';
import { QK, TERMINAL_JOB_STATUSES, acceptJob, fetchConversation, fetchConversationJobs, fetchMessages, fetchModels, fetchUsage, setScopes, sourcesOf, startSize, textOfContent, type JobEstimate, type JobMode, type MessageRow } from './api';
import { Composer } from './Composer';
import { JobEstimateCard } from './JobEstimateCard';
import { ActionCard } from './ActionCard';
import { JobProgress } from './JobProgress';
import { Message } from './Message';
import { feedbackView, useRateMessage, type RateOutcome } from './feedbackLogic';
import type { Rating } from '@touch/core/assistant/feedback';
import { useStickToBottom } from './stickToBottom';
import { MODEL_TRIGGER_STYLE, ModelSwitch, modelName, takePendingNewChatModel, takePendingQuestion } from './ModelSwitch';
import { scopeLabel } from './Sources';
import { ScopeStrip } from './ScopeStrip';
import { slotHasUsage, type MeterSlot } from './UsageMeter';
import { normaliseScopes, refusedScopes } from './scopes';
import { StartScreen } from './StartScreen';
import { OpensPageContext } from './opensPage';
import { ToolbarPopover } from './ToolbarPopover';
import { followUpsFor } from './starters';
import { errorCodeOf, useAssistantChat } from './useAssistantChat';
import { acceptMayHaveStarted, askedByAnswer, errorSentenceKey, estimateOf, jobCards, liveOutcome, loadDismissedJobs, loadSeenJobs, placeEstimates, reconcileLive, saveDismissedJobs, saveSeenJobs, scopesToRestore, storedOutcome, storedText } from './threadLogic';
import { useAssistantMode } from './useAssistantMode';
import { monthSoFar } from './usageDates';

/**
 * After a press on an estimate, the job row is read every 2 s for this long,
 * so a live job that starts inside the accept request (up to 50 s) shows its
 * progress, and an accept that timed out still finds the job it started.
 */
const ACCEPT_WATCH_MS = 70_000;
const ACCEPT_POLL_MS = 2_000;

export interface ThreadProps {
  conversationId: string | null;
  onConversation: (id: string) => void;
  /** The checked set for a chat that does not exist yet. */
  newScopes: readonly AssistantScope[];
  onNewScopesChange: (next: AssistantScope[]) => void;
  compact?: boolean;
  autoFocus?: boolean;
  /** A source link was followed (the drawer closes itself). */
  onNavigate?: () => void;
  /** The caller's controls at the toolbar's start (the page's Chats button and title). */
  toolbarStart?: ReactNode;
  /** The caller's controls at the toolbar's end (New chat). */
  toolbarEnd?: ReactNode;
}

/**
 * The thread with the reader's own page check around it (opensPage.ts): links
 * and pins are drawn only for pages this person may open.
 */
export function Thread(props: ThreadProps) {
  const { staff } = useAuth();
  const opens = useCallback((path: string) => canAccess(staff, path), [staff]);
  return (
    <OpensPageContext.Provider value={opens}>
      <ThreadBody {...props} />
    </OpensPageContext.Provider>
  );
}

function ThreadBody({
  conversationId,
  onConversation,
  newScopes,
  onNewScopesChange,
  compact,
  autoFocus,
  onNavigate,
  toolbarStart,
  toolbarEnd,
}: ThreadProps) {
  const { tr, locale } = useLocale();
  const assistantMode = useAssistantMode();
  const toast = useToast();
  const qc = useQueryClient();

  const conversation = useQuery({
    queryKey: QK.conversation(conversationId ?? ''),
    queryFn: () => fetchConversation(conversationId!),
    enabled: conversationId !== null,
  });
  const messages = useQuery({
    queryKey: QK.messages(conversationId ?? ''),
    queryFn: () => fetchMessages(conversationId!),
    enabled: conversationId !== null,
  });
  // The owner's thumbs (0422): optimistic on the messages query above.
  const rate = useRateMessage(conversationId);
  const acceptWatchUntil = useRef(0);
  const jobs = useQuery({
    queryKey: QK.jobs(conversationId ?? ''),
    queryFn: () => fetchConversationJobs(conversationId!),
    enabled: conversationId !== null,
    refetchInterval: (q) =>
      Date.now() < acceptWatchUntil.current ? ACCEPT_POLL_MS : q.state.data?.some((j) => !TERMINAL_JOB_STATUSES.includes(j.status) && j.status !== 'estimated') ? 5_000 : false,
  });
  // A job that finished since the last read wrote its answer as a message: read the chat again.
  const jobStatuses = useRef(new Map<string, string>());
  useEffect(() => {
    const seen = jobStatuses.current;
    let finished = false;
    for (const j of jobs.data ?? []) {
      const before = seen.get(j.id);
      if (before !== undefined && !TERMINAL_JOB_STATUSES.includes(before as never) && TERMINAL_JOB_STATUSES.includes(j.status)) finished = true;
      seen.set(j.id, j.status);
    }
    if (finished && conversationId) void qc.invalidateQueries({ queryKey: QK.messages(conversationId) });
  }, [jobs.data, conversationId, qc]);
  const settings = useQuery({ queryKey: SHARED_QK.venueSettings, queryFn: fetchVenueSettings });
  const tz = settings.data?.timezone ?? VENUE_TZ;
  // Not memoised: re-read on every render so an open thread rolls into the
  // new venue day (and month) instead of keeping the day it was opened on.
  const month = monthSoFar(tz);
  const usage = useQuery({
    queryKey: QK.usage(month.from, month.to),
    queryFn: () => fetchUsage(month.from, month.to),
    staleTime: 60_000,
  });
  const pricing: PricingMap | null = usage.data?.pricing ?? null;
  const fallback = usage.data?.fallback_micros_per_mtok ?? 0;

  const scopes = useMemo<AssistantScope[]>(() => (conversation.data ? normaliseScopes(conversation.data.scopes) : normaliseScopes(newScopes)), [conversation.data, newScopes]);

  // 0114: the model. An existing chat carries its own (null = venue default);
  // a chat with no row yet holds the choice here and the first question
  // carries it. Switching chats drops the held choice.
  // A model pressed in the free AI's row arrives here once (takePendingNewChatModel).
  const [newModel, setNewModel] = useState<string | null>(() => takePendingNewChatModel());
  const shownChat = useRef(conversationId);
  useEffect(() => {
    if (shownChat.current === conversationId) return;
    shownChat.current = conversationId;
    setNewModel(null);
  }, [conversationId]);
  const modelsQ = useQuery({ queryKey: QK.models, queryFn: fetchModels, staleTime: 5 * 60_000 });
  const chosenModel: string | null = conversationId ? (conversation.data?.model ?? null) : newModel;

  // What a question starts at with the checked boxes and this chat's model, in
  // one dry-run call (no model call, nothing billed). Re-measured when a box or
  // the model changes; the edge caches 30 s too.
  const startQ = useQuery({
    queryKey: QK.start(scopes.join(','), chosenModel ?? ''),
    queryFn: ({ signal }) => startSize(scopes, chosenModel, undefined, signal),
    staleTime: 5 * 60_000,
    // Nothing picked: there is nothing to measure (the server would size its fallback).
    enabled: scopes.length > 0,
    // A size estimate, nothing more: callEdge retries a 5xx once itself, and the
    // box simply shows no estimate when it fails.
    retry: false,
  });
  const start = startQ.isError ? null : startQ.data?.start;

  const chat = useAssistantChat({
    conversationId,
    onConversation,
    scopes,
    model: chosenModel,
    lang: locale,
  });

  // A new chat whose first question failed while the drawer was closed: the
  // reopened drawer forgot its checked set, which locked the composer under the
  // failed turn. Its question's own scopes come back, so the owner can go on.
  const restoreScopes = scopesToRestore(conversationId, newScopes, chat.lastScopes);
  useEffect(() => {
    if (restoreScopes) onNewScopesChange(normaliseScopes(restoreScopes));
  }, [restoreScopes, onNewScopesChange]);

  // Follow the foot only while the owner is there (stickToBottom.ts); a press that asks follows again.
  const stuck = useStickToBottom<HTMLDivElement>();
  const { follow } = stuck;
  const chatAsk = chat.ask;
  const askNow = useCallback(
    (text: string, opts?: { scopes?: readonly AssistantScope[] }) => {
      follow();
      return chatAsk(text, opts);
    },
    [follow, chatAsk],
  );

  const changeScopes = useMutation({
    mutationFn: async (next: AssistantScope[]) => {
      if (conversationId) await setScopes(conversationId, next, conversation.data?.range ?? null);
      else onNewScopesChange(next);
      return next;
    },
    onSuccess: () => {
      if (conversationId) {
        toast.ok(tr('ws.owner.assistant.scopes.saved'));
        void qc.invalidateQueries({ queryKey: QK.conversation(conversationId) });
        void qc.invalidateQueries({ queryKey: QK.conversations });
      }
    },
  });

  // "Cafe context is off for this chat" → Turn on Cafe → re-ask.
  const [turningOn, setTurningOn] = useState(false);
  const turnOn = async (scope: AssistantScope) => {
    setTurningOn(true);
    try {
      await changeScopes.mutateAsync(normaliseScopes([...scopes, scope]));
      if (chat.lastQuestion) void askNow(chat.lastQuestion);
    } finally {
      setTurningOn(false);
    }
  };
  // Stable for the memoised stored rows: the latest turnOn, read through a ref.
  const turnOnRef = useRef(turnOn);
  turnOnRef.current = turnOn;
  const onTurnOn = useCallback((s: AssistantScope) => void turnOnRef.current(s), []);
  const scopeLabels = useMemo(() => {
    const out = {} as Record<AssistantScope, string[]>;
    for (const s of ASSISTANT_SCOPES) out[s] = [s, tr(`ws.owner.assistant.scopes.${s}`)];
    return out;
  }, [tr]);

  // Jobs: accept from the estimate card, then watch the row. "Not now" is
  // remembered on this computer, so a put-aside estimate stays put aside.
  const [dismissedJobs, setDismissedJobs] = useState<Set<string>>(() => loadDismissedJobs());
  const dismissJob = (jobId: string) =>
    setDismissedJobs((d) => {
      const next = new Set(d).add(jobId);
      saveDismissedJobs(next);
      return next;
    });
  const [watchedJobs, setWatchedJobs] = useState<string[]>([]);
  const [acceptBusy, setAcceptBusy] = useState<JobMode | 'aggregate' | null>(null);
  const accept = async (jobId: string, mode: JobMode) => {
    const jobConversation = conversationId;
    setAcceptBusy(mode);
    // Watch from the press: a live job runs inside the accept request, and its
    // progress shows as soon as the row leaves 'estimated'.
    acceptWatchUntil.current = Date.now() + ACCEPT_WATCH_MS;
    setWatchedJobs((w) => (w.includes(jobId) ? w : [...w, jobId]));
    if (jobConversation) void qc.invalidateQueries({ queryKey: QK.jobs(jobConversation) });
    try {
      await acceptJob(jobId, mode);
      toast.ok(tr('ws.owner.assistant.job.accepted'));
      dismissJob(jobId);
    } catch (err) {
      // A timeout, a broken connection or "job is running" (409) may mean it
      // started: keep watching the row instead of calling it a failure. The
      // card stays until the row leaves 'estimated', so a press that never
      // reached the server can be made again.
      if (!acceptMayHaveStarted(err)) {
        setWatchedJobs((w) => w.filter((id) => id !== jobId));
        toast.err(tr(`ws.owner.assistant.message.errors.${errorSentenceKey(errorCodeOf(err))}`));
      }
    } finally {
      setAcceptBusy(null);
      if (jobConversation) void qc.invalidateQueries({ queryKey: QK.jobs(jobConversation) });
    }
  };
  const aggregate = (jobId: string, tools: string[]) => {
    dismissJob(jobId);
    void askNow(tr('ws.owner.assistant.job.aggregateAsk', { tools: tools.join(', ') }));
  };

  // The live turn gives way once it ended and its stored answer is in the
  // list, whatever the outcome; until then its stored copies are hidden.
  const allRows: MessageRow[] = useMemo(() => messages.data ?? [], [messages.data]);
  const live = chat.live;
  const recon = reconcileLive(live, allRows);
  const showLive = recon.showLive;
  // Memoised on the hidden ids, so a token does not hand every stored row a new list.
  const hiddenKey = [...recon.hiddenRowIds].join(',');
  const rows = useMemo(() => {
    const hidden = new Set(hiddenKey === '' ? [] : hiddenKey.split(','));
    return hidden.size > 0 ? allRows.filter((m) => !hidden.has(m.id)) : allRows;
  }, [allRows, hiddenKey]);
  // The question each stored answer replies to, in one pass (was a reverse search per row, per render).
  const askedFor = useMemo(() => askedByAnswer(allRows), [allRows]);
  const liveView = live ? liveOutcome(live) : null;

  // Keep the newest thing in view as it arrives, while the owner is at the foot.
  const { stick } = stuck;
  useEffect(() => {
    stick();
  }, [stick, rows.length, live?.text, live?.tools.length, live?.jobEstimate]);

  // The model that priced the live answer beats the one the next answer will
  // use, which beats what the chat last paid, which beats any priced model.
  const model = live?.model ?? live?.usage?.model ?? chosenModel ?? modelsQ.data?.default_model ?? conversation.data?.tokens.model ?? Object.keys(pricing ?? {})[0] ?? '';
  // Job cards (threadLogic.jobCards): running ones, ones watched here, a failure no
  // stored message explains, and, once, one that ended while the owner was away.
  const [seenJobs] = useState<ReadonlySet<string>>(() => loadSeenJobs());
  const jobIdsInMessages = useMemo(() => new Set(allRows.flatMap((m) => (m.role === 'assistant' ? sourcesOf(m).jobIds : []))), [allRows]);
  const cards = jobCards(jobs.data ?? [], { watched: watchedJobs, seen: seenJobs, jobIdsInMessages, now: Date.now() });
  // Shown once: remembered on this computer, but kept on screen for as long as this view is open.
  const endedIds = cards.filter((c) => TERMINAL_JOB_STATUSES.includes(c.job.status)).map((c) => c.job.id).join(',');
  useEffect(() => {
    if (endedIds === '') return;
    const next = loadSeenJobs();
    const before = next.size;
    for (const id of endedIds.split(',')) next.add(id);
    if (next.size !== before) saveSeenJobs(next);
  }, [endedIds]);
  // The live turn's estimate while it is on screen, then the stored row's: an
  // estimate stays pressable after a reload, a chat switch or the next question.
  const liveJobStatus = live?.jobEstimate ? jobs.data?.find((j) => j.id === live.jobEstimate!.job_id)?.status : undefined;
  // (Kept past the live turn until the jobs read has the row, so the card does not blink.)
  const liveEstimate =
    live?.jobEstimate && !dismissedJobs.has(live.jobEstimate.job_id) && (showLive ? liveJobStatus === undefined || liveJobStatus === 'estimated' : liveJobStatus === undefined) ? live.jobEstimate : null;
  const estimates = placeEstimates(jobs.data ?? [], new Set(rows.map((r) => r.id)), dismissedJobs, liveEstimate?.job_id ?? null);
  const estimateCard = (estimate: JobEstimate) => (
    <JobEstimateCard
      key={`estimate-${estimate.job_id}`}
      estimate={estimate}
      model={model}
      pricing={pricing}
      fallbackMicrosPerMtok={fallback}
      busy={acceptBusy}
      onAccept={(mode) => void accept(estimate.job_id, mode)}
      onAggregate={(tools) => aggregate(estimate.job_id, tools)}
      onDismiss={() => dismissJob(estimate.job_id)}
    />
  );

  const todayRow = usage.data?.days.find((d) => d.usage_date === month.to);
  const chatSlot: MeterSlot | null = conversation.data
    ? {
        label: 'thisChat',
        tokens: conversation.data.tokens,
        costMicros: conversation.data.tokens.cost_micros ?? null,
        model: conversation.data.tokens.model ?? null,
      }
    : null;
  const monthSlot: MeterSlot | null = usage.data
    ? {
        label: 'month',
        tokens: {
          input: usage.data.month.input_tokens,
          cache_write: usage.data.month.cache_write_tokens,
          cache_read: usage.data.month.cache_read_tokens,
          output: usage.data.month.output_tokens,
        },
        costMicros: usage.data.month.cost_micros,
      }
    : null;
  const meterSlots: MeterSlot[] = [
    ...(chatSlot ? [chatSlot] : []),
    ...(todayRow
      ? [
          {
            label: 'today' as const,
            tokens: {
              input: todayRow.input_tokens,
              cache_write: todayRow.cache_write_tokens,
              cache_read: todayRow.cache_read_tokens,
              output: todayRow.output_tokens,
            },
            costMicros: todayRow.cost_micros,
          },
        ]
      : []),
    ...(monthSlot ? [monthSlot] : []),
  ];
  // The cost panel's tiles (design P1), in Sait's order: today, the month
  // (stressed), this chat.
  const todaySlot = meterSlots.find((m) => m.label === 'today') ?? null;
  const costTiles = [
    ...(todaySlot ? [{ slot: todaySlot, strong: false }] : []),
    ...(monthSlot ? [{ slot: monthSlot, strong: true }] : []),
    ...(chatSlot ? [{ slot: chatSlot, strong: false }] : []),
  ];
  const capMicros = usage.data?.cap.monthly_cap_micros ?? null;
  const capSpent = usage.data?.cap.month_cost_micros ?? 0;
  const capPct = capMicros ? Math.min(100, Math.round((capSpent / capMicros) * 100)) : 0;
  const usd = (slot: MeterSlot) => `⁨${formatUsd(slot.costMicros ?? priceFor({ model: slot.model ?? '', ...slot.tokens }, pricing, fallback))}⁩`;

  // C for a new chat, D for the rest; a new chat reads nothing until the owner picks.
  const isNew = conversationId === null && live === null;
  const locked = conversationId === null && scopes.length === 0;
  const [readsOpen, setReadsOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  // A question handed over from the free AI, typed into the box once.
  const [handedOver] = useState(() => takePendingQuestion() ?? undefined);
  const askStarter = (picked: readonly AssistantScope[], question: string) => {
    const next = normaliseScopes(picked);
    onNewScopesChange(next);
    void askNow(question, { scopes: next });
  };

  // "Ask next" under the newest answer that finished cleanly.
  const lastRow = rows[rows.length - 1];
  const lastAnswerTools: string[] | null = showLive
    ? live && live.done && liveView?.kind === 'ok' && live.text !== ''
      ? live.tools.map((t) => t.name)
      : null
    : lastRow && lastRow.role === 'assistant' && storedOutcome(lastRow).kind === 'ok' && storedText(lastRow) !== ''
      ? sourcesOf(lastRow).items.map((t) => t.name)
      : null;
  const followUps = !chat.streaming && lastAnswerTools ? followUpsFor(lastAnswerTools, scopes) : [];

  const scopeStrip = (
    <>
      <ScopeStrip
        scopes={scopes}
        onChange={(next) => changeScopes.mutate(next)}
        start={start}
        measuring={startQ.isFetching}
        pricing={pricing}
        fallbackMicrosPerMtok={fallback}
        disabled={changeScopes.isPending || chat.streaming}
        titleHidden
        keepOne={conversationId !== null}
      />
      {changeScopes.isError && <ErrorText error={changeScopes.error} />}
    </>
  );
  const modelSwitch = (
    <ModelSwitch
      compact
      conversationId={conversationId}
      value={chosenModel}
      onChange={(next) => {
        if (!conversationId) setNewModel(next);
      }}
      disabled={chat.streaming || (conversationId !== null && !conversation.data)}
      onChooseFree={assistantMode.canUsePaid ? () => assistantMode.setMode('free') : undefined}
    />
  );
  const readsLabel =
    scopes.length === 0 ? (
      tr('ws.owner.assistant.toolbar.readsNone')
    ) : (
      <>
        {tr('ws.owner.assistant.toolbar.reads')}
        {/* A true circle with the figure dead centre (Sait, 2026-10-20). */}
        <span
          style={{
            inlineSize: '1.375rem',
            blockSize: '1.375rem',
            flexShrink: 0,
            borderRadius: '50%',
            background: 'var(--tp-accent)',
            color: 'var(--tp-accent-contrast)',
            fontSize: 'var(--tp-fs-xs)',
            fontWeight: 700,
            lineHeight: 1,
            fontVariantNumeric: 'tabular-nums',
            display: 'inline-grid',
            placeItems: 'center',
          }}
        >
          {scopes.length}
        </span>
      </>
    );
  // The outlined accent button: "Pick what it reads", then "Reads n".
  const readsTrigger = {
    minBlockSize: '2.5rem',
    paddingInline: 'var(--tp-sp-3)',
    borderRadius: 'var(--tp-radius-panel)',
    border: '1.5px solid var(--tp-accent)',
    background: 'var(--tp-accent-soft)',
    color: 'var(--tp-accent-active)',
    fontWeight: 600,
    fontSize: 'var(--tp-fs-sm)',
  } as const;
  // Under the composer, which is always at the foot: the panels open upward.
  const side = 'above';
  const reads = (
    <ToolbarPopover
      open={readsOpen}
      onOpenChange={setReadsOpen}
      side={side}
      align="start"
      panelLabel={tr('ws.owner.assistant.scopes.title')}
      title={tr('ws.owner.assistant.scopes.title')}
      testId="assistant-reads"
      label={readsLabel}
      triggerStyle={readsTrigger}
      panelStyle={{ padding: 0, inlineSize: 'min(27.5rem, calc(100vw - 2 * var(--tp-sp-4)))', borderRadius: 'calc(var(--tp-radius-panel) + 4px)' }}
    >
      {scopeStrip}
    </ToolbarPopover>
  );

  const composer = (
    <Composer
      onAsk={(q) => void askNow(q)}
      onStop={chat.stop}
      streaming={chat.streaming}
      autoFocus={autoFocus && !locked}
      locked={locked}
      initialText={handedOver}
      hideHint
      placeholder={isNew ? undefined : tr('ws.owner.assistant.composer.followUp')}
      below={
        // Model first, then what it reads (Sait, 2026-10-20).
        <>
          <ToolbarPopover
            open={modelOpen}
            onOpenChange={setModelOpen}
            side={side}
            align="start"
            panelLabel={tr('ws.owner.assistant.model.title')}
            title={tr('ws.owner.assistant.model.title')}
            testId="assistant-model"
            // As wide as the model row, so Free AI never wraps under the Claude pair (Arabic is longer).
            panelStyle={{ inlineSize: 'max-content', maxInlineSize: 'calc(100vw - 2 * var(--tp-sp-4))' }}
            label={
              <>
                <Icon name="spark" size={14} />
                <span dir="auto">{assistantMode.mode === 'free' ? tr('ws.owner.assistant.model.free') : modelName(tr, chosenModel ?? modelsQ.data?.default_model ?? '')}</span>
              </>
            }
            triggerStyle={MODEL_TRIGGER_STYLE}
          >
            {modelSwitch}
          </ToolbarPopover>
          {reads}
        </>
      }
      disabled={conversationId !== null && conversation.isSuccess && conversation.data === null}
    />
  );

  const monthUsd = monthSlot && slotHasUsage(monthSlot) ? usd(monthSlot) : null;
  const startFooter = (
    <p
      style={{
        margin: 0,
        fontSize: 'var(--tp-fs-xs)',
        color: 'var(--tp-muted-fg)',
        display: 'flex',
        gap: 'var(--tp-sp-1)',
        flexWrap: 'wrap',
        justifyContent: 'center',
        textAlign: 'center',
      }}
    >
      <span>
        {scopes.length === 0
          ? tr('ws.owner.assistant.start.readsNothing')
          : tr('ws.owner.assistant.start.readsList', {
              scopes: scopes.map((x) => scopeLabel(tr, x)).join(', '),
            })}
      </span>
      <span aria-hidden="true">·</span>
      <span>{tr('ws.owner.assistant.start.billed')}</span>
      {monthUsd && (
        <>
          <span aria-hidden="true">·</span>
          <Link to="/assistant/usage" className="tp-link" onClick={onNavigate}>
            {tr('ws.owner.assistant.start.month', { cost: monthUsd })}
          </Link>
        </>
      )}
    </p>
  );

  const column = { inlineSize: '100%', maxInlineSize: '51.25rem', marginInline: 'auto' } as const;

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        minBlockSize: 0,
        blockSize: '100%',
        gap: 'var(--tp-sp-3)',
      }}
    >
      {/* The start screen has no toolbar: the caller's end control sits in the corner, level with the chat strip's buttons
          (the strip reaches sp-4 above the page and pads its buttons sp-3 in). */}
      {isNew && toolbarEnd && <div style={{ position: 'absolute', insetBlockStart: 'calc(var(--tp-sp-3) - var(--tp-sp-4))', insetInlineEnd: 0, zIndex: 1 }}>{toolbarEnd}</div>}
      {!isNew && (
        <div
          role="toolbar"
          aria-label={tr('ws.owner.assistant.toolbar.label')}
          data-assistant-toolbar=""
          className="tp-assistant-toolbar"
          style={{
            // Start controls | the chat's subject, centred | the cost.
            display: 'grid',
            // The subject centres in the room between the two ends, so its gaps match (Sait, 2026-10-20).
            gridTemplateColumns: 'auto minmax(0, 1fr) auto',
            alignItems: 'center',
            gap: 'var(--tp-sp-2-5)',
            // Background, edge and ink: .tp-assistant-toolbar (rail blue in light mode).
            borderRadius: 'var(--tp-radius-panel)',
            paddingBlock: 'var(--tp-sp-2)',
            paddingInline: 'var(--tp-sp-3)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--tp-sp-2)',
              flexWrap: 'wrap',
              minInlineSize: 0,
            }}
          >
            {toolbarStart}
          </div>
          {conversation.data ? (
            <h1
              style={{
                margin: 0,
                fontSize: 'var(--tp-fs-xl)',
                fontWeight: 700,
                minInlineSize: 0,
                textAlign: 'center',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              <bdi>{conversation.data.title?.trim() || tr('ws.owner.assistant.conversations.untitled')}</bdi>
            </h1>
          ) : (
            <span />
          )}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 'var(--tp-sp-2)',
              flexWrap: 'wrap',
              minInlineSize: 0,
            }}
          >
            {meterSlots.some(slotHasUsage) && (
              <ToolbarPopover
                open={costOpen}
                onOpenChange={setCostOpen}
                panelLabel={tr('ws.owner.assistant.toolbar.costTitle')}
                title={tr('ws.owner.assistant.toolbar.costTitle')}
                testId="assistant-cost"
              panelStyle={{ padding: 'var(--tp-sp-4)', inlineSize: 'min(23.75rem, calc(100vw - 2 * var(--tp-sp-4)))', borderRadius: 'calc(var(--tp-radius-panel) + 4px)' }}
                triggerStyle={{
                  minBlockSize: '2.5rem',
                  paddingInline: 'var(--tp-sp-3)',
                  borderRadius: 'var(--tp-radius-pill)',
                  border: '1px solid var(--tp-border-strong)',
                  background: 'var(--tp-surface)',
                  color: 'var(--tp-fg)',
                  fontSize: 'var(--tp-fs-sm)',
                }}
                label={
                  <>
                    <span
                      aria-hidden="true"
                      style={{
                        inlineSize: '0.5rem',
                        blockSize: '0.5rem',
                        borderRadius: '50%',
                        background: 'var(--tp-brand-green)',
                      }}
                    />
                    {chatSlot && monthSlot
                      ? tr('ws.owner.assistant.toolbar.cost', {
                          chat: usd(chatSlot),
                          month: usd(monthSlot),
                        })
                      : monthSlot
                        ? tr('ws.owner.assistant.toolbar.costMonth', { month: usd(monthSlot) })
                        : usd(meterSlots.find(slotHasUsage)!)}
                  </>
                }
              >
                {/* Design P1 (Sait, 2026-10-20), as drawn: three tiles, the month's
                    highlighted, the monthly cap as a bar, the usage page under it. */}
                <div data-cost-panel="" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 700 }}>{tr('ws.owner.assistant.toolbar.costHeading')}</h2>
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${costTiles.length}, minmax(0, 1fr))`, gap: 'var(--tp-sp-2)' }}>
                    {costTiles.map((t) => (
                      <div
                        key={t.slot.label}
                        data-cost-tile={t.slot.label}
                        style={{
                          background: t.strong ? 'var(--tp-accent-soft)' : 'var(--tp-surface-2)',
                          border: `1px solid ${t.strong ? 'var(--tp-border-strong)' : 'var(--tp-accent-soft)'}`,
                          borderRadius: 'var(--tp-radius-panel)',
                          padding: '10px',
                          minInlineSize: 0,
                        }}
                      >
                        <div style={{ fontSize: 'var(--tp-fs-xs)', color: t.strong ? 'var(--tp-accent-active)' : 'var(--tp-muted-fg)' }}>{tr(`ws.owner.assistant.meter.${t.slot.label}`)}</div>
                        <div style={{ fontSize: '20px', fontWeight: 700, color: t.strong ? 'var(--tp-accent-2-contrast)' : 'var(--tp-fg)' }}>{usd(t.slot)}</div>
                        <div style={{ fontSize: '11px', color: t.strong ? 'var(--tp-accent-active)' : 'var(--tp-muted-fg)' }}>
                          {tr('ws.owner.assistant.meter.tokens', { tokens: `⁨${formatTokens(totalTokens(t.slot.tokens))}⁩` })}
                        </div>
                      </div>
                    ))}
                  </div>
                  {capMicros ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--tp-fs-xs)' }}>
                        <span style={{ fontWeight: 600 }}>{tr('ws.owner.assistant.toolbar.cap')}</span>
                        <span style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.toolbar.capOf', { spent: `⁨${formatUsd(capSpent)}⁩`, cap: `⁨${formatUsd(capMicros)}⁩` })}</span>
                      </div>
                      <div role="progressbar" aria-label={tr('ws.owner.assistant.toolbar.cap')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={capPct} style={{ blockSize: '8px', borderRadius: 'var(--tp-radius-pill)', background: 'var(--tp-accent-soft)', overflow: 'hidden' }}>
                        <div style={{ inlineSize: `${capPct}%`, blockSize: '100%', background: capPct >= 90 ? 'var(--tp-danger)' : 'var(--tp-brand-green)' }} />
                      </div>
                    </div>
                  ) : (
                    <p style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.toolbar.noCap')}</p>
                  )}
                  <Link
                    to="/assistant/usage"
                    onClick={onNavigate}
                    className="tp-cost-usage"
                    style={{ blockSize: '40px', borderRadius: 'var(--tp-radius-panel)', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}
                  >
                    {tr('ws.owner.assistant.toolbar.usageLink')}
                  </Link>
                </div>
              </ToolbarPopover>
            )}
            {toolbarEnd}
          </div>
        </div>
      )}

      {/* In the drawer the panel is itself --tp-surface, so the thread gets the
          page ground as a well; otherwise the answer bubbles would vanish into it. */}
      <div
        ref={stuck.ref}
        onScroll={stuck.onScroll}
        data-thread-scroll=""
        style={{
          flex: 1,
          minBlockSize: 0,
          overflowY: 'auto',
          // The start screen is a column whose footer sits at the foot.
          display: isNew ? 'flex' : 'grid',
          flexDirection: 'column',
          alignContent: 'start',
          ...(compact
            ? {
                background: 'var(--tp-bg)',
                borderRadius: 'var(--tp-radius-panel)',
                padding: 'var(--tp-sp-3)',
              }
            : { paddingInlineEnd: 'var(--tp-sp-1)' }),
        }}
      >
        {isNew ? (
          <StartScreen footer={startFooter} onAsk={askStarter} disabled={chat.streaming} compact={compact} />
        ) : (
          <div style={{ ...column, display: 'grid', gap: 'var(--tp-sp-4)', alignContent: 'start' }}>
            {conversationId && messages.isLoading && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'center',
                  paddingBlock: 'var(--tp-sp-4)',
                }}
              >
                <Spinner size="md" />
              </div>
            )}
            {messages.isError && <ErrorText error={messages.error} />}
            {conversationId && conversation.isSuccess && conversation.data === null && <p style={{ color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.notFound')}</p>}
            {/* Each stored row is memoised: a streaming answer re-renders itself, not the thread. */}
            {rows.map((m) => {
              if (m.role === 'user') return <UserRow key={m.id} text={textOfContent(m.content)} compact={compact} />;
              const below = estimates.byMessage.get(m.id);
              return (
                <Fragment key={m.id}>
                  <StoredAnswer
                    row={m}
                    asked={askedFor.get(m.id)}
                    onAsk={askNow}
                    busy={chat.streaming}
                    pricing={pricing}
                    fallback={fallback}
                    compact={compact}
                    onNavigate={onNavigate}
                    scopeLabels={scopeLabels}
                    scopes={scopes}
                    onTurnOn={onTurnOn}
                    turningOn={turningOn}
                    onRate={rate}
                  />
                  {below?.map((j) => estimateCard(estimateOf(j)))}
                  {sourcesOf(m).actions.map((a) => (
                    <ActionCard key={`action-${a.id}`} messageId={m.id} conversationId={conversationId} proposal={a} />
                  ))}
                </Fragment>
              );
            })}

            {showLive && live && (
              <>
                <Message role="user" text={live.userText} compact={compact} />
                <Message
                  role="assistant"
                  messageId={live.done && !live.error ? (live.assistantMessageId ?? undefined) : undefined}
                  question={live.userText}
                  text={live.text}
                  tools={live.tools}
                  scopes={live.scopes}
                  gate={live.gate}
                  usage={live.usage ? { ...live.usage, model: live.usage.model ?? live.model ?? undefined } : null}
                  pricing={pricing}
                  fallbackMicrosPerMtok={fallback}
                  streaming={!live.done}
                  outcome={liveView ?? undefined}
                  // The same question with the scopes and model it was asked with (a failed first question too).
                  onAskAgain={() => {
                    follow();
                    void chat.askAgain(live.userText);
                  }}
                  askAgainDisabled={chat.streaming}
                  compact={compact}
                  onNavigate={onNavigate}
                  turnOn={live.done ? refusedScopes(live.text, live.tools.map((t) => t.error ?? '').filter(Boolean), scopeLabels, scopes) : []}
                  onTurnOn={onTurnOn}
                  turningOn={turningOn}
                />
              </>
            )}

            {liveEstimate && estimateCard(liveEstimate)}
            {estimates.trailing.map((j) => estimateCard(estimateOf(j)))}

            {cards.map(({ job, endedAway }) => (
              <JobProgress key={job.id} jobId={job.id} initial={job} endedAway={endedAway} model={job.tokens.model ?? model} pricing={pricing} fallbackMicrosPerMtok={fallback} />
            ))}

            {followUps.length > 0 && (
              <div data-follow-ups="" style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
                <span
                  style={{
                    fontSize: 'var(--tp-fs-xs)',
                    fontWeight: 600,
                    color: 'var(--tp-muted-fg)',
                  }}
                >
                  {tr('ws.owner.assistant.followUps.title')}
                </span>
                <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
                  {followUps.map((key) => (
                    <button
                      key={key}
                      type="button"
                      title={tr('ws.owner.assistant.followUps.hint')}
                      onClick={() => void askNow(tr(`ws.owner.assistant.followUps.${key}` as never))}
                      className="tp-follow-up"
                      style={{
                        minBlockSize: '2.375rem',
                        paddingInline: 'var(--tp-sp-4)',
                        borderRadius: 'var(--tp-radius-pill)',
                        cursor: 'pointer',
                      }}
                    >
                      {tr(`ws.owner.assistant.followUps.${key}` as never)}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* At the foot in a new chat too (Sait, 2026-10-20): heading, cards, then the box. */}
      <div style={column}>{composer}</div>
    </div>
  );
}

/** The owner's stored question; memoised so a streaming answer leaves it alone. */
const UserRow = memo(function UserRow({ text, compact }: { text: string; compact?: boolean }) {
  return <Message role="user" text={text} compact={compact} />;
});

/**
 * One stored answer, memoised (2026-11-12): every prop is stable while another
 * answer streams (the row object comes from the messages query, the callbacks
 * are stable), so a token re-renders the live answer only.
 */
const StoredAnswer = memo(function StoredAnswer({
  row,
  asked,
  onAsk,
  busy,
  pricing,
  fallback,
  compact,
  onNavigate,
  scopeLabels,
  scopes,
  onTurnOn,
  turningOn,
  onRate,
}: {
  row: MessageRow;
  asked: string | undefined;
  onAsk: (text: string) => Promise<void>;
  busy: boolean;
  pricing: PricingMap | null;
  fallback: number;
  compact?: boolean;
  onNavigate?: () => void;
  scopeLabels: Record<AssistantScope, string[]>;
  scopes: readonly AssistantScope[];
  onTurnOn: (scope: AssistantScope) => void;
  turningOn: boolean;
  /** The thread's thumb writer (feedbackLogic.useRateMessage), one identity per chat. */
  onRate: (messageId: string, rating: Rating, note?: string | null) => Promise<RateOutcome>;
}) {
  const src = useMemo(() => sourcesOf(row), [row]);
  // Thumbs only where the shared canRate allows (a stored, finished, non-job answer).
  const feedback = useMemo(() => feedbackView(row), [row]);
  const rateThis = useCallback((rating: Rating, note: string | null) => onRate(row.id, rating, note), [onRate, row.id]);
  const text = storedText(row);
  const turnOn = useMemo(() => refusedScopes(text, src.items.map((t) => t.error ?? '').filter(Boolean), scopeLabels, scopes), [text, src, scopeLabels, scopes]);
  return (
    <Message
      messageId={row.id}
      question={asked}
      role="assistant"
      text={text}
      outcome={storedOutcome(row)}
      onAskAgain={asked ? () => void onAsk(asked) : undefined}
      askAgainDisabled={busy}
      tools={src.items}
      scopes={src.scopes.length > 0 ? src.scopes : null}
      gate={row.gate}
      usage={row.tokens}
      pricing={pricing}
      fallbackMicrosPerMtok={fallback}
      fromJob={src.jobIds.length > 0}
      compact={compact}
      onNavigate={onNavigate}
      turnOn={turnOn}
      onTurnOn={onTurnOn}
      turningOn={turningOn}
      feedback={feedback}
      onRate={feedback ? rateThis : undefined}
    />
  );
});
