/**
 * `staff.assistant.*`: the owner's and a manager's assistant on the phone (app/staff-assistant*.tsx, Today's
 * highlighted entry). The desktop's words (`ws.owner.assistant.*`) are reused in meaning, shortened
 * for a thumb: the model and the spend sit behind the chat's settings sheet; no pinning or
 * re-check on the phone yet. Mirror every key
 * in assistant.ar.ts.
 */
export const staffAssistantEn = {
  title: 'Assistant',
  /** Today's entry button: the one highlighted control on the page. */
  entry: {
    title: 'Ask the assistant',
    hint: 'Sales, bookings, stock, in plain words',
  },
  empty: {
    title: 'Ask about the business',
    body: 'It reads your live figures and says what it read. Choose what it may look at, then ask.',
    try: 'Try asking',
  },
  suggestions: {
    yesterday: 'How did we do yesterday?',
    stock: 'What is running low or about to expire?',
    courts: 'Which courts are empty this week?',
    staff: 'Who is working right now?',
  },
  composer: {
    placeholder: 'Ask a question',
    send: 'Send',
    stop: 'Stop',
    stopped: 'Stopped. What was read is kept; the answer was cut short.',
    billed: 'Each question is billed to the venue’s AI allowance.',
    locked: 'Pick what this chat reads to type a question',
    lockedHint: 'The assistant reads only what you pick, so nothing is sent until you pick at least one.',
  },
  model: {
    title: 'Model',
    default: 'Default',
    chatSaved: 'Model updated for this chat',
    next: 'Applies to the next answer.',
    defaultIs: 'Applies to the next answer. Default is {model}.',
  },
  /** The chat's settings sheet, opened from the header: what was spent, and the model. */
  settings: {
    open: 'Chat settings',
    title: 'Chat settings',
    done: 'Done',
    spend: 'Spending',
    month: 'This month',
    chat: 'This chat',
    cap: 'of {cap} monthly cap',
    loadFailed: 'Spending could not be loaded.',
  },
  scopes: {
    title: 'It may read',
    cafe: 'Cafe',
    courts: 'Courts',
    money: 'Money',
    stock: 'Stock',
    staff: 'Staff',
    customers: 'Customers',
    audit: 'Audit log',
    marketing: 'Marketing',
    engagement: 'Guest activity',
    settings: 'Settings',
    system: 'System',
    howto: 'Help',
    docs: 'Documents',
    tables: 'Any table',
    files: 'Saved files',
    turnOn: 'Turn on {scope}',
    turnOnHint: 'The assistant said this is off for this chat. Turning it on asks your last question again.',
    saved: 'Updated',
  },
  message: {
    assistant: 'Assistant',
    reading: 'Reading the data…',
    unverifiedOne: '1 figure could not be checked against the data read this turn.',
    unverifiedMany: '{n} figures could not be checked against the data read this turn.',
    gateRetried: 'The first draft used figures that were not in the data; this is the restated answer.',
    sources: 'Sources read: {n}',
    sourcesOne: 'Read 1 source',
    failed: 'could not be read',
    job: 'This needs a longer job. Open the assistant on the desktop app to see the estimate and run it.',
    retry: 'Ask again',
    cutShort: 'This answer was cut short. Ask for the rest.',
    refused: 'The assistant declined to answer this.',
  },
  /** A change the assistant prepared: nothing happens until Confirm (`ws.owner.assistant.action`). */
  action: {
    lead: 'Nothing changes until you confirm.',
    confirm: 'Confirm',
    cancel: 'Cancel',
    pinLabel: 'Your PIN',
    riskMoney: 'Money',
    riskFinal: 'Hard to undo',
    status: {
      proposed: 'Waiting for you',
      running: 'Running',
      done: 'Done',
      failed: 'Not done',
      cancelled: 'Cancelled',
      expired: 'Expired',
    },
    done: 'Done. It is in the system now.',
    failed: 'Stopped at step {step} of {total}.',
    partial: 'The first {done} step(s) were done before it stopped.',
  },
  /** The thumbs under a stored answer (0422). Icon-only: these are their accessibility labels. */
  feedback: {
    good: 'Good answer',
    bad: 'Wrong or not useful',
    failed: 'Your rating was not saved. Try again.',
  },
  errors: {
    AUTH_REQUIRED: 'Your session has ended. Sign in again to ask.',
    FORBIDDEN: 'This account cannot use this assistant.',
    NOT_CONFIGURED: 'No AI key is configured for this venue, so nothing was asked or billed.',
    LLM_DAILY_QUOTA: 'Today’s question limit is reached. It resets with the business day.',
    LLM_MONTHLY_CAP: 'This month’s AI spending cap is reached. The owner can raise it on the assistant’s Usage and limits page in the desktop app.',
    RATE_LIMITED: 'The AI vendor is busy. Wait a moment and ask again.',
    UPSTREAM: 'The AI vendor did not answer. What was read is kept; ask again.',
    TIMEOUT: 'The answer took longer than 50 seconds and was stopped. What was read is kept.',
    INVALID_REQUEST: 'The question could not be sent as written.',
    ASSISTANT_MODEL_NOT_PRICED: 'The chosen model has no rates in the pricing table, so nothing was asked or billed.',
    NOT_SAVED: 'This answer was written but could not be saved, so it will not be in the chat later. Ask again to keep it.',
    UNKNOWN: 'The assistant could not answer. Ask again.',
    CONNECTION: 'The connection was lost before the answer finished. Ask again.',
  },
  /**
   * The free assistant (owner call 2026-10-16; `assistant-free`): every other staff role's only
   * assistant, and the owner's or a manager's when they pick "The free AI" in the chat's settings. It finds
   * pages and explains how things work; it reads no data. `errors.minute` is counted
   * (`countPhrase`, the six Arabic forms).
   */
  free: {
    title: 'Free AI',
    entryHint: 'Finds pages and explains how things work',
    emptyTitle: 'Ask how things work',
    intro:
      'Free AI: finds pages and explains how things work in the app. It can’t see sales, bookings or any other data.',
    starters: {
      dayOff: 'How do I ask for a day off?',
      suggestion: 'Where do I post a suggestion?',
      incident: 'How do I report an incident?',
    },
    badge: 'Free AI · can’t see any data',
    usePaid: 'Use the paid assistant',
    choice: 'The free AI',
    choiceHint: 'Free · finds pages and explains how things work; can’t see your data',
    thinking: 'Thinking…',
    stopped: 'Stopped before the answer was finished.',
    open: 'Open {page}',
    retry: 'Try again',
    errors: {
      minute: {
        zero: 'You’ve asked a lot in a minute; try again in a moment.',
        one: 'You’ve asked a lot in a minute; try again in a second.',
        two: 'You’ve asked a lot in a minute; try again in two seconds.',
        few: 'You’ve asked a lot in a minute; try again in {count} seconds.',
        many: 'You’ve asked a lot in a minute; try again in {count} seconds.',
        other: 'You’ve asked a lot in a minute; try again in {count} seconds.',
      },
      day: 'Today’s free questions are used up; they come back tomorrow.',
      busy: 'The free AI is busy right now; try again in a minute.',
      notConfigured: 'The free AI isn’t set up yet.',
      auth: 'Your session has ended. Sign in again to ask.',
      forbidden: 'This account can’t use the free AI.',
      invalid: 'The question couldn’t be sent as written.',
      generic: 'The free AI couldn’t answer. Try again.',
    },
  },
  /**
   * What every role but the owner and managers sees in place of `free.*`: the same assistant under the name
   * "Touch AI", with no word of free or paid (owner call 2026-11-05: only the owner is to know
   * there is a paid one; managers have it too since 2026-12-29). Shared pieces (starters, thinking, errors.minute) stay in `free.*`.
   */
  touch: {
    title: 'Touch AI',
    intro:
      'Touch AI: finds pages and explains how things work in the app. It can’t see sales, bookings or any other data.',
    badge: 'Touch AI · can’t see any data',
    errors: {
      day: 'Today’s questions are used up; they come back tomorrow.',
      busy: 'Touch AI is busy right now; try again in a minute.',
      notConfigured: 'Touch AI isn’t set up yet.',
      forbidden: 'This account can’t use Touch AI.',
      generic: 'Touch AI couldn’t answer. Try again.',
    },
  },
  chats: {
    title: 'Chats',
    open: 'Chats',
    new: 'New chat',
    empty: 'No chats yet. Ask something to start one.',
    untitled: 'Untitled chat',
    reads: 'Reads: {scopes}',
    loadFailed: 'The chats could not be loaded.',
  },
  thread: {
    loadFailed: 'This chat could not be loaded.',
    notFound: 'This chat is not in your list.',
  },
  /** The AI notice before the first question (App Review 5.1.2(i); features/assistant/aiConsent.ts). */
  aiNotice: {
    title: 'Before you ask',
    body: 'Answers here are written by AI and can be wrong: check anything important.',
    data: 'What you type is sent to an outside AI provider to write the answer. The owner’s and managers’ assistant also sends the business figures it reads. The Privacy Policy names the provider.',
    accept: 'I understand, continue',
    later: 'Not now',
  },
} as const;
