/**
 * Deal ideas (0427) — on Marketing, below what waits on the owner.
 *
 * Majed (2026-11-15): suggest deals for certain groups of guests, approve one
 * with a short step that says exactly what will happen ("it's going to send to
 * this many users"), and send the push at a set time through a queue, never
 * to everyone at once.
 *
 *   - Suggest asks the deal-ideas edge function. The model sees each group as
 *     counts and averages only and writes the words; the groups and every
 *     number on this page are the database's (app.deal_ideas_overview,
 *     app.deal_idea_preview).
 *   - Review is the stepped dialog every create flow uses: who (the group's
 *     numbers, recounted live), the deal, the message EN/AR, when and how fast.
 *     The Review page says what Approve does, in order, with the server's
 *     counts and times. Approve freezes the group (app.approve_deal_idea).
 *   - A scheduled or running send shows its progress and can be stopped
 *     (app.stop_deal_send): before anything went out the deal goes too.
 *
 * Only the owner opens /marketing (ROUTE_ROLES), and every RPC here refuses
 * anyone else.
 */
import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { wallTimeToUtc } from '@touch/core';
import { VENUE_TZ, countPhrase, formatDate, formatDateTime, formatIQD, formatNumber, formatTime } from '@touch/i18n';
import { appRpc } from '../../lib/appRpc';
import { callEdge, EdgeError } from '../../lib/edge';
import { scopeHeaders } from '../../lib/venueScope';
import { useLocale } from '../../lib/i18n';
import { useToast } from '../../components/toast';
import { Button, ErrorText, Field, Select, Skeleton, inputStyle } from '../../components/ui';
import { EmptyState, Panel, SegmentedControl, StatusBadge } from '../../components/kit';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { DateField } from '../../components/inputs';
import { StepWizard, WizardNote } from '../../components/StepWizard';
import { CardTitle } from '../ops/OpsVisuals';
import { todayIso } from '../admin/menu/availability';
import { MARKETING_QUERY_KEY } from './marketingTypes';
import {
  BODY_MAX,
  DEAL_IDEAS_KEY,
  PACES,
  RULE_FIELDS,
  SEND_MINUTES,
  TITLE_MAX,
  defaultSendMinutes,
  draftFromRule,
  hhmm,
  nextDay,
  readOverview,
  readPreview,
  ruleFromDraft,
  sendPhase,
  textProblems,
  wholeIn,
  type DealApproved,
  type DealIdea,
  type DealRule,
  type DealSend,
  type RuleField,
} from './dealIdeasLogic';

const D = 'ws.owner.deals';
type Tr = ReturnType<typeof useLocale>['tr'];
type Locale = ReturnType<typeof useLocale>['locale'];

/** "30 days" / «٣٠ يومًا». */
function days(n: number, locale: Locale): string {
  return countPhrase(`${D}.nDays`, n, locale);
}
function guests(n: number, locale: Locale): string {
  return countPhrase(`${D}.nGuests`, n, locale);
}

/** The group in one plain sentence, from the server's rule. */
export function ruleSentence(rule: DealRule, tr: Tr, locale: Locale): string {
  switch (rule.segment) {
    case 'big_spenders':
      return tr(`${D}.rule.big_spenders`, { amount: formatIQD(rule.minSpendIqd ?? 0, locale), days: days(rule.days ?? 30, locale) });
    case 'slipping':
      return tr(`${D}.rule.slipping`, {
        visits: formatNumber(rule.minVisits ?? 3, locale),
        lookback: days(rule.lookbackDays ?? 90, locale),
        quiet: days(rule.quietDays ?? 21, locale),
      });
    case 'new_guests':
      return tr(`${D}.rule.new_guests`, { days: days(rule.days ?? 30, locale) });
    case 'court_only':
    case 'cafe_only':
      return tr(`${D}.rule.${rule.segment}`, { visits: formatNumber(rule.minVisits ?? 2, locale), days: days(rule.days ?? 60, locale) });
  }
}

/** A notification title in its language's quotation marks. */
function quoted(t: string, locale: Locale): string {
  return locale === 'ar' ? `«${t}»` : `“${t}”`;
}

function reachLine(r: { guests: number; reachable: number }, tr: Tr, locale: Locale): string {
  return tr(`${D}.reach`, { guests: guests(r.guests, locale), reachable: formatNumber(r.reachable, locale) });
}

function edgeMessage(e: unknown, tr: Tr): string | null {
  if (e instanceof EdgeError && e.kind === 'NOT_CONFIGURED') return tr(`${D}.notConfigured`);
  return null;
}

export function DealIdeasPanel() {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const [reviewing, setReviewing] = useState<DealIdea | null>(null);
  const [stopping, setStopping] = useState<DealSend | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const q = useQuery({
    queryKey: DEAL_IDEAS_KEY,
    queryFn: async () => readOverview(await appRpc<unknown>('deal_ideas_overview')),
    refetchInterval: (query) => (query.state.data?.sends.some((s) => s.pending > 0) ? 15_000 : 60_000),
  });

  const suggest = useMutation({
    mutationFn: () =>
      callEdge<{ action: 'suggest'; venue_scope?: string }, { count: number; reason?: string }>(
        'deal-ideas',
        { action: 'suggest', venue_scope: scopeHeaders('')['x-venue-scope'] },
        { ttlMs: 0 },
      ),
    onSuccess: (r) => {
      setNote(r.count > 0 ? null : tr(r.reason === 'no_groups' ? `${D}.noGroups` : `${D}.noneKept`));
      if (r.count > 0) toast.ok(tr(`${D}.suggested`, { count: formatNumber(r.count, locale) }));
      void qc.invalidateQueries({ queryKey: DEAL_IDEAS_KEY });
    },
    onError: (e) => {
      const own = edgeMessage(e, tr);
      if (own) setNote(own);
      else toast.err(e);
    },
  });

  const dismiss = useMutation({
    mutationFn: (id: string) => appRpc('dismiss_deal_idea', { p_id: id }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: DEAL_IDEAS_KEY }),
    onError: (e) => toast.err(e),
  });

  const stop = useMutation({
    mutationFn: (id: string) => appRpc<{ stopped: number; dealOff: boolean }>('stop_deal_send', { p_campaign_id: id }),
    onSuccess: (r) => {
      setStopping(null);
      toast.ok(tr(r.dealOff ? `${D}.stoppedOff` : `${D}.stopped`, { count: formatNumber(r.stopped, locale) }));
      void qc.invalidateQueries({ queryKey: DEAL_IDEAS_KEY });
      void qc.invalidateQueries({ queryKey: MARKETING_QUERY_KEY });
    },
    onError: (e) => toast.err(e),
  });

  const data = q.data;
  const muted = { color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' } as const;
  const text = (en: string, ar: string) => (locale === 'ar' ? ar || en : en || ar);

  let body: ReactNode;
  if (q.isError && !data) {
    body = (
      <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start', padding: 'var(--tp-sp-3)' }}>
        <ErrorText error={q.error} style={{ marginBlock: 0 }} />
        <Button size="sm" icon="refresh" onClick={() => void q.refetch()}>
          {tr('common.retry')}
        </Button>
      </div>
    );
  } else if (!data) {
    body = (
      <div style={{ padding: 'var(--tp-sp-3)' }}>
        <Skeleton lines={4} />
      </div>
    );
  } else {
    const active = data.sends.filter((s) => s.pending > 0);
    const done = data.sends.filter((s) => s.pending === 0).slice(0, 3);
    body = (
      <div style={{ display: 'grid' }}>
        <p style={{ ...muted, margin: 0, padding: 'var(--tp-sp-3) var(--tp-sp-4) 0' }} data-testid="deals.optedIn">
          {tr(`${D}.optedIn`, { count: guests(data.optedIn, locale) })}
        </p>
        {note && (
          <div style={{ padding: 'var(--tp-sp-3) var(--tp-sp-4) 0' }}>
            <WizardNote tone="info" testId="deals.note">{note}</WizardNote>
          </div>
        )}

        {data.ideas.length === 0 ? (
          <EmptyState
            icon="spark"
            title={tr(data.lastSuggestedAt ? `${D}.emptyAfterTitle` : `${D}.emptyTitle`)}
            body={tr(`${D}.emptyBody`)}
            action={
              <Button kind="primary" icon="spark" busy={suggest.isPending} onClick={() => suggest.mutate()} data-testid="deals.suggest.empty">
                {tr(`${D}.suggest`)}
              </Button>
            }
          />
        ) : (
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={tr(`${D}.ideasLabel`)}>
            {data.ideas.map((idea, i) => (
              <li
                key={idea.id}
                data-testid="deals.idea"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) auto',
                  gap: 'var(--tp-sp-2) var(--tp-sp-4)',
                  padding: 'var(--tp-sp-4)',
                  borderBlockStart: i === 0 ? undefined : '1px solid var(--tp-border)',
                  alignItems: 'start',
                }}
              >
                <div style={{ display: 'grid', gap: 'var(--tp-sp-1)', minInlineSize: 0 }}>
                  <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 'var(--tp-sp-2)' }}>
                    <strong style={{ fontSize: 'var(--tp-fs-lg)', fontVariantNumeric: 'tabular-nums' }}>
                      {tr(`${D}.percentOff`, { percent: formatNumber(idea.percent, locale) })}
                    </strong>
                    <span style={muted}>{tr(`${D}.forDays`, { days: days(idea.validDays, locale) })}</span>
                    <StatusBadge size="sm" tone="neutral" label={tr(`${D}.segment.${idea.rule.segment}`)} />
                  </span>
                  <span>{ruleSentence(idea.rule, tr, locale)}</span>
                  <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }} data-testid="deals.idea.reach">
                    {reachLine(idea, tr, locale)}
                  </span>
                  <span style={{ ...muted, fontStyle: 'italic', overflowWrap: 'anywhere' }}>
                    <bdi>{quoted(text(idea.titleEn, idea.titleAr), locale)}</bdi> <bdi>{text(idea.bodyEn, idea.bodyAr)}</bdi>
                  </span>
                  {text(idea.whyEn, idea.whyAr) && (
                    <span style={{ ...muted, overflowWrap: 'anywhere' }}>
                      <bdi>{text(idea.whyEn, idea.whyAr)}</bdi>
                    </span>
                  )}
                </div>
                <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-1)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Button size="sm" kind="primary" onClick={() => setReviewing(idea)} disabled={idea.guests === 0} data-testid="deals.idea.review">
                    {tr(`${D}.review`)}
                  </Button>
                  <Button
                    size="sm"
                    kind="ghost"
                    busy={dismiss.isPending && dismiss.variables === idea.id}
                    onClick={() => dismiss.mutate(idea.id)}
                    data-testid="deals.idea.dismiss"
                  >
                    {tr(`${D}.dismiss`)}
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        )}

        {(active.length > 0 || done.length > 0) && (
          <div style={{ borderBlockStart: '1px solid var(--tp-border)', padding: 'var(--tp-sp-3) var(--tp-sp-4)', display: 'grid', gap: 'var(--tp-sp-3)' }}>
            <span style={{ fontWeight: 600 }}>{tr(`${D}.sendsTitle`)}</span>
            {[...active, ...done].map((s) => (
              <SendRow key={s.campaignId} send={s} onStop={() => setStopping(s)} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <Panel
        title={<CardTitle icon="spark">{tr(`${D}.title`)}</CardTitle>}
        actions={
          data && data.ideas.length > 0 ? (
            <Button size="sm" icon="refresh" busy={suggest.isPending} onClick={() => suggest.mutate()} data-testid="deals.suggest">
              {tr(`${D}.suggestAgain`)}
            </Button>
          ) : undefined
        }
        padded={false}
        data-testid="deals.panel"
      >
        {body}
      </Panel>
      {reviewing && <DealReview idea={reviewing} onClose={() => setReviewing(null)} />}
      <ConfirmDialog
        open={stopping != null}
        title={tr(`${D}.stopTitle`)}
        body={
          stopping
            ? stopping.sent === 0
              ? tr(`${D}.stopBodyNone`)
              : tr(`${D}.stopBodySome`, { sent: guests(stopping.sent, locale), pending: guests(stopping.pending, locale) })
            : undefined
        }
        confirmLabel={tr(`${D}.stop`)}
        kind="danger"
        busy={stop.isPending}
        onConfirm={() => stopping && stop.mutate(stopping.campaignId)}
        onCancel={() => setStopping(null)}
      />
    </>
  );
}

function SendRow({ send: s, onStop }: { send: DealSend; onStop: () => void }) {
  const { tr, locale } = useLocale();
  const phase = sendPhase(s, Date.now(), Date.parse(s.sendAt));
  const title = locale === 'ar' ? s.titleAr || s.titleEn : s.titleEn || s.titleAr;
  const handled = s.sent + s.skipped;
  const tone = phase === 'sending' ? 'success' : phase === 'scheduled' ? 'info' : 'neutral';
  const line =
    phase === 'scheduled'
      ? tr(`${D}.line.scheduled`, { when: formatDateTime(new Date(s.sendAt), locale), pace: formatNumber(s.perMinute, locale) })
      : phase === 'sending'
        ? tr(`${D}.line.sending`, { done: formatNumber(handled, locale), total: formatNumber(s.queued - s.cancelled, locale) })
        : phase === 'sent'
          ? tr(`${D}.line.sent`, { sent: guests(s.sent, locale), skipped: formatNumber(s.skipped, locale) })
          : tr(s.dealOn ? `${D}.line.stopped` : `${D}.line.stoppedOff`, { sent: guests(s.sent, locale) });
  const total = Math.max(1, s.queued - s.cancelled);
  return (
    <div data-testid="deals.send" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 'var(--tp-sp-1) var(--tp-sp-3)', alignItems: 'center' }}>
      <span style={{ display: 'grid', gap: 'var(--tp-sp-1)', minInlineSize: 0 }}>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-2)', alignItems: 'center' }}>
          <StatusBadge size="sm" tone={tone} label={tr(`${D}.phase.${phase}`)} />
          <strong>
            <bdi>{title}</bdi>
          </strong>
          {s.percent != null && <span style={{ color: 'var(--tp-muted-fg)' }}>{tr(`${D}.percentOff`, { percent: formatNumber(s.percent, locale) })}</span>}
        </span>
        <span style={{ color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)', fontVariantNumeric: 'tabular-nums' }}>
          {line}
          {s.redemptions > 0 && ` · ${tr(`${D}.used`, { count: formatNumber(s.redemptions, locale) })}`}
          {s.endsAt && phase !== 'stopped' && ` · ${tr(`${D}.until`, { date: formatDate(new Date(s.endsAt), locale) })}`}
        </span>
        {phase === 'sending' && (
          <span
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={handled}
            aria-label={tr(`${D}.phase.sending`)}
            style={{ blockSize: 4, borderRadius: 2, background: 'var(--tp-surface-2)', overflow: 'hidden' }}
          >
            <span style={{ display: 'block', blockSize: '100%', inlineSize: `${Math.round((100 * handled) / total)}%`, background: 'var(--tp-accent)' }} />
          </span>
        )}
      </span>
      {s.pending > 0 && (
        <Button size="sm" kind="ghost" icon="ban" onClick={onStop} data-testid="deals.send.stop">
          {tr(`${D}.stop`)}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The review: who, the deal, the message, when; then what Approve does
// ---------------------------------------------------------------------------
function DealReview({ idea, onClose }: { idea: DealIdea; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const seg = idea.rule.segment;

  const [draft, setDraft] = useState<Partial<Record<RuleField, string>>>(() => draftFromRule(idea.rule));
  const [percent, setPercent] = useState(String(idea.percent));
  const [validDays, setValidDays] = useState(String(idea.validDays));
  const [titleEn, setTitleEn] = useState(idea.titleEn);
  const [titleAr, setTitleAr] = useState(idea.titleAr);
  const [bodyEn, setBodyEn] = useState(idea.bodyEn);
  const [bodyAr, setBodyAr] = useState(idea.bodyAr);
  const today = todayIso();
  const [date, setDate] = useState(() => nextDay(today));
  const [minutes, setMinutes] = useState(() => defaultSendMinutes(idea.sendHour));
  const [pace, setPace] = useState<(typeof PACES)[number]>(100);

  const ruleRes = useMemo(() => ruleFromDraft(seg, draft), [seg, draft]);
  const pct = wholeIn(percent, 1, 50);
  const nDays = wholeIn(validDays, 1, 30);
  const words = textProblems({ titleEn, titleAr, bodyEn, bodyAr });
  const sendAt = useMemo(() => (date ? wallTimeToUtc(date, minutes, VENUE_TZ).toISOString() : null), [date, minutes]);
  const sendTooSoon = sendAt == null || Date.parse(sendAt) < Date.now() + 2 * 60_000;

  // The live count: who the edited group selects now, and how the send would run.
  const previewArgs = useDeferredValue(ruleRes.ok ? { rule: ruleRes.rule, sendAt, pace } : null);
  const preview = useQuery({
    queryKey: [...DEAL_IDEAS_KEY, 'preview', previewArgs],
    enabled: previewArgs != null,
    queryFn: async () =>
      readPreview(
        await appRpc<unknown>('deal_idea_preview', {
          p_rule: previewArgs!.rule,
          p_send_at: previewArgs!.sendAt,
          p_per_minute: previewArgs!.pace,
        }),
      ),
    placeholderData: (prev) => prev,
  });
  const p = preview.data ?? null;

  const approve = useMutation({
    mutationFn: () =>
      appRpc<DealApproved>('approve_deal_idea', {
        p_id: idea.id,
        p_rule: ruleRes.ok ? ruleRes.rule : idea.rule,
        p_percent: pct,
        p_valid_days: nDays,
        p_title_en: titleEn.trim(),
        p_title_ar: titleAr.trim(),
        p_body_en: bodyEn.trim(),
        p_body_ar: bodyAr.trim(),
        p_send_at: sendAt,
        p_per_minute: pace,
      }),
    onSuccess: (r) => {
      toast.ok(tr(`${D}.approved`, { count: guests(r.reachable, locale), when: formatDateTime(new Date(r.sendAt), locale) }));
      void qc.invalidateQueries({ queryKey: DEAL_IDEAS_KEY });
      void qc.invalidateQueries({ queryKey: MARKETING_QUERY_KEY });
      onClose();
    },
  });

  const fieldLabel = (k: RuleField) => tr(`${D}.field.${k}`);
  const counter = (v: string, max: number) => `${formatNumber(v.trim().length, locale)} / ${formatNumber(max, locale)}`;
  const endsAt = sendAt && nDays ? new Date(Date.parse(sendAt) + nDays * 86_400_000) : null;

  const whoProblems = !ruleRes.ok ? [tr(`${D}.problems.rule`)] : p && p.guests === 0 ? [tr(`${D}.problems.nobody`)] : [];
  const dealProblems = [...(pct == null ? [tr(`${D}.problems.percent`)] : []), ...(nDays == null ? [tr(`${D}.problems.days`)] : [])];
  const wordProblems = words === 'missing' ? [tr(`${D}.problems.textMissing`)] : words === 'long' ? [tr(`${D}.problems.textLong`)] : [];
  const whenProblems = sendTooSoon ? [tr(`${D}.problems.when`)] : [];

  return (
    <StepWizard
      title={tr(`${D}.reviewTitle`)}
      lead={tr(`${D}.segment.${seg}`)}
      testId="deal-review"
      onClose={onClose}
      busy={approve.isPending}
      submitLabel={tr(`${D}.approve`)}
      onSubmit={() => approve.mutate()}
      notice={approve.error != null ? <ErrorText error={approve.error} /> : undefined}
      steps={[
        {
          key: 'who',
          label: tr(`${D}.steps.who`),
          note: p ? guests(p.guests, locale) : null,
          problems: whoProblems,
          content: (
            <>
              <div style={{ display: 'grid', gap: 'var(--tp-sp-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))' }}>
                {RULE_FIELDS[seg].map((f) => (
                  <Field
                    key={f.key}
                    label={fieldLabel(f.key)}
                    required
                    error={!ruleRes.ok && ruleRes.bad.includes(f.key) ? tr(`${D}.problems.between`, { min: formatNumber(f.min, locale), max: formatNumber(f.max, locale) }) : undefined}
                  >
                    <input
                      value={draft[f.key] ?? ''}
                      onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                      inputMode="numeric"
                      dir="ltr"
                      style={inputStyle}
                      data-testid={`deal-review.${f.key}`}
                    />
                  </Field>
                ))}
              </div>
              {ruleRes.ok && (
                <WizardNote tone={p && p.guests === 0 ? 'refused' : 'success'} testId="deal-review.who">
                  {ruleSentence(ruleRes.rule, tr, locale)}
                  {p && (
                    <>
                      <br />
                      <strong>{reachLine(p, tr, locale)}</strong>
                      {p.notOptedIn > 0 && <> {tr(`${D}.notOptedIn`, { count: guests(p.notOptedIn, locale) })}</>}
                      {p.noDevice > 0 && <> {tr(`${D}.noDevice`, { count: guests(p.noDevice, locale) })}</>}
                    </>
                  )}
                </WizardNote>
              )}
            </>
          ),
        },
        {
          key: 'deal',
          label: tr(`${D}.steps.deal`),
          note: pct != null && nDays != null ? `${tr(`${D}.percentOff`, { percent: formatNumber(pct, locale) })} · ${days(nDays, locale)}` : null,
          problems: dealProblems,
          content: (
            <>
              <div style={{ display: 'grid', gap: 'var(--tp-sp-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))' }}>
                <Field label={tr(`${D}.field.percent`)} required hint={tr(`${D}.percentHint`)} error={pct == null ? tr(`${D}.problems.percent`) : undefined}>
                  <input value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="numeric" dir="ltr" style={inputStyle} data-testid="deal-review.percent" />
                </Field>
                <Field label={tr(`${D}.field.validDays`)} required error={nDays == null ? tr(`${D}.problems.days`) : undefined}>
                  <input value={validDays} onChange={(e) => setValidDays(e.target.value)} inputMode="numeric" dir="ltr" style={inputStyle} data-testid="deal-review.days" />
                </Field>
              </div>
              <WizardNote tone="info">{tr(`${D}.dealRules`)}</WizardNote>
            </>
          ),
        },
        {
          key: 'message',
          label: tr(`${D}.steps.message`),
          note: (locale === 'ar' ? titleAr : titleEn).trim() || null,
          problems: wordProblems,
          content: (
            <div style={{ display: 'grid', gap: 'var(--tp-sp-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))' }}>
              {(
                [
                  ['en', titleEn, setTitleEn, bodyEn, setBodyEn],
                  ['ar', titleAr, setTitleAr, bodyAr, setBodyAr],
                ] as const
              ).map(([lang, t, setT, b, setB]) => (
                <div key={lang} style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
                  <Field label={tr(`${D}.field.title_${lang}`)} required hint={counter(t, TITLE_MAX)}>
                    <input value={t} onChange={(e) => setT(e.target.value)} dir={lang === 'ar' ? 'rtl' : 'ltr'} maxLength={TITLE_MAX} style={inputStyle} data-testid={`deal-review.title_${lang}`} />
                  </Field>
                  <Field label={tr(`${D}.field.body_${lang}`)} required hint={counter(b, BODY_MAX)}>
                    <textarea
                      value={b}
                      onChange={(e) => setB(e.target.value)}
                      dir={lang === 'ar' ? 'rtl' : 'ltr'}
                      maxLength={BODY_MAX}
                      rows={3}
                      style={{ ...inputStyle, resize: 'vertical', minBlockSize: '5rem' }}
                      data-testid={`deal-review.body_${lang}`}
                    />
                  </Field>
                </div>
              ))}
              <span style={{ gridColumn: '1 / -1', color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>{tr(`${D}.messageHint`)}</span>
            </div>
          ),
        },
        {
          key: 'when',
          label: tr(`${D}.steps.when`),
          note: sendAt ? formatDateTime(new Date(sendAt), locale) : null,
          problems: whenProblems,
          content: (
            <>
              <div style={{ display: 'grid', gap: 'var(--tp-sp-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(12rem, 1fr))' }}>
                <Field label={tr(`${D}.field.date`)} required>
                  <DateField value={date} onChange={setDate} min={today} />
                </Field>
                <Field label={tr(`${D}.field.time`)} required>
                  <Select<string>
                    value={String(minutes)}
                    onChange={(v) => setMinutes(Number(v))}
                    options={SEND_MINUTES.map((m) => ({ value: String(m), label: hhmm(m) }))}
                  />
                </Field>
              </div>
              <Field label={tr(`${D}.field.pace`)} group hint={tr(`${D}.paceHint`)}>
                <SegmentedControl<string>
                  value={String(pace)}
                  onChange={(v) => setPace(Number(v) as (typeof PACES)[number])}
                  aria-label={tr(`${D}.field.pace`)}
                  options={PACES.map((n) => ({ value: String(n), label: tr(`${D}.perMinute`, { count: formatNumber(n, locale) }) }))}
                />
              </Field>
              {sendTooSoon && <WizardNote tone="refused">{tr(`${D}.problems.when`)}</WizardNote>}
            </>
          ),
        },
      ]}
      review={(goTo) => (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }} data-testid="deal-review.summary">
          <span style={{ fontWeight: 600 }}>{tr(`${D}.whatHappens`)}</span>
          {!p ? (
            <Skeleton lines={4} />
          ) : (
            <ol style={{ margin: 0, paddingInlineStart: 'var(--tp-sp-5)', display: 'grid', gap: 'var(--tp-sp-3)' }}>
              <SummaryItem onChange={() => goTo('deal')}>
                {tr(`${D}.sum.deal`, {
                  percent: formatNumber(pct ?? 0, locale),
                  guests: guests(p.guests, locale),
                })}
              </SummaryItem>
              <SummaryItem onChange={() => goTo('when')}>
                {p.reachable > 0
                  ? tr(`${D}.sum.push`, {
                      count: guests(p.reachable, locale),
                      when: formatDateTime(new Date(p.sendAt), locale),
                      pace: formatNumber(p.perMinute, locale),
                      last: formatTime(new Date(p.lastAt), locale),
                    })
                  : tr(`${D}.sum.pushNone`)}
                {p.guests - p.reachable > 0 && <> {tr(`${D}.sum.notPushed`, { count: guests(p.guests - p.reachable, locale) })}</>}
              </SummaryItem>
              <SummaryItem onChange={() => goTo('message')}>
                {tr(`${D}.sum.message`)}{' '}
                <bdi style={{ fontStyle: 'italic' }}>
                  {quoted(locale === 'ar' ? titleAr.trim() : titleEn.trim(), locale)} {locale === 'ar' ? bodyAr.trim() : bodyEn.trim()}
                </bdi>
              </SummaryItem>
              {endsAt && (
                <SummaryItem onChange={() => goTo('deal')}>
                  {tr(`${D}.sum.ends`, { date: formatDateTime(endsAt, locale) })}
                </SummaryItem>
              )}
              <SummaryItem>{tr(`${D}.sum.stop`)}</SummaryItem>
            </ol>
          )}
        </div>
      )}
      submitBlocked={!p ? tr(`${D}.counting`) : p.guests === 0 ? tr(`${D}.problems.nobody`) : null}
    />
  );
}

function SummaryItem({ children, onChange }: { children: ReactNode; onChange?: () => void }) {
  const { tr } = useLocale();
  return (
    <li style={{ lineHeight: 1.5 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
        <span>{children}</span>
        {onChange && (
          <Button size="sm" kind="ghost" onClick={onChange} style={{ flexShrink: 0 }}>
            {tr('ws.kit.wizard.change')}
          </Button>
        )}
      </div>
    </li>
  );
}
