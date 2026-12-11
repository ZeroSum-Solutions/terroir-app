create table public.pilot_count_sessions (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid,actor_ref uuid not null references public.actors(id) on delete restrict,
 operation_id uuid not null unique,cutoff timestamptz not null,
 unique(id,owner_tenant_id),foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create index pilot_count_sessions_scope_idx on public.pilot_count_sessions(owner_tenant_id,venue_id,id);
create index pilot_count_sessions_actor_idx on public.pilot_count_sessions(actor_ref);
create table public.pilot_count_bottle_snapshots (
 session_id uuid not null,bottle_id uuid not null,owner_tenant_id uuid not null,snapshot jsonb not null,
 primary key(session_id,bottle_id),foreign key(session_id,owner_tenant_id) references public.pilot_count_sessions(id,owner_tenant_id) on delete restrict,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict
);
create index pilot_count_bottle_snapshots_bottle_idx on public.pilot_count_bottle_snapshots(bottle_id,owner_tenant_id);
create table public.pilot_count_lot_snapshots (
 session_id uuid not null,lot_id uuid not null,owner_tenant_id uuid not null,custody_location_id uuid not null,
 account_id uuid not null,unit_kind text not null default 'package' check(unit_kind='package'),snapshot jsonb not null,primary key(session_id,lot_id,custody_location_id),
 foreign key(session_id,owner_tenant_id) references public.pilot_count_sessions(id,owner_tenant_id) on delete restrict,
 foreign key(lot_id,owner_tenant_id) references public.stock_lots(id,owner_tenant_id) on delete restrict,
 foreign key(custody_location_id,owner_tenant_id) references public.custody_locations(id,tenant_id) on delete restrict,
 foreign key(account_id,owner_tenant_id,unit_kind) references public.stock_accounts(id,owner_tenant_id,unit_kind) on delete restrict
);
create index pilot_count_lot_snapshots_lot_idx on public.pilot_count_lot_snapshots(lot_id,owner_tenant_id);
create index pilot_count_lot_snapshots_location_idx on public.pilot_count_lot_snapshots(custody_location_id,owner_tenant_id);
create index pilot_count_lot_snapshots_account_idx on public.pilot_count_lot_snapshots(account_id,owner_tenant_id,unit_kind);
create table public.pilot_count_reconciliations (
 session_id uuid primary key references public.pilot_count_sessions(id) on delete restrict,
 operation_id uuid not null unique references public.stock_operations(id) on delete restrict,
 observed_at timestamptz not null
);
create trigger pilot_count_sessions_immutable before update or delete on public.pilot_count_sessions for each row execute function stock_internal.immutable_history();
create trigger pilot_count_bottle_snapshots_immutable before update or delete on public.pilot_count_bottle_snapshots for each row execute function stock_internal.immutable_history();
create trigger pilot_count_lot_snapshots_immutable before update or delete on public.pilot_count_lot_snapshots for each row execute function stock_internal.immutable_history();
create trigger pilot_count_reconciliations_immutable before update or delete on public.pilot_count_reconciliations for each row execute function stock_internal.immutable_history();

create function public.pilot_begin_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype; payload jsonb; result_value jsonb; session uuid:=gen_random_uuid(); op uuid:=gen_random_uuid();
 at_time timestamptz; b public.physical_bottles%rowtype; r record; bottles jsonb:='[]'; lots jsonb:='[]'; display_bottles jsonb:='[]'; display_lots jsonb:='[]';
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'count');
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command->'version' is distinct from '1'::jsonb
 or jsonb_typeof(p_command->'bottleIds') is distinct from 'array'
 or (p_command ? 'lotIds' and jsonb_typeof(p_command->'lotIds') is distinct from 'array')
 or exists(select 1 from jsonb_object_keys(p_command) k where k not in ('version','bottleIds','lotIds'))
 or jsonb_array_length(p_command->'bottleIds')+jsonb_array_length(coalesce(p_command->'lotIds','[]')) not between 1 and 100
 or exists(select 1 from jsonb_array_elements(p_command->'bottleIds'||coalesce(p_command->'lotIds','[]')) x where jsonb_typeof(x) is distinct from 'string')
 or (select count(distinct x::uuid) from jsonb_array_elements_text(p_command->'bottleIds') x)<>jsonb_array_length(p_command->'bottleIds')
 or (select count(distinct x::uuid) from jsonb_array_elements_text(coalesce(p_command->'lotIds','[]')) x)<>jsonb_array_length(coalesce(p_command->'lotIds','[]')) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload); if result_value is not null then return result_value; end if;
 -- Scope locks serialize writers; complete sorted lot set precedes bottle locks.
 perform 1 from public.stock_lots l where l.owner_tenant_id=p_tenant_id and l.id in(select pb.lot_id from public.physical_bottles pb where pb.owner_tenant_id=p_tenant_id and pb.id in
 (select x::uuid from jsonb_array_elements_text(p_command->'bottleIds') x) union select x::uuid from jsonb_array_elements_text(coalesce(p_command->'lotIds','[]')) x)
 order by l.id for update;
 at_time:=clock_timestamp();
 for b in select * from public.physical_bottles where id in(select x::uuid from jsonb_array_elements_text(p_command->'bottleIds') x)
 and owner_tenant_id=p_tenant_id and venue_id is not distinct from p_venue_id and not retired and status='open' order by id for update loop
 bottles:=bottles||jsonb_build_array(stock_internal.bottle_state(b));
 select c.name,rl.identity_snapshot->>'wine_name' wine_name into r from public.custody_locations c
 join public.stock_lots l on l.id=b.lot_id join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where c.id=b.custody_location_id;
 display_bottles:=display_bottles||jsonb_build_array(jsonb_build_object('bottleId',b.id,'locationLabel',r.name,'wineName',r.wine_name)); end loop;
 if jsonb_array_length(bottles)<>jsonb_array_length(p_command->'bottleIds') then raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH'; end if;
 for r in select l.id lot_id,a.custody_location_id,sb.quantity,sb.posting_version,a.id account_id,c.name,rl.identity_snapshot
 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts rc on rc.id=rl.receipt_id
 join public.stock_balances sb on sb.lot_id=l.id join public.stock_accounts a on a.id=sb.account_id
 join public.custody_locations c on c.id=a.custody_location_id where l.id in
 (select x::uuid from jsonb_array_elements_text(coalesce(p_command->'lotIds','[]')) x)
 and l.owner_tenant_id=p_tenant_id and rc.venue_id is not distinct from p_venue_id and a.kind='available_sealed'
 and exists(select 1 from public.physical_bottles pb where pb.lot_id=l.id) order by l.id,a.custody_location_id loop
 result_value:=jsonb_build_object('lotId',r.lot_id,'custodyLocationId',r.custody_location_id,'packageCount',r.quantity,
 'postingVersion',r.posting_version);
 lots:=lots||jsonb_build_array(result_value);
 display_lots:=display_lots||jsonb_build_array(jsonb_build_object('lotId',r.lot_id,'custodyLocationId',r.custody_location_id,
 'locationLabel',r.name,'wineName',r.identity_snapshot->>'wine_name')); end loop;
 if (select count(distinct x->>'lotId') from jsonb_array_elements(lots) x)<>jsonb_array_length(coalesce(p_command->'lotIds','[]'))
 or jsonb_array_length(lots)+jsonb_array_length(bottles)>100 then raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH'; end if;
 result_value:=jsonb_build_object('version',1,'kind','count_session','operationKey',p_operation_key,'sessionId',session,
 'cutoff',to_char(at_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'scope',jsonb_build_object('actorId',g.actor_id,'tenantId',p_tenant_id,'venueId',p_venue_id),'bottles',bottles,'lots',lots,
 'display',jsonb_build_object('bottles',display_bottles,'lots',display_lots),'replayed',false);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'count_session',payload,result_value,at_time);
 insert into public.pilot_count_sessions values(session,p_tenant_id,p_venue_id,g.actor_id,op,at_time);
 insert into public.pilot_count_bottle_snapshots select session,(x->>'bottleId')::uuid,p_tenant_id,x from jsonb_array_elements(bottles) x;
 insert into public.pilot_count_lot_snapshots(session_id,lot_id,owner_tenant_id,custody_location_id,account_id,snapshot)
 select session,(x->>'lotId')::uuid,p_tenant_id,(x->>'custodyLocationId')::uuid,a.id,x from jsonb_array_elements(lots) x
 join public.stock_accounts a on a.owner_tenant_id=p_tenant_id and a.kind='available_sealed' and a.custody_location_id=(x->>'custodyLocationId')::uuid;
 return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;
create function stock_internal.count_canonical(p_command jsonb) returns text language plpgsql immutable set search_path='' as $$
declare entries text; sealed text; base text;
begin
 select coalesce(string_agg(stock_internal.compact_fields(x,array['bottleId','lotId','wineId','capturedCapacityMl','expectedVersion',
 'expectedRemainingMl','expectedStatus','targetRemainingMl','note']),',' order by x->>'bottleId'),'') into entries from jsonb_array_elements(p_command->'entries') x;
 if p_command->'version'='1'::jsonb then
 base:=stock_internal.compact_fields(p_command,array['version','kind','actorId','tenantId','venueId','operationKey']);
 return left(base,length(base)-1)||',"entries":['||entries||']}'; end if;
 select coalesce(string_agg(stock_internal.compact_fields(x,array['lotId','custodyLocationId','expectedPostingVersion','expectedPackages','targetPackages','note']),',' order by x->>'lotId',x->>'custodyLocationId'),'')
 into sealed from jsonb_array_elements(p_command->'sealedEntries') x;
 base:=stock_internal.compact_fields(p_command,array['version','kind','actorId','tenantId','venueId','operationKey','sessionId']);
 return left(base,length(base)-1)||',"entries":['||entries||'],"sealedEntries":['||sealed||']}';
end $$;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype; session public.pilot_count_sessions%rowtype; payload jsonb; result_value jsonb;
 op uuid:=gen_random_uuid(); at_time timestamptz:=clock_timestamp(); e jsonb; b public.physical_bottles%rowtype;
 old_b public.physical_bottles%rowtype; snapshot jsonb; event uuid; movement uuid; ordinal integer:=0; entries jsonb:='[]'; sealed_results jsonb:='[]';
 receipt uuid; opened uuid; boundary uuid; delta bigint; account uuid; balance public.stock_balances%rowtype;
 location uuid; lot public.stock_lots%rowtype; max_ordinal integer; n integer; kind_version integer; allowed text[];
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'count');at_time:=clock_timestamp();kind_version:=(p_command->>'version')::integer;
 allowed:=array['version','kind','actorId','tenantId','venueId','operationKey','sessionId','entries']||case when kind_version=2 then array['sealedEntries'] else array[]::text[] end;
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or kind_version not in(1,2)
 or p_command->>'kind' is distinct from 'physical_count' or jsonb_typeof(p_command->'entries') is distinct from 'array'
 or (kind_version=2 and jsonb_typeof(p_command->'sealedEntries') is distinct from 'array')
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(allowed)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(allowed))
 or jsonb_array_length(p_command->'entries')+jsonb_array_length(coalesce(p_command->'sealedEntries','[]')) not between 1 and 100
 or exists(select 1 from unnest(array['operationKey','actorId','tenantId','sessionId']) k where jsonb_typeof(p_command->k) is distinct from 'string')
 or (p_venue_id is not null and jsonb_typeof(p_command->'venueId') is distinct from 'string')
 or (p_venue_id is null and p_command->'venueId' is distinct from 'null'::jsonb)
 or (p_command->>'operationKey')::uuid<>p_operation_key or (p_command->>'actorId')::uuid<>g.actor_id
 or (p_command->>'tenantId')::uuid<>p_tenant_id or (p_command->>'venueId')::uuid is distinct from p_venue_id
 or (select count(distinct (x->>'bottleId')::uuid) from jsonb_array_elements(p_command->'entries') x)<>jsonb_array_length(p_command->'entries')
 or (select count(distinct ((x->>'lotId')::uuid,(x->>'custodyLocationId')::uuid)) from jsonb_array_elements(coalesce(p_command->'sealedEntries','[]')) x)<>jsonb_array_length(coalesce(p_command->'sealedEntries','[]')) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload); if result_value is not null then return result_value; end if;
 select * into session from public.pilot_count_sessions where id=(p_command->>'sessionId')::uuid and owner_tenant_id=p_tenant_id
 and venue_id is not distinct from p_venue_id and actor_ref=g.actor_id for update;
 if not found or exists(select 1 from public.pilot_count_reconciliations where session_id=session.id) then
 raise exception using errcode='40001',message='PHYSICAL_COUNT_STALE_CUTOFF'; end if;
 if (select count(*) from public.pilot_count_bottle_snapshots where session_id=session.id)<>jsonb_array_length(p_command->'entries')
 or (select count(*) from public.pilot_count_lot_snapshots where session_id=session.id)<>jsonb_array_length(coalesce(p_command->'sealedEntries','[]')) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 perform 1 from public.stock_lots l where l.owner_tenant_id=p_tenant_id and l.id in
 (select pb.lot_id from public.physical_bottles pb join public.pilot_count_bottle_snapshots cs on cs.bottle_id=pb.id
 where cs.session_id=session.id and cs.owner_tenant_id=p_tenant_id
 union select cs.lot_id from public.pilot_count_lot_snapshots cs where cs.session_id=session.id and cs.owner_tenant_id=p_tenant_id)
 order by l.id for update;
 -- Validate all entries before any effect. Transaction rollback also protects later constraints.
 for e in select x from jsonb_array_elements(p_command->'entries') x order by x->>'bottleId' loop
 if (select count(*) from jsonb_object_keys(e))<>9 or exists(select 1 from jsonb_object_keys(e) k where k not in
 ('bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','targetRemainingMl','note'))
 or exists(select 1 from unnest(array['bottleId','lotId','wineId']) k where jsonb_typeof(e->k) is distinct from 'string')
 or exists(select 1 from unnest(array['capturedCapacityMl','expectedVersion','expectedRemainingMl','targetRemainingMl']) k
 where jsonb_typeof(e->k) is distinct from 'number' or (e->>k)!~'^(0|[1-9][0-9]*)$')
 or (e->'note'<>'null'::jsonb and (jsonb_typeof(e->'note') is distinct from 'string' or char_length(e->>'note')>500)) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 select s.snapshot into snapshot from public.pilot_count_bottle_snapshots s where s.session_id=session.id and s.bottle_id=(e->>'bottleId')::uuid;
 select * into b from public.physical_bottles where id=(e->>'bottleId')::uuid and owner_tenant_id=p_tenant_id
 and venue_id is not distinct from p_venue_id and not retired for update;
 if not found or snapshot is null or snapshot<>stock_internal.bottle_state(b) or b.status<>'open'
 or b.lot_id<>(e->>'lotId')::uuid or b.wine_id<>(e->>'wineId')::uuid or b.captured_capacity_ml<>(e->>'capturedCapacityMl')::integer
 or b.state_version<>(e->>'expectedVersion')::bigint or b.remaining_ml<>(e->>'expectedRemainingMl')::integer or e->>'expectedStatus'<>'open' then
 raise exception using errcode='40001',message='PHYSICAL_COUNT_STALE_CUTOFF'; end if;
 if (e->>'targetRemainingMl')::bigint>b.captured_capacity_ml then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 end loop;
 for e in select x from jsonb_array_elements(coalesce(p_command->'sealedEntries','[]')) x order by x->>'lotId',x->>'custodyLocationId' loop
 if (select count(*) from jsonb_object_keys(e))<>6 or exists(select 1 from jsonb_object_keys(e) k where k not in
 ('lotId','custodyLocationId','expectedPostingVersion','expectedPackages','targetPackages','note'))
 or exists(select 1 from unnest(array['lotId','custodyLocationId']) k where jsonb_typeof(e->k) is distinct from 'string')
 or exists(select 1 from unnest(array['expectedPostingVersion','expectedPackages','targetPackages']) k where jsonb_typeof(e->k) is distinct from 'number' or (e->>k)!~'^(0|[1-9][0-9]*)$')
 or (e->>'expectedPackages')::bigint>1000 or (e->>'targetPackages')::bigint>1000 or (e->'note'<>'null'::jsonb and (jsonb_typeof(e->'note') is distinct from 'string' or char_length(e->>'note')>500)) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID'; end if;
 select s.snapshot,s.account_id into snapshot,account from public.pilot_count_lot_snapshots s where s.session_id=session.id
 and s.lot_id=(e->>'lotId')::uuid and s.custody_location_id=(e->>'custodyLocationId')::uuid;
 select * into balance from public.stock_balances where lot_id=(e->>'lotId')::uuid and account_id=account for update;
 if not found or snapshot is null or balance.quantity<>(snapshot->>'packageCount')::bigint
 or balance.quantity<>(e->>'expectedPackages')::bigint
 or balance.posting_version<>(snapshot->>'postingVersion')::bigint or balance.posting_version<>(e->>'expectedPostingVersion')::bigint then
 raise exception using errcode='40001',message='PHYSICAL_COUNT_STALE_CUTOFF'; end if;
 end loop;
 -- Plan the immutable result before writing the success row.
 for e in select x from jsonb_array_elements(p_command->'entries') x order by x->>'bottleId' loop
 select * into b from public.physical_bottles where id=(e->>'bottleId')::uuid;
 b.remaining_ml:=(e->>'targetRemainingMl')::integer; b.state_version:=b.state_version+1; event:=gen_random_uuid();
 entries:=entries||jsonb_build_array(jsonb_build_object('entryOrdinal',ordinal,'eventId',event,'postState',stock_internal.bottle_state(b))); ordinal:=ordinal+1; end loop;
 ordinal:=0;
 for e in select x from jsonb_array_elements(coalesce(p_command->'sealedEntries','[]')) x order by x->>'lotId',x->>'custodyLocationId' loop
 select s.snapshot into snapshot from public.pilot_count_lot_snapshots s where s.session_id=session.id and s.lot_id=(e->>'lotId')::uuid and s.custody_location_id=(e->>'custodyLocationId')::uuid;
 sealed_results:=sealed_results||jsonb_build_array(jsonb_build_object('entryOrdinal',ordinal,'eventId',gen_random_uuid(),'lotId',e->>'lotId',
 'custodyLocationId',e->>'custodyLocationId','packageCount',(e->>'targetPackages')::bigint,'postingVersion',
 (snapshot->>'postingVersion')::bigint+case when snapshot->>'packageCount'=e->>'targetPackages' then 0 else 1 end)); ordinal:=ordinal+1; end loop;
 result_value:=jsonb_build_object('version',kind_version,'kind','physical_count','actorId',g.actor_id,'tenantId',p_tenant_id,'venueId',p_venue_id,
 'operationKey',p_operation_key,'sessionId',session.id,'canonicalPayload',stock_internal.count_canonical(p_command),'entries',entries,'replayed',false);
 if kind_version=2 then result_value:=result_value||jsonb_build_object('sealedEntries',sealed_results); end if;
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'physical_count',payload,result_value,at_time);
 ordinal:=0;
 for e in select x from jsonb_array_elements(p_command->'entries') x order by x->>'bottleId' loop
 select * into old_b from public.physical_bottles where id=(e->>'bottleId')::uuid; b:=old_b;
 b.remaining_ml:=(e->>'targetRemainingMl')::integer;b.state_version:=b.state_version+1; delta:=b.remaining_ml-old_b.remaining_ml;
 event:=(entries->ordinal->>'eventId')::uuid;movement:=gen_random_uuid();
 select r.id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where l.id=b.lot_id;
 insert into public.stock_movements values(movement,p_tenant_id,p_venue_id,op,receipt,'count',g.actor_id,g.id,g.scope_kind,at_time,'Physical count',null,null);
 if delta<>0 then
 opened:=stock_internal.account(p_tenant_id,b.custody_location_id,'opened_volume','volume_ml');boundary:=stock_internal.account(p_tenant_id,null,'external_receipt','volume_ml');
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,opened,'volume_ml',delta,1),(movement,p_tenant_id,b.lot_id,boundary,'volume_ml',-delta,2);
 perform stock_internal.project_movement(movement,at_time);end if;
 update public.physical_bottles set remaining_ml=b.remaining_ml,state_version=b.state_version where id=b.id;
 insert into public.physical_stock_events values(event,op,p_tenant_id,p_venue_id,b.id,b.lot_id,b.custody_location_id,movement,
 'count',ordinal,g.actor_id,stock_internal.bottle_state(old_b),stock_internal.bottle_state(b),session.cutoff,at_time,null);ordinal:=ordinal+1;end loop;
 for e in select x from jsonb_array_elements(coalesce(p_command->'sealedEntries','[]')) x order by x->>'lotId',x->>'custodyLocationId' loop
 location:=(e->>'custodyLocationId')::uuid;
 select * into lot from public.stock_lots where id=(e->>'lotId')::uuid;
 select s.snapshot,s.account_id into snapshot,account from public.pilot_count_lot_snapshots s where s.session_id=session.id and s.lot_id=lot.id and s.custody_location_id=location;
 delta:=(e->>'targetPackages')::bigint-(snapshot->>'packageCount')::bigint;movement:=gen_random_uuid();
 event:=(sealed_results->(ordinal-jsonb_array_length(entries))->>'eventId')::uuid;
 select r.id into receipt from public.receipt_line_dispositions d join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where d.id=lot.origin_disposition_id;
 insert into public.stock_movements values(movement,p_tenant_id,p_venue_id,op,receipt,'count',g.actor_id,g.id,g.scope_kind,at_time,'Sealed physical count',null,null);
 if delta<>0 then
 boundary:=stock_internal.account(p_tenant_id,null,'external_receipt','package');
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,lot.id,account,'package',delta,1),(movement,p_tenant_id,lot.id,boundary,'package',-delta,2);
 perform stock_internal.project_movement(movement,at_time);
 if delta<0 then update public.physical_bottles set retired=true,state_version=state_version+1 where id in
 (select id from public.physical_bottles where lot_id=lot.id and custody_location_id=location and status='sealed' and not retired order by lot_ordinal desc limit (-delta)::integer);
 else
 select coalesce(max(lot_ordinal),0) into max_ordinal from public.physical_bottles where lot_id=lot.id;
 select * into b from public.physical_bottles where lot_id=lot.id order by lot_ordinal limit 1;
 for n in 1..delta::integer loop insert into public.physical_bottles(owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status)
 values(p_tenant_id,p_venue_id,lot.id,b.wine_id,location,max_ordinal+n,lot.package_volume_ml,lot.package_volume_ml,'sealed');end loop;
 end if;end if;
 insert into public.physical_stock_events values(event,op,p_tenant_id,p_venue_id,null,lot.id,location,movement,'sealed_count',ordinal,g.actor_id,
 snapshot,jsonb_build_object('packageCount',(e->>'targetPackages')::bigint,'postingVersion',sealed_results->(ordinal-jsonb_array_length(entries))->'postingVersion'),session.cutoff,at_time,null);
 ordinal:=ordinal+1;end loop;
 insert into public.pilot_count_reconciliations values(session.id,op,at_time);perform stock_internal.check_operation(op);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;
alter table public.pilot_count_sessions enable row level security;
alter table public.pilot_count_bottle_snapshots enable row level security;
alter table public.pilot_count_lot_snapshots enable row level security;
alter table public.pilot_count_reconciliations enable row level security;
create policy pilot_count_sessions_read on public.pilot_count_sessions for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
create policy pilot_count_bottle_snapshots_read on public.pilot_count_bottle_snapshots for select to authenticated using(exists(select 1 from public.pilot_count_sessions s where s.id=session_id));
create policy pilot_count_lot_snapshots_read on public.pilot_count_lot_snapshots for select to authenticated using(exists(select 1 from public.pilot_count_sessions s where s.id=session_id));
create policy pilot_count_reconciliations_read on public.pilot_count_reconciliations for select to authenticated using(exists(select 1 from public.pilot_count_sessions s where s.id=session_id));
revoke all on public.pilot_count_sessions,public.pilot_count_bottle_snapshots,public.pilot_count_lot_snapshots,public.pilot_count_reconciliations from public,anon,authenticated,service_role;
grant select on public.pilot_count_sessions,public.pilot_count_bottle_snapshots,public.pilot_count_lot_snapshots,public.pilot_count_reconciliations to authenticated;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
