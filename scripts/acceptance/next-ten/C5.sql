-- SOURCE ONLY / UNEXECUTED. Root's initializer and per-session binder must
-- supply actual canonical synthetic fixture IDs and authenticated JWT claims.
begin;
select plan(44);
do $$declare f jsonb:=nullif(current_setting('test.c5.fixture',true),'')::jsonb;begin
 if current_setting('test.next_ten.owned_target',true) is distinct from 'reviewed_disposable' or f is null
 or not(f ?& array['actorUserId','actorId','tenantId','venueId','packageId','foreignVenueId','foreignPackageId','nonV2ObservationIds'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid
 or not exists(select 1 from public.actors actor where actor.id=(f->>'actorId')::uuid and actor.auth_user_id=auth.uid() and actor.disabled_at is null)
 then raise exception 'C5_ACTUAL_FIXTURE_OR_AUTH_MISSING';end if;end $$;
create temporary table c5_checks(label text not null,passed boolean not null) on commit drop;
create function pg_temp.c5_assert(ok boolean,label text) returns void language plpgsql security definer set search_path='' as $$begin
 insert into pg_temp.c5_checks values(label,ok is true);
 if ok is distinct from true then raise exception 'C5 assertion failed: %',label;end if;end $$;
create function pg_temp.c5_counts() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('inventory',jsonb_build_array((select count(*) from public.stock_movements),(select count(*) from public.stock_postings),
 (select count(*) from public.physical_stock_events),(select count(*) from public.physical_bottles),(select coalesce(sum(remaining_ml),0) from public.physical_bottles),
 (select coalesce(sum(state_version),0) from public.physical_bottles),(select coalesce(sum(posting_version),0) from public.stock_balances)),
 'operations',(select count(*) from public.stock_operations),'observations',(select count(*) from public.pilot_pos_observations),
 'series',(select count(*) from public.pilot_pos_mapping_series),'versions',(select count(*) from public.pilot_pos_mapping_versions),
 'batches',(select count(*) from public.pilot_pos_import_v2_batches),'rows',(select count(*) from public.pilot_pos_import_v2_rows),'bindings',(select count(*) from public.pilot_pos_mapping_bindings))
$$;
-- Owner-only postcondition read, not an application/private column grant.
create function pg_temp.c5_binding_facts(p_observation uuid) returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('quantity',binding.binding_record->'quantity','quantityMl',binding.binding_record->'quantityMl')
 from public.pilot_pos_mapping_bindings binding where binding.observation_id=p_observation and binding.owner_tenant_id=(current_setting('test.c5.fixture')::jsonb->>'tenantId')::uuid and binding.venue_id=(current_setting('test.c5.fixture')::jsonb->>'venueId')::uuid
$$;
revoke all on function pg_temp.c5_binding_facts(uuid) from public,anon,service_role;
grant execute on function pg_temp.c5_binding_facts(uuid) to authenticated;
create function pg_temp.c5_mapping(s uuid,h uuid,item text,starts text,n text default '150',d text default '1') returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('version',1,'kind','mapping','sourceNamespace','synthetic_csv','seriesId',s,'expectedHeadVersionId',h,
 'sourceItemId',item,'sourceUnit','glass','effectiveFrom',starts,'packageId',(current_setting('test.c5.fixture')::jsonb->>'packageId')::uuid,
 'recipeNumeratorMl',n,'recipeDenominatorUnits',d,'evidence','Reviewed owned synthetic source and rational recipe')
$$;
create function pg_temp.c5_import(content text,v uuid default null,disposition text default 'accepted',schema_version integer default 2)
returns jsonb language plpgsql security definer set search_path='' as $$
declare source jsonb;s jsonb;r jsonb;rows_value jsonb:='[]';mv public.pilot_pos_mapping_versions%rowtype;head public.pilot_pos_mapping_versions%rowtype;until_at timestamptz;
f jsonb:=current_setting('test.c5.fixture')::jsonb;begin
 if schema_version=1 then source:=stock_internal.pos_import_parse(content);else source:=stock_internal.pos_import_v2_parse(content);end if;
 if v is not null then select * into mv from public.pilot_pos_mapping_versions where id=v;select * into head from public.pilot_pos_mapping_versions where series_id=mv.series_id order by ordinal desc limit 1;select effective_from into until_at from public.pilot_pos_mapping_versions where series_id=mv.series_id and ordinal=mv.ordinal+1;end if;
 for s in select value from jsonb_array_elements(source) loop
 r:=s||jsonb_build_object('disposition',disposition,'reason','Explicit synthetic row review','packageId',case when disposition='accepted' then coalesce(mv.package_id,(f->>'packageId')::uuid) else null end,
 'quantityMl',case when disposition='accepted' then case when v is null then 150 else stock_internal.pos_mapping_ml(s->>'quantity',mv.recipe_numerator_ml::text,mv.recipe_denominator_units::text) end else null end);
 if schema_version=2 then r:=r||jsonb_build_object('interpretation',case when v is null then 'manual' else 'mapped' end,'mappingSeriesId',mv.series_id,'mappingVersionId',mv.id,'mappingOrdinal',mv.ordinal,'mappingHeadVersionId',head.id,
 'mappingEffectiveFrom',to_char(mv.effective_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'mappingEffectiveTo',to_char(until_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
 'mappingNumeratorMl',mv.recipe_numerator_ml::text,'mappingDenominatorUnits',mv.recipe_denominator_units::text);end if;
 rows_value:=rows_value||jsonb_build_array(r);end loop;
 return jsonb_build_object('version',schema_version,'kind','import','sourceSystem','synthetic_csv_v'||schema_version,'schemaVersion',schema_version,'fileName','synthetic-c5.csv','content',content,
 'contentSha256',encode(pg_catalog.sha256(pg_catalog.convert_to(content,'UTF8')),'hex'),'reviewSha256',encode(case when schema_version=1 then stock_internal.pos_import_review_hash(rows_value) else stock_internal.pos_import_v2_review_hash(rows_value) end,'hex'),
 'rights','synthetic_fixture_owned','rows',rows_value);
end $$;
revoke all on function pg_temp.c5_assert(boolean,text),pg_temp.c5_counts(),pg_temp.c5_mapping(uuid,uuid,text,text,text,text),pg_temp.c5_import(text,uuid,text,integer) from public,anon,service_role;
grant execute on function pg_temp.c5_assert(boolean,text),pg_temp.c5_counts(),pg_temp.c5_mapping(uuid,uuid,text,text,text,text),pg_temp.c5_import(text,uuid,text,integer) to authenticated;
-- Owner checks private-function and direct-table ACLs before changing SQL role.
do $$begin
 perform pg_temp.c5_assert(not has_function_privilege('authenticated','stock_internal.commit_pos_import_v1(uuid,uuid,uuid,jsonb)','EXECUTE')
 and not has_function_privilege('authenticated','stock_internal.commit_pos_import_v2(uuid,uuid,uuid,jsonb)','EXECUTE'),'no legacy/private RPC bypass');
 perform pg_temp.c5_assert(not has_function_privilege('anon','public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb)','EXECUTE'),'no anonymous/service caller');
 perform pg_temp.c5_assert(not has_table_privilege('authenticated','public.pilot_pos_mapping_versions','INSERT,UPDATE,DELETE')
 and not has_table_privilege('authenticated','public.stock_operations','SELECT'),'private ACLs unchanged');
end $$;
-- Initial JWT claims come only from the per-session binder.
set local role authenticated;
do $cases$
declare f jsonb:=current_setting('test.c5.fixture')::jsonb;t uuid;v uuid;s uuid:=gen_random_uuid();k1 uuid:=gen_random_uuid();k2 uuid:=gen_random_uuid();import_key uuid:=gen_random_uuid();
 first_receipt jsonb;second_receipt jsonb;third_receipt jsonb;import_receipt jsonb;replay jsonb;cmd jsonb;stale jsonb;content text;legacy text;before_counts jsonb;initial_counts jsonb;inventory jsonb;old_version jsonb;bound jsonb;failed boolean;bad jsonb;manual_receipt jsonb;
begin
 t:=(f->>'tenantId')::uuid;v:=(f->>'venueId')::uuid;initial_counts:=pg_temp.c5_counts();inventory:=initial_counts->'inventory';
 first_receipt:=public.pilot_commit_pos_mapping(t,v,k1,pg_temp.c5_mapping(s,null,'C5-item','2026-10-01T00:00:00Z'));
 select to_jsonb(m) into old_version from public.pilot_pos_mapping_versions m where id=(first_receipt->>'versionId')::uuid;
 second_receipt:=public.pilot_commit_pos_mapping(t,v,k2,pg_temp.c5_mapping(s,(first_receipt->>'versionId')::uuid,'C5-item','2026-10-11T00:00:00Z','125'));
 perform pg_temp.c5_assert(exists(select 1 from public.pilot_pos_mapping_versions m where id=(first_receipt->>'versionId')::uuid and to_jsonb(m)=old_version),'append does not mutate prior version');
 perform pg_temp.c5_assert(pg_temp.c5_counts()->'inventory'=inventory and pg_temp.c5_counts()->'observations'=initial_counts->'observations','mapping has no observations/stock effect');
 for bad in select value from jsonb_array_elements(jsonb_build_array(pg_temp.c5_mapping(s,(second_receipt->>'versionId')::uuid,'C5-item','2026-10-11T00:00:00Z'),
 pg_temp.c5_mapping(s,(first_receipt->>'versionId')::uuid,'C5-item','2026-10-12T00:00:00Z'),pg_temp.c5_mapping(s,(second_receipt->>'versionId')::uuid,'C5-item','2026-10-12T00:00:00Z','1','0'),
 pg_temp.c5_mapping(s,(second_receipt->>'versionId')::uuid,'C5-item','2026-10-12T00:00:00Z')||jsonb_build_object('packageId',f->>'foreignPackageId'))) loop
 before_counts:=pg_temp.c5_counts();failed:=false;begin perform public.pilot_commit_pos_mapping(t,v,gen_random_uuid(),bad);exception when sqlstate 'PT409' or invalid_parameter_value then failed:=true;end;
 perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'stale/out-of-order/zero-denominator/foreign mapping rejects atomically');end loop;
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at,source_item_id,source_item_kind'||chr(10)||'C5-event,z,Repeated wine,2,glass,sale,2026-10-10T12:00:00Z,C5-item,catalog_item'||chr(10);
 cmd:=pg_temp.c5_import(content,(first_receipt->>'versionId')::uuid);stale:=pg_temp.c5_import(replace(content,'C5-event','C5-stale'),(first_receipt->>'versionId')::uuid);
 import_receipt:=public.pilot_commit_pos_import(t,v,import_key,cmd);
 bound:=pg_temp.c5_binding_facts((import_receipt->'rows'->0->>'observationId')::uuid);
 perform pg_temp.c5_assert(import_receipt->'rows'->0->>'mappingVersionId'=first_receipt->>'versionId' and bound->>'quantity'='2' and bound->>'quantityMl'='300','exact old effective version and rational basis captured');
 third_receipt:=public.pilot_commit_pos_mapping(t,v,gen_random_uuid(),pg_temp.c5_mapping(s,(second_receipt->>'versionId')::uuid,'C5-item','2026-10-13T00:00:00Z','175'));
 before_counts:=pg_temp.c5_counts();replay:=public.pilot_commit_pos_import(t,v,import_key,cmd);
 perform pg_temp.c5_assert(replay=import_receipt||jsonb_build_object('replayed',true) and pg_temp.c5_counts()=before_counts,'lost acknowledgement replays full original version after append');
 failed:=false;begin perform public.pilot_commit_pos_import(t,v,gen_random_uuid(),stale);exception when sqlstate 'PT409' then failed:=true;end;
 perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'stale reviewed head rejects whole new batch');
 failed:=false;begin perform public.pilot_commit_pos_import(t,v,import_key,cmd||jsonb_build_object('fileName','changed.csv'));exception when unique_violation then failed:=true;end;perform pg_temp.c5_assert(failed,'same key changed body conflicts');
 legacy:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||chr(10)||'C5-event,z,Repeated wine,2,glass,sale,2026-10-10T12:00:00Z'||chr(10);
 failed:=false;begin perform public.pilot_commit_pos_import(t,v,gen_random_uuid(),pg_temp.c5_import(legacy,null,'excluded',1));exception when sqlstate 'PT409' then failed:=true;end;
 perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'v2 then v1 cross-version all-disposition refusal');
 legacy:=replace(legacy,'C5-event','C5-legacy');k1:=gen_random_uuid();first_receipt:=public.pilot_commit_pos_import(t,v,k1,pg_temp.c5_import(legacy,null,'accepted',1));
 replay:=public.pilot_commit_pos_import(t,v,k1,pg_temp.c5_import(legacy,null,'accepted',1));perform pg_temp.c5_assert(replay=first_receipt||jsonb_build_object('replayed',true) and replay->>'version'='1','unchanged v1 canonical replay');
 before_counts:=pg_temp.c5_counts();replay:=public.pilot_commit_pos_import(t,v,gen_random_uuid(),pg_temp.c5_import(legacy,null,'accepted',1));perform pg_temp.c5_assert(replay->'rows'->0->'observationId'=first_receipt->'rows'->0->'observationId' and pg_temp.c5_counts()->'observations'=before_counts->'observations','new same-format v1 parent reuses immutable earlier child');
 failed:=false;before_counts:=pg_temp.c5_counts();begin perform public.pilot_commit_pos_import(t,v,gen_random_uuid(),pg_temp.c5_import(replace(content,'C5-event','C5-legacy'),null,'invalid'));exception when sqlstate 'PT409' then failed:=true;end;
 perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'v1 then v2 cross-version refusal even without observation creation');
 for bad in select value from jsonb_array_elements(jsonb_build_array(cmd||jsonb_build_object('contentSha256',repeat('0',64)),cmd||jsonb_build_object('rows','[]'::jsonb),cmd||jsonb_build_object('content',replace(content,'C5-item','unrelated-key')))) loop
 failed:=false;begin perform public.pilot_commit_pos_import(t,v,gen_random_uuid(),bad);exception when invalid_parameter_value then failed:=true;end;perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'direct RPC independently rejects raw bytes/rows/digest forgery');end loop;
 manual_receipt:=public.pilot_commit_pos_import(t,v,gen_random_uuid(),pg_temp.c5_import(replace(content,'C5-event','C5-manual'),null));
 perform pg_temp.c5_assert(manual_receipt->'rows'->0->'mappingVersionId'='null'::jsonb,'manual v2 does not claim mapping');
 before_counts:=pg_temp.c5_counts();replay:=public.pilot_commit_pos_import(t,v,gen_random_uuid(),pg_temp.c5_import(replace(content,'C5-event','C5-manual'),null));perform pg_temp.c5_assert(replay->'rows'->0->'observationId'=manual_receipt->'rows'->0->'observationId' and pg_temp.c5_counts()->'observations'=before_counts->'observations','new same-format v2 parent reuses immutable earlier child');
 failed:=false;before_counts:=pg_temp.c5_counts();begin perform public.pilot_commit_pos_mapping(t,(f->>'foreignVenueId')::uuid,gen_random_uuid(),pg_temp.c5_mapping(gen_random_uuid(),null,'foreign','2026-10-01T00:00:00Z'));exception when insufficient_privilege then failed:=true;end;perform pg_temp.c5_assert(failed and pg_temp.c5_counts()=before_counts,'foreign venue denial');
 perform pg_temp.c5_assert(pg_temp.c5_counts()->'inventory'=inventory,'all mapping/imports preserve inventory');
 perform set_config('test.c5.append_key',k2::text,true);perform set_config('test.c5.import_key',import_key::text,true);perform set_config('test.c5.import_command',cmd::text,true);
 perform set_config('test.c5.manual_observation',manual_receipt->'rows'->0->>'observationId',true);perform set_config('test.c5.mapped_observation',import_receipt->'rows'->0->>'observationId',true);
end $cases$;
set constraints all immediate;
set constraints all deferred;
-- Privileged direct DML is tested separately from authenticated ACLs. App role
-- revocations alone do not establish append/completeness invariants.
reset role;
do $$declare f jsonb:=current_setting('test.c5.fixture')::jsonb;op uuid;failed boolean;begin
 select id into op from public.stock_operations where owner_tenant_id=(f->>'tenantId')::uuid and venue_id=(f->>'venueId')::uuid and operation_key=current_setting('test.c5.append_key')::uuid;
 failed:=false;begin
 insert into public.pilot_pos_mapping_series values(gen_random_uuid(),(f->>'tenantId')::uuid,(f->>'venueId')::uuid,'synthetic_csv','C5-stray','glass',op,clock_timestamp());
 set constraints all immediate;
 exception when check_violation then failed:=true;end;perform pg_temp.c5_assert(failed,'append operation cannot create stray unbound series');
 failed:=false;begin
 insert into public.pilot_pos_import_v2_rows select gen_random_uuid(),r.batch_id,r.owner_tenant_id,r.venue_id,2,r.source_event_id,r.source_revision,r.source_record,r.review_record,r.disposition,r.package_id,r.quantity_ml,r.observation_id,r.mapping_series_id,r.mapping_version_id from public.pilot_pos_import_v2_rows r where r.observation_id=current_setting('test.c5.mapped_observation')::uuid limit 1;
 set constraints all immediate;
 exception when check_violation then failed:=true;end;perform pg_temp.c5_assert(failed,'owner append cannot bypass parsed/reviewed/stored cardinality');
 failed:=false;begin
 insert into public.pilot_pos_mapping_bindings select current_setting('test.c5.manual_observation')::uuid,b.owner_tenant_id,b.venue_id,b.series_id,b.version_id,b.reviewed_head_version_id,b.binding_record,p.recorded_at from public.pilot_pos_mapping_bindings b join public.pilot_pos_observations p on p.id=current_setting('test.c5.manual_observation')::uuid where b.observation_id=current_setting('test.c5.mapped_observation')::uuid;
 set constraints all immediate;
 exception when check_violation then failed:=true;end;perform pg_temp.c5_assert(failed,'owner cannot append a mapping to old manual evidence');
end $$;
-- Attempt-three binding fixture IDs are actual seeded same-scope observations.
-- Binder must supply nonV2ObservationIds for manual, toast and synthetic_csv_v1.
do $$declare f jsonb:=current_setting('test.c5.fixture')::jsonb;target uuid;source_kind text;failed boolean;begin
 for source_kind in select unnest(array['manual_pos','synthetic_toast','synthetic_csv_v1']) loop
 target:=(f->'nonV2ObservationIds'->>source_kind)::uuid;
 perform pg_temp.c5_assert(exists(select 1 from public.pilot_pos_observations obs where obs.id=target and obs.owner_tenant_id=(f->>'tenantId')::uuid and obs.venue_id=(f->>'venueId')::uuid and obs.source_system=source_kind),'actual non-v2 fixture identity '||source_kind);
 failed:=false;begin
 insert into public.pilot_pos_mapping_bindings select target,b.owner_tenant_id,b.venue_id,b.series_id,b.version_id,b.reviewed_head_version_id,b.binding_record,p.recorded_at from public.pilot_pos_mapping_bindings b join public.pilot_pos_observations p on p.id=target where b.observation_id=current_setting('test.c5.mapped_observation')::uuid;
 set constraints all immediate;
 exception when check_violation then failed:=true;end;
 perform pg_temp.c5_assert(failed,'non-v2 binding refused '||source_kind);
 end loop;
end $$;
-- A complete individually-valid copied owner operation with a fractional stored
-- first version must fail even though its canonical whole-second command matches
-- the old formatter. All inserted records roll back with the checked subtransaction.
do $$declare old_op public.stock_operations%rowtype;old_version public.pilot_pos_mapping_versions%rowtype;old_series public.pilot_pos_mapping_series%rowtype;new_op uuid:=gen_random_uuid();new_series uuid:=gen_random_uuid();new_version uuid:=gen_random_uuid();new_key uuid:=gen_random_uuid();payload jsonb;result_value jsonb;failed boolean:=false;begin
 select * into old_version from public.pilot_pos_mapping_versions where ordinal=1 and series_id=(select series_id from public.pilot_pos_mapping_bindings where observation_id=current_setting('test.c5.mapped_observation')::uuid);
 select * into old_op from public.stock_operations where id=old_version.operation_id;
 select * into old_series from public.pilot_pos_mapping_series where id=old_version.series_id;
 perform pg_temp.c5_assert(old_op.id is not null,'complete mapping precision fixture');
 payload:=jsonb_set(jsonb_set(old_op.canonical_payload,'{4,seriesId}',to_jsonb(new_series)),'{4,sourceItemId}',to_jsonb(old_series.source_item_id||'-precision-'||new_series));
 result_value:=old_op.result||jsonb_build_object('operationKey',new_key,'seriesId',new_series,'versionId',new_version,'command',payload->4);
 begin
 insert into public.stock_operations select (jsonb_populate_record(null::public.stock_operations,to_jsonb(old_op)||jsonb_build_object('id',new_op,'operation_key',new_key,'canonical_payload',payload,'payload_sha256',pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8')),'result',result_value))).*;
 insert into public.pilot_pos_mapping_series select (jsonb_populate_record(null::public.pilot_pos_mapping_series,to_jsonb(old_series)||jsonb_build_object('id',new_series,'source_item_id',old_series.source_item_id||'-precision-'||new_series,'creation_operation_id',new_op))).*;
 -- Keep the canonical source key consistent; only timestamp precision differs.
 insert into public.pilot_pos_mapping_versions select (jsonb_populate_record(null::public.pilot_pos_mapping_versions,to_jsonb(old_version)||jsonb_build_object('id',new_version,'series_id',new_series,'operation_id',new_op,'effective_from',old_version.effective_from+interval '0.5 second'))).*;
 set constraints all immediate;
 exception when check_violation then failed:=true;end;
 perform pg_temp.c5_assert(failed,'fractional stored mapping start cannot hide behind whole-second formatter');
end $$;
-- Complete otherwise canonical child records must not evade reverse lineage.
create function pg_temp.c5_orphan_case(schema_version integer,mode text) returns boolean language plpgsql as $$
declare f jsonb:=current_setting('test.c5.fixture')::jsonb;template_obs public.pilot_pos_observations%rowtype;template_op public.stock_operations%rowtype;
 op uuid:=gen_random_uuid();obs uuid:=gen_random_uuid();key_value uuid:=gen_random_uuid();command_value jsonb;payload jsonb;result_value jsonb;event_value text:='C5-orphan-'||gen_random_uuid();failed boolean:=false;before_counts jsonb:=pg_temp.c5_counts();begin
 select * into template_obs from public.pilot_pos_observations where id=case schema_version when 1 then (f->'nonV2ObservationIds'->>'synthetic_csv_v1')::uuid else current_setting('test.c5.manual_observation')::uuid end;
 select * into template_op from public.stock_operations where id=template_obs.operation_id;
 if template_obs.id is null or template_obs.source_system is distinct from 'synthetic_csv_v'||schema_version or template_op.kind is distinct from 'pos_observe' then raise exception 'C5_CANONICAL_CHILD_TEMPLATE_MISSING';end if;
 command_value:=(template_op.canonical_payload->4)||jsonb_build_object('sourceEventId',event_value);
 if mode='mislabeled_command' then command_value:=command_value||jsonb_build_object('sourceSystem','manual_pos');end if;
 payload:=stock_internal.command_payload(template_obs.owner_tenant_id,template_obs.venue_id,template_op.actor_id,command_value);
 result_value:=template_op.result||jsonb_build_object('operationKey',key_value,'observationId',obs);
 begin
 insert into public.stock_operations select (jsonb_populate_record(null::public.stock_operations,to_jsonb(template_op)||jsonb_build_object('id',op,'operation_key',key_value,'canonical_payload',payload,'payload_sha256',pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8')),'result',result_value))).*;
 if mode<>'missing_observation' then insert into public.pilot_pos_observations select (jsonb_populate_record(null::public.pilot_pos_observations,to_jsonb(template_obs)||jsonb_build_object('id',obs,'operation_id',op,'source_event_id',event_value,'payload_sha256',pg_catalog.sha256(pg_catalog.convert_to(command_value::text,'UTF8'))))).*;end if;
 set constraints all immediate;
 exception when check_violation then failed:=sqlerrm=case when mode='orphan' then 'POS_CSV_ACCEPTED_PARENT_REQUIRED' else 'POS_CSV_OBSERVATION_BINDING' end;end;
 return failed and pg_temp.c5_counts()=before_counts;
end $$;
create function pg_temp.c5_parent_envelope_case(schema_version integer) returns boolean language plpgsql as $$
declare f jsonb:=current_setting('test.c5.fixture')::jsonb;g public.scope_grants%rowtype;cmd jsonb;source jsonb;review jsonb;content text;
 op uuid:=gen_random_uuid();batch uuid:=gen_random_uuid();key_value uuid:=gen_random_uuid();at_time timestamptz:=clock_timestamp();payload jsonb;result_value jsonb;failed boolean:=false;before_counts jsonb:=pg_temp.c5_counts();begin
 select grant_row.* into g from public.stock_operations operation join public.scope_grants grant_row on grant_row.id=operation.grant_id where operation.operation_key=current_setting('test.c5.import_key')::uuid and operation.owner_tenant_id=(f->>'tenantId')::uuid and operation.venue_id=(f->>'venueId')::uuid;
 if g.id is null then raise exception 'C5_PARENT_GRANT_TEMPLATE_MISSING';end if;
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||case schema_version when 2 then ',source_item_id,source_item_kind' else '' end||chr(10)||'C5-envelope-'||gen_random_uuid()||',z,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||case schema_version when 2 then ',C5-item,catalog_item' else '' end||chr(10);
 cmd:=pg_temp.c5_import(content,null,'excluded',schema_version);source:=case schema_version when 1 then stock_internal.pos_import_parse(content) else stock_internal.pos_import_v2_parse(content) end;review:=cmd->'rows'->0;
 payload:=stock_internal.command_payload((f->>'tenantId')::uuid,(f->>'venueId')::uuid,g.actor_id,cmd)||jsonb_build_array('extra');
 result_value:=jsonb_build_object('version',schema_version,'kind',case schema_version when 1 then 'pos_import' else 'pos_import_v2' end,'operationKey',key_value,'tenantId',(f->>'tenantId')::uuid,'venueId',(f->>'venueId')::uuid,'actorId',g.actor_id,'batchId',batch,'sourceSha256',cmd->'contentSha256','reviewSha256',cmd->'reviewSha256','stockEffect','none','replayed',false,'rows',jsonb_build_array(jsonb_build_object('ordinal',1,'disposition','excluded','observationId',null)||case schema_version when 2 then jsonb_build_object('mappingSeriesId',null,'mappingVersionId',null) else '{}'::jsonb end));
 begin
 perform stock_internal.save_physical_operation(op,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,key_value,g,case schema_version when 1 then 'pos_import' else 'pos_import_v2' end,payload,result_value,at_time);
 if schema_version=1 then
 insert into public.pilot_pos_import_batches values(batch,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,g.actor_id,op,'synthetic-c5.csv','synthetic_csv_v1',1,'synthetic_fixture_owned',content,decode(cmd->>'contentSha256','hex'),decode(cmd->>'reviewSha256','hex'),1,at_time);
 insert into public.pilot_pos_import_rows values(gen_random_uuid(),batch,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,1,source->0->>'sourceEventId',source->0->>'sourceRevision',source->0,'excluded',review->>'reason',null,null,null);
 else
 insert into public.pilot_pos_import_v2_batches values(batch,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,g.actor_id,op,'synthetic-c5.csv','synthetic_csv_v2',2,'synthetic_fixture_owned',content,decode(cmd->>'contentSha256','hex'),decode(cmd->>'reviewSha256','hex'),1,at_time);
 insert into public.pilot_pos_import_v2_rows values(gen_random_uuid(),batch,(f->>'tenantId')::uuid,(f->>'venueId')::uuid,1,source->0->>'sourceEventId',source->0->>'sourceRevision',source->0,review,'excluded',null,null,null,null,null);
 end if;
 set constraints all immediate;
 exception when check_violation then failed:=sqlerrm=case schema_version when 1 then 'POS_IMPORT_ENVELOPE_BINDING' else 'POS_IMPORT_V2_BINDING' end;end;
 return failed and pg_temp.c5_counts()=before_counts;
end $$;
revoke all on function pg_temp.c5_orphan_case(integer,text),pg_temp.c5_parent_envelope_case(integer) from public,anon,authenticated,service_role;
select ok(pg_temp.c5_orphan_case(1,'orphan'),'standalone CSV v1 child requires accepted import parent');
select ok(pg_temp.c5_orphan_case(2,'orphan'),'standalone CSV v2 child requires accepted import parent');
select ok(pg_temp.c5_orphan_case(1,'mislabeled_command'),'CSV v1 observation cannot hide behind manual canonical source');
select ok(pg_temp.c5_orphan_case(2,'mislabeled_command'),'CSV v2 observation cannot hide behind manual canonical source');
select ok(pg_temp.c5_orphan_case(1,'missing_observation'),'CSV v1 canonical child cannot omit observation');
select ok(pg_temp.c5_orphan_case(2,'missing_observation'),'CSV v2 canonical child cannot omit observation');
select ok(pg_temp.c5_parent_envelope_case(1),'CSV v1 parent rejects noncanonical sixth envelope element');
select ok(pg_temp.c5_parent_envelope_case(2),'CSV v2 parent rejects noncanonical sixth envelope element');
create function pg_temp.c5_reused_v1_attachment_case(changed_field text) returns boolean language plpgsql as $$
declare f jsonb:=current_setting('test.c5.fixture')::jsonb;observed public.pilot_pos_observations%rowtype;original_row public.pilot_pos_import_rows%rowtype;original_op public.stock_operations%rowtype;g public.scope_grants%rowtype;
 op uuid:=gen_random_uuid();batch uuid:=gen_random_uuid();key_value uuid:=gen_random_uuid();at_time timestamptz:=clock_timestamp();source jsonb;review jsonb;cmd jsonb;payload jsonb;result_value jsonb;content text;failed boolean:=false;before_counts jsonb:=pg_temp.c5_counts();begin
 select * into observed from public.pilot_pos_observations where id=(f->'nonV2ObservationIds'->>'synthetic_csv_v1')::uuid;
 select * into original_row from public.pilot_pos_import_rows where observation_id=observed.id and disposition='accepted' order by id limit 1;
 select * into original_op from public.stock_operations where id=observed.operation_id;
 select * into g from public.scope_grants where id=original_op.grant_id;
 if original_row.id is null or g.id is null or changed_field not in('itemLabel','quantity','unit') then raise exception 'C5_REUSED_ATTACHMENT_TEMPLATE_MISSING';end if;
 source:=original_row.source_record||jsonb_build_object('ordinal',1,changed_field,case changed_field when 'itemLabel' then 'Changed source label' when 'quantity' then case when original_row.source_record->>'quantity'='3' then '4' else '3' end else 'changedunit' end);
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||chr(10)||concat_ws(',',source->>'sourceEventId',source->>'sourceRevision',source->>'itemLabel',source->>'quantity',source->>'unit',source->>'financialStatus',source->>'occurredAt')||chr(10);
 cmd:=pg_temp.c5_import(content,null,'accepted',1);review:=(cmd->'rows'->0)||jsonb_build_object('packageId',observed.package_id,'quantityMl',observed.quantity_ml);
 cmd:=cmd||jsonb_build_object('rows',jsonb_build_array(review),'reviewSha256',encode(stock_internal.pos_import_review_hash(jsonb_build_array(review)),'hex'));
 payload:=stock_internal.command_payload(observed.owner_tenant_id,observed.venue_id,g.actor_id,cmd);
 result_value:=jsonb_build_object('version',1,'kind','pos_import','operationKey',key_value,'tenantId',observed.owner_tenant_id,'venueId',observed.venue_id,'actorId',g.actor_id,'batchId',batch,'sourceSha256',cmd->'contentSha256','reviewSha256',cmd->'reviewSha256','stockEffect','none','replayed',false,'rows',jsonb_build_array(jsonb_build_object('ordinal',1,'disposition','accepted','observationId',observed.id)));
 begin
 perform stock_internal.save_physical_operation(op,observed.owner_tenant_id,observed.venue_id,key_value,g,'pos_import',payload,result_value,at_time);
 insert into public.pilot_pos_import_batches values(batch,observed.owner_tenant_id,observed.venue_id,g.actor_id,op,'synthetic-c5.csv','synthetic_csv_v1',1,'synthetic_fixture_owned',content,decode(cmd->>'contentSha256','hex'),decode(cmd->>'reviewSha256','hex'),1,at_time);
 insert into public.pilot_pos_import_rows values(gen_random_uuid(),batch,observed.owner_tenant_id,observed.venue_id,1,source->>'sourceEventId',source->>'sourceRevision',source,'accepted',review->>'reason',observed.package_id,observed.quantity_ml,observed.id);
 set constraints all immediate;
 exception when check_violation then failed:=sqlerrm='POS_IMPORT_V1_OBSERVATION_BINDING';end;
 return failed and pg_temp.c5_counts()=before_counts;
end $$;
revoke all on function pg_temp.c5_reused_v1_attachment_case(text) from public,anon,authenticated,service_role;
select ok(pg_temp.c5_reused_v1_attachment_case('itemLabel'),'later v1 parent cannot change source label of reused observation');
select ok(pg_temp.c5_reused_v1_attachment_case('quantity'),'later v1 parent cannot change source quantity token of reused observation');
select ok(pg_temp.c5_reused_v1_attachment_case('unit'),'later v1 parent cannot change source unit of reused observation');
create function pg_temp.c5_authority_denied(mode text) returns boolean language plpgsql as $$
declare f jsonb:=current_setting('test.c5.fixture')::jsonb;denied boolean:=false;before_counts jsonb:=pg_temp.c5_counts();begin
 begin
 if mode='revoked' then update public.scope_grants set revoked_at=clock_timestamp(),revoked_by_actor_id=(f->>'actorId')::uuid where actor_id=(f->>'actorId')::uuid and tenant_id=(f->>'tenantId')::uuid and revoked_at is null;
 elsif mode='disabled' then update public.actors set disabled_at=clock_timestamp() where id=(f->>'actorId')::uuid;
 else raise exception 'C5_UNKNOWN_AUTHORITY_CASE';end if;
 set local role authenticated;
 begin perform public.pilot_commit_pos_import((f->>'tenantId')::uuid,(f->>'venueId')::uuid,current_setting('test.c5.import_key')::uuid,current_setting('test.c5.import_command')::jsonb);exception when insufficient_privilege then denied:=true;end;
 raise exception using errcode='PZ001',message='C5_ROLLBACK_AUTHORITY_CASE';
 exception when sqlstate 'PZ001' then null;end;
 return denied and pg_temp.c5_counts()=before_counts;
end $$;
revoke all on function pg_temp.c5_authority_denied(text) from public,anon,authenticated,service_role;
select ok(pg_temp.c5_authority_denied('revoked'),'fresh authority before committed replay');
select ok(pg_temp.c5_authority_denied('disabled'),'disabled actor cannot replay');
grant execute on function pg_temp.c5_assert(boolean,text) to service_role;
set local role service_role;
do $$declare f jsonb:=current_setting('test.c5.fixture')::jsonb;denied boolean:=false;begin
 begin perform public.pilot_commit_pos_import((f->>'tenantId')::uuid,(f->>'venueId')::uuid,current_setting('test.c5.import_key')::uuid,current_setting('test.c5.import_command')::jsonb);exception when insufficient_privilege then denied:=true;end;perform pg_temp.c5_assert(denied,'service role execute denied');end $$;
reset role;
-- Fixed inventory: a missing scenario/zero loop iteration fails, never skips.
select ok(coalesce(bool_and(actual.passed),false) and count(actual.label)>=expected.minimum,expected.label)
from (values
 (1,'no legacy/private RPC bypass',1),
 (2,'no anonymous/service caller',1),
 (3,'private ACLs unchanged',1),
 (4,'append does not mutate prior version',1),
 (5,'mapping has no observations/stock effect',1),
 (6,'stale/out-of-order/zero-denominator/foreign mapping rejects atomically',4),
 (7,'exact old effective version and rational basis captured',1),
 (8,'lost acknowledgement replays full original version after append',1),
 (9,'stale reviewed head rejects whole new batch',1),
 (10,'same key changed body conflicts',1),
 (11,'v2 then v1 cross-version all-disposition refusal',1),
 (12,'unchanged v1 canonical replay',1),
 (13,'v1 then v2 cross-version refusal even without observation creation',1),
 (14,'direct RPC independently rejects raw bytes/rows/digest forgery',3),
 (15,'manual v2 does not claim mapping',1),
 (16,'foreign venue denial',1),
 (17,'all mapping/imports preserve inventory',1),
 (18,'append operation cannot create stray unbound series',1),
 (19,'owner append cannot bypass parsed/reviewed/stored cardinality',1),
 (20,'owner cannot append a mapping to old manual evidence',1),
 (21,'actual non-v2 fixture identity manual_pos',1),
 (22,'actual non-v2 fixture identity synthetic_toast',1),
 (23,'actual non-v2 fixture identity synthetic_csv_v1',1),
 (24,'non-v2 binding refused manual_pos',1),
 (25,'non-v2 binding refused synthetic_toast',1),
 (26,'non-v2 binding refused synthetic_csv_v1',1),
 (27,'complete mapping precision fixture',1),
 (28,'fractional stored mapping start cannot hide behind whole-second formatter',1),
 (29,'service role execute denied',1),
 (30,'new same-format v1 parent reuses immutable earlier child',1),
 (31,'new same-format v2 parent reuses immutable earlier child',1)) expected(ordinal,label,minimum)
left join pg_temp.c5_checks actual on actual.label=expected.label
group by expected.ordinal,expected.label,expected.minimum order by expected.ordinal;
select * from finish();
rollback;
-- Still required: actual Auth/PostgREST/HTTP/mobile proofs, the two-worker race
-- matrix in docs/contracts/next-ten-sql-fixtures.md with barriers, parent/grant/actor revocation interleavings,
-- independent Max/TS/security/database review and guarded down/up rehearsal.
