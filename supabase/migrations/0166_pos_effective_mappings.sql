-- Opt-in synthetic CSV v2. Existing v1 function/parser/hash bodies are retained.
-- Explicit dependency: 0164's neutral membership admission, never cost authority.
do $$begin
 if to_regprocedure('scope_internal.grant_membership_gate(boolean)') is null then
 raise exception using errcode='55000',message='POS_MAPPING_REQUIRES_GRANT_MEMBERSHIP_GATE';end if;
end $$;
-- Installation is one migration transaction. Admit before table locks, then
-- refuse concurrent writers without a lock-upgrade wait; never backfill claims.
-- The lock sits in a DO block: a top-level LOCK TABLE is refused outside an
-- explicit transaction block, which is how the Supabase CLI runs a file.
select scope_internal.grant_membership_gate(false);
do $$begin
 lock table public.stock_operations,public.pilot_pos_observations,
  public.pilot_pos_import_batches,public.pilot_pos_import_rows in access exclusive mode nowait;
end $$;
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session','collection_identity','collection_location',
 'collection_move','collection_photo','personal_receive','pos_observe','pos_link','pos_import','pos_import_v2','pos_mapping'));
alter table public.pilot_pos_observations drop constraint pilot_pos_observations_source_system_check;
alter table public.pilot_pos_observations add constraint pilot_pos_observations_source_system_check
 check(source_system in ('manual_pos','synthetic_toast','synthetic_csv_v1','synthetic_csv_v2'));
create unique index pilot_pos_csv_family_identity on public.pilot_pos_observations(owner_tenant_id,venue_id,source_event_id,source_revision)
 where source_system in ('synthetic_csv_v1','synthetic_csv_v2');

create table public.pilot_pos_mapping_series (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,source_namespace text not null check(source_namespace='synthetic_csv'),
 source_item_id text not null check(stock_internal.pos_import_ascii(source_item_id,200) and source_item_id !~ '[",]'),
 source_unit text not null check(source_unit ~ '^[a-z][a-z0-9_]{0,31}$'),creation_operation_id uuid not null unique,created_at timestamptz not null,
 unique(owner_tenant_id,venue_id,source_namespace,source_item_id,source_unit),unique(id,owner_tenant_id,venue_id),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 foreign key(creation_operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create table public.pilot_pos_mapping_versions (
 id uuid primary key,series_id uuid not null,owner_tenant_id uuid not null,venue_id uuid not null,ordinal integer not null check(ordinal between 1 and 10000),
 expected_head_version_id uuid,package_id uuid not null references public.pilot_packages(id) on delete restrict,
 recipe_numerator_ml bigint not null check(recipe_numerator_ml between 1 and 2147483647),recipe_denominator_units bigint not null check(recipe_denominator_units between 1 and 2147483647),
 effective_from timestamptz not null,reviewer_actor_id uuid not null references public.actors(id) on delete restrict,
 evidence text not null check(stock_internal.pos_import_ascii(evidence,200) and evidence !~ '[",]'),operation_id uuid not null unique,reviewed_at timestamptz not null,
 unique(series_id,ordinal),unique(series_id,effective_from),unique(id,series_id,owner_tenant_id,venue_id),
 foreign key(series_id,owner_tenant_id,venue_id) references public.pilot_pos_mapping_series(id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(expected_head_version_id,series_id,owner_tenant_id,venue_id) references public.pilot_pos_mapping_versions(id,series_id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create index pilot_pos_mapping_series_venue_idx on public.pilot_pos_mapping_series(venue_id,owner_tenant_id);
create index pilot_pos_mapping_versions_scope_idx on public.pilot_pos_mapping_versions(owner_tenant_id,venue_id,id);
create index pilot_pos_mapping_versions_package_idx on public.pilot_pos_mapping_versions(package_id);
create index pilot_pos_mapping_versions_head_idx on public.pilot_pos_mapping_versions(expected_head_version_id,series_id,owner_tenant_id,venue_id);
create index pilot_pos_mapping_versions_reviewer_idx on public.pilot_pos_mapping_versions(reviewer_actor_id);

create table public.pilot_pos_import_v2_batches (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,actor_id uuid not null references public.actors(id) on delete restrict,
 operation_id uuid not null unique,file_name text not null check(stock_internal.pos_import_ascii(file_name,200)),
 source_system text not null check(source_system='synthetic_csv_v2'),schema_version integer not null check(schema_version=2),
 rights text not null check(rights='synthetic_fixture_owned'),content text not null check(octet_length(content)<=1048576),
 content_sha256 bytea not null check(octet_length(content_sha256)=32 and content_sha256=pg_catalog.sha256(pg_catalog.convert_to(content,'UTF8'))),
 review_sha256 bytea not null check(octet_length(review_sha256)=32),row_count integer not null check(row_count between 1 and 1000),recorded_at timestamptz not null,
 unique(id,owner_tenant_id,venue_id),foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create table public.pilot_pos_import_v2_rows (
 id uuid primary key,batch_id uuid not null,owner_tenant_id uuid not null,venue_id uuid not null,ordinal integer not null check(ordinal between 1 and 1000),
 source_event_id text not null,source_revision text not null,source_record jsonb not null check(jsonb_typeof(source_record)='object'),
 review_record jsonb not null check(jsonb_typeof(review_record)='object'),disposition text not null check(disposition in ('accepted','excluded','invalid')),
 package_id uuid references public.pilot_packages(id) on delete restrict,quantity_ml integer check(quantity_ml between 1 and 30000),observation_id uuid,
 mapping_series_id uuid,mapping_version_id uuid,unique(batch_id,ordinal),
 foreign key(batch_id,owner_tenant_id,venue_id) references public.pilot_pos_import_v2_batches(id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(observation_id,owner_tenant_id,venue_id) references public.pilot_pos_observations(id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(mapping_version_id,mapping_series_id,owner_tenant_id,venue_id) references public.pilot_pos_mapping_versions(id,series_id,owner_tenant_id,venue_id) on delete restrict,
 check((mapping_series_id is null)=(mapping_version_id is null)),
 check((disposition='accepted' and package_id is not null and quantity_ml is not null and observation_id is not null)
 or (disposition in ('excluded','invalid') and package_id is null and quantity_ml is null and observation_id is null and mapping_series_id is null))
);
create table public.pilot_pos_mapping_bindings (
 observation_id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,series_id uuid not null,version_id uuid not null,reviewed_head_version_id uuid not null,
 binding_record jsonb not null check(jsonb_typeof(binding_record)='object'),recorded_at timestamptz not null,
 foreign key(observation_id,owner_tenant_id,venue_id) references public.pilot_pos_observations(id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(version_id,series_id,owner_tenant_id,venue_id) references public.pilot_pos_mapping_versions(id,series_id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(reviewed_head_version_id,series_id,owner_tenant_id,venue_id) references public.pilot_pos_mapping_versions(id,series_id,owner_tenant_id,venue_id) on delete restrict
);
create index pilot_pos_import_v2_batches_scope_idx on public.pilot_pos_import_v2_batches(owner_tenant_id,venue_id,id);
create index pilot_pos_import_v2_batches_venue_idx on public.pilot_pos_import_v2_batches(venue_id,owner_tenant_id);
create index pilot_pos_import_v2_batches_actor_idx on public.pilot_pos_import_v2_batches(actor_id);
create index pilot_pos_import_v2_rows_batch_idx on public.pilot_pos_import_v2_rows(batch_id,owner_tenant_id,venue_id);
create index pilot_pos_import_v2_rows_source_idx on public.pilot_pos_import_v2_rows(owner_tenant_id,venue_id,source_event_id,source_revision);
create index pilot_pos_import_v2_rows_observation_idx on public.pilot_pos_import_v2_rows(observation_id,owner_tenant_id,venue_id);
create index pilot_pos_import_v2_rows_mapping_idx on public.pilot_pos_import_v2_rows(mapping_version_id,mapping_series_id,owner_tenant_id,venue_id);
create index pilot_pos_import_v2_rows_package_idx on public.pilot_pos_import_v2_rows(package_id);
create index pilot_pos_mapping_bindings_version_idx on public.pilot_pos_mapping_bindings(version_id,series_id,owner_tenant_id,venue_id);
create index pilot_pos_mapping_bindings_head_idx on public.pilot_pos_mapping_bindings(reviewed_head_version_id,series_id,owner_tenant_id,venue_id);

create trigger pilot_pos_mapping_series_immutable before update or delete on public.pilot_pos_mapping_series for each row execute function stock_internal.immutable_history();
alter table public.pilot_pos_mapping_series enable row level security;
create policy pilot_pos_mapping_series_read on public.pilot_pos_mapping_series for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_mapping_series from public,anon,authenticated,service_role;
create trigger pilot_pos_mapping_versions_immutable before update or delete on public.pilot_pos_mapping_versions for each row execute function stock_internal.immutable_history();
alter table public.pilot_pos_mapping_versions enable row level security;
create policy pilot_pos_mapping_versions_read on public.pilot_pos_mapping_versions for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_mapping_versions from public,anon,authenticated,service_role;
create trigger pilot_pos_import_v2_batches_immutable before update or delete on public.pilot_pos_import_v2_batches for each row execute function stock_internal.immutable_history();
alter table public.pilot_pos_import_v2_batches enable row level security;
create policy pilot_pos_import_v2_batches_read on public.pilot_pos_import_v2_batches for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_import_v2_batches from public,anon,authenticated,service_role;
create trigger pilot_pos_import_v2_rows_immutable before update or delete on public.pilot_pos_import_v2_rows for each row execute function stock_internal.immutable_history();
alter table public.pilot_pos_import_v2_rows enable row level security;
create policy pilot_pos_import_v2_rows_read on public.pilot_pos_import_v2_rows for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_import_v2_rows from public,anon,authenticated,service_role;
create trigger pilot_pos_mapping_bindings_immutable before update or delete on public.pilot_pos_mapping_bindings for each row execute function stock_internal.immutable_history();
alter table public.pilot_pos_mapping_bindings enable row level security;
create policy pilot_pos_mapping_bindings_read on public.pilot_pos_mapping_bindings for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_mapping_bindings from public,anon,authenticated,service_role;
grant select on public.pilot_pos_mapping_series,public.pilot_pos_mapping_versions to authenticated;
grant select(id,owner_tenant_id,venue_id,source_system,schema_version,row_count,recorded_at) on public.pilot_pos_import_v2_batches to authenticated;
grant select(id,batch_id,owner_tenant_id,venue_id,ordinal,disposition,package_id,quantity_ml,observation_id,mapping_series_id,mapping_version_id) on public.pilot_pos_import_v2_rows to authenticated;
grant select(observation_id,owner_tenant_id,venue_id,series_id,version_id,reviewed_head_version_id,recorded_at) on public.pilot_pos_mapping_bindings to authenticated;

create function stock_internal.pos_mapping_time(v text) returns timestamptz language plpgsql immutable set search_path='' as $$
declare t timestamptz;begin
 if v is null or v !~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;
 t:=v::timestamptz;if not isfinite(t) or to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')<>v then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;return t;
exception when invalid_datetime_format or datetime_field_overflow then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end $$;
create function stock_internal.pos_mapping_ml(q text,n text,d text) returns integer language plpgsql immutable set search_path='' as $$
declare product numeric;den bigint;result_value numeric;begin
 if q is null or q !~ '^[1-9][0-9]{0,6}$' or q::bigint>1000000 or n is null or d is null
 or n !~ '^[1-9][0-9]{0,9}$' or d !~ '^[1-9][0-9]{0,9}$' or n::bigint>2147483647 or d::bigint>2147483647
 then raise exception using errcode='22023',message='POS_MAPPING_CONVERSION_INVALID';end if;
 product:=q::numeric*n::numeric;den:=d::bigint;
 if product>9223372036854775807 or mod(product,den)<>0 then raise exception using errcode='22023',message='POS_MAPPING_CONVERSION_INVALID';end if;
 result_value:=product/den;if result_value not between 1 and 30000 then raise exception using errcode='22023',message='POS_MAPPING_CONVERSION_INVALID';end if;return result_value::integer;
end $$;
create function stock_internal.pos_import_v2_parse(content text) returns jsonb language plpgsql immutable set search_path='' as $$
declare lines text[];fields text[];common text;parsed jsonb;result_value jsonb:='[]';n integer;begin
 if content is null or octet_length(content)>1048576 or replace(content,chr(10),'') ~ '[^ -~]' or strpos(content,'"')>0 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 lines:=string_to_array(case when right(content,1)=chr(10) then left(content,char_length(content)-1) else content end,chr(10));
 if lines[1] is distinct from 'source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at,source_item_id,source_item_kind'
 or coalesce(array_length(lines,1),0) not between 2 and 1001 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 common:='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at';
 for n in 2..array_length(lines,1) loop
 fields:=string_to_array(lines[n],',');if array_length(fields,1) is distinct from 9 or fields[9] not in ('catalog_item','open_item','special_request','unknown')
 or (fields[8]<>'' and not stock_internal.pos_import_ascii(fields[8],200)) then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 common:=common||chr(10)||array_to_string(fields[1:7],',');end loop;
 parsed:=stock_internal.pos_import_parse(common);
 for n in 2..array_length(lines,1) loop fields:=string_to_array(lines[n],',');result_value:=result_value||jsonb_build_array(parsed->(n-2)||jsonb_build_object('sourceItemId',fields[8],'sourceItemKind',fields[9]));end loop;return result_value;
end $$;
create function stock_internal.pos_import_v2_review_hash(rows_value jsonb) returns bytea language sql immutable set search_path='' as $$
 select pg_catalog.sha256(pg_catalog.convert_to('['||coalesce(string_agg(stock_internal.compact_fields(value,
 array['ordinal','sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt','disposition','reason','packageId','quantityMl','sourceItemId','sourceItemKind','interpretation','mappingSeriesId','mappingVersionId','mappingOrdinal','mappingHeadVersionId','mappingEffectiveFrom','mappingEffectiveTo','mappingNumeratorMl','mappingDenominatorUnits']),',' order by ordinality),'')||']','UTF8')) from jsonb_array_elements(rows_value) with ordinality
$$;
create function stock_internal.pos_csv_family_lock(t uuid,v uuid,source jsonb,nonwaiting boolean default false) returns void language plpgsql set search_path='' as $$
declare k text;begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='25000',message='POS_CSV_READ_COMMITTED_REQUIRED';end if;
 for k in select distinct jsonb_build_array(t,v,'synthetic_csv',x->>'sourceEventId',x->>'sourceRevision')::text from jsonb_array_elements(source) x order by 1 loop
 if nonwaiting then
 if not pg_try_advisory_xact_lock(hashtextextended(k,0)) then raise exception using errcode='40001',message='POS_CSV_FAMILY_RETRY';end if;
 else perform pg_advisory_xact_lock(hashtextextended(k,0));end if;end loop;
end $$;
create function stock_internal.pos_csv_family_check(t uuid,v uuid,schema_version integer,source jsonb) returns void language plpgsql set search_path='' as $$
begin
 if schema_version=1 and exists(select 1 from public.pilot_pos_import_v2_rows r join jsonb_array_elements(source) x on r.source_event_id=x->>'sourceEventId' and r.source_revision=x->>'sourceRevision' where r.owner_tenant_id=t and r.venue_id=v)
 or schema_version=2 and exists(select 1 from public.pilot_pos_import_rows r join jsonb_array_elements(source) x on r.source_event_id=x->>'sourceEventId' and r.source_revision=x->>'sourceRevision' where r.owner_tenant_id=t and r.venue_id=v)
 then raise exception using errcode='PT409',message='POS_CSV_VERSION_CONFLICT';end if;
end $$;
create function stock_internal.pos_import_v2_review(s jsonb,r jsonb) returns void language plpgsql immutable set search_path='' as $$
declare k text;begin
 if jsonb_typeof(r) is distinct from 'object' or (select count(*) from jsonb_object_keys(r))<>23
 or r-array['disposition','reason','packageId','quantityMl','interpretation','mappingSeriesId','mappingVersionId','mappingOrdinal','mappingHeadVersionId','mappingEffectiveFrom','mappingEffectiveTo','mappingNumeratorMl','mappingDenominatorUnits'] is distinct from s
 or jsonb_typeof(r->'reason') is distinct from 'string' or not stock_internal.pos_import_ascii(r->>'reason',200)
 or coalesce(r->>'disposition','') not in ('accepted','excluded','invalid') or coalesce(r->>'interpretation','') not in ('manual','mapped')
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 if r->>'disposition'='accepted' then
 if jsonb_typeof(r->'packageId') is distinct from 'string' or r->>'packageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 or jsonb_typeof(r->'quantityMl') is distinct from 'number' or r->>'quantityMl' !~ '^[1-9][0-9]{0,4}$' or (r->>'quantityMl')::integer>30000
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 elsif r->'packageId' is distinct from 'null'::jsonb or r->'quantityMl' is distinct from 'null'::jsonb or r->>'interpretation'<>'manual' then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 if r->>'interpretation'='manual' then
 foreach k in array array['mappingSeriesId','mappingVersionId','mappingOrdinal','mappingHeadVersionId','mappingEffectiveFrom','mappingEffectiveTo','mappingNumeratorMl','mappingDenominatorUnits'] loop
 if r->k is distinct from 'null'::jsonb then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;end loop;
 else
 if r->>'disposition'<>'accepted' or s->>'sourceItemKind'<>'catalog_item' or coalesce(s->>'sourceItemId','')='' then raise exception using errcode='22023',message='POS_MAPPING_MANUAL_REVIEW_REQUIRED';end if;
 foreach k in array array['mappingSeriesId','mappingVersionId','mappingHeadVersionId'] loop
 if jsonb_typeof(r->k) is distinct from 'string' or r->>k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;end loop;
 if jsonb_typeof(r->'mappingOrdinal') is distinct from 'number' or r->>'mappingOrdinal' !~ '^[1-9][0-9]{0,4}$' or (r->>'mappingOrdinal')::integer>10000
 or jsonb_typeof(r->'mappingNumeratorMl') is distinct from 'string' or jsonb_typeof(r->'mappingDenominatorUnits') is distinct from 'string'
 or stock_internal.pos_mapping_ml(s->>'quantity',r->>'mappingNumeratorMl',r->>'mappingDenominatorUnits')<>(r->>'quantityMl')::integer
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 perform stock_internal.pos_mapping_time(r->>'mappingEffectiveFrom');
 if r->'mappingEffectiveTo' is distinct from 'null'::jsonb then perform stock_internal.pos_mapping_time(r->>'mappingEffectiveTo');end if;
 end if;
end $$;
create function stock_internal.pos_mapping_validate_binding(r jsonb,t uuid,v uuid,first_commit boolean) returns void language plpgsql set search_path='' as $$
declare selected public.pilot_pos_mapping_versions%rowtype;head public.pilot_pos_mapping_versions%rowtype;series public.pilot_pos_mapping_series%rowtype;until_at timestamptz;begin
 if r->>'interpretation'='manual' then return;end if;
 select * into selected from public.pilot_pos_mapping_versions m where m.id=(r->>'mappingVersionId')::uuid and m.series_id=(r->>'mappingSeriesId')::uuid and m.owner_tenant_id=t and m.venue_id=v;
 select * into head from public.pilot_pos_mapping_versions m where m.id=(r->>'mappingHeadVersionId')::uuid and m.series_id=selected.series_id and m.owner_tenant_id=t and m.venue_id=v;
 select * into series from public.pilot_pos_mapping_series m where m.id=selected.series_id and m.owner_tenant_id=t and m.venue_id=v;
 if selected.id is null or head.id is null or series.id is null or head.ordinal<selected.ordinal
 or first_commit and head.id is distinct from (select m.id from public.pilot_pos_mapping_versions m where m.series_id=series.id order by m.ordinal desc limit 1)
 then raise exception using errcode='PT409',message='POS_MAPPING_REVIEW_STALE';end if;
 select m.effective_from into until_at from public.pilot_pos_mapping_versions m where m.series_id=series.id and m.ordinal=selected.ordinal+1 and m.ordinal<=head.ordinal;
 if series.source_item_id is distinct from r->>'sourceItemId' or series.source_unit is distinct from r->>'unit'
 or selected.package_id is distinct from (r->>'packageId')::uuid or selected.ordinal is distinct from (r->>'mappingOrdinal')::integer
 or selected.recipe_numerator_ml::text is distinct from r->>'mappingNumeratorMl' or selected.recipe_denominator_units::text is distinct from r->>'mappingDenominatorUnits'
 or selected.effective_from is distinct from stock_internal.pos_mapping_time(r->>'mappingEffectiveFrom')
 or coalesce(to_jsonb(to_char(until_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')),'null'::jsonb) is distinct from r->'mappingEffectiveTo'
 or stock_internal.pos_mapping_time(r->>'occurredAt')<selected.effective_from or until_at is not null and stock_internal.pos_mapping_time(r->>'occurredAt')>=until_at
 then raise exception using errcode='PT409',message='POS_MAPPING_REVIEW_STALE';end if;
end $$;
create function stock_internal.pos_import_v2_child(r jsonb) returns jsonb language sql immutable set search_path='' as $$
 select r-array['ordinal','disposition','reason']||jsonb_build_object('version',2,'kind','observe','sourceSystem','synthetic_csv_v2','sourceRef','Synthetic CSV v2 reviewed evidence','provenance','synthetic')
$$;
-- Current actor is locked before grant/parent/series/package acquisition, and
-- retained through commit/replay. No receiving-cost function is a dependency.
create function stock_internal.pos_c5_lock_actor() returns uuid language plpgsql security definer set search_path='' as $$
declare actor_id uuid;begin
 if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception using errcode='42501',message='POS_MAPPING_DENIED';end if;
 -- Shared membership admission is acquired before actor/grant/parent locks.
 -- 0164's ALWAYS statement trigger prevents grant membership changes until this
 -- transaction ends; try-lock contention demands a whole-transaction retry.
 perform scope_internal.grant_membership_gate(false);
 select a.id into actor_id from public.actors a where a.id=scope_internal.current_actor_id() and a.auth_user_id=auth.uid() and a.disabled_at is null for share;
 if actor_id is null then raise exception using errcode='42501',message='POS_MAPPING_DENIED';end if;return actor_id;
end $$;
create function public.pilot_commit_pos_mapping(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;replayed jsonb;s public.pilot_pos_mapping_series%rowtype;head public.pilot_pos_mapping_versions%rowtype;
 op uuid:=gen_random_uuid();version_id uuid:=gen_random_uuid();at_time timestamptz;starts timestamptz;n integer;result_value jsonb;command_key text;
begin
 perform stock_internal.pos_c5_lock_actor();
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');at_time:=clock_timestamp();
 if p_venue_id is null or p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>8192
 or exists(select 1 from public.stock_operations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and operation_key=p_operation_key and kind<>'pos_mapping') then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);replayed:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);if replayed is not null then return replayed;end if;
 if (select count(*) from jsonb_object_keys(p_command))<>12 or exists(select 1 from jsonb_object_keys(p_command) as supplied_keys(input_key) where input_key<>all(array['version','kind','sourceNamespace','seriesId','expectedHeadVersionId','sourceItemId','sourceUnit','effectiveFrom','packageId','recipeNumeratorMl','recipeDenominatorUnits','evidence']))
 or p_command->'version' is distinct from '1'::jsonb or p_command->>'kind' is distinct from 'mapping' or p_command->>'sourceNamespace' is distinct from 'synthetic_csv'
 or not stock_internal.pos_import_ascii(p_command->>'sourceItemId',200) or p_command->>'sourceItemId' ~ '[",]'
 or coalesce(p_command->>'sourceUnit','') !~ '^[a-z][a-z0-9_]{0,31}$' or not stock_internal.pos_import_ascii(p_command->>'evidence',200) or p_command->>'evidence' ~ '[",]'
 or jsonb_typeof(p_command->'recipeNumeratorMl') is distinct from 'string' or jsonb_typeof(p_command->'recipeDenominatorUnits') is distinct from 'string'
 or coalesce(p_command->>'recipeNumeratorMl','') !~ '^[1-9][0-9]{0,9}$' or coalesce(p_command->>'recipeDenominatorUnits','') !~ '^[1-9][0-9]{0,9}$'
 or (p_command->>'recipeNumeratorMl')::bigint>2147483647 or (p_command->>'recipeDenominatorUnits')::bigint>2147483647 then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;
 foreach command_key in array array['seriesId','sourceItemId','sourceUnit','effectiveFrom','packageId','recipeNumeratorMl','recipeDenominatorUnits','evidence'] loop
 if jsonb_typeof(p_command->command_key) is distinct from 'string' then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;end loop;
 foreach command_key in array array['seriesId','packageId'] loop
 if p_command->>command_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;end loop;
 if p_command->'expectedHeadVersionId' is distinct from 'null'::jsonb and (jsonb_typeof(p_command->'expectedHeadVersionId') is distinct from 'string'
 or coalesce(p_command->>'expectedHeadVersionId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end if;
 starts:=stock_internal.pos_mapping_time(p_command->>'effectiveFrom');
 perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(p_tenant_id,p_venue_id,'synthetic_csv',p_command->>'sourceItemId',p_command->>'sourceUnit')::text,1));
 select * into s from public.pilot_pos_mapping_series where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and source_namespace='synthetic_csv'
 and source_item_id=p_command->>'sourceItemId' and source_unit=p_command->>'sourceUnit' for update;
 if s.id is not null then
 select * into head from public.pilot_pos_mapping_versions where series_id=s.id order by ordinal desc limit 1;
 if s.id is distinct from (p_command->>'seriesId')::uuid or head.id is distinct from (p_command->>'expectedHeadVersionId')::uuid or starts<=head.effective_from then raise exception using errcode='PT409',message='POS_MAPPING_REVIEW_STALE';end if;
 else
 if p_command->'expectedHeadVersionId' is distinct from 'null'::jsonb then raise exception using errcode='PT409',message='POS_MAPPING_REVIEW_STALE';end if;
 s.id:=(p_command->>'seriesId')::uuid;
 end if;
 n:=coalesce(head.ordinal,0)+1;if n>10000 then raise exception using errcode='54000',message='POS_MAPPING_LIMIT';end if;
 perform 1 from public.pilot_catalog_approvals a where a.business_id=p_tenant_id and a.venue_id=p_venue_id and a.package_id=(p_command->>'packageId')::uuid
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) order by a.id limit 1 for share;
 if not found then raise exception using errcode='22023',message='POS_MAPPING_PACKAGE_UNAVAILABLE';end if;
 result_value:=jsonb_build_object('version',1,'kind','pos_mapping','operationKey',p_operation_key,'tenantId',p_tenant_id,'venueId',p_venue_id,'actorId',g.actor_id,
 'seriesId',s.id,'versionId',version_id,'ordinal',n,'command',p_command,'stockEffect','none','replayed',false);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'pos_mapping',payload,result_value,at_time);
 if head.id is null then insert into public.pilot_pos_mapping_series values(s.id,p_tenant_id,p_venue_id,'synthetic_csv',p_command->>'sourceItemId',p_command->>'sourceUnit',op,at_time);end if;
 insert into public.pilot_pos_mapping_versions values(version_id,s.id,p_tenant_id,p_venue_id,n,head.id,(p_command->>'packageId')::uuid,
 (p_command->>'recipeNumeratorMl')::bigint,(p_command->>'recipeDenominatorUnits')::bigint,starts,g.actor_id,p_command->>'evidence',op,at_time);
 perform stock_internal.check_operation(op);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='22023',message='POS_MAPPING_INVALID';end $$;
create function stock_internal.commit_pos_import_v2(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;replayed jsonb;source jsonb;r jsonb;s jsonb;n integer;at_time timestamptz;
 op uuid:=gen_random_uuid();batch uuid:=gen_random_uuid();obs uuid;existing public.pilot_pos_observations%rowtype;
 child jsonb;child_op uuid;child_key uuid;child_receipt jsonb;rows_receipt jsonb:='[]';lineage jsonb:='[]';entry jsonb;result_value jsonb;content_hash bytea;review_hash bytea;
begin
 perform stock_internal.pos_c5_lock_actor();
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');at_time:=clock_timestamp();
 if p_venue_id is null or p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>3145728
 or exists(select 1 from public.stock_operations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and operation_key=p_operation_key and kind<>'pos_import_v2') then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);replayed:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);if replayed is not null then return replayed;end if;
 if (select count(*) from jsonb_object_keys(p_command))<>10 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(array['version','kind','sourceSystem','schemaVersion','fileName','content','contentSha256','reviewSha256','rights','rows']))
 or p_command->'version' is distinct from '2'::jsonb or p_command->>'kind' is distinct from 'import' or p_command->'schemaVersion' is distinct from '2'::jsonb
 or p_command->>'sourceSystem' is distinct from 'synthetic_csv_v2' or p_command->>'rights' is distinct from 'synthetic_fixture_owned'
 or jsonb_typeof(p_command->'fileName') is distinct from 'string' or not stock_internal.pos_import_ascii(p_command->>'fileName',200)
 or jsonb_typeof(p_command->'content') is distinct from 'string' or jsonb_typeof(p_command->'rows') is distinct from 'array'
 or coalesce(p_command->>'contentSha256','') !~ '^[0-9a-f]{64}$' or coalesce(p_command->>'reviewSha256','') !~ '^[0-9a-f]{64}$'
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 source:=stock_internal.pos_import_v2_parse(p_command->>'content');content_hash:=pg_catalog.sha256(pg_catalog.convert_to(p_command->>'content','UTF8'));
 review_hash:=stock_internal.pos_import_v2_review_hash(p_command->'rows');
 if jsonb_array_length(source)<>jsonb_array_length(p_command->'rows') or encode(content_hash,'hex')<>p_command->>'contentSha256' or encode(review_hash,'hex')<>p_command->>'reviewSha256' then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 -- Dispatcher already holds authority then sorted family locks. Lock all series
 -- before any approvals, and reread heads after the locks were acquired.
 perform 1 from public.pilot_pos_mapping_series m where m.owner_tenant_id=p_tenant_id and m.venue_id=p_venue_id
 and m.id in(select (x->>'mappingSeriesId')::uuid from jsonb_array_elements(p_command->'rows') x where x->>'interpretation'='mapped') order by m.id for update;
 perform 1 from public.pilot_catalog_approvals a where a.business_id=p_tenant_id and a.venue_id=p_venue_id
 and a.package_id in(select (x->>'packageId')::uuid from jsonb_array_elements(p_command->'rows') x where x->>'disposition'='accepted')
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) order by a.id for share;
 for n in 0..jsonb_array_length(source)-1 loop
 s:=source->n;r:=p_command->'rows'->n;obs:=null;perform stock_internal.pos_import_v2_review(s,r);
 if stock_internal.pos_mapping_time(s->>'occurredAt')>at_time then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 if exists(select 1 from public.pilot_pos_import_v2_rows prior where prior.owner_tenant_id=p_tenant_id and prior.venue_id=p_venue_id
 and prior.source_event_id=s->>'sourceEventId' and prior.source_revision=s->>'sourceRevision' and (prior.source_record-'ordinal') is distinct from (s-'ordinal')) then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
 if r->>'interpretation'='mapped' then
 if exists(select 1 from jsonb_array_elements(source) x where x->>'sourceEventId'=s->>'sourceEventId' and x->>'sourceRevision'<>s->>'sourceRevision')
 or exists(select 1 from public.pilot_pos_import_v2_rows x where x.owner_tenant_id=p_tenant_id and x.venue_id=p_venue_id and x.source_event_id=s->>'sourceEventId' and x.source_revision<>s->>'sourceRevision')
 or exists(select 1 from public.pilot_pos_import_rows x where x.owner_tenant_id=p_tenant_id and x.venue_id=p_venue_id and x.source_event_id=s->>'sourceEventId' and x.source_revision<>s->>'sourceRevision')
 then raise exception using errcode='PT409',message='POS_MAPPING_MANUAL_REVIEW_REQUIRED';end if;
 perform stock_internal.pos_mapping_validate_binding(r,p_tenant_id,p_venue_id,true);
 end if;
 if r->>'disposition'='accepted' then
 perform 1 from public.pilot_catalog_approvals a where a.business_id=p_tenant_id and a.venue_id=p_venue_id and a.package_id=(r->>'packageId')::uuid
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) order by a.id limit 1 for share;
 if not found then raise exception using errcode='22023',message='POS_IMPORT_PACKAGE_UNAVAILABLE';end if;
 child:=stock_internal.pos_import_v2_child(r);
 select * into existing from public.pilot_pos_observations p where p.owner_tenant_id=p_tenant_id and p.venue_id=p_venue_id and p.source_system='synthetic_csv_v2' and p.source_event_id=s->>'sourceEventId' and p.source_revision=s->>'sourceRevision' for update;
 if found then
 if existing.payload_sha256<>pg_catalog.sha256(pg_catalog.convert_to(child::text,'UTF8')) then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;obs:=existing.id;
 else
 obs:=gen_random_uuid();child_op:=gen_random_uuid();child_key:=gen_random_uuid();
 child_receipt:=jsonb_build_object('version',1,'kind','pos_corroboration','action','observe','operationKey',child_key,'tenantId',p_tenant_id,'venueId',p_venue_id,'actorId',g.actor_id,'stockEffect','none','replayed',false,'observationId',obs);
 perform stock_internal.save_physical_operation(child_op,p_tenant_id,p_venue_id,child_key,g,'pos_observe',stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,child),child_receipt,at_time);
 insert into public.pilot_pos_observations values(obs,p_tenant_id,p_venue_id,child_op,'synthetic_csv_v2',s->>'sourceEventId',s->>'sourceRevision',(r->>'packageId')::uuid,(r->>'quantityMl')::integer,s->>'financialStatus',(s->>'occurredAt')::timestamptz,at_time,'Synthetic CSV v2 reviewed evidence','synthetic',pg_catalog.sha256(pg_catalog.convert_to(child::text,'UTF8')));
 if r->>'interpretation'='mapped' then insert into public.pilot_pos_mapping_bindings values(obs,p_tenant_id,p_venue_id,(r->>'mappingSeriesId')::uuid,(r->>'mappingVersionId')::uuid,(r->>'mappingHeadVersionId')::uuid,r-array['ordinal','reason','disposition'],at_time);end if;
 end if;
 end if;
 lineage:=lineage||jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'source',s,'review',r,'observationId',obs));
 rows_receipt:=rows_receipt||jsonb_build_array(jsonb_build_object('ordinal',n+1,'disposition',r->'disposition','observationId',obs,'mappingSeriesId',r->'mappingSeriesId','mappingVersionId',r->'mappingVersionId'));
 end loop;
 result_value:=jsonb_build_object('version',2,'kind','pos_import_v2','operationKey',p_operation_key,'tenantId',p_tenant_id,'venueId',p_venue_id,'actorId',g.actor_id,'batchId',batch,'sourceSha256',encode(content_hash,'hex'),'reviewSha256',encode(review_hash,'hex'),'stockEffect','none','replayed',false,'rows',rows_receipt);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'pos_import_v2',payload,result_value,at_time);
 insert into public.pilot_pos_import_v2_batches values(batch,p_tenant_id,p_venue_id,g.actor_id,op,p_command->>'fileName','synthetic_csv_v2',2,'synthetic_fixture_owned',p_command->>'content',content_hash,review_hash,jsonb_array_length(source),at_time);
 for entry in select value from jsonb_array_elements(lineage) loop s:=entry->'source';r:=entry->'review';
 insert into public.pilot_pos_import_v2_rows values((entry->>'id')::uuid,batch,p_tenant_id,p_venue_id,(s->>'ordinal')::integer,s->>'sourceEventId',s->>'sourceRevision',s,r,r->>'disposition',(r->>'packageId')::uuid,(r->>'quantityMl')::integer,(entry->>'observationId')::uuid,(r->>'mappingSeriesId')::uuid,(r->>'mappingVersionId')::uuid);end loop;
 perform stock_internal.check_operation(op);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end $$;

-- Preserve the exact old function OID/body privately; no authenticated alternate
-- route can call it without the family locks. The down restores this same OID.
alter function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) set schema stock_internal;
alter function stock_internal.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) rename to commit_pos_import_v1;
revoke all on function stock_internal.commit_pos_import_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_commit_pos_import(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;source jsonb;saved_kind text;begin
 -- Authority locks precede EVERY family lock, in both versions. Old v1's own
 -- authority lock is reentrant; no inverted lock order or stale replay bypass.
 perform stock_internal.pos_c5_lock_actor();
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');
 if p_venue_id is null or p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>3145728 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 select kind into saved_kind from public.stock_operations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id and operation_key=p_operation_key;
 if p_command->'version'='1'::jsonb then
 if saved_kind is not null then return stock_internal.commit_pos_import_v1(p_tenant_id,p_venue_id,p_operation_key,p_command);end if;
 source:=stock_internal.pos_import_parse(p_command->>'content');perform stock_internal.pos_csv_family_lock(p_tenant_id,p_venue_id,source);perform stock_internal.pos_csv_family_check(p_tenant_id,p_venue_id,1,source);
 return stock_internal.commit_pos_import_v1(p_tenant_id,p_venue_id,p_operation_key,p_command);
 elsif p_command->'version'='2'::jsonb then
 if saved_kind is not null then return stock_internal.commit_pos_import_v2(p_tenant_id,p_venue_id,p_operation_key,p_command);end if;
 source:=stock_internal.pos_import_v2_parse(p_command->>'content');perform stock_internal.pos_csv_family_lock(p_tenant_id,p_venue_id,source);perform stock_internal.pos_csv_family_check(p_tenant_id,p_venue_id,2,source);
 return stock_internal.commit_pos_import_v2(p_tenant_id,p_venue_id,p_operation_key,p_command);
 end if;raise exception using errcode='22023',message='POS_IMPORT_INVALID';end $$;
alter function stock_internal.check_operation(uuid) rename to check_operation_0165;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;c jsonb;b public.pilot_pos_import_v2_batches%rowtype;r public.pilot_pos_import_v2_rows%rowtype;
 mv public.pilot_pos_mapping_versions%rowtype;series public.pilot_pos_mapping_series%rowtype;p public.pilot_pos_observations%rowtype;child_op public.stock_operations%rowtype;
 binding public.pilot_pos_mapping_bindings%rowtype;v1_batch public.pilot_pos_import_batches%rowtype;v1_row public.pilot_pos_import_rows%rowtype;parent_op uuid;parent_count integer:=0;source jsonb;expected jsonb:='[]';expected_rows jsonb:='[]';child jsonb;begin
 perform stock_internal.check_operation_0165(p_id);
 select * into o from public.stock_operations where id=p_id;if not found then return;end if;c:=o.canonical_payload->4;
 if o.kind is distinct from 'pos_observe' and exists(select 1 from public.pilot_pos_observations attached where attached.operation_id=o.id and attached.source_system in('synthetic_csv_v1','synthetic_csv_v2')) then raise exception using errcode='23514',message='POS_CSV_OBSERVATION_BINDING';end if;
 if o.kind='pos_import' then
 select * into v1_batch from public.pilot_pos_import_batches where operation_id=o.id;
 if c is distinct from jsonb_build_object('version',1,'kind','import','sourceSystem','synthetic_csv_v1','schemaVersion',1,'fileName',v1_batch.file_name,'content',v1_batch.content,'contentSha256',encode(v1_batch.content_sha256,'hex'),'reviewSha256',encode(v1_batch.review_sha256,'hex'),'rights',v1_batch.rights,'rows',c->'rows')
 or o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c) then raise exception using errcode='23514',message='POS_IMPORT_ENVELOPE_BINDING';end if;
 source:=stock_internal.pos_import_parse(v1_batch.content);
 perform stock_internal.pos_csv_family_lock(o.owner_tenant_id,o.venue_id,source,true);
 perform stock_internal.pos_csv_family_check(o.owner_tenant_id,o.venue_id,1,source);
 -- Validate reused child evidence inline; only reverse child checks call parents.
 -- The original child's actor/time may differ from this later importing parent.
 for v1_row in select * from public.pilot_pos_import_rows where batch_id=v1_batch.id and disposition='accepted' order by ordinal loop
 select * into p from public.pilot_pos_observations where id=v1_row.observation_id;
 select * into child_op from public.stock_operations where id=p.operation_id;
 child:=jsonb_build_object('version',1,'kind','observe','sourceSystem','synthetic_csv_v1','sourceEventId',v1_row.source_record->'sourceEventId','sourceRevision',v1_row.source_record->'sourceRevision',
 'itemLabel',v1_row.source_record->'itemLabel','sourceQuantity',v1_row.source_record->'quantity','sourceUnit',v1_row.source_record->'unit','interpretationVersion',1,'packageId',v1_row.package_id,'quantityMl',v1_row.quantity_ml,
 'financialStatus',v1_row.source_record->'financialStatus','occurredAt',v1_row.source_record->'occurredAt','sourceRef','Synthetic CSV v1 reviewed evidence','provenance','synthetic');
 if p.id is null or p.owner_tenant_id is distinct from v1_row.owner_tenant_id or p.venue_id is distinct from v1_row.venue_id or p.source_system is distinct from 'synthetic_csv_v1'
 or p.source_event_id is distinct from v1_row.source_event_id or p.source_revision is distinct from v1_row.source_revision or p.package_id is distinct from v1_row.package_id or p.quantity_ml is distinct from v1_row.quantity_ml
 or p.financial_status is distinct from v1_row.source_record->>'financialStatus' or p.occurred_at is distinct from (v1_row.source_record->>'occurredAt')::timestamptz
 or p.source_ref is distinct from 'Synthetic CSV v1 reviewed evidence' or p.provenance is distinct from 'synthetic' or p.recorded_at is distinct from child_op.committed_at
 or p.payload_sha256 is distinct from pg_catalog.sha256(pg_catalog.convert_to(child::text,'UTF8')) or child_op.id is null or child_op.kind is distinct from 'pos_observe'
 or child_op.owner_tenant_id is distinct from p.owner_tenant_id or child_op.venue_id is distinct from p.venue_id
 or child_op.canonical_payload is distinct from stock_internal.command_payload(p.owner_tenant_id,p.venue_id,child_op.actor_id,child)
 or child_op.result is distinct from jsonb_build_object('version',1,'kind','pos_corroboration','action','observe','operationKey',child_op.operation_key,'tenantId',p.owner_tenant_id,'venueId',p.venue_id,'actorId',child_op.actor_id,'stockEffect','none','replayed',false,'observationId',p.id)
 then raise exception using errcode='23514',message='POS_IMPORT_V1_OBSERVATION_BINDING';end if;
 perform stock_internal.check_operation_0165(child_op.id);
 end loop;return;
 elsif o.kind='pos_mapping' then
 select * into mv from public.pilot_pos_mapping_versions where operation_id=o.id;
 select * into series from public.pilot_pos_mapping_series where id=mv.series_id;
 if mv.id is null or series.id is null or mv.effective_from is distinct from stock_internal.pos_mapping_time(c->>'effectiveFrom') or mv.owner_tenant_id<>o.owner_tenant_id or mv.venue_id is distinct from o.venue_id
 or series.owner_tenant_id<>o.owner_tenant_id or series.venue_id is distinct from o.venue_id or mv.reviewer_actor_id<>o.actor_id or mv.reviewed_at<>o.committed_at
 or (select count(*) from public.pilot_pos_mapping_series claimed_series where claimed_series.creation_operation_id=o.id)<>(case when mv.ordinal=1 then 1 else 0 end)
 or (mv.ordinal=1 and (mv.expected_head_version_id is not null or series.creation_operation_id<>o.id or series.created_at<>o.committed_at))
 or (mv.ordinal>1 and not exists(select 1 from public.pilot_pos_mapping_versions prev where prev.id=mv.expected_head_version_id and prev.series_id=mv.series_id and prev.ordinal=mv.ordinal-1 and prev.effective_from<mv.effective_from))
 or c is distinct from jsonb_build_object('version',1,'kind','mapping','sourceNamespace','synthetic_csv','seriesId',series.id,'expectedHeadVersionId',mv.expected_head_version_id,
 'sourceItemId',series.source_item_id,'sourceUnit',series.source_unit,'effectiveFrom',to_char(mv.effective_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
 'packageId',mv.package_id,'recipeNumeratorMl',mv.recipe_numerator_ml::text,'recipeDenominatorUnits',mv.recipe_denominator_units::text,'evidence',mv.evidence)
 or o.result is distinct from jsonb_build_object('version',1,'kind','pos_mapping','operationKey',o.operation_key,'tenantId',o.owner_tenant_id,'venueId',o.venue_id,'actorId',o.actor_id,
 'seriesId',series.id,'versionId',mv.id,'ordinal',mv.ordinal,'command',c,'stockEffect','none','replayed',false)
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 then raise exception using errcode='23514',message='POS_MAPPING_BINDING';end if;return;
 elsif o.kind='pos_observe' and (c->>'sourceSystem' in('synthetic_csv_v1','synthetic_csv_v2') or exists(select 1 from public.pilot_pos_observations attached where attached.operation_id=o.id and attached.source_system in('synthetic_csv_v1','synthetic_csv_v2'))) then
 if current_setting('transaction_isolation')<>'read committed' then raise exception using errcode='25000',message='POS_CSV_READ_COMMITTED_REQUIRED';end if;
 select * into p from public.pilot_pos_observations attached where attached.operation_id=o.id;
 if (select count(*) from public.pilot_pos_observations attached where attached.operation_id=o.id)<>1
 or p.source_system not in('synthetic_csv_v1','synthetic_csv_v2') or c->>'sourceSystem' is distinct from p.source_system
 or p.owner_tenant_id is distinct from o.owner_tenant_id or p.venue_id is distinct from o.venue_id
 then raise exception using errcode='23514',message='POS_CSV_OBSERVATION_BINDING';end if;
 if p.source_system='synthetic_csv_v1' then
 for parent_op in
 select distinct import_batch.operation_id from public.pilot_pos_import_rows import_row
 join public.pilot_pos_import_batches import_batch on (import_batch.id,import_batch.owner_tenant_id,import_batch.venue_id)=(import_row.batch_id,import_row.owner_tenant_id,import_row.venue_id)
 join public.pilot_pos_observations attached_obs on attached_obs.id=import_row.observation_id
 join public.stock_operations parent_operation on parent_operation.id=import_batch.operation_id
 where attached_obs.operation_id=p_id and attached_obs.source_system='synthetic_csv_v1' and import_row.disposition='accepted'
 and (import_row.owner_tenant_id,import_row.venue_id,import_row.source_event_id,import_row.source_revision)=(attached_obs.owner_tenant_id,attached_obs.venue_id,attached_obs.source_event_id,attached_obs.source_revision)
 and parent_operation.kind='pos_import' and (parent_operation.owner_tenant_id,parent_operation.venue_id)=(import_batch.owner_tenant_id,import_batch.venue_id)
 order by import_batch.operation_id loop parent_count:=parent_count+1;perform stock_internal.check_operation(parent_op);end loop;
 else
 for parent_op in
 select distinct import_batch.operation_id from public.pilot_pos_import_v2_rows import_row
 join public.pilot_pos_import_v2_batches import_batch on (import_batch.id,import_batch.owner_tenant_id,import_batch.venue_id)=(import_row.batch_id,import_row.owner_tenant_id,import_row.venue_id)
 join public.pilot_pos_observations attached_obs on attached_obs.id=import_row.observation_id
 join public.stock_operations parent_operation on parent_operation.id=import_batch.operation_id
 where attached_obs.operation_id=p_id and attached_obs.source_system='synthetic_csv_v2' and import_row.disposition='accepted'
 and (import_row.owner_tenant_id,import_row.venue_id,import_row.source_event_id,import_row.source_revision)=(attached_obs.owner_tenant_id,attached_obs.venue_id,attached_obs.source_event_id,attached_obs.source_revision)
 and parent_operation.kind='pos_import_v2' and (parent_operation.owner_tenant_id,parent_operation.venue_id)=(import_batch.owner_tenant_id,import_batch.venue_id)
 order by import_batch.operation_id loop parent_count:=parent_count+1;perform stock_internal.check_operation(parent_op);end loop;
 end if;
 if parent_count=0 then raise exception using errcode='23514',message='POS_CSV_ACCEPTED_PARENT_REQUIRED';end if;return;
 elsif o.kind<>'pos_import_v2' then return;end if;
 select * into b from public.pilot_pos_import_v2_batches where operation_id=o.id;
 if o.canonical_payload is distinct from stock_internal.command_payload(o.owner_tenant_id,o.venue_id,o.actor_id,c)
 or b.id is null or b.owner_tenant_id<>o.owner_tenant_id or b.venue_id is distinct from o.venue_id or b.actor_id<>o.actor_id or b.recorded_at<>o.committed_at
 or jsonb_typeof(c->'rows') is distinct from 'array' or (select count(*) from public.pilot_pos_import_v2_rows where batch_id=b.id)<>b.row_count
 or b.row_count<>jsonb_array_length(c->'rows') or b.content_sha256<>pg_catalog.sha256(pg_catalog.convert_to(b.content,'UTF8'))
 or b.review_sha256<>stock_internal.pos_import_v2_review_hash(c->'rows')
 or c is distinct from jsonb_build_object('version',2,'kind','import','sourceSystem','synthetic_csv_v2','schemaVersion',2,'fileName',b.file_name,'content',b.content,
 'contentSha256',encode(b.content_sha256,'hex'),'reviewSha256',encode(b.review_sha256,'hex'),'rights',b.rights,'rows',c->'rows')
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 or exists(select 1 from public.receipts where operation_id=o.id) or exists(select 1 from public.pilot_pos_observations where operation_id=o.id)
 then raise exception using errcode='23514',message='POS_IMPORT_V2_BINDING';end if;
 source:=stock_internal.pos_import_v2_parse(b.content);
 if jsonb_array_length(source)<>b.row_count then raise exception using errcode='23514',message='POS_IMPORT_V2_COMPLETENESS';end if;
 perform stock_internal.pos_csv_family_lock(o.owner_tenant_id,o.venue_id,source,true);
 perform stock_internal.pos_csv_family_check(o.owner_tenant_id,o.venue_id,2,source);
 for r in select * from public.pilot_pos_import_v2_rows where batch_id=b.id order by ordinal loop
 perform stock_internal.pos_import_v2_review(source->(r.ordinal-1),r.review_record);
 if r.owner_tenant_id<>b.owner_tenant_id or r.venue_id<>b.venue_id or r.source_record is distinct from source->(r.ordinal-1)
 or r.review_record is distinct from c->'rows'->(r.ordinal-1) or r.source_event_id is distinct from r.source_record->>'sourceEventId' or r.source_revision is distinct from r.source_record->>'sourceRevision'
 or r.disposition is distinct from r.review_record->>'disposition' or r.package_id is distinct from (r.review_record->>'packageId')::uuid or r.quantity_ml is distinct from (r.review_record->>'quantityMl')::integer
 or r.mapping_series_id is distinct from (r.review_record->>'mappingSeriesId')::uuid or r.mapping_version_id is distinct from (r.review_record->>'mappingVersionId')::uuid
 or exists(select 1 from public.pilot_pos_import_v2_rows prior where prior.owner_tenant_id=r.owner_tenant_id and prior.venue_id=r.venue_id and prior.source_event_id=r.source_event_id and prior.source_revision=r.source_revision and (prior.source_record-'ordinal') is distinct from (r.source_record-'ordinal'))
 then raise exception using errcode='23514',message='POS_IMPORT_V2_ROW_BINDING';end if;
 -- Historical checks use the immutable reviewed head, NOT today's current head
 -- or package approval. Later appends cannot invalidate a committed receipt.
 perform stock_internal.pos_mapping_validate_binding(r.review_record,b.owner_tenant_id,b.venue_id,false);
 if r.disposition='accepted' then
 select * into p from public.pilot_pos_observations where id=r.observation_id;
 select * into child_op from public.stock_operations where id=p.operation_id;child:=stock_internal.pos_import_v2_child(r.review_record);
 if p.id is null or p.owner_tenant_id<>b.owner_tenant_id or p.venue_id<>b.venue_id or p.source_system<>'synthetic_csv_v2'
 or p.source_event_id<>r.source_event_id or p.source_revision<>r.source_revision or p.package_id<>r.package_id or p.quantity_ml<>r.quantity_ml
 or p.financial_status is distinct from r.source_record->>'financialStatus' or p.occurred_at is distinct from (r.source_record->>'occurredAt')::timestamptz
 or p.source_ref<>'Synthetic CSV v2 reviewed evidence' or p.provenance<>'synthetic' or p.recorded_at<>child_op.committed_at
 or p.payload_sha256<>pg_catalog.sha256(pg_catalog.convert_to(child::text,'UTF8')) or child_op.id is null or child_op.kind<>'pos_observe'
 or child_op.owner_tenant_id is distinct from p.owner_tenant_id or child_op.venue_id is distinct from p.venue_id or child_op.canonical_payload is distinct from stock_internal.command_payload(p.owner_tenant_id,p.venue_id,child_op.actor_id,child)
 or child_op.result is distinct from jsonb_build_object('version',1,'kind','pos_corroboration','action','observe','operationKey',child_op.operation_key,'tenantId',child_op.owner_tenant_id,'venueId',child_op.venue_id,'actorId',child_op.actor_id,'stockEffect','none','replayed',false,'observationId',p.id)
 then raise exception using errcode='23514',message='POS_IMPORT_V2_OBSERVATION_BINDING';end if;
 perform stock_internal.check_operation_0165(child_op.id);
 select * into binding from public.pilot_pos_mapping_bindings where observation_id=p.id;
 if r.mapping_version_id is not null then
 if binding.observation_id is null or binding.owner_tenant_id<>b.owner_tenant_id or binding.venue_id<>b.venue_id or binding.series_id<>r.mapping_series_id or binding.version_id<>r.mapping_version_id
 or binding.reviewed_head_version_id is distinct from (r.review_record->>'mappingHeadVersionId')::uuid or binding.binding_record is distinct from r.review_record-array['ordinal','reason','disposition']
 or binding.recorded_at<>p.recorded_at then raise exception using errcode='23514',message='POS_MAPPING_OBSERVATION_BINDING';end if;
 elsif binding.observation_id is not null then raise exception using errcode='23514',message='POS_MAPPING_MANUAL_BINDING_FORBIDDEN';end if;
 end if;
 expected_rows:=expected_rows||jsonb_build_array(r.review_record);
 expected:=expected||jsonb_build_array(jsonb_build_object('ordinal',r.ordinal,'disposition',r.disposition,'observationId',r.observation_id,'mappingSeriesId',r.mapping_series_id,'mappingVersionId',r.mapping_version_id));
 end loop;
 if expected_rows is distinct from c->'rows' or o.result is distinct from jsonb_build_object('version',2,'kind','pos_import_v2','operationKey',o.operation_key,'tenantId',o.owner_tenant_id,'venueId',o.venue_id,'actorId',o.actor_id,'batchId',b.id,'sourceSha256',encode(b.content_sha256,'hex'),'reviewSha256',encode(b.review_sha256,'hex'),'stockEffect','none','replayed',false,'rows',expected)
 then raise exception using errcode='23514',message='POS_IMPORT_V2_RECEIPT_BINDING';end if;
end $$;
create function stock_internal.pos_c5_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare op uuid;expected_kind text;k text;begin
 if tg_table_name='pilot_pos_mapping_series' then op:=new.creation_operation_id;expected_kind:='pos_mapping';
 elsif tg_table_name='pilot_pos_mapping_versions' then op:=new.operation_id;expected_kind:='pos_mapping';
 elsif tg_table_name='pilot_pos_import_v2_batches' then op:=new.operation_id;expected_kind:='pos_import_v2';
 elsif tg_table_name='pilot_pos_import_v2_rows' then select operation_id into op from public.pilot_pos_import_v2_batches where id=new.batch_id;expected_kind:='pos_import_v2';
 elsif tg_table_name='pilot_pos_mapping_bindings' then select operation_id into op from public.pilot_pos_observations where id=new.observation_id and source_system='synthetic_csv_v2';
 if not found then raise exception using errcode='23514',message='POS_MAPPING_BINDING_REQUIRES_V2';end if;expected_kind:='pos_observe';
 else if new.source_system not in('synthetic_csv_v1','synthetic_csv_v2') then return null;end if;op:=new.operation_id;expected_kind:='pos_observe';end if;
 select kind into k from public.stock_operations where id=op;if k is distinct from expected_kind then raise exception using errcode='23514',message='POS_C5_PARENT_REQUIRED';end if;
 perform stock_internal.check_operation(op);return null;
end $$;
create constraint trigger pilot_pos_mapping_series_integrity after insert on public.pilot_pos_mapping_series
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
create constraint trigger pilot_pos_mapping_versions_integrity after insert on public.pilot_pos_mapping_versions
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
create constraint trigger pilot_pos_import_v2_batches_integrity after insert on public.pilot_pos_import_v2_batches
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
create constraint trigger pilot_pos_import_v2_rows_integrity after insert on public.pilot_pos_import_v2_rows
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
create constraint trigger pilot_pos_mapping_bindings_integrity after insert on public.pilot_pos_mapping_bindings
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
create constraint trigger pilot_pos_observations_integrity after insert on public.pilot_pos_observations
 deferrable initially deferred for each row execute function stock_internal.pos_c5_changed();
revoke all on function stock_internal.pos_c5_lock_actor(),stock_internal.pos_mapping_time(text),stock_internal.pos_mapping_ml(text,text,text),stock_internal.pos_import_v2_parse(text),
 stock_internal.pos_import_v2_review_hash(jsonb),stock_internal.pos_csv_family_lock(uuid,uuid,jsonb,boolean),stock_internal.pos_csv_family_check(uuid,uuid,integer,jsonb),
 stock_internal.pos_import_v2_review(jsonb,jsonb),stock_internal.pos_mapping_validate_binding(jsonb,uuid,uuid,boolean),stock_internal.pos_import_v2_child(jsonb),
 stock_internal.commit_pos_import_v1(uuid,uuid,uuid,jsonb),stock_internal.commit_pos_import_v2(uuid,uuid,uuid,jsonb),
 stock_internal.check_operation(uuid),stock_internal.check_operation_0165(uuid),stock_internal.pos_c5_changed() from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb),public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb),public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) to authenticated;
comment on function public.pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb) is 'Append-only reviewed synthetic CSV item/unit mapping. No Toast compatibility or stock effect.';
comment on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) is 'Version dispatcher preserving strict v1 replay and opt-in mapped/manual v2 with shared scoped CSV event identity. No stock effect.';
-- Existing immutable CSV evidence is validated, never repaired/backfilled.
-- The tables were locked before DDL, so no concurrent retained attachment escapes.
do $$declare historical_operation uuid;begin
 for historical_operation in
 select distinct operation.id from public.stock_operations operation
 left join public.pilot_pos_observations attached on attached.operation_id=operation.id
 where operation.kind in('pos_import','pos_import_v2')
 or attached.source_system in('synthetic_csv_v1','synthetic_csv_v2')
 or operation.kind='pos_observe' and operation.canonical_payload->4->>'sourceSystem' in('synthetic_csv_v1','synthetic_csv_v2')
 order by operation.id loop perform stock_internal.check_operation(historical_operation);end loop;
end $$;
notify pgrst,'reload schema';
