-- 0215: finding wine pages, and the gate before a label photo is read. The contracts are src/domains/pilot/wines/port.ts
-- (`find` and `choices`) and src/domains/pilot/label/port.ts (`start_label_reading`).
-- Additive. Requires 0214.
--
-- public_find_wines finds pages by words, by facts and by years. Catalog entries are not searched: a page doesn't keep the entry it
-- came from yet, and add_wine_page refuses entries. So `from` "catalog" is an empty list, and `catalogs` names none.
-- A page belongs to nobody and no block works on it, so every reader gets the same answer. A page that was merged or that a
-- moderator hid is in no answer and in no count.
--
-- The rule for how well words fit is `fitOf` in src/domains/pilot/wines/fit.ts. supabase/tests/0215_find_wines.sql and
-- src/test/contracts/pilot-find-matrix.test.ts hold both to the same rows.
--
-- start_label_reading keeps no photo and no words: only that this person had one read, for the hourly number.
--
-- Refusals: WINES_REQUEST_INVALID, also for a place in another list; for a reading those of 0199 to 0204.
do $$begin
 if to_regprocedure('public.read_comments(uuid,text)') is null then
  raise exception using errcode='55000',message='FIND_WINES_REQUIRES_0214';end if;
end $$;

insert into public.write_allowances(action,hourly) values('read_label',60);

-- Small letters without accents or other marks, and the letters that Unicode doesn't take apart as two. Signs stay.
create function member_internal.fold_text(p text) returns text language sql immutable set search_path='' as $$
 select replace(replace(replace(replace(replace(lower(regexp_replace(normalize(p,NFKD),
  '[\u0300-\u036f\u0483-\u0489\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u0900-\u0903\u093a-\u093c\u093e-\u094f\u0e31\u0e34-\u0e3a\u0e47-\u0e4e\u20d0-\u20f0\u3099\u309a\ufe00-\ufe0f]','','g')),
  'ß','ss'),'œ','oe'),'æ','ae'),'ø','o'),'ł','l') $$;
-- The words in their order. Joined: "d'Orsay" is "dorsay" and the dot of l·l is gone. A word is cut at
-- three hundred letters, which an index still holds twice in one row. Only a sign that stands for several letters gets a word there.
create function member_internal.find_words(p text,p_joined boolean) returns text[] language sql immutable set search_path='' as $$
 select coalesce(array_agg(left(w,300) order by n) filter(where w<>''),'{}')
 from regexp_split_to_table(case when p_joined then regexp_replace(member_internal.fold_text(p),'[''’]|(?<=l)·(?=l)','','g') else member_internal.fold_text(p) end,
  '[^[:alnum:]]+') with ordinality x(w,n) $$;
-- For comparing a whole value, of which nothing is cut, and for the order of a list.
create function member_internal.plain_text(p text) returns text language sql immutable set search_path='' as $$
 select btrim(regexp_replace(member_internal.fold_text(p),'[^[:alnum:]]+',' ','g'),' ') $$;
create function member_internal.plain_name(p text) returns text language sql immutable set search_path='' as $$
 select left(member_internal.plain_text(p),100) $$;
create function member_internal.plain_list(p text[]) returns text[] language sql immutable set search_path='' as $$
 select coalesce(array_agg(member_internal.plain_text(x) order by n),'{}') from unnest(p) with ordinality u(x,n) $$;

-- One letter added, missing, changed or swapped with its neighbour: isOneLetterSlip of src/domains/wine-knowledge/name-match.ts.
create function member_internal.one_letter_slip(a text,b text) returns boolean language plpgsql immutable set search_path='' as $$
declare s integer:=0;la integer:=char_length(a);lb integer:=char_length(b);
begin
 if a=b or abs(la-lb)>1 then return false;end if;
 while s<la and s<lb and substr(a,s+1,1)=substr(b,s+1,1) loop s:=s+1;end loop;
 while la>s and lb>s and substr(a,la,1)=substr(b,lb,1) loop la:=la-1;lb:=lb-1;end loop;
 return (la-s<=1 and lb-s<=1) or (la-s=2 and lb-s=2 and substr(a,s+1,1)=substr(b,s+2,1) and substr(a,s+2,1)=substr(b,s+1,1));
end $$;

alter table public.wine_pages
 add column producer_plain text collate "C" not null generated always as (member_internal.plain_name(producer)) stored,
 add column name_plain text collate "C" not null generated always as (member_internal.plain_name(name)) stored,
 add column country_plain text generated always as (member_internal.plain_text(country)) stored,
 add column region_plain text generated always as (member_internal.plain_text(region)) stored,
 add column grapes_plain text[] not null generated always as (member_internal.plain_list(grapes)) stored;
create index wine_pages_plain_idx on public.wine_pages(producer_plain,name_plain,wine_id);
create index wine_page_editions_year_idx on public.wine_page_editions(year,wine_id);

-- Every word that some page has or had, once. A typed word is compared with these, not with each page that has them. None is taken
-- away: a word without a page finds nothing.
create table member_internal.wine_words (word text collate "C" primary key);
-- A word of five letters or more, as it is and with each one of its letters left out. Two words that are one slip apart have one of
-- these in common, so a slip is looked up, and never compared with every word that begins or ends the same.
create table member_internal.wine_word_gaps (
 gap text collate "C" not null,
 word text collate "C" not null references member_internal.wine_words(word) on delete cascade,
 primary key(gap,word)
);
create function member_internal.word_gaps(p text) returns setof text language sql immutable rows 10 set search_path='' as $$
 select p union select left(p,i-1)||substr(p,i+1) from generate_series(1,char_length(p)) i $$;
-- Every word a page can be found by, in each form it can be typed in. `named` has a bit for each word of the two names, and a 1 for
-- those that this is a form of, so that the words nobody typed can be counted.
create table member_internal.wine_page_words (
 wine_id uuid not null references public.wine_pages(wine_id) on delete cascade,
 word text collate "C" not null,
 named bit varying not null,
 primary key(wine_id,word)
);
create index wine_page_words_word_idx on member_internal.wine_page_words(word,wine_id);

create function member_internal.index_wine_page(p public.wine_pages) returns void
language sql volatile security definer set search_path='' as $$
 delete from member_internal.wine_page_words w where w.wine_id=p.wine_id;
 with part as materialized (
  select t.part,row_number() over(order by t.n)::integer n
  from regexp_split_to_table(member_internal.fold_text(p.producer||' '||p.name),'[^[:alnum:]''’·]+') with ordinality t(part,n) where t.part ~ '[[:alnum:]]'
 ), form as (
  select x.word,part.n from part cross join lateral unnest(member_internal.find_words(part.part,true)||member_internal.find_words(part.part,false)) x(word)
  union all
  select x.word,null from unnest(array[p.region,p.country]||p.grapes) f(value) cross join lateral unnest(member_internal.find_words(f.value,true)||member_internal.find_words(f.value,false)) x(word)
 )
 insert into member_internal.wine_page_words(wine_id,word,named)
 select p.wine_id,f.word,coalesce(bit_or(b.bits) filter(where f.n is not null),z.zero) from form f
  cross join (select repeat('0',count(*)::integer)::varbit zero from part) z
  cross join lateral (select case when f.n is null then z.zero else set_bit(z.zero,f.n-1,1) end bits) b group by f.word,z.zero;
 -- In one order, so that two pages with the same new words don't wait for each other. That holds for one page in a transaction.
 with fresh as (
  insert into member_internal.wine_words(word) select w.word from member_internal.wine_page_words w where w.wine_id=p.wine_id order by w.word on conflict do nothing returning word)
 insert into member_internal.wine_word_gaps(gap,word) select g.gap,f.word from fresh f cross join lateral member_internal.word_gaps(f.word) g(gap)
 where char_length(f.word)>=5 and f.word collate "default" ~ '^[[:alpha:]]+$' $$;
create function member_internal.wine_page_changed() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
 perform member_internal.index_wine_page(new);
 return null;
end $$;
create trigger wine_page_words after insert or update of producer,name,region,country,grapes on public.wine_pages
 for each row execute function member_internal.wine_page_changed();
select member_internal.index_wine_page(p) from public.wine_pages p;

-- Whether a page is in a list at all. Most pages never had a decision, and for those the first question is enough.
create function member_internal.wine_listed(p_wine_id uuid,p_merged_into uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select p_merged_into is null and case when exists(select 1 from public.moderation_actions m where m.kind='wine_page' and m.item_id=p_wine_id)
  then not member_internal.is_hidden('wine_page',p_wine_id) else true end $$;

-- How well each page fits the words: fitOf. A year fits a page with that vintage, and "nv" one with a non-vintage. A word is near
-- when it is the start of one, or one slip away from one of five letters or more. A word typed twice counts twice.
-- However much is typed, a word that many pages have is compared once, and a page's word is read once: each typed word is a bit,
-- `same` has those that are this word and `any` those that are near too.
create function member_internal.fit_wines(p_text text) returns table(wine_id uuid,fit text,missing integer,others integer)
language sql stable security definer set search_path='' as $$
 with typed as (select x.word collate "C" word,x.n::integer n,count(*) over()::integer total from unnest(member_internal.find_words(p_text,true)) with ordinality x(word,n)
 ), asked as materialized (
  select t.word,bit_or(set_bit(repeat('0',t.total)::varbit,t.n-1,1)) bits,repeat('0',t.total)::varbit zero,t.word collate "default" ~ '^[[:alpha:]]+$' letters,char_length(t.word) size from typed t group by t.word,t.total
 ), near as (
  select a.bits same,a.bits any_bits,v.word from asked a join member_internal.wine_words v on v.word=a.word
  union all
  select a.zero,a.bits,v.word from asked a join member_internal.wine_words v on v.word>a.word and v.word<a.word||chr(1114111) where a.letters and a.size>1
  union all
  select a.zero,a.bits,v.word from asked a cross join lateral member_internal.word_gaps(a.word) g(gap) join member_internal.wine_word_gaps v on v.gap=g.gap
  where a.letters and a.size>=4 and member_internal.one_letter_slip(a.word,v.word)
 ), meant as materialized (select n.word,bit_or(n.same) same,bit_or(n.any_bits) any_bits from near n group by n.word
 ), hit as (
  select w.wine_id,m.same,m.any_bits,w.named from meant m join member_internal.wine_page_words w on w.word=m.word
  union all
  select e.wine_id,a.bits,a.bits,null from asked a join public.wine_page_editions e on e.year=case when a.word ~ '^[0-9]{4}$' then a.word::integer end
  union all
  select e.wine_id,a.bits,a.bits,null from asked a join public.wine_page_editions e on e.year is null where a.word='nv'
 ), page as (
  select h.wine_id,bit_or(h.same) same,bit_or(h.any_bits) any_bits,bit_or(h.named) named from hit h group by h.wine_id having bit_count(bit_or(h.any_bits))*2>=length(bit_or(h.any_bits)))
 select p.wine_id,case when bit_count(p.any_bits)<length(p.any_bits) then 'part' when p.same<>p.any_bits then 'close' else 'exact' end,(length(p.any_bits)-bit_count(p.any_bits))::integer,
  coalesce(length(p.named)-bit_count(p.named),(select length(w.named) from member_internal.wine_page_words w where w.wine_id=p.wine_id limit 1),0)::integer
 from page p $$;

-- `find`: twenty pages and the place after them. A place holds what the last row was ordered by, and a digest of what was asked:
-- with another question it is refused. PostgREST puts the time limit on the whole call, before the call starts.
create function public.public_find_wines(p_query jsonb) returns jsonb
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

-- `choices`: what the listed pages can be browsed by. Values that differ only in case, accents or signs are one, in the words of
-- the page that was added first.
create function public.public_wine_choices(p_country text) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='4s' as $$
declare answer jsonb;
begin
 if char_length(p_country) not between 1 and 200 then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 with page as materialized (select p.* from public.wine_pages p where member_internal.wine_listed(p.wine_id,p.merged_into)
 ), said as (
  select 'countries' what,p.country value,p.country_plain plain,p.added_at,p.wine_id,1::bigint place from page p where p.country is not null
  union all select 'regions',p.region,p.region_plain,p.added_at,p.wine_id,1 from page p
   where p.region is not null and (p_country is null or p.country_plain=member_internal.plain_text(p_country))
  union all select 'grapes',g.value,p.grapes_plain[g.n],p.added_at,p.wine_id,g.n from page p cross join lateral unnest(p.grapes) with ordinality g(value,n)
 ), counted as (
  select s.what,s.plain,count(distinct s.wine_id) wines,(array_agg(s.value order by s.added_at,s.wine_id,s.place))[1] value from said s group by s.what,s.plain
 ), ranked as (select c.*,row_number() over(partition by c.what order by c.wines desc,c.plain collate "C") n from counted c
 ), lists as (select r.what,jsonb_agg(jsonb_build_object('value',r.value,'wines',r.wines) order by r.n) list from ranked r where r.n<=200 group by r.what)
 select jsonb_build_object(
  'styles',(select coalesce(jsonb_agg(jsonb_build_object('value',s.style,'wines',s.wines) order by s.n),'[]') from (select o.style,o.n,count(*) wines
    from unnest(array['red','white','rose','sparkling','dessert','fortified']) with ordinality o(style,n) join page p on p.style=o.style group by o.style,o.n) s),
  'countries',coalesce((select l.list from lists l where l.what='countries'),'[]'),'regions',coalesce((select l.list from lists l where l.what='regions'),'[]'),
  'grapes',coalesce((select l.list from lists l where l.what='grapes'),'[]'),
  'years',(select case when count(e.year)>0 then jsonb_build_object('first',min(e.year),'last',max(e.year)) end from page p join public.wine_page_editions e on e.wine_id=p.wine_id)) into answer;
 return answer;
end $$;

-- Before the server hands a label photo to a reader. It answers nothing: it refuses, or records the use. Nobody may call it yet: a use
-- that no reader follows would count for nothing and stop the down file. The migration that comes with a reader grants it to `authenticated`.
create function public.start_label_reading() returns void
language plpgsql volatile security definer set search_path='' as $$
declare mine public.member_profiles%rowtype;
begin
 mine:=member_internal.writer_profile();
 perform member_internal.assert_can_act(mine.actor_id,'read_label',null);
end $$;

alter table member_internal.wine_words enable row level security;
alter table member_internal.wine_word_gaps enable row level security;
alter table member_internal.wine_page_words enable row level security;
revoke all on member_internal.wine_words from public,anon,authenticated,service_role;
revoke all on member_internal.wine_word_gaps from public,anon,authenticated,service_role;
revoke all on member_internal.wine_page_words from public,anon,authenticated,service_role;
revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.public_find_wines(jsonb),public.public_wine_choices(text),public.start_label_reading() from public,anon,authenticated,service_role;
grant execute on function public.public_find_wines(jsonb),public.public_wine_choices(text) to service_role;
notify pgrst,'reload schema';
