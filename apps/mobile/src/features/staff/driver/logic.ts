/**
 * The pure half of the driver's phone (0478, 0479): who it is for, the two
 * reads taken defensively, what a delivery asks for next, and the receipt's
 * total as typed. PURE (vitest).
 */
import { rolesOf, type StaffAccess, type StaffRole } from '@touch/core';
import { asciiDigits } from '@touch/i18n';

/** my_deliveries' and my_driver_cash's role: the driver alone, as a job or a second one. */
export const DRIVER_ROLES: readonly StaffRole[] = ['driver'];

export function drives(who: StaffAccess): boolean {
  return rolesOf(who).includes('driver');
}

/** Today is the driver's own page for someone whose main job it is (Kemal, 2027-01-01). */
export function hasDriverHome(who: StaffAccess): boolean {
  return who.role === 'driver';
}

export type DeliveryStep = 'assigned' | 'on_the_way' | 'delivered';
/** What the phone shows: the driver's step, or how the bill ended. */
export type DeliveryState = DeliveryStep | 'paid' | 'cancelled';
/** The one thing the big button does. */
export type DeliveryAction = 'on_the_way' | 'delivered' | 'paid';
export type DeliveryMethod = 'cash' | 'card';

export interface DeliveryItem {
  name_en: string;
  name_ar: string;
  qty: number;
  line_total_iqd: number;
  notes: string | null;
}

export interface Delivery {
  id: string;
  customer_name: string | null;
  phone: string | null;
  address: string | null;
  note: string | null;
  step: DeliveryStep;
  paid: boolean;
  cancelled: boolean;
  paid_by: DeliveryMethod | null;
  total_iqd: number;
  due_iqd: number;
  created_at: string;
  items: DeliveryItem[];
}

export type DriverCashKind = 'given' | 'handed_back' | 'delivery' | 'receipt' | 'count';

export interface DriverCashEntry {
  id: string;
  kind: DriverCashKind;
  amount_iqd: number;
  delta_iqd: number;
  balance_after_iqd: number | null;
  corrected_from_iqd: number | null;
  note: string | null;
  receipt_status: string | null;
  supplier_name: string | null;
  logged_at: string;
  voided: boolean;
  void_reason: string | null;
}

export interface DriverCash {
  balance_iqd: number;
  entries: DriverCashEntry[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

const STEPS: readonly unknown[] = ['assigned', 'on_the_way', 'delivered'];
const KINDS: readonly unknown[] = ['given', 'handed_back', 'delivery', 'receipt', 'count'];

export function readDelivery(d: Record<string, unknown>): Delivery {
  return {
    id: str(d.id) ?? '',
    customer_name: str(d.customer_name),
    phone: str(d.phone),
    address: str(d.address),
    note: str(d.note),
    step: STEPS.includes(d.step) ? (d.step as DeliveryStep) : 'assigned',
    paid: d.paid === true,
    cancelled: d.cancelled === true,
    paid_by: d.paid_by === 'cash' || d.paid_by === 'card' ? d.paid_by : null,
    total_iqd: num(d.total_iqd) ?? 0,
    due_iqd: num(d.due_iqd) ?? 0,
    created_at: str(d.created_at) ?? '',
    items: rows(d.items).map((i) => ({
      name_en: str(i.name_en) ?? '',
      name_ar: str(i.name_ar) ?? '',
      qty: num(i.qty) ?? 1,
      line_total_iqd: num(i.line_total_iqd) ?? 0,
      notes: str(i.notes),
    })),
  };
}

export function readDeliveries(payload: unknown): Delivery[] {
  if (!isObject(payload)) return [];
  return rows(payload.deliveries)
    .filter((d) => typeof d.id === 'string')
    .map(readDelivery);
}

export function readDriverCash(payload: unknown): DriverCash {
  const p = isObject(payload) ? payload : {};
  return {
    balance_iqd: num(p.balance_iqd) ?? 0,
    entries: rows(p.entries)
      .filter((e) => typeof e.id === 'string' && KINDS.includes(e.kind))
      .map((e) => ({
        id: e.id as string,
        kind: e.kind as DriverCashKind,
        amount_iqd: num(e.amount_iqd) ?? 0,
        delta_iqd: num(e.delta_iqd) ?? 0,
        balance_after_iqd: num(e.balance_after_iqd),
        corrected_from_iqd: num(e.corrected_from_iqd),
        note: str(e.note),
        receipt_status: str(e.receipt_status),
        supplier_name: str(e.supplier_name),
        logged_at: str(e.logged_at) ?? '',
        voided: str(e.voided_at) !== null,
        void_reason: str(e.void_reason),
      })),
  };
}

/** Nothing left for the driver to do: cancelled, or both brought and paid. */
export function deliveryDone(d: Delivery): boolean {
  return d.cancelled || (d.paid && d.step === 'delivered');
}

/** A bill paid at the till before it arrives keeps its step: the driver still has to bring it. */
export function deliveryState(d: Delivery): DeliveryState {
  if (d.cancelled) return 'cancelled';
  return d.paid && d.step === 'delivered' ? 'paid' : d.step;
}

export function nextAction(d: Delivery): DeliveryAction | null {
  if (deliveryDone(d)) return null;
  if (d.step === 'assigned') return 'on_the_way';
  if (d.step === 'on_the_way') return 'delivered';
  return 'paid';
}

/** The three steps the driver sees, each done or not. Paid may come before the others. */
export function deliverySteps(d: Delivery): { key: 'on_the_way' | 'delivered' | 'paid'; done: boolean }[] {
  return [
    { key: 'on_the_way', done: d.step !== 'assigned' },
    { key: 'delivered', done: d.step === 'delivered' },
    { key: 'paid', done: d.paid },
  ];
}

/** Anything the phone's maps can search for; https, so it needs no app scheme declared. */
export function mapsUrl(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** The typed total as whole dinars, or null when it is not one the server takes. */
export function parseTotal(text: string): number | null {
  const clean = asciiDigits(text).replace(/[,،٬\s]/g, '');
  if (!/^\d{1,10}$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 1 && n <= 1_000_000_000 ? n : null;
}
