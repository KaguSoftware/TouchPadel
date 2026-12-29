import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { buildLine, draftStorageKey, saveDraft, type BasketLine } from '@/lib/cafe/basket';
import { DEFAULT_CAFE_SETTINGS, type MenuCategory, type MenuItem } from '@/lib/menu';
import { CAKE, FLAT_WHITE, MENU_FIXTURE } from '@/test/fixtures';
import { useBasket } from './useBasket';
import { useBasketReconcile } from './useBasketReconcile';

/**
 * The basket a table guest sees follows the menu: the server prices the order again when it is
 * sent, so a basket that kept an old price or a sold-out line showed a total the bill did not
 * match.
 */
type Props = {
  menu: MenuCategory[];
  tableId: string | null;
  venueId: string | null;
  loadedVenueId: string | null;
  status?: 'ok' | 'empty' | 'error';
};

const patchItem = (id: string, patch: (i: MenuItem) => MenuItem): MenuCategory[] =>
  MENU_FIXTURE.map((c) => ({ ...c, items: c.items.map((i) => (i.id === id ? patch(i) : i)) }));

const dearer = patchItem(FLAT_WHITE.id, (i) => ({
  ...i,
  variants: i.variants.map((v) => ({ ...v, price_iqd: 3500 })),
}));
const cakeSoldOut = patchItem(CAKE.id, (i) => ({ ...i, sold_out: true }));

const line = (item: MenuItem): BasketLine => buildLine(item, item.variants[0]!.id, 1, [], null);

const onChange = vi.fn();

function setup(initial: Props) {
  return renderHook(
    (p: Props) => {
      const basket = useBasket(p.tableId, null);
      useBasketReconcile(
        basket,
        {
          menu: p.menu,
          settings: DEFAULT_CAFE_SETTINGS,
          status: p.status ?? 'ok',
          loadedVenueId: p.loadedVenueId,
        },
        p.tableId,
        p.venueId,
        onChange,
      );
      return basket;
    },
    { initialProps: initial },
  );
}

const atTable: Props = { menu: MENU_FIXTURE, tableId: 't1', venueId: 'v1', loadedVenueId: 'v1' };

beforeEach(() => {
  window.localStorage.clear();
  onChange.mockReset();
});

describe('useBasketReconcile', () => {
  it('shows the new price, and says so once, when the menu changes under a table guest', async () => {
    const { result, rerender } = setup(atTable);
    act(() => result.current.add(line(FLAT_WHITE)));
    expect(result.current.total).toBe(3000);
    expect(onChange).not.toHaveBeenCalled();

    rerender({ ...atTable, menu: dearer });
    await waitFor(() => expect(result.current.total).toBe(3500));
    expect(onChange.mock.calls).toEqual([['priceChanged']]);
  });

  it('drops a line that sold out and keeps the rest', async () => {
    const { result, rerender } = setup(atTable);
    act(() => {
      result.current.add(line(FLAT_WHITE));
      result.current.add(line(CAKE));
    });
    rerender({ ...atTable, menu: cakeSoldOut });
    await waitFor(() => expect(result.current.lines.map((l) => l.itemId)).toEqual([FLAT_WHITE.id]));
    expect(onChange.mock.calls).toEqual([['removedUnavailable']]);
  });

  it('checks the saved draft when the table binds, without losing the walk-in lines', async () => {
    saveDraft(null, { lines: [line(FLAT_WHITE)], note: '', idemKey: null });
    saveDraft('t1', { lines: [line(CAKE)], note: 'no sugar', idemKey: null });
    const walkIn: Props = { ...atTable, tableId: null, menu: dearer };
    const { result, rerender } = setup(walkIn);
    expect(result.current.total).toBe(3000); // a walk-in's draft is left alone
    expect(onChange).not.toHaveBeenCalled();

    rerender({ ...walkIn, tableId: 't1' });
    await waitFor(() => expect(result.current.lines).toHaveLength(2));
    await waitFor(() => expect(onChange.mock.calls).toEqual([['priceChanged']]));
    expect(result.current.lines.map((l) => l.itemId)).toEqual([CAKE.id, FLAT_WHITE.id]);
    expect(result.current.note).toBe('no sugar');
    expect(window.localStorage.getItem(draftStorageKey('t1'))).toContain('3500');
  });

  it('never judges a basket by another branch’s menu, or by one that failed to load', () => {
    saveDraft('t1', { lines: [line(CAKE)], note: '', idemKey: null });
    const { result, rerender } = setup({ ...atTable, menu: [], loadedVenueId: 'v2' });
    expect(result.current.lines).toHaveLength(1);
    rerender({ ...atTable, menu: [], status: 'error' });
    expect(result.current.lines).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
