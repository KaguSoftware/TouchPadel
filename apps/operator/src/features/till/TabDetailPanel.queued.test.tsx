import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import { dispatchResult } from '../../lib/queueResults';
import { taxContextFrom } from './tabTotals';
import type * as TillData from './tillData';
import type * as Mutate from '../../lib/mutate';
import type * as Auth from '../../lib/auth';
import type { MutationResult } from '../../ipc/bridge';

// A payment, a void or a refund that waits on the station's queue keeps its mark
// when the cashier opens another tab and comes back. Kept inside the panel it was
// wiped by the switch: Cash and Card came back on the old due, and the guest
// could be charged twice.

const h = vi.hoisted(() => ({
  tabs: {} as Record<string, unknown>,
  queued: { queued: true, localId: 'L1', idempotencyKey: 'TILL1:tab.settle:S', result: null },
}));

vi.mock('./tillData', async (orig) => ({
  ...(await orig<typeof TillData>()),
  tabDetailQuery: (id: string | null) => ({ queryKey: ['tab', id], queryFn: async () => h.tabs[id ?? ''], enabled: Boolean(id) }),
}));
vi.mock('../../lib/mutate', async (orig) => ({ ...(await orig<typeof Mutate>()), mutate: async () => h.queued }));
vi.mock('../../lib/auth', async (orig) => ({
  ...(await orig<typeof Auth>()),
  useAuth: () => ({ staff: { id: 's1', role: 'cashier' } }),
  usePermissions: () => ({ refund: false }),
}));
vi.mock('./useTaxContext', () => ({ useTaxContext: () => taxContextFrom([], false) }));
vi.mock('../loyalty/MemberAttach', async (orig) => ({ ...(await orig<object>()), MemberAttach: () => null }));
vi.mock('./PaymentPane', () => ({
  PaymentPane: ({ onSettle }: { onSettle(method: 'card', amount: null, tendered: null): void }) => <button onClick={() => onSettle('card', null, null)}>take it</button>,
}));

import { TabDetailPanel } from './TabDetailPanel';
import { holdQueuedWrite, resetQueuedSettles } from '../desk/payment/queuedSettles';

const tab = (id: string, over: object = {}) => ({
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
  tab_adjustments: [],
  payments: [],
  orders: [
    {
      id: `${id}-o`,
      status: 'sent',
      source: 'till',
      note: null,
      order_items: [
        { id: `${id}-line`, qty: 1, unit_price_iqd: 6000, line_total_iqd: 6000, voided: false, notes: null, menu_item: { name_en: 'Latte', name_ar: 'لاتيه', category_id: 'c' }, variant: null, order_item_modifiers: [] },
      ],
    },
  ],
  ...over,
});

const answer = (localId: string, state: MutationResult['state']): MutationResult => ({
  localId,
  idempotencyKey: `TILL1:tab.settle:${localId}`,
  mutationType: 'tab.settle',
  state,
});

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
  return { go: (id: string) => view.rerender(ui(id)) };
}
const cash = () => screen.findByRole<HTMLButtonElement>('button', { name: 'Cash' });

beforeEach(() => {
  h.tabs = { A: tab('A'), B: tab('B') };
});
afterEach(() => resetQueuedSettles());

describe('a write waiting on the queue outlives a switch of tabs', () => {
  it('keeps Cash locked on the paid tab, leaves the other tab free, and lets go on the answer', async () => {
    const { go } = mount();
    await userEvent.click(await cash());
    await userEvent.click(await screen.findByText('take it'));
    await waitFor(async () => expect((await cash()).disabled).toBe(true));

    go('B');
    await screen.findAllByText(/B/);
    await waitFor(async () => expect((await cash()).disabled).toBe(false));
    go('A');
    await waitFor(async () => expect((await cash()).disabled).toBe(true));

    act(() => dispatchResult(answer('L1', 'acked'), { invalidateQueries: () => Promise.resolve() }));
    await waitFor(async () => expect((await cash()).disabled).toBe(false));
  });

  it('keeps a cancelled line marked as waiting', async () => {
    act(() => holdQueuedWrite('A-line', 'L3'));
    const { go } = mount();
    const mark = 'Void waiting to sync';
    expect(await screen.findByText(mark)).toBeTruthy();
    go('B');
    await waitFor(() => expect(screen.queryByText(mark)).toBeNull());
    go('A');
    expect(await screen.findByText(mark)).toBeTruthy();
  });

  it('keeps the waiting mark of a refund on its own tab', async () => {
    h.tabs.A = tab('A', { payments: [{ id: 'pay-A', method: 'cash', amount_iqd: 1000, refunds: [] }] });
    act(() => holdQueuedWrite('pay-A', 'L2'));
    const { go } = mount();
    const notice = /refund.*(saved|waiting|queue)/i;
    expect(await screen.findByText(notice)).toBeTruthy();
    go('B');
    await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
    go('A');
    expect(await screen.findByText(notice)).toBeTruthy();
  });
});
