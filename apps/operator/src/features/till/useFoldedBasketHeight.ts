/**
 * The till's basket slot (TillScreen): the height of the FOLDED basket box,
 * measured, so the slot holds exactly that and the item grid above it ends
 * where the folded basket starts. The box is pinned to the slot's bottom and
 * grows upward when its lines open, over the grid.
 *
 * Folded height = the box's height minus its lines row (`[data-basket-lines]`)
 * and that row's end margin. The difference is the same open, closed and
 * mid-animation, so the slot never moves when the chevron is pressed, and a
 * row added to the basket later is counted without anyone keeping a number
 * in step with it (BASKET_BLOCK_SIZE, which this replaces, fell behind twice).
 */
import { useCallback, useLayoutEffect, useState } from 'react';

export function foldedBasketHeight(box: HTMLElement): number {
  const lines = box.querySelector<HTMLElement>('[data-basket-lines]');
  let listed = 0;
  if (lines) {
    const end = Number.parseFloat(getComputedStyle(lines).marginBlockEnd || '0');
    listed = lines.getBoundingClientRect().height + (Number.isFinite(end) ? end : 0);
  }
  return Math.max(0, Math.ceil(box.getBoundingClientRect().height - listed));
}

export function useFoldedBasketHeight(): {
  boxRef: (el: HTMLDivElement | null) => void;
  height: number | undefined;
} {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const h = foldedBasketHeight(box);
      setHeight((prev) => (prev === h ? prev : h));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    const lines = box.querySelector('[data-basket-lines]');
    if (lines) ro.observe(lines);
    return () => ro.disconnect();
  }, [box]);

  const boxRef = useCallback((el: HTMLDivElement | null) => setBox(el), []);
  return { boxRef, height };
}
