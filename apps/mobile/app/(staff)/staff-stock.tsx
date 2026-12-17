import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { Stack } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDate, formatTime } from '@touch/i18n';
import { Text } from '../../src/i18n/text';
import { useLocale } from '../../src/i18n/LocaleProvider';
import { space, useTheme } from '../../src/theme';
import { Card, Field, Hint, MicroLabel, Screen } from '../../src/components/ui';
import { KeyboardScroll } from '../../src/components/KeyboardScroll';
import { ChoiceButton } from '../../src/components/ChoiceButton';
import { useRememberedChoice } from '../../src/features/staff/remembered';
import { EmptyState, ErrorState, SkeletonList } from '../../src/components/states';
import { RequireStaff } from '../../src/features/staff/RequireStaff';
import { useStaffStatus } from '../../src/features/staff/StaffStatusProvider';
import { staffKeys } from '../../src/features/staff/keys';
import { mapStaffError } from '../../src/features/staff/edge';
import { fetchStock } from '../../src/features/staff/stock/api';
import {
  STOCK_ROLES,
  byStore,
  filterStock,
  showsStores,
  stockFilters,
  stockState,
  type StockFilter,
  type StockItem,
} from '../../src/features/staff/stock/logic';
import { STOCK_LOCATIONS, homeStore, otherStore, type StockLocation } from '../../src/features/staff/stores/logic';
import type { StockUnit } from '../../src/features/staff/supplies/production';
import { localName } from '../../src/features/staff/checklists/logic';
import { Tag } from '../../src/features/staff/checklists/parts';
import { usePullRefresh } from '../../src/lib/usePullRefresh';
import { formatBoxes, formatQty } from '../../src/features/staff/supplies/logic';
import { searchField } from '../../src/components/fieldKeyboard';

/**
 * Stock by quantity (build-contracts-2026-09-23 §2.24.5, §6.1; plan #68): the
 * head barista and the head chef see the cafe's stock, the court desk the Touch
 * Shop's (each row with the product it backs), the manager and the owner all
 * of it. On hand, par, running low and the next use-by; never a cost, a price
 * or a supplier. Read-only: counting and corrections stay with management on
 * the operator.
 *
 * Wave 5 (wave5-addendum-2026-09-25 §2.8.5, §5.3): the venue has two stores,
 * and everyone who reads bought-in or made-here stock (the heads, the waiter,
 * management) reads one store at a time, on the tabs `staff-stock.store.<location>`,
 * opening on their home store (the bakery for the head chef). A row leads with
 * what is in that store and names what the other one holds; the items this
 * store has none of follow under their own label. Running low and below par
 * stay venue-wide, as the server decides them. The desk's shop stock is kept in
 * the cafe only, so it keeps its one list, as does a server that sends no split.
 */

/** A stored `YYYY-MM-DD` in the reader's language (noon UTC, so no zone moves the day). */
function dayLabel(day: string, locale: 'en' | 'ar'): string {
  return formatDate(new Date(`${day}T12:00:00Z`), locale);
}

function StockScreen() {
  const { t, locale } = useLocale();
  const { colors, fonts } = useTheme();
  const insets = useSafeAreaInsets();
  const { status, venueId } = useStaffStatus();
  const role = status.kind === 'staff' ? status.staff.role : null;
  const venue = venueId ?? '';
  const filters = role ? stockFilters(role) : [];
  // Both choices open where this phone left them (Sait, 2026-10-17).
  const [filter, setFilter] = useRememberedChoice<StockFilter>('stock.items', filters, 'all');
  const [query, setQuery] = useState('');
  const [store, setStore] = useRememberedChoice<StockLocation>('stock.store', STOCK_LOCATIONS, homeStore(role));

  const stock = useQuery({
    queryKey: staffKeys.stock(venue, filter),
    queryFn: () => fetchStock(venue, filter),
    enabled: venue !== '',
  });
  const pull = usePullRefresh(() => stock.refetch());

  const qtyText = (qty: number, unit: StockUnit, packSize: number | null = null) =>
    // "1 piece", "12 pieces": the phone's one quantity format (shopping and purchases use it too);
    // an item kept in boxes (eggs) also as "10 packs, 6 pieces".
    formatBoxes(t, locale, qty, unit, packSize) ?? formatQty(t, locale, qty, unit);

  const productLine = (item: StockItem): string | null => {
    if (!item.product) return null;
    const name = localName(item.product, locale);
    const size = locale === 'ar' ? item.product.size_name_ar : item.product.size_name_en;
    return size
      ? t('staff.checklists.stock.productSize', { name, size })
      : t('staff.checklists.stock.product', { name });
  };

  const rows = filterStock(stock.data?.items ?? [], query);
  const split = role && showsStores(role) ? byStore(rows, store) : null;

  /** One stock row. With a store picked, `here` and `other` are that store's and the other one's. */
  const stockRow = (item: StockItem, last: boolean, at?: { here: number; other: number }) => {
    const state = stockState(item);
    const product = productLine(item);
    const figures = [
      at
        ? at.here > 0
          ? t('staff.stores.stock.here', { qty: qtyText(at.here, item.unit, item.pack_size) })
          : t('staff.stores.stock.noneHere')
        : t('staff.checklists.stock.onHand', { qty: qtyText(item.on_hand, item.unit, item.pack_size) }),
      at && at.other > 0 ? t(`staff.stores.holds.${otherStore(store)}`, { qty: qtyText(at.other, item.unit) }) : null,
      item.par_level !== null ? t('staff.checklists.stock.par', { qty: qtyText(item.par_level, item.unit) }) : null,
      item.next_expiry ? t('staff.checklists.stock.nextExpiry', { date: dayLabel(item.next_expiry, locale) }) : null,
    ].filter(Boolean);
    return (
      <View
        key={item.ingredient_id}
        testID={`staff-stock.item.${item.ingredient_id}`}
        style={{
          paddingStart: space.m,
          paddingEnd: space.m,
          paddingTop: space.sm,
          paddingBottom: space.sm,
          gap: 4,
          borderBottomWidth: last ? 0 : 1,
          borderBottomColor: colors.sub,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s }}>
          <Text style={{ flexShrink: 1, fontFamily: fonts.body700, fontSize: 14, color: colors.ink }}>
            {localName(item, locale)}
          </Text>
          {state !== 'ok' ? (
            <Tag tone={state === 'belowPar' ? 'warn' : 'bad'} label={t(`staff.checklists.stock.state.${state}`)} />
          ) : null}
        </View>
        {product ? <Text style={{ fontFamily: fonts.body600, fontSize: 12.5, color: colors.mut2 }}>{product}</Text> : null}
        <Text style={{ fontFamily: fonts.body400, fontSize: 12.5, lineHeight: 18, color: colors.mut }}>
          {figures.join(' · ')}
        </Text>
      </View>
    );
  };

  const list = () => {
    if (venue === '') return <Hint>{t('staff.shell.venue.none')}</Hint>;
    if (stock.isPending) return <SkeletonList rows={4} height={64} />;
    if (stock.isError) {
      return (
        <ErrorState
          testID="staff-stock.error"
          title={t('errors.loadFailedTitle')}
          message={t(mapStaffError(stock.error))}
          retryLabel={t('common.retry')}
          onRetry={() => void stock.refetch()}
        />
      );
    }
    // A search that finds nothing is not an empty stock: say which it is.
    if (rows.length === 0 && query.trim() !== '') return <Hint>{t('staff.checklists.stock.noMatch')}</Hint>;
    if (rows.length === 0) {
      return (
        <EmptyState
          testID="staff-stock.empty"
          title={t('staff.checklists.stock.emptyTitle')}
          message={t('staff.checklists.stock.emptyBody')}
        />
      );
    }
    if (split) {
      return (
        <>
          {split.here.length > 0 ? (
            <Card style={{ padding: 0, overflow: 'hidden' }}>
              {split.here.map((r, i) => stockRow(r.item, i === split.here.length - 1, r))}
            </Card>
          ) : null}
          {split.notHere.length > 0 ? (
            <>
              <MicroLabel style={{ paddingStart: 4, marginTop: split.here.length > 0 ? space.s : 0 }}>
                {t(`staff.stores.stock.notHere.${store}`, { count: split.notHere.length })}
              </MicroLabel>
              <Card style={{ padding: 0, overflow: 'hidden' }}>
                {split.notHere.map((r, i) => stockRow(r.item, i === split.notHere.length - 1, r))}
              </Card>
            </>
          ) : null}
        </>
      );
    }
    return (
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        {rows.map((item, i) => stockRow(item, i === rows.length - 1))}
      </Card>
    );
  };

  return (
    <Screen pattern="blur" clearBar edges={[]} keyboard>
      <Stack.Screen options={{ title: t('staff.checklists.stock.title') }} />
      <KeyboardScroll
        contentContainerStyle={{ paddingTop: space.m, paddingBottom: 40 + insets.bottom, gap: space.sm }}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      >
        {/* One row of two big buttons, each saying what it filters and what it
            shows now; a tap opens the phone's own choice (Sait, 2026-10-17). */}
        {split || filters.length > 0 ? (
          <View style={{ flexDirection: 'row', gap: space.s }}>
            {split ? (
              <ChoiceButton<StockLocation>
                testID="staff-stock.store"
                label={t('staff.checklists.stock.storeButton')}
                title={t('staff.checklists.stock.storeSheet')}
                options={STOCK_LOCATIONS.map((l) => ({ value: l, label: t(`work.store.${l}`) }))}
                value={store}
                onChange={setStore}
                style={{ flex: 1 }}
              />
            ) : null}
            {filters.length > 0 ? (
              <ChoiceButton<StockFilter>
                testID="staff-stock.filter"
                label={t('staff.checklists.stock.itemsButton')}
                title={t('staff.checklists.stock.itemsSheet')}
                options={filters.map((f) => ({ value: f, label: t(`staff.checklists.stock.filter.${f}`) }))}
                value={filter}
                onChange={setFilter}
                style={{ flex: 1 }}
              />
            ) : null}
          </View>
        ) : null}
        <Field
          {...searchField}
          testID="staff-stock.search"
          label={t('staff.checklists.stock.search')}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          dense
        />
        <View testID="staff-stock.list" style={{ gap: space.xs }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingStart: 4, paddingEnd: 4 }}>
            <MicroLabel>{t('staff.checklists.stock.listTitle')}</MicroLabel>
            {stock.data ? (
              <Text style={{ fontFamily: fonts.body400, fontSize: 11.5, color: colors.mut }}>
                {t('staff.checklists.stock.asOf', { time: formatTime(new Date(stock.data.as_of), locale) })}
              </Text>
            ) : null}
          </View>
          {list()}
        </View>
      </KeyboardScroll>
    </Screen>
  );
}

export default function StaffStockRoute() {
  return (
    <RequireStaff page="staff-stock" roles={STOCK_ROLES}>
      <StockScreen />
    </RequireStaff>
  );
}
