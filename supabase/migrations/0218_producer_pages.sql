-- 0218: producer pages: add one, claim it, a moderator's decision, the team and its page. The contract is src/domains/pilot/producers/port.ts.
-- Not here yet, and refused or left out of every answer: photos on a page, following one, notices, and posts, messages, lessons and labels
-- as a page. Additive: seven tables, one index on wine_pages, triggers on member_profiles and member_blocks, three functions.
-- Requires 0217. Replaces 0217's item_facts, can_see, could_open and is_party, which learn the kind `producer_page`.
--
-- A PAGE is a shared thing, no account. Every command is a person's, who has a place on its team now. A TEAM is an accepted claim, and has its id.
-- WHO IS ON A TEAM is said to that team and to nobody else: public_producers and the four views for everyone name no person at all.
-- THE LAST MANAGER can't leave, step down or be removed unnoticed: they are refused, or say that the team ends.
-- A PROFILE THAT CLOSES, by any path, leaves its teams, takes back its claims and wipes their words. A BLOCK ends the invitations between two.
-- LOCKS: the account, one's own profile, the moderator's grant, the two people (lock_pair), the page (lock_item), the person (assert_can_act).
--
-- Refusals (SQLSTATE, message): 22023 REQUEST_INVALID and SELF, 23505 KEY_CONFLICT, 42501 NOT_FOUND, NOT_ON_TEAM, MANAGERS_ONLY and HIDDEN, PT409
-- EXISTS, CLAIMED, STALE, GONE, LAST_MANAGER, PERSON_UNAVAILABLE and FULL, each after PRODUCER_, and those of 0199 to 0206.
do $$begin
 if to_regprocedure('public.read_lessons(jsonb)') is null then
  raise exception using errcode='55000',message='PRODUCER_PAGES_REQUIRES_0217';end if;
end $$;

-- What \p{M} is, for a bracket expression: the marks that belong to a letter in many alphabets. Postgres has no class for them.
create function member_internal.letter_marks() returns text language sql immutable set search_path='' as $$ select
  '\u0300-\u036f\u0483-\u0489\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u0711\u0730-\u074a\u07a6-\u07b0\u07eb-\u07f3\u07fd\u0816-\u0819\u081b-\u0823\u0825-\u0827\u0829-\u082d\u0859-\u085b\u0897-\u089f\u08ca-\u08e1\u08e3-\u0903\u093a-\u093c\u093e-\u094f\u0951-\u0957\u0962\u0963\u0981-\u0983\u09bc\u09be-\u09c4\u09c7\u09c8\u09cb-\u09cd\u09d7\u09e2\u09e3\u09fe\u0a01-\u0a03\u0a3c\u0a3e-\u0a42\u0a47\u0a48\u0a4b-\u0a4d\u0a51\u0a70\u0a71\u0a75\u0a81-\u0a83\u0abc\u0abe-\u0ac5\u0ac7-\u0ac9\u0acb-\u0acd\u0ae2\u0ae3\u0afa-\u0aff\u0b01-\u0b03\u0b3c\u0b3e-\u0b44\u0b47\u0b48\u0b4b-\u0b4d\u0b55-\u0b57\u0b62\u0b63\u0b82\u0bbe-\u0bc2\u0bc6-\u0bc8\u0bca-\u0bcd\u0bd7\u0c00-\u0c04\u0c3c\u0c3e-\u0c44\u0c46-\u0c48\u0c4a-\u0c4d\u0c55\u0c56\u0c62\u0c63\u0c81-\u0c83\u0cbc\u0cbe-\u0cc4\u0cc6-\u0cc8\u0cca-\u0ccd\u0cd5\u0cd6\u0ce2\u0ce3\u0cf3\u0d00-\u0d03\u0d3b\u0d3c'||
  '\u0d3e-\u0d44\u0d46-\u0d48\u0d4a-\u0d4d\u0d57\u0d62\u0d63\u0d81-\u0d83\u0dca\u0dcf-\u0dd4\u0dd6\u0dd8-\u0ddf\u0df2\u0df3\u0e31\u0e34-\u0e3a\u0e47-\u0e4e\u0eb1\u0eb4-\u0ebc\u0ec8-\u0ece\u0f18\u0f19\u0f35\u0f37\u0f39\u0f3e\u0f3f\u0f71-\u0f84\u0f86\u0f87\u0f8d-\u0f97\u0f99-\u0fbc\u0fc6\u102b-\u103e\u1056-\u1059\u105e-\u1060\u1062-\u1064\u1067-\u106d\u1071-\u1074\u1082-\u108d\u108f\u109a-\u109d\u135d-\u135f\u1712-\u1715\u1732-\u1734\u1752\u1753\u1772\u1773\u17b4-\u17d3\u17dd\u180b-\u180d\u180f\u1885\u1886\u18a9\u1920-\u192b\u1930-\u193b\u1a17-\u1a1b\u1a55-\u1a5e\u1a60-\u1a7c\u1a7f\u1ab0-\u1add\u1ae0-\u1aeb\u1b00-\u1b04\u1b34-\u1b44\u1b6b-\u1b73\u1b80-\u1b82\u1ba1-\u1bad\u1be6-\u1bf3\u1c24-\u1c37\u1cd0-\u1cd2\u1cd4-\u1ce8\u1ced\u1cf4\u1cf7-\u1cf9\u1dc0-\u1dff\u20d0-\u20f0\u2cef-\u2cf1\u2d7f\u2de0-\u2dff\u302a-\u302f\u3099\u309a\ua66f-\ua672\ua674-\ua67d\ua69e\ua69f\ua6f0\ua6f1\ua802\ua806\ua80b\ua823-\ua827\ua82c\ua880\ua881'||
  '\ua8b4-\ua8c5\ua8e0-\ua8f1\ua8ff\ua926-\ua92d\ua947-\ua953\ua980-\ua983\ua9b3-\ua9c0\ua9e5\uaa29-\uaa36\uaa43\uaa4c\uaa4d\uaa7b-\uaa7d\uaab0\uaab2-\uaab4\uaab7\uaab8\uaabe\uaabf\uaac1\uaaeb-\uaaef\uaaf5\uaaf6\uabe3-\uabea\uabec\uabed\ufb1e\ufe00-\ufe0f\ufe20-\ufe2f\U000101fd\U000102e0\U00010376-\U0001037a\U00010a01-\U00010a03\U00010a05\U00010a06\U00010a0c-\U00010a0f\U00010a38-\U00010a3a\U00010a3f\U00010ae5\U00010ae6\U00010d24-\U00010d27\U00010d69-\U00010d6d\U00010eab\U00010eac\U00010efa-\U00010eff\U00010f46-\U00010f50\U00010f82-\U00010f85\U00011000-\U00011002\U00011038-\U00011046\U00011070\U00011073\U00011074\U0001107f-\U00011082\U000110b0-\U000110ba\U000110c2\U00011100-\U00011102\U00011127-\U00011134\U00011145\U00011146\U00011173\U00011180-\U00011182\U000111b3-\U000111c0\U000111c9-\U000111cc\U000111ce\U000111cf\U0001122c-\U00011237\U0001123e\U00011241\U000112df-\U000112ea\U00011300-\U00011303\U0001133b\U0001133c'||
  '\U0001133e-\U00011344\U00011347\U00011348\U0001134b-\U0001134d\U00011357\U00011362\U00011363\U00011366-\U0001136c\U00011370-\U00011374\U000113b8-\U000113c0\U000113c2\U000113c5\U000113c7-\U000113ca\U000113cc-\U000113d0\U000113d2\U000113e1\U000113e2\U00011435-\U00011446\U0001145e\U000114b0-\U000114c3\U000115af-\U000115b5\U000115b8-\U000115c0\U000115dc\U000115dd\U00011630-\U00011640\U000116ab-\U000116b7\U0001171d-\U0001172b\U0001182c-\U0001183a\U00011930-\U00011935\U00011937\U00011938\U0001193b-\U0001193e\U00011940\U00011942\U00011943\U000119d1-\U000119d7\U000119da-\U000119e0\U000119e4\U00011a01-\U00011a0a\U00011a33-\U00011a39\U00011a3b-\U00011a3e\U00011a47\U00011a51-\U00011a5b\U00011a8a-\U00011a99\U00011b60-\U00011b67\U00011c2f-\U00011c36\U00011c38-\U00011c3f\U00011c92-\U00011ca7\U00011ca9-\U00011cb6\U00011d31-\U00011d36\U00011d3a\U00011d3c\U00011d3d\U00011d3f-\U00011d45\U00011d47\U00011d8a-\U00011d8e\U00011d90\U00011d91'||
  '\U00011d93-\U00011d97\U00011ef3-\U00011ef6\U00011f00\U00011f01\U00011f03\U00011f34-\U00011f3a\U00011f3e-\U00011f42\U00011f5a\U00013440\U00013447-\U00013455\U0001611e-\U0001612f\U00016af0-\U00016af4\U00016b30-\U00016b36\U00016f4f\U00016f51-\U00016f87\U00016f8f-\U00016f92\U00016fe4\U00016ff0\U00016ff1\U0001bc9d\U0001bc9e\U0001cf00-\U0001cf2d\U0001cf30-\U0001cf46\U0001d165-\U0001d169\U0001d16d-\U0001d172\U0001d17b-\U0001d182\U0001d185-\U0001d18b\U0001d1aa-\U0001d1ad\U0001d242-\U0001d244\U0001da00-\U0001da36\U0001da3b-\U0001da6c\U0001da75\U0001da84\U0001da9b-\U0001da9f\U0001daa1-\U0001daaf\U0001e000-\U0001e006\U0001e008-\U0001e018\U0001e01b-\U0001e021\U0001e023\U0001e024\U0001e026-\U0001e02a\U0001e08f\U0001e130-\U0001e136\U0001e2ae\U0001e2ec-\U0001e2ef\U0001e4ec-\U0001e4ef\U0001e5ee\U0001e5ef\U0001e6e3\U0001e6e6\U0001e6ee\U0001e6ef\U0001e6f5\U0001e8d0-\U0001e8d6\U0001e944-\U0001e94a\U000e0100-\U000e01ef' $$;
-- `producerNameKey` of names.ts. The same rows hold both: src/test/contracts/pilot-producer-matrix.test.ts.
create function member_internal.producer_key(p text) returns text language sql immutable set search_path='' as $$
 select btrim(regexp_replace(translate(replace(replace(replace(lower(translate(regexp_replace(normalize(p,nfkd),
   '[''\u2018\u2019\u02b9-\u02bf\u0300-\u036f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]','','g'),
   (select string_agg(chr(117974+i),'' order by i) from generate_series(0,35) i),'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') collate "und-x-icu"),
   'œ','oe'),'æ','ae'),'ß','ss'),'øłđıς','oldiσ') collate "und-x-icu",'[^[:alpha:][:digit:]'||member_internal.letter_marks()||']+',' ','g')) $$;
-- `producerSearchWords`, with a space before each word.
create function member_internal.producer_search(p text) returns text language sql immutable set search_path='' as $$ select ' '||member_internal.producer_key(p)||' '||member_internal.producer_key(regexp_replace(p,'[''\u2018\u2019\u02b9-\u02bf]',' ','g')) $$;
create function member_internal.producer_name_ok(p text) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p)+regexp_count(p,'[\U00010000-\U0010ffff]')<=200 and p !~ '^ | $' and k.words[1]<>'' and not (k.words[1]='terroir' and (k.words[2] is null or member_internal.handle_reserved(k.words[2])))
  and p collate "und-x-icu" ~ ('^[[:alpha:][:digit:]'||member_internal.letter_marks()||' \u200c\u200d''\u2018\u2019.,&()\[\]/+:\u00b7\u30fb\u00b0\u2013-]+$')
  and normalize(p,nfc) !~ ('['||member_internal.letter_marks()||']{4}'),false) from (select string_to_array(member_internal.producer_key(p),' ') words) k $$;
-- A person's words, with line breaks and trimmed. `region` is one line, without what hides or turns text round.
create function member_internal.producer_words_ok(p jsonb,p_most integer,p_line boolean) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(p)='string' and member_internal.words_ok(p#>>'{}',p_most) and p#>>'{}' !~ '^[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]|[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
  and (not p_line or p#>>'{}' !~ '[\u0001-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]'),false) $$;
create table public.producer_pages (
 page_id uuid primary key default gen_random_uuid(),name text not null check(member_internal.producer_name_ok(name)),
 name_key text not null generated always as (member_internal.producer_key(name)) stored,search_words text not null generated always as (member_internal.producer_search(name)) stored,
 country text not null check(country ~ '^[A-Z]{2}$'),region text,about text,version integer not null default 1 check(version>=1),
 added_by uuid not null references public.member_profiles(member_id) on delete restrict,added_at timestamptz not null default clock_timestamp());
create index producer_pages_name_idx on public.producer_pages(left(name_key,60) collate "C",page_id);
-- Hashes, because a key can be longer than its name and an ordered index refuses long values.
create index producer_pages_key_idx on public.producer_pages using hash(name_key);
create index wine_pages_producer_key_idx on public.wine_pages using hash(member_internal.producer_key(producer));
create table public.producer_claims (
 claim_id uuid primary key default gen_random_uuid(),page_id uuid not null references public.producer_pages(page_id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,statement text not null check(char_length(statement)<=1000),
 state text not null default 'waiting' check(state in ('waiting','accepted','declined','closed','withdrawn','ended','taken_away')),
 made_at timestamptz not null default clock_timestamp(),decided_at timestamptz,state_since timestamptz not null default clock_timestamp());
create unique index producer_claims_one_team_idx on public.producer_claims(page_id) where state='accepted';
create unique index producer_claims_one_waiting_idx on public.producer_claims(page_id,member_id) where state='waiting';
create index producer_claims_page_idx on public.producer_claims(page_id);
create index producer_claims_member_idx on public.producer_claims(member_id,made_at desc);
create index producer_claims_state_idx on public.producer_claims(state,state_since);
create table public.producer_decisions (
 decision_id bigint generated always as identity primary key,claim_id uuid not null references public.producer_claims(claim_id) on delete restrict,
 decision text not null check(decision in ('accepted','declined','ended','taken_away')),note text not null check(member_internal.words_ok(note,1000)),
 moderator_actor_id uuid not null,moderator_member_id uuid not null,decided_at timestamptz not null default clock_timestamp());
create index producer_decisions_claim_idx on public.producer_decisions(claim_id,decision_id desc);
create table public.producer_places (
 place_id uuid primary key default gen_random_uuid(),team_id uuid not null references public.producer_claims(claim_id) on delete restrict,
 member_id uuid not null references public.member_profiles(member_id) on delete restrict,role text not null check(role in ('manager','writer')),
 since timestamptz not null default clock_timestamp(),until timestamptz check(until>=since));
create unique index producer_places_now_idx on public.producer_places(team_id,member_id) where until is null;
create index producer_places_member_idx on public.producer_places(member_id);
create table public.producer_invites (
 page_id uuid not null references public.producer_pages(page_id) on delete restrict,member_id uuid not null references public.member_profiles(member_id) on delete restrict,
 role text not null check(role in ('manager','writer')),invited_by uuid not null references public.member_profiles(member_id) on delete restrict,
 invited_at timestamptz not null default clock_timestamp(),primary key(page_id,member_id));
create index producer_invites_member_idx on public.producer_invites(member_id);
create index producer_invites_invited_by_idx on public.producer_invites(invited_by);
-- by_member null is a moderator.
create table public.producer_history (
 id uuid primary key default gen_random_uuid(),team_id uuid not null references public.producer_claims(claim_id) on delete restrict,
 act text not null check(act in ('team_started','page_saved','invited','invite_withdrawn','joined','role_changed','removed','left')),
 by_member uuid references public.member_profiles(member_id) on delete restrict,about_member uuid references public.member_profiles(member_id) on delete restrict,
 role text check(role in ('manager','writer')),at timestamptz not null default clock_timestamp());
create index producer_history_team_idx on public.producer_history(team_id,at desc,id desc);
-- Each value that a part of a page had, with the team that saved it. Null is whoever added the page.
create table public.producer_saves (
 save_id bigint generated always as identity primary key,page_id uuid not null references public.producer_pages(page_id) on delete restrict,
 part text not null check(part in ('name','region','about')),value text check(part<>'name' or value is not null),
 team_id uuid references public.producer_claims(claim_id) on delete restrict,saved_by uuid not null references public.member_profiles(member_id) on delete restrict,
 saved_at timestamptz not null default clock_timestamp());
create index producer_saves_page_idx on public.producer_saves(page_id,save_id desc);
create index producer_saves_team_idx on public.producer_saves(team_id);
create trigger producer_decisions_immutable_trg before update or delete on public.producer_decisions for each row execute function member_internal.append_only();
create trigger producer_history_immutable_trg before update or delete on public.producer_history for each row execute function member_internal.append_only();
insert into public.surface_switches(kind,is_on) values('producer_page',false);
insert into public.write_allowances(action,hourly) values('producer_add',10),('producer_claim',5),('producer_edit',60),('producer_invite',30),('producer_join',20);

-- The team that runs the page now, and this member's place on it.
create function member_internal.page_team(p_page uuid) returns uuid language sql stable security definer set search_path='' as $$ select c.claim_id from public.producer_claims c where c.page_id=p_page and c.state='accepted' $$;
create function member_internal.page_role(p_member uuid,p_page uuid) returns text language sql stable security definer set search_path='' as $$ select s.role from public.producer_places s where s.team_id=member_internal.page_team(p_page) and s.member_id=p_member and s.until is null $$;
-- Ever on a team of the page, or ever claimed it, under any member id.
create function member_internal.page_party(p_actor uuid,p_page uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.producer_claims c join public.member_profiles p on p.actor_id=p_actor
  where c.page_id=p_page and (c.member_id=p.member_id or exists(select 1 from public.producer_places s where s.team_id=c.claim_id and s.member_id=p.member_id))) $$;
-- The rule of the last hide, or null while the page shows.
create function member_internal.page_hidden_for(p_page uuid) returns text language sql stable security definer set search_path='' as $$
 select m.rule from public.moderation_actions m where m.kind='producer_page' and m.item_id=p_page and member_internal.is_hidden('producer_page',p_page) and m.action='hide' order by m.number desc limit 1 $$;
create function member_internal.can_act_now(p_actor uuid) returns boolean language sql stable security definer set search_path='' as $$ select s.joined and s.age_confirmed and s.consent_given and not member_internal.is_suspended(p_actor) from member_internal.actor_standing(p_actor) s $$;
-- 0217's four with producer pages: shared, by whoever saved one last, or else added it. A party is whoever added it, was ever on a team of it or ever claimed it.
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item
 union all
 select a.member_id,a.actor_id,false,t.deleted_at is not null,t.posted_at,coalesce(t.text,''),member_internal.item_photos_for_report('post',t.post_id)
 from public.posts t join public.member_profiles a on a.member_id=t.author_member_id where p_kind='post' and t.post_id=p_item
 union all
 select a.member_id,a.actor_id,false,c.deleted_at is not null,c.written_at,coalesce(c.text,''),'[]'::jsonb
 from public.comments c join public.member_profiles a on a.member_id=c.author_member_id where p_kind='comment' and c.comment_id=p_item
 union all
 select a.member_id,a.actor_id,false,m.deleted_at is not null,m.written_at,coalesce(nullif(concat_ws(E'\n',m.text,(select concat_ws(' ',n.w->>'producer',n.w->>'name',n.w->>'vintage')
   from (select member_internal.name_wine(m.wine_id,m.edition_id) w) n where n.w is not null)),''),''),member_internal.item_photos_for_report('message',m.message_id)
 from public.messages m join public.member_profiles a on a.member_id=m.writer_id where p_kind='message' and m.message_id=p_item
 union all
 select a.member_id,a.actor_id,true,l.removed_at is not null,l.published_at,member_internal.lesson_words(v),'[]'::jsonb
 from public.lessons l cross join lateral member_internal.lesson_newest(l.lesson_id) v join public.member_profiles a on a.member_id=v.published_by
 where p_kind='lesson' and l.lesson_id=p_item
 union all
 select a.member_id,a.actor_id,true,false,g.added_at,concat_ws(E'\n',g.name,g.region,g.about),'[]'::jsonb
 from public.producer_pages g cross join lateral (select s.saved_by from public.producer_saves s where s.page_id=g.page_id order by s.save_id desc limit 1) s
  join public.member_profiles a on a.member_id=s.saved_by where p_kind='producer_page' and g.page_id=p_item $$;
create or replace function member_internal.can_see(p_viewer uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if p_kind='member_profile' then
  return not member_internal.is_hidden(p_kind,p_item) and (
   coalesce((select p.actor_id=p_viewer and (member_internal.standing(p.member_id)).joined from public.member_profiles p where p.member_id=p_item),false)
   or coalesce(member_internal.profile_access(p_viewer,p_item)='full',false));
 end if;
 -- Everyone, while the page itself stands. One that was merged is gone: a lane asks wine_now first.
 if p_kind='wine_page' then return exists(select 1 from member_internal.wine_now(p_item,null) n where n.wine_id=p_item);end if;
 -- Its owner, on the same terms as the commands and the reads. Anyone else gets a no: the photo may be on a post too.
 if p_kind='storage_unit' then return exists(select 1 from public.storage_units u join public.personal_contexts c on c.id=u.owner_tenant_id
  join public.tenants t on t.id=c.id and t.archived_at is null join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id
  and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null where u.unit_id=p_item and c.owner_actor_id=p_viewer);end if;
 if p_kind='post' then return exists(select 1 from public.posts t where t.post_id=p_item and t.deleted_at is null) and member_internal.post_opens(p_viewer,p_item,false);end if;
 if p_kind='comment' then return coalesce((select member_internal.post_opens(p_viewer,c.post_id,false) and member_internal.comment_opens(p_viewer,c,false) from public.comments c where c.comment_id=p_item),false);end if;
 if p_kind='message' then return member_internal.message_opens(p_viewer,p_item,false);end if;
 -- Everyone, whatever stands between them and the moderator who wrote it.
 if p_kind='lesson' then return exists(select 1 from public.lessons l where l.lesson_id=p_item and l.removed_at is null) and not member_internal.is_hidden('lesson',p_item);end if;
 -- Everyone. While a moderator hides it, the team that runs it alone.
 if p_kind='producer_page' then return exists(select 1 from public.producer_pages g where g.page_id=p_item)
  and (not member_internal.is_hidden('producer_page',p_item) or exists(select 1 from public.member_profiles p where p.actor_id=p_viewer and p.closed_at is null and member_internal.page_role(p.member_id,p_item) is not null));end if;
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) when 'lesson' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'producer_page' then member_internal.can_see(p_actor,p_kind,p_item)
  when 'post' then member_internal.post_opens(p_actor,p_item,true)
  when 'comment' then coalesce((select member_internal.post_opens(p_actor,c.post_id,true) and member_internal.comment_opens(p_actor,c,true) from public.comments c where c.comment_id=p_item),false)
  when 'message' then member_internal.message_opens(p_actor,p_item,true) else false end $$;
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page','post','comment','message','lesson','producer_page'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor)
  or (p_kind='message' and exists(select 1 from public.messages t join public.conversation_members s on s.chat_id=t.chat_id join public.member_profiles p on p.member_id=s.member_id
   where t.message_id=p_item and p.actor_id=p_actor))
  or (p_kind='lesson' and exists(select 1 from public.lesson_versions v join public.member_profiles a on a.member_id=v.published_by where v.lesson_id=p_item and a.actor_id=p_actor))
  or (p_kind='producer_page' and (member_internal.page_party(p_actor,p_item)
   or exists(select 1 from public.producer_pages g join public.member_profiles a on a.member_id=g.added_by where g.page_id=p_item and a.actor_id=p_actor)));
end $$;
-- Every caller holds the page.
create function member_internal.end_page_team(p_team uuid,p_state text) returns void language plpgsql volatile security definer set search_path='' as $$
begin
 -- The invitations on the page are this team's only while it runs the page.
 delete from public.producer_invites i using public.producer_claims c where c.claim_id=p_team and c.state='accepted' and i.page_id=c.page_id;
 update public.producer_claims c set state=p_state,state_since=clock_timestamp() where c.claim_id=p_team;
 update public.producer_places s set until=greatest(clock_timestamp(),s.since) where s.team_id=p_team and s.until is null;
end $$;
create function member_internal.only_manager(p_team uuid,p_member uuid) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(s.member_id)=array[p_member],false) from public.producer_places s where s.team_id=p_team and s.role='manager' and s.until is null $$;
-- p_act `left` or `removed`. With the last manager the team ends.
create function member_internal.end_page_place(p_page uuid,p_member uuid,p_act text,p_by uuid) returns void language plpgsql volatile security definer set search_path='' as $$
declare team uuid:=member_internal.page_team(p_page);last boolean:=member_internal.only_manager(team,p_member);
begin
 insert into public.producer_history(team_id,act,by_member,about_member) values(team,p_act,p_by,case when p_act='removed' then p_member end);
 update public.producer_places s set until=greatest(clock_timestamp(),s.since) where s.team_id=team and s.member_id=p_member and s.until is null;
 delete from public.producer_invites i where i.page_id=p_page and i.invited_by=p_member;
 if last then perform member_internal.end_page_team(team,'ended');end if;
end $$;
-- After the profile's own row, so that whoever holds that row (lock_pair) is done or waits.
create function member_internal.end_producer_part() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare page uuid;
begin
 if tg_table_name='member_blocks' then
  delete from public.producer_invites i using public.member_profiles a,public.member_profiles b where a.member_id=i.member_id and b.member_id=i.invited_by
   and ((a.actor_id=new.blocker_actor_id and b.actor_id=new.blocked_actor_id) or (a.actor_id=new.blocked_actor_id and b.actor_id=new.blocker_actor_id));
  return null;
 end if;
 for page in select c.page_id from public.producer_claims c join public.producer_places s on s.team_id=c.claim_id where s.member_id=new.member_id and s.until is null
   union select c.page_id from public.producer_claims c where c.member_id=new.member_id and c.state='waiting'
   union select i.page_id from public.producer_invites i where new.member_id in (i.member_id,i.invited_by) order by 1 loop
  perform member_internal.lock_item('producer_page',page);
  if member_internal.page_role(new.member_id,page) is not null then perform member_internal.end_page_place(page,new.member_id,'left',new.member_id);end if;
  update public.producer_claims c set state='withdrawn',state_since=clock_timestamp() where c.page_id=page and c.member_id=new.member_id and c.state='waiting';
  delete from public.producer_invites i where i.page_id=page and new.member_id in (i.member_id,i.invited_by);
 end loop;
 update public.producer_claims c set statement='' where c.member_id=new.member_id and c.statement<>'';
 return null;
end $$;
create trigger member_profiles_end_producer_part_trg after update of closed_at on public.member_profiles
 for each row when (old.closed_at is null and new.closed_at is not null) execute function member_internal.end_producer_part();
create trigger member_blocks_end_producer_invites_trg after insert on public.member_blocks for each row execute function member_internal.end_producer_part();
create function member_internal.producer_command_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case p->>'kind'
  when 'add_page' then member_internal.keys_are(p,array['kind','name','country']) and jsonb_typeof(p->'name')='string' and member_internal.producer_name_ok(p->>'name') and (p->'country')::text ~ '^"[A-Z]{2}"$'
  when 'claim' then member_internal.keys_are(p,array['kind','pageId','statement']) and member_internal.producer_words_ok(p->'statement',1000,false)
  when 'withdraw_claim' then member_internal.keys_are(p,array['kind','pageId'])
  when 'save_page' then member_internal.keys_are(p,array['kind','pageId','expectedVersion','name','region','about']) and member_internal.version_ok(p->'expectedVersion')
   and jsonb_typeof(p->'name')='string' and member_internal.producer_name_ok(p->>'name') and (p->'region'='null' or member_internal.producer_words_ok(p->'region',80,true))
   and (p->'about'='null' or member_internal.producer_words_ok(p->'about',1000,false))
  when 'invite' then member_internal.keys_are(p,array['kind','pageId','memberId','role']) when 'set_role' then member_internal.keys_are(p,array['kind','pageId','memberId','role'])
  when 'withdraw_invite' then member_internal.keys_are(p,array['kind','pageId','memberId']) when 'remove_member' then member_internal.keys_are(p,array['kind','pageId','memberId'])
  when 'answer_invite' then member_internal.keys_are(p,array['kind','pageId','accept']) and jsonb_typeof(p->'accept')='boolean'
  when 'leave' then member_internal.keys_are(p,array['kind','pageId','endTeam']) and jsonb_typeof(p->'endTeam')='boolean'
  when 'decide_claim' then member_internal.keys_are(p,array['kind','claimId','accept','note','claimsSeen']) and jsonb_typeof(p->'accept')='boolean' and member_internal.version_ok(p->'claimsSeen')
  when 'end_team' then member_internal.keys_are(p,array['kind','claimId','falseClaim','note']) and jsonb_typeof(p->'falseClaim')='boolean' end
  and (not p ? 'pageId' or member_internal.uuid_ok(p->'pageId')) and (not p ? 'memberId' or member_internal.uuid_ok(p->'memberId')) and (not p ? 'claimId' or member_internal.uuid_ok(p->'claimId'))
  and (not p ? 'role' or p->'role' in ('"manager"','"writer"')) and (not p ? 'note' or member_internal.producer_words_ok(p->'note',1000,false)),false) $$;
-- Every command but a moderator's. Answers what the result adds.
create function member_internal.act_on_page(mine public.member_profiles,p jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p->>'kind';me uuid:=mine.member_id;page uuid:=(p->>'pageId')::uuid;them uuid:=(p->>'memberId')::uuid;wanted text:=p->>'role';same constant jsonb:='{"outcome":"unchanged"}';
 other uuid;allowance text;team uuid;place text;theirs text;hidden boolean;now_is public.producer_pages%rowtype;asked public.producer_invites%rowtype;claim uuid;
begin
 if what='add_page' then
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('producer_name:'||(p->>'country')||':'||member_internal.producer_key(p->>'name'),218));
  perform member_internal.assert_can_act(mine.actor_id,'producer_add','producer_page');
  if exists(select 1 from public.producer_pages g where g.name_key=member_internal.producer_key(p->>'name') and g.country=p->>'country' and not member_internal.is_hidden('producer_page',g.page_id)) then raise exception using errcode='PT409',message='PRODUCER_EXISTS';end if;
  insert into public.producer_pages(name,country,added_by) values(p->>'name',p->>'country',me) returning page_id into page;
  insert into public.producer_saves(page_id,part,value,saved_by) values(page,'region',null,me),(page,'about',null,me),(page,'name',p->>'name',me);
  return jsonb_build_object('pageId',page);
 end if;
 if them is not null then other:=member_internal.lock_pair(mine.actor_id,them);end if;
 perform member_internal.lock_item('producer_page',page);
 allowance:=case what when 'claim' then 'producer_claim' when 'invite' then 'producer_invite' when 'answer_invite' then case when (p->>'accept')::boolean then 'producer_join' end
  when 'save_page' then 'producer_edit' when 'set_role' then 'producer_edit' when 'remove_member' then 'producer_edit' end;
 if allowance is not null then perform member_internal.assert_can_act(mine.actor_id,allowance,'producer_page');end if;
 if what='withdraw_claim' then
  update public.producer_claims c set state='withdrawn',state_since=clock_timestamp() where c.page_id=page and c.member_id=me and c.state='waiting';
  if not found then raise exception using errcode='PT409',message='PRODUCER_GONE';end if;
  return '{}';
 end if;
 hidden:=member_internal.is_hidden('producer_page',page);team:=member_internal.page_team(page);
 if what='answer_invite' then
  -- Taken away first: a block that ends the invitation at this moment is before this, or finds it answered.
  delete from public.producer_invites i where i.page_id=page and i.member_id=me returning * into asked;
  if not found then raise exception using errcode='PT409',message='PRODUCER_GONE';end if;
  if (p->>'accept')::boolean then
   if hidden then raise exception using errcode='42501',message='PRODUCER_HIDDEN';end if;
   if (select count(*) from public.producer_places s where s.member_id=me and s.until is null)>=20 then raise exception using errcode='PT409',message='PRODUCER_FULL';end if;
   insert into public.producer_places(team_id,member_id,role) values(team,me,asked.role);
   insert into public.producer_history(team_id,act,by_member,role) values(team,'joined',me,asked.role);
  end if;
  return '{}';
 end if;
 place:=member_internal.page_role(me,page);select * into now_is from public.producer_pages g where g.page_id=page;
 if not found or (hidden and place is null) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';
 elsif what='claim' then
  if team is not null then raise exception using errcode='PT409',message='PRODUCER_CLAIMED';end if;
  select c.claim_id into claim from public.producer_claims c where c.page_id=page and c.member_id=me and c.state='waiting';if found then return same||jsonb_build_object('claimId',claim);end if;
  if (select count(*) from public.producer_claims c where c.member_id=me and c.state='waiting')>=5 then raise exception using errcode='PT409',message='PRODUCER_FULL';end if;
  insert into public.producer_claims(page_id,member_id,statement) values(page,me,p->>'statement') returning claim_id into claim;
  return jsonb_build_object('claimId',claim);
 end if;
 -- `pageActRefusal`, from here on. The switch was asked above.
 if place is null then raise exception using errcode='42501',message='PRODUCER_NOT_ON_TEAM';
 elsif what='leave' then
  if member_internal.only_manager(team,me) and not (p->>'endTeam')::boolean then raise exception using errcode='PT409',message='PRODUCER_LAST_MANAGER';end if;
  perform member_internal.end_page_place(page,me,'left',me);
  return '{}';
 elsif place<>'manager' then raise exception using errcode='42501',message='PRODUCER_MANAGERS_ONLY';
 elsif what='save_page' then
  if now_is.version<>(p->>'expectedVersion')::integer then raise exception using errcode='PT409',message='PRODUCER_STALE';end if;
  if now_is.name_key<>member_internal.producer_key(p->>'name') then raise exception using errcode='22023',message='PRODUCER_REQUEST_INVALID';end if;
  insert into public.producer_saves(page_id,part,value,team_id,saved_by) select page,v.part,v.value,team,me
   from (values('name',now_is.name,p->>'name'),('region',now_is.region,p->>'region'),('about',now_is.about,p->>'about')) v(part,was,value) where v.value is distinct from v.was;
  if not found then return same||jsonb_build_object('pageVersion',now_is.version);end if;
  update public.producer_pages g set name=p->>'name',region=p->>'region',about=p->>'about',version=g.version+1 where g.page_id=page;
  insert into public.producer_history(team_id,act,by_member) values(team,'page_saved',me);
  return jsonb_build_object('pageVersion',now_is.version+1);
 end if;
 theirs:=member_internal.page_role(them,page);
 if what='invite' then
  if hidden then raise exception using errcode='42501',message='PRODUCER_HIDDEN';elsif theirs is not null then return same;end if;
  if member_internal.profile_access(mine.actor_id,them) is null or not member_internal.can_contact(mine.actor_id,other) then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';end if;
  if exists(select 1 from public.producer_invites i where i.page_id=page and i.member_id=them and i.role=wanted and i.invited_by=me) then return same;end if;
  if (select count(*) from public.producer_places s where s.team_id=team and s.until is null)+(select count(*) from public.producer_invites i where i.page_id=page and i.member_id<>them)>=50 then raise exception using errcode='PT409',message='PRODUCER_FULL';end if;
  insert into public.producer_invites(page_id,member_id,role,invited_by) values(page,them,wanted,me)
   on conflict(page_id,member_id) do update set role=excluded.role,invited_by=excluded.invited_by,invited_at=excluded.invited_at;
  insert into public.producer_history(team_id,act,by_member,about_member,role) values(team,'invited',me,them,wanted);
 elsif what='withdraw_invite' then
  delete from public.producer_invites i where i.page_id=page and i.member_id=them returning * into asked;
  if not found then raise exception using errcode='PT409',message='PRODUCER_GONE';end if;
  insert into public.producer_history(team_id,act,by_member,about_member,role) values(team,'invite_withdrawn',me,them,asked.role);
 elsif theirs is null then raise exception using errcode='42501',message='PEOPLE_NOT_FOUND';
 elsif what='remove_member' then
  if them=me then raise exception using errcode='22023',message='PRODUCER_SELF';end if;
  perform member_internal.end_page_place(page,them,'removed',me);
 else
  if theirs=wanted then return same;elsif member_internal.only_manager(team,them) then raise exception using errcode='PT409',message='PRODUCER_LAST_MANAGER';end if;
  update public.producer_places s set role=wanted where s.team_id=team and s.member_id=them and s.until is null;
  if wanted<>'manager' then delete from public.producer_invites i where i.page_id=page and i.invited_by=them;end if;
  insert into public.producer_history(team_id,act,by_member,about_member,role) values(team,'role_changed',me,them,wanted);
 end if;
 return '{}';
end $$;
-- A moderator's two. A party to the page gets the answer for a claim that isn't there.
create function member_internal.judge_claim(mine public.member_profiles,p jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare claim uuid:=(p->>'claimId')::uuid;yes boolean:=coalesce(p->'accept',p->'falseClaim')::boolean;c public.producer_claims%rowtype;claimant uuid;person uuid;refusal text;done jsonb;goes text;stands record;
begin
 perform 1 from public.moderator_grants g where g.actor_id=mine.actor_id and g.revoked_at is null for share;refusal:=member_internal.moderator_refusal(mine.actor_id);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 select * into c from public.producer_claims x where x.claim_id=claim;
 if not found or member_internal.page_party(mine.actor_id,c.page_id) then raise exception using errcode='PT409',message='PRODUCER_GONE';end if;
 claimant:=member_internal.lock_pair(mine.actor_id,c.member_id);
 perform member_internal.lock_item('producer_page',c.page_id);
 -- Neither is suspended meanwhile.
 for person in select x from unnest(array[mine.actor_id,claimant]) x order by x loop
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety_person:'||person,202));end loop;
 refusal:=member_internal.moderator_refusal(mine.actor_id);
 if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
 select * into c from public.producer_claims x where x.claim_id=claim;
 done:=jsonb_build_object('pageId',c.page_id,'claimId',claim);
 if member_internal.page_party(mine.actor_id,c.page_id) or not c.state=any(case p->>'kind' when 'decide_claim' then array['waiting'] else array['accepted','ended','taken_away'] end) then
  raise exception using errcode='PT409',message='PRODUCER_GONE';end if;
 if p->>'kind'='decide_claim' then
  goes:=case when yes then 'accepted' else 'declined' end;
  if yes then
   if (select count(*) from public.producer_claims x where x.page_id=c.page_id)<>(p->>'claimsSeen')::integer then raise exception using errcode='PT409',message='PRODUCER_STALE';end if;
   if member_internal.is_hidden('producer_page',c.page_id) then raise exception using errcode='42501',message='PRODUCER_HIDDEN';end if;
   if not member_internal.can_act_now(claimant) or (select count(*) from public.producer_places s where s.member_id=c.member_id and s.until is null)>=20 then raise exception using errcode='PT409',message='PRODUCER_PERSON_UNAVAILABLE';end if;
   update public.producer_claims x set state='closed',state_since=clock_timestamp() where x.page_id=c.page_id and x.claim_id<>claim and x.state='waiting';
  end if;
  update public.producer_claims x set state=goes,state_since=t.at,decided_at=t.at from (select clock_timestamp() at) t where x.claim_id=claim;
  if yes then
   insert into public.producer_places(team_id,member_id,role) values(claim,c.member_id,'manager');
   insert into public.producer_history(team_id,act,about_member,role) values(claim,'team_started',c.member_id,'manager');
  end if;
 else
  goes:=case when yes then 'taken_away' else 'ended' end;
  if c.state in ('taken_away',goes) then return done||'{"outcome":"unchanged"}';end if;
  perform member_internal.end_page_team(claim,goes);
  if yes then
   -- What that team saved goes, and the newest that is left stands again.
   delete from public.producer_saves s where s.team_id=claim;
   select max(s.value) filter(where s.part='name') name,max(s.value) filter(where s.part='region') region,max(s.value) filter(where s.part='about') about into stands
    from (select distinct on (x.part) x.part,x.value from public.producer_saves x where x.page_id=c.page_id order by x.part,x.save_id desc) s;
   update public.producer_pages g set name=stands.name,region=stands.region,about=stands.about,version=g.version+1
    where g.page_id=c.page_id and (g.name,g.region,g.about) is distinct from (stands.name,stands.region,stands.about);
  end if;
 end if;
 insert into public.producer_decisions(claim_id,decision,note,moderator_actor_id,moderator_member_id) values(claim,goes,p->>'note',mine.actor_id,mine.member_id);
 return done;
end $$;
create function public.write_producer(p_operation_key uuid,p_command jsonb) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare what text:=p_command->>'kind';answer text:='producer_'||(p_command->>'kind');mine public.member_profiles%rowtype;prior jsonb;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or not member_internal.producer_command_ok(p_command)
  or answer not in ('producer_add_page','producer_claim','producer_withdraw_claim','producer_save_page','producer_invite','producer_withdraw_invite','producer_answer_invite','producer_set_role','producer_remove_member','producer_leave','producer_decide_claim','producer_end_team') then
  raise exception using errcode='22023',message='PRODUCER_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('PRODUCER',mine.actor_id,answer,p_operation_key,p_command);
 if prior is not null then return prior;end if; -- A profile that closes at this moment goes first, or waits and then finds what this left.
 perform 1 from public.member_profiles p where p.member_id=mine.member_id and p.closed_at is null for share;
 if not found then raise exception using errcode='42501',message='PEOPLE_NOT_JOINED';end if;
 return member_internal.remember(mine.actor_id,answer,p_operation_key,p_command,
  jsonb_build_object('version',1,'operationKey',p_operation_key,'kind',what,'pageId',p_command->'pageId','claimId',null,'pageVersion',null,'outcome','done')
  ||case when what in ('decide_claim','end_team') then member_internal.judge_claim(mine,p_command) else member_internal.act_on_page(mine,p_command) end);
end $$;
create function member_internal.page_card(g public.producer_pages) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('pageId',g.page_id,'name',g.name,'country',g.country,'region',g.region,'claimed',member_internal.page_team(g.page_id) is not null) $$;
create function member_internal.page_name(p_page uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select case when member_internal.is_hidden('producer_page',p_page) then jsonb_build_object('state','hidden_page','pageId',p_page) else jsonb_build_object('state','page','pageId',p_page,'name',g.name) end
 from public.producer_pages g where g.page_id=p_page $$;
-- At most 51 rows {m: mark, r: row} in order: the first 50, and the mark of the last of them when there is one more.
create function member_internal.first_fifty(p jsonb) returns jsonb language sql immutable set search_path='' as $$ select jsonb_build_object('rows',jsonb_path_query_array(coalesce(p,'[]'),'$[0 to 49].r'),'next',case when jsonb_array_length(p)>50 then p#>'{49,m}' end) $$;
create function member_internal.producer_query_ok(p jsonb,p_views text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when jsonb_typeof(p)='object' then p->>'view'=any(p_views) and case p->>'view' when 'directory' then p-array['view','name','after']='{}' when 'mine' then p-'view'='{}'
   when 'my_claims' then p-array['view','after']='{}' when 'claims' then p-array['view','state','pageId','after']='{}' and p->'state' in ('"waiting"','"accepted"','"past"')
   when 'wines' then p-array['view','id','after']='{}' and p ? 'id' when 'history' then p-array['view','id','after']='{}' and p ? 'id' else p-array['view','id']='{}' and p ? 'id' end
  and (not p ? 'id' or member_internal.uuid_ok(p->'id')) and (not p ? 'pageId' or member_internal.uuid_ok(p->'pageId')) and (not p ? 'name' or (jsonb_typeof(p->'name')='string' and char_length(p->>'name') between 1 and 200))
  and (not p ? 'after' or (jsonb_typeof(p->'after')='string' and case when p->>'view' in ('directory','wines') then p->>'after' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12} .{0,60}$' else p->>'after' !~ '_' end)) end,false) $$;
-- What is for everyone, for a member or, without one, for a visitor. It names no person.
create function member_internal.producers_view(mine public.member_profiles,p jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare item uuid:=(p->>'id')::uuid;after_id uuid:=left(p->>'after',36)::uuid;after_name text:=substr(p->>'after',38);wanted text[];key text;g public.producer_pages%rowtype;answer jsonb;
begin
 if p->>'view'='directory' then
  if p ? 'name' then wanted:=string_to_array(member_internal.producer_key(p->>'name'),' ');end if;
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',x.page_id||' '||left(x.name_key,60),'r',member_internal.page_card(x)) order by left(x.name_key,60) collate "C",x.page_id)) into answer
   from (select * from public.producer_pages d where (after_id is null or (left(d.name_key,60) collate "C",d.page_id)>(after_name collate "C",after_id)) and not member_internal.is_hidden('producer_page',d.page_id)
    and (wanted is null or (cardinality(wanted)>0 and not exists(select 1 from unnest(wanted) w where position(' '||w in d.search_words)=0))) order by left(d.name_key,60) collate "C",d.page_id limit 51) x;
 elsif p->>'view'='of_wine' then
  select member_internal.producer_key(w.producer) into key from member_internal.wine_now(item,null) n join public.wine_pages w on w.wine_id=n.wine_id;
  select jsonb_build_object('pages',coalesce(jsonb_agg(x.card order by x.claimed desc,x.page_id),'[]')) into answer
   from (select d.page_id,t.claimed,member_internal.page_card(d) card from public.producer_pages d cross join lateral (select member_internal.page_team(d.page_id) is not null claimed) t
    where d.name_key=key and not member_internal.is_hidden('producer_page',d.page_id) order by t.claimed desc,d.page_id limit 5) x;
 else
  select * into g from public.producer_pages d where d.page_id=item;
  if not found or not member_internal.can_see(case when p->>'view'='page' then mine.actor_id end,'producer_page',item) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';end if;
  if p->>'view'='page' then
   answer:=jsonb_build_object('page',member_internal.page_card(g)||jsonb_build_object('about',g.about,'photos','[]'::jsonb,'pageVersion',g.version),
    'me',case when mine.member_id is not null then jsonb_build_object('role',member_internal.page_role(mine.member_id,item),'hiddenFor',member_internal.page_hidden_for(item),
     'invitedAs',(select i.role from public.producer_invites i where i.page_id=item and i.member_id=mine.member_id),
     'claimWaits',exists(select 1 from public.producer_claims c where c.page_id=item and c.member_id=mine.member_id and c.state='waiting'),'iFollow','no') end);
  else
   select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',x.wine_id||' '||left(x.name,60),'r',jsonb_build_object('wineId',x.wine_id,'name',x.name)) order by left(x.name,60) collate "C",x.wine_id)) into answer
    from (select w.wine_id,w.name from public.wine_pages w where member_internal.producer_key(w.producer)=g.name_key and member_internal.can_see(null,'wine_page',w.wine_id)
     and (after_id is null or (left(w.name,60) collate "C",w.wine_id)>(after_name collate "C",after_id)) order by left(w.name,60) collate "C",w.wine_id limit 51) x;
  end if;
 end if;
 return member_internal.safety_answer(p->>'view',answer);
end $$;
-- For the app server only, after it checked the visitor's age.
create function public.public_producers(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not member_internal.producer_query_ok(p_query,array['directory','page','wines','of_wine']) then raise exception using errcode='22023',message='PRODUCER_REQUEST_INVALID';end if;
 return member_internal.producers_view(null,p_query)||'{"accountId":null}';
end $$;
create function public.read_producers(p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare mine public.member_profiles%rowtype:=member_internal.reader_profile();view text:=p_query->>'view';item uuid;place text;team uuid;refusal text;at_first boolean;mark record;states text[];g public.producer_pages%rowtype;answer jsonb;
begin
 if not member_internal.producer_query_ok(p_query,array['directory','page','wines','of_wine','mine','my_claims','team','history','claims']) then raise exception using errcode='22023',message='PRODUCER_REQUEST_INVALID';end if;
 if view not in ('mine','my_claims') and not (member_internal.standing(mine.member_id)).age_confirmed then raise exception using errcode='42501',message='PEOPLE_AGE_NEEDED';end if;
 if view in ('directory','page','wines','of_wine') then return member_internal.producers_view(mine,p_query);end if;
 mark:=member_internal.page_after('PRODUCER',replace(p_query->>'after',' ','_'));
 if view='mine' then
  answer:=jsonb_build_object('teams',(select coalesce(jsonb_agg(jsonb_build_object('pageId',d.page_id,'name',d.name,'role',s.role,'since',member_internal.moment(s.since),'hiddenFor',member_internal.page_hidden_for(d.page_id),
     'onlyManager',member_internal.only_manager(s.team_id,s.member_id)) order by d.name_key collate "C",d.page_id),'[]')
    from public.producer_places s join public.producer_claims c on c.claim_id=s.team_id join public.producer_pages d on d.page_id=c.page_id where s.member_id=mine.member_id and s.until is null),
   'invites',(select coalesce(jsonb_agg(jsonb_build_object('page',member_internal.page_name(i.page_id),'role',i.role,'by',member_internal.person(i.invited_by),'at',member_internal.moment(i.invited_at)) order by i.invited_at desc),'[]')
    from (select * from public.producer_invites x where x.member_id=mine.member_id order by x.invited_at desc limit 50) i));
 elsif view='my_claims' then
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(c.made_at)||' '||c.claim_id,'r',jsonb_build_object('claimId',c.claim_id,'page',member_internal.page_name(c.page_id),
    'statement',c.statement,'state',c.state,'at',member_internal.moment(c.made_at),'decidedAt',member_internal.moment(c.decided_at))) order by c.made_at desc,c.claim_id desc)) into answer
   from (select * from public.producer_claims x where x.member_id=mine.member_id and (x.made_at,x.claim_id)<(mark.at,mark.id) order by x.made_at desc,x.claim_id desc limit 51) c;
 elsif view in ('team','history') then
  item:=(p_query->>'id')::uuid;
  select * into g from public.producer_pages d where d.page_id=item;
  if not found or not member_internal.can_see(mine.actor_id,'producer_page',item) then raise exception using errcode='42501',message='PRODUCER_NOT_FOUND';end if;
  place:=member_internal.page_role(mine.member_id,item);team:=member_internal.page_team(item);
  if place is null then raise exception using errcode='42501',message='PRODUCER_NOT_ON_TEAM';end if;
  if view='team' then
   answer:=jsonb_build_object('page',member_internal.page_card(g),'hiddenFor',member_internal.page_hidden_for(item),'role',place,
    'members',(select jsonb_agg(jsonb_build_object('memberId',s.member_id,'person',member_internal.person(s.member_id),'isMe',s.member_id=mine.member_id,'role',s.role,'since',member_internal.moment(s.since)) order by s.role,s.since,s.member_id)
     from public.producer_places s where s.team_id=team and s.until is null),
    'invites',(select coalesce(jsonb_agg(jsonb_build_object('memberId',i.member_id,'person',member_internal.person(i.member_id),'role',i.role,'at',member_internal.moment(i.invited_at)) order by i.invited_at desc,i.member_id),'[]')
     from public.producer_invites i where i.page_id=item));
  else
   select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(h.at)||' '||h.id,'r',jsonb_build_object('id',h.id,'act',h.act,'by',case when h.by_member is null then '{"state":"moderator"}' else member_internal.person(h.by_member) end,
     'about',case when h.about_member is not null then member_internal.person(h.about_member) end,'role',h.role,'itemId',null,'at',member_internal.moment(h.at))) order by h.at desc,h.id desc)) into answer
    from (select * from public.producer_history x where x.team_id=team and (x.at,x.id)<(mark.at,mark.id) order by x.at desc,x.id desc limit 51) h;
  end if;
 else
  refusal:=member_internal.moderator_refusal(mine.actor_id);
  if refusal is not null then raise exception using errcode='42501',message=refusal;end if;
  at_first:=p_query->>'state'='waiting';
  if at_first and not p_query ? 'after' then mark.at:='-infinity';end if;
  states:=case p_query->>'state' when 'past' then array['declined','ended','taken_away'] else array[p_query->>'state'] end;
  with found as (select x,x.state_since at,x.claim_id from public.producer_claims x where x.state=any(states) and (not p_query ? 'pageId' or x.page_id=(p_query->>'pageId')::uuid)
    and not member_internal.page_party(mine.actor_id,x.page_id) and case when at_first then (x.state_since,x.claim_id)>(mark.at,mark.id) else (x.state_since,x.claim_id)<(mark.at,mark.id) end
    order by case when at_first then x.state_since end,case when at_first then x.claim_id end,x.state_since desc,x.claim_id desc limit 51),
   shown as (select f.at,f.claim_id,(f.x).page_id,(f.x).state,(f.x).made_at,(f.x).decided_at,(f.x).statement,(f.x).member_id,member_internal.person((f.x).member_id) person,p.actor_id from found f join public.member_profiles p on p.member_id=(f.x).member_id)
  select member_internal.first_fifty(jsonb_agg(jsonb_build_object('m',member_internal.moment(c.at)||' '||c.claim_id,'r',jsonb_build_object('claimId',c.claim_id,'page',member_internal.page_card(d),
     'hidden',member_internal.is_hidden('producer_page',c.page_id),'person',c.person,'state',c.state,'at',member_internal.moment(c.made_at),'decidedAt',member_internal.moment(c.decided_at),
     'team',case when c.state='accepted' then jsonb_build_object('claimantRole',member_internal.page_role(c.member_id,c.page_id),'managed',exists(select 1 from public.producer_places s join public.member_profiles m on m.member_id=s.member_id
       where s.team_id=c.claim_id and s.until is null and s.role='manager' and member_internal.can_act_now(m.actor_id))) end,
     'statement',case when c.person->>'state'='member' then c.statement end,'note',(select z.note from public.producer_decisions z where z.claim_id=c.claim_id order by z.decision_id desc limit 1),
     'refusedBefore',(select count(*) from public.producer_claims o join public.member_profiles m on m.member_id=o.member_id where m.actor_id=c.actor_id and o.claim_id<>c.claim_id and o.state in ('declined','taken_away')),
     'claimsMade',(select count(*) from public.producer_claims o where o.page_id=c.page_id),'othersWaiting',(select count(*) from public.producer_claims o where o.page_id=c.page_id and o.claim_id<>c.claim_id and o.state='waiting')))
     order by case when at_first then c.at end,case when at_first then c.claim_id end,c.at desc,c.claim_id desc)) into answer
   from shown c join public.producer_pages d on d.page_id=c.page_id;
 end if;
 return member_internal.safety_answer(view,answer);
end $$;
alter table public.producer_pages enable row level security;alter table public.producer_claims enable row level security;alter table public.producer_decisions enable row level security;alter table public.producer_places enable row level security;alter table public.producer_invites enable row level security;alter table public.producer_history enable row level security;alter table public.producer_saves enable row level security;
revoke all on public.producer_pages,public.producer_claims,public.producer_decisions,public.producer_places,public.producer_invites,public.producer_history,public.producer_saves from public,anon,authenticated,service_role;
revoke all on sequence public.producer_decisions_decision_id_seq,public.producer_saves_save_id_seq from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.write_producer(uuid,jsonb),public.read_producers(jsonb),public.public_producers(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.write_producer(uuid,jsonb),public.read_producers(jsonb) to authenticated;
grant execute on function public.public_producers(jsonb) to service_role;
notify pgrst,'reload schema';
