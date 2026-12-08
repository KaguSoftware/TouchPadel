/**
 * The back / period / forward stepper as one framed control (the Safe's month,
 * the cash drawer's day). Three fixed parts, so the arrows never move whatever
 * the period's name, and the calendar mark and the name sit centred on one
 * line between them.
 */
import type { ElementType } from 'react';
import { useLocale } from '../lib/i18n';
import { Button } from './ui';
import { Icon } from './icons';

export function PeriodStepper({
  label,
  prevLabel,
  nextLabel,
  canBack,
  canForward,
  onBack,
  onForward,
  labelId,
  labelAs = 'span',
  labelWidth = '10rem',
  testIds,
}: {
  /** The period shown, already formatted ("December 2026", "8 Dec 2026"). */
  label: string;
  /** The arrows' accessible names. */
  prevLabel: string;
  nextLabel: string;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  /** An id for the name, for a section labelled by the period. */
  labelId?: string;
  /** 'h2' where the period heads what is under it. */
  labelAs?: 'span' | 'h2';
  /** The middle part's fixed width: wide enough for the longest name. */
  labelWidth?: string;
  testIds: { prev: string; label: string; next: string };
}) {
  const { locale } = useLocale();
  const Label: ElementType = labelAs;
  return (
    <div
      role="group"
      aria-label={label}
      style={{
        display: 'inline-grid',
        gridTemplateColumns: `auto ${labelWidth} auto`,
        alignItems: 'center',
        alignSelf: 'center',
        padding: 'var(--tp-sp-0)',
        border: '1px solid var(--tp-border)',
        borderRadius: 'var(--tp-radius-ctl)',
        background: 'var(--tp-surface)',
      }}
    >
      <Button kind="ghost" size="sm" icon="chevronStart" aria-label={prevLabel} disabled={!canBack} onClick={onBack} data-testid={testIds.prev} />
      <Label
        id={labelId}
        aria-live="polite"
        data-testid={testIds.label}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 'var(--tp-sp-2)',
          minInlineSize: 0,
          margin: 0,
          fontSize: 'var(--tp-fs-md)',
          fontWeight: 700,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <Icon name="calendar" size={16} aria-hidden="true" style={{ color: 'var(--tp-muted-fg)', flexShrink: 0 }} />
        {/* Optically centred, as .tp-card-pill: the Latin face draws its letters
            high in a line-height-1 box, so it sat above the icon and the arrows.
            The Arabic face sits differently and needs none. */}
        <bdi style={{ overflow: 'hidden', textOverflow: 'ellipsis', paddingBlockStart: locale === 'ar' ? 0 : '0.2em' }}>{label}</bdi>
      </Label>
      <Button kind="ghost" size="sm" icon="chevronEnd" aria-label={nextLabel} disabled={!canForward} onClick={onForward} data-testid={testIds.next} />
    </div>
  );
}
