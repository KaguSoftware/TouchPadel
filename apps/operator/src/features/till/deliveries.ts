/**
 * The till's half of deliveries (0479): the calls, and the lists read
 * defensively. A delivery is a counter bill with an address and a driver;
 * everything about its money is the bill's own (TabDetailPanel).
 *
 * Online only: the driver's phone has to hear about it, so nothing here goes
 * on the offline queue.
 */
import { rolesOf, type StaffAccess } from '@touch/core';
import { appRpc } from '../../lib/appRpc';
import { deviceId } from '../../lib/idem';

export const DK = {
  all: ['deliveries'] as const,
  today: ['deliveries', 'today'] as const,
  drivers: ['deliveries', 'drivers'] as const,
};

/** Who app.delivery_open and app.deliveries_today answer. */
export function canDeliver(staff: StaffAccess | null | undefined): boolean {
  return Boolean(staff) && rolesOf(staff!).some((r) => r === 'cashier' || r === 'manager' || r === 'owner');
}

export type DeliveryStep = 'assigned' | 'on_the_way' | 'delivered';
export interface CustomerDelivery {
  id: string;
  tab_id: string;
  driver_id: string;
  driver_name: string;
  customer_name: string;
  phone: string;
  address: string;
  note: string | null;
  step: DeliveryStep;
  paid: boolean;
  cancelled: boolean;
  total_iqd: number;
  due_iqd: number;
}
export interface DriverOption {
  staff_id: string;
  name: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const list = (v: unknown, key: string): Record<string, unknown>[] => (isObj(v) && Array.isArray(v[key]) ? (v[key] as unknown[]).filter(isObj) : []);

export function readDeliveriesToday(payload: unknown): CustomerDelivery[] {
  return list(payload, 'deliveries')
    .filter((d) => typeof d.id === 'string' && typeof d.tab_id === 'string')
    .map((d) => ({
      id: str(d.id),
      tab_id: str(d.tab_id),
      driver_id: str(d.driver_id),
      driver_name: str(d.driver_name),
      customer_name: str(d.customer_name),
      phone: str(d.phone),
      address: str(d.address),
      note: str(d.note) || null,
      step: d.step === 'on_the_way' || d.step === 'delivered' ? d.step : 'assigned',
      paid: d.paid === true,
      cancelled: d.cancelled === true,
      total_iqd: num(d.total_iqd),
      due_iqd: num(d.due_iqd),
    }));
}

/** What a row says: how it ended, or the driver's step. A bill paid before it arrives keeps its step. */
export function deliveryState(d: Pick<CustomerDelivery, 'step' | 'paid' | 'cancelled'>): DeliveryStep | 'paid' | 'cancelled' {
  if (d.cancelled) return 'cancelled';
  return d.paid && d.step === 'delivered' ? 'paid' : d.step;
}

/** The ones still to do first, each group in the server's order (newest first). */
export function sortDeliveries(all: readonly CustomerDelivery[]): CustomerDelivery[] {
  const done = (d: CustomerDelivery) => ['paid', 'cancelled'].includes(deliveryState(d));
  return [...all.filter((d) => !done(d)), ...all.filter(done)];
}

export const DELIVERIES_QUERY = {
  queryKey: DK.today,
  queryFn: async () => readDeliveriesToday(await appRpc<unknown>('deliveries_today', {})),
  // The driver's steps arrive by this alone.
  refetchInterval: 30_000,
};

export const DRIVERS_QUERY = {
  queryKey: DK.drivers,
  queryFn: async (): Promise<DriverOption[]> =>
    list(await appRpc<unknown>('delivery_drivers', {}), 'drivers')
      .filter((d) => typeof d.staff_id === 'string')
      .map((d) => ({ staff_id: str(d.staff_id), name: str(d.name) })),
  staleTime: 60_000,
};

export interface DeliveryDraft {
  name: string;
  phone: string;
  address: string;
  note: string;
  driverId: string;
}
export const EMPTY_DELIVERY: DeliveryDraft = { name: '', phone: '', address: '', note: '', driverId: '' };

/** The first thing missing, in the form's order; the same rules as app.delivery_save. */
export type DeliveryBlock = 'name' | 'phone' | 'address' | 'driver' | null;
export function deliveryBlock(d: DeliveryDraft): DeliveryBlock {
  if (!d.name.trim()) return 'name';
  const digits = d.phone.replace(/[^0-9]/g, '').length;
  if (digits < 7 || digits > 15) return 'phone';
  if (!d.address.trim()) return 'address';
  return d.driverId ? null : 'driver';
}

const fields = (d: DeliveryDraft) => ({
  p_driver_id: d.driverId,
  p_customer_name: d.name.trim(),
  p_phone: d.phone.trim(),
  p_address: d.address.trim(),
  p_note: d.note.trim() || null,
});

export const openDelivery = (d: DeliveryDraft, key: string) =>
  appRpc<{ tab_id: string }>('delivery_open', { ...fields(d), p_idempotency_key: key, p_device_id: deviceId() });

export const saveDelivery = (tabId: string, d: DeliveryDraft) => appRpc<unknown>('delivery_save', { p_tab_id: tabId, ...fields(d) });
