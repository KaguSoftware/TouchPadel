-- One line per kind of thing in our own schemas and our rules on Supabase's
-- tables, with a fingerprint, so a restored copy can be held to the original.
set search_path = '';
with ours as (select oid, nspname from pg_catalog.pg_namespace where nspname in ('public', 'app')),
things(kind, line) as (
  select 'columns', format('%s.%s.%s %s %s', n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull)
    from pg_attribute a join pg_class c on c.oid = a.attrelid join ours n on n.oid = c.relnamespace
    where c.relkind in ('r', 'v', 'm', 'p') and a.attnum > 0 and not a.attisdropped
  union all select 'functions', format('%s %s %s', p.oid::regprocedure, md5(pg_get_functiondef(p.oid)), (select string_agg(x::text, ',' order by x::text) from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) x))
    from pg_proc p join ours n on n.oid = p.pronamespace
    where p.prokind in ('f', 'p') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all select 'table permissions', format('%s.%s %s %s', n.nspname, c.relname, c.relrowsecurity, (select string_agg(x::text, ',' order by x::text) from unnest(c.relacl) x))
    from pg_class c join ours n on n.oid = c.relnamespace where c.relkind in ('r', 'v', 'm', 'p', 'S')
  union all select 'access rules', format('%s.%s %s %s %s %s', schemaname, tablename, policyname, roles, qual, with_check)
    from pg_policies where schemaname in ('public', 'app', 'storage', 'auth', 'realtime')
  union all select 'indexes', indexdef from pg_indexes where schemaname in ('public', 'app')
  -- Without brackets: Postgres may drop a redundant pair when it reads a rule back.
  union all select 'constraints', format('%s %s %s', conrelid::regclass, conname, translate(pg_get_constraintdef(k.oid), '()', ''))
    from pg_constraint k join ours n on n.oid = k.connamespace
  union all select 'triggers', pg_get_triggerdef(t.oid)
    from pg_trigger t join pg_proc f on f.oid = t.tgfoid join ours n on n.oid = f.pronamespace where not t.tgisinternal
  union all select 'realtime tables', format('%s.%s', schemaname, tablename) from pg_publication_tables where pubname = 'supabase_realtime')
select format('%s|%s|%s', kind, count(*), md5(string_agg(line, E'\n' order by line collate "C"))) from things group by kind order by kind;
