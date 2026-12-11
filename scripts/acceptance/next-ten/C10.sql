-- SOURCE ONLY. Root runs on manifest-verified synthetic target, owner SQL with
-- authenticated claims. Root must register/inject terroir.c10.fixture JSON:
-- actorUserId,actorId,tenantId,venueId,operationKey,selector,sessionId,
-- unselectedBottleId,unselectedLotId,unselectedLocationId,closedBottleId,
-- otherAuthUserId,unsupportedSelector,unpreparedSelector,foreignSelector,
-- splitSessionIds(two or more actual distinct sessions),manyLotId,wrongAccountId.
-- selector includes an open bottle and at least TWO sealed pairs; wrongAccountId
-- is a real same-tenant package account at another place. All probe FKs must pass.
-- Main exact session is committed but UNRECONCILED. Unselected rows exist and
-- are same-scope eligible identities absent from that selector. Closed/foreign/
-- unprepared/oversized fixtures are actual seeded rows, never invented UUIDs.
-- Real Auth/PostgREST and controlled races remain separate required executions.
begin;
create function pg_temp.c10_fixture() returns jsonb language sql stable as $$
 select nullif(current_setting('terroir.c10.fixture',true),'')::jsonb
$$;
-- Every mutation probe rolls back its own subtransaction, even if unexpectedly
-- accepted. Only the targeted23514 counts as rejection; other failures surface.
create function pg_temp.c10_reject(p_sql text,p_constraint text) returns boolean language plpgsql as $$begin
 if p_constraint not in('pilot_count_exact_bottle_integrity','pilot_count_exact_lot_integrity','pilot_count_exact_reconciliation_integrity') then raise exception 'C10_BAD_PROBE';end if;
 begin
 execute p_sql;execute format('set constraints public.%I immediate',p_constraint);
 raise exception using errcode='P0002',message='C10_PROBE_ROLLBACK';
 exception when check_violation then if sqlerrm='PHYSICAL_EXACT_COUNT_BINDING' then return true;else raise;end if;
 when no_data_found then if sqlerrm='C10_PROBE_ROLLBACK' then return false;else raise;end if;
 end;
end $$;
create function pg_temp.c10_capture_probe() returns boolean language plpgsql as $$
declare f jsonb:=pg_temp.c10_fixture();r public.pilot_count_exact_selectors%rowtype;good boolean;
begin
 begin
 insert into public.pilot_count_exact_selectors(session_id,owner_tenant_id,operation_id,auth_user_id,captured_actor_id,venue_id,selector,
 captured_at,bottle_snapshots,lot_snapshots,display,lot_account_bindings)
 values(gen_random_uuid(),(f->>'tenantId')::uuid,gen_random_uuid(),auth.uid(),(f->>'actorId')::uuid,(f->>'venueId')::uuid,f->'selector',
 '2099-01-01T00:00:00Z','[{"status":"forged"}]','[]','{"bottles":[],"lots":[]}','[{"accountId":"forged"}]') returning * into r;
 good:=r.captured_at<=clock_timestamp() and r.captured_at>'2026-01-01T00:00:00Z'::timestamptz
 and r.auth_user_id=auth.uid() and r.captured_actor_id=(f->>'actorId')::uuid
 and r.bottle_snapshots is not distinct from (select coalesce(jsonb_agg(stock_internal.bottle_state(b) order by b.id),'[]')
 from public.physical_bottles b where b.id in(select v::uuid from jsonb_array_elements_text(f->'selector'->'bottleIds') v))
 and r.lot_account_bindings is not distinct from (select coalesce(jsonb_agg(jsonb_build_object('lotId',snap->'lotId','custodyLocationId',snap->'custodyLocationId','accountId',a.id,'unitKind','package') order by snap->>'lotId',snap->>'custodyLocationId'),'[]') from jsonb_array_elements(r.lot_snapshots) snap join public.stock_accounts a on a.owner_tenant_id=r.owner_tenant_id and a.custody_location_id=(snap->>'custodyLocationId')::uuid and a.kind='available_sealed' and a.unit_kind='package')
 and not exists(select 1 from jsonb_array_elements(r.display->'bottles') d join public.physical_bottles b on b.id=(d->>'bottleId')::uuid
 join public.custody_locations cl on cl.id=b.custody_location_id join public.stock_lots l on l.id=b.lot_id
 join public.receipt_line_dispositions rd on rd.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=rd.receipt_line_id
 where d->>'locationLabel' is distinct from cl.name or d->>'wineName' is distinct from rl.identity_snapshot->>'wine_name');
 raise exception using errcode='P0002',message='C10_CAPTURE_ROLLBACK';
 exception when no_data_found then if sqlerrm='C10_CAPTURE_ROLLBACK' then return good;else raise;end if;end;
end $$;
-- Fresh complete graphs with all normal triggers/FKs enabled. No UPDATE of
-- immutable rows, no trigger disabling, and each result rolls back the graph.
create function pg_temp.c10_graph_probe(mode text) returns boolean language plpgsql as $$
declare f jsonb:=pg_temp.c10_fixture();g public.scope_grants%rowtype;x public.pilot_count_exact_selectors%rowtype;
 sid uuid:=gen_random_uuid();op uuid:=gen_random_uuid();k uuid:=gen_random_uuid();selector jsonb;p jsonb;r jsonb;c jsonb;e jsonb;snap jsonb;
 count_op uuid:=gen_random_uuid();count_key uuid:=gen_random_uuid();event uuid;movement uuid;receipt uuid;ordinal integer:=0;at_time timestamptz;results jsonb:='[]';good boolean;
begin
 if mode not in('clean','bottle_key','lot_key','wrong_account','missing_bottle','missing_lot','begin_envelope','count_envelope','partial_count','wrong_reconciliation','unsorted_count') then raise exception 'C10_BAD_PROBE';end if;
 begin
 g:=stock_internal.lock_exact_count_scope((f->>'tenantId')::uuid,(f->>'venueId')::uuid);
 selector:=f->'selector';
 if mode in('count_envelope','partial_count','wrong_reconciliation','unsorted_count') then selector:=jsonb_build_object('version',2,'bottleIds','[]'::jsonb,'lotLocations',selector->'lotLocations');end if;
 insert into public.pilot_count_exact_selectors(session_id,owner_tenant_id,operation_id,auth_user_id,captured_actor_id,venue_id,selector)
 values(sid,(f->>'tenantId')::uuid,op,auth.uid(),g.actor_id,(f->>'venueId')::uuid,selector) returning * into x;
 p:=stock_internal.command_payload(x.owner_tenant_id,x.venue_id,g.actor_id,selector);
 if mode='begin_envelope' then p:=p||jsonb_build_array(jsonb_build_object('extra',true));end if;
 r:=jsonb_build_object('version',2,'kind','count_session','operationKey',k,'sessionId',sid,'cutoff',to_char(x.captured_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'scope',jsonb_build_object('actorId',g.actor_id,'tenantId',x.owner_tenant_id,'venueId',x.venue_id),'bottles',x.bottle_snapshots,'lots',x.lot_snapshots,'display',x.display,'selector',selector,'replayed',false);
 perform stock_internal.save_physical_operation(op,x.owner_tenant_id,x.venue_id,k,g,'count_session',p,r,x.captured_at);
 insert into public.pilot_count_sessions values(sid,x.owner_tenant_id,x.venue_id,g.actor_id,op,x.captured_at);
 insert into public.pilot_count_bottle_snapshots select sid,case when mode='bottle_key' and n=1 then (f->>'unselectedBottleId')::uuid else (v->>'bottleId')::uuid end,x.owner_tenant_id,v
 from jsonb_array_elements(x.bottle_snapshots) with ordinality b(v,n) where mode<>'missing_bottle' or n<>1;
 insert into public.pilot_count_lot_snapshots(session_id,lot_id,owner_tenant_id,custody_location_id,account_id,snapshot)
 select sid,(v->>'lotId')::uuid,x.owner_tenant_id,case when mode='lot_key' and n=1 then (f->>'unselectedLocationId')::uuid else (v->>'custodyLocationId')::uuid end,
 case when mode='wrong_account' and n=1 then (f->>'wrongAccountId')::uuid else (a->>'accountId')::uuid end,v
 from jsonb_array_elements(x.lot_snapshots) with ordinality b(v,n) join jsonb_array_elements(x.lot_account_bindings) a on a->'lotId'=v->'lotId' and a->'custodyLocationId'=v->'custodyLocationId' where mode<>'missing_lot' or n<>1;
 set constraints public.pilot_count_exact_bottle_integrity,public.pilot_count_exact_lot_integrity,public.pilot_count_exact_selectors_integrity immediate;
 perform stock_internal.check_operation(op);
 if mode in('count_envelope','partial_count','wrong_reconciliation','unsorted_count') then
 c:=jsonb_build_object('version',2,'kind','physical_count','actorId',g.actor_id,'tenantId',x.owner_tenant_id,'venueId',x.venue_id,'operationKey',count_key,'sessionId',sid,'entries','[]'::jsonb,
 'sealedEntries',(select jsonb_agg(jsonb_build_object('lotId',v->'lotId','custodyLocationId',v->'custodyLocationId','expectedPostingVersion',v->'postingVersion','expectedPackages',v->'packageCount','targetPackages',v->'packageCount','note',null) order by v->>'lotId' desc,v->>'custodyLocationId' desc) from jsonb_array_elements(x.lot_snapshots) v));
 if mode='partial_count' then c:=jsonb_set(c,'{sealedEntries}',jsonb_build_array(c->'sealedEntries'->0));end if;
 if mode='unsorted_count' then
 r:=public.pilot_commit_count(x.owner_tenant_id,x.venue_id,count_key,c);
 good:=(select canonical_payload=stock_internal.command_payload(x.owner_tenant_id,x.venue_id,g.actor_id,c) from public.stock_operations where owner_tenant_id=x.owner_tenant_id and operation_key=count_key)
 and jsonb_array_length(c->'sealedEntries')>=2 and c->'sealedEntries' is distinct from (select jsonb_agg(v order by v->>'lotId',v->>'custodyLocationId') from jsonb_array_elements(c->'sealedEntries') v)
 and public.pilot_commit_count(x.owner_tenant_id,x.venue_id,count_key,c)->'replayed'='true'::jsonb;
 else
 -- Identical zero-delta graph to the ordinary sealed writer; only outer element6
 -- differs. Sorted result ordinals intentionally coexist with original DESC input.
 at_time:=clock_timestamp();p:=stock_internal.command_payload(x.owner_tenant_id,x.venue_id,g.actor_id,c);if mode='count_envelope' then p:=p||jsonb_build_array(jsonb_build_object('extra',true));end if;
 for snap in select v from jsonb_array_elements(x.lot_snapshots) v where exists(select 1 from jsonb_array_elements(c->'sealedEntries') ce where ce->'lotId'=v->'lotId' and ce->'custodyLocationId'=v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId' loop
 results:=results||jsonb_build_array(jsonb_build_object('entryOrdinal',ordinal,'eventId',gen_random_uuid(),'lotId',snap->'lotId','custodyLocationId',snap->'custodyLocationId','packageCount',snap->'packageCount','postingVersion',snap->'postingVersion'));ordinal:=ordinal+1;end loop;
 r:=jsonb_build_object('version',2,'kind','physical_count','actorId',g.actor_id,'tenantId',x.owner_tenant_id,'venueId',x.venue_id,'operationKey',count_key,'sessionId',sid,'canonicalPayload',stock_internal.count_canonical(c),'entries','[]'::jsonb,'sealedEntries',results,'replayed',false);
 perform stock_internal.save_physical_operation(count_op,x.owner_tenant_id,x.venue_id,count_key,g,'physical_count',p,r,at_time);ordinal:=0;
 for snap in select v from jsonb_array_elements(x.lot_snapshots) v where exists(select 1 from jsonb_array_elements(c->'sealedEntries') ce where ce->'lotId'=v->'lotId' and ce->'custodyLocationId'=v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId' loop
 movement:=gen_random_uuid();event:=(results->ordinal->>'eventId')::uuid;
 select rc.id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts rc on rc.id=rl.receipt_id where l.id=(snap->>'lotId')::uuid;
 insert into public.stock_movements values(movement,x.owner_tenant_id,x.venue_id,count_op,receipt,'count',g.actor_id,g.id,g.scope_kind,at_time,'Sealed physical count',null,null);
 insert into public.physical_stock_events values(event,count_op,x.owner_tenant_id,x.venue_id,null,(snap->>'lotId')::uuid,(snap->>'custodyLocationId')::uuid,movement,'sealed_count',ordinal,g.actor_id,snap,jsonb_build_object('packageCount',snap->'packageCount','postingVersion',snap->'postingVersion'),x.captured_at,at_time,null);ordinal:=ordinal+1;end loop;
 insert into public.pilot_count_reconciliations values(case when mode='wrong_reconciliation' then (f->>'sessionId')::uuid else sid end,count_op,at_time);
 if mode in('count_envelope','partial_count') then perform stock_internal.check_operation_before_exact_slices(count_op);end if;
 set constraints public.pilot_count_exact_reconciliation_integrity immediate;
 perform stock_internal.check_operation(count_op);good:=false;
 end if;
 else good:=mode='clean';end if;
 raise exception using errcode='P0002',message='C10_GRAPH_ROLLBACK';
 exception when check_violation then
 if sqlerrm='PHYSICAL_EXACT_COUNT_BINDING' and mode in('bottle_key','lot_key','wrong_account','missing_bottle','missing_lot','begin_envelope','count_envelope','partial_count','wrong_reconciliation') then return true;else raise;end if;
 when no_data_found then if sqlerrm='C10_GRAPH_ROLLBACK' then return good;else raise;end if;end;
end $$;
select plan(40);
select ok(pg_temp.c10_fixture() ?& array['actorUserId','actorId','tenantId','venueId','operationKey','selector','sessionId','unselectedBottleId','unselectedLotId','unselectedLocationId','closedBottleId','otherAuthUserId','unsupportedSelector','unpreparedSelector','foreignSelector','splitSessionIds','manyLotId','wrongAccountId']
 and jsonb_array_length(pg_temp.c10_fixture()->'selector'->'bottleIds')>=1 and jsonb_array_length(pg_temp.c10_fixture()->'selector'->'lotLocations')>=2
 and auth.role()='authenticated' and auth.uid()=(pg_temp.c10_fixture()->>'actorUserId')::uuid,'actual registered fixture and exact authenticated claim context');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) role_name where has_table_privilege(role_name,'public.pilot_count_exact_selectors','SELECT,INSERT,UPDATE,DELETE')),'capture table has no API-role privilege');
select ok(not has_function_privilege('authenticated','stock_internal.capture_exact_count_selector()','EXECUTE')
 and not has_function_privilege('service_role','stock_internal.lock_exact_count_scope(uuid,uuid)','EXECUTE'),'internal capture and admission stay private');
select ok(stock_internal.exact_count_selector(pg_temp.c10_fixture()->'selector') is not distinct from pg_temp.c10_fixture()->'selector','canonical complete selector retained');
select throws_ok($q$select stock_internal.exact_count_selector('{"version":2,"bottleIds":[],"lotLocations":[]}')$q$,'22023','PHYSICAL_COMMAND_INVALID','empty selector rejected');
select throws_ok($q$select stock_internal.exact_count_selector('{"version":"2","bottleIds":[],"lotLocations":[]}')$q$,'22023','PHYSICAL_COMMAND_INVALID','string version rejected');
select throws_ok($q$select stock_internal.exact_count_selector('{"version":2,"bottleIds":[null],"lotLocations":[]}')$q$,'22023','PHYSICAL_COMMAND_INVALID','JSON-null target rejected');
select throws_ok($q$select stock_internal.exact_count_selector('{"version":2,"bottleIds":["00000000-0000-0000-0000-000000000001","00000000-0000-0000-0000-000000000001"],"lotLocations":[]}')$q$,'22023','PHYSICAL_COMMAND_INVALID','duplicate target rejected');
select throws_ok($q$select stock_internal.exact_count_selector('{"version":2,"bottleIds":[],"lotLocations":[],"lotIds":[]}')$q$,'22023','PHYSICAL_COMMAND_INVALID','legacy expansion field forbidden in v2');
select lives_ok($q$select stock_internal.exact_count_selector(jsonb_build_object('version',2,'bottleIds',(select jsonb_agg(('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid::text) from generate_series(1,100)n),'lotLocations','[]'::jsonb))$q$,'exactly100 targets fit');
select throws_ok($q$select stock_internal.exact_count_selector(jsonb_build_object('version',2,'bottleIds',(select jsonb_agg(('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid::text) from generate_series(1,101)n),'lotLocations','[]'::jsonb))$q$,'22023','PHYSICAL_COMMAND_INVALID','101 targets cannot silently expand one transaction');
create temp table c10_replay as select public.pilot_begin_count((pg_temp.c10_fixture()->>'tenantId')::uuid,(pg_temp.c10_fixture()->>'venueId')::uuid,
 (pg_temp.c10_fixture()->>'operationKey')::uuid,pg_temp.c10_fixture()->'selector') result;
select ok((select result->'selector' is not distinct from pg_temp.c10_fixture()->'selector' and result->>'sessionId'=pg_temp.c10_fixture()->>'sessionId'
 and result->'version'='2'::jsonb and result->'replayed'='true'::jsonb from c10_replay),'actual exact replay returns original session and full selector');
select ok(exists(select 1 from public.pilot_count_exact_selectors x join public.pilot_count_sessions s on s.id=x.session_id
 join public.stock_operations o on o.id=s.operation_id where x.session_id=(pg_temp.c10_fixture()->>'sessionId')::uuid
 and x.auth_user_id=auth.uid() and x.captured_actor_id=(pg_temp.c10_fixture()->>'actorId')::uuid
 and x.selector=pg_temp.c10_fixture()->'selector' and x.captured_at=s.cutoff and x.captured_at=o.committed_at
 and x.bottle_snapshots=o.result->'bottles' and x.lot_snapshots=o.result->'lots' and x.display=o.result->'display'),'trusted capture binds actual immutable parent/time/snapshots/display/account');
select ok(not exists(select 1 from public.stock_movements m join public.pilot_count_sessions s on s.operation_id=m.operation_id
 where s.id=(pg_temp.c10_fixture()->>'sessionId')::uuid) and not exists(select 1 from public.physical_stock_events e
 join public.pilot_count_sessions s on s.operation_id=e.operation_id where s.id=(pg_temp.c10_fixture()->>'sessionId')::uuid),'begin creates no movement or physical event');
select ok(pg_temp.c10_reject($q$insert into public.pilot_count_bottle_snapshots(session_id,bottle_id,owner_tenant_id,snapshot)
 select (pg_temp.c10_fixture()->>'sessionId')::uuid,b.id,b.owner_tenant_id,stock_internal.bottle_state(b) from public.physical_bottles b
 where b.id=(pg_temp.c10_fixture()->>'unselectedBottleId')::uuid$q$,'pilot_count_exact_bottle_integrity'),'later unselected bottle INSERT cannot expand cutoff');
select ok(pg_temp.c10_reject($q$insert into public.pilot_count_lot_snapshots(session_id,lot_id,owner_tenant_id,custody_location_id,account_id,snapshot)
 select (pg_temp.c10_fixture()->>'sessionId')::uuid,sb.lot_id,sb.owner_tenant_id,a.custody_location_id,a.id,
 jsonb_build_object('lotId',sb.lot_id,'custodyLocationId',a.custody_location_id,'packageCount',sb.quantity,'postingVersion',sb.posting_version)
 from public.stock_balances sb join public.stock_accounts a on a.id=sb.account_id where sb.lot_id=(pg_temp.c10_fixture()->>'unselectedLotId')::uuid
 and a.custody_location_id=(pg_temp.c10_fixture()->>'unselectedLocationId')::uuid and a.kind='available_sealed'$q$,'pilot_count_exact_lot_integrity'),'later unselected lot/place INSERT cannot expand cutoff');
select ok(pg_temp.c10_reject($q$do $probe$declare b public.stock_operations%rowtype;f jsonb:=pg_temp.c10_fixture();c jsonb;p jsonb;r jsonb;k uuid:=gen_random_uuid();op uuid:=gen_random_uuid();at_time timestamptz:=clock_timestamp();begin
 select o.* into b from public.stock_operations o join public.pilot_count_sessions s on s.operation_id=o.id where s.id=(f->>'sessionId')::uuid;
 c:=jsonb_build_object('version',2,'kind','physical_count','actorId',b.actor_id,'tenantId',b.owner_tenant_id,'venueId',b.venue_id,'operationKey',k,'sessionId',f->>'sessionId','entries','[]'::jsonb,'sealedEntries','[]'::jsonb);
 p:=stock_internal.command_payload(b.owner_tenant_id,b.venue_id,b.actor_id,c);
 r:=jsonb_build_object('version',2,'kind','physical_count','actorId',b.actor_id,'tenantId',b.owner_tenant_id,'venueId',b.venue_id,'operationKey',k,'sessionId',f->>'sessionId','canonicalPayload',stock_internal.count_canonical(c),'entries','[]'::jsonb,'sealedEntries','[]'::jsonb,'replayed',false);
 insert into public.stock_operations values(op,b.owner_tenant_id,b.venue_id,k,b.actor_id,b.grant_id,b.grant_scope_kind,'physical_count',1,p,pg_catalog.sha256(pg_catalog.convert_to(p::text,'UTF8')),r,at_time);
 insert into public.pilot_count_reconciliations values((f->>'sessionId')::uuid,op,at_time);
 end $probe$;$q$,'pilot_count_exact_reconciliation_integrity'),'self-consistent empty count/reconciliation cannot consume an exact session');
select ok(pg_temp.c10_capture_probe(),'capture regenerates actual snapshot/source labels/account/server time instead of trusting caller fields');
select throws_ok(format($q$insert into public.pilot_count_exact_selectors(session_id,owner_tenant_id,operation_id,auth_user_id,captured_actor_id,venue_id,selector)
 values(gen_random_uuid(),%L::uuid,gen_random_uuid(),%L::uuid,%L::uuid,%L::uuid,%L::jsonb)$q$,
 pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'otherAuthUserId',pg_temp.c10_fixture()->>'actorId',pg_temp.c10_fixture()->>'venueId',pg_temp.c10_fixture()->'selector'),
 '42501','PHYSICAL_PERMISSION_DENIED','capture refuses another account binding');
select throws_ok(format($q$select public.pilot_begin_count(%L::uuid,%L::uuid,gen_random_uuid(),%L::jsonb)$q$,
 pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'venueId',jsonb_build_object('version',2,'bottleIds',jsonb_build_array(pg_temp.c10_fixture()->>'closedBottleId'),'lotLocations','[]'::jsonb)),
 '22023','PHYSICAL_IDENTITY_MISMATCH','closed actual bottle cannot be captured as open');
select throws_ok(format($q$select public.pilot_begin_count(%L::uuid,%L::uuid,gen_random_uuid(),%L::jsonb)$q$,
 pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'venueId',pg_temp.c10_fixture()->'unsupportedSelector'),
 '22023','PHYSICAL_IDENTITY_MISMATCH','place above1000 packages stays unsupported');
select throws_ok(format($q$select public.pilot_begin_count(%L::uuid,%L::uuid,gen_random_uuid(),%L::jsonb)$q$,
 pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'venueId',pg_temp.c10_fixture()->'unpreparedSelector'),
 '22023','PHYSICAL_IDENTITY_MISMATCH','unprepared stock cannot become a hidden cutoff target');
select throws_ok(format($q$select public.pilot_begin_count(%L::uuid,%L::uuid,gen_random_uuid(),%L::jsonb)$q$,
 pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'venueId',pg_temp.c10_fixture()->'foreignSelector'),
 '22023','PHYSICAL_IDENTITY_MISMATCH','foreign exact identity does not expand selection');
select ok((select count(distinct session_id)>=2 from public.pilot_count_exact_selectors where session_id in(select v::uuid from jsonb_array_elements_text(pg_temp.c10_fixture()->'splitSessionIds')v))
 and (select count(*)=101 and count(distinct (snap.lot_id,snap.custody_location_id))=101 from public.pilot_count_lot_snapshots snap
 where snap.lot_id=(pg_temp.c10_fixture()->>'manyLotId')::uuid and snap.session_id in(select v::uuid from jsonb_array_elements_text(pg_temp.c10_fixture()->'splitSessionIds')v)),
 'same lot101 places uses distinct exact sessions and101 unique pairs');
select ok(not exists(select 1 from public.pilot_count_reconciliations where session_id=(pg_temp.c10_fixture()->>'sessionId')::uuid),'rejected owner-DML probes preserve unreconciled original session');
select ok(pg_temp.c10_graph_probe('clean'),'fresh complete normal graph passes enabled deferred checks');
select ok(pg_temp.c10_graph_probe('bottle_key'),'A JSON under B relational key fails specifically23514 PHYSICAL_EXACT_COUNT_BINDING');
select ok(pg_temp.c10_graph_probe('lot_key'),'captured pair JSON under another actual place key fails exact binding');
select ok(pg_temp.c10_graph_probe('missing_bottle'),'missing actual bottle row fails complete tuple bijection');
select ok(pg_temp.c10_graph_probe('missing_lot'),'missing actual lot row fails complete tuple bijection');
select ok(pg_temp.c10_graph_probe('partial_count'),'nonempty partial count graph cannot reconcile full exact cutoff');
select ok(pg_temp.c10_graph_probe('wrong_reconciliation'),'otherwise valid count graph cannot reconcile a different exact session');
select ok(pg_temp.c10_graph_probe('wrong_account'),'same-tenant valid package account Q cannot replace captured account P');
select ok(pg_temp.c10_graph_probe('begin_envelope'),'six-element correctly hashed begin envelope fails exact binding');
select ok(pg_temp.c10_graph_probe('count_envelope'),'otherwise valid zero-delta count graph with sixth outer element fails exact binding');
select ok(pg_temp.c10_graph_probe('unsorted_count'),'ordinary valid unsorted count stores original order and identical replay succeeds');
select ok(not exists(select 1 from c10_replay where result::text like '%accountId%' or result ? 'lot_account_bindings'),'public acknowledgement never discloses captured account IDs');
select throws_ok(format($q$update public.pilot_count_exact_selectors set lot_account_bindings='[]' where session_id=%L::uuid$q$,pg_temp.c10_fixture()->>'sessionId'),
 '23514','STOCK_HISTORY_IMMUTABLE','captured account bindings cannot be updated');
select throws_ok(format($q$delete from public.pilot_count_exact_selectors where session_id=%L::uuid$q$,pg_temp.c10_fixture()->>'sessionId'),
 '23514','STOCK_HISTORY_IMMUTABLE','captured account bindings cannot be deleted');
select throws_ok(format($q$select public.pilot_begin_count(%L::uuid,%L::uuid,%L::uuid,%L::jsonb)$q$,pg_temp.c10_fixture()->>'tenantId',pg_temp.c10_fixture()->>'venueId',pg_temp.c10_fixture()->>'operationKey',jsonb_set(pg_temp.c10_fixture()->'selector','{lotLocations}',(pg_temp.c10_fixture()->'selector'->'lotLocations')-0)),
 '23505','PHYSICAL_OPERATION_CONFLICT','changed exact selector cannot replay the old operation identity');
select * from finish();
rollback;
