-- 0182, the other direction: an actor that is created, linked or turned on follows its account, and the one-time update
-- for actors that existed before the rule. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Two sessions at once are in 0182-concurrency.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- Accounts: 1 and 2 live, 3 deleted, 4 anonymous, 5 to 9 for the one-time update, 10 missing.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f1822000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.person(i integer) returns uuid language sql immutable as $$ select ('f1823000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.disabled(i integer) returns timestamptz language sql as $$ select disabled_at from public.actors where id=pg_temp.person(i) $$;
create function pg_temp.long_ago() returns timestamptz language sql immutable as $$ select '2026-01-02T03:04:05Z'::timestamptz $$;
insert into auth.users(id,aud,role,email,created_at,updated_at) select pg_temp.account(i),'authenticated','authenticated','actor-182-'||i||'@example.test',now(),now() from generate_series(1,9) i;
select is((select count(*)::integer from public.memberships where user_id in (select pg_temp.account(i) from generate_series(1,9) i)),9,'signing up still works and gives each account its membership');
update auth.users set deleted_at=now() where id in (pg_temp.account(3),pg_temp.account(5),pg_temp.account(7));
update auth.users set is_anonymous=true where id in (pg_temp.account(4),pg_temp.account(6));

-- Actors from before the rule. With the rule off they can be on for an account that is already unusable: 5 deleted,
-- 6 anonymous, 7 deleted but already off, 8 live, 9 not linked to an account.
alter table public.actors disable trigger actors_account_usable_trg;
insert into public.actors(id,auth_user_id,disabled_at) values(pg_temp.person(5),pg_temp.account(5),null),(pg_temp.person(6),pg_temp.account(6),null),
 (pg_temp.person(7),pg_temp.account(7),pg_temp.long_ago()),(pg_temp.person(8),pg_temp.account(8),null),(pg_temp.person(9),null,null);
alter table public.actors enable trigger actors_account_usable_trg;
select is((select count(*)::integer from public.actors where id in (pg_temp.person(5),pg_temp.person(6)) and disabled_at is null),2,'before the update: the actors of a deleted and of an anonymous account are on');
-- The migration's own statement, word for word: 0182-concurrency/source_contract.test.py compares the two.
update public.actors a set disabled_at=now() from auth.users u
where u.id=a.auth_user_id and a.disabled_at is null and (u.deleted_at is not null or u.is_anonymous is true);
select is(pg_temp.disabled(5),now(),'one-time update: the actor of a deleted account is off');
select is(pg_temp.disabled(6),now(),'one-time update: the actor of an anonymous account is off');
select is(pg_temp.disabled(7),pg_temp.long_ago(),'one-time update: an actor that was already off keeps its own time');
select is(pg_temp.disabled(8),null,'one-time update: the actor of a live account stays on');
select is(pg_temp.disabled(9),null,'one-time update: an actor without an account is not touched');

-- Created.
insert into public.actors(id,auth_user_id) values(pg_temp.person(1),pg_temp.account(1)),(pg_temp.person(3),pg_temp.account(3)),(pg_temp.person(4),pg_temp.account(4));
select is(pg_temp.disabled(1),null,'created for a live account: on');
select is(pg_temp.disabled(3),now(),'created for a deleted account: off');
select is(pg_temp.disabled(4),now(),'created for an anonymous account: off');
select throws_ok($$insert into public.actors(auth_user_id) values(pg_temp.account(10))$$,'23503',null,'created for an account that does not exist: refused by the foreign key');

-- Turned on.
update public.actors set disabled_at=pg_temp.long_ago() where id in (pg_temp.person(1),pg_temp.person(3),pg_temp.person(4));
select is((select count(*)::integer from public.actors where id in (pg_temp.person(1),pg_temp.person(3),pg_temp.person(4)) and disabled_at=pg_temp.long_ago()),3,'turning an actor off keeps the time it is given');
update public.actors set disabled_at=null where id in (pg_temp.person(1),pg_temp.person(3),pg_temp.person(4));
select is(pg_temp.disabled(1),null,'turned on for a live account: on');
select is(pg_temp.disabled(3),now(),'turned on for a deleted account: stays off');
select is(pg_temp.disabled(4),now(),'turned on for an anonymous account: stays off');

-- Linked to another account.
update public.actors set auth_user_id=pg_temp.account(2) where id=pg_temp.person(1);
select is(pg_temp.disabled(1),null,'linked to another live account: on');
update public.actors set auth_user_id=null where id in (pg_temp.person(3),pg_temp.person(4));
update public.actors set auth_user_id=pg_temp.account(3) where id=pg_temp.person(1);
select is(pg_temp.disabled(1),now(),'linked to a deleted account: off');
update public.actors set auth_user_id=pg_temp.account(4) where id=pg_temp.person(9);
select is(pg_temp.disabled(9),now(),'an actor without an account, linked to an anonymous one: off');

-- A hard delete unlinks the actor and changes nothing else.
update public.actors set disabled_at=pg_temp.long_ago() where id=pg_temp.person(7);
delete from auth.users where id in (pg_temp.account(7),pg_temp.account(8));
select is((select count(*)::integer from public.actors where id in (pg_temp.person(7),pg_temp.person(8)) and auth_user_id is null),2,'hard delete: both actors are unlinked');
select is(pg_temp.disabled(7),pg_temp.long_ago(),'hard delete: an actor that was off keeps its own time');
select is(pg_temp.disabled(8),null,'hard delete: the other actor has no account and no new time');

select ok((select p.prosecdef and p.proconfig=array['search_path=""'] and pg_get_userbyid(p.proowner)='postgres' from pg_proc p where p.oid='setup_internal.keep_actor_off_without_account()'::regprocedure),
 'the actor trigger function runs as its owner with an empty search path');
select ok(not has_function_privilege(r,'setup_internal.keep_actor_off_without_account()','EXECUTE'),r||' cannot call the actor trigger function') from unnest(array['anon','authenticated','service_role']) r;
select is((select tgenabled::text from pg_trigger where tgrelid='public.actors'::regclass and tgname='actors_account_usable_trg'),'O','the actor trigger is on');
select ok(has_table_privilege('postgres','auth.users','SELECT') and has_table_privilege('postgres','auth.users','UPDATE'),'the owner of the function may lock an account row');
select * from finish();
