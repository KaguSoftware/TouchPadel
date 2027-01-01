# apps/operator — rules for every change

The staff app (Vite + React, TanStack Router and Query) that runs inside `apps/operator-shell`
(Electron, the till) or in a browser tab for dev and tests. Written 2026-09-20 (Phase 2, Milestone 0
item 12) from `PHASE-2-PLAN.md` Part A5 plus the 09-20 code verification. Database-side rules are in
`packages/db/CLAUDE.md`.

## Commits

- No AI co-author trailer of any kind (`Co-Authored-By: Claude …`, Copilot, …). If a harness appends
  one, strip it. Root `CLAUDE.md`.
- Commit and push only when Parsa says "commit" or "push". Never run `git add`, `commit`, `stash`,
  `checkout`, `reset` or `clean` on your own.
- One commit carries the screen, its lane catalog pair
  (`packages/i18n/src/catalogs/ws/<lane>.en.ts` + `.ar.ts`) and, when an RPC changed, the
  regenerated `packages/db/src/types.gen.ts`.

## Roles and routes

- A route's roles live in `ROUTE_ROLES` (default deny) and `SUB_ROUTES`
  (`src/lib/auth.tsx:214,248`); a new screen is registered there and in `WORKSPACES`
  (`src/lib/workspaces.ts:272`) for the rail.
- `packages/db/scripts/check-assistant-coverage.mjs` reads the same route list, so a new route also
  needs a `packages/db/fixtures/assistant-coverage.json` entry.
- A capability gated inside a screen goes in `CAPABILITY_ROLES` (`src/lib/auth.tsx`, below line
  316). Never write `staff.role === '…'` inline: the RPC is the wall, this is the one place to
  change a permission (SOW L185). Four inline comparisons remain (Q4); do not add a fifth.
- What a failed role lookup means is decided in `src/lib/roleResolution.ts` (SEC-35), not by the
  caller.
- Ask `canAccess`, `can` and `permissionsFor` about the PERSON (`staff`), not `staff.role`
  (0345): a `StaffInfo` carries the second jobs the owner ticked (they open that job's pages and
  capabilities, as the server's `app.is_staff` does) and the pages the owner blocked. A bare role
  is still accepted for the tables' own tests and for naming the smallest role in a refusal. A new
  route a front-line role opens needs an `ACCESS_AREAS` entry (`packages/core/src/staff/access.ts`,
  plus the two SQL lists of 0345 in a new migration); `auth.test.ts` fails without one.

## Writes

- Every business write is an `app.*` RPC through `appRpc` (`src/lib/appRpc.ts`) or a queued mutation
  through `mutate()` (`src/lib/mutate.ts:262`). Never `supabase.from(...).insert` in the renderer
  (`CONTRIBUTING.md`); reads are fine.
- A new mutation type is registered in all six code copies, appended in the SAME order in each
  (the shell's test compares arrays): `packages/core/src/schemas/mutations.ts` (`MUTATION_TYPES` +
  a payload schema + an envelope variant), `src/lib/mutate.ts` (`DIRECT_RPC`),
  `packages/db/supabase/functions/replay/index.ts` (`MUTATION_RPCS`),
  `apps/operator-shell/src/main/ipc-validate.ts` (`MUTATION_TYPES`), `src/lib/queueResults.ts`
  (`RESULT_INVALIDATIONS`, registry keys only) and `src/features/admin/dayCloseLogic.ts`
  (`QUEUE_WRITE_KEY`, the word the day-close list shows; typed against `MutationType`).
- The one list is `packages/db/supabase/functions/_shared/mutation-types.json`;
  `src/lib/mutate.test.ts` fails when `DIRECT_RPC` drifts from it, `queueResults.test.ts` and
  `dayCloseLogic.test.ts` when their maps do, and the replay function refuses to boot.
- A refusal that arrives while `mutate()` is still waiting (8 s) throws to the caller and is shown
  beside the control; one that arrives later reaches `onFailedResult` (`src/lib/queueResults.ts`),
  which `components/QueueFailureToasts.tsx` turns into a toast and a screen may turn back into
  its own per-row message (OpenTabs removals, TabDetailPanel voids).
- Offline (0395, F-23): `appRpc` of a `QUEUEABLE_RPCS` name (`packages/core/src/schemas/mutations.ts`,
  mirrored in `_shared/mutation-types.json` `queueableRpcs` and `app.queueable_rpcs()`) is queued as
  one `rpc.queued` mutation (`src/lib/queuedRpc.ts`) instead of failing, and throws
  `SavedOfflineError` (`isSavedOffline`, "Saved on this station…"); replay runs it once through
  `app.queued_rpc`. A screen that wants the queue on purpose calls `queueRpc(fn, args)`. Adding a
  name means all three lists; never a secret setter, a day/shift/branch boundary or cash.
- Offline PINs (F-05, F-07): `mutate()` checks a payload's manager PIN against the shell's cache
  while offline (`src/lib/offlinePin.ts`, `lib/connectivity.ts`) and refuses an unknown one at once;
  the idle lock uses `verifyOwnPinOffline`. A non-authorising person's lock-screen PIN is observed
  with tier `'self'` and never authorises anything.
- Idempotency keys come from `src/lib/idem.ts` (`{station}:{mutation_type}:{ulid}`, real Crockford
  ULIDs); the queue validator and the replay function refuse anything else.
- Payloads never carry a price (`mutations.ts:13-14`) and only carry a `pin` where the server
  redacts it; a new secret field is added to `packages/db/supabase/functions/_shared/redact.ts`
  first.
- Server codes map through `MAPPED_CODES` (`src/lib/errors.ts:10`) to `op.errors.*` keys kept in
  both catalogs; edge functions are called through `src/lib/edge.ts`, which throws `EdgeError`.
- `electron`, `fs` and `node:fs` are restricted imports in the renderer (`eslint.config.mjs:21-27`);
  go through `src/ipc/bridge.ts`.
- `merge_tabs`, `record_drawer_open`, `open_day`, `close_day`, `reopen_day`, `open_till_shift`,
  `close_till_shift` and `close_till_shift_for` stay online-only by decision (Parsa 2026-09-20,
  the till shifts wave 5; the "Till online-only ops" row of the scope ledger in `HANDOFF.md`). Every
  other till money write is a queued type: `refund` (`payment.refund`), `cancel_tab`
  (`tab.cancel`), `settle_zero_tab` (`tab.settle_zero`), `void_after_send` (`order_item.void`) and
  `record_waste` (`stock.waste`) since Milestone 0 item 9 (migration 0120). A PIN-gated one carries
  `pin` in its payload; the replay function proves it first (0115).

## A typed customer becomes an account (0448, Majed 2026-11-21)

- Every screen where staff type a customer's name and phone number (New booking, Repeat booking,
  Start match, Add player, New lesson, Add student, the till's New order) calls `useDeskAccount()`
  (`src/features/desk/customers/deskAccount.ts`) just before its write, when no customer is picked:
  the account that number already has, or a new one, comes back as a `PickedCustomer` and the row
  is written against it. A new screen that takes a typed name and number does the same and shows
  `DeskAccountNote` under the two boxes.
- It never blocks the write: no number, offline, a slow or failed call all answer null and the row
  is written under the typed name as before. `found.check` (the number is somebody's under ANOTHER
  name) means show the linked customer and wait for a second press; Unlink after that sets the
  screen's `typedOnly` ref, so the typed name is kept and no account is looked for again.
- A name with no number is saved too, as an INCOMPLETE customer (no phone). It shows the
  `IncompleteBadge` wherever it appears (picker, Customers list, record), and `CompleteCustomerPhone`
  adds the number from the picked card or the record (`completeDeskAccount`); a number that
  already has its customer is refused with "Use {name} instead". An order with no name at the
  till stays the counter's number and saves nobody.
- The lesson screens pass `{ walkInsOnly: true }`: a number a person already uses in the app stays
  typed (the server links it after its owner confirms, coaching C-21, R44). The till never waits:
  the order opens first, and a number under another name is not put on the bill.

## Queries and realtime

- Shared query keys live in `QK` (`src/lib/queryKeys.ts`, re-exported by `src/lib/queries.ts`); a
  feature-private key stays in its module. `src/lib/queueResults.ts` invalidates by mutation type
  and may only name registry keys (`queueResults.test.ts`), so a new type lists its keys there.
- Realtime topics (`kds`, `courts`, `floor`, `menu`) are subscribed through `src/lib/realtime.ts`,
  which owns auth and reconnect; do not open a channel elsewhere.

## Branches (multi-venue, 2026-09-26)

- The branch a screen shows is `useVenue().branchId` (`src/lib/venue.tsx`): a registered station's
  branch, else the owner's rail switcher choice, else the person's only branch. Every Supabase call
  carries `x-station-id` and `x-venue-scope` (`src/lib/venueScope.ts`, wired into `lib/supabase.ts`);
  the server narrows staff reads to that branch (0226) and files default-based writes there (0226
  step 2c). On a registered station the station outranks the switcher, for reads and writes alike
  (0228). So a list query needs **no** `.eq('venue_id', …)`; do not add one. Staff screens read
  `venue_settings` (RLS-scoped, holds a preparing branch), not `venue_settings_public` (open branches
  only). Name the columns: since 0297 the table is granted by column and `select('*')` is refused
  (`coach_share_bp` and `coach_max_open_private` are read through `app.coaching_settings` only).
- Switching branch resets the query cache (`VenueProvider`) and remounts the routed screen (keyed on
  `branchId` in `routes/__root.tsx`), so no editor keeps another branch's draft. The first requests
  of a boot carry the branch remembered on the machine. A registered station never switches; a
  heartbeat never registers a machine (0229), so the owner's PC stays unregistered and keeps the
  switcher.
- A queued offline write carries `venueScope` (the branch in scope when it was queued); replay sends
  it as `x-venue-scope`.
- Realtime `kds`, `floor` and `courts` are per branch: `useBroadcast` maps them with `branchTopic`;
  never subscribe to `'<topic>:' + id` by hand.
- An RPC argument that names a branch (`p_venue_id`) takes `currentBranchId()`; most need none
  because the server resolves it from the headers.
- The owner's "All branches" (or a closed branch's history) exists only on report and analytics
  pages (`ReportBranchScope`, `setReportScope`), and only the report/analytics/panel RPCs carry it
  (`REPORT_RPC` in `lib/venueScope.ts`); badges, lists and writes on those pages stay on the rail's
  branch.
- Edge functions get the branch in the BODY (`venue_scope`, `venue_id`), never as a browser header:
  `handle()` (`_shared/http.ts` `CORS_HEADERS`) allows only authorization, x-client-info, apikey
  and content-type. A new header means adding it there first, or the hosted preflight fails and
  the page shows "No connection" (the local stack's Kong would hide it). `assistant-chat`
  forwards the branch server to server.
- Branch strings live in `ws.branches.*` (EN + AR).

## i18n and styling

- Strings are `ws.<lane>.*` keys from `packages/i18n/src/catalogs/ws/` (`shell`, `kit`, `courtDesk`,
  `cashier`, `prep`, `manager`, `owner`, `analytics`, `reports`, `team`), one `.en.ts` + `.ar.ts` pair per
  lane so parallel lanes never edit one file.
- The Arabic file is typed `DeepMessages<typeof xEn>`, so a missing key fails `typecheck`;
  `packages/i18n/src/__tests__/t.test.ts:35` asserts parity on the assembled catalogs.
- Colour, type and spacing come from `var(--tp-*)` tokens (`packages/ui/src/tokens/operator.ts`);
  every new colour token needs a blue-mode value in `operatorBlue.ts` (`data-mode="blue"`,
  `docs/DESIGN.md` "Blue mode"). No raw hex, no font family name in app code.
- CSS logical properties only (`marginInlineStart`, not `marginLeft`); `rtlGuardRules` in
  `packages/config/src/eslint.js` fails `lint` on a physical property or
  `textAlign: 'left' | 'right'`.
- Before adding a primitive, grep `src/components/kit.tsx` and `src/components/ui.tsx`; both exist
  and already duplicate PIN and reason prompts (Q3).

## Tests

- `*.test.ts` run under node and `*.test.tsx` under jsdom (`vitest.config.ts:27`,
  `environmentMatchGlobs`). Keep screen logic in a pure sibling
  (`src/features/admin/dayCloseLogic.ts`) with a node test next to it.
- Run `pnpm --filter @touch/operator typecheck`, `lint` and `test` and report the exact result.
  Queue, sync worker and IPC validation are tested in `apps/operator-shell`: run
  `pnpm --filter @touch/operator-shell native:node` first, then `test`, then `native:electron`
  before any `dist`.
- Playwright journeys are `e2e/tests/operator-*.spec.ts` with EN and AR projects
  (`e2e/playwright.config.ts:55-64`); `pnpm e2e` from the root.
