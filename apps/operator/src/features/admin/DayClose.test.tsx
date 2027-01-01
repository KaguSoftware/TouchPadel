import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import { ToastProvider } from '../../components/toast';

// Day close's "Checklists not finished" (0165 app.checklist_day_state; plan
// §7.3): the daily lists with a line nobody ticked on the day being closed are
// a WARNING beside the steps. They never hold the close: with the tabs closed,
// the queue empty and the cash counted, "Close the day" stays open whatever
// the lists say, and a failed read of them only offers a retry.

const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
/** What the close's confirm answers: no, unless a test says yes. */
let confirmed = false;
vi.mock('../../components/ConfirmDialog', () => ({ useConfirm: () => vi.fn(async () => confirmed) }));
/** Whether a business day is open (fetchOpenDay): yes, unless a test says so. */
let dayIsOpen = true;
/** The open tabs the tabs read answers (supabase `.in`): none unless a test sets them. */
let openTabsData: unknown[] = [];
/** The day summary (v_day_close_summary, supabase `.maybeSingle`): none unless a test sets it. */
let summaryData: unknown = null;
vi.mock('../../lib/supabase', () => {
  // The open tabs (none), the day summary (none yet) and the adjustments (none).
  const from = () => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => Promise.resolve({ data: openTabsData, error: null });
    chain.maybeSingle = () => Promise.resolve({ data: summaryData, error: null });
    chain.order = () => Promise.resolve({ data: [], error: null });
    return chain;
  };
  return { supabase: { from }, supabaseUrl: '', supabaseAnonKey: '' };
});
vi.mock('../../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Yesterday's session, closed late: the lists are that day's, not today's.
  fetchOpenDay: vi.fn(async () => (dayIsOpen ? { id: 'ds1', status: 'open', business_date: '2026-09-24', opened_at: '2026-09-24T05:00:00Z', opening_float_iqd: 50000 } : null)),
}));
vi.mock('../../lib/auth', async (importOriginal) => {
  const actual = await importOriginal<{ permissionsFor: (role: string) => unknown }>();
  return { ...actual, usePermissions: () => actual.permissionsFor('manager') };
});
vi.mock('../../lib/appRpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appRpc: vi.fn(),
}));

import { AppRpcError, appRpc } from '../../lib/appRpc';
import { DayClose } from './DayClose';

const rpc = vi.mocked(appRpc);

const dayState = {
  business_date: '2026-09-24',
  lists: [
    { role: 'barista', slot: 'open', name_en: 'Bar opening', name_ar: 'افتتاح البار', total: 2, done: 2, open_items: [] },
    {
      role: 'barista',
      slot: 'close',
      name_en: 'Bar closing',
      name_ar: 'إغلاق البار',
      total: 5,
      done: 1,
      open_items: [
        { text_en: 'Wipe the counter', text_ar: 'امسح الكاونتر' },
        { text_en: 'Empty the bins', text_ar: 'أفرغ السلال' },
        { text_en: 'Clean the grinder', text_ar: 'نظّف المطحنة' },
        { text_en: 'Lock the fridge', text_ar: 'اقفل الثلاجة' },
      ],
    },
    { role: 'driver', slot: 'open', name_en: 'Driver opening', name_ar: 'افتتاح السائق', total: 3, done: 0, open_items: [{ text_en: 'Check the van', text_ar: 'افحص السيارة' }] },
  ],
};

let checklists: unknown;
/** app.till_shift_list (wave 5): none unless a test sets it. */
let shifts: unknown = { from: null, to: null, shifts: [], outside: [], cross_day: [] };
const calls: { fn: string; args: Record<string, unknown> }[] = [];
/** app.unpaid_played_bookings and app.day_close_online (open matches, 0265): nothing unless a test sets them. */
let unpaid: unknown[] = [];
let online: unknown = {};
/** app.desk_match_states for the unpaid match rows: no state (the label falls back) unless a test sets one. */
let matchStates: unknown = {};
/** app.open_day, app.close_day and app.reopen_day (0468): a test sets what each answers, or throws. */
let dayRpc: Record<string, () => unknown> = {};

function mount() {
  rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    calls.push({ fn, args: args ?? {} });
    if (fn === 'checklist_day_state') {
      if (checklists instanceof Error) throw checklists;
      return checklists;
    }
    if (fn === 'unpaid_played_bookings') return unpaid;
    if (fn === 'desk_match_states') return matchStates;
    if (fn === 'day_close_online') {
      if (online instanceof Error) throw online;
      return online;
    }
    // The shop and the hold reviews: nothing to show unless a test says so.
    if (fn === 'day_close_shop') return { day_session_id: 'ds1', business_date: '2026-09-24', sales_iqd: 0, by_method: {}, refunds_iqd: 0, net_iqd: 0, settled_sales: 0, open_sales: [], shifts: [] };
    if (fn === 'hold_reviews') return [];
    if (fn === 'till_shift_list') {
      if (shifts instanceof Error) throw shifts;
      return shifts;
    }
    const own = dayRpc[fn];
    if (own) return own();
    throw new Error(`unexpected ${fn}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <ToastProvider>
          <DayClose />
        </ToastProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

const closeButton = () => screen.getByRole('button', { name: 'Close the day' }) as HTMLButtonElement;

/** The close is four screens (check, cash, card, close): go past the check, type the count, go on twice, land on the one with the button. */
async function countTheCash() {
  if (!screen.queryByRole('button', { name: 'Close the day' })) {
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await userEvent.type(await screen.findByLabelText('Counted cash (IQD)'), '125000');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
  }
  await screen.findByRole('button', { name: 'Close the day' });
  // Re-read each time: the button is rendered anew once its disabled reason goes.
  await waitFor(() => expect(closeButton().disabled).toBe(false));
}

/** On the Close step, opens the cashier shifts pop-up; resolves to its body. */
async function openShifts() {
  const [first] = await screen.findAllByRole('button', { name: 'Open the cashier shifts' });
  await userEvent.click(first!);
  return screen.findByTestId('day-close-shifts');
}

/** Opens one of the right column's tiles; resolves to its dialog. */
async function openTile(testId: string) {
  await userEvent.click(await screen.findByTestId(testId));
  return screen.findByRole('dialog');
}

/** Closes the open dialog with Esc and waits for it to go. */
async function closeDialog() {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

beforeEach(() => {
  openTabsData = [];
  summaryData = null;
  rpc.mockReset();
  calls.length = 0;
  shifts = { from: null, to: null, shifts: [], outside: [], cross_day: [] };
  unpaid = [];
  online = {};
  matchStates = {};
  dayRpc = {};
  dayIsOpen = true;
  confirmed = false;
  navigate.mockReset();
});

describe('Day close ▸ Checklists not finished', () => {
  it('lists the unfinished lists of the day being closed, and the close stays open', async () => {
    checklists = dayState;
    mount();
    const dialog = await openTile('day-close-tile-checklists');
    const panel = within(dialog).getByTestId('day-close-checklists');
    expect(within(dialog).getByText('Checklists not finished')).toBeTruthy();
    expect(within(panel).getByText('2 open')).toBeTruthy();
    // The lead names the day being closed, never "today".
    expect(panel.textContent).not.toMatch(/today/i);
    const rows = within(panel).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('1 of 5 done');
    // Three open lines are named, the rest counted.
    expect(rows[0]!.textContent).toContain('Wipe the counter, Empty the bins, Clean the grinder');
    expect(rows[0]!.textContent).toContain('+1 more');
    expect(rows[1]!.textContent).toContain('Check the van');
    // Read for the open session's business date, not the calendar's.
    expect(calls.find((c) => c.fn === 'checklist_day_state')?.args).toEqual({ p_business_date: '2026-09-24' });

    await closeDialog();
    await countTheCash();
    // Still shown: a warning beside an open close, never a block.
    expect(screen.getByTestId('day-close-tile-checklists')).toBeTruthy();
  });

  it('shows only a retry when the lists cannot be read, and the close stays open', async () => {
    checklists = new AppRpcError('UNKNOWN', 'network down');
    mount();
    let panel = within(await openTile('day-close-tile-checklists')).getByTestId('day-close-checklists');
    expect(within(panel).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(panel).getByRole('button', { name: 'Try again' })).toBeTruthy();
    await closeDialog();
    await countTheCash();

    // The read comes back: the retry lists them.
    checklists = dayState;
    panel = within(await openTile('day-close-tile-checklists')).getByTestId('day-close-checklists');
    await userEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(screen.getByTestId('day-close-checklists')).getAllByRole('listitem')).toHaveLength(2));
  });

  it('names each copy and its person, and flags an overdue one without holding the close (0323)', async () => {
    checklists = {
      business_date: '2026-09-24',
      lists: [
        { role: null, slot: 'open', name_en: 'Deep clean', name_ar: 'تنظيف عميق', total: 1, done: 0, open_items: [{ text_en: 'Fridge', text_ar: 'الثلاجة' }], template_id: 't4', assignee_name: 'Bareq', due_at: '2026-09-24T06:00:00Z', overdue: true },
        { role: 'driver', slot: 'open', name_en: 'Driver opening', name_ar: 'افتتاح السائق', total: 3, done: 0, open_items: [{ text_en: 'Check the van', text_ar: 'افحص السيارة' }], template_id: 't2', assignee_name: null, due_at: null, overdue: false },
      ],
    };
    mount();
    const panel = within(await openTile('day-close-tile-checklists')).getByTestId('day-close-checklists');
    const rows = within(panel).getAllByRole('listitem');
    expect(rows[0]!.textContent).toContain('Deep clean');
    expect(rows[0]!.textContent).toContain('Bareq');
    expect(within(rows[0]!).getByText('Overdue')).toBeTruthy();
    expect(rows[1]!.textContent).toContain('Driver opening');
    expect(rows[1]!.textContent).toContain('Driver');
    expect(within(rows[1]!).queryByText('Overdue')).toBeNull();
    await closeDialog();
    await countTheCash();
  });

  it('shows nothing when every list is finished', async () => {
    checklists = { business_date: '2026-09-24', lists: [dayState.lists[0]] };
    mount();
    await countTheCash();
    await waitFor(() => expect(calls.some((c) => c.fn === 'checklist_day_state')).toBe(true));
    expect(screen.queryByTestId('day-close-tile-checklists')).toBeNull();
  });
});

// Till shifts (wave5-addendum-2026-09-25 §5.2, V10): a step of their own, a
// WARNING and never a block. An open shift says what closing the day does to
// it; the close stays open once the cash is counted.
describe('Day close ▸ Till shifts', () => {
  const shift = (over: Record<string, unknown>) => ({
    id: 's1', day_session_id: 'ds1', business_date: '2026-09-24', station_id: 'TILL-01', staff_id: 'maha', staff_name: 'Maha',
    opened_at: '2026-09-24T06:00:00Z', closed_at: '2026-09-24T13:00:00Z', closed_via: 'own_pin', closed_by_name: 'Maha',
    authorized_by_name: 'Maha', opening_float_iqd: 100000, handover_difference_iqd: null, cash_payments_iqd: 250000,
    cash_refunds_iqd: 0, cash_expected_iqd: 350000, cash_counted_iqd: 345000, cash_variance_iqd: -5000,
    card_payments_iqd: 80000, card_refunds_iqd: 0, payment_count: 12, refund_count: 0, drawer_open_count: 1,
    open_note: null, close_note: null, ...over,
  });

  it('lists each shift with its difference, the money outside a shift and the cross-day refunds, and the close stays open', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    shifts = {
      from: '2026-09-24',
      to: '2026-09-24',
      shifts: [
        shift({}),
        shift({ id: 's2', staff_id: 'ali', staff_name: 'Ali', opened_at: '2026-09-24T13:05:00Z', closed_at: null, closed_via: null, cash_counted_iqd: null, cash_variance_iqd: null, handover_difference_iqd: 5000 }),
      ],
      outside: [{ day_session_id: 'ds1', business_date: '2026-09-24', station_id: 'TILL-01', cash_payments_iqd: 20000, cash_refunds_iqd: 0, card_payments_iqd: 0, card_refunds_iqd: 0, payment_count: 1, refund_count: 0 }],
      cross_day: [{ day_session_id: 'ds1', business_date: '2026-09-24', earlier_days_cash_refunds_iqd: 30000, earlier_days_card_refunds_iqd: 0, later_cash_refunds_iqd: 0, later_card_refunds_iqd: 0 }],
    };
    mount();
    await countTheCash();
    // On the step: the short shift and the open one under "Check before you close", the
    // outside-a-shift station and the cross-day refunds under "For the record".
    // Names and stations are isolated for bidi; read the words without the marks.
    const plain = (el: Element) => (el.textContent ?? '').replace(/[\u2066-\u2069]/g, '');
    const check = await screen.findByTestId('day-close-group-check');
    await waitFor(() => expect(plain(check)).toContain('Maha’s shift short by 5,000 IQD'));
    expect(plain(check)).toContain('Ali’s shift is still open');
    const record = screen.getByTestId('day-close-group-record');
    expect(within(record).getByTestId('day-close-record-outside').textContent).toContain('1 station took money outside a shift');
    expect(record.textContent).toContain('Refunds made on this day for earlier days’ payments: 30,000 IQD in cash');
    // Nothing about shifts holds the close.
    expect(screen.queryByTestId('day-close-group-holds')).toBeNull();

    const step = await openShifts();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Cashier shifts')).toBeTruthy();
    expect(within(dialog).getByText('1 still open')).toBeTruthy();
    // The difference as a sign word, the open one as open.
    expect(within(step).getByText('Short by 5,000 IQD')).toBeTruthy();
    expect(within(step).getByText('Open')).toBeTruthy();
    expect(step.textContent).toContain('Closing the day ends an open shift without a count');
    expect(step.textContent).toContain('Taken outside a shift');
    // The cross-day refunds are the pop-up's footer note.
    expect(dialog.textContent).toContain('Refunds made on this day for earlier days’ payments: 30,000 IQD in cash');
    // Read with no dates: the open day's, narrowed to the session on screen.
    expect(calls.find((c) => c.fn === 'till_shift_list')?.args).toEqual({ p_from: null, p_to: null, p_station_id: null, p_staff_id: null });

    await closeDialog();
    await countTheCash();
    // Still listed: a warning beside an open close.
    expect(screen.getByTestId('day-close-group-check')).toBeTruthy();
  });

  // C-31, R27, R71 (coaching operator.md §5.18.1): a day whose refunds are
  // dated by their till shift counts the earlier days' refunds in its cash.
  it('on a day dated by its till shifts, the cross-day refunds count in the expected cash', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    shifts = {
      from: '2026-09-24',
      to: '2026-09-24',
      shifts: [],
      outside: [],
      cross_day: [{ day_session_id: 'ds1', business_date: '2026-09-24', earlier_days_cash_refunds_iqd: 30000, earlier_days_card_refunds_iqd: 0, later_cash_refunds_iqd: 0, later_card_refunds_iqd: 0 }],
    };
    online = { refunds_dated_by_shift: true };
    mount();
    await countTheCash();
    const step = await screen.findByTestId('day-close-group-record');
    await waitFor(() => expect(step.textContent).toContain('They count in this day’s expected cash.'));
    expect(step.textContent).toContain('Refunds made on this day for earlier days’ payments: 30,000 IQD in cash');
    expect(step.textContent).not.toContain('leaves them out');
  });

  it('on a day closed before that rule, or an older server, the old sentence stays', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    shifts = {
      from: '2026-09-24',
      to: '2026-09-24',
      shifts: [],
      outside: [],
      cross_day: [{ day_session_id: 'ds1', business_date: '2026-09-24', earlier_days_cash_refunds_iqd: 30000, earlier_days_card_refunds_iqd: 0, later_cash_refunds_iqd: 0, later_card_refunds_iqd: 0 }],
    };
    online = { refunds_dated_by_shift: false };
    mount();
    await countTheCash();
    await waitFor(() => expect(calls.some((c) => c.fn === 'day_close_online')).toBe(true));
    const step = await screen.findByTestId('day-close-group-record');
    await waitFor(() => expect(calls.some((c) => c.fn === 'day_close_online')).toBe(true));
    expect(step.textContent).toContain('The day’s expected cash leaves them out.');
    expect(step.textContent).not.toContain('They count in');
  });

  it('shows a retry when the shifts cannot be read, and the close stays open', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    shifts = new AppRpcError('UNKNOWN', 'network down');
    mount();
    await countTheCash();
    const row = await screen.findByTestId('day-close-check-shifts-error');
    expect(row.textContent).toContain('Cashier shifts could not be read');
    expect(within(row).getByRole('button', { name: 'Try again' })).toBeTruthy();
    await countTheCash();
  });

  it('says so plainly when there were no shifts', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    mount();
    await countTheCash();
    expect(await screen.findByText('No shifts')).toBeTruthy();
    expect(screen.queryByTestId('day-close-shifts')).toBeNull();
    await countTheCash();
  });
});

// Open matches (operator.md §5.18): "Money outside the drawer" is information
// only, hidden when every figure is zero; a played-not-paid match booking
// lists the seats still owing.
describe('Day close ▸ Money outside the drawer', () => {
  it('shows the day’s online money and open-match figures, and the close stays open', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    online = {
      day_session_id: 'ds1',
      business_date: '2026-09-24',
      deposits: { received_iqd: 45000, received_count: 3, refunded_iqd: 0, refunded_count: 0, forfeited_iqd: 0, forfeited_count: 0, refunds_waiting_iqd: 0, refunds_waiting_count: 0 },
      tickets_here: { forfeited_iqd: 10000, forfeited_count: 1, restored_count: 0, cashouts_iqd: 0, cashouts_count: 0 },
      tickets_chain: { sold_iqd: 0, sold_tickets: 0, purchases: 0, refunded_iqd: 0, refunded_tickets: 0, refunds_waiting_iqd: 0, refunds_waiting_count: 0, liability_iqd: 0, liability_tickets: 0 },
      matches: { bookings: 2, price_iqd: 120000, desk_paid_iqd: 90000, written_off_iqd: 30000, owed_iqd: 0, called_off: 0, no_show_seats: 1 },
      sandbox_excluded: { deposits: 0, tickets: 0 },
    };
    mount();
    const dialog = await openTile('day-close-tile-online');
    const card = within(dialog).getByTestId('day-close-online');
    // The dialog's header names the card.
    expect(within(dialog).getByRole('heading', { name: 'Money outside the drawer' })).toBeTruthy();
    expect(within(card).getByText('Online deposits, this branch')).toBeTruthy();
    expect(within(card).getByText('45,000 IQD')).toBeTruthy();
    expect(within(card).getByText('Lost at this branch (revenue)')).toBeTruthy();
    expect(within(card).getByText('Open-match bookings today')).toBeTruthy();
    expect(within(card).getByText('30,000 IQD')).toBeTruthy();
    // Nothing chain-wide moved and no test payment was left out: those groups are not drawn.
    expect(within(card).queryByText('Match tickets, all branches')).toBeNull();
    expect(within(card).queryByText('Test payments left out')).toBeNull();
    expect(calls.find((c) => c.fn === 'day_close_online')?.args).toEqual({ p_day_session_id: 'ds1' });
    await closeDialog();
    await countTheCash();
  });

  // Coaching (coaching operator.md §5.18.1): information only, never in the cash count.
  it('shows the day’s lesson money as its own group, and the close stays open', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    online = {
      day_session_id: 'ds1',
      business_date: '2026-09-24',
      deposits: { received_iqd: 0 },
      matches: { bookings: 0 },
      lessons: {
        desk_paid_iqd: 60000,
        desk_paid_count: 2,
        desk_refunded_iqd: 30000,
        online_received_iqd: 40000,
        online_received_count: 1,
        online_refunded_iqd: 0,
        online_refunded_count: 0,
        online_refunds_waiting_iqd: 0,
        online_refunds_waiting_count: 0,
        refunds_due_desk_iqd: 0,
        refunds_due_desk_count: 0,
        kept_iqd: 0,
        kept_count: 0,
        lessons: 3,
        owed_iqd: 0,
        owed_count: 0,
        owed_to_coaches_iqd: 54000,
      },
      refunds_dated_by_shift: true,
    };
    mount();
    // Only lessons moved: the lessons tile, not the online one.
    expect(screen.queryByTestId('day-close-tile-online')).toBeNull();
    const group = within(await openTile('day-close-tile-lessons')).getByTestId('day-close-online-lessons');
    expect(within(group).getByText('Lessons today')).toBeTruthy();
    expect(within(group).getByText('Paid at the desk (in the drawer)')).toBeTruthy();
    expect(within(group).getByText('60,000 IQD')).toBeTruthy();
    expect(within(group).getByText('Refunded at the desk today, whatever day it was paid (out of the drawer)')).toBeTruthy();
    expect(within(group).getByText('30,000 IQD')).toBeTruthy();
    expect(within(group).getByText("Owed to coaches for today's lessons (paid outside the cashier)")).toBeTruthy();
    expect(within(group).getByText('54,000 IQD')).toBeTruthy();
    // Nothing of the matches or deposits moved: only the lessons group is drawn.
    expect(screen.queryByTestId('day-close-online-matches')).toBeNull();
    await closeDialog();
    await countTheCash();
  });

  it('is not drawn when every figure is zero, nor on a server without the read', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    online = { deposits: { received_iqd: 0 }, matches: { bookings: 0 } };
    mount();
    await countTheCash();
    await waitFor(() => expect(calls.some((c) => c.fn === 'day_close_online')).toBe(true));
    expect(screen.queryByTestId('day-close-tile-online')).toBeNull();
  });

  it('a match booking played and not paid reads Open match and lists its owing seats', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    unpaid = [
      {
        reservation_id: 'r1',
        guest_name: 'Open match',
        status: 'completed',
        start_at: '2026-09-24T17:00:00Z',
        end_at: '2026-09-24T18:30:00Z',
        court_name_en: 'Court 1',
        court_name_ar: 'ملعب 1',
        price_iqd: 40000,
        remaining_iqd: 20000,
        live_tab_id: null,
        match_id: 'm1',
        owed_by_seats_iqd: 20000,
        delta_owed_iqd: 0,
        seats_owing: [
          { seat_no: 4, label: 'Omar Khalid', owed_iqd: 10000 },
          { seat_no: 2, label: 'Ali Hasan', owed_iqd: 10000 },
        ],
      },
    ];
    mount();
    await openTile('day-close-tile-unpaid');
    expect(await screen.findByText('Open match')).toBeTruthy();
    const seats = await screen.findAllByText(/^Seat \d · .+ · 10,000 IQD$/);
    expect(seats.map((el) => el.textContent?.replace(/[\u2066-\u2069]/g, ''))).toEqual(['Seat 2 · Ali Hasan · 10,000 IQD', 'Seat 4 · Omar Khalid · 10,000 IQD']);
    await closeDialog();
    await countTheCash();
  });

  it("a match row names the match by its desk state's label: Open match · {organiser}", async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    unpaid = [
      {
        reservation_id: 'r1',
        guest_name: 'Open match',
        status: 'completed',
        start_at: '2026-09-24T17:00:00Z',
        end_at: '2026-09-24T18:30:00Z',
        court_name_en: 'Court 1',
        court_name_ar: 'ملعب 1',
        price_iqd: 40000,
        remaining_iqd: 10000,
        live_tab_id: null,
        match_id: 'm1',
        owed_by_seats_iqd: 10000,
        delta_owed_iqd: 0,
        seats_owing: [{ seat_no: 2, label: 'Ali Hasan', owed_iqd: 10000 }],
      },
    ];
    matchStates = { r1: { match_id: 'm1', status: 'played', category: 'open', label: 'Sara Karim', open_seats: 0 } };
    mount();
    await openTile('day-close-tile-unpaid');
    expect(await screen.findByText((text) => text.replace(/[⁦-⁩]/g, '') === 'Open match · Sara Karim')).toBeTruthy();
    expect(calls.find((c) => c.fn === 'desk_match_states')?.args).toEqual({ p_reservation_ids: ['r1'] });
    await closeDialog();
    await countTheCash();
  });
});

describe('Day close ▸ the four screens', () => {
  it('opens on the check, holds the way on until the cash is counted, and keeps the count when going back', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    mount();
    // The check: nothing open and nothing waiting, and never held here.
    expect(await screen.findByTestId('day-close-checks-clear')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Counted cash (IQD)');
    const next = screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    // Blind count: no expected amount and no difference before the close.
    expect(screen.queryByText(/Over by|Short by|Expected/)).toBeNull();
    await userEvent.type(screen.getByLabelText('Counted cash (IQD)'), '125000');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    // Card screen, then the close screen listing both figures.
    expect(await screen.findByLabelText('Card terminal total (IQD)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect((await screen.findByTestId('day-close-record-cash')).textContent).toContain('Cash counted: 125,000 IQD');
    expect(screen.getByTestId('day-close-check-card').textContent).toContain('Card terminal not entered');
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    // The count is still in the field.
    expect(await screen.findByDisplayValue(/125/)).toBeTruthy();
  });
});

// The check (Majed 2026-12-07): the open tabs are a line of counts on the
// first screen; the list itself opens in a dialog, one line a tab, with a
// search and a kind filter. The close stays held while any tab is open.
describe('Day close ▸ open tabs review', () => {
  const tabs = [
    { id: 't1', status: 'open', label: null, reservation_id: 'r1', table: null, reservation: { guest_id: 'g1', guest_name: 'Hassan Ali' } },
    { id: 't2', status: 'open', label: null, reservation_id: null, table: { table_number: '4' }, reservation: null },
    { id: 't3', status: 'awaiting_payment', label: '#10', reservation_id: null, table: null, reservation: null },
  ];

  it('counts the tabs by kind on the check, lists them in a dialog, filters them, and holds the close', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    openTabsData = tabs;
    mount();
    // The count is isolated (countPhrase), so match without the isolate marks.
    expect(await screen.findByText((text) => text.replace(/[\u2066-\u2069]/g, '') === '3 tabs still open')).toBeTruthy();
    expect(Array.from(screen.getByTestId('day-close-tab-kinds').children, (c) => c.textContent)).toEqual(['Bookings 1 · Café tables 1', 'Other tabs 1']);

    await userEvent.click(screen.getByRole('button', { name: 'Review open tabs' }));
    const dialog = await screen.findByRole('dialog');
    // The green table: a header row, then one row a tab.
    const rows = () => within(within(dialog).getByTestId('day-close-open-tabs')).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(3);
    // Each row's actions sit behind one three-dot menu: a booking's bill also
    // opens its booking; every tab opens at the café cashier.
    expect(within(dialog).getAllByRole('button', { name: /^More actions for / })).toHaveLength(3);
    await userEvent.click(within(dialog).getByRole('button', { name: 'More actions for Hassan Ali' }));
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Open booking', 'Open at the café cashier']);
    // Esc closes the menu, not the dialog behind it.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getByRole('dialog')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'More actions for Table 4' }));
    menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Open at the café cashier']);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    await userEvent.type(within(dialog).getByRole('searchbox'), 'hass');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await userEvent.clear(within(dialog).getByRole('searchbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Café tables 1' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.textContent).toContain('Table 4');
    await closeDialog();

    // The cash can still be counted; the close stays held by the open tabs.
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.type(await screen.findByLabelText('Counted cash (IQD)'), '125000');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(closeButton().disabled).toBe(true));
  });
});

// The right column as tiles (Majed 2026-12-07): the day record's figures open
// the audit log, and the adjustments open in a dialog.
describe('Day close ▸ the day record', () => {
  it('shows the figures as headline cards, the PIN holders on the adjustments card, and opens the adjustments in a dialog', async () => {
    checklists = { business_date: '2026-09-24', lists: [] };
    summaryData = {
      day_session_id: 'ds1', business_date: '2026-09-24', status: 'open', opening_float_iqd: 50000, cash_payments_iqd: 0, card_payments_iqd: 0,
      discounts_iqd: 15000, adjustment_count: 2, authorizer_names: ['Sara'], voided_lines_iqd: 0, voided_line_count: 0,
      refunds_iqd: 0, refund_count: 0, waste_cost_iqd: 2500, desk_cash_iqd: null, desk_card_iqd: null,
    };
    mount();
    const discounts = await screen.findByTestId('day-close-tile-discounts');
    expect(discounts.textContent).toContain('15,000');
    expect(discounts.textContent).toContain('2 recorded');
    // Refunds and waste share a tile.
    expect(screen.getByTestId('day-close-tile-refunds').textContent).toContain('2,500');
    // The adjustments are the fourth card, with who entered the PINs on it.
    const adjustments = screen.getByTestId('day-close-open-adjustments');
    expect(adjustments.textContent).toContain('PIN adjustments');
    expect(adjustments.textContent).toContain('Sara');
    // No warning and no money outside the drawer: those rows are not drawn.
    await waitFor(() => expect(calls.some((c) => c.fn === 'day_close_shop')).toBe(true));
    expect(screen.queryByTestId('day-close-attention')).toBeNull();
    expect(screen.queryByTestId('day-close-other-money')).toBeNull();

    await userEvent.click(screen.getByTestId('day-close-open-adjustments'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('No discounts or price overrides this business day.')).toBeTruthy();
  });
});

// 0468: a day already closed used to answer "Open the day" with nothing at all,
// and every sale was refused until the next date.
describe('Day close ▸ a day that is already closed', () => {
  const alreadyClosed = () => {
    throw new AppRpcError('DAY_ALREADY_CLOSED', 'DAY_ALREADY_CLOSED', '2026-09-25T01:00:00Z', '2026-09-24');
  };

  async function reasonAndPin(reason = 'Closed by mistake') {
    await userEvent.type(await screen.findByLabelText(/Why is it reopened/), reason);
    await userEvent.click(screen.getByRole('button', { name: 'Reopen the day' }));
    await userEvent.type(await screen.findByLabelText(/PIN/), '380517');
    await userEvent.click(screen.getByRole('button', { name: 'Authorise' }));
  }

  it('says so, with when the next day opens, and reopens it with a reason and a PIN', async () => {
    dayIsOpen = false;
    dayRpc = {
      open_day: alreadyClosed,
      reopen_day: () => {
        dayIsOpen = true;
        return { duplicate: false, day_session_id: 'ds1', business_date: '2026-09-24' };
      },
    };
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Open the day' }));
    const message = await screen.findByTestId('day-already-closed');
    expect(message.textContent).toMatch(/is already closed/);
    expect(message.textContent).toMatch(/0?4:00/); // 01:00Z at the branch

    await userEvent.click(within(message).getByRole('button', { name: 'Reopen this day' }));
    // No reason, no PIN prompt.
    await userEvent.click(await screen.findByRole('button', { name: 'Reopen the day' }));
    expect(screen.getByText('A reason is required.')).toBeTruthy();
    await reasonAndPin();

    await waitFor(() => expect(calls.find((c) => c.fn === 'reopen_day')?.args).toMatchObject({ p_pin: '380517', p_reason: 'Closed by mistake' }));
    // The day is open again: its close steps are back, and the message is gone.
    expect(await screen.findByTestId('day-close-check-tabs')).toBeTruthy();
    expect(screen.queryByTestId('day-already-closed')).toBeNull();
  });

  it('offers it right after the close, and starts the count afresh', async () => {
    confirmed = true;
    checklists = { business_date: '2026-09-24', lists: [] };
    dayRpc = {
      close_day: () => {
        dayIsOpen = false;
        return { day_session_id: 'ds1', business_date: '2026-09-24', cash_expected_iqd: 125000, cash_counted_iqd: 125000, cash_variance_iqd: 0, card_expected_iqd: 0, card_terminal_batch_iqd: null };
      },
      main_cash_day_boxes: () => ({ day_session_id: 'ds1', business_date: '2026-09-24', status: 'closed', opening_float_iqd: 50000, boxes: [] }),
      reopen_day: () => {
        dayIsOpen = true;
        return { duplicate: false, day_session_id: 'ds1', business_date: '2026-09-24' };
      },
    };
    mount();
    await countTheCash();
    await userEvent.click(closeButton());
    await userEvent.click(await screen.findByRole('button', { name: 'Reopen this day' }));
    await reasonAndPin();
    await userEvent.click(await screen.findByRole('button', { name: 'Next' }));
    expect(((await screen.findByLabelText('Counted cash (IQD)')) as HTMLInputElement).value).toBe('');
  });

  it('a wrong PIN stays on the PIN prompt; cash already in the safe points to the Safe page', async () => {
    dayIsOpen = false;
    let refusal = 'PIN_INVALID';
    dayRpc = {
      open_day: alreadyClosed,
      reopen_day: () => {
        throw new AppRpcError(refusal, refusal);
      },
    };
    mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Open the day' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reopen this day' }));
    await reasonAndPin();
    expect(await screen.findByText(/Incorrect PIN|PIN.*(incorrect|wrong|not)/i)).toBeTruthy();

    refusal = 'DAY_CASH_HANDED_IN';
    await userEvent.type(screen.getByLabelText(/PIN/), '380517');
    await userEvent.click(screen.getByRole('button', { name: 'Authorise' }));
    expect(await screen.findByText(/cash is already in the safe/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open the Safe page' }));
    expect(navigate).toHaveBeenCalledWith({ href: '/safe' });
  });
});
