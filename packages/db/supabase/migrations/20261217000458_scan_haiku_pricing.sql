-- 0458_scan_haiku_pricing — Majed 2026-12-17: scanned paper (supplier receipts
-- and waiters' order slips, receipt-scan, 0236–0240) is read by Claude Haiku
-- 5.5, connected in _shared/receipts/connect.ts. Cheap on purpose.
--
-- WHAT CHANGES.
--   * platform_settings.llm_pricing gains claude-haiku-5-5 (merged, the two
--     assistant models untouched), so app.llm_record_usage bills a scan at its
--     own rates instead of the blended fallback.
--   * The assistant never offers Haiku: app.assistant_model_allowed and
--     app.assistant_models (0207 bodies) now read only the models the 0312
--     CHECKs allow, Opus 5.5 and Sonnet 5.5. The edge side matches
--     (_shared/assistant/reads.ts SCAN_ONLY_MODELS).
--
-- PRICES (USD micros per 1,000,000 tokens; Anthropic list rates, 2026-12, a
-- prompt of up to 100,000 tokens, which a scan never passes):
--   claude-haiku-5-5   input 0.10  cache_write 0.125  cache_read 0.01  output 0.50
-- cache_write is the 5-minute rate, the 0111 convention.
--
-- Small: one singleton row, two function bodies.

set lock_timeout = '3s';
set statement_timeout = '60s';

update platform_settings
   set llm_pricing = coalesce(llm_pricing, '{}'::jsonb)
                     || jsonb_build_object('claude-haiku-5-5',
                          jsonb_build_object('input', 100000, 'cache_write', 125000, 'cache_read', 10000, 'output', 500000)),
       updated_at = now()
 where id;

create or replace function app.assistant_model_allowed(p_model text)
returns boolean
language sql stable security definer set search_path = public as $assistant_model_allowed_0458$
  select p_model is not null
     and p_model in ('claude-opus-5-5', 'claude-sonnet-5-5')
     and exists (select 1 from platform_settings ps where ps.id and ps.llm_pricing ? p_model)
$assistant_model_allowed_0458$;

comment on function app.assistant_model_allowed(text) is
  '0140, 0207, 0458. True when the model is one the assistant may use (the 0312 CHECK list: claude-opus-5-5, claude-sonnet-5-5) and platform_settings.llm_pricing has its rates. claude-haiku-5-5 is priced for receipt-scan only.';

revoke all on function app.assistant_model_allowed(text) from public, anon, authenticated;

create or replace function app.assistant_models()
returns jsonb
language plpgsql stable security definer set search_path = public as $assistant_models_0458$
declare
  v_out jsonb;
begin
  if not app.is_staff('owner') then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  select jsonb_build_object(
           'default_model', ps.llm_default_model,
           'models',        coalesce((select jsonb_agg(k order by k)
                                        from jsonb_object_keys(ps.llm_pricing) k
                                       where k in ('claude-opus-5-5', 'claude-sonnet-5-5')), '[]'::jsonb))
    into v_out
    from platform_settings ps
   where ps.id;
  return coalesce(v_out, jsonb_build_object('default_model', null, 'models', '[]'::jsonb));
end $assistant_models_0458$;

comment on function app.assistant_models() is
  '0140, 0207, 0458. Owner. {default_model, models}: the priced models the assistant may use (Opus 5.5, Sonnet 5.5); claude-haiku-5-5 is priced for receipt-scan only and never listed.';

revoke all on function app.assistant_models() from public, anon;
grant execute on function app.assistant_models() to authenticated;

comment on column platform_settings.llm_pricing is
  '0207 (from venue_settings, 0111), 0312, 0458. Model -> four rates in USD micros per 1,000,000 tokens: claude-opus-5-5 and claude-sonnet-5-5 (the assistant), claude-haiku-5-5 (receipt-scan only, 0458).';
