-- Personal source assertions remain private; no name-based public identity merge.
alter table public.pilot_packages add column private_owner_tenant_id uuid references public.personal_contexts(id) on delete restrict;
create index pilot_packages_private_owner_idx on public.pilot_packages(private_owner_tenant_id) where private_owner_tenant_id is not null;
create function stock_internal.reject_private_approval() returns trigger language plpgsql set search_path='' as $$ begin
 if exists(select 1 from public.pilot_packages p where p.id=new.package_id and p.private_owner_tenant_id is not null) then
 raise exception using errcode='23514',message='COLLECTION_PRIVATE_IDENTITY'; end if;return new;end $$;
create trigger pilot_approval_private_identity before insert or update on public.pilot_catalog_approvals for each row execute function stock_internal.reject_private_approval();
alter table public.receipts alter column venue_id drop not null;
alter table public.receipt_lines alter column venue_id drop not null,alter column approval_id drop not null;
alter table public.stock_movements alter column venue_id drop not null;
alter table public.receipts drop constraint receipts_source_system_check;
alter table public.receipts add constraint receipts_source_system_check check(source_system in ('manual_pilot','manual_personal'));
create table public.collection_consents (
 id uuid primary key default gen_random_uuid(),owner_tenant_id uuid not null references public.personal_contexts(id) on delete restrict,
 actor_ref uuid not null references public.actors(id) on delete restrict,consent_version text not null check(consent_version='collection-v1'),
 operation_id uuid not null unique references public.stock_operations(id) on delete restrict,granted_at timestamptz not null,
 data_region text not null check(data_region='local-synthetic')
);
create index collection_consents_owner_idx on public.collection_consents(owner_tenant_id);
create index collection_consents_actor_idx on public.collection_consents(actor_ref);
create table public.collection_identity_assertions (
 owner_tenant_id uuid not null references public.personal_contexts(id) on delete restrict,
 package_id uuid not null references public.pilot_packages(id) on delete restrict,operation_id uuid not null unique references public.stock_operations(id) on delete restrict,
 identity_snapshot jsonb not null,source_ref text not null,rights text not null check(rights='owner-created'),asserted_at timestamptz not null,
 primary key(owner_tenant_id,package_id)
);
create index collection_identity_assertions_package_idx on public.collection_identity_assertions(package_id);
create table public.collection_photos (
 id uuid primary key,owner_tenant_id uuid not null,bottle_id uuid not null,operation_id uuid not null unique references public.stock_operations(id) on delete restrict,
 object_path text not null unique,sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),mime_type text not null check(mime_type in ('image/png','image/jpeg','image/webp')),
 byte_size bigint not null check(byte_size between 1 and 10485760),captured_at timestamptz not null,
 semantics text not null check(semantics in ('exact_bottle','label','representative')),rights text not null check(rights='owner-created'),
 recorded_at timestamptz not null,
 foreign key(bottle_id,owner_tenant_id) references public.physical_bottles(id,owner_tenant_id) on delete restrict
);
create index collection_photos_bottle_idx on public.collection_photos(bottle_id,owner_tenant_id);
create index collection_photos_owner_idx on public.collection_photos(owner_tenant_id,id);
create trigger collection_consents_immutable before update or delete on public.collection_consents for each row execute function stock_internal.immutable_history();
create trigger collection_identity_assertions_immutable before update or delete on public.collection_identity_assertions for each row execute function stock_internal.immutable_history();
create trigger collection_photos_immutable before update or delete on public.collection_photos for each row execute function stock_internal.immutable_history();
create policy custody_locations_personal_read on public.custody_locations for select to authenticated
 using(active and venue_id is null and exists(select 1 from public.personal_contexts pc where pc.id=tenant_id) and public.pilot_stock_scope_visible(tenant_id,null));
create policy receipts_personal_read on public.receipts for select to authenticated
 using(venue_id is null and source_system='manual_personal' and public.pilot_stock_scope_visible(owner_tenant_id,null));
alter table public.collection_consents enable row level security;
alter table public.collection_identity_assertions enable row level security;
alter table public.collection_photos enable row level security;
create policy collection_consents_owner on public.collection_consents for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,null));
create policy collection_identity_assertions_owner on public.collection_identity_assertions for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,null));
create policy collection_photos_owner on public.collection_photos for select to authenticated using(public.pilot_stock_scope_visible(owner_tenant_id,null));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('collection-evidence','collection-evidence',false,10485760,array['image/png','image/jpeg','image/webp']);
create function public.pilot_collection_object_owner(p_name text) returns boolean language plpgsql stable security definer set search_path='' as $$
declare tenant uuid;bottle uuid;begin
 if p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|webp)$' then return false;end if;
 begin tenant:=split_part(p_name,'/',1)::uuid;bottle:=split_part(p_name,'/',2)::uuid;
 exception when invalid_text_representation then return false;end;
 return exists(select 1 from public.physical_bottles b join public.personal_contexts pc on pc.id=b.owner_tenant_id
 join public.scope_grants g on g.tenant_id=pc.id and g.actor_id=pc.owner_actor_id and g.scope_kind='personal'
 where b.id=bottle and b.owner_tenant_id=tenant and not b.retired and pc.owner_actor_id=scope_internal.current_actor_id()
 and g.revoked_at is null and g.can_manage_collection and scope_internal.scope_visible(tenant,null));end $$;
revoke all on function public.pilot_collection_object_owner(text) from public,anon,service_role;
grant execute on function public.pilot_collection_object_owner(text) to authenticated;
create policy collection_evidence_upload on storage.objects for insert to authenticated
 with check(bucket_id='collection-evidence' and public.pilot_collection_object_owner(name));
create policy collection_evidence_read on storage.objects for select to authenticated
 using(bucket_id='collection-evidence' and public.pilot_collection_object_owner(name));

create function public.pilot_commit_collection(p_tenant_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.scope_grants%rowtype;payload jsonb;result_value jsonb;kind text;op uuid:=gen_random_uuid();
 at_time timestamptz:=clock_timestamp();event uuid:=gen_random_uuid();location uuid;parent public.custody_locations%rowtype;
 producer uuid:=gen_random_uuid();wine uuid:=gen_random_uuid();release uuid:=gen_random_uuid();package uuid:=gen_random_uuid();snapshot jsonb;
 volume integer;vintage integer;source text;receipt uuid:=gen_random_uuid();line uuid:=gen_random_uuid();disposition uuid:=gen_random_uuid();
 lot uuid:=gen_random_uuid();movement uuid:=gen_random_uuid();physical uuid;boundary uuid;ids uuid[];n integer;count_packages integer;
 b public.physical_bottles%rowtype;old_b public.physical_bottles%rowtype;old_account uuid;new_account uuid;allowed text[];
begin
 g:=stock_internal.lock_physical_scope(p_tenant_id,p_venue_id,'collection');at_time:=clock_timestamp();kind:=p_command->>'kind';
 if p_venue_id is not null then raise exception using errcode='42501',message='PHYSICAL_PERMISSION_DENIED';end if;
 allowed:=array['version','kind']||case kind
 when 'identity' then array['producerName','wineName','vintageKind','vintageYear','volumeMl','sourceRef','rights','consent','consentVersion']
 when 'location' then array['name','parentLocationId','locationKind']
 when 'add' then array['packageId','packageCount','locationId','sourceRef','consent','consentVersion']
 when 'move' then array['bottleId','locationId','expectedVersion']
 when 'photo' then array['bottleId','objectPath','sha256','mimeType','byteSize','capturedAt','semantics','rights'] else array[]::text[] end;
 if p_operation_key is null or jsonb_typeof(p_command) is distinct from 'object' or p_command->'version' is distinct from '1'::jsonb
 or kind not in ('identity','location','add','move','photo') or kind is null
 or (select count(*) from jsonb_object_keys(p_command))<>cardinality(allowed)
 or exists(select 1 from jsonb_object_keys(p_command) k where k<>all(allowed)) then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 payload:=stock_internal.command_payload(p_tenant_id,null,g.actor_id,p_command);
 result_value:=stock_internal.replay_physical(p_tenant_id,null,p_operation_key,payload);if result_value is not null then return result_value;end if;
 result_value:=jsonb_build_object('version',1,'kind','collection','action',kind,'operationKey',p_operation_key,'tenantId',p_tenant_id,
 'venueId',null,'actorId',g.actor_id,'eventId',event,'replayed',false);
 if kind in ('identity','add') then
 if p_command->'consent' is distinct from 'true'::jsonb or p_command->>'consentVersion' is distinct from 'collection-v1'
 or jsonb_typeof(p_command->'sourceRef') is distinct from 'string' or char_length(btrim(p_command->>'sourceRef')) not between 1 and 400 then
 raise exception using errcode='22023',message='COLLECTION_CONSENT_REQUIRED';end if;source:=p_command->>'sourceRef';end if;
 if kind not in ('identity','add') and not exists(select 1 from public.collection_consents c where c.owner_tenant_id=p_tenant_id and c.actor_ref=g.actor_id) then
 raise exception using errcode='22023',message='COLLECTION_CONSENT_REQUIRED';end if;
 if kind='identity' then
 if exists(select 1 from unnest(array['producerName','wineName']) k where jsonb_typeof(p_command->k) is distinct from 'string' or char_length(btrim(p_command->>k)) not between 1 and 200)
 or p_command->>'rights' is distinct from 'owner-created' or p_command->>'vintageKind' not in ('unknown','non_vintage','year')
 or jsonb_typeof(p_command->'volumeMl') is distinct from 'number' or (p_command->>'volumeMl')!~'^[1-9][0-9]*$' then
 raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 volume:=(p_command->>'volumeMl')::integer;vintage:=(p_command->>'vintageYear')::integer;
 if volume not between 50 and 30000 or (p_command->>'vintageKind'='year' and (vintage is null or vintage not between 1800 and 2200))
 or (p_command->>'vintageKind'<>'year' and vintage is not null) then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 snapshot:=jsonb_build_object('package_id',package,'package_kind','bottle','volume_ml',volume,'release_id',release,'wine_id',wine,
 'producer_id',producer,'vintage_kind',p_command->>'vintageKind','vintage_year',vintage,'wine_name',btrim(p_command->>'wineName'),
 'producer_name',btrim(p_command->>'producerName'),'package_source_system','personal_manual','package_source_id',package::text);
 result_value:=result_value||jsonb_build_object('packageId',package,'wineId',wine,'identitySnapshot',snapshot);
 perform stock_internal.save_physical_operation(op,p_tenant_id,null,p_operation_key,g,'collection_identity',payload,result_value,at_time);
 insert into public.collection_consents(owner_tenant_id,actor_ref,consent_version,operation_id,granted_at,data_region) values(p_tenant_id,g.actor_id,'collection-v1',op,at_time,'local-synthetic');
 insert into public.pilot_producers(id,canonical_key,source_system,source_id,name) values(producer,'personal/'||producer,'personal_manual',producer::text,btrim(p_command->>'producerName'));
 insert into public.pilot_wines(id,producer_id,canonical_key,source_system,source_id,name) values(wine,producer,'personal/'||wine,'personal_manual',wine::text,btrim(p_command->>'wineName'));
 insert into public.pilot_releases(id,wine_id,canonical_key,source_system,source_id,vintage_kind,vintage_year) values(release,wine,'personal/'||release,'personal_manual',release::text,p_command->>'vintageKind',vintage);
 insert into public.pilot_packages(id,release_id,canonical_key,source_system,source_id,package_kind,volume_ml,private_owner_tenant_id) values(package,release,'personal/'||package,'personal_manual',package::text,'bottle',volume,p_tenant_id);
 insert into public.collection_identity_assertions values(p_tenant_id,package,op,snapshot,source,'owner-created',at_time);
 elsif kind='location' then
 if jsonb_typeof(p_command->'name') is distinct from 'string' or char_length(btrim(p_command->>'name')) not between 1 and 200
 or p_command->>'locationKind' not in ('personal_cellar','room','bin') then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 if p_command->>'locationKind'='personal_cellar' then
 if p_command->'parentLocationId' is distinct from 'null'::jsonb then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 else select * into parent from public.custody_locations where id=(p_command->>'parentLocationId')::uuid and tenant_id=p_tenant_id and venue_id is null and active;
 if not found then raise exception using errcode='22023',message='COLLECTION_LOCATION_UNAVAILABLE';end if;end if;
 location:=gen_random_uuid();result_value:=result_value||jsonb_build_object('locationId',location);
 perform stock_internal.save_physical_operation(op,p_tenant_id,null,p_operation_key,g,'collection_location',payload,result_value,at_time);
 insert into public.custody_locations(id,tenant_id,venue_id,parent_location_id,kind,name) values(location,p_tenant_id,null,parent.id,p_command->>'locationKind',btrim(p_command->>'name'));
 elsif kind='add' then
 if jsonb_typeof(p_command->'packageCount') is distinct from 'number' or (p_command->>'packageCount')!~'^[1-9][0-9]*$' then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 count_packages:=(p_command->>'packageCount')::integer;if count_packages not between 1 and 100 then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';end if;
 select a.identity_snapshot into snapshot from public.collection_identity_assertions a join public.pilot_packages pp on pp.id=a.package_id
 where a.owner_tenant_id=p_tenant_id and a.package_id=(p_command->>'packageId')::uuid and pp.private_owner_tenant_id=p_tenant_id for update of pp;
 if not found then raise exception using errcode='22023',message='COLLECTION_IDENTITY_UNAVAILABLE';end if;
 package:=(p_command->>'packageId')::uuid;wine:=(snapshot->>'wine_id')::uuid;volume:=(snapshot->>'volume_ml')::integer;
 select id into location from public.custody_locations where id=(p_command->>'locationId')::uuid and tenant_id=p_tenant_id and venue_id is null and active;
 if not found then raise exception using errcode='22023',message='COLLECTION_LOCATION_UNAVAILABLE';end if;
 select array_agg(gen_random_uuid()) into ids from generate_series(1,count_packages);
 result_value:=result_value||jsonb_build_object('receiptId',receipt,'lotId',lot,'bottleIds',to_jsonb(ids),'locationId',location);
 perform stock_internal.save_physical_operation(op,p_tenant_id,null,p_operation_key,g,'personal_receive',payload,result_value,at_time);
 insert into public.collection_consents(owner_tenant_id,actor_ref,consent_version,operation_id,granted_at,data_region) values(p_tenant_id,g.actor_id,'collection-v1',op,at_time,'local-synthetic');
 insert into public.receipts values(receipt,p_tenant_id,null,location,op,'manual_personal',source,g.actor_id,at_time,null);
 insert into public.receipt_lines(id,receipt_id,owner_tenant_id,venue_id,approval_id,received_package_id,received_packages,package_volume_ml,identity_snapshot)
 values(line,receipt,p_tenant_id,null,null,package,count_packages,volume,snapshot);
 insert into public.receipt_line_dispositions values(disposition,line,p_tenant_id,'accepted_available','sound',count_packages);
 insert into public.stock_lots(id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,condition_state,created_at) values(lot,p_tenant_id,package,volume,disposition,'sound',at_time);
 physical:=stock_internal.account(p_tenant_id,location,'available_sealed','package');boundary:=stock_internal.account(p_tenant_id,null,'external_receipt','package');
 insert into public.stock_movements values(movement,p_tenant_id,null,op,receipt,'receive',g.actor_id,g.id,g.scope_kind,at_time,source,null,null);
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,lot,physical,'package',count_packages,1),(movement,p_tenant_id,lot,boundary,'package',-count_packages,2);
 perform stock_internal.project_movement(movement,at_time);
 for n in 1..count_packages loop insert into public.physical_bottles(id,owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,lot_ordinal,captured_capacity_ml,remaining_ml,status)
 values(ids[n],p_tenant_id,null,lot,wine,location,n,volume,volume,'sealed');end loop;
 elsif kind='move' then
 select * into b from public.physical_bottles where id=(p_command->>'bottleId')::uuid and owner_tenant_id=p_tenant_id and venue_id is null and not retired;
 if not found then raise exception using errcode='22023',message='PHYSICAL_IDENTITY_MISMATCH';end if;
 perform 1 from public.stock_lots where id=b.lot_id for update;
 select * into b from public.physical_bottles where id=b.id for update;old_b:=b;
 if jsonb_typeof(p_command->'expectedVersion') is distinct from 'number' or (p_command->>'expectedVersion')!~'^(0|[1-9][0-9]*)$'
 or b.state_version<>(p_command->>'expectedVersion')::bigint then raise exception using errcode='40001',message='PHYSICAL_STALE_STATE';end if;
 select id into location from public.custody_locations where id=(p_command->>'locationId')::uuid and tenant_id=p_tenant_id and venue_id is null and active;
 if not found or location=b.custody_location_id or b.status<>'sealed' then raise exception using errcode='22023',message='COLLECTION_LOCATION_UNAVAILABLE';end if;
 b.custody_location_id:=location;b.state_version:=b.state_version+1;
 result_value:=result_value||jsonb_build_object('bottleId',b.id,'locationId',location,'postState',stock_internal.bottle_state(b));
 perform stock_internal.save_physical_operation(op,p_tenant_id,null,p_operation_key,g,'collection_move',payload,result_value,at_time);
 select r.id into receipt from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts r on r.id=rl.receipt_id where l.id=b.lot_id;
 old_account:=stock_internal.account(p_tenant_id,old_b.custody_location_id,'available_sealed','package');new_account:=stock_internal.account(p_tenant_id,location,'available_sealed','package');
 insert into public.stock_movements values(movement,p_tenant_id,null,op,receipt,'move',g.actor_id,g.id,g.scope_kind,at_time,'Personal location move',null,null);
 insert into public.stock_postings(movement_id,owner_tenant_id,lot_id,account_id,unit_kind,quantity_delta,posting_ordinal) values
 (movement,p_tenant_id,b.lot_id,old_account,'package',-1,1),(movement,p_tenant_id,b.lot_id,new_account,'package',1,2);
 perform stock_internal.project_movement(movement,at_time);update public.physical_bottles set custody_location_id=location,state_version=b.state_version where id=b.id;
 insert into public.physical_stock_events values(event,op,p_tenant_id,null,b.id,b.lot_id,location,movement,'move',0,g.actor_id,
 stock_internal.bottle_state(old_b)||jsonb_build_object('custodyLocationId',old_b.custody_location_id),
 stock_internal.bottle_state(b)||jsonb_build_object('custodyLocationId',location),at_time,at_time,null);
 else
 select * into b from public.physical_bottles where id=(p_command->>'bottleId')::uuid and owner_tenant_id=p_tenant_id and venue_id is null and not retired;
 if not found or not public.pilot_collection_object_owner(p_command->>'objectPath')
 or split_part(p_command->>'objectPath','/',2)<>b.id::text or p_command->>'rights' is distinct from 'owner-created'
 or p_command->>'sha256'!~'^[0-9a-f]{64}$' or p_command->>'semantics' not in ('exact_bottle','label','representative')
 or jsonb_typeof(p_command->'byteSize') is distinct from 'number' or (p_command->>'byteSize')!~'^[1-9][0-9]*$'
 or (p_command->>'byteSize')::bigint not between 1 and 10485760
 or not exists(select 1 from storage.objects so where so.bucket_id='collection-evidence' and so.name=p_command->>'objectPath'
 and (so.metadata->>'size')::bigint=(p_command->>'byteSize')::bigint and so.metadata->>'mimetype'=p_command->>'mimeType') then
 raise exception using errcode='22023',message='COLLECTION_PHOTO_UNAVAILABLE';end if;
 result_value:=result_value||jsonb_build_object('photoId',event,'bottleId',b.id,'objectPath',p_command->>'objectPath');
 perform stock_internal.save_physical_operation(op,p_tenant_id,null,p_operation_key,g,'collection_photo',payload,result_value,at_time);
 insert into public.collection_photos values(event,p_tenant_id,b.id,op,p_command->>'objectPath',p_command->>'sha256',p_command->>'mimeType',
 (p_command->>'byteSize')::bigint,(p_command->>'capturedAt')::timestamptz,p_command->>'semantics','owner-created',at_time);
 end if;
 perform stock_internal.check_operation(op);return result_value;
exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format then raise exception using errcode='22023',message='PHYSICAL_COMMAND_INVALID';
end $$;
revoke all on public.collection_consents,public.collection_identity_assertions,public.collection_photos from public,anon,authenticated,service_role;
grant select on public.collection_consents,public.collection_identity_assertions,public.collection_photos to authenticated;
revoke all on all functions in schema stock_internal from public,anon,authenticated,service_role;
revoke all on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pilot_commit_collection(uuid,uuid,uuid,jsonb) to authenticated;
