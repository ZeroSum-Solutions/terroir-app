-- 0208: wine pages. One page for each wine, its vintages, and how every lane names a wine. The contract is
-- src/domains/pilot/wines/port.ts. Links from people's own wines come next; pages from a catalog, finding pages, merges and
-- checks come later, each with its functions. Until then nothing sets merged_into.
-- Additive. Requires 0207.
--
-- A page is one wine of one producer, without a vintage or a size. Its id never changes and is never used again. It belongs to
-- nobody: it keeps who added it, for a moderator's case only, and no answer says who that was. Everyone gets the same page.
-- No name decides that two wines are the same. Equal names lead to a question, and a person answers it.
--
-- Locks: the account, then for add_wine_page the two names, then for add_wine_vintage the page (Safety's lock_item, which hiding
-- takes too). A command holds one page at most, and asks where it stands again once it holds it. Whether the person may write is
-- asked after the wait: a suspension or a switch turned off meanwhile counts.
--
-- Refusals: those of 0199 to 0204, WINES_REQUEST_INVALID, WINES_KEY_CONFLICT, WINES_YEAR_AHEAD and WINES_NOT_FOUND. The last is
-- the one answer for what is missing or hidden, and here for every catalog entry: no page can come from one yet.
do $$begin
 if to_regprocedure('member_internal.safety_answer(text,jsonb)') is null then
  raise exception using errcode='55000',message='WINE_PAGES_REQUIRES_0207';end if;
end $$;

insert into public.surface_switches(kind,is_on) values('wine_page',false);
insert into public.write_allowances(action,hourly) values('add_wine',60),('add_vintage',60);

-- Two names are the same when these are: without case, accents, signs and word order. Where that leaves nothing, as for another
-- alphabet, it is the name in small letters.
create function member_internal.wine_key(p text) returns text language sql immutable set search_path='' as $$
 select coalesce(public.identity_normalize_text(p),lower(p)) $$;

-- Typed words as typedWineSchema leaves them: single plain spaces, a letter or a digit, and nothing that hides or fakes a name.
create function member_internal.wine_text_ok(p text,p_most integer) returns boolean language sql immutable set search_path='' as $$
 select coalesce(char_length(p)<=p_most and p ~ '[[:alnum:]]' and p !~ '^ | $|  '
  and (select not bool_or(c<32 or c between 127 and 160 or c in (0xad,0x61c,0x115f,0x1160,0x1680,0x2800,0x3000,0x3164,0xfeff,0xffa0) or c between 0x2000 and 0x200b
    or c in (0x200e,0x200f) or c between 0x2028 and 0x202f or c between 0x205f and 0x206f or c between 0xfff9 and 0xfffb)
   from (select ascii(x) c from unnest(string_to_array(p,null)) x) y),false) $$;

create table public.wine_pages (
 wine_id uuid primary key default gen_random_uuid(),
 -- Set when this page became part of another. It always names a page that stands: a merge moves every pointer at the page that goes.
 merged_into uuid references public.wine_pages(wine_id) on delete restrict check(merged_into<>wine_id),
 added_by uuid not null references public.member_profiles(member_id) on delete restrict,
 added_at timestamptz not null default clock_timestamp(),
 producer text not null check(member_internal.wine_text_ok(producer,200)),
 name text not null check(member_internal.wine_text_ok(name,200)),
 style text check(style in ('red','white','rose','sparkling','dessert','fortified')),
 country text check(country is null or member_internal.wine_text_ok(country,100)),
 region text check(region is null or member_internal.wine_text_ok(region,200)),
 grapes text[] not null default '{}' check(cardinality(grapes)<=20),
 producer_key text not null generated always as (member_internal.wine_key(producer)) stored,
 name_key text not null generated always as (member_internal.wine_key(name)) stored
);
create index wine_pages_names_idx on public.wine_pages(producer_key,name_key);
create index wine_pages_merged_idx on public.wine_pages(merged_into);
create index wine_pages_added_by_idx on public.wine_pages(added_by);

-- A vintage of a page. No year is the non-vintage. An unknown vintage has no row here.
create table public.wine_page_editions (
 edition_id uuid primary key default gen_random_uuid(),
 wine_id uuid not null references public.wine_pages(wine_id) on delete restrict,
 year smallint check(year between 1800 and 2200),
 added_at timestamptz not null default clock_timestamp(),
 unique nulls not distinct (wine_id,year)
);

-- Where a page and its vintage stand now. No row when there is no such page, a moderator hid it, or the vintage isn't one of
-- its own. The vintage may be asked for by the id it had on a page that was merged since.
create function member_internal.wine_now(p_wine_id uuid,p_edition_id uuid,out wine_id uuid,out edition_id uuid) returns setof record
language sql stable security definer set search_path='' as $$
 select n.id,e.edition_id
 from public.wine_pages p cross join lateral (select coalesce(p.merged_into,p.wine_id) id) n
  left join lateral (select b.edition_id from public.wine_page_editions a join public.wine_pages q on q.wine_id=a.wine_id
    join public.wine_page_editions b on b.wine_id=n.id and b.year is not distinct from a.year
   where a.edition_id=p_edition_id and coalesce(q.merged_into,q.wine_id)=n.id) e on true
 where p.wine_id=p_wine_id and not member_internal.is_hidden('wine_page',n.id) and (p_edition_id is null or e.edition_id is not null) $$;

-- Every id that stands for the same page or vintage now, itself included. Hiding changes nothing here: whether something may be
-- shown is a question for wine_now.
create function member_internal.wine_ids(p_wine_id uuid) returns uuid[]
language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(x.wine_id order by x.wine_id),'{}') from public.wine_pages p
  join public.wine_pages x on x.wine_id=coalesce(p.merged_into,p.wine_id) or x.merged_into=coalesce(p.merged_into,p.wine_id) where p.wine_id=p_wine_id $$;
create function member_internal.wine_edition_ids(p_edition_id uuid) returns uuid[]
language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(x.edition_id order by x.edition_id),'{}') from public.wine_page_editions e
  join public.wine_page_editions x on x.wine_id=any(member_internal.wine_ids(e.wine_id)) and x.year is not distinct from e.year where e.edition_id=p_edition_id $$;

create function member_internal.wine_vintage(p public.wine_page_editions) returns jsonb language sql immutable set search_path='' as $$
 select case when p.edition_id is null then 'null'::jsonb when p.year is null then '"non_vintage"'::jsonb else to_jsonb(p.year) end $$;

-- How any answer names a wine, or null once it is hidden: then a lane leaves it out, and never keeps a copy of the name.
create function member_internal.name_wine(p_wine_id uuid,p_edition_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('wineId',n.wine_id,'editionId',n.edition_id,'producer',p.producer,'name',p.name,'vintage',member_internal.wine_vintage(e),'style',p.style)
 from member_internal.wine_now(p_wine_id,p_edition_id) n join public.wine_pages p on p.wine_id=n.wine_id
  left join public.wine_page_editions e on e.edition_id=n.edition_id $$;

-- Where typed words come from: MEMBER_ORIGIN, and nobody has checked them.
create function member_internal.member_origin() returns jsonb language sql immutable set search_path='' as $$
 select '{"name":"Added by a member","url":null,"licence":null,"confidence":"low"}'::jsonb $$;
-- One for each fact that is known, in the order of FACT_FIELDS.
create function member_internal.wine_facts(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('field',f.field,'value',f.value,'origin',member_internal.member_origin()) order by f.n),'[]')
 from (values(1,'style',to_jsonb(p.style)),(2,'country',to_jsonb(p.country)),(3,'region',to_jsonb(p.region)),
  (4,'grapes',case when p.grapes<>'{}' then to_jsonb(p.grapes) end)) f(n,field,value) where f.value is not null $$;

-- A page in a list of pages.
create function member_internal.wine_row(p public.wine_pages) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('from','page','wineId',p.wine_id,'checked',false,'origin',member_internal.member_origin(),'producer',p.producer,'name',p.name,
  'style',p.style,'country',p.country,'region',p.region,
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from public.wine_page_editions e where e.wine_id=p.wine_id)) $$;

-- 0203's with wine pages. One is shared: it names who added it only so that nobody judges their own page.
create or replace function member_internal.item_facts(p_kind text,p_item uuid,out author_member_id uuid,out author_actor_id uuid,out shared boolean,
 out deleted boolean,out made_at timestamptz,out words text,out photos jsonb) returns setof record
language sql stable security definer set search_path='' as $$
 select p.member_id,p.actor_id,false,not s.joined,p.joined_at,p.display_name||' (@'||p.handle||')','[]'::jsonb
 from public.member_profiles p cross join lateral member_internal.standing(p.member_id) s where p_kind='member_profile' and p.member_id=p_item
 union all
 select a.member_id,a.actor_id,true,w.merged_into is not null,w.added_at,
  concat_ws(E'\n',w.producer,w.name,'Style: '||w.style,'Country: '||w.country,'Region: '||w.region,'Grapes: '||nullif(array_to_string(w.grapes,', '),'')),'[]'::jsonb
 from public.wine_pages w join public.member_profiles a on a.member_id=w.added_by where p_kind='wine_page' and w.wine_id=p_item $$;

-- 0204's with wine pages.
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
 raise exception using errcode='42501',message='SAFETY_NOT_OPEN';
end $$;

-- 0203's with wine pages.
create or replace function member_internal.could_open(p_actor uuid,p_kind text,p_item uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select case p_kind when 'member_profile' then true when 'wine_page' then member_internal.can_see(p_actor,p_kind,p_item) else false end $$;

-- 0204's with wine pages: who added one is its author in item_facts, also under an earlier member id.
create or replace function member_internal.is_party(p_actor uuid,p_kind text,p_item uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(p_kind not in ('member_profile','wine_page'),true) then raise exception using errcode='42501',message='SAFETY_NOT_OPEN';end if;
 return exists(select 1 from member_internal.item_facts(p_kind,p_item) f where f.author_actor_id=p_actor)
  or exists(select 1 from public.content_reports r where r.kind=p_kind and r.item_id=p_item and r.author_actor_id=p_actor);
end $$;

-- One page, the same for every reader. An old id answers the page it was merged into. A vintage that isn't one of its own is null.
create function public.public_wine_page(p_wine_id uuid,p_edition_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare w public.wine_pages%rowtype;page jsonb;
begin
 if p_wine_id is null then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 select p.* into w from member_internal.wine_now(p_wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id;
 if not found then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 page:=jsonb_build_object('producer',w.producer,'name',w.name,'origin',member_internal.member_origin(),'checked',false,'facts',member_internal.wine_facts(w));
 return page||jsonb_build_object('wineId',w.wine_id,'factsVersion',member_internal.request_digest(page),
  'editionId',case when p_edition_id is not null then (select n.edition_id from member_internal.wine_now(w.wine_id,p_edition_id) n) end,
  'vintages',(select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e),'origin',member_internal.member_origin())
    order by e.year nulls last),'[]') from public.wine_page_editions e where e.wine_id=w.wine_id));
end $$;

-- The vintage of a command: a year or "non_vintage". `case`, because `and` promises no order and the cast fails on other values.
create function member_internal.vintage_ok(p jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(case when p='"non_vintage"' then true when jsonb_typeof(p)='number' and p::text ~ '^[0-9]{4}$' then p::text::integer between 1800 and 2200 end,false) $$;
-- A year has come once it has begun anywhere.
create function member_internal.assert_year_came(p jsonb) returns void language plpgsql stable set search_path='' as $$
begin
 if (case when jsonb_typeof(p)='number' then p::text::integer>extract(year from (clock_timestamp()+interval '14 hours') at time zone 'UTC') end) then
  raise exception using errcode='PT422',message='WINES_YEAR_AHEAD';end if;
end $$;
-- Adds the vintage if the page lacks it. The caller holds the page, or has just made it.
create function member_internal.add_edition(p_wine_id uuid,p_vintage jsonb,out edition_id uuid,out added boolean)
language plpgsql volatile security definer set search_path='' as $$
declare y smallint:=case when jsonb_typeof(p_vintage)='number' then p_vintage::text::smallint end;
begin
 insert into public.wine_page_editions as e(wine_id,year) values(p_wine_id,y) on conflict do nothing returning e.edition_id into edition_id;
 added:=edition_id is not null;
 if not added then select e.edition_id into edition_id from public.wine_page_editions e where e.wine_id=p_wine_id and e.year is not distinct from y;end if;
end $$;

-- Adds a page as somebody read it off a label, and the vintage if one is given. Pages with the same two names are answered first
-- and nothing is added, until the person said of each that theirs is another wine. That question is not kept: the same key asks
-- afresh. The stored answer has ids and no names, and a repeat names the wine as it stands now.
create function public.add_wine_page(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';w jsonb:=p_command->'wine';entry boolean;mine public.member_profiles%rowtype;
 prior jsonb;same jsonb;page uuid;edition uuid;answer jsonb;
begin
 entry:=jsonb_typeof(w)='object' and w ?& array['catalog','entryId'] and w-array['catalog','entryId']='{}' and w->'catalog' in ('"xwines"','"lwin"') and (w->'entryId')::text ~ '^"[0-9]{1,18}"$';
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command-array['kind','wine','vintage','notThese']<>'{}' or not p_command ? 'vintage'
 or p_command->>'kind' is distinct from 'add_wine' or not (p_command->'vintage'='null' or member_internal.vintage_ok(p_command->'vintage'))
 or jsonb_typeof(p_command->'notThese') is distinct from 'array' or jsonb_typeof(w) is distinct from 'object' then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 if jsonb_array_length(p_command->'notThese')>100 or exists(select 1 from jsonb_array_elements(p_command->'notThese') x where jsonb_typeof(x)<>'string' or x#>>'{}' !~ uuid_shape)
 or (not coalesce(entry,false) and (not w ?& array['producer','name','style','country','region','grapes'] or w-array['producer','name','style','country','region','grapes']<>'{}'
  or exists(select 1 from (values('producer',200),('name',200),('country',100),('region',200)) t(field,most)
   where not (jsonb_typeof(w->field)='string' and member_internal.wine_text_ok(w->>field,most)) and not (field in ('country','region') and w->field='null'))
  or not (w->'style' in ('null','"red"','"white"','"rose"','"sparkling"','"dessert"','"fortified"')) or jsonb_typeof(w->'grapes')<>'array')) then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 if not coalesce(entry,false) and (jsonb_array_length(w->'grapes')>20
  or exists(select 1 from jsonb_array_elements(w->'grapes') x where jsonb_typeof(x)<>'string' or not member_internal.wine_text_ok(x#>>'{}',100))
  or (select count(distinct lower(x))<count(*) from jsonb_array_elements_text(w->'grapes') x)) then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('WINES',mine.actor_id,'add_wine',p_operation_key,p_command);
 if prior is not null then
  answer:=member_internal.name_wine((prior#>>'{result,wine,wineId}')::uuid,(prior#>>'{result,wine,editionId}')::uuid);
  if answer is null then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
  return jsonb_set(prior,'{result,wine}',answer);
 end if;
 -- Two people who add one wine at once are taken in turn, so the second finds the first one's page.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wine_names:'||jsonb_build_array(member_internal.wine_key(w->>'producer'),member_internal.wine_key(w->>'name'))::text,208));
 perform member_internal.assert_can_act(mine.actor_id,'add_wine','wine_page');
 perform member_internal.assert_year_came(p_command->'vintage');
 if entry then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 select jsonb_agg(member_internal.wine_row(x::public.wine_pages) order by x.added_at,x.wine_id) into same from (select p.* from public.wine_pages p
  where p.producer_key=member_internal.wine_key(w->>'producer') and p.name_key=member_internal.wine_key(w->>'name') and p.merged_into is null and not member_internal.is_hidden('wine_page',p.wine_id)
   and not exists(select 1 from jsonb_array_elements_text(p_command->'notThese') t(id) join public.wine_pages o on o.wine_id=t.id::uuid where coalesce(o.merged_into,o.wine_id)=p.wine_id)
  order by p.added_at,p.wine_id limit 10) x;
 answer:=jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_wine');
 if same is not null then return answer||jsonb_build_object('replayed',false,'result',jsonb_build_object('outcome','choose','pages',same));end if;
 insert into public.wine_pages(added_by,producer,name,style,country,region,grapes) values(mine.member_id,w->>'producer',w->>'name',w->>'style',w->>'country',w->>'region',
  array(select x from jsonb_array_elements_text(w->'grapes') with ordinality u(x,o) order by o)) returning wine_id into page;
 if p_command->'vintage'<>'null' then select e.edition_id into edition from member_internal.add_edition(page,p_command->'vintage') e;end if;
 answer:=member_internal.remember(mine.actor_id,'add_wine',p_operation_key,p_command,
  answer||jsonb_build_object('result',jsonb_build_object('outcome','added','wine',jsonb_build_object('wineId',page,'editionId',edition))));
 return jsonb_set(answer,'{result,wine}',member_internal.name_wine(page,edition));
end $$;

-- Adds a vintage that the page lacks, or answers the one it has.
create function public.add_wine_vintage(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;prior jsonb;page uuid;made record;answer jsonb;
begin
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command-array['kind','wineId','vintage']<>'{}' or p_command->>'kind' is distinct from 'add_vintage'
 or coalesce((p_command->'wineId')::text !~ '^"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"$',true) or not member_internal.vintage_ok(p_command->'vintage') then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 mine:=member_internal.writer_profile();
 prior:=member_internal.replay('WINES',mine.actor_id,'add_vintage',p_operation_key,p_command);
 if prior is not null then
  answer:=member_internal.name_wine((prior#>>'{wine,wineId}')::uuid,(prior#>>'{wine,editionId}')::uuid);
  if answer is null then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
  return jsonb_set(prior,'{wine}',answer);
 end if;
 -- Asked before the page is looked up as well, so that waiting for it tells nobody else that it is there.
 perform member_internal.assert_standing(mine.actor_id);
 select n.wine_id into page from member_internal.wine_now((p_command->>'wineId')::uuid,null) n;
 if page is not null then perform member_internal.lock_item('wine_page',page);end if;
 perform member_internal.assert_can_act(mine.actor_id,'add_vintage','wine_page');
 perform member_internal.assert_year_came(p_command->'vintage');
 -- A moderator may have hidden or merged it while this waited.
 if page is null or not member_internal.can_see(mine.actor_id,'wine_page',page) then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 select * into made from member_internal.add_edition(page,p_command->'vintage');
 answer:=member_internal.remember(mine.actor_id,'add_vintage',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_vintage',
  'outcome',case when made.added then 'added' else 'already_there' end,'wine',jsonb_build_object('wineId',page,'editionId',made.edition_id)));
 return jsonb_set(answer,'{wine}',member_internal.name_wine(page,made.edition_id));
end $$;

alter table public.wine_pages enable row level security;
alter table public.wine_page_editions enable row level security;
revoke all on public.wine_pages,public.wine_page_editions from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.public_wine_page(uuid,uuid),public.add_wine_page(uuid,jsonb),public.add_wine_vintage(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.add_wine_page(uuid,jsonb),public.add_wine_vintage(uuid,jsonb) to authenticated;
grant execute on function public.public_wine_page(uuid,uuid) to service_role;
notify pgrst,'reload schema';
