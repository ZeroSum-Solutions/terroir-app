-- POS is corroboration-only in this increment. Physical service owns depletion.
create table public.pilot_pos_observations (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,operation_id uuid not null unique,
 source_system text not null check(source_system in ('manual_pos','synthetic_toast')),
 source_event_id text not null check(char_length(source_event_id) between 1 and 200),
 source_revision text not null check(char_length(source_revision) between 1 and 100),
 package_id uuid not null references public.pilot_packages(id) on delete restrict,
 quantity_ml integer not null check(quantity_ml between 1 and 30000),
 financial_status text not null check(financial_status in ('sale','void','refund')),
 occurred_at timestamptz not null,recorded_at timestamptz not null,source_ref text not null,
 provenance text not null check(provenance in ('manual','synthetic')),
 payload_sha256 bytea not null check(octet_length(payload_sha256)=32),
 unique(owner_tenant_id,venue_id,source_system,source_event_id,source_revision),unique(id,owner_tenant_id),
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict
);
create index pilot_pos_observations_operation_idx on public.pilot_pos_observations(operation_id,owner_tenant_id);
create index pilot_pos_observations_venue_idx on public.pilot_pos_observations(venue_id,owner_tenant_id);
create index pilot_pos_observations_package_idx on public.pilot_pos_observations(package_id);
create table public.pilot_pos_links (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,operation_id uuid not null unique,
 observation_id uuid not null unique,physical_event_id uuid not null unique,
 linked_at timestamptz not null,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict,
 foreign key(observation_id,owner_tenant_id) references public.pilot_pos_observations(id,owner_tenant_id) on delete restrict,
 foreign key(physical_event_id) references public.physical_stock_events(id) on delete restrict,
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict
);
create index pilot_pos_links_operation_idx on public.pilot_pos_links(operation_id,owner_tenant_id);
create index pilot_pos_links_scope_idx on public.pilot_pos_links(owner_tenant_id,venue_id);
create index pilot_pos_links_venue_idx on public.pilot_pos_links(venue_id,owner_tenant_id);
create trigger pilot_pos_observations_immutable before update or delete on public.pilot_pos_observations for each row execute function stock_internal.immutable_history();
create trigger pilot_pos_links_immutable before update or delete on public.pilot_pos_links for each row execute function stock_internal.immutable_history();
create function public.pilot_commit_pos(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;result_value jsonb;kind text;allowed text[];op uuid:=gen_random_uuid();
 at_time timestamptz:=clock_timestamp();row_id uuid:=gen_random_uuid();o public.pilot_pos_observations%rowtype;e public.physical_stock_events%rowtype;hashed bytea;
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');at_time:=clock_timestamp();kind:=p_command->>'kind';
 allowed:=array['version','kind']||case kind when 'observe' then array['sourceSystem','sourceEventId','sourceRevision','packageId',
 'quantityMl','financialStatus','occurredAt','sourceRef','provenance'] when 'link' then array['observationId','physicalEventId'] else array[]::text[] end;
 if p_venue_id is null or p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object'
 or p_command->'version' is distinct from '1'::jsonb or kind not in ('observe','link') or kind is null
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(allowed)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(allowed)) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);if result_value is not null then return result_value;end if;
 result_value:=jsonb_build_object('version',1,'kind','pos_corroboration','action',kind,'operationKey',p_operation_key,
 'tenantId',p_tenant_id,'venueId',p_venue_id,'actorId',g.actor_id,'stockEffect','none','replayed',false);
 if kind='observe' then
 if exists(select 1 from unnest(array['sourceEventId','sourceRevision','sourceRef']) k where jsonb_typeof(p_command->k) is distinct from 'string' or char_length(btrim(p_command->>k)) not between 1 and 200)
 or p_command->>'sourceSystem' not in ('manual_pos','synthetic_toast') or p_command->>'provenance' not in ('manual','synthetic')
 or p_command->>'financialStatus' not in ('sale','void','refund') or jsonb_typeof(p_command->'quantityMl') is distinct from 'number'
 or (p_command->>'quantityMl')!~'^[1-9][0-9]*$' or (p_command->>'quantityMl')::integer not between 1 and 30000
 or not exists(select 1 from public.pilot_catalog_approvals a where a.package_id=(p_command->>'packageId')::uuid
 and a.business_id=p_tenant_id and a.venue_id=p_venue_id and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)) then
 raise exception using errcode='22023',message='POS_OBSERVATION_INVALID';end if;
 hashed:=pg_catalog.sha256(pg_catalog.convert_to(p_command::text,'UTF8'));
 select * into o from public.pilot_pos_observations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id
 and source_system=p_command->>'sourceSystem' and source_event_id=p_command->>'sourceEventId' and source_revision=p_command->>'sourceRevision';
 if found then
 if o.payload_sha256<>hashed then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
 row_id:=o.id;end if;
 result_value:=result_value||jsonb_build_object('observationId',row_id);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'pos_observe',payload,result_value,at_time);
 if o.id is null then insert into public.pilot_pos_observations values(row_id,p_tenant_id,p_venue_id,op,p_command->>'sourceSystem',p_command->>'sourceEventId',
 p_command->>'sourceRevision',(p_command->>'packageId')::uuid,(p_command->>'quantityMl')::integer,p_command->>'financialStatus',
 (p_command->>'occurredAt')::timestamptz,at_time,p_command->>'sourceRef',p_command->>'provenance',hashed);end if;
 else
 select * into o from public.pilot_pos_observations where id=(p_command->>'observationId')::uuid and owner_tenant_id=p_tenant_id and venue_id=p_venue_id for update;
 select * into e from public.physical_stock_events where id=(p_command->>'physicalEventId')::uuid and owner_tenant_id=p_tenant_id and venue_id=p_venue_id for update;
 if o.id is null or e.id is null or o.financial_status<>'sale' or e.event_kind<>'pour'
 or o.quantity_ml<>(e.before_state->>'remainingMl')::integer-(e.after_state->>'remainingMl')::integer
 or not exists(select 1 from public.stock_lots l where l.id=e.lot_id and l.package_id=o.package_id)
 or exists(select 1 from public.pilot_pos_links where observation_id=o.id or physical_event_id=e.id) then
 raise exception using errcode='22023',message='POS_MATCH_UNAVAILABLE';end if;
 result_value:=result_value||jsonb_build_object('linkId',row_id,'observationId',o.id,'physicalEventId',e.id);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'pos_link',payload,result_value,at_time);
 insert into public.pilot_pos_links values(row_id,p_tenant_id,p_venue_id,op,o.id,e.id,at_time);
 end if;
 if exists(select 1 from public.stock_movements where operation_id=op) then raise exception using errcode='23514',message='POS_STOCK_EFFECT_FORBIDDEN';end if;
 return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;
alter table public.pilot_pos_observations enable row level security;
alter table public.pilot_pos_links enable row level security;
create policy pilot_pos_observations_read on public.pilot_pos_observations for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
create policy pilot_pos_links_read on public.pilot_pos_links for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_observations,public.pilot_pos_links from public,anon,authenticated,service_role;
grant select on public.pilot_pos_observations,public.pilot_pos_links to authenticated;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) to authenticated;
comment on function public.pilot_commit_pos(uuid,uuid,uuid,jsonb) is 'Corroboration-only manual/synthetic POS; no provider connector or stock deductions. Full D3 automatic POS depletion remains inactive.';
