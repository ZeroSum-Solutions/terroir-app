-- Pins the least-privilege authorizer to the platform's actual JWT subject semantics.
-- The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_catalog;
select plan(7);
select ok(not has_schema_privilege('scope_authorizer','auth','USAGE'),'authorizer has no cross-owner auth schema access');
create function pg_temp.subject_expression() returns pg_catalog.uuid language sql as $$select coalesce(
 nullif(pg_catalog.current_setting('request.jwt.claim.sub',true),''),
 (nullif(pg_catalog.current_setting('request.jwt.claims',true),'')::pg_catalog.jsonb->>'sub'))::pg_catalog.uuid$$;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001"}',true);
select is(pg_temp.subject_expression(),auth.uid(),'JSON subject matches platform');
select set_config('request.jwt.claim.sub','f1531000-0000-4000-8000-000000000002',true);
select is(pg_temp.subject_expression(),auth.uid(),'legacy subject wins with conflicting JSON subject');
select set_config('request.jwt.claims','',true);
select is(pg_temp.subject_expression(),auth.uid(),'legacy subject matches platform alone');
select set_config('request.jwt.claim.sub','',true);
select is(pg_temp.subject_expression(),auth.uid(),'empty claims return null');
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select is(pg_temp.subject_expression(),auth.uid(),'missing JSON subject returns null');
select set_config('request.jwt.claims','{invalid',true);
select throws_ok('select pg_temp.subject_expression()','22P02',null,'malformed claims fail with platform SQLSTATE');
select * from finish();
