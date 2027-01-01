/**
 * The cash drivers hold (0478), as the Safe page reads and sends it. Every
 * figure is the server's; a balance below zero is what the club owes them.
 */
import { NOTE_MAX, AMOUNT_MAX } from './safeLogic';

export interface DriverBalance {
  staffId: string;
  name: string;
  isDriver: boolean;
  balanceIqd: number;
  /** Receipts off the balance that nobody has checked yet. */
  toCheckIqd: number;
}
export interface DriversCash {
  drivers: DriverBalance[];
  totalIqd: number;
}
export type DriverEntryKind = 'given' | 'handed_back' | 'delivery' | 'receipt' | 'count';
export interface DriverEntry {
  id: string;
  kind: DriverEntryKind;
  deltaIqd: number;
  balanceAfterIqd: number | null;
  correctedFromIqd: number | null;
  note: string | null;
  receiptStatus: string | null;
  supplierName: string | null;
  loggedAt: string;
  loggedByName: string | null;
  voided: boolean;
  voidReason: string | null;
}

const KINDS: readonly unknown[] = ['given', 'handed_back', 'delivery', 'receipt', 'count'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);

export function readDrivers(v: unknown): DriversCash {
  const o = isObj(v) ? v : {};
  return {
    drivers: arr(o.drivers)
      .filter((d) => typeof d.staff_id === 'string')
      .map((d) => ({
        staffId: d.staff_id as string,
        name: str(d.name) ?? '',
        isDriver: d.is_driver === true,
        balanceIqd: num(d.balance_iqd) ?? 0,
        toCheckIqd: num(d.to_check_iqd) ?? 0,
      })),
    totalIqd: num(o.total_iqd) ?? 0,
  };
}

export function readDriverHistory(v: unknown): DriverEntry[] {
  return arr(isObj(v) ? v.entries : null)
    .filter((e) => typeof e.id === 'string' && KINDS.includes(e.kind))
    .map((e) => ({
      id: e.id as string,
      kind: e.kind as DriverEntryKind,
      deltaIqd: num(e.delta_iqd) ?? 0,
      balanceAfterIqd: num(e.balance_after_iqd),
      correctedFromIqd: num(e.corrected_from_iqd),
      note: str(e.note),
      receiptStatus: str(e.receipt_status),
      supplierName: str(e.supplier_name),
      loggedAt: str(e.logged_at) ?? '',
      loggedByName: str(e.logged_by_name),
      voided: str(e.voided_at) !== null,
      voidReason: str(e.void_reason),
    }));
}

/** Taken back here: cash given, handed back or counted. A receipt or a delivery is put right where it belongs. */
export function canTakeBack(e: Pick<DriverEntry, 'kind' | 'voided'>): boolean {
  return !e.voided && (e.kind === 'given' || e.kind === 'handed_back' || e.kind === 'count');
}

export type DriverAction = 'given' | 'handed_back' | 'count';

/** Why the button waits, or null. Giving is held to the safe, handing back to what the driver holds, as the server does. */
export type DriverBlock = 'amount' | 'safe' | 'holds' | 'reason' | 'noteLong' | null;
export function driverBlock(
  action: DriverAction,
  amount: number | null,
  note: string,
  balanceIqd: number,
  safeIqd: number | null,
): DriverBlock {
  if (amount === null || amount < 0 || amount > AMOUNT_MAX || (action !== 'count' && amount === 0)) return 'amount';
  if (note.trim().length > NOTE_MAX) return 'noteLong';
  if (action === 'given') return safeIqd !== null && amount > safeIqd ? 'safe' : null;
  if (action === 'handed_back') return amount > balanceIqd ? 'holds' : null;
  return amount !== balanceIqd && !note.trim() ? 'reason' : null;
}
