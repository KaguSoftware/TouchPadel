/**
 * Payments that went onto the station's queue (offline) and have not been
 * answered yet: the envelope's localId -> its tab (audit finding 22). The
 * desk's court bill and the till's tab screen hold their pay buttons on it, and
 * the shop till leaves such a sale off its unfinished list, so none of them can
 * take a bill twice.
 *
 * Module-level, not component state: the desk closes and reopens a booking,
 * and the cashier opens another tab and comes back, while the internet is
 * down; a hold kept in the panel was lost with it, so Cash and Card came back
 * on the old due and the guest paid twice. The entry goes when the queued
 * settle's result lands (acked or refused; a refusal is also toasted by the
 * root).
 *
 * Kept in localStorage too: a restart in the middle of an outage (a power cut)
 * used to start empty while the payment still sat in the queue. What was kept
 * is checked against the queue itself, so an answer that landed while no
 * screen was listening does not hold a tab for good.
 */
import { useSyncExternalStore } from 'react';
import { touch } from '../../../ipc/bridge';
import { onResult } from '../../../lib/queueResults';

export const STORAGE_KEY = 'tp.queuedSettles.v1';

const held = new Map<string, string>();
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;
/** The tabs held, rebuilt on every change: useSyncExternalStore needs one identity per state. */
let heldTabs: ReadonlySet<string> = new Set();

function emit(): void {
  heldTabs = new Set(held.values());
  for (const listener of listeners) listener();
}

function save(): void {
  try {
    if (held.size === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify([...held]));
  } catch {
    /* storage unavailable: the hold lasts as long as the page */
  }
}

function readSaved(): [string, string][] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string',
    );
  } catch {
    return [];
  }
}

function listen(): void {
  if (unsubscribe) return;
  unsubscribe = onResult((r) => {
    if (!held.delete(r.localId)) return;
    save();
    emit();
  });
}

/** A payment for this tab is on the queue. */
export function holdQueuedSettle(tabId: string, localId: string): void {
  held.set(localId, tabId);
  listen();
  save();
  emit();
}

/**
 * Take up the holds of the last run (called once, when this module loads),
 * then let go of the ones the queue no longer carries.
 */
export async function restoreQueuedSettles(): Promise<void> {
  const saved = readSaved();
  if (saved.length === 0) return;
  for (const [localId, tabId] of saved) held.set(localId, tabId);
  listen();
  emit();
  let waiting: Set<string>;
  try {
    const rows = await touch.getQueueRows();
    if (!Array.isArray(rows)) return;
    waiting = new Set(rows.filter((r) => r.state === 'pending' || r.state === 'inflight').map((r) => r.localId));
  } catch {
    return; // the queue could not be read: keep holding, its answer still lets go
  }
  let changed = false;
  for (const [localId] of saved) if (!waiting.has(localId) && held.delete(localId)) changed = true;
  if (!changed) return;
  save();
  emit();
}

/** For tests: `keepSaved` is a restart, which loses the page but not the storage. */
export function resetQueuedSettles({ keepSaved = false }: { keepSaved?: boolean } = {}): void {
  held.clear();
  unsubscribe?.();
  unsubscribe = null;
  if (!keepSaved) save();
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every tab with a queued payment waiting for its answer. */
export function useQueuedSettleTabs(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => heldTabs);
}

/** True while a queued payment for this tab waits for its answer. */
export function useQueuedSettleHeld(tabId: string | null | undefined): boolean {
  const tabs = useQueuedSettleTabs();
  return tabId ? tabs.has(tabId) : false;
}

/**
 * The till's queued refunds and voids are held here too, by the payment's or
 * the line's own id: kept in the panel, their "waiting" marks went when the
 * cashier opened another tab, and a refund already on its way looked undone.
 * All three are row ids, so one store serves them.
 */
export const holdQueuedWrite = holdQueuedSettle;
export const useQueuedWrites = useQueuedSettleTabs;

void restoreQueuedSettles();
