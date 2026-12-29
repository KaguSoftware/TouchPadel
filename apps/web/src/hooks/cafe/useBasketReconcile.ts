'use client';

import { useEffect } from 'react';
import type { BasketToast, UseBasket } from './useBasket';
import type { UseMenu } from './useMenu';

/**
 * Keep a table guest's basket true to the menu on screen: a line whose item left the menu or
 * sold out goes, a line whose price moved shows the new one, and the guest is told. The server
 * prices the order again when it is sent, so without this the basket could show one total and
 * the bill another.
 *
 * It follows the menu itself (every refetch, whatever caused it), not the caller of `refresh()`:
 * a caller only holds the menu of the render it was created in, which is the old one.
 *
 * Only for a guest at a table, and only when the basket and the menu are both that table's: a
 * walk-in cannot send an order, and their draft may hold lines from another branch's menu.
 */
export function useBasketReconcile(
  basket: Pick<UseBasket, 'loadedFor' | 'reconcile'>,
  menu: Pick<UseMenu, 'menu' | 'settings' | 'status' | 'loadedVenueId'>,
  tableId: string | null,
  venueId: string | null,
  onChange: (change: BasketToast) => void,
): void {
  const { loadedFor, reconcile } = basket;
  const live =
    tableId !== null &&
    loadedFor === tableId &&
    menu.status === 'ok' &&
    menu.loadedVenueId === venueId;

  useEffect(() => {
    if (!live) return;
    for (const change of reconcile(menu.menu, menu.settings)) onChange(change);
  }, [live, reconcile, menu.menu, menu.settings, onChange]);
}
