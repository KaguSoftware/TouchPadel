/**
 * Spec §07 presentational components shared by every workspace: async
 * states, tables, status indicators, headline figures, governance prompts,
 * search, pagination, bilingual editing. Pure presentation — permissions
 * arrive as props, money/time/stock arrive formatted or as server figures.
 *
 * Inline styles with logical properties only; interaction states via the
 * class hooks in GlobalStyles.
 */
import { Fragment, createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { UseQueryResult } from '@tanstack/react-query';
import { formatIQD, formatNumber, formatPercent, type MessageKey } from '@touch/i18n';
import { useLocale } from '../lib/i18n';
import type { StaffRole } from '../lib/auth';
import { Button, ErrorText, Field, Modal, REASON_CODES, Select, Skeleton, Spinner, card, inputStyle, type ReasonCode } from './ui';
import { Icon, type IconName } from './icons';
import { BilingualFields } from './inputs';
import { DateRangePicker } from './DateRangePicker';
import { PIN_MAX, PIN_MIN } from '../lib/pinRules';

// ---------------------------------------------------------------------------
// Page structure
// ---------------------------------------------------------------------------

/**
 * The family of the page being shown (components/FamilyTabs.tsx): the rail
 * row's name, the tab's name and the tab strip. The shell hands it down so
 * every PageHeader in a family reads the same way, family small above, page as
 * the title, tabs under it, without the page placing anything. Null outside
 * the shell (tests, the gallery) and on a page that stands alone.
 */
export interface PageFamily {
  eyebrow: string;
  title: string;
  tabs: ReactNode;
  /** The same strip as a segmented control, for a page that places it at the end of its own filter line. */
  segTabs?: ReactNode;
}
export const PageFamilyContext = createContext<PageFamily | null>(null);

export function PageHeader({
  title,
  titleAfter,
  subtitle,
  actions,
  eyebrow,
  children,
  style,
  ownTitle,
  tabsInPage,
}: {
  title: string;
  /**
   * Sits on the title's own line, beside the heading rather than out in
   * `actions` at the far end of the header. For the control that belongs TO
   * the title — a refresh of what this page shows — where the eye already is.
   */
  titleAfter?: ReactNode;
  subtitle?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  style?: CSSProperties;
  /**
   * A view inside a tab's page that is not the tab itself (a scanned receipt
   * opened on Goods in): it keeps its own title and shows no family tabs.
   */
  ownTitle?: boolean;
  /** The page draws the family tabs itself (`PageFamily.segTabs`, at the end of its filter line), so the header leaves them out. */
  tabsInPage?: boolean;
}) {
  const inFamily = useContext(PageFamilyContext);
  const family = ownTitle ? null : inFamily;
  if (family) {
    title = family.title;
    eyebrow = family.eyebrow;
  }
  return (
    <header
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '0.75rem',
        marginBlockEnd: '1rem',
        ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div style={{ minInlineSize: 0 }}>
          {eyebrow && (
            <p style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600, marginBlockEnd: '0.2rem' }}>
              {eyebrow}
            </p>
          )}
          {titleAfter ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: 'var(--tp-fs-2xl)', fontWeight: 700, color: 'var(--tp-heading)' }}>{title}</h1>
              {titleAfter}
            </div>
          ) : (
            <h1 style={{ fontSize: 'var(--tp-fs-2xl)', fontWeight: 700, color: 'var(--tp-heading)' }}>{title}</h1>
          )}
          {subtitle && (
            <p style={{ color: 'var(--tp-muted-fg)', marginBlockStart: '0.2rem', maxInlineSize: '70ch' }}>{subtitle}</p>
          )}
        </div>
        {actions && <div className="tp-page-actions" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>{actions}</div>}
      </div>
      {!tabsInPage && family?.tabs}
      {children}
    </header>
  );
}

/** A horizontal control strip: filters, view switches, search. */
export function Toolbar({ children, style, end }: { children?: ReactNode; end?: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.5rem',
        flexWrap: 'wrap',
        marginBlockEnd: '0.9rem',
        ...style,
      }}
    >
      {children}
      {end && <div style={{ marginInlineStart: 'auto', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>{end}</div>}
    </div>
  );
}

/**
 * Whether a surface sits inside a Panel's body (a nested Panel reads it). A
 * DataTable used to drop its border here; since 2026-10-19 every table keeps
 * its own edge (Sait).
 */
const InPanel = createContext(false);

/**
 * Set by a dialog that holds one self-contained Panel (the customer record's
 * cards open their sections this way). The outermost Panel inside then drops
 * its own title and edge: the dialog's header already names it, and a bordered
 * panel inside a dialog read as a card inside a card. Its actions stay, on the
 * end edge.
 */
export const InSectionDialog = createContext(false);

/** A grouped section with an optional title row. Use sparingly: most content needs no container. */
export function Panel({
  title,
  titleEnd,
  actions,
  children,
  muted,
  padded = true,
  fill,
  level = 2,
  band = 'card',
  className,
  bodyClassName,
  style,
  'data-testid': testId,
}: {
  title?: ReactNode;
  /** Beside the title, outside the heading (an info tip), so the heading's name stays the title alone. */
  titleEnd?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  muted?: boolean;
  padded?: boolean;
  /**
   * Hand the panel the height it was given, and its body on to the one thing
   * inside. A panel is otherwise as tall as its contents — right for a form,
   * wrong for a log that owns a column of the page: a three-row table left the
   * rest of that column as bare page background.
   */
  fill?: boolean;
  /** For the grid hooks in GlobalStyles — spanning a row needs a media query. */
  className?: string;
  /** On the padded body, not the section: `tp-cq` makes it the container the
      field rows inside measure themselves against. */
  bodyClassName?: string;
  /**
   * Heading rank. A Panel nested inside another Panel — or inside a section
   * that already owns the h2 — must not emit a second h2 at the same depth,
   * or heading navigation reads the page as a flat list of equals.
   */
  level?: 2 | 3 | 4;
  /**
   * 'group' for a panel that holds other panels (the overview's Breakdown):
   * its band is --tp-group-head, Touch Blue in both modes, and frames the
   * coloured cards under it instead of reading as one more of them.
   */
  band?: 'card' | 'group';
  style?: CSSProperties;
  'data-testid'?: string;
}) {
  const Heading = `h${level}` as 'h2' | 'h3' | 'h4';
  const inDialog = useContext(InSectionDialog);
  const nested = useContext(InPanel);
  const flat = inDialog && !nested;
  const shownTitle = flat ? undefined : title;
  return (
    <section
      data-testid={testId}
      className={flat ? className : ['tp-panel-framed', className].filter(Boolean).join(' ')}
      style={{
        background: flat ? 'transparent' : muted ? 'var(--tp-surface-2)' : 'var(--tp-panel-body)',
        border: flat ? undefined : '1px solid var(--tp-panel-edge)',
        borderRadius: 'var(--tp-radius-panel)',
        // A flat panel has no card edge to round off, and clipping would cut
        // button borders and focus rings at its edge.
        overflow: flat ? 'visible' : 'hidden',
        ...(fill ? { display: 'flex', flexDirection: 'column', minBlockSize: 0 } : null),
        ...style,
      }}
    >
      {(shownTitle || actions) && (
        <div
          // The title band: Touch Blue on paper, navy in blue mode (Sait,
          // 2026-10-21). `tp-band` gives it the blue palette on paper for its
          // actions (theme.ts), so a close button or a badge reads on it. A flat
          // panel inside a dialog has no band: the dialog's header frames it.
          // A group band is Touch Blue in both modes, so it takes the blue
          // palette (`tp-blue`, a no-op in blue mode) for its pager buttons.
          className={flat ? undefined : band === 'group' ? 'tp-blue' : 'tp-band'}
          style={{
            background: flat ? undefined : band === 'group' ? 'var(--tp-group-head)' : 'var(--tp-panel-head)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: shownTitle ? 'space-between' : 'flex-end',
            gap: '0.75rem',
            paddingBlock: flat ? '0 0.6rem' : '0.6rem',
            paddingInline: flat ? 0 : '0.85rem',
            borderBlockEnd: flat ? undefined : '1px solid var(--tp-border)',
            // Every band as tall as the tallest usual one, a band holding a
            // default-size button (.tp-btn, 2.25rem) plus its padding and
            // rule, so a card with no actions lines up with its neighbours
            // (owner, 2026-10-18).
            minBlockSize: flat ? undefined : 'calc(2.25rem + 1.2rem + 1px)',
          }}
        >
          {shownTitle &&
            (() => {
              const heading = <Heading style={{ fontSize: 'var(--tp-fs-md)', fontWeight: 700, color: flat ? undefined : band === 'group' ? 'var(--tp-group-head-fg)' : 'var(--tp-panel-head-fg)' }}>{shownTitle}</Heading>;
              // Wrapped only when something sits beside it, so every other
              // band keeps its heading as a direct child.
              return titleEnd ? (
                <div className={flat ? undefined : 'tp-band-title'} style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-1)', minInlineSize: 0, color: flat ? undefined : band === 'group' ? 'var(--tp-group-head-fg)' : 'var(--tp-panel-head-fg)' }}>
                  {heading}
                  {titleEnd}
                </div>
              ) : (
                heading
              );
            })()}
          {actions && <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>{actions}</div>}
        </div>
      )}
      <div
        className={bodyClassName}
        style={{
          ...(padded ? { paddingBlock: flat ? '0 0.25rem' : '0.75rem', paddingInline: flat ? 0 : '0.85rem' } : null),
          ...(fill ? { flex: 1, minBlockSize: 0, display: 'flex', flexDirection: 'column' } : null),
        }}
      >
        <InPanel.Provider value={true}>{children}</InPanel.Provider>
      </div>
    </section>
  );
}

/** Keyboard hint chip. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      style={{
        display: 'inline-block',
        fontFamily: 'var(--tp-font-numeric)',
        fontSize: 'var(--tp-fs-xs)',
        lineHeight: 1,
        paddingBlock: '0.2rem',
        paddingInline: '0.35rem',
        border: '1px solid var(--tp-border-strong)',
        borderBlockEndWidth: '2px',
        borderRadius: 'var(--tp-radius-sm)',
        background: 'var(--tp-surface-2)',
        color: 'var(--tp-muted-fg)',
      }}
    >
      {children}
    </kbd>
  );
}

// ---------------------------------------------------------------------------
// Async states (spec R6)
// ---------------------------------------------------------------------------

export type AsyncStatus = 'loading' | 'ready' | 'empty' | 'error';

/** Derive the four-state status from a query and an emptiness predicate. */
export function asyncStatus<T>(q: UseQueryResult<T>, isEmpty: (data: T) => boolean): AsyncStatus {
  if (q.isError && q.data === undefined) return 'error';
  if (q.data === undefined) return 'loading';
  return isEmpty(q.data) ? 'empty' : 'ready';
}

/**
 * Which kind of nothing (rulebook 9.2). "Nothing here yet" told a manager whose
 * filter matched no rows that the system was empty and offered no way back —
 * the sentence a user saw depended on which component won the race, not on what
 * had actually happened.
 */
export type EmptyKind = 'initial' | 'filtered' | 'nothingToDo';

export function AsyncStateWrapper({
  status,
  onRetry,
  emptyContent,
  errorContent,
  error,
  skeleton,
  children,
  compact,
  kind,
  onClearFilters,
}: {
  status: AsyncStatus;
  onRetry?: () => void;
  emptyContent?: ReactNode;
  errorContent?: ReactNode;
  error?: unknown;
  skeleton?: ReactNode;
  children: ReactNode;
  compact?: boolean;
  /** Passed straight to the default EmptyState; ignored when `emptyContent` is given. */
  kind?: EmptyKind;
  /** The way back out of a filter that matched nothing. Only used at kind='filtered'. */
  onClearFilters?: () => void;
}) {
  const { tr } = useLocale();
  if (status === 'loading') {
    return (
      <>
        {/*
          Skeleton is aria-hidden, so between the click and the data a
          screen-reader user got silence. The live region is a SIBLING and not
          a wrapper on purpose: this branch renders straight into whatever grid
          or flex column the caller owns, and .tp-sr-only is absolutely
          positioned, so it announces without claiming a track.
        */}
        <span role="status" className="tp-sr-only">
          {tr('common.loading')}
        </span>
        {skeleton ?? <Skeleton lines={compact ? 2 : 5} />}
      </>
    );
  }
  if (status === 'error') {
    return (
      <div role="alert" style={{ ...card, display: 'grid', gap: '0.5rem', justifyItems: 'start' }}>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', color: 'var(--tp-danger-fg)', fontWeight: 600 }}>
          <Icon name="alert" /> {tr('ws.kit.async.error')}
        </div>
        {errorContent ?? (error ? <ErrorText error={error} style={{ marginBlock: 0 }} /> : null)}
        <p style={{ color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>{tr('ws.kit.async.offlineHint')}</p>
        {onRetry && (
          <Button icon="refresh" onClick={onRetry}>
            {tr('ws.kit.async.retry')}
          </Button>
        )}
      </div>
    );
  }
  if (status === 'empty')
    return <>{emptyContent ?? <EmptyState kind={kind} onClearFilters={onClearFilters} compact={compact} />}</>;
  return <>{children}</>;
}

const EMPTY_ICON: Record<EmptyKind, IconName> = {
  initial: 'layers',
  filtered: 'search',
  nothingToDo: 'checkCircle',
};

/**
 * Empty states teach the next action rather than saying "nothing here".
 *
 * The grey circle chip this used to draw around the icon is PRODUCT.md's stated
 * anti-reference word for word ("white cards on grey with an icon, a heading and
 * a paragraph each"), and it was the most-seen composition in the product. The
 * icon now sits inline with the title at the title's own optical weight, so it
 * reads as part of the sentence rather than as a decorated placeholder.
 */
export function EmptyState({
  icon,
  title,
  kind = 'initial',
  body,
  action,
  onClearFilters,
  titleAs: Heading = 'h2',
  compact,
  style,
}: {
  icon?: IconName;
  /** Overrides the sentence `kind` would choose. */
  title?: string;
  kind?: EmptyKind;
  body?: ReactNode;
  action?: ReactNode;
  /** Rendered as the primary way out when `kind='filtered'`. */
  onClearFilters?: () => void;
  /** A styled <p> here made heading navigation skip every empty state in the app. */
  titleAs?: 'h2' | 'h3' | 'h4';
  compact?: boolean;
  style?: CSSProperties;
}) {
  const { tr } = useLocale();
  const sentence =
    title ??
    (kind === 'filtered'
      ? tr('ws.kit.empty.filtered')
      : kind === 'nothingToDo'
        ? tr('ws.kit.empty.nothingToDo')
        : tr('ws.kit.async.empty'));
  const clear = kind === 'filtered' && onClearFilters ? onClearFilters : undefined;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        gap: 'var(--tp-sp-2)',
        paddingBlock: compact ? 'var(--tp-sp-5)' : 'var(--tp-sp-6)',
        paddingInline: 'var(--tp-sp-4)',
        border: '1px dashed var(--tp-border-strong)',
        borderRadius: 'var(--tp-radius-panel)',
        color: 'var(--tp-muted-fg)',
        ...style,
      }}
    >
      <Heading
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 'var(--tp-sp-2)',
          color: 'var(--tp-fg)',
          fontSize: compact ? 'var(--tp-fs-md)' : 'var(--tp-fs-lg)',
          fontWeight: 600,
        }}
      >
        <Icon name={icon ?? EMPTY_ICON[kind]} size={compact ? 16 : 18} />
        {sentence}
      </Heading>
      {body && <p style={{ maxInlineSize: '46ch', fontSize: 'var(--tp-fs-sm)' }}>{body}</p>}
      {(action || clear) && (
        <div style={{ marginBlockStart: 'var(--tp-sp-1-5)', display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap', justifyContent: 'center' }}>
          {clear && (
            <Button size="sm" icon="x" onClick={clear}>
              {tr('ws.kit.empty.clearFilters')}
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Status indicators (spec: seven booking statuses, all handled; labelled, never colour-only)
// ---------------------------------------------------------------------------

/**
 * `live` is the one SOLID tone: Padel Green with brand-blue ink, for what is
 * here and now (a guest who has arrived). Every other tone is a soft tint, so
 * paid / ready / completed stay quiet and an arrival stands out (2026-10-17).
 */
export type Tone = 'neutral' | 'accent' | 'success' | 'live' | 'warn' | 'danger' | 'info';

const TONE_STYLE: Record<Tone, { bg: string; fg: string; dot: string }> = {
  neutral: { bg: 'var(--tp-neutral-soft)', fg: 'var(--tp-neutral-fg)', dot: 'var(--tp-muted-fg)' },
  accent: { bg: 'var(--tp-accent-soft)', fg: 'var(--tp-accent-soft-fg)', dot: 'var(--tp-accent)' },
  success: { bg: 'var(--tp-success-soft)', fg: 'var(--tp-success-fg)', dot: 'var(--tp-success)' },
  live: { bg: 'var(--tp-accent-2)', fg: 'var(--tp-accent-2-contrast)', dot: 'var(--tp-accent-2-contrast)' },
  warn: { bg: 'var(--tp-warn-soft)', fg: 'var(--tp-warn-fg)', dot: 'var(--tp-warn)' },
  danger: { bg: 'var(--tp-danger-soft)', fg: 'var(--tp-danger-fg)', dot: 'var(--tp-danger)' },
  info: { bg: 'var(--tp-info-soft)', fg: 'var(--tp-info-fg)', dot: 'var(--tp-accent)' },
};

export function StatusBadge({
  tone = 'neutral',
  label,
  dot = true,
  size = 'md',
  icon,
  style,
  title,
}: {
  tone?: Tone;
  label: string;
  dot?: boolean;
  size?: 'sm' | 'md';
  icon?: IconName;
  style?: CSSProperties;
  title?: string;
}) {
  const t = TONE_STYLE[tone];
  return (
    <span
      className="tp-status-badge"
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.35rem',
        background: t.bg,
        color: t.fg,
        borderRadius: 'var(--tp-radius-pill)',
        /* The label below sets line-height 1 so the glyphs can be centred,
           which takes 0.3em off the content box the 1.3 used to give it.
           Padding gives it back, so the pill keeps the height it has had
           everywhere it is already placed and only the text moves. */
        paddingBlock: size === 'sm' ? 'calc(0.1rem + 0.15em)' : 'calc(0.2rem + 0.15em)',
        paddingInline: size === 'sm' ? '0.45rem' : '0.6rem',
        fontSize: size === 'sm' ? 'var(--tp-fs-xs)' : 'var(--tp-fs-sm)',
        fontWeight: 600,
        lineHeight: 1.3,
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {/* The label's capitals sit above the middle of its line box (the font
          reserves room below for descenders), so a mark centred on the box rode
          about a pixel under the middle of the letters. 0.08em lifts it onto
          the middle of the capitals. */}
      {icon ? (
        <span aria-hidden="true" style={{ display: 'inline-flex', position: 'relative', insetBlockStart: '-0.08em' }}>
          <Icon name={icon} size={size === 'sm' ? 12 : 14} />
        </span>
      ) : dot ? (
        <span aria-hidden="true" style={{ inlineSize: '0.45rem', blockSize: '0.45rem', borderRadius: '50%', background: t.dot, position: 'relative', insetBlockStart: '-0.08em' }} />
      ) : null}
      {/* The label is a SPAN, not a bare text node, and it carries the
          line-height. A bare text node inside this inline-flex forms an
          anonymous inline box sized by the FONT's metrics — ascent and descent
          — not by the 1.3 above. Those metrics are asymmetric (the descent
          reserves room for a 'g' the word "Owner" does not have), so the
          symmetric padding-block was centring a box that was not where the
          glyphs sat, and every text-only pill — the rail's role, "You",
          "Hidden", "Off" — rode a hair high inside it. An explicit flex item
          at line-height 1 is a box the flex centring can put in the middle. */}
      <span style={{ lineHeight: 1 }}>{label}</span>
    </span>
  );
}

export type BookingStatus = 'pending' | 'confirmed' | 'arrived' | 'completed' | 'cancelled' | 'no_show' | 'expired';
const BOOKING_TONE: Record<BookingStatus, Tone> = {
  pending: 'warn',
  confirmed: 'accent',
  // Here now: the solid green, the one status that is (owner, 2026-10-17).
  arrived: 'live',
  // Played and done: green, like arrived (owner, 2026-10-14). It was neutral grey.
  completed: 'success',
  // Cancelled amber and no-show red, matching the customer record's count tiles
  // (owner, 2026-10-15, swapped from the day before).
  cancelled: 'warn',
  no_show: 'danger',
  expired: 'neutral',
};
export function BookingStatusIndicator({ status, size }: { status: BookingStatus | string; size?: 'sm' | 'md' }) {
  const { tr } = useLocale();
  const known = (Object.keys(BOOKING_TONE) as BookingStatus[]).includes(status as BookingStatus);
  const s = (known ? status : 'expired') as BookingStatus;
  return <StatusBadge tone={BOOKING_TONE[s]} label={known ? tr(`ws.kit.bookingStatus.${s}`) : status} size={size} />;
}

export type PaymentStatus = 'unpaid' | 'partial' | 'paid' | 'refunded' | 'unknown';
const PAYMENT_TONE: Record<PaymentStatus, Tone> = { unpaid: 'warn', partial: 'info', paid: 'success', refunded: 'neutral', unknown: 'neutral' };
export function PaymentStatusIndicator({ paymentStatus, size }: { paymentStatus: PaymentStatus; size?: 'sm' | 'md' }) {
  const { tr } = useLocale();
  return <StatusBadge tone={PAYMENT_TONE[paymentStatus]} label={tr(`ws.kit.paymentStatus.${paymentStatus}`)} size={size} icon={paymentStatus === 'paid' ? 'check' : undefined} />;
}

export type TabStatus = 'open' | 'awaiting_payment' | 'settled' | 'void';
const TAB_TONE: Record<TabStatus, Tone> = { open: 'accent', awaiting_payment: 'warn', settled: 'success', void: 'danger' };
export function TabStatusIndicator({ status, size }: { status: TabStatus | string; size?: 'sm' | 'md' }) {
  const { tr } = useLocale();
  const known = (Object.keys(TAB_TONE) as TabStatus[]).includes(status as TabStatus);
  const s = (known ? status : 'open') as TabStatus;
  return <StatusBadge tone={TAB_TONE[s]} label={known ? tr(`ws.kit.tabStatus.${s}`) : status} size={size} />;
}

// deposit_exempt (0241): this guest books in the app without paying an online
// deposit first, even when the branch asks for one (app.deposit_mode_for).
// match_ban (0253, open matches R35): banned from open matches at every branch,
// set only by app.set_match_ban. Its label is the ban CODE, never words.
// ban (0449): banned from everything, set only by app.set_customer_ban. Its
// label is the desk's reason, in their words.
export type CustomerFlagType = 'vip' | 'birthday' | 'payment_note' | 'special_request' | 'deposit_exempt' | 'match_ban' | 'ban';
const FLAG_META: Record<CustomerFlagType, { tone: Tone; icon: IconName }> = {
  vip: { tone: 'accent', icon: 'star' },
  birthday: { tone: 'success', icon: 'cake' },
  payment_note: { tone: 'warn', icon: 'banknote' },
  special_request: { tone: 'info', icon: 'note' },
  deposit_exempt: { tone: 'neutral', icon: 'card' },
  match_ban: { tone: 'danger', icon: 'ban' },
  ban: { tone: 'danger', icon: 'ban' },
};
/** The ban codes a match_ban label can carry (R35), each worded in ws.kit.flags.matchBanReason. */
const MATCH_BAN_REASONS = ['conduct', 'no_shows', 'reported', 'other'] as const;
type MatchBanReason = (typeof MATCH_BAN_REASONS)[number];

/**
 * A flag's label as staff read it. A match_ban label is a code (app.set_match_ban
 * stores only the code, R42), so it is translated; an unknown code prints as
 * stored. Every other flag's label is the desk's own words.
 */
export function customerFlagLabel(
  flag: { type: CustomerFlagType | string; label?: string | null },
  tr: (key: MessageKey) => string,
): string | null {
  if (!flag.label) return null;
  if (flag.type === 'match_ban' && (MATCH_BAN_REASONS as readonly string[]).includes(flag.label)) {
    return tr(`ws.kit.flags.matchBanReason.${flag.label as MatchBanReason}`);
  }
  return flag.label;
}

/** Surfaces wherever a customer appears (spec 06.9). */
export function CustomerFlagBadge({ flag, size = 'sm' }: { flag: { type: CustomerFlagType | string; label?: string | null }; size?: 'sm' | 'md' }) {
  const { tr } = useLocale();
  const known = flag.type in FLAG_META;
  const meta = known ? FLAG_META[flag.type as CustomerFlagType] : { tone: 'neutral' as Tone, icon: 'tag' as IconName };
  const base = known ? tr(`ws.kit.flags.${flag.type as CustomerFlagType}`) : flag.type;
  const detail = customerFlagLabel(flag, tr);
  const label = detail ? `${base} · ${detail}` : base;
  return <StatusBadge tone={meta.tone} icon={meta.icon} label={label} size={size} title={label} />;
}

// ---------------------------------------------------------------------------
// Data table (the base under stock, audit and reporting screens)
// ---------------------------------------------------------------------------

export interface Column<T> {
  key: string;
  header: ReactNode;
  render?: (row: T) => ReactNode;
  align?: 'start' | 'end' | 'center';
  width?: string;
  sortable?: boolean;
  /** Number-ish columns get tabular numerals and end alignment by default. */
  numeric?: boolean;
  /**
   * The plain text a truncated cell reveals on hover. Needed whenever `render`
   * is set, because the row value behind a rendered column is rarely a string.
   */
  truncateTitle?: (row: T) => string;
  /**
   * Rulebook 6.11. One long guest name used to widen its column until the whole
   * table scrolled sideways, which rule 6.1 forbids at 1366px; the value now
   * ellipsises and reveals in full on hover.
   */
  truncate?: boolean;
}

export interface SortState {
  key: string;
  dir: 'asc' | 'desc';
}

/**
 * Anything inside a cell that owns its own click. Without this guard the row's
 * onClick fired as well, so a manager switching a promotion off also opened the
 * editor — which is exactly why PromotionsList grew a private stopPropagation
 * wrapper. The guard belongs in the primitive so no screen has to fork one.
 */
const CELL_CONTROL = 'button, a, input, select, textarea, label, [role="switch"]';

function fromCellControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(CELL_CONTROL) !== null;
}

/**
 * A header that sorts is a control, so it must be tabbable and take the focus
 * ring; it was a bare `<th onClick>`, unreachable by keyboard on every report
 * and every admin list. `aria-sort` stays on the <th>, because the state
 * belongs to the column and not to the button that changes it.
 */
const sortHeaderButton: CSSProperties = {
  // Fills the cell: .tp-table th[data-sortable] already paints cursor:pointer
  // across the whole header, so a small button inside it would advertise a
  // target the operator cannot hit — and the focus ring now frames the column.
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--tp-sp-1)',
  inlineSize: '100%',
  background: 'none',
  border: 'none',
  padding: 0,
  margin: 0,
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  textAlign: 'start',
};

type RowBlock<T> = { kind: 'row'; row: T } | { kind: 'group'; key: string; rows: T[] };

/**
 * Split rows into groups, in FIRST-APPEARANCE order.
 *
 * A group takes every row sharing its key, not just adjacent ones, so the
 * combined figure in its header is the whole truth even when the table is
 * sorted by something else. The group lands where its first row was, and rows
 * with a null key stay exactly where they were — so turning grouping on never
 * shuffles the rows that are not grouped.
 */
function buildRowBlocks<T>(rows: readonly T[], groupBy?: (row: T) => string | null): RowBlock<T>[] {
  if (!groupBy) return rows.map((row) => ({ kind: 'row', row }));
  const blocks: RowBlock<T>[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = groupBy(row);
    if (key === null) {
      blocks.push({ kind: 'row', row });
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({ kind: 'group', key, rows: rows.filter((r) => groupBy(r) === key) });
  }
  return blocks;
}

/**
 * The standard "table inside a panel" frame, for a bare `<table className="tp-table">`
 * that is not a DataTable: edge, rounded corners and panel-body ground from the
 * same tokens DataTable uses, so paper, blue and coloured cards restyle it.
 */
export function TableFrame({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div
      className="tp-table-frame"
      style={{
        overflow: 'hidden',
        border: '1px solid var(--tp-table-edge, var(--tp-panel-edge))',
        borderRadius: 'var(--tp-radius-panel)',
        background: 'var(--tp-table-body, var(--tp-panel-body))',
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  onRowClick,
  onRowDrop,
  selectedKey,
  emptyContent,
  dense,
  fill,
  maxBlockSize,
  footer,
  groupBy,
  renderGroupHeader,
  groupColumn,
  'aria-label': ariaLabel,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T, index: number) => string;
  sort?: SortState | null;
  onSort?: (next: SortState) => void;
  onRowClick?: (row: T) => void;
  /**
   * Rows can be dragged: dropping `fromKey` on `toKey` is the caller's to
   * apply. A line shows where it will land. Opt-in; the caller also offers a
   * keyboard way to move a row, since a drag needs a pointer.
   */
  onRowDrop?: (fromKey: string, toKey: string) => void;
  selectedKey?: string | null;
  emptyContent?: ReactNode;
  dense?: boolean;
  /** Take the whole height of a `fill` Panel (or any flex column) and scroll inside it. */
  fill?: boolean;
  /** Scroll inside the table instead of the page. */
  maxBlockSize?: string;
  footer?: ReactNode;
  /**
   * Gather rows under a shared heading. Returning null leaves a row on its own,
   * exactly as an ungrouped table renders it, so a board can group some rows
   * and not others. Opt-in: without this the table renders as it always has.
   */
  groupBy?: (row: T) => string | null;
  /** The heading cell for one group; it spans every column. */
  renderGroupHeader?: (key: string, rows: readonly T[]) => ReactNode;
  /**
   * Instead of a heading row, a leading column with one cell beside each
   * group's rows (the drill's Day column, Sait 2026-10-19). Its content rides
   * down while the group scrolls, and one line separates the groups. Rows with
   * a null group key get an empty cell. Used with `groupBy`.
   */
  groupColumn?: { header: ReactNode; width?: string; render: (key: string, rows: readonly T[]) => ReactNode };
  'aria-label'?: string;
}) {
  const { tr } = useLocale();

  // The vertical scrollbar is drawn, not native (Sait, 2026-10-19): a thin
  // thumb over the rows that runs only between the column header and the
  // total row. The native bar took a strip down the edge, so the header and
  // the total row stopped short of it. The Breakdown cards' list draws its bar
  // the same way. Re-placed on every scroll and whenever the table resizes.
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const footRef = useRef<HTMLTableSectionElement>(null);
  const [bar, setBar] = useState<{ top: number; size: number } | null>(null);
  const placeBar = () => {
    const el = scrollRef.current;
    if (!el) return;
    const head = headRef.current?.offsetHeight ?? 0;
    const foot = footRef.current?.offsetHeight ?? 0;
    // The day column's cell rides down under the header by this much.
    el.style.setProperty('--tp-thead-h', `${head}px`);
    const view = el.clientHeight - head - foot;
    const room = el.scrollHeight - el.clientHeight;
    if (room <= 1 || view <= 0) return setBar((b) => (b ? null : b));
    const size = Math.max(24, (view * view) / (view + room));
    const top = head + (el.scrollTop / room) * (view - size);
    setBar((b) => (b && Math.abs(b.top - top) < 0.5 && Math.abs(b.size - size) < 0.5 ? b : { top, size }));
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    placeBar();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(placeBar);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const dragBar = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || !bar) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startTop = el.scrollTop;
    const view = el.clientHeight - (headRef.current?.offsetHeight ?? 0) - (footRef.current?.offsetHeight ?? 0);
    const ratio = (el.scrollHeight - el.clientHeight) / Math.max(1, view - bar.size);
    const onMove = (m: PointerEvent) => {
      el.scrollTop = startTop + (m.clientY - startY) * ratio;
    };
    const stop = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  };

  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const keys = rows.map((r, i) => rowKey(r, i));
  const dropAt = (key: string): 'before' | 'after' | undefined => {
    if (dragKey === null || overKey !== key || dragKey === key) return undefined;
    return keys.indexOf(dragKey) < keys.indexOf(key) ? 'after' : 'before';
  };
  const endDrag = () => {
    setDragKey(null);
    setOverKey(null);
  };

  const grouping = Boolean(groupBy && groupColumn);
  const span = columns.length + (grouping ? 1 : 0);

  // One row, extracted so a grouped table renders the same markup inside a
  // group as an ungrouped one does at the top level. `lead` is the group
  // column's cell for this row: content on a group's first row, null on the
  // rest (the first row's cell spans them), undefined without a group column.
  const renderRow = (row: T, i: number, lead?: { cell: ReactNode | null; rows: number; start: boolean; end: boolean }) => {
    const key = rowKey(row, i);
    return (
              <tr
                key={key}
                data-group-start={lead?.start ? 'true' : undefined}
                data-group-end={lead?.end ? 'true' : undefined}
                data-clickable={onRowClick ? 'true' : undefined}
                data-selected={selectedKey === key ? 'true' : undefined}
                data-dragging={dragKey === key ? 'true' : undefined}
                data-drop={onRowDrop ? dropAt(key) : undefined}
                draggable={onRowDrop ? true : undefined}
                onDragStart={
                  onRowDrop
                    ? (e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', key);
                        setDragKey(key);
                      }
                    : undefined
                }
                onDragOver={
                  onRowDrop
                    ? (e) => {
                        if (dragKey === null) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (overKey !== key) setOverKey(key);
                      }
                    : undefined
                }
                onDrop={
                  onRowDrop
                    ? (e) => {
                        e.preventDefault();
                        if (dragKey !== null && dragKey !== key) onRowDrop(dragKey, key);
                        endDrag();
                      }
                    : undefined
                }
                onDragEnd={onRowDrop ? endDrag : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={
                  onRowClick
                    ? (e) => {
                        if (fromCellControl(e.target)) return;
                        onRowClick(row);
                      }
                    : undefined
                }
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        // Space on a switch, Enter on a link in a cell: the
                        // control's key, not the row's.
                        if (fromCellControl(e.target)) return;
                        e.preventDefault();
                        onRowClick(row);
                      }
                    : undefined
                }
              >
                {lead && lead.cell !== null && (
                  <td data-group-cell="" rowSpan={lead.rows}>
                    <div className="tp-table-group-cell">{lead.cell}</div>
                  </td>
                )}
                {columns.map((c) => {
                  const raw = (row as Record<string, unknown>)[c.key];
                  const content = c.render ? c.render(row) : String(raw ?? '');
                  // A percentage column width would resolve against the cell
                  // rather than the table and clamp far tighter than asked; only
                  // an absolute width can drive the cap, otherwise a measure.
                  const clamp = c.width && !c.width.includes('%') ? c.width : '24ch';
                  return (
                    <td
                      key={c.key}
                      data-align={c.align ?? (c.numeric ? 'end' : 'start')}
                      style={c.numeric ? { fontFamily: 'var(--tp-font-numeric)', fontVariantNumeric: 'tabular-nums' } : undefined}
                    >
                      {c.truncate ? (
                        <span
                          // Prefer the caller's plain text. Every identifying
                          // column in this app is built with a custom `render`,
                          // and for those `raw` is an object or undefined — so
                          // reading it alone clamped the value with no way to
                          // see it, shipping half of rulebook 6.11.
                          title={
                            c.truncateTitle
                              ? c.truncateTitle(row)
                              : typeof raw === 'string' || typeof raw === 'number'
                                ? String(raw)
                                : undefined
                          }
                          style={{
                            // The clamp sits on an inner block, not on the <td>:
                            // an auto table layout treats max-inline-size on a
                            // cell as a hint, and the column widened anyway.
                            display: 'block',
                            maxInlineSize: clamp,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {content}
                        </span>
                      ) : (
                        content
                      )}
                    </td>
                  );
                })}
              </tr>
    );
  };

  return (
    <div
      className="tp-table-frame"
      style={{
        // Every table has its edge, inside a panel or a dialog too (Sait,
        // 2026-10-19): a panel that drops its own edge in a dialog left the
        // table with no frame at all. A coloured card can hand it its own
        // edge and ground (--tp-table-edge/-body, GlobalStyles).
        border: '1px solid var(--tp-table-edge, var(--tp-panel-edge))',
        borderRadius: 'var(--tp-radius-panel)',
        overflow: 'hidden',
        background: 'var(--tp-table-body, var(--tp-panel-body))',
        ...(fill ? { flex: 1, minBlockSize: 0, display: 'flex', flexDirection: 'column' } : null),
      }}
    >
    <div
      ref={scrollRef}
      className="tp-table-scroll"
      data-inner-scroll={fill || maxBlockSize ? 'true' : undefined}
      onScroll={placeBar}
      style={{
        overflow: 'auto',
        maxBlockSize,
        ...(fill ? { flex: 1, minBlockSize: 0 } : null),
      }}
    >
      <table className="tp-table" data-dense={dense ? 'true' : undefined} aria-label={ariaLabel}>
        <thead ref={headRef}>
          <tr>
            {grouping && <th style={{ inlineSize: groupColumn!.width }}>{groupColumn!.header}</th>}
            {columns.map((c) => {
              const align = c.align ?? (c.numeric ? 'end' : 'start');
              const active = sort?.key === c.key;
              const sortable = Boolean(c.sortable && onSort);
              const inner = (
                <>
                  {c.header}
                  {active && (
                    <Icon
                      name="chevronDown"
                      size={12}
                      label={sort!.dir === 'asc' ? tr('ws.kit.table.sortAsc') : tr('ws.kit.table.sortDesc')}
                      style={{ transform: sort!.dir === 'asc' ? 'rotate(180deg)' : undefined }}
                    />
                  )}
                </>
              );
              return (
                <th
                  key={c.key}
                  data-align={align}
                  data-sortable={sortable ? 'true' : undefined}
                  aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  style={{ inlineSize: c.width }}
                >
                  {sortable ? (
                    <button
                      type="button"
                      style={{
                        ...sortHeaderButton,
                        justifyContent: align === 'end' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start',
                      }}
                      onClick={() => onSort!({ key: c.key, dir: active && sort!.dir === 'asc' ? 'desc' : 'asc' })}
                    >
                      {inner}
                    </button>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>{inner}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={span} style={{ color: 'var(--tp-muted-fg)', textAlign: 'center', paddingBlock: '1.25rem' }}>
                {emptyContent ?? tr('ws.kit.table.noRows')}
              </td>
            </tr>
          )}
          {buildRowBlocks(rows, groupBy).map((block) =>
            grouping ? (
              block.kind === 'group' ? (
                <Fragment key={`g:${block.key}`}>
                  {block.rows.map((row, j) =>
                    renderRow(row, rows.indexOf(row), {
                      cell: j === 0 ? groupColumn!.render(block.key, block.rows) : null,
                      rows: block.rows.length,
                      start: j === 0,
                      end: j === block.rows.length - 1,
                    }),
                  )}
                </Fragment>
              ) : (
                renderRow(block.row, rows.indexOf(block.row), { cell: '', rows: 1, start: true, end: true })
              )
            ) : block.kind === 'group' ? (
              <Fragment key={`g:${block.key}`}>
                {renderGroupHeader && (
                  <tr data-group-header="true">
                    <td colSpan={span} style={{ background: 'var(--tp-surface-2)' }}>
                      {renderGroupHeader(block.key, block.rows)}
                    </td>
                  </tr>
                )}
                {block.rows.map((row) => renderRow(row, rows.indexOf(row)))}
              </Fragment>
            ) : (
              renderRow(block.row, rows.indexOf(block.row))
            ),
          )}
        </tbody>

        {footer && <tfoot ref={footRef}>{footer}</tfoot>}
      </table>
    </div>
      {bar && (
        <div aria-hidden="true" className="tp-table-thumb" onPointerDown={dragBar} style={{ insetBlockStart: `${bar.top}px`, blockSize: `${bar.size}px` }} />
      )}
    </div>
  );
}

export function Pagination({
  page,
  pageCount,
  onChange,
  style,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  style?: CSSProperties;
}) {
  const { tr } = useLocale();
  // Rulebook 11.5. This used to return null below two pages, so narrowing a
  // filter to a single page collapsed the footer and pulled the table down
  // under the pointer. The nav keeps its height with both arrows dead instead.
  const count = Math.max(1, pageCount);
  return (
    <nav style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', justifyContent: 'flex-end', marginBlockStart: 'var(--tp-sp-2-5)', ...style }}>
      <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', fontVariantNumeric: 'tabular-nums' }}>
        {tr('ws.kit.table.page', { page: Math.min(page, count), count })}
      </span>
      <Button size="sm" icon="chevronStart" aria-label={tr('ws.kit.table.prev')} disabled={page <= 1} onClick={() => onChange(page - 1)} />
      <Button size="sm" icon="chevronEnd" aria-label={tr('ws.kit.table.next')} disabled={page >= count} onClick={() => onChange(page + 1)} />
    </nav>
  );
}

// ---------------------------------------------------------------------------
// The §6 list primitives every screen was improvising
// ---------------------------------------------------------------------------

export interface RowAction {
  id: string;
  /** Verb + object (rulebook 8.3). Carries the accessible name in both shapes. */
  label: string;
  icon: IconName;
  onSelect: () => void;
  disabled?: boolean;
  /** Rulebook 4.3: a disabled control is never a dead end. */
  disabledReason?: string;
  /** Sorted last inside the overflow menu and separated from the rest (8.4). */
  danger?: boolean;
}

const menuItemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--tp-sp-2)',
  inlineSize: '100%',
  minBlockSize: 'var(--tp-touch)',
  paddingBlock: 'var(--tp-sp-2)',
  paddingInline: 'var(--tp-sp-3)',
  // No inline `background`: it outranked the .tp-row hover rule, so the menu's
  // rows never lit up. GlobalStyles clears the button ground instead.
  border: 'none',
  font: 'inherit',
  textAlign: 'start',
  whiteSpace: 'nowrap',
};

/**
 * Rulebook 6.4: up to two row actions are inline icon buttons; three or more
 * collapse into one overflow menu whose position never varies. The menu's
 * contents may differ by role, its anchor may not — so the operator's hand
 * learns one target per table rather than one per row shape.
 *
 * Presentational only: the caller owns every piece of state behind `actions`.
 * `icon="more"` has existed in icons.tsx since day one and had zero call sites,
 * which is why rule 6.4 was unsatisfiable by any screen in the app.
 */
export function RowActions({
  actions,
  label,
  style,
  menu: alwaysMenu = false,
}: {
  actions: readonly RowAction[];
  /** The row's own name, so the overflow trigger is not the forty-first "More". */
  label?: string;
  style?: CSSProperties;
  /** Keep the actions behind the three-dots menu even when there are only one or two (the analytics cards, whose trigger is the vertical dots). */
  menu?: boolean;
}) {
  const { tr, dir } = useLocale();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ inlineEnd: number; blockStart: number; anchorTop: number } | null>(null);

  function dismiss() {
    setMenu(null);
    anchorRef.current?.querySelector('button')?.focus();
  }

  function openMenu() {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    // `position: fixed`, because the table's own scroll container would clip an
    // absolutely-positioned menu. Logical insets against the viewport mirror
    // for free: in Arabic inset-inline-end resolves to the left edge, so the
    // one arithmetic below is direction-correct with a single sign flip.
    setMenu({
      inlineEnd: dir === 'rtl' ? rect.left : window.innerWidth - rect.right,
      blockStart: rect.bottom,
      anchorTop: rect.top,
    });
  }

  // Too near the bottom of the screen (the last rows of a dialog's table):
  // open upward, so the menu stays whole beside its button.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const h = el.getBoundingClientRect().height;
    if (menu.blockStart + h + 8 > window.innerHeight && menu.anchorTop - h - 8 >= 0) {
      el.style.insetBlockStart = `${menu.anchorTop - h}px`;
      el.style.marginBlockStart = 'calc(-1 * var(--tp-sp-1))';
    }
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    // The anchor rect is measured once; a scroll would leave the menu hovering
    // over a different row, so movement dismisses rather than chases.
    const close = () => setMenu(null);
    const onPointerDown = (e: globalThis.MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !anchorRef.current?.contains(t)) close();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menu]);

  useEffect(() => {
    if (menu) menuRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [menu]);

  if (actions.length === 0) return null;

  const container: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 'var(--tp-sp-1)',
    ...style,
  };

  if (actions.length <= 2 && !alwaysMenu) {
    return (
      <div role="group" aria-label={tr('ws.kit.table.rowActions')} style={container}>
        {actions.map((a) => (
          <Button
            key={a.id}
            size="sm"
            // Ghost even when destructive: a solid red button repeated down
            // every row would put one "primary" per record on the screen, and
            // rule 8.1 allows exactly one. The hue carries it at row level.
            kind="ghost"
            icon={a.icon}
            aria-label={a.label}
            title={a.disabled && a.disabledReason ? a.disabledReason : a.label}
            disabled={a.disabled}
            onClick={a.onSelect}
            style={a.danger ? { color: 'var(--tp-danger-fg)' } : undefined}
          />
        ))}
      </div>
    );
  }

  // Stable sort: destructive last, the order the caller gave otherwise.
  const ordered = [...actions].sort((a, b) => Number(a.danger ?? false) - Number(b.danger ?? false));

  return (
    <div role="group" aria-label={tr('ws.kit.table.rowActions')} style={container}>
      <span ref={anchorRef} style={{ display: 'inline-flex' }}>
        <Button
          size="sm"
          kind="ghost"
          icon={alwaysMenu ? 'moreVertical' : 'more'}
          // Verb + object (rulebook 8.3). Without `label`, a screen-reader
          // user in a 40-row table hears forty buttons called "More".
          aria-label={label ? tr('ws.kit.table.rowActionsFor', { name: label }) : tr('ws.kit.actions.more')}
          title={tr('ws.kit.actions.more')}
          onClick={() => (menu ? dismiss() : openMenu())}
        />
      </span>
      {/* On the page itself, not inside the row: a dialog's panel keeps a
          transform from its rise and clips its overflow, which moved a
          fixed menu off its button and cut it short (Majed 2026-12-08). */}
      {menu &&
        createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={tr('ws.kit.table.rowActions')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              dismiss();
              return;
            }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
            if (items.length === 0) return;
            const at = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
            items[next]?.focus();
          }}
          style={{
            position: 'fixed',
            insetInlineEnd: `${menu.inlineEnd}px`,
            insetBlockStart: `${menu.blockStart}px`,
            marginBlockStart: 'var(--tp-sp-1)',
            // Above a dialog's backdrop: the menu now lives on the page.
            zIndex: 'calc(var(--tp-z-overlay) + 1)',
            display: 'grid',
            minInlineSize: '11rem',
            background: 'var(--tp-surface)',
            border: '1px solid var(--tp-border)',
            borderRadius: 'var(--tp-radius-ctl)',
            boxShadow: 'var(--tp-shadow-popover)',
            paddingBlock: 'var(--tp-sp-1)',
          }}
        >
          {ordered.map((a, i) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className="tp-row"
              data-clickable={a.disabled ? undefined : 'true'}
              disabled={a.disabled}
              title={a.disabled ? a.disabledReason : undefined}
              onClick={() => {
                dismiss();
                a.onSelect();
              }}
              style={{
                ...menuItemStyle,
                color: a.danger ? 'var(--tp-danger-fg)' : 'var(--tp-fg)',
                borderBlockStart: a.danger && i > 0 && !ordered[i - 1]?.danger ? '1px solid var(--tp-border)' : undefined,
                opacity: a.disabled ? 'var(--tp-opacity-disabled)' : undefined,
                cursor: a.disabled ? 'not-allowed' : 'pointer',
              }}
            >
              <Icon name={a.icon} size={16} />
              {a.label}
            </button>
          ))}
        </div>,
          document.body,
        )}
    </div>
  );
}

export interface FilterChip {
  id: string;
  /** What the chip shows. May be a node (a badge, a bidi-isolated name). */
  label: ReactNode;
  /** The same filter as plain text, for the remove button's accessible name. */
  text: string;
  onRemove: () => void;
}

/**
 * Rulebook 6.6: an active filter is visible and removable where the results
 * are, not only inside the control that set it. The array is the caller's —
 * this decides nothing about what a filter means.
 */
export function FilterChips({
  chips,
  onClearAll,
  style,
}: {
  chips: readonly FilterChip[];
  onClearAll?: () => void;
  style?: CSSProperties;
}) {
  const { tr } = useLocale();
  if (chips.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={tr('ws.kit.filters.active')}
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', flexWrap: 'wrap', ...style }}
    >
      {chips.map((c) => (
        <span
          key={c.id}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 'var(--tp-sp-1)',
            background: 'var(--tp-accent-soft)',
            color: 'var(--tp-accent-soft-fg)',
            borderRadius: 'var(--tp-radius-pill)',
            paddingBlock: 'var(--tp-sp-0)',
            paddingInlineStart: 'var(--tp-sp-2-5)',
            paddingInlineEnd: 'var(--tp-sp-1)',
            fontSize: 'var(--tp-fs-sm)',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          {c.label}
          <Button
            kind="ghost"
            size="sm"
            icon="x"
            // `text`, never the id: a chip whose label is a ReactNode used to
            // announce an internal identifier as user-facing copy, untranslated
            // in both locales.
            aria-label={tr('ws.kit.filters.remove', { label: c.text })}
            onClick={c.onRemove}
            style={{
              // The sm button keeps its own 1.85rem floor. Overriding it left a
              // ~14px target, under WCAG 2.2's 24px and far under --tp-touch.
              inlineSize: 'auto',
              paddingBlock: 0,
              paddingInline: 'var(--tp-sp-1)',
              background: 'none',
              border: 'none',
              color: 'inherit',
            }}
          />
        </span>
      ))}
      {onClearAll && (
        <Button kind="ghost" size="sm" onClick={onClearAll}>
          {tr('ws.kit.filters.clearAll')}
        </Button>
      )}
    </div>
  );
}

/**
 * Rulebook 6.10: the count belongs at the top, beside the title, not only in
 * the pagination footer. Wraps `ws.kit.table.rowsOf`, which was in the catalog
 * with no consumer, and routes both figures through the shared formatter so
 * Arabic does not get one grouped number and one bare one.
 */
export function ResultCount({ shown, total, style }: { shown: number; total: number; style?: CSSProperties }) {
  const { tr, locale } = useLocale();
  return (
    <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', fontVariantNumeric: 'tabular-nums', ...style }}>
      {tr('ws.kit.table.rowsOf', { shown: formatNumber(shown, locale), total: formatNumber(total, locale) })}
    </span>
  );
}

/**
 * A list that stacks down the page shows its first three rows, then "View
 * more" (owner call, 2026-10-08): an attention list that grows with the day
 * must not push everything under it off the screen. A screen whose point is
 * the whole list (a working table, a log) does not use this; it paginates.
 *
 * The hook keeps the rows' order and decides only how many show; the button
 * reveals the rest in place and folds them back. No motion: the operator
 * caused it (DESIGN.md, Motion).
 */
export const LIST_CAP = 3;

export function useListCap<T>(items: readonly T[], cap: number = LIST_CAP) {
  const [open, setOpen] = useState(false);
  const hidden = Math.max(0, items.length - cap);
  return {
    shown: open || hidden === 0 ? items : items.slice(0, cap),
    hidden,
    open,
    toggle: () => setOpen((o) => !o),
  };
}

/** The "View more (n)" / "Show less" control under a capped list; nothing when nothing is hidden. */
export function ViewMore({ hidden, open, onToggle, style }: { hidden: number; open: boolean; onToggle: () => void; style?: CSSProperties }) {
  const { tr, locale } = useLocale();
  if (hidden === 0) return null;
  return (
    <div style={{ marginBlockStart: 'var(--tp-sp-2)', ...style }}>
      <Button size="sm" kind="ghost" iconEnd={open ? 'chevronUp' : 'chevronDown'} aria-expanded={open} onClick={onToggle}>
        {open ? tr('ws.kit.list.showLess') : tr('ws.kit.list.viewMore', { count: formatNumber(hidden, locale) })}
      </Button>
    </div>
  );
}

/**
 * Rulebook 9.1: a skeleton matches the layout it replaces, so nothing moves
 * when the rows arrive. Built from the same `Column[]` the caller already hands
 * DataTable, which is what keeps the two in step. Announcement is the caller's
 * job — AsyncStateWrapper's loading branch owns the live region.
 */
export function TableSkeleton<T>({
  columns,
  rows = 5,
  dense,
  maxBlockSize,
  style,
}: {
  columns: readonly Column<T>[];
  rows?: number;
  dense?: boolean;
  maxBlockSize?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      aria-hidden="true"
      style={{
        border: '1px solid var(--tp-border)',
        borderRadius: 'var(--tp-radius-panel)',
        overflow: 'hidden',
        maxBlockSize,
        background: 'var(--tp-surface)',
        ...style,
      }}
    >
      <table className="tp-table" data-dense={dense ? 'true' : undefined}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} data-align={c.align ?? (c.numeric ? 'end' : 'start')} style={{ inlineSize: c.width }}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: Math.max(1, rows) }, (_, r) => (
            <tr key={r}>
              {columns.map((c) => {
                const toEnd = (c.align ?? (c.numeric ? 'end' : 'start')) === 'end';
                return (
                  <td key={c.key}>
                    <span
                      className="tp-skel"
                      style={{
                        display: 'block',
                        // As tall as the line it stands in for, so the row
                        // height is the real one before the data lands.
                        blockSize: 'var(--tp-fs-md)',
                        inlineSize: c.numeric ? '45%' : r % 3 === 0 ? '80%' : '60%',
                        borderRadius: 'var(--tp-radius-sm)',
                        marginInlineStart: toEnd ? 'auto' : undefined,
                      }}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Key/value rows for a record's summary. */
export function DescriptionList({
  items,
  columns = 1,
  style,
}: {
  items: readonly { label: ReactNode; value: ReactNode; numeric?: boolean }[];
  columns?: 1 | 2 | 3;
  style?: CSSProperties;
}) {
  return (
    <dl
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gap: '0.6rem 1.25rem',
        margin: 0,
        ...style,
      }}
    >
      {items.map((it, i) => (
        <div key={i} style={{ minInlineSize: 0 }}>
          {/* Was 12px all-caps with tracking, the worst case for arm's-length
              reading; rulebook 6.2 wants this to read as the same words as the
              table header above it. Weight and colour carry it instead. */}
          <dt style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', fontWeight: 600 }}>
            {it.label}
          </dt>
          <dd style={{ margin: 0, fontVariantNumeric: it.numeric ? 'tabular-nums' : undefined, overflowWrap: 'anywhere' }}>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Reporting (spec §07 Reporting)
// ---------------------------------------------------------------------------

export interface Comparison {
  previous?: number | null;
  changeAbs?: number | null;
  changePct?: number | null;
  label?: string;
}

/** Renders both the absolute change and the percentage; sign carried by an icon and text, not colour alone. */
export function ComparisonDelta({
  changeAbs,
  changePct,
  format,
  invert,
}: {
  changeAbs: number | null | undefined;
  changePct: number | null | undefined;
  format?: (n: number) => string;
  /** For figures where a rise is bad (waste, refunds). */
  invert?: boolean;
}) {
  const { tr, locale } = useLocale();
  if (changeAbs == null && changePct == null) {
    return <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr('ws.kit.comparison.noPrevious')}</span>;
  }
  const abs = changeAbs ?? 0;
  const up = abs > 0;
  const flat = abs === 0;
  const good = flat ? null : invert ? !up : up;
  const color = flat ? 'var(--tp-muted-fg)' : good ? 'var(--tp-success-fg)' : 'var(--tp-danger-fg)';
  const fmt = format ?? ((n: number) => formatNumber(n, locale));
  // The absolute change went through the shared formatter and the percentage
  // through toFixed + a literal '%', so one number on the line was localised
  // and the other was not — in Arabic, grouped digits beside ungrouped ones and
  // a Latin percent sign. The rounding is display rounding, nothing is computed.
  // formatPercent, not formatNumber: Intl's 0-3 default made the precision
  // value-dependent, so a KPI column printed 25%, 12.3%, 0% with ragged
  // decimals where it used to align. One decimal, always, in one place.
  const pct =
    changePct == null
      ? null
      : `${up ? '+' : ''}${formatPercent(changePct, locale)}${tr('ws.kit.common.percent')}`;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: 'var(--tp-fs-xs)', fontWeight: 600, color, fontVariantNumeric: 'tabular-nums' }} dir="ltr">
      {!flat && <Icon name={up ? 'trendUp' : 'trendDown'} size={13} />}
      <span>
        {up ? '+' : ''}
        {fmt(abs)}
      </span>
      {pct && <span style={{ opacity: 0.85 }}>({pct})</span>}
    </span>
  );
}

export function HeadlineFigure({
  label,
  value,
  comparison,
  drillable,
  onDrill,
  hint,
  tone = 'neutral',
  format,
  invert,
  busy,
  opensDialog,
  'data-testid': testId,
}: {
  label: string;
  value: ReactNode;
  comparison?: Comparison | null;
  drillable?: boolean;
  onDrill?: () => void;
  hint?: ReactNode;
  tone?: Tone;
  format?: (n: number) => string;
  invert?: boolean;
  busy?: boolean;
  /** The drill opens a dialog on this screen (the day close's tiles), not another page. */
  opensDialog?: boolean;
  'data-testid'?: string;
}) {
  const { tr } = useLocale();
  const clickable = Boolean(drillable && onDrill && !busy);
  const inner = (
    <>
      <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
        {clickable && <Icon name="arrowUpRight" size={14} style={{ color: 'var(--tp-muted-fg)' }} />}
      </span>
      <span
        style={{
          display: 'block',
          fontSize: 'var(--tp-fs-2xl)',
          fontWeight: 700,
          lineHeight: 1.15,
          fontVariantNumeric: 'tabular-nums',
          color: tone === 'danger' ? 'var(--tp-danger-fg)' : tone === 'warn' ? 'var(--tp-warn-fg)' : 'var(--tp-fg)',
          marginBlockStart: '0.3rem',
        }}
      >
        {busy ? <Skeleton lines={1} blockSize="1.6rem" style={{ inlineSize: '60%' }} /> : value}
      </span>
      <span style={{ display: 'block', marginBlockStart: '0.3rem', minBlockSize: '1rem' }}>
        {/* Both when both exist: a report tile's note ("Bookings: 15") still
            matters once a comparison is switched on. */}
        {comparison && <ComparisonDelta changeAbs={comparison.changeAbs} changePct={comparison.changePct} format={format} invert={invert} />}
        {hint && (
          <span style={{ display: 'block', fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', marginBlockStart: comparison ? '0.15rem' : 0 }}>{hint}</span>
        )}
      </span>
    </>
  );
  const base: CSSProperties = {
    ...card,
    // A page can set the tiles' ground (`.tp-white-cards`, GlobalStyles); else the card's surface.
    background: 'var(--tp-headline-bg, var(--tp-surface))',
    display: 'block',
    textAlign: 'start',
    inlineSize: '100%',
    minInlineSize: 0,
    // The app-wide colour strip (GlobalStyles, tp-headline-tile): set by the
    // tile's place in its row, and unset inside a report figure group, whose
    // own card already wears it. Inline because card's border would win.
    borderBlockStart: 'var(--tp-tile-strip, 1px solid var(--tp-border))',
  };
  return clickable ? (
    <button
      type="button"
      className="tp-tile tp-headline-tile"
      data-testid={testId}
      aria-haspopup={opensDialog ? 'dialog' : undefined}
      onClick={onDrill}
      style={base}
      title={opensDialog ? undefined : tr('ws.kit.drill.title')}
    >
      {inner}
    </button>
  ) : (
    <div className="tp-headline-tile" data-testid={testId} style={base}>
      {inner}
    </div>
  );
}

export type ComparisonMode = 'previousPeriod' | 'sameLastYear' | 'none';
export function ComparisonControl({
  mode,
  onChange,
  disabled,
  label,
}: {
  mode: ComparisonMode;
  onChange: (m: ComparisonMode) => void;
  disabled?: boolean;
  /** Its accessible name when a visible label sits beside it ("Compare with"). */
  label?: string;
}) {
  const { tr } = useLocale();
  return (
    <Select<ComparisonMode>
      value={mode}
      onChange={onChange}
      disabled={disabled}
      aria-label={label ?? tr('ws.kit.comparison.vs', { label: '' })}
      style={{ inlineSize: 'auto' }}
      options={[
        { value: 'none', label: tr('ws.kit.comparison.none') },
        { value: 'previousPeriod', label: tr('ws.kit.comparison.previousPeriod') },
        { value: 'sameLastYear', label: tr('ws.kit.comparison.sameLastYear') },
      ]}
    />
  );
}

export interface Period {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD inclusive
}
export type PeriodPreset = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'last30' | 'custom';

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** Presets resolved on the station clock; the server re-anchors to the venue's business day. */
export function presetPeriod(preset: Exclude<PeriodPreset, 'custom'>, now = new Date()): Period {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = 86_400_000;
  const dow = (d.getDay() + 7) % 7; // 0 = Sunday
  switch (preset) {
    case 'today':
      return { from: isoDate(d), to: isoDate(d) };
    case 'yesterday': {
      const y = new Date(d.getTime() - day);
      return { from: isoDate(y), to: isoDate(y) };
    }
    case 'thisWeek': {
      const start = new Date(d.getTime() - dow * day);
      return { from: isoDate(start), to: isoDate(d) };
    }
    case 'lastWeek': {
      const start = new Date(d.getTime() - (dow + 7) * day);
      const end = new Date(start.getTime() + 6 * day);
      return { from: isoDate(start), to: isoDate(end) };
    }
    case 'thisMonth':
      return { from: isoDate(new Date(d.getFullYear(), d.getMonth(), 1)), to: isoDate(d) };
    case 'lastMonth': {
      const start = new Date(d.getFullYear(), d.getMonth() - 1, 1);
      const end = new Date(d.getFullYear(), d.getMonth(), 0);
      return { from: isoDate(start), to: isoDate(end) };
    }
    case 'last30':
      return { from: isoDate(new Date(d.getTime() - 29 * day)), to: isoDate(d) };
  }
}

export function DateRangeControl({
  period,
  onChange,
  presets = ['today', 'yesterday', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'last30'],
  disabled,
  now,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: {
  period: Period;
  onChange: (p: Period) => void;
  presets?: readonly Exclude<PeriodPreset, 'custom'>[];
  disabled?: boolean;
  /** The day presets count back from. Defaults to the station clock; pass the venue's business day to match Analytics. */
  now?: Date;
  /** Falls back to a generic "Date range" name; pass one when the control's own label isn't nearby. */
  'aria-label'?: string;
  /** Set by `Field`'s `group` prop when a visible label sits beside the control. */
  'aria-labelledby'?: string;
}) {
  const { tr } = useLocale();
  // The two date boxes and the period menu became one field (DateRangePicker,
  // 2026-10-19). The periods are its chips, resolved against `now`.
  const choices = useMemo(
    () => presets.map((p) => ({ key: p, label: tr(`ws.kit.dateRange.${p}`), period: presetPeriod(p, now) })),
    [presets, now, tr],
  );
  return (
    <DateRangePicker
      value={period}
      onChange={(next) => onChange(next)}
      presets={choices}
      today={isoDate(now ?? new Date())}
      disabled={disabled}
      aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? tr('ws.kit.dateRange.label'))}
      aria-labelledby={ariaLabelledBy}
    />
  );
}

export function ExportButton({ busy, onExport, scope, disabled }: { busy?: boolean; onExport: () => void; scope?: string; disabled?: boolean }) {
  const { tr } = useLocale();
  return (
    <Button icon="fileText" busy={busy} disabled={disabled} onClick={onExport} title={scope ?? tr('ws.kit.export.scope')}>
      {busy ? tr('ws.kit.export.exporting') : tr('ws.kit.export.csv')}
    </Button>
  );
}

/** The individual transactions behind a figure (spec: DrillThroughPanel). */
export function DrillThroughPanel<T>({
  title,
  status,
  transactions,
  columns,
  rowKey,
  onClose,
  onRetry,
  error,
}: {
  title?: string;
  status: AsyncStatus;
  transactions: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T, i: number) => string;
  onClose: () => void;
  onRetry?: () => void;
  error?: unknown;
}) {
  const { tr } = useLocale();
  return (
    <Modal title={title ?? tr('ws.kit.drill.title')} onClose={onClose} size="lg" footer={(close) => (<Button onClick={close}>{tr('ws.kit.drill.close')}</Button>)}>
      <AsyncStateWrapper
        status={status}
        onRetry={onRetry}
        error={error}
        emptyContent={<EmptyState compact icon="receipt" title={tr('ws.kit.drill.empty')} />}
      >
        <DataTable columns={columns} rows={transactions} rowKey={rowKey} dense maxBlockSize="60vh" />
      </AsyncStateWrapper>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Governance (spec R7/R8/R9)
// ---------------------------------------------------------------------------

/** Presentation only; the PIN is verified server-side by the caller's RPC. */
export function PinPromptOverlay({
  action,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  action: string;
  busy?: boolean;
  error?: unknown;
  onSubmit: (pin: string) => void;
  onCancel: () => void;
}) {
  const { tr } = useLocale();
  const [pin, setPin] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (error != null) setPin('');
  }, [error]);
  return (
    <Modal
      title={tr('ws.kit.pin.title')}
      subtitle={tr('ws.kit.pin.lead', { action })}
      dismissible={!busy}
      onClose={onCancel}
      size="sm"
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            {tr('ws.kit.pin.cancel')}
          </Button>
          <Button kind="primary" busy={busy} disabled={pin.length < PIN_MIN} onClick={() => onSubmit(pin)} icon="lock">
            {tr('ws.kit.pin.confirm')}
          </Button>
        </>
      }
    >
      <Field label={tr('ws.kit.pin.pin')}>
        <input
          ref={ref}
          style={{ ...inputStyle, fontSize: 'var(--tp-fs-2xl)', letterSpacing: '0.35em', textAlign: 'center' }}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          dir="ltr"
          value={pin}
          maxLength={PIN_MAX}
          disabled={busy}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && pin.length >= PIN_MIN && !busy && onSubmit(pin)}
        />
      </Field>
      <ErrorText error={error} />
    </Modal>
  );
}

/** Mandatory on discounts, voids, price overrides, stock adjustments and reservation overrides. */
export function ReasonCodePrompt({
  action,
  reasonCodes = REASON_CODES,
  noteMode = 'other',
  busy,
  error,
  errorMessage,
  onSubmit,
  onCancel,
  children,
}: {
  action: string;
  reasonCodes?: readonly ReasonCode[];
  /**
   * 'other' (the default): only "Other" asks for words, and needs them.
   * 'optional': a note field under every code, still required for "Other"
   * (a match ban, operator.md §5.15.2). Either way the caller sends
   * `<code>` or `<code>: <note>`.
   */
  noteMode?: 'other' | 'optional';
  busy?: boolean;
  error?: unknown;
  /** The words for `error` when the caller knows more than the code's generic line. */
  errorMessage?: string | null;
  onSubmit: (code: ReasonCode, note: string) => void;
  onCancel: () => void;
  /** Consequence copy rendered above the reason picker (e.g. "recorded as waste"). */
  children?: ReactNode;
}) {
  const { tr } = useLocale();
  const [code, setCode] = useState<ReasonCode>(reasonCodes[0] ?? 'other');
  const [note, setNote] = useState('');
  const id = useId();
  // Only "Other" asks for words, and then it needs them: a bare "other" in the
  // audit log says nothing. Every caller stores the text as `other: <text>`.
  const needsText = code === 'other';
  const showsNote = needsText || noteMode === 'optional';
  const missingText = needsText && note.trim() === '';
  return (
    <Modal
      // The title names the act ("Remove this tab"), not the form's rule: a
      // generic "Reason required" left the cashier reading the lead to learn
      // what they were about to do.
      title={action.charAt(0).toLocaleUpperCase() + action.slice(1)}
      dismissible={!busy}
      closeButton={false}
      onClose={onCancel}
      size="sm"
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            {tr('ws.kit.reason.cancel')}
          </Button>
          <Button
            kind="primary"
            busy={busy}
            disabled={missingText}
            disabledReason={tr('ws.kit.reason.otherRequired')}
            onClick={() => onSubmit(code, showsNote ? note.trim() : '')}
          >
            {tr('ws.kit.reason.confirm')}
          </Button>
        </>
      }
    >
      {children}
      <span id={`${id}-label`} style={{ display: 'block', fontSize: 'var(--tp-fs-sm)', fontWeight: 600, marginBlockEnd: 'var(--tp-sp-2)' }}>
        {tr('ws.kit.reason.code')}
      </span>
      <div role="radiogroup" aria-labelledby={`${id}-label`} style={{ display: 'grid', gap: 'var(--tp-sp-2)', marginBlockEnd: 'var(--tp-sp-4)' }}>
        {reasonCodes.map((r) => (
          <label key={r} className="tp-choice" data-selected={code === r ? 'true' : undefined}>
            <input className="tp-sr-only" type="radio" name={`${id}-reason`} value={r} checked={code === r} disabled={busy} onChange={() => setCode(r)} />
            <span style={{ flex: 1 }}>{tr(`op.reasons.${r}`)}</span>
            {code === r && <Icon name="check" size={16} />}
          </label>
        ))}
      </div>
      {showsNote && (
        <Field label={needsText ? tr('ws.kit.reason.otherLabel') : tr('ws.kit.reason.noteLabel')}>
          <input
            style={inputStyle}
            autoFocus={needsText}
            value={note}
            disabled={busy}
            maxLength={200}
            placeholder={needsText ? tr('ws.kit.reason.otherPlaceholder') : tr('ws.kit.reason.notePlaceholder')}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      )}
      <ErrorText error={error} message={errorMessage} />
    </Modal>
  );
}

/** A refused action stays present and states its reason (spec R9). */
export function PermissionRefusedNotice({ action, requiredRole, style }: { action: string; requiredRole: StaffRole; style?: CSSProperties }) {
  const { tr } = useLocale();
  const role = tr(`op.roles.${requiredRole}`);
  return (
    <div
      role="note"
      style={{
        display: 'flex',
        gap: '0.5rem',
        alignItems: 'flex-start',
        background: 'var(--tp-neutral-soft)',
        color: 'var(--tp-neutral-fg)',
        border: '1px solid var(--tp-border)',
        borderRadius: 'var(--tp-radius-ctl)',
        paddingBlock: '0.5rem',
        paddingInline: '0.7rem',
        fontSize: 'var(--tp-fs-sm)',
        ...style,
      }}
    >
      <Icon name="shield" size={16} style={{ marginBlockStart: '0.1rem', flexShrink: 0 }} />
      <span>
        <strong>{tr('ws.kit.refused.title')}</strong>: {tr('ws.kit.refused.body', { action, role })}
      </span>
    </div>
  );
}

export type MessageTone = 'success' | 'refused' | 'error' | 'info';

/**
 * The four message tones in one table. Exported so toast.tsx can stop keeping a
 * private copy — two vocabularies for "this worked" put the marketing green and
 * the semantic green on one screen at the same time.
 */
export const MESSAGE_TONE: Record<MessageTone, { tone: Tone; icon: IconName }> = {
  success: { tone: 'success', icon: 'checkCircle' },
  refused: { tone: 'warn', icon: 'ban' },
  error: { tone: 'danger', icon: 'alert' },
  info: { tone: 'info', icon: 'info' },
};

export function MessagePresenter({ message, tone, icon, rise, style }: { message: ReactNode; tone: MessageTone; icon?: IconName; /** Settle in on mount. Only for a message that ARRIVED unprompted — never for static copy or a direct answer to a click. */ rise?: boolean; style?: CSSProperties }) {
  const meta = MESSAGE_TONE[tone];
  const s = TONE_STYLE[meta.tone];
  const ic: IconName = icon ?? meta.icon;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      // Opt-in, NOT default. Roughly thirty of this component's call sites are
      // static explanatory copy that is part of the page's first paint, or a
      // direct answer to the operator's own click — and motion is reserved for
      // what the SERVER did while they were looking somewhere else. Putting the
      // class in the primitive also made the trigger uninspectable from the
      // call site. Pass `rise` only where the message genuinely arrives
      // unprompted: a refusal, a conflict, a queued write coming back.
      className={rise ? 'tp-rise' : undefined}
      style={{
        display: 'flex',
        gap: '0.5rem',
        alignItems: 'flex-start',
        background: s.bg,
        color: s.fg,
        borderRadius: 'var(--tp-radius-ctl)',
        paddingBlock: '0.5rem',
        paddingInline: '0.7rem',
        fontSize: 'var(--tp-fs-sm)',
        ...style,
      }}
    >
      <Icon name={ic} size={16} style={{ marginBlockStart: '0.1rem', flexShrink: 0 }} />
      <span>{message}</span>
    </div>
  );
}

/** A rejected write, not a warning. */
export function ConflictNotice({
  title,
  body,
  onResolve,
  resolveLabel,
  children,
  style,
}: {
  /** The heading; defaults to the desk's "Time clash". A caller whose clash is not about time names its own. */
  title?: ReactNode;
  body?: ReactNode;
  onResolve?: () => void;
  resolveLabel?: string;
  children?: ReactNode;
  style?: CSSProperties;
}) {
  const { tr } = useLocale();
  return (
    <div
      role="alert"
      style={{
        border: '1px solid var(--tp-danger)',
        background: 'var(--tp-danger-soft)',
        color: 'var(--tp-danger-fg)',
        borderRadius: 'var(--tp-radius-panel)',
        paddingBlock: '0.7rem',
        paddingInline: '0.85rem',
        display: 'grid',
        gap: '0.5rem',
        ...style,
      }}
    >
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontWeight: 700 }}>
        <Icon name="ban" size={18} /> {title ?? tr('ws.kit.conflict.title')}
      </div>
      <p style={{ fontSize: 'var(--tp-fs-sm)' }}>{body ?? tr('ws.kit.conflict.body')}</p>
      {children}
      {onResolve && (
        <div>
          <Button size="sm" onClick={onResolve}>
            {resolveLabel ?? tr('ws.kit.conflict.dismiss')}
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Search, segmented controls
// ---------------------------------------------------------------------------

export function SearchField({
  value,
  onChange,
  placeholder,
  busy,
  autoFocus,
  inputRef,
  style,
  size = 'md',
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  busy?: boolean;
  autoFocus?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  style?: CSSProperties;
  size?: 'md' | 'lg';
  'aria-label'?: string;
}) {
  const { tr } = useLocale();
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', inlineSize: '100%', ...style }}>
      <Icon name="search" size={16} style={{ position: 'absolute', insetInlineStart: '0.65rem', color: 'var(--tp-muted-fg)', pointerEvents: 'none' }} />
      <input
        ref={inputRef}
        type="search"
        role="searchbox"
        aria-label={ariaLabel ?? placeholder ?? tr('ws.kit.search.placeholder')}
        autoFocus={autoFocus}
        placeholder={placeholder ?? tr('ws.kit.search.placeholder')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation();
            onChange('');
          }
        }}
        style={{
          ...inputStyle,
          paddingInlineStart: '2.1rem',
          // Reserved unconditionally: it used to appear with the first
          // character typed, shifting the text out from under the cursor.
          paddingInlineEnd: '2.1rem',
          minBlockSize: size === 'lg' ? '2.75rem' : undefined,
          fontSize: size === 'lg' ? 'var(--tp-fs-lg)' : undefined,
        }}
      />
      <span style={{ position: 'absolute', insetInlineEnd: '0.4rem', display: 'inline-flex', alignItems: 'center' }}>
        {busy ? (
          <Spinner size="xs" />
        ) : value ? (
          <Button kind="ghost" size="sm" icon="x" aria-label={tr('ws.kit.search.clear')} onClick={() => onChange('')} />
        ) : null}
      </span>
    </span>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  block = false,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
}: {
  value: T;
  onChange: (v: T) => void;
  /** `testId` lands on the segment's button as data-testid. */
  options: readonly { value: T; label: ReactNode; icon?: IconName; disabled?: boolean; testId?: string }[];
  size?: 'sm' | 'md';
  /**
   * The full width of its row, the segments shared equally, each at the touch
   * floor: for a choice made by finger on every sale (the till's pick up or
   * bring it, 0351), not one made once in a form.
   */
  block?: boolean;
  'aria-label'?: string;
  /** Field(group) names the group from its own label text rather than wrapping it. */
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}) {
  // The chosen segment is a green thumb that slides to the new choice (Sait,
  // 2026-10-19). It is placed from the chosen button's box, in inline-start
  // terms so it lands right in Arabic too, and only animates after it has been
  // placed once, so a control never slides in on first paint.
  const trackRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ start: number; top: number; width: number; height: number } | null>(null);
  const [animate, setAnimate] = useState(false);
  const chosen = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const place = () => {
      const button = track.querySelectorAll<HTMLButtonElement>('.tp-seg-btn')[chosen];
      if (!button || button.offsetWidth === 0) return setThumb(null);
      const rtl = getComputedStyle(track).direction === 'rtl';
      const start = rtl ? track.clientWidth - button.offsetLeft - button.offsetWidth : button.offsetLeft;
      setThumb({ start, top: button.offsetTop, width: button.offsetWidth, height: button.offsetHeight });
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(track);
    return () => observer.disconnect();
  }, [chosen, options.length]);
  useEffect(() => {
    if (!thumb || animate) return;
    const frame = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(frame);
  }, [thumb, animate]);
  return (
    <div
      ref={trackRef}
      role="group"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      className="tp-seg"
      data-size={size}
      data-block={block ? 'true' : undefined}
      data-thumb={thumb ? 'true' : undefined}
      data-animate={thumb && animate ? 'true' : undefined}
    >
      {thumb && (
        <span
          aria-hidden="true"
          className="tp-seg-thumb"
          style={{ insetInlineStart: `${thumb.start}px`, insetBlockStart: `${thumb.top}px`, inlineSize: `${thumb.width}px`, blockSize: `${thumb.height}px` }}
        />
      )}
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            className="tp-seg-btn"
            aria-pressed={active}
            data-testid={o.testId}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
          >
            {o.icon && <Icon name={o.icon} size={14} />}
            {/* The selected segment is bold, and bold is wider: each label is
                laid out in a zero-height bold ghost so the group keeps one
                width and nothing shifts as the selection moves. */}
            <span style={{ display: 'grid', minInlineSize: 0 }}>
              <span style={{ gridArea: '1 / 1', overflow: block ? 'hidden' : undefined, textOverflow: block ? 'ellipsis' : undefined }}>
                {o.label}
              </span>
              <span aria-hidden="true" style={{ gridArea: '1 / 1', fontWeight: 700, visibility: 'hidden', blockSize: 0 }}>
                {o.label}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Money helpers for display (formatting only; no arithmetic)
// ---------------------------------------------------------------------------

/**
 * `unit={false}` drops the IQD suffix for callers whose column header already
 * carries the unit — repeating it on every row is noise, not information.
 */
export function Money({ amount, style, strong, unit = true }: { amount: number | null | undefined; style?: CSSProperties; strong?: boolean; unit?: boolean }) {
  const { locale } = useLocale();
  if (amount == null) return <span style={{ color: 'var(--tp-muted-fg)', ...style }}>—</span>;
  return (
    <span dir="ltr" style={{ fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--tp-font-numeric)', fontWeight: strong ? 700 : undefined, ...style }}>
      {unit ? formatIQD(amount, locale) : formatNumber(amount, locale)}
    </span>
  );
}

/** Change-due readout: server figures in, nothing computed here. */
export function ChangeDueDisplay({ due, tendered, change, short }: { due: number; tendered: number | null; change: number | null; short?: number | null }) {
  const { tr } = useLocale();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.5rem' }}>
      {[
        { label: tr('ws.kit.change.due'), value: due, tone: 'neutral' as Tone },
        { label: tr('ws.kit.change.tendered'), value: tendered, tone: 'neutral' as Tone },
        { label: tr('ws.kit.change.change'), value: change, tone: (change ?? 0) > 0 ? ('success' as Tone) : ('neutral' as Tone) },
      ].map((cell) => (
        <div key={cell.label} style={{ ...card, background: TONE_STYLE[cell.tone].bg, borderColor: 'transparent', textAlign: 'center' }}>
          <span style={{ display: 'block', fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', fontWeight: 600 }}>
            {cell.label}
          </span>
          <span style={{ display: 'block', fontSize: 'var(--tp-fs-2xl)', fontWeight: 700, color: TONE_STYLE[cell.tone].fg }}>
            <Money amount={cell.value} />
          </span>
        </div>
      ))}
      {short != null && short > 0 && (
        <div style={{ gridColumn: '1 / -1' }}>
          <MessagePresenter tone="refused" message={<>{tr('ws.kit.change.short', { amount: '' })}<Money amount={short} /></>} />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bilingual editing (spec R5)
// ---------------------------------------------------------------------------

export interface Bilingual {
  en: string;
  ar: string;
}

/** The only route for editing a bilingual record. */
export function BilingualFieldPair({
  label,
  value,
  onChange,
  error,
  multiline,
  maxLength,
  disabled,
  required,
}: {
  label: string;
  value: Bilingual;
  onChange: (next: Bilingual) => void;
  error?: ReactNode;
  multiline?: boolean;
  maxLength?: number;
  disabled?: boolean;
  required?: boolean;
}) {
  const { tr } = useLocale();
  return (
    <div style={{ marginBlockEnd: '0.5rem' }}>
      <span
        className={required ? 'tp-req' : undefined}
        style={{ display: 'block', fontSize: 'var(--tp-fs-sm)', fontWeight: 600, marginBlockEnd: '0.3rem' }}
      >
        {label}
      </span>
      <BilingualFields
        labelEn={tr('ws.kit.bilingual.en')}
        labelAr={tr('ws.kit.bilingual.ar')}
        en={value.en}
        ar={value.ar}
        onEn={(en) => onChange({ ...value, en })}
        onAr={(ar) => onChange({ ...value, ar })}
        multiline={multiline}
        maxLength={maxLength}
        disabled={disabled}
      />
      {error && (
        <span role="alert" style={{ display: 'block', fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-danger-fg)' }}>
          {error}
        </span>
      )}
    </div>
  );
}

/** Picks the active language and falls back to the other when empty. */
export function LocalizedRecordText({ record, style }: { record: { en?: string | null; ar?: string | null } | null | undefined; style?: CSSProperties }) {
  const { locale } = useLocale();
  if (!record) return null;
  const primary = locale === 'ar' ? record.ar : record.en;
  const fallback = locale === 'ar' ? record.en : record.ar;
  const text = primary && primary.trim() ? primary : (fallback ?? '');
  const usedFallback = !(primary && primary.trim()) && Boolean(fallback && fallback.trim());
  return (
    <span dir={usedFallback ? (locale === 'ar' ? 'ltr' : 'rtl') : undefined} style={{ unicodeBidi: 'isolate', ...style }}>
      {text}
    </span>
  );
}

/** Mixed-direction text: each part isolated so numbers and Latin codes keep their order in Arabic. */
export function BidirectionalTextRenderer({ parts, separator = ' · ', style }: { parts: readonly (string | number | ReactNode)[]; separator?: string; style?: CSSProperties }) {
  return (
    <span style={style}>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden="true">{separator}</span>}
          <bdi>{p}</bdi>
        </span>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Choosing several from a list (people for a checklist, scheduled-checklists-2026-10-08 §4)
// ---------------------------------------------------------------------------

export interface MultiPickOption {
  id: string;
  /** What the row shows, a name; isolated, so a Latin name keeps its order in Arabic. */
  label: string;
  /** A muted second part, such as the person's role. Searched too. */
  hint?: string;
}

/**
 * A searchable list of checkboxes: the caller owns the chosen ids and the
 * words (the search box, the "nobody matches" line, the count). The search
 * box shows once the list is long enough to need it. Chosen ids missing from
 * `options` are kept as they are: the caller decides whether to list them.
 */
export function MultiPickList({
  options,
  value,
  onChange,
  label,
  searchPlaceholder,
  emptyText,
  footer,
  disabled,
  invalid,
  optionTestId,
  searchFrom = 7,
  style,
}: {
  options: readonly MultiPickOption[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** The group's accessible name. */
  label: string;
  searchPlaceholder?: string;
  emptyText: string;
  /** Under the list, e.g. "Chosen: 2". */
  footer?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  optionTestId?: (id: string) => string;
  /** The search box shows from this many options. */
  searchFrom?: number;
  style?: CSSProperties;
}) {
  const [query, setQuery] = useState('');
  const chosen = new Set(value);
  const q = query.trim().toLocaleLowerCase();
  const shown = q === '' ? options : options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLocaleLowerCase().includes(q));
  const toggle = (id: string) => onChange(chosen.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div role="group" aria-label={label} aria-invalid={invalid ? true : undefined} style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', minInlineSize: 0, ...style }}>
      {options.length >= searchFrom && <SearchField value={query} onChange={setQuery} placeholder={searchPlaceholder} />}
      {shown.length === 0 ? (
        <p style={{ margin: 0, color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>{emptyText}</p>
      ) : (
        <ul
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 'var(--tp-sp-0)',
            maxBlockSize: '15rem',
            overflowY: 'auto',
            border: `1px solid ${invalid ? 'var(--tp-danger)' : 'var(--tp-border-input)'}`,
            borderRadius: 'var(--tp-radius-ctl)',
            background: 'var(--tp-surface)',
          }}
        >
          {shown.map((o) => {
            const on = chosen.has(o.id);
            return (
              <li key={o.id}>
                <label
                  className="tp-row"
                  data-clickable={disabled ? undefined : 'true'}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--tp-sp-2)',
                    minBlockSize: 'var(--tp-row-h-dense)',
                    paddingInline: 'var(--tp-sp-2)',
                    borderRadius: 'var(--tp-radius-sm)',
                    background: on ? 'var(--tp-accent-soft)' : undefined,
                    fontSize: 'var(--tp-fs-sm)',
                  }}
                >
                  <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(o.id)} data-testid={optionTestId?.(o.id)} />
                  <bdi style={{ fontWeight: on ? 600 : undefined, overflowWrap: 'anywhere' }}>{o.label}</bdi>
                  {o.hint && <span style={{ color: 'var(--tp-muted-fg)', marginInlineStart: 'auto', whiteSpace: 'nowrap' }}>{o.hint}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {footer && <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{footer}</span>}
    </div>
  );
}
