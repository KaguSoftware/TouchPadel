/**
 * The hold ladder (migration 0252) on two staff screens, one row body:
 *
 *   HoldReviewsDetail     day close, the day's record: guests the ladder
 *                         suspended at this branch, waiting for a decision.
 *                         Hidden when there is none; never blocks the close.
 *   CustomerHoldStanding  customer record: where this guest stands, whenever
 *                         it is not clear, so a ban can be lifted later.
 *
 * Lift and Ban are MGMT's (CAPABILITY_ROLES.decideHoldStanding, the RPC is the
 * wall); the desk and the cashier see the standing only. A ban asks first.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDateTime, formatNumber, VENUE_TZ, type MessageKey } from '@touch/i18n';
import { useLocale } from '../../lib/i18n';
import { QK, fetchVenueSettings } from '../../lib/queries';
import { currentBranchId } from '../../lib/venueScope';
import { can, useAuth } from '../../lib/auth';
import { useToast } from '../../components/toast';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Button, ErrorText } from '../../components/ui';
import { EmptyState, Panel, StatusBadge, type Tone } from '../../components/kit';
import { DetailFrame, FrameRetry } from '../admin/DayCloseTiles';
import { CardTitle } from '../ops/OpsVisuals';
import { decideHoldStanding, fetchGuestHoldStanding, fetchHoldReviews, guestHoldStandingKey, holdReviewsKey } from './holdApi';
import { holdStandingActions, showHoldStanding, type HoldStanding, type HoldStandingStatus } from './holdStandingLogic';

const K = 'ws.manager.holds';

const TONE: Record<HoldStandingStatus, Tone> = {
  clear: 'neutral',
  warned: 'warn',
  cooldown: 'warn',
  suspended: 'danger',
  banned: 'danger',
};

/**
 * Day close's hold reviews, in the day close's detail frame (Majed 2026-12-07):
 * the count in the band, the guests waiting as one figure, then their rows.
 */
export function HoldReviewsDetail({ onClose }: { onClose: () => void }) {
  const { tr, locale } = useLocale();
  const branch = currentBranchId();
  const q = useQuery({
    queryKey: holdReviewsKey(branch),
    queryFn: () => fetchHoldReviews(branch),
    refetchInterval: 60_000,
  });
  const rows = q.data ?? [];

  return (
    <DetailFrame
      title={tr(`${K}.reviewTitle`)}
      onClose={onClose}
      testId="day-close-hold-reviews"
      badge={rows.length > 0 ? <StatusBadge tone="warn" label={tr(`${K}.reviewBadge`, { count: formatNumber(rows.length, locale) })} /> : undefined}
      figures={rows.length > 0 ? [{ label: tr('ws.manager.dayClose.frame.guests'), value: formatNumber(rows.length, locale), tone: 'warn' }] : undefined}
      note={tr(`${K}.reviewLead`)}
    >
      {rows.length === 0 ? (
        q.error ? (
          <FrameRetry error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <EmptyState compact kind="nothingToDo" icon="check" title={tr(`${K}.reviewTitle`)} />
        )
      ) : (
        <ul className="tp-lines" style={{ listStyle: 'none', margin: 0, padding: 0, paddingInline: 'var(--tp-sp-3)', display: 'grid', border: '1px solid var(--tp-border)', borderRadius: 'calc(var(--tp-radius-ctl) + 2px)', background: 'var(--tp-branch-tile)' }}>
          {rows.map((s) => (
            <StandingRow key={s.id} standing={s} withName inFrame />
          ))}
        </ul>
      )}
    </DetailFrame>
  );
}

export function CustomerHoldStanding({ customerId }: { customerId: string }) {
  const { tr } = useLocale();
  const q = useQuery({
    queryKey: guestHoldStandingKey(customerId),
    queryFn: () => fetchGuestHoldStanding(customerId),
  });
  if (!showHoldStanding(q.data)) return null;
  return (
    <Panel title={<CardTitle icon="hourglass">{tr(`${K}.recordTitle`)}</CardTitle>} data-testid="customer-hold-standing">
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid' }}>
        <StandingRow standing={q.data} withName={false} />
      </ul>
    </Panel>
  );
}

function StandingRow({ standing: s, withName, inFrame = false }: { standing: HoldStanding; withName: boolean; /** In the day close's white list, which rules between its rows itself. */ inFrame?: boolean }) {
  const { tr, locale } = useLocale();
  const toast = useToast();
  const qc = useQueryClient();
  const { staff } = useAuth();
  const settingsQ = useQuery({ queryKey: QK.venueSettings, queryFn: fetchVenueSettings, staleTime: 5 * 60_000 });
  const tz = settingsQ.data?.timezone ?? VENUE_TZ;

  const [busy, setBusy] = useState<'lift' | 'ban' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirmBan, setConfirmBan] = useState(false);

  const mayDecide = can(staff, 'decideHoldStanding');
  const actions = holdStandingActions(s);
  const guest = s.guest_name?.trim() || tr(`${K}.noName`);
  const until = s.blocked_until ? formatDateTime(new Date(s.blocked_until), locale, tz) : '';

  async function run(decision: 'lift' | 'ban') {
    setBusy(decision);
    setError(null);
    try {
      await decideHoldStanding(s.id, decision);
      setConfirmBan(false);
      toast.ok(tr(decision === 'lift' ? `${K}.lifted` : `${K}.banned`));
    } catch (e) {
      setError(e);
      setConfirmBan(false);
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ['holdReviews'] });
      void qc.invalidateQueries({ queryKey: ['guestHoldStanding'] });
    }
  }

  return (
    <li style={{ display: 'grid', gap: 'var(--tp-sp-2)', paddingBlock: 'var(--tp-sp-3)', borderBlockEnd: inFrame ? undefined : '1px solid var(--tp-border)' }}>
      {withName && (
        <span style={{ display: 'inline-flex', gap: 'var(--tp-sp-2)', alignItems: 'center', flexWrap: 'wrap' }}>
          <strong>
            <bdi>{guest}</bdi>
          </strong>
          {s.guest_phone && (
            <bdi dir="ltr" style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)', fontVariantNumeric: 'tabular-nums' }}>
              {s.guest_phone}
            </bdi>
          )}
        </span>
      )}
      <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        <StatusBadge tone={TONE[s.status]} size="sm" label={tr(`${K}.status.${s.status}` as MessageKey, { time: until })} />
        {s.strikes > 0 && s.status !== 'banned' && (
          <span style={{ fontSize: 'var(--tp-fs-sm)', color: 'var(--tp-muted-fg)' }}>{tr(`${K}.strikes`, { count: formatNumber(s.strikes, locale) })}</span>
        )}
      </div>

      <ErrorText error={confirmBan ? null : error} style={{ marginBlock: 0 }} />

      {mayDecide && (actions.lift || actions.ban) && (
        <div style={{ display: 'flex', gap: 'var(--tp-sp-2)', flexWrap: 'wrap' }}>
          {actions.lift && (
            <Button size="sm" icon="undo" busy={busy === 'lift'} disabled={busy !== null} onClick={() => void run('lift')}>
              {tr(s.status === 'banned' ? `${K}.liftBan` : `${K}.lift`)}
            </Button>
          )}
          {actions.ban && (
            <Button size="sm" kind="ghost" icon="ban" disabled={busy !== null} onClick={() => { setError(null); setConfirmBan(true); }}>
              {tr(`${K}.ban`)}
            </Button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmBan}
        kind="danger"
        title={tr(`${K}.banTitle`, { name: guest })}
        body={
          <>
            <p>{tr(`${K}.banBody`)}</p>
            <ErrorText error={error} />
          </>
        }
        confirmLabel={tr(`${K}.banConfirm`)}
        busy={busy === 'ban'}
        onConfirm={() => void run('ban')}
        onCancel={() => setConfirmBan(false)}
      />
    </li>
  );
}
