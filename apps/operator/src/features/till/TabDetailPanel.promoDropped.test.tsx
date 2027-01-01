import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import { taxContextFrom } from './tabTotals';
import type * as TillData from './tillData';
import type * as Auth from '../../lib/auth';
import type * as AppRpc from '../../lib/appRpc';

// Cancelling items can make the server take the tab's promotion off. The total
// goes up with nobody having touched the discount, so the cashier is told why.

const h = vi.hoisted(() => ({ tabs: {} as Record<string, unknown>, rpc: vi.fn() }));

vi.mock('./tillData', async (orig) => ({
  ...(await orig<typeof TillData>()),
  tabDetailQuery: (id: string | null) => ({ queryKey: ['tab', id], queryFn: async () => h.tabs[id ?? ''], enabled: Boolean(id), staleTime: Infinity }),
}));
vi.mock('../../lib/appRpc', async (orig) => ({ ...(await orig<typeof AppRpc>()), appRpc: h.rpc }));
vi.mock('../../lib/auth', async (orig) => ({
  ...(await orig<typeof Auth>()),
  useAuth: () => ({ staff: { id: 's1', role: 'cashier' } }),
  usePermissions: () => ({ refund: false }),
}));
vi.mock('./useTaxContext', () => ({ useTaxContext: () => taxContextFrom([], false) }));
vi.mock('../loyalty/MemberAttach', async (orig) => ({ ...(await orig<object>()), MemberAttach: () => null }));

import { TabDetailPanel } from './TabDetailPanel';

const PROMO = { id: 'adj', kind: 'discount_amount', amount_iqd: 1000, reason_code: 'promotion', order_item_id: null };
const tab = (id: string, adjustments: object[]) => ({
  id,
  status: 'open',
  kind: 'cafe',
  label: id,
  opened_at: '2027-01-01T10:00:00Z',
  reservation_id: null,
  reservation: null,
  table: null,
  customer: null,
  court_iqd: 0,
  tab_adjustments: adjustments,
  payments: [],
  orders: [
    {
      id: `${id}-o`,
      status: 'sent',
      source: 'till',
      note: null,
      order_items: [
        { id: `${id}-line`, qty: 1, unit_price_iqd: 6000, line_total_iqd: 6000, voided: false, notes: null, menu_item: { name_en: `Latte ${id}`, name_ar: 'لاتيه', category_id: 'c' }, variant: null, order_item_modifiers: [] },
      ],
    },
  ],
});

const NOTICE = /promotion came off/i;
const notice = () => screen.queryByText(NOTICE);

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (id: string) => (
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <TabDetailPanel tabId={id} onClosedTab={vi.fn()} onSwitchTab={vi.fn()} />
      </LocaleProvider>
    </QueryClientProvider>
  );
  const view = render(ui('A'));
  return {
    go: async (id: string) => {
      view.rerender(ui(id));
      await screen.findByText(new RegExp(`Latte ${id}`));
    },
    reload: (id: string, adjustments: object[]) => {
      h.tabs[id] = tab(id, adjustments);
      return act(() => client.invalidateQueries({ queryKey: ['tab', id] }));
    },
  };
}

beforeEach(() => {
  h.rpc.mockReset();
  h.rpc.mockResolvedValue(null);
  h.tabs = { A: tab('A', [PROMO]), B: tab('B', []) };
});

describe('a promotion the server took off', () => {
  it('is said on the tab, and goes when a promotion is back', async () => {
    const { reload } = mount();
    await screen.findByText(/Latte A/);
    expect(notice()).toBeNull();
    await reload('A', []);
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    await reload('A', [PROMO]);
    await waitFor(() => expect(notice()).toBeNull());
  });

  it('is not said about another tab, and still is after coming back to a loaded tab', async () => {
    const { go, reload } = mount();
    await screen.findByText(/Latte A/);
    await go('B');
    expect(notice()).toBeNull();
    await go('A');
    expect(notice()).toBeNull();
    await reload('A', []);
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    await go('B');
    expect(notice()).toBeNull();
  });

  it('is not said twice when the Apply promotion press already answered', async () => {
    h.rpc.mockImplementation(async (name: string) => {
      if (name !== 'apply_best_promotion') return null;
      h.tabs.A = tab('A', []);
      return { promotionId: null, amountIqd: 0, refused: 'NO_ELIGIBLE_PROMOTION' };
    });
    mount();
    await screen.findByText(/Latte A/);
    await userEvent.click(screen.getByRole('button', { name: 'Promotion' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Apply promotion' }));
    expect(await screen.findByText(/No promotion applies/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/1,000/)).toBeNull());
    expect(notice()).toBeNull();
  });
});
