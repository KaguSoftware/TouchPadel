/**
 * "Looked, not bought" — per item, the abandoned views split by how long the
 * guest stayed on the item: 5–10 s (the legend says "under 10 s": views shorter
 * than 5 s are not counted as a read at all), 10–20 s, 20 s+. Day-level suppression is
 * already applied by `abandonedViewsNet`, so every bar here is a view on a day
 * the item did NOT sell.
 */
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { AbandonedView } from '@touch/core';
import { pickLocale } from '@touch/core';
import { useLocale } from '../../../lib/i18n';
import type { Formatters } from '../format';
import { useChartColors } from './colors';
import { useSeriesAnimation } from '../cards/hold';

export function AbandonedViewsChart({ rows, f }: { rows: readonly AbandonedView[]; f: Formatters }) {
  const anim = useSeriesAnimation();
  const { AXIS, DWELL, GRID } = useChartColors();
  const { tr, dir, locale } = useLocale();
  const data = rows.slice(0, 8).map((r) => ({
    label: pickLocale({ en: r.nameEn, ar: r.nameAr }, locale) || r.id,
    short: r.b5to10,
    medium: r.b10to20,
    long: r.b20plus,
  }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 4 }}>
        <CartesianGrid stroke={GRID} horizontal={false} />
        <XAxis type="number" tick={{ fontSize: 11, fill: AXIS }} stroke={GRID} tickFormatter={(v: number) => f.num(v)} />
        <YAxis type="category" dataKey="label" width={130} tick={{ fontSize: 11, fill: AXIS }} stroke={GRID} interval={0} />
        <Tooltip wrapperStyle={{ direction: dir }} contentStyle={{ fontSize: 'var(--tp-fs-sm)' }} formatter={(value) => f.num(Number(value))} />
        <Legend wrapperStyle={{ fontSize: 'var(--tp-fs-xs)', direction: dir }} />
        <Bar {...anim} dataKey="short" stackId="d" name={tr('analytics.cards.dwellShort')} fill={DWELL[0]} />
        <Bar {...anim} dataKey="medium" stackId="d" name={tr('analytics.cards.dwellMedium')} fill={DWELL[1]} />
        <Bar {...anim} dataKey="long" stackId="d" name={tr('analytics.cards.dwellLong')} fill={DWELL[2]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
