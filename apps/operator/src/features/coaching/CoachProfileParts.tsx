/**
 * What the two Coaches tabs and the coach's profile share (0462): the coach's
 * name or "No name yet", the warning about what a profile still lacks, the
 * students, the weekly hours, and (managers and the owner only) what the club
 * owes the coach.
 *
 * What is missing is the server's list (app.coach_profile_missing), the same
 * one the coach's own phone shows. The pay card asks for nothing without
 * `settleCoaches`: the court desk never requests a figure.
 */
import { useNavigate } from '@tanstack/react-router';
import { formatDate, formatNumber, formatTimeRange, formatWeekdayShort, isolate, isolateLtr } from '@touch/i18n';
import { pickName, useLocale } from '../../lib/i18n';
import { useVenue } from '../../lib/venue';
import { Button, Skeleton } from '../../components/ui';
import { MessagePresenter, StatusBadge } from '../../components/kit';
import { maybeNegativeMoneyText } from '../reports/coaches/statementsLogic';
import type { CoachMissing, CoachOwedRow, DirectoryCoach } from './lessonPayloads';
import { useCoachOwed, useCoachStudents, useCoachingCaps } from './useCoaching';

const C = 'ws.coaching.coachProfile';
const muted = { color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' } as const;

/** A coach added by email has no name until they fill in their profile: their email, or "No name yet". */
export function useCoachLabel(): (
  c: { display_name_en: string; display_name_ar: string },
  email?: string | null,
) => string {
  const { tr, locale } = useLocale();
  return (c, email) =>
    pickName(locale, { name_en: c.display_name_en, name_ar: c.display_name_ar }).trim() ||
    (email ? isolateLtr(email) : tr(`${C}.noName`));
}

/** The warning beside a coach in a list; nothing when the profile is complete. */
export function CoachMissingBadge({ missing }: { missing: readonly CoachMissing[] }) {
  const { tr, locale } = useLocale();
  if (missing.length === 0) return null;
  const names = missing.map((m) => tr(`${C}.missing.${m}`)).join(locale === 'ar' ? '، ' : ', ');
  return (
    <span title={names}>
      <StatusBadge
        size="sm"
        tone="warn"
        label={tr(`${C}.missingBadge`, { fields: names })}
      />
    </span>
  );
}

/** The same warning spelled out at the top of a profile. */
export function CoachMissingNotice({ missing }: { missing: readonly CoachMissing[] }) {
  const { tr } = useLocale();
  if (missing.length === 0) return null;
  return (
    <div data-testid="coach-missing" style={{ display: 'grid', gap: 'var(--tp-sp-1)' }}>
      <MessagePresenter tone="refused" icon="alert" message={tr(`${C}.missingTitle`)} />
      <ul style={{ margin: 0, paddingInlineStart: 'var(--tp-sp-5)', fontSize: 'var(--tp-fs-sm)' }}>
        {missing.map((m) => (
          <li key={m}>{tr(`${C}.missingLine.${m}`)}</li>
        ))}
      </ul>
    </div>
  );
}

/** 2026-01-04 is a Sunday: weekday 0. */
const SUNDAY = Date.UTC(2026, 0, 4);

export function CoachHoursList({ hours }: { hours: DirectoryCoach['hours'] }) {
  const { tr, locale } = useLocale();
  if (hours.length === 0) return <p style={{ ...muted, margin: 0 }}>{tr(`${C}.noHours`)}</p>;
  const at = (weekday: number, time: string) => {
    const [h = 0, m = 0] = time.split(':').map(Number);
    return new Date(SUNDAY + weekday * 86_400_000 + (h * 60 + m) * 60_000);
  };
  const days = [...new Set(hours.map((h) => h.weekday))];
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'var(--tp-sp-1)' }}>
      {days.map((day) => (
        <li key={day} style={{ display: 'flex', gap: 'var(--tp-sp-3)' }}>
          <span style={{ minInlineSize: '4rem', fontWeight: 600 }}>
            {formatWeekdayShort(at(day, '12:00'), locale, 'UTC')}
          </span>
          <span>
            {hours
              .filter((h) => h.weekday === day)
              .map((h) => formatTimeRange(at(day, h.start_time), at(day, h.end_time), locale, 'UTC'))
              .join(locale === 'ar' ? '، ' : ', ')}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The coach's students at this branch; one with an account opens their record. */
export function CoachStudentsList({ coachId }: { coachId: string }) {
  const { tr, locale } = useLocale();
  const { branchId } = useVenue();
  const navigate = useNavigate();
  const q = useCoachStudents(coachId, branchId);
  if (q.isError && !q.data) return <p style={{ ...muted, margin: 0 }}>{tr(`${C}.studentsFailed`)}</p>;
  if (q.data === undefined) return <Skeleton lines={2} />;
  const students = q.data ?? [];
  if (students.length === 0) return <p style={{ ...muted, margin: 0 }}>{tr(`${C}.noStudents`)}</p>;
  const n = (v: number) => isolateLtr(formatNumber(v, locale));
  return (
    <ul
      data-testid="coach-students"
      style={{
        listStyle: 'none',
        margin: 0,
        padding: 0,
        display: 'grid',
        gap: 'var(--tp-sp-1-5)',
        maxBlockSize: '18rem',
        overflowY: 'auto',
      }}
    >
      {students.map((s) => (
        <li key={s.key} style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'baseline', flexWrap: 'wrap' }}>
          {s.customer_id ? (
            <Button
              size="sm"
              kind="ghost"
              iconEnd="arrowUpRight"
              onClick={() => void navigate({ to: '/desk/customers/$id', params: { id: s.customer_id! } })}
            >
              <bdi>{s.name || tr(`${C}.noName`)}</bdi>
            </Button>
          ) : (
            <bdi style={{ fontWeight: 600 }}>{s.name || tr(`${C}.noName`)}</bdi>
          )}
          <span style={muted}>
            {[
              tr(`${C}.lessonsDone`, { count: n(s.lessons_done) }),
              s.lessons_ahead > 0 ? tr(`${C}.lessonsAhead`, { count: n(s.lessons_ahead) }) : null,
              s.last_at ? tr(`${C}.lastLesson`, { date: isolate(formatDate(new Date(s.last_at), locale)) }) : null,
              s.lessons_done + s.lessons_ahead === 0 && s.added_by_hand ? tr(`${C}.addedByHand`) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </li>
      ))}
    </ul>
  );
}

type OwedSums = Pick<
  CoachOwedRow,
  'collected_iqd' | 'club_keeps_iqd' | 'coach_earned_iqd' | 'paid_iqd' | 'owed_iqd'
>;

/** One coach's branches added up. */
export function sumOwed(rows: readonly CoachOwedRow[]): OwedSums {
  const add = (key: keyof OwedSums) => rows.reduce((sum, r) => sum + (r[key] ?? 0), 0);
  return {
    collected_iqd: add('collected_iqd'),
    club_keeps_iqd: add('club_keeps_iqd'),
    coach_earned_iqd: add('coach_earned_iqd'),
    paid_iqd: add('paid_iqd'),
    owed_iqd: add('owed_iqd'),
  };
}

/** What students paid, what the club keeps, and what it owes the coach. Managers and the owner only. */
export function CoachPayCard({ coachId }: { coachId: string }) {
  const { tr, locale } = useLocale();
  const navigate = useNavigate();
  const caps = useCoachingCaps();
  const q = useCoachOwed(coachId, caps.settleCoaches);
  if (!caps.settleCoaches || q.data === null) return null;
  if (q.isError && !q.data) return <p style={{ ...muted, margin: 0 }}>{tr(`${C}.payFailed`)}</p>;
  if (!q.data) return <Skeleton lines={3} />;
  const s = sumOwed(q.data.coaches);
  const line = (label: string, value: number | null) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--tp-sp-3)' }}>
      <dt style={muted}>{label}</dt>
      <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
        <bdi>{maybeNegativeMoneyText(value, locale)}</bdi>
      </dd>
    </div>
  );
  return (
    <div data-testid="coach-pay" style={{ display: 'grid', gap: 'var(--tp-sp-2)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
        <span style={{ fontWeight: 600 }}>{tr(`${C}.owedNow`)}</span>
        <strong style={{ fontSize: 'var(--tp-fs-xl)', fontVariantNumeric: 'tabular-nums' }}>
          <bdi>{maybeNegativeMoneyText(s.owed_iqd, locale)}</bdi>
        </strong>
      </div>
      <dl style={{ margin: 0, display: 'grid', gap: 'var(--tp-sp-1)', maxInlineSize: '26rem' }}>
        {line(tr(`${C}.studentsPaid`), s.collected_iqd)}
        {line(tr(`${C}.clubKeeps`), s.club_keeps_iqd)}
        {line(tr(`${C}.coachEarned`), s.coach_earned_iqd)}
        {line(tr(`${C}.alreadyPaid`), s.paid_iqd)}
      </dl>
      <Button
        size="sm"
        iconEnd="arrowUpRight"
        style={{ justifySelf: 'start' }}
        onClick={() => void navigate({ to: '/reports/coaches', search: {} as never })}
      >
        {tr(`${C}.openCoachPay`)}
      </Button>
    </div>
  );
}
