-- 0236: tastings of a club. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- Its stories are also played with the fake of the port, by src/test/contracts/pilot-tastings-matrix.test.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();

-- People, clubs, tastings, wines, pours and notes go by a name. `ana.old` is the member id that Ana had before her last one. The pours of `e` are `e1`, `e2` and
-- so on, in the order in which they came, and `cy@e1` is the note that Cy wrote last about `e1`. A name that nobody has is an id that nothing has.
create temporary table s_who(name text primary key,account uuid not null,actor uuid);
create temporary table s_id(n integer generated always as identity,name text,id uuid);
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2362000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.id(p text) returns uuid language sql as $$
 select coalesce((select s.id from pg_temp.s_id s where s.name=split_part(p,'.',1) order by s.n desc offset (p like '%.old')::integer limit 1),'f2369999-0000-4000-8000-000000000000') $$;
create function pg_temp.name(p uuid) returns text language sql as $$
 select s.name||case when exists(select 1 from pg_temp.s_id x where x.name=s.name and x.n>s.n) then '.old' else '' end from pg_temp.s_id s where s.id=p $$;
create function pg_temp.actor(p text) returns uuid language sql as $$ select w.actor from pg_temp.s_who w where w.name=p $$;
create function pg_temp.as_who(p text) returns void language sql as $$
 select set_config('request.jwt.claims',coalesce((select jsonb_build_object('sub',w.account,'role','authenticated')::text from pg_temp.s_who w where w.name=p),'{}'),true) $$;
create function pg_temp.joins(p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(p);
 insert into s_id(name,id) select p,(public.join_terroir(pg_temp.key(),p||'_pours_'||nextval('pg_temp.s_key'),initcap(p),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;
 update public.member_profiles set audience='followers' where member_id=pg_temp.id(p);end $$;
insert into s_who(name,account) select n,('f2361000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from unnest('{ana,bo,cy,di,eve,ned}'::text[]) with ordinality v(n,i);
insert into member_internal.accounts(account_id) select account from s_who;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','tastings-'||name||'@example.test',now(),now(),now() from s_who;
select pg_temp.joins(name) from s_who;
update s_who w set actor=p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(w.name);
update public.surface_switches set is_on=true where kind in ('club','club_event','event_note');
insert into public.moderator_grants(actor_id) select actor from s_who where name='ned';
-- Three pages, and `old` is a vintage of the first.
with w as (insert into public.wine_pages(added_by,producer,name,style) select pg_temp.id('ned'),'Suite 0236',n,'red' from unnest('{red,white,rose}'::text[]) n returning name,wine_id),
 e as (insert into public.wine_page_editions(wine_id,year) select wine_id,2007 from w where name='red' returning edition_id)
 insert into s_id(name,id) select name,wine_id from w union all select 'old',edition_id from e;

-- Everything that waits for the commit, now.
create function pg_temp.commit() returns void language plpgsql as $$ begin set constraints all immediate;set constraints all deferred;end $$;
create function pg_temp.club(who text,c jsonb) returns jsonb language plpgsql as $$
declare r jsonb;begin perform pg_temp.as_who(who);r:=public.write_club(pg_temp.key(),c);perform pg_temp.commit();return r;end $$;
create function pg_temp.run(who text,c jsonb,k uuid default pg_temp.key()) returns jsonb language plpgsql as $$
declare r jsonb;begin perform pg_temp.as_who(who);r:=public.write_club_event(k,c);perform pg_temp.commit();return r;end $$;
-- As the route does: whoever has not joined or is turned off reads what a visitor reads.
create function pg_temp.view(who text,q jsonb) returns jsonb language plpgsql as $$
begin perform pg_temp.as_who(who);
 if who='visitor' and q->>'view' in ('event','club_events','wine_events') then return public.public_club_events(q)->'body';end if;
 return public.read_club_events(q)->'body';
exception when insufficient_privilege then
 if sqlerrm not in ('SETUP_ACTOR_DISABLED','PEOPLE_NOT_JOINED') or q->>'view' not in ('event','club_events','wine_events') then raise;end if;
 return public.public_club_events(q)->'body';end $$;
create function pg_temp.list(p text[]) returns text language sql as $$ select case when cardinality(p)>0 then array_to_string(p,'+') else '-' end $$;
create function pg_temp.texts(p jsonb) returns text[] language sql as $$ select array(select jsonb_array_elements_text(p)) $$;
create function pg_temp.person(p jsonb) returns text language sql as $$ select case p->>'state' when 'former' then 'former' when 'hidden' then pg_temp.name((p->>'memberId')::uuid)||'?' else pg_temp.name((p->>'memberId')::uuid) end $$;
create function pg_temp.kind(p uuid) returns text language sql as $$ select case when exists(select 1 from public.clubs where club_id=p) then 'club' when exists(select 1 from public.club_events where event_id=p) then 'club_event'
 when exists(select 1 from public.wine_pages where wine_id=p) then 'wine_page' else 'event_note' end $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,p_item,1+(select count(*) from public.moderation_actions x where x.kind=p_kind and x.item_id=p_item),p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor('ned'),pg_temp.id('ned'),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end $$;
-- Hours go by: everything that is kept is so much older, and the tastings are so much nearer.
create function pg_temp.pass(p interval) returns void language sql as $$
 update public.clubs set started_at=started_at-p,private_since=private_since-p,closed_at=closed_at-p;
 update public.club_members set since=since-p,organiser_since=organiser_since-p;
 update public.club_removals set since=since-p;
 update public.club_endings set since=since-p,ended_at=ended_at-p;
 update public.club_events set starts_local=starts_local-p,starts_at=starts_at-p,ends_at=ends_at-p,planned_at=planned_at-p,cancelled_at=cancelled_at-p;
 update public.event_rsvps set since=since-p;
 update public.event_wines set shown_at=shown_at-p;
 update public.event_notes set written_at=written_at-p $$;
create function pg_temp.changes(who text,p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(who);
 if p in ('on','off') then update public.actors set disabled_at=case when p='off' then now() end where id=pg_temp.actor(who);
 elsif p in ('suspended','free') then perform pg_temp.moderate('member_profile',pg_temp.id(who),case when p='free' then 'lift' else 'suspend' end);
 elsif p in ('withdrawn','given') then perform public.set_member_consent(pg_temp.key(),p='given','membership-test-1');
 elsif p in ('aged','unaged') then insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.id(who),case when p='aged' then 'age-1' else 'age-0' end,'US','local-synthetic');end if;end $$;
-- What a tasting says of itself, and with ` seats 2 area -` and the like something else. `starts 30` is in thirty hours, where the clocks never change.
create function pg_temp.details(p jsonb,w text[]) returns jsonb language plpgsql as $$
declare i integer;v jsonb;
begin
 for i in 1..coalesce(cardinality(w),0)/2 loop
  v:=case when w[2*i]='-' then 'null' when w[2*i-1] in ('seats','minutes') then w[2*i]::jsonb when w[2*i-1]='blind' then to_jsonb(w[2*i]='on')
   when w[2*i-1]='starts' then to_jsonb(to_char(date_trunc('minute',now()) at time zone 'Africa/Abidjan'+w[2*i]::integer*interval '1 hour','YYYY-MM-DD"T"HH24:MI')) else to_jsonb(w[2*i]) end;
  p:=p||jsonb_build_object(case w[2*i-1] when 'starts' then 'startsLocal' when 'at' then 'startsLocal' when 'zone' then 'timeZone' else w[2*i-1] end,v);
 end loop;
 return p;
end $$;
create function pg_temp.fresh(p text) returns jsonb language sql as $$ select jsonb_build_object('title','Tasting '||p,'about','Bring a glass.','audience','everyone','blind',false,'timeZone','Africa/Abidjan','minutes',120,'area','Ribeira','address','12 Example Street','seats',null) $$;
create function pg_temp.stored(p uuid) returns jsonb language sql as $$ select coalesce((select jsonb_build_object('title',e.title,'about',e.about,'audience',e.audience,'blind',e.blind,'startsLocal',to_char(e.starts_local,'YYYY-MM-DD"T"HH24:MI'),'timeZone',e.time_zone,
 'minutes',e.minutes,'area',e.area,'address',e.address,'seats',e.seats) from public.club_events e where e.event_id=p),pg_temp.details(pg_temp.fresh('none'),'{starts,30}')) $$;
-- `red` is a page, `red/old` one vintage of it, and `e1` a pour of the tasting.
create function pg_temp.wine(p text) returns jsonb language sql as $$ select case when p ~ '[0-9]$' then jsonb_build_object('pourId',pg_temp.id(p))
 else jsonb_build_object('wine',jsonb_build_object('wineId',pg_temp.id(split_part(p,'/',1)),'editionId',case when p like '%/%' then pg_temp.id(split_part(p,'/',2)) end)) end $$;
create function pg_temp.poured(p jsonb) returns text language sql as $$ select coalesce((select n.name||case when p->'editionId'<>'null' then '/'||pg_temp.name((p->>'editionId')::uuid) else '' end from pg_temp.s_id n where n.id=(p->>'wineId')::uuid),'?') $$;

-- One line of a story: who, what they do, and what comes back.
create function pg_temp.step(line text) returns text language plpgsql as $$
declare w text[]:=string_to_array(line,' ');who text:=w[1];v text:=w[2];it uuid:=pg_temp.id(w[3]);club jsonb:=jsonb_build_object('clubId',pg_temp.id(w[3]));event jsonb:=jsonb_build_object('eventId',pg_temp.id(w[3]));
 person jsonb:=jsonb_build_object('clubId',pg_temp.id(w[4]),'memberId',pg_temp.id(w[3]));c jsonb;r jsonb;
begin
 c:=case v when 'starts' then jsonb_build_object('kind','start_club','name',initcap('club '||w[3]),'about',null,'area',null,'access',w[4])
  when 'saves' then club||jsonb_build_object('kind','save_club','expectedVersion',(select x.version from public.clubs x where x.club_id=it),'name',initcap('club '||w[3]),'about',null,'area',null,'access',w[4])
  when 'joins' then club||'{"kind":"join_club"}' when 'leaves' then club||'{"kind":"leave_club"}' when 'closes' then club||'{"kind":"close_club"}'
  when 'admits' then person||jsonb_build_object('kind','admit_person','from',coalesce(w[5],'none')) when 'removes' then person||jsonb_build_object('kind','remove_person','from',coalesce(w[5],'member'))
  when 'makes' then jsonb_build_object('kind','set_role','clubId',pg_temp.id(w[5]),'memberId',pg_temp.id(w[3]),'role',w[4]) end;
 if c is not null then
  r:=pg_temp.club(who,c);
  if v='starts' then insert into s_id(name,id) values(w[3],(r->>'clubId')::uuid);end if;
  return r->>'outcome';
 end if;
 c:=case v when 'plans' then jsonb_build_object('kind','plan_event','clubId',pg_temp.id(w[4]))||pg_temp.details(pg_temp.fresh(w[3]),array['starts']||w[5:]) when 'changes' then event||jsonb_build_object('kind','save_event','expectedVersion',w[4]::integer)||pg_temp.details(pg_temp.stored(it),w[5:])
  when 'cancels' then event||'{"kind":"cancel_event"}' when 'comes' then event||'{"kind":"answer_event","coming":true}' when 'stays' then event||'{"kind":"answer_event","coming":false}'
  when 'keeps' then jsonb_build_object('kind','keep_out','eventId',pg_temp.id(w[4]),'memberId',it,'out',true) when 'lets' then jsonb_build_object('kind','keep_out','eventId',pg_temp.id(w[4]),'memberId',it,'out',false)
  when 'pours' then event||jsonb_build_object('kind','save_wines','expectedVersion',w[4]::integer,'wines',(select coalesce(jsonb_agg(pg_temp.wine(x) order by n),'[]') from unnest(string_to_array(nullif(w[5],'-'),'+')) with ordinality l(x,n)))
  when 'shows' then event||jsonb_build_object('kind','show_wines','pourIds',(select jsonb_agg(pg_temp.id(x)) from unnest(string_to_array(w[4],'+')) x))
  when 'notes' then jsonb_build_object('kind','save_note','eventId',pg_temp.id(regexp_replace(w[3],'[0-9]+$','')),'pourId',it,'halfStars',nullif(w[4],'-')::integer,'words',w[5]) when 'unnotes' then jsonb_build_object('kind','delete_note','noteId',it) end;
 if c is not null then
  r:=pg_temp.run(who,c);
  if v='plans' then insert into s_id(name,id) values(w[3],(r->>'eventId')::uuid);end if;
  if v='notes' then insert into s_id(name,id) select who||'@'||w[3],(r->>'noteId')::uuid where not exists(select 1 from s_id x where x.id=(r->>'noteId')::uuid);end if;
  if v='pours' then insert into s_id(name,id) select w[3]||(row_number() over(order by p.position)+(select count(*) from s_id x where x.name ~ ('^'||w[3]||'[0-9]+$'))),p.pour_id from public.event_wines p where p.event_id=it and not exists(select 1 from s_id x where x.id=p.pour_id) order by p.position;end if;
  return concat_ws(' ',r->>'outcome',r->>'seat',r->>'eventVersion');
 end if;
 case v
 -- Where they stand, what they can do, the address, how many go and wait, the state with its version, and the wines.
 when 'opens' then r:=pg_temp.view(who,event||'{"view":"event"}');
  return concat_ws(' ',coalesce(r#>>'{me,place}'||':'||(r#>>'{me,seat}'),'visitor'),pg_temp.list(pg_temp.texts(nullif(r#>'{me,can}','null'))),case when r->'address'='null' then 'nowhere' else 'there' end,(r->>'going')||'/'||(r->>'waiting'),(r->>'state')||':'||(r->>'eventVersion'),
   pg_temp.list(array(select pg_temp.name((x->>'pourId')::uuid)||':'||pg_temp.poured(x->'wine')||case when x->'shownAt'='null' then '(covered)' else '' end from jsonb_array_elements(r->'wines') x)));
 when 'guests' then return pg_temp.list(array(select pg_temp.person(x->'person')||case when (x->>'canChange')::boolean then '*' else '' end from jsonb_array_elements(pg_temp.view(who,event||jsonb_build_object('view','guests','list',w[4]))->'rows') x));
 when 'reads' then return pg_temp.list(array(select pg_temp.person(x->'person')||case when (x->>'mine')::boolean then '*' else '' end||':'||coalesce(x->>'words','')||coalesce('/'||(x->>'halfStars'),'')
   from jsonb_array_elements(pg_temp.view(who,jsonb_build_object('view','notes','eventId',pg_temp.id(regexp_replace(w[3],'[0-9]+$','')),'pourId',it))->'rows') x));
 when 'recalls' then return pg_temp.list(array(select pg_temp.name((x->>'pourId')::uuid)||':'||pg_temp.poured(x->'wine')||':'||case when x->'title'='null' then '?' else pg_temp.name((x->>'eventId')::uuid) end||':'||coalesce(x->>'words','')||coalesce('/'||(x->>'halfStars'),'')
   from jsonb_array_elements(pg_temp.view(who,'{"view":"my_notes"}')->'rows') x));
 when 'finds' then return pg_temp.list(array(select pg_temp.name((x->>'eventId')::uuid) from jsonb_array_elements(pg_temp.view(who,club||jsonb_build_object('view','club_events','when',w[4]))->'rows') x));
 when 'counts' then return pg_temp.list(array(select pg_temp.name((x#>>'{event,eventId}')::uuid)||':'||(x->>'seat') from jsonb_array_elements(pg_temp.view(who,jsonb_build_object('view','my_events','when',w[3]))->'rows') x));
 when 'meets' then return pg_temp.list(array(select pg_temp.name((x->>'pourId')::uuid) from jsonb_array_elements(pg_temp.view(who,jsonb_build_object('view','wine_events','wine',pg_temp.id(split_part(w[3],'/',1)))||case when w[3] like '%/%' then jsonb_build_object('edition',pg_temp.id(split_part(w[3],'/',2))) else '{}' end)->'rows') x));
 when 'sees' then return case when member_internal.can_see(pg_temp.actor(who),pg_temp.kind(it),it) then 'yes' else 'no' end;
 when 'reports' then return case when member_internal.could_open(pg_temp.actor(who),pg_temp.kind(it),it) then 'yes' else 'no' end;
 when 'hears' then return pg_temp.list(array(select distinct replace(n.kind,'event_','')||':'||pg_temp.name(n.about_id) from public.notices n where n.to_id=pg_temp.id(who) and n.kind like 'event%' and not n.taken_back order by 1));
 when 'blocks' then insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) select pg_temp.actor(who),pg_temp.actor(w[3]),pg_temp.id(w[3]);perform pg_temp.commit();
 when 'unblocks' then delete from public.member_blocks b where b.blocker_actor_id=pg_temp.actor(who) and b.blocked_actor_id=pg_temp.actor(w[3]);
 when 'is' then perform pg_temp.changes(who,w[3]);
 when 'goes' then perform member_internal.end_membership(pg_temp.actor(who),false);perform pg_temp.commit();
 when 'returns' then perform pg_temp.joins(who);
 when 'hides' then perform pg_temp.moderate(pg_temp.kind(it),it,'hide');
 when 'restores' then perform pg_temp.moderate(pg_temp.kind(it),it,'restore');
 when 'hours' then perform pg_temp.pass(who::integer*interval '1 hour');
 when 'forget' then delete from public.notices where true;
 when 'switches' then update public.surface_switches set is_on=w[4]='on' where kind=w[3];
 end case;
 return null;
end $$;
-- A story is its steps, one after the other, each with what has to come back after ` = `, and without one where anything that isn't a refusal will do. `crowd c`
-- is a club which Ana started, with Bo made an organiser after her and Cy, Di and Eve as members, and no notices. What is told of each line that
-- came out another way. Nothing of the story stays.
create function pg_temp.lines(p text) returns table(n bigint,line text) language sql as $$
 select row_number() over(order by l.n,x.n),x.line from regexp_split_to_table(btrim(p,E' \n'),E'\\s*[;\n]\\s*') with ordinality l(line,n)
  cross join lateral unnest(case when l.line like 'crowd %' then string_to_array(replace('ana starts c public;bo joins c;cy joins c;di joins c;eve joins c;ana makes bo organiser c;bo makes bo organiser c;all forget',' c',' '||split_part(l.line,' ',2)),';') else array[l.line] end)
   with ordinality x(line,n) where l.line<>'' $$;
create function pg_temp.plays(p text) returns text language plpgsql as $$
declare l record;said text;wrong text[]:='{}';
begin
 begin
  for l in select * from pg_temp.lines(p) order by n loop
   delete from member_internal.allowance_uses where true;
   begin said:=pg_temp.step(split_part(l.line,' = ',1));exception when sqlstate '22023' or sqlstate '42501' or sqlstate '23505' or sqlstate 'PT409' then said:=replace(sqlerrm,'EVENTS_','');end;
   if (case when l.line like '% = %' then said is distinct from split_part(l.line,' = ',2) else said ~ '^[A-Z_]+$' end) then wrong:=wrong||(split_part(l.line,' = ',1)||' = '||coalesce(said,'nothing')||', line '||l.n);end if;
  end loop;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return array_to_string(wrong,E'\n');
end $$;
create temporary table s_story(n integer generated always as identity,name text,story text);
-- stories
insert into s_story(name,story) values
('whoever can see the club sees its tastings, and one for the club alone only those who are in it',$s$
 crowd c; ana plans e c 30; ana plans f c 31 audience club; di leaves c; visitor opens e = visitor - nowhere 0/0 planned:1 -
 di opens e = none:none - nowhere 0/0 planned:1 -; cy opens f = member:none come nowhere 0/0 planned:1 -; visitor opens f = NOT_FOUND; di opens f = NOT_FOUND
 di finds c coming = e; visitor finds c coming = e; cy finds c coming = e+f; di sees f = no; cy sees f = yes; di sees e = yes$s$),
('in a club by request and a private one the audience is asked of who is in, not of who asked or was invited',$s$
 ana starts c request; ana plans e c 30; ana plans f c 31 audience club; bo joins c; bo opens e = asked:none - nowhere 0/0 planned:1 -; bo opens f = NOT_FOUND
 ana starts d private; ana plans g d 30; ana plans h d 31 audience club; ana admits cy d; cy opens g = invited:none - nowhere 0/0 planned:1 -; cy opens h = NOT_FOUND
 cy comes g = NOT_MEMBER; cy finds d coming = g; bo opens g = NOT_FOUND; bo finds d coming = CLUBS_NOT_FOUND; visitor finds d coming = CLUBS_NOT_FOUND
 bo comes g = NOT_FOUND; bo cancels g = NOT_FOUND; bo stays g = unchanged none; bo keeps ana g = NOT_FOUND; bo changes g 1 title X = NOT_FOUND
 bo pours g 1 red = NOT_FOUND; bo shows g g1 = NOT_FOUND; bo notes g1 8 X = NOT_FOUND; bo reads g1 = NOT_FOUND; bo guests g going = NOT_FOUND
 bo plans i d 30 = CLUBS_NOT_FOUND$s$),
('somebody without the age answer sees none, and a visitor still does',$s$
 crowd c; ana plans e c 30; cy comes e; cy is unaged; cy opens e = PEOPLE_AGE_NEEDED; cy sees e = yes; cy reports e = no; cy comes e = PEOPLE_AGE_NEEDED
 cy counts coming = PEOPLE_AGE_NEEDED; cy finds c coming = PEOPLE_AGE_NEEDED; cy meets red = PEOPLE_AGE_NEEDED; cy guests e going = PEOPLE_AGE_NEEDED; cy recalls = -
 visitor opens e = visitor - nowhere 1/0 planned:1 -; cy stays e = done none$s$),
('a tasting that a moderator hid, or whose club they hid, is closed to its organisers too',$s$
 crowd c; ana plans e c 30; ana pours e 1 red; cy comes e; ned hides e; ana opens e = NOT_FOUND; ana sees e = no; cy opens e = NOT_FOUND; visitor finds c coming = -
 ana finds c coming = -; cy counts coming = -; cy meets red = -; ana changes e 2 title X = NOT_FOUND; ana pours e 2 - = NOT_FOUND; ana shows e e1 = NOT_FOUND
 cy comes e = NOT_FOUND; ana lets cy e = NOT_FOUND; ana guests e going = NOT_FOUND; cy reads e1 = NOT_FOUND; ned restores e
 cy opens e = member:going stay_away there 1/0 planned:2 e1:red; ned hides c; ana opens e = NOT_FOUND; cy comes e = NOT_FOUND; visitor meets red = -$s$),
('what somebody only takes back works in a hidden one too',$s$
 crowd c; ana plans e c 30; cy comes e; di comes e; ned hides e; cy stays e = done none; ana keeps di e = done; ana keeps di e = unchanged; eve keeps di e = NOT_FOUND
 ana cancels e = done 2; ana cancels e = unchanged 2; ned restores e; ana opens e = organiser:none - nowhere 0/0 cancelled:2 -; di comes e = UNAVAILABLE$s$),
('a closed club leaves its tastings to those who were in it, and none goes on',$s$
 crowd c; ana plans e c 30; ana plans f c 2; ana pours f 1 red; eve leaves c; cy comes e; 3 hours; all forget; ana closes c
 cy opens e = member:going stay_away nowhere 1/0 cancelled:2 -; eve opens e = NOT_FOUND; visitor opens e = NOT_FOUND; cy hears = cancelled:e
 cy opens f = member:none - nowhere 0/0 cancelled:3 f1:red; ana opens f = organiser:none - nowhere 0/0 cancelled:3 f1:red; ana cancels e = unchanged 2
 ana pours e 2 red = UNAVAILABLE; ana plans g c 30 = UNAVAILABLE; cy comes e = unchanged going; cy stays e = done none; visitor meets red = -; cy meets red = -$s$),
('a yes takes a seat while one is free, and waits behind the others',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e = done going; cy comes e = unchanged going; di comes e = done waiting; di comes e = unchanged waiting
 eve comes e = done waiting; ana comes e = done waiting; cy opens e = member:going stay_away there 1/3 planned:1 -
 di opens e = member:waiting stay_away nowhere 1/3 planned:1 -; ana guests e going = cy*; ana guests e waiting = di*+eve*+ana; di guests e going = NOT_GUEST
 cy guests e going = cy; cy guests e waiting = NOT_ORGANISER; eve stays e = done none; eve stays e = unchanged none; cy stays e = done none
 di opens e = member:going stay_away there 1/1 planned:1 -; ana guests e waiting = ana; cy comes e = done waiting; di hears = seat:e; cy hears = -; ana hears = -$s$),
('without a number everybody who says yes is going',$s$
 crowd c; ana plans e c 30; cy comes e = done going; di comes e = done going; eve comes e = done going; bo comes e = done going
 visitor opens e = visitor - nowhere 4/0 planned:1 -; ana opens e = organiser:none come+edit+cancel+wines there 4/0 planned:1 -$s$),
('more seats go to those who waited longest, and a smaller number takes no seat away',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; eve comes e; bo comes e; all forget; ana changes e 1 seats 3 = done 2; ana guests e going = cy*+di*+eve*
 ana guests e waiting = bo; ana changes e 2 seats 2 = SEATS_TAKEN; ana changes e 2 seats 3 = unchanged 2; ana changes e 2 seats - = done 3
 bo opens e = organiser:going stay_away+edit+cancel+wines there 4/0 planned:3 -; eve hears = seat:e; cy hears = -; bo hears = seat:e; ana changes e 3 seats 4 = done 4
 ana changes e 4 seats 3 = SEATS_TAKEN$s$),
('only who is in the club says yes',$s$
 ana starts c request; ana plans e c 30; bo comes e = NOT_MEMBER; bo joins c; bo comes e = NOT_MEMBER; ana admits cy c; cy comes e = NOT_MEMBER; cy joins c
 cy comes e = done going; bo comes none = NOT_FOUND; bo stays none = unchanged none; bo stays e = unchanged none$s$),
('somebody whose account is turned off is passed over and keeps their turn, and their seat stays taken',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; eve comes e; di is off; all forget; cy stays e = done none; ana guests e going = eve*; ana guests e waiting = -
 ana opens e = organiser:none come+edit+cancel+wines there 1/1 planned:1 -; di is on; di hears = -; di opens e = member:waiting stay_away nowhere 1/1 planned:1 -
 eve is off; ana guests e going = -; ana opens e = organiser:none come+edit+cancel+wines there 1/1 planned:1 -; di comes e = unchanged waiting; eve is on
 eve stays e = done none; di opens e = member:going stay_away there 1/0 planned:1 -$s$),
('a seat that was free while an account was off goes to who waited longest, whoever asks next',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; eve comes e; di is off; eve is off; cy stays e = done none
 ana opens e = organiser:none come+edit+cancel+wines there 0/2 planned:1 -; di is on; eve is on; eve opens e = member:waiting come+stay_away nowhere 0/2 planned:1 -
 all forget; eve comes e = unchanged waiting; di opens e = member:going stay_away there 1/1 planned:1 -; di hears = seat:e; eve hears = -$s$),
('and the one whose yes that is gets no notice',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; di is off; cy stays e; di is on; all forget; di comes e = done going; di hears = -$s$),
('whatever ends a place in the club ends the seat in a tasting that is still to come, and the next one gets it',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; eve comes e; bo comes e; all forget; cy leaves c; ana guests e going = di*; di hears = seat:e; ana removes di c
 ana guests e going = eve*; eve blocks ana; ana guests e going = bo; bo hears = seat:e; bo goes; ana guests e going = -
 ana opens e = organiser:none come+edit+cancel+wines there 0/0 planned:1 -; cy joins c; cy opens e = member:none come nowhere 0/0 planned:1 -; cy counts coming = -$s$),
('a block with the organiser who stands below ends the organiser''s place and seat',$s$
 crowd c; ana plans e c 30 seats 1; bo comes e; cy comes e; all forget; bo blocks ana; ana guests e going = cy*; cy hears = seat:e
 bo opens e = none:none - nowhere 1/0 planned:1 -$s$),
('in one that has started the row of somebody who left stays and opens nothing',$s$
 crowd c; ana plans e c 2 audience club; cy comes e; di comes e; ana pours e 1 red; 3 hours; cy opens e = member:going stay_away+note there 2/0 planned:2 e1:red
 ana removes cy c; cy opens e = NOT_FOUND; cy guests e going = NOT_FOUND; cy stays e = unchanged none; di guests e going = di
 di opens e = member:going stay_away+note there 1/0 planned:2 e1:red; cy counts coming = -; ana admits cy c; cy joins c
 cy opens e = member:going stay_away+note there 2/0 planned:2 e1:red; di guests e going = cy+di$s$),
('nobody says yes once it has started, and everybody can still go',$s$
 crowd c; ana plans e c 2 seats 1; cy comes e; di comes e; 3 hours; eve comes e = UNAVAILABLE; eve opens e = member:none - nowhere 1/1 planned:1 -
 di opens e = member:waiting stay_away nowhere 1/1 planned:1 -; cy stays e = done none; di opens e = member:waiting stay_away nowhere 0/1 planned:1 -
 cy comes e = UNAVAILABLE; cy counts past = -; di counts coming = e:waiting; 1 hours; di counts coming = -; di counts past = e:waiting; cy finds c past = e
 cy finds c coming = -; di stays e = done none$s$),
('kept out: told nothing, and a yes changes nothing',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; all forget; ana keeps cy e = done; ana keeps cy e = unchanged
 cy opens e = member:none - nowhere 1/0 planned:1 -; cy comes e = UNAVAILABLE; cy stays e = unchanged none; cy counts coming = -; ana guests e kept_out = cy*
 bo guests e kept_out = cy*; cy guests e kept_out = NOT_ORGANISER; ana guests e going = di*; di hears = seat:e; ana lets cy e = done; ana lets cy e = unchanged
 cy opens e = member:none come nowhere 1/0 planned:1 -; cy comes e = done waiting$s$),
('somebody who never said yes can be kept out as well, and a suspended organiser can do that too',$s$
 crowd c; ana plans e c 30; di comes e; ana is suspended; ana keeps cy e = done; ana keeps di e = SAFETY_SUSPENDED; ana lets cy e = done; ana cancels e = SAFETY_SUSPENDED
 bo leaves c; ana keeps di e = SAFETY_SUSPENDED; ana cancels e = done 2$s$),
('another organiser whose account is off can''t act for a suspended one',$s$
 crowd c; ana plans e c 30; ana is suspended; ana cancels e = SAFETY_SUSPENDED; bo is off; ana cancels e = done 2$s$),
('only a member can be kept out',$s$
 crowd c; ana plans e c 30; eve leaves c; ana keeps eve e = UNAVAILABLE; ana keeps bo e = UNAVAILABLE; ana keeps ana e = UNAVAILABLE; ana keeps none e = UNAVAILABLE
 ana lets none e = unchanged; ana lets eve e = unchanged; cy keeps di e = NOT_ORGANISER; eve keeps di e = NOT_ORGANISER; cy lets di e = NOT_ORGANISER
 ana keeps cy none = NOT_FOUND; ana closes c; ana keeps cy e = UNAVAILABLE; ana lets cy e = unchanged$s$),
('it stays when they leave the club, and holds when they come back',$s$
 crowd c; ana plans e c 30; ana keeps cy e; cy leaves c; ana guests e kept_out = -; cy joins c; ana guests e kept_out = cy*; cy comes e = UNAVAILABLE
 cy opens e = member:none - nowhere 0/0 planned:1 -$s$),
('while somebody is an organiser it doesn''t count, and their yes ends it',$s$
 crowd c; ana plans e c 30; ana keeps cy e; ana makes cy organiser c; cy makes cy organiser c; ana guests e kept_out = -
 cy opens e = organiser:none come+edit+cancel+wines there 0/0 planned:1 -; ana keeps cy e = UNAVAILABLE; cy makes cy member c; cy comes e = UNAVAILABLE
 ana makes cy organiser c; cy makes cy organiser c; cy comes e = done going; cy makes cy member c; cy opens e = member:going stay_away there 1/0 planned:1 -
 ana guests e kept_out = -$s$),
('and an organiser can let such a one in',$s$
 crowd c; ana plans e c 30; ana keeps cy e; ana makes cy organiser c; cy makes cy organiser c; ana lets cy e = done; cy makes cy member c; cy comes e = done going$s$),
('after the start it remembers who was going, and a slip is put right',$s$
 crowd c; ana plans e c 2; cy comes e; 3 hours; ana keeps cy e; ana keeps di e; cy opens e = member:none - nowhere 0/0 planned:1 -; ana guests e going = -
 ana lets cy e = done; cy opens e = member:going stay_away+note there 1/0 planned:1 -; ana lets di e = done; di opens e = member:none - nowhere 1/0 planned:1 -
 ana guests e going = cy*; ana cancels e; ana keeps cy e = done; ana lets cy e = done; cy opens e = member:going stay_away nowhere 1/0 cancelled:2 -$s$),
('it holds for the person under a new profile, and nothing tells that it is the same one',$s$
 crowd c; ana plans e c 30; ana keeps cy e; cy goes; cy returns; cy joins c; ana guests e kept_out = -; cy comes e = UNAVAILABLE
 cy opens e = member:none - nowhere 0/0 planned:1 -; ana lets cy.old e = unchanged; cy comes e = UNAVAILABLE; ana keeps cy.old e = UNAVAILABLE; ana lets cy e = unchanged
 cy comes e = done going$s$),
('and can be kept out anew',$s$
 crowd c; ana plans e c 30; ana keeps cy e; cy goes; cy returns; cy joins c; ana keeps cy e = done; ana guests e kept_out = cy*; ana lets cy e = done
 cy comes e = done going$s$),
('and it is remembered of each alone',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; ana notes e1 8 X; ana keeps cy e; ana keeps di e; cy goes; di reports ana@e1 = yes
 ana lets di e; di opens e = member:going stay_away+note there 1/0 planned:2 e1:red$s$),
('what it remembers goes with the profile',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; 3 hours; ana notes e1 8 X; ana keeps cy e; cy reports ana@e1 = yes; cy goes; cy returns; cy reports ana@e1 = no
 cy joins c; ana keeps cy e = done; ana lets cy e = done; cy opens e = member:none - nowhere 0/0 planned:2 e1:red$s$),
('the address is for organisers and for who is going, until the end',$s$
 crowd c; ana plans e c 30 seats 1; ana plans f c 31 address -; cy comes e; di comes e; cy comes f
 ana opens e = organiser:none come+edit+cancel+wines there 1/1 planned:1 -; cy opens e = member:going stay_away there 1/1 planned:1 -
 di opens e = member:waiting stay_away nowhere 1/1 planned:1 -; eve opens e = member:none come nowhere 1/1 planned:1 -; visitor opens e = visitor - nowhere 1/1 planned:1 -
 cy opens f = member:going stay_away nowhere 1/0 planned:1 -; 31 hours; cy opens e = member:going stay_away+note there 1/1 planned:1 -; 2 hours
 cy opens e = member:going stay_away+note nowhere 1/1 planned:1 -; ana opens e = organiser:none note+wines there 1/1 planned:1 -$s$),
('and nobody reads the one of a cancelled tasting',$s$
 crowd c; ana plans e c 30; cy comes e; ana cancels e; cy opens e = member:going stay_away nowhere 1/0 cancelled:2 -
 ana opens e = organiser:none - nowhere 1/0 cancelled:2 -; cy finds c coming = e; cy counts coming = e:going$s$),
('a covered wine is told to organisers alone, by no list, until they show it',$s$
 crowd c; ana plans e c 30 blind on; ana pours e 1 red+white/none = WINE_NOT_FOUND; ana pours e 1 red+white = done 2; cy comes e
 ana opens e = organiser:none come+edit+cancel+wines there 1/0 planned:2 e1:red(covered)+e2:white(covered)
 cy opens e = member:going stay_away there 1/0 planned:2 e1:?(covered)+e2:?(covered); visitor opens e = visitor - nowhere 1/0 planned:2 e1:?(covered)+e2:?(covered)
 ana meets red = -; cy meets red = -; cy shows e e1 = NOT_ORGANISER; bo shows e e1 = done 3; bo shows e e1 = unchanged 3
 cy opens e = member:going stay_away there 1/0 planned:3 e1:red+e2:?(covered); cy meets red = e1; visitor meets red = e1; ana shows e e1+e2 = done 4; cy meets white = e2
 ana shows e e3 = STALE$s$),
('a wine is added as the tasting stands then, and blind covers or shows nothing that is there',$s$
 crowd c; ana plans e c 30; ana pours e 1 red; ana changes e 2 blind on; cy opens e = member:none come nowhere 0/0 planned:3 e1:red; ana pours e 3 e1+white
 cy opens e = member:none come nowhere 0/0 planned:4 e1:red+e2:?(covered); ana changes e 4 blind off
 cy opens e = member:none come nowhere 0/0 planned:5 e1:red+e2:?(covered); ana pours e 5 rose+e2+e1
 cy opens e = member:none come nowhere 0/0 planned:6 e3:rose+e2:?(covered)+e1:red; ana pours e 6 e3+e2+e1 = unchanged 6; ana pours e 6 e1+e2+e3 = done 7
 ana pours e 7 - = done 8; ana pours e 8 e1 = REQUEST_INVALID; ana pours e 7 red = STALE; cy opens e = member:none come nowhere 0/0 planned:8 -$s$),
('the list is changed by organisers alone, from what they saw',$s$
 crowd c; ana plans e c 30; ana plans f c 31; ana pours f 1 red; cy pours e 1 red = NOT_ORGANISER; ana pours e 2 red = STALE; ana pours e 1 none = WINE_NOT_FOUND
 ana pours e 1 white/old = WINE_NOT_FOUND; ana pours e 1 red/old+red+red = done 2; ana pours e 2 f1 = REQUEST_INVALID
 cy opens e = member:none come nowhere 0/0 planned:2 e1:red/old+e2:red+e3:red; ana changes e 1 title X = STALE; ana changes e 2 title X = done 3
 ana opens e = organiser:none come+edit+cancel+wines there 0/0 planned:3 e1:red/old+e2:red+e3:red$s$),
('after a cancel the wines stay as they are, and one that had started shows what was covered',$s$
 crowd c; ana plans e c 2 blind on; ana plans f c 30 blind on; ana pours e 1 red; ana pours f 1 white; ana cancels f; 3 hours; ana cancels e
 cy opens e = member:none - nowhere 0/0 cancelled:3 e1:red; cy opens f = member:none - nowhere 0/0 cancelled:3 f1:?(covered); ana pours f 3 - = UNAVAILABLE
 ana shows f f1 = UNAVAILABLE; ana shows e e1 = unchanged 3; cy meets red = -; ana closes c; cy opens f = member:none - nowhere 0/0 cancelled:3 f1:?(covered); 30 hours
 cy opens f = member:none - nowhere 0/0 cancelled:3 f1:?(covered)$s$),
('a club that closes shows the wines of what had started, also long after',$s$
 crowd c; ana plans e c 2 blind on; ana plans f c 30 blind on; ana pours e 1 red; ana pours f 1 white; 50 hours
 ana opens e = organiser:none note+wines there 0/0 planned:2 e1:red(covered); ana closes c; cy opens e = member:none - nowhere 0/0 planned:2 e1:red
 ana opens e = organiser:none note there 0/0 planned:2 e1:red; cy opens f = member:none - nowhere 0/0 planned:2 f1:white; cy meets white = f1$s$),
('a wine that was shown before keeps its moment',$s$
 crowd c; ana plans e c 2; ana plans f c 2; ana pours e 1 red; ana pours f 1 red; ana changes e 2 blind on; ana pours e 3 e1+white+rose; cy meets red = f1+e1
 ana shows e e1+e2 = done 5; cy meets red = f1+e1; 50 hours; cy meets red = f1+e1; ana closes c; cy meets red = f1+e1
 cy opens e = member:none - nowhere 0/0 planned:5 e1:red+e2:white+e3:rose$s$),
('nobody who closes their profile later shows a wine of a club that had closed before',$s$
 crowd c; ana plans e c 30 blind on; ana pours e 1 red; di comes e; eve leaves c; ana closes c; 31 hours; eve goes
 cy opens e = member:none - nowhere 1/0 cancelled:3 e1:?(covered); di goes; cy opens e = member:none - nowhere 0/0 cancelled:3 e1:?(covered); ana goes; bo goes
 cy opens e = member:none - nowhere 0/0 cancelled:3 e1:?(covered)$s$),
('the last organiser''s profile closes the club, cancels what is to come and shows what has started',$s$
 ana starts c public; cy joins c; di joins c; ana plans e c 2 blind on; ana plans f c 30 blind on seats 1; ana pours e 1 red; ana pours f 1 white; ana comes f; cy comes f
 di comes f; 3 hours; all forget; ana goes; cy opens e = member:none - nowhere 0/0 cancelled:3 e1:red
 cy opens f = member:waiting stay_away nowhere 0/2 cancelled:3 f1:?(covered); di opens f = member:waiting stay_away nowhere 0/2 cancelled:3 f1:?(covered)
 cy hears = cancelled:f; di hears = cancelled:f$s$),
('the tastings of a wine: one vintage or all of them, latest shown first, and none that the reader can''t see',$s$
 crowd c; ana plans e c 30; ana plans f c 31 audience club; ana pours e 1 red; ana pours f 1 red/old; di leaves c; cy meets red = f1+e1; cy meets red/old = f1
 di meets red = e1; di meets red/old = -; visitor meets red = e1; cy meets none = -; cy meets red/none = -; ana saves c private; visitor meets red = -; di meets red = -
 cy meets red = f1+e1; ana cancels e; cy meets red = f1; ned hides red; cy meets red = -; cy meets red/old = -; cy opens f = member:none come nowhere 0/0 planned:2 f1:?$s$),
('a note is written by who takes part, once it has started',$s$
 crowd c; ana plans e c 2 seats 1; ana pours e 1 red+white; cy comes e; di comes e; cy notes e1 8 Good = UNAVAILABLE; ana notes e1 8 Good = UNAVAILABLE
 di notes e1 8 Good = NOT_GUEST; eve notes e1 8 Good = NOT_GUEST; 3 hours; cy opens e = member:going stay_away+note there 1/1 planned:2 e1:red+e2:white
 cy notes e1 8 Good = done; ana notes e1 - Fine = done; di notes e1 8 Good = NOT_GUEST; eve notes e1 8 Good = NOT_GUEST; cy notes e3 8 Good = WINE_NOT_FOUND
 cy notes e2 7 = done; cy reads e1 = cy*:Good/8+ana:Fine; ana reads e1 = cy:Good/8+ana*:Fine; di reads e1 = -; eve reads e1 = -; cy reads e3 = WINE_NOT_FOUND; 5 hours
 cy notes e1 9 Better = done; cy reads e1 = cy*:Better/9+ana:Fine; cy recalls = e2:white:e:/7+e1:red:e:Better/9; cy counts past = e:going$s$),
('about a covered wine too, and nobody else reads that before it is shown',$s$
 crowd c; ana plans e c 2 blind on; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 Good; cy reads e1 = cy*:Good/8; di reads e1 = -; ana reads e1 = -
 cy recalls = e1:?:e:Good/8; di sees cy@e1 = no; di reports cy@e1 = no; cy sees cy@e1 = yes; ana shows e e1; di reads e1 = cy:Good/8; di sees cy@e1 = yes
 cy recalls = e1:red:e:Good/8$s$),
('a wine with a note stays on the list',$s$
 crowd c; ana plans e c 2; ana pours e 1 red+white; cy comes e; 3 hours; cy notes e1 8 Good; ana pours e 2 e2 = WINE_HAS_NOTES; ana pours e 2 e1+none = WINE_NOT_FOUND
 ana pours e 2 e1 = done 3; cy unnotes cy@e1 = done; ana pours e 3 - = done 4; cy recalls = -; cy counts coming = e:going$s$),
('a change keeps the note, what was written first, and a moderator''s hide',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 Good; di notes e1 4 Poor; cy notes e1 9 Better
 cy notes e1 9 Better = unchanged; ana reads e1 = cy:Better/9+di:Poor/4; ned hides cy@e1; di reads e1 = di*:Poor/4; cy reads e1 = cy*:Better/9+di:Poor/4
 cy sees cy@e1 = no; cy notes e1 9 Worse; di reads e1 = di*:Poor/4; cy reads e1 = cy*:Worse/9+di:Poor/4; cy recalls = e1:red:e:Worse/9; cy unnotes cy@e1; cy notes e1 2 New
 di reads e1 = di*:Poor/4+cy:New/2$s$),
('nobody deletes another''s note, and no answer tells that there is one',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; 3 hours; cy notes e1 8 Good; ana unnotes cy@e1 = unchanged; ana unnotes none = unchanged
 cy unnotes none = unchanged; ana removes cy c; cy recalls = e1:red:e:Good/8; cy unnotes cy@e1 = done; cy unnotes cy@e1 = unchanged; cy recalls = -; ana reads e1 = -$s$),
('a block either way and withdrawn consent take a note out of every list but the writer''s',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; eve comes e; 3 hours; cy notes e1 8 Good; di notes e1 4 Poor; cy blocks di; di reads e1 = di*:Poor/4
 cy reads e1 = cy*:Good/8; eve reads e1 = cy:Good/8+di:Poor/4; di sees cy@e1 = no; di reports cy@e1 = yes; di guests e going = di+eve; cy guests e going = cy+eve
 di opens e = member:going stay_away+note there 3/0 planned:2 e1:red; cy is withdrawn; eve reads e1 = di:Poor/4; cy reads e1 = cy?*:Good/8; eve sees cy@e1 = no
 eve reports cy@e1 = yes; eve guests e going = cy?+di+eve$s$),
('a note outlasts the profile, and its writer still has it under a new one',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 Good; cy goes; di reads e1 = former:Good/8; cy returns
 cy recalls = e1:red:e:Good/8; cy counts coming = e:none; cy joins c; cy opens e = member:none - nowhere 1/0 planned:2 e1:red; ana makes cy organiser c
 cy makes cy organiser c; cy reads e1 = former*:Good/8; cy notes e1 2 Again = done; cy reads e1 = former*:Good/8+cy*:Again/2; cy unnotes cy@e1.old = done
 cy reads e1 = cy*:Again/2; di reads e1 = cy:Again/2$s$),
('an account that is turned off reads as a former member, and nobody is told that it is',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 Good; cy is off; di reads e1 = former:Good/8; di guests e going = di
 di opens e = member:going stay_away+note there 2/0 planned:2 e1:red; cy recalls = SETUP_ACTOR_DISABLED; cy opens e = visitor - nowhere 2/0 planned:2 e1:red
 cy notes e1 9 Good = SETUP_ACTOR_DISABLED$s$),
('in a closed club notes go on, and after a cancel they are only read',$s$
 crowd c; ana plans e c 2; ana plans f c 2 minutes 1440; ana pours e 1 red; ana pours f 1 red; cy comes e; cy comes f; 5 hours; ana closes c; cy notes e1 8 Good = done
 cy reads e1 = cy*:Good/8; ana reads e1 = cy:Good/8; cy notes f1 8 Good = UNAVAILABLE; cy reads f1 = -; cy opens f = member:going stay_away nowhere 1/0 cancelled:3 f1:red
 cy unnotes cy@e1 = done; ana guests e going = cy$s$),
('one''s own notes are named without a tasting that a moderator hid, and without a page that they hid',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; 3 hours; cy notes e1 8 Good; ned hides e; cy recalls = e1:red:?:Good/8; cy reads e1 = NOT_FOUND
 cy counts coming = -; ned restores e; ned hides c; cy recalls = e1:red:?:Good/8; cy reads e1 = NOT_FOUND; cy sees cy@e1 = yes; ana sees cy@e1 = no; ana reports cy@e1 = no
 ned restores c; ana reports cy@e1 = yes; ned hides red; cy recalls = e1:?:e:Good/8; cy opens e = member:going stay_away+note there 1/0 planned:2 e1:?
 cy reads e1 = cy*:Good/8$s$),
('a tasting is changed until it starts, from the version that was read, and each change is a new one',$s$
 crowd c; ana plans e c 2; cy changes e 1 title X = NOT_ORGANISER; ana changes e 2 title X = STALE; ana changes e 1 = unchanged 1; bo changes e 1 title X = done 2
 ana changes e 1 = STALE; ana changes e 2 = unchanged 2; ana changes e 2 starts -1 = TIME_PAST; ana changes e 2 at 2027-02-30T19:00 = REQUEST_INVALID
 ana changes e 2 zone Europe/Nowhere = REQUEST_INVALID; ana changes e 2 at 2031-03-30T01:30 zone Europe/Lisbon = TIME_UNCLEAR; ana changes e 2 audience club = done 3
 ana changes e 3 about - = done 4; visitor opens e = NOT_FOUND; 3 hours; ana changes e 4 = unchanged 4; ana changes e 4 title Y = UNAVAILABLE
 ana changes e 3 title Y = STALE$s$),
('what is planned has to be still to come',$s$
 crowd c; ana plans e c -1 = TIME_PAST; ana plans e c 0 = TIME_PAST; ana plans e c 1 = done 1; cy plans f c 30 = NOT_ORGANISER; visitor finds c coming = e
 ana plans f c 30 at 2099-12-31T23:30 = done 1; ana plans g c 30 zone Mars/Base = REQUEST_INVALID; ana plans g none 30 = CLUBS_NOT_FOUND; di leaves c
 di plans g c 30 = NOT_ORGANISER; ana saves c private; di plans g c 30 = CLUBS_NOT_FOUND$s$),
('it is cancelled until its end, once, by an organiser',$s$
 crowd c; ana plans e c 2; ana plans f c 2; cy comes e; all forget; cy cancels e = NOT_ORGANISER; 3 hours; bo cancels e = done 2; bo cancels e = unchanged 2
 cy hears = cancelled:e; cy opens e = member:going stay_away nowhere 1/0 cancelled:2 -; 2 hours; ana cancels f = UNAVAILABLE; ana cancels e = unchanged 2
 ana opens e = organiser:none - nowhere 1/0 cancelled:2 -$s$),
('who is going or waits hears of another time or place, and of nothing else',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; eve comes e; ana keeps eve e; all forget; ana changes e 1 title X; ana changes e 2 about Y
 ana changes e 3 audience club; ana changes e 4 blind on; cy hears = -; ana changes e 5 starts 31; cy hears = moved:e; di hears = moved:e; eve hears = -; ana hears = -
 all forget; ana changes e 6 minutes 90; cy hears = moved:e; all forget; ana changes e 7 area Foz; cy hears = moved:e; all forget; ana changes e 8 address -
 cy hears = moved:e; all forget; ana changes e 9 zone Atlantic/Reykjavik; cy hears = moved:e$s$),
('nobody hears of it whose account is off or who isn''t in the club any more',$s$
 crowd c; ana plans e c 2; cy comes e; di comes e; eve comes e; 3 hours; ana removes cy c; di is off; all forget; ana cancels e; di is on; cy hears = -; di hears = -
 eve hears = cancelled:e$s$),
('nor who was put out and is invited again',$s$
 crowd c; ana plans e c 2; cy comes e; di comes e; 3 hours; ana removes cy c; ana admits cy c; all forget; ana cancels e; cy hears = -; di hears = cancelled:e$s$),
('a tasting is reported by who can see it, and for thirty days by who was put out',$s$
 crowd c; ana saves c private; ana plans e c 30; ana admits ned c; ana plans f c 31 audience club; cy reports e = yes; ned reports e = yes; ned reports f = no
 visitor opens e = NOT_FOUND; ana removes cy c; ana removes ned c invited; eve leaves c; cy reports e = yes; cy reports f = yes; ned reports e = yes; ned reports f = no
 eve reports e = no; ned hides f; cy reports f = no; 700 hours; cy reports e = yes; 25 hours; cy reports e = no$s$),
('not by somebody who came back and went of their own will, nor by who only asked, nor under a new profile',$s$
 ana starts c request; ana plans e c 30; ana saves c private; bo reports e = no; ana admits cy c; cy joins c; ana removes cy c; ana admits cy c; cy reports e = yes
 cy joins c; cy leaves c; cy reports e = no; ana admits di c; di joins c; ana removes di c; di reports e = yes; di goes; di returns; di reports e = no$s$),
('a note is reported by who reads it, and for thirty days by who took part until somebody put them out',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; eve comes e; 3 hours; ana notes e1 8 X; cy reports ana@e1 = yes; bo reports ana@e1 = yes
 ana removes cy c; ana keeps di e; eve leaves c; bo makes bo member c; cy reports ana@e1 = yes; di reports ana@e1 = yes; eve reports ana@e1 = no; bo reports ana@e1 = no
 cy sees ana@e1 = no; ned hides e; cy reports ana@e1 = no; di reports ana@e1 = no; ned restores e; 700 hours; cy reports ana@e1 = yes; di reports ana@e1 = yes; 25 hours
 cy reports ana@e1 = no; di reports ana@e1 = no$s$),
('not by somebody who was put out before it started, nor about a covered wine',$s$
 crowd c; ana plans e c 2 blind on; ana pours e 1 red; cy comes e; di comes e; eve comes e; ana removes cy c; ana keeps di e; 3 hours; ana notes e1 8 X; ana shows e e1
 cy reports ana@e1 = no; di reports ana@e1 = no; eve reports ana@e1 = yes; ana plans f c 1 blind on; ana pours f 1 red; eve comes f; 2 hours; ana notes f1 8 X
 ana removes eve c; eve reports ana@f1 = no$s$),
('an organiser who was put out reports what was written, with or without a seat',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; 3 hours; ana notes e1 8 X; bo reports ana@e1 = yes; ana removes bo c organiser; bo reports ana@e1 = yes; bo sees ana@e1 = no$s$),
('nor one who was put out before the start, or who wasn''t going',$s$
 crowd c; ana plans e c 2 seats 1; ana pours e 1 red; cy comes e; di comes e; ana removes bo c organiser; 3 hours; ana notes e1 8 X; ana removes eve c; ana removes cy c
 ana removes di c; bo reports ana@e1 = no; eve reports ana@e1 = no; cy reports ana@e1 = yes; di reports ana@e1 = no; bo reports e = yes; eve reports e = yes$s$),
('with its switch off a tasting takes nothing new, and lets everybody go',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; all switches club_event off; ana plans f c 30 = SAFETY_NOT_OPEN; ana changes e 2 title X = SAFETY_NOT_OPEN
 ana pours e 2 - = SAFETY_NOT_OPEN; ana shows e e1 = SAFETY_NOT_OPEN; di comes e = SAFETY_NOT_OPEN; cy stays e = done none; ana keeps cy e = done; ana lets cy e = done
 cy opens e = member:none come nowhere 0/0 planned:2 e1:red; 3 hours; ana notes e1 8 X = done; all switches club_event on; all switches event_note off
 ana notes e1 9 X = SAFETY_NOT_OPEN; ana unnotes ana@e1 = done; ana cancels e = done 3$s$),
('a suspended person goes, deletes and reads, and adds nothing',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 X; cy is suspended; cy notes e1 9 X = SAFETY_SUSPENDED; cy reads e1 = cy*:X/8
 cy unnotes cy@e1 = done; cy stays e = done none; cy comes e = SAFETY_SUSPENDED; di is withdrawn; di notes e1 9 X = PEOPLE_CONSENT_NEEDED; di reads e1 = -
 di stays e = done none$s$),
('the numbers on a card count who is in the club, and nobody twice',$s$
 crowd c; ana plans e c 2 seats 2; cy comes e; di comes e; eve comes e; cy blocks di; cy opens e = member:going stay_away there 2/1 planned:1 -; 3 hours; ana removes cy c
 visitor opens e = visitor - nowhere 1/1 planned:1 -; ana keeps di e; visitor opens e = visitor - nowhere 0/1 planned:1 -
 eve opens e = member:waiting stay_away nowhere 0/1 planned:1 -$s$),
('one''s own note keeps a tasting in the list, and nobody else''s does',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; eve comes e; 3 hours; cy notes e1 8 X; eve notes e1 8 Y; ana keeps di e; di counts coming = -
 ana keeps cy e; cy counts coming = e:none; cy unnotes cy@e1 = done; cy counts coming = -; eve counts coming = e:going; eve leaves c; eve counts coming = e:none$s$),
('who left and asks again isn''t counted, and isn''t listed',$s$
 ana starts c request; cy joins c; ana admits cy c asked; di joins c; ana admits di c asked; ana plans e c 2; cy comes e; di comes e; 3 hours; cy leaves c
 cy joins c = done; visitor opens e = visitor - nowhere 1/0 planned:1 -; ana guests e going = di*; di guests e going = di$s$),
('nobody is let back into a tasting of a club that closed',$s$
 crowd c; ana plans e c 30; cy comes e; ana keeps cy e; ana closes c; ana lets cy e = UNAVAILABLE; ana keeps di e = UNAVAILABLE
 ana opens e = organiser:none - nowhere 0/0 cancelled:2 -$s$),
('a turn ends with the place too, and one''s seats in another club stay',$s$
 crowd c; crowd d; ana plans e c 30 seats 1; ana plans f d 30 seats 1; bo comes e; cy comes e; cy comes f; di comes f; di comes e; bo comes f; cy leaves c; cy joins c
 cy opens e = member:none come nowhere 1/1 planned:1 -; cy opens f = member:going stay_away there 1/2 planned:1 -; di leaves d; di joins d
 di opens f = member:none come nowhere 1/1 planned:1 -; di opens e = member:waiting stay_away nowhere 1/1 planned:1 -; ana removes bo c organiser
 bo opens f = organiser:waiting stay_away+edit+cancel+wines there 1/1 planned:1 -; di opens e = member:going stay_away there 1/0 planned:1 -; cy leaves d
 bo opens f = organiser:going stay_away+edit+cancel+wines there 1/0 planned:1 -$s$),
('who was put out reports only as somebody who said their age',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; 3 hours; ana notes e1 8 X; ana removes cy c; cy reports e = yes; cy reports ana@e1 = yes; cy is unaged
 cy reports e = no; cy reports ana@e1 = no$s$),
('who asked and was turned down was never in',$s$
 ana starts c request; cy joins c; ana plans e c 30; ana removes cy c asked; cy reports e = yes; ana saves c private; cy reports e = no; cy reports c = no$s$),
('everybody changes their own words',$s$
 crowd c; ana plans e c 2; ana pours e 1 red; cy comes e; di comes e; 3 hours; cy notes e1 8 X = done; di notes e1 6 Y = done; di notes e1 7 Z = done
 cy notes e1 9 W = done; di notes e1 7 Z = unchanged; ana reads e1 = cy:W/9+di:Z/7$s$),
('an organiser who comes hears of it like everybody, and finds what the club alone sees',$s$
 crowd c; ana plans e c 30 audience club; ana plans f c 31; ana pours e 1 - = unchanged 1; bo comes e; ana comes e; all forget; ana changes e 1 starts 40 = done 2
 bo hears = moved:e; ana hears = moved:e; cy hears = -; bo finds c coming = f+e; cy finds c coming = f+e; visitor finds c coming = f$s$),
('who was put out is nobody there, and a suspended organiser keeps nobody out who waits',$s$
 crowd c; ana plans e c 30 seats 1; cy comes e; di comes e; ana removes eve c; eve opens e = none:none - nowhere 1/1 planned:1 -; ana is suspended
 ana keeps di e = SAFETY_SUSPENDED; ana keeps cy e = SAFETY_SUSPENDED; ana keeps bo e = UNAVAILABLE$s$);
-- end of stories
select is(pg_temp.plays(s.story),'',s.name) from s_story s order by s.n;

-- What a command and a query may look like. The port's own shapes say the same of these, in the contract test.
create temporary table s_shape(what text,j jsonb,ok boolean);
-- shapes
insert into s_shape values
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',true),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":"One.\n\nTwo.","audience":"club","blind":true,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":15,"area":"Ribeira","address":"12 Example Street\nSecond floor","seats":1}',true),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2099-12-31T23:59","timeZone":"America/Argentina/Buenos_Aires","minutes":1440,"area":null,"address":null,"seats":500}',true),
 ('command','{"kind":"save_event","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',true),
 ('command','{"kind":"cancel_event","eventId":"f2362000-0000-4000-8000-000000000001"}',true),
 ('command','{"kind":"answer_event","eventId":"f2362000-0000-4000-8000-000000000001","coming":true}',true),
 ('command','{"kind":"answer_event","eventId":"f2362000-0000-4000-8000-000000000001","coming":false}',true),
 ('command','{"kind":"keep_out","eventId":"f2362000-0000-4000-8000-000000000001","memberId":"f2362000-0000-4000-8000-000000000003","out":true}',true),
 ('command','{"kind":"keep_out","eventId":"f2362000-0000-4000-8000-000000000001","memberId":"f2362000-0000-4000-8000-000000000003","out":false}',true),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[]}',true),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"pourId":"f2362000-0000-4000-8000-000000000004"},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":"f2362000-0000-4000-8000-000000000006"}}]}',true),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}}]}',true),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":["f2362000-0000-4000-8000-000000000004"]}',true),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":["f2362000-0000-4000-8000-000000000004","f2362000-0000-4000-8000-000000000006"]}',true),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":["f2369000-0000-4000-8000-000000000000","f2369000-0000-4000-8000-000000000001","f2369000-0000-4000-8000-000000000002","f2369000-0000-4000-8000-000000000003","f2369000-0000-4000-8000-000000000004","f2369000-0000-4000-8000-000000000005","f2369000-0000-4000-8000-000000000006","f2369000-0000-4000-8000-000000000007","f2369000-0000-4000-8000-000000000008","f2369000-0000-4000-8000-000000000009","f2369000-0000-4000-8000-000000000010","f2369000-0000-4000-8000-000000000011","f2369000-0000-4000-8000-000000000012","f2369000-0000-4000-8000-000000000013","f2369000-0000-4000-8000-000000000014","f2369000-0000-4000-8000-000000000015","f2369000-0000-4000-8000-000000000016","f2369000-0000-4000-8000-000000000017","f2369000-0000-4000-8000-000000000018","f2369000-0000-4000-8000-000000000019","f2369000-0000-4000-8000-000000000020","f2369000-0000-4000-8000-000000000021","f2369000-0000-4000-8000-000000000022","f2369000-0000-4000-8000-000000000023","f2369000-0000-4000-8000-000000000024","f2369000-0000-4000-8000-000000000025","f2369000-0000-4000-8000-000000000026","f2369000-0000-4000-8000-000000000027","f2369000-0000-4000-8000-000000000028","f2369000-0000-4000-8000-000000000029","f2369000-0000-4000-8000-000000000030","f2369000-0000-4000-8000-000000000031","f2369000-0000-4000-8000-000000000032","f2369000-0000-4000-8000-000000000033","f2369000-0000-4000-8000-000000000034","f2369000-0000-4000-8000-000000000035","f2369000-0000-4000-8000-000000000036","f2369000-0000-4000-8000-000000000037","f2369000-0000-4000-8000-000000000038","f2369000-0000-4000-8000-000000000039"]}',true),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"Good","halfStars":8}',true),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":null,"halfStars":2}',true),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"One.\nTwo.","halfStars":null}',true),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":10}',true),
 ('command','{"kind":"delete_note","noteId":"f2362000-0000-4000-8000-000000000007"}',true),
 ('query','{"view":"event","eventId":"f2362000-0000-4000-8000-000000000001"}',true),
 ('query','{"view":"club_events","clubId":"f2362000-0000-4000-8000-000000000002","when":"coming"}',true),
 ('query','{"view":"club_events","clubId":"f2362000-0000-4000-8000-000000000002","when":"past"}',true),
 ('query','{"view":"my_events","when":"coming"}',true),
 ('query','{"view":"wine_events","wine":"f2362000-0000-4000-8000-000000000005"}',true),
 ('query','{"view":"wine_events","wine":"f2362000-0000-4000-8000-000000000005","edition":"f2362000-0000-4000-8000-000000000006"}',true),
 ('query','{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001","list":"going"}',true),
 ('query','{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001","list":"waiting"}',true),
 ('query','{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001","list":"kept_out"}',true),
 ('query','{"view":"notes","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004"}',true),
 ('query','{"view":"my_notes"}',true),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":null,"about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Two\nlines","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":"","audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":7,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":"Two\nlines","address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":"","seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":"A\u0007B","seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"members","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":null,"blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":"on","startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":null,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01 19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T24:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"1999-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2100-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-13-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-32T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":null,"timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":null,"minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"UTC","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Etc/GMT+1","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Ab/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":14,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":1441,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":"120","area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":90.5,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":null,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":0}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":501}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":"2"}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":2.5}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"seats":null}',false),
 ('command','{"kind":"plan_event","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"somewhere","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"plan_event","clubId":"f2362000-0000-4000-8000-000000000002","eventId":"f2362000-0000-4000-8000-000000000001","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"save_event","eventId":"f2362000-0000-4000-8000-000000000001","title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"save_event","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":0,"title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"save_event","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"title":"Tasting E","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null}',false),
 ('command','{"kind":"save_event","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"title":" ","about":null,"audience":"everyone","blind":false,"startsLocal":"2031-06-01T19:00","timeZone":"Europe/Lisbon","minutes":120,"area":null,"address":null,"seats":null}',false),
 ('command','{"kind":"cancel_event","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1}',false),
 ('command','{"kind":"cancel_event"}',false),
 ('command','{"kind":"cancel_event","eventId":null}',false),
 ('command','{"kind":"end_event","eventId":"f2362000-0000-4000-8000-000000000001"}',false),
 ('command','{"kind":"answer_event","eventId":"f2362000-0000-4000-8000-000000000001","coming":"yes"}',false),
 ('command','{"kind":"answer_event","eventId":"f2362000-0000-4000-8000-000000000001"}',false),
 ('command','{"kind":"answer_event","eventId":"f2362000-0000-4000-8000-000000000001","coming":null}',false),
 ('command','{"kind":"keep_out","eventId":"f2362000-0000-4000-8000-000000000001","memberId":"f2362000-0000-4000-8000-000000000003"}',false),
 ('command','{"kind":"keep_out","eventId":"f2362000-0000-4000-8000-000000000001","memberId":"bo","out":true}',false),
 ('command','{"kind":"keep_out","eventId":"f2362000-0000-4000-8000-000000000001","memberId":"f2362000-0000-4000-8000-000000000003","out":"true"}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"pourId":"f2362000-0000-4000-8000-000000000004"},{"pourId":"f2362000-0000-4000-8000-000000000004"}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"pourId":null}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"pourId":"f2362000-0000-4000-8000-000000000004","wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005"}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":null,"editionId":null}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":"x"}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":"x","editionId":null}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":["x"]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[null]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":[{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}},{"wine":{"wineId":"f2362000-0000-4000-8000-000000000005","editionId":null}}]}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1,"wines":null}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","expectedVersion":1}',false),
 ('command','{"kind":"save_wines","eventId":"f2362000-0000-4000-8000-000000000001","wines":[]}',false),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":["f2369000-0000-4000-8000-000000000000","f2369000-0000-4000-8000-000000000001","f2369000-0000-4000-8000-000000000002","f2369000-0000-4000-8000-000000000003","f2369000-0000-4000-8000-000000000004","f2369000-0000-4000-8000-000000000005","f2369000-0000-4000-8000-000000000006","f2369000-0000-4000-8000-000000000007","f2369000-0000-4000-8000-000000000008","f2369000-0000-4000-8000-000000000009","f2369000-0000-4000-8000-000000000010","f2369000-0000-4000-8000-000000000011","f2369000-0000-4000-8000-000000000012","f2369000-0000-4000-8000-000000000013","f2369000-0000-4000-8000-000000000014","f2369000-0000-4000-8000-000000000015","f2369000-0000-4000-8000-000000000016","f2369000-0000-4000-8000-000000000017","f2369000-0000-4000-8000-000000000018","f2369000-0000-4000-8000-000000000019","f2369000-0000-4000-8000-000000000020","f2369000-0000-4000-8000-000000000021","f2369000-0000-4000-8000-000000000022","f2369000-0000-4000-8000-000000000023","f2369000-0000-4000-8000-000000000024","f2369000-0000-4000-8000-000000000025","f2369000-0000-4000-8000-000000000026","f2369000-0000-4000-8000-000000000027","f2369000-0000-4000-8000-000000000028","f2369000-0000-4000-8000-000000000029","f2369000-0000-4000-8000-000000000030","f2369000-0000-4000-8000-000000000031","f2369000-0000-4000-8000-000000000032","f2369000-0000-4000-8000-000000000033","f2369000-0000-4000-8000-000000000034","f2369000-0000-4000-8000-000000000035","f2369000-0000-4000-8000-000000000036","f2369000-0000-4000-8000-000000000037","f2369000-0000-4000-8000-000000000038","f2369000-0000-4000-8000-000000000039","f2369000-0000-4000-8000-000000000040"]}',false),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":[]}',false),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":["f2362000-0000-4000-8000-000000000004","f2362000-0000-4000-8000-000000000004"]}',false),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":[7]}',false),
 ('command','{"kind":"show_wines","eventId":"f2362000-0000-4000-8000-000000000001","pourIds":"f2362000-0000-4000-8000-000000000004"}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":null,"halfStars":null}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"","halfStars":8}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":1}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":11}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":"8"}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":7.5}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":7,"halfStars":8}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"Good"}',false),
 ('command','{"kind":"save_note","pourId":"f2362000-0000-4000-8000-000000000004","words":"Good","halfStars":8}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000004","words":"Good","halfStars":8,"noteId":"f2362000-0000-4000-8000-000000000007"}',false),
 ('command','{"kind":"save_note","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"x","words":"x","halfStars":8}',false),
 ('command','{"kind":"save_note","eventId":"x","pourId":"f2362000-0000-4000-8000-000000000004","words":"x","halfStars":8}',false),
 ('command','{"kind":"delete_note","noteId":"f2362000-0000-4000-8000-000000000007","eventId":"f2362000-0000-4000-8000-000000000001"}',false),
 ('command','{"kind":"delete_note","noteId":"x"}',false),
 ('command','{"kind":"delete_note"}',false),
 ('query','{"view":"event"}',false),
 ('query','{"view":"event","eventId":"f2362000-0000-4000-8000-000000000001","after":"x"}',false),
 ('query','{"view":"club_events","clubId":"f2362000-0000-4000-8000-000000000002"}',false),
 ('query','{"view":"club_events","clubId":"f2362000-0000-4000-8000-000000000002","when":"now"}',false),
 ('query','{"view":"club_events","when":"past"}',false),
 ('query','{"view":"my_events"}',false),
 ('query','{"view":"my_events","when":null}',false),
 ('query','{"view":"my_events","when":"past","clubId":"f2362000-0000-4000-8000-000000000002"}',false),
 ('query','{"view":"wine_events","edition":"f2362000-0000-4000-8000-000000000006"}',false),
 ('query','{"view":"wine_events","wine":"f2362000-0000-4000-8000-000000000005","edition":null}',false),
 ('query','{"view":"wine_events","wine":"red"}',false),
 ('query','{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001","list":"none"}',false),
 ('query','{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001"}',false),
 ('query','{"view":"guests","list":"going"}',false),
 ('query','{"view":"notes","pourId":"f2362000-0000-4000-8000-000000000004"}',false),
 ('query','{"view":"notes","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"x"}',false),
 ('query','{"view":"notes","eventId":"x","pourId":"f2362000-0000-4000-8000-000000000004"}',false),
 ('query','{"view":"club_events","clubId":"x","when":"past"}',false),
 ('query','{"view":"event","eventId":"x"}',false),
 ('query','{"view":"guests","eventId":"x","list":"going"}',false),
 ('query','{"view":"notes","eventId":"f2362000-0000-4000-8000-000000000001"}',false),
 ('query','{"view":"my_notes","when":"past"}',false),
 ('query','{"view":"my_notes","after":7}',false),
 ('query','{"view":"rooms"}',false);
-- end of shapes
select is(case what when 'command' then member_internal.event_command_ok(j) else member_internal.event_query_ok(j,array['event','club_events','my_events','wine_events','guests','notes','my_notes']) end,ok,what||case when ok then ', taken: ' else ', refused: ' end||j) from s_shape;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
create function pg_temp.writes(who text,c jsonb,k uuid default pg_temp.key()) returns text language plpgsql as $$
begin return pg_temp.run(who,c,k)-array['operationKey','version','kind','eventId','memberId','pourId','noteId'];exception when others then return sqlstate||' '||sqlerrm;end $$;
select is(pg_temp.writes('ana',c::jsonb),'22023 EVENTS_REQUEST_INVALID',w) from (values('[]','a list is no command'),('"x"','nor is a word'),('{"kind":"cancel_event"}','nor one that lacks its tasting')) v(c,w);
select is(pg_temp.said(q),'22023 EVENTS_REQUEST_INVALID',w) from (values('select public.write_club_event(null,''{"kind":"cancel_event","eventId":"f2362000-0000-4000-8000-000000000001"}'')','no key'),('select public.write_club_event(pg_temp.key(),null)','no command'),
 ('select public.public_club_events(null)','no query'),('select public.public_club_events(''{"view":"my_events","when":"past"}'')','a visitor comes to none'),('select public.public_club_events(''{"view":"my_notes"}'')','wrote no note'),
 ('select public.public_club_events(''{"view":"guests","eventId":"f2362000-0000-4000-8000-000000000001","list":"going"}'')','isn''t told who comes'),
 ('select public.public_club_events(''{"view":"notes","eventId":"f2362000-0000-4000-8000-000000000001","pourId":"f2362000-0000-4000-8000-000000000001"}'')','nor what they wrote')) v(q,w);
select pg_temp.as_who('ana');
select is(pg_temp.said(format('select public.read_club_events(%L)',q)),'22023 EVENTS_REQUEST_INVALID','a member is asked for the same care: '||coalesce(q,'nothing')) from unnest(array[null,'[]','{"view":"rooms"}','{"view":"my_notes","after":"x"}']) q;

-- When a tasting is. The contract test asks `eventTimeOf` the same.
create temporary table s_time(local text,zone text,minutes integer,starts text,ends text);
-- times
insert into s_time values
 ('2031-06-01T19:00','Europe/Lisbon',120,'2031-06-01T18:00:00.000000Z','2031-06-01T21:00'),
 ('2031-03-30T00:59','Europe/Lisbon',60,'2031-03-30T00:59:00.000000Z','2031-03-30T02:59'),
 ('2031-03-30T01:00','Europe/Lisbon',60,null,null),
 ('2031-03-30T01:59','Europe/Lisbon',60,null,null),
 ('2031-03-30T02:00','Europe/Lisbon',60,'2031-03-30T01:00:00.000000Z','2031-03-30T03:00'),
 ('2031-10-26T00:59','Europe/Lisbon',90,'2031-10-25T23:59:00.000000Z','2031-10-26T01:29'),
 ('2031-10-26T01:00','Europe/Lisbon',60,null,null),
 ('2031-10-26T01:59','Europe/Lisbon',60,null,null),
 ('2031-10-26T02:00','Europe/Lisbon',60,'2031-10-26T02:00:00.000000Z','2031-10-26T03:00'),
 ('2031-04-06T01:45','Australia/Lord_Howe',60,null,null),
 ('2031-04-06T02:00','Australia/Lord_Howe',60,'2031-04-05T15:30:00.000000Z','2031-04-06T03:00'),
 ('2031-10-05T02:15','Australia/Lord_Howe',60,null,null),
 ('2031-10-05T02:30','Australia/Lord_Howe',60,'2031-10-04T15:30:00.000000Z','2031-10-05T03:30'),
 ('2031-06-01T19:00','Asia/Kathmandu',1440,'2031-06-01T13:15:00.000000Z','2031-06-02T19:00'),
 ('2031-06-01T00:15','Pacific/Kiritimati',15,'2031-05-31T10:15:00.000000Z','2031-06-01T00:30'),
 ('2011-12-30T12:00','Pacific/Apia',60,null,null),
 ('2031-03-09T02:30','America/New_York',60,null,null),
 ('2031-11-02T01:30','America/New_York',60,null,null),
 ('2031-11-02T02:00','America/New_York',60,'2031-11-02T07:00:00.000000Z','2031-11-02T03:00'),
 ('2031-04-06T02:30','Pacific/Auckland',60,null,null),
 ('2031-09-28T02:30','Pacific/Auckland',60,null,null),
 ('2099-12-31T23:30','America/New_York',60,'2100-01-01T04:30:00.000000Z','2100-01-01T00:30');
-- end of times
select is((select pg_temp.said(format('select member_internal.event_start(%L,%L)',t.local,t.zone))),case when t.starts is null then 'PT409 EVENTS_TIME_UNCLEAR' else 'ok' end,t.local||' in '||t.zone||case when t.starts is null then ' is no moment, or two' else ' is a moment' end) from s_time t;
select is(member_internal.event_time(jsonb_populate_record(null::public.club_events,jsonb_build_object('starts_at',s.at,'ends_at',s.at+t.minutes*interval '1 minute','starts_local',t.local,'time_zone',t.zone))),
 jsonb_build_object('startsAt',t.starts,'startsLocal',t.local,'timeZone',t.zone,'endsAt',member_internal.moment(s.at+t.minutes*interval '1 minute'),'endsLocal',t.ends),'from when to when: '||t.local||' in '||t.zone)
 from s_time t cross join lateral (select case when t.starts is not null then member_internal.event_start(t.local,t.zone) end at) s where t.starts is not null;
select is(pg_temp.said(format('select member_internal.event_start(%L,%L)',l,z)),'22023 EVENTS_REQUEST_INVALID',w) from (values('2031-02-29T19:00','Europe/Lisbon','a day that isn''t there'),('2031-06-01T19:00','Mars/Base','a place without a clock'),('2031-06-01T19:00','+02','an offset is no place')) v(l,z,w);

-- Who may call what.
select is((select string_agg(r||' '||p.proname,', ' order by r,p.proname) from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r where p.pronamespace='public'::regnamespace
 and p.proname in ('write_club_event','read_club_events','public_club_events','write_club') and has_function_privilege(r,p.oid,'execute')),'authenticated read_club_events, authenticated write_club, authenticated write_club_event, service_role public_club_events','one role for each function');
create temporary table s_inner as select p.oid,p.proname,p.proconfig,p.prosecdef,p.provolatile from pg_proc p where p.pronamespace='member_internal'::regnamespace
 and p.proname = any('{refuse_event,event_start,event_standing,note_opens,event_now,event_guests,give_seats,uncover_wines,call_off,settle_events,end_club_seats,event_command_ok,event_query_ok,act_on_event,event_time,event_card,events_view,lock_item,give_notices,item_facts,can_see,could_open,is_party}'::text[]);
select is((select count(*)::integer from s_inner),23,'the inner functions');
select is((select string_agg(proname||':'||r,' ') from s_inner cross join unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,oid,'execute')),null,'nobody calls them');
select is((select string_agg(proname,' ' order by proname) from s_inner where not prosecdef),'event_command_ok event_query_ok event_time refuse_event','each as its owner, but for those that touch no table');
select is((select string_agg(proname,' ') from s_inner where proconfig is distinct from array['search_path=""']),null,'and with no path');
select is((select string_agg(proname,' ' order by proname) from s_inner where provolatile='v'),'act_on_event call_off end_club_seats event_now give_notices give_seats lock_item settle_events uncover_wines','the others only read');
select is((select string_agg(r||' '||t||' '||p,', ') from unnest(array['anon','authenticated','service_role']) r,unnest(array['club_events','event_rsvps','event_wines','event_notes']) t,unnest(array['select','insert','update','delete','truncate','references','trigger']) p
 where has_table_privilege(r,'public.'||t,p)),null,'nobody reads or writes the tables');
select is((select count(*)::integer from pg_class where relnamespace='public'::regnamespace and relname in ('club_events','event_rsvps','event_wines','event_notes') and relrowsecurity),4,'row security is on');
select is((select string_agg(a.action||' '||a.hourly,', ' order by a.action) from public.write_allowances a where a.action in ('plan_event','answer_event','event_note')),'answer_event 60, event_note 200, plan_event 60','how often in an hour');

-- The answers, whole. The same key gives the first one again.
create function pg_temp.does(p text) returns void language plpgsql as $$ declare l record;said text;begin
 for l in select * from pg_temp.lines(p) order by n loop delete from member_internal.allowance_uses where true;said:=pg_temp.step(l.line);if said ~ '^[A-Z_]+$' then raise exception '%: %',l.line,said;end if;end loop;end $$;
create function pg_temp.at(p text) returns public.club_events language sql as $$ select e.* from public.club_events e where e.event_id=pg_temp.id(p) $$;
select pg_temp.does('crowd q;ana plans qe q 30 seats 1;ana plans qs q 2;ana pours qe 1 red/old+white');
create temporary table s_first as select pg_temp.key() k,pg_temp.key() k2;
select is(pg_temp.run('cy',jsonb_build_object('kind','answer_event','eventId',pg_temp.id('qe'),'coming',true),k),jsonb_build_object('version',1,'operationKey',k,'kind','answer_event','eventId',pg_temp.id('qe'),'seat','going','outcome','done','replayed',false),'who comes, and where') from s_first;
select pg_temp.does('cy stays qe;cy is suspended');
select is(pg_temp.writes('cy',jsonb_build_object('kind','answer_event','eventId',pg_temp.id('qe'),'coming',true),k),'{"seat": "going", "outcome": "done", "replayed": true}','the same key gives the same answer, before anybody asks whether the person may act') from s_first;
select is((select count(*)::integer from public.event_rsvps r where r.event_id=pg_temp.id('qe')),0,'and does nothing');
select is(pg_temp.writes('cy',jsonb_build_object('kind','answer_event','eventId',pg_temp.id('qe'),'coming',false),k),'23505 EVENTS_KEY_CONFLICT','it is taken for another command') from s_first;
select is(pg_temp.writes('di',jsonb_build_object('kind','answer_event','eventId',pg_temp.id('qe'),'coming',true),k),'{"seat": "going", "outcome": "done", "replayed": false}','and free for another person') from s_first;
select pg_temp.does('cy is free;eve comes qe');
select is(pg_temp.run('ana',jsonb_build_object('kind','keep_out','eventId',pg_temp.id('qe'),'memberId',pg_temp.id('cy'),'out',true))-'operationKey',jsonb_build_object('version',1,'kind','keep_out','eventId',pg_temp.id('qe'),'memberId',pg_temp.id('cy'),'out',true,'outcome','done','replayed',false),'an answer about somebody else names them');
select is(pg_temp.run('ana',jsonb_build_object('kind','show_wines','eventId',pg_temp.id('qe'),'pourIds',jsonb_build_array(pg_temp.id('qe1'))))-'operationKey',jsonb_build_object('version',1,'kind','show_wines','eventId',pg_temp.id('qe'),'eventVersion',2,'outcome','unchanged','replayed',false),'one about a tasting says which version it is now');
create function pg_temp.card(p text,c text,p_going integer,p_waiting integer) returns jsonb language sql as $$
 select jsonb_build_object('eventId',e.event_id,'clubId',e.club_id,'clubName',initcap('club '||c),'title','Tasting '||p,'state','planned','time',member_internal.event_time(e),'audience','everyone','area','Ribeira','seats',e.seats,'going',p_going,'waiting',p_waiting) from pg_temp.at(p) e $$;
create function pg_temp.named(p text,p_year integer) returns jsonb language sql as $$ select jsonb_build_object('wineId',pg_temp.id(p),'editionId',case when p_year is not null then pg_temp.id('old') end,'producer','Suite 0236','name',p,'vintage',p_year,'style','red') $$;
select is(pg_temp.view('di',jsonb_build_object('view','event','eventId',pg_temp.id('qe'))),pg_temp.card('qe','q',1,1)||jsonb_build_object('about','Bring a glass.','blind',false,'eventVersion',2,'address','12 Example Street','wines',
 (select jsonb_agg(jsonb_build_object('pourId',w.pour_id,'shownAt',member_internal.moment(w.shown_at),'wine',case w.position when 1 then pg_temp.named('red',2007) else pg_temp.named('white',null) end) order by w.position) from public.event_wines w where w.event_id=pg_temp.id('qe')),
 'me',jsonb_build_object('memberId',pg_temp.id('di'),'place','member','seat','going','since',(select member_internal.moment(r.since) from public.event_rsvps r where r.event_id=pg_temp.id('qe') and r.seat='going'),'can','["stay_away"]'::jsonb)),'the page of a tasting');
select is(pg_temp.view('visitor',jsonb_build_object('view','event','eventId',pg_temp.id('qe')))->'me','null'::jsonb,'a visitor has no seat');
select is(pg_temp.view('cy',jsonb_build_object('view','event','eventId',pg_temp.id('qe')))->'me',jsonb_build_object('memberId',pg_temp.id('cy'),'place','member','seat','none','since',null,'can','[]'::jsonb),'nor has somebody who is kept out, and nothing tells them why');
select is(pg_temp.view('visitor',jsonb_build_object('view','club_events','clubId',pg_temp.id('q'),'when','coming')),jsonb_build_object('next',null,'rows',jsonb_build_array(pg_temp.card('qs','q',0,0),pg_temp.card('qe','q',1,1))),'the tastings of a club');
select is(pg_temp.view('eve','{"view":"my_events","when":"coming"}'),jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('event',pg_temp.card('qe','q',1,1),'seat','waiting'))),'and one''s own');
select is(pg_temp.view('eve',jsonb_build_object('view','event','eventId',pg_temp.id('qe')))#>'{me,since}',(select to_jsonb(member_internal.moment(r.since)) from public.event_rsvps r where r.event_id=pg_temp.id('qe') and r.actor_id=pg_temp.actor('eve')),'since when somebody waits');
select is(pg_temp.view('visitor',jsonb_build_object('view','wine_events','wine',pg_temp.id('red'))),(select jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('event',pg_temp.card('qe','q',1,1),'pourId',w.pour_id,'shownAt',member_internal.moment(w.shown_at),'wine',pg_temp.named('red',2007)))) from public.event_wines w where w.pour_id=pg_temp.id('qe1')),'where a wine was poured');
select is(pg_temp.view('ana',jsonb_build_object('view','guests','eventId',pg_temp.id('qe'),'list','waiting')),(select jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('person',member_internal.person(r.member_id),'since',member_internal.moment(r.since),'canChange',true))) from public.event_rsvps r where r.event_id=pg_temp.id('qe') and r.seat='waiting'),'who waits, and since when');
select pg_temp.does('cy comes qs;ana pours qs 1 red;3 hours');
select is(pg_temp.run('cy',jsonb_build_object('kind','save_note','eventId',pg_temp.id('qs'),'pourId',pg_temp.id('qs1'),'words','Good','halfStars',9),k2)-'noteId',jsonb_build_object('version',1,'operationKey',k2,'kind','save_note','eventId',pg_temp.id('qs'),'pourId',pg_temp.id('qs1'),'outcome','done','replayed',false),'a note, of which wine') from s_first;
insert into s_id(name,id) select 'cy@qs1',n.note_id from public.event_notes n where n.event_id=pg_temp.id('qs');
select is(pg_temp.view('ana',jsonb_build_object('view','notes','eventId',pg_temp.id('qs'),'pourId',pg_temp.id('qs1'))),(select jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('noteId',n.note_id,'words','Good','halfStars',9,'writtenAt',member_internal.moment(n.written_at),'person',member_internal.person(pg_temp.id('cy')),'mine',false))) from public.event_notes n where n.note_id=pg_temp.id('cy@qs1')),'what people noted');
select is(pg_temp.view('cy','{"view":"my_notes"}'),(select jsonb_build_object('next',null,'rows',jsonb_build_array(jsonb_build_object('noteId',n.note_id,'words','Good','halfStars',9,'writtenAt',member_internal.moment(n.written_at),'eventId',n.event_id,'title','Tasting qs','time',member_internal.event_time(pg_temp.at('qs')),'pourId',n.pour_id,'wine',pg_temp.named('red',null)))) from public.event_notes n where n.note_id=pg_temp.id('cy@qs1')),'and one''s own');
select is(pg_temp.run('cy',jsonb_build_object('kind','delete_note','noteId',pg_temp.id('cy@qs1')))-'operationKey',jsonb_build_object('version',1,'kind','delete_note','noteId',pg_temp.id('cy@qs1'),'outcome','done','replayed',false),'a note that goes');
select is((select (n.words is null and n.half_stars is null and n.pour_id is null and n.deleted_at is not null and n.actor_id=pg_temp.actor('cy')) from public.event_notes n where n.note_id=pg_temp.id('cy@qs1')),true,'leaves only who wrote it, and at which tasting');
select is(pg_temp.run('cy',jsonb_build_object('kind','save_note','eventId',pg_temp.id('qs'),'pourId',pg_temp.id('qs1'),'words','Good','halfStars',9),k2)->>'noteId',pg_temp.id('cy@qs1')::text,'and the first key still names it') from s_first;
select pg_temp.as_who('ana');
select is((select public.read_club_events('{"view":"my_notes"}')-'body'),(select jsonb_build_object('version',1,'view','my_notes','accountId',w.account) from s_who w where w.name='ana'),'around it, whose page it is');
select is((select public.public_club_events(jsonb_build_object('view','event','eventId',pg_temp.id('qe')))-'body'),'{"version":1,"view":"event","accountId":null}','and nobody''s in what the server asks for');

-- What one may do in an hour. A refused command uses nothing, and neither does what takes something back.
delete from member_internal.allowance_uses;
create function pg_temp.used() returns text language sql volatile as $$ select string_agg(x.action||' '||x.n,', ' order by x.action) from (select u.action,count(*) n from member_internal.allowance_uses u group by u.action) x $$;
create function pg_temp.tries(p text) returns text language plpgsql as $$ begin return pg_temp.step(p);exception when others then return sqlerrm;end $$;
select is(pg_temp.tries(l),want,l) from (values('cy changes qe 2 title X','EVENTS_NOT_ORGANISER'),('visitor comes qe','SETUP_AUTH_REQUIRED'),('ana comes none','EVENTS_NOT_FOUND'),('ana changes qe 9 title X','EVENTS_STALE'),('cy comes qe','EVENTS_UNAVAILABLE')) v(l,want);
select is(pg_temp.used(),null,'a refusal uses nothing');
select pg_temp.step('ana plans '||n||' q 30') from unnest(array['a1','a2']) n;
select pg_temp.step('ana changes qe 2 title X'),pg_temp.step('ana changes qe 3'),pg_temp.step('ana pours qe 3 qe1'),pg_temp.step('ana shows qe qe1');
select is(pg_temp.used(),'plan_event 6','planning, changing and pouring count together, also where nothing changes');
select pg_temp.step('ana comes qe'),pg_temp.step('ana stays qe'),pg_temp.step('ana lets cy qe'),pg_temp.step('ana keeps cy qe'),pg_temp.step('ana cancels a1'),pg_temp.step('ana notes qs1 8 X'),pg_temp.step('ana unnotes ana@qs1');
select is(pg_temp.used(),'answer_event 1, event_note 1, plan_event 6','a yes and a note have their own');
select count(pg_temp.step('ana comes '||case n%2 when 0 then 'qe' else 'a2' end)) from generate_series(1,59) n;
select is(pg_temp.tries('ana comes qe'),'SAFETY_SLOW_DOWN','sixty times yes, and no more');
select is(pg_temp.tries('ana stays qe'),'done none','but a no');

-- Nothing that is kept or told holds the address. Only the tasting does.
select pg_temp.does('ana changes qe 4 address 77-Hidden-Lane;cy reports qe');
create function pg_temp.report(who text,p text) returns text language plpgsql as $$ begin perform pg_temp.as_who(who);return public.report_content(pg_temp.key(),pg_temp.kind(pg_temp.id(p)),pg_temp.id(p),'spam',null)->>'outcome';exception when others then return sqlstate||' '||sqlerrm;end $$;
select is(pg_temp.report('eve','qe')||', '||pg_temp.report('eve','qe'),'done, unchanged','anybody reports a tasting, once');
select is((select r.item_text||' '||r.shared||' '||(r.author_member_id=pg_temp.id('ana')) from public.content_reports r where r.kind='club_event' and r.item_id=pg_temp.id('qe')),E'X\nRibeira\nBring a glass. true true','the report keeps its title, area and words');
select is((select count(*)::integer from member_internal.requests r where r::text like '%Hidden%')+(select count(*)::integer from public.content_reports r where r::text like '%Hidden%')+(select count(*)::integer from public.notices n where n::text like '%Hidden%'),0,'and nothing holds the address');
select is((select count(*)::integer from public.club_events e where e::text like '%Hidden%'),1,'but the tasting');
select is(member_internal.can_see(pg_temp.actor('ana'),k,gen_random_uuid())::text||' '||member_internal.could_open(pg_temp.actor('ana'),k,gen_random_uuid()),'false false','nobody sees a '||k||' that isn''t there') from unnest('{club_event,event_note}'::text[]) k;

-- Whose words they are, and who can't judge them.
select is((select to_jsonb(f)-'made_at' from member_internal.item_facts('club_event',pg_temp.id('qe')) f),jsonb_build_object('author_member_id',pg_temp.id('ana'),'author_actor_id',pg_temp.actor('ana'),'shared',true,'deleted',false,'words',E'X\nRibeira\nBring a glass.','photos','[]'::jsonb),'a tasting is shared');
select is((select f.made_at from member_internal.item_facts('club_event',pg_temp.id('qe')) f),(pg_temp.at('qe')).planned_at,'from when it was planned');
select pg_temp.does('bo changes qe 5 seats 3');
select is((select f.author_member_id from member_internal.item_facts('club_event',pg_temp.id('qe')) f),pg_temp.id('ana'),'whoever changes the seats, the time or who may see it wrote none of its words');
select pg_temp.does('bo changes qe 6 area Foz');
select is((select f.author_member_id from member_internal.item_facts('club_event',pg_temp.id('qe')) f),pg_temp.id('bo'),'whoever changes the area did');
select pg_temp.does('cy notes qs1 8 Fine;di comes a2');
select is((select to_jsonb(f)-'made_at' from member_internal.item_facts('event_note',pg_temp.id('cy@qs1')) f),jsonb_build_object('author_member_id',pg_temp.id('cy'),'author_actor_id',pg_temp.actor('cy'),'shared',false,'deleted',false,'words','Fine','photos','[]'::jsonb),'a note is its writer''s');
select is((select f.deleted||' '||f.words||'.' from member_internal.item_facts('event_note',pg_temp.id('ana@qs1')) f),'true .','one that was deleted has no words');
select is((select count(*)::integer from member_internal.item_facts('club_event',pg_temp.id('cy@qs1')))+(select count(*)::integer from member_internal.item_facts('event_note',pg_temp.id('qe')))+(select count(*)::integer from member_internal.item_facts('club',pg_temp.id('qe'))),0,'nothing under another kind');
create function pg_temp.party(who text,p text) returns boolean language sql as $$ select member_internal.is_party(pg_temp.actor(who),pg_temp.kind(pg_temp.id(p)),pg_temp.id(p)) $$;
select is(pg_temp.list(array(select w from unnest('{ana,bo,cy,di,eve,ned}'::text[]) w where pg_temp.party(w,i))),'ana+bo+cy+di+eve','everybody in the club is party to '||i) from unnest('{qe,cy@qs1,ana@qs1}'::text[]) i;
select pg_temp.does('eve leaves q');
select is(pg_temp.party('eve','qe')::text||' '||pg_temp.party('ned','qe'),'true false','also for a while after they left, and nobody else for that');
select pg_temp.does('ned joins q;ned leaves q');
select is(pg_temp.party('ned','qe')::text||' '||pg_temp.party('ned','cy@qs1')||' '||pg_temp.party('ned','none'),'true true false','whoever came and went too');
create function pg_temp.party_if(q text,who text,p text) returns text language plpgsql as $$ declare t text;begin
 begin set local session_replication_role=replica;execute q;set local session_replication_role=origin;t:=pg_temp.party(who,p);raise exception 'undone';exception when raise_exception then return t;end;end $$;
select is(pg_temp.party_if(format('update public.club_endings set place=''organiser'' where actor_id=%L',pg_temp.actor('ned')),'ned','qe'),'true','as an organiser too');
select is(pg_temp.party_if(format(q,pg_temp.actor(who)),who,p),want,who||', '||p||': '||n) from (values('delete from public.club_members where actor_id=%L','cy','cy@qs1','true','the writer of a note stays one'),('delete from public.club_members where actor_id=%L','cy','qe','false','of that alone'),
 ('delete from public.club_members where actor_id=%L','bo','qe','true','and so does who wrote the words of the tasting'),('update public.club_members set place=''invited'' where actor_id=%L','di','qe','false','an invite is no place'),
 ('update public.club_endings set place=''invited'' where actor_id=%L','ned','qe','false','nor was one that ended'),('update public.club_endings set came_back=true where actor_id=%L','ned','qe','false','and who came back counts by what came after')) v(q,who,p,want,n);
update public.club_endings set ended_at=ended_at-interval '31 days';
select is(pg_temp.party('ned','qe')::text||' '||pg_temp.party('ned','cy@qs1')||' '||pg_temp.party('eve','qe'),'false false false','and no longer');
select is(pg_temp.party_if(format($q$insert into public.content_reports(kind,item_id,number,reporter_actor_id,author_actor_id,author_member_id,shared,reason,item_text,photos,photo_ids,digest)
 values('club_event',%L,7,%L,%L,%L,true,'spam','x','[]','{}',repeat('0',64))$q$,pg_temp.id(about),pg_temp.actor('di'),pg_temp.actor(author),pg_temp.id(author)),'eve','qe'),want,n) from (values('qe','eve','true','but who wrote what was reported then'),('qe','di','false','and not for what another wrote'),('ne','eve','false','or wrote elsewhere')) v(about,author,want,n);
insert into public.moderator_grants(actor_id) values(pg_temp.actor('ana'));
create function pg_temp.decides(who text,p text,p_action text) returns text language plpgsql as $$ declare k text:=pg_temp.kind(pg_temp.id(p));begin perform pg_temp.as_who(who);
 return (select public.decide_case(pg_temp.key(),k,pg_temp.id(p),p_action,case when p_action='hide' then 'spam' end,null,'Judged',c.reports,c.decisions,c.suspensions)->>'action' from member_internal.case_facts(k,pg_temp.id(p)) c);exception when others then return sqlstate||' '||sqlerrm;end $$;
select is(pg_temp.report('ana','cy@qs1'),'done','an organiser reports a note');
select is(pg_temp.decides('ana','qe','hide')||', '||pg_temp.decides('ana','cy@qs1','hide'),'42501 SAFETY_NOT_FOUND, 42501 SAFETY_NOT_FOUND','one who moderates doesn''t judge what is in the club');
select is(pg_temp.decides('ned','qe','hide')||', '||pg_temp.decides('ned','cy@qs1','hide'),'hide, hide','somebody else does');
select is(pg_temp.tries('ana opens qe')||', '||pg_temp.tries('ana reads qs1')||', '||pg_temp.tries('cy reads qs1'),'EVENTS_NOT_FOUND, -, cy*:Fine/8','and only its writer still reads the note');
select is(pg_temp.decides('ned','qe','restore'),'restore','and back');

select pg_temp.does('crowd o;ana plans oe o 30;ana plans of o 31 audience club;cy is off');
select is(pg_temp.tries('cy sees oe')||' '||pg_temp.tries('cy sees of')||' '||pg_temp.tries('cy reports of')||' '||pg_temp.tries('cy reports oe'),'yes no no no','an account that is turned off sees what a visitor sees, whatever place it has, and reports nothing');
select pg_temp.does('cy is on');

-- Notices: from nobody, about the tasting, and they open it.
select pg_temp.does('crowd n;ana plans ne n 30;cy comes ne;all forget;ana changes ne 1 minutes 60');
select is((select string_agg(pg_temp.name(n.to_id)||' '||n.kind||' '||coalesce(pg_temp.name(n.by_id),'nobody')||' '||pg_temp.name(n.about_id)||' '||pg_temp.name(n.opens_id),', ') from public.notices n),'cy event_moved nobody ne ne','a notice about a tasting');
select is((select count(*)::integer from member_internal.coming_notices),0,'nothing is left to tell');

-- Lists of more than fifty. Three stand at each moment, so the id decides at the edge of a page.
select pg_temp.does('crowd p;ned joins p;ana plans pe p 2 seats 60;ana pours pe 1 red;9 hours');
create temporary table s_crowd as select n,'x'||n who,('f2365000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid account,null::uuid actor,null::uuid member from generate_series(1,110) n;
insert into s_who(name,account) select who,account from s_crowd;
insert into member_internal.accounts(account_id) select account from s_crowd;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','crowd-'||n||'@example.test',now(),now(),now() from s_crowd;
select pg_temp.joins(who) from s_crowd;
update s_crowd c set member=p.member_id,actor=p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(c.who);
insert into public.club_members(club_id,actor_id,member_id,place,since) select pg_temp.id('p'),actor,member,'member',now() from s_crowd;
insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) select pg_temp.id('pe'),actor,member,case when n<=60 then 'going' else 'waiting' end,'2030-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
insert into public.event_notes(event_id,pour_id,actor_id,member_id,words,written_at) select pg_temp.id('pe'),pg_temp.id('pe1'),actor,member,'Note '||n,'2026-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
create function pg_temp.turn(who text,q jsonb,p_id text) returns uuid[] language plpgsql as $$
declare r jsonb;mark text;ids uuid[]:='{}';pages integer:=0;
begin
 loop r:=pg_temp.view(who,q||case when mark is null then '{}' else jsonb_build_object('after',mark) end);pages:=pages+1;
  if jsonb_array_length(r->'rows')>50 or pages>9 then return null;end if;
  ids:=ids||array(select (x#>>string_to_array(p_id,'.'))::uuid from jsonb_array_elements(r->'rows') with ordinality l(x,n) order by n);mark:=r->>'next';
  exit when mark is null;if jsonb_array_length(r->'rows')<50 then return null;end if;end loop;
 return ids;
end $$;
create function pg_temp.seats(p_list text) returns uuid[] language sql as $$ select pg_temp.turn('ana',jsonb_build_object('view','guests','eventId',pg_temp.id('pe'),'list',p_list),'person.memberId') $$;
select is(pg_temp.seats('going'),array(select member from s_crowd where n<=60 order by n/3,member),'sixty who come over two pages, first come first');
select is(pg_temp.seats('waiting'),array(select member from s_crowd where n>60 order by n/3,member),'fifty who wait fit one page, and no next one');
update public.event_rsvps set seat='kept_out' where event_id=pg_temp.id('pe');
select is(pg_temp.seats('kept_out'),array(select member from s_crowd order by n/3,member),'110 who are kept out over three');
select is(pg_temp.turn('ana',jsonb_build_object('view','notes','eventId',pg_temp.id('pe'),'pourId',pg_temp.id('pe1')),'noteId'),array(select n.note_id from public.event_notes n join s_crowd c on c.actor=n.actor_id order by c.n/3,n.note_id),'notes, the first one first');
-- Of 110 tastings 55 are over.
insert into public.club_events(event_id,club_id,title,audience,blind,starts_local,time_zone,minutes,starts_at,ends_at,changed_by)
 select member,pg_temp.id('p'),'Crowd '||n,'everyone',false,a,'UTC',60,a at time zone 'UTC',a at time zone 'UTC'+interval '1 hour',pg_temp.id('ana') from s_crowd cross join lateral (select case when n<=55 then timestamp '2026-01-01' else timestamp '2031-01-01' end+make_interval(secs=>n/3) a) x;
insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) select member,pg_temp.actor('ned'),pg_temp.id('ned'),'going',now() from s_crowd;
insert into public.event_wines(event_id,position,wine_id,shown_at) select member,1,pg_temp.id('rose'),'2026-01-01'::timestamptz+make_interval(secs=>n/3) from s_crowd;
insert into public.event_notes(event_id,pour_id,actor_id,member_id,half_stars,written_at) select w.event_id,w.pour_id,pg_temp.actor('di'),pg_temp.id('di'),7,w.shown_at from public.event_wines w where w.wine_id=pg_temp.id('rose');
create function pg_temp.club_list(p_when text) returns uuid[] language sql as $$ select pg_temp.turn('visitor',jsonb_build_object('view','club_events','clubId',pg_temp.id('p'),'when',p_when),'eventId') $$;
select is(pg_temp.club_list('coming'),array(select member from s_crowd where n>55 order by n/3,member),'what is to come, soonest first');
select is(pg_temp.club_list('past'),pg_temp.id('pe')||array(select member from s_crowd where n<=55 order by n/3 desc,member desc),'what is over, latest first');
select is(pg_temp.turn('ned',jsonb_build_object('view','my_events','when',w),'event.eventId'),array(select member from s_crowd where (n<=55)=(w='past') order by n/3*case w when 'past' then -1 else 1 end,case when w<>'past' then member end,member desc),'one''s own: '||w) from unnest('{coming,past}'::text[]) w;
select is(pg_temp.turn('di','{"view":"my_events","when":"past"}','event.eventId'),array(select member from s_crowd where n<=55 order by n/3 desc,member desc),'also those of which only a note is left');
select is(pg_temp.turn('visitor',jsonb_build_object('view','wine_events','wine',pg_temp.id('rose')),'pourId'),array(select w.pour_id from public.event_wines w where w.wine_id=pg_temp.id('rose') order by w.shown_at desc,w.pour_id desc),'where a wine was poured, latest first');
select is(pg_temp.turn('di','{"view":"my_notes"}','noteId'),array(select n.note_id from public.event_notes n where n.actor_id=pg_temp.actor('di') order by n.written_at desc,n.note_id desc),'one''s own notes, latest first');
update public.event_notes set deleted_at=now(),pour_id=null,half_stars=null where actor_id=pg_temp.actor('di');
select is(pg_temp.view('di','{"view":"my_events","when":"past"}')->'rows','[]','a note that was deleted holds no tasting');

-- The clock went back: a seat is later than every one before it all the same.
select pg_temp.does('crowd k;ana plans ke k 30 seats 1;cy comes ke');
update public.event_rsvps set since='2040-01-01' where event_id=pg_temp.id('ke');
select pg_temp.does('di comes ke;eve comes ke;bo comes ke;ana changes ke 1 seats 3');
select is((select string_agg(pg_temp.name(r.member_id)||' '||r.seat||' '||extract(microseconds from r.since)::integer,', ' order by r.since) from public.event_rsvps r where r.event_id=pg_temp.id('ke')),'cy going 0, bo waiting 3, di going 5, eve going 6','each a microsecond later, and a seat later than every wait');

-- A page of one's own notes looks past those that were deleted.
select pg_temp.does('crowd m;ana plans me m 2;ana pours me 1 red;cy comes me;3 hours;cy notes me1 8 X');
insert into public.event_notes(event_id,actor_id,member_id,written_at,deleted_at) select pg_temp.id('me'),pg_temp.actor('cy'),pg_temp.id('cy'),now()+n*interval '1 day',now()+n*interval '1 day' from generate_series(1,60) n;
select is(pg_temp.step('cy recalls') like 'me1:red:me:X/8%','t','sixty deleted ones don''t fill it');
-- A zone's clocks change by a later law: what was stored moves with the next save, and the guests hear it.
select pg_temp.does('crowd l;ana plans le l 30;ana plans lf l 30;ana pours le 1 red;ana pours lf 1 white;cy comes le');
update public.club_events set starts_at=starts_at-interval '1 hour',ends_at=ends_at-interval '1 hour' where event_id=pg_temp.id('le');
create temporary table s_was as select (pg_temp.at('le')).starts_at;
select is(pg_temp.step('ana changes le 2')||', '||pg_temp.step('cy hears'),'done 3, moved:le','a moment that no longer fits its wall clock is put right, and told');
select is((pg_temp.at('le')).starts_at-w.starts_at,interval '1 hour','to what the clock says now') from s_was w;
select is(pg_temp.step('ana changes le 3'),'unchanged 3','once');
-- A note belongs to the tasting that is named.
select pg_temp.does('cy comes lf;40 hours;cy notes lf1 8 Good');
select is(pg_temp.writes('cy',jsonb_build_object('kind','save_note','eventId',pg_temp.id(e),'pourId',pg_temp.id('lf1'),'words','Good','halfStars',8))::text,want,'the same words again, by '||e) from (values('le','42501 EVENTS_WINE_NOT_FOUND'),('lf','{"outcome": "unchanged", "replayed": false}')) v(e,want);

-- Many notices at once. Written in one go they are those that would be written one at a time.
create function pg_temp.told(p_together boolean,out said text,out writings integer) language plpgsql as $$
declare many uuid[]:=array(select ('f2369000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid from generate_series(1,100) n);was timestamptz;k text;x uuid;
 bo uuid:=pg_temp.id('bo');cy uuid:=pg_temp.id('cy');di uuid:=pg_temp.id('di');begin
 begin
  perform pg_temp.does('eve goes');perform pg_temp.commit();delete from public.notices where true;
  insert into public.notices(to_id,kind,about_id,opens_id,at,taken_back) values(cy,'event_cancelled',many[1],many[1],now()-interval '1 day',false),(cy,'event_moved',many[2],many[2],'2040-01-01',false),
   (bo,'event_moved',many[3],many[3],'2041-01-01',true),(bo,'producer_invite',many[1],many[1],clock_timestamp()-interval '59 minutes',false),(bo,'producer_invite',many[2],many[2],now()-interval '61 minutes',true),
   (bo,'producer_claim',many[7],many[7],now()-interval '1 day',false);
  insert into public.notice_marks(member_id,seen_to) values(di,'2042-01-01') on conflict(member_id) do update set seen_to=excluded.seen_to;
  was:=clock_timestamp();
  for k,x in select v,y from unnest(array['event_cancelled','event_moved']) with ordinality a(v,i),unnest(many) with ordinality b(y,j) order by i,j loop
   perform member_internal.tell(array[bo,cy,di,pg_temp.id('eve')],null,k,x,x);if not p_together then perform pg_temp.commit();end if;end loop;
  foreach x in array many[1:3] loop perform member_internal.tell(array[bo],null,'producer_invite',x,x);perform member_internal.tell(array[cy],null,'event_cancelled',x,x);end loop;
  if not p_together then perform pg_temp.commit();end if;
  perform member_internal.tell(array[bo],null,'producer_claim',many[7],many[7],true),member_internal.tell(array[bo],null,'producer_claim',many[8],many[8]),member_internal.tell(array[bo],null,'producer_claim',many[9],many[9],true),member_internal.tell(array[bo],null,'producer_claim',many[9],many[9]),member_internal.tell(array[di],cy,'club_role',many[1],many[1]);
  perform pg_temp.commit();
  select string_agg(v.who||' '||v.kind||' '||v.about||v.more,', ' order by v.who,v.at),count(distinct v.at)||'' into said,k from (select pg_temp.name(n.to_id) who,n.kind,array_position(many,n.about_id) about,n.at,
   case when n.taken_back then ' back' else '' end||case when n.at<=was then ' old' when n.at>'2042-01-01' then ' 2042' when n.at>'2040-01-01' then ' 2040' else '' end||case when n.opens_id<>n.about_id then ' elsewhere' else '' end more from public.notices n) v;
  select count(distinct n.cmin::text) into writings from public.notices n;said:=k||' moments, '||(select count(*) from member_internal.coming_notices)||' left: '||said;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
end $$;
create temporary table s_told as select t.* from unnest(array[false,true]) with ordinality v(b,n) cross join lateral pg_temp.told(b) t order by n;
select is((select count(distinct said)::integer from s_told),1,'six hundred notices in one go say what they say one at a time');
select is((select string_agg((writings>500)::text,' ' order by writings) from s_told),'false true','and are written together');
select ok((select bool_and(said like '606 moments, 0 left: bo producer\_invite 1 old, bo event%, bo producer\_invite 2, bo producer\_invite 3, bo producer\_claim 8, bo producer\_claim 9, cy event%' and said like '%cy event\_moved 2 2040,%' and said like '%, di club\_role 1 2042' and said !~ 'eve |back|claim 7') from s_told),
 'what is hourly waits, what was taken back is gone, each is later than all before, and nobody who left gets one');

-- What the tables refuse.
select is(pg_temp.said(format(q,pg_temp.id('ke'),pg_temp.actor('ana'),pg_temp.id('ana'),pg_temp.id('red'))),'23514 new row for relation "'||t||'" violates check constraint "'||t||'_'||c||'"',w) from (values
 ('update public.club_events set ends_at=ends_at+interval ''1 minute'' where event_id=%1$L','club_events','check','a tasting ends when its minutes are over'),
 ('update public.club_events set seats=0 where event_id=%1$L','club_events','seats_check','no seats is no number'),
 ('update public.club_events set audience=''members'' where event_id=%1$L','club_events','audience_check','an audience that nobody knows'),
 ('insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) values(%1$L,%2$L,%3$L,''none'',now())','event_rsvps','seat_check','no seat is no row'),
 ('insert into public.event_rsvps(event_id,actor_id,member_id,seat,since,went) values(%1$L,%2$L,%3$L,''going'',now(),true)','event_rsvps','check','who is going wasn''t kept out'),
 ('insert into public.event_wines(event_id,position,wine_id) values(%1$L,41,%4$L)','event_wines','position_check','forty wines'),
 ('insert into public.event_notes(event_id,actor_id,member_id,words) values(%1$L,%2$L,%3$L,''x'')','event_notes','check','a note is about a wine'),
 ('insert into public.event_notes(event_id,actor_id,member_id,words,deleted_at) values(%1$L,%2$L,%3$L,''x'',now())','event_notes','check','and has no words once it is deleted'),
 ('insert into public.event_notes(event_id,actor_id,member_id,half_stars,deleted_at) values(%1$L,%2$L,%3$L,1,now())','event_notes','check','nor stars')) v(q,t,c,w);
select is((select string_agg(distinct conrelid::regclass::text||'.'||a.attname,', ') from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid and a.attnum=k.conkey[1] where k.contype='f' and k.conrelid in ('public.club_events'::regclass,'public.event_rsvps'::regclass,'public.event_wines'::regclass,'public.event_notes'::regclass)
 and not exists(select 1 from pg_index i where i.indrelid=k.conrelid and i.indkey[0]=k.conkey[1] and i.indpred is null)),null,'every reference has its index');

-- The locks and their order. Two sessions tried them by hand.
create function pg_temp.held() returns bigint language sql volatile as $$ select count(*) from pg_locks l where l.pid=pg_backend_pid() and l.locktype='advisory' $$;
create function pg_temp.more(p text) returns bigint language plpgsql as $$ declare before bigint:=pg_temp.held();begin execute p;return pg_temp.held()-before;end $$;
select is(pg_temp.more($$select member_internal.lock_item('club_event',s.member) from s_crowd s$$),0::bigint,'a tasting is locked without a place in the table of locks');
select is((select count(*)::integer from public.club_events e join s_crowd s on s.member=e.event_id where e.xmax::text=pg_current_xact_id()::xid::text),110,'by its row');
select is(pg_temp.more($$select member_internal.lock_item('club',pg_temp.id('p'))$$)+pg_temp.more($$select member_internal.lock_item('event_note',gen_random_uuid())$$),1::bigint,'as a club is, and everything else as before');
create function pg_temp.source(p regprocedure) returns text language sql as $$ select f.prosrc from pg_proc f where f.oid=p $$;
select is(pg_temp.source('member_internal.give_notices()') ~ 'then return null;end if;\s+perform member_internal\.lock_notices\(array\(select x\.to_id from member_internal\.coming_notices x\)\);\s+if','t','everybody who is told is locked in one go');
select is(pg_temp.source('member_internal.act_on_event(public.member_profiles,jsonb)') ~ '''club'',club\);\s+if there then perform member_internal\.lock_item\(''club'',club\);end if;\s+perform member_internal\.assert_can_act','t','a plan locks its club before the person');
select is(pg_temp.source('public.write_club_event(uuid,jsonb)') ~ 'writer_profile.*replay.*hold_profile.*act_on_event' and pg_temp.source('public.write_club_event(uuid,jsonb)') ~ 'return member_internal\.remember','t','the account, the replay, one''s own profile, then the command');
select is(pg_temp.source('member_internal.act_on_event(public.member_profiles,jsonb)') ~ 'there:=e\.event_id is not null and.*me\.opens.*\s+if there then\s+if them<>mine\.member_id then perform member_internal\.lock_pair.*lock_item\(''club'',e\.club_id\);perform member_internal\.lock_item\(''club_event'',event\).*lock_item\(''event_note'',note\).*end if;\s+if adds is not null then perform member_internal\.assert_can_act.*select \* into e from public\.club_events.*event_standing','t',
 'a look without a lock, the pair, the club, the tasting, the note, the person, and then all of it again');
-- Somebody who can't see the tasting, or has nothing of their own in it, locks nothing: a row that a command locked says so.
select pg_temp.does('crowd k;ana plans ke k 2;ana plans kh k 30;ana pours ke 1 red;cy comes ke;3 hours;cy notes ke1 8 X;ned hides kh');
create function pg_temp.touches(line text) returns boolean language plpgsql as $$ declare was text;begin update public.club_events set title=title where true;was:=(select string_agg(e.xmax::text,' ' order by e.event_id) from public.club_events e);
 perform pg_temp.tries(line);return was<>(select string_agg(e.xmax::text,' ' order by e.event_id) from public.club_events e);end $$;
select is(pg_temp.touches(line),want,line) from (values(1,'di unnotes cy@ke1',false),(2,'cy cancels kh',false),(3,'cy keeps di kh',false),(4,'cy comes kh',false),(5,'eve stays ke',false),(6,'ana cancels kh',true),(7,'cy unnotes cy@ke1',true),(8,'cy unnotes cy@ke1',false)) v(n,line,want) order by n;
select is(pg_temp.source('member_internal.settle_events(uuid[],uuid[],boolean)') ~ 'order by 1\);\s+perform member_internal\.lock_item\(''club_event'',x\) from unnest\(ids\) x;\s+for e in.*order by x\.event_id loop','t','what ends with a place or a club locks its tastings first, in order of id');
select is(pg_temp.source('public.write_club(uuid,jsonb)') ~ 'did:=member_internal\.act_on_club\(mine,p_command\);.*settle_events.*return member_internal\.remember','t','after the club');
select is((select string_agg(t.tgrelid::regclass||' '||replace(t.tgname,t.tgrelid::regclass||'_',''),', ' order by t.tgrelid::regclass::text,t.tgname) from pg_trigger t where not t.tgisinternal and t.tgrelid in ('public.member_blocks'::regclass,'public.member_profiles'::regclass) and t.tgname ~ '_(end_club_places|end_club_seats|end_posts|zz_notices)_trg$'),
 'member_blocks end_club_places_trg, member_blocks end_club_seats_trg, member_blocks zz_notices_trg, member_profiles end_club_places_trg, member_profiles end_club_seats_trg, member_profiles end_posts_trg, member_profiles zz_notices_trg','the places, then the seats, before the triggers that lock photos and notices');

-- The down file's guard, word for word.
select throws_ok($down$do $$begin
 if exists(select 1 from public.club_events) then raise exception using errcode='55000',message='CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS','not while there is a tasting, also a cancelled one');
truncate public.club_events,public.event_rsvps,public.event_wines,public.event_notes;
select lives_ok($down$do $$begin
 if exists(select 1 from public.club_events) then raise exception using errcode='55000',message='CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'with none it may go');
select is((select count(distinct r.kind)::integer from member_internal.requests r where r.kind like 'event\_%'),9,'each kind of command left an answer here');
delete from member_internal.requests where kind in ('event_plan_event','event_save_event','event_cancel_event','event_answer_event','event_keep_out','event_save_wines','event_show_wines','event_save_note','event_delete_note');
select is((select count(*)::integer from member_internal.requests r where r.kind like 'event\_%' or r.result->>'eventId' is not null),0,'the down file deletes them all');
select * from finish();
