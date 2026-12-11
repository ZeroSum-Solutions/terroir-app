-- SOURCE ONLY. All inventory is produced through ordinary canonical RPCs.
create function pg_temp.case_count_inventory(c jsonb,label text) returns jsonb language plpgsql as $$
declare t uuid:=(c->>'tenantId')::uuid;v uuid;a uuid;p uuid:=(c->>'packageId')::uuid;r jsonb;main jsonb;ids uuid[];place uuid;places uuid[];pairs jsonb;selected jsonb;s jsonb;splits jsonb:='[]';extra jsonb;extra_ids uuid[];unsupported jsonb;unprepared jsonb;n integer;f jsonb;begin
 r:=pg_temp.case_venue(c,label);v:=(r->>'venueId')::uuid;a:=(r->>'approvalId')::uuid;
 main:=pg_temp.case_receive(t,v,a,p,252);ids:=pg_temp.case_prepare(t,v,(main->>'lotId')::uuid);places:=array[(main->>'rootId')::uuid];
 if cardinality(ids)<>252 then raise exception 'CASES_252_MATERIALIZED_REQUIRED';end if;
 for n in 1..100 loop
  place:=pg_temp.case_place(t,v,(main->>'rootId')::uuid,'Repeated count place');places:=array_append(places,place);perform pg_temp.case_move(ids[n],place);
 end loop;
 -- 101 actual same-lot places plus151 open bottles =252 eligible identities.
 for n in 101..251 loop perform pg_temp.case_service(ids[n],'open');end loop;
 select jsonb_agg(jsonb_build_object('lotId',main->'lotId','custodyLocationId',x) order by x) into pairs from unnest(places) x;
 selected:=stock_internal.exact_count_selector(jsonb_build_object('version',2,'bottleIds',jsonb_build_array(ids[101]),'lotLocations',jsonb_build_array(pairs->0,pairs->1)));
 s:=public.pilot_begin_count(t,v,gen_random_uuid(),selected);
 for n in 0..1 loop
  r:=pg_temp.case_begin(t,v,array[]::uuid[],case n when 0 then (select jsonb_agg(x order by ord) from jsonb_array_elements(pairs) with ordinality e(x,ord) where ord<=100) else jsonb_build_array(pairs->100) end);
  splits:=splits||jsonb_build_array(r->'sessionId');
 end loop;
 extra:=pg_temp.case_receive(t,v,a,p,2);extra_ids:=pg_temp.case_prepare(t,v,(extra->>'lotId')::uuid);
 perform pg_temp.case_service(extra_ids[1],'open');perform pg_temp.case_service(extra_ids[1],'waste',750);perform pg_temp.case_service(extra_ids[1],'close');
 place:=pg_temp.case_place(t,v,(main->>'rootId')::uuid,'Unselected count place');perform pg_temp.case_move(extra_ids[2],place);
 unsupported:=pg_temp.case_receive(t,v,a,p,1001);unprepared:=pg_temp.case_receive(t,v,a,p,2);
 f:=jsonb_build_object('actorUserId',c->'actorUserId','actorId',c->'actorId','tenantId',t,'venueId',v,'approvalId',a,'rootId',main->'rootId',
 'operationKey',s->'operationKey','selector',s->'selector','sessionId',s->'sessionId','unselectedBottleId',ids[102],
 'unselectedLotId',extra->'lotId','unselectedLocationId',place,'closedBottleId',extra_ids[1],
 'otherAuthUserId',c->'roles'->'cost'->'actorUserId','unsupportedSelector',jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',unsupported->'lotId','custodyLocationId',unsupported->'rootId'))),
 'unpreparedSelector',jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',jsonb_build_array(jsonb_build_object('lotId',unprepared->'lotId','custodyLocationId',unprepared->'rootId'))),
 'foreignSelector',jsonb_build_object('version',2,'bottleIds',jsonb_build_array(c->'criteria'->'C2'->'foreignBottleId'),'lotLocations','[]'::jsonb),
 'splitSessionIds',splits,'manyLotId',main->'lotId','minimumEligible',252,
 'wrongAccountId',(select id from public.stock_accounts where owner_tenant_id=t and custody_location_id=place and kind='available_sealed' and unit_kind='package'));
 return f;
end $$;
do $case_setup$
declare c jsonb:=nullif(current_setting('terroir.next_ten.cases_input',true),'')::jsonb;f jsonb;business jsonb;personal jsonb;r jsonb;v uuid;t uuid;a uuid;location jsonb;identity jsonb;added jsonb;result jsonb;begin
 if c is null or c->>'mode'<>'c10' or c->>'runId' is null then raise exception 'CASES_EXPLICIT_INPUT_REQUIRED';end if;
 if current_user<>'postgres' or current_database()<>'postgres' then raise exception 'CASES_OWNED_OWNER_REQUIRED';end if;
 if exists(select 1 from public.venues where name like 'Owned cases '||(c->>'runId')||' %')
 or exists(select 1 from public.tenants where name='Owned cases personal '||(c->>'runId')) then raise exception 'CASES_NAMESPACE_ALREADY_EXISTS';end if;
 perform scope_internal.grant_membership_gate(false);
 perform pg_temp.case_claim((c->>'actorUserId')::uuid);
 f:=pg_temp.case_count_inventory(c,'c10_sql');
 -- Separate untouched business source. The15-TAP file creates its NEW11 receipt
 -- at this actual root, and rolls that entire stock graph back itself.
 r:=pg_temp.case_venue(c,'c10_business');v:=(r->>'venueId')::uuid;a:=(r->>'approvalId')::uuid;t:=(c->>'tenantId')::uuid;
 result:=pg_temp.case_receive(t,v,a,(c->>'packageId')::uuid,1);
 business:=jsonb_build_object('actorUserId',c->'actorUserId','actorId',c->'actorId','tenantId',t,'venueId',v,'approvalId',a,
 'placeP',result->'rootId','placeQ',pg_temp.case_place(t,v,(result->>'rootId')::uuid,'Repeated business place'),'placeR',pg_temp.case_place(t,v,(result->>'rootId')::uuid,'Repeated business place'),
 'receiptOperationKey',gen_random_uuid(),'receiptCommand',jsonb_build_object('version',1,'kind','receive','approval_id',a,'package_id',c->'packageId','package_count','11','source_ref','Owned C10 stale integration','cost',null));
 -- New actual personal context, with explicit owner/count capability. Canonical
 -- collection commands create identity/place/stock; no business authority reuse.
 insert into public.tenants(kind,name) values('personal','Owned cases personal '||(c->>'runId')) returning id into t;
 insert into public.personal_contexts(id,owner_actor_id) values(t,(c->>'actorId')::uuid);
 insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,can_manage_collection,can_count,granted_by_actor_id)
 values((c->>'actorId')::uuid,t,'personal','personal','owner',false,true,true,(c->>'actorId')::uuid);
 identity:=public.pilot_commit_collection(t,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','identity','producerName','Owned cases personal producer','wineName','Owned cases personal wine','vintageKind','unknown','vintageYear',null,'volumeMl',750,'sourceRef','Owned personal fixture','rights','owner-created','consent',true,'consentVersion','collection-v1'));
 location:=public.pilot_commit_collection(t,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','location','name','Owned C10 personal cellar','parentLocationId',null,'locationKind','personal_cellar'));
 added:=public.pilot_commit_collection(t,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','add','packageId',identity->'packageId','packageCount',2,'locationId',location->'locationId','sourceRef','Owned C10 personal count','consent',true,'consentVersion','collection-v1'));
 personal:=jsonb_build_object('actorUserId',c->'actorUserId','actorId',c->'actorId','tenantId',t,'placeId',location->'locationId','lotId',added->'lotId');
 result:=jsonb_build_object('version',1,'fixture',f,'business_fixture',business,'personal_fixture',personal,
 'account_race',jsonb_build_object('accountId',(select (lot_account_bindings->0->>'accountId')::uuid from public.pilot_count_exact_selectors where session_id=(f->>'sessionId')::uuid)),
 'race_inputs',jsonb_build_object('mainSessionId',f->'sessionId','splitSessionIds',f->'splitSessionIds','selector',f->'selector','actorId',c->'actorId','grantId',c->'roles'->'permitted'->'grantId','lotId',f->'manyLotId'));
 perform set_config('terroir.next_ten.cases_result',result::text,false);
 set constraints all immediate;
end $case_setup$;
select 'NEXT_TEN_FIXTURE='||replace(encode(convert_to(current_setting('terroir.next_ten.cases_result'),'UTF8'),'base64'),E'\n','');
