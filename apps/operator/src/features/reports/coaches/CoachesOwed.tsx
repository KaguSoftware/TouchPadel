/**
 * What the club owes its coaches now (0462), at the top of Coach pay. A
 * student pays the club; the club keeps its part and owes the coach the rest,
 * until a statement is marked paid. Every coach with money in the books is
 * listed, not only those who taught this month.
 *
 * Every figure is the server's (app.report_coach_owed). "Owed now" is approved
 * statements not paid yet plus what is not on an approved statement; it can be
 * negative after a refund on a lesson already paid out.
 */
import { formatDate, isolate } from '@touch/i18n';
import { useLocale } from '../../../lib/i18n';
import { useVenue } from '../../../lib/venue';
import { Skeleton } from '../../../components/ui';
import { DataTable, EmptyState, HeadlineFigure, Panel, type Column } from '../../../components/kit';
import { CardTitle } from '../../ops/OpsVisuals';
import { useCoachLabel } from '../../coaching/CoachProfileParts';
import type { CoachOwedRow } from '../../coaching/lessonPayloads';
import { useCoachOwed, useCoachingCaps } from '../../coaching/useCoaching';
import { branchOf, maybeNegativeMoneyText, showsBranchColumn } from './statementsLogic';

const O = 'ws.coaching.coachPay.owed';
const muted = { color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' } as const;

export function CoachesOwed() {
  const { tr, locale } = useLocale();
  const { branchId } = useVenue();
  const caps = useCoachingCaps();
  const label = useCoachLabel();
  const q = useCoachOwed(null, caps.settleCoaches);
  // A failed or missing read is already spoken for by the statements section.
  if (!caps.settleCoaches || q.data === null || (q.isError && !q.data)) return null;

  const rows = [...(q.data?.coaches ?? [])]
    .filter((r) => (r.coach_earned_iqd ?? 0) !== 0 || (r.owed_iqd ?? 0) !== 0 || (r.collected_iqd ?? 0) !== 0)
    .sort((a, b) => (b.owed_iqd ?? 0) - (a.owed_iqd ?? 0));
  const withBranch = showsBranchColumn(rows, branchId);
  const nameOf = (r: CoachOwedRow) =>
    label({ display_name_en: r.coach_name_en ?? '', display_name_ar: r.coach_name_ar ?? '' });
  const money = (key: 'collected_iqd' | 'club_keeps_iqd' | 'coach_earned_iqd' | 'paid_iqd') => (r: CoachOwedRow) =>
    <bdi>{maybeNegativeMoneyText(r[key], locale)}</bdi>;

  const columns: Column<CoachOwedRow>[] = [
    {
      key: 'coach',
      header: tr('ws.coaching.coachPay.columns.coach'),
      truncateTitle: nameOf,
      render: (r) => (
        <span style={{ display: 'grid', gap: 'var(--tp-sp-0)' }}>
          <bdi style={{ fontWeight: 600 }}>{nameOf(r)}</bdi>
          {withBranch && (
            <span style={muted}>
              <bdi>{branchOf(r, locale)}</bdi>
            </span>
          )}
        </span>
      ),
    },
    { key: 'students', header: tr(`${O}.studentsPaid`), numeric: true, render: money('collected_iqd') },
    { key: 'club', header: tr(`${O}.clubKeeps`), numeric: true, render: money('club_keeps_iqd') },
    { key: 'earned', header: tr(`${O}.coachEarned`), numeric: true, render: money('coach_earned_iqd') },
    {
      key: 'paid',
      header: tr(`${O}.alreadyPaid`),
      numeric: true,
      render: (r) => (
        <span style={{ display: 'grid', gap: 'var(--tp-sp-0)', justifyItems: 'end' }}>
          {money('paid_iqd')(r)}
          {r.last_paid_at && (
            <span style={{ ...muted, fontSize: 'var(--tp-fs-xs)' }}>
              {tr(`${O}.lastPaid`, { date: isolate(formatDate(new Date(r.last_paid_at), locale)) })}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'owed',
      header: tr(`${O}.owedNow`),
      numeric: true,
      render: (r) => (
        <strong>
          <bdi>{maybeNegativeMoneyText(r.owed_iqd, locale)}</bdi>
        </strong>
      ),
    },
  ];

  return (
    <Panel title={<CardTitle icon="whistle">{tr(`${O}.title`)}</CardTitle>}>
      <div data-testid="coachPay.owed" style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
        <p style={{ ...muted, margin: 0 }}>{tr(`${O}.lead`)}</p>
        {q.data === undefined ? (
          <Skeleton lines={4} />
        ) : rows.length === 0 ? (
          <EmptyState compact kind="nothingToDo" icon="whistle" title={tr(`${O}.empty`)} />
        ) : (
          <>
            <HeadlineFigure label={tr(`${O}.total`)} value={maybeNegativeMoneyText(q.data.owed_total_iqd, locale)} />
            <DataTable<CoachOwedRow>
              aria-label={tr(`${O}.title`)}
              columns={columns}
              rows={rows}
              rowKey={(r) => `${r.coach_id}:${r.venue_id}`}
              dense
            />
          </>
        )}
      </div>
    </Panel>
  );
}
