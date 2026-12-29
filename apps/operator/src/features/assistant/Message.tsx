/**
 * One turn of the chat (plan §5.2). The owner's text is shown as typed. The
 * assistant's text goes through a tiny renderer — paragraphs, `- ` lists,
 * `1. ` lists, `|` pipe tables, `**bold**` — no markdown library, because the
 * model is told to answer tersely and anything richer is noise. Figures the
 * gate could not verify are wrapped in `UnverifiedMark`, with a footnote that
 * counts them. A refused scope in the answer becomes a "Turn on <Scope>"
 * button that re-asks, and a page route the answer names becomes a "Go to"
 * button (pageLinks.ts). A saved answer that read business figures carries the
 * re-check control (plan §3.5, DECIDE 10); figures it reports as changed get
 * the same mark with a different sentence.
 *
 * Since 2026-10-20 (design D) every action on an answer is a button in one
 * row at the foot of the answer card: Go to, Re-check, Pin, Copy, and an "i"
 * that opens a box with what it read (each row's "Open" works) and its cost.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import type { AssistantScope } from '@touch/core/assistant/tools';
import { nextRating, type Rating } from '@touch/core/assistant/feedback';
import { useLocale } from '../../lib/i18n';
import { Button, Spinner, inputStyle } from '../../components/ui';
import { NOTE_MAX, noteOpenAfter, shortNote, type FeedbackView, type RateOutcome } from './feedbackLogic';
import type { GatePayload, RecheckResult, UsagePayload } from './api';
import { canAskAgain, errorSentenceKey, jobErrorKey, pendingToolScopes, type ChatErrorCode, type OutcomeView } from './threadLogic';
import { RecheckControl, hasRecheckableTools, rawsForValues } from './RecheckControl';
import { PinControl, hasPinnableTools } from './PinControl';
import { SourcesBox, scopeLabel, type SourceRow } from './Sources';
import { Icon } from '../../components/icons';
import { UnverifiedMark } from './UnverifiedMark';
import { UsageMeter } from './UsageMeter';
import { ToolbarPopover } from './ToolbarPopover';
import { navItemFor, routesIn } from './pageLinks';
import { useOpensPage } from './opensPage';
import { formatUsd, priceFor, totalTokens, type PricingMap } from '../../lib/assistantPricing';

// ---------------------------------------------------------------------------
// The renderer
// ---------------------------------------------------------------------------

type Block =
  | { kind: 'h'; text: string }
  | { kind: 'p'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[]; start: number }
  | { kind: 'table'; header: string[]; rows: string[][] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?[\s:|-]+\|?\s*$/;

/**
 * Split assistant text into blocks, as the phone does (apps/mobile
 * src/features/assistant/blocks.ts; parity since 2026-11-12): a `#` heading is
 * a bold line without its hashes; a numbered list keeps counting across the
 * blank lines between its items; only the row right under a table's header is
 * a separator, so `| - | - |` further down is a data row. Exported for the test.
 */
export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: 'h', text: heading[1]! });
      i += 1;
      continue;
    }
    if (TABLE_ROW.test(line)) {
      const rows: string[][] = [];
      let n = 0;
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        if (!(n === 1 && TABLE_SEP.test(lines[i]!))) rows.push(splitRow(lines[i]!));
        n += 1;
        i += 1;
      }
      if (rows.length > 0) blocks.push({ kind: 'table', header: rows[0]!, rows: rows.slice(1) });
      continue;
    }
    if (BULLET.test(line)) {
      const items: string[] = [];
      while (i < lines.length && BULLET.test(lines[i]!)) {
        items.push(BULLET.exec(lines[i]!)![1]!);
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }
    if (NUMBERED.test(line)) {
      const items: string[] = [];
      const start = Number(NUMBERED.exec(line)![1]);
      while (i < lines.length) {
        // Blank lines between items do not end the list: the next non-blank line decides.
        let j = i;
        while (j < lines.length && lines[j]!.trim() === '') j += 1;
        if (j >= lines.length || !NUMBERED.test(lines[j]!)) break;
        items.push(NUMBERED.exec(lines[j]!)![2]!);
        i = j + 1;
      }
      blocks.push({ kind: 'ol', items, start: Number.isSafeInteger(start) && start > 0 ? start : 1 });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' && !HEADING.test(lines[i]!) && !TABLE_ROW.test(lines[i]!) && !BULLET.test(lines[i]!) && !NUMBERED.test(lines[i]!)) {
      para.push(lines[i]!);
      i += 1;
    }
    blocks.push({ kind: 'p', lines: para });
  }
  return blocks;
}

/**
 * Markdown links, images and code as plain text. A link or an image becomes
 * its words only: an answer never carries a clickable address or a picture
 * from the model (either could carry the club's data out to a server), and the
 * router-checked "Go to" buttons stay the only way out of an answer. Backticks
 * are dropped. Exported for the test.
 */
export function plainInline(text: string): string {
  return text.replace(/!?\[([^\]\n]*)\]\(\s*[^)\s]*(?:\s+"[^"\n]*")?\s*\)/g, '$1').replace(/`([^`\n]+)`/g, '$1');
}

function splitRow(line: string): string[] {
  const cells = line.trim().split('|');
  if (cells[0]?.trim() === '') cells.shift();
  if (cells[cells.length - 1]?.trim() === '') cells.pop();
  return cells.map((c) => c.trim());
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Inline text: `**bold**`, the unverified figures and the figures a re-check
 * found changed. The figures are matched as the gate reported them (`raw`),
 * longest first so `1,250` is not eaten by `250`, and only on a digit boundary
 * so `12` does not mark the `12` in `120`. A figure in both lists is
 * unverified: it was never a figure from the data.
 */
export function renderInline(text: string, unverified: readonly string[], key: string, changed: readonly string[] = []): ReactNode {
  const unverifiedSet = new Set(unverified.filter((r) => r !== ''));
  const raws = [...new Set([...unverifiedSet, ...changed.filter((r) => r !== '')])].sort((a, b) => b.length - a.length);
  // A digit, or a separator followed by a digit, on either side means the
  // match is part of a longer number; a trailing comma or full stop of the
  // sentence is not.
  const markRe = raws.length > 0 ? new RegExp(`(?<!\\d|\\d[.,])(${raws.map(escapeRe).join('|')})(?!\\d|[.,]\\d)`, 'g') : null;
  const out: ReactNode[] = [];
  const boldParts = plainInline(text).split(/(\*\*[^*]+\*\*)/g);
  boldParts.forEach((part, bi) => {
    if (part === '') return;
    const isBold = part.startsWith('**') && part.endsWith('**') && part.length > 4;
    const inner = isBold ? part.slice(2, -2) : part;
    const pieces = markRe ? inner.split(markRe) : [inner];
    const nodes = pieces.map((piece, pi) =>
      markRe && pi % 2 === 1 ? (
        <UnverifiedMark key={`${key}-${bi}-${pi}`} variant={unverifiedSet.has(piece) ? 'unverified' : 'changed'}>
          {piece}
        </UnverifiedMark>
      ) : (
        <Fragment key={`${key}-${bi}-${pi}`}>{piece}</Fragment>
      ),
    );
    out.push(isBold ? <strong key={`${key}-b${bi}`}>{nodes}</strong> : <Fragment key={`${key}-f${bi}`}>{nodes}</Fragment>);
  });
  return out;
}

export function AssistantText({ text, unverified, changed = [] }: { text: string; unverified: readonly string[]; changed?: readonly string[] }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    // Each block takes its direction from its own words (dir="auto"): an English
    // answer in the Arabic app, or the reverse, kept its text and list numbers on
    // the wrong side (".1" for "1.", screen check 2026-11-12).
    <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', overflowWrap: 'anywhere' }}>
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.kind) {
          case 'h':
            // A bold line, not a document heading: the answer sits inside the thread's own outline.
            return (
              <p key={k} dir="auto" data-answer-heading="" style={{ margin: 0, marginBlockStart: i > 0 ? 'var(--tp-sp-1)' : 0, fontWeight: 700, fontSize: 'var(--tp-fs-md)', lineHeight: 1.4 }}>
                {renderInline(b.text, unverified, k, changed)}
              </p>
            );
          case 'p':
            return (
              <p key={k} dir="auto" style={{ margin: 0, lineHeight: 1.5 }}>
                {b.lines.map((line, li) => (
                  <Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInline(line, unverified, `${k}-${li}`, changed)}
                  </Fragment>
                ))}
              </p>
            );
          case 'ul':
            return (
              <ul key={k} dir="auto" style={{ margin: 0, paddingInlineStart: '1.25rem', display: 'grid', gap: '0.2rem', lineHeight: 1.5 }}>
                {b.items.map((item, li) => (
                  <li key={li}>{renderInline(item, unverified, `${k}-${li}`, changed)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={k} dir="auto" start={b.start !== 1 ? b.start : undefined} style={{ margin: 0, paddingInlineStart: '1.5rem', display: 'grid', gap: '0.2rem', lineHeight: 1.5 }}>
                {b.items.map((item, li) => (
                  <li key={li}>{renderInline(item, unverified, `${k}-${li}`, changed)}</li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={k} style={{ overflowX: 'auto', maxInlineSize: '100%' }}>
                <table className="tp-table" dir="auto" style={{ inlineSize: 'auto', minInlineSize: '50%', borderCollapse: 'collapse', fontSize: 'var(--tp-fs-sm)' }}>
                  <thead>
                    <tr>
                      {b.header.map((h, ci) => (
                        <th key={ci} style={{ textAlign: 'start', paddingBlock: '0.25rem', paddingInline: '0.5rem', borderBlockEnd: '1px solid var(--tp-border)' }}>
                          {renderInline(h, unverified, `${k}-h${ci}`, changed)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci} style={{ paddingBlock: '0.25rem', paddingInline: '0.5rem', borderBlockEnd: '1px solid var(--tp-border)', fontFamily: /^[\d.,%\s-]+$/.test(cell) ? 'var(--tp-font-numeric)' : undefined }}>
                            {renderInline(cell, unverified, `${k}-${ri}-${ci}`, changed)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The message
// ---------------------------------------------------------------------------

export interface MessageProps {
  role: 'user' | 'assistant';
  text: string;
  /** The stored row's id; enables the re-check control on a saved assistant answer. */
  messageId?: string;
  /** The owner's question this answer replies to; enables "Pin to Analytics" on a saved answer. */
  question?: string;
  tools?: readonly SourceRow[];
  scopes?: readonly string[] | null;
  gate?: GatePayload | null;
  usage?: Partial<UsagePayload> | null;
  pricing?: PricingMap | null;
  fallbackMicrosPerMtok?: number;
  streaming?: boolean;
  stopped?: boolean;
  error?: { code: ChatErrorCode; message: string } | null;
  /**
   * How the turn ended (threadLogic: storedOutcome / liveOutcome); wins over
   * `stopped` and `error`. Anything but ok draws its note and hides Pin and
   * Re-check: neither belongs on an answer that did not finish.
   */
  outcome?: OutcomeView;
  /** "Ask again" under a failed turn: sends the question again, only when pressed. */
  onAskAgain?: () => void;
  /** Another question is running: Ask again waits. */
  askAgainDisabled?: boolean;
  /** Scopes the answer said were off; one button each. */
  turnOn?: readonly AssistantScope[];
  onTurnOn?: (scope: AssistantScope) => void;
  turningOn?: boolean;
  /** The answer was written by a job, not a chat turn. */
  fromJob?: boolean;
  compact?: boolean;
  onNavigate?: () => void;
  /**
   * The owner's thumb on this stored answer (0422). The thumbs show only when
   * both this and `onRate` are given, which Thread does when the shared
   * `canRate(row)` allows it (feedbackLogic.feedbackView); never on a live
   * answer, a job answer or the free assistant.
   */
  feedback?: FeedbackView | null;
  /** Saves a thumb (0 clears); the cache changes at once and is put back on failure. */
  onRate?: (rating: Rating, note: string | null) => Promise<RateOutcome>;
}

/** The thumbs' own ink: muted until chosen, accent when chosen, and never animated (DESIGN.md, Motion). */
function thumbStyle(chosen: boolean): CSSProperties {
  return chosen
    ? // The kit paints an aria-pressed button as a soft chip; the thumbs stay quiet: the filled glyph carries the state.
      { color: 'var(--tp-accent)', background: 'transparent', borderColor: 'transparent', transition: 'none' }
    : { color: 'var(--tp-muted-fg)', transition: 'none' };
}

const feedbackLine: CSSProperties = {
  margin: 0,
  fontSize: 'var(--tp-fs-xs)',
  color: 'var(--tp-muted-fg)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/**
 * The thumbs under a finished answer, low-key by the owner's word: two
 * icon-only ghost buttons after Copy, and under the row one optional
 * single-line "What was wrong?" field after a thumbs-down. Enter sends the
 * note with the -1, Escape closes the field and keeps the rating, blur leaves
 * it open. Nothing here animates or spins: the change is optimistic.
 */
function useThumbs(messageId: string | undefined, feedback: FeedbackView | null | undefined, onRate: MessageProps['onRate']) {
  const { tr } = useLocale();
  const [noteOpen, setNoteOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setNoteOpen(false);
    setDraft('');
    setFailed(false);
  }, [messageId]);

  if (!feedback || !onRate) return { buttons: null, below: null };
  const rating = feedback.rating;

  const send = (next: Rating, note: string | null, openBefore: boolean) => {
    setFailed(false);
    void onRate(next, note).then((outcome) => {
      if (!mounted.current) return;
      if (outcome === 'failed') {
        setFailed(true);
        setNoteOpen(false);
      } else if (outcome === 'skipped') {
        setNoteOpen(openBefore);
      }
    });
  };
  const press = (pressed: 1 | -1) => {
    const next = nextRating(rating, pressed);
    const openBefore = noteOpen;
    setNoteOpen(noteOpenAfter(next));
    setDraft('');
    send(next, null, openBefore);
  };
  const thumb = (pressed: 1 | -1) => {
    const chosen = rating === pressed;
    const label = tr(pressed === 1 ? 'ws.owner.assistant.message.feedback.good' : 'ws.owner.assistant.message.feedback.bad');
    const base = pressed === 1 ? 'thumbsUp' : 'thumbsDown';
    return (
      <Button
        kind="ghost"
        size="sm"
        icon={chosen ? (`${base}Filled` as const) : base}
        aria-pressed={chosen}
        aria-label={label}
        title={label}
        data-testid={pressed === 1 ? 'assistant-thumbs-up' : 'assistant-thumbs-down'}
        style={thumbStyle(chosen)}
        onClick={() => press(pressed)}
      />
    );
  };

  const buttons = (
    <span data-answer-thumbs="" style={{ display: 'inline-flex', gap: '0.125rem' }}>
      {thumb(1)}
      {thumb(-1)}
    </span>
  );
  const noted = rating === -1 && feedback.note && !noteOpen ? feedback.note : null;
  const below =
    noteOpen || noted || failed ? (
      <div data-answer-feedback="" style={{ display: 'grid', gap: 'var(--tp-sp-1)', paddingInline: 'var(--tp-sp-2)', paddingBlockEnd: 'var(--tp-sp-1-5)', background: 'var(--tp-surface-2)' }}>
        {noteOpen && (
          <input
            type="text"
            data-testid="assistant-feedback-note"
            autoFocus
            dir="auto"
            value={draft}
            maxLength={NOTE_MAX}
            placeholder={tr('ws.owner.assistant.message.feedback.notePlaceholder')}
            aria-label={tr('ws.owner.assistant.message.feedback.notePlaceholder')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setNoteOpen(false);
                if (draft.trim() !== '') send(-1, draft, true);
              } else if (e.key === 'Escape') {
                // Closes the field only: not the drawer around it, and the rating stays.
                e.preventDefault();
                e.stopPropagation();
                setNoteOpen(false);
              }
            }}
            style={{ ...inputStyle, minBlockSize: '2rem', paddingBlock: '0.3rem', fontSize: 'var(--tp-fs-sm)' }}
          />
        )}
        {noted && (
          <p data-answer-feedback-noted="" title={noted} style={feedbackLine}>
            {tr('ws.owner.assistant.message.feedback.noted', { note: `⁨${shortNote(noted)}⁩` })}
          </p>
        )}
        {failed && (
          <p data-answer-feedback-failed="" role="status" style={feedbackLine}>
            {tr('ws.owner.assistant.message.feedback.failed')}
          </p>
        )}
      </div>
    ) : null;
  return { buttons, below };
}

/**
 * One button per page the answer names and the reader may open. The router is the judge of what a
 * page is; without one (a unit test that mounts none) there are no buttons.
 */
function PageLinks({ text, onNavigate }: { text: string; onNavigate?: () => void }) {
  const { tr } = useLocale();
  const router = useRouter({ warn: false });
  const opens = useOpensPage();
  const routes = useMemo(() => {
    if (!router) return [];
    const byPath = router.routesByPath as Record<string, unknown>;
    return routesIn(text, (path) => (path in byPath || `${path}/` in byPath) && opens(path));
  }, [router, text, opens]);
  if (!router || routes.length === 0) return null;
  return (
    <div data-page-links="" style={{ display: 'flex', gap: 'var(--tp-sp-1)', flexWrap: 'wrap' }}>
      {routes.map((path) => {
        const item = navItemFor(path);
        return (
          <Button
            key={path}
            kind="ghost"
            size="sm"
            icon={item?.icon ?? 'arrowUpRight'}
            title={path}
            onClick={() => {
              void router.navigate({ to: path });
              onNavigate?.();
            }}
          >
            {item ? tr('ws.owner.assistant.message.goTo', { page: tr(`ws.shell.nav.${item.labelKey}`) }) : tr('ws.owner.assistant.message.goTo', { page: `⁨${path}⁩` })}
          </Button>
        );
      })}
    </div>
  );
}

export function Message(props: MessageProps) {
  const { tr } = useLocale();
  const opens = useOpensPage();
  const { role, text, tools = [], gate, usage, streaming, stopped, error, turnOn = [], onTurnOn, compact } = props;
  const outcome: OutcomeView = props.outcome ?? (error ? { kind: 'error', code: error.code } : stopped ? { kind: 'stopped' } : { kind: 'ok' });
  const finished = outcome.kind === 'ok';
  // The last re-check of this message; forgotten when the row changes.
  const [recheck, setRecheck] = useState<RecheckResult | null>(null);
  useEffect(() => setRecheck(null), [props.messageId]);
  const [copied, setCopied] = useState(false);
  const [details, setDetails] = useState(false);
  const rateable = !!props.onRate && !streaming && finished && !!props.messageId && !props.fromJob;
  const thumbs = useThumbs(props.messageId, rateable ? props.feedback : null, props.onRate);

  if (role === 'user') {
    return (
      <div data-message-role="user" style={{ display: 'grid', gap: '0.15rem', justifyItems: 'end', marginInlineStart: compact ? 'var(--tp-sp-4)' : '25%' }}>
        <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', fontWeight: 600 }}>{tr('ws.owner.assistant.message.you')}</span>
        <div
          style={{
            background: 'var(--tp-accent)',
            color: 'var(--tp-accent-contrast)',
            borderRadius: 'calc(var(--tp-radius-panel) + 4px)',
            borderEndEndRadius: 'var(--tp-radius-sm)',
            paddingBlock: 'var(--tp-sp-2)',
            paddingInline: 'var(--tp-sp-3)',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            lineHeight: 1.5,
          }}
        >
          <bdi>{text}</bdi>
        </div>
      </div>
    );
  }

  const unverified = gate?.unverified?.map((u) => u.raw) ?? [];
  const unverifiedCount = unverified.length;
  const pendingTools = tools.filter((t) => t.pending);
  const changedRaws = recheck ? rawsForValues(text, recheck.changed.map((c) => c.value_then)) : [];
  const canRecheck = !streaming && finished && !!props.messageId && hasRecheckableTools(tools);
  // A pin lives on Analytics, so only who opens that page may make one (assistant_pin_component).
  const canPin = opens('/analytics') && !streaming && finished && !!props.messageId && !!props.question && !props.fromJob && hasPinnableTools(tools);
  const billed = !!usage && totalTokens(usage) > 0;
  const hasDetails = !streaming && (tools.length > 0 || billed);
  const costText = billed ? `⁨${formatUsd(usage!.cost_micros ?? priceFor({ model: usage!.model ?? '', ...usage! }, props.pricing, props.fallbackMicrosPerMtok ?? 0))}⁩` : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* no clipboard in this window: nothing to say */
    }
  };
  // What it read and what it cost: "Read n · $x" at the end of the answer's
  // button row opens a floating box (Sait, 2026-10-20), like the info tips but
  // one you can work in: each row's "Open" goes to the page with the figures.
  const detailsButton = hasDetails ? (
    <span data-testid="assistant-details" style={{ marginInlineStart: 'auto', display: 'inline-flex' }}>
      <ToolbarPopover
        open={details}
        onOpenChange={setDetails}
        side="above"
        align="end"
        portal
        title={tr('ws.owner.assistant.message.detailsTitle')}
        panelLabel={tr('ws.owner.assistant.message.detailsTitle')}
        label={
          <>
            <Icon name="layers" size={14} />
            {tr('ws.owner.assistant.message.readShort', { n: `⁨${tools.length}⁩` })}
            {costText && (
              <span style={{ paddingInline: 'var(--tp-sp-1-5)', borderRadius: 'var(--tp-radius-pill)', background: 'var(--tp-surface-3)', color: 'var(--tp-fg)', fontSize: 'var(--tp-fs-xs)', fontWeight: 600, lineHeight: 1.6 }}>{costText}</span>
            )}
          </>
        }
        triggerStyle={{
          minBlockSize: '2rem',
          paddingInline: 'var(--tp-sp-3)',
          gap: 'var(--tp-sp-1-5)',
          border: '1px solid var(--tp-border-strong)',
          borderRadius: 'var(--tp-radius-pill)',
          background: details ? 'var(--tp-accent-soft)' : 'var(--tp-surface)',
          color: 'var(--tp-fg)',
          fontSize: 'var(--tp-fs-sm)',
          fontWeight: 600,
        }}
      >
        <div data-answer-details="" style={{ display: 'grid', gap: 'var(--tp-sp-3)', minInlineSize: 'min(22rem, 80vw)' }}>
          <header style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0, flex: 1, fontSize: 'var(--tp-fs-md)', fontWeight: 700 }}>{tr('ws.owner.assistant.sources.title')}</h3>
            <span style={{ paddingInline: 'var(--tp-sp-2)', borderRadius: 'var(--tp-radius-pill)', background: 'var(--tp-accent-soft)', color: 'var(--tp-accent-active)', fontSize: 'var(--tp-fs-xs)', fontWeight: 700, lineHeight: 1.8 }}>
              {tr('ws.owner.assistant.message.readShort', { n: `⁨${tools.length}⁩` })}
            </span>
            {costText && (
              <span style={{ paddingInline: 'var(--tp-sp-2)', borderRadius: 'var(--tp-radius-pill)', background: 'var(--tp-surface-3)', fontSize: 'var(--tp-fs-xs)', fontWeight: 700, lineHeight: 1.8 }}>{costText}</span>
            )}
          </header>
          {tools.length > 0 ? (
            <SourcesBox
              items={tools}
              scopes={props.scopes}
              onNavigate={() => {
                setDetails(false);
                props.onNavigate?.();
              }}
            />
          ) : (
            <p style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.sources.none')}</p>
          )}
          {billed && (
            <section style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', borderBlockStart: '1px solid var(--tp-border)', paddingBlockStart: 'var(--tp-sp-3)' }}>
              <h4 style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', fontWeight: 700, color: 'var(--tp-muted-fg)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{tr('ws.owner.assistant.sources.cost')}</h4>
              <UsageMeter
                compact
                hideLabels
                slots={[{ label: 'thisMessage', tokens: usage!, costMicros: usage!.cost_micros ?? null, model: usage!.model ?? null, calls: usage!.calls ?? null }]}
                pricing={props.pricing}
                fallbackMicrosPerMtok={props.fallbackMicrosPerMtok ?? 0}
              />
            </section>
          )}
        </div>
      </ToolbarPopover>
    </span>
  ) : null;
  const showFooter = !streaming && text !== '';

  return (
    <div data-message-role="assistant" style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
      <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', fontWeight: 600, display: 'flex', gap: 'var(--tp-sp-1)', alignItems: 'center' }}>
        {tr('ws.owner.assistant.message.assistant')}
        {props.fromJob && <span style={{ fontWeight: 400 }}>· {tr('ws.owner.assistant.sources.job')}</span>}
        {streaming && <Spinner size="xs" />}
      </span>

      {/* Tool rows while the answer is being read: the pending ones, in words. */}
      {streaming && pendingTools.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.15rem', fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>
          {pendingToolScopes(pendingTools.map((t) => t.name)).map((scope) => (
            <li key={scope ?? 'any'} style={{ display: 'flex', gap: 'var(--tp-sp-1)', alignItems: 'center' }}>
              <Spinner size="xs" />
              <span>{scope ? tr('ws.owner.assistant.message.toolReading', { scope: scopeLabel(tr, scope) }) : tr('ws.owner.assistant.message.toolReadingAny')}</span>
            </li>
          ))}
        </ul>
      )}

      {/* The answer sits on the brightest surface with a visible edge: bare
          text on the page ground read as faint grey-on-grey (owner call
          2026-09-22). What it read, the meter and the controls stay outside
          it — they are about the answer, not the answer. */}
      {(text !== '' || streaming || unverifiedCount > 0) && (
        <div
          data-answer-bubble=""
          style={{
            display: 'grid',
            background: 'var(--tp-surface)',
            color: 'var(--tp-fg)',
            border: '1px solid var(--tp-border-strong, var(--tp-border))',
            borderRadius: 'calc(var(--tp-radius-panel) + 4px)',
            boxShadow: 'var(--tp-shadow-raised)',
            overflow: 'hidden',
            minInlineSize: 0,
          }}
        >
          <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', paddingBlock: 'var(--tp-sp-4)', paddingInline: 'calc(var(--tp-sp-4) + 2px)', lineHeight: 1.55 }}>
          {text !== '' ? (
            <AssistantText text={text} unverified={unverified} changed={changedRaws} />
          ) : streaming ? (
            <p style={{ color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>{tr('ws.owner.assistant.message.reading')}</p>
          ) : null}

          {unverifiedCount > 0 && (
            <p data-unverified-footnote="" style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', borderInlineStart: '2px dotted var(--tp-warn-fg, currentColor)', paddingInlineStart: 'var(--tp-sp-2)' }}>
              {unverifiedCount === 1
                ? tr('ws.owner.assistant.message.unverifiedFootnoteOne')
                : tr('ws.owner.assistant.message.unverifiedFootnote', { n: `⁨${unverifiedCount}⁩` })}
              {gate?.retried && <> {tr('ws.owner.assistant.message.gateRetried')}</>}
            </p>
          )}

          </div>
          {showFooter && (
            <div
              data-answer-actions=""
              style={{ display: 'flex', gap: 'var(--tp-sp-1)', flexWrap: 'wrap', alignItems: 'center', background: 'var(--tp-surface-2)', borderBlockStart: '1px solid var(--tp-border)', paddingBlock: 'var(--tp-sp-1-5)', paddingInline: 'var(--tp-sp-2)' }}
            >
              <PageLinks text={text} onNavigate={props.onNavigate} />
              {canRecheck && <RecheckControl messageId={props.messageId!} result={recheck} onResult={setRecheck} />}
              {canPin && <PinControl question={props.question!} tools={tools} scopes={props.scopes} />}
              <Button size="sm" kind="ghost" icon={copied ? 'check' : 'fileText'} onClick={() => void copy()}>
                {tr(copied ? 'ws.owner.assistant.message.copied' : 'ws.owner.assistant.message.copy')}
              </Button>
              {thumbs.buttons}
              {detailsButton}
            </div>
          )}
          {showFooter && thumbs.below}
        </div>
      )}
      {!showFooter && detailsButton && <div style={{ display: 'flex' }}>{detailsButton}</div>}

      {!streaming && outcome.kind === 'stopped' && (
        <p data-turn-outcome="stopped" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
          {tr('ws.owner.assistant.composer.stopped')}
        </p>
      )}
      {!streaming && outcome.kind === 'cut_short' && (
        <p data-turn-outcome="cut_short" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
          {tr('ws.owner.assistant.message.outcome.cutShort')}
        </p>
      )}
      {!streaming && outcome.kind === 'refused' && (
        <p data-turn-outcome="refused" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>
          {tr('ws.owner.assistant.message.outcome.refused')}
        </p>
      )}

      {outcome.kind === 'error' && (
        <div data-turn-outcome="error" style={{ display: 'grid', gap: 'var(--tp-sp-1)', justifyItems: 'start' }}>
          <p role="alert" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-danger-fg)' }}>
            {/* A job's failed message (the server writes one, 2026-11-12) is worded for a job: its time-out is not the chat's 50 seconds. */}
            {props.fromJob ? tr(jobErrorKey(outcome.code)) : tr(`ws.owner.assistant.message.errors.${errorSentenceKey(outcome.code)}`)}
          </p>
          {props.onAskAgain && canAskAgain(outcome.code) && (
            <Button kind="soft" size="sm" icon="refresh" onClick={props.onAskAgain} disabled={props.askAgainDisabled} title={tr('ws.owner.assistant.message.askAgainHint')}>
              {tr('ws.owner.assistant.message.askAgain')}
            </Button>
          )}
        </div>
      )}

      {turnOn.length > 0 && onTurnOn && (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-1)', justifyItems: 'start' }}>
          <div style={{ display: 'flex', gap: 'var(--tp-sp-1)', flexWrap: 'wrap' }}>
            {turnOn.map((scope) => (
              <Button key={scope} kind="soft" size="sm" icon="check" busy={props.turningOn} onClick={() => onTurnOn(scope)}>
                {tr('ws.owner.assistant.scopes.turnOn', { scope: scopeLabel(tr, scope) })}
              </Button>
            ))}
          </div>
          <p style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr('ws.owner.assistant.scopes.turnOnHint')}</p>
        </div>
      )}
    </div>
  );
}
