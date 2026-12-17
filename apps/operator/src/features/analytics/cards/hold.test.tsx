import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useFirstEntrance } from './hold';

describe('useFirstEntrance', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is off while held, on from the release render itself, then off for good', () => {
    const { result, rerender } = renderHook(({ held }) => useFirstEntrance(held), { initialProps: { held: true } });
    expect(result.current).toBe(false);

    rerender({ held: false });
    expect(result.current).toBe(true); // the charts mounting on this render animate

    act(() => vi.advanceTimersByTime(1200));
    expect(result.current).toBe(false);

    // A date change holds the tab again and releases it: no second entrance.
    rerender({ held: true });
    rerender({ held: false });
    expect(result.current).toBe(false);
  });

  it('enters at once when nothing had to load (the data was already cached)', () => {
    const { result } = renderHook(() => useFirstEntrance(false));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current).toBe(false);
  });
});
