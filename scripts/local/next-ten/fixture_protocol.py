"""Render reviewed fixture stages; no transports or ready-state bypass."""
import hashlib
import re

VENUES = ('main', 'secondary', 'cost_recorded', 'cost_prepared', 'abandon_sql', 'abandon_json', 'abandon_reject', 'foreign')
TRIGGERS = {
 'actors_identity_immutable_trg': ('actors', 'reject_foundation_identity_mutation'),
 'tenants_identity_immutable_trg': ('tenants', 'reject_foundation_identity_mutation'),
 'operating_groups_identity_immutable_trg': ('operating_groups', 'reject_foundation_identity_mutation'),
 'businesses_identity_immutable_trg': ('businesses', 'reject_foundation_identity_mutation'),
 'personal_contexts_identity_immutable_trg': ('personal_contexts', 'reject_foundation_identity_mutation'),
 'venues_identity_immutable_trg': ('venues', 'reject_foundation_identity_mutation'),
 'scope_grants_identity_immutable_trg': ('scope_grants', 'reject_foundation_identity_mutation'),
 'tenants_subtype_integrity_ct': ('tenants', 'assert_tenant_subtype'),
 'businesses_subtype_integrity_ct': ('businesses', 'assert_tenant_subtype'),
 'personal_contexts_subtype_integrity_ct': ('personal_contexts', 'assert_tenant_subtype'),
 'scope_grants_personal_owner_trg': ('scope_grants', 'assert_personal_grant_owner'),
}
EMPTY = ('auth.users', 'public.actors', 'public.tenants', 'public.operating_groups', 'public.businesses',
         'public.personal_contexts', 'public.venues', 'public.scope_grants', 'public.stock_operations',
         'public.pilot_producers', 'public.pilot_wines', 'public.pilot_releases', 'public.pilot_packages',
         'public.pilot_catalog_approvals')


def empty_assertions():
    return '\n'.join("if exists(select 1 from " + table + ") then raise exception 'FIXTURE_TARGET_NOT_EMPTY';end if;" for table in EMPTY)


def preflight(binding, foundation, seed):
    """Audit literal trigger bodies and every direct seed relation before Auth."""
    checks = [binding.schema_assertions(), empty_assertions()]
    for rpc in ('stock_internal.pos_import_parse(text)', 'stock_internal.pos_import_review_hash(jsonb)'):
        checks.append("if to_regprocedure('" + rpc + "') is null then raise exception 'FIXTURE_SEED_INTERNAL_RPC_MISSING';end if;")
    for name in sorted({pair[1] for pair in TRIGGERS.values()}):
        matches = re.findall(r'CREATE FUNCTION scope_internal\.' + name + r'\(\).*?AS \$function\$(.*?)\$function\$;', foundation, re.S)
        if len(matches) != 1:
            raise ValueError('Reviewed foundation trigger literal missing or ambiguous')
        digest = hashlib.sha256(matches[0].encode()).hexdigest()
        checks.append("if not exists(select 1 from pg_catalog.pg_proc where oid=to_regprocedure('scope_internal." + name + "()') and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='" + digest + "') then raise exception 'FIXTURE_TRIGGER_SOURCE_DRIFT';end if;")
    for name, (table, function) in TRIGGERS.items():
        constraint = name.endswith('_ct')
        flags = ' and tgdeferrable and tginitdeferred and tgtype=29' if constraint else (' and not tgdeferrable and tgtype=23' if name=='scope_grants_personal_owner_trg' else ' and not tgdeferrable and tgtype=19')
        checks.append("if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='public." + table + "'::regclass and tgname='" + name + "' and tgfoid='scope_internal." + function + "()'::regprocedure and tgenabled='O' and not tgisinternal and tgqual is null and tgnargs=0" + flags + ") then raise exception 'FIXTURE_TRIGGER_INSTALLATION_DRIFT';end if;")
    relations = sorted(set(re.findall(r'(?:into|from|join|update)\s+public\.([a-z_]+)', seed, re.I)))
    for table in relations:
        checks.append("if to_regclass('public." + table + "') is null then raise exception 'FIXTURE_SEED_RELATION_MISSING';end if;")
    for table, columns in re.findall(r'insert\s+into\s+public\.([a-z_]+)\s*\(([^)]+)\)', seed, re.I):
        for column in columns.split(','):
            column = column.strip()
            if not re.fullmatch('[a-z_]+', column):
                raise ValueError('Seed insert column is not a literal identifier')
            checks.append("if not exists(select 1 from pg_catalog.pg_attribute where attrelid=to_regclass('public." + table + "') and attname='" + column + "' and attnum>0 and not attisdropped) then raise exception 'FIXTURE_SEED_COLUMN_MISSING';end if;")
    # The nested exception rolls back the complete probe, including successful
    # rows. Expected 23514 refusals are separately checked, not treated as success.
    checks.append(r"""
begin
 insert into public.actors(auth_user_id) values(null) returning id into owner_actor;
 insert into public.actors(auth_user_id) values(null) returning id into other_actor;
 insert into public.tenants(kind,name) values('personal','Owned pre-Auth rollback probe') returning id into personal;
 insert into public.personal_contexts(id,owner_actor_id) values(personal,owner_actor);
 insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,can_manage_collection,granted_by_actor_id)
 values(owner_actor,personal,'personal','personal','owner',false,true,owner_actor);
 if not exists(select 1 from public.scope_grants where tenant_id=personal and actor_id=owner_actor and can_manage_collection and not can_view_catalog and not view_cost) then raise exception 'FIXTURE_PERSONAL_POSITIVE_MISSING';end if;
 for shape in 1..3 loop
  begin
   insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,role_label,can_view_catalog,view_cost,enter_cost,can_manage_collection,granted_by_actor_id)
   values(case when shape=3 then other_actor else owner_actor end,personal,'personal','personal','owner',shape=1,shape=2,shape=2,true,owner_actor);
   raise exception 'FIXTURE_PERSONAL_NEGATIVE_ACCEPTED';
  exception when check_violation then
   if sqlerrm<>'personal_grant_owner_only' then raise;end if;
  end;
 end loop;
 set constraints all immediate;
 raise exception using errcode='Z0001',message='FIXTURE_PROBE_ROLLBACK';
exception when sqlstate 'Z0001' then
 if sqlerrm<>'FIXTURE_PROBE_ROLLBACK' then raise;end if;
end;
""")
    checks.append(empty_assertions())
    return 'do $fixture_preflight$ declare owner_actor uuid;other_actor uuid;personal uuid;shape integer;begin\n' + '\n'.join(checks) + '\nend $fixture_preflight$;\n'


def validation(binding, common):
    return 'do $fixture_validate$ declare c jsonb:=' + binding.sql_json(common) + ';role_name text;item jsonb;begin\n' + binding.schema_assertions() + '\n' + binding.COMMON_ASSERTIONS + '\nend $fixture_validate$;\n'


def attacks(binding, common):
    """Production assertion must reject newly inserted VALID grants, then roll back."""
    create = 'create function pg_temp.fixture_assert_authority(c jsonb) returns void language plpgsql as $authority$ declare role_name text;item jsonb;begin\n' + binding.authority_assertions() + '\nend $authority$;\n'
    return create + 'do $fixture_attacks$ declare c jsonb:=' + binding.sql_json(common) + r""";role_name text;venue_name text;venue_id uuid;new_grant uuid;expected text;inserted boolean;begin
 perform pg_temp.fixture_assert_authority(c);
 foreach role_name in array array['revoked','pos_only'] loop
  for venue_name,venue_id in select name,id from public.venues where business_id=(c->>'tenantId')::uuid union all select 'business_all',null::uuid where role_name='revoked' loop
   expected:=case role_name when 'revoked' then 'FIXTURE_BIND_REVOKED_COVERING_GRANT' else 'FIXTURE_BIND_POS_SERVICE_COVERING_GRANT' end;
   inserted:=false;
   begin
    insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_service,granted_by_actor_id)
    values((c->'roles'->role_name->>'actorId')::uuid,(c->>'tenantId')::uuid,'business',case when venue_id is null then 'business_all' else 'venue' end,venue_id,'staff',false,role_name='pos_only',(c->'roles'->'permitted'->>'actorId')::uuid) returning id into new_grant;
    if not exists(select 1 from public.scope_grants where id=new_grant and revoked_at is null and not can_view_catalog and can_service=(role_name='pos_only')) then raise exception 'FIXTURE_ATTACK_INSERT_MISSING';end if;
    inserted:=true;
    begin
     perform pg_temp.fixture_assert_authority(c);
     raise exception 'FIXTURE_ATTACK_AUTHORITY_ACCEPTED';
    exception when raise_exception then
     if sqlerrm<>expected then raise;end if;
    end;
    set constraints all immediate;
    raise exception using errcode='Z0002',message='FIXTURE_ATTACK_ROLLBACK';
   exception when sqlstate 'Z0002' then
    if not inserted or sqlerrm<>'FIXTURE_ATTACK_ROLLBACK' then raise;end if;
   end;
   if exists(select 1 from public.scope_grants where id=new_grant) then raise exception 'FIXTURE_ATTACK_NOT_ROLLED_BACK';end if;
   perform pg_temp.fixture_assert_authority(c);
  end loop;
 end loop;
 -- Negative controls: unrelated foreign-business grants are allowed, even with
 -- service and catalog=false. Each is inserted, observed, asserted, rolled back.
 foreach role_name in array array['revoked','pos_only'] loop
  begin
   insert into public.scope_grants(actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,can_service,granted_by_actor_id)
   values((c->'roles'->role_name->>'actorId')::uuid,(c->>'foreignTenantId')::uuid,'business','venue',(c->>'foreignVenueId')::uuid,'staff',false,true,(c->'roles'->'permitted'->>'actorId')::uuid) returning id into new_grant;
   if not exists(select 1 from public.scope_grants where id=new_grant) then raise exception 'FIXTURE_CONTROL_INSERT_MISSING';end if;
   perform pg_temp.fixture_assert_authority(c);
   set constraints all immediate;
   raise exception using errcode='Z0002',message='FIXTURE_CONTROL_ROLLBACK';
  exception when sqlstate 'Z0002' then
   if sqlerrm<>'FIXTURE_CONTROL_ROLLBACK' then raise;end if;
  end;
  if exists(select 1 from public.scope_grants where id=new_grant) then raise exception 'FIXTURE_CONTROL_NOT_ROLLED_BACK';end if;
 end loop;
 perform pg_temp.fixture_assert_authority(c);
end $fixture_attacks$;
"""
