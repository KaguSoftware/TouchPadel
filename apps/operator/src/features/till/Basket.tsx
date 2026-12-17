/**
 * The unsent basket (spec TabLineList, `editable` = true). Lines are freely
 * editable until F2 / "Place order" — after that they live on the tab and
 * TabDetailPanel owns them (void = waste, never delete).
 *
 * PHYSICALLY FIXED. Folded, the basket's height is the same from the first
 * paint to the last line of a shift, and its caller lays the item grid out
 * above it, never under it: the list scrolls, the status
 * line is reserved empty, and the Send button is mounted from the first paint
 * — disabled with its reason rather than absent. A cashier adding the fourth
 * item is already moving towards the fifth tile, and every one of those three
 * used to shift the grid under that finger (rulebook 11.5).
 */
import type { CSSProperties } from 'react';
import { formatIQD, formatNumber } from '@touch/i18n';
import { useLocale } from '../../lib/i18n';
import { Button, ErrorText } from '../../components/ui';
import { Kbd, SegmentedControl } from '../../components/kit';
import { Icon } from '../../components/icons';
import { basketLineEstimate, type BasketLine, type OrderService } from './tillData';
import { BASKET_LIST_OPEN, BASKET_NOTE_BLOCK_SIZE, kvRow, muted, numeric, reservedStatusLine, sectionTitle } from './tillStyles';

/** A − or + in a line's stepper: a compact square, little padding round the glyph. */
const stepBtn: CSSProperties = {
  border: 'none',
  borderRadius: 0,
  inlineSize: '2rem',
  minBlockSize: '2rem',
  blockSize: '2rem',
  padding: 0,
};

export function Basket({
  lines,
  forLabel,
  service,
  serviceSpot,
  onService,
  sending,
  error,
  notice = null,
  canSend,
  blockedReason,
  onBump,
  onNote,
  onRemove,
  onClear,
  onSend,
  expanded,
  onToggleExpanded,
  orderNote = '',
  onOrderNote,
}: {
  lines: readonly BasketLine[];
  /** The tab the basket will be sent to, or null when none is chosen. */
  forLabel?: string | null;
  /** 0351: how this send reaches the guest; null with no tab chosen (the control stays, disabled). */
  service: OrderService | null;
  /** "Table 4" or the court's name, for "Bring to …"; null when the tab names no spot. */
  serviceSpot: string | null;
  onService: (service: OrderService) => void;
  /** 0456: one note for the whole order, always open; the makers and managers see it. */
  orderNote?: string;
  onOrderNote?: (note: string) => void;
  sending: boolean;
  error: unknown;
  /**
   * F-32: a send that is not simply landing, said where the basket is — "No
   * connection. Saving the order on this till…" while an offline send is on
   * its way to the queue (mutate() answers only after its 8 s wait). Once it
   * is queued, KitchenSendStatus says so (F-11).
   */
  notice?: string | null;
  canSend: boolean;
  /** Why Send cannot be pressed right now — rulebook 4.3. Presentation only. */
  blockedReason?: string;
  onBump: (key: string, delta: number) => void;
  /** Open the note dialog for one line — the only place an unsent line's note is edited. */
  onNote: (key: string) => void;
  onRemove: (key: string) => void;
  onClear: () => void;
  onSend: () => void;
  /** Opened to its tall height; the caller reserves both heights. */
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const { tr, locale } = useLocale();
  const total = lines.reduce((s, l) => s + basketLineEstimate(l), 0);
  const itemCount = lines.reduce((s, l) => s + l.qty, 0);

  return (
    <section
      aria-label={tr('ws.cashier.till.basket.title')}
      style={{
        minBlockSize: 0,
        display: 'grid',
        /* Every row sizes to its own content, in reading order: heading,
           lines, status, then the estimate and Send. The box is the last item
           of its caller's column, so a taller list moves the TOP of the
           basket up and never the bottom. The lines row alone may give way
           (`minmax(0, 1fr)`): when the caller has less room than the open
           list asks for, the list scrolls in what is left instead of the
           basket pushing Send off the screen. With room to spare the row is
           exactly its content, so nothing moves. */
        gridTemplateRows: 'auto minmax(0, 1fr) auto auto',
        // An auto column sizes to its widest unbreakable content — the
        // "Basket for <tab>" heading — and pushed Send past the menu column.
        gridTemplateColumns: 'minmax(0, 1fr)',
        /* NO row gap. Closed, the list row is not rendered, and a grid `gap`
           would take its spacing away with it — three children have two gaps
           where four have three — which lifted the estimate and Send by one
           gap every time the basket was closed. The rows carry their own
           spacing instead, so removing one changes nothing below it. */
        columnGap: 'var(--tp-sp-1-5)',
      }}
    >
      {/* Reserved: "Clear basket" only exists while there are lines, and
          without a floor under the row the list below it started 0.6rem
          higher on an empty basket than on a full one. */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 'var(--tp-sp-2)',
          minBlockSize: 'var(--tp-sp-6)',
          marginBlockEnd: 'var(--tp-sp-1-5)',
        }}
      >
        {/* Which tab this lands on, said where the lines are. The old "1 unsent"
            counted LINES, so two coffees on one line read as one thing. */}
        <h3 style={{ ...sectionTitle, minInlineSize: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {forLabel ? (
            <>
              {tr('ws.cashier.till.basket.titleFor')} <bdi style={{ color: 'var(--tp-fg)' }}>{forLabel}</bdi>
            </>
          ) : (
            tr('ws.cashier.till.basket.title')
          )}
          {/* UNITS, not lines: two coffees on one line are two things to make,
              and the count is what the heading is for once the list is folded
              down to a line or two. */}
          {itemCount > 0 && (
            <span style={{ ...muted, fontWeight: 400, marginInlineStart: 'var(--tp-sp-1)' }}>
              ({formatNumber(itemCount, locale)})
            </span>
          )}
        </h3>
        <span style={{ display: 'flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
          {lines.length > 0 && (
            <Button kind="ghost" size="sm" icon="x" disabled={sending} onClick={onClear}>
              {tr('ws.cashier.till.basket.clear')}
            </Button>
          )}
          {/* The basket is short by default — one line, so the item grid keeps
              the screen — and opens TALLER to check a long order before
              sending. Both heights are reserved by the caller, so the tiles
              above move once, when the cashier asks, and never while lines are
              landing (rulebook 11.5). */}
          <Button
            kind="ghost"
            size="sm"
            aria-expanded={expanded}
            aria-label={
              expanded
                ? tr('ws.cashier.till.basket.collapse')
                : tr('ws.cashier.till.basket.expand')
            }
            title={
              expanded
                ? tr('ws.cashier.till.basket.collapse')
                : tr('ws.cashier.till.basket.expand')
            }
            onClick={onToggleExpanded}
          >
            {/* One glyph, TURNED between the two states rather than swapped
                for its mirror image mid-animation. The rotation sits on this
                span, not on the button, so the focus ring and the hit box
                stay where they are. */}
            <span
              style={{
                display: 'inline-flex',
                transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform var(--tp-dur-base) var(--tp-ease-settle)',
              }}
            >
              <Icon name="chevronUp" size={14} />
            </span>
          </Button>
        </span>
      </div>

      {/* Ordinary flow, in reading order: the lines sit under the heading and
          over the estimate.

          The row stays MOUNTED in both states and animates between no height
          and its cap — unmounting it would have nothing to transition from,
          and the lines would appear and vanish instantly under a basket that
          was itself sliding. Its own margin goes with it, so closed the row
          takes no space at all and nothing below it moves (the grid carries no
          row gap for exactly that reason). `visibility` follows the height so
          a closed list is out of the tab order rather than a zero-height strip
          still holding focusable buttons. */}
      <div
        aria-hidden={!expanded}
        style={{
          /* A CAP, not a height: three lines take three lines' room and the
             basket is that much shorter, while a fifth line starts the scroll
             instead of making the basket taller. `50vh` is the backstop on a
             short window. */
          maxBlockSize: expanded ? `min(${BASKET_LIST_OPEN}, 50vh)` : 0,
          overflowY: expanded ? 'auto' : 'hidden',
          overflowX: 'hidden',
          marginBlockEnd: expanded ? 'var(--tp-sp-1-5)' : 0,
          visibility: expanded ? 'visible' : 'hidden',
          transition:
            'max-block-size var(--tp-dur-base) var(--tp-ease-settle),' +
            ' margin-block-end var(--tp-dur-base) var(--tp-ease-settle),' +
            ' visibility var(--tp-dur-base)',
        }}
      >
        {lines.length === 0 ? (
          <p style={muted}>{tr('op.till.emptyBasket')}</p>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
            {lines.map((l) => (
              <li
                key={l.key}
                /* Each line on its own card. Against the basket's flat ground
                   four lines read as one block of text with buttons in it, and
                   the row a cashier is aiming a −/+ at had no edges. */
                style={{
                  ...kvRow,
                  alignItems: 'center',
                  gap: 'var(--tp-sp-1-5)',
                  flexWrap: 'wrap',
                  background: 'var(--tp-surface)',
                  border: '1px solid var(--tp-border)',
                  borderRadius: 'var(--tp-radius-ctl)',
                  paddingBlock: 'var(--tp-sp-1)',
                  paddingInline: 'var(--tp-sp-2)',
                }}
              >
                <span style={{ minInlineSize: '8rem', flex: 1 }}>
                  <span>
                    {l.qty}× {l.itemName} ({l.variantName})
                  </span>
                  {l.modifiers.length > 0 && (
                    <span style={{ color: 'var(--tp-muted-fg)' }}>
                      {' — '}
                      {l.modifiers.map((m) => m.name).join(', ')}
                    </span>
                  )}
                  {l.notes && (
                    <span style={{ display: 'block', ...muted, fontStyle: 'italic' }}>
                      <bdi>{l.notes}</bdi>
                    </span>
                  )}
                </span>
                <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-0)', alignItems: 'center', flexShrink: 0, marginInlineStart: 'auto' }}>
                  <span style={{ ...numeric, marginInlineEnd: 'var(--tp-sp-1)' }}>
                    <bdi>{formatIQD(basketLineEstimate(l), locale)}</bdi>
                  </span>
                  {/* The note lives with the line, not in a screen the cashier
                      has to go back to: this is the only chance to say "extra
                      shot" before F2 sends the line to the kitchen. Set notes
                      tint the glyph AND rename the button, so the state is not
                      carried by colour alone (rulebook 6.4). */}
                  <Button
                    kind="ghost"
                    icon="note"
                    aria-label={l.notes ? tr('ws.cashier.till.note.edit') : tr('ws.cashier.till.note.add')}
                    title={l.notes ? l.notes : tr('ws.cashier.till.note.add')}
                    disabled={sending}
                    onClick={() => onNote(l.key)}
                    style={l.notes ? { color: 'var(--tp-accent)' } : undefined}
                  />
                  {/* The item sheet's joined −/+ stepper, at the row's button
                      size (the count is already in the line's "2×"). − is
                      dead at one rather than deleting the line: × is the way
                      out, and it is next to the stepper. */}
                  <span
                    role="group"
                    aria-label={tr('op.till.qty')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'stretch',
                      // An inset outline, not a border: a border would add 2px
                      // round the buttons.
                      outline: '1px solid var(--tp-border-strong)',
                      outlineOffset: '-1px',
                      borderRadius: 'var(--tp-radius-ctl)',
                      overflow: 'hidden',
                    }}
                  >
                    <Button
                      kind="ghost"
                      icon="minus"
                      aria-label="−1"
                      disabled={sending || l.qty <= 1}
                      onClick={() => onBump(l.key, -1)}
                      style={{ ...stepBtn, borderInlineEnd: '1px solid var(--tp-border)' }}
                    />
                    <Button
                      kind="ghost"
                      icon="plus"
                      aria-label="+1"
                      disabled={sending}
                      onClick={() => onBump(l.key, 1)}
                      style={stepBtn}
                    />
                  </span>
                  <Button kind="ghost" icon="x" aria-label={tr('ws.cashier.till.basket.remove')} disabled={sending} onClick={() => onRemove(l.key)} />
                </span>
              </li>
            ))}
          </ul>
            )}
      </div>
      {/*
        One reserved line, three occupants, never two at once. `sending` used to
        be announced from the tab pane on the far side of the screen, which is
        the one place a cashier watching the basket is not looking.
      */}
      <div style={{ ...reservedStatusLine, marginBlockEnd: 'var(--tp-sp-1-5)' }}>
        {error != null ? (
          <ErrorText error={error} style={{ marginBlock: 0 }} />
        ) : notice ? (
          <span role="status" data-testid="basket-send-notice" style={{ ...muted, display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
            <Icon name={sending ? 'refresh' : 'clock'} size={13} /> {notice}
          </span>
        ) : sending ? (
          <span role="status" style={{ ...muted, display: 'inline-flex', alignItems: 'center', gap: 'var(--tp-sp-1)' }}>
            <Icon name="refresh" size={13} /> {tr('ws.cashier.till.basket.sending')}
          </span>
        ) : !canSend && blockedReason ? (
          <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }}>{blockedReason}</span>
        ) : null}
      </div>

      {/* The Send target is mounted whether or not there is anything to send:
          it is the second-most-pressed control on the till and it must be in
          the same place at the start of a line as at the end of one. */}
      <div style={{ display: 'grid', gap: 'var(--tp-sp-1-5)' }}>
        {/* 0351: pick up or bring it, chosen per send. Mounted from the first
            paint like Send (the folded height counts its row), so the choice is
            always in the same place, right above the button it changes. */}
        <SegmentedControl<OrderService>
          block
          aria-label={tr('ws.cashier.till.basket.service')}
          value={service ?? 'deliver'}
          onChange={onService}
          options={[
            {
              value: 'deliver',
              icon: 'arrowEnd',
              label: serviceSpot
                ? tr('ws.cashier.till.basket.deliverTo', { spot: serviceSpot })
                : tr('ws.cashier.till.basket.deliver'),
              disabled: service === null || sending,
              testId: 'basket-service-deliver',
            },
            {
              value: 'pickup',
              icon: 'package',
              label: tr('ws.cashier.till.basket.pickup'),
              disabled: service === null || sending,
              testId: 'basket-service-pickup',
            },
            {
              value: 'takeaway',
              icon: 'package',
              label: tr('ws.cashier.till.basket.takeaway'),
              disabled: service === null || sending,
              testId: 'basket-service-takeaway',
            },
          ]}
        />
        <input
          type="text"
          value={orderNote}
          maxLength={500}
          disabled={service === null || sending}
          onChange={(e) => onOrderNote?.(e.target.value)}
          placeholder={tr('ws.cashier.till.basket.orderNote')}
          aria-label={tr('ws.cashier.till.basket.orderNote')}
          data-testid="basket-order-note"
          style={{
            // Fixed, so the folded basket is the same height empty or typed in.
            boxSizing: 'border-box',
            blockSize: BASKET_NOTE_BLOCK_SIZE,
            font: 'inherit',
            fontSize: 'var(--tp-fs-sm)',
            paddingInline: 'var(--tp-sp-2)',
            paddingBlock: 'var(--tp-sp-1-5)',
            border: '1px solid var(--tp-border)',
            borderRadius: 'var(--tp-radius-ctl)',
            background: 'var(--tp-surface)',
            color: 'inherit',
          }}
        />
        {/* An estimate from the cached menu; the server prices the ticket. One
            word says that — the two-line disclaimer under it said it at length
            on every sale. It reads as a row of its own above Send, which then
            takes the full width the way Cash and Card do in the other pane;
            side by side, Send was sized by its label and sat short of the
            edge. */}
        <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 'var(--tp-sp-2)' }}>
          <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }}>{tr('ws.cashier.till.basket.estimate')}</span>
          <strong style={numeric}>
            <bdi>{formatIQD(total, locale)}</bdi>
          </strong>
        </span>
        {/* Same weight as Cash and Card across the pane: Send is the other
            control a till presses all shift, and at `lg` beside their `xl` it
            read as the lesser of the three. */}
        <Button
          kind="primary"
          size="xl"
          icon="flame"
          busy={sending}
          disabled={!canSend}
          title={!canSend && blockedReason ? blockedReason : 'F2'}
          aria-label={tr('op.till.sendOrder')}
          style={{ inlineSize: '100%' }}
          onClick={onSend}
        >
          {tr('op.till.sendOrder')} <Kbd>F2</Kbd>
        </Button>
      </div>
    </section>
  );
}
