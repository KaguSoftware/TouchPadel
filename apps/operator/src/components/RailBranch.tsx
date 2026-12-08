/**
 * The branch line in the rail header (multi-venue slice 4, plan MV1–MV8).
 *
 * - One branch: nothing (today's single-venue rail is unchanged).
 * - Otherwise everyone sees the same switcher, a box with a pin, the branch's
 *   name and a chevron, so nobody wonders which location the screen is for.
 *   It opens only for the owner or a manager at two branches on a machine
 *   that is not a registered station; a station is locked to its branch.
 *   Switching reloads every screen for the new branch (lib/venue.tsx).
 *
 * It is the rail header's last line, under the title, lead and back control
 * (Sait, 2026-12-09). No "Branch:" word on screen — the pin says it, and the
 * 208px rail has no room to spare; the full phrase is the accessible name.
 */
import { useLocale, pickName } from '../lib/i18n';
import { useVenue } from '../lib/venue';
import { SelectMenu } from './SelectMenu';

/**
 * `rail`: the dark rail header, small, no visible label (the pin says it).
 * `page`: the workspace picker's header, centred between the title and the
 * number-key hint, on the light page ground; there it carries a small
 * "Branch" label above, since it stands alone without the logo beside it.
 */
type Tone = 'rail' | 'page';

const TONES = {
  rail: { size: 'var(--tp-fs-sm)', color: 'var(--tp-brand-white)', trigger: 'tp-rail-branch' },
  page: { size: 'var(--tp-fs-lg)', color: 'var(--tp-heading)', trigger: 'tp-page-branch' },
} as const;

export function BranchLine({ tone }: { tone: Tone }) {
  const { tr, locale } = useLocale();
  const { venues, current, canSwitch, stationBranchId, setBranch } = useVenue();
  if (venues.length <= 1 || !current) return null;

  const t = TONES[tone];
  const rowStyle = {
    display: 'flex',
    alignItems: 'baseline',
    gap: 'var(--tp-sp-1-5)',
    lineHeight: 1.25,
    marginBlockStart: tone === 'rail' ? 'var(--tp-sp-2-5)' : 0,
    fontSize: t.size,
    fontWeight: 600,
    color: t.color,
  } as const;
  const label = (v: (typeof venues)[number]) =>
    v.status === 'preparing' ? `${pickName(locale, v)} · ${tr('ws.branches.switcher.preparing')}` : pickName(locale, v);
  const spoken = tr('ws.branches.switcher.current', { name: label(current) });

  /* Everyone sees the same switcher (Sait, 2026-12-09), but it opens only
     off a registered station, for the owner or a manager at two branches.
     A station is locked to its branch: the control is there, greyed of its
     hover, and says why on hover. */
  const locked = !canSwitch;
  const line = (
    <div
      data-testid={locked ? `${tone}-branch` : `${tone}-branch-switcher`}
      title={locked && stationBranchId ? tr('ws.branches.switcher.thisStation') : undefined}
      style={rowStyle}
    >
      <SelectMenu
        className={t.trigger}
        aria-label={spoken}
        value={current.id}
        disabled={locked}
        onChange={(id) => setBranch(id)}
        options={(locked ? [current] : venues).map((v) => ({ value: v.id, label: label(v), icon: 'pin' as const }))}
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
