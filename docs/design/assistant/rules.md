# Rules that live in no table

Read by `packages/db/scripts/build-assistant-map.mjs` (plan §3.2): every `##`
section becomes one `rule` chunk, and the whole file goes into the compact
prefix the model sees on every turn. Each section states one rule the venue
runs on and names the migration or document that decided it. Write the rule the
way the code enforces it, not the way we wish it worked.

## The assistant reads on its own and changes only what a person confirms

Reading never changes anything: every tool it calls goes through `app.assistant_run_tool` (migration 0109), a STABLE function that runs inside a read-only transaction under the person's own session, dispatches only the fixed catalog of read RPCs, and has no branch that writes (plan §2.2, §7.1). When a person asks for a change, the assistant proposes it as an action card (`packages/core/src/assistant/actions.ts`) that lists what will change; only the person's Confirm runs it, through the same RPCs the pages call and as that person. A change no action covers is answered with the page and the button that do it.

## The owner and the managers

Only the owner and a manager may open the assistant or call `app.assistant_run_tool` (`app.assistant_user`, migration 0463); cashiers, kitchen and desk staff are refused with FORBIDDEN. The owner's answers may include everything the owner can see in the app. A manager's are held to a manager's rights: their own branches, no wages (`ASSISTANT_OWNER_ONLY`), nothing from a page the owner blocked for them (`AREA_BLOCKED`), and their own chats only. An action a manager confirms is written to the audit log and told to the owner.

## Roles come from the staff row, not the token

A person's role is whatever their active `staff` row says at the moment of the call: `app.staff_role()` and `app.is_staff(...)` (migration 0003) look the row up on every statement, never a JWT claim, so a role change by the owner takes effect on the next request without a new sign-in, and a deactivated account loses every screen at once. Guests hold the same `authenticated` role as staff, which is why every RPC guards itself on its first line.

## Money is integer IQD

Every money column is a `bigint` through the domains `iqd` (never negative) and `iqd_signed` (deltas and variances) from migration 0002; there are no decimals, no floats and no fractional dinars on a bill, a report line or a day close. The one exception is the internal `unit_cost_iqd numeric(14,4)` on stock (cost per gram), which is rounded to whole dinars the moment it reaches a figure (design-data.md §2).

## Cash rounding is off

`venue_settings.cash_rounding_iqd` defaults to 1, which means no rounding (migration 0006, resolved override #1): a cash bill is charged exactly and `change_iqd` is exactly tendered minus amount. The knob exists for the venue to turn on later; today no figure has been rounded to 250 IQD.

## Prices are snapshotted by the server

Every order line's price is copied from the menu tables at the moment the order is created, by `app.create_guest_order` and `app.till_add_items` (migration 0015); clients never send a price. A later menu edit changes future orders only, and a rate rule saved on /admin/rates affects only new bookings.

## Payments, refunds, audit rows, stock movements and replays are append-only

`payments`, `refunds`, `audit_log`, `stock_movements` and `sync_replays` can only be inserted into, never updated or deleted, enforced twice: clients hold no UPDATE or DELETE grant, and a trigger (`app.forbid_mutation`, migration 0003, attached in 0005, 0015, 0018 and 0021) refuses the statement even for table owners (design-data.md §3.4). A wrong payment is corrected by a refund row, a wrong stock figure by a count adjustment movement, never by editing history.

## A discount, void, refund or price override needs a manager PIN and a reason

The money-adjustment RPCs (`apply_discount`, `override_price`, `void_after_send`, `refund`) take a PIN and a reason code, verify the PIN with `app.verify_manager_pin` (manager or owner PINs only, migration 0015), and record who applied and who authorised in the row and in the audit log; so does a seat write-off on an open match (`match_seat_write_off`, migration 0262). An invalid PIN is returned rather than raised so the five-failure lockout can engage (migration 0011); since 0105 every role may hold a PIN, but a cashier's PIN still cannot approve money.

## The business day starts at 04:00, not midnight

A row belongs to the business day given by `app.business_date(at)` (migration 0034): the venue's local wall clock shifted back by `cafe_settings.analytics_business_day_start_hour` (default 4, owner-editable on /admin/settings → Day & service), so a 01:30 sale belongs to the previous evening. Every report, analytics figure, break allowance and the panel bucket by this function; nothing reimplements it.

## Which timestamp puts a row in a day

Reports and the panel (migration 0068) bucket each source by one timestamp: reservations by `start_at` (whatever the status), settled tabs by `settled_at`, orders by `placed_at`, payments and refunds by their own `created_at`, adjustments by `created_at`, voids by the audit row's time, waste by the stock movement's time, and day closes by `closed_at`. A booking made today for next week counts next week.

## Revenue is padel plus cafe net of refunds

Since migration 0099 one number is revenue everywhere: padel revenue (`reservations.price_iqd` of bookings in status confirmed, arrived or completed) plus cafe net (settled tabs' `total_iqd - court_iqd`, minus refunds). "Cafe revenue" on its own stays gross of refunds, and average order value divides the gross cafe by orders. A tab charged to a booking carries the court on its total (migration 0053), so the court is never counted twice.

## Sales basis: settled is money, served is activity

Item-level analytics take a basis (migration 0034): `settled` counts lines of tabs in status settled and reconciles with payments (the default the pages use); `served` also counts served orders on tabs not yet paid, for "today so far". Voided lines and voided orders are never counted on either basis, and `analytics_excluded_item_ids` is applied to item rankings only, never to money totals — revenue is revenue.

## Comparison bases

The panel and `report_compare` (migrations 0068, 0103) compare with `previousPeriod` (the same number of days immediately before the range) or `sameLastYear` (the same dates one year earlier); the analytics pages use `prev` (the period before), `4w` (four weeks earlier) and `52w` (a year earlier) from `packages/core/src/analytics/range.ts`. Change is current minus previous, and a percentage change is shown only when the previous value is above zero; a key that is itself a percentage changes in points.

## Evidence floors for analytics claims

A figure is stated only when it rests on enough evidence (`packages/core/src/analytics/insightsContract.ts`): a rate is shown as a percentage only on at least 20 booked slots (otherwise "n of N"), a heat-map cell needs 4 open days, guest mix needs 15 identities, a cafe attach rate needs 10 live bookings, an ending cluster (cancellations, no-shows) needs 8 endings, and a cafe item claim needs 5 units sold or 5 views. Below the floor the assistant says the evidence is thin instead of quoting the number.

## Day close: open tabs and unsynced tills block it, unpaid bookings warn

`app.close_day` (migration 0020) refuses while any tab is open (DAY_OPEN_TABS) or any till still reports a non-empty replay queue (DAY_UNSYNCED); expected cash is the opening float plus cash payments minus cash refunds, and the variance against the counted drawer is stamped on the `day_sessions` row and never recomputed. Since migration 0106 the desk's cash and card are summed into the same close, and bookings played but not paid warn through `app.unpaid_played_bookings` without blocking.

## One live tab per booking; the court fee on a tab is what is still owed

Since migration 0106 a booking can have only one open or awaiting-payment tab (BOOKING_TAB_OPEN), and the court fee that tab carries is `app.court_fee_remaining`, the part of the booking price not yet paid, so a move or extension after payment charges only the difference and a cancelled or no-show booking charges nothing. `settle_tab` takes the total the clerk saw and raises TOTAL_CHANGED if the bill moved underneath them; a tab that owes nothing is closed with `app.settle_zero_tab`.

## The desk takes court payment into its own cash box

Court-desk staff may open, settle, merge and cancel tabs and record drawer openings (migration 0106) but cannot read `payments`, `refunds` or `tab_adjustments`; the desk gets its money figures from `app.booking_bill` and `app.booking_bill_states`, so no screen does money arithmetic. Refunds stay with managers and owners behind a PIN.

## A filling open match holds no court

An open match holds no reservation while it fills: a firm booking (any live row but a hold) of the last court free for its time cancels it and every ticket goes back. At four players the court is booked in the same transaction, or the match waits while a paying guest's hold is on the last court and keeps that court (desk bookings there are refused SLOT_TAKEN). Sources: open-matches contracts §0, R22; migration 0263.

## Open-match tickets are a bond, not a prepayment

Tickets are bought online at a chain-wide price and are not court money. A player who comes gets the ticket back and pays a full share at the desk; a no-show or an unreplaced late leaver loses it, and a lost ticket is revenue of that branch. Unused tickets are owed to players (liability) and are cashed out only by a manager or the owner, for the whole purchase once nothing of it is in play (OM-45, OM-48, R13).

## Open-match seats are marked and paid per player

A match booking is never marked no-show as a whole (MATCH_MARK_SEATS); unmarked seats count as arrived at completion or three hours after the end. A no-show's share is written off and `court_fee_remaining` nets it; a walk-out's share is written off only with a manager PIN; a match called off short cancels the booking and nobody pays (OM-47, R1, R12, R37).

## Lesson money is its own revenue line, and coaches are paid outside the till

Lesson money is part of headline revenue as its own line (`lessonRevenue`), apart from court and café money. A coach earns their share (`coach_share_bp`, 60 % by default, snapshotted on each lesson) of what was collected for their lessons less a fixed court share per session; only money collected counts. Each month the system drafts one statement per coach per branch; the branch manager or the owner approves it (no PIN) and then marks it paid with a payment reference under a manager PIN, which moves no till money: the money is handed over outside the drawer. Coach pay is never read by the assistant (coaching build contracts C-6, C-12, C-18, C-28, R4, R59).

## Lesson prices go through the owner

The venue sets every lesson price: a price per lesson type, with an optional per-coach price; a coach never sets one. A draft lesson type is edited directly, price included. Once a type is on sale, its price, court share, length, sessions and a private type's party size, and every per-coach price, change only through a price or promo change the owner approves (`lesson_price`, `lesson_launch`, `coach_price`); the owner edits directly. Switching a launched type off and on stays direct (coaching build contracts C-5, C-17, R46).

## Breaks are counted per business day; cover is recorded, not signed in

A break (migration 0105) starts and ends with the person's own PIN, counts against `cafe_settings.break_allowance_minutes` (default 60) per business day, and is never cut short — a break that runs over is recorded with the overrun. While they are away another person assigned to the station in `station_staff` (or any manager or owner) can cover by entering their PIN; the machine's session stays the first person's, and the cover is written on the `staff_breaks` row and in the audit log, not minted as a login.

## Staff requests are decided once

A staff request (leave, shift swap, wage advance, record correction; migration 0072) is immutable once submitted apart from the owner's decision block; staff withdraw rather than edit, and an approve or decline on /observation/requests is final (a decline needs a reason).

## Promotions and campaigns are never deleted

Promotions (migration 0067) are switched off, never deleted, and their redemptions are replaced rather than edited; a marketing campaign (migration 0073) moves through its statuses only through `app.set_campaign_status`, and its result is the promotion's redemptions inside the campaign window — a campaign without a promotion is "Not measurable".

## Stock: the movements ledger is the truth, batches are the index

`stock_movements` (migration 0018) is the only record of what came in and went out; `stock_batches` is a FEFO index (first expiry, first out) consumed by `app.consume_fefo` when orders are sent, and on-hand figures are sums of movements. A count (`finalize_count`, migration 0019) writes adjustment movements for the differences rather than overwriting a quantity, and an expired batch is written off through a PIN-gated RPC.

## Every write leaves an audit row

Every mutating RPC calls `app.write_audit` (migration 0005) with an action string such as `tab.settle`, `reservation.move`, `order_item.void` or `staff.pin_set`, the entity, the actor, the reason code where one was required, and before/after values; /admin/audit reads it and the assistant's `audit_page` tool reads it with before/after reduced to the changed keys. A row without a reason on an action that required one is a finding, not a formatting quirk.

## Numbers in an answer come from a tool this turn

The assistant states a figure only when a tool returned it in the current turn, cites the tool, and prefers the aggregate RPC the page itself renders (`panel_headline`, `report_*`, `analytics_*`) over adding up rows, so its number and the page's number share the same business-day and basis rules (plan §7.2). A figure it cannot source is left out, and a figure under an evidence floor is described, not quoted.
