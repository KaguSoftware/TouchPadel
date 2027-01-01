/**
 * 0465 report_speed: the café allocation engine is planned for the bills it is
 * given, and API connections never JIT-compile a report.
 *
 *   * app.cafe_net_lines stays plpgsql with plan_cache_mode = force_custom_plan
 *     (as LANGUAGE sql it was planned for 10 bills and went quadratic), and
 *     stays closed to the client roles;
 *   * many bills in one call answer exactly what the same bills answer one by
 *     one, so the wider plan never changes a dinar;
 *   * the authenticator role carries jit = off (report_revenue spent 3.3 s
 *     compiling 0.04 s of work).
 */
import { describe, expect, it } from 'vitest';
import { docker, scenario, Q } from './psql-scenario';

describe.skipIf(!docker)('0465 report speed', () => {
  it('plans cafe_net_lines for the real array, service role only', () => {
    const r = scenario([
      Q('fn', `select jsonb_build_object(
                 'lang', l.lanname, 'config', to_jsonb(p.proconfig), 'definer', p.prosecdef,
                 'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
                 'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
                 'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'))
                 from pg_proc p join pg_language l on l.oid = p.prolang
                where p.oid = 'app.cafe_net_lines(uuid[])'::regprocedure`),
    ]);
    expect(r.fn?.data).toEqual({
      lang: 'plpgsql',
      config: ['search_path=public', 'plan_cache_mode=force_custom_plan'],
      definer: true,
      anon: false,
      authenticated: false,
      service_role: true,
    });
  });

  it('answers many bills exactly as one by one', () => {
    const r = scenario([
      Q('diff', `with ids as materialized (select id from tabs order by id limit 300),
                      batch as materialized (select * from app.cafe_net_lines(array(select id from ids))),
                      single as materialized (select n.* from ids, lateral app.cafe_net_lines(array[ids.id]) n)
                 select to_jsonb((select count(*) from (table batch except all table single) a)
                               + (select count(*) from (table single except all table batch) b))`),
      Q('empty', `select to_jsonb(count(*)) from app.cafe_net_lines('{}'::uuid[])`),
    ]);
    expect(r.diff, JSON.stringify(r.diff)).toMatchObject({ ok: true, data: 0 });
    expect(r.empty?.data).toBe(0);
  });

  it('turns JIT off for API connections', () => {
    const r = scenario([
      Q('jit', `select to_jsonb(exists (
                  select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole, unnest(s.setconfig) c
                   where r.rolname = 'authenticator' and c = 'jit=off'))`),
    ]);
    expect(r.jit?.data).toBe(true);
  });
});
