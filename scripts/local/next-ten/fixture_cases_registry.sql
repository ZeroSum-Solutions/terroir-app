-- SOURCE ONLY. Explicit per-case canonical setup, never a verdict or HTTP call.
set local timezone='UTC';
create function pg_temp.registry_observe(t uuid,v uuid,p uuid,event text,financial text,revision text default 'opaque-a') returns jsonb language sql as $$
 select public.pilot_commit_pos(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','observe','sourceSystem','manual_pos','sourceEventId',event,'sourceRevision',revision,
 'packageId',p,'quantityMl',1,'financialStatus',financial,'occurredAt',to_char(clock_timestamp()-interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'sourceRef','Owned registry source review','provenance','manual'))
$$;
create function pg_temp.registry_import(p uuid,v2 boolean,label text,item text,from_at text,mapping jsonb default null,row_count integer default 1) returns jsonb language plpgsql as $$
declare content text;rows_value jsonb;command jsonb;stamp text:=to_char(clock_timestamp()-interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS"Z"');n integer;row_value jsonb;reviewed jsonb:='[]';begin
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||case when v2 then ',source_item_id,source_item_kind' else '' end||chr(10);
 if row_count not between 1 and 1000 then raise exception 'REGISTRY_IMPORT_ROW_BOUND';end if;
 for n in 1..(case when v2 then row_count else 5 end) loop
 content:=content||label||'-'||n||',opaque-a,Owned registry wine,1,glass,'||case n when 2 then 'void' when 3 then 'refund' else 'sale' end||','||stamp||case when v2 then ','||item||',catalog_item' else '' end||chr(10);end loop;
 rows_value:=case when v2 then stock_internal.pos_import_v2_parse(content) else stock_internal.pos_import_parse(content) end;
 for row_value in select value from jsonb_array_elements(rows_value) loop
 n:=(row_value->>'ordinal')::integer;
 row_value:=row_value||jsonb_build_object('disposition',case when not v2 and n=4 then 'excluded' when not v2 and n=5 then 'invalid' else 'accepted' end,'reason','Owned explicit source package and quantity review',
 'packageId',case when v2 or n<=3 then to_jsonb(p) else 'null'::jsonb end,'quantityMl',case when v2 or n<=3 then '150'::jsonb else 'null'::jsonb end);
 if v2 then
 row_value:=row_value||jsonb_build_object('interpretation','mapped','mappingSeriesId',mapping->'seriesId','mappingVersionId',mapping->'versionId','mappingOrdinal',mapping->'ordinal','mappingHeadVersionId',mapping->'versionId',
 'mappingEffectiveFrom',from_at,'mappingEffectiveTo',null,'mappingNumeratorMl','150','mappingDenominatorUnits','1');end if;
 reviewed:=reviewed||jsonb_build_array(row_value);end loop;
 return jsonb_build_object('version',case when v2 then 2 else 1 end,'kind','import','sourceSystem',case when v2 then 'synthetic_csv_v2' else 'synthetic_csv_v1' end,'schemaVersion',case when v2 then 2 else 1 end,
 'fileName','owned-'||label||'.csv','content',content,'contentSha256',encode(sha256(convert_to(content,'UTF8')),'hex'),'reviewSha256',encode(case when v2 then stock_internal.pos_import_v2_review_hash(reviewed) else stock_internal.pos_import_review_hash(reviewed) end,'hex'),'rights','synthetic_fixture_owned','rows',reviewed);
end $$;
create function pg_temp.registry_undo(bid uuid,original jsonb) returns jsonb language plpgsql as $$
declare b public.physical_bottles%rowtype;op uuid:=gen_random_uuid();begin
 select * into strict b from public.physical_bottles where id=bid;
 return public.pilot_commit_physical_service(b.owner_tenant_id,b.venue_id,op,jsonb_build_object('version',1,'kind','undo','operationKey',op,'actorId',scope_internal.current_actor_id(),'tenantId',b.owner_tenant_id,'venueId',b.venue_id,
 'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,
 'reversalOfOperationKey',original->'operationKey','restoreMl',1,'confirmsSameBottlePresent',true));
end $$;
do $registry_setup$
declare c jsonb:=nullif(current_setting('terroir.next_ten.registry_input',true),'')::jsonb;criterion text;purpose text;label text;long_label text;t uuid;v uuid;a uuid;p uuid;wine uuid;producer uuid;release uuid;role_name text;u uuid;actor uuid;
 r jsonb;inventory jsonb;ids uuid[];root uuid;place uuid;place2 uuid;extra jsonb;extra_ids uuid[];b public.physical_bottles%rowtype;original jsonb;linked jsonb;obs jsonb;first_mapping jsonb;command jsonb;
 scenario jsonb:='{}';requests jsonb:='[]';op uuid;planned_place uuid;series uuid;item text;from_at text;next_at text;n integer;result jsonb;row_value jsonb;rows_value jsonb:='[]';selector jsonb;pairs jsonb;places uuid[];
begin
 if c is null or current_user<>'postgres' or current_database()<>'postgres' then raise exception 'REGISTRY_OWNED_INPUT_REQUIRED';end if;
 criterion:=c->>'criterion';purpose:=c->>'purpose';label:=c->>'label';t:=(c->>'tenantId')::uuid;
 if purpose not in('browser','auth') or criterion not in('C1','C2','C3','C4','C5','C6','C7','C8','C9','C10')
 or label !~ '^(browser_c([1-9]|10)_(320|390)_(daylight|nocturne)|auth_c(3|4|5|6|9|10))$'
 or (purpose='auth' and criterion not in('C3','C4','C5','C6','C9','C10')) then raise exception 'REGISTRY_FIXED_CASE_REQUIRED';end if;
 role_name:=case criterion when 'C4' then 'pos_only' when 'C8' then 'cost' else 'permitted' end;u:=(c->'roles'->role_name->>'actorUserId')::uuid;actor:=(c->'roles'->role_name->>'actorId')::uuid;
 perform pg_temp.case_claim((c->>'actorUserId')::uuid);
 if exists(select 1 from public.pilot_wines where canonical_key=(c->>'runId')||'/'||label) then raise exception 'REGISTRY_NAMESPACE_EXISTS';end if;
  long_label:='Owned reviewed synthetic wine '||label||' '||repeat('complete identity ',4);
  insert into public.pilot_producers(canonical_key,source_system,source_id,name) values((c->>'runId')||'/'||label,'next_ten_fixture',label,'Owned registry producer') returning id into producer;
  insert into public.pilot_wines(producer_id,canonical_key,source_system,source_id,name) values(producer,(c->>'runId')||'/'||label,'next_ten_fixture',label,long_label) returning id into wine;
  insert into public.pilot_releases(wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) values(wine,(c->>'runId')||'/'||label,'next_ten_fixture',label,'year',2021) returning id into release;
  insert into public.pilot_packages(release_id,canonical_key,source_system,source_id,package_kind,volume_ml) values(release,(c->>'runId')||'/'||label,'next_ten_fixture',label,'bottle',750) returning id into p;
 if purpose='browser' then
  if criterion='C10' then
   inventory:=pg_temp.case_count_inventory(c||jsonb_build_object('packageId',p),'c10_browser_'||replace(c->>'matrix','-','_'));
  else
   insert into public.venues(business_id,name) values(t,'Owned registry '||(c->>'runId')||' '||label) returning id into v;
   insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
   values(p,t,v,'next_ten_fixture','Owned registry explicit package',u) returning id into a;
  end if;
 else
  v:=(c->'venues'->>'secondary')::uuid;
  insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
  values(p,t,v,'next_ten_fixture','Owned registry explicit Auth package',u) returning id into a;
 end if;
 if criterion='C10' and purpose='browser' then
  v:=(inventory->>'venueId')::uuid;a:=(inventory->>'approvalId')::uuid;scenario:=jsonb_build_object('sameLotId',inventory->'manyLotId','minimumEligible',252);
 elsif criterion='C10' then
  r:=pg_temp.case_receive(t,v,a,p,252);ids:=pg_temp.case_prepare(t,v,(r->>'lotId')::uuid);root:=(r->>'rootId')::uuid;
  for n in 1..100 loop place:=pg_temp.case_place(t,v,root,'Repeated Auth count place');perform pg_temp.case_move(ids[n],place);end loop;
  for n in 101..251 loop perform pg_temp.case_service(ids[n],'open');end loop;
  perform pg_temp.case_receive(t,v,a,p,1001);perform pg_temp.case_receive(t,v,a,p,2);
  for n in 1..2 loop
   select jsonb_agg(x order by x) into selector from unnest(case when n=1 then ids[101:101] else ids[102:201] end) x;
   requests:=requests||jsonb_build_array(jsonb_build_object('version',1,'action','begin_count','actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',jsonb_build_object('version',2,'bottleIds',selector,'lotLocations','[]'::jsonb)));
  end loop;
  select jsonb_agg(x order by x) into selector from unnest(ids[101:201]) x;
  scenario:=jsonb_build_object('negativeSelectors',jsonb_build_array(jsonb_build_object('version',1,'action','begin_count','actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations','[]'::jsonb)),
  jsonb_build_object('version',1,'action','begin_count','actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',jsonb_build_object('version',2,'bottleIds',selector,'lotLocations','[]'::jsonb))));
 else
  -- All cases start with actual visible stock of their approved package.
  r:=pg_temp.case_receive(t,v,a,p,6);root:=(r->>'rootId')::uuid;ids:=pg_temp.case_prepare(t,v,(r->>'lotId')::uuid);
  if criterion in('C1','C2','C3','C7') then
   perform pg_temp.case_service(ids[1],'open');perform pg_temp.case_service(ids[2],'open');
   place:=pg_temp.case_place(t,v,root,'Repeated inventory place');place2:=pg_temp.case_place(t,v,root,'Repeated inventory place');perform pg_temp.case_move(ids[6],place);perform pg_temp.case_move(ids[5],place2);
   extra:=pg_temp.case_receive(t,v,a,p,1);extra_ids:=pg_temp.case_prepare(t,v,(extra->>'lotId')::uuid);place:=pg_temp.case_place(t,v,root,'Observed zero place');perform pg_temp.case_move(extra_ids[1],place);perform pg_temp.case_service(extra_ids[1],'open');perform pg_temp.case_service(extra_ids[1],'waste',750);perform pg_temp.case_service(extra_ids[1],'close');
   perform pg_temp.case_receive(t,v,a,p,3);
  end if;
  if criterion='C1' then
   foreach label in array array['sale','void','refund'] loop perform pg_temp.registry_observe(t,v,p,label,label);end loop;
   perform pg_temp.registry_observe(t,v,p,'ambiguous','sale','z');perform pg_temp.registry_observe(t,v,p,'ambiguous','sale','10');
   original:=pg_temp.case_service(ids[1],'pour',1);obs:=pg_temp.registry_observe(t,v,p,'reversed-link','sale');
   perform public.pilot_commit_pos(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','link','observationId',obs->'observationId','physicalEventId',original->'eventId'));
   select * into strict b from public.physical_bottles where id=ids[1];op:=gen_random_uuid();
   perform public.pilot_commit_physical_service(t,v,op,jsonb_build_object('version',1,'kind','undo','operationKey',op,'actorId',actor,'tenantId',t,'venueId',v,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'reversalOfOperationKey',original->'operationKey','restoreMl',1,'confirmsSameBottlePresent',true));
   linked:=pg_temp.case_service(ids[2],'pour',1);obs:=pg_temp.registry_observe(t,v,p,'linked','sale');perform public.pilot_commit_pos(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','link','observationId',obs->'observationId','physicalEventId',linked->'eventId'));perform pg_temp.case_service(ids[2],'pour',1);
   original:=pg_temp.case_service(ids[1],'pour',1);perform pg_temp.registry_undo(ids[1],original);
  elsif criterion='C3' then
   for n in 1..23 loop original:=pg_temp.case_service(ids[1],'pour',1);end loop;
   -- Select the actual earliest eligible pour in the reader's native tuple order.
   select jsonb_build_object('eventId',e.id,'operationKey',o.operation_key) into strict original
   from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id and o.owner_tenant_id=e.owner_tenant_id
   where e.bottle_id=ids[1] and e.owner_tenant_id=t and e.venue_id=v and e.event_kind='pour'
   and not exists(select 1 from public.physical_stock_events undo where undo.reverses_event_id=e.id)
   order by e.recorded_at,e.id limit 1;
   scenario:=jsonb_build_object('bottleId',ids[1],'undoEventId',original->'eventId');select * into strict b from public.physical_bottles where id=ids[1];op:=gen_random_uuid();
   command:=jsonb_build_object('version',1,'kind','undo','operationKey',op,'actorId',actor,'tenantId',t,'venueId',v,'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'reversalOfOperationKey',original->'operationKey','restoreMl',1,'confirmsSameBottlePresent',true);
   requests:=jsonb_build_array(jsonb_build_object('version',1,'action','service','actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',op,'command',command));
  elsif criterion='C4' then
   command:=pg_temp.registry_import(p,false,c->>'label',null,null);scenario:=jsonb_build_object('fileName',command->'fileName','csv',command->'content','rows',(select jsonb_agg(jsonb_build_object('ordinal',x->'ordinal','disposition',x->'disposition','packageId',x->'packageId','quantityMl',coalesce(x->>'quantityMl','0'),'reason',x->'reason') order by (x->>'ordinal')::integer) from jsonb_array_elements(command->'rows')x));
   requests:=jsonb_build_array(jsonb_build_object('actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',command));
  elsif criterion='C5' then
   from_at:=to_char(clock_timestamp()-interval '2 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"');next_at:=to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS"Z"');item:='owned-item-'||(c->>'label')||'-'||repeat('stable-key-',7);
   scenario:=jsonb_build_object('sourceItemId',item,'sourceUnit','glass','packageId',p,'effectiveFrom',from_at,'nextEffectiveFrom',next_at,'numerator','150','denominator','1','evidence','Owned exact synthetic mapping review','fileName','owned-v2.csv');
   command:=jsonb_build_object('version',1,'kind','mapping','sourceNamespace','synthetic_csv','seriesId',gen_random_uuid(),'expectedHeadVersionId',null,'sourceItemId',item,'sourceUnit','glass','effectiveFrom',from_at,'packageId',p,'recipeNumeratorMl','150','recipeDenominatorUnits','1','evidence','Owned exact synthetic mapping review');
   requests:=jsonb_build_array(jsonb_build_object('actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',command));
   if purpose='auth' then first_mapping:=public.pilot_commit_pos_mapping(t,v,gen_random_uuid(),command||jsonb_build_object('seriesId',gen_random_uuid(),'sourceItemId',item||'-existing'));command:=pg_temp.registry_import(p,true,c->>'label',item||'-existing',from_at,first_mapping);
   else command:=pg_temp.registry_import(p,true,c->>'label',item,from_at,jsonb_build_object('seriesId',null,'versionId',null,'ordinal',1),21);end if;
   scenario:=scenario||jsonb_build_object('csv',command->'content');requests:=requests||jsonb_build_array(jsonb_build_object('actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',command));
  elsif criterion='C6' then
   planned_place:=gen_random_uuid();scenario:=jsonb_build_object('rootId',root,'bottleId',ids[1],'sourceId',root,'roomName',btrim('Owned reviewed room '||repeat('complete place ',6)),'reason','Owned exact same-bottle physical move');
   requests:=jsonb_build_array(jsonb_build_object('actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',jsonb_build_object('version',1,'kind','create','placeId',planned_place,'parentId',root,'placeKind','room','name',scenario->'roomName')));
   select * into strict b from public.physical_bottles where id=ids[1];
   requests:=requests||jsonb_build_array(jsonb_build_object('actorUserId',u,'scope',jsonb_build_object('actorId',actor,'tenantId',t,'venueId',v),'operationKey',gen_random_uuid(),'command',jsonb_build_object('version',1,'kind','move','bottleId',b.id,'lotId',b.lot_id,'packageId',p,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'expectedRetired',b.retired,'sourcePlaceId',root,'destinationPlaceId',planned_place,'reason',scenario->'reason','confirmsSameBottlePresent',true)));
  elsif criterion='C8' then scenario:=jsonb_build_object('search',long_label,'sourceRef','Owned reviewed cost delivery '||(c->>'label'));
  elsif criterion='C9' then
   for n in 1..3 loop
    op:=gen_random_uuid();row_value:=jsonb_build_object('ordinal',n,'search',case when purpose='browser' then long_label else 'Owned synthetic fixture wine' end,'packageId',p,'planned',case when n=1 then 3 else 2 end,'arrived',2,'accepted',case when n=3 then 0 else 1 end,'excluded',case when n=3 then 2 else 1 end,'disposition',case n when 1 then 'damage' when 2 then 'delivery_difference' else 'excluded' end,'reason','Owned reviewed delivery difference','operationKey',op,'sourceRef','Owned registry delivery '||(c->>'label')||'-'||n);
    rows_value:=rows_value||jsonb_build_array(row_value);
    if n<>3 then requests:=requests||jsonb_build_array(jsonb_build_object('operationKey',op,'approvalId',a,'packageId',p,'packageCount',1,'packageVolumeMl',750,'sourceRef',row_value->'sourceRef','expectedActorUserId',u));end if;
   end loop;
   scenario:=jsonb_build_object('rows',rows_value);
  end if;
 end if;
 perform pg_temp.case_claim(u);
 result:=jsonb_build_object('scope',jsonb_build_object('actorUserId',u,'actorId',actor,'tenantId',t,'venueId',v),'role',role_name,'longLabel',long_label,'scenario',scenario,'requests',requests,'packageId',p,'approvalId',a,'wineId',wine);
 perform set_config('terroir.next_ten.registry_result',result::text,false);set constraints all immediate;
end $registry_setup$;
select 'NEXT_TEN_FIXTURE='||replace(encode(convert_to(current_setting('terroir.next_ten.registry_result'),'UTF8'),'base64'),E'\n','');
