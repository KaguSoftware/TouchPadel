import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../../lib/i18n';

// Coach pay at /reports/coaches (coaching operator.md §5.16, §5.21): the list
// of a month's statements and the statement dialog, against the shapes
// COACHING_SHAPES names, with app RPCs mocked at appRpc so what each action
// SENDS is what is asserted.

const navigate = vi.fn();
const search: { current: Record<string, unknown> } = { current: {} };
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search.current,
}));
vi.mock('../../../lib/supabase', () => ({ supabase: {}, supabaseUrl: '', supabaseAnonKey: '' }));
vi.mock('../../../lib/appRpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appRpc: vi.fn(),
}));
vi.mock('../../../lib/idem', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deviceId: () => 'DESK-1',
}));
const toast = { ok: vi.fn(), err: vi.fn(), info: vi.fn() };
vi.mock('../../../components/toast', () => ({ useToast: () => toast }));
const venue = { branchId: 'venue-a' as string | null };
vi.mock('../../../lib/venue', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useVenue: () => ({
    venues: [],
    branchId: venue.branchId,
    current: null,
    stationBranchId: null,
    canSwitch: false,
    setBranch: () => undefined,
  }),
}));
// The rail branch's zone (OP-18): the dialog's dates follow it.
const venueTz = { current: 'Asia/Baghdad' };
vi.mock('../../../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchVenueSettings: async () => ({
    timezone: venueTz.current,
    opening_hours: {},
    closed_dates: [],
  }),
}));
const role = { current: 'manager' };
vi.mock('../../../lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuth: () => ({ staff: { role: role.current } }),
}));

import { AppRpcError, appRpc } from '../../../lib/appRpc';
import { CoachStatementsScreen } from './CoachStatements';

const rpc = vi.mocked(appRpc);
const plain = (s: string | null | undefined) => (s ?? '').replace(/[⁦-⁩‎‏]/g, '');

function statement(over: Record<string, unknown> = {}) {
  return {
    statement_id: 's1',
    coach_id: 'c1',
    coach_name_en: 'Sara',
    coach_name_ar: 'سارة',
    venue_id: 'venue-a',
    venue_name_en: 'Mansour',
    venue_name_ar: 'المنصور',
    month: '2026-09-01',
    status: 'draft',
    lessons_count: 4,
    collected_iqd: 200000,
    court_share_iqd: 40000,
    coach_iqd: 96000,
    adjustments_iqd: 0,
    total_iqd: 96000,
    payable_iqd: 96000,
    drafted_at: '2026-10-01T00:05:00Z',
    refreshed_at: null,
    approved_at: null,
    approved_by_name: null,
    paid_at: null,
    paid_by_name: null,
    paid_reference: null,
    voided_at: null,
    void_reason: null,
    ...over,
  };
}

const TOTALS = {
  statements: 2,
  collected_iqd: 320000,
  court_share_iqd: 60000,
  coach_iqd: 156000,
  adjustments_iqd: -6000,
  total_iqd: 150000,
  payable_iqd: 150000,
  approved_unpaid_iqd: 54000,
  unpaid_iqd: 150000,
  paid_iqd: 0,
};

/** The server's answer: with no month asked, `month` is the month before `current_month` (OP-02). */
function list(statements: unknown[], over: Record<string, unknown> = {}) {
  return {
    month: '2026-09-01',
    current_month: '2026-10-01',
    server_now: '2026-10-05T10:00:00Z',
    statements,
    missing: [],
    totals: TOTALS,
    ...over,
  };
}

function line(over: Record<string, unknown> = {}) {
  return {
    line_id: 'l1',
    lesson_id: 'lesson-1',
    start_at: '2026-09-02T15:00:00Z',
    kind: 'group',
    type_name_en: 'Beginners',
    type_name_ar: 'مبتدئون',
    course_id: null,
    course_title_en: null,
    course_title_ar: null,
    session_no: null,
    lesson_status: 'completed',
    is_adjustment: false,
    collected_iqd: 100000,
    court_share_iqd: 20000,
    share_bp: 6000,
    coach_iqd: 48000,
    enrolments: 4,
    attended: 3,
    no_shows: 1,
    ...over,
  };
}

const ALL_CAN = { refresh: true, approve: true, void: true, mark_paid: true };

function detail(st: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    statement: st,
    stale: false,
    can: ALL_CAN,
    coach_booked_no_shows: [],
    lines: [line()],
    ...over,
  };
}

/** The list's answer, or a function of the read's arguments (a month asked gets its own). */
let listPayload: unknown;
/** What the club owes (0462); null is a server without it, and the panel stays away. */
let owed: unknown;
let details: Record<string, unknown>;
let writes: Record<string, unknown>;

function mount() {
  rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'report_coach_statements') {
      if (listPayload instanceof Error) throw listPayload;
      return typeof listPayload === 'function'
        ? (listPayload as (a?: Record<string, unknown>) => unknown)(args)
        : listPayload;
    }
    if (fn === 'report_coach_owed') return owed;
    if (fn === 'coach_statement_detail') return details[String(args?.p_statement_id)];
    if (fn in writes) {
      const entry = writes[fn];
      const w =
        typeof entry === 'function'
          ? (entry as (a?: Record<string, unknown>) => unknown)(args)
          : entry;
      if (w instanceof Error) throw w;
      return w;
    }
    throw new Error(`unexpected ${fn}`);
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <LocaleProvider>
        <CoachStatementsScreen />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

const callsOf = (fn: string) => rpc.mock.calls.filter(([name]) => name === fn);

async function openStatement(coach: string) {
  const user = userEvent.setup();
  const table = await screen.findByRole('table', { name: 'Statements' });
  await user.click(within(table).getByText(coach));
  const dialog = await screen.findByRole('dialog', { name: new RegExp(coach) });
  await within(dialog).findByTestId('statement.figures');
  return { user, dialog };
}

beforeEach(() => {
  rpc.mockReset();
  navigate.mockReset();
  toast.ok.mockReset();
  search.current = {};
  venue.branchId = 'venue-a';
  venueTz.current = 'Asia/Baghdad';
  role.current = 'manager';
  toast.info.mockReset();
  owed = null;
  listPayload = list([statement()]);
  details = { s1: detail(statement()) };
  writes = {};
});

describe('Coach pay: the month', () => {
  it('reads the default month with no month sent, and shows its figures and rows', async () => {
    listPayload = list([
      statement(),
      statement({
        statement_id: 's2',
        coach_name_en: 'Omar',
        status: 'approved',
        adjustments_iqd: -6000,
      }),
    ]);
    mount();
    const table = await screen.findByRole('table', { name: 'Statements' });
    expect(callsOf('report_coach_statements')[0]![1]).toEqual({});
    expect(screen.getByRole('heading', { name: 'September 2026' })).toBeTruthy();
    const band = screen.getByTestId('coachPay.totals');
    expect(within(band).getByText('Collected')).toBeTruthy();
    expect(within(band).getByText('320,000 IQD')).toBeTruthy();
    expect(within(band).getByText('Approved, not paid')).toBeTruthy();
    expect(within(table).getByText('Draft')).toBeTruthy();
    expect(within(table).getByText('Approved')).toBeTruthy();
    expect(plain(table.textContent)).toContain('-6,000 IQD');
    // One branch on screen: no branch column.
    expect(within(table).queryByRole('columnheader', { name: 'Branch' })).toBeNull();
    // The stepper never passes the default month.
    expect((screen.getByTestId('coachPay.month.next') as HTMLButtonElement).disabled).toBe(true);
  });

  it('month 2026-09-01, current_month 2026-10-01: the header and the approve confirm say September, and › is disabled (OP-02)', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: 'September 2026' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'October 2026' })).toBeNull();
    expect((screen.getByTestId('coachPay.month.next') as HTMLButtonElement).disabled).toBe(true);
    const { user, dialog } = await openStatement('Sara');
    expect(plain(dialog.getAttribute('aria-label') ?? dialog.textContent)).toContain(
      'September 2026',
    );
    await user.click(within(dialog).getByTestId('statement.action.approve'));
    expect(
      await screen.findByRole('dialog', { name: /Approve .*Sara.*statement for September 2026/ }),
    ).toBeTruthy();
  });

  it('steps back through ?month=, and the asked month is read', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole('table', { name: 'Statements' });
    await user.click(screen.getByTestId('coachPay.month.prev'));
    expect(navigate).toHaveBeenCalledWith({
      to: '/reports/coaches',
      search: { month: '2026-08-01' },
      replace: true,
    });
  });

  it('an earlier month with nothing says so, and the current month explains when statements come', async () => {
    search.current = { month: '2026-08-01' };
    listPayload = (a?: Record<string, unknown>) =>
      list(a?.p_month ? [] : [statement()], a?.p_month ? { month: a.p_month } : {});
    mount();
    expect(await screen.findByText('No statements for August 2026.')).toBeTruthy();
    expect(
      callsOf('report_coach_statements').some(
        ([, a]) => (a as Record<string, unknown>).p_month === '2026-08-01',
      ),
    ).toBe(true);
  });

  it('the default month, empty, says statements are drafted on the 1st', async () => {
    listPayload = list([]);
    mount();
    expect(
      await screen.findByText('Statements are drafted on the 1st for the month before.'),
    ).toBeTruthy();
  });

  it('lists the coaches not drafted yet', async () => {
    listPayload = list([statement()], {
      missing: [
        {
          coach_id: 'c2',
          coach_name_en: 'Omar',
          coach_name_ar: 'عمر',
          venue_id: 'venue-a',
          reason: 'not_drafted',
        },
        {
          coach_id: 'c3',
          coach_name_en: 'Lina',
          coach_name_ar: 'لينا',
          venue_id: 'venue-a',
          reason: 'older_draft',
        },
        {
          coach_id: 'c4',
          coach_name_en: 'Ali',
          coach_name_ar: 'علي',
          venue_id: 'venue-a',
          reason: 'newer_draft',
          blocking_month: '2026-10-01',
          blocking_statement_id: 'st-10',
        },
      ],
    });
    mount();
    const missing = await screen.findByTestId('coachPay.missing');
    expect(plain(missing.textContent)).toContain('Omar: not drafted yet');
    expect(plain(missing.textContent)).toContain("Lina: waits for an older month's draft");
    // OP-22 (DB-24): a later month's draft in the way, named.
    expect(plain(missing.textContent)).toContain('Ali: waits for the October 2026 draft');
  });

  it('on a server without statements, says coaching needs an update', async () => {
    listPayload = new AppRpcError('RPC_MISSING', 'missing');
    mount();
    expect(
      await screen.findByText("Coaching needs a server update that isn't there yet."),
    ).toBeTruthy();
  });

  it("R21: another branch's rows are read-only under All branches, with the branch column", async () => {
    const user = userEvent.setup();
    listPayload = list([
      statement(),
      statement({
        statement_id: 's9',
        coach_name_en: 'Hiba',
        venue_id: 'venue-b',
        venue_name_en: 'Zayouna',
      }),
    ]);
    mount();
    const mine = await screen.findByRole('table', { name: 'Statements' });
    expect(within(mine).getByRole('columnheader', { name: 'Branch' })).toBeTruthy();
    const others = screen.getByTestId('coachPay.otherBranches');
    expect(plain(others.textContent)).toContain('Switch to Zayouna to approve or pay.');
    await user.click(within(others).getByText('Hiba'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(callsOf('coach_statement_detail')).toHaveLength(0);
  });
});

describe('Coach pay: what the club owes (0462)', () => {
  const row = (over: Record<string, unknown>) => ({
    coach_id: 'c1',
    coach_name_en: 'Sara',
    coach_name_ar: 'سارة',
    coach_status: 'active',
    venue_id: 'venue-a',
    venue_name_en: 'Mansour',
    venue_name_ar: 'المنصور',
    collected_iqd: 200000,
    club_keeps_iqd: 104000,
    coach_earned_iqd: 96000,
    paid_iqd: 42000,
    approved_unpaid_iqd: 30000,
    not_settled_iqd: 24000,
    owed_iqd: 54000,
    last_paid_at: null,
    ...over,
  });

  it('shows the total and each coach, the most owed first, and leaves out a coach with no money', async () => {
    owed = {
      owed_total_iqd: 134000,
      coaches: [
        row({}),
        row({ coach_id: 'c2', coach_name_en: 'Omar', owed_iqd: 80000 }),
        row({ coach_id: 'c3', coach_name_en: 'Noor', collected_iqd: 0, coach_earned_iqd: 0, owed_iqd: 0 }),
      ],
    };
    mount();
    const table = await screen.findByRole('table', { name: 'What the club owes coaches' });
    expect(plain(screen.getByTestId('coachPay.owed').textContent)).toContain('134,000 IQD');
    const rows = within(table).getAllByRole('row').slice(1).map((r) => plain(r.textContent));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Omar');
    expect(rows[0]).toContain('80,000 IQD');
    expect(rows[1]).toContain('Sara');
    expect(rows[1]).toContain('54,000 IQD');
  });
});

describe('Coach pay: the statement dialog', () => {
  it('a draft is approved after a confirm, with no PIN (R4)', async () => {
    writes.coach_statement_approve = {
      statement_id: 's1',
      status: 'approved',
      next_statement_id: null,
    };
    mount();
    const { user, dialog } = await openStatement('Sara');
    expect(callsOf('coach_statement_detail')[0]![1]).toEqual({ p_statement_id: 's1' });
    await user.click(within(dialog).getByTestId('statement.action.approve'));
    const confirm = await screen.findByRole('dialog', {
      name: /Approve .*Sara.*statement for September 2026/,
    });
    expect(
      within(confirm).getByText("It can't change after this, except by voiding it."),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(callsOf('coach_statement_approve')).toHaveLength(1));
    expect(callsOf('coach_statement_approve')[0]![1]).toEqual({ p_statement_id: 's1' });
    expect(callsOf('verify_manager_pin')).toHaveLength(0);
    expect(screen.queryByLabelText(/^PIN/)).toBeNull();
    expect(toast.ok).toHaveBeenCalledWith('Statement approved.');
  });

  it('Recount sends a refresh of this statement', async () => {
    writes.coach_statement_refresh = { statement_id: 's1', status: 'draft', created: false };
    details.s1 = detail(statement(), { stale: true });
    mount();
    const { user, dialog } = await openStatement('Sara');
    expect(
      within(dialog).getByText(
        'Lessons changed since this draft was counted. Recount to include them.',
      ),
    ).toBeTruthy();
    await user.click(within(dialog).getByTestId('statement.action.recount'));
    await waitFor(() => expect(callsOf('coach_statement_refresh')).toHaveLength(1));
    expect(callsOf('coach_statement_refresh')[0]![1]).toEqual({ p_statement_id: 's1' });
  });

  it('Mark paid refuses a card number, then sends the reference, the PIN and this station (R4, R49)', async () => {
    const approved = statement({
      statement_id: 's2',
      status: 'approved',
      approved_at: '2026-10-02T09:00:00Z',
      approved_by_name: 'Maha',
    });
    listPayload = list([approved]);
    details.s2 = detail(approved);
    writes.coach_statement_mark_paid = {
      duplicate: false,
      statement_id: 's2',
      status: 'paid',
      paid_at: '2026-10-05T10:00:00Z',
      total_iqd: 96000,
    };
    mount();
    const { user, dialog } = await openStatement('Sara');
    expect(plain(within(dialog).getByTestId('statement.history').textContent)).toContain(
      'Approved',
    );
    await user.click(within(dialog).getByTestId('statement.action.markPaid'));
    const pay = await screen.findByRole('dialog', { name: 'Mark paid' });
    expect(
      within(pay).getByText(
        'Records that the money was handed over. Nothing is taken from the drawer.',
      ),
    ).toBeTruthy();
    const reference = within(pay).getByRole('textbox', { name: /Payment reference/ });
    await user.type(reference, '4111 1111 1111 1111');
    await user.click(within(pay).getByTestId('markPaid.next'));
    expect(
      await within(pay).findByText(
        "A card or account number can't go here. Use a receipt or transfer number.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^PIN/)).toBeNull();
    await user.clear(reference);
    await user.type(reference, 'Receipt 4471');
    // 0344: Paid from, Safe preselected; this one went by bank transfer.
    expect(within(pay).getByTestId('markPaid.from.safe').getAttribute('aria-pressed')).toBe('true');
    expect(within(pay).getByText('The money comes out of the safe.')).toBeTruthy();
    await user.click(within(pay).getByTestId('markPaid.from.bank'));
    expect(within(pay).getByText('Nothing comes out of the safe.')).toBeTruthy();
    await user.click(within(pay).getByTestId('markPaid.next'));
    await user.type(await screen.findByLabelText(/^PIN/), '4821');
    await user.click(screen.getByRole('button', { name: 'Authorise' }));
    await waitFor(() => expect(callsOf('coach_statement_mark_paid')).toHaveLength(1));
    expect(callsOf('coach_statement_mark_paid')[0]![1]).toEqual({
      p_statement_id: 's2',
      p_reference: 'Receipt 4471',
      p_pin: '4821',
      p_device_id: 'DESK-1',
      p_paid_from: 'bank',
    });
    expect(toast.ok).toHaveBeenCalledWith('Marked paid.');
  });

  it('0387 (F-12): from a safe that holds too little it says so and blocks; paying refreshes the Safe page', async () => {
    const approved = statement({ statement_id: 's2', status: 'approved', approved_at: '2026-10-02T09:00:00Z' });
    listPayload = list([approved]);
    details.s2 = detail(approved);
    let balance = 50000;
    writes.main_cash_overview = () => ({ balance_iqd: balance });
    writes.coach_statement_mark_paid = { duplicate: false, statement_id: 's2', status: 'paid', paid_at: '2026-10-05T10:00:00Z', total_iqd: 96000 };
    mount();
    const { user, dialog } = await openStatement('Sara');
    await user.click(within(dialog).getByTestId('statement.action.markPaid'));
    const pay = await screen.findByRole('dialog', { name: 'Mark paid' });
    const line = await within(pay).findByTestId('markPaid.safeBalance');
    expect(plain(line.textContent)).toMatch(/Not enough money in the safe: it holds 50,000 IQD/);
    expect((within(pay).getByTestId('markPaid.next') as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(pay).getByTestId('markPaid.from.bank'));
    expect((within(pay).getByTestId('markPaid.next') as HTMLButtonElement).disabled).toBe(false);
    await user.click(within(pay).getByTestId('markPaid.from.safe'));
    balance = 200000;
    await user.type(within(pay).getByRole('textbox', { name: /Payment reference/ }), 'Receipt 9');
    // Still the cached figure until something refreshes it: blocked.
    expect((within(pay).getByTestId('markPaid.next') as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(pay).getByTestId('markPaid.from.bank'));
    await user.click(within(pay).getByTestId('markPaid.next'));
    await user.type(await screen.findByLabelText(/^PIN/), '4821');
    const reads = callsOf('main_cash_overview').length;
    await user.click(screen.getByRole('button', { name: 'Authorise' }));
    await waitFor(() => expect(callsOf('coach_statement_mark_paid')).toHaveLength(1));
    await waitFor(() => expect(callsOf('main_cash_overview').length).toBeGreaterThan(reads));
  });

  it('a statement below zero cannot be marked paid, and says why (R59)', async () => {
    const negative = statement({
      statement_id: 's3',
      status: 'approved',
      total_iqd: -12000,
      payable_iqd: -12000,
      adjustments_iqd: -60000,
    });
    listPayload = list([negative]);
    // The server's real can: mark_paid false below zero (OP-08).
    details.s3 = detail(negative, {
      can: { refresh: false, approve: false, void: true, mark_paid: false },
    });
    mount();
    const { dialog } = await openStatement('Sara');
    expect(
      (within(dialog).getByTestId('statement.action.markPaid') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(plain(dialog.textContent)).toContain(
      'This statement is below zero (-12,000 IQD). Void it; the next statement carries it.',
    );
    // Void stays open.
    expect(
      (within(dialog).getByTestId('statement.action.void') as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('a void from approved asks the PIN and sends it; a void from draft does not (R59, R70)', async () => {
    const approved = statement({ statement_id: 's2', status: 'approved', coach_name_en: 'Omar' });
    listPayload = list([statement(), approved]);
    details.s2 = detail(approved);
    writes.coach_statement_void = { statement_id: 's2', status: 'void' };
    mount();
    const { user, dialog } = await openStatement('Sara');
    // The draft (s1) is voided with a reason alone.
    await user.click(within(dialog).getByTestId('statement.action.void'));
    let voidDialog = await screen.findByRole('dialog', { name: 'Void statement' });
    expect(within(voidDialog).queryByText(/Voiding it needs a manager PIN/)).toBeNull();
    await user.type(within(voidDialog).getByRole('textbox', { name: /Reason/ }), 'Counted twice');
    await user.click(within(voidDialog).getByTestId('void.confirm'));
    await waitFor(() => expect(callsOf('coach_statement_void')).toHaveLength(1));
    expect(callsOf('coach_statement_void')[0]![1]).toEqual({
      p_statement_id: 's1',
      p_reason: 'Counted twice',
    });
    expect(screen.queryByLabelText(/^PIN/)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Close/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Sara/ })).toBeNull());

    // The approved one (s2) asks the PIN.
    const table = screen.getByRole('table', { name: 'Statements' });
    await user.click(within(table).getByText('Omar'));
    const second = await screen.findByRole('dialog', { name: /Omar/ });
    await within(second).findByTestId('statement.action.markPaid');
    await user.click(within(second).getByTestId('statement.action.void'));
    voidDialog = await screen.findByRole('dialog', { name: 'Void statement' });
    expect(within(voidDialog).getByText(/Voiding it needs a manager PIN/)).toBeTruthy();
    await user.type(within(voidDialog).getByRole('textbox', { name: /Reason/ }), 'Wrong month');
    await user.click(within(voidDialog).getByTestId('void.confirm'));
    await user.type(await screen.findByLabelText(/^PIN/), '4821');
    await user.click(screen.getByRole('button', { name: 'Authorise' }));
    await waitFor(() => expect(callsOf('coach_statement_void')).toHaveLength(2));
    expect(callsOf('coach_statement_void')[1]![1]).toEqual({
      p_statement_id: 's2',
      p_reason: 'Wrong month',
      p_pin: '4821',
      p_device_id: 'DESK-1',
    });
  });

  it('a draft approved meanwhile: PIN_GRANT_REQUIRED opens the PIN prompt with the reason kept, and the second call carries the PIN (OP-10)', async () => {
    writes.coach_statement_void = (a?: Record<string, unknown>) =>
      a?.p_pin
        ? { statement_id: 's1', status: 'void' }
        : new AppRpcError('PIN_GRANT_REQUIRED', 'PIN_GRANT_REQUIRED');
    mount();
    const { user, dialog } = await openStatement('Sara');
    await user.click(within(dialog).getByTestId('statement.action.void'));
    const voidDialog = await screen.findByRole('dialog', { name: 'Void statement' });
    await user.type(within(voidDialog).getByRole('textbox', { name: /Reason/ }), 'Counted twice');
    await user.click(within(voidDialog).getByTestId('void.confirm'));
    await waitFor(() => expect(callsOf('coach_statement_void')).toHaveLength(1));
    expect(callsOf('coach_statement_void')[0]![1]).toEqual({
      p_statement_id: 's1',
      p_reason: 'Counted twice',
    });
    // The statement is read again, and the PIN prompt opens.
    await user.type(await screen.findByLabelText(/^PIN/), '4821');
    await user.click(screen.getByRole('button', { name: 'Authorise' }));
    await waitFor(() => expect(callsOf('coach_statement_void')).toHaveLength(2));
    expect(callsOf('coach_statement_void')[1]![1]).toEqual({
      p_statement_id: 's1',
      p_reason: 'Counted twice',
      p_pin: '4821',
      p_device_id: 'DESK-1',
    });
    expect(callsOf('coach_statement_detail').length).toBeGreaterThan(1);
  });

  it("the caller's own statement offers nothing and says who settles it (CM-11)", async () => {
    details.s1 = detail(statement(), {
      can: { refresh: false, approve: false, void: false, mark_paid: false },
    });
    mount();
    const { dialog } = await openStatement('Sara');
    expect(
      within(dialog).getByText(
        'This is your own statement. Another manager or the owner approves and pays it.',
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByTestId('statement.action.approve')).toBeNull();
  });

  it('marks adjustment lines, lists coach-booked no-shows, and a line opens its lesson', async () => {
    details.s1 = detail(statement(), {
      lines: [
        line(),
        line({
          line_id: 'l2',
          lesson_id: 'lesson-2',
          is_adjustment: true,
          collected_iqd: -20000,
          coach_iqd: -12000,
          kind: 'course',
          course_title_en: 'Autumn',
          session_no: 3,
        }),
      ],
      coach_booked_no_shows: [
        { lesson_id: 'lesson-7', start_at: '2026-10-03T16:00:00Z', student_label: 'Ali Hasan' },
      ],
    });
    mount();
    const { user, dialog } = await openStatement('Sara');
    const lines = within(dialog).getByRole('table', { name: 'Lessons on this statement' });
    expect(within(lines).getByText('Adjustment')).toBeTruthy();
    expect(plain(lines.textContent)).toContain('Autumn · Session 3');
    expect(plain(lines.textContent)).toContain('-20,000 IQD');
    expect(plain(lines.textContent)).toContain('60.0%');
    expect(
      within(dialog).getByText(
        'This lesson was on an approved statement; its money changed since.',
      ),
    ).toBeTruthy();
    const noShows = within(dialog).getByTestId('statement.noShows');
    expect(within(noShows).getByText("Booked by the coach, the student didn't come")).toBeTruthy();
    const noShow = within(noShows).getByRole('button', { name: /Ali Hasan/ });
    expect(plain(noShow.textContent)).toMatch(/Oct.* · Ali Hasan/);
    await user.click(noShow);
    expect(navigate).toHaveBeenCalledWith({ to: '/desk/lessons/$id', params: { id: 'lesson-7' } });
    await user.click(within(lines).getByText('Beginners', { exact: false }));
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/desk/lessons/$id',
      params: { id: 'lesson-1' },
    });
  });

  it('a paid statement shows who paid it and its reference, and offers nothing', async () => {
    const paid = statement({
      status: 'paid',
      paid_at: '2026-10-04T12:00:00Z',
      paid_by_name: 'Maha',
      paid_reference: 'Receipt 4471',
    });
    listPayload = list([paid]);
    details.s1 = detail(paid, {
      can: { refresh: false, approve: false, void: false, mark_paid: false },
    });
    mount();
    const { dialog } = await openStatement('Sara');
    expect(plain(within(dialog).getByTestId('statement.history').textContent)).toMatch(
      /Paid .* by Maha · Ref Receipt 4471/,
    );
    expect(within(dialog).queryByText(/your own statement/)).toBeNull();
    expect(within(dialog).queryByTestId('statement.action.void')).toBeNull();
  });

  it('dates follow the branch zone: an Asia/Dubai lesson at 00:00 on 1 Nov shows 1 Nov (OP-18)', async () => {
    venueTz.current = 'Asia/Dubai';
    details.s1 = detail(statement(), {
      // 00:00 on 1 Nov in Dubai (UTC+4) is still 31 Oct in Baghdad (UTC+3).
      lines: [line({ start_at: '2026-10-31T20:00:00Z' })],
    });
    mount();
    const { dialog } = await openStatement('Sara');
    const lines = within(dialog).getByRole('table', { name: 'Lessons on this statement' });
    expect(await within(lines).findByText(/Nov 1, 2026|1 Nov 2026/)).toBeTruthy();
    expect(within(lines).queryByText(/Oct 31, 2026|31 Oct 2026/)).toBeNull();
  });

  it('a redraft that drafts nothing says the month was settled on a later statement (OP-22, DB-25)', async () => {
    const voided = statement({
      status: 'void',
      voided_at: '2026-10-03T10:00:00Z',
      void_reason: 'Wrong month',
    });
    listPayload = list([voided]);
    details.s1 = detail(voided);
    writes.coach_statement_refresh = { statement_id: 's1', status: 'void', created: false };
    mount();
    const { user, dialog } = await openStatement('Sara');
    await user.click(within(dialog).getByTestId('statement.action.redraft'));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(
        "Nothing to draft: this month's lessons were settled on a later statement.",
      ),
    );
    expect(toast.ok).not.toHaveBeenCalledWith('Drafted again.');
  });

  it('a refusal shows its own line in place (STATEMENT_NOT_DRAFT live_draft)', async () => {
    const voided = statement({
      status: 'void',
      voided_at: '2026-10-03T10:00:00Z',
      void_reason: 'Wrong month',
    });
    listPayload = list([voided]);
    details.s1 = detail(voided);
    writes.coach_statement_refresh = new AppRpcError(
      'STATEMENT_NOT_DRAFT',
      'x',
      undefined,
      'live_draft',
    );
    mount();
    const { user, dialog } = await openStatement('Sara');
    await user.click(within(dialog).getByTestId('statement.action.redraft'));
    expect(
      await within(dialog).findByText(
        'This coach already has a draft for that month. Open it instead.',
      ),
    ).toBeTruthy();
  });
});

function liveRow(over: Record<string, unknown> = {}) {
  return {
    coach_id: 'c1',
    coach_name_en: 'Sara',
    coach_name_ar: 'سارة',
    venue_id: 'venue-a',
    venue_name_en: 'Mansour',
    venue_name_ar: 'المنصور',
    lessons_count: 4,
    private_count: 1,
    group_count: 3,
    course_count: 0,
    minutes: 240,
    collected_iqd: 200000,
    court_share_iqd: 40000,
    coach_iqd: 96000,
    statement_id: null,
    statement_status: null,
    statement_total_iqd: null,
    ...over,
  };
}

/** The default read answers September; the read for the current month answers its live rows (0321). */
function withLive(live: unknown[]) {
  listPayload = (a?: Record<string, unknown>) =>
    a?.p_month === '2026-10-01'
      ? list([], { month: '2026-10-01', live })
      : list([statement()]);
}

describe('Coach pay: who is getting what this month (0321)', () => {
  it('asks for the current month and lists each coach with what they have earned so far', async () => {
    withLive([
      liveRow(),
      liveRow({
        coach_id: 'c2',
        coach_name_en: 'Omar',
        coach_name_ar: 'عمر',
        lessons_count: 2,
        private_count: 2,
        group_count: 0,
        collected_iqd: 60000,
        court_share_iqd: 20000,
        coach_iqd: 24000,
        statement_id: 'st-9',
        statement_status: 'draft',
        statement_total_iqd: 24000,
      }),
    ]);
    mount();
    const table = await screen.findByRole('table', { name: 'Coaches this month' });
    expect(
      callsOf('report_coach_statements').some(
        ([, a]) => (a as Record<string, unknown>).p_month === '2026-10-01',
      ),
    ).toBe(true);
    expect(screen.getByText('Coaches · October 2026 so far')).toBeTruthy();
    const rows = within(table).getAllByRole('row').slice(1);
    // The larger share first; Sara 96,000 of 120,000 is 80%, Omar 20%.
    expect(rows[0]!.textContent).toContain('Sara');
    expect(plain(rows[0]!.textContent)).toContain('96,000 IQD');
    expect(rows[0]!.textContent).toContain('80%');
    expect(rows[0]!.textContent).toContain('Not drafted yet');
    expect(rows[1]!.textContent).toContain('Omar');
    expect(rows[1]!.textContent).toContain('20%');
    expect(within(rows[1]!).getByText('Draft')).toBeTruthy();
  });

  it('sums the band: coaches earn, court keeps, lessons and the average, with last month for scale', async () => {
    withLive([liveRow(), liveRow({ coach_id: 'c2', coach_name_en: 'Omar', lessons_count: 2, private_count: 2, group_count: 0, court_share_iqd: 20000, coach_iqd: 24000 })]);
    mount();
    const band = await screen.findByTestId('coachPay.live.band');
    expect(within(band).getByText('Coaches earn')).toBeTruthy();
    expect(plain(band.textContent)).toContain('120,000 IQD');
    expect(plain(band.textContent)).toContain('60,000 IQD');
    expect(plain(band.textContent)).toContain('Last month: 156,000 IQD');
    // 120,000 over 6 lessons.
    expect(plain(band.textContent)).toContain('20,000 IQD');
    expect(screen.getByTestId('coachPay.live.top').textContent).toContain('Sara');
    expect(screen.getByTestId('coachPay.live.top').textContent).toContain('80%');
  });

  it('says so when no lesson has been taught yet this month', async () => {
    withLive([]);
    mount();
    expect(await screen.findByText('No lessons taught yet this month.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Coaches this month' })).toBeNull();
  });
});
