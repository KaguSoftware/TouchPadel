/**
 * Operator SPA journeys against the local stack:
 *  1. court_desk — desk calendar renders fixture courts, walk-in booking
 *     create + cancel (with reason).
 *  2. cashier — till: open a tab on a table, add 2 items (one with modifier),
 *     settle cash with tendered amount, change shown, tab settled.
 *  3. court_desk — week view (SOW L307) and the reason recorded on an override
 *     (SOW L313), which the desk used to leave as the 'staff_op' default.
 *  4. manager — closed days (SOW L319), which nothing could write until now.
 *  5. manager — an overnight close (09:00->02:00) surviving a save, the
 *     regression test for the editor that used to delete the second window.
 *  6. cashier — price override (L450-451), the guest bill (L456) and a refund
 *     that reverses stock (L453): three clauses whose RPCs existed and whose
 *     UI did not, so "every discount, void and refund traceable to a named
 *     actor" (L434-439) had no refund to trace.
 */
import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OPERATOR_URL } from '../playwright.config';
import {
  choose,
  DEV_PASSWORD,
  FIXTURE_COURTS_EN,
  SEED_STAFF,
  ensureOpenDay,
  ensureTillFresh,
  fixtureTableId,
  serviceClient,
  signedInClient,
  appRpc,
  voidOpenTabsForTable,
  voidOpenTabsByLabel,
  openCounterOrder,
  passShiftGate,
  answerBringTo,
} from './helpers';

const TILL_TABLE = fixtureTableId(8); // T8
// Café orders start at the counter since 0352: the tabs these journeys open
// carry a name, not a table, and reruns find (and void) them by it.
const TILL_ORDER = 'Playwright Till Order';
const REFUND_ORDER = 'Playwright Refund Order';
// No digits in a guest name: the desk strips them as the operator types
// (deskLogic sanitizeName), so 'E2E Walk-in' would be saved as 'EE Walk-in'
// and every lookup below would miss it.
const WALKIN_NAME = 'Playwright Walk-in';

/**
 * The basket opens by default and opens again whenever a line lands (39c53043), and open it
 * covers the item tiles at the CI viewport. Fold it before reaching for a tile.
 */
async function foldBasket(page: Page): Promise<void> {
  const hide = page.getByRole('button', { name: 'Hide the basket lines' });
  if (await hide.isVisible()) await hide.click();
  await expect(page.getByRole('button', { name: 'Show the basket lines' })).toBeVisible();
}

async function signIn(page: Page, email: string) {
  await page.goto(OPERATOR_URL);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEV_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Wait for the shell before any caller navigates: going to a URL while the
  // sign-in request is still in flight reloads the SPA mid-auth and lands back
  // on the form.
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toHaveCount(0, {
    timeout: 30_000,
  });
}

test.describe('operator journeys', () => {
  let svc: SupabaseClient;

  test.beforeAll(async () => {
    svc = serviceClient();
    await ensureTillFresh(svc);
    await ensureOpenDay(svc);
    // Reruns: cancel any leftover e2e walk-ins so names/slots stay unambiguous,
    // and clear open tabs on the till test table.
    await svc
      .from('reservations')
      .update({ status: 'cancelled', cancelled_reason: 'staff_error' })
      .eq('guest_name', WALKIN_NAME)
      .in('status', ['pending', 'confirmed', 'arrived']);
    await voidOpenTabsForTable(svc, TILL_TABLE);
    await voidOpenTabsByLabel(svc, TILL_ORDER);
  });

  test('court_desk: calendar renders courts; walk-in booking create + cancel', async ({
    page,
  }) => {
    await signIn(page, SEED_STAFF.court_desk);
    // Spec §04: the desk lands on Today's board; the calendar is one click away.
    await page.goto(`${OPERATOR_URL}/desk`);
    await expect(page.getByRole('heading', { name: 'Desk calendar' })).toBeVisible({
      timeout: 30_000,
    });

    // Fixture courts render as column headers.
    for (const court of FIXTURE_COURTS_EN) {
      await expect(page.getByText(court, { exact: true })).toBeVisible();
    }

    // Tomorrow: every slot is in the future (today's morning rows are disabled).
    await page.getByRole('button', { name: '›' }).click();
    await expect(page.getByTitle('Free').first()).toBeVisible();

    // 12:00 on the first court (rows start 09:00, 30-min steps).
    await page.getByTitle('Free').nth(6).click();
    const dialog = page.getByRole('dialog', { name: 'New booking' });
    await expect(dialog).toBeVisible();
    // A stepped wizard: the guest is on Who, Create booking on Review.
    await dialog.getByTestId('booking.step.who').click();
    await dialog.getByLabel('Guest name').fill(WALKIN_NAME);
    await dialog.getByTestId('booking.step.review').click();
    await dialog.getByTestId('booking.submit').click();
    await expect(dialog).toBeHidden();

    // Booking appears on the grid.
    const block = page.getByRole('button', { name: new RegExp(WALKIN_NAME) });
    await expect(block).toBeVisible();

    /*
     * The grid still lines up under the booking.
     *
     * The cards are placed explicitly and the slots used to be auto-placed,
     * so grid flowed the slots AROUND each card: every slot below a booking
     * sat one card-span too low, in implicit rows grid invented at the
     * bottom, and the desk read a long gap under the booking with each free
     * slot offered against the wrong time. The gutter never moved, so the
     * check is that each slot's top still matches its own label's top.
     */
    const misaligned = await page.evaluate(() => {
      const times = [...document.querySelectorAll<HTMLElement>('[data-grid-time]')];
      const tops = new Map(times.map((el) => [el.dataset.gridTime!, el.getBoundingClientRect().top]));
      const bad: string[] = [];
      for (const slot of document.querySelectorAll<HTMLElement>('[data-slot-min]')) {
        const want = tops.get(slot.dataset.slotMin!);
        if (want === undefined) continue;
        // A row is 2.4rem; a drift of a whole row is the bug, sub-pixel is not.
        if (Math.abs(slot.getBoundingClientRect().top - want) > 4) {
          bad.push(slot.dataset.slotMin!);
        }
      }
      return bad;
    });
    expect(misaligned).toEqual([]);

    // Cancel with a reason.
    await block.click();
    const actions = page.getByRole('dialog', { name: WALKIN_NAME });
    await actions.getByRole('button', { name: 'Cancel booking' }).click();
    await choose(actions.getByLabel('Reason'), 'customer_request');
    await actions.getByRole('button', { name: 'Cancel booking' }).click();
    await expect(actions).toBeHidden();
    await expect(block).toBeHidden();

    // Sign-out is confirmed (ws.shell.nav.signOutTitle): the rail button only
    // OPENS the dialog, and the dialog's own button is what ends the session.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('dialog', { name: 'Sign out?' }).getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
  });

  test('cashier: open tab, add items, settle cash with change', async ({ page }) => {
    await signIn(page, SEED_STAFF.cashier);
    // The till lands on the floor plan.
    await expect(page.getByRole('heading', { name: 'Floor', exact: true })).toBeVisible({
      timeout: 30_000,
    });

    // ---- a free table offers a new order saved on it (2026-11-15) ---------
    // The table's name leads its label ("Table T8, Free"), on the plan or in
    // the off-plan row when leftover test tables sort ahead of it.
    await page.getByRole('button', { name: /^Table T8, Free/ }).click();
    const spot = page.getByRole('dialog', { name: 'Table T8' });
    await expect(spot).toContainText('Table T8 is free. Start an order and it will be saved on this table.');
    await expect(spot.getByRole('button', { name: 'New order' })).toBeVisible();
    await spot.getByRole('button', { name: 'Cancel' }).click();
    await expect(spot).toBeHidden();

    // ---- open a counter order, named ---------------------------------------
    await openCounterOrder(page, TILL_ORDER);
    // exact: the basket's own "Basket for …" heading matches a substring.
    await expect(page.getByRole('heading', { name: TILL_ORDER, exact: true })).toBeVisible();

    // ---- item 1: Cappuccino (Regular) + Oat Milk modifier -----------------
    // Leftover db-test categories can sort ahead of the fixtures — pick the
    // fixture category explicitly before reaching for its items.
    await foldBasket(page);
    await page.getByRole('button', { name: /Hot Drinks/ }).click();
    await page.getByRole('button', { name: /^Cappuccino/ }).click();
    const capp = page.getByRole('dialog', { name: 'Cappuccino' });
    await expect(capp).toBeVisible();
    await capp.getByRole('button', { name: /Oat Milk/ }).click();
    await capp.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(capp).toBeHidden();

    // ---- item 2: Turkish Coffee (two sizes → the sheet still opens) -------
    await foldBasket(page);
    await page.getByRole('button', { name: /^Turkish Coffee/ }).click();
    const turk = page.getByRole('dialog', { name: 'Turkish Coffee' });
    await turk.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(turk).toBeHidden();

    // ---- quick-add: Kunafa (one size, no modifiers) skips the sheet, and
    // the new basket ± controls bump and remove the line ---------------------
    await foldBasket(page);
    await page.getByRole('button', { name: /Desserts/ }).click();
    await page.getByRole('button', { name: /^Kunafa/ }).click();
    // A landing line opens the basket again, so its lines are already showing.
    await expect(page.getByText('1× Kunafa (Regular)')).toBeVisible();
    await page.getByRole('button', { name: '+1' }).last().click();
    await expect(page.getByText('2× Kunafa (Regular)')).toBeVisible();
    await page.getByRole('button', { name: '−1' }).last().click();
    await expect(page.getByText('1× Kunafa (Regular)')).toBeVisible();
    // −1 stops at one; taking the line off is its own button.
    await page.getByRole('button', { name: 'Remove line' }).last().click();
    await expect(page.getByText(/× Kunafa/)).toHaveCount(0);
    // The open basket covers the category row on a short window: fold it for
    // the tap, then open it again to read the lines.
    await foldBasket(page);
    await page.getByRole('button', { name: /Hot Drinks/ }).click();
    await page.getByRole('button', { name: 'Show the basket lines' }).click();

    // ---- send to kitchen --------------------------------------------------
    // Basket: (4,000 + 1,000) + 3,000 = 8,000
    await expect(page.getByText('1× Cappuccino (Regular)')).toBeVisible();
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.getByText('Basket is empty — pick items from the grid.')).toBeVisible();
    await expect(page.getByText('Subtotal')).toBeVisible();
    await expect(page.getByText('8,000 IQD').first()).toBeVisible();

    // ---- settle cash: tendered 10,000 -> change 2,000 ---------------------
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    // The cashier's first payment here asks for a shift first (wave 5).
    await passShiftGate(page);
    const cash = page.getByRole('dialog', { name: 'Cash' });
    await cash.getByLabel('Tendered').fill('10000');
    await expect(cash.getByText('2,000 IQD')).toBeVisible(); // change preview
    await cash.getByRole('button', { name: 'Record payment' }).click();
    await expect(cash).toBeHidden();
    // Paid first, then sent (0456): the till asks where the order goes.
    await answerBringTo(page);

    // ---- settled + change shown ------------------------------------------
    await expect(page.getByText('Tab settled.')).toBeVisible();
    // The change row renders <span>Change</span><span>amount</span> in one flex
    // row — anchor on the exact label ("2,000 IQD" alone also matches the Karak
    // Tea price tile in the menu grid).
    await expect(page.locator('div:has(> span:text-is("Change"))').last()).toContainText(
      '2,000 IQD',
    );
  });
  test('court_desk: the month calendar shows the booking, and an override records a reason', async ({
    page,
  }) => {
    // SOW L307 asks for more than a day calendar; the desk's zoomed-out level is
    // now a month (it replaced the week view, owner call 2026-09-13). SOW L313
    // requires a reason on every override — the RPCs have
    // taken one since 0048 and the desk never passed it, so every move, extend
    // and status change was audited as the generic 'staff_op'.
    // Letters only, for the same reason as WALKIN_NAME: the timestamp is spelled a-j.
    const name = `Playwright Week ${String(Date.now()).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!)}`;
    let reservationId: string | null = null;

    try {
      await signIn(page, SEED_STAFF.court_desk);
      await page.goto(`${OPERATOR_URL}/desk`);
      await expect(page.getByRole('heading', { name: 'Desk calendar' })).toBeVisible({
        timeout: 30_000,
      });

      // Book tomorrow so every slot is in the future.
      await page.getByRole('button', { name: '›' }).click();
      const tomorrow = await page.getByLabel('Date').inputValue();
      await expect(page.getByTitle('Free').first()).toBeVisible();
      await page.getByTitle('Free').nth(8).click();
      const dialog = page.getByRole('dialog', { name: 'New booking' });
      await dialog.getByTestId('booking.step.who').click();
      await dialog.getByLabel('Guest name').fill(name);
      await dialog.getByTestId('booking.step.when').click();
      // 120 minutes, so shortening (a whole hour since 2026-10-19: bookings
      // start and end on the hour) lands on 60, a duration the fixture rate
      // rules actually price.
      await choose(dialog.getByLabel('Duration'), '120');
      await dialog.getByTestId('booking.step.review').click();
      await dialog.getByTestId('booking.submit').click();
      await expect(dialog).toBeHidden();

      const { data: made } = await svc
        .from('reservations')
        .select('id')
        .eq('guest_name', name)
        .single();
      reservationId = (made as { id: string }).id;

      // Zoom out: tomorrow's square in the month counts the booking just made.
      await page.getByRole('button', { name: 'Month', exact: true }).click();
      const square = page.locator(`[data-cal-date="${tomorrow}"]`);
      await expect(square).not.toHaveAttribute('aria-label', /· 0 bookings$/, { timeout: 15_000 });

      // Pressing the day zooms back into its grid, where the booking opens the
      // SAME detail modal — move, shorten, extend and cancel all work from here.
      await square.click();
      await expect(page.getByTitle('Free').first()).toBeVisible();
      await page.getByRole('button', { name: new RegExp(name) }).first().click();
      const actions = page.getByRole('dialog', { name });
      await expect(actions).toBeVisible();

      // Shorten: SOW L310 lists it and there was no UI path at all.
      await choose(actions.getByLabel('Reason for this change'), 'customer_request');
      const { data: beforeRow } = await svc
        .from('reservations')
        .select('end_at')
        .eq('id', reservationId)
        .single();
      await actions.getByRole('button', { name: 'Shorten −1 hour' }).click();

      await expect(async () => {
        const { data } = await svc
          .from('reservations')
          .select('end_at')
          .eq('id', reservationId!)
          .single();
        expect(new Date((data as { end_at: string }).end_at).getTime()).toBeLessThan(
          new Date((beforeRow as { end_at: string }).end_at).getTime(),
        );
      }).toPass({ timeout: 20_000 });

      // …and the audit row carries the reason the desk chose, not the default.
      const { data: audit } = await svc
        .from('audit_log')
        .select('action, reason_code')
        .eq('entity_id', reservationId)
        .eq('action', 'reservation.extend')
        .order('id', { ascending: false })
        .limit(1)
        .single();
      expect((audit as { reason_code: string }).reason_code).toBe('customer_request');
    } finally {
      if (reservationId) {
        await svc
          .from('reservations')
          .update({ status: 'cancelled', cancelled_reason: 'staff_error' })
          .eq('id', reservationId);
      }
    }
  });

  test('manager: closed days can be set, and the calendar honours them', async ({ page }) => {
    // SOW L319. `venue_settings.closed_dates` has existed since 0006,
    // `assert_bookable` refuses bookings on those days and the desk greys them
    // out — but nothing could WRITE the list, so closing for Eid meant running
    // SQL against the client's production database.
    const { data: before } = await svc
      .from('venue_settings')
      .select('closed_dates')
      .single();
    const original = (before as { closed_dates: string[] | null }).closed_dates ?? [];

    // A date far enough out that no other suite is booking on it.
    const target = new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);

    try {
      await signIn(page, SEED_STAFF.manager);
      await page.goto(`${OPERATOR_URL}/admin/hours`);
      await expect(page.getByRole('heading', { name: 'Closed days' })).toBeVisible({
        timeout: 30_000,
      });

      await page.getByLabel('Add closed day').fill(target);
      await page.getByRole('button', { name: /to closed days/ }).click();
      await page.getByRole('button', { name: /Save/ }).click();

      await expect(async () => {
        const { data } = await svc
          .from('venue_settings')
          .select('closed_dates')
          .single();
        expect((data as { closed_dates: string[] }).closed_dates).toContain(target);
      }).toPass({ timeout: 20_000 });

      // The desk now refuses to draw a grid for that day.
      await page.goto(`${OPERATOR_URL}/desk`);
      await page.locator('input[type="date"]').fill(target);
      await expect(page.getByText('The venue is closed on this date.')).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      // Put the venue back exactly as it was.
      const owner = await signedInClient(SEED_STAFF.manager);
      try {
        await appRpc(owner, 'set_opening_hours', { p_closed_dates: original });
      } finally {
        await owner.auth.signOut();
      }
    }
  });
  test('manager: an overnight close (09:00 to 02:00) survives a save and reload', async ({
    page,
  }) => {
    // The regression test for a real data-loss bug. Touch trades 09:00 -> 02:00,
    // which venue_settings stores as TWO windows on adjacent calendar days:
    // [["00:00","02:00"],["09:00","24:00"]]. This screen used to read windows[0]
    // and write [[open, close]], so simply opening /admin/hours and pressing Save
    // silently DELETED the inherited 00:00-02:00 tail on every day -- and with it
    // the venue's ability to take a booking after midnight.
    const { data: before } = await svc.from('venue_settings').select('opening_hours').single();
    const original = (before as { opening_hours: unknown }).opening_hours;

    try {
      await signIn(page, SEED_STAFF.manager);
      await page.goto(`${OPERATOR_URL}/admin/hours`);
      // level 1: the page title; the settings section repeats it as an h2.
      await expect(page.getByRole('heading', { name: 'Opening hours', level: 1 })).toBeVisible({
        timeout: 30_000,
      });

      // The seed already ships Touch's real hours, so the round trip is what
      // matters: read 09:00/02:00, save untouched, and still read 09:00/02:00.
      const opens = page.getByLabel('Opens');
      const closes = page.getByLabel('Closes');
      await expect(opens.first()).toHaveValue('09:00');
      await expect(closes.first()).toHaveValue('02:00');
      // The close is on the following day, and the screen has to say so.
      await expect(page.getByText('next day').first()).toBeVisible();

      // Save stays disabled until something is edited. Edit and put the value
      // back: the form is dirty, the hours are exactly what was loaded.
      await opens.first().fill('10:00');
      await opens.first().fill('09:00');
      await page.getByRole('button', { name: /Save/ }).click();

      // Both windows still present in the database, on every day.
      await expect(async () => {
        const { data } = await svc.from('venue_settings').select('opening_hours').single();
        const hours = (data as { opening_hours: Record<string, [string, string][]> })
          .opening_hours;
        for (const day of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) {
          expect(hours[day]).toEqual([
            ['00:00', '02:00'],
            ['09:00', '24:00'],
          ]);
        }
      }).toPass({ timeout: 20_000 });

      // And the screen reads them back as one human pair, not as two rows.
      await page.reload();
      await expect(opens.first()).toHaveValue('09:00');
      await expect(closes.first()).toHaveValue('02:00');

      // The desk grid draws one continuous trading night: it must reach past
      // midnight rather than stopping at 24:00 with a dead 02:00-09:00 band.
      await page.goto(`${OPERATOR_URL}/desk`);
      await expect(page.getByText('11:00 PM').first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('1:00 AM').first()).toBeVisible();
      await expect(page.getByText('5:00 AM')).toHaveCount(0);
    } finally {
      const manager = await signedInClient(SEED_STAFF.manager);
      try {
        await appRpc(manager, 'set_opening_hours', { p_opening_hours: original });
      } finally {
        await manager.auth.signOut();
      }
    }
  });

  test('cashier: override a price, show the bill, refund with items', async ({ page }) => {
    // The RPCs behind all three have been granted and tested since the first
    // drops. Nothing called them.
    await voidOpenTabsByLabel(svc, REFUND_ORDER);

    await signIn(page, SEED_STAFF.manager);
    // A manager lands on the desk (homeRoute), not the till.
    await page.goto(`${OPERATOR_URL}/till`);
    await expect(page.getByRole('heading', { name: 'Floor', exact: true })).toBeVisible({
      timeout: 30_000,
    });

    await openCounterOrder(page, REFUND_ORDER);

    await page.getByRole('button', { name: /Hot Drinks/ }).click();
    await page.getByRole('button', { name: /^Turkish Coffee/ }).click();
    const turk = page.getByRole('dialog', { name: 'Turkish Coffee' });
    await turk.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(turk).toBeHidden();
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page.getByText('3,000 IQD').first()).toBeVisible();

    // ---- price override (L450-451): PIN + reason, same as a discount -----
    // A sent line keeps Change price / Void behind a press on the line itself.
    await page.getByRole('button', { name: /Turkish Coffee.*change price or void/ }).click();
    await page.getByRole('button', { name: /^Change price — .*Turkish Coffee/ }).click();
    const override = page.getByRole('dialog', { name: 'Change price' });
    await override.getByLabel('New price each').fill('2500');
    await override.getByRole('button', { name: 'Change price' }).click();
    const pin = page.getByRole('dialog', { name: 'Change price' }).last();
    await choose(pin.getByLabel('Reason'), 'staff_error');
    await pin.getByLabel('Manager PIN').fill('380517');
    await pin.getByRole('button', { name: /Confirm|Apply|Change price/ }).last().click();

    await expect(async () => {
      // !orders_tab_id_fkey: 0133 added a second tabs <-> orders foreign key, so
      // a bare embed is PGRST201 and `data` comes back null. The error was being
      // dropped on the floor, which turned that into "Cannot read properties of
      // null (reading 'orders')" twenty seconds later — throw it instead.
      const { data, error: embedErr } = await svc
        .from('tabs')
        .select('id, orders!orders_tab_id_fkey(order_items(unit_price_iqd))')
        .eq('label', REFUND_ORDER)
        .in('status', ['open', 'awaiting_payment'])
        .single();
      if (embedErr) throw new Error(`tabs query failed: ${embedErr.code} ${embedErr.message}`);
      const prices = (data as { orders: { order_items: { unit_price_iqd: number }[] }[] }).orders
        .flatMap((o) => o.order_items)
        .map((i) => i.unit_price_iqd);
      expect(prices).toContain(2500);
    }).toPass({ timeout: 20_000 });

    // ---- the guest bill (L456) -------------------------------------------
    await page.getByRole('button', { name: 'Bill', exact: true }).click();
    const bill = page.getByRole('dialog', { name: 'Bill' });
    await expect(bill).toContainText('Turkish Coffee');
    await expect(bill).toContainText('2,500 IQD');
    // The dialog chrome has its own icon button named "Close" (shell Modal);
    // the footer button is the last one.
    await bill.getByRole('button', { name: 'Close' }).last().click();

    // ---- settle, then refund with the item going back to stock (L453) ----
    await page.getByRole('button', { name: 'Cash', exact: true }).click();
    // Run alone (--grep), no earlier test left this cashier's shift open (wave 5 §8 Q30).
    await passShiftGate(page);
    const cash = page.getByRole('dialog', { name: 'Cash' });
    await cash.getByLabel('Tendered').fill('2500');
    await cash.getByRole('button', { name: 'Record payment' }).click();
    await expect(cash).toBeHidden();
    await answerBringTo(page);
    await expect(page.getByText('Tab settled.')).toBeVisible();

    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    const refund = page.getByRole('dialog', { name: 'Refund' });
    await refund.getByLabel('Amount to refund').fill('2500');
    await refund.getByLabel('Turkish Coffee').fill('1');
    await refund.getByRole('button', { name: 'Refund', exact: true }).click();
    const refundPin = page.getByRole('dialog', { name: 'Refund' }).last();
    await choose(refundPin.getByLabel('Reason'), 'quality');
    await refundPin.getByLabel('Manager PIN').fill('380517');
    await refundPin.getByRole('button', { name: /Confirm|Apply|Refund/ }).last().click();

    // The audit row is the acceptance test: a refund traceable to a named
    // actor, with a reason.
    await expect(async () => {
      const { data } = await svc
        .from('audit_log')
        .select('action, reason_code, authorizer_id')
        .eq('action', 'payment.refund')
        .order('id', { ascending: false })
        .limit(1)
        .single();
      expect((data as { reason_code: string }).reason_code).toBe('quality');
      expect((data as { authorizer_id: string | null }).authorizer_id).not.toBeNull();
    }).toPass({ timeout: 20_000 });
  });
});