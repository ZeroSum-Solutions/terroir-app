-- 0223: finding the wines of the X-Wines catalog (0131), and adding a page from one of its entries. The contract is
-- src/domains/pilot/wines/port.ts (`find` with `from`, and `add_wine` with a catalog entry). LWIN is not searched yet, and an
-- entry of it is WINES_NOT_FOUND.
-- Additive. Requires 0215; it lands after 0222 and uses nothing of it.
--
-- An entry is not a page. Reading makes nothing: a page is made when a member adds the entry, and then the entry leaves the list.
-- A page from an entry keeps the entry's names and vintages. Its facts follow the catalog: a trigger writes them again when a newer
-- catalog changes them, so every lane goes on reading them from the page.
--
-- What an entry says is kept beside the catalog in xwines_entries, tidied once, because tidying it on each search would be too slow.
-- One whose producer or name is blank, too long or holds hidden characters is left out: it can't be shown or added.
do $$begin
 if to_regprocedure('public.public_find_wines(jsonb)') is null or to_regclass('public.xwines_catalog') is null then
  raise exception using errcode='55000',message='XWINES_SEARCH_REQUIRES_0215';end if;
end $$;

alter table public.wine_pages add column xwines_id integer unique;
-- Whether the vintage came with the page's entry. Otherwise a member added it.
alter table public.wine_page_editions add column from_entry boolean not null default false;

create table member_internal.xwines_entries (
 entry_id integer primary key references public.xwines_catalog(wine_id) on delete cascade,
 producer text not null,
 name text not null,
 style text,
 country text,
 region text,
 grapes text[] not null,
 years smallint[] not null,
 non_vintage boolean not null,
 producer_plain text collate "C" not null,
 name_plain text collate "C" not null,
 country_plain text,
 region_plain text,
 grapes_plain text[] not null
);
create index xwines_entries_years_idx on member_internal.xwines_entries using gin(years);
create index xwines_entries_non_vintage_idx on member_internal.xwines_entries(entry_id) where non_vintage;
-- As wine_words, wine_word_gaps and wine_page_words of 0215, for the entries.
create table member_internal.xwines_words (word text collate "C" primary key);
create table member_internal.xwines_word_gaps (
 gap text collate "C" not null,
 word text collate "C" not null references member_internal.xwines_words(word) on delete cascade,
 primary key(gap,word)
);
create table member_internal.xwines_entry_words (
 entry_id integer not null references member_internal.xwines_entries(entry_id) on delete cascade,
 word text collate "C" not null,
 named bit varying not null,
 primary key(entry_id,word)
);
create index xwines_entry_words_word_idx on member_internal.xwines_entry_words(word,entry_id);

-- Catalog words as a page may hold them, or null where it may not. Plain Latin letters and signs need no second look, which is slow.
create function member_internal.catalog_text(p text,p_most integer) returns text language sql immutable set search_path='' as $$
 select case when case when t ~ '^[ -~À-ÿ]+$' and t ~ '[[:alnum:]]' then char_length(t)<=p_most else member_internal.wine_text_ok(t,p_most) end then t end from (select btrim(regexp_replace(p,'[[:space:]]+',' ','g')) t) x $$;
-- What an entry says. Not a row where it can't be shown. In plpgsql, like the next one, because it then plans its query once for a whole load.
create function member_internal.read_xwines(p public.xwines_catalog) returns setof member_internal.xwines_entries language plpgsql stable set search_path='' as $$
begin
 return query select p.wine_id,e.producer,e.name,e.style,e.country,e.region,g.grapes,
  array(select distinct y::smallint from unnest(p.vintages) y where y between 1800 and 2200 order by 1),p.has_non_vintage,
  member_internal.plain_name(e.producer),member_internal.plain_name(e.name),member_internal.plain_text(e.country),member_internal.plain_text(e.region),member_internal.plain_list(g.grapes)
 from (select member_internal.catalog_text(p.winery_name,200) producer,member_internal.catalog_text(p.name,200) name,
   case lower(btrim(p.type)) when 'red' then 'red' when 'white' then 'white' when 'rosé' then 'rose' when 'rose' then 'rose' when 'sparkling' then 'sparkling'
    when 'dessert' then 'dessert' when 'dessert/port' then 'fortified' end style,
   member_internal.catalog_text(p.country,100) country,member_internal.catalog_text(p.region_name,200) region offset 0) e -- offset 0: each text is tidied once.
  cross join lateral (select coalesce(array_agg(x.grape order by x.n),'{}') grapes from (
    select (array_agg(t.grape order by t.n))[1] grape,min(t.n) n from (select member_internal.catalog_text(u.grape,100) grape,u.n from unnest(p.grapes) with ordinality u(grape,n) offset 0) t
    where t.grape is not null group by lower(t.grape) order by 2 limit 20) x) g
 where e.producer is not null and e.name is not null;
end $$;
-- The words of an entry, each in every form it can be typed in: those of index_wine_page in 0215. Accents are taken off once for all
-- of them, because a catalog has a hundred thousand entries.
create function member_internal.xwines_forms(p member_internal.xwines_entries) returns table(form text,bits bit varying) language plpgsql stable set search_path='' as $$
begin
 return query with part as materialized (
  select t.part,row_number() over(order by t.n)::integer n
  from regexp_split_to_table(member_internal.fold_text(p.producer||' '||p.name),'[^[:alnum:]''’·]+') with ordinality t(part,n) where t.part ~ '[[:alnum:]]'
 ), said as (
  select part.part words,part.n from part union all select member_internal.fold_text(concat_ws(' ',p.region,p.country,array_to_string(p.grapes,' '))),null
 ), forms as (
  select left(x.word,100) word,s.n from said s cross join lateral (
   select regexp_split_to_table(s.words,'[^[:alnum:]]+') union select regexp_split_to_table(regexp_replace(s.words,'[''’]|(?<=l)·(?=l)','','g'),'[^[:alnum:]]+')) x(word) where x.word<>''
 )
 select f.word,coalesce(bit_or(b.bit) filter(where f.n is not null),z.zero)::varbit from forms f
  cross join (select repeat('0',count(*)::integer)::varbit zero from part) z
  cross join lateral (select case when f.n is null then z.zero else set_bit(z.zero,f.n-1,1) end bit) b group by f.word,z.zero;
end $$;
-- Every form of a word with a letter left out, as word_gaps in 0215.
create function member_internal.xwines_gaps(p text) returns setof text language sql immutable rows 10 set search_path='' as $$
 select member_internal.word_gaps(p) where char_length(p)>=5 and p collate "default" ~ '^[[:alpha:]]+$' $$;
-- A load keeps its plans from the first row to the last. One made while a table was empty would read all of it for each row, so that is off.
create function member_internal.index_xwines(p public.xwines_catalog) returns void
language plpgsql volatile security definer set search_path='' set enable_seqscan='off' as $$
begin
 delete from member_internal.xwines_entries x where x.entry_id=p.wine_id;
 insert into member_internal.xwines_entries select r.* from member_internal.read_xwines(p) r;
 insert into member_internal.xwines_entry_words(entry_id,word,named) select x.entry_id,f.form,f.bits from member_internal.xwines_entries x cross join lateral member_internal.xwines_forms(x) f where x.entry_id=p.wine_id;
 with fresh as (
  insert into member_internal.xwines_words(word) select w.word from member_internal.xwines_entry_words w where w.entry_id=p.wine_id order by w.word on conflict do nothing returning word)
 insert into member_internal.xwines_word_gaps(gap,word) select g.gap,f.word from fresh f cross join lateral member_internal.xwines_gaps(f.word) g(gap);
end $$;
-- A load that sends every row again, as for newer ratings, does nothing here for a row that says the same.
create function member_internal.xwines_changed() returns trigger language plpgsql volatile security definer set search_path='' set enable_seqscan='off' as $$
begin
 if tg_op='UPDATE' and (old.name,old.type,old.grapes,old.country,old.region_name,old.winery_name,old.vintages,old.has_non_vintage)
  is not distinct from (new.name,new.type,new.grapes,new.country,new.region_name,new.winery_name,new.vintages,new.has_non_vintage) then return null;end if;
 perform member_internal.index_xwines(new);
 update public.wine_pages w set style=x.style,country=x.country,region=x.region,grapes=x.grapes from member_internal.xwines_entries x
  where x.entry_id=new.wine_id and w.xwines_id=x.entry_id and (w.style,w.country,w.region,w.grapes) is distinct from (x.style,x.country,x.region,x.grapes);
 return null;
end $$;
create trigger xwines_entry after insert or update of name,type,grapes,country,region_name,winery_name,vintages,has_non_vintage on public.xwines_catalog
 for each row execute function member_internal.xwines_changed();
select member_internal.index_xwines(c) from public.xwines_catalog c;

-- fit_wines of 0215, over the entries. supabase/tests/0223_xwines_search.sql holds both to the same rows.
create function member_internal.fit_xwines(p_text text) returns table(entry_id integer,fit text,missing integer,others integer)
language sql stable security definer set search_path='' as $$
 with typed as (select x.word collate "C" word,x.n::integer n,count(*) over()::integer total from unnest(member_internal.find_words(p_text,true)) with ordinality x(word,n)
 ), asked as materialized (
  select t.word,bit_or(set_bit(repeat('0',t.total)::varbit,t.n-1,1)) bits,repeat('0',t.total)::varbit zero,t.word collate "default" ~ '^[[:alpha:]]+$' letters,char_length(t.word) size from typed t group by t.word,t.total
 ), near as (
  select a.bits same,a.bits any_bits,v.word from asked a join member_internal.xwines_words v on v.word=a.word
  union all
  select a.zero,a.bits,v.word from asked a join member_internal.xwines_words v on v.word>a.word and v.word<a.word||chr(1114111) where a.letters and a.size>1
  union all
  select a.zero,a.bits,v.word from asked a cross join lateral member_internal.word_gaps(a.word) g(gap) join member_internal.xwines_word_gaps v on v.gap=g.gap
  where a.letters and a.size>=4 and member_internal.one_letter_slip(a.word,v.word)
 ), meant as materialized (select n.word,bit_or(n.same) same,bit_or(n.any_bits) any_bits from near n group by n.word
 ), hit as (
  select w.entry_id,m.same,m.any_bits,w.named from meant m join member_internal.xwines_entry_words w on w.word=m.word
  union all
  select e.entry_id,a.bits,a.bits,null from asked a join member_internal.xwines_entries e on e.years @> array[case when a.word ~ '^[0-9]{4}$' then a.word::smallint end] where a.word ~ '^[0-9]{4}$'
  union all
  select e.entry_id,a.bits,a.bits,null from asked a join member_internal.xwines_entries e on e.non_vintage where a.word='nv'
 ), page as (
  select h.entry_id,bit_or(h.same) same,bit_or(h.any_bits) any_bits,bit_or(h.named) named from hit h group by h.entry_id having bit_count(bit_or(h.any_bits))*2>=length(bit_or(h.any_bits)))
 select p.entry_id,case when bit_count(p.any_bits)<length(p.any_bits) then 'part' when p.same<>p.any_bits then 'close' else 'exact' end,(length(p.any_bits)-bit_count(p.any_bits))::integer,
  coalesce(length(p.named)-bit_count(p.named),(select length(w.named) from member_internal.xwines_entry_words w where w.entry_id=p.entry_id limit 1),0)::integer
 from page p $$;

-- Where the names and the facts of a page come from: the entry it was made from, word for word as CATALOGS in the port, or a member.
create function member_internal.xwines_origin() returns jsonb language sql immutable set search_path='' as $$
 select '{"name":"X-Wines","url":"https://github.com/rogerioxavier/X-Wines","licence":"CC0 1.0","confidence":"medium"}'::jsonb $$;
create function member_internal.page_origin(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select case when p.xwines_id is null then member_internal.member_origin() else member_internal.xwines_origin() end $$;
-- An entry in a list. The catalog and the id are all that add_wine needs.
create function member_internal.xwines_row(p member_internal.xwines_entries) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('from','catalog','entry',jsonb_build_object('catalog','xwines','entryId',p.entry_id::text),'producer',p.producer,'name',p.name,'style',p.style,'country',p.country,'region',p.region,
  'years',case when p.years<>'{}' then jsonb_build_object('first',p.years[1],'last',p.years[cardinality(p.years)]) end) $$;

-- 0208's, with the source of the page.
create or replace function member_internal.wine_facts(p public.wine_pages) returns jsonb language sql immutable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('field',f.field,'value',f.value,'origin',member_internal.page_origin(p)) order by f.n),'[]')
 from (values(1,'style',to_jsonb(p.style)),(2,'country',to_jsonb(p.country)),(3,'region',to_jsonb(p.region)),
  (4,'grapes',case when p.grapes<>'{}' then to_jsonb(p.grapes) end)) f(n,field,value) where f.value is not null $$;
create or replace function member_internal.wine_row(p public.wine_pages) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('from','page','wineId',p.wine_id,'checked',false,'origin',member_internal.page_origin(p),'producer',p.producer,'name',p.name,
  'style',p.style,'country',p.country,'region',p.region,
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from public.wine_page_editions e where e.wine_id=p.wine_id)) $$;

-- 0208's, with the source of the page and of each vintage.
create or replace function public.public_wine_page(p_wine_id uuid,p_edition_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare w public.wine_pages%rowtype;page jsonb;
begin
 if p_wine_id is null then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 select p.* into w from member_internal.wine_now(p_wine_id,null) n join public.wine_pages p on p.wine_id=n.wine_id;
 if not found then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 page:=jsonb_build_object('producer',w.producer,'name',w.name,'origin',member_internal.page_origin(w),'checked',false,'facts',member_internal.wine_facts(w));
 return page||jsonb_build_object('wineId',w.wine_id,'factsVersion',member_internal.request_digest(page),
  'editionId',case when p_edition_id is not null then (select n.edition_id from member_internal.wine_now(w.wine_id,p_edition_id) n) end,
  'vintages',(select coalesce(jsonb_agg(jsonb_build_object('editionId',e.edition_id,'vintage',member_internal.wine_vintage(e),'origin',case when e.from_entry then member_internal.page_origin(w) else member_internal.member_origin() end)
    order by e.year nulls last),'[]') from public.wine_page_editions e where e.wine_id=w.wine_id));
end $$;

-- 0208's, for an entry of X-Wines too. An entry has one page at most: a page that stands is answered, with the vintage added if it lacks it.
-- One whose page is hidden is not found. Otherwise equal names ask first, as for typed words.
create or replace function public.add_wine_page(p_operation_key uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare uuid_shape constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';w jsonb:=p_command->'wine';entry boolean;mine public.member_profiles%rowtype;
 prior jsonb;same jsonb;page uuid;edition uuid;answer jsonb;e member_internal.xwines_entries%rowtype;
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
 -- An entry gives the names, the facts and the vintages: the caller sends its id alone.
 if entry and w->>'catalog'='xwines' and w->>'entryId' ~ '^[1-9][0-9]{0,8}$' then
  select x.* into e from member_internal.xwines_entries x where x.entry_id=(w->>'entryId')::integer;
 end if;
 if entry then w:=jsonb_build_object('producer',e.producer,'name',e.name,'style',e.style,'country',e.country,'region',e.region,'grapes',to_jsonb(e.grapes));end if;
 -- Two people who add one wine at once are taken in turn, so the second finds the first one's page.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('wine_names:'||jsonb_build_array(member_internal.wine_key(w->>'producer'),member_internal.wine_key(w->>'name'))::text,208));
 perform member_internal.assert_can_act(mine.actor_id,'add_wine','wine_page');
 perform member_internal.assert_year_came(p_command->'vintage');
 if entry then
  if e.entry_id is null then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
  select p.wine_id into page from public.wine_pages p where p.xwines_id=e.entry_id;
  if found then
   select n.wine_id into page from member_internal.wine_now(page,null) n;
   if page is not null then perform member_internal.lock_item('wine_page',page);end if;
   -- A moderator may have hidden or merged it, before this or while this waited.
   if page is null or not member_internal.can_see(mine.actor_id,'wine_page',page) then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
   if p_command->'vintage'<>'null' then select x.edition_id into edition from member_internal.add_edition(page,p_command->'vintage') x;end if;
   answer:=member_internal.remember(mine.actor_id,'add_wine',p_operation_key,p_command,jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_wine',
    'result',jsonb_build_object('outcome','already_there','wine',jsonb_build_object('wineId',page,'editionId',edition))));
   return jsonb_set(answer,'{result,wine}',member_internal.name_wine(page,edition));
  end if;
 end if;
 select jsonb_agg(member_internal.wine_row(x::public.wine_pages) order by x.added_at,x.wine_id) into same from (select p.* from public.wine_pages p
  where p.producer_key=member_internal.wine_key(w->>'producer') and p.name_key=member_internal.wine_key(w->>'name') and p.merged_into is null and not member_internal.is_hidden('wine_page',p.wine_id)
   and not exists(select 1 from jsonb_array_elements_text(p_command->'notThese') t(id) join public.wine_pages o on o.wine_id=t.id::uuid where coalesce(o.merged_into,o.wine_id)=p.wine_id)
  order by p.added_at,p.wine_id limit 10) x;
 answer:=jsonb_build_object('version',1,'operationKey',p_operation_key,'kind','add_wine');
 if same is not null then return answer||jsonb_build_object('replayed',false,'result',jsonb_build_object('outcome','choose','pages',same));end if;
 insert into public.wine_pages(added_by,xwines_id,producer,name,style,country,region,grapes) values(mine.member_id,e.entry_id,w->>'producer',w->>'name',w->>'style',w->>'country',w->>'region',
  array(select x from jsonb_array_elements_text(w->'grapes') with ordinality u(x,o) order by o)) returning wine_id into page;
 insert into public.wine_page_editions(wine_id,year,from_entry) select page,y,true from unnest(e.years) y union all select page,null,true where e.non_vintage;
 if p_command->'vintage'<>'null' then select x.edition_id into edition from member_internal.add_edition(page,p_command->'vintage') x;end if;
 answer:=member_internal.remember(mine.actor_id,'add_wine',p_operation_key,p_command,
  answer||jsonb_build_object('result',jsonb_build_object('outcome','added','wine',jsonb_build_object('wineId',page,'editionId',edition))));
 return jsonb_set(answer,'{result,wine}',member_internal.name_wine(page,edition));
end $$;

-- 0215's, with the entries after the pages. Words are needed for them. The place holds which of the two its row is.
create or replace function public.public_find_wines(p_query jsonb) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='4s' as $$
declare fields constant text[]:=array['view','text','from','style','country','region','grape','fromYear','toYear','order','cursor'];
 words text;way text;low integer;high integer;asked text;place jsonb;held boolean;answer jsonb;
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
   -- Four numbers, four texts, and 0 among the pages or 1 among the entries. A null compares with nothing, so it would be an empty page.
   if jsonb_typeof(place) is distinct from 'array' or place->>7 is distinct from asked or place->>8 not in ('0','1')
    or (select string_agg(jsonb_typeof(x),' ' order by n) from jsonb_array_elements(place) with ordinality u(x,n)) is distinct from 'number number number number string string string string number' then
    raise exception using errcode='22023',message='place';end if;
   -- The casts below can't fail after these.
   perform (place->>0)::integer,(place->>1)::integer,(place->>2)::integer,(place->>3)::integer,case place->>8 when '0' then (place->>6)::uuid::text else (place->>6)::integer::text end;
  exception when others then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end;
 end if;
 held:=exists(select 1 from member_internal.xwines_entries);
 with fits as (
  select f.wine_id,f.fit,array_position(array['exact','close','part'],f.fit) rank,f.missing,f.others from member_internal.fit_wines(words) f where words is not null and p_query->>'from' is distinct from 'catalog'
  union all
  select p.wine_id,null,0,0,0 from public.wine_pages p where words is null
 ), found as (
  select 0 part,p.wine_id::text collate "C" id,f.fit,f.rank,f.missing,f.others,p.producer_plain,p.name_plain,
   case way when 'oldest' then coalesce(y.first,9999) when 'newest' then coalesce(-y.last,9999) else 0 end years
  from fits f join public.wine_pages p on p.wine_id=f.wine_id
   left join lateral (select min(e.year)::integer first,max(e.year)::integer last from public.wine_page_editions e
    where (way<>'best' or low is not null or high is not null) and e.wine_id=p.wine_id and e.year between coalesce(low,0) and coalesce(high,9999)) y on true
  where ((low is null and high is null) or y.first is not null) and (not p_query?'style' or p.style=p_query->>'style')
   and (not p_query?'country' or p.country_plain=member_internal.plain_text(p_query->>'country'))
   and (not p_query?'region' or p.region_plain=member_internal.plain_text(p_query->>'region'))
   and (not p_query?'grape' or member_internal.plain_text(p_query->>'grape')=any(p.grapes_plain))
   and member_internal.wine_listed(p.wine_id,p.merged_into)
  union all
  -- An entry that a page was made from is that page, also once the page was merged or hidden.
  select 1,x.entry_id::text collate "C",f.fit,array_position(array['exact','close','part'],f.fit),f.missing,f.others,x.producer_plain,x.name_plain,
   case way when 'oldest' then coalesce(y.first,9999) when 'newest' then coalesce(-y.last,9999) else 0 end
  from member_internal.fit_xwines(words) f join member_internal.xwines_entries x on x.entry_id=f.entry_id
   left join lateral (select min(u.year)::integer first,max(u.year)::integer last from unnest(x.years) u(year)
    where (way<>'best' or low is not null or high is not null) and u.year between coalesce(low,0) and coalesce(high,9999)) y on true
  where words is not null and p_query->>'from' is distinct from 'page' and ((low is null and high is null) or y.first is not null) and (not p_query?'style' or x.style=p_query->>'style')
   and (not p_query?'country' or x.country_plain=member_internal.plain_text(p_query->>'country'))
   and (not p_query?'region' or x.region_plain=member_internal.plain_text(p_query->>'region'))
   and (not p_query?'grape' or member_internal.plain_text(p_query->>'grape')=any(x.grapes_plain))
   and not exists(select 1 from public.wine_pages w where w.xwines_id=x.entry_id)
 ), listed as (
  select x.*,row_number() over(order by x.part,x.years,x.rank,x.missing,x.others,x.producer_plain,x.name_plain,x.id) n from found x
  where place is null or (x.part,x.years,x.rank,x.missing,x.others,x.producer_plain,x.name_plain,x.id)
   >((place->>8)::integer,(place->>0)::integer,(place->>1)::integer,(place->>2)::integer,(place->>3)::integer,place->>4,place->>5,place->>6)
  order by n limit 21)
 select jsonb_build_object('wines',coalesce(jsonb_agg(case l.part when 0 then (select member_internal.wine_row(p) from public.wine_pages p where p.wine_id=l.id::uuid)
    else (select member_internal.xwines_row(x) from member_internal.xwines_entries x where x.entry_id=l.id::integer) end||jsonb_build_object('fit',l.fit) order by l.n) filter(where l.n<=20),'[]'),
  'next',case when count(*)>20 then max(translate(encode(convert_to(jsonb_build_array(l.years,l.rank,l.missing,l.others,l.producer_plain,l.name_plain,l.id,asked,l.part)::text,'UTF8'),'base64'),E'\n',''))
   filter(where l.n=20) end,'catalogs',case when held then '["xwines"]' else '[]' end::jsonb) into answer
 from listed l;
 return answer;
end $$;

alter table member_internal.xwines_entries enable row level security;
alter table member_internal.xwines_words enable row level security;
alter table member_internal.xwines_word_gaps enable row level security;
alter table member_internal.xwines_entry_words enable row level security;
revoke all on member_internal.xwines_entries from public,anon,authenticated,service_role;
revoke all on member_internal.xwines_words from public,anon,authenticated,service_role;
revoke all on member_internal.xwines_word_gaps from public,anon,authenticated,service_role;
revoke all on member_internal.xwines_entry_words from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
