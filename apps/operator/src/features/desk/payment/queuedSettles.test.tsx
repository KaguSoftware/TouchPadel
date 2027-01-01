import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { touch, type MutationResult, type QueueRowInfo } from '../../../ipc/bridge';
import { dispatchResult } from '../../../lib/queueResults';
import { holdQueuedSettle, resetQueuedSettles, restoreQueuedSettles, STORAGE_KEY, useQueuedSettleHeld } from './queuedSettles';

// Audit finding 22: a court payment queued offline holds the desk's pay buttons
// until its answer lands, even when the booking was closed and reopened.

const qc = { invalidateQueries: () => Promise.resolve() };
const result = (localId: string, state: MutationResult['state']): MutationResult => ({
  localId,
  idempotencyKey: `DESK1:tab.settle:${localId}`,
  mutationType: 'tab.settle',
  state,
});

const row = (localId: string, state: QueueRowInfo['state']): QueueRowInfo => ({
  seq: 1,
  localId,
  idempotencyKey: `DESK1:tab.settle:${localId}`,
  mutationType: 'tab.settle',
  state,
  attempts: 0,
  lastError: null,
  createdAt: '2026-12-30T10:00:00.000Z',
});

afterEach(() => {
  vi.restoreAllMocks();
  resetQueuedSettles();
});

describe('queued court payments (finding 22)', () => {
  it('outlives the panel: a reopened booking still sees the queued payment', () => {
    const first = renderHook(() => useQueuedSettleHeld('tab-1'));
    act(() => holdQueuedSettle('tab-1', 'L1'));
    expect(first.result.current).toBe(true);
    first.unmount();

    const reopened = renderHook(() => useQueuedSettleHeld('tab-1'));
    expect(reopened.result.current).toBe(true);
    expect(renderHook(() => useQueuedSettleHeld('tab-2')).result.current).toBe(false);
  });

  it('lets go when the queued payment is answered, acked or refused', () => {
    const one = renderHook(() => useQueuedSettleHeld('tab-1'));
    const two = renderHook(() => useQueuedSettleHeld('tab-2'));
    act(() => {
      holdQueuedSettle('tab-1', 'L1');
      holdQueuedSettle('tab-2', 'L2');
    });
    act(() => dispatchResult(result('L1', 'acked'), qc));
    expect(one.result.current).toBe(false);
    expect(two.result.current).toBe(true);
    act(() => dispatchResult(result('L2', 'conflict'), qc));
    expect(two.result.current).toBe(false);
  });

  it('holds a tab until every payment queued for it is answered', () => {
    const one = renderHook(() => useQueuedSettleHeld('tab-1'));
    act(() => {
      holdQueuedSettle('tab-1', 'L1');
      holdQueuedSettle('tab-1', 'L2');
    });
    act(() => dispatchResult(result('L1', 'acked'), qc));
    expect(one.result.current).toBe(true);
    act(() => dispatchResult(result('L2', 'acked'), qc));
    expect(one.result.current).toBe(false);
  });

  it('survives a restart, and lets go of what the queue answered while nobody listened', async () => {
    act(() => {
      holdQueuedSettle('tab-1', 'L1');
      holdQueuedSettle('tab-2', 'L2');
      holdQueuedSettle('tab-3', 'L3');
      resetQueuedSettles({ keepSaved: true });
    });
    const one = renderHook(() => useQueuedSettleHeld('tab-1'));
    const two = renderHook(() => useQueuedSettleHeld('tab-2'));
    const three = renderHook(() => useQueuedSettleHeld('tab-3'));
    expect(one.result.current).toBe(false);

    // L1 still waits; L2 was delivered and L3 refused before this page listened.
    vi.spyOn(touch, 'getQueueRows').mockResolvedValue([row('L1', 'pending'), row('L3', 'conflict')]);
    await act(() => restoreQueuedSettles());
    expect([one, two, three].map((h) => h.result.current)).toEqual([true, false, false]);

    act(() => dispatchResult(result('L1', 'acked'), qc));
    expect(one.result.current).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('keeps holding when the queue cannot be read', async () => {
    act(() => {
      holdQueuedSettle('tab-1', 'L1');
      resetQueuedSettles({ keepSaved: true });
    });
    vi.spyOn(touch, 'getQueueRows').mockRejectedValue(new Error('ipc'));
    await act(() => restoreQueuedSettles());
    expect(renderHook(() => useQueuedSettleHeld('tab-1')).result.current).toBe(true);
  });
});
