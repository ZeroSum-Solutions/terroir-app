-- Reviewed SOURCE ONLY; root's fixture driver alone executes under its owned
-- controller lease. The source task did not execute SQL. Real Auth IDs come from
-- terroir.next_ten.seed, never guessed foreign IDs. All stock is made by public
-- canonical RPCs; metadata inserts below create only fixture identity/authority.
set local timezone = 'UTC';
create function pg_temp.fixture_claim(u uuid) returns void language plpgsql as $$begin
 perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,false);
 perform set_config('request.jwt.claim.sub',u::text,false);perform set_config('request.jwt.claim.role','authenticated',false);
end $$;
create function pg_temp.fixture_receive(t uuid,v uuid,a uuid,p uuid,n integer,ref text) returns jsonb language sql as $$
 select public.pilot_commit_receipt(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','receive','approval_id',a,'package_id',p,'package_count',n::text,'source_ref',ref,'cost',null))
$$;
create function pg_temp.fixture_service(bid uuid,k text,n integer default null,reverse_key uuid default null) returns jsonb language plpgsql as $$
declare b public.physical_bottles%rowtype;c jsonb;op uuid:=gen_random_uuid();begin
 select * into strict b from public.physical_bottles where id=bid;
 c:=jsonb_build_object('version',1,'operationKey',op,'actorId',scope_internal.current_actor_id(),'tenantId',b.owner_tenant_id,'venueId',b.venue_id,
 'bottleId',b.id,'lotId',b.lot_id,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus',b.status,'kind',k);
 c:=c||case k when 'open' then jsonb_build_object('preservationMethod','none') when 'pour' then jsonb_build_object('amountMl',n)
 when 'waste' then jsonb_build_object('amountMl',n,'reason','Owned synthetic fixture waste')
 when 'undo' then jsonb_build_object('reversalOfOperationKey',reverse_key,'restoreMl',n,'confirmsSameBottlePresent',true) else '{}'::jsonb end;
 return public.pilot_commit_physical_service(b.owner_tenant_id,b.venue_id,op,c);
end $$;
create function pg_temp.fixture_observe(t uuid,v uuid,p uuid,label text,status text,source text default 'manual_pos',revision text default 'opaque-a') returns jsonb language sql as $$
 select public.pilot_commit_pos(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','observe','sourceSystem',source,'sourceEventId',label,'sourceRevision',revision,'packageId',p,
 'quantityMl',100,'financialStatus',status,'occurredAt',to_char(clock_timestamp()-interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'sourceRef','Owned synthetic fixture','provenance',case source when 'manual_pos' then 'manual' else 'synthetic' end))
$$;
create function pg_temp.fixture_place(t uuid,v uuid,parent uuid,name text,kind text default 'room') returns uuid language plpgsql as $$
declare p uuid:=gen_random_uuid();result jsonb;begin
 result:=public.pilot_commit_venue_place(t,v,gen_random_uuid(),jsonb_build_object('version',1,'kind','create','placeId',p,'parentId',parent,'placeKind',kind,'name',name));
 if result->'place'->>'placeId' is distinct from p::text then raise exception 'FIXTURE_PLACE_ACK';end if;return p;end $$;
create function pg_temp.fixture_cost(t uuid,v uuid,a uuid,p uuid,u uuid,prepare_value boolean,commit_value boolean) returns jsonb language plpgsql as $$
declare rid uuid:=gen_random_uuid();op uuid:=gen_random_uuid();d jsonb;s jsonb;r jsonb;result jsonb;begin
 d:=jsonb_build_object('version',2,'scope',jsonb_build_object('actorUserId',u,'businessId',t,'venueId',v),'query','Owned synthetic fixture wine','packageCount','1','sourceRef','Owned synthetic cost fixture',
 'attempt',jsonb_build_object('operationKey',op,'candidate',jsonb_build_object('approvalId',a,'packageId',p,'producerName','Owned synthetic fixture producer','wineName','Owned synthetic fixture wine',
 'vintageKind','year','vintageYear',2021,'packageKind','bottle','volumeMl',750,'countryCode',null,'canonicalIdentity',p::text)),
 'costAmount','1.23','costCurrency','USD','costConfirmed',true);
 s:=jsonb_build_object('operationKey',op,'approvalId',a,'packageId',p,'packageCount',1,'packageVolumeMl',750,'sourceRef','Owned synthetic cost fixture','expectedActorUserId',u,
 'cost',jsonb_build_object('costMinor','123','currency','USD','basis','per_package'));
 r:=public.pilot_write_receiving_cost_draft(t,v,rid,0,'save',d);
 if prepare_value then r:=public.pilot_write_receiving_cost_draft(t,v,rid,(r->>'revision')::integer,'prepare',s);end if;
 if commit_value then result:=public.pilot_commit_prepared_receiving_cost(t,v,rid,(r->>'revision')::integer,s);r:=public.pilot_read_receiving_cost_draft(t,v,rid);end if;
 return jsonb_build_object('actorUserId',u,'actorId',scope_internal.current_actor_id(),'tenantId',t,'venueId',v,'privateRecordId',rid,'id',rid,'privateRevision',(r->>'revision')::integer,'revision',(r->>'revision')::integer,
 'operationKey',op,'canonicalSubmission',s,'costMinor','123','currency','USD','receiptId',result->'receipt_id');end $$;
do $fixture_seed$
declare f jsonb:=nullif(current_setting('terroir.next_ten.seed',true),'')::jsonb;run uuid;users jsonb;roles jsonb:='{}';venues jsonb:='{}';approvals jsonb:='{}';criteria jsonb:='{}';observations jsonb:='{}';
 role_name text;venue_name text;u uuid;actor uuid;permitted uuid;cost_actor uuid;foreign_actor uuid;pos_actor uuid;grant_id uuid;cost_grant uuid;group_id uuid;tenant uuid;foreign_tenant uuid;personal_tenant uuid;v uuid;main uuid;foreign_venue uuid;
 producer uuid;wine uuid;release uuid;package uuid;foreign_package uuid;approval uuid;personal_identity jsonb;personal_location jsonb;personal_stock jsonb;
 r jsonb;m jsonb;main_lot uuid;zero_lot uuid;unprepared_lot uuid;root uuid;foreign_root uuid;room_a uuid;room_b uuid;bin_a uuid;bin_b uuid;bottles uuid[];zero_bottle uuid;foreign_bottles uuid[];
 original jsonb;reversal jsonb;linked jsonb;unmatched jsonb;obs jsonb;foreign_obs jsonb;foreign_pour jsonb;pos_operation jsonb;move_command jsonb;b public.physical_bottles%rowtype;
 source text;source_rows jsonb;command jsonb;imported jsonb;cost_recorded jsonb;cost_prepared jsonb;abandon jsonb:='{}';candidate jsonb;expected jsonb;
begin
 if f is null or not(f ?& array['runId','users']) then raise exception 'FIXTURE_ACTUAL_AUTH_INPUT_REQUIRED';end if;run:=(f->>'runId')::uuid;users:=f->'users';
 if exists(select 1 from public.actors) or exists(select 1 from public.tenants) or exists(select 1 from public.stock_operations) then raise exception 'FIXTURE_CANONICAL_TARGET_NOT_EMPTY';end if;
 if (select count(*) from auth.users)<>6 or (select count(distinct value) from jsonb_each_text(users))<>6 then raise exception 'FIXTURE_AUTH_INVENTORY_MISMATCH';end if;
 foreach role_name in array array['permitted','cost','no_grant','foreign','revoked','pos_only'] loop
 u:=(users->>role_name)::uuid;
 if not exists(select 1 from auth.users where id=u and email=replace(role_name,'_','-')||'@'||run::text||'.terroir.test') then raise exception 'FIXTURE_REAL_AUTH_ID_REQUIRED';end if;
 insert into public.actors(auth_user_id) values(u) returning id into actor;roles:=roles||jsonb_build_object(role_name,jsonb_build_object('actorUserId',u,'actorId',actor));end loop;
 permitted:=(roles->'permitted'->>'actorId')::uuid;cost_actor:=(roles->'cost'->>'actorId')::uuid;foreign_actor:=(roles->'foreign'->>'actorId')::uuid;pos_actor:=(roles->'pos_only'->>'actorId')::uuid;
 insert into public.operating_groups(name) values('Owned next-ten synthetic '||run) returning id into group_id;
 insert into public.tenants(kind,name) values('business','Owned next-ten synthetic '||run) returning id into tenant;insert into public.businesses(id,group_id) values(tenant,group_id);
 insert into public.tenants(kind,name) values('business','Owned next-ten foreign synthetic '||run) returning id into foreign_tenant;insert into public.businesses(id,group_id) values(foreign_tenant,group_id);
 insert into public.tenants(kind,name) values('personal','Owned next-ten personal synthetic '||run) returning id into personal_tenant;insert into public.personal_contexts(id,owner_actor_id) values(personal_tenant,permitted);
 foreach venue_name in array array['main','secondary','cost_recorded','cost_prepared','abandon_sql','abandon_json','abandon_reject'] loop
 insert into public.venues(business_id,name) values(tenant,'Owned synthetic '||venue_name) returning id into v;venues:=venues||jsonb_build_object(venue_name,v);end loop;
 main:=(venues->>'main')::uuid;insert into public.venues(business_id,name) values(foreign_tenant,'Owned foreign venue') returning id into foreign_venue;venues:=venues||jsonb_build_object('foreign',foreign_venue);
 foreach role_name in array array['permitted','cost','foreign','revoked','pos_only'] loop
 actor:=(roles->role_name->>'actorId')::uuid;
 insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,view_cost,can_receive,can_service,can_count,can_reconcile_pos,enter_cost,can_manage_places,can_place_sealed,granted_by_actor_id)
 values(actor,case when role_name='foreign' then foreign_tenant else tenant end,'business','business_all','staff',true,role_name='cost',true,role_name<>'cost',true,true,role_name='cost',true,true,permitted) returning id into grant_id;
 roles:=jsonb_set(roles,array[role_name,'grantId'],to_jsonb(grant_id));if role_name='cost' then cost_grant:=grant_id;end if;end loop;
 insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,can_manage_collection,granted_by_actor_id) values(permitted,personal_tenant,'personal','personal','owner',false,true,permitted);
 update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=permitted where id=(roles->'revoked'->>'grantId')::uuid;
 insert into public.pilot_producers(canonical_key,source_system,source_id,name) values(run||'/producer','next_ten_fixture',run::text,'Owned synthetic fixture producer') returning id into producer;
 insert into public.pilot_wines(producer_id,canonical_key,source_system,source_id,name) values(producer,run||'/wine','next_ten_fixture',run::text,'Owned synthetic fixture wine') returning id into wine;
 insert into public.pilot_releases(wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) values(wine,run||'/release','next_ten_fixture',run::text,'year',2021) returning id into release;
 insert into public.pilot_packages(release_id,canonical_key,source_system,source_id,package_kind,volume_ml) values(release,run||'/750','next_ten_fixture',run||'/750','bottle',750) returning id into package;
 insert into public.pilot_packages(release_id,canonical_key,source_system,source_id,package_kind,volume_ml) values(release,run||'/1500','next_ten_fixture',run||'/1500','bottle',1500) returning id into foreign_package;
 for venue_name,v in select key,value::uuid from jsonb_each_text(venues) loop
 insert into public.pilot_catalog_approvals(package_id,business_id,venue_id,source_system,source_ref,approved_by)
 values(case when venue_name='foreign' then foreign_package else package end,case when venue_name='foreign' then foreign_tenant else tenant end,v,'next_ten_fixture','Owned synthetic exact package',
 (roles->case when venue_name='foreign' then 'foreign' else 'permitted' end->>'actorUserId')::uuid) returning id into approval;approvals:=approvals||jsonb_build_object(venue_name,approval);end loop;
 perform pg_temp.fixture_claim((users->>'permitted')::uuid);
 r:=pg_temp.fixture_receive(tenant,main,(approvals->>'main')::uuid,package,6,'Owned main fixture');
 select l.id into strict main_lot from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where line.receipt_id=(r->>'receipt_id')::uuid;
 m:=public.pilot_materialize_bottles(tenant,main,gen_random_uuid(),jsonb_build_object('version',1,'lotId',main_lot));select array_agg(value::uuid order by ord) into bottles from jsonb_array_elements_text(m->'bottleIds') with ordinality a(value,ord);
 select destination_location_id into strict root from public.receipts where id=(r->>'receipt_id')::uuid;
 perform pg_temp.fixture_service(bottles[1],'open');original:=pg_temp.fixture_service(bottles[1],'pour',100);
 obs:=pg_temp.fixture_observe(tenant,main,package,'reversed-linked','sale');observations:=observations||jsonb_build_object('reversedLinkedObservationId',obs->'observationId');
 perform public.pilot_commit_pos(tenant,main,gen_random_uuid(),jsonb_build_object('version',1,'kind','link','observationId',obs->'observationId','physicalEventId',original->'eventId'));
 reversal:=pg_temp.fixture_service(bottles[1],'undo',100,(original->>'operationKey')::uuid);
 perform pg_temp.fixture_service(bottles[2],'open');linked:=pg_temp.fixture_service(bottles[2],'pour',100);obs:=pg_temp.fixture_observe(tenant,main,package,'linked','sale');observations:=observations||jsonb_build_object('linkedObservationId',obs->'observationId');
 perform public.pilot_commit_pos(tenant,main,gen_random_uuid(),jsonb_build_object('version',1,'kind','link','observationId',obs->'observationId','physicalEventId',linked->'eventId'));
 perform pg_temp.fixture_service(bottles[3],'open');unmatched:=pg_temp.fixture_service(bottles[3],'pour',70);
 perform pg_temp.fixture_service(bottles[4],'open');perform pg_temp.fixture_service(bottles[4],'waste',750);perform pg_temp.fixture_service(bottles[4],'close');
 room_a:=pg_temp.fixture_place(tenant,main,root,'Repeated room');room_b:=pg_temp.fixture_place(tenant,main,root,'Repeated room');bin_a:=pg_temp.fixture_place(tenant,main,room_a,'Repeated bin','bin');bin_b:=pg_temp.fixture_place(tenant,main,room_b,'Repeated bin','bin');
 select * into strict b from public.physical_bottles where id=bottles[6];move_command:=jsonb_build_object('version',1,'kind','move','bottleId',b.id,'lotId',b.lot_id,'packageId',package,'wineId',b.wine_id,'capturedCapacityMl',b.captured_capacity_ml,'sourcePlaceId',b.custody_location_id,'destinationPlaceId',bin_b,'expectedVersion',b.state_version,'expectedRemainingMl',b.remaining_ml,'expectedStatus','sealed','expectedRetired',false,'confirmsSameBottlePresent',true,'reason','Owned synthetic exact move');
 perform public.pilot_commit_venue_place(tenant,main,gen_random_uuid(),move_command);
 r:=pg_temp.fixture_receive(tenant,main,(approvals->>'main')::uuid,package,1,'Owned zero fixture');select l.id into strict zero_lot from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where line.receipt_id=(r->>'receipt_id')::uuid;
 m:=public.pilot_materialize_bottles(tenant,main,gen_random_uuid(),jsonb_build_object('version',1,'lotId',zero_lot));zero_bottle:=(m->'bottleIds'->>0)::uuid;perform pg_temp.fixture_service(zero_bottle,'open');perform pg_temp.fixture_service(zero_bottle,'waste',750);perform pg_temp.fixture_service(zero_bottle,'close');
 r:=pg_temp.fixture_receive(tenant,main,(approvals->>'main')::uuid,package,3,'Owned unmaterialized fixture');select l.id into strict unprepared_lot from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where line.receipt_id=(r->>'receipt_id')::uuid;
 foreach venue_name in array array['sale','void','refund'] loop obs:=pg_temp.fixture_observe(tenant,main,package,'unlinked-'||venue_name,venue_name);observations:=observations||jsonb_build_object(venue_name||'ObservationId',obs->'observationId');end loop;
 obs:=pg_temp.fixture_observe(tenant,main,package,'ambiguous-revisions','sale','manual_pos','z');observations:=observations||jsonb_build_object('ambiguousObservationIds',jsonb_build_array(obs->'observationId'));
 obs:=pg_temp.fixture_observe(tenant,main,package,'ambiguous-revisions','sale','manual_pos','10');observations:=jsonb_set(observations,'{ambiguousObservationIds}',observations->'ambiguousObservationIds'||jsonb_build_array(obs->'observationId'));
 obs:=pg_temp.fixture_observe(tenant,main,package,'synthetic-toast','sale','synthetic_toast');observations:=observations||jsonb_build_object('syntheticToastObservationId',obs->'observationId');
 source:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||E'\n'||'owned-csv,z,Owned synthetic wine,1,glass,sale,'||to_char(clock_timestamp()-interval '1 hour','YYYY-MM-DD"T"HH24:MI:SS"Z"')||E'\n';
 select jsonb_agg(value||jsonb_build_object('disposition','accepted','reason','Owned explicit exact package review','packageId',package,'quantityMl',100)) into source_rows from jsonb_array_elements(stock_internal.pos_import_parse(source));
 command:=jsonb_build_object('version',1,'kind','import','sourceSystem','synthetic_csv_v1','schemaVersion',1,'fileName','owned-synthetic.csv','content',source,'contentSha256',encode(sha256(convert_to(source,'UTF8')),'hex'),'reviewSha256',encode(stock_internal.pos_import_review_hash(source_rows),'hex'),'rights','synthetic_fixture_owned','rows',source_rows);
 imported:=public.pilot_commit_pos_import(tenant,main,gen_random_uuid(),command);
 perform pg_temp.fixture_claim((users->>'foreign')::uuid);r:=pg_temp.fixture_receive(foreign_tenant,foreign_venue,(approvals->>'foreign')::uuid,foreign_package,2,'Owned foreign fixture');
 select destination_location_id into strict foreign_root from public.receipts where id=(r->>'receipt_id')::uuid;select l.id into strict v from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where line.receipt_id=(r->>'receipt_id')::uuid;
 m:=public.pilot_materialize_bottles(foreign_tenant,foreign_venue,gen_random_uuid(),jsonb_build_object('version',1,'lotId',v));select array_agg(value::uuid order by ord) into foreign_bottles from jsonb_array_elements_text(m->'bottleIds') with ordinality a(value,ord);
 perform pg_temp.fixture_service(foreign_bottles[1],'open');foreign_pour:=pg_temp.fixture_service(foreign_bottles[1],'pour',100);foreign_obs:=pg_temp.fixture_observe(foreign_tenant,foreign_venue,foreign_package,'foreign-sale','sale');
 perform pg_temp.fixture_claim((users->>'permitted')::uuid);
 personal_identity:=public.pilot_commit_collection(personal_tenant,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','identity','producerName','Owned personal producer','wineName','Owned personal wine','vintageKind','unknown','vintageYear',null,'volumeMl',750,'sourceRef','Owned synthetic personal identity','rights','owner-created','consent',true,'consentVersion','collection-v1'));
 personal_location:=public.pilot_commit_collection(personal_tenant,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','location','name','Owned personal cellar','parentLocationId',null,'locationKind','personal_cellar'));
 personal_stock:=public.pilot_commit_collection(personal_tenant,null,gen_random_uuid(),jsonb_build_object('version',1,'kind','add','packageId',personal_identity->'packageId','packageCount',1,'locationId',personal_location->'locationId','sourceRef','Owned personal receipt','consent',true,'consentVersion','collection-v1'));
 perform pg_temp.fixture_claim((users->>'pos_only')::uuid);r:=pg_temp.fixture_receive(tenant,main,(approvals->>'main')::uuid,package,1,'Owned POS-only former service fixture');select l.id into strict v from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines line on line.id=d.receipt_line_id where line.receipt_id=(r->>'receipt_id')::uuid;
 m:=public.pilot_materialize_bottles(tenant,main,gen_random_uuid(),jsonb_build_object('version',1,'lotId',v));pos_operation:=pg_temp.fixture_service((m->'bottleIds'->>0)::uuid,'open');update public.scope_grants set can_service=false where id=(roles->'pos_only'->>'grantId')::uuid;
 perform pg_temp.fixture_claim((users->>'cost')::uuid);cost_recorded:=pg_temp.fixture_cost(tenant,(venues->>'cost_recorded')::uuid,(approvals->>'cost_recorded')::uuid,package,(users->>'cost')::uuid,true,true)||jsonb_build_object('qualifyingGrantId',cost_grant);
 cost_prepared:=pg_temp.fixture_cost(tenant,(venues->>'cost_prepared')::uuid,(approvals->>'cost_prepared')::uuid,package,(users->>'cost')::uuid,true,false);
 foreach venue_name in array array['abandon_sql','abandon_json','abandon_reject'] loop candidate:=pg_temp.fixture_cost(tenant,(venues->>venue_name)::uuid,(approvals->>venue_name)::uuid,package,(users->>'cost')::uuid,false,false);abandon:=abandon||jsonb_build_object(case venue_name when 'abandon_sql' then 'sqlNull' when 'abandon_json' then 'jsonNull' else 'reject' end,candidate);end loop;
 criteria:=jsonb_build_object('C1',observations||jsonb_build_object('linkedPourId',linked->'eventId','reversedLinkedPourId',original->'eventId','unmatchedPourId',unmatched->'eventId','foreignObservationId',foreign_obs->'observationId','foreignPourId',foreign_pour->'eventId','revokedActorUserId',users->'revoked'),
 'C3',jsonb_build_object('bottleId',bottles[1],'foreignBottleId',foreign_bottles[2],'foreignActorId',foreign_actor,'personalTenantId',personal_tenant,'personalBottleId',personal_stock->'bottleIds'->0,'originalEventId',original->'eventId','originalOperationKey',original->'operationKey','reversalEventId',reversal->'eventId','restoreMl',100),
 'C4',jsonb_build_object('actorId',pos_actor,'actorUserId',users->'pos_only','revokedActorUserId',users->'revoked','nonImportOperationKey',pos_operation->'operationKey'),
 'C5',jsonb_build_object('nonV2ObservationIds',jsonb_build_object('manual_pos',observations->'saleObservationId','synthetic_toast',observations->'syntheticToastObservationId','synthetic_csv_v1',imported->'rows'->0->'observationId')),
 'C6',jsonb_build_object('rootId',root,'sourceId',root,'destinationId',bin_a,'bottleId',bottles[5],'lotId',main_lot,'capacityMl',750,'stateVersion',0,'foreignParentId',foreign_root),
 'C8',jsonb_build_object('fixture',cost_recorded,'prepared_fixture',cost_prepared,'abandon_fixture',abandon));
 select before_state||jsonb_build_object('bottleId',bottle_id,'lotId',lot_id) into expected from public.physical_stock_events where id=(original->>'eventId')::uuid;
 criteria:=jsonb_set(criteria,'{C3,originalBefore}',expected);
 select after_state||jsonb_build_object('bottleId',bottle_id,'lotId',lot_id) into expected from public.physical_stock_events where id=(original->>'eventId')::uuid;criteria:=jsonb_set(criteria,'{C3,originalAfter}',expected);
 select jsonb_build_object('sealedBottleId',bottles[5],'openBottleId',bottles[1],'closedBottleId',bottles[4],'lotId',main_lot,'placeId',root,'zeroLotId',zero_lot,'zeroPlaceId',root,
 'expectedSealedPackages',(select coalesce(sum(bal.quantity),0) from public.stock_balances bal join public.stock_accounts a on a.id=bal.account_id where bal.lot_id=main_lot and a.kind='available_sealed' and a.custody_location_id=root),
 'expectedPreparedSealed',(select count(*) from public.physical_bottles where lot_id=main_lot and custody_location_id=root and status='sealed' and not retired),
 'expectedOpenBottles',(select count(*) from public.physical_bottles where lot_id=main_lot and custody_location_id=root and status='open' and not retired),
 'expectedRemainingOpenMl',(select sum(remaining_ml) from public.physical_bottles where lot_id=main_lot and custody_location_id=root and status='open' and not retired),
 'foreignBottleId',foreign_bottles[2],'foreignLotId',(select lot_id from public.physical_bottles where id=foreign_bottles[2]),'foreignPlaceId',foreign_root,'revokedActorUserId',users->'revoked') into expected;
 criteria:=criteria||jsonb_build_object('C2',expected,'C10',jsonb_build_object('targets',jsonb_build_array(jsonb_build_object('lotId',main_lot,'custodyLocationId',root),jsonb_build_object('lotId',main_lot,'custodyLocationId',bin_b))));
 perform set_config('terroir.next_ten.registry',jsonb_build_object('schema',1,'runId',run,'actorUserId',users->'permitted','actorId',permitted,'tenantId',tenant,'venueId',main,'packageId',package,'approvalId',approvals->'main','wineId',wine,
 'foreignTenantId',foreign_tenant,'foreignVenueId',foreign_venue,'foreignPackageId',foreign_package,'foreignParentId',foreign_root,'roles',roles,'venues',venues,'approvals',approvals,'criteria',criteria,
 'stock',jsonb_build_object('lotId',main_lot,'bottleIds',to_jsonb(bottles),'zeroLotId',zero_lot,'zeroBottleId',zero_bottle,'unmaterializedLotId',unprepared_lot,'rootId',root,'roomIds',jsonb_build_array(room_a,room_b),'binIds',jsonb_build_array(bin_a,bin_b)))::text,false);
 set constraints all immediate;
end $fixture_seed$;
select 'NEXT_TEN_FIXTURE='||replace(encode(convert_to(current_setting('terroir.next_ten.registry'),'UTF8'),'base64'),E'\n','');
