/**
 * `op.errors.<CODE>` for the codes that reached people as "Something went
 * wrong" until the one error catalogue (packages/i18n/src/errors.ts, 2026-10-01)
 * mapped every code a migration raises. Spread at the end of `op.errors` in
 * en.ts; mirror every key in opErrors.codes.ar.ts.
 *
 * Every app reads these keys through `errorMessageKey`, so the wording names no
 * app and fits whoever meets the code: a guest for TOO_MANY_ORDERS,
 * TOO_MANY_ITEMS, CONFIRMATION_REQUIRED, SERIES_NOT_FOUND and VERSION_INVALID,
 * staff or the owner for the rest. Each line says what happened and what to do,
 * from the code's latest `raise exception` site and its hint.
 */
export const opErrorsCodesEn = {
  // The till: payments, discounts, splits and merges.
  TENDER_CARD: 'Cash given and change are for cash payments only.',
  DISCOUNT_REQUIRES_REFUND:
    'More has been paid than the bill would be after this discount. Refund the difference first.',
  OVERRIDE_REQUIRES_REFUND:
    'More has been paid than the bill would be after this price change. Refund the difference first.',
  REFUND_QTY_EXCEEDS_LINE: 'That is more than was sold on this line. Lower the quantity.',
  TAB_MOVED: 'This line just moved to another bill. Refresh and try again.',
  MERGE_SELF: 'A bill cannot be merged into itself. Choose another bill.',
  DONOR_HAS_PAYMENTS: 'The bill you are merging already has payments. Settle or refund it first.',
  INVALID_SPLIT: 'That split is not valid. Start the split again.',
  ITEM_ASSIGNED_TWICE:
    'An item is in more than one part of the split. Put each item in one part only.',
  SPLIT_INCOMPLETE: 'Every item has to go into a part of the split. Assign the rest.',
  // Migration 0106's one-off check (never raised by an RPC).
  DUPLICATE_LIVE_BOOKING_TABS:
    'Some bookings have more than one open bill. Merge or settle the extra bills first.',
  // The kitchen.
  TICKET_CLOSED: 'This ticket is already finished, so its items cannot change.',
  // The desk: bookings and series.
  RESERVATION_MOVED: 'This booking was just changed. Refresh and try again.',
  RESERVATION_NOT_STARTED:
    'This booking has not started yet, so it cannot be marked completed or a no-show. You can cancel it instead.',
  SERIES_NOT_FOUND: 'This series of bookings cannot be found.',
  SERIES_EMPTY:
    'No booking would be made: no date in that range fits, or every date was skipped. Change the dates or how it repeats.',
  SERIES_TOO_LONG: 'A series can have at most 200 bookings. Shorten the dates.',
  SERIES_UNRESOLVED_CONFLICTS:
    'One of the dates cannot be booked because it is taken, closed, outside opening hours or has no price. Skip that date or move it to another court.',
  INVALID_PATTERN: 'Choose how the series repeats: every week, every 2 weeks or chosen days.',
  INVALID_RESOLUTION: 'A clashing date can only be skipped or moved to another court.',
  INVALID_SCOPE: 'Choose whether to cancel only the bookings still to come, or all of them.',
  // Customers: the desk's new-customer form, flags and notes.
  AUTH_USER_NOT_FOUND: 'The customer’s account was not created. Try again.',
  INVALID_LANG: 'Choose English or Arabic.',
  NAME_LENGTH: 'A name must be 1 to 80 characters.',
  NOTE_LENGTH: 'A note must be 1 to 2000 characters.',
  NOTE_NOT_FOUND: 'That note no longer exists. Refresh the page.',
  INVALID_FLAG: 'That flag cannot be set here.',
  DUPLICATE_FLAG: 'Each flag can be added only once.',
  LABEL_LENGTH: 'A flag’s label can be at most 120 characters.',
  // Ordering from the table (0211's limits on guest orders).
  TOO_MANY_ORDERS:
    'Too many orders in a short time. Please wait a moment, or ask a member of staff.',
  TOO_MANY_ITEMS:
    'This order has too many items. Send the rest as another order, or ask a member of staff.',
  // Account and terms (the guest).
  CONFIRMATION_REQUIRED: 'Confirm that you want to delete your account, then try again.',
  VERSION_INVALID: 'The terms could not be accepted. Update the app and try again.',
  // Menu, courts and rates admin.
  DUPLICATE_ID: 'The new sort order lists something twice. Refresh and try again.',
  INVALID_SELECT_RANGE:
    'The minimum number of choices cannot be more than the maximum, and the maximum must be at least 1.',
  INVALID_SERVE_TEMP: 'Choose how it is served: none, hot, cold or both.',
  TAX_GROUP_NOT_FOUND: 'That tax group no longer exists. Choose another.',
  RULE_NOT_FOUND: 'That rate rule no longer exists. Refresh the page.',
  CODE_GENERATION_FAILED: 'A new code could not be made. Try again.',
  // Stock.
  BATCH_EMPTY: 'Nothing is left in this batch to write off.',
  INVALID_MOVEMENT: 'Choose spill or spoilage as the kind of waste.',
  ALERT_NOT_FOUND: 'This alert was already dealt with, or it is gone. Refresh the list.',
  // Scanned paper (receipt-scan stores a reading only while the paper is being read).
  RECEIPT_NOT_READING: 'This receipt is no longer being read. Refresh to see where it is.',
  SLIP_NOT_READING: 'This order slip is no longer being read. Refresh to see where it is.',
  // Staff, stations and branch settings.
  CANNOT_EDIT_SELF:
    'You cannot change your own role or switch off your own account. Another owner has to do it.',
  STAFF_EXISTS: 'This person already has a staff account.',
  DEVICE_NOT_FOUND: 'That station no longer exists. Refresh the list.',
  DEVICE_REQUIRED: 'This station has no name. Set the station up again.',
  // Migration 0124's one-off check (never raised by an RPC).
  STATION_ID_UNSUPPORTED: 'This station’s name is not supported. Retire it and register it again.',
  VENUE_SETTINGS_MISSING:
    'This branch’s settings are missing. The owner needs to finish setting up the branch.',
  TG_USER_REQUIRED: 'Enter the person’s Telegram user ID.',
  // Phone sign-in's send log (service only).
  SEND_NOT_FOUND: 'That text message could not be found.',
  // The owner's assistant and the AI budget.
  ASSISTANT_UNKNOWN_SCOPE:
    'This chat cannot read that. Refresh the page and choose again from the list.',
  CONVERSATION_NOT_FOUND: 'That chat no longer exists. Refresh the page.',
  // 0422: rating an answer.
  ASSISTANT_MESSAGE_NOT_FOUND: 'That answer no longer exists. Refresh the chat.',
  ASSISTANT_NOT_RATEABLE: 'Only a finished answer in the chat can be rated.',
  ASSISTANT_OWNER_ONLY: 'Only the owner can see this. The assistant left it out.',
  JOB_NOT_FOUND: 'That job no longer exists. Refresh the page.',
  // 0423: a paused job's records changed before Continue.
  JOB_DATA_CHANGED: 'The records changed since the job paused, so the parts already read no longer match. Cancel the job and ask the question again.',
  // 2026-12-17: the assistant's action cards.
  ACTION_NOT_PENDING: 'This card was already confirmed or cancelled.',
  ACTION_EXPIRED: 'This card is more than a day old. Ask the assistant again.',
  ACTION_STALE: 'The record changed since the card was made, so nothing was changed. Ask the assistant again.',
  ACTION_UNKNOWN: 'This action is no longer available. Ask the assistant again.',
  PIN_REQUIRED: 'Type your PIN to confirm this.',
  STEP_INPUT_MISSING: 'An earlier step did not return what the next one needs, so the rest was not run.',
  COMPONENT_NOT_FOUND: 'That card no longer exists. Refresh the page.',
  COMPONENT_BUILTIN: 'Built-in cards cannot be archived.',
  COMPONENT_KEY_TAKEN: 'A built-in card already uses this name. Choose another.',
  OWNER_NOT_FOUND: 'No active owner account was found.',
  LLM_DAILY_QUOTA: 'Today’s AI limit is reached. Try again tomorrow.',
  LLM_MONTHLY_CAP:
    'This month’s AI spending cap is reached. The owner can raise it on the assistant’s Usage and limits page.',
  // Wages (0271–0272).
  WAGE_NOT_SET: 'This person has no salary for that month. Set their salary first.',
  WAGE_ALREADY_PAID:
    'That month’s wage is already marked paid, so it can no longer change. Undo the payment first if it was a mistake.',
  WAGE_CHANGED: 'This wage changed while you were looking at it. Check the new figures and confirm again.',
  // Staff rewards (0332).
  REWARD_STAFF_INVALID: 'Rewards are for waiters, cashiers and managers at this branch.',
  REWARD_INVALID: 'Set a target from 1 to 100,000 orders and a bonus or a prize.',
  REWARD_TARGET_TAKEN: 'This person already has a reward at that target.',
  REWARD_LIMIT: 'A person can have up to 5 rewards.',
  // Customer discounts (0342).
  SELF_DISCOUNT: 'You cannot set or give a discount to yourself. Ask a colleague to do it.',
  CUSTOMER_BANNED: 'This customer is banned. Lift the ban on their record first.',
  CUSTOMER_IS_STAFF: 'This is a staff member. Switch them off in Staff instead.',
  TAG_NAME_TAKEN: 'A tag with this name already exists.',
  TAG_NOT_FOUND: 'That tag no longer exists. Close and open the window again.',
  COURT_DISCOUNT_NOT_ALLOWED: 'A court discount goes on a confirmed booking only, not on an open match.',
  COURT_BILL_CLOSED: 'This booking’s bill was already closed with this discount, so it can no longer change.',
  COURT_FEE_PAID: 'The court fee for this booking is already paid, so there is nothing left to discount.',
  // The business day (0468).
  DAY_ALREADY_CLOSED: 'This business day is already closed. A manager can reopen it.',
  DAY_NOT_REOPENABLE: 'Only today’s business day can be reopened, and it has not been closed.',
  DAY_CASH_HANDED_IN: 'This day’s cash is already in the safe. Take that entry back on the Safe page first, then reopen the day.',
  // Main cash (0343) and wage advances (0344).
  MAIN_CASH_CHANGED: 'The safe changed while you were counting. Check the new figure and count again.',
  MAIN_CASH_HANDED_IN: 'This drawer was already handed in to the safe for that day. Take that entry back on the Safe page to redo it.',
  MAIN_CASH_LINKED: 'This payment belongs to a wage, an advance or a coach payment. Undo it on that page and the safe follows.',
  FILE_NOT_FOUND: 'This file is no longer here. It may have been removed; refresh the list.',
  FILE_NOT_YOURS: 'Only the owner or the person who added this file can remove it.',
  FILE_TOO_LARGE: 'This file is over 50 MB. Split it or save a smaller copy.',
  FILES_QUOTA_FULL: 'There is no room left in Files at this branch. Remove files you no longer need.',
  WAGE_ADVANCE_TOO_LARGE: 'That is more than they are still owed this month.',
  // 0387: a wage, advance or coach statement paid from the safe needs the money in it.
  SAFE_NOT_ENOUGH: 'Not enough money in the safe. Put cash into the safe first, or pay by bank transfer.',
  RECEIPT_PAID_BY_DRIVER: 'This receipt already came off a driver\'s cash. Correct the amount, or set it aside to give it back.',
  DRIVER_NOT_FOUND: 'That person is not a driver at this branch.',
  DRIVER_NOT_ENOUGH: 'That is more than the driver holds.',
  DRIVER_CASH_CHANGED: 'The driver\'s balance changed while you were counting. Check the new figure and count again.',
  DELIVERY_NO_MERGE: 'A delivery\'s bill cannot be merged with another one.',
  DELIVERY_COUNTER_ONLY: 'Only a counter order can be delivered, not a table, a booking or a court.',
  DELIVERY_DONE: 'This delivery is finished, so it cannot be changed.',
  DELIVERY_NOT_FOUND: 'This delivery is not on your list any more.',
  DELIVERY_CANCELLED: 'This delivery was cancelled.',
  DELIVERY_EMPTY: 'Nothing has been ordered on this delivery yet.',
  DELIVERY_NOT_DELIVERED: 'Mark it delivered first, then take the payment.',
  // 0390: a closed day with bookings on it.
  CLOSED_DAY_HAS_BOOKINGS: 'There are still bookings on that date. Cancel each one, mark it no-show or take its payment, then close the day.',
  // 0401 (F-70): a coach sets the level only of a linked student.
  LEVEL_NOT_LINKED: "This student's account is not linked yet. Confirm the link first, then set their level.",
  // 0384 (F-16): a page the owner blocked for this person, on the server too.
  AREA_BLOCKED: 'The owner has blocked this page for you. Ask the owner if you need it.',
  // 0386 (F-55): a setup step failed on the server.
  SETUP_FAILED: 'A setup step failed on the server. Tell the developer: it is on the Monitoring page.',
  // Gender hours (0353).
  SLOT_GENDER_RESTRICTED: 'This court is kept for women only or men only at this time. Pick another time or court.',
  // 0396 (F-57): a completed kitchen ticket comes back only within ten minutes.
  TICKET_RECALL_EXPIRED: 'This ticket was completed more than ten minutes ago, so it can no longer be brought back. Ask the till to send the order again.',
};
