-- 0247: a room for each club. Run as postgres; rollback-only, synthetic rows only. The runner (scripts/db/sql-suites.mjs) wraps this file in BEGIN ... ROLLBACK.
-- Its stories are also played with Inbox's version in memory, by src/test/contracts/pilot-club-room-matrix.test.ts.
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ begin if current_setting('terroir.forward_suite', true) is distinct from 'on' then raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'; end if; end $forward_suite$;
select no_plan();
-- What the browser journeys or people left in this database is out of the way until the rollback.
truncate public.listing_offers,public.listing_enquiries,public.page_chats,public.closed_apart,public.messages,public.conversation_members;
delete from public.moderator_grants;

-- People, clubs and messages go by a name, and a message by its text. `ana.old` is the member id that Ana had before her last one. A name that nobody has is an id that nothing has.
create temporary table s_who(name text primary key,account uuid not null,actor uuid);
create temporary table s_id(n integer generated always as identity,name text,id uuid);
create temporary sequence s_key;
create function pg_temp.key() returns uuid language sql as $$ select ('f2472000-0000-4000-8000-'||lpad(nextval('pg_temp.s_key')::text,12,'0'))::uuid $$;
create function pg_temp.id(p text) returns uuid language sql as $$
 select coalesce((select s.id from pg_temp.s_id s where s.name=split_part(p,'.',1) order by s.n desc offset (p like '%.old')::integer limit 1),'f2479999-0000-4000-8000-000000000000') $$;
create function pg_temp.name(p uuid) returns text language sql as $$
 select s.name||case when exists(select 1 from pg_temp.s_id x where x.name=s.name and x.n>s.n) then '.old' else '' end from pg_temp.s_id s where s.id=p $$;
create function pg_temp.actor(p text) returns uuid language sql as $$ select w.actor from pg_temp.s_who w where w.name=p $$;
create function pg_temp.room(p text) returns uuid language sql as $$ select coalesce((select r.chat_id from public.club_rooms r where r.club_id=pg_temp.id(p)),pg_temp.id(p)) $$;
create function pg_temp.as_who(p text) returns void language sql as $$
 select set_config('request.jwt.claims',coalesce((select jsonb_build_object('sub',w.account,'role','authenticated')::text from pg_temp.s_who w where w.name=p),'{}'),true) $$;
create function pg_temp.joins(p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(p);
 insert into s_id(name,id) select p,(public.join_terroir(pg_temp.key(),p||'_room_'||nextval('pg_temp.s_key'),initcap(p),true,'age-1','US',true,'membership-test-1')->'profile'->>'memberId')::uuid;end $$;
insert into s_who(name,account) select n,('f2471000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from unnest('{ana,bo,cy,di,eve,ned}'::text[]) with ordinality v(n,i);
insert into member_internal.accounts(account_id) select account from s_who;
insert into auth.users(id,aud,role,email,email_confirmed_at,created_at,updated_at) select account,'authenticated','authenticated','suite-0247-'||name||'@example.test',now(),now(),now() from s_who;
select pg_temp.joins(name) from s_who;
update s_who w set actor=p.actor_id from public.member_profiles p where p.member_id=pg_temp.id(w.name);
update public.surface_switches set is_on=true where kind in ('message','club','club_event','event_note');
insert into public.moderator_grants(actor_id) select actor from s_who where name='ned';

-- Everything that waits for the commit, now.
create function pg_temp.commit() returns void language plpgsql as $$ begin set constraints all immediate;set constraints all deferred;end $$;
create function pg_temp.club(who text,c jsonb) returns jsonb language plpgsql as $$
declare r jsonb;begin perform pg_temp.as_who(who);r:=public.write_club(pg_temp.key(),c);perform pg_temp.commit();return r;end $$;
create function pg_temp.send(who text,p_to jsonb,p_text text,p_more jsonb default '{}',k uuid default pg_temp.key()) returns jsonb language plpgsql as $$
begin perform pg_temp.as_who(who);return public.send_message(k,jsonb_build_object('kind','send','to',p_to,'text',p_text,'wine',null,'photos','[]'::jsonb)||p_more);end $$;
create function pg_temp.to_room(who text,p text) returns jsonb language sql as $$ select jsonb_build_object('kind','room','chatId',pg_temp.room(p),'from',pg_temp.id(who)) $$;
-- The same, and the message is known by its text from then on.
create function pg_temp.wrote(who text,p_to jsonb,p_text text,p_more jsonb default '{}') returns text language plpgsql as $$
declare r jsonb:=pg_temp.send(who,p_to,p_text,p_more);begin insert into s_id(name,id) values(p_text,(r->>'messageId')::uuid);return r->>'state';end $$;
create function pg_temp.ask(who text,q text) returns jsonb language plpgsql as $$ declare r jsonb;begin perform pg_temp.as_who(who);execute q into r;return r;end $$;
create function pg_temp.said(q text) returns text language plpgsql as $$ begin execute q;return 'ok';exception when others then return sqlstate||' '||sqlerrm;end $$;
-- What q answers after some statements, which are then undone.
create function pg_temp.after(p_first text,q text) returns text language plpgsql as $$
declare answer text;
begin
 begin execute p_first;execute q into answer;raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return answer;
end $$;
create function pg_temp.list(p text[]) returns text language sql as $$ select case when cardinality(p)>0 then array_to_string(p,'+') else '-' end $$;
create function pg_temp.person(p jsonb) returns text language sql as $$ select case p->>'state' when 'former' then 'former' when 'hidden' then pg_temp.name((p->>'memberId')::uuid)||'?' else pg_temp.name((p->>'memberId')::uuid) end $$;
create function pg_temp.words(p jsonb) returns text language sql as $$ select coalesce(p->>'text',p->>'state') $$;
create function pg_temp.moderate(p_kind text,p_item uuid,p_action text) returns void language sql as $$
 insert into public.moderation_actions(kind,item_id,number,action,rule,note,reports_seen,moderator_actor_id,moderator_member_id,author_actor_id)
  select p_kind,p_item,1+(select count(*) from public.moderation_actions x where x.kind=p_kind and x.item_id=p_item),p_action,case when p_action in ('hide','suspend') then 'spam' end,'x',1,pg_temp.actor('ned'),pg_temp.id('ned'),
   case when p_kind='member_profile' then (select p.actor_id from public.member_profiles p where p.member_id=p_item) end $$;
-- Time goes by: everything that is kept is so much older.
create function pg_temp.pass(p interval) returns void language sql as $$
 update public.clubs set started_at=started_at-p,private_since=private_since-p,closed_at=closed_at-p;
 update public.club_members set since=since-p,organiser_since=organiser_since-p;
 update public.club_removals set since=since-p;
 update public.club_endings set since=since-p,ended_at=ended_at-p;
 update public.conversations set at=at-p;
 update public.messages set written_at=written_at-p,deleted_at=deleted_at-p;
 update public.room_marks set seen_at=seen_at-p;
 update public.member_blocks set created_at=created_at-p;
 update public.closed_apart set blocked_since=blocked_since-p $$;
create function pg_temp.changes(who text,p text) returns void language plpgsql as $$
begin perform pg_temp.as_who(who);
 if p in ('on','off') then update public.actors set disabled_at=case when p='off' then now() end where id=pg_temp.actor(who);
 elsif p in ('suspended','free') then perform pg_temp.moderate('member_profile',pg_temp.id(who),case when p='free' then 'lift' else 'suspend' end);
 elsif p in ('unnamed','named') then perform pg_temp.moderate('member_profile',pg_temp.id(who),case when p='named' then 'restore' else 'hide' end);
 elsif p in ('withdrawn','given') then perform public.set_member_consent(pg_temp.key(),p='given','membership-test-1');
 elsif p in ('aged','unaged') then insert into public.age_confirmations(member_id,rule_version,country,data_region) values(pg_temp.id(who),case when p='aged' then 'age-1' else 'age-0' end,'US','local-synthetic');
 else raise exception 'no such change: %',p;end if;end $$;

-- One line of a story: who, what they do, and what comes back.
create function pg_temp.step(line text) returns text language plpgsql as $$
declare w text[]:=string_to_array(line,' ');who text:=w[1];v text:=w[2];it uuid:=pg_temp.id(w[3]);r jsonb;
begin
 case v
 when 'starts' then r:=pg_temp.club(who,jsonb_build_object('kind','start_club','name',initcap('club '||w[3]),'about',null,'area',null,'access',coalesce(w[4],'public')));insert into s_id(name,id) values(w[3],(r->>'clubId')::uuid);return null;
 when 'enters' then perform member_internal.lock_item('club',it);perform member_internal.give_club_place(it,pg_temp.actor(who),pg_temp.id(who),'member');
 when 'leaves' then perform pg_temp.club(who,jsonb_build_object('kind','leave_club','clubId',it));
 when 'removes' then perform pg_temp.club(who,jsonb_build_object('kind','remove_person','clubId',pg_temp.id(w[4]),'memberId',it,'from','member'));
 when 'closes' then perform pg_temp.club(who,jsonb_build_object('kind','close_club','clubId',it));
 when 'tells' then return pg_temp.wrote(who,pg_temp.to_room(who,w[3]),w[4]);
 -- From a page of the browser that still holds the profile before.
 when 'retells' then return pg_temp.wrote(who,pg_temp.to_room(who||'.old',w[3]),w[4]);
 when 'writes' then return pg_temp.wrote(who,jsonb_build_object('kind','member','memberId',it,'from',pg_temp.id(who)),w[4]);
 when 'accepts' then perform pg_temp.as_who(who);return public.accept_chat(pg_temp.key(),jsonb_build_object('kind','accept','chatId',public.read_my_requests(null)#>'{rows,0,chatId}'))->>'outcome';
 when 'sees' then perform pg_temp.as_who(who);return public.mark_chat_seen(pg_temp.key(),jsonb_build_object('kind','seen','chatId',pg_temp.room(w[3]),'messageId',pg_temp.id(w[4])))->>'outcome';
 when 'drops' then perform pg_temp.as_who(who);return public.delete_message(pg_temp.key(),jsonb_build_object('kind','delete','messageId',it))->>'outcome';
 -- Whether the room is open, how much is new, and its newest message, or `start` when its time is that of coming in.
 when 'looks' then r:=pg_temp.ask(who,format('select public.read_room(%L)',it))->'room';return concat_ws(' ',r->>'state',r->>'unread',coalesce((select pg_temp.name(m.message_id) from public.messages m where m.chat_id=pg_temp.room(w[3]) and member_internal.moment(m.written_at)=r->>'at'),
   case when r->>'at'=(select member_internal.moment(m.since) from public.club_members m where m.club_id=it and m.member_id=pg_temp.id(who)) then 'start' end));
 when 'reads' then r:=pg_temp.ask(who,format('select public.read_chat(%L,null)',pg_temp.room(w[3])));return pg_temp.list(array(select pg_temp.person(x->'by')||case when (x->>'mine')::boolean then '*' else '' end||':'||pg_temp.words(x) from jsonb_array_elements(r->'messages') x));
 when 'lists' then return pg_temp.list(array(select case when x#>>'{other,state}'='club' then pg_temp.name((x#>>'{other,clubId}')::uuid) else pg_temp.person(x->'other') end||':'||pg_temp.words(x->'last')||':'||(x->>'state')||':'||(x->>'unread')
   from jsonb_array_elements(pg_temp.ask(who,'select public.read_my_chats(null)')->'rows') x));
 when 'counts' then r:=pg_temp.ask(who,'select public.read_inbox_counts()');return (r->>'chats')||'/'||(r->>'requests');
 when 'gets' then return pg_temp.list(array(select pg_temp.name((x->>'messageId')::uuid)||':'||coalesce(pg_temp.name((x->>'memberId')::uuid),'former') from jsonb_array_elements(pg_temp.ask(who,'select public.read_received_messages(null)')->'rows') x));
 when 'recalls' then return pg_temp.list(array(select x->>'text' from jsonb_array_elements(pg_temp.ask(who,'select public.read_my_messages(null)')->'messages') x));
 when 'blocks' then insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) values(pg_temp.actor(who),pg_temp.actor(w[3]),it);perform pg_temp.commit();
 when 'unblocks' then delete from public.member_blocks b where b.blocker_actor_id=pg_temp.actor(who) and b.blocked_actor_id=pg_temp.actor(w[3]);
 when 'mutes' then insert into public.member_mutes(muter_actor_id,muted_actor_id,member_id) values(pg_temp.actor(who),pg_temp.actor(w[3]),it);
 when 'unmutes' then delete from public.member_mutes m where m.muter_actor_id=pg_temp.actor(who) and m.muted_actor_id=pg_temp.actor(w[3]);
 when 'is' then perform pg_temp.changes(who,w[3]);
 when 'goes' then perform member_internal.end_membership(pg_temp.actor(who),false);perform pg_temp.commit();
 when 'returns' then perform pg_temp.joins(who);
 when 'hides' then perform pg_temp.moderate(case when exists(select 1 from public.clubs where club_id=it) then 'club' else 'message' end,it,'hide');
 when 'restores' then perform pg_temp.moderate(case when exists(select 1 from public.clubs where club_id=it) then 'club' else 'message' end,it,'restore');
 when 'days' then perform pg_temp.pass(who::integer*interval '1 day');
 when 'switches' then update public.surface_switches set is_on=w[4]='on' where kind=w[3];
 end case;
 return null;
end $$;
-- A story is its steps, one after the other, each with what has to come back after ` = `, and without one where anything that isn't a refusal will do. What is told
-- of each line that came out another way. Nothing of the story stays.
create function pg_temp.plays(p text) returns text language plpgsql as $$
declare l record;said text;wrong text[]:='{}';
begin
 begin
  for l in select row_number() over(order by n) n,line from regexp_split_to_table(btrim(p,E' \n'),E'\\s*[;\n]\\s*') with ordinality x(line,n) where line<>'' order by n loop
   delete from member_internal.allowance_uses where true;
   begin said:=pg_temp.step(split_part(l.line,' = ',1));exception when sqlstate '22023' or sqlstate '42501' or sqlstate '23505' or sqlstate 'PT409' then said:=replace(sqlerrm,'INBOX_','');end;
   if (case when l.line like '% = %' then said is distinct from split_part(l.line,' = ',2) else said ~ '^[A-Z_]+$' end) then wrong:=wrong||(split_part(l.line,' = ',1)||' = '||coalesce(said,'nothing')||', line '||l.n);end if;
  end loop;
  raise exception using errcode='P0001',message='undo';
 exception when raise_exception then if sqlerrm<>'undo' then raise;end if;end;
 return array_to_string(wrong,E'\n');
end $$;
create temporary table s_story(n integer generated always as identity,name text,story text);
-- stories
insert into s_story(name,story) values
('whoever is in the club is in its room, and each message says who wrote it',$s$
 ana starts c; bo enters c; cy enters c; ana looks c = open 0 start; bo looks c = open 0 start; ana reads c = -; ana tells c Welcome; bo looks c = open 1 Welcome; bo tells c Thanks
 ana reads c = ana*:Welcome+bo:Thanks; bo reads c = ana:Welcome+bo*:Thanks; cy reads c = ana:Welcome+bo:Thanks; cy looks c = open 2 Thanks; ana looks c = open 1 Thanks
 bo looks c = open 1 Thanks$s$),
('to nobody else it is there, by no way',$s$
 ana starts c; ana tells c Welcome; di looks c = NOT_FOUND; di reads c = NOT_FOUND; di tells c Hello = NOT_FOUND; di sees c Welcome = NOT_FOUND; di lists = -; di counts = 0/0; di gets = -
 di looks nothing = NOT_FOUND; di reads nothing = NOT_FOUND; di tells nothing Hello = NOT_FOUND$s$),
('it goes for somebody the moment they are out, whoever ended it',$s$
 ana starts c; bo enters c; cy enters c; ana tells c Welcome; ana removes bo c; cy leaves c; bo looks c = NOT_FOUND; bo reads c = NOT_FOUND; bo tells c Hello = NOT_FOUND
 bo sees c Welcome = NOT_FOUND; bo lists = -; bo counts = 0/0; cy looks c = NOT_FOUND; cy reads c = NOT_FOUND; cy tells c Hello = NOT_FOUND; cy sees c Welcome = NOT_FOUND; cy lists = -
 cy counts = 0/0; ana reads c = ana*:Welcome$s$),
('and for everybody while a moderator hides the club',$s$
 ana starts c; bo enters c; ana tells c Welcome; ned hides c; ana looks c = NOT_FOUND; ana reads c = NOT_FOUND; ana tells c Hello = NOT_FOUND; bo looks c = NOT_FOUND
 bo sees c Welcome = NOT_FOUND; bo lists = -; bo counts = 0/0; ned restores c; ana reads c = ana*:Welcome; bo lists = c:Welcome:open:1; bo counts = 1/0$s$),
('in a closed club it is read, and nobody writes',$s$
 ana starts c; bo enters c; cy enters c; ana tells c Welcome; cy leaves c; ana closes c; bo looks c = closed 1 Welcome; bo reads c = ana:Welcome; bo lists = c:Welcome:closed:1
 bo counts = 1/0; bo tells c Hello = CLOSED; ana tells c Hello = CLOSED; di tells c Hello = NOT_FOUND; cy tells c Hello = NOT_FOUND; bo sees c Welcome = done; bo counts = 0/0
 bo drops Welcome = NOT_FOUND; ana drops Welcome = done; bo reads c = ana:removed$s$),
('a club closes with the profile of the one who runs it, and a block with them then takes nobody out',$s$
 ana starts c; bo enters c; ana tells c Welcome; ana goes; bo looks c = closed 1 Welcome; bo blocks ana; bo looks c = closed 1 Welcome; bo reads c = former:Welcome; bo tells c Hello = CLOSED
 ana returns; ana looks c = NOT_FOUND; ana reads c = NOT_FOUND; bo reads c = former:Welcome$s$),
('a block with the one who runs the club ends a place, whoever makes it, and no unblock gives it back',$s$
 ana starts c; bo enters c; cy enters c; ana tells c Welcome; bo blocks ana; bo looks c = NOT_FOUND; bo unblocks ana; bo looks c = NOT_FOUND; ana blocks cy; cy reads c = NOT_FOUND
 cy lists = -; ana unblocks cy; cy reads c = NOT_FOUND; ana looks c = open 0 Welcome$s$),
('somebody finds what was written since they came in, and starts again when they come back',$s$
 ana starts c; bo enters c; bo tells c Before; di enters c; di reads c = -; di looks c = open 0 start; di lists = -; di counts = 0/0; di sees c Before = NOT_FOUND; bo tells c After
 di reads c = bo:After; di looks c = open 1 After; di lists = c:After:open:1; bo leaves c; bo enters c; bo reads c = -; bo looks c = open 0 start; bo lists = -; bo recalls = Before+After
 bo drops Before = done; bo drops Before = unchanged; ana reads c = bo:removed+bo:After; bo tells c Again; bo reads c = bo*:Again; di reads c = bo:After+bo:Again$s$),
('a message stays its writer''s to take back once they are out, and nobody else''s',$s$
 ana starts c; bo enters c; cy enters c; bo tells c One; cy tells c Two; ana drops One = NOT_FOUND; ana removes bo c; bo drops One = done; bo drops Two = NOT_FOUND; cy leaves c
 cy drops Two = done; ana reads c = bo:removed+cy:removed; bo recalls = -$s$),
('a person who is blocked, either way, is left out for the two of them',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; ana looks c = open 1 One; bo blocks cy; bo looks c = open 0 start; bo reads c = -; bo lists = -; cy tells c Two
 bo looks c = open 0 start; bo sees c One = NOT_FOUND; bo sees c Two = NOT_FOUND; bo tells c Three; cy looks c = open 0 Two; cy reads c = cy*:One+cy*:Two; bo reads c = bo*:Three
 ana reads c = cy:One+cy:Two+bo:Three; bo looks c = open 0 Three; bo lists = c:Three:open:0; cy lists = c:Two:open:0; bo unblocks cy; bo reads c = cy:One+cy:Two+bo*:Three
 cy reads c = cy*:One+cy*:Two+bo:Three; bo looks c = open 2 Three$s$),
('a mute leaves out for the one who muted alone',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo mutes cy; bo tells c Two; bo reads c = bo*:Two; cy reads c = cy*:One+bo:Two; cy looks c = open 1 Two; bo looks c = open 0 Two
 bo sees c One = NOT_FOUND; cy tells c Three; bo looks c = open 0 Two; bo counts = 0/0; ana looks c = open 3 Three; bo unmutes cy; bo reads c = cy:One+bo*:Two+cy:Three
 bo looks c = open 2 Three; bo counts = 1/0$s$),
('so does a withdrawn consent for everybody else, and nothing says that something is left out',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo tells c Two; cy tells c Three; cy is withdrawn; ana reads c = bo:Two; ana looks c = open 1 Two; ana lists = c:Two:open:1
 cy reads c = cy?*:One+bo:Two+cy?*:Three; ana sees c Three = NOT_FOUND; cy tells c Four = PEOPLE_CONSENT_NEEDED; cy is given; ana reads c = cy:One+bo:Two+cy:Three; ana looks c = open 3 Three
 cy tells c Four; ana looks c = open 4 Four$s$),
('the messages of a profile that closed stay, without the name',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; cy goes; ana reads c = former:One; ana looks c = open 1 One; bo blocks cy; bo mutes cy; ana mutes cy; bo reads c = former:One
 bo looks c = open 1 One; ana reads c = former:One; cy returns; cy looks c = NOT_FOUND; cy enters c; cy reads c = -; cy tells c Two; ana reads c = former:One; bo reads c = former:One
 ana unmutes cy; ana reads c = former:One+cy:Two; bo unblocks cy; bo unmutes cy; bo reads c = former:One+cy:Two; cy reads c = cy*:Two$s$),
('what stood between two people when one closed their profile stays as it was',$s$
 ana starts c; bo enters c; cy enters c; di enters c; eve enters c; cy tells c One; bo blocks cy; cy blocks di; eve mutes cy; cy mutes ana; cy goes; ana reads c = former:One; bo reads c = -
 di reads c = -; eve reads c = -; bo unblocks cy; cy unblocks di; eve unmutes cy; bo reads c = -; di reads c = -; eve reads c = -; eve looks c = open 0 start; cy returns; cy enters c
 cy tells c Two; bo reads c = cy:Two; di reads c = cy:Two; eve reads c = cy:Two; ana reads c = former:One+cy:Two$s$),
('and so does a consent that was withdrawn by then',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; cy is withdrawn; cy goes; bo reads c = -; bo looks c = open 0 start; cy returns; cy enters c; bo reads c = -; cy tells c Two
 bo reads c = cy:Two$s$),
('what was deleted or hidden stays as removed, with the name',$s$
 ana starts c; bo enters c; cy enters c; bo tells c One; cy tells c Two; bo drops One = done; ned hides Two; ana reads c = bo:removed+cy:removed; ana lists = c:removed:open:0
 ana looks c = open 0 Two; ana counts = 0/0; ana sees c Two = done; ned restores Two; ana reads c = bo:removed+cy:Two; ana looks c = open 0 Two$s$),
('a hidden name is hidden in the room too, and an account that is turned off reads as a former member',$s$
 ana starts c; bo enters c; cy enters c; bo tells c One; cy tells c Two; bo is unnamed; cy is off; ana reads c = bo?:One+former:Two; ana looks c = open 2 Two
 cy reads c = SETUP_ACTOR_DISABLED; cy looks c = SETUP_ACTOR_DISABLED; bo reads c = bo?*:One+former:Two; bo is named; cy is on; ana reads c = bo:One+cy:Two$s$),
('everybody has their own mark, and it goes one way',$s$
 ana starts c; bo enters c; cy enters c; ana tells c One; ana tells c Two; bo looks c = open 2 Two; bo sees c One = done; bo looks c = open 1 Two; bo sees c One = unchanged
 bo sees c Two = done; bo looks c = open 0 Two; bo sees c One = unchanged; bo looks c = open 0 Two; cy looks c = open 2 Two; bo counts = 0/0; cy counts = 1/0; bo tells c Three
 bo looks c = open 0 Three; bo sees c Three = done; cy looks c = open 3 Three; ana looks c = open 1 Three; ana sees c Three = done; ana looks c = open 0 Three$s$),
('a mark from before does no harm to somebody who comes back',$s$
 ana starts c; bo enters c; ana tells c One; bo sees c One = done; bo leaves c; ana tells c Two; bo enters c; bo looks c = open 0 start; bo sees c Two = NOT_FOUND; ana tells c Three
 bo looks c = open 1 Three; bo counts = 1/0; bo sees c Three = done; bo looks c = open 0 Three$s$),
('a room stands between the chats of two, by what this reader finds',$s$
 ana starts c; bo enters c; cy enters c; bo writes ana Hi = waiting; cy tells c One; ana lists = c:One:open:1; ana counts = 1/1; ana accepts = done; ana lists = c:One:open:1+bo:Hi:open:1
 ana counts = 2/0; cy tells c Two; ana lists = c:Two:open:2+bo:Hi:open:1; ana blocks di; ana writes bo Hello; ana lists = bo:Hello:open:1+c:Two:open:2; ana mutes cy
 ana lists = bo:Hello:open:1; ana counts = 1/0; ana unmutes cy; ana sees c Two = done; ana lists = bo:Hello:open:1+c:Two:open:0; ana counts = 1/0$s$),
('somebody in two clubs has two rooms, and a new one is in no list',$s$
 ana starts c; bo starts d private; bo enters c; ana enters d; bo looks d = open 0 start; ana looks d = open 0 start; ana lists = -; bo tells c One; ana lists = c:One:open:1; ana tells d Two
 ana lists = d:Two:open:0+c:One:open:1; bo lists = d:Two:open:1+c:One:open:0; ana counts = 1/0; bo counts = 1/0; bo closes d; ana lists = d:Two:closed:0+c:One:open:1
 bo lists = d:Two:closed:1+c:One:open:0; ana reads d = ana*:Two; ana reads c = bo:One$s$),
('an account that stands in the way of writing is told first',$s$
 ana starts c; bo enters c; bo is suspended; di is suspended; bo tells c Hello = SAFETY_SUSPENDED; di tells c Hello = SAFETY_SUSPENDED; bo reads c = -; bo is free; di is free
 all switches message off; bo tells c Hello = SAFETY_NOT_OPEN; di tells c Hello = SAFETY_NOT_OPEN; ana tells c Hello = SAFETY_NOT_OPEN; bo reads c = -; bo looks c = open 0 start
 all switches message on; bo tells c Hello; ana reads c = bo:Hello$s$),
('without the age answer nothing of it is read',$s$
 ana starts c; bo enters c; ana tells c One; bo is unaged; bo looks c = PEOPLE_AGE_NEEDED; bo reads c = PEOPLE_AGE_NEEDED; bo lists = PEOPLE_AGE_NEEDED; bo counts = PEOPLE_AGE_NEEDED
 bo gets = PEOPLE_AGE_NEEDED; bo tells c Hello = PEOPLE_AGE_NEEDED; bo is aged; bo looks c = open 1 One$s$),
('a message of the profile before doesn''t go out under the next one',$s$
 ana starts c; bo enters c; bo goes; bo returns; bo enters c; bo retells c Hello = PROFILE_CHANGED; di goes; di returns; di retells c Hello = PROFILE_CHANGED; bo tells c Hello
 ana reads c = bo:Hello$s$),
('what was taken from somebody with their place is kept for a report, and what they left is not',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo tells c Two; ana tells c Three; bo gets = -; ana removes bo c; cy leaves c; bo gets = Three:ana+One:cy; cy gets = -
 ana tells c Four; bo gets = Three:ana+One:cy; bo enters c; bo gets = Three:ana+One:cy; bo reads c = -; ana tells c Five; bo gets = Three:ana+One:cy; bo reads c = ana:Five; ana gets = -
 10 days all; bo leaves c; bo gets = Three:ana+One:cy; 10 days all; bo gets = Three:ana+One:cy; 10 days all; bo gets = -$s$),
('so is what a block, a withdrawn consent or a hidden club takes away, and nothing that was written after the block',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; cy blocks bo; cy tells c Two; bo tells c Three; bo gets = One:cy; cy gets = -; cy unblocks bo; bo gets = -; cy gets = -
 bo reads c = cy:One+cy:Two+bo*:Three; cy is withdrawn; bo gets = Two:cy+One:cy; ana gets = Two:cy+One:cy; cy gets = -; cy is given; bo gets = -; ned hides c; bo gets = Two:cy+One:cy
 cy gets = Three:bo; ana gets = Three:bo+Two:cy+One:cy; cy drops Two = done; ned hides One; bo gets = -; ned restores c; bo gets = -; ana gets = -$s$),
('the first block that stands counts',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo blocks cy; cy tells c Two; cy blocks bo; cy tells c Three; bo gets = One:cy; bo unblocks cy; bo gets = Two:cy+One:cy
 cy unblocks bo; bo gets = -; bo reads c = cy:One+cy:Two+cy:Three$s$),
('a message is kept for thirty days, and a name that a moderator hid can still be reported',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo blocks cy; 29 days all; bo gets = One:cy; 2 days all; bo gets = -; ana tells c Two; ana removes bo c; bo gets = Two:ana
 ana is unnamed; bo gets = Two:ana; 29 days all; bo gets = Two:ana; ana goes; bo gets = Two:former; 1 days all; bo gets = -$s$),
('a block with the one who runs the club leaves what stood before it',$s$
 ana starts c; bo enters c; ana tells c One; ana blocks bo; ana tells c Two; bo reads c = NOT_FOUND; bo gets = One:ana; ana unblocks bo; bo gets = One:ana; bo reads c = NOT_FOUND$s$),
('a mute counts for it once the profile has closed',$s$
 ana starts c; bo enters c; cy enters c; cy tells c One; bo mutes cy; bo gets = -; ana mutes cy; ana unmutes cy; cy goes; bo gets = One:former; ana gets = -; bo unmutes cy
 bo gets = One:former; ana mutes cy; ana gets = -$s$),
('so does a block that stood then, also once it is undone, and none that came later',$s$
 ana starts c; bo enters c; cy enters c; di enters c; cy tells c One; bo blocks cy; cy tells c Two; cy goes; bo gets = One:former; bo unblocks cy; bo gets = One:former; di blocks cy
 di gets = -; ana removes di c; di gets = Two:former+One:former; bo leaves c; bo gets = -$s$),
('with a new profile somebody is new, in the room and for what was kept',$s$
 ana starts c; bo enters c; ana tells c One; bo tells c Two; bo blocks ana; bo gets = One:ana; bo goes; bo returns; bo gets = -; bo looks c = NOT_FOUND; bo unblocks ana; bo enters c
 bo reads c = -; ana reads c = ana*:One; bo tells c Three; bo reads c = bo*:Three; ana reads c = ana*:One+bo:Three; ned hides c; bo gets = -; ana gets = Three:bo+Two:former$s$);
-- end of stories
select is(pg_temp.plays(s.story),'',s.name) from s_story s order by s.n;

-- Who may call what, and how each runs.
create function pg_temp.parts() returns text[] language sql immutable as $$ select '{give_room,open_room,kept_apart,rooms_of,room_finds,room_has,room_message,room_view,send_to_room,read_room_chat,room_message_opens,read_room}'::text[] $$;
select is((select string_agg(p.proname||' '||r,', ' order by p.proname,r) from pg_proc p,unnest(array['anon','authenticated','service_role']) r where has_function_privilege(r,p.oid,'execute') and p.proname=any(pg_temp.parts())),
 'read_room authenticated','the new read is for somebody who is signed in, and the rest for nobody');
select is((select count(*)::integer from pg_proc p where p.prosecdef and p.proconfig=array['search_path=""'] and p.proname=any(pg_temp.parts()||'{keep_apart,club_now,end_club_place,send_message,mark_chat_seen,read_chat,chat_list,read_received_messages,message_opens,read_inbox_counts,is_party,events_view}')),24,'each runs as its owner, with an empty path');
select is((select string_agg(p.proname,' ' order by p.proname) from pg_proc p where p.provolatile='v' and p.proname=any(pg_temp.parts()||'{keep_apart,club_now,end_club_place,send_message,mark_chat_seen,read_chat,chat_list,read_received_messages,message_opens,read_inbox_counts,is_party,events_view}')),
 'club_now end_club_place give_room keep_apart mark_chat_seen open_room send_message send_to_room','and a read changes nothing');
select is((select string_agg(c.relname||' '||c.relrowsecurity||' '||(select count(*) from pg_policy p where p.polrelid=c.oid)||' '||(c.relacl::text ~ 'anon|authenticated|service_role'),', ' order by c.relname) from pg_class c where c.oid in ('public.club_rooms'::regclass,'public.room_marks'::regclass)),
 'club_rooms true 0 false, room_marks true 0 false','nobody reads or writes the tables themselves');

-- A club for the rest: bo and cy are in it, di came after the first message, eve left and ned was put out.
select pg_temp.step(x) from unnest(array['ana starts c request','bo enters c','cy enters c','eve enters c','ned enters c','cy tells c First','eve leaves c','ana removes ned c','di enters c','cy tells c Second']) x;
select is((select concat_ws(' ',k.kind,count(*),min(m.place)) from public.club_rooms r join public.conversations k on k.chat_id=r.chat_id join public.club_members m on m.club_id=r.club_id where r.club_id=pg_temp.id('c') group by k.kind),'room 4 member','a club that starts has its room in the same go');
select is((select count(*)::integer from public.clubs c where (select count(*) from public.club_rooms r join public.conversations k on k.chat_id=r.chat_id and k.kind='room' where r.club_id=c.club_id)<>1),0,'every club that stands has one');
select is(pg_temp.said(q),want,w) from (values
 (format('insert into public.club_rooms(chat_id,club_id) select chat_id,%L from public.conversations where kind=''room'' limit 1',pg_temp.id('c')),'23505 duplicate key value violates unique constraint "club_rooms_pkey"','a chat is the room of one club'),
 (format('with k as (insert into public.conversations(kind,at) values(''room'',now()) returning chat_id) insert into public.club_rooms(chat_id,club_id) select chat_id,%L from k',pg_temp.id('c')),'23505 duplicate key value violates unique constraint "club_rooms_club_id_key"','and a club has one'),
 ('insert into public.conversations(kind,at) values(''group'',now())','23514 new row for relation "conversations" violates check constraint "conversations_kind_check"','there is no other kind of group'),
 (format('insert into public.room_marks(member_id,chat_id,seen_at) values(%L,%L,now())',pg_temp.id('bo'),pg_temp.key()),'23503 insert or update on table "room_marks" violates foreign key constraint "room_marks_chat_id_fkey"','a mark is for a room')) v(q,want,w);

-- The answers.
select is((select jsonb_build_object('keys',(select array_agg(k order by k) from jsonb_object_keys(j) k),'me',j->'me'=to_jsonb(pg_temp.id('bo')),'room',(j->'room')-'at') from pg_temp.ask('bo',format('select public.read_room(%L)',pg_temp.id('c'))) j),
 jsonb_build_object('keys','["accountId","me","room","version","view"]'::jsonb,'me',true,'room',jsonb_build_object('chatId',pg_temp.room('c'),'other',jsonb_build_object('state','club','clubId',pg_temp.id('c'),'name','Club C'),'state','open','unread',2)),'the room by its club');
select is((select jsonb_build_object('keys',(select array_agg(k order by k) from jsonb_object_keys(j) k),'next',j->'next','seen',j->'seenByOther','last',j#>'{messages,1}') from pg_temp.ask('bo',format('select public.read_chat(%L,null)',pg_temp.room('c'))) j),
 (select jsonb_build_object('keys','["accountId","chat","me","messages","next","seenByOther","version","view"]'::jsonb,'next',null,'seen',null,'last',jsonb_build_object('messageId',m.message_id,'mine',false,'at',member_internal.moment(m.written_at),'state','shown','text','Second','wine',null,'photos','[]'::jsonb,
   'by',member_internal.person(pg_temp.id('cy')))) from public.messages m where m.message_id=pg_temp.id('Second')),'and a page of it, where nobody is told who has read what');
select is((select j-'operationKey'-'messageId'-'at'-'chatId' from pg_temp.send('bo',pg_temp.to_room('bo','c'),'Third','{}','f2472000-0000-4000-8000-00000000a001') j),'{"version":1,"kind":"send","state":"open","replayed":false}','a message is there at once');
select is(pg_temp.said('select public.read_room(null)')||' | '||pg_temp.said('select pg_temp.ask(null,''select public.read_room(gen_random_uuid())'')'),'22023 INBOX_REQUEST_INVALID | 42501 SETUP_AUTH_REQUIRED','a question has a club and somebody who asks');

-- A command, its key and its shape.
select is((select (a-'replayed')=(b-'replayed') and (b->>'replayed')::boolean and (select count(*)=1 from public.messages where text='Third') from pg_temp.send('bo',pg_temp.to_room('bo','c'),'Third','{}','f2472000-0000-4000-8000-00000000a001') a,
 pg_temp.send('bo',pg_temp.to_room('bo','c'),'Third','{}','f2472000-0000-4000-8000-00000000a001') b),true,'a key sends once');
select is(pg_temp.said('select pg_temp.send(''bo'',pg_temp.to_room(''bo'',''c''),''Other'',''{}'',''f2472000-0000-4000-8000-00000000a001'')'),'23505 INBOX_KEY_CONFLICT','and another message under it is refused');
update public.surface_switches set is_on=true where kind='producer_page';
select is(pg_temp.said(format('select pg_temp.send(''bo'',%L,''x'')',j)),want,w) from (values
 (pg_temp.to_room('bo','c')-'from','22023 INBOX_REQUEST_INVALID','without the profile it is from'),(pg_temp.to_room('bo','c')||'{"clubId":"x"}','22023 INBOX_REQUEST_INVALID','with something else beside'),
 (jsonb_build_object('kind','room','clubId',pg_temp.id('c'),'from',pg_temp.id('bo')),'22023 INBOX_REQUEST_INVALID','by the club'),(pg_temp.to_room('bo','c')||'{"chatId":7}','22023 INBOX_REQUEST_INVALID','with a number'),
 (jsonb_build_object('kind','chat','chatId',pg_temp.room('c')),'42501 INBOX_NOT_FOUND','as a chat of two'),(jsonb_build_object('kind','as_page','chatId',pg_temp.room('c'),'from',pg_temp.id('bo')),'42501 INBOX_NOT_FOUND','as a page'),
 (jsonb_build_object('kind','room','chatId',pg_temp.id('c'),'from',pg_temp.id('bo')),'42501 INBOX_NOT_FOUND','with the id of the club for that of the room')) v(j,want,w);
select is(pg_temp.said(format('select public.accept_chat(pg_temp.key(),%L)',jsonb_build_object('kind','accept','chatId',pg_temp.room('c'))))||' | '||pg_temp.said(format('select public.leave_chat(pg_temp.key(),%L)',jsonb_build_object('kind','leave','chatId',pg_temp.room('c'),'onlyRequest',false))),
 '42501 INBOX_NOT_FOUND | 42501 INBOX_NOT_FOUND','nobody says yes to a room, and leaves it only with the club');

-- Photos, a wine and how many.
insert into public.member_media(media_id,owner_actor_id,operation_key,source_sha256,source_bytes,rights,rights_version,stored_at,sha256,stored_bytes,width,height)
 select pg_temp.key(),pg_temp.actor(n),pg_temp.key(),repeat('a',64),10,'took_it','media-rights-1',now(),repeat('b',64),10,800,600 from unnest('{bo,cy}'::text[]) n;
create function pg_temp.picture(p text) returns jsonb language sql as $$ select jsonb_build_object('photos',jsonb_agg(jsonb_build_object('mediaId',m.media_id,'description','A label'))) from public.member_media m where m.owner_actor_id=pg_temp.actor(p) $$;
create function pg_temp.wine(p uuid) returns jsonb language sql as $$ select jsonb_build_object('wine',jsonb_build_object('wineId',p,'editionId',null)) $$;
with w as (insert into public.wine_pages(added_by,producer,name,style) values(pg_temp.id('ned'),'Suite 0247','Red','red') returning wine_id) insert into s_id(name,id) select 'red',wine_id from w;
select is(pg_temp.wrote('bo',pg_temp.to_room('bo','c'),'Look',pg_temp.picture('bo')||pg_temp.wine(pg_temp.id('red'))),'open','a message can have photos and a wine from the start');
select is((select concat_ws(' ',j->>'text',j#>>'{wine,producer}',j#>>'{photos,0,description}',jsonb_array_length(j->'photos'),j#>>'{by,displayName}') from jsonb_path_query(pg_temp.ask('di',format('select public.read_chat(%L,null)',pg_temp.room('c'))),'$.messages[last]') j),'Look Suite 0247 A label 1 Bo','and everybody in the room finds them');
select is(pg_temp.said(q),want,w)||E'\n'||is(pg_temp.after('select pg_temp.said('||quote_literal(q)||')','select count(*) from public.messages where text=''x'''),'0','and nothing of it is left') from (values
 ('select pg_temp.send(''bo'',pg_temp.to_room(''bo'',''c''),''x'',pg_temp.picture(''cy''))','42501 MEDIA_NOT_FOUND','somebody else''s photo'),
 ('select pg_temp.send(''bo'',pg_temp.to_room(''bo'',''c''),''x'',pg_temp.picture(''cy'')||pg_temp.wine(pg_temp.id(''x'')))','42501 INBOX_WINE_NOT_FOUND','a wine that isn''t there is named before a photo'),
 ('update public.write_allowances set hourly=1 where action=''message'';select pg_temp.send(''bo'',pg_temp.to_room(''bo'',''c''),''x'',pg_temp.picture(''cy'')||pg_temp.wine(pg_temp.id(''x'')))','54000 SAFETY_SLOW_DOWN','and too many before that')) v(q,want,w);
select is((select string_agg(x.action||' '||x.n,', ' order by x.action) from (select u.action,count(*) n from member_internal.allowance_uses u where u.actor_id=pg_temp.actor('bo') and u.action like 'message%' group by 1) x),'message 2','a message counts as one, and never as a request');

-- Long rooms. bo muted di, who wrote every third of 153 messages, so 102 are left.
select pg_temp.step('ana starts long'),pg_temp.step('bo enters long'),pg_temp.step('di enters long'),pg_temp.step('bo mutes di');
insert into public.messages(chat_id,writer_id,text,written_at) select pg_temp.room('long'),pg_temp.id(case when n%3=0 then 'di' else 'ana' end),'m'||n,clock_timestamp()+n*interval '1 millisecond' from generate_series(1,153) n;
insert into s_id(name,id) select m.text,m.message_id from public.messages m where m.chat_id=pg_temp.room('long');
create function pg_temp.page(who text,p_before text) returns jsonb language sql as $$ select pg_temp.ask(who,format('select public.read_chat(%L,%L)',pg_temp.room('long'),p_before)) $$;
select is((with recursive p(n,j) as (select 1,pg_temp.page('bo',null) union all select n+1,pg_temp.page('bo',j->>'next') from p where j->>'next' is not null) select string_agg(jsonb_array_length(j->'messages')||' '||(j#>>'{messages,0,text}')||' '||(j#>>'{messages,-1,text}'),', ' order by n) from p),
 '50 m79 m152, 50 m4 m77, 2 m1 m2','a page is fifty that this reader finds, newest first, and the next goes on where it ended');
select is(pg_temp.step('bo looks long')||' | '||pg_temp.step('di looks long')||' | '||pg_temp.after('select pg_temp.step(''bo unmutes di'')','select pg_temp.step(''bo looks long'')'),'open 100 m152 | open 100 m153 | open 100 m153','and new ones are counted up to a hundred');

-- Who can see a message, report it, and judge a report of it. `see report party`, each y or n.
create function pg_temp.may(who text,p text) returns text language sql as $$
 select concat(case when member_internal.can_see(pg_temp.actor(who),'message',pg_temp.id(p)) then 'y' else 'n' end,case when member_internal.could_open(pg_temp.actor(who),'message',pg_temp.id(p)) then 'y' else 'n' end,
  case when member_internal.is_party(pg_temp.actor(who),'message',pg_temp.id(p)) then 'y' else 'n' end) $$;
create function pg_temp.all_may(p text) returns text language sql as $$ select string_agg(w.name||' '||pg_temp.may(w.name,p),', ' order by w.name) from pg_temp.s_who w $$;
select is(pg_temp.all_may('First'),'ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','whoever was in the club when it was written can report it, and nobody of the club judges that');
select is(pg_temp.all_may('Second'),'ana yyy, bo yyy, cy yyy, di yyy, eve nny, ned nny','also what was written after somebody was out');
create temporary table s_case(n integer generated always as identity,first text,p text,want text,why text);
insert into s_case(first,p,want,why) values
 ('bo blocks cy','First','ana yyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','a block takes it from the reader, who can report it all the same'),
 ('cy blocks bo','First','ana yyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','whoever made it'),
 ('bo mutes cy','First','ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','a mute takes it from nobody''s rights'),
 ('cy is withdrawn','First','ana nyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','nor does a withdrawn consent, for a report'),
 ('ned hides c','First','ana nyy, bo nyy, cy nyy, di nny, eve nyy, ned nyy','nor a moderator who hides the club'),
 ('ana closes c','First','ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','a closed club keeps its room'),
 ('ned hides First','First','ana nny, bo nny, cy nny, di nny, eve nny, ned nny','a message that a moderator hid can''t be reported again'),
 ('cy drops First','First','ana nny, bo nny, cy nny, di nny, eve nny, ned nny','nor one that its writer took back'),
 ('bo leaves c;bo enters c','First','ana yyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','somebody who comes back can report what was there in the time before'),
 ('ned enters c','First','ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','also when they had been put out'),
 ('29 days all','First','ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','for thirty days'),
 ('31 days all','First','ana yyy, bo yyy, cy yyy, di nny, eve nnn, ned nnn','and not longer, when they can judge again'),
 ('cy goes','First','ana yyy, bo yyy, cy nyy, di nny, eve nyy, ned nyy','the message of a closed profile stays'),
 ('bo mutes cy;cy goes;bo unmutes cy','First','ana yyy, bo yyy, cy nyy, di nny, eve nyy, ned nyy','a mute that stood when it closed hides it in the room, and not from a report'),
 ('bo blocks cy;cy goes;bo unblocks cy','First','ana yyy, bo nyy, cy nyy, di nny, eve nyy, ned nyy','a block that stood then hides it for good'),
 ('bo is unaged','First','ana yyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','without the age answer nothing is seen'),
 ('bo is off','First','ana yyy, bo nyy, cy yyy, di nny, eve nyy, ned nyy','nor with an account that is turned off');
select is(pg_temp.after(format('select pg_temp.step(x) from unnest(%L::text[]) x',string_to_array(s.first,';')),format('select pg_temp.all_may(%L)',s.p)),s.want,s.why) from s_case s order by s.n;
select is(pg_temp.after('update public.clubs set access=''private'',private_since=now() where club_id=pg_temp.id(''c'')','select pg_temp.all_may(''First'')||'' | ''||pg_temp.step(''bo looks c'')'),'ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy | open 2 Look','a private club has its room as any other');
select is(pg_temp.after('select pg_temp.moderate(''club'',pg_temp.id(''c''),''hide'')','select string_agg(pg_temp.may(w.name,''m1''),'' '' order by w.name) from s_who w'),'yyy yyy nnn yyy nnn nnn','and of another club it says nothing');
select is((select concat_ws(' ',f.words='First',f.author_member_id=pg_temp.id('cy'),f.shared,member_internal.is_unsigned('message',pg_temp.id('First'),now()),member_internal.written_as('message',pg_temp.id('First')) is null) from member_internal.item_facts('message',pg_temp.id('First')) f),'t t f f t','to a case it is what its writer wrote, in their own name');

select is(pg_temp.after('select pg_temp.step(''ana removes di c'')','select pg_temp.all_may(''First'')'),'ana yyy, bo yyy, cy yyy, di nny, eve nyy, ned nyy','nor what was there before somebody came in who was put out since');
select is(pg_temp.after(format('insert into public.club_members(club_id,actor_id,member_id,place,since) values(%L,%L,%L,''asked'',now()-interval ''1 day'');select pg_temp.step(''ned hides long'')',pg_temp.id('long'),pg_temp.actor('eve'),pg_temp.id('eve')),
 'select pg_temp.may(''eve'',''m1'')||'' ''||pg_temp.step(''eve gets'')'),'nnn -','somebody who waits to be let in can read and report nothing, also when the club is hidden');
select is(pg_temp.after(format('insert into public.club_endings(club_id,actor_id,member_id,place,since,ended_at,ended_by) values(%L,%L,%L,''asked'',now()-interval ''1 day'',clock_timestamp()+interval ''2 hours'',''other'')',pg_temp.id('c'),pg_temp.actor('di'),pg_temp.id('di')),
 'select pg_temp.may(''di'',''First'')||'' ''||pg_temp.step(''di gets'')'),'nny -','somebody who only waited to be let in could read nothing then, and reports nothing');

-- A place whose row should be gone opens nothing: the block here came past everything that ends a place.
select is(pg_temp.after('set local session_replication_role=replica;insert into public.member_blocks(blocker_actor_id,blocked_actor_id,member_id) values(pg_temp.actor(''ana''),pg_temp.actor(''bo''),pg_temp.id(''bo''));set local session_replication_role=origin',
 'select pg_temp.said(''select pg_temp.step(''''bo looks c'''')'')||'' | ''||pg_temp.may(''bo'',''First'')||'' | ''||pg_temp.step(''bo lists'')'),'42501 INBOX_NOT_FOUND | nyy | -','nor in a list');

-- A mark is never refused for an age answer, a consent or a suspension, in whatever club.
select is(pg_temp.after(format('select pg_temp.step(x) from unnest(%L::text[]) x',array['ana starts p private','ana starts q request','bo enters p','bo enters q','ana tells p Inp','ana tells q Inq','ana closes q','bo is '||s]),
 'select concat_ws('' '',pg_temp.step(''bo sees p Inp''),pg_temp.step(''bo sees q Inq''),pg_temp.step(''bo sees c Look''),pg_temp.said(''select pg_temp.step(''''eve sees p Inp'''')''))'),'done done done 42501 INBOX_NOT_FOUND',s||': the mark moves') from unnest(array['unaged','withdrawn','suspended','aged']) s;

-- What is kept when a profile closes, and for whom.
create function pg_temp.kept() returns text language sql as $$ select coalesce(string_agg(k.it,', ' order by k.it),'none') from (select pg_temp.name(x.member_id)||' '||(select w.name from pg_temp.s_who w where w.actor=x.actor_id)||' '||concat_ws(' ',case when x.blocked_since is not null then 'block' end,case when x.muted then 'mute' end) it from public.closed_apart x) k $$;
select is(pg_temp.after('select pg_temp.step(x) from unnest(array[''bo blocks cy'',''di mutes cy'',''cy mutes ana'',''cy blocks eve'',''eve blocks cy'',''eve mutes cy'',''cy goes'']) x','select pg_temp.kept()'),'cy bo block, cy di mute, cy eve block mute','somebody who wrote in a room leaves who stood in a block with them and who had muted them');
select is(pg_temp.after('select pg_temp.step(x) from unnest(array[''bo mutes ned'',''ned writes ana Hey'',''ned goes'']) x','select pg_temp.kept()'),'none','and somebody who wrote in none leaves nothing');
select is(pg_temp.after('select pg_temp.step(x) from unnest(array[''bo mutes cy'',''cy drops First'',''cy drops Second'',''cy goes'']) x','select pg_temp.kept()'),'cy bo mute','also when they took all of it back');

-- Time. The clock steps back by an hour: what comes next is later all the same.
update public.conversations k set at=k.at+interval '1 hour' where k.chat_id=pg_temp.room('c');
update public.messages m set written_at=m.written_at+interval '1 hour' where m.message_id=pg_temp.id('Look');
update public.conversations k set at=(select max(m.written_at) from public.messages m where m.chat_id=k.chat_id) where k.chat_id=pg_temp.room('c');
select is(pg_temp.after('select pg_temp.step(''eve enters c'')','select pg_temp.step(''eve reads c'')||'' ''||pg_temp.step(''eve looks c'')'),'- open 0 start','somebody who comes in then doesn''t find what was there before');
select is(pg_temp.after('select pg_temp.step(''eve enters c'');select pg_temp.step(''eve tells c Later'')','select pg_temp.step(''eve reads c'')||'' ''||pg_temp.step(''bo looks c'')'),'eve*:Later open 3 Later','and what they write comes after it');
select is(pg_temp.after('select pg_temp.step(''ana removes di c'');select pg_temp.step(''bo tells c Later'')','select pg_temp.may(''di'',''Look'')||'' ''||pg_temp.may(''di'',''Later'')||'' ''||pg_temp.step(''di gets'')'),'nyy nny Look:bo+Second:cy','what somebody could read is theirs to report after they were put out, and what came later is not');
select is(pg_temp.after('select pg_temp.step(''eve enters c''),pg_temp.step(''ana removes eve c''),pg_temp.step(''ana tells c After''),pg_temp.step(''ana tells c Then'')','select concat_ws('' '',pg_temp.step(''eve gets''),pg_temp.may(''eve'',''After''),pg_temp.may(''eve'',''Then''),pg_temp.may(''bo'',''After''))'),'- nny nny yyy','also for somebody who came in and was put out in that hour');
select is(pg_temp.after('select pg_temp.step(''ana removes cy c'');update public.club_endings e set ended_at=e.ended_at+interval ''3 hours'';select pg_temp.step(''ana tells c After'')','select concat_ws('' '',pg_temp.may(''cy'',''First''),pg_temp.may(''cy'',''After''),(select m.written_at>(select max(e.ended_at) from public.club_endings e) from public.messages m where m.message_id=pg_temp.id(''After'')))'),'nyy nny t','and where only an end was ahead');
select is((select count(*)::integer from public.club_endings e where e.club_id=pg_temp.id('c') and e.ended_at<=e.since),0,'a place ends after it began');

-- A note on a wine of a tasting: whoever muted its writer doesn't find it, until that profile closes.
select pg_temp.step('bo unmutes di');
create function pg_temp.notes(who text) returns text language sql as $$ select pg_temp.list(array(select pg_temp.person(x->'person')||':'||(x->>'words') from jsonb_array_elements(pg_temp.ask(who,format('select public.read_club_events(%L)',
 jsonb_build_object('view','notes','eventId',(select w.event_id from public.event_wines w where w.pour_id=pg_temp.id('pour')),'pourId',pg_temp.id('pour'))))#>'{body,rows}') x)) $$;
with e as (insert into public.club_events(club_id,title,about,audience,blind,starts_local,time_zone,starts_at,ends_at,minutes,area,address,seats,changed_by,planned_at) select pg_temp.id('c'),'Tasting',null,'club',false,now() at time zone 'UTC'-interval '1 hour','Africa/Abidjan',now()-interval '1 hour',now()+interval '1 hour',120,null,null,null,pg_temp.id('ana'),now()-interval '2 days' returning event_id),
 w as (insert into public.event_wines(event_id,wine_id,position,shown_at) select event_id,pg_temp.id('red'),1,now() from e returning pour_id) insert into s_id(name,id) select 'pour',pour_id from w;
insert into public.event_rsvps(event_id,actor_id,member_id,seat,since) select w.event_id,pg_temp.actor(n),pg_temp.id(n),'going',now() from unnest('{bo,cy,di}'::text[]) n,public.event_wines w where w.pour_id=pg_temp.id('pour');
with n as (insert into public.event_notes(event_id,pour_id,actor_id,member_id,words,written_at) select w.event_id,w.pour_id,pg_temp.actor(x.who),pg_temp.id(x.who),x.words,now()-x.i*interval '1 minute' from (values('cy','Plum',3),('bo','Oak',2),('di','Salt',1)) x(who,words,i),
 public.event_wines w where w.pour_id=pg_temp.id('pour') returning note_id,words) insert into s_id(name,id) select words,note_id from n;
select is(pg_temp.after(format('select pg_temp.step(x) from unnest(%L::text[]) x',string_to_array(f,';')),'select pg_temp.notes(''bo'')'),want,w) from (values
 ('ana is on','cy:Plum+bo:Oak+di:Salt','the notes on a wine, the first one first'),('bo mutes cy','bo:Oak+di:Salt','without those of somebody this reader muted'),('cy mutes bo','cy:Plum+bo:Oak+di:Salt','a mute goes one way'),
 ('bo mutes cy;bo mutes di','bo:Oak','their own note stays'),('bo mutes cy;cy goes','former:Plum+bo:Oak+di:Salt','and once that profile is closed its note is there again, without a name'),
 ('bo mutes cy;cy is unnamed','bo:Oak+di:Salt','a name that a moderator hid changes nothing in that'),('bo mutes cy;cy is suspended','bo:Oak+di:Salt','nor does a suspension'),('bo mutes cy;cy is withdrawn','bo:Oak+di:Salt','nor a withdrawn consent'),
 ('bo mutes cy;bo unmutes cy','cy:Plum+bo:Oak+di:Salt','without the mute it is back')) v(f,want,w);
select is(pg_temp.after('select pg_temp.step(''bo mutes cy'')','select concat_ws('' '',member_internal.can_see(pg_temp.actor(''bo''),''event_note'',pg_temp.id(''Plum'')),member_internal.could_open(pg_temp.actor(''bo''),''event_note'',pg_temp.id(''Plum'')))'),'t t','a muted note can still be reported');

-- Whoever isn't in a club waits for nothing of it. Here each wait for a club fails.
create function pg_temp.no_wait() returns void language plpgsql as $f$ begin
 create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language plpgsql volatile security definer set search_path='' as $l$ begin raise exception using errcode='55P03',message='WAITS_FOR_CLUB';end $l$;end $f$;
select is(pg_temp.after('select pg_temp.no_wait()','select string_agg(pg_temp.said(format(''select pg_temp.send(%L,pg_temp.to_room(%1$L,''''c''''),''''x'''')'',w.name)),'', '' order by w.name) from s_who w where w.name in (''bo'',''eve'')'),
 '55P03 WAITS_FOR_CLUB, 42501 INBOX_NOT_FOUND','a message waits for the club, and somebody who isn''t in it is told so before any wait');
-- And what it found before the wait is asked once more: here they were put out while they waited.
select is(pg_temp.after($q$create or replace function member_internal.lock_item(p_kind text,p_item uuid) returns void language sql volatile security definer set search_path='' as $l$ delete from public.club_members m where m.club_id=p_item and m.place='member' $l$$q$,
 'select pg_temp.said(''select pg_temp.send(''''bo'''',pg_temp.to_room(''''bo'''',''''c''''),''''x'''')'')'),'42501 INBOX_NOT_FOUND','somebody who was put out while their message waited doesn''t send it');
-- The locks of a message: the club before anything of the chat, and the rules are asked once more when it is held.
select is((select string_agg(x[1],' ') from pg_proc p,regexp_matches(p.prosrc,'(rooms_of|hold_profile|lock_item|for no key update|end loop|assert_can_act|name_wine|insert into|attach_media)','g') x where p.proname='send_to_room'),'rooms_of hold_profile lock_item for no key update end loop assert_can_act name_wine insert into attach_media','the locks of a message come in this order');

-- The undo.
select lives_ok($down$do $$begin
 if exists(select 1 from public.messages t join public.club_rooms r on r.chat_id=t.chat_id where r.club_id='f2479999-0000-4000-8000-000000000000') then
  raise exception using errcode='55000',message='CLUB_ROOMS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'rooms alone don''t stop the undo');
select throws_ok($down$do $$begin
 if exists(select 1 from public.messages t join public.club_rooms r on r.chat_id=t.chat_id) then
  raise exception using errcode='55000',message='CLUB_ROOMS_DOWN_REQUIRES_NO_ROWS';end if;
end $$;$down$,'55000','CLUB_ROOMS_DOWN_REQUIRES_NO_ROWS','the undo stops while there is a message in one');
select * from finish();
