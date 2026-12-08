/**
 * The branch line in the rail header (multi-venue slice 4, plan MV1–MV8).
 *
 * - One branch: nothing (today's single-venue rail is unchanged).
 * - A registered station, or someone who works at one branch: a pin and the
 *   branch's name, so nobody wonders which location the screen is for.
 * - The owner, or a manager at two branches, on a machine that is not a
 *   registered station: the same row with a chevron, opening a menu of
 *   branches. Switching reloads every screen for the new branch
 *   (lib/venue.tsx).
 *
 * It sits straight under the brand lockup, above the workspace title (Sait,
 * 2026-12-08): the branch is the widest scope on the screen, so it reads
 * first, and it stays in one spot whether or not a section's back control is
 * showing. No "Branch:" word on screen — under the logo the pin says it, and
 * the 208px rail has no room to spare; the full phrase is the accessible name.
 */
import { useLocale, pickName } from '../lib/i18n';
import { useVenue } from '../lib/venue';
import { Icon } from './icons';
import { SelectMenu } from './SelectMenu';

/**
 * `rail`: the dark rail header, small, no visible label (the pin says it).
 * `page`: the workspace picker's header, centred between the title and the
 * number-key hint, on the light page ground; there it carries a small
 * "Branch" label above, since it stands alone without the logo beside it.
 */
type Tone = 'rail' | 'page';

const TONES = {
  rail: { size: 'var(--tp-fs-sm)', color: 'var(--tp-brand-white)', pin: 'var(--tp-rail-green)', pinSize: 16, trigger: 'tp-rail-branch' },
  page: { size: 'var(--tp-fs-lg)', color: 'var(--tp-heading)', pin: 'var(--tp-accent)', pinSize: 20, trigger: 'tp-page-branch' },
} as const;

/* The row is baseline-aligned and an icon's baseline is its bottom edge, so
   the pin's tip stands on the name's baseline (Sait, 2026-12-08), on the
   first line when a long name wraps. */
function Pin({ tone }: { tone: Tone }) {
  return (
    <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0, color: TONES[tone].pin, transform: 'translateY(var(--tp-branch-pin-drop))' }}>
      <Icon name="pin" size={TONES[tone].pinSize} />
    </span>
  );
}

export function BranchLine({ tone }: { tone: Tone }) {
  const { tr, locale } = useLocale();
  const { venues, current, canSwitch, setBranch } = useVenue();
  if (venues.length <= 1 || !current) return null;

  const t = TONES[tone];
  const rowStyle = {
    display: 'flex',
    alignItems: 'baseline',
    gap: 'var(--tp-sp-1-5)',
    lineHeight: 1.25,
    marginBlockStart: tone === 'rail' ? 'var(--tp-sp-2)' : 0,
    fontSize: t.size,
    fontWeight: 600,
    color: t.color,
  } as const;
  const label = (v: (typeof venues)[number]) =>
    v.status === 'preparing' ? `${pickName(locale, v)} · ${tr('ws.branches.switcher.preparing')}` : pickName(locale, v);
  const spoken = tr('ws.branches.switcher.current', { name: label(current) });

  const line = !canSwitch ? (
    <p data-testid={`${tone}-branch`} style={{ ...rowStyle, marginInline: 0, marginBlockEnd: 0 }}>
      <Pin tone={tone} />
      <span className="tp-sr-only">{spoken}</span>
      <span aria-hidden="true" style={{ flex: 1, minInlineSize: 0, overflowWrap: 'anywhere', lineHeight: 1.25 }}>{label(current)}</span>
    </p>
  ) : (
    <div data-testid={`${tone}-branch-switcher`} style={rowStyle}>
      <SelectMenu
        className={t.trigger}
        aria-label={spoken}
        value={current.id}
        onChange={(id) => setBranch(id)}
        options={venues.map((v) => ({ value: v.id, label: label(v), icon: 'pin' as const }))}
      />
    </div>
  );

  if (tone === 'rail') return line;
  return (
    <div style={{ display: 'grid', justifyItems: 'center', gap: 'var(--tp-sp-1)' }}>
      <span aria-hidden="true" style={{ fontSize: 'var(--tp-fs-xs)', fontWeight: 600, color: 'var(--tp-muted-fg)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {tr('ws.branches.switcher.label')}
      </span>
      {line}
    </div>
  );
}

export function RailBranch() {
  return <BranchLine tone="rail" />;
}
