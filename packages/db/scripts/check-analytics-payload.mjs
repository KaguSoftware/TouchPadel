/**
 * Analytics payload gate — SEC-29.
 *
 * The owner's insights screen gathers `app.analytics_*` output and POSTs it to
 * `analytics-insights`, which forwards it to Groq — a third-party LLM provider,
 * outside this system and outside the venue's country. Whatever those functions
 * return LEAVES.
 *
 * So the question is not whether the analytics are owner-only (they are —
 * app.analytics_guard is is_staff('owner')). It is what is IN them. A guest id,
 * a phone or a name in an aggregate is a guest record sent to a processor the
 * privacy notice does not cover and the guest never agreed to.
 *
 * Today none of them return one — these are sales aggregates over items, hours
 * and price bands. This gate exists because the natural next feature is "show me
 * my regulars", and the natural way to build it is to add customer_id to an
 * existing analytics function, which is a privacy decision that would otherwise
 * arrive as an ordinary product commit.
 *
 * Usage:  node scripts/check-analytics-payload.mjs
 */
import { execFileSync } from 'node:child_process';

const CONTAINER = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_touchpadel';

const psql = (sql) =>
  execFileSync(
    'docker',
    ['exec', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-t', '-A', '-c', sql],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );

/**
 * Identity, as a JSON KEY the function emits. Matched against the keys of
 * jsonb_build_object and against `returns table` column names.
 *
 * `name` alone is allowed: `item_name`, `category_name` and `day_name` are the
 * substance of a sales report. What must never appear is a key naming a PERSON
 * or carrying a handle back to one.
 *
 * 2026-11-12 (0421, Majed's decision): the OWNER assistant's five tools
 * (cash_closes, costs_summary, safe_summary, wages_summary,
 * attendance_summary) read the safe ledger, wages, advances, deductions,
 * reward bonuses and attendance by name. They are app.assistant_* functions
 * with no client grant, reached only through app.assistant_run_tool, so this
 * gate does not scan them, and these patterns stay as they are: what goes to
 * analytics-insights and release-review is still walled off.
 */
const FORBIDDEN = [
  /guest_id/i, /guest_name/i, /guest_phone/i,
  /customer_id/i, /customer_name/i, /customer_phone/i,
  /profile_id/i, /auth_user_id/i, /\bphone\b/i, /email/i, /full_name/i,
  /\buser_id\b/i, /session_id/i, /device_id/i,
  // hiring (build-contracts §2.12): a tripwire only. No scanned function
  // touches a candidate; one that ever did would be sending a job applicant's
  // name or phone to the LLM.
  /candidate_name/i, /candidate_phone/i,
  // salary_deductions (wave5-addendum §2.5): a tripwire only. A deduction is
  // money about a named person and never reaches an LLM.
  /deduction/i,
  // 0314 (Phase 2): a guest's public handle and their date of birth (0302).
  /username/i, /birth_date/i,
  // wages and attendance (0270-0271): a tripwire only. A salary, a payment or
  // a late arrival is money or conduct about a named person. Not /attendance/:
  // open matches mark a seat's attendance (0262), which is not a person's pay.
  /salary/i, /wage/i, /late_minutes/i, /early_leave/i,
  // incident_reports (wave5-addendum §2.6): a tripwire only. Who was
  // involved in an incident may name a guest.
  /people_involved/i,
  // Open matches (0256 onwards, docs/design/open-matches/db.md D31): the name
  // parts and gender a player gives, a match's invite token, and the ids that
  // point at the organiser, a reporter, a reported player or a block.
  /given_name/i, /family_name/i, /\bgender\b/i, /share_token/i, /organiser_id/i,
  /reporter_id/i, /reported_id/i, /blocker_id/i, /blocked_id/i,
  // Coaching (docs/design/coaching/db.md §4.7.10, R42): the friends a guest
  // brings and a student are guest identity everywhere.
  /friend_names/i, /student/i, /share_bp/i,
  // 0368 (customers contracts §1): the club's judgment of a player's level is
  // an aggregate on the People cards and nothing more — who judged it (a
  // profile id) and their one-line note are staff text about one guest and
  // never belong in a payload that leaves the venue.
  /level_confirmed_by/i, /level_note/i,
];

/**
 * Coaching (C-28, R42): a coach's pay never reaches an LLM. The coach patterns
 * are underscore-optional so a camelCase key (coachId) is caught too; there is
 * no /display_name/i (staff and coach display names are public by design).
 * They apply to every scanned function except PERSON_MONEY_REPORTS.
 */
const COACH_FORBIDDEN = [/coach_?id/i, /coach_?name/i, /coach_?(share|iqd)/i];

/**
 * Person-money reports (R42): money about a named coach, read by managers and
 * the owner in the operator and never by the assistant
 * (tests/assistant-catalog.test.ts asserts no tool names them). Scanned for
 * guest identity like every report, exempt from the coach patterns. Money's
 * names, created in later coaching migrations (coach_statements,
 * lesson_reports); a name not created yet is simply not scanned.
 */
const PERSON_MONEY_REPORTS = ['report_coach_statements', 'report_coach_owed', 'report_lessons'];

/**
 * CLIENT-CALLABLE ONLY, and the distinction is the whole correctness of this
 * gate. `app.analytics_sales_lines` returns `guest_session_id` — it is the
 * detail table the aggregates are built FROM, and it is granted to nobody
 * (verified: EXECUTE to neither `anon` nor `authenticated`). Its identifiers
 * never leave the database because no client can call it.
 *
 * Scanning it anyway made the gate fail on a correct schema on its first run,
 * which is the fastest way to teach people to delete a gate. What leaves is what
 * a client can RETRIEVE, so that is what is judged.
 */
/**
 * LLM INPUT: functions whose output an edge function hands to a model, scanned
 * by name WHATEVER their grant (build-contracts-2026-09-23 §1.2, §2.10). The
 * client-callable rule above is right for the reports; it is wrong for these,
 * which are service-role only precisely because a function, not a client,
 * reads them and sends them on. release_review_input is the day-30 review's
 * only input (release-review); a name here that no longer exists fails the
 * gate, so a rename cannot drop the scan quietly.
 */
const LLM_INPUT = ['release_review_input'];

const fns = JSON.parse(
  psql(`select coalesce(json_agg(json_build_object(
           'name', p.proname,
           'src',  p.prosrc,
           'args', pg_get_function_arguments(p.oid),
           'ret',  pg_get_function_result(p.oid))), '[]')
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'app'
           and (((p.proname like 'analytics!_%' escape '!'
                  or p.proname like 'panel!_%' escape '!'
                  or p.proname like 'report!_%' escape '!')
                 and (has_function_privilege('anon', p.oid, 'EXECUTE')
                   or has_function_privilege('authenticated', p.oid, 'EXECUTE')))
             or p.proname = any(array[${LLM_INPUT.map((n) => `'${n}'`).join(', ')}]::text[]));`).trim(),
);
const missingLlmInput = LLM_INPUT.filter((name) => !fns.some((f) => f.name === name));

const findings = [];

for (const f of fns) {
  // Keys the function BUILDS into its result, plus any declared OUT columns.
  const keys = new Set();
  for (const m of f.src.matchAll(/'([a-z0-9_]+)'\s*,/gi)) keys.add(m[1]);
  for (const m of (f.ret ?? '').matchAll(/([a-z0-9_]+)\s+[a-z]/gi)) keys.add(m[1]);

  const patterns = PERSON_MONEY_REPORTS.includes(f.name) ? FORBIDDEN : [...FORBIDDEN, ...COACH_FORBIDDEN];
  for (const key of keys) {
    const hit = patterns.find((r) => r.test(key));
    if (hit) findings.push({ fn: f.name, key });
  }
}

console.log('Analytics payload gate — SEC-29');
console.log(`  client-callable analytics/report/panel fns    ${fns.length - (LLM_INPUT.length - missingLlmInput.length)}`);
console.log(`  LLM input fns (by name, any grant)           ${LLM_INPUT.length - missingLlmInput.length}/${LLM_INPUT.length}`);
console.log('  destination                                  third-party LLMs, via analytics-insights and release-review');

if (fns.length === 0) {
  console.error('\nFAIL  scanned nothing — the naming convention or the schema moved.');
  process.exit(1);
}

if (missingLlmInput.length > 0) {
  console.error(`\nFAIL  LLM input function(s) not found: ${missingLlmInput.map((n) => `app.${n}`).join(', ')}.`);
  console.error('A renamed model input must be renamed in LLM_INPUT too, or it leaves unscanned.');
  process.exit(1);
}

if (findings.length > 0) {
  console.error(`\nFAIL  ${findings.length} guest identifier(s) in an analytics payload:\n`);
  for (const f of findings) console.error(`  app.${f.fn}  ->  '${f.key}'`);
  console.error('\nThese payloads are POSTed to a third-party LLM provider outside the venue.');
  console.error('Aggregate the figure without the identifier, or keep the feature inside the database.');
  process.exit(1);
}

console.log('\nPASS  no guest identifier is emitted by any analytics, report or panel function.');
