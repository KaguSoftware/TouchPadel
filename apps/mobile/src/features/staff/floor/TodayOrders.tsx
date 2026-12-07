/**
 * My orders today (0456, Majed 2026-12-07): the orders this person placed in
 * the open day, each with its note, where it goes and its lines. The people
 * who make the orders (bar, kitchen) and the managers can switch to every
 * order of the day; app.orders_today refuses anyone else (FORBIDDEN), so the
 * switch is only drawn for them. No money: an order's lines, never a total.
 */
import { useState } from 'react';
import { View } from 'react-native';
import { formatTime, isolate } from '@touch/i18n';
import { Text } from '../../../i18n/text';
import { useLocale } from '../../../i18n/LocaleProvider';
import { space, useTheme } from '../../../theme';
import { Hint, MicroLabel, SegmentedControl } from '../../../components/ui';
import { SkeletonList } from '../../../components/states';
import { ListCard } from '../protocols/parts';
import { mapStaffError } from '../edge';
import { localName, type TodayOrder } from './logic';
import { useTodayOrders } from './parts';

function where(o: TodayOrder, locale: string, t: ReturnType<typeof useLocale>['t']): string {
  if (o.table_number) return t('staff.floor.tables.table', { number: isolate(o.table_number) });
  if (o.court_en || o.court_ar) return isolate(locale === 'ar' ? o.court_ar || o.court_en || '' : o.court_en || o.court_ar || '');
  return o.tab_label ? isolate(o.tab_label) : t('staff.floor.orders.counter');
}

export function TodayOrders({ venue, canSeeAll, testID }: { venue: string; canSeeAll: boolean; testID: string }) {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const mine = !canSeeAll || scope === 'mine';
  const q = useTodayOrders(venue, mine);

  const body = () => {
    if (q.isPending) return <SkeletonList rows={2} height={60} />;
    if (q.isError) return <Hint>{t(mapStaffError(q.error))}</Hint>;
    if (!q.data.day_open) return <Hint>{t('staff.floor.orders.dayClosed')}</Hint>;
    if (q.data.orders.length === 0) return <Hint>{t('staff.floor.orders.empty')}</Hint>;
    return (
      <ListCard>
        {q.data.orders.map((o, i) => {
          const service = o.service === 'deliver' || o.service === 'pickup' || o.service === 'takeaway' ? t(`staff.floor.orders.service.${o.service}`) : null;
          const lines = o.lines
            .filter((l) => !l.voided)
            .map((l) => `${l.qty}× ${localName(l, locale)}${l.size_en ? ` (${locale === 'ar' ? l.size_ar || l.size_en : l.size_en})` : ''}`)
            .join(' · ');
          return (
            <View
              key={o.id}
              testID={`${testID}.order.${o.id}`}
              style={{
                gap: 2,
                paddingStart: space.l,
                paddingEnd: space.l,
                paddingTop: 10,
                paddingBottom: 10,
                borderBottomWidth: i === q.data.orders.length - 1 ? 0 : 1,
                borderBottomColor: colors.sub,
              }}
            >
              <Text style={{ fontFamily: fonts.body700, fontSize: 14, color: colors.ink }}>
                {[formatTime(new Date(o.placed_at), locale), where(o, locale, t), service].filter(Boolean).join(' · ')}
              </Text>
              {lines ? <Text style={{ fontFamily: fonts.body400, fontSize: 12.5, lineHeight: 17, color: colors.mut }}>{lines}</Text> : null}
              {o.note ? (
                <Text style={{ fontFamily: fonts.body600, fontSize: 13, lineHeight: 18, color: colors.ambtext }}>
                  {t('staff.floor.orders.note', { note: isolate(o.note) })}
                </Text>
              ) : null}
              {!mine && o.placed_by ? (
                <Text style={{ fontFamily: fonts.body400, fontSize: 12, color: colors.mut }}>{t('staff.floor.orders.by', { name: isolate(o.placed_by) })}</Text>
              ) : null}
            </View>
          );
        })}
      </ListCard>
    );
  };

  return (
    <View style={{ gap: space.xs }} testID={testID}>
      <MicroLabel style={{ paddingStart: 4 }}>{t(mine ? 'staff.floor.orders.title' : 'staff.floor.orders.allTitle')}</MicroLabel>
      {canSeeAll ? (
        <SegmentedControl
          testID={`${testID}.scope`}
          value={scope}
          onChange={setScope}
          options={[
            { value: 'mine', label: t('staff.floor.orders.mine') },
            { value: 'all', label: t('staff.floor.orders.all') },
          ]}
        />
      ) : null}
      {body()}
    </View>
  );
}
