-- 0173: agent catalog search in the database. The catalog_search tool matched in memory over every approved row of a
-- venue; for a large catalog it now asks this function for a bounded, scoped SUPERSET of the rows its matcher could
-- keep, and runs the same matcher over those rows only (src/domains/agents/tools/catalog-search.ts).
-- Additive. Requires 0152 (scope helpers). No existing table, view, policy or function is changed; two expression
-- indexes and two partial indexes are added to pilot_wines and pilot_producers.
--
-- Words. name_words folds a name the way the in-memory searchWords does for a "sure" name: compatibility
-- decomposition (NFKD), combining accents U+0300-U+036F dropped, lower case, a split between digits and letters, a
-- split at every run of other characters. A name is sure when it holds only long-assigned Latin characters and, once
-- decomposed, only ASCII and those accents, each accent after a letter or another accent, and at least one word. For a
-- sure name these are exactly the in-memory words. A name that is not sure (another script, a mark after a digit, a
-- name with no word) is ALWAYS a candidate, so nothing here has to fold it the way the in-memory matcher does.
--
-- Keys. The in-memory matcher keeps a row only when a query word is a name word, starts a name word (three letters or
-- more) or is a spelling slip away from one (Damerau edit distance 1 for 4-7 letters, 2 for 8 or more), or when the
-- wine name holds no word (catalog-fit.ts loose, rivals, covers). Each name word gets keys, each query word gets keys,
-- and a word that could match shares at least one key:
--   w:<word>   a number or a word under three letters (these only ever match whole);
--   p:<start>  every start of three letters or more of a name word; a query word of three or more is p:<word>;
--   d:<text>   the word with up to N characters deleted (N = 1 for a name word of 3-5 letters, 2 for 6-15; for a
--              query word, its slip allowance): two words within k edits become the same text after at most k
--              deletions from each, a change, an addition or a swap of neighbours costing one deletion a side;
--   L:<length> a name word of 16 letters or more is keyed by its length; a query word asks for every length within
--              its allowance from 16 up.
-- Filler words get keys like any other word: that only adds candidates. GIN indexes over the keys find the producers
-- and wines; partial indexes find the names that are not sure.
--
-- Scope. pilot_agent_catalog_candidates is SECURITY DEFINER (row security would keep the array operator off the
-- indexes) and re-derives the caller from the JWT: the catalog capability and visibility for the business and venue,
-- the same checks the policies behind pilot_v1_approved_catalog make. It reads only that venue's active approvals,
-- with the same joins and date predicates as the view, and returns the venue's approved count and either the candidate
-- rows (more false) or, when there are more than p_limit of them, no rows (more true).
do $$begin
 if to_regprocedure('scope_internal.scope_capability(uuid,uuid,text)') is null
 or to_regprocedure('scope_internal.scope_visible(uuid,uuid)') is null
 or to_regclass('public.pilot_v1_approved_catalog') is null then
 raise exception using errcode='55000',message='AGENT_CATALOG_SEARCH_REQUIRES_0152';end if;
end $$;

create schema catalog_search_internal;
revoke all on schema catalog_search_internal from public,anon,authenticated,service_role;

-- The pure helpers keep the default EXECUTE: an index expression runs them for whichever role writes a name.
-- No API role can name them, because no API role has USAGE on the schema.
create function catalog_search_internal.name_words(p_name text) returns text[]
language sql immutable strict parallel safe set search_path='' as $$
 select array(select distinct word from regexp_split_to_table(
  regexp_replace(regexp_replace(lower(regexp_replace(normalize(p_name, nfkd), '[\u0300-\u036f]', '', 'g')),
   '([0-9])([a-z])', '\1 \2', 'g'), '([a-z])([0-9])', '\1 \2', 'g'), '[^a-z0-9]+') word
  where word <> '' order by word) $$;

create function catalog_search_internal.name_sure(p_name text) returns boolean
language sql immutable strict parallel safe set search_path='' as $$
 select p_name !~ '[^\u0001-\u024f\u0300-\u036f\u1e00-\u1eff\uff01-\uff5e]'
  and normalize(p_name, nfkd) !~ '[^\u0001-\u007f\u0300-\u036f]'
  and normalize(p_name, nfkd) !~ '(^|[^A-Za-z\u0300-\u036f])[\u0300-\u036f]'
  and cardinality(catalog_search_internal.name_words(p_name)) > 0 $$;

create function catalog_search_internal.deletions(p_word text, p_most integer) returns text[]
language sql immutable strict parallel safe set search_path='' as $$
 select array(select distinct variant from (
  select p_word as variant
  union all select left(p_word, i - 1) || substr(p_word, i + 1) from generate_series(1, length(p_word)) i where p_most >= 1
  union all select left(p_word, i - 1) || substr(p_word, i + 1, j - i - 1) || substr(p_word, j + 1)
   from generate_series(1, length(p_word)) i, generate_series(i + 1, length(p_word)) j where p_most >= 2
 ) variants order by variant) $$;

create function catalog_search_internal.word_keys(p_word text) returns text[]
language sql immutable strict parallel safe set search_path='' as $$
 select case when p_word ~ '^[0-9]+$' or length(p_word) < 3 then array['w:' || p_word]
  else array(select 'p:' || left(p_word, n) from generate_series(3, length(p_word)) n)
   || case when length(p_word) <= 15 then array(select 'd:' || variant
     from unnest(catalog_search_internal.deletions(p_word, case when length(p_word) <= 5 then 1 else 2 end)) variant)
    else array['L:' || length(p_word)] end end $$;

create function catalog_search_internal.name_keys(p_name text) returns text[]
language sql immutable strict parallel safe set search_path='' as $$
 select array(select distinct k from unnest(catalog_search_internal.name_words(p_name)) word,
  unnest(catalog_search_internal.word_keys(word)) k order by k) $$;

create function catalog_search_internal.query_keys(p_words text[]) returns text[]
language sql immutable strict parallel safe set search_path='' as $$
 select array(select distinct k from unnest(p_words) word, lateral (
  select case when length(word) < 4 then 0 when length(word) < 8 then 1 else 2 end as slip) s,
  lateral unnest(case when word ~ '^[0-9]+$' or length(word) < 3 then array['w:' || word]
   else array['p:' || word]
    || case when slip > 0 and length(word) <= 15 + slip then array(select 'd:' || variant
      from unnest(catalog_search_internal.deletions(word, slip)) variant) else '{}'::text[] end
    || case when slip > 0 then array(select 'L:' || n
      from generate_series(greatest(16, length(word) - slip), length(word) + slip) n) else '{}'::text[] end end) k
  order by k) $$;

create index pilot_wines_catalog_search_keys_idx on public.pilot_wines using gin (catalog_search_internal.name_keys(name));
create index pilot_producers_catalog_search_keys_idx on public.pilot_producers using gin (catalog_search_internal.name_keys(name));
create index pilot_wines_catalog_search_unsure_idx on public.pilot_wines(id) where not catalog_search_internal.name_sure(name);
create index pilot_producers_catalog_search_unsure_idx on public.pilot_producers(id) where not catalog_search_internal.name_sure(name);

create function public.pilot_agent_catalog_candidates(p_business_id uuid, p_venue_id uuid, p_words text[], p_limit integer)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 v_keys text[];
 v_approved integer;
 v_found integer;
 v_rows jsonb;
begin
 if p_business_id is null or p_venue_id is null or p_words is null or p_limit is null
 or p_limit < 1 or p_limit > 5000 or array_ndims(p_words) is distinct from 1
 or cardinality(p_words) < 1 or cardinality(p_words) > 64
 or exists(select 1 from unnest(p_words) word where word is null or length(word) < 1 or length(word) > 2001) then
  raise exception using errcode='22023',message='AGENT_CATALOG_SEARCH_INVALID';
 end if;
 if not (scope_internal.scope_capability(p_business_id,p_venue_id,'catalog')
 and scope_internal.scope_visible(p_business_id,null) and scope_internal.scope_visible(p_business_id,p_venue_id)) then
  raise exception using errcode='42501',message='AGENT_CATALOG_SEARCH_FORBIDDEN';
 end if;
 v_keys := catalog_search_internal.query_keys(p_words);

 select count(*)::integer into v_approved
 from public.pilot_catalog_approvals a
 join public.businesses b on b.id=a.business_id
 join public.tenants t on t.id=b.id
 join public.venues v on v.id=a.venue_id and v.business_id=a.business_id
 join public.pilot_packages p on p.id=a.package_id
 join public.pilot_releases r on r.id=p.release_id
 join public.pilot_wines w on w.id=r.wine_id
 join public.pilot_producers pr on pr.id=w.producer_id
 where a.business_id=p_business_id and a.venue_id=p_venue_id
  and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date);

 -- One bounded read: up to p_limit + 1 candidate rows in approval order. More than p_limit means "too many": no rows.
 select count(*)::integer, coalesce(jsonb_agg(to_jsonb(hit) order by hit.approval_id),'[]'::jsonb) into v_found, v_rows
 from (
  with producers as (
   select pr.id from public.pilot_producers pr where catalog_search_internal.name_keys(pr.name) && v_keys
   union select pr.id from public.pilot_producers pr where not catalog_search_internal.name_sure(pr.name)
  ), wines as (
   select w.id from public.pilot_wines w where catalog_search_internal.name_keys(w.name) && v_keys
   union select w.id from public.pilot_wines w where not catalog_search_internal.name_sure(w.name)
   union select w.id from public.pilot_wines w join producers on producers.id=w.producer_id
  )
  select a.id as approval_id,a.business_id,a.venue_id,p.id as package_id,p.package_kind,p.volume_ml,r.vintage_kind,
   r.vintage_year,w.id as wine_id,w.name as wine_name,pr.name as producer_name,pr.country_code
  from wines
  join public.pilot_wines w on w.id=wines.id
  join public.pilot_producers pr on pr.id=w.producer_id
  join public.pilot_releases r on r.wine_id=w.id
  join public.pilot_packages p on p.release_id=r.id
  join public.pilot_catalog_approvals a on a.package_id=p.id
  join public.businesses b on b.id=a.business_id
  join public.tenants t on t.id=b.id
  join public.venues v on v.id=a.venue_id and v.business_id=a.business_id
  where a.business_id=p_business_id and a.venue_id=p_venue_id
   and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)
  order by a.id
  limit p_limit + 1
 ) hit;
 if v_found > p_limit then
  return jsonb_build_object('approved',v_approved,'more',true,'rows','[]'::jsonb);
 end if;
 return jsonb_build_object('approved',v_approved,'more',false,'rows',v_rows);
end $$;

revoke all on function public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer) from public,anon,authenticated,service_role;
grant execute on function public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer) to authenticated;

comment on function public.pilot_agent_catalog_candidates(uuid,uuid,text[],integer) is
 'Agent catalog search (0173): for a caller with the catalog capability at the venue, the venue''s approved count and a '
 'superset of the approved rows the in-memory catalog matcher could keep for these query words, or more=true and no '
 'rows when there are more than p_limit. 22023 invalid input, 42501 no catalog access.';

notify pgrst,'reload schema';
