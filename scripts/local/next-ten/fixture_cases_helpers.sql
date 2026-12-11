-- SOURCE ONLY. Helpers exist only in the owned setup transaction's pg_temp.
create function pg_temp.case_claim(u uuid) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,false);
 perform set_config('request.jwt.claim.sub',u::text,false);perform set_config('request.jwt.claim.role','authenticated',false);
end $$;
create function pg_temp.case_receive(t uuid,v uuid,a uuid,p uuid,n integer) returns jsonb language plpgsql as $$
declare r jsonb;l uuid;place uuid;begin
 r:=public.pilot_commit_receipt(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','receive','approval_id',a,'package_id',p,'package_count',n::text,'source_ref','Owned next-ten cases','cost',null));
 select lot.id,rc.destination_location_id into strict l,place from public.stock_lots lot join public.receipt_line_dispositions d on d.id=lot.origin_disposition_id
 join public.receipt_lines line on line.id=d.receipt_line_id join public.receipts rc on rc.id=line.receipt_id where rc.id=(r->>'receipt_id')::uuid;
 return jsonb_build_object('lotId',l,'rootId',place,'receipt',r);
end $$;
create function pg_temp.case_prepare(t uuid,v uuid,l uuid) returns uuid[] language plpgsql as $$
declare r jsonb;ids uuid[];begin
 r:=public.pilot_materialize_bottles(t,v,gen_random_uuid(),jsonb_build_object('version',1,'lotId',l));
 select array_agg(value::uuid order by n) into ids from jsonb_array_elements_text(r->'bottleIds') with ordinality b(value,n);
 if coalesce(cardinality(ids),0)=0 then raise exception 'CASES_NO_MATERIALIZED_IDS';end if;return ids;
end $$;
create function pg_temp.case_place(t uuid,v uuid,parent uuid,label text) returns uuid language plpgsql as $$
declare id uuid:=gen_random_uuid();r jsonb;begin
 r:=public.pilot_commit_venue_place(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','create','placeId',id,'parentId',parent,'placeKind','room','name',label));
 if r->'place'->>'placeId' is distinct from id::text then raise exception 'CASES_PLACE_ACK';end if;return (r->'place'->>'placeId')::uuid;
end $$;
create function pg_temp.case_service(id uuid,k text,n integer default null) returns jsonb language plpgsql as $$
declare b public.physical_bottles%rowtype;c jsonb;op uuid:=gen_random_uuid();begin
 select * into strict b from public.physical_bottles where physical_bottles.id=case_service.id;
 c:=jsonb_build_object('version',1,'kind',k,'operationKey',op,'actorId',scope_internal.current_actor_id(),'tenantId',b.owner_tenant_id,'venueId',b.venue_id,
 'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status);
 c:=c||case k when 'open' then jsonb_build_object('preservationMethod','none') when 'pour' then jsonb_build_object('amountMl',n) when 'waste' then jsonb_build_object('amountMl',n,'reason','Owned cases waste') else '{}'::jsonb end;
 return public.pilot_commit_physical_service(b.owner_tenant_id,b.venue_id,op,c);
end $$;
create function pg_temp.case_move(id uuid,destination uuid) returns jsonb language plpgsql as $$
declare b public.physical_bottles%rowtype;p uuid;begin
 select * into strict b from public.physical_bottles where physical_bottles.id=case_move.id;select package_id into strict p from public.stock_lots where stock_lots.id=b.lot_id;
 return public.pilot_commit_venue_place(b.owner_tenant_id,b.venue_id,gen_random_uuid(),jsonb_build_object('version',1,'kind','move','bottleId',b.id,'lotId',b.lot_id,'packageId',p,'wineId',b.wine_id,
 'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'expectedRetired',b.retired,
 'sourcePlaceId',b.custody_location_id,'destinationPlaceId',destination,'reason','Owned cases exact move','confirmsSameBottlePresent',true));
end $$;
create function pg_temp.case_begin(t uuid,v uuid,ids uuid[],pairs jsonb) returns jsonb language sql as $$
 select public.pilot_begin_count(t,v,gen_random_uuid(),stock_internal.exact_count_selector(jsonb_build_object('version',2,'bottleIds',to_jsonb(ids),'lotLocations',pairs)))
$$;
create function pg_temp.case_venue(c jsonb,label text) returns jsonb language plpgsql as $$
declare v uuid;a uuid;begin
 if label !~ '^c10_(sql|business|http|browser_(320|390)_(daylight|nocturne))$' then raise exception 'CASES_VENUE_NAME_REFUSED';end if;
 insert into public.venues(business_id,name) values((c->>'tenantId')::uuid,'Owned cases '||(c->>'runId')||' '||label) returning id into v;
 insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
 values((c->>'packageId')::uuid,(c->>'tenantId')::uuid,v,'next_ten_fixture','Owned cases '||label,(c->>'actorUserId')::uuid) returning id into a;
 return jsonb_build_object('venueId',v,'approvalId',a);
end $$;
