/**
 * The driver's phone (0478, 0479), rendered in EN and AR: Today opens on the
 * cash and the deliveries for a main-role driver and stays the shared page for
 * everyone else, one delivery's three steps, and the cash page. See
 * `src/smoke/auth.smoke.test.tsx` for what a table case asserts.
 */
import { describe, expect, it } from '@jest/globals';
import { fireEvent, within } from '@testing-library/react-native';
import { formatIQD, makeT, type Locale } from '@touch/i18n';
import { runSmokeCases } from '../test/smokeCase';
import { TEST_VENUE_ID, renderRoute } from '../test/smoke';
import { routerState } from '../test/routerState';
import { staffKeys } from '../features/staff/keys';
import { readDelivery, readDriverCash, type Delivery } from '../features/staff/driver/logic';
import StaffToday from '../../app/staff';
import StaffDeliveries from '../../app/(staff)/staff-deliveries';
import StaffDelivery from '../../app/(staff)/staff-delivery';
import StaffDriverCash from '../../app/(staff)/staff-driver-cash';

const V = TEST_VENUE_ID;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const delivery = (n: number, patch: Record<string, unknown> = {}): Delivery =>
  readDelivery({
    id: ID(n),
    customer_name: 'Zainab',
    phone: '07700000000',
    address: 'Street 62, house 4',
    step: 'assigned',
    total_iqd: 25000,
    due_iqd: 25000,
    created_at: '2026-12-31T18:00:00Z',
    items: [{ name_en: 'Burger', name_ar: 'برغر', qty: 2, line_total_iqd: 25000 }],
    ...patch,
  });

const NEW = delivery(1);
const ARRIVED = delivery(2, { step: 'delivered' });
const PAID = delivery(3, { step: 'delivered', paid: true, paid_by: 'cash', due_iqd: 0 });
const PREPAID = delivery(4, { step: 'on_the_way', paid: true, paid_by: 'card', due_iqd: 0 });
const LIST = [NEW, ARRIVED, PAID, PREPAID];
const CASH = readDriverCash({
  balance_iqd: 115000,
  entries: [
    { id: ID(11), kind: 'receipt', amount_iqd: 40000, delta_iqd: -40000, balance_after_iqd: 115000, receipt_status: 'read', supplier_name: 'Al Rafidain', logged_at: '2026-12-31T18:00:00Z' },
    { id: ID(12), kind: 'given', amount_iqd: 130000, delta_iqd: 130000, balance_after_iqd: 130000, logged_at: '2026-12-31T08:00:00Z' },
  ],
});
const SEEDS: [readonly unknown[], unknown][] = [
  [staffKeys.deliveries(V), LIST],
  [staffKeys.driverCash(V), CASH],
];

runSmokeCases('the driver', [
  {
    route: 'staff-deliveries',
    Component: StaffDeliveries,
    nearbyKey: 'staff.driver.board.deliveries',
    options: { staff: { role: 'driver' }, queryData: SEEDS },
  },
  {
    route: 'staff-delivery',
    Component: StaffDelivery,
    labelKey: 'staff.driver.action.on_the_way',
    options: { staff: { role: 'driver' }, params: { id: NEW.id }, queryData: SEEDS },
  },
  {
    route: 'staff-driver-cash',
    Component: StaffDriverCash,
    nearbyKey: 'staff.driver.board.scan',
    options: { staff: { role: 'driver' }, queryData: SEEDS },
  },
]);

const LOCALES: Locale[] = ['en', 'ar'];

describe.each(LOCALES)('the driver in %s', (locale) => {
  const t = makeT(locale);

  it('opens Today on the cash and the deliveries, each with its next step', () => {
    const screen = renderRoute(StaffToday, { locale, staff: { role: 'driver' }, queryData: SEEDS });
    try {
      expect(within(screen.getByTestId('driver.cash.amount')).getByText(formatIQD(115000, locale))).toBeTruthy();
      expect(within(screen.getByTestId(`delivery.next.${NEW.id}`)).getByText(t('staff.driver.action.on_the_way'))).toBeTruthy();
      expect(within(screen.getByTestId(`delivery.next.${ARRIVED.id}`)).getByText(t('staff.driver.action.paid'))).toBeTruthy();
      // Paid is final: no button. Paid at the till but not there yet still has one.
      expect(screen.queryByTestId(`delivery.next.${PAID.id}`)).toBeNull();
      expect(screen.getByTestId(`delivery.next.${PREPAID.id}`)).toBeTruthy();
      expect(screen.getByText(t('staff.driver.card.alreadyPaid'))).toBeTruthy();
      fireEvent.press(screen.getByTestId(`delivery.open.${NEW.id}`));
      expect(routerState.calls).toContainEqual({
        method: 'push',
        arg: { pathname: '/staff-delivery', params: { id: NEW.id } },
      });
    } finally {
      screen.unmount();
    }
  });

  it('leaves everyone else’s Today alone, a second job as driver included', () => {
    for (const staff of [{ role: 'manager' as const }, { role: 'waiter' as const, extraRoles: ['driver' as const] }]) {
      const screen = renderRoute(StaffToday, { locale, staff, queryData: SEEDS });
      try {
        expect(screen.queryByTestId('driver.board')).toBeNull();
      } finally {
        screen.unmount();
      }
    }
  });

  it('shows a paid delivery as final, and one that is gone as gone', () => {
    const paid = renderRoute(StaffDelivery, { locale, staff: { role: 'driver' }, params: { id: PAID.id }, queryData: SEEDS });
    try {
      expect(paid.queryByTestId('staff-delivery.next')).toBeNull();
      expect(
        within(paid.getByTestId('staff-delivery.money')).getByText(
          t('staff.driver.card.paidCash', { amount: formatIQD(25000, locale) }),
        ),
      ).toBeTruthy();
    } finally {
      paid.unmount();
    }
    const gone = renderRoute(StaffDelivery, { locale, staff: { role: 'driver' }, params: { id: ID(99) }, queryData: SEEDS });
    try {
      expect(gone.getByText(t('staff.driver.detail.notFound'))).toBeTruthy();
    } finally {
      gone.unmount();
    }
  });

  it('says it is the club that owes when the balance is below zero', () => {
    const screen = renderRoute(StaffDriverCash, {
      locale,
      staff: { role: 'driver' },
      queryData: [[staffKeys.driverCash(V), { ...CASH, balance_iqd: -4000 }]],
    });
    try {
      expect(screen.getByText(t('staff.driver.board.owed'))).toBeTruthy();
      expect(within(screen.getByTestId('driver.cash.amount')).getByText(formatIQD(4000, locale))).toBeTruthy();
      expect(screen.getByText(t('staff.driver.cash.waiting'))).toBeTruthy();
    } finally {
      screen.unmount();
    }
  });
});
