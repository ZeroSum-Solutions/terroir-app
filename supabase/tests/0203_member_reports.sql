-- 0203: reports. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file
-- in BEGIN ... ROLLBACK. What a decision does to a report comes with 0204.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana reports, 2 ben is reported, 3 cleo reports too, 4 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2031000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2032000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
grant all on s_member to authenticated,service_role;
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text,name text) returns uuid language plpgsql as $$
begin
 perform pg_temp.as_user(who);
 return (public.join_terroir(pg_temp.key(k),handle,name,true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
end $$;
create function pg_temp.report(who integer,k integer,target uuid,reason text default 'spam',note text default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'member_profile',target,reason,note);end $$;
create function pg_temp.rename(who integer,k integer,name text) returns void language plpgsql as $$
begin perform pg_temp.as_user(who);
 perform public.save_member_profile(pg_temp.key(k),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,name,public.read_my_membership()->'profile'->>'audience');end $$;

-- Whether this transaction holds an advisory lock, by the text and the seed of its key.
create function pg_temp.holds(p text,seed integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and l.objsubid=1
  and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended(p,seed)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,3) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-203-'||i||'@example.test',now(),now(),now() from generate_series(1,4) i;
set local role authenticated;
insert into s_member(i,id) values(1,pg_temp.join_as(1,1,'ana','Ana Test')),(2,pg_temp.join_as(2,2,'ben','Ben Test')),(3,pg_temp.join_as(3,3,'cleo','Cleo Test'));
reset role;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;

-- Who may call what, and what cannot be reached.
select is((select array_agg(r) from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.report_content(uuid,text,uuid,text,text)','execute')),
 array['authenticated'],'only a signed-in person reports');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where has_table_privilege(r,'public.content_reports','select,insert,update,delete,truncate')
 or exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))),0,'no API role reaches the table or a private helper');
select is((select relrowsecurity from pg_class where oid='public.content_reports'::regclass),true,'row security is on');

set local role authenticated;
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.report_content(pg_temp.key(90),'member_profile',pg_temp.member(2),'spam',null)$$,'42501','SETUP_AUTH_REQUIRED','signed out');
select throws_ok($$select pg_temp.report(4,90,pg_temp.member(2))$$,'42501','PEOPLE_NOT_JOINED','not joined');
select throws_ok($$select pg_temp.report(1,90,pg_temp.member(1))$$,'22023','SAFETY_SELF','oneself');
select throws_ok($$select pg_temp.report(1,90,pg_temp.key(99))$$,'42501','SAFETY_NOT_FOUND','an id that does not exist');
select pg_temp.as_user(1);
select throws_ok($$select public.report_content(pg_temp.key(90),'no_such_kind',pg_temp.member(2),'spam',null)$$,'42501','SAFETY_NOT_OPEN','a kind that has not landed');
select throws_ok(format('select public.report_content(%s,%L,%s,%L,%s)',k,kind,item,reason,note),'22023','SAFETY_REQUEST_INVALID',what) from (values
 ('null','member_profile','pg_temp.member(2)','spam','null','no key'),('pg_temp.key(90)',null,'pg_temp.member(2)','spam','null','no kind'),
 ('pg_temp.key(90)','Member profile','pg_temp.member(2)','spam','null','a kind in the wrong form'),('pg_temp.key(90)','member_profile','null','spam','null','no item'),
 ('pg_temp.key(90)','member_profile','pg_temp.member(2)','rude','null','an unknown reason'),('pg_temp.key(90)','member_profile','pg_temp.member(2)',null,'null','no reason'),
 ('pg_temp.key(90)','member_profile','pg_temp.member(2)','other','null','something else without words'),
 ('pg_temp.key(90)','member_profile','pg_temp.member(2)','spam','chr(10)||'' ''','only white space'),('pg_temp.key(90)','member_profile','pg_temp.member(2)','spam','''a''||chr(9)||''b''','a tab'),
 ('pg_temp.key(90)','member_profile','pg_temp.member(2)','spam','repeat(''a'',1001)','too many words')) v(k,kind,item,reason,note,what);
reset role;
select is((select count(*)::integer from public.content_reports where reporter_actor_id in (select actor from s_member)),0,'nothing was written');
set local role authenticated;

-- One report, with the copy that the server takes.
select is(pg_temp.holds('safety_item:member_profile:'||pg_temp.member(2),202),false,'no lock on this item yet');
create temporary table s_first as select pg_temp.report(1,10,pg_temp.member(2),'impersonation','Says they are'||chr(10)||'someone else') j;
select is((select j-'reportId' from s_first),jsonb_build_object('version',1,'operationKey',pg_temp.key(10),'kind','report','item',jsonb_build_object('kind','member_profile','id',pg_temp.member(2)),
 'outcome','done','replayed',false),'the whole answer');
select is(pg_temp.holds('safety_item:member_profile:'||pg_temp.member(2),202),true,'a report holds the item, so two at once get two numbers');
select is(pg_temp.report(1,10,pg_temp.member(2),'impersonation','Says they are'||chr(10)||'someone else'),(select j||'{"replayed":true}' from s_first),'the same key gives the first answer again');
select throws_ok(c,'23505','SAFETY_KEY_CONFLICT','the same key with another '||w) from (values('select pg_temp.report(1,10,pg_temp.member(2),''spam'')','reason'),
 ('select pg_temp.report(1,10,pg_temp.member(2),''impersonation'',''Other words'')','note'),('select pg_temp.report(1,10,pg_temp.member(3),''impersonation'',''Says they are''||chr(10)||''someone else'')','person')) v(c,w);
reset role;
select is((select to_jsonb(r)-array['report_id','digest','created_at'] from public.content_reports r where r.reporter_actor_id in (select actor from s_member)),jsonb_build_object('kind','member_profile','item_id',pg_temp.member(2),'number',1,
 'reporter_actor_id',(select actor from s_member where i=1),'author_actor_id',(select actor from s_member where i=2),'author_member_id',pg_temp.member(2),'shared',false,'reason','impersonation',
 'note','Says they are'||chr(10)||'someone else','item_text','Ben Test (@ben)','photos','[]'::jsonb,'photo_ids','[]'::jsonb),'the row, whole');
select throws_ok(q,'23514','MEMBER_HISTORY_IMMUTABLE',q) from unnest(array['update public.content_reports set reason=''spam''','delete from public.content_reports']) q;

-- The table itself refuses a note without words, and 'other' without a note.
select throws_ok(format('insert into public.content_reports select (jsonb_populate_record(r,jsonb_build_object(''report_id'',gen_random_uuid(),''number'',2)||%L)).* from public.content_reports r',c),'23514',null,'no such row: '||c)
 from unnest(array['{"note":" "}','{"reason":"other","note":null}']) c;
-- One open report per person and version, three per person and item, and a number per item.
set local role authenticated;
select is((select (j->>'outcome')||' '||(j->'reportId'=(select f.j->'reportId' from s_first f)) from pg_temp.report(1,11,pg_temp.member(2),'spam') j),'unchanged true','the same version again names the first report');
select is(pg_temp.report(3,12,pg_temp.member(2))->>'outcome','done','somebody else reports the same version');
select is((select j->'reportId'=(select f.j->'reportId' from s_first f) from pg_temp.report(1,17,pg_temp.member(2)) j),true,'and the first person still gets their own report named');
select pg_temp.rename(2,20,'Ben Two');
create temporary table s_second as select pg_temp.report(1,13,pg_temp.member(2)) j;
select is((select j->>'outcome' from s_second),'done','another version is another report');
select is((select j->'reportId'=(select s.j->'reportId' from s_second s) from pg_temp.report(1,14,pg_temp.member(2)) j),true,'and reporting that one again names it');
select pg_temp.rename(2,21,'Ben Three');
select is(pg_temp.report(1,15,pg_temp.member(2))->>'outcome','done','a third');
select pg_temp.rename(2,22,'Ben Four');
select is(pg_temp.report(1,16,pg_temp.member(2))->>'outcome','unchanged','a fourth waits for the desk');
reset role;
select is((select string_agg(number||' '||item_text,', ' order by number) from public.content_reports where item_id=pg_temp.member(2)),'1 Ben Test (@ben), 2 Ben Test (@ben), 3 Ben Two (@ben), 4 Ben Three (@ben)','numbered as they came, each with its own copy');
select is((select count(*)::integer from public.member_profiles where member_id=pg_temp.member(2) and closed_at is null),1,'reports hide nothing');

-- The writer can't escape a report by blocking, narrowing or withdrawing, nor does a switch that is off stop one, but a
-- closed profile is gone.
update public.surface_switches set is_on=false where kind='member_profile';
set local role authenticated;
select pg_temp.as_user(2);
select public.set_member_contact(pg_temp.key(30),'block',pg_temp.member(3)),
 public.save_member_profile(pg_temp.key(31),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,'Ben Four','only_me'),
 public.set_member_consent(pg_temp.key(32),false,'membership-test-1');
select is(pg_temp.report(3,33,pg_temp.member(2),'harassment')->>'outcome','done','blocked, narrowed, withdrawn and switched off: still reported');
select is(pg_temp.report(2,34,pg_temp.member(1))->>'outcome','done','somebody without consent can report');
select pg_temp.as_user(2);
select public.close_membership(pg_temp.key(35));
select throws_ok($$select pg_temp.report(3,36,pg_temp.member(2))$$,'42501','SAFETY_NOT_FOUND','a closed profile');
select isnt(pg_temp.join_as(2,37,'ben_two','Ben Again'),pg_temp.member(2),'ben joins again');
select throws_ok($$select pg_temp.report(2,38,pg_temp.member(2))$$,'22023','SAFETY_SELF','and the closed profile is still their own');
reset role;
update public.surface_switches set is_on=true where kind='member_profile';

-- An age answer that no longer counts, and 20 an hour. A repeat costs nothing.
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic');
set local role authenticated;
select throws_ok($$select pg_temp.report(1,40,pg_temp.member(3))$$,'42501','PEOPLE_AGE_NEEDED','an old age answer');
select is(pg_temp.report(1,10,pg_temp.member(2),'impersonation','Says they are'||chr(10)||'someone else')->>'replayed','true','what was reported before it is still answered');
select is(public.confirm_member_age(pg_temp.key(41),true,'age-1','US')->>'kind','confirm_age','answered again') from pg_temp.as_user(1);
reset role;
select is((select count(*)::integer from member_internal.allowance_uses u where u.action='report' and u.actor_id=(select actor from s_member where i=1)),3,'three reports used three');
insert into member_internal.allowance_uses(actor_id,action) select (select actor from s_member where i=1),'report' from generate_series(1,16);
set local role authenticated;
select is(pg_temp.report(1,42,pg_temp.member(3))->>'outcome','done','the twentieth in an hour');
select is(pg_temp.report(1,43,pg_temp.member(3))->>'outcome','unchanged','a repeat is still answered');
select pg_temp.rename(3,44,'Cleo Two');
select throws_ok($$select pg_temp.report(1,45,pg_temp.member(3))$$,'54000','SAFETY_SLOW_DOWN','the next one');
reset role;

-- Somebody whose account is turned off can't be reported, like somebody who is gone.
update public.actors set disabled_at=now() where id=(select actor from s_member where i=1);
set local role authenticated;
select throws_ok($$select pg_temp.report(3,46,pg_temp.member(1))$$,'42501','SAFETY_NOT_FOUND','an account that is turned off');
reset role;
update public.actors set disabled_at=null where id=(select actor from s_member where i=1);

-- What is shared has no writer: whoever changed it last may report it too. A later migration adds such a kind like this. It
-- tells its words only to whoever holds the item, so the copy is never older than the lock.
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record language sql stable as $$
 select m.id,m.actor,true,false,now(),case when pg_temp.holds('safety_item:'||p_kind||':'||p_item,202) then 'A wine' else 'read before the lock' end,
  jsonb_build_array(jsonb_build_object('mediaId',m.id)) from s_member m where p_kind='test_page' and m.i=3 $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable as $$ select p_kind='test_page' $$;
insert into public.surface_switches(kind,is_on) values('test_page',false);
grant select on s_member to postgres;
select is((select public.report_content(pg_temp.key(50),'test_page',pg_temp.key(98),'false_wine',null)->>'outcome' from pg_temp.as_user(3)),'done','her own change to a shared page');
select is((select concat_ws(' ',r.number,r.shared,r.author_member_id=pg_temp.member(3),r.item_text,r.photo_ids=array[pg_temp.member(3)]) from public.content_reports r where r.kind='test_page'),
 '1 t t A wine t','the copy says that it is shared, and names its photo');
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record language sql stable as $$
 select m.id,m.actor,true,false,now(),'A wine',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.key(97))) from s_member m where p_kind='test_page' and m.i=3 $$;
select is((select public.report_content(pg_temp.key(51),'test_page',pg_temp.key(98),'false_wine',null)->>'outcome' from pg_temp.as_user(3)),'done','the same words with another photo are another version');
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean language sql stable as $$ select false $$;
select throws_ok($$select public.report_content(pg_temp.key(52),'test_page',pg_temp.key(98),'false_wine',null)$$,'42501','SAFETY_NOT_FOUND','what its kind keeps from them');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.content_reports) then raise exception using errcode='55000',message='MEMBER_REPORTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_REPORTS_DOWN_REQUIRES_NO_ROWS','the down file refuses');
-- The down file deletes the answers that these commands stored.
reset role;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind='report'),1,'an answer of each kind is there');
delete from member_internal.requests where kind='report';
select is((select array_agg(distinct r.kind order by r.kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id::text like 'f2031000-%'),array['confirm_age','delete_account','join','save_profile'],'after the down file only older commands have answers');
select * from finish();
