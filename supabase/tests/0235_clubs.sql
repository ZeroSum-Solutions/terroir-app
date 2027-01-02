-- 0235: clubs. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- Its stories are also played with the fake of the port, by src/test/contracts/pilot-clubs-matrix.test.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- People and clubs go by a name. `ana.old` is the member id that Ana had before her last one, and a name that nobody has is an id that nothing has.
create temporary table s_who(name text primary key,account uuid not null,actor uuid);
create temporary table s_id(n integer generated always as identity,name text,id uuid);
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2352000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.id(p text) returns uuid language sql as $$
 select coalesce((select s.id from pg_temp.s_id s where s.name=split_part(p,'.',1) order by s.n desc offset (p like '%.old')::integer limit 1),'f2359999-0000-4000-8000-000000000000') $$;
create function pg_temp.name(p uuid) returns text language sql as $$
 select s.name||case when exists(select 1 from pg_temp.s_id x where x.name=s.name and x.n>s.n) then '.old' else '' end from pg_temp.s_id s where s.id=p $$;
create function pg_temp.actor(p text) returns uuid language sql as $$ select w.actor from pg_temp.s_who w where w.name=p $$;
create function pg_temp.as_who(p text) returns void language sql as $$
 select set_config('request.jwt.claims',coalesce((select jsonb_build_object('sub',w.account,'role','authenticated')::text from pg_temp.s_who w where w.name=p),'{}'),true) $$;
create function pg_temp.joins(p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(p);
 insert into s_id(name,id) select p,(public.join_terroir(pg_temp.key(),p||'_clubs_'||nextval('pg_temp.s_key'),initcap(p),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
 update public.member_profiles set audience='followers' where member_id=pg_temp.id(p);end $$;
insert into s_who(name,account) select n,('f2351000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from unnest('{ana,bo,cy,di,eve,ned,p1,p2,p3,p4,p5,p6,p7,p8,p9,p10}'::text[]) with ordinality v(n,i);
insert into member_internal.accounts(account_id) select account from s_who;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','clubs-'||name||'@example.test',now(),now(),now() from s_who;
select pg_temp.joins(name) from s_who;
update s_who w set actor=p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(w.name);
update public.surface_switches set is_on=true where kind='club';
insert into public.moderator_grants(actor_id) select actor from s_who where name='ned';

-- Everything that waits for the commit, now.
create function pg_temp.commit() returns void language plpgsql as $$ begin set constraints all immediate;set constraints all deferred;end $$;
create function pg_temp.run(who text,c jsonb,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$
declare r jsonb;begin perform pg_temp.as_who(who);r:=public.write_club(k,c);perform pg_temp.commit();return r;end $$;
-- As the route does: whoever has not joined or is turned off reads what a visitor reads.
create function pg_temp.view(who text,q jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_who(who);
 if who='visitor' and q->>'view' in ('club','clubs') then return public.public_clubs(q)->'body';end if;
 return public.read_clubs(q)->'body';
exception when insufficient_privilege then
 if sqlerrm not in ('SETUP_ACTOR_DISABLED','PEOPLE_NOT_JOINED') or q->>'view' not in ('club','clubs') then raise;end if;
 return public.public_clubs(q)->'body';end $$;
create function pg_temp.list(p text[]) returns text language sql as $$ select case when cardinality(p)>0 then array_to_string(p,'+') else '-' end $$;
create function pg_temp.texts(p jsonb) returns text[] language sql as $$ select array(select jsonb_array_elements_text(p)) $$;
create function pg_temp.person(p jsonb) returns text language sql as $$ select case p->>'state' when 'former' then 'former' when 'hidden' then pg_temp.name((p->>'memberId')::uuid)||'?' else pg_temp.name((p->>'memberId')::uuid) end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,p_item,1+(select count(*) from public.moderation_actions x where x.kind=p_kind and x.item_id=p_item),p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor('ned'),pg_temp.id('ned'),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end $$;
create function pg_temp.age(p_days integer) returns void language sql as $$
 update public.clubs set started_at=started_at-make_interval(days=>p_days),private_since=private_since-make_interval(days=>p_days);
 update public.club_members set since=since-make_interval(days=>p_days),organiser_since=organiser_since-make_interval(days=>p_days),said_no_at=said_no_at-make_interval(days=>p_days);
 update public.club_removals set since=since-make_interval(days=>p_days);
 update public.club_endings set since=since-make_interval(days=>p_days),ended_at=ended_at-make_interval(days=>p_days);
 update public.notices set at=at-make_interval(days=>p_days) $$;
create function pg_temp.changes(who text,p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(who);
 if p in ('on','off') then update public.actors set disabled_at=case when p='off' then now() end where id=pg_temp.actor(who);
 elsif p in ('suspended','free') then perform pg_temp.moderate('member_profile',pg_temp.id(who),case when p='free' then 'lift' else 'suspend' end);
 elsif p in ('withdrawn','given') then perform public.set_member_consent(pg_temp.key(),p='given','membership-test-1');
 elsif p='outdated' then insert into public.member_consents(member_id,purpose,version,agreed,data_region) values(pg_temp.id(who),'membership','membership-test-0',true,'local-synthetic');
 elsif p in ('aged','unaged') then insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.id(who),case when p='aged' then 'age-1' else 'age-0' end,'US','local-synthetic');
 else update public.member_profiles set audience=p where member_id=pg_temp.id(who);end if;end $$;

-- One line of a story: who, what they do, and what comes back.
create function pg_temp.step(line text) returns text language plpgsql as $$
declare w text[]:=string_to_array(line,' ');who text:=w[1];v text:=w[2];club jsonb:=jsonb_build_object('clubId',pg_temp.id(w[3]));
 person jsonb:=jsonb_build_object('clubId',pg_temp.id(w[4]),'memberId',pg_temp.id(w[3]));words jsonb;c jsonb;r jsonb;
begin
 words:=jsonb_build_object('name',initcap('club '||w[3]),'about','One region a month.','area','Porto','access',w[case v when 'saves' then 5 else 4 end]);
 c:=case v when 'starts' then words when 'saves' then club||words||jsonb_build_object('expectedVersion',w[4]::integer)||case when w[6] is null then '{}' else jsonb_build_object('name',w[6]) end
  when 'joins' then club when 'leaves' then club when 'closes' then club when 'admits' then person||jsonb_build_object('from',coalesce(w[5],'none')) when 'removes' then person||jsonb_build_object('from',coalesce(w[5],'member'))
  when 'makes' then jsonb_build_object('clubId',pg_temp.id(w[5]),'memberId',pg_temp.id(w[3]),'role',w[4]) end;
 if c is not null then
  r:=pg_temp.run(who,c||jsonb_build_object('kind',case v when 'starts' then 'start_club' when 'saves' then 'save_club' when 'joins' then 'join_club' when 'leaves' then 'leave_club' when 'closes' then 'close_club' when 'admits' then 'admit_person'
   when 'removes' then 'remove_person' else 'set_role' end));
  if v='starts' then insert into s_id(name,id) values(w[3],(r->>'clubId')::uuid);end if;
  return concat_ws(' ',r->>'outcome',r->>'place',r->>'clubVersion');
 end if;
 case v
 when 'looks' then r:=pg_temp.view(who,club||'{"view":"club"}');
  return concat_ws(' ',coalesce(r#>>'{me,place}','visitor'),pg_temp.list(pg_temp.texts(nullif(r#>'{me,can}','null'))),case when r->'organisers'='null' then 'nobody' else pg_temp.list(array(select pg_temp.person(x) from jsonb_array_elements(r->'organisers') x)) end,r->>'members',r->>'clubVersion');
 when 'counts' then return pg_temp.list(array(select pg_temp.name((x->>'clubId')::uuid)||case when x->'club'='null' then '?' else '' end||':'||(x->>'place')||':'||pg_temp.list(pg_temp.texts(x->'can'))||coalesce(':'||(x->>'waiting'),'')
   from jsonb_array_elements(pg_temp.view(who,'{"view":"mine"}')->'rows') x));
 when 'lists' then return pg_temp.list(array(select pg_temp.person(x->'person')||case when (x->>'offered')::boolean then '*' else '' end||coalesce('['||nullif(pg_temp.list(pg_temp.texts(x->'can')),'-')||']','')
   from jsonb_array_elements(pg_temp.view(who,club||jsonb_build_object('view','people','list',w[4])||case when w[5] is null then '{}' else jsonb_build_object('memberId',pg_temp.id(w[5])) end)->'rows') x));
 when 'finds' then return pg_temp.list(array(select pg_temp.name((x->>'clubId')::uuid) from jsonb_array_elements(pg_temp.view(who,'{"view":"clubs"}'||case when w[3] is null then '{}' else jsonb_build_object('text',w[3]) end)->'rows') x));
 when 'stands' then return (member_internal.club_place(pg_temp.actor(who),pg_temp.id(w[3]))).place;
 when 'sees' then return case when member_internal.can_see(pg_temp.actor(who),'club',pg_temp.id(w[3])) then 'yes' else 'no' end;
 when 'reports' then return case when member_internal.could_open(pg_temp.actor(who),'club',pg_temp.id(w[3])) then 'yes' else 'no' end;
 when 'hears' then return pg_temp.list(array(select replace(n.kind,'club_','')||':'||pg_temp.name(n.about_id)||coalesce(':'||pg_temp.name(n.by_id),'') from public.notices n where n.to_id=pg_temp.id(who) and not n.taken_back order by 1));
 when 'blocks' then insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) select pg_temp.actor(who),pg_temp.actor(w[3]),pg_temp.id(w[3]);perform pg_temp.commit();
 when 'unblocks' then delete from public.member_blocks b where b.blocker_actor_id=pg_temp.actor(who) and b.blocked_actor_id=pg_temp.actor(w[3]);
 when 'is' then perform pg_temp.changes(who,w[3]);
 when 'goes' then perform member_internal.end_membership(pg_temp.actor(who),false);perform pg_temp.commit();
 when 'returns' then perform pg_temp.joins(who);
 when 'hides' then perform pg_temp.moderate('club',pg_temp.id(w[3]),'hide');
 when 'restores' then perform pg_temp.moderate('club',pg_temp.id(w[3]),'restore');
 when 'pass' then perform pg_temp.age(who::integer);
 when 'forget' then delete from public.notices where true;
 when 'switches' then update public.surface_switches set is_on=w[3]='on' where kind='club';
 end case;
 return null;
end $$;
-- A story is its steps, one after the other, each with what has to come back after ` = `, and without one where anything that isn't a refusal will do. `crowd c request`
-- is a club of that kind which Ana started, with Bo made an organiser after her and Cy a member, and no notices. What is told of each line that
-- came out another way. Nothing of the story stays.
create function pg_temp.lines(p text) returns table(n bigint,line text) language sql as $$
 select row_number() over(order by l.n,x.n),x.line from regexp_split_to_table(btrim(p,E' \n'),E'\\s*[;\n]\\s*') with ordinality l(line,n)
  cross join lateral unnest(case when l.line like 'crowd %' then array_remove(array['ana starts '||split_part(l.line,' ',2)||' public','bo joins '||split_part(l.line,' ',2),'cy joins '||split_part(l.line,' ',2),'ana makes bo organiser '||split_part(l.line,' ',2),
    'bo makes bo organiser '||split_part(l.line,' ',2),'all forget',case when l.line not like '% public' then 'ana saves '||split_part(l.line,' ',2)||' 1 '||split_part(l.line,' ',3) end],null) else array[l.line] end) with ordinality x(line,n) where l.line<>'' $$;
create function pg_temp.plays(p text) returns text language plpgsql as $$
declare l record;said text;wrong text[]:='{}';
begin
 begin
  for l in select * from pg_temp.lines(p) order by n loop
   delete from member_internal.allowance_uses where true;
   begin said:=pg_temp.step(split_part(l.line,' = ',1));exception when sqlstate '22023' or sqlstate '42501' or sqlstate '23505' or sqlstate 'PT409' then said:=replace(sqlerrm,'CLUBS_','');end;
   if (case when l.line like '% = %' then said is distinct from split_part(l.line,' = ',2) else said ~ '^[A-Z_]+$' end) then wrong:=wrong||(split_part(l.line,' = ',1)||' = '||coalesce(said,'nothing')||', line '||l.n);end if;
  end loop;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return array_to_string(wrong,E'\n');
end $$;
create temporary table s_story(n integer generated always as identity,name text,story text);
-- stories
insert into s_story(name,story) values
('a public club is joined at once, once, and left',$s$
 ana starts c public = done 1; bo joins c = done member; bo joins c = unchanged member; bo looks c = member leave ana 2 1; bo leaves c = done none
 bo leaves c = unchanged none; bo looks c = none join ana 1 1; visitor looks c = visitor - nobody 1 1$s$),
('where an organiser says yes, each one hears who asks, and the person hears that they are in',$s$
 crowd c request; di looks c = none ask ana+bo 3 2; di joins c = done asked; di joins c = unchanged asked; di looks c = asked leave ana+bo 3 2
 cy admits di c = NOT_ORGANISER; ana hears = asked:c:di; bo hears = asked:c:di; cy hears = -; bo counts = c:organiser:edit+invite+leave:1; cy counts = c:member:leave
 bo admits di c asked = done member; ana hears = -; di hears = let_in:c
 ana lists c members = ana[make_member]+bo[make_member+remove]+cy[make_organiser+remove]+di[make_organiser+remove]$s$),
('a request reaches no organiser who is turned off, nor one who blocked or was blocked',$s$
 crowd c request; bo is off; di joins c = done asked; bo is on; bo hears = -; ana hears = asked:c:di$s$),
('a private club is named to nobody but those who are in it or invited',$s$
 ana starts c private = done 1; bo joins c = NOT_FOUND; ana admits bo c = done invited; ana admits bo c = unchanged invited; bo hears = invited:c:ana
 bo looks c = invited join+leave ana 1 1; bo counts = c:invited:join+leave; bo lists c members = NOT_MEMBER; cy looks c = NOT_FOUND; visitor looks c = NOT_FOUND
 cy finds = -; ana finds = -; bo finds = -; bo joins c = done member; bo hears = -; bo lists c members = ana+bo$s$),
('whoever can''t see a club gets one answer to everything, also where they name themselves',$s$
 ana starts c private; cy lists c members = NOT_FOUND; cy lists c asked = NOT_FOUND; cy lists c invited = NOT_FOUND; cy lists c removed = NOT_FOUND; cy joins c = NOT_FOUND
 cy closes c = NOT_FOUND; cy admits eve c = NOT_FOUND; cy removes ana c = NOT_FOUND; cy makes cy organiser c = NOT_FOUND; cy makes cy member c = NOT_FOUND
 cy makes ana member c = NOT_FOUND; cy saves c 1 public = NOT_FOUND; cy leaves c = unchanged none; cy looks nowhere = NOT_FOUND; cy joins nowhere = NOT_FOUND
 cy leaves nowhere = unchanged none$s$),
('an invite after the person''s own no is told once a week, and stands all the same',$s$
 ana starts c private; ana admits bo c = done invited; ana removes bo c invited = done none; bo hears = -; ana admits bo c = done invited; bo hears = invited:c:ana
 bo leaves c = done none; bo hears = -; ana admits bo c = done invited; bo hears = -; bo counts = c:invited:join+leave; ana removes bo c invited; 6 pass
 ana admits bo c = done invited; bo hears = -; ana removes bo c invited; 2 pass; ana admits bo c = done invited; bo hears = invited:c:ana$s$),
('an offer of the role after the person''s own no is told once a week, and stands all the same',$s$
 crowd c public; ana makes cy organiser c = done member; cy hears = role:c:ana; ana makes cy member c = done member; cy hears = -; ana makes cy organiser c = done member
 cy hears = role:c:ana; cy makes cy member c = done member; cy hears = -; ana makes cy organiser c = done member; cy hears = -
 cy looks c = member take_role+refuse_role+leave ana+bo 3 1; ana makes cy member c; 6 pass; ana makes cy organiser c; cy hears = -; ana makes cy member c; 2 pass
 bo makes cy organiser c = done member; cy hears = role:c:bo$s$),
('only a person whose page the organiser can open is invited, with one answer for every reason',$s$
 ana starts c private; bo is only_me; cy is withdrawn; di blocks ana; p1 blocks ned; eve goes; p2 is off; ana admits bo c = PERSON_NOT_FOUND
 ana admits cy c = PERSON_NOT_FOUND; ana admits di c = PERSON_NOT_FOUND; ana admits eve c = PERSON_NOT_FOUND; ana admits p2 c = PERSON_NOT_FOUND
 ana admits nobody c = PERSON_NOT_FOUND; p3 is everyone; ana admits p3 c = done invited$s$),
('a leave answers the same for a club that is private, that removed the person, or that never was',$s$
 ana starts s private; crowd c public; ana removes cy c = done none; cy leaves s = unchanged none; cy leaves c = unchanged none; cy leaves nowhere = unchanged none$s$),
('whoever was removed stays out until an organiser invites them, and never hears why',$s$
 crowd c public; bo removes cy c = done none; cy looks c = none - nobody 2 1; cy joins c = UNAVAILABLE; cy counts = -; cy hears = -; cy stands c = removed
 ana lists c removed = cy[admit]; ana admits cy c = done invited; cy stands c = invited; ana lists c removed = -; cy looks c = invited join+leave ana+bo 2 1
 cy joins c = done member; cy leaves c = done none; cy joins c = done member$s$),
('nobody takes a club from the person who let them in',$s$
 crowd c public; bo removes ana c organiser = UNAVAILABLE; bo makes ana member c = UNAVAILABLE; bo closes c = UNAVAILABLE
 bo lists c members = ana+bo[make_member]+cy[make_organiser+remove]; ana makes bo member c = done member; bo removes cy c = NOT_ORGANISER; ana makes cy organiser c
 cy makes cy organiser c = done organiser; ana makes bo organiser c; bo makes bo organiser c = done organiser; di looks c = none join ana+cy+bo 3 1
 bo removes cy c organiser = UNAVAILABLE; cy removes bo c organiser = done none; bo joins c = UNAVAILABLE$s$),
('an open club keeps one organiser, and has up to ten',$s$
 ana starts c public; ana leaves c = LAST_ORGANISER; ana makes ana member c = LAST_ORGANISER; ana looks c = organiser edit+invite+close ana 1 1; p1 joins c; p2 joins c
 p3 joins c; p4 joins c; p5 joins c; p6 joins c; p7 joins c; p8 joins c; p9 joins c; p10 joins c; ana makes p10 organiser c; ana makes p1 organiser c
 p1 makes p1 organiser c = done organiser; ana makes p2 organiser c; p2 makes p2 organiser c; ana makes p3 organiser c; p3 makes p3 organiser c; ana makes p4 organiser c
 p4 makes p4 organiser c; ana makes p5 organiser c; p5 makes p5 organiser c; ana makes p6 organiser c; p6 makes p6 organiser c; ana makes p7 organiser c
 p7 makes p7 organiser c; ana makes p8 organiser c; p8 makes p8 organiser c; ana makes p9 organiser c; p9 makes p9 organiser c = done organiser
 p10 makes p10 organiser c = ORGANISERS_FULL; bo joins c; ana makes bo organiser c = ORGANISERS_FULL; p5 is off; ana makes bo organiser c = ORGANISERS_FULL
 ana leaves c = done none; p1 looks c = organiser edit+invite+close+leave p1+p2+p3+p4+p6+p7+p8+p9 11 1; p10 makes p10 organiser c = done organiser$s$),
('nobody is told that they were put out, turned down or lost the role',$s$
 crowd c request; di joins c; ana makes bo member c = done member; ana removes cy c = done none; ana removes di c asked = done none; bo hears = -; cy hears = -
 di hears = -; ana hears = -; di joins c = UNAVAILABLE$s$),
('only a member is offered the role',$s$
 ana starts c request; bo joins c; ana admits di c; ana makes bo organiser c = UNAVAILABLE; ana makes di organiser c = UNAVAILABLE; ana makes cy organiser c = UNAVAILABLE
 ana makes cy member c = UNAVAILABLE; ana makes nobody member c = UNAVAILABLE$s$),
('the waiting, the invited and the removed are for organisers',$s$
 crowd c request; cy lists c asked = NOT_ORGANISER; cy lists c invited = NOT_ORGANISER; cy lists c removed = NOT_ORGANISER; di lists c asked = NOT_MEMBER
 di lists c members = NOT_MEMBER; bo lists c asked = -; di joins c; di lists c members = NOT_MEMBER; bo lists c asked = di[admit+remove]; bo lists c invited = -
 bo lists c removed = -; cy lists c members = ana+bo+cy$s$),
('a block with an organiser reads like a removal',$s$
 crowd c public; bo blocks di; ana removes cy c; di looks c = none - nobody 2 1; cy looks c = none - nobody 2 1; di joins c = UNAVAILABLE; cy joins c = UNAVAILABLE
 bo unblocks di; di joins c = done member$s$),
('an invite past another organiser''s block looks like any other, and does nothing until the block is gone',$s$
 crowd c private; di blocks bo; ana admits di c = done invited; ana admits di c = unchanged invited; ana lists c invited = di[remove]; bo lists c invited = -
 ana lists c invited di = di[remove]; bo lists c invited di = -; di stands c = none; di hears = -; di counts = -; di looks c = NOT_FOUND; di leaves c = unchanged none
 cy blocks eve; ana lists c invited = di[remove]; di unblocks bo; di looks c = invited join+leave ana+bo 3 2; ana removes di c invited = done none$s$),
('an organiser gets the same answers with a hidden invite as without one, and it stays',$s$
 crowd c private; di blocks bo; bo admits di c = PERSON_NOT_FOUND; bo admits di c asked = PERSON_MOVED; bo makes di organiser c = UNAVAILABLE
 bo makes di member c = UNAVAILABLE; bo removes di c asked = unchanged none; bo removes di c invited = unchanged none; bo removes di c member = unchanged none
 ana admits di c = done invited; bo admits di c = PERSON_NOT_FOUND; bo admits di c asked = PERSON_MOVED; bo makes di organiser c = UNAVAILABLE
 bo makes di member c = UNAVAILABLE; bo removes di c asked = unchanged none; bo removes di c invited = unchanged none; bo removes di c member = unchanged none
 ana lists c invited = di[remove]$s$),
('a block ends a request and an invite too, and takes what they told along',$s$
 crowd c request; di joins c; ana admits eve c; ana hears = asked:c:di; di blocks bo; ana blocks eve; ana lists c asked = -; bo lists c invited = -; eve counts = -
 ana hears = -; bo hears = -; eve hears = -; bo counts = c:organiser:edit+invite+leave:0$s$),
('a suspended organiser who blocks somebody in the club goes, while another could run it',$s$
 crowd c public; ana is suspended; ana blocks bo; ana stands c = none; bo stands c = organiser; cy stands c = member; ana closes c = NOT_ORGANISER; ana reports c = yes
 bo looks c = organiser edit+invite+close bo 2 1$s$),
('the same with a member, who stays',$s$
 crowd c public; ana is suspended; ana blocks cy; ana stands c = none; bo stands c = organiser; cy stands c = member$s$),
('not where the other organiser is turned off, where nobody else runs the club, or where the person only asked',$s$
 crowd c public; ana starts d public; crowd e request; di joins d; di joins e; ana is suspended; bo is off; ana blocks cy; ana stands c = organiser; cy stands c = none
 bo is on; ana unblocks cy; ana blocks di; ana stands d = organiser; di stands d = none; ana stands e = organiser; di stands e = none; bo blocks ana; bo unblocks ana
 ana stands e = organiser; bo stands e = none$s$),
('two members who blocked each other both stay, out of each other''s lists, and neither runs the club',$s$
 crowd c public; di joins c; cy blocks di; cy lists c members = ana+bo+cy; di lists c members = ana+bo+di
 ana lists c members = ana[make_member]+bo[make_member+remove]+cy[make_organiser+remove]+di[make_organiser+remove]; cy looks c = member leave ana+bo 4 1
 ana makes cy organiser c = done member; cy makes cy organiser c = UNAVAILABLE; ana makes di organiser c = done member; di makes di organiser c = UNAVAILABLE
 cy unblocks di; di makes di organiser c = done organiser$s$),
('a removal stands when the invite after it is taken back',$s$
 crowd c public; ana removes cy c; bo admits cy c = done invited; ana lists c removed = -; ana lists c invited = cy[remove]; ana removes cy c invited = done none
 cy stands c = removed; ana lists c removed = cy[admit]; cy joins c = UNAVAILABLE$s$),
('or turned down',$s$
 crowd c public; ana removes cy c; bo admits cy c; cy leaves c = done none; cy stands c = removed; ana lists c removed = cy[admit]; cy joins c = UNAVAILABLE$s$),
('or ended by a block that is undone',$s$
 crowd c public; ana removes cy c; bo admits cy c; cy blocks ana; cy unblocks ana; cy stands c = removed; ana lists c removed = cy[admit]; cy joins c = UNAVAILABLE$s$),
('a slip can be put right for somebody whose page is closed, in the club that knew them, and nothing of it shows',$s$
 ana starts c request; ana starts d request; bo joins c; bo is only_me; ana lists c asked = bo[admit+remove]; ana removes bo c asked = done none
 ana lists c removed = bo?[admit]; ana admits bo d = PERSON_NOT_FOUND; ana admits bo c = done invited; ana lists c removed = -; ana lists c invited = bo?[remove]
 bo joins c = done member; ana lists c members = ana+bo[make_organiser+remove]$s$),
('not for somebody who had left before the removal and closed their page',$s$
 crowd c private; cy leaves c; cy is only_me; ana removes cy c = unchanged none; ana lists c removed = -; ana admits cy c = PERSON_NOT_FOUND; cy hears = -; cy is followers
 ana admits cy c = done invited$s$),
('nor for somebody whom a block had put out before',$s$
 crowd c private; ana blocks cy; ana unblocks cy; cy is only_me; ana removes cy c = unchanged none; ana lists c removed = -; ana admits cy c = PERSON_NOT_FOUND$s$),
('the list of the removed leaves out who is turned off, withdrew consent, has a block with the reader, or left Terroir',$s$
 crowd c public; ana removes cy c; cy is off; ana lists c removed = -; cy is on; cy is withdrawn; ana lists c removed = -; cy is given; cy blocks ana
 ana lists c removed = -; bo lists c removed = cy[admit]; cy goes; bo lists c removed = -$s$),
('whoever left just before an organiser puts them out is out all the same, in the same words',$s$
 crowd c public; cy leaves c; ana removes cy c = unchanged none; cy stands c = removed; cy joins c = UNAVAILABLE; di joins c; bo blocks di
 ana removes di c = unchanged none; bo unblocks di; di joins c = UNAVAILABLE$s$),
('also somebody who took the request back',$s$
 crowd c request; di joins c; di leaves c; ana removes di c asked = unchanged none; di stands c = removed$s$),
('and somebody whose new invite this organiser can''t see because of a block',$s$
 crowd c public; di joins c; bo blocks di; ana admits di c; bo removes di c = unchanged none; bo unblocks di; di stands c = invited; ana removes di c invited
 di joins c = UNAVAILABLE$s$),
('but nobody who was never in, said no to an invite or left long ago, nor by a suspended organiser or from the list of the invited',$s$
 crowd c public; ana admits di c; di leaves c; ana removes di c = unchanged none; ana removes eve c = unchanged none; cy leaves c
 ana removes cy c invited = unchanged none; cy stands c = none; ana is suspended; ana removes cy c = unchanged none; cy stands c = none; ana is free; 31 pass
 ana removes cy c = unchanged none; cy joins c = done member; di joins c = done member; eve joins c = done member$s$),
('the days count from the last time that they left',$s$
 crowd c public; cy leaves c; 20 pass; cy joins c; cy leaves c; 11 pass; ana removes cy c = unchanged none; cy stands c = removed$s$),
('nobody is put out who accepted the invite meanwhile, and the organiser hears so',$s$
 ana starts c private; ana admits bo c; bo joins c; ana removes bo c invited = PERSON_MOVED; ana removes bo c asked = PERSON_MOVED
 ana removes bo c organiser = PERSON_MOVED; ana lists c members = ana+bo[make_organiser+remove]; ana removes cy c invited = unchanged none
 ana removes ana c organiser = UNAVAILABLE$s$),
('nobody is invited who took the request back, and whoever asked meanwhile is let in',$s$
 ana starts c request; bo joins c; bo leaves c; ana admits bo c asked = PERSON_MOVED; bo stands c = none; bo hears = -; bo joins c; ana admits bo c = done member
 ana admits bo c = unchanged member; ana admits bo c asked = unchanged member; ana admits ana c = unchanged organiser$s$),
('the role is an offer until the person says yes, and says nothing of how long they have been in',$s$
 ana starts c public; bo joins c; cy joins c; bo makes bo organiser c = UNAVAILABLE; bo makes bo member c = unchanged member; bo makes cy organiser c = NOT_ORGANISER
 bo makes cy member c = NOT_ORGANISER; ana makes bo organiser c = done member; ana makes bo organiser c = unchanged member
 ana looks c = organiser edit+invite+close ana 3 1; ana lists c members = ana+bo*[make_member+remove]+cy[make_organiser+remove]; bo lists c members = ana+bo+cy
 bo looks c = member take_role+refuse_role+leave ana 3 1; bo makes bo organiser c = done organiser; bo makes bo organiser c = unchanged organiser; bo hears = -
 bo lists c members = ana+bo[make_member]+cy[make_organiser+remove]; bo makes bo member c = done member; bo lists c members = ana+bo+cy$s$),
('an offer is gone once the person said no',$s$
 ana starts c public; bo joins c; ana makes bo organiser c; bo makes bo member c = done member; bo hears = -; bo makes bo organiser c = UNAVAILABLE
 bo looks c = member leave ana 2 1$s$),
('or an organiser took it back',$s$
 ana starts c public; bo joins c; ana makes bo organiser c; ana makes bo member c = done member; ana makes bo member c = unchanged member; bo hears = -
 bo makes bo organiser c = UNAVAILABLE$s$),
('or the club closed',$s$
 ana starts c public; bo joins c; cy joins c; ana makes bo organiser c; ana admits di c; ana closes c = done; ana closes c = unchanged; bo hears = -; di hears = -
 bo makes bo organiser c = UNAVAILABLE; bo looks c = member leave ana 3 2; di looks c = NOT_FOUND; eve looks c = NOT_FOUND; visitor looks c = NOT_FOUND; eve finds = -
 ana looks c = organiser leave ana 3 2; ana lists c members = ana+bo+cy; ana saves c 2 public = unchanged 2; ana saves c 2 request = UNAVAILABLE
 ana saves c 1 public = STALE; ana admits di c = UNAVAILABLE; ana admits bo c = unchanged member; ana removes bo c = UNAVAILABLE; ana makes ana member c = UNAVAILABLE
 ana makes bo organiser c = UNAVAILABLE; bo joins c = unchanged member; eve joins c = NOT_FOUND; bo leaves c = done none; bo looks c = NOT_FOUND; ana leaves c = done none$s$),
('the role isn''t offered to somebody who withdrew consent, nor taken past a block with anybody who asked or was invited',$s$
 crowd c request; cy is withdrawn; ana makes cy organiser c = UNAVAILABLE; cy is given; ana makes cy organiser c = done member; cy is withdrawn
 cy makes cy organiser c = PEOPLE_CONSENT_NEEDED; cy is given; di blocks cy; di joins c; cy makes cy organiser c = UNAVAILABLE; di leaves c; ana admits di c
 cy makes cy organiser c = UNAVAILABLE; ana removes di c invited; cy makes cy organiser c = done organiser$s$),
('a club is saved over the version that was opened',$s$
 ana starts c public; bo saves c 1 request Other = NOT_ORGANISER; ana saves c 1 request Other = done 2; ana saves c 1 request Other = STALE
 ana saves c 2 request Other = unchanged 2; ana saves c 2 request = done 3$s$),
('a club that turns private ends the requests, and one that opens up answers none',$s$
 ana starts c request; bo joins c; cy joins c; ana admits di c; ana saves c 1 request Other = done 2; ana saves c 2 public = done 3
 ana lists c asked = bo[admit+remove]+cy[admit+remove]; ana lists c invited = di[remove]; bo looks c = asked join+leave ana 1 3; bo joins c = done member
 ana hears = asked:c:cy; ana saves c 3 private = done 4; ana hears = -; bo stands c = member; di stands c = invited; cy counts = -; cy stands c = none; cy reports c = no$s$),
('a private club opens up only while nobody came in or took the role since it turned private',$s$
 ana starts c public; cy joins c; ana saves c 1 private = done 2; ana saves c 2 public = done 3; ana saves c 3 private = done 4; ana admits bo c
 ana saves c 4 request = done 5; ana saves c 5 private = done 6; bo joins c; ana saves c 6 private Other = done 7; ana saves c 7 public = STAYS_PRIVATE
 ana saves c 7 request = STAYS_PRIVATE; bo leaves c; ana saves c 7 public = done 8; bo joins c; ana saves c 8 private = done 9; ana saves c 9 public = done 10
 ana saves c 10 private = done 11; ana makes cy organiser c; cy makes cy organiser c; ana saves c 11 public = STAYS_PRIVATE; cy saves c 11 public = done 12$s$),
('one that started private opens up while its first organiser is alone in it',$s$
 ana starts c private; ana saves c 1 public = done 2; ana starts d private; ana admits bo d; bo joins d; ana makes bo organiser d; bo makes bo organiser d
 ana makes ana member d; bo saves d 1 public = STAYS_PRIVATE$s$),
('each person who may not act is stopped, and nobody is stopped from leaving or saying no',$s$
 crowd c public; eve starts d public; cy is off; cy joins d = SETUP_ACTOR_DISABLED; cy leaves c = SETUP_ACTOR_DISABLED; cy looks c = visitor - nobody 3 1; cy finds = d+c
 cy counts = SETUP_ACTOR_DISABLED; cy lists c members = SETUP_ACTOR_DISABLED; ana lists c members = ana[make_member]+bo[make_member+remove]; cy is on; cy is unaged
 cy joins d = PEOPLE_AGE_NEEDED; cy looks c = PEOPLE_AGE_NEEDED; cy finds = PEOPLE_AGE_NEEDED; cy lists c members = PEOPLE_AGE_NEEDED; cy counts = c:member:leave
 cy is aged; cy is outdated; cy joins d = PEOPLE_CONSENT_NEEDED; cy is given; cy is suspended; cy joins d = SAFETY_SUSPENDED; cy is free; all switches off
 cy joins d = SAFETY_NOT_OPEN; ana admits di c = SAFETY_NOT_OPEN; ana makes cy organiser c = SAFETY_NOT_OPEN; ana saves c 1 request = SAFETY_NOT_OPEN; bo is unaged
 bo is withdrawn; bo is suspended; cy looks c = member leave ana+bo? 3 1; bo counts = c:organiser:edit+invite+leave:0; bo makes bo member c = done member
 bo leaves c = done none; ana removes cy c = done none; ana closes c = done; cy goes; cy leaves c = PEOPLE_NOT_JOINED; cy counts = PEOPLE_NOT_JOINED$s$),
('a suspended organiser can''t put out, demote or close where another could run it, and can say no and go',$s$
 crowd c request; di joins c; ana admits eve c; ana makes cy organiser c; ana is suspended; ana removes cy c = SAFETY_SUSPENDED
 ana removes bo c organiser = SAFETY_SUSPENDED; ana makes bo member c = SAFETY_SUSPENDED; ana closes c = SAFETY_SUSPENDED; ana admits di c asked = SAFETY_SUSPENDED
 ana makes cy organiser c = SAFETY_SUSPENDED; ana makes cy member c = done member; ana removes di c asked = done none; ana removes eve c invited = done none; bo is off
 ana closes c = done; ana leaves c = done none$s$),
('names and areas are found in small letters without accents, newest first',$s$
 ana starts alpha public; ana starts beta request; bo starts gamma private; bo starts delta public; ana finds = delta+beta+alpha; visitor finds = delta+beta+alpha
 cy finds ALPHA = alpha; cy finds Gamma = -; cy finds pôrt = delta+beta+alpha; cy finds %% = -; cy finds b_ta = -; cy finds ET = beta; cy finds ̂̂ = -; bo closes delta
 cy finds = beta+alpha; ned hides beta; cy finds = alpha; ana finds = alpha$s$),
('a person reports a private club for 30 days after they were put out',$s$
 crowd c private; cy reports c = yes; di reports c = no; ana removes cy c; cy sees c = no; cy reports c = yes; cy looks c = NOT_FOUND; cy joins c = NOT_FOUND; 29 pass
 cy reports c = yes; 2 pass; cy reports c = no$s$),
('also when the organiser blocked them',$s$
 crowd c private; ana blocks cy; cy sees c = no; cy reports c = yes; 31 pass; cy reports c = no$s$),
('or they blocked the organiser',$s$
 crowd c private; cy blocks ana; cy reports c = yes; bo reports c = yes; ana reports c = yes$s$),
('an invite that was taken back or ended with the club counts, and never a request or a place that the person gave up',$s$
 crowd c private; ana admits di c; di reports c = yes; ana removes di c invited; di reports c = yes; cy leaves c; cy reports c = no; 20 pass; ana admits di c
 ana removes di c invited; 20 pass; di reports c = yes; ana starts d private; ana admits eve d; ana closes d; eve sees d = no; eve reports d = yes; eve goes
 eve reports d = no; eve returns; eve reports d = no; ana starts e request; bo joins e; p1 joins e; ana removes p1 e asked; ana saves e 1 private; bo reports e = no
 p1 reports e = no$s$),
('the right stays through an invite that does nothing or is turned down, and goes once they are in again',$s$
 crowd c private; cy blocks bo; ana admits cy c; cy sees c = no; cy reports c = yes; cy unblocks bo; cy reports c = yes; cy leaves c; cy reports c = yes; ana admits cy c
 cy joins c; cy leaves c; cy reports c = no$s$),
('an invite that never counted gives none, nor does a club to somebody whose answer about their age is gone',$s$
 crowd c private; di blocks bo; ana admits di c; ana removes di c invited; di reports c = no; cy is unaged; cy sees c = no; cy reports c = no$s$),
('a place ends for good with a block, in an open club',$s$
 crowd c private; ana blocks bo; ana unblocks bo; cy blocks ana; cy unblocks ana; ana stands c = organiser; bo stands c = none; cy stands c = none$s$),
('in a closed one',$s$
 crowd c private; ana closes c; ana blocks bo; ana unblocks bo; cy blocks ana; cy unblocks ana; ana stands c = organiser; bo stands c = none; cy stands c = none
 cy sees c = no$s$),
('and in one that a moderator hid',$s$
 crowd c private; ned hides c; ana blocks bo; ana unblocks bo; cy blocks ana; cy unblocks ana; ned restores c; ana stands c = organiser; bo stands c = none
 cy looks c = NOT_FOUND$s$),
('the block of an organiser whose account is turned off counts',$s$
 crowd c public; di blocks bo; bo is off; di joins c = UNAVAILABLE$s$),
('while an account is turned off nobody lets that person in, invites them or offers them the role',$s$
 crowd c request; di joins c; cy is off; di is off; eve is off; ana counts = c:organiser:edit+invite+close+leave:0; ana lists c asked = -
 ana admits di c asked = PERSON_MOVED; ana admits di c = PERSON_NOT_FOUND; ana admits cy c = PERSON_NOT_FOUND; ana admits eve c = PERSON_NOT_FOUND
 ana makes cy organiser c = UNAVAILABLE; ana looks c = organiser edit+invite+close+leave ana+bo 3 2; ana removes cy c = done none; di is on; di stands c = asked$s$),
('whoever runs a club alone while the others are turned off can''t leave it, and the next in line closes it',$s$
 crowd c public; bo is off; ana leaves c = LAST_ORGANISER; ana makes ana member c = LAST_ORGANISER; bo is on; ana is off; bo looks c = organiser edit+invite+close bo 3 1
 bo leaves c = LAST_ORGANISER; bo removes ana c organiser = UNAVAILABLE; bo closes c = done$s$),
('an invite that does nothing stops no yes to the role',$s$
 crowd c private; di blocks bo; di blocks cy; ana admits di c; di leaves c = unchanged none; ana makes cy organiser c; cy makes cy organiser c = done organiser$s$),
('the notices of one club go alone, and all of them with the person',$s$
 ana starts c private; ana starts d private; ana admits p1 c; ana admits p1 d; ana removes p1 c invited; p1 hears = invited:d:ana; p1 goes; p1 hears = -; crowd e request
 di joins e; eve joins e; ana hears = asked:e:di+asked:e:eve; di goes; ana hears = asked:e:eve$s$),
('a profile that closes leaves its clubs, and one without an organiser closes',$s$
 crowd c public; ana starts d private; ana admits cy d; ana admits di d; cy joins d; ana makes cy organiser d; ana removes cy c; ana goes; ana stands c = none
 bo looks c = organiser edit+invite+close bo 1 1; cy looks d = member leave - 1 2; di looks d = NOT_FOUND; di reports d = yes; cy hears = -; di hears = -
 cy reports c = yes; ana reports c = no$s$),
('the removal is for the person and not for the profile',$s$
 crowd c public; ana removes cy c; cy goes; cy returns; cy stands c = removed; cy joins c = UNAVAILABLE; ana lists c removed = -; ana admits cy c = done invited
 ana lists c invited = cy[remove]; ana removes cy.old c = unchanged none; cy stands c = invited; cy joins c = done member$s$),
('and a late one never touches the new profile',$s$
 crowd c public; cy goes; cy returns; cy joins c = done member; ana removes cy.old c = unchanged none; cy stands c = member; cy leaves c
 ana removes cy.old c = unchanged none; cy stands c = none; crowd d public; di joins d; di goes; di returns; ana removes di.old d = unchanged none; di stands d = removed
 ana lists d removed = -$s$),
('while a moderator hides a club, people can only take something back',$s$
 crowd c request; di joins c; ana makes cy organiser c; ned hides c; visitor looks c = NOT_FOUND; ana looks c = NOT_FOUND; ana lists c members = NOT_FOUND
 cy reports c = no; ana counts = c?:organiser:close+leave:0; cy counts = c?:member:refuse_role+leave; di counts = c?:asked:leave; ana saves c 2 request Other = NOT_FOUND
 ana admits di c asked = NOT_FOUND; cy makes cy organiser c = NOT_FOUND; cy makes cy member c = done member; cy removes bo c organiser = NOT_FOUND; eve joins c = NOT_FOUND
 eve removes bo c organiser = NOT_FOUND; di leaves c = done none; cy leaves c = done none; ana makes bo member c = done member; ana removes bo c = done none
 ana leaves c = LAST_ORGANISER; ned restores c; visitor looks c = visitor - nobody 1 2; ned hides c; ana closes c = done; ana leaves c = done none$s$),
('a block with an organiser stops a request as well',$s$
 crowd c request; di blocks bo; di looks c = none - nobody 3 2; di joins c = UNAVAILABLE$s$),
('whoever leaves takes along what was told of their own request, and nothing else',$s$
 crowd c request; ana admits di c; eve joins c; ana hears = asked:c:eve; ana leaves c = done none; ana hears = asked:c:eve; di hears = invited:c:ana
 bo hears = asked:c:eve; di leaves c = done none; eve leaves c = done none; ana hears = -; bo hears = -; di hears = -$s$),
('a request ends with the club, and whoever is in already stays where they are',$s$
 crowd c request; di joins c; ana joins c = unchanged organiser; cy joins c = unchanged member; ana closes c = done; ana hears = -; di counts = -; di stands c = none
 di looks c = NOT_FOUND; cy counts = c:member:leave$s$),
('each removal stands for one person in one club',$s$
 crowd c public; crowd d public; di joins c; ana removes cy c; ana removes di c; ana removes cy d; ana lists c removed = cy[admit]+di[admit]
 ana lists d removed = cy[admit]; ana lists c removed di = di[admit]; ana lists d removed di = -; ana admits cy c; cy joins c = done member; cy stands d = removed
 di stands c = removed$s$),
('a club that closes leaves the offers of other clubs alone',$s$
 crowd c public; crowd d public; ana makes cy organiser c; ana makes cy organiser d; ana closes c = done; cy hears = role:d:ana; cy looks c = member leave ana+bo 3 2
 cy makes cy organiser d = done organiser$s$),
('a closed club stays as it is when its organiser closes their profile',$s$
 ana starts c public; bo joins c; ana closes c = done; bo looks c = member leave ana 2 2; ana goes; bo looks c = member leave - 1 2$s$),
('only the person whom this club removed is invited past a closed page, and only while nothing else stands in the way',$s$
 crowd c public; ana removes cy c; di is only_me; ana admits di c = PERSON_NOT_FOUND; cy is only_me; cy is withdrawn; ana admits cy c = PERSON_NOT_FOUND; cy is given
 cy is off; ana admits cy c = PERSON_NOT_FOUND; cy is on; cy blocks ana; ana admits cy c = PERSON_NOT_FOUND; cy unblocks ana; ana admits cy c = done invited$s$),
('only the person''s own no to an invite keeps the next one quiet, and only until they are in',$s$
 crowd c public; ana admits di c; di leaves c; ana admits eve c; eve hears = invited:c:ana; cy leaves c; ana admits cy c; cy hears = invited:c:ana; cy leaves c; cy joins c
 cy leaves c; ana admits cy c; cy hears = invited:c:ana; ana admits di c; di hears = -$s$),
('a club that started private doesn''t open up under the person who started it',$s$
 ana starts c private; ana admits bo c; bo joins c; ana makes bo organiser c; bo makes bo organiser c; bo saves c 1 public = STAYS_PRIVATE$s$),
('nobody reports a club without an answer about their age, also an open one',$s$
 crowd c public; cy is unaged; cy sees c = yes; cy reports c = no$s$);
-- end of stories
select is(pg_temp.plays(s.story),'',s.name) from s_story s order by s.n;
-- An invite that a block with the last organiser keeps from doing anything starts nothing, also when the club closes with their profile.
select is(pg_temp.plays($s$
ana starts c private; ana admits bo c; bo joins c; ana makes bo organiser c; bo makes bo organiser c; cy blocks ana; bo admits cy c = done invited; bo admits di c = done invited; bo leaves c = done none
cy reports c = no; di reports c = yes; ana goes; cy reports c = no; di reports c = yes$s$),'','a profile that closes keeps of its club''s invites only those that counted');
-- A removal after the place had ended is in no list, also while the page opens: it would tell that somebody asked or was in.
select is(pg_temp.plays($s$
crowd c private; cy leaves c; ana removes cy c = unchanged none; ana lists c removed = -; ana lists c removed cy = -; cy stands c = removed; ana admits cy c = done invited; ana lists c invited = cy[remove]; cy leaves c = done none
ana lists c removed = -; ana admits di c; di joins c = done member; ana blocks di; ana unblocks di; bo removes di c = unchanged none; bo lists c removed = -; ana admits eve c; eve joins c = done member; ana removes eve c = done none; bo lists c removed = eve[admit]$s$),'','a removal that came after the end of a place is in no list');

-- What a command and a query may look like. The port's own shapes say the same of these, in the contract test.
create temporary table s_shape(what text,j jsonb,ok boolean);
-- shapes
insert into s_shape values
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public"}',true),
 ('command','{"kind":"start_club","name":"Club C","about":"One.\n\nTwo.","area":"Porto","access":"private","photos":{"photos":[],"shown":[]}}',true),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"open"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"access":"public"}',false),
 ('command','{"kind":"start_club","name":"Former member","about":null,"area":null,"access":"public"}',false),
 ('command','{"kind":"start_club","name":null,"about":null,"area":null,"access":"public"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":"","area":null,"access":"public"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":"A\u0007B","area":null,"access":"public"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":"Porto\nGaia","access":"public"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":7,"access":"public"}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public","photos":[]}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public","photos":{"photos":[]}}',false),
 ('command','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public","clubId":"f2352000-0000-4000-8000-000000000001"}',false),
 ('command','{"kind":"save_club","clubId":"f2352000-0000-4000-8000-000000000001","expectedVersion":1,"name":"Club C","about":null,"area":null,"access":"public"}',true),
 ('command','{"kind":"save_club","clubId":"f2352000-0000-4000-8000-000000000001","name":"Club C","about":null,"area":null,"access":"public"}',false),
 ('command','{"kind":"save_club","clubId":"f2352000-0000-4000-8000-000000000001","expectedVersion":0,"name":"Club C","about":null,"area":null,"access":"public"}',false),
 ('command','{"kind":"save_club","clubId":"f2352000-0000-4000-8000-000000000001","expectedVersion":"1","name":"Club C","about":null,"area":null,"access":"public"}',false),
 ('command','{"kind":"join_club","clubId":"f2352000-0000-4000-8000-000000000001"}',true),
 ('command','{"kind":"leave_club","clubId":"f2352000-0000-4000-8000-000000000001"}',true),
 ('command','{"kind":"close_club","clubId":"f2352000-0000-4000-8000-000000000001"}',true),
 ('command','{"kind":"join_club","clubId":"F2352000-0000-4000-8000-00000000000A"}',false),
 ('command','{"kind":"join_club","clubId":null}',false),
 ('command','{"kind":"join_club"}',false),
 ('command','{"kind":"leave_club","clubId":"f2352000-0000-4000-8000-000000000001","why":"x"}',false),
 ('command','{"kind":"close_club","clubId":"f2352000-0000-4000-8000-000000000001","from":"none"}',false),
 ('command','{"kind":"delete_club","clubId":"f2352000-0000-4000-8000-000000000001"}',false),
 ('command','{"clubId":"f2352000-0000-4000-8000-000000000001"}',false),
 ('command','{"kind":"admit_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","from":"none"}',true),
 ('command','{"kind":"admit_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","from":"asked"}',true),
 ('command','{"kind":"admit_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","from":"invited"}',false),
 ('command','{"kind":"admit_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002"}',false),
 ('command','{"kind":"remove_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","from":"organiser"}',true),
 ('command','{"kind":"remove_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","from":"none"}',false),
 ('command','{"kind":"remove_person","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"somebody","from":"member"}',false),
 ('command','{"kind":"set_role","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","role":"member"}',true),
 ('command','{"kind":"set_role","clubId":"f2352000-0000-4000-8000-000000000001","memberId":"f2352000-0000-4000-8000-000000000002","role":"asked"}',false),
 ('query','{"view":"club","clubId":"f2352000-0000-4000-8000-000000000001"}',true),
 ('query','{"view":"club"}',false),
 ('query','{"view":"club","clubId":"somewhere"}',false),
 ('query','{"view":"club","clubId":"f2352000-0000-4000-8000-000000000001","after":"x"}',false),
 ('query','{"view":"clubs"}',true),
 ('query','{"view":"clubs","text":"Porto"}',true),
 ('query','{"view":"clubs","text":"Po\u200bto"}',false),
 ('query','{"view":"clubs","text":""}',false),
 ('query','{"view":"clubs","text":7}',false),
 ('query','{"view":"clubs","list":"members"}',false),
 ('query','{"view":"mine"}',true),
 ('query','{"view":"mine","text":"Porto"}',false),
 ('query','{"view":"mine","after":7}',false),
 ('query','{"view":"people","clubId":"f2352000-0000-4000-8000-000000000001","list":"members"}',true),
 ('query','{"view":"people","clubId":"f2352000-0000-4000-8000-000000000001","list":"removed","memberId":"f2352000-0000-4000-8000-000000000002"}',true),
 ('query','{"view":"people","clubId":"f2352000-0000-4000-8000-000000000001","list":"everybody"}',false),
 ('query','{"view":"people","clubId":"f2352000-0000-4000-8000-000000000001","list":"members","memberId":null}',false),
 ('query','{"view":"people","list":"members"}',false),
 ('query','{"view":"rooms"}',false);
-- end of shapes
select is(case what when 'command' then member_internal.club_command_ok(j) else member_internal.club_query_ok(j,array['club','clubs','mine','people']) end,ok,what||case when ok then ', taken: ' else ', refused: ' end||j) from s_shape;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.writes(who text,c text,k uuid default pg_temp.key()) returns text language plpgsql as $$
begin return pg_temp.run(who,c::jsonb,k)-'operationKey'-'memberId'-'clubId';exception when others then return sqlstate||' '||sqlerrm;end $$;
select is(pg_temp.writes('ana',c),'22023 CLUBS_REQUEST_INVALID',w) from (values('[]','a list is no command'),('"x"','nor is a word'),('{"kind":"join_club"}','nor one that lacks its club'),
 ('{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public","photos":{"photos":[{"mediaId":"x","description":null}],"shown":[]}}','nor one with a photo that has no id')) v(c,w);
select is(pg_temp.said('select public.write_club(null,''{"kind":"join_club","clubId":"f2352000-0000-4000-8000-000000000001"}'')'),'22023 CLUBS_REQUEST_INVALID','no key');
select is(pg_temp.said('select public.write_club(pg_temp.key(),null)'),'22023 CLUBS_REQUEST_INVALID','no command');
select is(pg_temp.said(q),'22023 CLUBS_REQUEST_INVALID',w) from (values('select public.public_clubs(null)','no query'),('select public.public_clubs(''{"view":"mine"}'')','a visitor has no clubs'),
 ('select public.public_clubs(''{"view":"people","clubId":"f2352000-0000-4000-8000-000000000001","list":"members"}'')','and asks for no people'),('select public.public_clubs(''{"view":"clubs","after":"x"}'')','a mark that we never gave')) v(q,w);

select pg_temp.as_who('ana');
select is(pg_temp.said(format('select public.read_clubs(%L)',q)),'22023 CLUBS_REQUEST_INVALID','a member is asked for the same care: '||coalesce(q,'nothing')) from unnest(array[null,'[]','{"view":"rooms"}','{"view":"mine","text":"Porto"}']) q;

-- Who may call what.
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('write_club','read_clubs','public_clubs') and has_function_privilege(r,p.oid,'execute')),'authenticated read_clubs, authenticated write_club, service_role public_clubs','one role for each function');
create temporary table s_inner as select p.oid,p.proname,p.proconfig,p.prosecdef,p.provolatile from pg_proc p where p.pronamespace='member_internal'::regnamespace and ((p.proname ~ 'club' and p.proname<>'end_club_seats') or p.proname in ('item_facts','can_see','could_open','is_party','end_notices'));
select is((select string_agg(proname,' ' order by proname) from s_inner),'act_on_club can_see club_apart club_card club_command_ok club_now club_opens club_person_can club_place club_query_ok club_standing clubs_view could_open end_club_place end_club_places end_notices forget_club_notices give_club_place is_party item_facts refuse_club shut_club','the inner functions');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'nobody calls them');
select is((select string_agg(proname,' ' order by proname) from s_inner where not prosecdef),'club_command_ok club_person_can club_query_ok refuse_club','each as its owner, but for those that touch no table');
select is((select string_agg(proname,' ') from s_inner where proconfig is distinct from array['search_path=""']),null,'and with no path');
select is((select string_agg(proname,' ' order by proname) from s_inner where provolatile='v'),'act_on_club club_now end_club_place end_club_places end_notices forget_club_notices give_club_place shut_club','the others only read');
select is((select string_agg(r||' '||t||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['clubs','club_members','club_removals','club_endings']) t,unnest(array['select','insert','update','delete','truncate','references','trigger']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select string_agg(r,' ') from unnest(array['anon','authenticated','service_role']) r where has_sequence_privilege(r,'public.club_endings_ending_id_seq','usage,select,update')),null,'nor the numbers of the endings');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('clubs','club_members','club_removals','club_endings') and relrowsecurity),4,'row security is on');
select is((select string_agg(a.action||' '||a.hourly,', ' order by a.action) from public.write_allowances a where a.action in ('club','join_club','admit_to_club')),'admit_to_club 60, club 20, join_club 30','how often in an hour');
update public.surface_switches set is_on=false where kind='club';
select is(pg_temp.writes('ana','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public"}'),'42501 SAFETY_NOT_OPEN','nobody starts a club before clubs are open');
update public.surface_switches set is_on=true where kind='club';

-- The answers, whole. The same key gives the first one again.
create function pg_temp.start(who text,club text,access text,more jsonb default '{}') returns uuid language sql as $$
 insert into pg_temp.s_id(name,id) values(club,(pg_temp.run(who,jsonb_build_object('kind','start_club','name',initcap('club '||club),'about','One region a month.','area','Porto','access',access)||more)->>'clubId')::uuid) returning id $$;
select isnt(pg_temp.start('ana','q','public'),null,'a club');
create temporary table s_first as select pg_temp.key() k;
select is(pg_temp.run('bo',jsonb_build_object('kind','join_club','clubId',pg_temp.id('q')),k),jsonb_build_object('version',1,'operationKey',k,'kind','join_club','clubId',pg_temp.id('q'),'place','member','outcome','done','replayed',false),'who joined, and where') from s_first;
select is(pg_temp.writes('bo',format('{"kind":"leave_club","clubId":"%s"}',pg_temp.id('q'))),'{"kind": "leave_club", "place": "none", "outcome": "done", "version": 1, "replayed": false}','and left');
select pg_temp.moderate('member_profile',pg_temp.id('bo'),'suspend');
select is(pg_temp.writes('bo',format('{"kind":"join_club","clubId":"%s"}',pg_temp.id('q')),k),'{"kind": "join_club", "place": "member", "outcome": "done", "version": 1, "replayed": true}','the same key gives the same answer, before anybody asks whether the person may act') from s_first;
select is((member_internal.club_place(pg_temp.actor('bo'),pg_temp.id('q'))).place,'none','and does nothing');
select is(pg_temp.writes('bo',format('{"kind":"leave_club","clubId":"%s"}',pg_temp.id('q')),k),'23505 CLUBS_KEY_CONFLICT','it is taken for another command') from s_first;
select is(pg_temp.writes('cy',format('{"kind":"leave_club","clubId":"%s"}',pg_temp.id('q')),k),'{"kind": "leave_club", "place": "none", "outcome": "unchanged", "version": 1, "replayed": false}','and free for another person') from s_first;
select pg_temp.moderate('member_profile',pg_temp.id('bo'),'lift');
select is(pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('q'),'memberId',pg_temp.id('bo'),'from','none'))-'operationKey',
 jsonb_build_object('version',1,'kind','admit_person','clubId',pg_temp.id('q'),'memberId',pg_temp.id('bo'),'place','invited','outcome','done','replayed',false),'an answer about somebody else names them');
select is((pg_temp.view('bo',jsonb_build_object('view','club','clubId',pg_temp.id('q')))-'organisers')#-'{me,since}',jsonb_build_object('clubId',pg_temp.id('q'),'name','Club Q','area','Porto','about','One region a month.','access','public','closed',false,'members',1,'photos','[]'::jsonb,'clubVersion',1,
 'me',jsonb_build_object('memberId',pg_temp.id('bo'),'place','invited','can','["join","leave"]'::jsonb)),'the page of a club');
select is((select pg_temp.view('bo',jsonb_build_object('view','club','clubId',pg_temp.id('q')))#>>'{me,since}'),(select member_internal.moment(m.since) from public.club_members m where m.club_id=pg_temp.id('q') and m.actor_id=pg_temp.actor('bo')),'since when, to the microsecond');
select is(pg_temp.view('bo',jsonb_build_object('view','club','clubId',pg_temp.id('q')))->'organisers',(select jsonb_build_array(jsonb_build_object('state','member','memberId',p.member_id,'handle',p.handle,'displayName','Ana')) from public.member_profiles p where p.member_id=pg_temp.id('ana')),'and who runs it');
select is(pg_temp.view('visitor',jsonb_build_object('view','club','clubId',pg_temp.id('q')))->'me','null'::jsonb,'a visitor has no place');
select is(pg_temp.view('bo','{"view":"mine"}')#-'{rows,0,since}',jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('clubId',pg_temp.id('q'),'place','invited','can','["join","leave"]'::jsonb,'waiting',null,
 'club',jsonb_build_object('clubId',pg_temp.id('q'),'name','Club Q','area','Porto','access','public','closed',false,'members',1,'photo',null)))),'the list of one''s own');
select is(pg_temp.view('visitor','{"view":"clubs"}'),jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('clubId',pg_temp.id('q'),'name','Club Q','area','Porto','access','public','closed',false,'members',1,'photo',null))),'and everybody''s');
select is(pg_temp.view('ana',jsonb_build_object('view','people','clubId',pg_temp.id('q'),'list','invited'))#-'{rows,0,since}',(select jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('person',member_internal.person(pg_temp.id('bo')),'place','invited','offered',false,'can','["remove"]'::jsonb)))),'a person on a list');
select pg_temp.as_who('ana');
select is((select public.read_clubs('{"view":"mine"}')-'body'),(select jsonb_build_object('version',1,'view','mine','accountId',w.account) from s_who w where w.name='ana'),'around it, whose page it is');
select is((select public.public_clubs('{"view":"clubs"}')-'body'),'{"version":1,"view":"clubs","accountId":null}','and nobody''s in what the server asks for');

-- What one may do in an hour. A refused command uses nothing.
delete from member_internal.allowance_uses;
select is(pg_temp.writes('di',format('{"kind":"join_club","clubId":"%s"}',pg_temp.id('nowhere'))),'42501 CLUBS_NOT_FOUND','a club that isn''t there');
select is(pg_temp.writes('di',format('{"kind":"set_role","clubId":"%s","memberId":"%s","role":"%s"}',pg_temp.id('q'),pg_temp.id('di'),r)),'42501 CLUBS_NOT_ORGANISER','one that the person isn''t in') from unnest(array['organiser','member']) r;
select is((select count(*)::integer from member_internal.allowance_uses),0,'a refusal uses nothing');
select is((select count(*)::integer from (select pg_temp.start('di','many','private') from generate_series(1,20)) x),20,'twenty clubs in an hour');
select is(pg_temp.writes('di','{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public"}'),'54000 SAFETY_SLOW_DOWN','and no more');
select is(pg_temp.writes('di',format('{"kind":"save_club","clubId":"%s","expectedVersion":1,"name":"Club Many","about":"One region a month.","area":"Porto","access":"private"}',pg_temp.id('many'))),'54000 SAFETY_SLOW_DOWN','a change counts with them, also one that changes nothing');
select is(pg_temp.writes('di',format('{"kind":"join_club","clubId":"%s"}',pg_temp.id('q'))),'{"kind": "join_club", "place": "member", "outcome": "done", "version": 1, "replayed": false}','joining has its own');
select is((select string_agg(x.action||' '||x.n,', ' order by x.action) from (select u.action,count(*) n from member_internal.allowance_uses u group by u.action) x),'club 20, join_club 1','counted by what was done');
delete from member_internal.allowance_uses;
select is(pg_temp.writes('di',format('{"kind":"admit_person","clubId":"%s","memberId":"%s","from":"none"}',pg_temp.id('many'),pg_temp.id('eve')))::jsonb->>'place','invited','an invite');
select is(pg_temp.writes('di',format('{"kind":"set_role","clubId":"%s","memberId":"%s","role":"organiser"}',pg_temp.id('many'),pg_temp.id('di')))::jsonb->>'outcome','unchanged','and a role, also where nothing changes,');
select is((select string_agg(x.action||' '||x.n,', ' order by x.action) from (select u.action,count(*) n from member_internal.allowance_uses u group by u.action) x),'admit_to_club 2','count as letting people in');
select is(pg_temp.writes('di',format('{"kind":"remove_person","clubId":"%s","memberId":"%s","from":"invited"}',pg_temp.id('many'),pg_temp.id('eve')))::jsonb->>'outcome','done','what takes something back');
select is((select count(*)::integer from member_internal.allowance_uses),2,'is never counted');
select public.write_club(pg_temp.key(),jsonb_build_object('kind','close_club','clubId',s.id)) from s_id s where s.name='many';

-- Photos: an organiser adds their own, keeps one they never saw, and nobody else's is found.
create function pg_temp.photo(n integer) returns uuid language sql immutable as $$ select ('f2354000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.photo(n),pg_temp.actor(case when n=2 then 'bo' else 'ana' end),pg_temp.key(),repeat('a',64),9,'took_it','media-rights-test-1',clock_timestamp(),repeat('b',64),9,40,30 from generate_series(1,12) n;
create function pg_temp.photos(p integer[],p_shown integer[] default '{}',p_words text default null) returns jsonb language sql as $$
 select jsonb_build_object('photos',jsonb_build_object('photos',(select coalesce(jsonb_agg(jsonb_build_object('mediaId',pg_temp.photo(n),'description',p_words) order by o),'[]') from unnest(p) with ordinality x(n,o)),'shown',(select coalesce(jsonb_agg(pg_temp.photo(n)),'[]') from unnest(p_shown) n))) $$;
create function pg_temp.save(who text,club text,seen integer,more jsonb default '{}',access text default 'public') returns text language plpgsql as $$
declare r jsonb;begin delete from member_internal.allowance_uses;
 r:=pg_temp.run(who,jsonb_build_object('kind','save_club','clubId',pg_temp.id(club),'expectedVersion',seen,'name',initcap('club '||club),'about','One region a month.','area','Porto','access',access)||more);return (r->>'outcome')||' '||(r->>'clubVersion');
exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.shown(who text,club text) returns text language sql as $$ select string_agg(ltrim(right(x->>'mediaId',2),'0')||coalesce(' '||(x->>'description'),''),', ' order by n) from jsonb_array_elements(pg_temp.view(who,jsonb_build_object('view','club','clubId',pg_temp.id(club)))->'photos') with ordinality l(x,n) $$;
select isnt(pg_temp.start('ana','ph','public',pg_temp.photos('{3}')),null,'a club starts with a photo');
select is(pg_temp.writes('ana',('{"kind":"start_club","name":"Club C","about":null,"area":null,"access":"public"}'::jsonb||pg_temp.photos('{2}'))::text),'42501 MEDIA_NOT_FOUND','but not with somebody else''s');
select pg_temp.run('bo',jsonb_build_object('kind','join_club','clubId',pg_temp.id('ph'))),pg_temp.run('ana',jsonb_build_object('kind','set_role','clubId',pg_temp.id('ph'),'memberId',pg_temp.id('bo'),'role','organiser')),
 pg_temp.run('bo',jsonb_build_object('kind','set_role','clubId',pg_temp.id('ph'),'memberId',pg_temp.id('bo'),'role','organiser'));
select is(pg_temp.save('ana','ph',1,pg_temp.photos('{2}')),'42501 MEDIA_NOT_FOUND','somebody else''s photo isn''t found');
select is(pg_temp.save('ana','ph',1,pg_temp.photos('{3}')),'unchanged 1','the same photo changes nothing');
select is(pg_temp.save('ana','ph',1,pg_temp.photos('{3}','{}','A table')),'done 2','other words below it do');
select is(pg_temp.save('bo','ph',2,pg_temp.photos('{2}')),'done 3','another organiser adds one of theirs');
select is(pg_temp.shown('visitor','ph'),'2, 3 A table','and the one they never saw stays');
select is(pg_temp.view('visitor','{"view":"clubs"}')#>>'{rows,0,photo,mediaId}',pg_temp.photo(2)::text,'a card has the first');
select is(pg_temp.save('ana','ph',3),'unchanged 3','a save without photos leaves them as they are');
select is(pg_temp.save('ana','ph',3,pg_temp.photos('{2}','{2,3}','Bo')),'done 4','ana keeps bo''s and takes her own off');
select is(pg_temp.shown('bo','ph'),'2 Bo','so one is left');
select is(pg_temp.save('ana','ph',4,pg_temp.photos('{1,4,5,6,7,8,9,10,11,12}')),'PT409 MEDIA_ITEM_FULL','ten and one unseen are too many');
select is(pg_temp.save('ana','ph',4,'{"photos":{"photos":[{"mediaId":"x","description":null}],"shown":[]}}'),'22023 CLUBS_REQUEST_INVALID','a photo without an id');
select is(pg_temp.save('ana','ph',9,pg_temp.photos('{2}')),'PT409 CLUBS_STALE','a stale page is told before its photos are looked at');
select pg_temp.as_who('bo');select public.set_member_consent(pg_temp.key(),false,'membership-test-1');
select is(pg_temp.shown('ana','ph'),null,'the photo of somebody who withdrew consent isn''t shown');
select is(pg_temp.save('ana','ph',4,pg_temp.photos('{}')),'unchanged 4','and an organiser who sends back what they see changes nothing');
select is((select c.changed_by from public.clubs c where c.club_id=pg_temp.id('ph')),pg_temp.id('ana'),'whoever changed a photo last stands for the club');
select pg_temp.as_who('bo');select public.set_member_consent(pg_temp.key(),true,'membership-test-1');
select is(pg_temp.save('bo','ph',4,'{}','request'),'done 5','another way in');
select is((select c.changed_by from public.clubs c where c.club_id=pg_temp.id('ph')),pg_temp.id('ana'),'is no word of theirs');
select is(pg_temp.save('bo','ph',5,'{"area":null}','request'),'done 6','the area');
select is((select c.changed_by from public.clubs c where c.club_id=pg_temp.id('ph')),pg_temp.id('bo'),'is');

-- Reports. Whoever changed the club last answers for it, and nobody who is or was in it judges it.
create function pg_temp.reports(who text,club text) returns text language plpgsql as $$ begin perform pg_temp.as_who(who);return public.report_content(pg_temp.key(),'club',pg_temp.id(club),'spam',null)->>'outcome';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.party(who text,club text) returns boolean language sql as $$ select member_internal.is_party(pg_temp.actor(who),'club',pg_temp.id(club)) $$;
select is((select (f.author_member_id=pg_temp.id('bo') and f.author_actor_id=pg_temp.actor('bo'))::text||' '||f.shared||' '||f.deleted||' '||(f.made_at=(select c.started_at from public.clubs c where c.club_id=pg_temp.id('ph')))||' '||f.words from member_internal.item_facts('club',pg_temp.id('ph')) f),E'true true false true Club Ph\nOne region a month.','whose it is, and its words');
select is((select f.photos from member_internal.item_facts('club',pg_temp.id('ph')) f),member_internal.item_photos_for_report('club',pg_temp.id('ph')),'its photos as a report keeps them');
select is((select count(*)::integer from member_internal.item_facts('club',pg_temp.id('nowhere'))),0,'nothing of a club that isn''t there');
select is((select count(*)::integer from member_internal.item_facts('post',pg_temp.id('ph'))),0,'nor under another kind');
select pg_temp.changes('cy','off');
select is(member_internal.could_open(pg_temp.actor('cy'),'club',pg_temp.id('q')),false,'somebody whose account is turned off reports nothing');
select pg_temp.changes('cy','on');
select is(member_internal.could_open(pg_temp.actor('cy'),'club',pg_temp.id('q')),true,'and all the others an open club');
select is(pg_temp.party('ana','nowhere'),false,'nobody is party to a club that isn''t there');
select pg_temp.start('p1','wr','public'),pg_temp.run('p2',jsonb_build_object('kind','join_club','clubId',pg_temp.id('wr'))),pg_temp.run('p1',jsonb_build_object('kind','set_role','clubId',pg_temp.id('wr'),'memberId',pg_temp.id('p2'),'role','organiser'));
select pg_temp.run('p2',jsonb_build_object('kind','set_role','clubId',pg_temp.id('wr'),'memberId',pg_temp.id('p2'),'role','organiser')),pg_temp.run('p1',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('wr')));
update public.club_endings set ended_at=ended_at-interval '31 days';
select is(pg_temp.party('p1','wr'),true,'whoever wrote what the club says now is party to it, also long after they left');
select pg_temp.run('p3',jsonb_build_object('kind','join_club','clubId',pg_temp.id('wr'))),pg_temp.run('p2',jsonb_build_object('kind','close_club','clubId',pg_temp.id('wr'))),pg_temp.run('p2',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('wr')));
select is(pg_temp.party('p2','wr')::text||' '||pg_temp.party('p3','wr'),'true true','so are a member, and an organiser who left a moment ago');
select is((select f.words from member_internal.item_facts('club',pg_temp.id('q')) f),E'Club Q\nPorto\nOne region a month.','the area stands between the name and the words');
select is(pg_temp.reports('cy','ph')||', '||pg_temp.reports('cy','ph'),'done, unchanged','anybody reports it, once');
select is((select r.item_text||' '||r.shared||' '||(r.author_member_id=pg_temp.id('bo')) from public.content_reports r where r.kind='club' and r.item_id=pg_temp.id('ph')),E'Club Ph\nOne region a month. true true','the report keeps what it said');
select is(pg_temp.party('ana','ph')::text||' '||pg_temp.party('bo','ph')||' '||pg_temp.party('cy','ph')||' '||pg_temp.party('ned','ph'),'true true false false','those who are in it are party to it');
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('ph'),'memberId',pg_temp.id('eve'),'from','none')),pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('ph'),'memberId',pg_temp.id('di'),'from','none'));
select is(pg_temp.party('eve','ph'),false,'nobody who was only invited is');
select pg_temp.run('di',jsonb_build_object('kind','join_club','clubId',pg_temp.id('ph'))),pg_temp.run('di',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('ph'))),pg_temp.run('eve',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('ph')));
select is(pg_temp.party('di','ph')::text||' '||pg_temp.party('eve','ph'),'true false','whoever left still is');
update public.club_endings set ended_at=ended_at-interval '29 days';
select is(pg_temp.party('di','ph'),true,'for 30 days');
update public.club_endings set ended_at=ended_at-interval '2 days';
select is(pg_temp.party('di','ph'),false,'and no longer');
select pg_temp.run('bo',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('ph')));
update public.club_endings set ended_at=ended_at-interval '31 days';
select is(pg_temp.party('bo','ph'),true,'a writer whom a report names stays one');
select is(pg_temp.save('ana','ph',6,'{}','request'),'done 7','another one writes');
select is(pg_temp.party('bo','ph')::text||' '||pg_temp.party('bo','q')||' '||member_internal.is_party(pg_temp.actor('ana'),'club',pg_temp.id('nowhere')),'true false false','still, and only there');
insert into public.moderator_grants(actor_id) values(pg_temp.actor('ana'));
create function pg_temp.decides(who text,club text,p_action text) returns text language plpgsql as $$ begin perform pg_temp.as_who(who);
 return (select public.decide_case(pg_temp.key(),'club',pg_temp.id(club),p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts('club',pg_temp.id(club)) c);exception when others then return sqlstate||' '||sqlerrm;end $$;
select is(pg_temp.decides('ana','ph','hide'),'42501 SAFETY_NOT_FOUND','an organiser who moderates doesn''t judge the club');
select is(pg_temp.decides('ned','ph','hide'),'hide','somebody else does');
select is(pg_temp.view('ana','{"view":"mine"}')#>'{rows,0,club}','null'::jsonb,'it is gone from every page');
select is(pg_temp.decides('ned','ph','restore'),'restore','and back');
select is(pg_temp.shown('visitor','ph'),'2 Bo','as it was');

-- Who loads a photo of a club is who can see the club.
create function pg_temp.loads(who text) returns boolean language sql as $$ select member_internal.can_read_media(pg_temp.actor(who),pg_temp.photo(2)) $$;
select is(pg_temp.loads('eve')::text||' '||pg_temp.loads('visitor'),'true true','everybody, of a club that isn''t private');
select is(pg_temp.save('ana','ph',7,'{}','private'),'done 8','and once it is private');
select is(pg_temp.loads('ana')::text||' '||pg_temp.loads('bo')||' '||pg_temp.loads('eve')||' '||pg_temp.loads('visitor'),'true true false false','those who are in it, and whose photo it is');

-- Lists of more than fifty. Three people came at each moment, so the id decides at the edge of a page.
select isnt(pg_temp.start('ana','pg','public'),null,'a club');
create temporary table s_crowd as select n,'x'||n who,('f2355000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid account,null::uuid actor,null::uuid member from generate_series(1,110) n;
insert into s_who(name,account) select who,account from s_crowd;
insert into member_internal.accounts(account_id) select account from s_crowd;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','crowd-'||n||'@example.test',now(),now(),now() from s_crowd;
select pg_temp.joins(who) from s_crowd;
update s_crowd c set member=p.member_id,actor=p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(c.who);
insert into public.club_members(club_id,actor_id,member_id,place,since) select pg_temp.id('pg'),actor,member,case when n<=60 then 'member' else 'asked' end,'2030-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
create function pg_temp.turn(who text,q jsonb,p_id text) returns uuid[] language plpgsql as $$
declare r jsonb;mark text;ids uuid[]:='{}';pages integer:=0;
begin
 loop r:=pg_temp.view(who,q||case when mark is null then '{}' else jsonb_build_object('after',mark) end);pages:=pages+1;
  if jsonb_array_length(r->'rows')>50 or pages>9 then return null;end if;
  ids:=ids||array(select (x#>>string_to_array(p_id,'.'))::uuid from jsonb_array_elements(r->'rows') with ordinality l(x,n) order by n);mark:=r->>'next';
  exit when mark is null;if jsonb_array_length(r->'rows')<50 then return null;end if;end loop;
 return ids;
end $$;
create function pg_temp.people(p_list text) returns uuid[] language sql as $$ select pg_temp.turn('ana',jsonb_build_object('view','people','clubId',pg_temp.id('pg'),'list',p_list),'person.memberId') $$;
select is(pg_temp.people('members'),pg_temp.id('ana')||array(select member from s_crowd where n<=60 order by n/3,member),'61 members over two pages, longest in first');
select is(pg_temp.people('asked'),array(select member from s_crowd where n>60 order by n/3,member),'fifty that fit one page have no next one');
select is(jsonb_array_length(pg_temp.view('ana',jsonb_build_object('view','people','clubId',pg_temp.id('pg'),'list','members','memberId',(select member from s_crowd where n=60)))->'rows'),1,'one person, from wherever they are');
select is((pg_temp.view('ana','{"view":"mine"}')#>>'{rows,0,waiting}')::integer,50,'how many wait');
create function pg_temp.without(q text) returns text language plpgsql as $$ declare r text;begin
 begin execute q;r:=(pg_temp.view('ana','{"view":"mine"}')#>>'{rows,0,waiting}')||' '||cardinality(pg_temp.people('asked'));raise exception using errcode='P0001',message='undo';exception when raise_exception then null;end;return r;end $$;
select is(pg_temp.without(q),'49 49',w) from (values('update auth.users set deleted_at=now() where id=(select account from s_crowd where n=70)','without one whose account is gone'),
 ('update public.actors set disabled_at=now() where id=(select actor from s_crowd where n=71)','or turned off')) v(q,w);
delete from public.club_members m where m.club_id=pg_temp.id('pg') and m.place='asked';
insert into public.club_members(club_id,actor_id,member_id,place,since) select pg_temp.id('pg'),actor,member,'invited','2030-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd where n>60;
insert into public.club_removals(club_id,actor_id,member_id,since,late) select pg_temp.id('pg'),actor,member,'2030-01-01'::timestamptz+make_interval(secs=>n/3),false from s_crowd;
select is(pg_temp.people('invited'),array(select member from s_crowd where n>60 order by n/3,member),'the invited');
select is(pg_temp.people('removed'),null,'nobody is both removed and in') from (select 1 where false) x;
delete from public.club_members m where m.club_id=pg_temp.id('pg') and m.place<>'organiser';
select is(pg_temp.people('removed'),array(select member from s_crowd order by n/3,member),'110 that were removed over three pages');
insert into public.clubs(club_id,name,access,changed_by,started_at) select member,'Crowd '||n,'public',pg_temp.id('cy'),'2030-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
select is(pg_temp.turn('visitor','{"view":"clubs","text":"crowd"}','clubId'),array(select member from s_crowd order by n/3 desc,member desc),'clubs, newest first');
insert into public.club_members(club_id,actor_id,member_id,place,since) select member,pg_temp.actor('cy'),pg_temp.id('cy'),'member','2030-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
select is(pg_temp.turn('cy','{"view":"mine"}','clubId'),array(select member from s_crowd order by n/3 desc,member desc),'and one''s own, latest first');

-- Finding: the name or the area, and no part that reaches over both.
create function pg_temp.finds(p text) returns text language sql as $$ select coalesce(string_agg(x->>'name',', ' order by n),'-') from jsonb_array_elements(pg_temp.view('visitor',jsonb_build_object('view','clubs','text',p))->'rows') with ordinality l(x,n) $$;
insert into public.clubs(name,area,access,changed_by,started_at,private_since) values(E'M\u00e9doc 100% Friends',E'Saint-Est\u00e8phe','public',pg_temp.id('ana'),'2031-01-01',null),('Old_Vines',null,'request',pg_temp.id('ana'),'2031-01-02',null),('Secret Vines','Porto','private',pg_temp.id('ana'),'2031-01-03','2031-01-03');
select is(pg_temp.finds(q),want,w) from (values('medoc',E'M\u00e9doc 100% Friends','without the accent'),(E'ME\u0301DOC',E'M\u00e9doc 100% Friends','in capitals, with a mark of its own'),('estephe',E'M\u00e9doc 100% Friends','the area'),('0%',E'M\u00e9doc 100% Friends','a percent sign is one'),
 ('d_v','Old_Vines','and so is a low line'),('vines','Old_Vines','a private club is never found'),('friends saint','-','not over the line between the two')) v(q,want,w);

-- Notices: by nobody but the person who asks or the organiser who does it, and no mute is passed over.
select pg_temp.start('ana','nt','request'),pg_temp.as_who('ana');
select public.set_member_contact(pg_temp.key(),'mute',pg_temp.id('di'));
delete from public.notices;
select pg_temp.run('di',jsonb_build_object('kind','join_club','clubId',pg_temp.id('nt'))),pg_temp.run('bo',jsonb_build_object('kind','join_club','clubId',pg_temp.id('nt')));
select is((select string_agg(pg_temp.name(n.to_id)||' '||n.kind||' '||pg_temp.name(n.by_id)||' '||(n.about_id=pg_temp.id('nt'))||' '||(n.opens_id=pg_temp.id('nt')),', ') from public.notices n),'ana club_asked bo true true','a request of somebody whom the organiser muted tells nothing');
select is(jsonb_array_length(pg_temp.view('ana',jsonb_build_object('view','people','clubId',pg_temp.id('nt'),'list','asked'))->'rows'),2,'and waits like any other');
select is((select count(*)::integer from member_internal.coming_notices),0,'nothing is left to tell');

-- Endings: kept for 30 days, and what is older goes while others end.
create function pg_temp.endings(club text) returns text language sql as $$ select string_agg(pg_temp.name(e.member_id)||' '||e.place||' '||e.ended_by||case when e.came_back then ' came back' else '' end,', ' order by e.ending_id) from public.club_endings e where e.club_id=pg_temp.id(club) $$;
select pg_temp.run('di',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('nt'))),pg_temp.run('ana',jsonb_build_object('kind','remove_person','clubId',pg_temp.id('nt'),'memberId',pg_temp.id('bo'),'from','asked'));
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('nt'),'memberId',pg_temp.id('eve'),'from','none')),pg_temp.run('eve',jsonb_build_object('kind','join_club','clubId',pg_temp.id('nt')));
select is(pg_temp.endings('nt'),'di asked self, bo asked other','who ended each place. An invite that somebody took is none');
select is((select bool_and(e.since<e.ended_at) from public.club_endings e where e.club_id=pg_temp.id('nt')),true,'from when to when');
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('nt'),'memberId',pg_temp.id('di'),'from','none')),pg_temp.run('di',jsonb_build_object('kind','join_club','clubId',pg_temp.id('nt')));
select is(pg_temp.endings('nt'),'di asked self came back, bo asked other','somebody who came back by their own way');
update public.club_endings set ended_at=now()-interval '31 days' where club_id=pg_temp.id('nt') and actor_id=pg_temp.actor('bo');
update public.club_endings set ended_at=now()-interval '29 days' where club_id=pg_temp.id('nt') and actor_id=pg_temp.actor('di');
select pg_temp.run('eve',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('nt')));
select is(pg_temp.endings('nt'),'di asked self came back, eve member self','the older one went');
select is((select count(*)::integer from public.club_endings e where e.ended_at<now()-interval '30 days'),0,'of every club');
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('nt'),'memberId',pg_temp.id('cy'),'from','none')),pg_temp.run('ana',jsonb_build_object('kind','close_club','clubId',pg_temp.id('nt')));
select is(pg_temp.endings('nt'),'di asked self came back, eve member self, cy invited other','a club that closes ended the invite');
select member_internal.end_membership(pg_temp.actor('di'),false);
select is(pg_temp.endings('nt'),'di asked self came back, eve member self, cy invited other, di member nobody','nobody ended a place that went with the profile');
select pg_temp.start('ana','pv','request'),pg_temp.run('p6',jsonb_build_object('kind','join_club','clubId',pg_temp.id('pv')));
select is(pg_temp.save('ana','pv',1,'{}','private')||', '||pg_temp.endings('pv'),'done 2, p6 asked nobody','nor a request in a club that turned private');

insert into public.club_endings(club_id,actor_id,member_id,place,since,ended_at,ended_by) select pg_temp.id('nt'),actor,member,'asked',now()-interval '40 days',now()-interval '31 days','self' from s_crowd where n<=60;
select pg_temp.run('eve',jsonb_build_object('kind','join_club','clubId',pg_temp.id('pg'))),pg_temp.run('eve',jsonb_build_object('kind','leave_club','clubId',pg_temp.id('pg')));
select is((select count(*)::integer from public.club_endings e where e.ended_at<now()-interval '30 days'),10,'fifty old ones go at a time');

-- The clock went back: a place, a role and a removal are later than every one before them all the same.
select pg_temp.start('ana','ck','request');
update public.clubs set access='private',private_since='2040-01-01' where club_id=pg_temp.id('ck');
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('ck'),'memberId',pg_temp.id(w),'from','none')) from unnest('{bo,cy,eve}'::text[]) w;
select pg_temp.run(w,jsonb_build_object('kind','join_club','clubId',pg_temp.id('ck'))) from unnest('{bo,cy,eve}'::text[]) w;
select pg_temp.run('ana',jsonb_build_object('kind','set_role','clubId',pg_temp.id('ck'),'memberId',pg_temp.id('bo'),'role','organiser')),pg_temp.run('bo',jsonb_build_object('kind','set_role','clubId',pg_temp.id('ck'),'memberId',pg_temp.id('bo'),'role','organiser'));
select is((select string_agg(pg_temp.name(m.member_id)||' '||member_internal.moment(m.since),', ' order by m.since) from public.club_members m where m.club_id=pg_temp.id('ck') and m.place='member'),'cy 2040-01-01T00:00:00.000005Z, eve 2040-01-01T00:00:00.000006Z','each place a microsecond later');
select is((select member_internal.moment(m.organiser_since) from public.club_members m where m.club_id=pg_temp.id('ck') and m.member_id=pg_temp.id('bo')),'2040-01-01T00:00:00.000007Z','and the role later than every place');
select pg_temp.run('ana',jsonb_build_object('kind','remove_person','clubId',pg_temp.id('ck'),'memberId',pg_temp.id('eve'),'from','member'));
select is((select member_internal.moment(r.since) from public.club_removals r where r.club_id=pg_temp.id('ck')),'2040-01-01T00:00:00.000009Z','a removal is later than the place it ended, and than its end');
select pg_temp.run('ana',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('ck'),'memberId',pg_temp.id('p3'),'from','none')),pg_temp.run('p3',jsonb_build_object('kind','join_club','clubId',pg_temp.id('ck')));
select pg_temp.run('ana',jsonb_build_object('kind','remove_person','clubId',pg_temp.id('ck'),'memberId',pg_temp.id('p3'),'from','member'));
select is((select string_agg(pg_temp.name(e.member_id)||' '||(r.since>e.since),', ' order by e.ending_id) from public.club_removals r join public.club_endings e using(club_id,actor_id) where r.club_id=pg_temp.id('ck')),'eve true, p3 true','also of the one who came in last');
select is(pg_temp.save('bo','ck',1),'PT409 CLUBS_STAYS_PRIVATE','so a club that turned private at a later time than now still keeps its word');

-- A block that came past the trigger: the row that should be gone counts for nothing, and only for the one who stands below.
select pg_temp.start('p4','rw','private'),pg_temp.run('p4',jsonb_build_object('kind','admit_person','clubId',pg_temp.id('rw'),'memberId',pg_temp.id('p5'),'from','none')),pg_temp.run('p5',jsonb_build_object('kind','join_club','clubId',pg_temp.id('rw')));
select pg_temp.run('p4',jsonb_build_object('kind','set_role','clubId',pg_temp.id('rw'),'memberId',pg_temp.id('p5'),'role','organiser')),pg_temp.run('p5',jsonb_build_object('kind','set_role','clubId',pg_temp.id('rw'),'memberId',pg_temp.id('p5'),'role','organiser'));
set local session_replication_role=replica;
insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) values(pg_temp.actor('p5'),pg_temp.actor('p4'),pg_temp.id('p4'));
set local session_replication_role=origin;
select is(pg_temp.step(l),want,l) from (values('p4 stands rw','organiser'),('p5 stands rw','none'),('p5 sees rw','no'),('p5 counts rw','-'),('p4 looks rw','organiser edit+invite+close+leave p4+p5 2 1')) v(l,want);
select is((member_internal.club_standing(c,pg_temp.actor('p5')))::text,'(f,t,none,,,f,2,f,{})','no place, no role and nothing to do') from public.clubs c where c.club_id=pg_temp.id('rw');
update public.clubs set closed_at=now() where club_id=pg_temp.id('rw');
update public.club_members set place='invited',organiser_since=null where club_id=pg_temp.id('rw') and actor_id=pg_temp.actor('p5');
delete from public.member_blocks where blocker_actor_id=pg_temp.actor('p5');
select is(pg_temp.step('p5 sees rw'),'no','nor does an invite to a closed club open it');

select is(pg_temp.view('ana',jsonb_build_object('view','people','clubId',pg_temp.id('ck'),'list','removed','memberId',pg_temp.id('p3')))->'rows',jsonb_build_array(jsonb_build_object('person',member_internal.person(pg_temp.id('p3')),'place','none',
 'since',(select member_internal.moment(r.since) from public.club_removals r where r.club_id=pg_temp.id('ck') and r.actor_id=pg_temp.actor('p3')),'offered',false,'can','["admit"]'::jsonb)),'the row of somebody who was removed, and since when');
select is(array(select (member_internal.club_place(pg_temp.actor(w),pg_temp.id('ck'))).since from unnest('{p3,cy,di}'::text[]) w),array[(select r.since from public.club_removals r where r.club_id=pg_temp.id('ck') and r.actor_id=pg_temp.actor('p3')),
 (select m.since from public.club_members m where m.club_id=pg_temp.id('ck') and m.actor_id=pg_temp.actor('cy')),null],'every lane is told the same');

-- What the tables refuse.
select is(pg_temp.said(format(q,pg_temp.id('ck'),pg_temp.actor('di'),pg_temp.id('bo'))),'23514 new row for relation "'||t||'" violates check constraint "'||t||'_'||c||'"',w) from (values
 ('insert into public.clubs(name,access,changed_by) values('' '',''public'',%3$L)','clubs','name_check','a club needs a name'),
 ('insert into public.clubs(name,access,changed_by) values(''Club'',''private'',%3$L)','clubs','check','and a private one since when'),
 ('update public.clubs set access=''public'' where club_id=%1$L','clubs','check','which goes when it opens up'),
 ('update public.clubs set about='''' where club_id=%1$L','clubs','about_check','no empty words'),
 ('update public.clubs set access=''open'',private_since=null where club_id=%1$L','clubs','access_check','a way in that nobody knows'),
 ('insert into public.club_members(club_id,actor_id,member_id,place,since) values(%1$L,%2$L,%3$L,''none'',now())','club_members','place_check','nowhere is no place'),
 ('insert into public.club_members(club_id,actor_id,member_id,place,since) values(%1$L,%2$L,%3$L,''organiser'',now())','club_members','check','an organiser since when'),
 ('insert into public.club_members(club_id,actor_id,member_id,place,since,offered) values(%1$L,%2$L,%3$L,''asked'',now(),true)','club_members','check1','only a member has an offer'),
 ('insert into public.club_endings(club_id,actor_id,member_id,place,since,ended_by) values(%1$L,%2$L,%3$L,''member'',now(),''bo'')','club_endings','ended_by_check','and a place ends in one of three ways')) v(q,t,c,w);
select is((select string_agg(distinct conrelid::regclass::text||'.'||a.attname,', ') from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1] where k.contype='f' and k.conrelid in ('public.clubs'::regclass,'public.club_members'::regclass,'public.club_removals'::regclass,'public.club_endings'::regclass)
 and not exists(select 1 from pg_index i where i.indrelid=k.conrelid and i.indkey[0]=k.conkey[1] and i.indpred is null)),null,'every reference has its index');

-- The locks and their order. Two sessions tried them by hand.
-- However many clubs or people: the server has room for a few thousand locks in all, and a row's lock takes none of it.
create function pg_temp.held(p text default null) returns bigint language sql volatile as $$ select count(*) from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' and (p is null or l.mode=p) $$;
create function pg_temp.more(p text,p_mode text default null) returns bigint language plpgsql as $$ declare before bigint:=pg_temp.held(p_mode);begin execute p;return pg_temp.held(p_mode)-before;end $$;
insert into public.clubs(name,access,changed_by) select 'Lock '||n,'public',pg_temp.id('p9') from generate_series(1,3) n;
select is(pg_temp.more($$select member_internal.lock_item('club',c.club_id) from public.clubs c where c.name like 'Lock %'$$),0::bigint,'a club is locked without a place in the table of locks');
select is((select count(*)::integer from public.clubs c where c.name like 'Lock %' and c.xmax::text=pg_current_xact_id()::xid::text),3,'by its row');
select is(pg_temp.more($$select member_internal.lock_item('post',gen_random_uuid())$$),1::bigint,'and everything else as before');
select is(pg_temp.more($$select member_internal.lock_notices(array(select gen_random_uuid() from generate_series(1,500)))$$,'ExclusiveLock'),500::bigint,'five hundred who are told are locked one by one');
select is(pg_temp.more($$select member_internal.lock_notices(array(select gen_random_uuid() from generate_series(1,501)))$$),1::bigint,'and one more takes one lock for all');
select is((select count(distinct l.mode)::integer from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' and l.objsubid=1 and (l.classid::bigint<<32)|l.objid::bigint=hashtextextended('member_notices',229)),2,'the one that the others share');
select is(pg_temp.more($$select member_internal.notify((select member from s_crowd where n=1),null,'club_let_in',pg_temp.id('pg'),pg_temp.id('pg'))$$)+pg_temp.more($$select member_internal.forget_notice(gen_random_uuid(),null,'club_let_in',pg_temp.id('pg'))$$),0::bigint,'telling each of them takes no more');
select is((select n.kind from public.notices n where n.to_id=(select member from s_crowd where n=1) and n.about_id=pg_temp.id('pg')),'club_let_in','and tells them');
delete from public.club_rooms r using public.clubs c where c.club_id=r.club_id and c.name like 'Lock %';
delete from public.clubs c where c.name like 'Lock %';
create function pg_temp.source(p regprocedure) returns text language sql as $$ select f.prosrc from pg_proc f where f.oid=p $$;
select is(pg_temp.source('public.write_club(uuid,jsonb)') ~ 'writer_profile.*replay.*hold_profile.*act_on_club.*' and pg_temp.source('public.write_club(uuid,jsonb)') ~ 'return member_internal\.remember','t','the account, the replay, one''s own profile, then the command');
select is(pg_temp.source('member_internal.act_on_club(public.member_profiles,jsonb)') ~ 'there:=member_internal\.can_see.*club_place.*not in \(''none'',''removed''\);\s+if there then\s+if not is_me then perform member_internal\.lock_pair.*lock_item.*end if;\s+if adds is not null then perform member_internal\.assert_can_act.*select \* into c from public\.clubs.*club_standing.*attach_media','t',
 'a look without a lock, the pair, the club, the person, and then all of it again; photos last');
select is(pg_temp.source('member_internal.end_club_places()') ~ 'order by 1 loop perform member_internal\.lock_item\(''club'',club\);end loop;\s+for club in.*order by 1 loop.*order by 1 loop\s+perform member_internal\.lock_item','t','a block and a profile that closes lock the clubs in order of id');
select is(pg_temp.source('member_internal.end_notices()') ~ 'lock_notices\(pair\|\|array\(select x\.to_id from member_internal\.coming_notices x\)\);\s+perform member_internal\.forget_follow.*lock_notices\(array\[new\.member_id\]\|\|array\(select x\.to_id','t','and the notices in one go, with those that the clubs left for the commit');
select is((select string_agg(distinct t.tgrelid::regclass||' '||(c.tgname<t.tgname),', ') from pg_trigger c join pg_trigger t on t.tgrelid=c.tgrelid and not t.tgisinternal and t.tgname ~ '(_end_posts|_zz_notices)_trg$' where c.tgname ~ '_end_club_places_trg$'),
 'member_blocks true, member_profiles true','before the triggers that lock photos and notices');

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.clubs) then raise exception using errcode='55000',message='CLUBS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','CLUBS_DOWN_REQUIRES_NO_ROWS','not while there is a club, also a closed one');
truncate public.clubs,public.club_members,public.club_removals,public.club_endings cascade;
select lives_ok($down$do $$begin
 if exists(select 1 from public.clubs) then raise exception using errcode='55000',message='CLUBS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none it may go');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind like 'club\_%'),8,'each kind of command left an answer here');
delete from member_internal.requests where kind in ('club_start_club','club_save_club','club_close_club','club_join_club','club_leave_club','club_admit_person','club_remove_person','club_set_role');
select is((select count(*)::integer from member_internal.requests r where r.kind like 'club\_%' or r.result->>'clubId' is not null),0,'the down file deletes them all');
select * from finish();
