import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocaleProvider } from '../lib/i18n';

const printReceipt = vi.fn();
const printWithSystemDialog = vi.fn();
vi.mock('../lib/print', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  printReceipt: (job: unknown) => printReceipt(job),
  printWithSystemDialog: (html: unknown) => printWithSystemDialog(html),
}));

let electron = false;
vi.mock('../lib/mutate', () => ({ isElectron: () => electron }));

const { PrintStatus, usePrint } = await import('./PrintStatus');

function Harness() {
  const printer = usePrint('till_bill', () => '<p>receipt</p>');
  return (
    <LocaleProvider>
      <button type="button" onClick={() => void printer.print()}>
        go
      </button>
      <PrintStatus printer={printer} />
    </LocaleProvider>
  );
}

const COPIES = ['Customer', 'Venue'];
function TwoCopies() {
  const printer = usePrint('till_bill', () => null, 'document', COPIES);
  const pay = (n: number) => void printer.print((copy) => `<body>${copy} ${n}</body>`);
  return (
    <LocaleProvider>
      <button type="button" onClick={() => pay(1)}>
        pay 1
      </button>
      <button type="button" onClick={() => pay(2)}>
        pay 2
      </button>
      <PrintStatus printer={printer} />
    </LocaleProvider>
  );
}
const sent = () => printReceipt.mock.calls.map(([job]) => (job as { html: string }).html.replace(/<\/?body>/g, ''));

beforeEach(() => {
  electron = false;
  printReceipt.mockReset();
  printWithSystemDialog.mockReset();
});

describe('PrintStatus (F-30)', () => {
  it('a missing printer says so, and offers Print again and another printer', async () => {
    printReceipt.mockResolvedValue({ ok: false, reason: 'no-printer', detail: null });
    render(<Harness />);
    await userEvent.click(screen.getByText('go'));
    const status = await screen.findByTestId('print-status');
    expect(status.getAttribute('data-state')).toBe('no-printer');
    expect(status.textContent).toContain('no receipt printer is set up on this station');
    await userEvent.click(screen.getByTestId('print-elsewhere'));
    expect(printWithSystemDialog).toHaveBeenCalledWith('<p>receipt</p>');
    printReceipt.mockResolvedValue({ ok: true, via: 'printer' });
    await userEvent.click(screen.getByTestId('print-again'));
    expect(printReceipt).toHaveBeenLastCalledWith({ html: '<p>receipt</p>', what: 'till_bill', again: true, browser: 'page' });
    expect((await screen.findByTestId('print-status')).getAttribute('data-state')).toBe('printed');
  });

  it('a printed receipt still offers Print again, and no other printer', async () => {
    printReceipt.mockResolvedValue({ ok: true, via: 'printer' });
    render(<Harness />);
    await userEvent.click(screen.getByText('go'));
    expect((await screen.findByTestId('print-status')).textContent).toContain('Sent to the printer.');
    expect(screen.getByTestId('print-again')).toBeTruthy();
    expect(screen.queryByTestId('print-elsewhere')).toBeNull();
  });
});

describe('the two receipts of a payment', () => {
  it('sends the customer copy then the venue copy, and both again on Print again', async () => {
    electron = true;
    printReceipt.mockResolvedValue({ ok: true, via: 'printer' });
    render(<TwoCopies />);
    await userEvent.click(screen.getByText('pay 1'));
    await userEvent.click(await screen.findByTestId('print-again'));
    await waitFor(() => expect(sent()).toEqual(['Customer 1', 'Venue 1', 'Customer 1', 'Venue 1']));
  });

  it('when the second copy fails, Print again prints only that one', async () => {
    electron = true;
    printReceipt.mockResolvedValueOnce({ ok: true, via: 'printer' }).mockResolvedValueOnce({ ok: false, reason: 'failed', detail: null }).mockResolvedValue({ ok: true, via: 'printer' });
    render(<TwoCopies />);
    await userEvent.click(screen.getByText('pay 1'));
    await screen.findByTestId('print-elsewhere');
    await userEvent.click(screen.getByTestId('print-again'));
    await waitFor(() => expect(sent()).toEqual(['Customer 1', 'Venue 1', 'Venue 1']));
  });

  it('a new payment after a failure prints its own two', async () => {
    electron = true;
    printReceipt.mockResolvedValueOnce({ ok: false, reason: 'failed', detail: null }).mockResolvedValue({ ok: true, via: 'printer' });
    render(<TwoCopies />);
    await userEvent.click(screen.getByText('pay 1'));
    await screen.findByTestId('print-elsewhere');
    await userEvent.click(screen.getByText('pay 2'));
    await waitFor(() => expect(sent()).toEqual(['Customer 1', 'Customer 2', 'Venue 2']));
  });

  it('two payments close together do not mix their copies', async () => {
    electron = true;
    printReceipt.mockImplementation(() => new Promise((r) => setTimeout(() => r({ ok: true, via: 'printer' }), 5)));
    render(<TwoCopies />);
    await userEvent.click(screen.getByText('pay 1'));
    await userEvent.click(screen.getByText('pay 2'));
    await waitFor(() => expect(sent()).toEqual(['Customer 1', 'Venue 1', 'Customer 2', 'Venue 2']));
  });

  it('a browser gets one dialog with both', async () => {
    printReceipt.mockResolvedValue({ ok: true, via: 'dialog' });
    render(<TwoCopies />);
    await userEvent.click(screen.getByText('pay 1'));
    await waitFor(() => expect(printReceipt).toHaveBeenCalledTimes(1));
    expect(sent()[0]).toContain('Customer 1');
    expect(sent()[0]).toContain('Venue 1');
  });
});
