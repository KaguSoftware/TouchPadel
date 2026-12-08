/**
 * Day close's "Money outside the drawer" (docs/design/open-matches/
 * operator.md §5.18; app.day_close_online, money.md §7.2): the day's online
 * deposits at this branch, match tickets lost and cashed out here, the
 * chain's ticket sales, refunds and what is still owed to players, and the
 * day's open-match bookings (price, paid at the desk, written off, still owed,
 * called off, no-show seats).
 *
 * Coaching (0288; docs/design/coaching/operator.md §5.18.1): a "Lessons today"
 * group (online and desk lesson money, refunds, what was kept, lessons held
 * and not paid, refunds due at the desk, and what is owed to the coaches for
 * the day's lessons), hidden when every figure is zero and absent on a server
 * that sends no `lessons` block.
 *
 * Information only: it never blocks the close and none of it enters the cash
 * count (seat and lesson money taken at the desk is already in the drawer's
 * cash and card, as ordinary payments). Hidden when every figure is zero, and
 * on a server without the read (RPC_MISSING). Every figure is the server's.
 */
import { useQuery } from '@tanstack/react-query';
import { formatNumber } from '@touch/i18n';
import { appRpc, isRpcMissing } from '../../lib/appRpc';
import { useLocale } from '../../lib/i18n';
import { Money } from '../../components/kit';
import { DetailFrame, FrameRetry, LineFigure, LineGroup, LineList, LineRow } from './DayCloseTiles';
import {
  onlineGroupTitleKey,
  onlineIsEmpty,
  onlineLabelKey,
  onlineMoneyOf,
  readDayCloseOnline,
  type DayCloseOnline as OnlineData,
  type OnlineRow,
} from './dayCloseLogic';

/**
 * app.day_close_online for the day on screen (the open day when no session is
 * named): one read, shared by this card and the till-shifts step's cross-day
 * sentence, which reads its `refunds_dated_by_shift` (§5.18.1). Null on a
 * server without the read.
 */
export function useDayCloseOnline(daySessionId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['dayCloseOnline', daySessionId ?? 'open'] as const,
    enabled,
    queryFn: async (): Promise<OnlineData | null> => {
      try {
        return readDayCloseOnline(await appRpc('day_close_online', daySessionId ? { p_day_session_id: daySessionId } : {}));
      } catch (error) {
        // A server without open matches has no such read: nothing to show.
        if (isRpcMissing(error)) return null;
        throw error;
      }
    },
    refetchInterval: 60_000,
  });
}

/** The Online and Lessons tiles' pop-up, in the day close's detail frame (Majed 2026-12-07). */
export function DayCloseOnline({ daySessionId, onClose }: { daySessionId?: string | null; onClose: () => void }) {
  const { tr } = useLocale();
  const q = useDayCloseOnline(daySessionId);
  const d = q.data && !onlineIsEmpty(q.data) ? q.data : null;
  const owed = d?.matches.owed_iqd ?? 0;
  return (
    <DetailFrame
      title={tr('ws.matches.dayClose.title')}
      onClose={onClose}
      testId="day-close-online"
      figures={
        d
          ? [
              { label: tr('ws.manager.dayClose.frame.received'), value: <Money amount={d.deposits.received_iqd ?? 0} unit={false} /> },
              { label: tr('ws.manager.dayClose.frame.owedToPlayers'), value: <Money amount={owed} unit={false} />, tone: owed > 0 ? 'warn' : undefined },
              ...(d.lessons ? [{ label: tr('ws.manager.dayClose.frame.toCoaches'), value: <Money amount={d.lessons.owed_to_coaches_iqd ?? 0} unit={false} /> }] : []),
            ]
          : undefined
      }
      note={tr('ws.matches.dayClose.lead')}
    >
      {q.isError && !q.data ? (
        <FrameRetry error={q.error} onRetry={() => void q.refetch()} />
      ) : !d ? null : (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
          {onlineMoneyOf(d).map((g) => (
            <LineGroup key={g.id} title={tr(onlineGroupTitleKey(g.id))} testId={`day-close-online-${g.id}`}>
              <div style={{ color: g.id === 'sandbox' ? 'var(--tp-muted-fg)' : undefined }}>
                <LineList>
                  {g.rows.map((r) => (
                    <OnlineFigure key={r.id} label={tr(onlineLabelKey(g.id, r))} row={r} />
                  ))}
                </LineList>
              </div>
            </LineGroup>
          ))}
        </div>
      )}
    </DetailFrame>
  );
}

/** One line: the label, then the count (muted) and the money, each where the row has it. */
function OnlineFigure({ label, row }: { label: string; row: OnlineRow }) {
  const { locale } = useLocale();
  const count = row.count == null ? '—' : formatNumber(row.count, locale);
  return (
    <LineRow
      main={<span style={{ fontWeight: 400 }}>{label}</span>}
      end={
        <>
          {row.shows !== 'amount' && <span style={{ color: 'var(--tp-muted-fg)', fontVariantNumeric: 'tabular-nums', minInlineSize: '2.5em', textAlign: 'end' }}>{count}</span>}
          {row.shows !== 'count' && <LineFigure>{row.amount == null ? '—' : <Money amount={row.amount} />}</LineFigure>}
        </>
      }
    />
  );
}
