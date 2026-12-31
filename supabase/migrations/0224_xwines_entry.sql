-- 0224: reading one entry of the X-Wines catalog, so that a wine that was found can be opened before anybody made a page of it. The
-- contract is src/domains/pilot/wines/facts.ts (`entryViewSchema`).
-- Additive. Requires 0223. It adds one function, and reading still makes nothing.
--
-- The names, facts and vintages are those that a page made from the entry would have, with the same source. What a page doesn't keep is
-- read from the catalog: alcohol, body, acidity, dishes, and the ratings that came with it. Those were given elsewhere, by people who
-- are not members, so they are never counted with the reviews of 0222.
do $$begin
 if to_regprocedure('member_internal.fit_xwines(text)') is null then
  raise exception using errcode='55000',message='XWINES_ENTRY_REQUIRES_0223';end if;
end $$;

-- Null where nobody rated it: never a zero.
create function member_internal.xwines_rating(p_average numeric,p_count integer) returns jsonb language sql immutable set search_path='' as $$
 select case when p_average is not null and p_count>0 then jsonb_build_object('average',p_average,'count',p_count) end $$;

-- The same for every reader. `wineId` is the page that was made from the entry, as it stands now, or null. WINES_NOT_FOUND is the one
-- answer for an entry that is missing, that has no name to show, or whose page a moderator hid.
create function public.public_wine_entry(p_catalog text,p_entry_id text) returns jsonb
language plpgsql stable security definer set search_path='' set statement_timeout='4s' as $$
declare e member_internal.xwines_entries%rowtype;c public.xwines_catalog%rowtype;page uuid;origin constant jsonb:=member_internal.xwines_origin();
begin
 if coalesce(p_catalog not in ('xwines','lwin') or p_entry_id !~ '^[0-9]{1,18}$',true) then raise exception using errcode='22023',message='WINES_REQUEST_INVALID';end if;
 if p_catalog='xwines' and p_entry_id ~ '^[1-9][0-9]{0,8}$' then
  select x.* into e from member_internal.xwines_entries x where x.entry_id=p_entry_id::integer;
 end if;
 if e.entry_id is null then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 select w.wine_id into page from public.wine_pages w where w.xwines_id=e.entry_id;
 if found then
  select n.wine_id into page from member_internal.wine_now(page,null) n;
  if not found then raise exception using errcode='42501',message='WINES_NOT_FOUND';end if;
 end if;
 select x.* into c from public.xwines_catalog x where x.wine_id=e.entry_id;
 return jsonb_build_object('entry',jsonb_build_object('catalog','xwines','entryId',e.entry_id::text),'wineId',page,'producer',e.producer,'name',e.name,'origin',origin,
  -- As a page of this entry would say them.
  'facts',member_internal.wine_facts(jsonb_populate_record(null::public.wine_pages,jsonb_build_object('xwines_id',e.entry_id,'style',e.style,'country',e.country,'region',e.region,'grapes',e.grapes))),
  'vintages',(select coalesce(jsonb_agg(jsonb_build_object('vintage',v.vintage,'rating',v.rating) order by v.n),'[]') from (
    select to_jsonb(y.year) vintage,member_internal.xwines_rating(r.rating_avg,r.rating_count) rating,y.n from unnest(e.years) with ordinality y(year,n)
     left join public.xwines_vintage_ratings r on r.wine_id=e.entry_id and r.vintage=y.year
    union all select '"non_vintage"'::jsonb,null,1000 where e.non_vintage) v),
  'catalog',jsonb_build_object('abv',case when c.abv>0 and c.abv<=100 then c.abv end,'body',member_internal.catalog_text(c.body,100),'acidity',member_internal.catalog_text(c.acidity,100),
   'dishes',(select coalesce(jsonb_agg(d.dish order by d.n),'[]') from (select member_internal.catalog_text(u.dish,100) dish,min(u.n) n from unnest(c.harmonize) with ordinality u(dish,n) group by 1) d where d.dish is not null),
   'rating',member_internal.xwines_rating(c.rating_avg,c.rating_count)));
end $$;

revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.public_wine_entry(text,text) from public,anon,authenticated,service_role;
grant execute on function public.public_wine_entry(text,text) to service_role;
notify pgrst,'reload schema';
