-- 0211: reading the maps of 0210. The contract is STORAGE_VIEWS in src/domains/pilot/storage/port.ts, and the search and sort rules are
-- in rules.ts beside it. Functions only. Requires 0210.
--
-- read_storage answers one view of one cellar to its owner, from one snapshot, and takes no lock. It asks for no profile and no age:
-- whoever closed their profile still finds their bottles.
do $$begin
 if to_regprocedure('public.run_storage_command(uuid,uuid,jsonb)') is null then
  raise exception using errcode='55000',message='STORAGE_READS_REQUIRES_0210';end if;
end $$;

-- folded of rules.ts. `lower` needs a collation that knows more than A to Z.
create function member_internal.folded(p text) returns text language sql immutable set search_path='' as $$
 select translate(lower(translate(regexp_replace(normalize(p,nfkd),'[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u0655\u0670]','','g'),U&'\2018\2019\02BC','''''''') collate "und-x-icu"),U&'\03C2',U&'\03C3') $$;

-- Whether this is a query of storageQuerySchema without `tenantId`. False, never an error.
create function member_internal.storage_query_ok(p jsonb) returns boolean language plpgsql immutable set search_path='' as $$
declare v text;must text[];may text[];
begin
 if jsonb_typeof(p) is distinct from 'object' then return false;end if;
 if jsonb_typeof(p->'view') is distinct from 'string' then return false;end if;
 v:=p->>'view';
 must:=case v when 'units' then '{}' when 'unit' then array['id'] when 'find' then array['text'] when 'loose' then array['id'] when 'places' then '{}' end;
 may:=case v when 'find' then array['after'] when 'loose' then array['text','after'] when 'places' then array['after'] else '{}' end;
 if must is null or not p ?& must or p-(must||may||array['view'])<>'{}' then return false;end if;
 if p?'id' and not member_internal.id_ok(p->'id') or p?'after' and not member_internal.id_ok(p->'after') then return false;end if;
 return not p?'text' or (jsonb_typeof(p->'text')='string' and stock_internal.venue_place_name(p->>'text') and char_length(p->>'text')<=100);
end $$;

-- The place with its names from the cellar down. The walk up stops after 100 names, so the outermost of a deeper place are left out.
create function member_internal.storage_place(p_tenant_id uuid,p_place_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 with recursive up(id,parent,name,n) as (
  select l.id,l.parent_location_id,l.name,1 from public.custody_locations l where l.id=p_place_id and l.tenant_id=p_tenant_id
  union all
  select l.id,l.parent_location_id,l.name,u.n+1 from up u join public.custody_locations l on l.id=u.parent and l.tenant_id=p_tenant_id where u.n<100)
 select jsonb_build_object('placeId',p_place_id,'path',jsonb_agg(u.name order by u.n desc)) from up u $$;

-- The bottles of a cellar with their words, in whatever state. `words` is searchText of rules.ts, worked out once for each wine and size.
create function member_internal.storage_bottles(p_tenant_id uuid) returns table(bottle_id uuid,place_id uuid,state_version bigint,sealed boolean,words text,bottle jsonb)
language sql stable security definer set search_path='' as $$
 with wines as materialized (
  select k.id,member_internal.folded(m.name||' '||w.name||' '||case r.vintage_kind when 'non_vintage' then 'NV' else coalesce(r.vintage_year::text,'') end) words,
   jsonb_build_object('packageId',k.id,'producerName',m.name,'wineName',w.name,'vintageKind',r.vintage_kind,'vintageYear',r.vintage_year,'volumeMl',k.volume_ml) bottle
  from public.pilot_packages k join public.pilot_releases r on r.id=k.release_id join public.pilot_wines w on w.id=r.wine_id join public.pilot_producers m on m.id=w.producer_id
  where k.id in (select l.package_id from public.stock_lots l where l.owner_tenant_id=p_tenant_id))
 select b.id,b.custody_location_id,b.state_version,b.status='sealed' and not b.retired,x.words,x.bottle||jsonb_build_object('bottleId',b.id)
 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id and l.owner_tenant_id=p_tenant_id join wines x on x.id=l.package_id where b.owner_tenant_id=p_tenant_id and b.venue_id is null $$;

create function member_internal.storage_unit(p_reader uuid,u public.storage_units) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('unitId',u.unit_id,'unitVersion',u.version,'name',u.name,'look',u.look,'place',member_internal.storage_place(u.owner_tenant_id,u.place_id),'rows',u.rows,
  -- Null once Media has deleted it. The corners belong to one photo alone.
  'photo',(select x||jsonb_build_object('corners',case when x->>'mediaId'=u.photo_id::text then u.corners end) from jsonb_array_elements(member_internal.item_photos(p_reader,'storage_unit',u.unit_id)) x limit 1),
  'filled',(select count(*) from public.slot_placements s where s.unit_id=u.unit_id)) $$;

create function public.read_storage(p_tenant_id uuid,p_query jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;v text:=p_query->>'view';u public.storage_units%rowtype;after_id uuid;after_words text;after_path text[];wanted text[];answer jsonb;
begin
 if p_tenant_id is null or not member_internal.storage_query_ok(p_query) then raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
 a:=member_internal.own_actor();
 -- The same terms as for the commands and in can_see.
 if a is null or not exists(select 1 from public.personal_contexts c join public.tenants t on t.id=c.id and t.archived_at is null
  join public.scope_grants g on g.tenant_id=c.id and g.actor_id=c.owner_actor_id and g.scope_kind='personal' and g.can_manage_collection and g.revoked_at is null
  where c.id=p_tenant_id and c.owner_actor_id=a) then raise exception using errcode='42501',message='STORAGE_CELLAR_CLOSED';end if;
 if v='units' then
  return jsonb_build_object('units',(select coalesce(jsonb_agg(member_internal.storage_unit(a,x) order by x.made_at,x.unit_id),'[]') from public.storage_units x where x.owner_tenant_id=p_tenant_id));
 end if;
 if v in ('unit','loose') then
  select * into u from public.storage_units x where x.unit_id=(p_query->>'id')::uuid and x.owner_tenant_id=p_tenant_id;
  if not found then raise exception using errcode='42501',message='STORAGE_NOT_FOUND';end if;
 end if;
 if v='unit' then
  return jsonb_build_object('unit',member_internal.storage_unit(a,u),
   'bottles',(select coalesce(jsonb_agg(jsonb_build_object('bottle',b.bottle,'row',s.row_number,'column',s.column_number,'place',p.place) order by s.row_number,s.column_number,p.place,b.bottle_id),'[]')
    from public.slot_placements s join member_internal.storage_bottles(p_tenant_id) b on b.bottle_id=s.bottle_id
     cross join lateral (select case when (u.rows#>>array[(s.row_number-1)::text,'pile'])::boolean then null else s.place_number end) p(place) where s.unit_id=u.unit_id),
   'loose',(select count(*) from public.physical_bottles b where b.owner_tenant_id=p_tenant_id and b.custody_location_id=u.place_id and b.venue_id is null and b.status='sealed' and not b.retired
    and not exists(select 1 from public.slot_placements s where s.bottle_id=b.id)));
 end if;
 after_id:=(p_query->>'after')::uuid;
 if v='places' then
  if after_id is not null then
   select array(select member_internal.folded(n) from jsonb_array_elements_text(member_internal.storage_place(p_tenant_id,l.id)->'path') with ordinality x(n,i) order by i) into after_path
    from public.custody_locations l where l.id=after_id and l.tenant_id=p_tenant_id and l.venue_id is null;
   if not found then raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
  end if;
  with places as (
   select l.id,p.place,f.path from public.custody_locations l cross join lateral (select member_internal.storage_place(p_tenant_id,l.id)) p(place)
    cross join lateral (select array(select member_internal.folded(n) from jsonb_array_elements_text(p.place->'path') with ordinality x(n,i) order by i)) f(path)
   where l.tenant_id=p_tenant_id and l.venue_id is null and l.active
  ), page as (
   select x.*,row_number() over(order by x.path collate "C",x.id) n from places x where after_id is null or (x.path collate "C",x.id)>(after_path,after_id) order by n limit 51)
  select jsonb_build_object('rows',coalesce(jsonb_agg(x.place||jsonb_build_object('sealed',(select count(*) from public.physical_bottles b where b.owner_tenant_id=p_tenant_id and b.custody_location_id=x.id
    and b.venue_id is null and b.status='sealed' and not b.retired)) order by x.n) filter(where x.n<=50),'[]'),
   'next',case when count(*)>50 then max(x.id::text) filter(where x.n=50) end) into answer from page x;
  return answer;
 end if;
 if after_id is not null then
  select b.words into after_words from member_internal.storage_bottles(p_tenant_id) b where b.bottle_id=after_id;
  if not found then raise exception using errcode='22023',message='STORAGE_REQUEST_INVALID';end if;
 end if;
 -- Every word is somewhere in the text. All that `\s` of a page knows and that is still there after folding parts two words.
 wanted:=regexp_split_to_array(coalesce(member_internal.folded(p_query->>'text'),''),'[ \u1680\u2028\u2029\ufeff]+');
 with page as (
  select b.*,row_number() over(order by b.words collate "C",b.bottle_id) n from member_internal.storage_bottles(p_tenant_id) b
  where b.sealed and (v='find' or (b.place_id=u.place_id and not exists(select 1 from public.slot_placements s where s.bottle_id=b.bottle_id)))
   and not exists(select 1 from unnest(wanted) w where strpos(b.words,w)=0) and (after_id is null or (b.words collate "C",b.bottle_id)>(after_words,after_id))
  order by n limit 51)
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('bottle',x.bottle,'bottleVersion',x.state_version,'place',member_internal.storage_place(p_tenant_id,x.place_id),
   'spot',member_internal.bottle_spot(x.bottle_id)) order by x.n) filter(where x.n<=50),'[]'),'next',case when count(*)>50 then max(x.bottle_id::text) filter(where x.n=50) end) into answer from page x;
 return answer;
end $$;

revoke all on all functions in schema member_internal from public,anon,authenticated,service_role;
revoke all on function public.read_storage(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.read_storage(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
