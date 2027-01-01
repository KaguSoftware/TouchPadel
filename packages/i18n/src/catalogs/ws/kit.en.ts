/**
 * Shared presentational-component strings (spec §07): status indicators,
 * async states, governance prompts, tables. Owned by the shell lane.
 */
export const kitEn = {
  /**
   * The stepped create dialogs (components/StepWizard.tsx). Review is a page
   * after the steps, never counted as one: four steps read "Step 1 of 4".
   */
  wizard: {
    menu: 'Steps',
    stepOf: 'Step {n} of {total}',
    allDone: 'All {total} steps done',
    progress: '{done} of {total} done',
    review: 'Review',
    change: 'Change',
    changeLabel: 'Change {what}',
  },
  async: {
    loading: 'Loading…',
    empty: 'Nothing here yet.',
    error: 'This could not be loaded.',
    retry: 'Try again',
    offlineHint: 'You may be offline. The last known data is shown where available.',
  },
  /**
   * Rulebook 9.2: "empty" is three different situations and they need three
   * different sentences. `async.empty` above is the *initial* one ("nothing
   * yet") and stays where it is; a filtered list that matched nothing must not
   * tell staff the system is empty, and a queue that is genuinely clear should
   * say so positively rather than apologise.
   */
  empty: {
    filtered: 'Nothing matches those filters.',
    nothingToDo: 'Nothing needs your attention.',
    clearFilters: 'Clear filters',
  },
  filters: {
    active: 'Active filters',
    remove: 'Remove filter: {label}',
    clearAll: 'Clear all',
  },
  bookingStatus: {
    pending: 'Held',
    confirmed: 'Confirmed',
    arrived: 'Arrived',
    completed: 'Completed',
    cancelled: 'Cancelled',
    no_show: 'No-show',
    expired: 'Expired',
  },
  paymentStatus: {
    unpaid: 'Unpaid',
    partial: 'Partly paid',
    paid: 'Paid',
    refunded: 'Refunded',
    unknown: 'Payment unknown',
  },
  tabStatus: {
    open: 'Open',
    awaiting_payment: 'Awaiting payment',
    settled: 'Settled',
    void: 'Void',
  },
  reservationKind: {
    booking: 'Booking',
    hold: 'Hold',
    maintenance: 'Blocked',
    // A lesson's court row (coaching operator.md §5.20).
    lesson: 'Lesson',
  },
  flags: {
    vip: 'VIP',
    birthday: 'Birthday',
    payment_note: 'Payment note',
    special_request: 'Special request',
    deposit_exempt: 'No deposit needed',
    // Open matches (operator.md §5.15): set by app.set_match_ban, never by the
    // flags editor. Its label is a ban code, read through matchBanReason.
    match_ban: 'Banned from open matches',
    // 0449: the full ban, set by app.set_customer_ban; its label is the desk's reason.
    ban: 'Banned',
    matchBanReason: {
      conduct: 'Conduct',
      no_shows: 'Repeated no-shows',
      reported: 'Reported by players',
      other: 'Other',
    },
  },
  pin: {
    title: 'Manager authorisation',
    lead: 'Enter a manager PIN to {action}.',
    pin: 'PIN',
    confirm: 'Authorise',
    cancel: 'Cancel',
  },
  reason: {
    code: 'Why?',
    otherLabel: 'What is the reason?',
    otherPlaceholder: 'Write the reason',
    otherRequired: 'Write the reason to continue',
    // noteMode="optional" (open matches, operator.md §5.15.2): a note under every code.
    noteLabel: 'Note (optional)',
    notePlaceholder: 'Add a note',
    confirm: 'Continue',
    cancel: 'Cancel',
  },
  refused: {
    title: 'Not allowed for your role',
    body: '{action} needs the {role} role. The control stays here so you can see what is available; ask someone with that role to do it.',
  },
  conflict: {
    // The desk's clashes: a slot, a court or a tournament's time already held.
    title: 'Time clash',
    body: 'Someone else took this slot or changed this record first. Nothing was saved.',
    dismiss: 'Understood',
  },
  table: {
    sortAsc: 'Sorted ascending',
    sortDesc: 'Sorted descending',
    noRows: 'No rows match.',
    rowsOf: '{shown} of {total}',
    page: 'Page {page} of {count}',
    prev: 'Previous page',
    next: 'Next page',
    rowActions: 'Row actions',
    rowActionsFor: 'More actions for {name}',
  },
  search: {
    placeholder: 'Search…',
    // Deliberately not "Clear search": a second control whose accessible name
    // contains "Search" makes every getByLabel('Search') in the suite ambiguous.
    clear: 'Clear',
  },
  comparison: {
    none: 'No comparison',
    previousPeriod: 'Previous period',
    sameLastYear: 'Same period last year',
    vs: 'vs {label}',
    noPrevious: 'No earlier data',
  },
  dateRange: {
    label: 'Date range',
    today: 'Today',
    yesterday: 'Yesterday',
    thisWeek: 'This week',
    lastWeek: 'Last week',
    thisMonth: 'This month',
    lastMonth: 'Last month',
    last30: 'Last 30 days',
    custom: 'Custom',
    from: 'From',
    to: 'To',
    apply: 'Apply',
    /** Empties the pick in the calendar panel so a fresh range can be chosen; nothing changes until Apply. */
    clear: 'Clear',
    /** The field's words after Clear, before a new range is picked. */
    pickDates: 'Pick dates',
    /** The calendar panel's name for screen readers. */
    panel: 'Choose dates',
    /** Column heads, Sunday first, comma-separated. */
    weekdays: 'Su,Mo,Tu,We,Th,Fr,Sa',
    prevMonth: 'Previous month',
    nextMonth: 'Next month',
    prevYear: 'Previous year',
    nextYear: 'Next year',
    prevYears: 'Earlier years',
    nextYears: 'Later years',
    chooseMonth: 'Choose month and year',
    chooseYear: 'Choose year',
  },
  export: {
    /** The file is a styled .xlsx workbook, so the button does not name a format. */
    csv: 'Export',
    exporting: 'Exporting…',
    scope: 'Current filters and dates',
  },
  drill: {
    title: 'Transactions behind this figure',
    empty: 'No transactions in this range.',
    close: 'Close',
  },
  /** The on-screen keyboard of the touch stations (components/TouchKeyboard.tsx). */
  osk: {
    shift: 'Shift',
    backspace: 'Delete',
    enter: 'Enter',
    space: 'space',
    switchLang: 'Switch language',
    symbols: 'Numbers and symbols',
    letters: 'Letters',
    hide: 'Hide keyboard',
    keyboard: 'Keyboard',
    show: 'Show keyboard',
    noField: 'There is nothing to type into on this screen.',
  },
  keypad: {
    clear: 'Clear',
    backspace: 'Delete',
    confirm: 'Confirm',
    thousand: '000',
  },
  change: {
    due: 'Due',
    tendered: 'Tendered',
    change: 'Change',
    short: 'Short by {amount}',
  },
  bilingual: {
    en: 'English',
    ar: 'Arabic',
    missingOther: 'Shown in {lang} — no {other} text entered.',
  },
  actions: {
    save: 'Save',
    saving: 'Saving…',
    discard: 'Discard changes',
    edit: 'Edit',
    remove: 'Remove',
    add: 'Add',
    create: 'Create',
    back: 'Back',
    open: 'Open',
    details: 'Details',
    more: 'More',
    refresh: 'Refresh',
    unsaved: 'Unsaved changes',
    dirtyLeave: 'You have unsaved changes',
    dirtyLeaveBody: 'Everything you changed here will be lost. Are you sure you want to close?',
    dirtyLeaveConfirm: 'Discard changes',
    dirtyLeaveCancel: 'Keep editing',
    /** Shown when a click outside a must-answer dialog is refused (Modal requireChoice). */
    chooseOne: 'Choose one of the options to continue',
  },
  /** A capped stacking list's control (components/kit.tsx ViewMore). */
  /** The Breakdown cards (components/BreakdownCards.tsx): the frame's pager and its note. */
  breakdown: {
    about: 'About {title}',
    back: 'Earlier cards',
    more: 'More cards',
    hint: 'Click any figure to see the transactions behind it.',
  },
  list: {
    viewMore: 'View more ({count})',
    showLess: 'Show less',
  },
  /** Accessible name of the InfoTip's default trigger (components/InfoTip.tsx). */
  infoTip: {
    label: 'More about this',
  },
  /** The zoomed-out month shared by the desk calendar and the observe boards. */
  calendar: {
    month: 'Month',
    zoomOutHint: 'Zoom out to the month',
    zoomInHint: 'Zoom back into the day',
    prevMonth: 'Previous month',
    nextMonth: 'Next month',
    closed: 'Closed',
    fewer: 'Fewer',
    more: 'More',
    scaleNote: 'Shaded against the busiest day of the month.',
    busiest: 'Busiest: {date} · {count}',
    bookings: '{count} bookings',
    bookingsOne: '{count} booking',
    tabs: '{count} tabs',
    tabsOne: '{count} tab',
  },
  common: {
    on: 'On',
    off: 'Off',
    all: 'All',
    none: 'None',
    unknown: 'Unknown',
    today: 'Today',
    now: 'now',
    minutes: '{minutes} min',
    hours: '{hours} h',
    until: 'until {time}',
    by: 'by {name}',
    at: 'at {time}',
    edited: 'edited',
    required: 'Required',
    optional: 'Optional',
    readOnly: 'Read-only',
    temporary: 'Temporary',
    readOnlyStock: 'Set by stock — not a toggle',
    /** The unit, not the number: Arabic uses U+066A, so it cannot be a literal. */
    percent: '%',
  },
  // F-30: every printed receipt or slip, and what happens when the printer fails.
  print: {
    printed: 'Sent to the printer.',
    printing: 'Printing…',
    noPrinter: 'The receipt did not print: no receipt printer is set up on this station. Ask a manager to set one up, or use another printer.',
    failed: 'The receipt did not print. Check the printer is on, has paper and is connected, then print again.',
    again: 'Print again',
    otherPrinter: 'Use another printer',
    customerCopy: 'Customer copy',
    venueCopy: 'Venue copy',
    waitingSync: 'Payment saved on this station. It is confirmed when the connection is back.',
  },
} as const;
