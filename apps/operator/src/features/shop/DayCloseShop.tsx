/**
 * The day close's Shop block (0246, app.day_close_shop): the Touch Shop's own
 * money for the day, by method, its refunds and net, any sale left unpaid (it
 * holds close_day, 0216) and the shop PC's drawer. The venue's one close is
 * still the day close around it. Shows nothing on a day the shop never sold
 * or opened its drawer.
 */
import { useQuery } from '@tanstack/react-query';
import { formatIQD, formatTime } from '@touch/i18n';
import { appRpc } from '../../lib/appRpc';
import { useLocale } from '../../lib/i18n';
import { MessagePresenter, Money } from '../../components/kit';
import { DetailFrame, FrameRetry, LineFigure, LineGroup, LineList, LineRow } from '../admin/DayCloseTiles';

export interface DayCloseShopData {
  day_session_id: string;
  business_date: string;
  sales_iqd: number;
  by_method: Record<string, number>;
  refunds_iqd: number;
  net_iqd: number;
  settled_sales: number;
  open_sales: { tab_id: string; label: string | null; opened_at: string; total_iqd: number | null }[];
  shifts: {
    till_shift_id: string;
    station_id: string;
    staff_name: string;
    opened_at: string;
    closed_at: string | null;
    opening_float_iqd: number;
    cash_expected_iqd: number | null;
    cash_counted_iqd: number | null;
    cash_variance_iqd: number | null;
    card_payments_iqd: number | null;
  }[];
}

/** A day with nothing to show: no shop sale, nothing open, no shop drawer. */
export function shopDayIsEmpty(d: DayCloseShopData | undefined): boolean {
  return !d || (Number(d.sales_iqd) === 0 && Number(d.refunds_iqd) === 0 && d.open_sales.length === 0 && d.shifts.length === 0);
}

/** app.day_close_shop for the day on screen: one read, shared by this card and the day close's Shop tile. */
export function useDayCloseShop(daySessionId?: string | null) {
  return useQuery({
    queryKey: ['dayClose', 'shop', daySessionId ?? 'open'] as const,
    queryFn: () => appRpc<DayCloseShopData>('day_close_shop', daySessionId ? { p_day_session_id: daySessionId } : {}),
    refetchInterval: 60_000,
  });
}

/** The Shop tile's pop-up, in the day close's detail frame (Majed 2026-12-07): sales, refunds and net on top, then the methods and the drawers. */
export function DayCloseShop({ daySessionId, onClose }: { daySessionId?: string | null; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const q = useDayCloseShop(daySessionId);
  const d = q.data;
  const methods = d ? Object.entries(d.by_method).filter(([, v]) => Number(v) !== 0) : [];
  return (
    <DetailFrame
      title={tr('ws.shop.dayClose.title')}
      onClose={onClose}
      testId="day-close-shop"
      figures={
        d
          ? [
              { label: tr('ws.shop.dayClose.sales'), value: <Money amount={Number(d.sales_iqd)} unit={false} /> },
              { label: tr('ws.shop.dayClose.refunds'), value: <Money amount={-Number(d.refunds_iqd)} unit={false} /> },
              { label: tr('ws.shop.dayClose.net'), value: <Money amount={Number(d.net_iqd)} unit={false} /> },
            ]
          : undefined
      }
      note={d ? tr('ws.shop.dayClose.settled', { count: d.settled_sales }) : tr('ws.shop.dayClose.lead')}
    >
      {q.isError && !d ? (
        <FrameRetry error={q.error} onRetry={() => void q.refetch()} />
      ) : !d ? null : (
        <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
          {d.open_sales.length > 0 && (
            <MessagePresenter
              tone="refused"
              message={
                <>
                  <strong>{tr('ws.shop.dayClose.openSales', { count: d.open_sales.length })}</strong>
                  <br />
                  {tr('ws.shop.dayClose.openSalesHint')}
                </>
              }
            />
          )}
          {methods.length > 0 && (
            <LineGroup title={tr('ws.manager.dayClose.frame.byMethod')}>
              <LineList>
                {methods.map(([method, amount]) => (
                  <LineRow
                    key={method}
                    main={method === 'cash' || method === 'card' ? tr(`ws.shop.dayClose.method.${method}`) : tr('ws.shop.dayClose.method.other')}
                    end={
                      <LineFigure>
                        <Money amount={Number(amount)} unit={false} />
                      </LineFigure>
                    }
                  />
                ))}
              </LineList>
            </LineGroup>
          )}
          <LineGroup title={tr('ws.shop.dayClose.drawers')}>
            {d.shifts.length === 0 ? (
              <p style={{ margin: 0, color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>{tr('ws.shop.dayClose.noDrawer')}</p>
            ) : (
              <LineList>
                {d.shifts.map((s) => (
                  <LineRow
                    key={s.till_shift_id}
                    main={
                      <>
                        <bdi>{s.staff_name}</bdi> · <span dir="ltr">{s.station_id}</span>
                      </>
                    }
                    sub={
                      s.closed_at === null
                        ? tr('ws.shop.dayClose.drawerOpen', { time: formatTime(new Date(s.opened_at), locale) })
                        : tr('ws.shop.dayClose.drawerCounted', {
                            counted: formatIQD(Number(s.cash_counted_iqd ?? 0), locale),
                            expected: formatIQD(Number(s.cash_expected_iqd ?? 0), locale),
                          })
                    }
                  />
                ))}
              </LineList>
            )}
          </LineGroup>
        </div>
      )}
    </DetailFrame>
  );
}
