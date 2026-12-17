/**
 * Day close's tidier parts (Majed 2026-12-07, option "own step + pop-up" for
 * the open tabs and "tiles" for the right column; drawn to the agreed mock-up,
 * "Day close layout options"):
 *
 * - CheckCard: the Check step's two cards, open tabs and sync, each tinted by
 *   whether it still holds the close.
 * - RecordTile / TileGrid: the right column's sections as the platform's
 *   headline cards, one figure each. A tile opens that section's full card in a
 *   dialog, or the audit log for the day-record figures.
 * - OpenTabsReview: the open tabs as one line each, with a search and kind
 *   chips, in a dialog. With twenty open tabs the old list (a two-line card per
 *   tab) pushed the cash count several screens down.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { formatNumber } from '@touch/i18n';
import { useLocale } from '../../lib/i18n';
import { Button, ErrorText, Modal, Skeleton, card } from '../../components/ui';
import { DataTable, EmptyState, HeadlineFigure, RowActions, SearchField, StatusBadge, TabStatusIndicator, type Column, type RowAction } from '../../components/kit';
import { Icon, type IconName } from '../../components/icons';
import { tillTabHref } from '../ops/opsLogic';
import { OPEN_TAB_KINDS, countOpenTabKinds, filterOpenTabs, openTabKind, type OpenTabKind } from './dayCloseLogic';

/** The mock-up's 8px corner: a step rounder than a control, a step under a panel. */
const TILE_RADIUS = 'calc(var(--tp-radius-ctl) + 2px)';

type CardTone = 'danger' | 'warn' | 'ok';
/** `mark`: the thin ring round the card's white icon disc (Saeed's Figma, 2026-12-08). */
const CARD_TONE: Record<CardTone, { ground: string; edge: string; ink: string; mark: string }> = {
  danger: {
    ground: 'var(--tp-danger-soft)',
    edge: 'color-mix(in oklab, var(--tp-danger) 30%, var(--tp-danger-soft))',
    ink: 'var(--tp-danger-fg)',
    mark: 'color-mix(in oklab, var(--tp-danger) 25%, var(--tp-branch-tile))',
  },
  warn: {
    ground: 'var(--tp-warn-soft)',
    edge: 'color-mix(in oklab, var(--tp-warn) 55%, var(--tp-warn-soft))',
    ink: 'var(--tp-warn-fg)',
    mark: 'color-mix(in oklab, color-mix(in oklab, var(--tp-warn) 55%, var(--tp-warn-soft)) 60%, var(--tp-branch-tile))',
  },
  ok: {
    ground: 'var(--tp-success-soft)',
    // A darker green edge than the other tones', as the Figma draws the clear cards.
    edge: 'color-mix(in oklab, var(--tp-success-fg) 27%, transparent)',
    ink: 'var(--tp-success-fg)',
    mark: 'color-mix(in oklab, var(--tp-success-fg) 22%, var(--tp-branch-tile))',
  },
};

/**
 * One of the Check step's cards, drawn to Saeed's Figma ("Day close check cards", 2026-12-08):
 * the round mark with the card's name beside it, then the status line and a muted line. A card
 * that holds the close (red, amber) sets its two lines under the name and carries a full-width
 * button at its foot, level with its neighbour's; a clear (green) card has no button and sets
 * its two lines lower, a step in from the mark.
 */
export function CheckCard({
  tone,
  icon,
  label,
  title,
  sub,
  action,
  testId,
}: {
  tone: CardTone;
  /** The small round mark beside the label: what the card is about while it holds, a tick once clear. */
  icon: IconName;
  /** What the card is about ("Open tabs", "Station sync"), beside the mark. */
  label: string;
  title: string;
  sub?: ReactNode;
  /** The card's one button, full width at its foot, so two cards side by side line theirs up. */
  action?: ReactNode;
  testId?: string;
}) {
  const t = CARD_TONE[tone];
  const holding = action != null;
  return (
    <section
      data-testid={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        minInlineSize: 0,
        padding: 'var(--tp-sp-4)',
        borderRadius: 'var(--tp-radius-panel)',
        border: `1px solid ${t.edge}`,
        background: t.ground,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-3)', minInlineSize: 0 }}>
        <span aria-hidden="true" style={{ display: 'grid', placeItems: 'center', inlineSize: '2.5rem', blockSize: '2.5rem', borderRadius: 'var(--tp-radius-pill)', border: `1px solid ${t.mark}`, boxSizing: 'border-box', background: 'var(--tp-branch-tile)', color: t.ink, flex: 'none' }}>
          {/* The tick drawn heavier than the other marks, as the Figma has it. */}
          <Icon name={icon} size={18} strokeWidth={icon === 'check' ? 4 : 2} />
        </span>
        <span style={{ fontSize: 'var(--tp-fs-lg)', fontWeight: 700, lineHeight: 1.2, color: t.ink, minInlineSize: 0, overflowWrap: 'anywhere' }}>{label}</span>
      </div>
      <div
        style={{
          display: 'grid',
          gap: holding ? 'var(--tp-sp-0)' : 'var(--tp-sp-1-5)',
          minInlineSize: 0,
          // Holding: under the name (the mark's width plus the gap). Clear: lower, a step in from the mark.
          marginBlockStart: holding ? 'var(--tp-sp-1)' : 'calc(var(--tp-sp-6) - var(--tp-sp-1))',
          paddingInlineStart: holding ? 'calc(2.5rem + var(--tp-sp-3))' : 'calc(var(--tp-sp-4) + var(--tp-sp-1))',
        }}
      >
        <h3 style={{ margin: 0, fontSize: 'var(--tp-fs-lg)', fontWeight: 600, lineHeight: 1.25 }}>{title}</h3>
        {sub != null && <div style={{ fontSize: 'var(--tp-fs-sm)', lineHeight: 1.4, color: 'var(--tp-muted-fg)', overflowWrap: 'anywhere' }}>{sub}</div>}
      </div>
      {action != null && <div style={{ marginBlockStart: 'auto', paddingBlockStart: 'var(--tp-sp-3)', display: 'grid' }}>{action}</div>}
    </section>
  );
}

/**
 * The Close step's three groups (Saeed 2026-12-09, "Close the day — step 4
 * options" C): what holds the close, what to check before closing, and what is
 * there for the record. A white box with the group's name in its tone, then
 * one line per item: the round mark, a main and a muted line, and the item's
 * one button. A group with nothing in it is not drawn.
 */
export function CloseGroup({ tone, title, testId, children }: { tone: CardTone; title: string; testId?: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      data-testid={testId}
      style={{ background: 'var(--tp-branch-tile)', border: '1px solid var(--tp-border)', borderRadius: TILE_RADIUS, paddingBlock: 'var(--tp-sp-2-5) var(--tp-sp-1)', paddingInline: 'var(--tp-sp-3)' }}
    >
      <h3 style={{ margin: 0, paddingBlockEnd: 'var(--tp-sp-1-5)', fontSize: 'var(--tp-fs-xs)', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: CARD_TONE[tone].ink }}>{title}</h3>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>{children}</ul>
    </section>
  );
}

export function CloseItem({ tone, main, sub, action, testId }: { tone: CardTone; main: ReactNode; sub?: ReactNode; action?: ReactNode; testId?: string }) {
  const t = CARD_TONE[tone];
  return (
    <li data-testid={testId} style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-3)', paddingBlock: 'var(--tp-sp-2-5)', borderBlockStart: '1px solid var(--tp-surface-2)' }}>
      <span aria-hidden="true" style={{ display: 'grid', placeItems: 'center', inlineSize: '1.75rem', blockSize: '1.75rem', borderRadius: 'var(--tp-radius-pill)', background: t.ground, color: t.ink, flex: 'none' }}>
        {tone === 'ok' ? <Icon name="check" size={14} strokeWidth={3} /> : <span style={{ fontSize: 'var(--tp-fs-sm)', fontWeight: 700 }}>!</span>}
      </span>
      <span style={{ display: 'grid', flex: 1, minInlineSize: 0 }}>
        <span style={{ fontSize: 'var(--tp-fs-sm)', fontWeight: 600, overflowWrap: 'anywhere' }}>{main}</span>
        {sub != null && <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', marginBlockStart: '2px', overflowWrap: 'anywhere' }}>{sub}</span>}
      </span>
      {action != null && <span style={{ flex: 'none' }}>{action}</span>}
    </li>
  );
}

/**
 * One section of the right column, as the platform's headline card
 * (HeadlineFigure, Majed 2026-12-08): the coloured strip its place in the row
 * gives it, the label, the one figure, a line under it, and the drill arrow.
 */
export function RecordTile({
  label,
  value,
  hint,
  tone,
  opens = 'dialog',
  onOpen,
  testId,
}: {
  label: string;
  value?: ReactNode;
  hint?: ReactNode;
  /** 'warn' for a section that asks for something (never a block): its figure turns amber. */
  tone?: 'warn';
  /** A tile that opens a dialog says so to assistive tech; one that leaves for the audit log does not. */
  opens?: 'dialog' | 'page';
  onOpen: () => void;
  testId?: string;
}) {
  return <HeadlineFigure drillable onDrill={onOpen} opensDialog={opens === 'dialog'} label={label} value={value ?? '—'} hint={hint} tone={tone ?? 'neutral'} data-testid={testId} />;
}

/** The tiles' row, as the platform lays its headline cards: as many across as fit, the row always filled. */
export function TileGrid({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr))', gap: 'var(--tp-sp-3)' }}>{children}</div>;
}

// ---------------------------------------------------------------------------
// The detail frame (Majed 2026-12-07, "Day close pop-up options", option A):
// every pop-up the day close opens shares one frame. The title and count sit
// in the band; the key figures (or a search) sit fixed above the list; only
// the list scrolls; a footer carries the note and Done. Always the app's large
// dialog at its full height, however few rows it holds.
// ---------------------------------------------------------------------------

const FRAME_WIDTH = 'min(56rem, 94vw)';
const FRAME_HEIGHT = 'min(86vh, 56rem)';

/** A table that wears the framed panels' green (GlobalStyles .tp-panel-framed): band, edge, and a white body. */
export const GREEN_TABLE = {
  '--tp-table-head': 'var(--tp-breakdown-green)',
  '--tp-table-head-fg': 'var(--tp-breakdown-green-fg)',
  '--tp-table-edge': 'var(--tp-breakdown-green-edge)',
  '--tp-table-body': 'var(--tp-branch-tile)',
} as CSSProperties;

export interface FrameFigure {
  label: string;
  value: ReactNode;
  tone?: 'warn';
}

function FigureStrip({ figures }: { figures: readonly FrameFigure[] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(9rem, 1fr))', gap: 'var(--tp-sp-2)' }}>
      {figures.map((f) => {
        const warn = f.tone === 'warn';
        return (
          <div
            key={f.label}
            style={{
              display: 'grid',
              minInlineSize: 0,
              paddingBlock: 'var(--tp-sp-2)',
              paddingInline: 'var(--tp-sp-3)',
              borderRadius: TILE_RADIUS,
              border: `1px solid ${warn ? CARD_TONE.warn.edge : 'var(--tp-border)'}`,
              background: warn ? 'var(--tp-warn-soft)' : 'var(--tp-branch-tile)',
            }}
          >
            <span style={{ fontSize: 'var(--tp-fs-xs)', color: warn ? 'var(--tp-warn-fg)' : 'var(--tp-muted-fg)' }}>{f.label}</span>
            <span style={{ fontSize: 'var(--tp-fs-xl)', fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.value}</span>
          </div>
        );
      })}
    </div>
  );
}

export function DetailFrame({
  title,
  badge,
  figures,
  top,
  note,
  onClose,
  table,
  testId,
  children,
}: {
  title: string;
  /** Beside the close button in the band: the count. */
  badge?: ReactNode;
  /** Two or three key figures, fixed above the list. */
  figures?: readonly FrameFigure[];
  /** Anything else fixed above the list (the open tabs' search and filters). */
  top?: ReactNode;
  /** The footer's one line, beside Done. */
  note?: ReactNode;
  onClose: () => void;
  /** The body is one DataTable with `fill`: it scrolls inside itself, its header fixed. */
  table?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  const { tr } = useLocale();
  const hasTop = (figures?.length ?? 0) > 0 || top != null;
  return (
    <Modal
      title={title}
      onClose={onClose}
      panelWidth={FRAME_WIDTH}
      bare={(close) => (
        <div className="tp-white-cards" data-testid={testId} style={{ display: 'flex', flexDirection: 'column', blockSize: FRAME_HEIGHT, minBlockSize: 0 }}>
          {/* The Panel's band: Touch Blue on paper, navy in blue mode. */}
          <div
            className="tp-band"
            style={{
              flex: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              paddingBlock: '0.6rem',
              paddingInline: '0.85rem',
              minBlockSize: 'calc(2.25rem + 1.2rem + 1px)',
              background: 'var(--tp-panel-head)',
              color: 'var(--tp-panel-head-fg)',
              borderBlockEnd: '1px solid var(--tp-border)',
            }}
          >
            <h2 style={{ margin: 0, fontSize: 'var(--tp-fs-md)', fontWeight: 700, color: 'inherit', minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flex: 'none' }}>
              {badge}
              <Button kind="ghost" size="sm" icon="x" className="tp-band-close" onClick={close} aria-label={tr('common.close')} style={{ color: 'inherit' }} />
            </div>
          </div>
          {hasTop && (
            <div style={{ flex: 'none', display: 'grid', gap: 'var(--tp-sp-2-5)', paddingBlock: 'var(--tp-sp-3)', paddingInline: 'var(--tp-sp-4)', borderBlockEnd: '1px solid var(--tp-border)' }}>
              {figures && figures.length > 0 && <FigureStrip figures={figures} />}
              {top}
            </div>
          )}
          <div
            style={{
              flex: 1,
              minBlockSize: 0,
              paddingBlock: 'var(--tp-sp-3)',
              paddingInline: 'var(--tp-sp-4)',
              ...(table ? { display: 'flex', flexDirection: 'column', overflow: 'hidden' } : { overflowY: 'auto', overscrollBehavior: 'contain' }),
            }}
          >
            {children}
          </div>
          <div
            style={{
              flex: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--tp-sp-3)',
              paddingBlock: 'var(--tp-sp-2-5)',
              paddingInline: 'var(--tp-sp-4)',
              borderBlockStart: '1px solid var(--tp-border)',
            }}
          >
            <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', minInlineSize: 0 }}>{note}</span>
            <Button kind="primary" onClick={close}>
              {tr('common.done')}
            </Button>
          </div>
        </div>
      )}
    >
      {null}
    </Modal>
  );
}

/** The frame's one white list; its rows are LineRows, ruled between (GlobalStyles .tp-lines). */
export function LineList({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <ul
      className="tp-lines"
      data-testid={testId}
      style={{ listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--tp-border)', borderRadius: TILE_RADIUS, background: 'var(--tp-branch-tile)', overflow: 'hidden' }}
    >
      {children}
    </ul>
  );
}

/** One line: what it is (bold), a muted line under it, and its figure or buttons at the end. */
export function LineRow({ main, sub, end }: { main: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <li style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2-5)', minBlockSize: '3rem', paddingBlock: 'var(--tp-sp-1-5)', paddingInline: 'var(--tp-sp-3) var(--tp-sp-2)', fontSize: 'var(--tp-fs-sm)' }}>
      <span style={{ display: 'grid', flex: 1, minInlineSize: 0 }}>
        <span style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{main}</span>
        {sub != null && <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)', overflowWrap: 'anywhere' }}>{sub}</span>}
      </span>
      {end != null && <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', flex: 'none' }}>{end}</span>}
    </li>
  );
}

/** A small heading over one of the frame's lists, when a pop-up has more than one. */
export function LineGroup({ title, testId, children }: { title: string; testId?: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-testid={testId} style={{ display: 'grid', gap: 'var(--tp-sp-1-5)' }}>
      <h3 style={{ margin: 0, fontSize: 'var(--tp-fs-xs)', fontWeight: 600, color: 'var(--tp-muted-fg)' }}>{title}</h3>
      {children}
    </section>
  );
}

/** A figure at a row's end; `tone="warn"` for money still owed. */
export function LineFigure({ children, tone }: { children: ReactNode; tone?: 'warn' }) {
  return <span style={{ fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: tone === 'warn' ? 'var(--tp-warn-fg)' : undefined }}>{children}</span>;
}

/** A read that failed and left nothing to list: the error and Try again. */
export function FrameRetry({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { tr } = useLocale();
  return (
    <div style={{ display: 'grid', gap: 'var(--tp-sp-2)', justifyItems: 'start' }}>
      <ErrorText error={error} style={{ marginBlock: 0 }} />
      <Button size="sm" icon="refresh" onClick={onRetry}>
        {tr('ws.kit.async.retry')}
      </Button>
    </div>
  );
}

/** A 36px square icon button at a row's end (Open booking). */
export function IconSquare({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="tp-tile"
      title={label}
      aria-label={label}
      onClick={onClick}
      style={{
        display: 'grid',
        placeItems: 'center',
        inlineSize: '2.25rem',
        blockSize: '2.25rem',
        padding: 0,
        borderRadius: 'var(--tp-radius-ctl)',
        border: '1px solid var(--tp-border)',
        background: 'var(--tp-branch-tile)',
        color: 'var(--tp-accent-soft-fg)',
      }}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

// ---------------------------------------------------------------------------
// The open tabs, in the frame: a search and kind chips fixed on top, then the
// green table (name, kind, and a three-dot menu for the booking and the café
// cashier), its header fixed while the rows scroll.
// ---------------------------------------------------------------------------

/** The fields the review reads off an open tab (DayClose's OpenTabRow). */
export interface ReviewTab {
  id: string;
  status: string;
  reservation_id: string | null;
  table: unknown;
}

const KIND_CHIP: Record<OpenTabKind, { ground: string; ink: string }> = {
  booking: { ground: 'var(--tp-accent-soft)', ink: 'var(--tp-accent-soft-fg)' },
  table: { ground: 'var(--tp-success-soft)', ink: 'var(--tp-success-fg)' },
  other: { ground: 'var(--tp-breakdown-violet)', ink: 'var(--tp-breakdown-violet-fg)' },
};

/**
 * The Check step's open-tabs dialog. It reads the live list it is given, so a
 * tab settled at the café cashier leaves it on the next refetch.
 */
export function OpenTabsReview<T extends ReviewTab>({ tabs, nameOf, onClose }: { tabs: readonly T[]; nameOf: (tab: T) => string; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<OpenTabKind | 'all'>('all');
  const counts = countOpenTabKinds(tabs);
  const shown = filterOpenTabs(tabs, kind, query, nameOf);
  const kindLabel = (k: OpenTabKind | 'all') => tr(`ws.manager.dayClose.review.kinds.${k}`);
  const chips: { value: OpenTabKind | 'all'; count: number }[] = [{ value: 'all', count: tabs.length }, ...OPEN_TAB_KINDS.map((k) => ({ value: k, count: counts[k] }))];
  const title = tr('ws.manager.dayClose.review.title');

  const columns: Column<T>[] = [
    {
      key: 'name',
      header: tr('ws.manager.dayClose.review.cols.name'),
      truncateTitle: (t) => nameOf(t),
      render: (t) => (
        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', minInlineSize: 0 }}>
          <bdi style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(t)}</bdi>
          {/* Only a tab waiting for its payment says so; "open" is every row here. */}
          {t.status !== 'open' && <TabStatusIndicator status={t.status} size="sm" />}
        </span>
      ),
    },
    {
      key: 'kind',
      header: tr('ws.manager.dayClose.review.cols.kind'),
      width: '10rem',
      render: (t) => {
        const k = openTabKind(t);
        return (
          <span
            style={{
              fontSize: 'var(--tp-fs-xs)',
              fontWeight: 600,
              whiteSpace: 'nowrap',
              borderRadius: 'var(--tp-radius-pill)',
              paddingBlock: 'var(--tp-sp-0)',
              paddingInline: 'var(--tp-sp-2)',
              background: KIND_CHIP[k].ground,
              color: KIND_CHIP[k].ink,
            }}
          >
            {kindLabel(k)}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: <span className="tp-sr-only">{tr('ws.kit.table.rowActions')}</span>,
      width: '4rem',
      align: 'center',
      render: (t) => {
        const actions: RowAction[] = [];
        if (t.reservation_id) {
          const id = t.reservation_id;
          actions.push({ id: 'booking', icon: 'calendar', label: tr('ws.manager.dayClose.openBooking'), onSelect: () => void navigate({ to: '/desk/bookings/$id', params: { id } }) });
        }
        actions.push({ id: 'cashier', icon: 'receipt', label: tr('ws.manager.dayClose.openTab'), onSelect: () => void navigate({ href: tillTabHref(t.id) }) });
        return <RowActions menu actions={actions} label={nameOf(t)} style={{ justifyContent: 'center' }} />;
      },
    },
  ];

  return (
    <DetailFrame
      title={title}
      onClose={onClose}
      testId="day-close-review"
      badge={tabs.length > 0 ? <StatusBadge tone="danger" label={tr('ws.manager.dayClose.review.badge', { count: formatNumber(tabs.length, locale) })} /> : undefined}
      note={tr('ws.manager.dayClose.review.lead')}
      table={tabs.length > 0}
      top={
        tabs.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-2)', alignItems: 'center' }}>
            <SearchField value={query} onChange={setQuery} placeholder={tr('ws.manager.dayClose.review.search')} aria-label={tr('ws.manager.dayClose.review.search')} style={{ flex: '1 1 11rem' }} />
            <div role="group" aria-label={title} style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--tp-sp-1)' }}>
              {chips.map((c) => {
                const on = kind === c.value;
                return (
                  <button
                    key={c.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setKind(c.value)}
                    style={{
                      minBlockSize: '2.25rem',
                      paddingInline: 'var(--tp-sp-2-5)',
                      borderRadius: 'var(--tp-radius-pill)',
                      border: `1px solid ${on ? 'var(--tp-accent)' : 'var(--tp-border)'}`,
                      background: on ? 'var(--tp-accent)' : 'var(--tp-branch-tile)',
                      color: on ? 'var(--tp-accent-contrast)' : 'var(--tp-fg)',
                      font: 'inherit',
                      fontSize: 'var(--tp-fs-xs)',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {kindLabel(c.value)} <span style={{ opacity: 0.75 }}>{formatNumber(c.count, locale)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : undefined
      }
    >
      {tabs.length === 0 ? (
        <EmptyState compact kind="nothingToDo" icon="check" title={tr('ws.manager.dayClose.review.allDone')} />
      ) : (
        <div data-testid="day-close-open-tabs" style={{ ...GREEN_TABLE, flex: '0 1 auto', minBlockSize: 0, display: 'flex', flexDirection: 'column' }}>
          <DataTable<T> fill rows={shown} rowKey={(t) => t.id} columns={columns} emptyContent={tr('ws.manager.dayClose.review.none')} aria-label={title} />
        </div>
      )}
    </DetailFrame>
  );
}

// ---------------------------------------------------------------------------
// First load: the cards' shapes, held until every read has answered, so the
// page arrives whole rather than card by card (and a check card never says
// "0 open" before the tabs are known).
// ---------------------------------------------------------------------------

/** A headline tile's shape: label, figure, a line under it. */
export function TileSkeleton() {
  return (
    <div aria-hidden="true" data-testid="day-close-tile-skeleton" style={{ ...card, display: 'grid', gap: 'var(--tp-sp-2)' }}>
      <Skeleton lines={1} blockSize="0.7rem" style={{ inlineSize: '55%' }} />
      <Skeleton lines={1} blockSize="1.6rem" style={{ inlineSize: '70%' }} />
      <Skeleton lines={1} blockSize="0.7rem" style={{ inlineSize: '40%' }} />
    </div>
  );
}

/** A row of tile shapes, laid out as TileGrid lays the real ones. */
export function TileSkeletons({ count }: { count: number }) {
  return (
    <TileGrid>
      {Array.from({ length: count }, (_, i) => (
        <TileSkeleton key={i} />
      ))}
    </TileGrid>
  );
}

/** A Check step card's shape: the round mark, three lines beside it, and the button's bar at its foot. */
export function CheckCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="day-close-check-skeleton"
      style={{ ...card, display: 'flex', flexDirection: 'column', gap: 'var(--tp-sp-3)', padding: 'var(--tp-sp-4)', borderRadius: 'var(--tp-radius-panel)' }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--tp-sp-3)' }}>
        <Skeleton lines={1} blockSize="2.5rem" style={{ inlineSize: '2.5rem', borderRadius: 'var(--tp-radius-pill)', overflow: 'hidden', flex: 'none' }} />
        <span style={{ display: 'grid', gap: 'var(--tp-sp-1-5)', flex: 1, minInlineSize: 0 }}>
          <Skeleton lines={1} blockSize="0.8rem" style={{ inlineSize: '40%' }} />
          <Skeleton lines={1} blockSize="1.2rem" style={{ inlineSize: '65%' }} />
          <Skeleton lines={1} blockSize="0.8rem" style={{ inlineSize: '50%' }} />
        </span>
      </div>
      <Skeleton lines={1} blockSize="2.5rem" style={{ marginBlockStart: 'auto', borderRadius: 'var(--tp-radius-ctl)', overflow: 'hidden' }} />
    </div>
  );
}
