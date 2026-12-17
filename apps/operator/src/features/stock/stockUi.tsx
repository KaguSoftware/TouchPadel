/**
 * Presentation pieces every stock screen shares.
 *
 * Quantities always carry their unit, in the reader's language ("2,000 g",
 * "2 قطعة" style with Latin digits): a bare "2000" beside an ingredient is not
 * a figure anyone can act on, and the old screens printed raw codes ("(pc)")
 * in Arabic too.
 *
 * Costs per unit are fractional (2.5 IQD a gram), which the kit's `Money`
 * refuses by design — it throws on a non-integer so float bugs surface. The
 * Expiry screen and the history drawer crashed on exactly that. `cost()` here
 * formats a per-unit cost as a plain number with the currency after it; whole
 * amounts still go through `Money`.
 *
 * `AttentionList` is the stock twin of the Today screen's "Needs you now": each
 * row says how many, what, what to do in a sentence, and has one button that
 * opens exactly those items. The visual language (count block, severity only
 * on the count) is shared with ../ops/OpsVisuals on purpose.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { formatNumber } from '@touch/i18n';
import { useLocale } from '../../lib/i18n';
import { Button, Field, inputStyle } from '../../components/ui';
import { Icon, type IconName } from '../../components/icons';
import { MessagePresenter, SegmentedControl } from '../../components/kit';
import { MARK, MARK_FG, MARK_SOFT, type MarkTone } from '../ops/OpsVisuals';
import { MOVABLE_STORES, storeOf, type StockLocation } from './storeLogic';
import { joinBoxes, splitBoxes } from './stockLogic';

const UNITS = ['g', 'ml', 'pc'] as const;
type Unit = (typeof UNITS)[number];
const isUnit = (u: string): u is Unit => (UNITS as readonly string[]).includes(u);

export function useStockFormat() {
  const { tr, locale } = useLocale();
  const unit = (u: string) => (isUnit(u) ? tr(`op.stock.unit.${u}`) : u);
  /** The unit for one of it: "1 pc", "cost per pc" (never "1 pcs"). */
  const one = (u: string) => (isUnit(u) ? tr(`op.stock.unitOne.${u}`) : u);
  const num = (n: number) => formatNumber(Number(n), locale);
  const unitFor = (n: number, u: string) => (Math.abs(Number(n)) === 1 ? one(u) : unit(u));
  return {
    unit,
    one,
    num,
    /** "2,000 g", "1 pc" */
    qty: (n: number, u: string) => tr('op.stock.qty', { qty: num(n), unit: unitFor(n, u) }),
    /** "+40 pcs" / "−40 pcs" — the sign is always printed on a change. */
    change: (n: number, u: string) =>
      tr('op.stock.qty', { qty: `${Number(n) > 0 ? '+' : Number(n) < 0 ? '−' : ''}${num(Math.abs(Number(n)))}`, unit: unitFor(n, u) }),
    /**
     * "10 boxes + 6 pcs" for an item counted in boxes (boxSizeOf), else the
     * plain quantity. A whole number of boxes drops the loose part.
     */
    boxes: (n: number, size: number | null, u: string) => {
      if (size === null || Number(n) <= 0) return tr('op.stock.qty', { qty: num(n), unit: unitFor(n, u) });
      const { boxes, loose } = splitBoxes(Number(n), size);
      if (boxes === 0) return tr('op.stock.qty', { qty: num(loose), unit: unitFor(loose, u) });
      const b = tr(boxes === 1 ? 'op.stock.boxOne' : 'op.stock.boxMany', { n: num(boxes) });
      return loose === 0 ? b : tr('op.stock.boxesAndLoose', { boxes: b, loose: tr('op.stock.qty', { qty: num(loose), unit: unitFor(loose, u) }) });
    },
    /** "2.5 IQD" — per-unit costs are fractional; see the file comment. */
    cost: (n: number | null) => (n === null ? '—' : tr('op.stock.iqd', { amount: num(n) })),
  };
}

/**
 * A quantity lined up on its decimal point down a column (Sait, 2026-10-19):
 * the whole part right-aligned, the fraction in a slot of its own that stays
 * empty for whole numbers, so 2.4, 46 and 212 line up. Takes the already
 * formatted number; the unit lives in its own column.
 */
export function AlignedQty({ text, muted }: { text: string; muted?: boolean }) {
  const m = /^(.*?)([.\u066B]\d+)$/.exec(text);
  return (
    <span dir="ltr" style={{ display: 'inline-flex', justifyContent: 'flex-end', fontVariantNumeric: 'tabular-nums', color: muted ? 'var(--tp-muted-fg)' : undefined }}>
      <span>{m ? m[1] : text}</span>
      <span style={{ display: 'inline-block', minInlineSize: '3ch', textAlign: 'start' }}>{m ? m[2] : ''}</span>
    </span>
  );
}

/** Name + prepared marker, the way every stock table leads a row. */
export function IngredientName({ name, prepared, strong }: { name: string; prepared?: boolean; strong?: boolean }) {
  const { tr } = useLocale();
  return (
    <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-1-5)', alignItems: 'baseline', flexWrap: 'wrap' }}>
      <bdi style={{ fontWeight: strong ? 600 : undefined }}>{name}</bdi>
      {prepared && <span style={{ fontSize: 'var(--tp-fs-xs)', color: 'var(--tp-muted-fg)' }}>{tr('op.stock.prepared')}</span>}
    </span>
  );
}

export interface AttentionItem {
  key: string;
  count: number;
  tone: Exclude<MarkTone, 'neutral' | 'success'>;
  icon?: IconName;
  title: string;
  hint: string;
  action?: { label: string; onClick: () => void };
}

/**
 * The rows with a count above zero, or one green line when there are none.
 * `clear` is that line's sentence.
 */
export function AttentionList({ items, clear, compact }: { items: readonly AttentionItem[]; clear: string; compact?: boolean }) {
  const { locale } = useLocale();
  const live = items.filter((i) => i.count > 0);
  if (live.length === 0) {
    return (
      <p style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-2)', fontWeight: 600, color: MARK_FG.success, margin: 0 }}>
        <Icon name="checkCircle" size={18} style={{ color: MARK.success, flex: '0 0 auto' }} />
        {clear}
      </p>
    );
  }
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-2)' }}>
      {live.map((a) => (
        <li
          key={a.key}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--tp-sp-3)',
            flexWrap: 'wrap',
            paddingBlock: compact ? 'var(--tp-sp-1-5)' : 'var(--tp-sp-2)',
            paddingInline: 'var(--tp-sp-2)',
            borderRadius: 'var(--tp-radius-ctl)',
            background: 'var(--tp-surface-2)',
          }}
        >
          <span
            style={{
              display: 'grid',
              placeItems: 'center',
              minInlineSize: '3rem',
              blockSize: compact ? '2.25rem' : '2.5rem',
              paddingInline: 'var(--tp-sp-2)',
              borderRadius: 'var(--tp-radius-ctl)',
              background: MARK_SOFT[a.tone],
              color: MARK_FG[a.tone],
              fontSize: 'var(--tp-fs-lg)',
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatNumber(a.count, locale)}
          </span>
          <span style={{ display: 'grid', gap: 'var(--tp-sp-0)', flex: '1 1 16rem', minInlineSize: 0 }}>
            <strong style={{ color: 'var(--tp-fg)' }}>{a.title}</strong>
            <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{a.hint}</span>
          </span>
          {a.action && (
            <Button size="sm" iconEnd="arrowUpRight" onClick={a.action.onClick}>
              {a.action.label}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A quiet sentence under a table or form — the one place a rule is explained. */
export function Footnote({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <p style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'flex-start', fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', margin: 0, ...style }}>
      <Icon name="info" size={15} style={{ flex: '0 0 auto', marginBlockStart: '0.15rem' }} />
      <span>{children}</span>
    </p>
  );
}

// ---------------------------------------------------------------------------
// Touch Shop (0143): café stock vs shop stock on the shared stock screens.
// ---------------------------------------------------------------------------

export type StockKindFilter = 'all' | 'cafe' | 'shop';

/** 'shop' = retail stock rows; 'cafe' = everything else (purchased and prepared). */
export function matchesKind(kind: string | null | undefined, filter: StockKindFilter): boolean {
  if (filter === 'all') return true;
  return filter === 'shop' ? kind === 'retail' : kind !== 'retail';
}

/** Café / Shop / All. Screens render it only when the venue holds any shop stock. */
export function KindFilter({ value, onChange }: { value: StockKindFilter; onChange: (v: StockKindFilter) => void }) {
  const { tr } = useLocale();
  return (
    <SegmentedControl<StockKindFilter>
      value={value}
      onChange={onChange}
      aria-label={tr('ws.manager.stock.kindFilter.label')}
      options={[
        { value: 'all', label: tr('ws.manager.stock.kindFilter.all') },
        { value: 'cafe', label: tr('ws.manager.stock.kindFilter.cafe') },
        { value: 'shop', label: tr('ws.manager.stock.kindFilter.shop') },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------
// The two stores (wave5-addendum-2026-09-25 §2.8, §5.2)
// ---------------------------------------------------------------------------

/** A store's name, "Cafe store" / "Bakery store"; a value this build does not know prints as sent. */
export function useStoreName() {
  const { tr } = useLocale();
  return (location: unknown) => {
    const store = storeOf(location);
    return store ? tr(`work.store.${store}`) : typeof location === 'string' ? location : '—';
  };
}

/**
 * Which store a write goes into or comes out of: "Cafe store / Bakery store"
 * as one segmented control under a label. A store that cannot take the write
 * stays visible, disabled, with the reason under it. The shop store (0245) is
 * never offered here: the shop desk's pages have one store and no picker.
 */
export function StorePicker({
  label,
  value,
  onChange,
  bakeryOff,
  disabled,
  hint,
  stores = MOVABLE_STORES,
  'data-testid': testId,
}: {
  label: string;
  value: StockLocation;
  onChange: (next: StockLocation) => void;
  /** The reason the bakery store cannot take this write, or undefined when it can. */
  bakeryOff?: string;
  disabled?: boolean;
  hint?: ReactNode;
  /** The stores offered, the café's two by default. */
  stores?: readonly StockLocation[];
  'data-testid'?: string;
}) {
  const { tr } = useLocale();
  return (
    <div data-testid={testId}>
      <Field label={label} group hint={bakeryOff ?? hint} style={{ marginBlockEnd: 0 }}>
        <SegmentedControl<StockLocation>
          value={value}
          onChange={onChange}
          aria-label={label}
          options={stores.map((s) => ({
            value: s,
            label: tr(`work.store.${s}`),
            disabled: disabled || (s === 'bakery' && bakeryOff !== undefined),
          }))}
        />
      </Field>
    </div>
  );
}

/**
 * A manager's count is open at the store this write goes into, so the server
 * would refuse it (STORE_BEING_COUNTED): said before the form is filled, with
 * the way to the count.
 */
export function StoreCountedNotice({ store }: { store: StockLocation }) {
  const { tr } = useLocale();
  const navigate = useNavigate();
  const countsTo = store === 'shop' ? '/shop/counts' : '/stock/counts';
  return (
    <MessagePresenter
      tone="refused"
      message={
        <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{tr('ws.stores.picker.beingCounted', { store: tr(`ws.stores.inSentence.${store}`) })}</span>
          <Button size="sm" kind="ghost" iconEnd="arrowUpRight" onClick={() => void navigate({ to: countsTo })}>
            {tr('ws.stores.picker.openCounts')}
          </Button>
        </span>
      }
    />
  );
}

/**
 * A piece count entered as boxes plus loose pieces (eggs: 30 to a box). The
 * line keeps ONE quantity in pieces (`value`); the two boxes are what a person
 * types. While typing they stay as typed; on leaving the pair a full box of
 * loose pieces folds into the boxes (35 loose -> one more box and 5).
 */
export function BoxQtyInput({
  value,
  size,
  onChange,
  label,
  disabled,
  invalid,
  describedBy,
}: {
  value: string;
  size: number;
  onChange: (pieces: string) => void;
  label: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { tr } = useLocale();
  const fmt = useStockFormat();
  const split = (v: string): [string, string] => {
    if (v.trim() === '') return ['', ''];
    const n = Number(v);
    if (!Number.isFinite(n)) return ['', v];
    const { boxes, loose } = splitBoxes(n, size);
    return [boxes === 0 ? '' : String(boxes), loose === 0 && boxes > 0 ? '' : String(loose)];
  };
  const [typed, setTyped] = useState<[string, string]>(() => split(value));
  // A value set from outside (a receipt draft, a reload) replaces what is shown.
  const shownTotal = joinBoxes(typed[0], typed[1], size);
  if (shownTotal !== null && shownTotal !== value.trim() && !(shownTotal === '' && value.trim() === '')) {
    const next = split(value);
    if (next[0] !== typed[0] || next[1] !== typed[1]) setTyped(next);
  }
  const set = (boxes: string, loose: string) => {
    const b = boxes.replace(/[^0-9]/g, '').slice(0, 7);
    const l = loose.replace(/[^0-9]/g, '').slice(0, 7);
    setTyped([b, l]);
    const total = joinBoxes(b, l, size);
    if (total !== null) onChange(total);
  };
  const box: CSSProperties = {
    ...inputStyle,
    inlineSize: '4.5rem',
    textAlign: 'end',
    borderColor: invalid ? 'var(--tp-danger)' : undefined,
  };
  const small: CSSProperties = { color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-xs)' };
  return (
    <span
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setTyped(split(value));
      }}
      style={{ display: 'inline-grid', gap: 'var(--tp-sp-1)', justifyItems: 'end' }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
        <input
          style={box}
          dir="ltr"
          inputMode="numeric"
          aria-label={`${label}: ${tr('op.stock.boxes')}`}
          aria-invalid={invalid || undefined}
          value={typed[0]}
          disabled={disabled}
          placeholder="0"
          onChange={(e) => set(e.target.value, typed[1])}
        />
        <span style={small}>{tr('op.stock.boxes')}</span>
        <input
          style={box}
          dir="ltr"
          inputMode="numeric"
          aria-label={`${label}: ${tr('op.stock.loose')}`}
          aria-invalid={invalid || undefined}
          value={typed[1]}
          disabled={disabled}
          placeholder="0"
          onChange={(e) => set(typed[0], e.target.value)}
        />
        <span style={small}>{tr('op.stock.loose')}</span>
      </span>
      <bdi style={small}>
        {tr('op.stock.boxOf', { size: fmt.num(size) })}
        {value.trim() !== '' && Number.isFinite(Number(value)) ? ` · ${fmt.qty(Number(value), 'pc')}` : ''}
      </bdi>
    </span>
  );
}
