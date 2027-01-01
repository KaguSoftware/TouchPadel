/**
 * send-push, staff kinds (build-contracts-2026-09-23 §2.21). Pure: no stack,
 * no network. The copy and the message shape live in
 * supabase/functions/send-push/staffStrings.ts so they run here unchanged; the
 * one list of kinds, title keys and routes is _shared/staff-push.json, which
 * app.notify_staff checks too (tests/staff-push.test.ts holds the database to
 * it) and the phone's pushRoutes.ts test reads for `routes`.
 *
 * This file ships in the send-push commit, which deploys before the staff_push
 * migration (§1.6 step 2), so nothing here may need that migration. The role
 * spec's eleven title keys (§2.24.1) shipped their copy the same way, one
 * commit ahead of staff_push_keys, which lists them in the JSON and in
 * app.notify_staff: from there the copy and the list are equal again. Wave
 * 5's eleven (wave5-addendum-2026-09-25 §2.3) shipped their copy the same
 * way, one commit ahead of staff_push_keys_wave5. Open matches' one key,
 * match_report_new, ships in the same commit as the notify_staff re-issue
 * that lists it (0261, docs/design/open-matches/guest.md §4.7.5, R43): the
 * stack test compares the JSON with that re-issue, so an earlier copy-only
 * commit would turn CI red until the migration landed.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import staffPush from '../supabase/functions/_shared/staff-push.json';
import {
  STAFF_STRINGS,
  staffMessage,
  type Lang,
} from '../supabase/functions/send-push/staffStrings.ts';

const here = dirname(fileURLToPath(import.meta.url));
const INDEX = readFileSync(resolve(here, '../supabase/functions/send-push/index.ts'), 'utf8');

const ROUTES = new Set(staffPush.routes);
/** The role spec's eleven title keys (§2.21, §2.24.1), after purchase_to_receive in the JSON, in this order. */
const ROLE_SPEC_KEYS = [
  'idea_submitted',
  'idea_started',
  'idea_declined',
  'teaching_new',
  'recipe_change_submitted',
  'recipe_change_approved',
  'recipe_change_declined',
  'shopping_to_approve',
  'shopping_declined',
  'marketing_request_new',
  'marketing_request_answered',
];
/** Wave 5's eleven title keys (wave5-addendum §2.3), after the role spec's in the JSON, in this order. */
const WAVE5_KEYS = [
  'deduction_proposed',
  'deduction_approved',
  'deduction_declined',
  'deduction_recorded',
  'incident_reported',
  'incident_reviewed',
  'content_submitted',
  'content_approved',
  'content_changes',
  'content_declined',
  'waiter_call_new',
];
/** Open matches' staff key (0261, R5/R43), after wave 5. */
const MATCH_KEYS = ['match_report_new'];
/** Loyalty's gift alert to the owners (0308, c17), last in the JSON. */
const LOYALTY_KEYS = ['loyalty_gift'];
/** A staff screenshot alert to the owners (0313), last in the JSON. */
const SCREENSHOT_KEYS = ['screenshot_taken'];
/** The shop desk's supplier price watch to the owners and shop assistants (0322), last in the JSON. */
const SHOP_KEYS = ['shop_price_changed'];
/** The scheduled checklists' due-soon and overdue pushes (0323). */
const CHECKLIST_KEYS = ['checklist_due', 'checklist_overdue'];
/** A staff reward unlocked (0333). */
const REWARD_KEYS = ['reward_unlocked'];
/** Marketing's month plan (0362). */
const PLAN_KEYS = ['plan_submitted', 'plan_approved', 'plan_changes'];
/** Protocol watch (0363): the owner's status pushes and the approval reminder, last in the JSON. */
const WATCH_KEYS = ['step_passed', 'run_done', 'run_withdrawn', 'run_scheduled', 'decision_waiting'];
const FSI = '\u2068';
const PDI = '\u2069';
const iso = (s: string) => `${FSI}${s}${PDI}`;

const STEP = { en: 'Price', ar: 'السعر' };
const payload = (title_key: string, params: Record<string, unknown> = {}) => ({
  route: 'staff-step',
  id: '11111111-2222-4333-8444-555555555555',
  title_key,
  params,
});

function msg(lang: Lang, key: string, params: Record<string, unknown> = {}) {
  const m = staffMessage(lang, 'staff_task', payload(key, params), ROUTES);
  if (!m.ok) throw new Error(m.error);
  return m;
}

describe('staff-push.json', () => {
  it('lists the four staff kinds, fifty-five title keys and nine routes, each once', () => {
    expect(staffPush.kinds).toEqual(['staff_task', 'staff_decide', 'staff_decided', 'staff_info']);
    expect(staffPush.title_keys).toHaveLength(55);
    expect(new Set(staffPush.title_keys).size).toBe(staffPush.title_keys.length);
    expect(staffPush.title_keys.slice(15, 26)).toEqual(ROLE_SPEC_KEYS);
    expect(staffPush.title_keys.slice(26, 37)).toEqual(WAVE5_KEYS);
    expect(staffPush.title_keys.slice(37, 38)).toEqual(MATCH_KEYS);
    expect(staffPush.title_keys.slice(38)).toEqual([
      ...LOYALTY_KEYS,
      ...SCREENSHOT_KEYS,
      ...SHOP_KEYS,
      ...CHECKLIST_KEYS,
      ...REWARD_KEYS,
      ...PLAN_KEYS,
      ...WATCH_KEYS,
      'receipt_to_check',
      'assistant_action',
      'delivery_new',
    ]);
    expect(staffPush.routes).toEqual([
      'staff',
      'staff-step',
      'staff-run',
      'staff-request',
      'staff-shopping',
      'staff-checklist',
      'staff-notes',
      'staff-rewards',
      'staff-delivery',
    ]);
  });

  it('has copy in both languages for exactly its title keys', () => {
    for (const lang of ['en', 'ar'] as const) {
      expect(Object.keys(STAFF_STRINGS[lang]).sort()).toEqual([...staffPush.title_keys].sort());
      for (const key of staffPush.title_keys) {
        expect(
          STAFF_STRINGS[lang][key as keyof (typeof STAFF_STRINGS)['en']].title.trim(),
        ).not.toBe('');
      }
    }
  });

  it('writes every Arabic title in Arabic', () => {
    for (const key of staffPush.title_keys) {
      const ar = STAFF_STRINGS.ar[key as keyof (typeof STAFF_STRINGS)['ar']].title;
      expect(ar).toMatch(/[\u0600-\u06FF]/);
      expect(ar).not.toBe(STAFF_STRINGS.en[key as keyof (typeof STAFF_STRINGS)['en']].title);
    }
  });
});

describe('staffMessage — the EN copy of §2.21', () => {
  const full = { step: STEP, title: 'Matcha latte' };
  const cases: Array<[string, Record<string, unknown>, string, string]> = [
    ['step_open', full, 'New task', `${iso('Price')}: ${iso('Matcha latte')}`],
    ['step_submitted', full, 'Waiting on you', `${iso('Price')}: ${iso('Matcha latte')}`],
    ['step_approved', full, 'Approved', `${iso('Price')}: ${iso('Matcha latte')}`],
    ['step_sent_back', full, 'Sent back for changes', `${iso('Price')}: ${iso('Matcha latte')}`],
    ['step_stopped', full, 'Stopped', iso('Matcha latte')],
    ['run_stopped', { title: 'Matcha latte' }, 'Stopped', iso('Matcha latte')],
    ['run_live', { title: 'Matcha latte' }, 'Launched', `${iso('Matcha latte')} is on the menu.`],
    [
      'launch_not_ready',
      full,
      'Launch postponed',
      `${iso('Matcha latte')} was not ready on the date. Open it to fix and launch again.`,
    ],
    [
      'apply_not_ready',
      full,
      'Change postponed',
      `${iso('Matcha latte')} could not be applied on the date.`,
    ],
    ['review_ready', { title: 'Matcha latte' }, '30-day review ready', iso('Matcha latte')],
    ['request_submitted', { name: 'Sara' }, 'Staff request', `${iso('Sara')} sent a request.`],
    ['request_approved', {}, 'Request approved', ''],
    ['request_rejected', {}, 'Request declined', ''],
    ['shopping_new', {}, 'Shopping list', 'New items to buy.'],
    [
      'purchase_to_receive',
      {},
      'Purchase to receive',
      'Receive it in Stock ▸ Goods in on the operator.',
    ],
    // Role spec (§2.21).
    [
      'idea_submitted',
      { name: 'Yusuf', title: 'Rose latte' },
      'New item idea',
      `${iso('Yusuf')}: ${iso('Rose latte')}`,
    ],
    [
      'idea_started',
      { title: 'Rose latte' },
      'Idea started',
      `${iso('Rose latte')} is now a new-item proposal.`,
    ],
    ['idea_declined', { title: 'Rose latte' }, 'Idea declined', iso('Rose latte')],
    [
      'teaching_new',
      { name: 'Bareq', title: 'Milk texture' },
      'New teaching',
      `${iso('Bareq')}: ${iso('Milk texture')}`,
    ],
    [
      'recipe_change_submitted',
      { name: 'Rusul', step: { en: 'Brownie', ar: 'براوني' } },
      'Recipe change',
      `${iso('Rusul')}: ${iso('Brownie')}`,
    ],
    [
      'recipe_change_approved',
      { step: { en: 'Brownie', ar: 'براوني' } },
      'Recipe change approved',
      iso('Brownie'),
    ],
    [
      'recipe_change_declined',
      { step: { en: 'Brownie', ar: 'براوني' } },
      'Recipe change declined',
      iso('Brownie'),
    ],
    [
      'shopping_to_approve',
      { name: 'Tiba' },
      'Shopping list',
      `${iso('Tiba')} added items for your OK.`,
    ],
    ['shopping_declined', {}, 'Shopping list', 'An item you added was declined.'],
    [
      'marketing_request_new',
      { name: 'Hasan', title: 'Poster' },
      'Marketing request',
      `${iso('Hasan')}: ${iso('Poster')}`,
    ],
    ['marketing_request_answered', { title: 'Poster' }, 'Marketing answered', iso('Poster')],
    // Wave 5 (wave5-addendum §2.3): no amount, reason or target on any of them.
    ['deduction_proposed', { name: 'Bareq' }, 'Pay deduction', `${iso('Bareq')} proposed a deduction.`],
    ['deduction_approved', {}, 'Deduction approved', 'Your proposal was approved.'],
    ['deduction_declined', {}, 'Deduction declined', 'Your proposal was declined.'],
    ['deduction_recorded', {}, 'Pay deduction', 'A deduction was added to your record.'],
    [
      'incident_reported',
      { name: 'Hussein', step: { en: 'Injury', ar: 'إصابة' } },
      'Incident report',
      `${iso('Hussein')}: ${iso('Injury')}`,
    ],
    ['incident_reviewed', { step: { en: 'Injury', ar: 'إصابة' } }, 'Incident reviewed', iso('Injury')],
    [
      'content_submitted',
      { name: 'Hasan', title: 'Friday reel' },
      'Content for approval',
      `${iso('Hasan')}: ${iso('Friday reel')}`,
    ],
    ['content_approved', { title: 'Friday reel' }, 'Content approved', iso('Friday reel')],
    ['content_changes', { title: 'Friday reel' }, 'Changes asked', iso('Friday reel')],
    ['content_declined', { title: 'Friday reel' }, 'Content declined', iso('Friday reel')],
    ['waiter_call_new', { title: 'T12' }, 'Guest call', `Table ${iso('T12')}`],
    // Open matches (guest.md §4.7.5): no params; names nobody.
    ['match_report_new', {}, 'Player report', 'A report about a player is waiting for review.'],
    // Loyalty (0308, c17): the manager by name; no guest, no figure.
    ['loyalty_gift', { name: 'Rana' }, 'Points gifted', `${iso('Rana')} gave a guest loyalty points.`],
    // Screenshots (0313): the person by name; the page stays off the lock screen.
    ['screenshot_taken', { name: 'Rana' }, 'Screenshot taken', `${iso('Rana')} took a screenshot in the staff app.`],
    // Supplier price watch (0322): the product by name; no price on the lock screen.
    [
      'shop_price_changed',
      { step: { en: 'Racket (Large)', ar: 'مضرب (كبير)' } },
      'Supplier price changed',
      `${iso('Racket (Large)')}: the supplier changed the price. Open Products on the shop desk to apply it.`,
    ],
    // Scheduled checklists (0323): the list by name; who ticked what stays in the app.
    [
      'checklist_due',
      { step: { en: 'Bar opening', ar: 'افتتاح البار' } },
      'Checklist due soon',
      `${iso('Bar opening')} is due soon.`,
    ],
    [
      'checklist_overdue',
      { step: { en: 'Bar opening', ar: 'افتتاح البار' } },
      'Checklist overdue',
      `${iso('Bar opening')} is past its due time. Open it to finish it.`,
    ],
    // No params: the amount, the prize and the target stay in the app.
    ['reward_unlocked', {}, 'Reward unlocked', 'You reached one of your rewards. Open the app to see it.'],
    // Marketing's month plan (0362): the sender and the month (MM/YYYY).
    ['plan_submitted', { name: 'Zainab', title: '11/2026' }, 'Content plan for approval', `${iso('Zainab')}: ${iso('11/2026')}`],
    ['plan_approved', { title: '11/2026' }, 'Content plan approved', iso('11/2026')],
    ['plan_changes', { title: '11/2026' }, 'Changes asked on the content plan', iso('11/2026')],
    // Protocol watch (0363): a step by name and the run's title; a run by its title alone.
    ['step_passed', { step: STEP, title: 'Rose latte' }, 'Step done', `${iso('Price')}: ${iso('Rose latte')}`],
    ['run_done', { title: 'Rose latte' }, 'Finished', iso('Rose latte')],
    ['run_withdrawn', { title: 'Rose latte' }, 'Withdrawn', iso('Rose latte')],
    ['run_scheduled', { title: 'Rose latte' }, 'Scheduled', iso('Rose latte')],
    ['decision_waiting', { step: STEP, title: 'Rose latte' }, 'Still waiting on you', `${iso('Price')}: ${iso('Rose latte')}`],
    ['receipt_to_check', {}, 'Receipt to check', 'A supplier receipt is waiting in Stock ▸ Goods in on the operator.'],
    ['assistant_action', { name: 'Rana' }, 'Done with the assistant', `${iso('Rana')} made a change with the assistant. The audit log says what.`],
    ['delivery_new', {}, 'New delivery', 'Open it to see the address and the order.'],
  ];

  it('loyalty_gift without the manager’s name still says what happened', () => {
    expect(msg('en', 'loyalty_gift', {}).body).toBe('A manager gave a guest loyalty points.');
  });

  it.each(cases)('%s', (key, params, title, body) => {
    const m = msg('en', key, params);
    expect(m.title).toBe(title);
    expect(m.body).toBe(body);
  });

  it('covers every title key in the list', () => {
    expect(cases.map(([k]) => k).sort()).toEqual([...staffPush.title_keys].sort());
  });
});

describe('staffMessage — params', () => {
  it('sends the step alone when the run has no title (hiring)', () => {
    expect(msg('en', 'step_open', { step: STEP }).body).toBe(iso('Price'));
    expect(msg('en', 'step_stopped', { step: STEP }).body).toBe(iso('Price'));
  });

  it('names the step in the reader’s language, falling back to the other', () => {
    expect(msg('ar', 'step_open', { step: STEP, title: 'لاتيه' }).body).toBe(
      `${iso('السعر')}: ${iso('لاتيه')}`,
    );
    expect(msg('ar', 'step_open', { step: { en: 'Price' } }).body).toBe(iso('Price'));
    expect(msg('en', 'step_open', { step: { ar: 'السعر', en: '  ' } }).body).toBe(iso('السعر'));
  });

  it('sends the title alone when a sentence has nothing to name', () => {
    expect(msg('en', 'run_live').body).toBe('');
    expect(msg('ar', 'request_submitted').body).toBe('');
    expect(msg('en', 'step_open', { step: 42, title: ['x'] }).body).toBe('');
  });

  it('isolates typed text inside an Arabic sentence', () => {
    expect(msg('ar', 'run_live', { title: 'Matcha latte' }).body).toBe(
      `${iso('Matcha latte')} في المنيو الآن.`,
    );
    expect(msg('ar', 'shopping_to_approve', { name: 'Tiba' }).body).toBe(
      `أضاف ${iso('Tiba')} أغراضًا بانتظار موافقتك.`,
    );
  });

  it('sends one half of a role-spec pair when the other is missing', () => {
    expect(msg('en', 'idea_submitted', { title: 'Rose latte' }).body).toBe(iso('Rose latte'));
    expect(msg('en', 'teaching_new', { name: 'Bareq' }).body).toBe(iso('Bareq'));
    expect(msg('ar', 'recipe_change_submitted', { name: 'Rusul' }).body).toBe(iso('Rusul'));
    expect(msg('en', 'recipe_change_approved').body).toBe('');
    expect(msg('ar', 'idea_started').body).toBe('');
  });

  it('names no amount on a deduction, and sends the title alone without a name or table', () => {
    // The params are closed to {step, title, name} (app.notify_staff), so an
    // amount can only arrive as one of those; the deduction copy reads none but name.
    expect(msg('en', 'deduction_approved', { title: '50000', step: { en: '50000' } }).body).toBe(
      'Your proposal was approved.',
    );
    expect(msg('ar', 'deduction_recorded', { name: 'Yusuf' }).body).toBe('أُضيف خصم إلى سجلّك.');
    expect(msg('en', 'deduction_proposed').body).toBe('');
    expect(msg('ar', 'waiter_call_new').body).toBe('');
    expect(msg('ar', 'waiter_call_new', { title: 'T12' }).body).toBe(`طاولة ${iso('T12')}`);
    expect(msg('ar', 'incident_reported', { name: 'Hussein', step: { en: 'Injury', ar: 'إصابة' } }).body).toBe(
      `${iso('Hussein')}: ${iso('إصابة')}`,
    );
  });

  it('names the product in its own language on a supplier price change, and still says it without one', () => {
    expect(msg('ar', 'shop_price_changed', { step: { en: 'Racket (Large)', ar: 'مضرب (كبير)' } }).body).toBe(
      `${iso('مضرب (كبير)')}: غيّر المورّد السعر. يمكنك فتح المنتجات في مكتب المتجر لتطبيقه.`,
    );
    expect(msg('en', 'shop_price_changed').body).toBe(
      'A supplier changed a price. Open Products on the shop desk to apply it.',
    );
    expect(msg('ar', 'shop_price_changed').body).toBe('غيّر أحد المورّدين سعرًا. يمكنك فتح المنتجات في مكتب المتجر لتطبيقه.');
  });

  it('names a due or overdue checklist in its own language, and still says it without one', () => {
    const step = { en: 'Bar opening', ar: 'افتتاح البار' };
    expect(msg('ar', 'checklist_due', { step })).toMatchObject({
      title: 'اقترب موعد قائمة التحقق',
      body: `${iso('افتتاح البار')}: اقترب موعد إنجازها.`,
    });
    expect(msg('ar', 'checklist_overdue', { step })).toMatchObject({
      title: 'قائمة تحقق متأخرة',
      body: `${iso('افتتاح البار')}: فات موعدها. يمكنك فتحها لإكمالها.`,
    });
    expect(msg('en', 'checklist_due').body).toBe('One of your checklists is due soon.');
    expect(msg('en', 'checklist_overdue').body).toBe(
      'One of your checklists is past its due time. Open it to finish it.',
    );
    expect(msg('ar', 'checklist_due').body).toBe('اقترب موعد إحدى قوائمك.');
    expect(msg('ar', 'checklist_overdue').body).toBe('فات موعد إحدى قوائمك. يمكنك فتحها لإكمالها.');
  });
});

describe('staffMessage — data and refusals', () => {
  it('carries {kind, route, id, title_key} and nothing else', () => {
    const m = staffMessage(
      'en',
      'staff_decide',
      { ...payload('step_submitted', { title: 'x', name: 'y' }), dedupe: 'd' } as never,
      ROUTES,
    );
    expect(m.ok && m.data).toEqual({
      kind: 'staff_decide',
      route: 'staff-step',
      id: '11111111-2222-4333-8444-555555555555',
      title_key: 'step_submitted',
    });
  });

  it('drops a route the phone does not know, and a non-string id', () => {
    const m = staffMessage(
      'en',
      'staff_task',
      { title_key: 'shopping_new', route: 'booking', id: 7 },
      ROUTES,
    );
    expect(m.ok && m.data).toEqual({ kind: 'staff_task', title_key: 'shopping_new' });
  });

  it('refuses an unknown or missing title key with UNKNOWN_TITLE_KEY', () => {
    expect(staffMessage('en', 'staff_task', payload('step_exploded'), ROUTES)).toEqual({
      ok: false,
      error: 'UNKNOWN_TITLE_KEY:step_exploded',
    });
    expect(staffMessage('ar', 'staff_task', { route: 'staff' }, ROUTES)).toEqual({
      ok: false,
      error: 'UNKNOWN_TITLE_KEY:undefined',
    });
    // Inherited names are not copy.
    expect(staffMessage('en', 'staff_task', payload('toString'), ROUTES).ok).toBe(false);
  });
});

describe('send-push/index.ts wiring', () => {
  it('reads the staff kinds and routes from the shared list and the copy from staffStrings.ts', () => {
    expect(INDEX).toMatch(
      /import staffPush from '\.\.\/_shared\/staff-push\.json' with \{ type: 'json' \};/,
    );
    expect(INDEX).toMatch(/import \{ staffMessage \} from '\.\/staffStrings\.ts';/);
    expect(INDEX).toMatch(/new Set\(staffPush\.kinds\)/);
    expect(INDEX).toMatch(/new Set\(staffPush\.routes\)/);
  });

  it('caps attempts on an unknown title key, as on an unknown kind', () => {
    const branch = INDEX.slice(
      INDEX.indexOf('STAFF_KINDS.has(row.kind)'),
      INDEX.indexOf('const s = STRINGS[lang]'),
    );
    expect(branch).toMatch(/last_error: m\.error, attempts: RETRY_CAP/);
  });

  it('keeps the booking kinds on their own copy table', () => {
    for (const kind of staffPush.kinds)
      expect(INDEX).not.toMatch(new RegExp(`^\\s+${kind}: \\{`, 'm'));
  });
});
