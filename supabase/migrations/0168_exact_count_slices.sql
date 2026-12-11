-- Exact bounded begin-cutoff v2; 0156 whole-lot begin and count writers stay intact.
-- Requires neutral membership admission from0164. Install with callers quiesced.
create table public.pilot_count_exact_selectors (
 session_id uuid primary key,owner_tenant_id uuid not null,operation_id uuid not null unique,
 auth_user_id uuid not null,captured_actor_id uuid not null references public.actors(id) on delete restrict,venue_id uuid,
 selector jsonb not null,display jsonb not null default '{}',bottle_snapshots jsonb not null default '[]',lot_snapshots jsonb not null default '[]',
 lot_account_bindings jsonb not null default '[]' check(jsonb_typeof(lot_account_bindings)='array' and jsonb_array_length(lot_account_bindings)<=100),
 captured_at timestamptz not null default clock_timestamp(),
 foreign key(session_id,owner_tenant_id) references public.pilot_count_sessions(id,owner_tenant_id) on delete restrict deferrable initially deferred,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict deferrable initially deferred
);
create index pilot_count_exact_selectors_owner_idx on public.pilot_count_exact_selectors(owner_tenant_id,session_id);
create index pilot_count_exact_selectors_actor_idx on public.pilot_count_exact_selectors(captured_actor_id);
create trigger pilot_count_exact_selectors_immutable before update or delete on public.pilot_count_exact_selectors
 for each row execute function stock_internal.immutable_history();
alter table public.pilot_count_exact_selectors enable row level security;
revoke all on public.pilot_count_exact_selectors from public,anon,authenticated,service_role;

create function stock_internal.lock_exact_count_scope(t uuid,v uuid)
returns public.scope_grants language plpgsql volatile security definer set search_path='' as $$
declare actor uuid;g public.scope_grants%rowtype;
begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null or current_setting('transaction_isolation')<>'read committed' then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform scope_internal.grant_membership_gate(false);
 select id into actor from public.actors where auth_user_id=auth.uid() and disabled_at is null for share;
 if not found then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 perform sg.id from public.scope_grants sg where sg.actor_id=actor and sg.tenant_id=t and sg.revoked_at is null
 and ((v is not null and sg.tenant_kind='business' and (sg.scope_kind='business_all' or (sg.scope_kind='venue' and sg.venue_id=v)))
 or (v is null and sg.tenant_kind='personal' and sg.scope_kind='personal'))
 order by case when sg.scope_kind='venue' then 0 else 1 end,sg.id for update;
 g:=stock_internal.lock_physical_scope(t,v,'count');
 if g.actor_id is distinct from actor then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return g;
end $$;
create function stock_internal.exact_count_selector(c jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare ids jsonb;pairs jsonb;
begin
 if jsonb_typeof(c) is distinct from 'object' or c->'version' is distinct from '2'::jsonb
 or (select count(*) from jsonb_object_keys(c))<>3 or not(c ?& array['version','bottleIds','lotLocations'])
 or jsonb_typeof(c->'bottleIds') is distinct from 'array' or jsonb_typeof(c->'lotLocations') is distinct from 'array' then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if jsonb_array_length(c->'bottleIds')+jsonb_array_length(c->'lotLocations') not between 1 and 100
 or exists(select 1 from jsonb_array_elements(c->'bottleIds') x where jsonb_typeof(x) is distinct from 'string'
 or x#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 or exists(select 1 from jsonb_array_elements(c->'lotLocations') x where jsonb_typeof(x) is distinct from 'object') then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if exists(select 1 from jsonb_array_elements(c->'lotLocations') x where (select count(*) from jsonb_object_keys(x))<>2
 or not(x ?& array['lotId','custodyLocationId']) or exists(select 1 from unnest(array['lotId','custodyLocationId']) k
 where jsonb_typeof(x->k) is distinct from 'string' or x->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
 or (select count(distinct x) from jsonb_array_elements(c->'bottleIds') x)<>jsonb_array_length(c->'bottleIds')
 or (select count(distinct x) from jsonb_array_elements(c->'lotLocations') x)<>jsonb_array_length(c->'lotLocations') then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 select coalesce(jsonb_agg(x order by x#>>'{}'),'[]') into ids from jsonb_array_elements(c->'bottleIds') x;
 select coalesce(jsonb_agg(x order by x->>'lotId',x->>'custodyLocationId'),'[]') into pairs from jsonb_array_elements(c->'lotLocations') x;
 return jsonb_build_object('version',2,'bottleIds',ids,'lotLocations',pairs);
end $$;

-- Only this capture boundary establishes trusted current state/time/account and
-- labels. INSERT-supplied capture fields are regenerated, never trusted. Deferred
-- FKs require the immutable operation/session to be completed in this transaction.
create function stock_internal.capture_exact_count_selector()
returns trigger language plpgsql volatile security definer set search_path='' as $$
declare g public.scope_grants%rowtype;c jsonb;b public.physical_bottles%rowtype;r record;
 bottles jsonb:='[]';lots jsonb:='[]';bindings jsonb:='[]';db jsonb:='[]';dl jsonb:='[]';
begin
 g:=stock_internal.lock_exact_count_scope(new.owner_tenant_id,new.venue_id);
 if new.auth_user_id is distinct from auth.uid() or new.captured_actor_id is distinct from g.actor_id then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 c:=stock_internal.exact_count_selector(new.selector);
 if c is distinct from new.selector then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 -- Lock complete sorted lot set before bottles and exact balances. Scope parents
 -- serialize supported writers; no whole-lot expansion adds selector identities.
 perform l.id from public.stock_lots l where l.owner_tenant_id=new.owner_tenant_id and l.id in
 (select pb.lot_id from public.physical_bottles pb where pb.owner_tenant_id=new.owner_tenant_id and pb.id in(select x::uuid from jsonb_array_elements_text(c->'bottleIds') x)
 union select (x->>'lotId')::uuid from jsonb_array_elements(c->'lotLocations') x) order by l.id for update;
 for b in select * from public.physical_bottles where id in(select x::uuid from jsonb_array_elements_text(c->'bottleIds') x)
 and owner_tenant_id=new.owner_tenant_id and venue_id is not distinct from new.venue_id and not retired and status='open' order by id for update loop
 bottles:=bottles||jsonb_build_array(stock_internal.bottle_state(b));
 select cl.name,rl.identity_snapshot->>'wine_name' wine_name into r from public.custody_locations cl
 join public.stock_lots l on l.id=b.lot_id join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id where cl.id=b.custody_location_id and cl.tenant_id=new.owner_tenant_id and cl.venue_id is not distinct from new.venue_id for share of cl;
 db:=db||jsonb_build_array(jsonb_build_object('bottleId',b.id,'locationLabel',r.name,'wineName',r.wine_name));end loop;
 for r in select l.id lot_id,a.custody_location_id,sb.quantity,sb.posting_version,a.id account_id,cl.name,rl.identity_snapshot
 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id
 join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts rc on rc.id=rl.receipt_id
 join public.stock_balances sb on sb.lot_id=l.id join public.stock_accounts a on a.id=sb.account_id
 join public.custody_locations cl on cl.id=a.custody_location_id
 join jsonb_array_elements(c->'lotLocations') x on l.id=(x->>'lotId')::uuid and a.custody_location_id=(x->>'custodyLocationId')::uuid
 where l.owner_tenant_id=new.owner_tenant_id and rc.venue_id is not distinct from new.venue_id and a.owner_tenant_id=new.owner_tenant_id
 and a.kind='available_sealed' and a.unit_kind='package' and a.active and sb.owner_tenant_id=new.owner_tenant_id and sb.unit_kind='package' and sb.quantity between 0 and 1000 and sb.posting_version between 0 and 9007199254740990
 and cl.tenant_id=new.owner_tenant_id and cl.venue_id is not distinct from new.venue_id
 and exists(select 1 from public.physical_bottles pb where pb.lot_id=l.id)
 order by l.id,a.custody_location_id for update of sb for share of a,cl loop
 lots:=lots||jsonb_build_array(jsonb_build_object('lotId',r.lot_id,'custodyLocationId',r.custody_location_id,'packageCount',r.quantity,'postingVersion',r.posting_version));
 bindings:=bindings||jsonb_build_array(jsonb_build_object('lotId',r.lot_id,'custodyLocationId',r.custody_location_id,'accountId',r.account_id,'unitKind','package'));
 dl:=dl||jsonb_build_array(jsonb_build_object('lotId',r.lot_id,'custodyLocationId',r.custody_location_id,'locationLabel',r.name,'wineName',r.identity_snapshot->>'wine_name'));end loop;
 if jsonb_array_length(bottles)<>jsonb_array_length(c->'bottleIds') or jsonb_array_length(lots)<>jsonb_array_length(c->'lotLocations') then
 raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH';end if;
 new.captured_at:=clock_timestamp();new.bottle_snapshots:=bottles;new.lot_snapshots:=lots;new.lot_account_bindings:=bindings;
 new.display:=jsonb_build_object('bottles',db,'lots',dl);
 return new;
end $$;
create trigger pilot_count_exact_selectors_capture before insert on public.pilot_count_exact_selectors
 for each row execute function stock_internal.capture_exact_count_selector();

-- Preserve the actual old function object/body; do not rewrite applied0156.
alter function public.pilot_begin_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_begin_count(uuid,uuid,uuid,jsonb) rename to pilot_begin_count_before_exact_slices;
create function public.pilot_begin_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare g public.scope_grants%rowtype;c jsonb;payload jsonb;result_value jsonb;session uuid:=gen_random_uuid();op uuid:=gen_random_uuid();
 at_time timestamptz;captured public.pilot_count_exact_selectors%rowtype;bottles jsonb;lots jsonb;display_value jsonb;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if jsonb_typeof(p_command) is distinct from 'object' or jsonb_typeof(p_command->'version') is distinct from 'number' then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->'version'='1'::jsonb then
 return stock_internal.pilot_begin_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);end if;
 c:=stock_internal.exact_count_selector(p_command);
 if p_operation_key is null then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,c);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);
 if result_value is not null then
 if not exists(select 1 from public.pilot_count_exact_selectors x where x.session_id=(result_value->>'sessionId')::uuid and x.auth_user_id=auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return result_value;end if;
 insert into public.pilot_count_exact_selectors(session_id,owner_tenant_id,operation_id,auth_user_id,captured_actor_id,venue_id,selector)
 values(session,p_tenant_id,op,auth.uid(),g.actor_id,p_venue_id,c) returning * into captured;
 bottles:=captured.bottle_snapshots;lots:=captured.lot_snapshots;display_value:=captured.display;at_time:=captured.captured_at;
 result_value:=jsonb_build_object('version',2,'kind','count_session','operationKey',p_operation_key,'sessionId',session,
 'cutoff',to_char(at_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'scope',jsonb_build_object('actorId',g.actor_id,'tenantId',p_tenant_id,'venueId',p_venue_id),'bottles',bottles,'lots',lots,'display',display_value,'selector',c,'replayed',false);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'count_session',payload,result_value,at_time);
 insert into public.pilot_count_sessions values(session,p_tenant_id,p_venue_id,g.actor_id,op,at_time);
 insert into public.pilot_count_bottle_snapshots select session,(x->>'bottleId')::uuid,p_tenant_id,x from jsonb_array_elements(bottles) x;
 insert into public.pilot_count_lot_snapshots(session_id,lot_id,owner_tenant_id,custody_location_id,account_id,snapshot)
 select session,(x->>'lotId')::uuid,p_tenant_id,(x->>'custodyLocationId')::uuid,(a->>'accountId')::uuid,x from jsonb_array_elements(lots) x
 join jsonb_array_elements(captured.lot_account_bindings) a on a->'lotId'=x->'lotId' and a->'custodyLocationId'=x->'custodyLocationId';
 perform stock_internal.check_operation(op);
 return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;

-- Pure v2 validation preserves original parsed array order for replay. Receipt
-- count_canonical formatting is deliberately not the operation command envelope.
create function stock_internal.assert_exact_count_command(c jsonb,t uuid,v uuid,a uuid,k uuid)
returns void language plpgsql immutable set search_path='' as $$
declare e jsonb;id_key text;number_key text;
begin
 if jsonb_typeof(c) is distinct from 'object' or c->'version' is distinct from '2'::jsonb
 or (select count(*) from jsonb_object_keys(c))<>9 or not(c ?& array['version','kind','actorId','tenantId','venueId','operationKey','sessionId','entries','sealedEntries'])
 or c->>'kind' is distinct from 'physical_count' or jsonb_typeof(c->'entries') is distinct from 'array' or jsonb_typeof(c->'sealedEntries') is distinct from 'array' then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if jsonb_array_length(c->'entries')+jsonb_array_length(c->'sealedEntries') not between 1 and 100
 or exists(select 1 from unnest(array['actorId','tenantId','operationKey','sessionId']) z where jsonb_typeof(c->z) is distinct from 'string' or c->>z !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
 or c->>'actorId' is distinct from a::text or c->>'tenantId' is distinct from t::text or c->>'operationKey' is distinct from k::text
 or c->'venueId' is distinct from coalesce(to_jsonb(v),'null'::jsonb)
 or exists(select 1 from jsonb_array_elements((c->'entries')||(c->'sealedEntries')) z where jsonb_typeof(z) is distinct from 'object') then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 for e in select z from jsonb_array_elements(c->'entries') z loop
 if (select count(*) from jsonb_object_keys(e))<>9 or not(e ?& array['bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','targetRemainingMl','note'])
 or e->>'expectedStatus' is distinct from 'open' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 foreach id_key in array array['bottleId','lotId','wineId'] loop
 if jsonb_typeof(e->id_key) is distinct from 'string' or e->>id_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;end loop;
 foreach number_key in array array['capturedCapacityMl','expectedVersion','expectedRemainingMl','targetRemainingMl'] loop
 if jsonb_typeof(e->number_key) is distinct from 'number' or e->>number_key !~ '^(0|[1-9][0-9]*)$'
 or (e->>number_key)::numeric>(case when number_key='expectedVersion' then 9007199254740990 else 2147483647 end) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;end loop;
 if (e->>'capturedCapacityMl')::bigint<1 or (e->>'targetRemainingMl')::bigint>(e->>'capturedCapacityMl')::bigint
 or (e->>'expectedRemainingMl')::bigint>(e->>'capturedCapacityMl')::bigint
 or (e->'note' is distinct from 'null'::jsonb and (jsonb_typeof(e->'note') is distinct from 'string' or char_length(e->>'note')>500)) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 end loop;
 for e in select z from jsonb_array_elements(c->'sealedEntries') z loop
 if (select count(*) from jsonb_object_keys(e))<>6 or not(e ?& array['lotId','custodyLocationId','expectedPostingVersion','expectedPackages','targetPackages','note']) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 foreach id_key in array array['lotId','custodyLocationId'] loop
 if jsonb_typeof(e->id_key) is distinct from 'string' or e->>id_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;end loop;
 foreach number_key in array array['expectedPostingVersion','expectedPackages','targetPackages'] loop
 if jsonb_typeof(e->number_key) is distinct from 'number' or e->>number_key !~ '^(0|[1-9][0-9]*)$'
 or (e->>number_key)::numeric>(case when number_key='expectedPostingVersion' then 9007199254740990 else 1000 end) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;end loop;
 if e->'note' is distinct from 'null'::jsonb and (jsonb_typeof(e->'note') is distinct from 'string' or char_length(e->>'note')>500) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 end loop;
 if (select count(distinct z->'bottleId') from jsonb_array_elements(c->'entries') z)<>jsonb_array_length(c->'entries')
 or (select count(distinct (z->'lotId',z->'custodyLocationId')) from jsonb_array_elements(c->'sealedEntries') z)<>jsonb_array_length(c->'sealedEntries') then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
end $$;

-- Current0161 dispatcher and underlying0156 writer remain original objects.
alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_count(uuid,uuid,uuid,jsonb) rename to pilot_commit_count_before_exact_slices;
create function public.pilot_commit_count(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;g public.scope_grants%rowtype;
begin
 g:=stock_internal.lock_exact_count_scope(p_tenant_id,p_venue_id);
 if p_command->'version'='2'::jsonb then perform stock_internal.assert_exact_count_command(p_command,p_tenant_id,p_venue_id,g.actor_id,p_operation_key);end if;
 select * into x from public.pilot_count_exact_selectors where session_id=(p_command->>'sessionId')::uuid;
 if found and (x.owner_tenant_id is distinct from p_tenant_id or x.auth_user_id is distinct from auth.uid()) then
 raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 return stock_internal.pilot_commit_count_before_exact_slices(p_tenant_id,p_venue_id,p_operation_key,p_command);
exception when invalid_text_representation then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end $$;

alter function stock_internal.check_operation(uuid) rename to check_operation_before_exact_slices;
create function stock_internal.check_operation(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;s public.pilot_count_sessions%rowtype;x public.pilot_count_exact_selectors%rowtype;
 c jsonb;bs jsonb;ls jsonb;ids jsonb;pairs jsonb;expected jsonb;actual_b jsonb;actual_l jsonb;expected_b jsonb;expected_l jsonb;binding_pairs jsonb;
begin
 select * into o from public.stock_operations where id=p_id;
 if not found then perform stock_internal.check_operation_before_exact_slices(p_id);return;end if;
 c:=o.canonical_payload->4;
 if o.kind='physical_count' and c->'version'='2'::jsonb then
 perform stock_internal.assert_exact_count_command(c,o.owner_tenant_id,o.venue_id,o.actor_id,o.operation_key);
 if o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c) then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;end if;
 perform stock_internal.check_operation_before_exact_slices(p_id);
 if o.kind='physical_count' then
 select * into x from public.pilot_count_exact_selectors where session_id=(o.canonical_payload->4->>'sessionId')::uuid;
 if not found then return;end if;
 c:=o.canonical_payload->4;
 if c->'version' is distinct from '2'::jsonb or jsonb_typeof(c->'entries') is distinct from 'array' or jsonb_typeof(c->'sealedEntries') is distinct from 'array' then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 select coalesce(jsonb_agg(v->'bottleId' order by v->>'bottleId'),'[]') into ids from jsonb_array_elements(c->'entries') v;
 select coalesce(jsonb_agg(jsonb_build_object('lotId',v->'lotId','custodyLocationId',v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId'),'[]') into pairs from jsonb_array_elements(c->'sealedEntries') v;
 if jsonb_array_length(ids)+jsonb_array_length(pairs) not between 1 and 100 or ids is distinct from x.selector->'bottleIds' or pairs is distinct from x.selector->'lotLocations'
 or o.owner_tenant_id is distinct from x.owner_tenant_id or o.venue_id is distinct from x.venue_id or o.actor_id is distinct from x.captured_actor_id then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 perform stock_internal.check_operation(x.operation_id);return;end if;
 if o.kind<>'count_session' or o.canonical_payload->4->'version'='1'::jsonb then
 if exists(select 1 from public.pilot_count_exact_selectors where operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;return;end if;
 if o.canonical_payload->4->'version' is distinct from '2'::jsonb then raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 c:=stock_internal.exact_count_selector(o.canonical_payload->4);
 select * into x from public.pilot_count_exact_selectors where operation_id=o.id;
 select * into s from public.pilot_count_sessions where id=x.session_id;
 -- Aggregate ALL actual rows, including relational keys/owner/account/unit. No
 -- filtered join can hide an unexpected row. Expected tuples use immutable capture.
 select coalesce(jsonb_agg(jsonb_build_object('bottle_id',bottle_id,'owner_tenant_id',owner_tenant_id,'snapshot',snapshot) order by bottle_id),'[]') into actual_b from public.pilot_count_bottle_snapshots where session_id=s.id;
 select coalesce(jsonb_agg(jsonb_build_object('lot_id',lot_id,'custody_location_id',custody_location_id,'owner_tenant_id',owner_tenant_id,'account_id',account_id,'unit_kind',unit_kind,'snapshot',snapshot) order by lot_id,custody_location_id),'[]') into actual_l from public.pilot_count_lot_snapshots where session_id=s.id;
 select coalesce(jsonb_agg(jsonb_build_object('bottle_id',v->'bottleId','owner_tenant_id',x.owner_tenant_id,'snapshot',v) order by v->>'bottleId'),'[]') into expected_b from jsonb_array_elements(x.bottle_snapshots) v;
 if jsonb_typeof(x.lot_account_bindings) is distinct from 'array' or exists(select 1 from jsonb_array_elements(x.lot_account_bindings) v where jsonb_typeof(v) is distinct from 'object') then raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 if jsonb_array_length(x.lot_account_bindings)<>jsonb_array_length(c->'lotLocations')
 or exists(select 1 from jsonb_array_elements(x.lot_account_bindings) v where (select count(*) from jsonb_object_keys(v))<>4 or not(v ?& array['lotId','custodyLocationId','accountId','unitKind']) or v->'unitKind' is distinct from '"package"'::jsonb
 or exists(select 1 from unnest(array['lotId','custodyLocationId','accountId']) k where jsonb_typeof(v->k) is distinct from 'string' or v->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) then raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 select coalesce(jsonb_agg(jsonb_build_object('lotId',v->'lotId','custodyLocationId',v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId'),'[]') into binding_pairs from jsonb_array_elements(x.lot_account_bindings) v;
 select coalesce(jsonb_agg(jsonb_build_object('lot_id',v->'lotId','custody_location_id',v->'custodyLocationId','owner_tenant_id',x.owner_tenant_id,'account_id',a->'accountId','unit_kind',a->'unitKind','snapshot',v) order by v->>'lotId',v->>'custodyLocationId'),'[]') into expected_l
 from jsonb_array_elements(x.lot_snapshots) v join jsonb_array_elements(x.lot_account_bindings) a on a->'lotId'=v->'lotId' and a->'custodyLocationId'=v->'custodyLocationId';
 select coalesce(jsonb_agg(snapshot order by bottle_id),'[]') into bs from public.pilot_count_bottle_snapshots where session_id=s.id;
 select coalesce(jsonb_agg(snapshot order by lot_id,custody_location_id),'[]') into ls from public.pilot_count_lot_snapshots where session_id=s.id;
 select coalesce(jsonb_agg(v->'bottleId' order by v->>'bottleId'),'[]') into ids from jsonb_array_elements(bs) v;
 select coalesce(jsonb_agg(jsonb_build_object('lotId',v->'lotId','custodyLocationId',v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId'),'[]') into pairs from jsonb_array_elements(ls) v;
 if x.session_id is null or s.id is null or x.owner_tenant_id is distinct from o.owner_tenant_id or s.owner_tenant_id is distinct from o.owner_tenant_id
 or s.venue_id is distinct from o.venue_id or s.actor_ref is distinct from o.actor_id or s.operation_id is distinct from o.id or s.cutoff is distinct from o.committed_at or s.cutoff is distinct from x.captured_at
 or s.actor_ref is distinct from x.captured_actor_id or s.venue_id is distinct from x.venue_id
 or actual_b is distinct from expected_b or actual_l is distinct from expected_l
 or jsonb_array_length(actual_b)<>jsonb_array_length(x.bottle_snapshots) or jsonb_array_length(actual_l)<>jsonb_array_length(x.lot_snapshots)
 or binding_pairs is distinct from c->'lotLocations'
 or x.lot_account_bindings is distinct from (select coalesce(jsonb_agg(v order by v->>'lotId',v->>'custodyLocationId'),'[]') from jsonb_array_elements(x.lot_account_bindings) v)
 or bs is distinct from x.bottle_snapshots or ls is distinct from x.lot_snapshots
 or x.selector is distinct from c or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c) or ids is distinct from c->'bottleIds' or pairs is distinct from c->'lotLocations'
 or jsonb_array_length(bs)+jsonb_array_length(ls) not between 1 and 100
 or exists(select 1 from jsonb_array_elements(bs) v where v->>'tenantId' is distinct from o.owner_tenant_id::text
 or v->'venueId' is distinct from coalesce(to_jsonb(o.venue_id),'null'::jsonb) or v->>'status' is distinct from 'open')
 or exists(select 1 from jsonb_array_elements(ls) v where jsonb_typeof(v->'packageCount') is distinct from 'number' or (v->>'packageCount')::bigint not between 0 and 1000)
 then raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 if jsonb_typeof(x.display) is distinct from 'object' or (select count(*) from jsonb_object_keys(x.display))<>2
 or not(x.display ?& array['bottles','lots']) or jsonb_typeof(x.display->'bottles') is distinct from 'array' or jsonb_typeof(x.display->'lots') is distinct from 'array' then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 if jsonb_array_length(x.display->'bottles')<>jsonb_array_length(bs) or jsonb_array_length(x.display->'lots')<>jsonb_array_length(ls)
 or exists(select 1 from jsonb_array_elements(x.display->'bottles') v where jsonb_typeof(v) is distinct from 'object'
 or (select count(*) from jsonb_object_keys(v))<>3 or not(v ?& array['bottleId','locationLabel','wineName']))
 or exists(select 1 from jsonb_array_elements(x.display->'lots') v where jsonb_typeof(v) is distinct from 'object'
 or (select count(*) from jsonb_object_keys(v))<>4 or not(v ?& array['lotId','custodyLocationId','locationLabel','wineName']))
 or (select coalesce(jsonb_agg(v->'bottleId' order by v->>'bottleId'),'[]') from jsonb_array_elements(x.display->'bottles') v) is distinct from ids
 or (select coalesce(jsonb_agg(jsonb_build_object('lotId',v->'lotId','custodyLocationId',v->'custodyLocationId') order by v->>'lotId',v->>'custodyLocationId'),'[]') from jsonb_array_elements(x.display->'lots') v) is distinct from pairs
 or exists(select 1 from jsonb_array_elements((x.display->'bottles')||(x.display->'lots')) v where
 jsonb_typeof(v->'locationLabel') is distinct from 'string' or char_length(v->>'locationLabel') not between 1 and 500
 or jsonb_typeof(v->'wineName') is distinct from 'string' or char_length(v->>'wineName') not between 1 and 500) then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 expected:=jsonb_build_object('version',2,'kind','count_session','operationKey',o.operation_key,'sessionId',s.id,
 'cutoff',to_char(s.cutoff at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'scope',jsonb_build_object('actorId',o.actor_id,'tenantId',o.owner_tenant_id,'venueId',o.venue_id),'bottles',bs,'lots',ls,'display',x.display,'selector',c,'replayed',false);
 if o.result is distinct from expected or exists(select 1 from public.stock_movements where operation_id=o.id)
 or exists(select 1 from public.physical_stock_events where operation_id=o.id) then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
exception when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range then
 raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end $$;
-- Every later snapshot/reconciliation INSERT revalidates the exact parent. No
-- trigger is retroactively applied to legacy sessions without an exact capture.
create function stock_internal.exact_count_selector_changed()
returns trigger language plpgsql security definer set search_path='' as $$
declare x public.pilot_count_exact_selectors%rowtype;o public.stock_operations%rowtype;
begin
 if tg_table_name='pilot_count_exact_selectors' then perform stock_internal.check_operation(new.operation_id);return null;end if;
 select * into x from public.pilot_count_exact_selectors where session_id=new.session_id;
 if not found then return null;end if;
 if tg_table_name='pilot_count_reconciliations' then
 select * into o from public.stock_operations where id=new.operation_id;
 if not found or o.kind<>'physical_count' or o.canonical_payload->4->>'sessionId' is distinct from x.session_id::text
 then raise exception using errcode='23514',message='PHYSICAL_EXACT_COUNT_BINDING';end if;
 perform stock_internal.check_operation(new.operation_id);
 end if;
 perform stock_internal.check_operation(x.operation_id);return null;
end $$;
create constraint trigger pilot_count_exact_selectors_integrity after insert on public.pilot_count_exact_selectors
 deferrable initially deferred for each row execute function stock_internal.exact_count_selector_changed();
create constraint trigger pilot_count_exact_bottle_integrity after insert on public.pilot_count_bottle_snapshots
 deferrable initially deferred for each row execute function stock_internal.exact_count_selector_changed();
create constraint trigger pilot_count_exact_lot_integrity after insert on public.pilot_count_lot_snapshots
 deferrable initially deferred for each row execute function stock_internal.exact_count_selector_changed();
create constraint trigger pilot_count_exact_reconciliation_integrity after insert on public.pilot_count_reconciliations
 deferrable initially deferred for each row execute function stock_internal.exact_count_selector_changed();
revoke all on function stock_internal.lock_exact_count_scope(uuid,uuid),stock_internal.exact_count_selector(jsonb),stock_internal.assert_exact_count_command(jsonb,uuid,uuid,uuid,uuid),
 stock_internal.pilot_begin_count_before_exact_slices(uuid,uuid,uuid,jsonb),stock_internal.pilot_commit_count_before_exact_slices(uuid,uuid,uuid,jsonb),
 stock_internal.check_operation_before_exact_slices(uuid),stock_internal.check_operation(uuid),stock_internal.exact_count_selector_changed(),stock_internal.capture_exact_count_selector() from public,anon,authenticated,service_role;
revoke all on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_begin_count(uuid,uuid,uuid,jsonb),public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
