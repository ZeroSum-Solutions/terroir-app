-- Owner-sourced facts support measured advice without creating universal wine claims.
create table public.pilot_wine_fact_assertions (
 id uuid primary key default gen_random_uuid(),owner_tenant_id uuid not null references public.tenants(id) on delete restrict,
 venue_id uuid,package_id uuid not null references public.pilot_packages(id) on delete restrict,
 actor_ref uuid not null references public.actors(id) on delete restrict,operation_key uuid not null,
 source_kind text not null check(source_kind in ('owner_label','owner_tasting','producer_document')),
 source_ref text not null check(char_length(source_ref) between 1 and 1000),observed_at timestamptz not null,recorded_at timestamptz not null,
 rights text not null check(rights='owner-provided'),consent boolean not null check(consent),facts jsonb not null,
 canonical_payload jsonb not null,payload_sha256 bytea not null check(octet_length(payload_sha256)=32),
 result jsonb not null,unique(owner_tenant_id,operation_key),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 check(jsonb_typeof(facts)='object'),check(observed_at<=recorded_at)
);
create index pilot_wine_fact_assertions_scope_package_idx on public.pilot_wine_fact_assertions(owner_tenant_id,venue_id,package_id,recorded_at desc,id);
create index pilot_wine_fact_assertions_package_idx on public.pilot_wine_fact_assertions(package_id);
create index pilot_wine_fact_assertions_actor_idx on public.pilot_wine_fact_assertions(actor_ref);
create index pilot_wine_fact_assertions_venue_idx on public.pilot_wine_fact_assertions(venue_id,owner_tenant_id);
create trigger pilot_wine_fact_assertions_immutable before update or delete on public.pilot_wine_fact_assertions for each row execute function stock_internal.immutable_history();
create function public.pilot_assert_wine_facts(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;previous public.pilot_wine_fact_assertions%rowtype;
 a uuid:=gen_random_uuid();recorded timestamptz;observed timestamptz;package uuid;f jsonb;result_value jsonb;
 keys text[]:=array['version','packageId','sourceKind','sourceRef','observedAt','rights','consent','facts'];
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,case when p_venue_id is null then 'collection' else 'service' end);
 recorded:=clock_timestamp();
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command->'version' is distinct from '1'::jsonb
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(keys)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(keys))
 or jsonb_typeof(p_command->'packageId') is distinct from 'string' or p_command->>'packageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 or p_command->>'sourceKind' is null or p_command->>'sourceKind' not in ('owner_label','owner_tasting','producer_document')
 or jsonb_typeof(p_command->'sourceRef') is distinct from 'string' or char_length(btrim(p_command->>'sourceRef')) not between 1 and 1000
 or p_command->'rights' is distinct from '"owner-provided"'::jsonb or p_command->'consent' is distinct from 'true'::jsonb
 or jsonb_typeof(p_command->'observedAt') is distinct from 'string'
 or p_command->>'observedAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
 then raise exception using errcode='22023',message='WINE_FACTS_INVALID';end if;
 f:=p_command->'facts';
 if jsonb_typeof(f) is distinct from 'object' or (select count(*) from jsonb_object_keys(f))<>4
 or exists(select 1 from jsonb_object_keys(f) k where k<>all(array['grapes','style','sweetness','body']))
 or jsonb_typeof(f->'grapes') is distinct from 'array' then raise exception using errcode='22023',message='WINE_FACTS_INVALID';end if;
 if jsonb_array_length(f->'grapes')>20 or exists(select 1 from jsonb_array_elements(f->'grapes') x where jsonb_typeof(x) is distinct from 'string' or char_length(btrim(x#>>'{}')) not between 1 and 100)
 or (select count(distinct lower(btrim(x#>>'{}'))) from jsonb_array_elements(f->'grapes') x)<>jsonb_array_length(f->'grapes')
 or not (f->'style'='null'::jsonb or (jsonb_typeof(f->'style')='string' and f->>'style' in ('red','white','rose','sparkling','fortified')))
 or not (f->'sweetness'='null'::jsonb or (jsonb_typeof(f->'sweetness')='string' and f->>'sweetness' in ('dry','off_dry','sweet')))
 or not (f->'body'='null'::jsonb or (jsonb_typeof(f->'body')='string' and f->>'body' in ('light','medium','full')))
 or (jsonb_array_length(f->'grapes')=0 and f->'style'='null'::jsonb and f->'sweetness'='null'::jsonb and f->'body'='null'::jsonb)
 then raise exception using errcode='22023',message='WINE_FACTS_INVALID';end if;
 observed:=(p_command->>'observedAt')::timestamptz;package:=(p_command->>'packageId')::uuid;
 if not isfinite(observed) or observed>recorded then raise exception using errcode='22023',message='WINE_FACTS_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 select * into previous from public.pilot_wine_fact_assertions where owner_tenant_id=p_tenant_id and operation_key=p_operation_key;
 if found then
 if previous.canonical_payload is distinct from payload or previous.payload_sha256 is distinct from pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8'))
 then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
 return previous.result||jsonb_build_object('replayed',true);end if;
 if (p_venue_id is null and not exists(select 1 from public.collection_identity_assertions ia join public.pilot_packages pp on pp.id=ia.package_id
 where ia.owner_tenant_id=p_tenant_id and ia.package_id=package and pp.private_owner_tenant_id=p_tenant_id))
 or (p_venue_id is not null and not exists(select 1 from public.pilot_catalog_approvals ca where ca.package_id=package and ca.business_id=p_tenant_id and ca.venue_id=p_venue_id
 and ca.withdrawn_at is null and ca.effective_from<=current_date and (ca.effective_to is null or ca.effective_to>=current_date)))
 then raise exception using errcode='42501',message='WINE_FACTS_PACKAGE_DENIED';end if;
 result_value:=jsonb_build_object('version',1,'kind','wine_fact_assertion','operationKey',p_operation_key,'tenantId',p_tenant_id,
 'venueId',p_venue_id,'actorId',g.actor_id,'assertionId',a,'recordedAt',to_char(recorded at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'replayed',false);
 insert into public.pilot_wine_fact_assertions values(a,p_tenant_id,p_venue_id,package,g.actor_id,p_operation_key,p_command->>'sourceKind',
 btrim(p_command->>'sourceRef'),observed,recorded,'owner-provided',true,f,payload,pg_catalog.sha256(pg_catalog.convert_to(payload::text,'UTF8')),result_value);
 return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='22023',message='WINE_FACTS_INVALID';
end $$;
alter table public.pilot_wine_fact_assertions enable row level security;
create policy pilot_wine_fact_assertions_read on public.pilot_wine_fact_assertions for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_wine_fact_assertions from public,anon,authenticated,service_role;
grant select on public.pilot_wine_fact_assertions to authenticated;
revoke all on function public.pilot_assert_wine_facts(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_assert_wine_facts(uuid,uuid,uuid,jsonb) to authenticated;
comment on table public.pilot_wine_fact_assertions is 'Private immutable owner-sourced assertions, with source and observation date; not universal facts or generated pairing evidence.';
