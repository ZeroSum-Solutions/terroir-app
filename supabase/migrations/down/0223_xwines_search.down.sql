-- Down 0223: 0221 as it was, and 0222 where it is there. It stops while a page was made from an entry, because the page would lose its
-- source. The entries and their words are made again from the catalog.
-- Only the first lock waits. If another is busy, the file stops with 55P03 before it changes anything: run it again.
lock table public.xwines_catalog in access exclusive mode;
lock table public.wine_pages,public.wine_page_editions,member_internal.xwines_entries,member_internal.xwines_words,member_internal.xwines_word_gaps,member_internal.xwines_entry_words in access exclusive mode nowait;
do $$begin
 if exists(select 1 from public.wine_pages where xwines_id is not null) then
  raise exception using errcode='55000',message='XWINES_SEARCH_DOWN_REQUIRES_NO_ROWS';end if;
end $$;
-- Its trigger on the catalog goes with it.
drop function member_internal.xwines_changed() cascade;
create or replace function member_internal.wine_facts(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('field',f.field,'value',f.value,'origin',member_internal.member_origin()) order by f.n),'[]')
 from (values(1,'style',to_jsonb(p.style)),(2,'country',to_jsonb(p.country)),(3,'region',to_jsonb(p.region)),
  (4,'grapes',case when p.grapes<>'{}' then to_jsonb(p.grapes) end)) f(n,field,value) where f.value is not null $$;
create or replace function member_internal.wine_row(p public.wine_pages) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('from','page','wineId',p.wine_id,'checked',false,'origin',member_internal.member_origin(),'producer',p.producer,'name',p.name,
  'style',p.style,'country',p.country,'region',p.region,
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from public.wine_page_editions e where e.wine_id=p.wine_id)) $$;
create or replace function public.public_wine_page(p_wine_id uuid,p_edition_id uuid) returns jsonb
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
create or replace function public.add_wine_page(p_operation_key uuid,p_command jsonb) returns jsonb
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
create or replace function public.public_find_wines(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='4s' as $$
declare fields constant text[]:=array['view','text','from','style','country','region','grape','fromYear','toYear','order','cursor'];
 words text;way text;low integer;high integer;asked text;place jsonb;answer jsonb;
begin
 if jsonb_typeof(p_query) is distinct from 'object' or p_query-fields<>'{}' or p_query->'view' is distinct from '"find"'
 or exists(select 1 from (values('text',200),('country',200),('region',200),('grape',200),('cursor',1600)) f(name,most)
  where p_query?f.name and (jsonb_typeof(p_query->f.name)<>'string' or char_length(p_query->>f.name) not between 1 and f.most))
 or (p_query?'from' and p_query->'from' not in ('"page"','"catalog"')) or (p_query->'from'='"catalog"' and not p_query?'text')
 or (p_query?'style' and p_query->'style' not in ('"red"','"white"','"rose"','"sparkling"','"dessert"','"fortified"'))
 or (p_query?'order' and p_query->'order' not in ('"best"','"oldest"','"newest"'))
 or exists(select 1 from unnest(array['fromYear','toYear']) f(name) where p_query?f.name
  and case when jsonb_typeof(p_query->f.name)='number' and (p_query->f.name)::text ~ '^[0-9]{4}$' then (p_query->f.name)::text::integer not between 1800 and 2200 else true end) then
  raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 words:=p_query->>'text';way:=coalesce(p_query->>'order','best');low:=(p_query->>'fromYear')::integer;high:=(p_query->>'toYear')::integer;
 asked:=member_internal.request_digest(p_query-'cursor');
 if low>high then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 if p_query?'cursor' then
  begin
   place:=convert_from(decode(p_query->>'cursor','base64'),'UTF8')::jsonb;
   -- Four numbers and four texts. A null compares with nothing, so it would be an empty page.
   if jsonb_typeof(place) is distinct from 'array' or place->>7 is distinct from asked
    or (select string_agg(jsonb_typeof(x),' ' order by n) from jsonb_array_elements(place) with ordinality u(x,n)) is distinct from 'number number number number string string string string' then
    raise exception using errcode='22023',message='place';end if;
   -- The casts below can't fail after these.
   perform (place->>0)::integer,(place->>1)::integer,(place->>2)::integer,(place->>3)::integer,(place->>6)::uuid;
  exception when others then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end;
 end if;
 if p_query->>'from'='catalog' then return '{"wines":[],"next":null,"catalogs":[]}';end if;
 with fits as (
  select f.wine_id,f.fit,array_position(array['exact','close','part'],f.fit) rank,f.missing,f.others from member_internal.fit_wines(words) f where words is not null
  union all
  select p.wine_id,null,0,0,0 from public.wine_pages p where words is null
 ), found as (
  select p.wine_id,f.fit,f.rank,f.missing,f.others,p.producer_plain,p.name_plain,
   case way when 'oldest' then coalesce(y.first,9999) when 'newest' then coalesce(-y.last,9999) else 0 end years
  from fits f join public.wine_pages p on p.wine_id=f.wine_id
   left join lateral (select min(e.year)::integer first,max(e.year)::integer last from public.wine_page_editions e
    where (way<>'best' or low is not null or high is not null) and e.wine_id=p.wine_id and e.year between coalesce(low,0) and coalesce(high,9999)) y on true
  where ((low is null and high is null) or y.first is not null) and (not p_query?'style' or p.style=p_query->>'style')
   and (not p_query?'country' or p.country_plain=member_internal.plain_text(p_query->>'country'))
   and (not p_query?'region' or p.region_plain=member_internal.plain_text(p_query->>'region'))
   and (not p_query?'grape' or member_internal.plain_text(p_query->>'grape')=any(p.grapes_plain))
   and member_internal.wine_listed(p.wine_id,p.merged_into)
 ), listed as (
  select x.*,row_number() over(order by x.years,x.rank,x.missing,x.others,x.producer_plain,x.name_plain,x.wine_id) n from found x
  where place is null or (x.years,x.rank,x.missing,x.others,x.producer_plain,x.name_plain,x.wine_id)
   >((place->>0)::integer,(place->>1)::integer,(place->>2)::integer,(place->>3)::integer,place->>4,place->>5,(place->>6)::uuid)
  order by n limit 21)
 select jsonb_build_object('wines',coalesce(jsonb_agg(member_internal.wine_row(p)||jsonb_build_object('fit',l.fit) order by l.n) filter(where l.n<=20),'[]'),
  'next',case when count(*)>20 then max(translate(encode(convert_to(jsonb_build_array(l.years,l.rank,l.missing,l.others,l.producer_plain,l.name_plain,l.wine_id,asked)::text,'UTF8'),'base64'),E'\n',''))
   filter(where l.n=20) end,'catalogs','[]'::jsonb) into answer
 from listed l join public.wine_pages p on p.wine_id=l.wine_id;
 return answer;
end $$;
drop function member_internal.xwines_row(member_internal.xwines_entries),member_internal.page_origin(public.wine_pages),member_internal.xwines_origin(),member_internal.fit_xwines(text),
 member_internal.index_xwines(public.xwines_catalog),member_internal.xwines_gaps(text),member_internal.xwines_forms(member_internal.xwines_entries),
 member_internal.read_xwines(public.xwines_catalog),member_internal.catalog_text(text,integer);
drop table member_internal.xwines_entry_words,member_internal.xwines_word_gaps,member_internal.xwines_words,member_internal.xwines_entries;
alter table public.wine_page_editions drop column from_entry;
alter table public.wine_pages drop column xwines_id;
notify pgrst,'reload schema';
