import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import { taxContextFrom } from './tabTotals';
import type * as TillData from './tillData';
import type * as Auth from '../../lib/auth';
import type * as AppRpc from '../../lib/appRpc';
import type * as Mutate from '../../lib/mutate';

// Every café payment prints two receipts by itself, the customer's and the venue's.

const h = vi.hoisted(() => ({ tabs: {} as Record<string, unknown>, rpc: vi.fn(), print: vi.fn(), electron: true, outcome: {} as Record<string, unknown>, settle: vi.fn() }));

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
vi.mock('../../lib/mutate', async (orig) => ({
  ...(await orig<typeof Mutate>()),
  isElectron: () => h.electron,
  mutate: async () => {
    h.settle();
    return h.outcome;
  },
}));
vi.mock('../../ipc/bridge', async (orig) => {
  const real = await orig<{ touch: object }>();
  return { ...real, touch: { ...real.touch, print: (job: unknown) => h.print(job) } };
});
vi.mock('./PaymentPane', () => ({
  PaymentPane: ({ onSettle }: { onSettle(method: 'card', amount: number | null, tendered: null): void }) => (
    <>
      <button onClick={() => onSettle('card', null, null)}>take all</button>
      <button onClick={() => onSettle('card', 2000, null)}>take part</button>
    </>
  ),
}));
vi.mock('./useTaxContext', () => ({ useTaxContext: () => taxContextFrom([], false) }));
vi.mock('../loyalty/MemberAttach', async (orig) => ({ ...(await orig<object>()), MemberAttach: () => null }));

import { TabDetailPanel } from './TabDetailPanel';
import { resetQueuedSettles } from '../desk/payment/queuedSettles';

const tab = (id: string, payments: object[], status = 'open') => ({
  id,
  status,
  kind: 'cafe',
  label: id,
  opened_at: '2027-01-01T10:00:00Z',
  reservation_id: null,
  reservation: null,
  table: null,
  customer: null,
  court_iqd: 0,
  tab_adjustments: [],
  payments,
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

const paid = (amount: number) => ({ id: 'p1', method: 'card', amount_iqd: amount, refunds: [] });
const printed = () => h.print.mock.calls.map(([job]) => (job as { data: { html: string } }).data.html);

async function pay(press: 'take all' | 'take part') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LocaleProvider>
        <TabDetailPanel tabId="A" onClosedTab={vi.fn()} onSwitchTab={vi.fn()} />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Card' }));
  await userEvent.click(await screen.findByText(press));
}

beforeEach(() => {
  h.electron = true;
  h.rpc.mockReset();
  h.rpc.mockResolvedValue(null);
  h.settle.mockReset();
  h.print.mockReset();
  h.print.mockResolvedValue({ ok: true });
  h.tabs = { A: tab('A', []) };
  h.outcome = { queued: false, localId: 'L1', idempotencyKey: 'k', result: { status: 'settled', change_iqd: null } };
});
afterEach(() => resetQueuedSettles());

describe('the receipts of a café payment', () => {
  it('prints the customer copy, then the venue copy, from the tab as the server now has it', async () => {
    h.settle.mockImplementation(() => (h.tabs.A = tab('A', [paid(6000)], 'settled')));
    await pay('take all');
    await waitFor(() => expect(h.print).toHaveBeenCalledTimes(2));
    expect(printed()[0]).toContain('Customer copy');
    expect(printed()[1]).toContain('Venue copy');
    for (const html of printed()) {
      expect(html).toContain('Latte A');
      expect(html.match(/−6,000/g)).toHaveLength(1);
      expect(html).not.toContain('Still to pay');
    }
    expect((await screen.findByTestId('print-status')).getAttribute('data-state')).toBe('printed');
  });

  it('a part payment prints too, with what is still to pay', async () => {
    h.outcome = { ...h.outcome, result: { status: 'open', change_iqd: null } };
    h.settle.mockImplementation(() => (h.tabs.A = tab('A', [paid(2000)])));
    await pay('take part');
    await waitFor(() => expect(h.print).toHaveBeenCalledTimes(2));
    expect(printed()[0]).toContain('Still to pay');
    expect(printed()[0]).toContain('4,000');
  });

  it('a payment on the queue prints as paid, and says it waits for the connection', async () => {
    h.outcome = { queued: true, localId: 'L1', idempotencyKey: 'k', result: null };
    await pay('take all');
    await waitFor(() => expect(h.print).toHaveBeenCalledTimes(2));
    expect(printed()[0]).toContain('Payment saved on this station');
    expect(printed()[0]).toContain('−6,000');
  });

  it('prints nothing by itself in a plain browser', async () => {
    h.electron = false;
    await pay('take all');
    await waitFor(() => expect(h.settle).toHaveBeenCalled());
    await screen.findAllByText(/Latte A/);
    expect(h.print).not.toHaveBeenCalled();
  });
});
