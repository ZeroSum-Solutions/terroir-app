"""Pure capture projection and fresh-session assertions. Does not run SQL/Auth."""
import base64
import csv
from datetime import datetime
import io
import json
import re

UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
HEADERS = ('format_version,observation_started_utc,observation_completed_utc,observation_consistency,observation_notice,'
           'tenant_id,venue_id,venue,row_kind,additive,status,lot_id,location_id,location_label,location_path_ids,location_path,'
           'wine_id,package_id,producer,wine,vintage_kind,vintage_year,package_volume_ml,bottle_id,state_version,sealed_packages,open_bottles,open_ml').split(',')
NOTICE = 'Multiquery observation; records may change during export. Not an atomic snapshot or backup.'


def identity(value):
    if not isinstance(value, str) or not UUID.fullmatch(value):
        raise ValueError('Capture actual identity missing')
    return value


def whole(value, maximum=2147483647):
    if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,15}', value) or int(value) > maximum:
        raise ValueError('Capture whole quantity invalid')
    return int(value)


def exact(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ValueError('Capture exact shape invalid')
    return value


def timestamp(value):
    if not isinstance(value, str) or len(value) > 40 or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value):
        raise ValueError('Capture observation timestamp invalid')
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.utcoffset() is None:
        raise ValueError('Capture timezone missing')
    return parsed


def project_c7(raw):
    """Decode the actual 28-column export, including its mandatory metadata row."""
    try:
        table = list(csv.reader(io.StringIO(raw.decode('utf-8'), newline=''), strict=True))
    except (UnicodeError, csv.Error) as error:
        raise ValueError('Actual CSV capture invalid') from error
    if len(table) < 3 or len(table) > 20002 or table[0] != HEADERS or any(len(row) != 28 for row in table):
        raise ValueError('Actual CSV header/row bounds invalid')
    meta = table[1]
    if meta[0] != '1' or meta[3] != 'multiquery' or meta[4] != NOTICE or meta[8:10] != ['observation', 'false'] or any(meta[10:]):
        raise ValueError('Actual CSV single metadata row invalid')
    if timestamp(meta[2]) < timestamp(meta[1]):
        raise ValueError('Actual CSV observation window invalid')
    tenant, venue = identity(meta[5]), identity(meta[6])
    rows, seen = [], set()
    for fields in table[2:]:
        if fields[:8] != meta[:8] or fields[9] != 'true' or fields[8] not in ('sealed_remainder', 'physical_bottle'):
            raise ValueError('Actual CSV additive scope/metadata invalid')
        kind, status = fields[8], fields[10]
        path = fields[14].split('/')
        for item in path: identity(item)
        if not 1 <= len(path) <= 64 or len(set(path)) != len(path) or path[-1] != identity(fields[12]):
            raise ValueError('Actual CSV exact path invalid')
        row = {'kind': kind, 'status': status, 'lotId': identity(fields[11]), 'locationId': fields[12], 'pathIds': path,
               'wineId': identity(fields[16]), 'packageId': identity(fields[17]), 'bottleId': identity(fields[23]) if fields[23] else None,
               'sealedPackages': whole(fields[25]), 'openBottles': whole(fields[26]), 'openMl': whole(fields[27])}
        volume = whole(fields[22], 30000)
        if volume < 50 or fields[20] not in ('unknown', 'non_vintage', 'year'):
            raise ValueError('Actual CSV package identity invalid')
        if fields[20] == 'year': whole(fields[21], 9999)
        elif fields[21] != '': raise ValueError('Actual CSV vintage invalid')
        if kind == 'sealed_remainder':
            if status != 'unmaterialized_sealed' or row['bottleId'] is not None or fields[24] != '' or row['openBottles'] or row['openMl']:
                raise ValueError('Actual CSV remainder invalid')
        else:
            whole(fields[24], 9007199254740990)
            if row['bottleId'] is None or status not in ('sealed', 'open') or row['sealedPackages'] != (1 if status == 'sealed' else 0) or row['openBottles'] != (1 if status == 'open' else 0) or row['openMl'] > volume or status == 'sealed' and row['openMl']:
                raise ValueError('Actual CSV physical row invalid')
        key = (kind, row['lotId'], row['locationId'], row['bottleId'])
        if key in seen or row['bottleId'] is not None and any(previous['bottleId'] == row['bottleId'] for previous in rows):
            raise ValueError('Actual CSV duplicate identity')
        seen.add(key); rows.append(row)
    return {'tenantId': tenant, 'venueId': venue, 'observationStartedAt': meta[1], 'observationCompletedAt': meta[2], 'consistency': 'multiquery', 'rows': rows}


def unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value: raise ValueError('Capture duplicate JSON key')
        value[key] = item
    return value


def project_c9(raw):
    """Project a fully reviewed retained deliveryDraft v2, never a separate report."""
    try:
        draft = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError('Actual delivery capture invalid') from error
    exact(draft, ('version', 'scope', 'kind', 'sourceText', 'activeRowId', 'rows'))
    scope = exact(draft['scope'], ('actorUserId', 'businessId', 'venueId'))
    for value in scope.values(): identity(value)
    if type(draft['version']) is not int or draft['version'] != 2 or draft['kind'] not in ('manual', 'csv') or not isinstance(draft['sourceText'], str) or len(draft['sourceText'].encode()) > 65536 or not isinstance(draft['rows'], list) or not 1 <= len(draft['rows']) <= 100:
        raise ValueError('Actual retained delivery v2 missing')
    rows, row_ids, source_rows, operations = [], set(), set(), set()
    for item in draft['rows']:
        row = exact(item, ('id', 'sourceRow', 'sourceProduct', 'product', 'sourceRef', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'note', 'candidate', 'operationKey', 'revision', 'confirmedRevision', 'status', 'submission', 'receipt', 'legacyReceiptId', 'legacyReview'))
        row_id, op = identity(row['id']), identity(row['operationKey'])
        if row_id in row_ids or op in operations or type(row['sourceRow']) is not int or not 1 <= row['sourceRow'] <= 101 or row['sourceRow'] in source_rows:
            raise ValueError('Actual delivery duplicate row/operation')
        row_ids.add(row_id); operations.add(op); source_rows.add(row['sourceRow'])
        counts = {key: whole(row[key]) for key in ('planned', 'arrived', 'accepted', 'excluded')}
        if counts['arrived'] != counts['accepted'] + counts['excluded'] or row['disposition'] not in ('none', 'delivery_difference', 'excluded', 'damage', 'substitution'):
            raise ValueError('Actual delivery review quantities invalid')
        for key, maximum in (('sourceProduct', 200), ('product', 200), ('sourceRef', 400), ('note', 400)):
            if not isinstance(row[key], str) or len(row[key]) > maximum or any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in row[key]): raise ValueError('Actual delivery review text invalid')
        if not row['product'].strip() or not row['sourceRef'].strip() or (row['disposition'] != 'none' and not row['note'].strip()) or (counts['excluded'] or counts['arrived'] != counts['planned']) and row['disposition'] == 'none':
            raise ValueError('Actual delivery unresolved discrepancy')
        if type(row['revision']) is not int or not 1 <= row['revision'] <= 2147483647 or type(row['confirmedRevision']) is not int or row['confirmedRevision'] != row['revision'] or row['legacyReceiptId'] is not None or row['legacyReview'] is not None:
            raise ValueError('Actual delivery unresolved revision/legacy work')
        candidate = exact(row['candidate'], ('approvalId', 'packageId', 'producerName', 'wineName', 'vintageKind', 'vintageYear', 'packageKind', 'volumeMl', 'countryCode', 'canonicalIdentity'))
        approval, package = identity(candidate['approvalId']), identity(candidate['packageId'])
        if type(candidate['volumeMl']) is not int or not 50 <= candidate['volumeMl'] <= 30000:
            raise ValueError('Actual delivery exact package invalid')
        receipt_id = None
        if counts['accepted'] == 0:
            if row['status'] != 'zero' or row['submission'] is not None or row['receipt'] is not None: raise ValueError('Actual delivery zero row has attempted operation')
        else:
            submission = exact(row['submission'], ('operationKey', 'approvalId', 'packageId', 'packageCount', 'packageVolumeMl', 'sourceRef', 'expectedActorUserId'))
            receipt = exact(row['receipt'], ('receiptId', 'operationKey', 'committedAt'))
            receipt_id = identity(receipt['receiptId']); timestamp(receipt['committedAt'])
            expected = {'operationKey': op, 'approvalId': approval, 'packageId': package, 'packageCount': counts['accepted'], 'packageVolumeMl': candidate['volumeMl'], 'sourceRef': row['sourceRef'].strip(), 'expectedActorUserId': scope['actorUserId']}
            if row['status'] != 'recorded' or type(submission['packageCount']) is not int or type(submission['packageVolumeMl']) is not int or submission != expected or receipt['operationKey'] != op:
                raise ValueError('Actual delivery canonical request/receipt mismatch')
        rows.append({'sourceRow': row['sourceRow'], **counts, 'disposition': row['disposition'], 'note': row['note'], 'approvalId': approval, 'packageId': package, 'volumeMl': candidate['volumeMl'], 'operationKey': op, 'receiptId': receipt_id})
    if draft['activeRowId'] is not None and draft['activeRowId'] not in row_ids: raise ValueError('Actual delivery active row missing')
    if not any(row['accepted'] for row in rows) or not any(row['accepted'] == 0 for row in rows): raise ValueError('Actual delivery recorded and zero coverage missing')
    return {'tenantId': scope['businessId'], 'venueId': scope['venueId'], 'rows': rows}, scope['actorUserId']


def sql_json(value):
    raw = json.dumps(value, separators=(',', ':'), sort_keys=True).encode()
    return "convert_from(decode('" + base64.b64encode(raw).decode() + "','base64'),'UTF8')::jsonb"


RPCS = ('pilot_commit_receipt(uuid,uuid,uuid,jsonb)', 'pilot_materialize_bottles(uuid,uuid,uuid,jsonb)',
        'pilot_commit_physical_service(uuid,uuid,uuid,jsonb)', 'pilot_begin_count(uuid,uuid,uuid,jsonb)', 'pilot_commit_count(uuid,uuid,uuid,jsonb)',
        'pilot_commit_collection(uuid,uuid,uuid,jsonb)', 'pilot_commit_pos(uuid,uuid,uuid,jsonb)', 'pilot_commit_pos_import(uuid,uuid,uuid,jsonb)',
        'pilot_commit_pos_mapping(uuid,uuid,uuid,jsonb)', 'pilot_commit_venue_place(uuid,uuid,uuid,jsonb)',
        'pilot_read_bottle_history(uuid,uuid,uuid,uuid,text,uuid,integer)', 'pilot_read_receiving_cost_draft(uuid,uuid,uuid)',
        'pilot_write_receiving_cost_draft(uuid,uuid,uuid,integer,text,jsonb)', 'pilot_commit_prepared_receiving_cost(uuid,uuid,uuid,integer,jsonb)')
TABLE_COLUMNS = {'actors': ('id', 'auth_user_id', 'disabled_at'), 'scope_grants': ('actor_id', 'tenant_id', 'revoked_at', 'can_view_catalog', 'can_receive', 'can_service', 'can_count', 'can_reconcile_pos', 'enter_cost', 'view_cost', 'can_manage_places', 'can_place_sealed'),
 'physical_bottles': ('id', 'lot_id', 'state_version', 'status', 'retired'), 'physical_stock_events': ('id', 'operation_id', 'before_state', 'after_state', 'reverses_event_id'),
 'pilot_pos_import_batches': ('id', 'operation_id'), 'pilot_pos_import_rows': ('batch_id', 'ordinal'), 'pilot_pos_mapping_versions': ('id',),
 'pilot_venue_sealed_moves': ('operation_id', 'bottle_id'), 'pilot_count_exact_selectors': ('session_id', 'owner_tenant_id', 'operation_id', 'auth_user_id', 'captured_actor_id', 'venue_id', 'selector'),
 'pilot_receiving_cost_drafts': ('actor_id', 'owner_tenant_id', 'venue_id', 'draft', 'submission', 'revision', 'state')}


def schema_assertions():
    lines = ["if current_database()<>'postgres' or current_user<>'postgres' then raise exception 'FIXTURE_BIND_OWNER_TARGET';end if;",
             "if nullif(current_setting('test.next_ten.owned_target',true),'') is not null and current_setting('test.next_ten.owned_target')<>'reviewed_disposable' then raise exception 'FIXTURE_BIND_WRONG_TARGET_GUC';end if;"]
    for rpc in RPCS:
        lines.append("if to_regprocedure('public." + rpc + "') is null then raise exception 'FIXTURE_BIND_FEATURE_RPC_MISSING';end if;")
    for table, columns in TABLE_COLUMNS.items():
        for column in columns:
            lines.append("if not exists(select 1 from pg_catalog.pg_attribute where attrelid=to_regclass('public." + table + "') and attname='" + column + "' and attnum>0 and not attisdropped) then raise exception 'FIXTURE_BIND_FEATURE_COLUMN_MISSING';end if;")
    return '\n'.join(lines)

def authority_assertions():
    # Check every actual venue's parentage before testing all covering grants.
    # No catalog predicate belongs in the negative service authority query.
    return r"""
for role_name,item in select key,to_jsonb(value) from jsonb_each_text(c->'venues') loop
 if not exists(select 1 from public.venues where id=(item#>>'{}')::uuid and business_id=(case when role_name='foreign' then c->>'foreignTenantId' else c->>'tenantId' end)::uuid and archived_at is null) then raise exception 'FIXTURE_BIND_VENUE_STALE';end if;
end loop;
if exists(select 1 from public.scope_grants where actor_id=(c->'roles'->'no_grant'->>'actorId')::uuid and revoked_at is null) then raise exception 'FIXTURE_BIND_NO_GRANT_CHANGED';end if;
if exists(select 1 from public.scope_grants g join public.venues v on v.business_id=g.tenant_id
 where g.actor_id=(c->'roles'->'revoked'->>'actorId')::uuid and g.revoked_at is null
 and g.tenant_id=(c->>'tenantId')::uuid and g.tenant_kind='business'
 and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v.id))) then raise exception 'FIXTURE_BIND_REVOKED_COVERING_GRANT';end if;
if exists(select 1 from public.scope_grants g join public.venues v on v.business_id=g.tenant_id
 where g.actor_id=(c->'roles'->'pos_only'->>'actorId')::uuid and g.revoked_at is null and g.can_service
 and g.tenant_id=(c->>'tenantId')::uuid and g.tenant_kind='business'
 and (g.scope_kind='business_all' or (g.scope_kind='venue' and g.venue_id=v.id))) then raise exception 'FIXTURE_BIND_POS_SERVICE_COVERING_GRANT';end if;
"""


COMMON_ASSERTIONS = authority_assertions() + r"""
if nullif(current_setting('test.next_ten.fixture',true),'') is not null
 and current_setting('test.next_ten.fixture')::jsonb is distinct from c then raise exception 'FIXTURE_BIND_PRIOR_CONTEXT';end if;
for role_name, item in select key,value from jsonb_each(c->'roles') loop
 if not exists(select 1 from auth.users u join public.actors a on a.auth_user_id=u.id
 where u.id=(item->>'actorUserId')::uuid and a.id=(item->>'actorId')::uuid and a.disabled_at is null
 and u.email=replace(role_name,'_','-')||'@'||(c->>'runId')||'.terroir.test') then raise exception 'FIXTURE_BIND_AUTH_ACTOR_STALE';end if;
 if role_name='no_grant' then
  if exists(select 1 from public.scope_grants where actor_id=(item->>'actorId')::uuid and revoked_at is null) then raise exception 'FIXTURE_BIND_NO_GRANT_CHANGED';end if;
 else
  if not exists(select 1 from public.scope_grants g where g.id=(item->>'grantId')::uuid and g.actor_id=(item->>'actorId')::uuid
  and g.tenant_id=(case when role_name='foreign' then c->>'foreignTenantId' else c->>'tenantId' end)::uuid
  and g.tenant_kind='business' and g.scope_kind='business_all' and g.venue_id is null
  and (case when role_name='revoked' then g.revoked_at is not null else g.revoked_at is null end)
  and g.can_view_catalog and g.can_receive and g.can_count and g.can_reconcile_pos and g.can_manage_places and g.can_place_sealed
  and g.view_cost=(role_name='cost') and g.enter_cost=(role_name='cost')
  and g.can_service=(role_name not in ('cost','pos_only'))) then raise exception 'FIXTURE_BIND_GRANT_STALE';end if;
 end if;
end loop;
if not exists(select 1 from public.tenants t join public.businesses b on b.id=t.id where t.id=(c->>'tenantId')::uuid and t.kind='business' and t.archived_at is null)
 or not exists(select 1 from public.tenants t join public.businesses b on b.id=t.id where t.id=(c->>'foreignTenantId')::uuid and t.kind='business' and t.archived_at is null)
 then raise exception 'FIXTURE_BIND_BUSINESS_STALE';end if;
for role_name,item in select key,to_jsonb(value) from jsonb_each_text(c->'venues') loop
 if not exists(select 1 from public.venues where id=(item#>>'{}')::uuid and business_id=(case when role_name='foreign' then c->>'foreignTenantId' else c->>'tenantId' end)::uuid and archived_at is null) then raise exception 'FIXTURE_BIND_VENUE_STALE';end if;
end loop;
if not exists(select 1 from public.venues where id=(c->>'venueId')::uuid and business_id=(c->>'tenantId')::uuid and archived_at is null)
 or not exists(select 1 from public.venues where id=(c->>'foreignVenueId')::uuid and business_id=(c->>'foreignTenantId')::uuid and archived_at is null)
 or not exists(select 1 from public.pilot_catalog_approvals a join public.pilot_packages p on p.id=a.package_id join public.pilot_releases r on r.id=p.release_id
 where a.id=(c->>'approvalId')::uuid and a.package_id=(c->>'packageId')::uuid and a.business_id=(c->>'tenantId')::uuid and a.venue_id=(c->>'venueId')::uuid
 and r.wine_id=(c->>'wineId')::uuid and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date))
 or not exists(select 1 from public.pilot_catalog_approvals a where a.package_id=(c->>'foreignPackageId')::uuid and a.business_id=(c->>'foreignTenantId')::uuid and a.venue_id=(c->>'foreignVenueId')::uuid and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)) then raise exception 'FIXTURE_BIND_CATALOG_STALE';end if;
for role_name,item in select key,value from jsonb_each(c->'stock') where key in ('lotId','zeroLotId','unmaterializedLotId') loop
 if not exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id and d.owner_tenant_id=l.owner_tenant_id
 join public.receipt_lines line on line.id=d.receipt_line_id and line.owner_tenant_id=d.owner_tenant_id join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=line.owner_tenant_id and receipt.venue_id=line.venue_id
 where l.id=(item#>>'{}')::uuid and l.owner_tenant_id=(c->>'tenantId')::uuid and l.package_id=(c->>'packageId')::uuid and line.venue_id=(c->>'venueId')::uuid and (line.identity_snapshot->>'wine_id')::uuid=(c->>'wineId')::uuid and d.kind='accepted_available') then raise exception 'FIXTURE_BIND_STOCK_LINEAGE_STALE';end if;
end loop;
for item in select value from jsonb_array_elements(coalesce(c->'stock'->'bottleIds','[]')) loop
 if not exists(select 1 from public.physical_bottles where id=(item#>>'{}')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and lot_id=(c->'stock'->>'lotId')::uuid and wine_id=(c->>'wineId')::uuid) then raise exception 'FIXTURE_BIND_BOTTLE_IDENTITY_STALE';end if;
end loop;
if not exists(select 1 from public.custody_locations where id=(c->'stock'->>'rootId')::uuid and tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and kind='venue' and parent_location_id is null and active)
 or not exists(select 1 from public.physical_bottles where id=(c->'stock'->>'zeroBottleId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and lot_id=(c->'stock'->>'zeroLotId')::uuid and status='closed' and remaining_ml=0 and not retired) then raise exception 'FIXTURE_BIND_ZERO_ROOT_STALE';end if;
for item in select value from jsonb_array_elements((c->'stock'->'roomIds')||(c->'stock'->'binIds')) loop
 if not exists(select 1 from public.custody_locations where id=(item#>>'{}')::uuid and tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and kind in ('room','bin') and active) then raise exception 'FIXTURE_BIND_STOCK_PLACE_STALE';end if;
end loop;
if not exists(select 1 from public.custody_locations where id=(c->>'foreignParentId')::uuid and tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid and active) then raise exception 'FIXTURE_BIND_FOREIGN_PLACE_STALE';end if;
"""

C1 = r"""
for role_name,item in select key,value from jsonb_each(f) where key in ('saleObservationId','voidObservationId','refundObservationId','linkedObservationId','reversedLinkedObservationId') loop
 if not exists(select 1 from public.pilot_pos_observations where id=(item#>>'{}')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and package_id=(c->>'packageId')::uuid
 and financial_status=case role_name when 'voidObservationId' then 'void' when 'refundObservationId' then 'refund' else 'sale' end) then raise exception 'FIXTURE_BIND_C1_OBSERVATION_STALE';end if;
end loop;
if (select count(*) from public.pilot_pos_observations where id in(select value::uuid from jsonb_array_elements_text(f->'ambiguousObservationIds')) and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid)<>jsonb_array_length(f->'ambiguousObservationIds')
 or (select count(distinct (source_system,source_event_id)) from public.pilot_pos_observations where id in(select value::uuid from jsonb_array_elements_text(f->'ambiguousObservationIds')))<>1
 or (select count(distinct source_revision) from public.pilot_pos_observations where id in(select value::uuid from jsonb_array_elements_text(f->'ambiguousObservationIds')))<>jsonb_array_length(f->'ambiguousObservationIds') then raise exception 'FIXTURE_BIND_C1_REVISIONS_STALE';end if;
for role_name,item in select observation_key,to_jsonb(event_key) from (values('linkedObservationId','linkedPourId'),('reversedLinkedObservationId','reversedLinkedPourId')) pairs(observation_key,event_key) loop
 if not exists(select 1 from public.pilot_pos_links l join public.physical_stock_events e on e.id=l.physical_event_id where l.observation_id=(f->>role_name)::uuid and e.id=(f->>(item#>>'{}'))::uuid and l.owner_tenant_id=(c->>'tenantId')::uuid and l.venue_id=(c->>'venueId')::uuid and e.event_kind='pour') then raise exception 'FIXTURE_BIND_C1_LINK_STALE';end if;
end loop;
if not exists(select 1 from public.physical_stock_events where reverses_event_id=(f->>'reversedLinkedPourId')::uuid and event_kind='undo')
 or exists(select 1 from public.physical_stock_events where reverses_event_id=(f->>'linkedPourId')::uuid)
 or not exists(select 1 from public.physical_stock_events e where e.id=(f->>'unmatchedPourId')::uuid and e.owner_tenant_id=(c->>'tenantId')::uuid and e.venue_id=(c->>'venueId')::uuid and e.event_kind='pour' and not exists(select 1 from public.pilot_pos_links where physical_event_id=e.id))
 or not exists(select 1 from public.pilot_pos_observations where id=(f->>'foreignObservationId')::uuid and owner_tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid)
 or not exists(select 1 from public.physical_stock_events where id=(f->>'foreignPourId')::uuid and owner_tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid and event_kind='pour') then raise exception 'FIXTURE_BIND_C1_EVENT_STALE';end if;
"""

C2 = r"""
if not exists(select 1 from public.physical_bottles where id=(f->>'sealedBottleId')::uuid and lot_id=(f->>'lotId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='sealed' and not retired)
 or not exists(select 1 from public.physical_bottles where id=(f->>'openBottleId')::uuid and lot_id=(f->>'lotId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='open' and not retired)
 or not exists(select 1 from public.physical_bottles where id=(f->>'closedBottleId')::uuid and lot_id=(f->>'lotId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='closed' and remaining_ml=0)
 or not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=b.owner_tenant_id join public.custody_locations place on place.id=a.custody_location_id and place.tenant_id=a.owner_tenant_id
 where b.lot_id=(f->>'zeroLotId')::uuid and place.id=(f->>'zeroPlaceId')::uuid and place.venue_id=(c->>'venueId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and b.quantity=0 and b.unit_kind='package' and a.kind='available_sealed' and a.active and place.active) then raise exception 'FIXTURE_BIND_C2_PRESTATE_STALE';end if;
if (select sum(b.quantity) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=b.owner_tenant_id where b.lot_id=(f->>'lotId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and a.custody_location_id=(f->>'placeId')::uuid and a.kind='available_sealed' and a.unit_kind='package' and b.unit_kind='package' and a.active) is distinct from (f->>'expectedSealedPackages')::bigint
 or (select count(*) from public.physical_bottles where lot_id=(f->>'lotId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='sealed' and not retired)<>(f->>'expectedPreparedSealed')::bigint
 or (select count(*) from public.physical_bottles where lot_id=(f->>'lotId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='open' and not retired)<>(f->>'expectedOpenBottles')::bigint
 or (select coalesce(sum(remaining_ml),0) from public.physical_bottles where lot_id=(f->>'lotId')::uuid and custody_location_id=(f->>'placeId')::uuid and status='open' and not retired)<>(f->>'expectedRemainingOpenMl')::bigint
 or not exists(select 1 from public.physical_bottles where id=(f->>'foreignBottleId')::uuid and lot_id=(f->>'foreignLotId')::uuid and custody_location_id=(f->>'foreignPlaceId')::uuid and owner_tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid) then raise exception 'FIXTURE_BIND_C2_COUNTS_STALE';end if;
"""

C3 = r"""
-- Immutable original states are event evidence, never a required current prestate.
if not exists(select 1 from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id where e.id=(f->>'originalEventId')::uuid and e.bottle_id=(f->>'bottleId')::uuid and e.owner_tenant_id=(c->>'tenantId')::uuid and e.venue_id=(c->>'venueId')::uuid and e.event_kind in ('pour','waste') and o.operation_key=(f->>'originalOperationKey')::uuid
 and e.before_state||jsonb_build_object('bottleId',e.bottle_id,'lotId',e.lot_id)=f->'originalBefore' and e.after_state||jsonb_build_object('bottleId',e.bottle_id,'lotId',e.lot_id)=f->'originalAfter'
 and (e.before_state->>'remainingMl')::integer-(e.after_state->>'remainingMl')::integer=(f->>'restoreMl')::integer)
 or not exists(select 1 from public.physical_stock_events where id=(f->>'reversalEventId')::uuid and reverses_event_id=(f->>'originalEventId')::uuid and bottle_id=(f->>'bottleId')::uuid and event_kind='undo')
 or not exists(select 1 from public.physical_bottles where id=(f->>'bottleId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and status='open' and not retired)
 or not exists(select 1 from public.physical_bottles where id=(f->>'foreignBottleId')::uuid and owner_tenant_id=(c->>'foreignTenantId')::uuid and venue_id=(c->>'foreignVenueId')::uuid)
 or (f->>'foreignActorId')::uuid is distinct from (c->'roles'->'foreign'->>'actorId')::uuid
 or not exists(select 1 from public.physical_bottles b join public.tenants t on t.id=b.owner_tenant_id join public.personal_contexts pc on pc.id=t.id where b.id=(f->>'personalBottleId')::uuid and t.id=(f->>'personalTenantId')::uuid and t.kind='personal' and t.archived_at is null and b.venue_id is null and pc.owner_actor_id=(c->>'actorId')::uuid) then raise exception 'FIXTURE_BIND_C3_HISTORY_STALE';end if;
"""

C4 = r"""
if (f->>'revokedActorUserId')::uuid is distinct from (c->'roles'->'revoked'->>'actorUserId')::uuid
 or not exists(select 1 from public.stock_operations where operation_key=(f->>'nonImportOperationKey')::uuid and actor_id=(c->>'actorId')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and kind='physical_service') then raise exception 'FIXTURE_BIND_C4_SERVICE_HISTORY_STALE';end if;
"""

C5 = r"""
for role_name,item in select key,value from jsonb_each(f->'nonV2ObservationIds') loop
 if not exists(select 1 from public.pilot_pos_observations where id=(item#>>'{}')::uuid and owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and package_id=(c->>'packageId')::uuid and source_system=role_name) then raise exception 'FIXTURE_BIND_C5_SOURCE_STALE';end if;
end loop;
"""

C6 = r"""
for role_name,item in select key,value from jsonb_each(f) where key in ('rootId','sourceId','destinationId') loop
 if not exists(select 1 from public.custody_locations where id=(item#>>'{}')::uuid and tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and active) then raise exception 'FIXTURE_BIND_C6_PLACE_STALE';end if;
end loop;
if not exists(select 1 from public.custody_locations where id=(f->>'rootId')::uuid and parent_location_id is null and kind='venue')
 or not exists(select 1 from public.physical_bottles b join public.stock_lots l on l.id=b.lot_id and l.owner_tenant_id=b.owner_tenant_id where b.id=(f->>'bottleId')::uuid and b.lot_id=(f->>'lotId')::uuid and l.package_id=(c->>'packageId')::uuid and b.wine_id=(c->>'wineId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and b.venue_id=(c->>'venueId')::uuid and b.custody_location_id=(f->>'sourceId')::uuid and b.captured_capacity_ml=(f->>'capacityMl')::integer and b.remaining_ml=b.captured_capacity_ml and b.state_version=(f->>'stateVersion')::bigint and b.status='sealed' and not b.retired)
 or (f->>'foreignParentId')::uuid is distinct from (c->>'foreignParentId')::uuid then raise exception 'FIXTURE_BIND_C6_BOTTLE_PRESTATE_STALE';end if;
"""

C7 = r"""
if (f->>'observationCompletedAt')::timestamptz>clock_timestamp() then raise exception 'FIXTURE_BIND_C7_FUTURE_CAPTURE';end if;
for item in select value from jsonb_array_elements(f->'rows') loop
 if not exists(select 1 from public.stock_lots l join public.receipt_line_dispositions d on d.id=l.origin_disposition_id and d.owner_tenant_id=l.owner_tenant_id join public.receipt_lines line on line.id=d.receipt_line_id and line.owner_tenant_id=d.owner_tenant_id join public.receipts receipt on receipt.id=line.receipt_id and receipt.owner_tenant_id=line.owner_tenant_id and receipt.venue_id=line.venue_id
 where l.id=(item->>'lotId')::uuid and l.owner_tenant_id=(c->>'tenantId')::uuid and l.package_id=(item->>'packageId')::uuid and line.venue_id=(c->>'venueId')::uuid and (line.identity_snapshot->>'wine_id')::uuid=(item->>'wineId')::uuid) then raise exception 'FIXTURE_BIND_C7_LINEAGE_STALE';end if;
 if item->>'kind'='sealed_remainder' then
  if not exists(select 1 from public.stock_balances b join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=b.owner_tenant_id join public.custody_locations place on place.id=a.custody_location_id and place.tenant_id=a.owner_tenant_id
  where b.lot_id=(item->>'lotId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and a.custody_location_id=(item->>'locationId')::uuid and place.venue_id=(c->>'venueId')::uuid and b.unit_kind='package' and a.unit_kind='package' and a.kind='available_sealed' and a.active and place.active
  and b.quantity-(select count(*) from public.physical_bottles where lot_id=b.lot_id and custody_location_id=place.id and status='sealed' and not retired)=(item->>'sealedPackages')::bigint) then raise exception 'FIXTURE_BIND_C7_BALANCE_STALE';end if;
 else
  if not exists(select 1 from public.physical_bottles b where b.id=(item->>'bottleId')::uuid and b.owner_tenant_id=(c->>'tenantId')::uuid and b.venue_id=(c->>'venueId')::uuid and b.lot_id=(item->>'lotId')::uuid and b.wine_id=(item->>'wineId')::uuid and b.custody_location_id=(item->>'locationId')::uuid and b.status=item->>'status' and not b.retired
  and case when b.status='sealed' then 1 else 0 end=(item->>'sealedPackages')::bigint and case when b.status='open' then 1 else 0 end=(item->>'openBottles')::bigint and case when b.status='open' then b.remaining_ml else 0 end=(item->>'openMl')::bigint) then raise exception 'FIXTURE_BIND_C7_BOTTLE_STALE';end if;
 end if;
 if not exists(with recursive path as (
  select id,parent_location_id,kind,array[id] ids,1 depth from public.custody_locations where id=(item->>'locationId')::uuid and tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and active
  union all select p.id,p.parent_location_id,p.kind,array_prepend(p.id,path.ids),path.depth+1 from path join public.custody_locations p on p.id=path.parent_location_id where p.tenant_id=(c->>'tenantId')::uuid and p.venue_id=(c->>'venueId')::uuid and p.active and path.depth<64 and not p.id=any(path.ids))
  select 1 from path where parent_location_id is null and kind='venue' and to_jsonb(ids)=item->'pathIds') then raise exception 'FIXTURE_BIND_C7_PATH_STALE';end if;
end loop;
if jsonb_array_length(f->'rows')<>(select count(*) from public.stock_balances b join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=b.owner_tenant_id join public.custody_locations place on place.id=a.custody_location_id and place.tenant_id=a.owner_tenant_id where b.owner_tenant_id=(c->>'tenantId')::uuid and place.venue_id=(c->>'venueId')::uuid and b.unit_kind='package' and a.unit_kind='package' and a.kind='available_sealed' and a.active and place.active)
 +(select count(*) from public.physical_bottles where owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and status in ('sealed','open') and not retired) then raise exception 'FIXTURE_BIND_C7_INCOMPLETE_CAPTURE';end if;
"""

C8 = r"""
for role_name,item in select key,value from jsonb_each(cost) where key in ('fixture','prepared_fixture') loop
 if not exists(select 1 from public.pilot_receiving_cost_drafts d where d.id=(item->>'privateRecordId')::uuid and d.actor_id=(c->>'actorId')::uuid and d.owner_tenant_id=(c->>'tenantId')::uuid and d.venue_id=(item->>'venueId')::uuid and d.revision=(item->>'privateRevision')::integer and d.state=case role_name when 'fixture' then 'recorded' else 'prepared' end and d.submission=item->'canonicalSubmission'
 and d.draft->'scope'->>'actorUserId'=c->>'actorUserId' and d.draft->'scope'->>'businessId'=c->>'tenantId' and d.draft->'scope'->>'venueId'=item->>'venueId') then raise exception 'FIXTURE_BIND_C8_PRIVATE_RECORD_STALE';end if;
 if role_name='prepared_fixture' then
  if exists(select 1 from public.stock_operations where owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(item->>'venueId')::uuid and operation_key=(item->>'operationKey')::uuid) then raise exception 'FIXTURE_BIND_C8_PREPARED_ALREADY_COMMITTED';end if;
 else
  if not exists(select 1 from public.receipts receipt join public.stock_operations o on o.id=receipt.operation_id join public.receipt_lines line on line.receipt_id=receipt.id and line.owner_tenant_id=receipt.owner_tenant_id join public.receipt_money_components money on money.receipt_line_id=line.id and money.owner_tenant_id=line.owner_tenant_id
  where receipt.id=(item->>'receiptId')::uuid and receipt.owner_tenant_id=(c->>'tenantId')::uuid and receipt.venue_id=(item->>'venueId')::uuid and o.actor_id=(c->>'actorId')::uuid and o.operation_key=(item->>'operationKey')::uuid and o.kind='receive'
  and line.approval_id=(item->'canonicalSubmission'->>'approvalId')::uuid and line.received_package_id=(item->'canonicalSubmission'->>'packageId')::uuid and line.received_packages=(item->'canonicalSubmission'->>'packageCount')::bigint and line.package_volume_ml=(item->'canonicalSubmission'->>'packageVolumeMl')::integer
  and money.amount_minor::text=item->>'costMinor' and money.currency=item->>'currency' and money.basis='per_package' and money.normalization_status='normalized')
  or (item->>'qualifyingGrantId')::uuid is distinct from (c->'roles'->'cost'->>'grantId')::uuid then raise exception 'FIXTURE_BIND_C8_RECEIPT_STALE';end if;
 end if;
end loop;
for item in select value from jsonb_each(cost->'abandon_fixture') loop
 if not exists(select 1 from public.pilot_receiving_cost_drafts d where d.id=(item->>'id')::uuid and d.actor_id=(c->>'actorId')::uuid and d.owner_tenant_id=(c->>'tenantId')::uuid and d.venue_id=(item->>'venueId')::uuid and d.revision=(item->>'revision')::integer and d.state='draft' and d.submission is null and d.draft->'scope'->>'actorUserId'=c->>'actorUserId') then raise exception 'FIXTURE_BIND_C8_ABANDON_PRESTATE_STALE';end if;
end loop;
"""

C9 = r"""
for item in select value from jsonb_array_elements(f->'rows') loop
 if not exists(select 1 from public.pilot_catalog_approvals a where a.id=(item->>'approvalId')::uuid and a.package_id=(item->>'packageId')::uuid and a.business_id=(c->>'tenantId')::uuid and a.venue_id=(c->>'venueId')::uuid) then raise exception 'FIXTURE_BIND_C9_APPROVAL_STALE';end if;
 if (item->>'accepted')::bigint=0 then
  if exists(select 1 from public.stock_operations where owner_tenant_id=(c->>'tenantId')::uuid and venue_id=(c->>'venueId')::uuid and operation_key=(item->>'operationKey')::uuid) then raise exception 'FIXTURE_BIND_C9_ZERO_CREATED_OPERATION';end if;
 else
  if not exists(select 1 from public.stock_operations o join public.receipts receipt on receipt.operation_id=o.id and receipt.owner_tenant_id=o.owner_tenant_id and receipt.venue_id=o.venue_id join public.receipt_lines line on line.receipt_id=receipt.id and line.owner_tenant_id=receipt.owner_tenant_id and line.venue_id=receipt.venue_id
  where o.operation_key=(item->>'operationKey')::uuid and o.owner_tenant_id=(c->>'tenantId')::uuid and o.venue_id=(c->>'venueId')::uuid and o.actor_id=(c->>'actorId')::uuid and o.kind='receive' and receipt.id=(item->>'receiptId')::uuid and (o.result->>'receipt_id')::uuid=receipt.id
  and line.approval_id=(item->>'approvalId')::uuid and line.received_package_id=(item->>'packageId')::uuid and line.received_packages=(item->>'accepted')::bigint and line.package_volume_ml=(item->>'volumeMl')::integer) then raise exception 'FIXTURE_BIND_C9_RECEIPT_STALE';end if;
 end if;
end loop;
"""


def assertions(criterion):
    if criterion == 'C10': raise ValueError('C10 complete actual scenario registry producer is not implemented')
    specific = {'C1': C1, 'C2': C2, 'C3': C3, 'C4': C4, 'C5': C5, 'C6': C6, 'C7': C7, 'C8': C8, 'C9': C9}[criterion]
    return schema_assertions() + '\n' + COMMON_ASSERTIONS + '\n' + specific
