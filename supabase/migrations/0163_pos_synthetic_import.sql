-- Restricted synthetic CSV evidence only. This command never owns physical stock.
alter table public.pilot_pos_observations drop constraint pilot_pos_observations_source_system_check;
alter table public.pilot_pos_observations add constraint pilot_pos_observations_source_system_check
 check(source_system in ('manual_pos','synthetic_toast','synthetic_csv_v1'));
alter table public.pilot_pos_observations add constraint pilot_pos_observations_import_scope_uq unique(id,owner_tenant_id,venue_id);
alter table public.stock_operations drop constraint stock_operations_kind_check;
alter table public.stock_operations add constraint stock_operations_kind_check check(kind in
 ('receive','reverse','replace','physical_materialize','physical_service','physical_count','count_session',
 'collection_identity','collection_location','collection_move','collection_photo','personal_receive','pos_observe','pos_link','pos_import'));

create table public.pilot_pos_import_batches (
 id uuid primary key,owner_tenant_id uuid not null,venue_id uuid not null,actor_id uuid not null references public.actors(id) on delete restrict,
 operation_id uuid not null unique,file_name text not null check(char_length(file_name) between 1 and 200),
 source_system text not null check(source_system='synthetic_csv_v1'),schema_version integer not null check(schema_version=1),
 rights text not null check(rights='synthetic_fixture_owned'),content text not null check(octet_length(content)<=1048576),
 content_sha256 bytea not null check(octet_length(content_sha256)=32) check(content_sha256=pg_catalog.sha256(pg_catalog.convert_to(content,'UTF8'))),review_sha256 bytea not null check(octet_length(review_sha256)=32),
 row_count integer not null check(row_count between 1 and 1000),recorded_at timestamptz not null,
 unique(id,owner_tenant_id,venue_id),
 foreign key(venue_id,owner_tenant_id) references public.venues(id,business_id) on delete restrict,
 foreign key(operation_id,owner_tenant_id) references public.stock_operations(id,owner_tenant_id) on delete restrict
);
create index pilot_pos_import_batches_scope_idx on public.pilot_pos_import_batches(owner_tenant_id,venue_id,id);
create index pilot_pos_import_batches_venue_idx on public.pilot_pos_import_batches(venue_id,owner_tenant_id);
create index pilot_pos_import_batches_actor_idx on public.pilot_pos_import_batches(actor_id);
create table public.pilot_pos_import_rows (
 id uuid primary key,batch_id uuid not null,owner_tenant_id uuid not null,venue_id uuid not null,
 ordinal integer not null check(ordinal between 1 and 1000),source_event_id text not null check(char_length(source_event_id) between 1 and 200),source_revision text not null check(char_length(source_revision) between 1 and 100),
 source_record jsonb not null check(jsonb_typeof(source_record)='object'),
 disposition text not null check(disposition in ('accepted','excluded','invalid')),reason text not null check(char_length(reason) between 1 and 200),
 package_id uuid references public.pilot_packages(id) on delete restrict,quantity_ml integer check(quantity_ml between 1 and 30000),observation_id uuid,
 unique(batch_id,ordinal),
 foreign key(batch_id,owner_tenant_id,venue_id) references public.pilot_pos_import_batches(id,owner_tenant_id,venue_id) on delete restrict,
 foreign key(observation_id,owner_tenant_id,venue_id) references public.pilot_pos_observations(id,owner_tenant_id,venue_id) on delete restrict,
 check((disposition='accepted' and package_id is not null and quantity_ml is not null and observation_id is not null)
 or (disposition in ('excluded','invalid') and package_id is null and quantity_ml is null and observation_id is null))
);
create index pilot_pos_import_rows_scope_idx on public.pilot_pos_import_rows(owner_tenant_id,venue_id,id);
create index pilot_pos_import_rows_batch_idx on public.pilot_pos_import_rows(batch_id,owner_tenant_id,venue_id);
create index pilot_pos_import_rows_observation_idx on public.pilot_pos_import_rows(observation_id,owner_tenant_id,venue_id);
create index pilot_pos_import_rows_package_idx on public.pilot_pos_import_rows(package_id);
create index pilot_pos_import_rows_source_idx on public.pilot_pos_import_rows(owner_tenant_id,venue_id,source_event_id,source_revision);
create trigger pilot_pos_import_batches_immutable before update or delete on public.pilot_pos_import_batches for each row execute function stock_internal.immutable_history();
create trigger pilot_pos_import_rows_immutable before update or delete on public.pilot_pos_import_rows for each row execute function stock_internal.immutable_history();

create function stock_internal.pos_import_ascii(p_value text,p_max integer) returns boolean language sql immutable set search_path='' as $$
 select p_value is not null and char_length(p_value) between 1 and p_max and p_value=btrim(p_value)
 and p_value !~ '[^ -~]'
$$;
create function stock_internal.pos_import_parse(p_content text) returns jsonb language plpgsql immutable set search_path='' as $$
declare lines text[];fields text[];line text;result_value jsonb:='[]';row_value jsonb;seen text[]:=array[]::text[];identity_key text;occurred timestamptz;n integer;
begin
 if p_content is null or octet_length(p_content)>1048576 or replace(p_content,chr(10),'') ~ '[^ -~]'
 or strpos(p_content,'"')>0 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 lines:=string_to_array(case when right(p_content,1)=chr(10) then left(p_content,char_length(p_content)-1) else p_content end,chr(10));
 if lines[1] is distinct from 'source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at'
 or coalesce(array_length(lines,1),0) not between 2 and 1001 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 for n in 2..array_length(lines,1) loop
  line:=lines[n];fields:=string_to_array(line,',');
  if array_length(fields,1) is distinct from 7 or not stock_internal.pos_import_ascii(fields[1],200)
  or not stock_internal.pos_import_ascii(fields[2],100) or not stock_internal.pos_import_ascii(fields[3],200)
  or fields[4] !~ '^[1-9][0-9]{0,6}$' or fields[4]::integer>1000000
  or fields[5] !~ '^[a-z][a-z0-9_]{0,31}$' or fields[6] not in ('sale','void','refund')
  or fields[7] !~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
  then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
  occurred:=fields[7]::timestamptz;
  if not isfinite(occurred) or to_char(occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')<>fields[7]
  then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
  identity_key:=jsonb_build_array(fields[1],fields[2])::text;
  if identity_key=any(seen) then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;seen:=array_append(seen,identity_key);
  row_value:=jsonb_build_object('ordinal',n-1,'sourceEventId',fields[1],'sourceRevision',fields[2],'itemLabel',fields[3],
   'quantity',fields[4],'unit',fields[5],'financialStatus',fields[6],'occurredAt',fields[7]);
  result_value:=result_value||jsonb_build_array(row_value);
 end loop;return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='22023',message='POS_IMPORT_INVALID';
end $$;
create function stock_internal.pos_import_review_hash(p_rows jsonb) returns bytea language sql immutable set search_path='' as $$
 select pg_catalog.sha256(pg_catalog.convert_to('['||coalesce(string_agg(stock_internal.compact_fields(value,
 array['ordinal','sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt','disposition','reason','packageId','quantityMl']),',' order by ordinality),'')||']','UTF8'))
 from jsonb_array_elements(p_rows) with ordinality
$$;
create function public.pilot_pos_import_visible(p_owner uuid,p_venue uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.role()='authenticated' and auth.uid() is not null and exists(
 select 1 from public.actors a join public.scope_grants g on g.actor_id=a.id
 join public.tenants t on t.id=g.tenant_id join public.venues v on v.business_id=t.id
 where a.id=scope_internal.current_actor_id() and a.disabled_at is null and t.id=p_owner and t.kind='business' and t.archived_at is null
 and v.id=p_venue and v.archived_at is null and g.tenant_kind='business' and g.revoked_at is null and g.can_reconcile_pos
 and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=p_venue)))
$$;
alter table public.pilot_pos_import_batches enable row level security;
alter table public.pilot_pos_import_rows enable row level security;
create policy pilot_pos_import_batches_read on public.pilot_pos_import_batches for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
create policy pilot_pos_import_rows_read on public.pilot_pos_import_rows for select to authenticated using(public.pilot_pos_import_visible(owner_tenant_id,venue_id));
revoke all on public.pilot_pos_import_batches,public.pilot_pos_import_rows from public,anon,authenticated,service_role;
-- No table-level SELECT: raw bytes, filename, reasons and source records stay private.
grant select(id,owner_tenant_id,venue_id,source_system,schema_version,row_count,recorded_at) on public.pilot_pos_import_batches to authenticated;
grant select(id,batch_id,owner_tenant_id,venue_id,ordinal,disposition,package_id,quantity_ml,observation_id) on public.pilot_pos_import_rows to authenticated;

alter function stock_internal.check_operation(uuid) rename to check_operation_0162;
create function stock_internal.check_operation(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare o public.stock_operations%rowtype;b public.pilot_pos_import_batches%rowtype;c jsonb;source jsonb;r public.pilot_pos_import_rows%rowtype;review jsonb;expected jsonb:='[]';begin
 perform stock_internal.check_operation_0162(p_id);
 select * into o from public.stock_operations where id=p_id;if not found or o.kind<>'pos_import' then return;end if;
 c:=o.canonical_payload->4;select * into b from public.pilot_pos_import_batches where operation_id=o.id;
 if b.id is null or b.owner_tenant_id<>o.owner_tenant_id or b.venue_id<>o.venue_id or b.actor_id<>o.actor_id
 or b.recorded_at<>o.committed_at or b.content is distinct from c->>'content' or b.file_name is distinct from c->>'fileName'
 or b.rights is distinct from c->>'rights' or b.content_sha256<>pg_catalog.sha256(pg_catalog.convert_to(b.content,'UTF8'))
 or encode(b.content_sha256,'hex') is distinct from c->>'contentSha256' or b.review_sha256<>stock_internal.pos_import_review_hash(c->'rows')
 or encode(b.review_sha256,'hex') is distinct from c->>'reviewSha256'
 or exists(select 1 from public.stock_movements where operation_id=o.id) or exists(select 1 from public.physical_stock_events where operation_id=o.id)
 or (select count(*) from public.pilot_pos_import_rows where batch_id=b.id)<>b.row_count
 or b.row_count<>jsonb_array_length(c->'rows') then raise exception using errcode='23514',message='POS_IMPORT_BINDING';end if;
 source:=stock_internal.pos_import_parse(b.content);
 if jsonb_typeof(c->'rows') is distinct from 'array' or jsonb_array_length(source)<>b.row_count
 or jsonb_array_length(source)<>jsonb_array_length(c->'rows')
 then raise exception using errcode='23514',message='POS_IMPORT_COMPLETENESS';end if;
 for r in select * from public.pilot_pos_import_rows where batch_id=b.id order by ordinal loop
  review:=c->'rows'->(r.ordinal-1);
  if r.owner_tenant_id<>b.owner_tenant_id or r.venue_id<>b.venue_id or r.source_record is distinct from source->(r.ordinal-1)
  or r.source_event_id is distinct from r.source_record->>'sourceEventId' or r.source_revision is distinct from r.source_record->>'sourceRevision'
  or review is distinct from r.source_record||jsonb_build_object('disposition',r.disposition,'reason',r.reason,'packageId',r.package_id,'quantityMl',r.quantity_ml)
  or (r.disposition='accepted' and not exists(select 1 from public.pilot_pos_observations p where p.id=r.observation_id
   and p.owner_tenant_id=r.owner_tenant_id and p.venue_id=r.venue_id and p.source_system='synthetic_csv_v1'
   and p.source_event_id=r.source_event_id and p.source_revision=r.source_revision and p.package_id=r.package_id and p.quantity_ml=r.quantity_ml
   and p.financial_status=r.source_record->>'financialStatus' and p.occurred_at=(r.source_record->>'occurredAt')::timestamptz))
  then raise exception using errcode='23514',message='POS_IMPORT_ROW_BINDING';end if;
  expected:=expected||jsonb_build_array(jsonb_build_object('ordinal',r.ordinal,'disposition',r.disposition,'observationId',r.observation_id));
 end loop;
 if o.result is distinct from jsonb_build_object('version',1,'kind','pos_import','operationKey',o.operation_key,'tenantId',o.owner_tenant_id,
 'venueId',o.venue_id,'actorId',o.actor_id,'batchId',b.id,'sourceSha256',encode(b.content_sha256,'hex'),
 'reviewSha256',encode(b.review_sha256,'hex'),'stockEffect','none','replayed',false,'rows',expected)
 then raise exception using errcode='23514',message='POS_IMPORT_RECEIPT_BINDING';end if;
end $$;

-- The operation, batch and every appended row independently schedule the same
-- deferred completeness check. DML privileges are not the invariant boundary.
create function stock_internal.pos_import_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare op uuid;k text;begin
 if tg_table_name='pilot_pos_import_batches' then op:=new.operation_id;
 else select operation_id into op from public.pilot_pos_import_batches where id=new.batch_id;end if;
 select kind into k from public.stock_operations where id=op;
 if k is distinct from 'pos_import' then raise exception using errcode='23514',message='POS_IMPORT_PARENT_REQUIRED';end if;
 perform stock_internal.check_operation(op);return null;
end $$;
create constraint trigger pilot_pos_import_batches_integrity after insert on public.pilot_pos_import_batches
 deferrable initially deferred for each row execute function stock_internal.pos_import_changed();
create constraint trigger pilot_pos_import_rows_integrity after insert on public.pilot_pos_import_rows
 deferrable initially deferred for each row execute function stock_internal.pos_import_changed();

create function public.pilot_commit_pos_import(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;replayed jsonb;source jsonb;review jsonb;s jsonb;
 n integer;accepted_package uuid;quantity integer;observation uuid;existing public.pilot_pos_observations%rowtype;
 child_command jsonb;child_payload jsonb;child_result jsonb;child_op uuid;child_key uuid;content_hash bytea;review_hash bytea;
 op uuid:=gen_random_uuid();batch uuid:=gen_random_uuid();at_time timestamptz;lineage jsonb:='[]';receipt_rows jsonb:='[]';result_value jsonb;entry jsonb;
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'pos');at_time:=clock_timestamp();
 if p_tenant_id is null or p_venue_id is null or p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>3145728
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 if exists(select 1 from public.stock_operations where owner_tenant_id=p_tenant_id and venue_id=p_venue_id
 and operation_key=p_operation_key and kind<>'pos_import') then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,p_command);
 replayed:=stock_internal.replay_physical(p_tenant_id,p_venue_id,p_operation_key,payload);if replayed is not null then return replayed;end if;
 if p_command->'version' is distinct from '1'::jsonb or p_command->>'kind' is distinct from 'import'
 or p_command->>'sourceSystem' is distinct from 'synthetic_csv_v1' or p_command->'schemaVersion' is distinct from '1'::jsonb
 or p_command->>'rights' is distinct from 'synthetic_fixture_owned' or jsonb_typeof(p_command->'fileName') is distinct from 'string'
 or jsonb_typeof(p_command->'contentSha256') is distinct from 'string' or jsonb_typeof(p_command->'reviewSha256') is distinct from 'string' or not stock_internal.pos_import_ascii(p_command->>'fileName',200)
 or jsonb_typeof(p_command->'content') is distinct from 'string' or jsonb_typeof(p_command->'rows') is distinct from 'array'
 or (select count(*) from jsonb_object_keys(p_command))<>10
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(array['version','kind','sourceSystem','schemaVersion','fileName','content','contentSha256','reviewSha256','rights','rows']))
 or coalesce(p_command->>'contentSha256','') !~ '^[0-9a-f]{64}$' or coalesce(p_command->>'reviewSha256','') !~ '^[0-9a-f]{64}$'
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 source:=stock_internal.pos_import_parse(p_command->>'content');
 if jsonb_array_length(p_command->'rows')<>jsonb_array_length(source) then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 content_hash:=pg_catalog.sha256(pg_catalog.convert_to(p_command->>'content','UTF8'));review_hash:=stock_internal.pos_import_review_hash(p_command->'rows');
 if encode(content_hash,'hex')<>p_command->>'contentSha256' or encode(review_hash,'hex')<>p_command->>'reviewSha256'
 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
 -- Lock all applicable approvals in a stable order before visiting file rows.
 perform 1 from public.pilot_catalog_approvals a where a.business_id=p_tenant_id and a.venue_id=p_venue_id
 and a.package_id in(select (x->>'packageId')::uuid from jsonb_array_elements(p_command->'rows') x where x->>'disposition'='accepted')
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) order by a.id for share;
 for n in 0..jsonb_array_length(source)-1 loop
  s:=source->n;review:=p_command->'rows'->n;observation:=null;accepted_package:=null;quantity:=null;
  if jsonb_typeof(review) is distinct from 'object' or (select count(*) from jsonb_object_keys(review))<>12
  or review-array['disposition','reason','packageId','quantityMl'] is distinct from s
  or jsonb_typeof(review->'reason') is distinct from 'string' or not stock_internal.pos_import_ascii(review->>'reason',200)
  or coalesce(review->>'disposition','') not in ('accepted','excluded','invalid')
  or (s->>'occurredAt')::timestamptz>at_time then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
  -- Identity is independent of disposition, batch and file ordinal.
  if exists(select 1 from public.pilot_pos_import_rows prior where prior.owner_tenant_id=p_tenant_id and prior.venue_id=p_venue_id
   and prior.source_event_id=s->>'sourceEventId' and prior.source_revision=s->>'sourceRevision'
   and (prior.source_record-'ordinal') is distinct from (s-'ordinal'))
  then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
  if review->>'disposition'='accepted' then
   if jsonb_typeof(review->'packageId') is distinct from 'string' or review->>'packageId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   or jsonb_typeof(review->'quantityMl') is distinct from 'number' or review->>'quantityMl' !~ '^[1-9][0-9]{0,4}$'
   or (review->>'quantityMl')::integer>30000 then raise exception using errcode='22023',message='POS_IMPORT_INVALID';end if;
   accepted_package:=(review->>'packageId')::uuid;quantity:=(review->>'quantityMl')::integer;
   perform 1 from public.pilot_catalog_approvals a where a.business_id=p_tenant_id and a.venue_id=p_venue_id and a.package_id=accepted_package
    and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date) order by a.id limit 1 for share;
   if not found then raise exception using errcode='22023',message='POS_IMPORT_PACKAGE_UNAVAILABLE';end if;
   child_command:=jsonb_build_object('version',1,'kind','observe','sourceSystem','synthetic_csv_v1','sourceEventId',s->'sourceEventId','sourceRevision',s->'sourceRevision',
    'itemLabel',s->'itemLabel','sourceQuantity',s->'quantity','sourceUnit',s->'unit','interpretationVersion',1,'packageId',accepted_package,'quantityMl',quantity,
    'financialStatus',s->'financialStatus','occurredAt',s->'occurredAt','sourceRef','Synthetic CSV v1 reviewed evidence','provenance','synthetic');
   select * into existing from public.pilot_pos_observations p where p.owner_tenant_id=p_tenant_id and p.venue_id=p_venue_id
    and p.source_system='synthetic_csv_v1' and p.source_event_id=s->>'sourceEventId' and p.source_revision=s->>'sourceRevision' for update;
   if found then
    if existing.payload_sha256<>pg_catalog.sha256(pg_catalog.convert_to(child_command::text,'UTF8')) then raise exception using errcode='23505',message='PHYSICAL_OPERATION_CONFLICT';end if;
    observation:=existing.id;
   else
    observation:=gen_random_uuid();child_op:=gen_random_uuid();child_key:=gen_random_uuid();child_payload:=stock_internal.command_payload(p_tenant_id,p_venue_id,g.actor_id,child_command);
    child_result:=jsonb_build_object('version',1,'kind','pos_corroboration','action','observe','operationKey',child_key,'tenantId',p_tenant_id,'venueId',p_venue_id,
     'actorId',g.actor_id,'stockEffect','none','replayed',false,'observationId',observation);
    perform stock_internal.save_physical_operation(child_op,p_tenant_id,p_venue_id,child_key,g,'pos_observe',child_payload,child_result,at_time);
    insert into public.pilot_pos_observations values(observation,p_tenant_id,p_venue_id,child_op,'synthetic_csv_v1',s->>'sourceEventId',s->>'sourceRevision',
     accepted_package,quantity,s->>'financialStatus',(s->>'occurredAt')::timestamptz,at_time,'Synthetic CSV v1 reviewed evidence','synthetic',pg_catalog.sha256(pg_catalog.convert_to(child_command::text,'UTF8')));
   end if;
  elsif review->'packageId' is distinct from 'null'::jsonb or review->'quantityMl' is distinct from 'null'::jsonb then
   raise exception using errcode='22023',message='POS_IMPORT_INVALID';
  end if;
  lineage:=lineage||jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'source',s,'review',review,'observationId',observation));
  receipt_rows:=receipt_rows||jsonb_build_array(jsonb_build_object('ordinal',n+1,'disposition',review->'disposition','observationId',observation));
 end loop;
 result_value:=jsonb_build_object('version',1,'kind','pos_import','operationKey',p_operation_key,'tenantId',p_tenant_id,'venueId',p_venue_id,
 'actorId',g.actor_id,'batchId',batch,'sourceSha256',encode(content_hash,'hex'),'reviewSha256',encode(review_hash,'hex'),'stockEffect','none','replayed',false,'rows',receipt_rows);
 perform stock_internal.save_physical_operation(op,p_tenant_id,p_venue_id,p_operation_key,g,'pos_import',payload,result_value,at_time);
 insert into public.pilot_pos_import_batches values(batch,p_tenant_id,p_venue_id,g.actor_id,op,p_command->>'fileName','synthetic_csv_v1',1,
  'synthetic_fixture_owned',p_command->>'content',content_hash,review_hash,jsonb_array_length(source),at_time);
 for entry in select value from jsonb_array_elements(lineage) loop
  s:=entry->'source';review:=entry->'review';
  insert into public.pilot_pos_import_rows values((entry->>'id')::uuid,batch,p_tenant_id,p_venue_id,(s->>'ordinal')::integer,s->>'sourceEventId',s->>'sourceRevision',s,
   review->>'disposition',review->>'reason',(review->>'packageId')::uuid,(review->>'quantityMl')::integer,(entry->>'observationId')::uuid);
 end loop;
 perform stock_internal.check_operation(op);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
 raise exception using errcode='22023',message='POS_IMPORT_INVALID';
end $$;
revoke all on function stock_internal.pos_import_ascii(text,integer),stock_internal.pos_import_parse(text),stock_internal.pos_import_review_hash(jsonb),
 stock_internal.check_operation(uuid),stock_internal.check_operation_0162(uuid),stock_internal.pos_import_changed() from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb),public.pilot_pos_import_visible(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb),public.pilot_pos_import_visible(uuid,uuid) to authenticated;
comment on function public.pilot_commit_pos_import(uuid,uuid,uuid,jsonb) is 'Atomic reviewed synthetic CSV v1 lineage and immutable corroboration observations. No live Toast compatibility or physical stock effect.';
notify pgrst,'reload schema';
