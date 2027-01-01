import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import type * as AuthModule from '../../lib/auth';

// New order > Delivery (0479): who, where and which driver, and the bill opens with them on it.

const calls: { fn: string; args: Record<string, unknown> }[] = [];
let drivers = [{ staff_id: 'd1', name: 'Karrar' }];
let role = 'cashier';
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../lib/mutate', () => ({ mutate: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => {
  const mod = await importOriginal<typeof AuthModule>();
  return { ...mod, useAuth: () => ({ staff: { role } }) };
});
vi.mock('../desk/customers/deskAccount', () => ({ deskAccountInput: () => null, useDeskAccount: () => vi.fn(), useToastIfMounted: () => null }));
vi.mock('../../lib/appRpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appRpc: vi.fn(async (fn: string, args: Record<string, unknown> = {}) => {
    calls.push({ fn, args });
    return fn === 'delivery_drivers' ? { drivers } : { tab_id: 'tab-9' };
  }),
}));

import { NewTabDialog } from './NewTabDialog';

function open(props: Partial<Parameters<typeof NewTabDialog>[0]> = {}) {
  const onOpened = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LocaleProvider>
        <NewTabDialog onClose={vi.fn()} onOpened={onOpened} {...props} />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return onOpened;
}

beforeEach(() => {
  calls.length = 0;
  drivers = [{ staff_id: 'd1', name: 'Karrar' }];
  role = 'cashier';
});

describe('New order > Delivery', () => {
  it('opens the bill with the address, the only driver already picked', async () => {
    const user = userEvent.setup();
    const onOpened = open();
    await user.click(screen.getByTestId('new-order.type-delivery'));
    const start = screen.getByTestId('new-order.submit') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    await waitFor(() => expect(within(screen.getByTestId('delivery.driver')).getByText('Karrar')).toBeTruthy());
    await user.type(screen.getByTestId('delivery.name'), 'Zainab');
    await user.type(screen.getByTestId('delivery.phone'), '07700000000');
    await user.type(screen.getByTestId('delivery.address'), 'Street 62, house 4');
    await waitFor(() => expect(start.disabled).toBe(false));
    await user.click(start);
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith('tab-9'));
    expect(calls.filter((c) => c.fn === 'delivery_open')).toHaveLength(1);
    expect(calls.find((c) => c.fn === 'delivery_open')!.args).toMatchObject({
      p_driver_id: 'd1', p_customer_name: 'Zainab', p_phone: '07700000000', p_address: 'Street 62, house 4', p_note: null,
    });
  });

  it('says so when the branch has no driver', async () => {
    const user = userEvent.setup();
    drivers = [];
    open();
    await user.click(screen.getByTestId('new-order.type-delivery'));
    expect(await screen.findByText(/No drivers at this branch/)).toBeTruthy();
  });

  it('is not offered on a table', () => {
    open({ table: { id: 't1', tableNumber: '4' } });
    expect(screen.queryByTestId('new-order.type-delivery')).toBeNull();
  });
});
