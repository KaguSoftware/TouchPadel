# apps/mobile — rules for every change

The guest app: Expo SDK 58 with expo-router screens under `app/` and feature code under
`src/features/{assistant,auth,availability,booking,boot,cafe,coach,coaching,courtTransition,deposit,
loyalty,matches,monitoring,play,playProfile,profile,ranks,staff,tournaments}`.
Written 2026-09-20 (Phase 2, Milestone 0 item 12) from `PHASE-2-PLAN.md` Part A5 plus the 09-20
code verification. Database-side rules are in `packages/db/CLAUDE.md`.

The same app is the staff phone for a signed-in staff account (`app/staff.tsx` is Today; the pages it opens sit in `app/(staff)/`, a
nested stack like `(tournaments)` so their bar leaves with the page on the way back to Today;
`src/features/staff`): `StaffStatusProvider` decides guest or staff, `GuestTabsGate` keeps a staff
session out of the tabs, and a guest renders exactly as before. The binding shapes (routes, query
keys, the status table, the no-station-RPC rule) are
`docs/design/protocols/build-contracts-2026-09-23.md` §6 and §7.

Coach mode (`app/(coach-mode)/coach-mode*.tsx`, `src/features/coach`; `docs/design/coaching/guest.md` §4.13): a
coach is a GUEST. `CoachStatusProvider` (inside `StaffStatusProvider`) reads `coach_me` while a
reader is mounted and never changes what the staff status answers; `RequireCoach` gates every
coach-mode screen (a retired coach reaches the statements only). Guests open it from Profile, staff
who coach from the "Coach mode" row of the staff hub (C-27). Like `(staff)` it is a nested stack with its
own native bar, so the bar and its back button leave with the page (owner, 2026-10-11).
A coach fills in their own profile (`coach-mode-profile`, 0460): `usePostAuthContinue` sends them there
after sign-in while `coach_me().missing` is not empty, and reads nothing for a session without the
`app_metadata.coach` stamp. `coach-mode-students` never says whether a number has an account (0461).
A private lesson is ASKED FOR, not booked (0463, `src/features/coaching/requests.ts`): the review sends
`lesson_request_create`, always paid at the desk, and `coach-mode-requests` asks the coach a second time,
with the date and time, before `coach_answer_request`.
A coach who is not staff gets THEIR OWN TABS in place of the player's (2026-12-31, `src/features/coach/coachApp.ts`):
Schedule, Students, Free times, Coaches, Account. `GuestTabsGate` mounts `CoachTabsLayout.{ios,android}` over the same
`(tabs)` group, so `/(tabs)` is the schedule for them and no link changes; `(tabs)/index` and `(tabs)/coaches`
pick their page with `useCoachApp()`. A route only one bar shows goes in `src/navigation/coachTabs.ts`
(Android's `Tabs` draws an undeclared route). "Switch to playing" (Account) is in memory; Profile's Coach mode
row ends it. The pages both ways in share are in `src/features/coach/screens` (`tab` = as a tab).

Screenshot guard (owner call 2026-10-07): `StaffScreenGuard`
(`src/features/staff/screenGuard/`, mounted once in `app/_layout.tsx`) blocks screenshots and
recordings for every staff role except the owner (`expo-screen-capture`: Android FLAG_SECURE; iOS
cannot block a screenshot, it blanks recordings and the app switcher) and reports each screenshot it
hears of to `log_staff_screenshot` (0313) with the page from `usePathname()`, retried a few times
without signal. The owner reads the list at `app/(staff)/staff-screenshots.tsx` (Today's "Screenshots" tile),
the audit log's `staff.screenshot` rows through `audit_log_page`. The assistant is a
floating button (`src/features/assistant/AssistantFab.tsx`, drawn inside each screen by the
`(staff)` Stack's `screenLayout` so it moves with the page's transition) on staff
pages other than the assistant's own and Today, which carries the same button (`AssistantButton`)
at the end of its greeting card, where the floating one covered Sign out (owner, 2026-10-09).
Everything under `['assistant']` (its chats and usage) stays off disk (`src/lib/queryClient.ts`).
The one with the club's data is the owner's and, since 0475, a manager's
(`src/features/assistant/paid.ts`, the `assistant` access area); everyone else has the free one. An
action it proposes is a card under the stored answer (`ActionCard.tsx`, logic shared with the
operator in `@touch/core/assistant/actionCard`): nothing runs before Confirm.

Rewards (Majed, 2026-10-10; migration 0332): the owner sets each waiter's, cashier's or manager's
rewards (a number of orders placed in a business month, for an IQD bonus, a prize or both) at
`app/(staff)/staff-rewards-admin.tsx` (Today's "Rewards" tile). Each person sees only their own progress:
the navy reward track under Today's greeting (`src/features/staff/rewards/RewardTrack.tsx`, shown
only when they have a reward) and `app/(staff)/staff-rewards.tsx`. The count is `app.my_rewards`'s, never
the phone's; the phone never adds rewards up and never compares people (PRODUCT.md: nothing grades
staff). The track rolls from the count last seen on this phone (`rewards/seen.ts`) to now.

Activity monitor (Majed, 2026-10-16; migration 0341): every request from the app carries
`x-touch-app: mobile` (`global.headers` in `src/lib/supabase.ts`), which is how the server stamps a
staff member's last audited action on their phone's row rather than the operator's. While a staff
account (any role) is signed in, `StaffActivityPing` (`src/features/staff/activity/`, mounted once
in `app/_layout.tsx` beside the screenshot guard) calls `staff_activity_ping` with the page from
`usePathname()`: "active" on mount, every 60 s in the foreground and on each new page,
"background" when the app leaves the screen; `useStaffSignOut` sends "signed_out" first, waiting
1.5 s at most. Guests never ping, and every failure is silent. The timing rules are
`activity/logic.ts` (`shouldPing`, vitest). The owner reads `staff_activity_board` at
`app/(staff)/staff-activity.tsx` (Today's "Activity" tile): one card per person in name order, the
operator and the phone as two labelled parts with the server's status, "last seen" counted from
the board's server time, the last action in the desktop Audit log's words
(`ws.manager.audit.actions.*`). No break badge: breaks left the product on 2026-11-01 (F-08). Nothing ranks anyone.

Tournaments, the Play tab and Ranks (Majed, 2026-10-22 and 2026-11-01; migration 0364; Sait,
2026-10-25): the BRANCH settings decide, not the build (F-71). `EXPO_PUBLIC_TOURNAMENTS` is gone
from eas.json and nothing reads it. The Play tab (tournaments and open matches) is in the bar while
some open branch has `tournaments_enabled` or `matches_enabled` on (`playTabShown`,
`src/features/tournaments/shipped.ts`, read from `useBranches()`), stays while the list is loading or
unread, and otherwise is `hidden` (iOS) / `href: null` (Android); inside it the guest's branch decides.
Online payment (deposits, lesson pay, the ticket wallet, /tickets and /pay/*) follows
`EXPO_PUBLIC_ONLINE_PAYMENTS` (`features/deposit/enabled.ts`), "off" in every eas.json profile again
since 2026-11-01 (Majed, F-02: no online payment in this build). Open matches no longer ride on it:
a seat is paid at the desk (0370), so they follow `matches_enabled` alone and a payments-off build
never asks for a ticket. `EXPO_PUBLIC_PHONE_OTP` is "on" in production since the same day (F-46).
`src/lib/__tests__/buildFlags.test.ts` pins all three. Rankings (the players' leaderboard) is the
bar's first tab since 2026-11-12 (Majed), `app/(tabs)/ranks.tsx` around the shared
`src/features/ranks/RanksView.tsx`; Profile's Ranks row and the report screen's back open `/ranks`.
It took My reservations' slot: My reservations is now a root-stack page, `app/bookings.tsx`, opened
from Profile's "My reservations" row (and after a booking's success or a payment's status, which
return to the tabs and push it). Club is the member card and the café menu only. The leaderboard's numbers are all the server's (`ranks_board`, public
top N; `my_ranks`, the guest's own place, level, results and played bookings to report); a score is
reported at `app/ranks-report.tsx` by username (exact lookup, `ranks_find_player`) and counts only
once an opponent confirms. Everything under `['ranks']` stays off disk.

Deals and the cards (Majed, 2026-11-12; migration 0410): `app/loyalty.tsx` shows, in this order,
the points, the way to the next card with every card and its privileges under it, the next
one's written out in full (`NextCardBlock.tsx`, one block since 2026-11-15), the deals
(`DealCards.tsx`), rewards and the history. A deal is picked with `pick_deal` ("Use at the cashier") and the guest lands on the
member card, which names the picked deal beside the QR (`DealNote.tsx` in `MemberCardPanel`): the
cashier scans the card and applies it, nothing is redeemed on the phone. The Club tab lists the
deals the guest can use under the QR (`CardDeals.tsx`, `usableDeals`: open ones, picked first;
locked and used stay on Points & rewards), and picking one there scrolls back to the code instead
of leaving the tab (Majed, 2026-11-13). Points & rewards opens on the points as a plain number
with the tier beside it: the card is the Club tab's and is not drawn again there, and there is no
"Show my member card" button (a picked deal's "Show my card" still goes to it).
Everything is the
server's (`my_loyalty.tiers`, `my_deals`); the phone never works out who holds which privilege
beyond reading the ladder (`ladderPosition`, `cardHolds` in `logic.ts`; deal parsing in
`deals.ts`). `['loyalty','deals']` stays off disk (a pick restored from disk could promise a deal
already used), the pick runs now or fails now, and a server without 0410 (`PGRST202`) reads as no
deals and no ladder, never as an error.

Deal tiles and a deal's own QR (Majed, 2026-11-15; 0445): deals live on the Club tab only
(Points & rewards shows none: rewards and the cards). A deal is a full-width card, one to a row:
its picture with the deal's name over the value (`DealArt.tsx`, "B+", picked by `dealArt` in `deals.ts`): a poster on one
solid ground (blue café, navy court, navy card shade when locked or used), the value in white
with its word in green, and on the far side the photo cut in on a slanted green court line or a
drawing in the café menu's style hanging off the corner (the category's own when the deal is on
one category; the racket or the receipt from `dealDrawings.tsx` otherwise). No gradients, glow
or dark wash. A tap opens `DealSheet` (native sheet: name,
line, every fact, Redeem). Redeem (`redeem_deal`) gives the deal its own single-use TPD- code
alive 15 minutes, shown at `app/deal-voucher.tsx` like a reward's (shared `VoucherParts.tsx`);
one live code per member; the till scans it (`use_deal_voucher`). `['loyalty','deal-vouchers']`
stays off disk. Words and facts are pure (`dealText.ts`). The free drink and every card gift wait
for Redeem too (`RedeemAction.tsx`, `useCardRedeem`, `claim_card_reward`). The Club tab's points
card says "See rewards" beside the points.

Reward tiles on Points & rewards (Majed, 2026-11-16, "AD-1"; `RewardTiles.tsx`, order in the pure
`rewardLadder.ts`): two a row, cheapest first; the ones the balance covers, then a "You · 340" line
naming the next reward and its points to go, then the rest. Each tile is the navy card shade and
fills with green from the bottom as the points come in (top edge slanted, white line on it: a
skewY box with the green face counter-skewed inside, same trick as the deal photo cut). All green =
ready, Redeem on the tile (same confirm + TPV code as before). Drawing on top (racket for a court
hour, receipt for money off, a gift for an item: rewards do not say which item), the reward and its
points in the middle, Redeem or "to go" at the bottom. Theme-invariant, no gradients or glow.

Reward vouchers (Majed, 2026-11-13; migration 0415): a READY reward on Points & rewards has
Redeem. The phone's own alert confirms, `redeem_reward` takes the points at once, and
`app/reward-voucher.tsx` shows a fixed single-use QR for that one reward (`TPV-` code, grouped
under the QR for typing), a 15-minute countdown (large time + a bar that empties, amber in the
last 2 minutes) on the server's clock (`voucherMsLeft`), and Cancel (points back). The screen
polls `my_reward_vouchers` every 4 s and turns to Collected when the till scans the code; expired
and cancelled say the points are back and offer Redeem again. Codes not yet collected head Points &
rewards ("Ready to collect"). A screenshot works by Majed's call (whoever holds the code collects).
`['loyalty','vouchers']` stays off disk; pure logic is `features/loyalty/vouchers.ts`.

Clock-in (Majed, 2026-11-15; migration 0442; `docs/design/clock-in/contracts-2026-11-15.md`):
every staff member but the owner logs Start work / Finish work from the work card under Today's
greeting (`src/features/staff/clock/WorkCard.tsx`, from `my_clock`) through
`app/(staff)/staff-clock.tsx`: location ("while using" only), then the camera, scan the desk
station's `TPCLOCK:` QR (or type its 6 digits), then `clock_punch` with one fresh fix, its `mocked`
flag and the app-scoped device id. Refusals are data and each has its own words
(`clock/logic.ts`); the server decides everything. `clock/native.ts` is the ONLY file that names
expo-location or expo-camera and loads them lazily, so a binary built before them never crashes
at launch (the page says "update the app"); a guest is never asked for location. The store
privacy rows (Precise Location, Device ID) and the iOS manifest changed with it
(`privacyManifest.test.ts`). The customer "nearby offer" is NOT built: it needs its own
decision and store review.

Desk-made accounts (Majed, 2026-11-21; migration 0448): a customer the club's desk wrote down
(a booking, a seat, a lesson, an order taken with a name and a number) has a customer record and
no login. Sign in with that number is told "no account" by GoTrue; the screen then asks
`phone_sign_up_status`, and on `desk` it fills the sign-up draft's number and opens Create account
(`app/sign-in.tsx`, toast `auth.deskAccountFinish`). The person adds their details, and the code
that confirms the number claims the desk's record on the server (their bookings, bills and points
come along; the name the desk typed does not). Create account itself treats `desk` as free. There
is no password step: a phone account signs in by code (owner, 2026-10-11).

## Commits

- No AI co-author trailer of any kind (`Co-Authored-By: Claude …`, Copilot, …). If a harness appends
  one, strip it. Root `CLAUDE.md`.
- Commit and push only when Parsa says "commit" or "push". Never run `git add`, `commit`, `stash`,
  `checkout`, `reset` or `clean` on your own.
- One commit carries the screen, its keys in `packages/i18n/src/catalogs/en.ts` and `ar.ts`, and,
  when an RPC changed, the regenerated `packages/db/src/types.gen.ts`.

## Writes and errors

- Every write is an `app.*` RPC on the shared client (`src/lib/supabase.ts`). Reservation writes
  carry a per-intent idempotency key from `src/lib/idempotency.ts`
  (`{station}:{mutation_type}:{ulid}`; mobile is one logical station) passed as `p_idempotency_key`
  (`src/features/booking/api.ts:26`).
- A retry of the same intent reuses its key; a new intent gets a new key. Never mint a key inside a
  retry loop.
- Server codes map through the one shared catalogue (`ERROR_CODE_KEYS` and `errorMessageKey` in
  `packages/i18n/src/errors.ts`); `mapErrorToKey` (`src/features/booking/errors.ts:121`) applies it
  with the phone's own words, `MOBILE_OVERRIDES` (`:25`). A new code goes into the catalogue with its
  line in both catalogs (`check-error-codes` in root `pnpm security` fails on a raised code it
  lacks); an override only where the phone says it differently. `isDegradedRefusal` (`:106`) is the
  only place that recognises a degraded-mode refusal.
- The booking gate (`bookingGateState` + `bookingGateHref`, `src/features/auth/social.ts`) stands
  before every intent that ends in a court booking: a slot's hold and an open match's start or join
  (owner, 2026-09-27 and 2026-09-29; `intentBooksCourt` in `src/features/matches/pendingJoin.ts`).
  No phone → `/complete-profile`, a phone nobody verified → `/phone-sign-in`: continue mode from
  the Book tab and the post-auth continuation (the intent stays pending), back mode from Review and
  the match screens' Start / Join. The list and one's own match are browsing and pass.
- `isTransportError` (`src/lib/network.ts:42`) decides what `src/lib/queryClient.ts` retries; a
  P0001 business error is never retried and never shown as "offline".
- Auth links: only the code-exchange path in `src/features/auth/deepLink.ts`. The raw-tokens branch
  is S6 and goes in Milestone 0 item 6, as does the `app/reset-password.tsx` guard (render only
  after a recovery exchange in this session). Do not build on either.

## Queries

- Query keys are families exported next to their hooks: `availabilityKeys`
  (`src/features/availability/keys.ts`), `bookingKeys`, `profileKeys` (`src/features/*/hooks.ts`), `historyKeys` (`src/features/booking/history.ts`) and
  `matchKeys` (`src/features/matches/keys.ts`, re-exported by its `hooks.ts`), and coaching's
  `coachingKeys` (`src/features/coaching/keys.ts`, the guest's lessons) and `coachKeys`
  (`src/features/coach/keys.ts`, coach mode). Extend a family; never inline a key array in a
  component.
- Coaching (`docs/design/coaching/guest.md` §4.7): everything under `['coaching']` (the guest's
  lessons) and `['coach']` (coach mode: a roster carries students' phones, a statement the coach's
  pay) stays off disk, and every lesson and coach write runs now or fails now (CD-6,
  `src/lib/queryClient.ts`). Bookings, joins, creations and adds take
  `lessonIntentKey(intent, kind)` (`src/lib/idempotency.ts`): a guest's key is kept across
  PHONE_REQUIRED, TERMS_REQUIRED and PRICE_CHANGED, a coach's only across a transport failure.
  Cancels, the link confirm and attendance marks take none. Lesson push routes live in
  `src/features/coaching/pushRoutes.ts`.
- Open matches (`docs/design/open-matches/guest.md` §4.23): everything under `['match']` is live
  state and is never persisted (`src/lib/queryClient.ts` leaves it out of the dehydrate filter).
  `match_start` is the only match write with a key: `matchIntentKey(matchStartIntent(…))`
  (`src/lib/idempotency.ts`, `src/features/matches/logic.ts`), kept across the refusals the guest fixes and the ticket continuation
  that replays the start. Every other match write is state-idempotent and takes none. The list
  is the Play tab (`app/(tabs)/play.tsx`); the match, the start and the report sit in
  `app/(matches)/`, a nested stack like `(tournaments)` (2026-10-11); the invite link's landing
  `app/m/[token].tsx` stays on the root stack and replaces itself with the match.
- Tournaments (tournaments plan §5.2; `docs/design/tournaments/build-contracts-2026-10-03.md`):
  `tournamentKeys` (`src/features/tournaments/keys.ts`), everything under `['tournament']` stays
  off disk and register / withdraw run now or fail now. Both are state-idempotent and take no key;
  every argument is sent, nulls included. The push route and kind live in
  `src/features/tournaments/pushRoutes.ts`. The screens sit in `app/(tournaments)/`, a nested
  stack with its own native bar: the ONE exception to the root-stack rule (owner, 2026-10-09),
  so the bar and its back button leave with the page at any swipe speed. Its first screen's back
  is a native UIBarButtonItem with the system chevron; `routes.test.ts` and `back.test.ts` allow
  this group alone.
- Retry, online-pause, focus refetch and persistence are set once in `src/lib/queryClient.ts`; a
  screen does not override them.

## Native feel, direction and theme

- Native-feel rule (owner, 2026-08-24): expo-router `Tabs`, native stack with platform back
  gestures, platform pickers, switches and sheets; no web-styled custom nav
  (`docs/design/mobile-audit-2026-08-27.md` section 1.5;
  `src/navigation/TabsLayout.android.tsx:197`).
- `Text` comes from `src/i18n/text.tsx`, never from `react-native` (restricted import,
  `eslint.config.mjs:57-67`): it carries the paragraph's writing direction.
- Direction is app state from `useLocale().dir` (`src/i18n/direction.tsx`); `I18nManager`,
  `DevSettings` and `reloadAsync` are restricted imports (`eslint.config.mjs:47-72`). A language
  switch never reloads the app.
- Logical style props only (`paddingStart`, `marginEnd`, `start`, `end`); `rtlGuardRules` from
  `packages/config/src/eslint.js` fails `lint` on the physical ones, and
  `src/lib/__tests__/rtlGuard.test.ts` pins the rule.
- Colours come from `src/theme/tokens.ts` (the palette is closed, owner 2026-09-05); components
  never reference raw hex. Nothing imports `@touch/ui` any more; if it comes back, by subpath only
  (`eslint.config.mjs:39-46`), never the barrel.
- Strings live in `packages/i18n/src/catalogs/en.ts` + `ar.ts` under the shared namespaces (`auth`,
  `booking`, `profile`, `cafe`, `errors`, `degraded`, …); `packages/i18n/src/__tests__/t.test.ts:35`
  asserts key parity. Open-match strings are `matches.*` (`catalogs/matches.en.ts` + `ar.ts`, which
  spread one fragment pair per area: `matches.core`, `screens`, `book`, `wallet`, `web`); a noun
  that agrees with a number ("2 tickets") goes through `countPhrase` (`packages/i18n/src/plural.ts`,
  the six Arabic forms), and a third-person line in a women's match takes its `…F` twin
  (`byCategory`).

## Config and builds

- Env is `EXPO_PUBLIC_*`, inlined at build time (`src/lib/supabase.ts:13-14`, `app.config.ts`). A
  new variable goes into `app.config.ts` and into the `env` block of all three `eas.json` build
  profiles (`development`, `staging`, `production`); nothing goes in `extra`.
- Service-role or `sb_secret_` values never reach the bundle; `clientSecrets` lint
  (`@touch/config/eslint`) fails on them, and CI runs
  `scripts/security/check-artifact-secrets.mjs --only=mobile` on the export (`ci.yml:276`).
- Migrations reach hosted before a build that calls them. `eas` and `expo` run from `apps/mobile`,
  never the repo root. Production `eas build` and any store submit are Parsa's to run; prepare the
  command and hand it over.
- Reanimated (`react-native-reanimated` 4.7.1 with `react-native-worklets` 0.13.0, the versions Expo SDK 58
  bundles; owner, 2026-11-16) animates the Edit profile header on the UI thread
  (`src/components/ProfileHero.tsx`, geometry in `src/features/profile/heroState.ts`, whose functions are
  'worklet's). `babel.config.js` carries the worklets plugin, LAST in `plugins`; `jest.setup.ts` stands in for
  both packages. It is native code: no phone has it until the next dev client and store build.
- Native modules reach phones only in a new dev client and store build. The date-time picker
  (`@react-native-community/datetimepicker`, wrapped once in `src/components/DateTimeField.tsx`)
  is one: coach mode's pickers need the coaching build (coaching R19). So is `expo-screen-capture`
  (the screenshot guard): until the build after 2026-10-07 is installed, staff phones neither block
  nor report screenshots. On Android 13 and older nothing is reported: the report would need a media
  permission the manifest blocks (store review, 2026-11-17), so the guard no longer asks; check on a real
  phone whether Android 14 reports an attempt FLAG_SECURE blocks.

## Tests

- TWO RUNNERS, and their globs must never overlap (`jest.config.js` explains the split):
  - **vitest**, plain node, `src/**/__tests__/**/*.test.ts` — pure modules only; nothing under
    test may import `react-native` or `expo`. Put logic in
    `src/features/<x>/{assemble,logic,errors}.ts` so it is testable.
  - **jest-expo** (`preset: jest-expo/ios`), `src/smoke/**/*.smoke.test.tsx` — one smoke render
    per screen, in EN and AR: it mounts, its primary action is present by `testID`, the tree
    resolved to the right direction, and the primary's label is `makeT(locale)(<its key>)` so an
    Arabic case that rendered English fails. Mocks are global (`jest.setup.ts`); the provider tree
    is `src/test/smoke.tsx`.
- `testID` convention: `<route>.<element>`, kebab-case, dots between segments
  (`sign-in.submit`, `bookings.filter.upcoming`); a list row appends its entity id
  (`bookings.upcoming.<reservationId>`). Route = the file path minus `app/`, `(tabs)` and `.tsx`,
  with `(tabs)/index` → `book`, `booking/[id]` → `booking-detail`, `(tabs)/_layout` → `tabs`,
  `match/[id]` → `match-detail`, `m/[token]` → `match-link`, `coach/[id]` → `coach-detail`,
  `class/[id]` → `class-detail`, `lesson/[id]` → `lesson-detail`, `tournament/[id]` →
  `tournament-detail`.
  A shared component NEVER mints an id: it takes `testID?: string` and forwards it EXPLICITLY
  (`testID={testID}` — a `{...spread}` does not count, because the lint rule reads the JSX).
- `testIdRules` from `@touch/config/eslint` fails `lint` on any interactive element without one
  (and on `testID={undefined}`); `src/lib/__tests__/testIdGuard.test.ts` pins the rule. A new
  Pressable wrapper (anything under `src/components/**` that renders a `Pressable`) must be added
  to `testIdElements` in `packages/config/src/eslint.js`, or the rule never sees its call sites.
  A wrapper that derives child ids from its own takes `testID: string` (required) and forwards
  `${testID}.<child>` unconditionally. `no-restricted-syntax` is not merged by
  ESLint, so `eslint.config.mjs` composes RTL + client-secret + testID into ONE array in ONE entry.
- A new screen ships with a smoke case, or `src/navigation/__tests__/smokeCoverage.test.ts` fails:
  it walks `app/**/*.tsx` against the checked-in table in `src/smoke/routes.ts`, and reads every
  `src/smoke/*.smoke.test.tsx` to check each table route is named by exactly one suite. A case
  names its `route`; the primary id comes from the table.
- Run `pnpm --filter @touch/mobile typecheck`, `lint`, `test` and `test:smoke`;
  `pnpm --filter @touch/mobile run doctor` after any dependency change (`run`: pnpm 9 has a
  `doctor` command of its own). Report the exact result.
