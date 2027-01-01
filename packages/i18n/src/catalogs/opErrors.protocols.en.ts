/**
 * `op.errors.<CODE>` for protocols and the staff phone (docs/design/protocols/
 * build-contracts-2026-09-23.md §3), spread at the end of `op.errors` in en.ts.
 * Mirror every key in opErrors.protocols.ar.ts.
 *
 * Both apps read these keys: the operator through MAPPED_CODES
 * (apps/operator/src/lib/errors.ts), the phone through CODE_TO_KEY
 * (apps/mobile/src/features/booking/errors.ts), so the wording never names an app.
 */
export const opErrorsProtocolsEn = {
  // Engine, kinds and staff pages (both maps).
  PROTOCOL_NOT_FOUND: 'That protocol could not be found.',
  PROTOCOL_NOT_READY: 'This kind of protocol is not available yet.',
  PROTOCOL_CLOSED: 'This protocol is finished or stopped, so it cannot change.',
  PLAN_DATE_PASSED: 'The first day of this plan has already started. Choose later dates.',
  STEP_NOT_OPEN: 'This step is not open yet.',
  STEP_CLOSED: 'This step is already finished.',
  STEP_NOT_OPTIONAL: 'Only optional steps can be skipped.',
  NOT_STEP_ACTOR: 'This step is for someone else.',
  NOT_DECIDER: 'Someone else decides this step.',
  SUBMISSION_DECIDED: 'This was already decided or withdrawn. Refresh to see the latest.',
  SEND_BACK_TARGET_INVALID: 'Work can only go back to this step or an earlier finished one.',
  RECORD_INVALID: 'Some details are missing or not valid. Check the form and try again.',
  TEXT_BOTH_LANGUAGES_REQUIRED: 'Fill in both English and Arabic.',
  TEXT_REQUIRED: 'Write something first.',
  TEXT_TOO_LONG: 'That text is too long.',
  TEMPLATE_CHANGED: 'Someone saved this while you were editing. Reload it and make your change again.',
  PROTOCOL_ORDER_INVALID: 'That order is not possible: a step has to come after the steps it depends on.',
  PROTOCOL_STEP_FIXED:
    'Built-in steps cannot be removed, who does them cannot change, and the price steps always need the owner’s OK.',
  LIST_TOO_LONG: 'That list is too long.',
  INVALID_ROLE: 'That role cannot be chosen here.',
  PHOTO_PATH_INVALID: 'A photo did not upload properly. Take or choose it again.',
  UPLOAD_LIMIT: 'Too many photos in a short time. Try again in a few minutes.',
  PRICE_TARGET_CHANGED:
    'This change no longer matches what was approved: an item, size, add-on, promotion, court rate, the featured discount, a lesson type or a coach’s lesson price changed since. Start a new change.',
  RELEASE_NOT_READY: 'Not ready to launch: check names, prices, photo, recipe and category.',
  NOTE_WINDOW_CLOSED: 'Notes on this item closed 30 days after its launch.',
  SPONSOR_DETAILS_REQUIRED: 'Add the sponsor or client details before starting this tournament.',
  CANDIDATE_NOT_FOUND: 'That candidate could not be found. Their details may have been deleted.',
  HIRE_ROLE_MISMATCH: 'The new account’s role does not match the position.',
  CHECKLIST_NOT_FOUND: 'That checklist could not be found.',
  // 0323: scheduled checklists.
  CHECKLIST_CLOSED: 'This checklist has ended, so it can no longer be ticked. Refresh to see the current one.',
  CHECKLIST_NO_LINES: 'Add at least one line to the list before saving it.',
  ASSIGNEE_NOT_AT_BRANCH: 'Someone you picked no longer works at this branch. Check the people and save again.',
  SHOPPING_ITEM_NOT_OPEN: 'That item is no longer on the list.',
  PURCHASE_NOT_FOUND: 'That purchase could not be found.',
  PURCHASE_ALREADY_RECEIVED: 'This purchase was already received.',
  SHOPPING_LABEL_REQUIRED: 'Pick an ingredient or write what to buy.',
  RECEIPT_REQUIRED: 'Add a photo of the receipt before you save the purchase.',
  CAMPAIGN_DRAFT_LOCKED: 'The owner has picked up this draft, so it can no longer be changed here.',
  BLOCK_RANGE_INVALID: 'Each block has to end after it starts.',
  // Menu and price writers (operator only: nothing the phone calls raises them).
  ITEM_IN_RELEASE:
    'This item is still a new-item draft. Its prices come from its release, and it goes on sale when it is launched.',
  // Wave 5 reword (addendum §2.2.2, §4.2): a launched size's or paid add-on's
  // name now changes through a price change too.
  PRICE_VIA_PROTOCOL:
    'Prices, size and add-on names, promotions, court rates, the featured-item discount, and lesson prices and court shares change through a price or promotion change in Protocols.',
  ITEM_VIA_RELEASE: 'New menu items start as “Propose a new item”, and the owner launches them.',
  LAUNCH_VIA_PROTOCOL:
    'Save it hidden, or keep the lesson type a draft. It goes on sale when the owner approves its price in a price change.',
  // Existing codes that had no op.errors string until now (both maps).
  NOT_PREPARED: 'Only prepared items can be made here.',
  NO_RECIPE: 'This item has no recipe yet. Ask a manager to add one.',
  ROLE_RETIRED: 'Kitchen is retired. Choose barista or chef assistant.',
  PROMOTION_NOT_FOUND: 'That promotion could not be found.',
  INVALID_WEEKDAYS: 'Those days of the week are not valid. Pick each day once.',
  CODE_TAKEN: 'That promo code is already used by another promotion.',
  // The staff-admin edge function's body code, for the phone's add-staff form.
  EMAIL_IN_USE: 'An account with this email already exists.',
  // Role spec (lane J, recipe_change_requests): the owner's approve of a head's
  // recipe change, when the recipe moved on since it was asked.
  RECIPE_CHANGED: 'The recipe changed after this request was sent. Ask for a new change.',
  // Wave 5 (wave5-addendum-2026-09-25 §3). The stores: transfer_stock, and every
  // path into a store (log_stock, Goods in, the driver receipt). Both maps.
  TRANSFER_SHORT:
    'That store shows less than you are moving. Move what it shows, or ask a manager to count it.',
  STORE_BEING_COUNTED:
    'That store is being counted right now. Try again when the count is finished.',
  // Till shifts: operator only (the phone never calls a till-shift RPC, addendum M7).
  TILL_SHIFT_ALREADY_OPEN: 'You already have a cashier shift open. End it before you start another.',
  TILL_SHIFT_STATION_BUSY:
    'Someone else’s shift is still open on this café cashier. It has to be counted and closed first.',
  TILL_SHIFT_NOT_FOUND: 'That cashier shift could not be found.',
  TILL_SHIFT_CLOSED: 'This shift is already closed. Refresh to see the latest.',
  TILL_SHIFT_NOT_YOURS: 'This is someone else’s shift. Closing it needs a manager’s PIN.',
  TILL_SHIFT_WRONG_STATION: 'Start and end a cashier shift at the café cashier itself, signed in there.',
  TILL_SHIFT_UNSYNCED: 'This café cashier still has sales waiting to send. Try again once they are sent.',
  // Receipt scanning (0237): Goods in and the staff phone.
  RECEIPT_NOT_FOUND: 'That receipt could not be found.',
  RECEIPT_ALREADY_DONE: 'This receipt was already put into stock or set aside.',
  RECEIPT_BUSY: 'This receipt is being read right now. Try again in a minute.',
  // The receipt's payment, and taking a receipt back (0472).
  RECEIPT_LINES_LEFT: 'Some lines of this receipt are not matched yet. Pick the item, add it as a new one, or mark the line as not stock.',
  RECEIPT_LOOKS_DOUBLE: 'This receipt looks like one that is already entered. Check it, and say it is a different one to go on.',
  RECEIPT_NOT_BOOKED: 'This receipt is not in stock, so there is nothing to pay or undo.',
  RECEIPT_ALREADY_PAID: 'This receipt is already paid.',
  RECEIPT_COUNTED_SINCE: 'Some of these items were counted after this receipt. Undo it and set it aside instead: the counted stock stays as it is.',
  // Order slips (0239): the till and the staff phone.
  SLIP_NOT_FOUND: 'That order slip could not be found.',
  SLIP_ALREADY_DONE: 'This order slip was already sent to the kitchen or set aside.',
  SLIP_BUSY: 'This order slip is being read right now. Try again in a minute.',
  // Scan hardening (0240): Goods in, the till and the staff phone.
  SCAN_REREAD_LIMIT: 'This paper was read three times already. Type the lines from the photo.',
  SCAN_USER_DAILY_LIMIT: 'You have asked for the most readings allowed today. A manager can read it, or type the lines.',
  READING_SUPERSEDED: 'Someone else read or set aside this paper meanwhile. Refresh to see it.',
  TAB_AMBIGUOUS: 'This table has more than one open tab. Choose the tab to send the order to.',
  DAY_CLOSED: 'The business day is closed. Open a new day before sending orders.',
  EMPTY_DELIVERY: 'Add at least one stock line first.',
  INVALID_LINE: 'A line has a quantity or cost that is not a number above zero. Check the lines.',
  // Marketing's content plan (0362).
  PLAN_WAITING: 'This plan is with the owner. Take it back to change it.',
  PLAN_EMPTY: 'Add at least one new idea before sending the plan.',
  IDEA_LOCKED: 'This idea was already decided, so it cannot change. Add a new idea instead.',
  IDEA_HAS_RESULT: 'A result for this idea is already with the owner or approved.',
} as const;
