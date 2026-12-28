-- 0204: moderators, decisions and suspensions. Run as postgres; rollback-only, synthetic rows only. The runner
-- (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. Two moderators at once need two sessions: here only the
-- locks they wait for are checked.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 mia and 2 max moderate, 3 ben is reported, 4 ana reports, 5 cleo stands beside, 6 dan is reported too.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2041000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2042000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.as_user(i integer) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.account(i),'role','authenticated')::text,true) $$;
create temporary table s_member(i integer primary key,id uuid,actor uuid);
grant all on s_member to authenticated,service_role;
create function pg_temp.member(i integer) returns uuid language sql as $$ select m.id from s_member m where m.i=$1 $$;
create function pg_temp.actor(i integer) returns uuid language sql as $$ select m.actor from s_member m where m.i=$1 $$;
create function pg_temp.join_as(who integer,k integer,handle text,name text) returns uuid language plpgsql as $$
begin
 perform pg_temp.as_user(who);
 return (public.join_terroir(pg_temp.key(k),handle,name,true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
end $$;
create function pg_temp.show(who integer,k integer,name text) returns void language plpgsql as $$
begin perform pg_temp.as_user(who);
 perform public.save_member_profile(pg_temp.key(k),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,name,'everyone');end $$;
create function pg_temp.report(who integer,k integer,target integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.report_content(pg_temp.key(k),'member_profile',pg_temp.member(target),'spam',null)->>'outcome';end $$;
-- One decision, by somebody who saw this many reports, decisions and suspensions.
create function pg_temp.decide(who integer,k integer,target uuid,action text,reports integer,decisions integer,suspensions integer default 0,days integer default null) returns jsonb language plpgsql as $$
begin perform pg_temp.as_user(who);
 return public.decide_case(pg_temp.key(k),'member_profile',target,action,case when action in ('hide','warn','suspend') then 'spam' end,days,'Seen and judged',reports,decisions,suspensions);end $$;
create function pg_temp.page(who integer,target integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.read_member_profile(pg_temp.member(target))->>'detail';exception when insufficient_privilege then return sqlerrm;end $$;
create function pg_temp.now(target integer) returns text language sql as $$
 select concat_ws(' ',c.state,c.open_reports||'/'||c.reports,c.decisions,c.suspensions,array_to_string(c.actions,',')) from member_internal.case_facts('member_profile',pg_temp.member(target)) c $$;

-- Whether this transaction holds an advisory lock, by the text and the seed of its key.
create function pg_temp.holds(p text,seed integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and l.objsubid=1
  and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended(p,seed)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,6) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-204-'||i||'@example.test',now(),now(),now() from generate_series(1,6) i;
set local role authenticated;
insert into s_member(i,id) values(1,pg_temp.join_as(1,1,'mia','Mia Test')),(2,pg_temp.join_as(2,2,'max','Max Test')),(3,pg_temp.join_as(3,3,'ben','Ben Test')),
 (4,pg_temp.join_as(4,4,'ana','Ana Test')),(5,pg_temp.join_as(5,5,'cleo','Cleo Test')),(6,pg_temp.join_as(6,8,'dan','Dan Test'));
select pg_temp.show(3,6,'Ben Test'),pg_temp.show(1,7,'Mia Test');
reset role;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;

-- Who may call what, and what cannot be reached.
select is((select array_agg(r) from unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,'public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer)','execute')),
 array['authenticated'],'only a signed-in person decides');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))
 or has_sequence_privilege(r,'public.moderation_actions_id_seq','usage,select,update')
 or exists(select 1 from pg_class c where c.relname in ('moderator_grants','moderation_actions') and c.relkind='r' and (has_table_privilege(r,c.oid,'select,insert,update,delete,truncate') or not c.relrowsecurity))),
 0,'no API role reaches a table, a sequence or a private helper: nobody becomes a moderator through the app');

-- Who may decide.
set local role authenticated;
select is(pg_temp.report(4,10,3),'done','ana reports ben');
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.decide_case(pg_temp.key(90),'member_profile',pg_temp.member(3),'dismiss',null,null,'No',1,0,0)$$,'42501','SETUP_AUTH_REQUIRED','signed out');
select throws_ok(format('select pg_temp.decide(%s,90,pg_temp.member(3),%L,1,0)',i,'dismiss'),'42501','SAFETY_NOT_MODERATOR','not a moderator: '||i) from unnest(array[1,3,4,5]) i;
reset role;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(1)),(pg_temp.actor(2));
set local role authenticated;
select throws_ok($$select pg_temp.decide(1,90,pg_temp.member(5),'hide',1,0)$$,'42501','SAFETY_NOT_FOUND','something nobody reported');
select throws_ok($$select pg_temp.decide(1,90,pg_temp.key(99),'hide',1,0)$$,'42501','SAFETY_NOT_FOUND','something that does not exist');
select throws_ok(format('select public.decide_case(pg_temp.key(90),%L,pg_temp.key(99),%L,null,null,%L,1,0,0) from pg_temp.as_user(%s)','no_such_kind','dismiss','No',i),'42501',m,'a kind that has not landed: '||m)
 from (values(1,'SAFETY_NOT_FOUND'),(4,'SAFETY_NOT_MODERATOR')) v(i,m);
select pg_temp.as_user(1);
select throws_ok(format('select public.decide_case(pg_temp.key(90),%L,pg_temp.member(3),%L,%L,%s,%L,%s,0,0)','member_profile',a,r,d,n,s),'22023','SAFETY_REQUEST_INVALID',what) from (values
 ('ban','spam','null','No','1','an unknown action'),(null,null,'null','No','1','no action'),('hide',null,'null','No','1','a hide without a rule'),('dismiss','spam','null','No','1','a dismissal with one'),
 ('hide','rude','null','No','1','an unknown rule'),('suspend','spam','3','No','1','three days'),('hide','spam','7','No','1','a hide for a week'),('dismiss',null,'null','','1','no note'),('dismiss',null,'null','No','0','no report seen')) v(a,r,d,n,s,what);

-- A decision needs a current age answer, as every read of other people does.
reset role;
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(2),'age-0','US','local-synthetic');
select is(member_internal.can_review(pg_temp.actor(2),'member_profile',pg_temp.member(3)),false,'can_review: an old age answer');
set local role authenticated;
select throws_ok($$select pg_temp.decide(2,90,pg_temp.member(3),'hide',1,0)$$,'42501','PEOPLE_AGE_NEEDED','a moderator with an old age answer');
select is(public.confirm_member_age(pg_temp.key(19),true,'age-1','US')->>'kind','confirm_age','answered again') from pg_temp.as_user(2);

-- Every state of one case.
select is((select public.set_member_contact(pg_temp.key(17),'mute',pg_temp.member(3))->>'outcome' from pg_temp.as_user(5)),'done','cleo mutes ben, whose page is open');
select is(pg_temp.decide(1,20,pg_temp.member(3),'hide',1,0)-'decisionId',jsonb_build_object('version',1,'operationKey',pg_temp.key(20),'kind','decide','item',jsonb_build_object('kind','member_profile','id',pg_temp.member(3)),
 'action','hide','replayed',false),'the whole answer');
select is(pg_temp.decide(1,20,pg_temp.member(3),'hide',1,0)->>'replayed','true','the same key gives the first answer again');
select throws_ok($$select pg_temp.decide(1,20,pg_temp.member(3),'dismiss',1,0)$$,'23505','SAFETY_KEY_CONFLICT','the same key with another decision');
reset role;
select is(pg_temp.now(3),'hidden 0/1 1 0 restore,warn,suspend','hidden, and the report is closed');
select is((select concat_ws(' ',number,action,rule,until,note,reports_seen,moderator_actor_id=pg_temp.actor(1),moderator_member_id=pg_temp.member(1),author_actor_id=pg_temp.actor(3),item_made_at is not null) from public.moderation_actions where moderator_actor_id in (select actor from s_member)),
 '1 hide spam Seen and judged 1 t t t t','the row, whole');
select throws_ok(q,'23514','MEMBER_HISTORY_IMMUTABLE',q) from unnest(array['update public.moderation_actions set note=''x''','delete from public.moderation_actions']) q;
set local role authenticated;
select is(pg_temp.page(4,3)||' '||pg_temp.page(3,3),'PEOPLE_NOT_FOUND full','others can''t open the page, ben can');
select is((select jsonb_array_length(public.find_members('ben')->'people') from pg_temp.as_user(4)),0,'nor find it');
reset role;
select is(member_internal.person(pg_temp.member(3)),jsonb_build_object('state','hidden','memberId',pg_temp.member(3)),'the name is hidden wherever it stands');
select is(array[member_internal.can_see(null,'member_profile',pg_temp.member(3)),member_internal.can_see(pg_temp.actor(3),'member_profile',pg_temp.member(3)),member_internal.can_see(pg_temp.actor(1),'member_profile',pg_temp.member(3))],
 array[false,false,false],'can_see: hidden from a visitor, from its writer and from a moderator');
set local role authenticated;
select is((select public.read_held_members('mutes',null)->'body'->'rows'->0->'name' from pg_temp.as_user(5)),'null'::jsonb,'nor in a list of mutes');
select throws_ok($$select pg_temp.report(5,30,3)$$,'42501','SAFETY_NOT_FOUND','what is hidden can''t be reported again');
select throws_ok($$select pg_temp.report(3,30,3)$$,'22023','SAFETY_SELF','and its owner hears that it is their own');
select pg_temp.show(3,31,'Ben Changed');
select is(pg_temp.page(4,3),'PEOPLE_NOT_FOUND','a new name doesn''t show either');
select throws_ok($$select pg_temp.decide(2,32,pg_temp.member(3),'restore',1,0)$$,'PT409','SAFETY_CASE_CHANGED','max did not see the first decision');
select throws_ok($$select pg_temp.decide(2,32,pg_temp.member(3),'hide',2,1)$$,'PT409','SAFETY_CASE_CHANGED','more reports than there are');
select throws_ok(format('select pg_temp.decide(2,32,pg_temp.member(3),%L,1,1)',a),'PT409','SAFETY_ACTION_UNAVAILABLE','not possible now: '||a) from unnest(array['hide','dismiss','lift']) a;
select is(pg_temp.decide(2,33,pg_temp.member(3),'restore',1,1)->>'action','restore','max restores it');
select is(pg_temp.page(4,3),'full','and the page is back');
select is((select public.read_held_members('mutes',null)->'body'->'rows'->0->'name'->>'displayName' from pg_temp.as_user(5)),'Ben Test','with the name that was kept');

-- A later report stays open when the moderator did not see it, and a warning closes the ones they saw.
select is(pg_temp.report(4,34,3)||' '||pg_temp.report(5,35,3),'done done','two more reports');
select is(pg_temp.decide(1,36,pg_temp.member(3),'warn',2,2)->>'action','warn','mia saw one of them');
reset role;
select is(pg_temp.now(3),'visible 1/3 3 0 dismiss,hide,warn,suspend','one is still open');

-- Only a dismissal, a hide, a warning and a suspension close reports, and only those the moderator saw.
set local role authenticated;
select is(concat_ws(' ',pg_temp.report(4,80,6),pg_temp.decide(1,81,pg_temp.member(6),'dismiss',1,0)->>'action',pg_temp.report(4,82,6)),'done dismiss done','the same version can be reported again once that is decided');
select is(pg_temp.decide(1,83,pg_temp.member(6),'hide',1,1)->>'action','hide','mia hides it, and saw one report of two');
select is(pg_temp.decide(2,84,pg_temp.member(6),'restore',2,2)->>'action','restore','max restores it, and saw both');
reset role;
select is(pg_temp.now(6),'visible 1/2 3 0 dismiss,hide,warn,suspend','a restore closes none');
select is(pg_temp.holds('safety_person:'||pg_temp.actor(6),202),false,'no lock on number 6, who wrote nothing yet');
set local role authenticated;
select is(pg_temp.decide(1,85,pg_temp.member(6),'suspend',1,3)->>'action','suspend','suspended');
select is(pg_temp.decide(2,86,pg_temp.member(6),'lift',2,4,1)->>'action','lift','and lifted');
reset role;
select is(pg_temp.now(6),'visible 1/2 5 2 dismiss,hide,warn,suspend','a lift closes none');

-- A suspension: ben reads, takes back and leaves, but writes nothing.
set local role authenticated;
select throws_ok($$select pg_temp.decide(1,40,pg_temp.member(3),'suspend',3,3,1,7)$$,'PT409','SAFETY_CASE_CHANGED','a suspension that is not there');
select is(pg_temp.decide(1,41,pg_temp.member(3),'suspend',3,3,0,7)->>'action','suspend','a week');
reset role;
select is((select until-created_at=interval '7 days' from public.moderation_actions where action='suspend' and author_actor_id=pg_temp.actor(3)),true,'until a week from now');
select is(pg_temp.now(3),'visible 0/3 4 1 hide,warn,suspend,lift','the case after it');
select is((select bool_and(pg_temp.holds(k,202)) from unnest(array['safety_item:member_profile:'||pg_temp.member(3),'safety_person:'||pg_temp.actor(3),'safety_person:'||pg_temp.actor(6),'safety_person:'||pg_temp.actor(1)]) k),true,
 'a suspension holds the item, whoever it is about and mia, so two moderators who suspend each other follow each other');
select is((select p.prosrc ~ $$in [(]'suspend','lift'[)] then.*order by x loop.*safety_person:.*review_refusal[(]$$ from pg_proc p where p.oid='public.decide_case(uuid,text,uuid,text,text,integer,text,integer,integer,integer)'::regprocedure),true,
 'so does a lift, the smaller actor id first, and whether this moderator may decide is asked after the wait');
select is(member_internal.moderator_refusal(pg_temp.actor(3)),'SAFETY_NOT_MODERATOR','the desk doesn''t tell him that he is suspended');
update public.surface_switches set is_on=false where kind='member_profile';
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(3),'profile','member_profile')$$,'42501','SAFETY_SUSPENDED','before the switch');
update public.surface_switches set is_on=true where kind='member_profile';
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(3),'membership','membership-test-1',false,'local-synthetic');
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(3),'profile','member_profile')$$,'42501','PEOPLE_CONSENT_NEEDED','after the consent');
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(3),'membership','membership-test-1',true,'local-synthetic');
set local role authenticated;
select throws_ok($$select pg_temp.show(3,42,'Ben Again')$$,'42501','SAFETY_SUSPENDED','no new name');
select throws_ok($$select public.follow_member(pg_temp.key(43),pg_temp.member(1))$$,'42501','SAFETY_SUSPENDED','no follow') from pg_temp.as_user(3);
select is(pg_temp.page(3,1),'full','still reads') ;
select is(pg_temp.report(3,44,4),'done','still reports');
select is((select public.set_member_contact(pg_temp.key(45),'block',pg_temp.member(4))->>'outcome' from pg_temp.as_user(3)),'done','still blocks');
select is((select public.save_member_profile(pg_temp.key(46),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,'Ben Changed','followers')->>'outcome' from pg_temp.as_user(3)),'saved','still narrows');
reset role;
select throws_ok(format('update public.member_profiles set %s where member_id=pg_temp.member(3)',c),'42501','SAFETY_SUSPENDED','a save that was let in and then waited for its row is still refused: '||c) from unnest(array['display_name=''Ben Late''','audience=''members''']) c;
set local role authenticated;
select is((select public.close_membership(pg_temp.key(47))->>'kind' from pg_temp.as_user(3)),'delete_account','and still leaves');
select throws_ok($$select pg_temp.join_as(3,48,'ben_two','Ben Two')$$,'42501','SAFETY_SUSPENDED','but does not come back under a new name');
reset role;
select is(pg_temp.now(3),'deleted 0/3 4 1 warn,suspend,lift','the case outlives the profile');
-- One lift ends every suspension, also one from another case; a suspension that ran out needs none.
insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
 values('post',pg_temp.key(98),1,'suspend','spam',null,'Another case',1,pg_temp.actor(2),pg_temp.member(2),pg_temp.actor(3));
select is((select count(*)::integer from member_internal.suspensions(pg_temp.actor(3))),2,'two run');
set local role authenticated;
select throws_ok($$select pg_temp.decide(2,50,pg_temp.member(3),'lift',3,4,1)$$,'PT409','SAFETY_CASE_CHANGED','a suspension in another case counts too');
select is(pg_temp.decide(2,51,pg_temp.member(3),'lift',3,4,2)->>'action','lift','max lifts');
reset role;
select is(member_internal.is_suspended(pg_temp.actor(3)),false,'both are over');
insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id,created_at)
 values('post',pg_temp.key(98),2,'suspend','spam',now()-interval '1 day','Ran out',1,pg_temp.actor(2),pg_temp.member(2),pg_temp.actor(3),now()-interval '2 days');
select is(member_internal.is_suspended(pg_temp.actor(3)),false,'one that ran out does not count');
set local role authenticated;
update s_member set id=pg_temp.join_as(3,52,'ben_two','Ben Two') where i=3;
select is(pg_temp.page(3,1),'full','and ben can join again');

-- Moderators don't judge themselves, and a block between them and the writer needs somebody else's report.
select is(pg_temp.report(4,60,1)||' '||pg_temp.report(1,61,5),'done done','mia is reported, and mia reports cleo');
select throws_ok($$select pg_temp.decide(1,62,pg_temp.member(1),'dismiss',1,0)$$,'42501','SAFETY_NOT_FOUND','a moderator''s own case doesn''t exist for them');
reset role;
select is(array[member_internal.can_review(pg_temp.actor(1),'member_profile',pg_temp.member(1)),member_internal.can_review(pg_temp.actor(2),'member_profile',pg_temp.member(1)),
 member_internal.can_review(pg_temp.actor(1),'member_profile',pg_temp.member(5)),member_internal.can_review(pg_temp.actor(4),'member_profile',pg_temp.member(1))],array[false,true,true,false],'can_review: another moderator can');
set local role authenticated;
select public.set_member_contact(pg_temp.key(63),'block',pg_temp.member(1)) from pg_temp.as_user(5);
select throws_ok($$select pg_temp.decide(1,64,pg_temp.member(5),'dismiss',1,0)$$,'42501','SAFETY_NOT_FOUND','cleo blocked mia, whose own report opens nothing');
reset role;
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('member_profile',pg_temp.key(94),1,pg_temp.actor(1),pg_temp.actor(5),pg_temp.member(5),true,'false_wine','Shared','[]','{}',repeat('a',64)),
  ('member_profile',pg_temp.key(93),1,pg_temp.actor(4),pg_temp.actor(2),pg_temp.member(2),false,'spam','By max','[]','{}',repeat('a',64)),
  ('member_profile',pg_temp.key(93),2,pg_temp.actor(4),pg_temp.actor(6),pg_temp.member(6),false,'spam','By dan','[]','{}',repeat('b',64)),
  ('no_such_kind',pg_temp.key(92),1,pg_temp.actor(4),pg_temp.actor(6),pg_temp.member(6),false,'spam','Forgotten','[]','{}',repeat('a',64));
select throws_ok($$select member_internal.can_review(pg_temp.actor(1),'no_such_kind',pg_temp.key(92))$$,'42501','SAFETY_NOT_OPEN','a kind that a later migration forgot to add to is_party opens to nobody');
select is(member_internal.can_review(pg_temp.actor(1),'member_profile',pg_temp.key(94))||' '||(select concat_ws(' ',c.author_actor_id is null,c.actions) from member_internal.case_facts('member_profile',pg_temp.key(94)) c),
 'true t {dismiss}','what is shared has no writer: the block says nothing there, and nobody can be warned');
select is(array[member_internal.can_review(pg_temp.actor(1),'member_profile',pg_temp.key(93)),member_internal.can_review(pg_temp.actor(2),'member_profile',pg_temp.key(93))],array[true,false],'max wrote an earlier version, so it is his own case');
select is((select concat_ws(' ',c.state,c.author_actor_id=pg_temp.actor(6),c.author_member_id=pg_temp.member(6),c.actions) from member_internal.case_facts('member_profile',pg_temp.key(93)) c),'deleted t t {dismiss,warn,suspend}','the writer of what is gone is the one its latest report names');
select pg_temp.decide(1,70,pg_temp.key(94),'dismiss',1,0);
select is(pg_temp.holds('safety_item:member_profile:'||pg_temp.key(94),202),true,'a decision holds the item: nothing else touched this one');
set local role authenticated;
select is(pg_temp.report(4,65,5),'done','ana reports cleo too');
select is(pg_temp.decide(1,66,pg_temp.member(5),'dismiss',2,0)->>'action','dismiss','now mia can decide');
-- A moderator who is suspended, and one whose grant was taken back.
select is(pg_temp.decide(2,67,pg_temp.member(1),'suspend',1,0)->>'action','suspend','max suspends mia, with no end');
select throws_ok($$select pg_temp.decide(1,68,pg_temp.member(5),'hide',2,1)$$,'42501','SAFETY_SUSPENDED','a suspended moderator decides nothing');
reset role;
update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(2);
set local role authenticated;
select throws_ok($$select pg_temp.decide(2,69,pg_temp.member(5),'hide',2,1)$$,'42501','SAFETY_NOT_MODERATOR','a grant that was taken back');
reset role;

-- An account that was deleted, also when its row is kept, can't be warned or suspended. Its case can still be decided.
update auth.users set deleted_at=now() where id=pg_temp.account(5);
select is(pg_temp.now(5),'deleted 0/2 1 0 ','cleo''s account is deleted: nothing left to do');
update auth.users set deleted_at=null where id=pg_temp.account(5);
select is(pg_temp.now(5),'deleted 0/2 1 0 warn,suspend','one that is only turned off can be: its owner may come back');

-- A photo in an open report is evidence, for whoever may review that case.
insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('member_profile',pg_temp.key(97),1,pg_temp.actor(4),pg_temp.actor(5),pg_temp.member(5),false,'spam','A post',jsonb_build_array(jsonb_build_object('mediaId',pg_temp.key(96))),array[pg_temp.key(96)],repeat('a',64));
update public.moderator_grants set revoked_at=null where actor_id=pg_temp.actor(2);
select is(array[member_internal.is_evidence(pg_temp.key(96)),member_internal.is_evidence(pg_temp.key(95)),member_internal.can_review_photo(pg_temp.actor(2),pg_temp.key(96)),member_internal.can_review_photo(pg_temp.actor(4),pg_temp.key(96))],
 array[true,false,true,false],'while the report is open');
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id) values('member_profile',pg_temp.key(97),1,'dismiss','No',1,pg_temp.actor(2),pg_temp.member(2));
select is(array[member_internal.is_evidence(pg_temp.key(96)),member_internal.can_review_photo(pg_temp.actor(2),pg_temp.key(96))],array[false,false],'and not after it was decided');
-- Somebody whose name is hidden and who then leaves is a former member: no id is left to tell remarks apart.
set local role authenticated;
select is(pg_temp.decide(2,98,pg_temp.member(6),'hide',2,5,2)->>'action','hide','the name of dan is hidden');
select is((select public.close_membership(pg_temp.key(99))->>'kind' from pg_temp.as_user(6)),'delete_account','and dan leaves');
reset role;
select is(member_internal.person(pg_temp.member(6)),'{"state":"former"}','a former member, not a hidden one');
-- Rules that need states of their own: 7 eva and 9 gus moderate, 8 finn is reported.
insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(7,9) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-204-'||i||'@example.test',now(),now(),now() from generate_series(7,9) i;
insert into s_member(i,id) values(7,pg_temp.join_as(7,110,'eva','Eva Test')),(8,pg_temp.join_as(8,111,'finn','Finn Test')),(9,pg_temp.join_as(9,112,'gus','Gus Test'));
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id and m.i>6;
insert into public.moderator_grants(actor_id) values(pg_temp.actor(7)),(pg_temp.actor(9));
-- What eva hears when she decides: whether it was a replay, or the refusal.
create function pg_temp.hears(k uuid,item uuid,a text,r text,d integer,n text,reports integer,decisions integer,suspensions integer,p_kind text default 'member_profile') returns text language plpgsql as $$
begin perform pg_temp.as_user(7);return public.decide_case(k,p_kind,item,a,r,d,n,reports,decisions,suspensions)->>'replayed';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.told(p_kind text,item uuid,n integer,about integer,photos uuid[] default '{}') returns void language sql as $$
 insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values(p_kind,item,n,pg_temp.actor(4),pg_temp.actor(about),pg_temp.member(about),false,'spam','By hand','[]',photos,repeat(n::text,64)) $$;
select is(pg_temp.report(4,113,8)||pg_temp.report(1,114,8),'donedone','ana and mia report finn');
-- What the command refuses.
select is(pg_temp.hears(k,i,a,'spam',d,n,s,e,u,kd),'22023 SAFETY_REQUEST_INVALID','refused: '||what) from (values
 (pg_temp.key(115),pg_temp.member(8),'suspend',14,'x',1,0,0,'member_profile','14 days'),(pg_temp.key(115),pg_temp.member(8),'warn',null,'x',1,0,0,null,'no kind'),
 (pg_temp.key(115),pg_temp.member(8),'warn',null,'x',1,0,0,'No kind','a kind of another shape'),(pg_temp.key(115),null,'warn',null,'x',1,0,0,'member_profile','no item'),
 (pg_temp.key(115),pg_temp.member(8),'warn',null,repeat('x',1001),1,0,0,'member_profile','1001 characters'),(pg_temp.key(115),pg_temp.member(8),'warn',null,'x',null,0,0,'member_profile','reports not said'),
 (pg_temp.key(115),pg_temp.member(8),'warn',null,'x',1,null,0,'member_profile','decisions not said'),(pg_temp.key(115),pg_temp.member(8),'warn',null,'x',1,0,null,'member_profile','suspensions not said')) v(k,i,a,d,n,s,e,u,kd,what);
-- Later decisions.
select is(pg_temp.hears(pg_temp.key(116),pg_temp.member(8),'hide','spam',null,'x',2,0,0),'false','eva hides finn and saw both reports');
select is((select array_agg(pg_temp.hears(pg_temp.key(119+n::integer),pg_temp.member(8),'warn',r,null,'x',1,n::integer,9) order by n) from unnest(array['spam','harassment','hate','threat','sexual','minor','private_details','impersonation','false_wine','other']) with ordinality v(r,n)),
 array_fill('false'::text,array[10]),'a warning for each rule; it saw one report, and does not ask about suspensions');
select is(pg_temp.now(8),'hidden 0/2 11 0 restore,warn,suspend','a warning shows no hidden name, and opens no report that was closed');
select is((select c.made_at=p.joined_at and m.item_made_at=p.joined_at from member_internal.case_facts('member_profile',pg_temp.member(8)) c,public.member_profiles p,public.moderation_actions m where p.member_id=pg_temp.member(8) and m.item_id=p.member_id and m.number=1),true,'made_at is when the profile was made');
select is(array[pg_temp.hears(pg_temp.key(130),pg_temp.member(8),'suspend','spam',1,'x',1,11,0),pg_temp.hears(pg_temp.key(131),pg_temp.member(8),'lift',null,null,'x',1,12,1),pg_temp.hears(pg_temp.key(132),pg_temp.member(8),'suspend','spam',30,'x',1,13,2)],
 array['false','false','false'],'suspended for a day, lifted, and suspended for 30');
select is((select count(*)::integer from member_internal.suspensions(pg_temp.actor(8))),1,'a lift ends what came before it, not what comes after');
select is(array[pg_temp.hears(pg_temp.key(132),pg_temp.member(8),'suspend','hate',30,'x',1,13,2),pg_temp.hears(pg_temp.key(132),pg_temp.member(8),'suspend','spam',7,'x',1,13,2),pg_temp.hears(pg_temp.key(132),pg_temp.member(8),'suspend','spam',30,'y',1,13,2)],
 array_fill('23505 SAFETY_KEY_CONFLICT'::text,array[3]),'the same key with another rule, another end or another note');
select is(pg_temp.hears(pg_temp.key(133),pg_temp.member(8),'warn','spam',null,'x',1,15,0),'PT409 SAFETY_CASE_CHANGED','more decisions than there are');
update public.moderator_grants set revoked_at=clock_timestamp() where actor_id=pg_temp.actor(7);
select is(pg_temp.hears(pg_temp.key(132),pg_temp.member(8),'suspend','spam',30,'x',1,13,2),'true','the first answer again, also when the grant is gone');
update public.moderator_grants set revoked_at=null where actor_id=pg_temp.actor(7);
update auth.users set deleted_at=now() where id=pg_temp.account(8);
select is(pg_temp.now(8),'deleted 0/2 14 3 ','hidden, suspended, and the account deleted: nothing to restore, nobody to lift');
-- Another kind with the same id, another writer in the report, every photo of every open report
select pg_temp.told('post',pg_temp.member(9),1,8),pg_temp.told('member_profile',pg_temp.member(7),1,8),pg_temp.told('member_profile',pg_temp.key(134),1,9,array[pg_temp.key(135),pg_temp.key(136)]),pg_temp.told('member_profile',pg_temp.key(134),2,9);
insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id) values('post',pg_temp.member(9),1,'hide','spam','x',1,pg_temp.actor(2),pg_temp.member(2));
select is(concat_ws(' ',member_internal.is_hidden('member_profile',pg_temp.member(9)),member_internal.reports_closed('member_profile',pg_temp.member(9)),(select c.decisions from member_internal.case_facts('member_profile',pg_temp.member(9)) c),
 member_internal.can_review(pg_temp.actor(7),'member_profile',pg_temp.member(9))),'f 0 0 f','a report or a decision about another kind with the same id says nothing here');
select is(concat_ws(' ',member_internal.can_review(pg_temp.actor(7),'member_profile',pg_temp.member(7)),(select c.author_actor_id=pg_temp.actor(7) from member_internal.case_facts('member_profile',pg_temp.member(7)) c)),'f t','whoever wrote it today is the writer and a party, whomever the reports name');
select is(array[member_internal.is_evidence(pg_temp.key(135)),member_internal.is_evidence(pg_temp.key(136)),member_internal.can_review_photo(pg_temp.actor(7),pg_temp.key(136)),member_internal.can_review_photo(pg_temp.actor(9),pg_temp.key(136))],
 array[true,true,true,false],'every photo of every open report is evidence, and a moderator who wrote it doesn''t get it');
-- Who may review.
select is((select public.set_member_contact(pg_temp.key(137),'block',pg_temp.member(3))->>'outcome' from pg_temp.as_user(7))||pg_temp.report(7,138,3),'donedone','eva blocks ben and reports him');
select is(member_internal.can_review(pg_temp.actor(7),'member_profile',pg_temp.member(3)),false,'a moderator who blocked the writer needs somebody else''s report too');
insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.member(9),'membership','membership-test-1',false,'local-synthetic');
select is(member_internal.moderator_refusal(pg_temp.actor(9)),null,'consent is not asked');
select public.close_membership(pg_temp.key(139)) from pg_temp.as_user(9);
select is(member_internal.moderator_refusal(pg_temp.actor(9)),'PEOPLE_NOT_JOINED','a moderator who left');
-- Three open reports of one person about one item are the most there can be; a decision makes room for a new one.
select pg_temp.told('member_profile',pg_temp.member(7),2,7),pg_temp.told('member_profile',pg_temp.member(7),3,7);
select is(pg_temp.report(4,140,7),'unchanged','three of ana''s reports about eva wait: no fourth');
insert into public.moderation_actions(kind,item_id,number,action,note,reports_seen,moderator_actor_id,moderator_member_id) values('member_profile',pg_temp.member(7),1,'dismiss','x',1,pg_temp.actor(2),pg_temp.member(2));
select is(pg_temp.report(4,141,7),'done','one of them was decided, so there is room again');
-- The tables themselves.
create function pg_temp.unnamed(p_shared boolean) returns void language sql as $$
 insert into public.content_reports select (jsonb_populate_record(r,jsonb_build_object('report_id',gen_random_uuid(),'number',9,'author_actor_id',null,'author_member_id',null,'shared',p_shared))).*
 from public.content_reports r where r.kind='member_profile' and r.item_id=pg_temp.member(8) and r.number=1 $$;
select throws_ok('select pg_temp.unnamed(false)','23514','new row for relation "content_reports" violates check constraint "content_reports_author_known"','a report about what is not shared names who wrote it');
select lives_ok('select pg_temp.unnamed(true)','one about what is shared may name nobody');
select throws_ok(format('insert into public.moderation_actions(kind,item_id,number,action,rule,until,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id) values(%L,pg_temp.member(9),%s,%L,%L,%s,%L,%s,pg_temp.actor(2),pg_temp.member(2),%s)','post',n,a,r,u,t,s,w),st,null,'the table refuses '||what) from (values
 (2,'hide',null,'null','x',1,'null','23514','a hide without a rule'),(2,'dismiss','spam','null','x',1,'null','23514','a dismissal with one'),(2,'hide','rude','null','x',1,'null','23514','an unknown rule'),
 (2,'hide','spam','now()+interval ''1 day''','x',1,'null','23514','a hide that ends'),(2,'warn','spam','null','x',1,'null','23514','a warning to nobody'),(2,'warn','spam','null','x',1,'pg_temp.actor(2)','23514','a moderator about themselves'),
 (2,'restore',null,'null','','1','null','23514','no note'),(2,'restore',null,'null','x',0,'null','23514','no report seen'),(1,'restore',null,'null','x',1,'null','23505','a number that is taken')) v(n,a,r,u,t,s,w,st,what);
select throws_ok($$update public.moderator_grants set revoked_at=granted_at-interval '1 day'$$,'23514',null,'nor a grant taken back before it was given');
select is((select count(*)::integer from pg_index i where i.indrelid='public.moderation_actions'::regclass and pg_get_indexdef(i.indexrelid) ~ '[(]author_actor_id, id DESC[)]'),1,'an index for the suspensions of one person: every write asks for them');
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.moderation_actions) or exists(select 1 from public.moderator_grants) then
  raise exception using errcode='55000',message='MEMBER_MODERATION_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_MODERATION_DOWN_REQUIRES_NO_ROWS','the down file refuses');
-- The down file deletes the answers that these commands stored.
reset role;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind='decide'),1,'an answer of each kind is there');
delete from member_internal.requests where kind='decide';
select is((select array_agg(distinct r.kind order by r.kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id::text like 'f2041000-%'),array['block','confirm_age','delete_account','join','report','save_profile'],'after the down file only older commands have answers');
select * from finish();
