-- 0201: blocks, mutes, switches, allowances and the three questions later surfaces ask. Run as postgres; rollback-only,
-- synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK. A follow that
-- crosses a block comes with 0202, suspended people and moderators with 0204.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- 1 ana blocks and mutes, 2 ben is blocked, 3 cleo stands beside, 4 has not joined.
create function pg_temp.account(i integer) returns uuid language sql immutable as $$ select ('f2001000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
create function pg_temp.key(i integer) returns uuid language sql immutable as $$ select ('f2002000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid $$;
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
create function pg_temp.contact(who integer,k integer,command text,target uuid) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.set_member_contact(pg_temp.key(k),command,target)->>'outcome';end $$;
create function pg_temp.page(who integer,target integer) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);return public.read_member_profile(pg_temp.member(target))->>'detail';
exception when insufficient_privilege then return sqlerrm;end $$;
create function pg_temp.found(who integer,h text) returns integer language plpgsql as $$
begin perform pg_temp.as_user(who);return jsonb_array_length(public.find_members(h)->'people');end $$;
create function pg_temp.held(who integer,which text) returns text language plpgsql as $$
begin perform pg_temp.as_user(who);
 return (select string_agg((case x->>'memberId' when pg_temp.member(2)::text then 'ben' when pg_temp.member(3)::text then 'cleo' else 'other' end)||' '||coalesce(x->'name'->>'displayName','no name'),', ' order by n)
  from jsonb_array_elements(public.read_held_members(which,null)->'body'->'rows') with ordinality r(x,n));end $$;
create function pg_temp.said(who integer,target uuid) returns text language plpgsql as $$
declare b jsonb;begin perform pg_temp.as_user(who);b:=public.read_member_contact(target)->'body';return concat(b->>'blocked',' ',b->>'muted');end $$;

-- Whether this transaction holds an advisory lock, by the text and the seed of its key.
create function pg_temp.holds(p text,seed integer) returns boolean language sql as $$
 select exists(select 1 from pg_locks l where l.locktype='advisory' and l.pid=pg_backend_pid() and l.granted and l.objsubid=1
  and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended(p,seed)) $$;

insert into member_internal.accounts(account_id) select pg_temp.account(i) from generate_series(1,3) i;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at)
 select pg_temp.account(i),'authenticated','authenticated','member-200-'||i||'@example.test',now(),now(),now() from generate_series(1,4) i;
set local role authenticated;
insert into s_member(i,id) values(1,pg_temp.join_as(1,1,'ana','Ana Test')),(2,pg_temp.join_as(2,2,'ben','Ben Test')),(3,pg_temp.join_as(3,3,'cleo','Cleo Test'));
select pg_temp.as_user(i),public.save_member_profile(pg_temp.key(10+i),1,n,'everyone') from (values(1,'Ana Test'),(2,'Ben Test')) v(i,n);
reset role;
update s_member m set actor=p.actor_id from public.member_profiles p where p.member_id=m.id;

-- Who may call what, and what cannot be reached.
select is((select array_agg(p.proname||' '||r order by p.proname,r) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r
 where p.pronamespace='public'::regnamespace and p.proname in ('set_member_contact','read_member_contact','read_held_members') and has_function_privilege(r,p.oid,'execute')),
 array['read_held_members authenticated','read_member_contact authenticated','set_member_contact authenticated'],'each function has one kind of caller');
select is((select count(*)::integer from unnest(array['anon','authenticated','service_role']) r where exists(select 1 from pg_proc p where p.pronamespace='member_internal'::regnamespace and has_function_privilege(r,p.oid,'execute'))
 or exists(select 1 from pg_class c where (c.relnamespace='member_internal'::regnamespace or c.relname in ('member_blocks','member_mutes','surface_switches','write_allowances'))
  and c.relkind='r' and (has_table_privilege(r,c.oid,'select,insert,update,delete,truncate') or not c.relrowsecurity))),0,'no API role reaches a table or a private helper');

set local role authenticated;
select set_config('request.jwt.claims','{}',true);
select throws_ok($$select public.set_member_contact(pg_temp.key(90),'block',pg_temp.member(2))$$,'42501','SETUP_AUTH_REQUIRED','signed out: no block');
select throws_ok($$select public.read_held_members('blocks',null)$$,'42501','SETUP_AUTH_REQUIRED','signed out: no list');
select throws_ok($$select pg_temp.contact(4,90,'block',pg_temp.member(2))$$,'42501','PEOPLE_NOT_JOINED','not joined: no block');
select throws_ok($$select pg_temp.said(4,pg_temp.member(2))$$,'42501','PEOPLE_NOT_JOINED','not joined: no answer about anyone');
select throws_ok($$select pg_temp.contact(1,90,'block',pg_temp.key(99))$$,'42501','SAFETY_NOT_FOUND','an id that never belonged to anyone');
select throws_ok($$select pg_temp.contact(1,90,'mute',pg_temp.member(1))$$,'22023','SAFETY_SELF','not oneself');
select throws_ok($$select pg_temp.contact(1,90,'follow',pg_temp.member(2))$$,'22023','SAFETY_REQUEST_INVALID','no other command');
select pg_temp.as_user(1);
select throws_ok(format('select public.read_held_members(%L,%L)',v,a),'22023','SAFETY_REQUEST_INVALID','not a list or a place in it: '||v||' '||coalesce(a,'start'))
 from (values('follows',null),('blocks','x'),('blocks','2026-13-45T00:00:00.000000Z_f2002000-0000-4000-8000-000000000001')) q(v,a);

-- Mute: seen by nobody else, and closes nothing.
create function pg_temp.holds_pair(a integer,b integer) returns boolean language sql as $$
 select pg_temp.holds('member_pair:'||least(pg_temp.actor(a),pg_temp.actor(b))||':'||greatest(pg_temp.actor(a),pg_temp.actor(b)),200) $$;
select is(pg_temp.holds_pair(1,3),false,'no lock on this pair yet');
select is(pg_temp.contact(1,20,'mute',pg_temp.member(3)),'done','mute');
select is(pg_temp.holds_pair(1,3)||' '||pg_temp.holds_pair(3,1),'true true','a command on two people holds the pair, whoever acts');
select is(pg_temp.contact(1,21,'mute',pg_temp.member(3)),'unchanged','mute again');
select is(pg_temp.said(1,pg_temp.member(3))||', '||pg_temp.said(3,pg_temp.member(1)),'false true, false false','only the one who muted is told');
select is(pg_temp.page(3,1)||' '||pg_temp.page(1,3),'full name_only','a mute closes no page');
select is(pg_temp.held(1,'mutes'),'cleo Cleo Test','the list of mutes');
-- A mute or a block reads no name that the page doesn't show.
select pg_temp.as_user(3);
select public.save_member_profile(pg_temp.key(110),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,'Cleo Test','only_me');
select is(pg_temp.contact(1,111,'unmute',pg_temp.member(3))||' '||pg_temp.contact(1,112,'mute',pg_temp.member(3))||' '||pg_temp.contact(1,113,'block',pg_temp.member(3)),'done done done','a profile for nobody can be muted and blocked');
select is(pg_temp.held(1,'mutes')||', '||pg_temp.held(1,'blocks'),'cleo no name, cleo no name','without its name');
select pg_temp.as_user(3);
select public.save_member_profile(pg_temp.key(114),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,'Cleo Test','followers');
select is(pg_temp.contact(1,115,'unblock',pg_temp.member(3))||' '||pg_temp.held(1,'mutes'),'done cleo no name','and it does not come later by itself');
select is(pg_temp.contact(1,116,'unmute',pg_temp.member(3))||' '||pg_temp.contact(1,117,'mute',pg_temp.member(3))||' '||pg_temp.held(1,'mutes'),'done done cleo Cleo Test','muted again, with the name the page shows now');
reset role;
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(1),'age-0','US','local-synthetic');
set local role authenticated;
select is(pg_temp.contact(1,24,'mute',pg_temp.member(2))||' '||pg_temp.held(1,'mutes'),'done ben no name, cleo Cleo Test','with an old age answer ana opens no page, so a mute gives no name');
select is(pg_temp.contact(1,25,'unmute',pg_temp.member(2))||' '||(select public.confirm_member_age(pg_temp.key(26),true,'age-1','US')->>'kind'),'done confirm_age','until she answers again');
reset role;
select is(member_internal.has_muted(pg_temp.actor(1),pg_temp.actor(3))||' '||member_internal.has_muted(pg_temp.actor(3),pg_temp.actor(1)),'true false','a mute has one direction');
select is(member_internal.has_muted(pg_temp.actor(2),pg_temp.actor(3)),false,'and is one person''s own');
set local role authenticated;
select is(pg_temp.contact(1,22,'unmute',pg_temp.member(3))||' '||pg_temp.contact(1,23,'unmute',pg_temp.member(3)),'done unchanged','unmute, once');

-- Block: both ways, at once, everywhere, and the visitor still sees what is open to everyone.
select is(pg_temp.page(1,2)||' '||pg_temp.page(2,1)||' '||pg_temp.found(1,'ben')||pg_temp.found(2,'ana'),'full full 11','before: each finds the other');
select is(pg_temp.contact(1,30,'block',pg_temp.member(2)),'done','block');
select is((select j->>'replayed'||' '||(j->>'outcome') from public.set_member_contact(pg_temp.key(30),'block',pg_temp.member(2)) j),'true done','the same key gives the first answer again');
select throws_ok($$select public.set_member_contact(pg_temp.key(30),'block',pg_temp.member(3))$$,'23505','SAFETY_KEY_CONFLICT','the same key for another person is refused');
select throws_ok($$select public.set_member_contact(pg_temp.key(30),'unblock',pg_temp.member(2))$$,'23505','SAFETY_KEY_CONFLICT','or for the opposite command on the same person');
select is(pg_temp.page(1,2)||' '||pg_temp.page(2,1)||' '||pg_temp.found(1,'ben')||pg_temp.found(2,'ana'),'PEOPLE_NOT_FOUND PEOPLE_NOT_FOUND 00','after: neither finds the other, by page or by handle');
select is(pg_temp.page(3,1)||' '||pg_temp.page(3,2),'full full','a third person sees both');
reset role;set local role service_role;
select is(public.public_member_profile(pg_temp.member(1))->>'detail','full','a visitor still sees a profile open to everyone');
reset role;set local role authenticated;
select is(pg_temp.said(2,pg_temp.member(1)),'false false','the blocked person is not told');
select is(pg_temp.said(1,pg_temp.member(2))||', '||pg_temp.said(1,pg_temp.key(99)),'true false, false false','the one who blocked is, and an unknown id answers like anyone');
select is(pg_temp.held(1,'blocks')||' | '||coalesce(pg_temp.held(2,'blocks'),'none'),'ben Ben Test | none','each has their own list');
select is(pg_temp.contact(2,31,'block',pg_temp.member(1)),'done','the blocked person can block back, with the same answer');
select is((select x->'name' from jsonb_array_elements(public.read_held_members('blocks',null)->'body'->'rows') x),'null','and gets no name, because they were blocked first');
reset role;
select is(member_internal.can_contact(pg_temp.actor(1),pg_temp.actor(2))||' '||member_internal.can_contact(pg_temp.actor(2),pg_temp.actor(1)),'false false','no contact either way');
select is(member_internal.can_see(pg_temp.actor(2),'member_profile',pg_temp.member(1))||' '||member_internal.can_see(null,'member_profile',pg_temp.member(1)),'false true','can_see: not the blocked person, but a visitor');
set local role authenticated;
select is(pg_temp.contact(1,32,'unblock',pg_temp.member(2)),'done','unblock');
select is(pg_temp.page(1,2),'PEOPLE_NOT_FOUND','the other block still stands');
select is(pg_temp.contact(2,33,'unblock',pg_temp.member(1))||' '||pg_temp.page(1,2),'done full','until that one is taken back too');

-- What each question answers without a block.
reset role;
select is(member_internal.can_contact(pg_temp.actor(1),pg_temp.actor(3))||' '||member_internal.can_contact(pg_temp.actor(1),pg_temp.actor(1))||' '||member_internal.can_contact(pg_temp.actor(1),pg_temp.key(99)),'true false false','contact: two members, not oneself, not a stranger');
select is((select string_agg(member_internal.can_see(v,'member_profile',pg_temp.member(3))::text,' ' order by n) from unnest(array[pg_temp.actor(3),pg_temp.actor(1),null]) with ordinality u(v,n)),'true false false',
 'can_see: a profile for followers is the owner''s, and nobody else''s yet');
select is(member_internal.can_see(pg_temp.actor(1),'member_profile',pg_temp.key(99)),false,'can_see: an unknown id');
select throws_ok($$select member_internal.can_see(null,'no_such_kind',pg_temp.key(1))$$,'42501','SAFETY_NOT_OPEN','can_see: a kind that has not landed is refused');

-- A blocked person who closes and joins again is still blocked, and nothing says that it is the same person.
set local role authenticated;
select is(pg_temp.contact(1,41,'mute',pg_temp.member(2))||' '||pg_temp.contact(1,40,'block',pg_temp.member(2)),'done done','muted and blocked, each with the name');
select pg_temp.as_user(2);
select is(public.close_membership(pg_temp.key(42))->>'kind','delete_account','the blocked person closes the profile');
select is(pg_temp.held(1,'blocks')||', '||pg_temp.held(1,'mutes'),'ben no name, ben no name','the name goes from both lists');
reset role;
select is((select array_agg(x order by x) from (select 'block '||concat_ws(' ',b.member_id=pg_temp.member(2),b.handle,b.display_name) from public.member_blocks b where b.blocker_actor_id=pg_temp.actor(1)
 union all select 'mute '||concat_ws(' ',m.member_id=pg_temp.member(2),m.handle,m.display_name) from public.member_mutes m where m.muter_actor_id=pg_temp.actor(1)) u(x)),array['block t','mute t'],'nor do the rows keep it');
select is(member_internal.can_contact(pg_temp.actor(2),pg_temp.actor(3)),false,'and contacts nobody after that');
set local role authenticated;
insert into s_member(i,id) values(22,pg_temp.join_as(2,43,'ben_two','Ben Again'));
select is(pg_temp.page(2,1),'PEOPLE_NOT_FOUND','under a new id the block still holds');
select is(pg_temp.said(1,pg_temp.member(22))||' '||pg_temp.contact(1,44,'unblock',pg_temp.member(22))||' '||pg_temp.contact(1,45,'block',pg_temp.member(22)),'false false unchanged done','the new id answers like anyone else''s');
select is(pg_temp.held(1,'blocks'),'other no name, ben no name','without a name, as when that person blocked first, left or withdrew consent');
select is(pg_temp.contact(1,46,'unblock',pg_temp.member(22))||' '||pg_temp.page(2,1),'done PEOPLE_NOT_FOUND','and taking that back leaves the first block');
select is(pg_temp.contact(1,47,'unblock',pg_temp.member(2))||' '||pg_temp.page(2,1),'done full','a block on a closed profile can be taken back');

-- Withdrawn consent: no name, and no contact towards that person.
select is(pg_temp.contact(1,118,'mute',pg_temp.member(3))||' '||pg_temp.held(1,'mutes'),'done cleo Cleo Test, ben no name','muted before that');
select pg_temp.as_user(3);
select is(public.set_member_consent(pg_temp.key(50),false,'membership-test-1')->>'outcome','saved','consent withdrawn');
select is(pg_temp.held(1,'mutes'),'cleo no name, ben no name','the name that was kept is left out while it is hidden');
select is(pg_temp.contact(1,51,'block',pg_temp.member(3))||' '||pg_temp.held(1,'blocks')||' '||pg_temp.contact(1,52,'unblock',pg_temp.member(3)),'done cleo no name done','blocked without a name');
select is(pg_temp.contact(3,53,'block',pg_temp.member(1))||' '||pg_temp.contact(3,54,'unblock',pg_temp.member(1)),'done done','someone who withdrew can still block');
reset role;
select is(member_internal.can_contact(pg_temp.actor(1),pg_temp.actor(3))||' '||member_internal.can_contact(pg_temp.actor(3),pg_temp.actor(1)),'false true','contact asks the consent of the one being contacted');

-- assert_can_act: its reasons in order, then the switch, then the allowance.
select pg_temp.as_user(4);
select throws_ok($$select member_internal.assert_can_act(null,'profile','member_profile')$$,'42501','PEOPLE_NOT_JOINED','write: not joined');
select pg_temp.as_user(3);
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(3),'profile','member_profile')$$,'42501','PEOPLE_CONSENT_NEEDED','write: consent withdrawn');
insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.member(3),'age-0','US','local-synthetic');
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(3),'profile','member_profile')$$,'42501','PEOPLE_AGE_NEEDED','write: an old age answer comes first');
select pg_temp.as_user(1);
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(1),'profile','no_such_kind')$$,'42501','SAFETY_NOT_OPEN','write: a kind without a switch');
select throws_ok($$select member_internal.assert_can_act(pg_temp.actor(1),'no_such_action',null)$$,'54000','SAFETY_SLOW_DOWN','write: an action without an allowance');
update public.surface_switches set is_on=false where kind='member_profile';
set local role authenticated;
select throws_ok($$select public.save_member_profile(pg_temp.key(60),2,'Ana Other','everyone')$$,'42501','SAFETY_NOT_OPEN','profiles switched off: no new name');
select is(public.save_member_profile(pg_temp.key(61),2,'Ana Test','members')->>'outcome','saved','profiles switched off: showing less still works');
reset role;
update public.surface_switches set is_on=true where kind='member_profile';
update public.write_allowances set hourly=3 where action='profile';
delete from member_internal.allowance_uses;
set local role authenticated;
create function pg_temp.rename(k integer,n text) returns text language plpgsql as $$
begin perform pg_temp.as_user(1);return public.save_member_profile(pg_temp.key(k),(public.read_my_membership()->'profile'->>'profileVersion')::bigint,n,'members')->>'outcome';
exception when program_limit_exceeded then return sqlerrm;end $$;
select is(pg_temp.rename(70,'Ana A')||' '||pg_temp.rename(71,'Ana A')||' '||pg_temp.rename(72,'Ana B')||' '||pg_temp.rename(73,'Ana C')||' '||pg_temp.rename(74,'Ana D'),
 'saved unchanged saved saved SAFETY_SLOW_DOWN','three changes an hour here, and saving the same is not one');
reset role;
update member_internal.allowance_uses set used_at=used_at-interval '61 minutes' where id=(select min(id) from member_internal.allowance_uses);
set local role authenticated;
select is(pg_temp.rename(75,'Ana D')||' '||pg_temp.rename(76,'Ana E'),'saved SAFETY_SLOW_DOWN','the hour rolls');
reset role;

-- A command that names an earlier id holds the profile that person has now, so nobody leaves halfway through it.
insert into public.actors(id) values(pg_temp.key(900));
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,display_name,closed_at) select pg_temp.key(900+i),pg_temp.key(900),p.personal_tenant_id,'gone'||i,
 case when i=2 then 'Gone Test' end,case when i=1 then now()+interval '1 minute' end from generate_series(1,2) i cross join (select personal_tenant_id from public.member_profiles where member_id=pg_temp.member(1)) p;
select is((select xmax::text from public.member_profiles where member_id=pg_temp.key(902)),'0','nobody holds the profile');
set local role authenticated;
select is(pg_temp.contact(1,80,'unmute',pg_temp.key(901)),'unchanged','a command by the earlier id');
reset role;
select isnt((select xmax::text from public.member_profiles where member_id=pg_temp.key(902)),'0','holds the later profile');

-- A list longer than a page, newest first, with two rows at one moment, loses and repeats nobody.
insert into public.actors(id) select pg_temp.key(1000+i) from generate_series(1,120) i;
insert into public.member_profiles(member_id,actor_id,personal_tenant_id,handle,display_name) select pg_temp.key(2000+i),pg_temp.key(1000+i),p.personal_tenant_id,'many'||i,'Many '||i
 from generate_series(1,120) i cross join (select personal_tenant_id from public.member_profiles where member_id=pg_temp.member(1)) p;
insert into public.member_blocks(blocker_actor_id,member_id,blocked_actor_id,created_at) select pg_temp.actor(1),pg_temp.key(2000+i),pg_temp.key(1000+i),'2026-05-01Z'::timestamptz+(i/3)*interval '1 second' from generate_series(1,120) i;
create temporary table s_pages(n integer,body jsonb);
grant all on s_pages to authenticated;
set local role authenticated;
select pg_temp.as_user(1);
insert into s_pages select 1,public.read_held_members('blocks',null)->'body';
insert into s_pages select 2,public.read_held_members('blocks',(select body->>'next' from s_pages where n=1))->'body';
insert into s_pages select 3,public.read_held_members('blocks',(select body->>'next' from s_pages where n=2))->'body';
select is((select string_agg(jsonb_array_length(body->'rows')||case when body->>'next' is null then ' end' else ' more' end,', ' order by n) from s_pages),'50 more, 50 more, 20 end','three pages');
select is((select count(distinct x->>'memberId')::integer from s_pages,jsonb_array_elements(body->'rows') x),120,'every row once');
reset role;
-- Going down stops while any of this is there. Word for word the check of the down file.
select throws_ok($down$do $$begin
 if exists(select 1 from public.member_blocks) or exists(select 1 from public.member_mutes) then
  raise exception using errcode='55000',message='MEMBER_SAFETY_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','MEMBER_SAFETY_DOWN_REQUIRES_NO_ROWS','the down file refuses');
-- The down file deletes the answers that these commands stored.
reset role;
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind in ('block','unblock','mute','unmute')),4,'an answer of each kind is there');
delete from member_internal.requests where kind in ('block','unblock','mute','unmute');
select is((select array_agg(distinct r.kind order by r.kind) from member_internal.requests r join public.actors a on a.id=r.actor_id where a.auth_user_id::text like 'f2001000-%'),array['confirm_age','delete_account','join','save_profile','set_consent'],'after the down file only older commands have answers');
select * from finish();
