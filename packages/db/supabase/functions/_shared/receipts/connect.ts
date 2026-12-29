/**
 * ============================================================================
 *  CONNECTED (2026-12-17, Majed): Claude Haiku 5.5 reads both kinds of paper.
 *  The key is RECEIPT_API_KEY, else the ANTHROPIC_API_KEY the owner assistant
 *  already uses; the model is RECEIPT_MODEL, else claude-haiku-5-5 (priced by
 *  0458). Kept cheap on purpose: the instructions, the schema and the branch's
 *  name list go in ONE cached system block (a re-read or the next paper of the
 *  same branch pays the cache-hit rate for them), the answer is minified JSON
 *  that leaves out empty fields, and nothing is retried here.
 *  The notes below are the original brief, kept for the next vendor change.
 * ============================================================================
 *
 * ============================================================================
 *  CONNECT A MODEL HERE. This is the only file that knows which AI reads the
 *  photos: supplier receipts (-> Goods in) AND waiters' order slips (-> the
 *  till). Everything around it (the photo, the spend cap, validation, matching
 *  to stock or to the menu, the review, Goods in and the till) is already
 *  built and tested with the fake reader (RECEIPT_READER=fake, fake.ts).
 * ============================================================================
 *
 * Until this function returns a reader, receipt-scan answers 503
 * RECEIPT_READER_NOT_CONFIGURED, the paper stays "uploaded", and staff type
 * the lines by hand against the photo (a manager on Goods in, a cashier on the
 * till). Nothing breaks.
 *
 * TO CONNECT ONE (Gemini, Claude Sonnet, an OpenAI-compatible vision model…):
 *
 *   1. Implement read() below with the vendor's HTTP API (plain fetch is
 *      simplest; an SDK is fine as `npm:<package>@<version>`):
 *        - system text:  input.system
 *        - user content: the image (input.imageBase64, input.mediaType)
 *                        + input.userText
 *        - output:       JSON matching input.schema; use the vendor's
 *                        structured output / JSON mode if it has one, else
 *                        paste JSON.stringify(input.schema) into the prompt
 *      The pipeline fills those per kind of paper (prompt.ts promptFor), so
 *      the same code reads receipts and order slips; input.kind is there if
 *      a vendor needs to know (a model per kind, say).
 *        - pass input.signal to fetch so the 60 s limit can cancel the call
 *          (scan.ts also gives up at 60 s on its own, but an ignored signal
 *          leaves the vendor call running and billing)
 *        - return { reading: <the parsed JSON, or the raw JSON text>,
 *                   usage: { input: <prompt tokens>, output: <output tokens> } }
 *          (whole numbers; the vendor's own counts, never estimated)
 *        - throw new ReceiptReaderError(code, message, usage?) on failure:
 *            401 / 403 (bad key, model not allowed)      -> 'NOT_CONFIGURED'
 *            the account has no credit left               -> 'NO_CREDIT'
 *            429                                          -> 'RATE_LIMITED'
 *            timeout / abort                              -> 'TIMEOUT'
 *            the answer was cut off (stop reason
 *              max_tokens / MAX_TOKENS / length)          -> 'TRUNCATED'
 *            the vendor refused the image, or the model
 *              declined (safety block, refusal)           -> 'UNREADABLE'
 *            any other HTTP or network error              -> 'UPSTREAM'
 *          The message is logged: keep it short ("HTTP 500", "stop max_tokens"),
 *          never the response body or anything that was sent.
 *        - do not retry inside read(): a retry doubles the spend, and staff
 *          can press "Read again" (each paper is read at most three times).
 *      validate.ts cleans whatever comes back; do not post-process here.
 *      Then run tests/receipt-reader-conformance.ts against the new reader
 *      (see the test case described in A below).
 *
 *   2. Store the key:  npx supabase secrets set RECEIPT_API_KEY=...
 *      (from packages/db; never in the repo or config.toml). Locally, put it
 *      in supabase/functions/.env.
 *
 *   3. Name the model: npx supabase secrets set RECEIPT_MODEL=<model id>
 *
 *   4. Price it, or it is billed at the blended fallback rate: add the model
 *      to platform_settings.llm_pricing (USD micros per million tokens,
 *      {"input":…, "cache_write":…, "cache_read":…, "output":…}) in a
 *      migration, as 0142 did for openai/gpt-oss-120b.
 *
 *   5. Check the AI budget lets it run: platform_settings.llm_daily_request_limit
 *      must be above 0 and llm_monthly_cost_cap_micros above what is spent
 *      (the owner's usage page, or app.assistant_set_monthly_cap). The
 *      assistant was gated on hosted with a limit of 0; receipts share that
 *      meter, so a 0 there answers 429 LLM_DAILY_QUOTA on every scan.
 *
 * Then redeploy receipt-scan (a push to main does it) and tap "Read again" on
 * a receipt. Vendor host names, SDK imports and key names belong in THIS file
 * only; tests/receipt-scan.test.ts fails if they leak anywhere else.
 *
 * ============================================================================
 *  WHAT IS LEFT (written 2026-09-27, when the pipeline was built; Milestone 4b)
 * ============================================================================
 *
 * Everything below the model is built, tested and pushed: the phone's two
 * camera pages, the tables and RPCs (migrations 0236-0239), matching, the
 * reviews on Goods in and on the till, the audit trail. What is not done:
 *
 * A. CHOOSE AND CONNECT A MODEL (Parsa decides the vendor).
 *    - Needs: image input, JSON output, good Arabic HANDWRITING. The papers are
 *      mostly handwritten Iraqi Arabic (receipts from suppliers, order slips
 *      from waiters). Try two or three candidates on the real papers (B) before
 *      committing to one; accuracy on handwriting matters more than price.
 *    - Candidates: Google Gemini (Flash for cost, Pro for accuracy), Anthropic
 *      Claude (Sonnet), an OpenAI-compatible vision model.
 *    - Gemini sketch (REST, no SDK):
 *        POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent
 *        header x-goog-api-key: <key>
 *        body {
 *          systemInstruction: { parts: [{ text: input.system }] },
 *          contents: [{ role: 'user', parts: [
 *            { inline_data: { mime_type: input.mediaType, data: input.imageBase64 } },
 *            { text: input.userText + '\nReply with JSON matching: ' + JSON.stringify(input.schema) } ] }],
 *          generationConfig: { responseMimeType: 'application/json', temperature: 0 } }
 *        reading = body.candidates[0].content.parts[0].text (a JSON string is fine)
 *        usage   = { input: body.usageMetadata.promptTokenCount,
 *                    output: body.usageMetadata.candidatesTokenCount }
 *      Gemini's own responseSchema accepts only an OpenAPI subset; our schema
 *      uses additionalProperties and exclusiveMinimum, so paste it into the
 *      text (as above) or strip those keywords before passing it.
 *    - Claude sketch (REST):
 *        POST https://api.anthropic.com/v1/messages
 *        headers x-api-key: <key>, anthropic-version: 2023-06-01
 *        body { model, max_tokens: 8192, system: input.system,
 *               messages: [{ role: 'user', content: [
 *                 { type: 'image', source: { type: 'base64', media_type: input.mediaType, data: input.imageBase64 } },
 *                 { type: 'text', text: input.userText + '\nReply with JSON matching: ' + JSON.stringify(input.schema) } ] }] }
 *        reading = the text block of body.content
 *        usage   = { input: body.usage.input_tokens, output: body.usage.output_tokens }
 *        body.stop_reason 'max_tokens' -> TRUNCATED, 'refusal' -> UNREADABLE
 *      (A 200-line receipt answer is long: keep the output limit at 8192 or
 *      more, whatever the vendor, or long receipts come back cut off.)
 *      (The owner assistant already talks to Claude through
 *      _shared/assistant/provider.ts; do NOT import it here: this seam stays
 *      vendor-free except for this one file.)
 *    - Map failures as in step 1 (401/403, 429, abort, cut off, refused,
 *      anything else). Pass usage in the error when the vendor reports tokens
 *      on a failure.
 *    - Then steps 2-5 above. The pricing row is a new migration (the next free
 *      ordinal; check supabase/migrations, it was 0241 when this was written).
 *    - Test: add a case to packages/db/tests/receipt-scan.test.ts that stubs
 *      fetch (vi.stubGlobal, as tests/sms-provider.test.ts does) with a
 *      recorded vendor answer, runs readerConformance (from
 *      tests/receipt-reader-conformance.ts) on connectReceiptModel's reader and
 *      expects no problems, then checks each HTTP status above maps to its code.
 *
 * B. TUNE ON REAL PAPERS. The client owes 20-30 real handwritten supplier
 *    receipts and 20-30 waiters' order slips (photos from the phone, as staff
 *    will take them). Run them through the chosen model locally
 *    (`npx supabase functions serve` from packages/db with RECEIPT_API_KEY and
 *    RECEIPT_MODEL in supabase/functions/.env and RECEIPT_READER unset, then
 *    scan from the phone or Goods in) and adjust the prompts in prompt.ts:
 *    RECEIPT_SYSTEM_PROMPT and SLIP_SYSTEM_PROMPT (the thousands shorthand,
 *    table numbers, the café's own abbreviations). Keep the "copy only what is
 *    written" and "unclear" rules: a wrong number that looks sure is worse
 *    than a flagged one. Matching thresholds are in SQL: 0.45 for stock
 *    (app.match_receipt_lines, 0237) and 0.4 for the menu
 *    (app.match_slip_lines, 0239); change them by a new migration only.
 *    Aliases learn from every confirm and send, so matching improves with use.
 *
 * C. SHIP THE SCREENS. The operator's new panels (Goods in > Scanned receipts,
 *    Till > Scanned orders) reach the stations with the next operator tag
 *    (installed on every station); the phone's "Scan an order" and "Scan a
 *    receipt" reach staff with the next mobile build (owner-run `eas build`).
 *    Until then the database and receipt-scan are live but nobody sees them.
 *
 * D. CLIENT REVIEW of the Arabic: packages/i18n/src/catalogs/ws/receipts.ar.ts,
 *    ws/slips.ar.ts, staff/scan.ar.ts and the new op.errors lines in
 *    opErrors.protocols.ar.ts. Drafted by the build team.
 *
 * E. FOLLOW-UPS, not started:
 *    (Photo retention and the per-person and per-paper scan limits came with
 *    0240, the scan hardening: platform_settings scan_max_reads_per_paper and
 *    scan_daily_per_user; photos of set-aside papers go after 30 days, of
 *    sent slips after 90; confirmed receipts are kept.)
 *    - Spend per feature: app.llm_record_usage takes p_surface
 *      ('receipt_scan' / 'order_slip_scan') but does not store it; the owner's
 *      usage page shows one total for the assistant and the scans together.
 *    - The driver's purchases (staff-purchase, 0166) keep their typed lines;
 *      scanning them could reuse the receipt path.
 *    - The till's slip review needs the station online (no offline queue).
 *
 * WHERE THINGS ARE: _shared/receipts/ (this seam: types, prompt, validate,
 * fake, index), functions/receipt-scan/ (the flow, scan.ts, and index.ts),
 * migrations 0236-0239, tests/receipts.test.ts, tests/order-slips.test.ts,
 * tests/receipt-scan.test.ts, apps/operator/src/features/stock/receipts/,
 * apps/operator/src/features/till/slips/, apps/mobile/src/features/staff/scan/,
 * e2e/tests/operator-scan.spec.ts. The full record: HANDOFF.md, Day 37.
 */
import { ReceiptReaderError, type ReceiptReader, type ReceiptReadInput, type ReceiptUsage } from './types.ts';

export const RECEIPT_DEFAULT_MODEL = 'claude-haiku-5-5';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
/**
 * The model thinks before it answers and that counts toward this limit, on top
 * of an answer that runs long for a 200-line receipt: below this, long receipts
 * come back cut off. Only what is used is billed.
 */
const MAX_OUTPUT_TOKENS = 16_000;

/** The schema as compact JSON with its descriptions dropped: the rules already say what each field is. */
export function compactSchema(schema: unknown): string {
  return JSON.stringify(schema, (key, value) => (key === 'description' ? undefined : value));
}

/**
 * The request body. Everything that is the same for every paper of a branch
 * (the rules, the schema, the supplier or menu names) is one system block
 * marked for caching; the user turn is the photo and one short line.
 */
export function claudeBody(model: string, input: ReceiptReadInput): Record<string, unknown> {
  return {
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    // No temperature, top_p or top_k: Haiku 5.5 answers 400 to any of them, so
    // every paper failed before it was read (found 2026-12-29). Copying what is
    // written needs little thinking; raise the effort if real papers misread.
    output_config: { effort: 'low' },
    system: [
      {
        type: 'text',
        text: `${input.system}\n\nJSON schema of the answer:\n${compactSchema(input.schema)}\n\n${input.userText}`,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: input.mediaType, data: input.imageBase64 } },
          { type: 'text', text: 'Read the photo. Answer with the JSON object only.' },
        ],
      },
    ],
  };
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
}

/** The vendor's own token counts, cache reads and writes apart (they are priced apart). */
export function claudeUsage(u: unknown): ReceiptUsage {
  const o = (typeof u === 'object' && u !== null ? u : {}) as Record<string, unknown>;
  return {
    input: count(o.input_tokens),
    output: count(o.output_tokens),
    cache_write: count(o.cache_creation_input_tokens),
    cache_read: count(o.cache_read_input_tokens),
  };
}

function isAbort(e: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError'));
}

export function claudeReader(apiKey: string, model: string): ReceiptReader {
  return {
    model,
    async read(input) {
      if (input.signal.aborted) throw new ReceiptReaderError('TIMEOUT', 'aborted');
      let res: Response;
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          signal: input.signal,
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(claudeBody(model, input)),
        });
      } catch (e) {
        if (isAbort(e, input.signal)) throw new ReceiptReaderError('TIMEOUT', 'aborted');
        throw new ReceiptReaderError('UPSTREAM', 'network error');
      }

      if (!res.ok) {
        // Read only the vendor's error type, never echo the body into the log.
        let type = '';
        let mentionsImage = false;
        let noCredit = false;
        try {
          const err = (await res.json()) as { error?: { type?: unknown; message?: unknown } };
          type = typeof err.error?.type === 'string' ? err.error.type.slice(0, 40) : '';
          const message = typeof err.error?.message === 'string' ? err.error.message : '';
          mentionsImage = /image/i.test(message);
          noCredit = type === 'billing_error' || /credit balance/i.test(message);
        } catch {
          // no JSON body
        }
        const why = `HTTP ${res.status}${type ? ` ${type}` : ''}`;
        // The account behind the key is out of credit: a 400, or a 402 billing_error.
        if (res.status === 402 || noCredit) throw new ReceiptReaderError('NO_CREDIT', why);
        if (res.status === 401 || res.status === 403) throw new ReceiptReaderError('NOT_CONFIGURED', why);
        if (res.status === 429) throw new ReceiptReaderError('RATE_LIMITED', why);
        if (res.status === 413 || (res.status === 400 && mentionsImage)) throw new ReceiptReaderError('UNREADABLE', why);
        throw new ReceiptReaderError('UPSTREAM', why);
      }

      let body: { content?: unknown; stop_reason?: unknown; usage?: unknown };
      try {
        body = (await res.json()) as typeof body;
      } catch (e) {
        if (isAbort(e, input.signal)) throw new ReceiptReaderError('TIMEOUT', 'aborted');
        throw new ReceiptReaderError('UPSTREAM', 'answer is not JSON');
      }
      const usage = claudeUsage(body.usage);
      if (body.stop_reason === 'max_tokens') throw new ReceiptReaderError('TRUNCATED', 'stop max_tokens', usage);
      if (body.stop_reason === 'refusal') throw new ReceiptReaderError('UNREADABLE', 'stop refusal', usage);

      const text = Array.isArray(body.content)
        ? body.content
            .filter((b): b is { type: 'text'; text: string } =>
              typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text'
              && typeof (b as { text?: unknown }).text === 'string')
            .map((b) => b.text)
            .join('')
        : '';
      // validate.ts parses it (a ``` fence is fine) and decides what is kept.
      return { reading: text, usage };
    },
  };
}

/**
 * The reader, or null when no key is set (receipt-scan then answers 503
 * RECEIPT_READER_NOT_CONFIGURED and staff type the lines). RECEIPT_API_KEY
 * wins over the assistant's ANTHROPIC_API_KEY; RECEIPT_MODEL over Haiku.
 */
export function connectReceiptModel(get: (name: string) => string | undefined): ReceiptReader | null {
  const apiKey = (get('RECEIPT_API_KEY') ?? '').trim() || (get('ANTHROPIC_API_KEY') ?? '').trim();
  if (!apiKey) return null;
  const model = (get('RECEIPT_MODEL') ?? '').trim() || RECEIPT_DEFAULT_MODEL;
  return claudeReader(apiKey, model);
}
