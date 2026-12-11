-- SOURCE ONLY / UNEXECUTED. Root's initializer and per-session binder must
-- supply actual canonical synthetic fixture IDs and authenticated JWT claims.
begin;
select plan(38);
do $$declare f jsonb:=nullif(current_setting('test.c4.fixture',true),'')::jsonb;begin
 if current_setting('test.next_ten.owned_target',true) is distinct from 'reviewed_disposable' or f is null
 or not(f ?& array['actorUserId','actorId','tenantId','venueId','packageId','foreignVenueId','foreignPackageId','revokedActorUserId','nonImportOperationKey'])
 or auth.role() is distinct from 'authenticated' or auth.uid() is distinct from (f->>'actorUserId')::uuid
 or not exists(select 1 from public.actors actor where actor.id=(f->>'actorId')::uuid and actor.auth_user_id=auth.uid() and actor.disabled_at is null)
 then raise exception 'C4_ACTUAL_FIXTURE_OR_AUTH_MISSING';end if;end $$;
select set_config('test.c4.subject',current_setting('test.c4.fixture')::jsonb->>'actorUserId',true);
select set_config('test.c4.actor',current_setting('test.c4.fixture')::jsonb->>'actorId',true);
select set_config('test.c4.tenant',current_setting('test.c4.fixture')::jsonb->>'tenantId',true);
select set_config('test.c4.venue',current_setting('test.c4.fixture')::jsonb->>'venueId',true);
select set_config('test.c4.package',current_setting('test.c4.fixture')::jsonb->>'packageId',true);
select set_config('test.c4.foreign_venue',current_setting('test.c4.fixture')::jsonb->>'foreignVenueId',true);
select set_config('test.c4.foreign_package',current_setting('test.c4.fixture')::jsonb->>'foreignPackageId',true);
select set_config('test.c4.revoked_subject',current_setting('test.c4.fixture')::jsonb->>'revokedActorUserId',true);
select set_config('test.c4.non_import_key',current_setting('test.c4.fixture')::jsonb->>'nonImportOperationKey',true);
-- Temporary owner-only test helpers keep assertion reads independent of RLS;
-- they disappear with this disposable psql session. They are not app API paths.
create temporary table c4_checks(label text not null,passed boolean not null) on commit drop;
create function pg_temp.c4_assert(ok boolean,label text) returns void language plpgsql security definer set search_path='' as $$begin
 insert into pg_temp.c4_checks values(label,ok is true);
 if ok is distinct from true then raise exception 'C4 assertion failed: %',label;end if;end $$;
create function pg_temp.c4_counts() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('inventory',jsonb_build_array((select count(*) from public.stock_movements),
 (select count(*) from public.stock_postings),(select count(*) from public.physical_stock_events),
 (select count(*) from public.physical_bottles)),
 'operations',(select count(*) from public.stock_operations),'observations',(select count(*) from public.pilot_pos_observations),
 'batches',(select count(*) from public.pilot_pos_import_batches),'rows',(select count(*) from public.pilot_pos_import_rows))
$$;
create function pg_temp.c4_command(content text,rows_override jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare rows_value jsonb;source jsonb;s jsonb;d text;begin
 source:=stock_internal.pos_import_parse(content);rows_value:='[]';
 for s in select value from jsonb_array_elements(source) loop
  d:=case s->>'sourceEventId' when 'C4-Exclude' then 'excluded' when 'C4-Invalid' then 'invalid' else 'accepted' end;
  rows_value:=rows_value||jsonb_build_array(s||jsonb_build_object('disposition',d,'reason','Reviewed synthetic fixture',
   'packageId',case when d='accepted' then current_setting('test.c4.package')::uuid else null end,
   'quantityMl',case when d='accepted' then 150 else null end));
 end loop;
 rows_value:=coalesce(rows_override,rows_value);
 return jsonb_build_object('version',1,'kind','import','sourceSystem','synthetic_csv_v1','schemaVersion',1,'fileName','synthetic-c4.csv',
 'content',content,'contentSha256',encode(pg_catalog.sha256(pg_catalog.convert_to(content,'UTF8')),'hex'),
 'reviewSha256',encode(stock_internal.pos_import_review_hash(rows_value),'hex'),'rights','synthetic_fixture_owned','rows',rows_value);
end $$;
create function pg_temp.c4_other_operation() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('id',id,'kind',kind,'command',canonical_payload->4,'operationKey',operation_key)
 from public.stock_operations where owner_tenant_id=current_setting('test.c4.tenant')::uuid
 and venue_id=current_setting('test.c4.venue')::uuid and actor_id=current_setting('test.c4.actor')::uuid
 and operation_key=current_setting('test.c4.non_import_key')::uuid
$$;
revoke all on function pg_temp.c4_counts(),pg_temp.c4_command(text,jsonb),pg_temp.c4_other_operation() from public,anon,service_role;
grant execute on function pg_temp.c4_counts(),pg_temp.c4_command(text,jsonb),pg_temp.c4_other_operation() to authenticated;
revoke all on function pg_temp.c4_assert(boolean,text) from public;
grant execute on function pg_temp.c4_assert(boolean,text) to authenticated,anon,service_role;
-- Initial JWT claims come only from the per-session binder.

set local role authenticated;
do $$declare tenant uuid:=current_setting('test.c4.tenant')::uuid;venue uuid:=current_setting('test.c4.venue')::uuid;
 key1 uuid:=gen_random_uuid();key2 uuid:=gen_random_uuid();content text;reverse_content text;cmd jsonb;changed jsonb;before_value jsonb;after_value jsonb;
 first_receipt jsonb;replay_receipt jsonb;duplicate_receipt jsonb;failed boolean;forged_rows jsonb;other_op jsonb;contradictory text;
begin
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||chr(10)
 ||'C4-Sale,z,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||chr(10)
 ||'C4-Refund,10,Repeated wine,1,glass,refund,2026-10-10T12:00:00Z'||chr(10)
 ||'C4-Void,1,Repeated wine,1,glass,void,2026-10-10T12:00:00Z'||chr(10)
 ||'C4-Exclude,opaque,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||chr(10)
 ||'C4-Invalid,opaque,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||chr(10);
 cmd:=pg_temp.c4_command(content);before_value:=pg_temp.c4_counts();
 -- Prepared prior service operation belongs to this actor, who now has POS
 -- authority but no currently covering service grant.
 other_op:=pg_temp.c4_other_operation();perform pg_temp.c4_assert(other_op->>'kind'='physical_service','prepared same-actor prior service operation');
 perform pg_temp.c4_assert(not exists(select 1 from public.scope_grants where actor_id=current_setting('test.c4.actor')::uuid
 and tenant_id=tenant and revoked_at is null and can_service and (scope_kind='business_all' or (scope_kind='venue' and venue_id=venue))),
 'prepared actor no longer has service capability');
 failed:=false;begin perform public.pilot_commit_pos_import(tenant,venue,(other_op->>'operationKey')::uuid,other_op->'command');
 exception when sqlstate '22023' then failed:=true;end;perform pg_temp.c4_assert(failed,'POS authority cannot replay another operation kind receipt');
 -- A late invalid accepted package must roll back preceding child operations.
 forged_rows:=jsonb_set(cmd->'rows','{2,packageId}',to_jsonb(current_setting('test.c4.foreign_package')));
 changed:=pg_temp.c4_command(content,forged_rows);failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when sqlstate '22023' then failed:=sqlerrm='POS_IMPORT_PACKAGE_UNAVAILABLE';end;
 perform pg_temp.c4_assert(failed,'foreign package refused');perform pg_temp.c4_assert(pg_temp.c4_counts()=before_value,'atomic rollback after accepted earlier rows');
 first_receipt:=public.pilot_commit_pos_import(tenant,venue,key1,cmd);
 perform pg_temp.c4_assert(first_receipt->>'stockEffect'='none' and jsonb_array_length(first_receipt->'rows')=5,'complete atomic receipt');
 perform pg_temp.c4_assert(first_receipt#>>'{rows,0,disposition}'='accepted' and first_receipt#>>'{rows,3,disposition}'='excluded'
 and first_receipt#>>'{rows,4,disposition}'='invalid' and first_receipt#>'{rows,4,observationId}'='null'::jsonb,'every reviewed disposition retained');
 after_value:=pg_temp.c4_counts();perform pg_temp.c4_assert(after_value->'inventory'=before_value->'inventory','sale/refund/void leave inventory untouched');
 perform pg_temp.c4_assert((after_value->>'observations')::integer=(before_value->>'observations')::integer+3,'three accepted commercial observations');
 replay_receipt:=public.pilot_commit_pos_import(tenant,venue,key1,cmd);
 perform pg_temp.c4_assert(replay_receipt=first_receipt||jsonb_build_object('replayed',true),'lost ack replays complete original row IDs');
 perform pg_temp.c4_assert(pg_temp.c4_counts()=after_value,'exact replay adds nothing');
 changed:=cmd||jsonb_build_object('fileName','changed.csv');failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,key1,changed);
 exception when unique_violation then failed:=true;end;perform pg_temp.c4_assert(failed,'same key changed body conflicts');
 reverse_content:=split_part(content,chr(10),1)||chr(10)||split_part(content,chr(10),6)||chr(10)||split_part(content,chr(10),5)||chr(10)
 ||split_part(content,chr(10),4)||chr(10)||split_part(content,chr(10),3)||chr(10)||split_part(content,chr(10),2)||chr(10);
 duplicate_receipt:=public.pilot_commit_pos_import(tenant,venue,key2,pg_temp.c4_command(reverse_content));
 perform pg_temp.c4_assert(jsonb_array_length(duplicate_receipt->'rows')=5,'reordered file retains every source row');
 perform pg_temp.c4_assert(pg_temp.c4_counts()->>'observations'=after_value->>'observations','stable external identity independent of batch/file order');
 perform pg_temp.c4_assert(pg_temp.c4_counts()->'inventory'=before_value->'inventory','duplicate batches have no inventory effects');
 -- Source identity conflicts apply to EVERY disposition, including sources
 -- first retained as excluded/invalid and later offered for acceptance.
 contradictory:=replace(content,'C4-Exclude,opaque,Repeated wine,1,glass','C4-Exclude,opaque,Repeated wine,2,glass');
 changed:=pg_temp.c4_command(contradictory);failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when unique_violation then failed:=true;end;perform pg_temp.c4_assert(failed,'excluded source contradiction conflicts across batches');
 contradictory:=replace(content,'C4-Invalid,opaque,Repeated wine,1,glass,sale','C4-Invalid,opaque,Repeated wine,1,glass,refund');
 changed:=pg_temp.c4_command(contradictory);failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when unique_violation then failed:=true;end;perform pg_temp.c4_assert(failed,'invalid source contradiction conflicts across batches');
 contradictory:=replace(content,'C4-Exclude,opaque,Repeated wine,1,glass','C4-Exclude,opaque,Repeated wine,2,glass');
 changed:=pg_temp.c4_command(contradictory);forged_rows:=jsonb_set(jsonb_set(jsonb_set(changed->'rows','{3,disposition}','"accepted"'::jsonb),
 '{3,packageId}',to_jsonb(current_setting('test.c4.package'))),'{3,quantityMl}','150'::jsonb);
 changed:=pg_temp.c4_command(contradictory,forged_rows);failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when unique_violation then failed:=true;end;perform pg_temp.c4_assert(failed,'initially excluded source cannot change before later acceptance');
 -- Direct authenticated RPC must independently reject digest and parsed-row lies.
 changed:=cmd||jsonb_build_object('content',replace(content,'2026-10-10T12:00:00Z','2026-02-30T12:00:00Z'));failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when sqlstate '22023' then failed:=true;end;perform pg_temp.c4_assert(failed,'direct malformed UTC source refused');
 changed:=cmd||jsonb_build_object('contentSha256',repeat('0',64));failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when sqlstate '22023' then failed:=true;end;perform pg_temp.c4_assert(failed,'forged source digest denied');
 forged_rows:=jsonb_set(cmd->'rows','{0,itemLabel}','"Forged item"'::jsonb);changed:=pg_temp.c4_command(content,forged_rows);failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when sqlstate '22023' then failed:=true;end;perform pg_temp.c4_assert(failed,'forged parsed rows denied even with valid review digest');
 changed:=pg_temp.c4_command(content,jsonb_set(cmd->'rows','{0,quantityMl}','75'::jsonb));failed:=false;
 begin perform public.pilot_commit_pos_import(tenant,venue,gen_random_uuid(),changed);
 exception when unique_violation then failed:=true;end;perform pg_temp.c4_assert(failed,'existing event changed interpretation conflicts across batches');
 failed:=false;begin perform public.pilot_commit_pos_import(tenant,current_setting('test.c4.foreign_venue')::uuid,gen_random_uuid(),cmd);
 exception when insufficient_privilege then failed:=true;end;perform pg_temp.c4_assert(failed,'foreign venue refused');
 failed:=false;begin perform public.pilot_commit_pos_import(tenant,null,gen_random_uuid(),cmd);
 exception when insufficient_privilege then failed:=true;end;perform pg_temp.c4_assert(failed,'personal/null context refused');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.c4.revoked_subject'),'role','authenticated')::text,true);perform set_config('request.jwt.claim.sub',current_setting('test.c4.revoked_subject'),true);perform set_config('request.jwt.claim.role','authenticated',true);
 failed:=false;begin perform public.pilot_commit_pos_import(tenant,venue,key1,cmd);
 exception when insufficient_privilege then failed:=true;end;perform pg_temp.c4_assert(failed,'revoked authority checked before exact replay');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.c4.subject'),'role','authenticated')::text,true);perform set_config('request.jwt.claim.sub',current_setting('test.c4.subject'),true);perform set_config('request.jwt.claim.role','authenticated',true);
 failed:=false;begin perform b.content from public.pilot_pos_import_batches b limit 1;
 exception when insufficient_privilege then failed:=true;end;perform pg_temp.c4_assert(failed,'raw file column denied even to importer');
 failed:=false;begin perform r.source_record from public.pilot_pos_import_rows r limit 1;
 exception when insufficient_privilege then failed:=true;end;perform pg_temp.c4_assert(failed,'raw row column denied even to importer');
 perform pg_temp.c4_assert(pg_temp.c4_counts()->'inventory'=before_value->'inventory','all negative and duplicate cases preserve stock');
end $$;
set constraints all immediate;
set constraints all deferred;
reset role;
-- Owner-level negative fixtures test the database invariant independently of
-- authenticated table ACLs. Each attempted forgery rolls back its subtransaction.
do $$declare b public.pilot_pos_import_batches%rowtype;g public.scope_grants%rowtype;failed boolean;before_value jsonb;
 content text;source jsonb;review jsonb;cmd jsonb;payload jsonb;result_value jsonb;op uuid;batch uuid;key_value uuid;other_op jsonb;at_time timestamptz;
begin
 perform pg_temp.c4_assert(not has_function_privilege('anon','public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb)','EXECUTE')
 and not has_function_privilege('service_role','public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb)','EXECUTE')
 and has_function_privilege('authenticated','public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb)','EXECUTE'),'exact RPC ACL');
 perform pg_temp.c4_assert(not has_table_privilege('authenticated','public.pilot_pos_import_rows','INSERT'),'authenticated lineage insert denied');
 select * into b from public.pilot_pos_import_batches where owner_tenant_id=current_setting('test.c4.tenant')::uuid
 and venue_id=current_setting('test.c4.venue')::uuid order by id limit 1;
 before_value:=pg_temp.c4_counts();failed:=false;
 begin
  insert into public.pilot_pos_import_rows values(gen_random_uuid(),b.id,b.owner_tenant_id,b.venue_id,6,'C4-Append','z',
   jsonb_build_object('ordinal',6,'sourceEventId','C4-Append','sourceRevision','z','itemLabel','Forged append','quantity','1','unit','glass',
   'financialStatus','sale','occurredAt','2026-10-10T12:00:00Z'),'excluded','Forged append',null,null,null);
  set constraints all immediate;
 exception when check_violation then failed:=sqlerrm='POS_IMPORT_BINDING';end;
 set constraints all deferred;perform pg_temp.c4_assert(failed,'owner append schedules deferred completeness check');
 perform pg_temp.c4_assert(pg_temp.c4_counts()=before_value,'owner append rolled back');
 content:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'||chr(10)
 ||'C4-Owner-A,z,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||chr(10)
 ||'C4-Owner-B,z,Repeated wine,1,glass,sale,2026-10-10T12:00:00Z'||chr(10);
 source:=stock_internal.pos_import_parse(content);review:=(source->0)||jsonb_build_object('disposition','excluded','reason','Forged short review','packageId',null,'quantityMl',null);
 cmd:=pg_temp.c4_command(content,jsonb_build_array(review));op:=gen_random_uuid();batch:=gen_random_uuid();key_value:=gen_random_uuid();at_time:=clock_timestamp();
 g:=stock_internal.lock_physical_scope(current_setting('test.c4.tenant')::uuid,current_setting('test.c4.venue')::uuid,'pos');
 payload:=stock_internal.command_payload(b.owner_tenant_id,b.venue_id,g.actor_id,cmd);
 result_value:=jsonb_build_object('version',1,'kind','pos_import','operationKey',key_value,'tenantId',b.owner_tenant_id,'venueId',b.venue_id,
 'actorId',g.actor_id,'batchId',batch,'sourceSha256',cmd->'contentSha256','reviewSha256',cmd->'reviewSha256','stockEffect','none','replayed',false,
 'rows',jsonb_build_array(jsonb_build_object('ordinal',1,'disposition','excluded','observationId',null)));
 failed:=false;begin
  perform stock_internal.save_physical_operation(op,b.owner_tenant_id,b.venue_id,key_value,g,'pos_import',payload,result_value,at_time);
  insert into public.pilot_pos_import_batches values(batch,b.owner_tenant_id,b.venue_id,g.actor_id,op,'synthetic-c4.csv','synthetic_csv_v1',1,
   'synthetic_fixture_owned',content,decode(cmd->>'contentSha256','hex'),decode(cmd->>'reviewSha256','hex'),1,at_time);
  insert into public.pilot_pos_import_rows values(gen_random_uuid(),batch,b.owner_tenant_id,b.venue_id,1,'C4-Owner-A','z',source->0,'excluded','Forged short review',null,null,null);
  set constraints all immediate;
 exception when check_violation then failed:=sqlerrm='POS_IMPORT_COMPLETENESS';end;
 set constraints all deferred;perform pg_temp.c4_assert(failed,'parsed source cardinality cannot exceed review/stored cardinality');
 perform pg_temp.c4_assert(pg_temp.c4_counts()=before_value,'owner partial-source forgery rolled back');
 other_op:=pg_temp.c4_other_operation();failed:=false;
 begin
  insert into public.pilot_pos_import_batches values(gen_random_uuid(),b.owner_tenant_id,b.venue_id,g.actor_id,(other_op->>'id')::uuid,
   'synthetic-c4.csv','synthetic_csv_v1',1,'synthetic_fixture_owned',content,decode(cmd->>'contentSha256','hex'),decode(cmd->>'reviewSha256','hex'),2,at_time);
  set constraints all immediate;
 exception when check_violation then failed:=sqlerrm='POS_IMPORT_PARENT_REQUIRED';end;
 set constraints all deferred;perform pg_temp.c4_assert(failed,'lineage parent must be pos_import operation');
 perform pg_temp.c4_assert(pg_temp.c4_counts()=before_value,'wrong-kind parent forgery rolled back');
end $$;
set local role anon;
do $$declare denied boolean:=false;begin
 begin perform public.pilot_commit_pos_import(null,null,null,'{}');exception when insufficient_privilege then denied:=true;end;
 perform pg_temp.c4_assert(denied,'anon execute denied');end $$;
reset role;
set local role service_role;
do $$declare denied boolean:=false;begin
 begin perform public.pilot_commit_pos_import(null,null,null,'{}');exception when insufficient_privilege then denied:=true;end;
 perform pg_temp.c4_assert(denied,'service role execute denied');end $$;
reset role;
reset role;
-- Fixed inventory: a missing scenario/zero loop iteration fails, never skips.
select ok(coalesce(bool_and(actual.passed),false) and count(actual.label)>=expected.minimum,expected.label)
from (values
 (1,'prepared same-actor prior service operation',1),
 (2,'prepared actor no longer has service capability',1),
 (3,'POS authority cannot replay another operation kind receipt',1),
 (4,'foreign package refused',1),
 (5,'atomic rollback after accepted earlier rows',1),
 (6,'complete atomic receipt',1),
 (7,'every reviewed disposition retained',1),
 (8,'sale/refund/void leave inventory untouched',1),
 (9,'three accepted commercial observations',1),
 (10,'lost ack replays complete original row IDs',1),
 (11,'exact replay adds nothing',1),
 (12,'same key changed body conflicts',1),
 (13,'reordered file retains every source row',1),
 (14,'stable external identity independent of batch/file order',1),
 (15,'duplicate batches have no inventory effects',1),
 (16,'excluded source contradiction conflicts across batches',1),
 (17,'invalid source contradiction conflicts across batches',1),
 (18,'initially excluded source cannot change before later acceptance',1),
 (19,'direct malformed UTC source refused',1),
 (20,'forged source digest denied',1),
 (21,'forged parsed rows denied even with valid review digest',1),
 (22,'existing event changed interpretation conflicts across batches',1),
 (23,'foreign venue refused',1),
 (24,'personal/null context refused',1),
 (25,'revoked authority checked before exact replay',1),
 (26,'raw file column denied even to importer',1),
 (27,'raw row column denied even to importer',1),
 (28,'all negative and duplicate cases preserve stock',1),
 (29,'exact RPC ACL',1),
 (30,'authenticated lineage insert denied',1),
 (31,'owner append schedules deferred completeness check',1),
 (32,'owner append rolled back',1),
 (33,'parsed source cardinality cannot exceed review/stored cardinality',1),
 (34,'owner partial-source forgery rolled back',1),
 (35,'lineage parent must be pos_import operation',1),
 (36,'wrong-kind parent forgery rolled back',1),
 (37,'anon execute denied',1),
 (38,'service role execute denied',1)) expected(ordinal,label,minimum)
left join pg_temp.c4_checks actual on actual.label=expected.label
group by expected.ordinal,expected.label,expected.minimum order by expected.ordinal;
select * from finish();
rollback;
