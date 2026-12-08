/**
 * A select whose popup we draw ourselves.
 *
 * A native <select> hands its open menu to the platform: on macOS AppKit
 * positions that menu so the CHOSEN row sits over the closed control, which
 * means the list overlaps the control's own border and no CSS can move,
 * clip or restyle it — it is not in the page's layer at all. Everywhere the
 * operator needs the open state to look like the rest of the app, the popup
 * has to be ours.
 *
 * It is deliberately the same machinery as RowActions in kit.tsx: a
 * position:fixed panel measured off the trigger's rect, dismissed on scroll
 * rather than chased, closed on outside pointerdown and on Escape. Fixed
 * because the analytics bar is itself sticky and its ancestors scroll — an
 * absolutely-positioned panel would be clipped by them.
 *
 * The panel is PORTALLED to <body>, and that is load-bearing rather than
 * tidiness. The analytics bar carries backdrop-filter (its frosted ground),
 * and a filtered element becomes a CONTAINING BLOCK for fixed-position
 * descendants AND its own stacking context. Rendered in place, the panel's
 * viewport coordinates would resolve against the bar — it hung ~22px low —
 * and the bar's z-index would trap it beneath the charts it must cover, no
 * matter how high --tp-z-popover goes. A portal escapes both.
 *
 * What the native control gave for free and is re-implemented below:
 * roving focus with the arrow keys, Home/End, Enter/Space to commit, Escape
 * to cancel, type-ahead, and the aria listbox contract (aria-activedescendant
 * on the trigger, aria-selected on the rows). Keep those working; they are
 * the reason a native select is the default elsewhere in the app.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';
import { useLocale } from '../lib/i18n';

export interface SelectMenuOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  /** A mark beside the label, on the row and on the closed control, on one line with it. */
  icon?: IconName;
}

/**
 * How long a run of keystrokes counts as one type-ahead word. 600ms was too
 * short for someone hunting the keyboard for the second letter: each key
 * started a fresh search, so "ch" jumped to the first "h". The typed word is
 * now shown at the top of the panel, so a longer window never feels stuck.
 */
const TYPEAHEAD_MS = 1500;

/**
 * The row the typed word points at: a label that starts with it first, then
 * one with a word that starts with it ("oil" finds "Olive oil"), then any
 * label that contains it at all.
 */
export function typeaheadMatch(options: readonly { label: string; disabled?: boolean }[], text: string): number {
  const q = text.toLowerCase();
  if (q.trim() === '') return -1;
  const enabled = (pred: (label: string) => boolean) =>
    options.findIndex((o) => !o.disabled && pred(o.label.toLowerCase()));
  const prefix = enabled((l) => l.startsWith(q));
  if (prefix >= 0) return prefix;
  const word = enabled((l) => l.split(/\s+/).some((w) => w.startsWith(q.trim())));
  if (word >= 0) return word;
  return enabled((l) => l.includes(q));
}

export function SelectMenu<T extends string>({
  value,
  onChange,
  options,
  disabled,
  id,
  style,
  className,
  placeholder,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
}: {
  value: T | '';
  onChange: (next: T) => void;
  options: readonly SelectMenuOption<T>[];
  disabled?: boolean;
  id?: string;
  /** Applied to the trigger, so callers keep styling it like an input. */
  style?: CSSProperties;
  /** Also on the trigger — the analytics bar passes its glass class here. */
  className?: string;
  /** Shown on the trigger while nothing is chosen; never itself choosable. */
  placeholder?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const { dir } = useLocale();
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const typed = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  // The same word, for display; cleared when the window runs out.
  const [query, setQuery] = useState('');
  const queryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(queryTimer.current), []);

  // Panel geometry is measured once per open, like RowActions: the bar is
  // sticky and a scroll would leave the panel behind, so movement dismisses.
  const [box, setBox] = useState<{
    start: number;
    blockStart: number;
    minInlineSize: number;
    /** How wide it may grow before the viewport edge, same idea as the height. */
    maxInlineSize: number;
    /** How tall the list may be before it scrolls, given the room available. */
    maxBlockSize: number;
  } | null>(null);
  // The row the keyboard is on. Mouse hover does NOT move it: a pointer
  // drifting across the panel must not retarget what Enter would commit.
  const [active, setActive] = useState(0);

  const open = box !== null;
  // Where the trigger was when the panel was measured: a scroll dismisses only
  // when it actually moved the trigger off that spot (see the listener below).
  const anchor = useRef<{ y: number; x: number } | null>(null);
  const selectedIndex = options.findIndex((o) => o.value === value);

  const close = useCallback((focusTrigger: boolean) => {
    setBox(null);
    typed.current = { text: '', at: 0 };
    setQuery('');
    if (focusTrigger) triggerRef.current?.focus();
  }, []);

  const openPanel = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    anchor.current = { y: rect.top, x: rect.left };
    // Fit the panel to the room the trigger actually has. A fixed 18rem list
    // hung off the bottom of the window whenever its trigger sat low — the
    // business-day picker inside the analytics Settings panel is the case
    // that showed it, but it is every dropdown near the foot of a screen.
    const GAP = 4;
    const GUTTER = 8;
    const IDEAL = 18 * 16;
    const below = window.innerHeight - rect.bottom - GAP - GUTTER;
    const above = rect.top - GAP - GUTTER;
    // Drop below unless there is meaningfully more room above: a menu that
    // flips for a few pixels' gain is a menu that moves under the hand.
    const flip = below < Math.min(IDEAL, above) && above > below;
    const room = Math.max(flip ? above : below, 0);
    setBox({
      // insetInlineStart is resolved by the browser against the panel's own
      // direction, which it inherits from <html> through the portal: in
      // Arabic it already measures from the RIGHT edge. So the value handed
      // over is the same rect.left in both directions, and flipping it here
      // as well double-flipped it — the panel's right edge landed ~24px past
      // the trigger's whenever the panel was the wider of the two.
      start: dir === 'rtl' ? window.innerWidth - rect.right : rect.left,
      // When it flips, the panel is pinned by its own block-end instead, so
      // it grows upward from just above the trigger.
      blockStart: flip ? -(window.innerHeight - rect.top + GAP) : rect.bottom,
      minInlineSize: rect.width,
      // Only as a last resort, when the list is wider than the whole window:
      // the rows do not wrap, so a cap tighter than this would CLIP a label
      // rather than fit it. Staying on screen is the slide's job below.
      maxInlineSize: Math.max(window.innerWidth - 2 * GUTTER, 0),
      maxBlockSize: Math.min(IDEAL, room),
    });
    // Open onto the current choice, the way the native menu does.
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
  }, [dir, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    // The panel is measured once and does not chase its trigger, so a scroll
    // of the PAGE dismisses it. A scroll of the panel's OWN list must not:
    // the listener is in the capture phase (it has to be, to hear scrolls on
    // any ancestor scroller, which do not bubble), so it also hears the
    // panel's own — which closed the menu the instant a long list was
    // scrolled, and is why they could not be scrolled at all.
    //
    // Nor may a scroll that left the trigger where it was. Scroll events are
    // dispatched on the frame AFTER the scroll, so a scroll that finished just
    // before the click (a scroll-into-view straight before it, a scroller
    // behind a dialog settling) arrived after the panel had opened and shut it
    // at once: the desk's Duration menu, in a New booking dialog scrolled 5px
    // to reach it, closed before an option could be picked (CI e2e
    // operator-matches, run 37505984516). The panel only goes stale when its
    // trigger moves, so that is what is checked.
    const dismiss = (e: Event) => {
      const t = e.target;
      if (t instanceof Node && panelRef.current?.contains(t)) return;
      const was = anchor.current;
      const now = triggerRef.current?.getBoundingClientRect();
      if (was && now && Math.abs(now.top - was.y) < 1 && Math.abs(now.left - was.x) < 1) return;
      setBox(null);
    };
    const onResize = () => setBox(null);
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !triggerRef.current?.contains(t)) setBox(null);
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', onResize);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  // The width cap keeps the panel inside the viewport, but a wide list on a
  // trigger near the reading-end edge would then be squeezed to the sliver of
  // room left there and wrap every label. So once it has been laid out, slide
  // it back along the inline axis until it clears the gutter — the panel keeps
  // its natural width and stops being cut off. Measured in a layout effect so
  // the move happens before paint, never as a visible jump.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel || !box) return;
    const rect = panel.getBoundingClientRect();
    const GUTTER = 8;
    const overflow = dir === 'rtl' ? GUTTER - rect.left : rect.right - (window.innerWidth - GUTTER);
    if (overflow <= 0) return;
    const start = Math.max(box.start - overflow, GUTTER);
    if (start !== box.start) setBox({ ...box, start });
  }, [open, box, dir]);

  // Focus follows the active row so the panel owns the keyboard while open.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.focus();
  }, [open, active]);

  function step(from: number, delta: number): number {
    // Skips disabled rows; stops at the ends rather than wrapping, so holding
    // an arrow key cannot silently loop past the choice you were aiming for.
    for (let i = from + delta; i >= 0 && i < options.length; i += delta) {
      if (!options[i]?.disabled) return i;
    }
    return from;
  }

  function firstEnabled(): number {
    const i = options.findIndex((o) => !o.disabled);
    return i < 0 ? 0 : i;
  }

  function lastEnabled(): number {
    for (let i = options.length - 1; i >= 0; i -= 1) if (!options[i]?.disabled) return i;
    return 0;
  }

  function commit(i: number) {
    const o = options[i];
    if (!o || o.disabled) return;
    onChange(o.value);
    close(true);
  }

  /** The word typed so far, or '' once the window has run out. */
  function currentWord(): string {
    return Date.now() - typed.current.at > TYPEAHEAD_MS ? '' : typed.current.text;
  }

  function setWord(text: string) {
    typed.current = { text, at: Date.now() };
    setQuery(text);
    clearTimeout(queryTimer.current);
    queryTimer.current = setTimeout(() => setQuery(''), TYPEAHEAD_MS);
    const i = typeaheadMatch(options, text);
    if (i >= 0) setActive(i);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPanel();
      } else if (e.key.length === 1) {
        // Typing on the closed control opens it onto the match, so a word can
        // be typed straight from Tab without opening the list first.
        e.preventDefault();
        openPanel();
        setWord(e.key);
      }
      return;
    }
    // Mid-word, Space is part of the word ("olive oil"), not a commit, and
    // Backspace takes the last letter back instead of starting over.
    if (e.key === ' ' && currentWord() !== '') {
      e.preventDefault();
      setWord(currentWord() + ' ');
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      const word = currentWord();
      if (word !== '') setWord(word.slice(0, -1));
      return;
    }
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        e.stopPropagation(); // A dialog behind the panel must not close too.
        close(true);
        return;
      case 'Tab':
        // Tab commits nothing and lets focus leave, matching a native menu.
        setBox(null);
        return;
      case 'ArrowDown':
        e.preventDefault();
        setActive((i) => step(i, 1));
        return;
      case 'ArrowUp':
        e.preventDefault();
        setActive((i) => step(i, -1));
        return;
      case 'Home':
        e.preventDefault();
        setActive(firstEnabled());
        return;
      case 'End':
        e.preventDefault();
        setActive(lastEnabled());
        return;
      case 'Enter':
      case ' ':
        e.preventDefault();
        commit(active);
        return;
      default:
        if (e.key.length === 1) {
          e.preventDefault();
          setWord(currentWord() + e.key);
        }
    }
  }

  const current = selectedIndex >= 0 ? options[selectedIndex]?.label : undefined;
  const currentIcon = selectedIndex >= 0 ? options[selectedIndex]?.icon : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        disabled={disabled}
        className={className}
        onClick={() => (open ? close(false) : openPanel())}
        onKeyDown={onKeyDown}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--tp-sp-2)',
          textAlign: 'start',
          cursor: disabled ? 'not-allowed' : 'pointer',
          ...style,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 'var(--tp-sp-2)',
            minInlineSize: 0,
            whiteSpace: 'nowrap',
            ...(current === undefined && placeholder !== undefined ? { color: 'var(--tp-muted-fg)' } : null),
          }}
        >
          {currentIcon && <Icon name={currentIcon} size={16} style={{ flexShrink: 0 }} />}
          {current ?? placeholder ?? ''}
        </span>
        <Icon name="chevronDown" size={14} style={{ color: 'var(--tp-muted-fg)', flexShrink: 0 }} />
      </button>
      {box && createPortal(
        <div
          ref={panelRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={onKeyDown}
          // The frost, the border and the 12px corner live in the class
          // (GlobalStyles .tp-menu-glass): backdrop-filter needs a @supports
          // fallback, and a hover rule cannot be written inline at all.
          className="tp-menu-glass tp-rise"
          // The marker a surrounding dismiss-on-outside-click looks for. The
          // panel is portalled to <body>, so it is DOM-outside any dialog or
          // popover that contains its trigger; without this, opening this menu
          // inside the analytics Settings panel closed that panel instead of
          // choosing an option.
          data-menu-portal=""
          style={{
            position: 'fixed',
            // insetInlineStart resolves against THIS element's direction, and
            // the panel is portalled to <body> where it inherits the document
            // one — so in Arabic the inset is measured from the right edge,
            // which is exactly the anchor we want. The value in `start` is
            // already the distance from that reading-side edge.
            insetInlineStart: `${box.start}px`,
            ...(box.blockStart < 0
              ? { insetBlockEnd: `${-box.blockStart}px` }
              : { insetBlockStart: `${box.blockStart}px`, marginBlockStart: 'var(--tp-sp-1)' }),
            minInlineSize: `${box.minInlineSize}px`,
            maxInlineSize: `${box.maxInlineSize}px`,
            // Above a dialog, not merely above the page: the panel is a
            // sibling of any Modal (both live on <body>), and most of the
            // app's dropdowns are inside one.
            zIndex: 'var(--tp-z-menu)',
            display: 'grid',
            maxBlockSize: `${box.maxBlockSize}px`,
            overflowY: 'auto',
            // Inset, so a tinted row's rounded corner sits inside the pane's
            // rather than fighting it.
            padding: 'var(--tp-sp-1)',
          }}
        >
          {query !== '' && (
            // What has been typed, so a second letter visibly extends the
            // word. Sticky, so it stays in view while the list scrolls to the
            // match. aria-hidden: the active row is what a reader announces.
            <div
              aria-hidden="true"
              data-typeahead=""
              style={{
                position: 'sticky',
                insetBlockStart: 0,
                zIndex: 1,
                // Large and full-contrast: a mistyped letter has to be easy to
                // spot so it can be taken back with Backspace.
                paddingBlock: 'var(--tp-sp-2)',
                paddingInline: 'var(--tp-sp-3)',
                marginBlockEnd: 'var(--tp-sp-1)',
                fontSize: 'var(--tp-fs-lg)',
                fontWeight: 600,
                color: 'var(--tp-fg)',
                background: 'var(--tp-surface)',
                borderBlockEnd: '1px solid var(--tp-border)',
                borderRadius: 'var(--tp-radius-sm)',
                whiteSpace: 'pre',
              }}
            >
              {query}
            </div>
          )}
          {options.map((o, i) => {
            const isSelected = o.value === value;
            return (
              <button
                key={o.value}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                // The value, not the label: e2e picks by it in both locales,
                // the way selectOption() picked a native <option>.
                data-value={o.value}
                aria-selected={isSelected}
                data-active={i === active ? 'true' : undefined}
                disabled={o.disabled}
                tabIndex={-1}
                onClick={() => commit(i)}
                // The pointer moves the tinted row the way the arrow keys do,
                // so a hovered row lights up and there is never a second one.
                onPointerEnter={() => {
                  if (!o.disabled) setActive(i);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--tp-sp-2)',
                  inlineSize: '100%',
                  minBlockSize: 'var(--tp-touch)',
                  paddingBlock: 'var(--tp-sp-2)',
                  paddingInline: 'var(--tp-sp-3)',
                  border: 'none',
                  font: 'inherit',
                  textAlign: 'start',
                  whiteSpace: 'nowrap',
                  color: isSelected ? 'var(--tp-success-fg)' : i === active ? 'var(--tp-accent-soft-fg)' : 'var(--tp-fg)',
                  fontWeight: isSelected ? 600 : undefined,
                  cursor: o.disabled ? 'not-allowed' : 'pointer',
                  opacity: o.disabled ? 'var(--tp-opacity-disabled)' : undefined,
                  // The keyboard's row is the one that is tinted; the green
                  // row is what is CHOSEN. Two different questions, so the
                  // panel answers both at once rather than conflating them:
                  // the chosen row under the keyboard keeps its green and
                  // gains a ring. No check mark: its reserved column pushed
                  // every label inward. Inline, so it out-ranks the class's
                  // hover rule.
                  background: isSelected ? 'var(--tp-success-soft)' : i === active ? 'var(--tp-accent-soft)' : 'transparent',
                  boxShadow: isSelected && i === active ? 'inset 0 0 0 2px var(--tp-success-mark)' : undefined,
                }}
              >
                {o.icon && <Icon name={o.icon} size={16} style={{ flexShrink: 0 }} />}
                {o.label}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
