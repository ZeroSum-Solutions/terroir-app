"""Fixed read-only browser ledger projection. No registry-provided SQL or identifiers."""
import hashlib
import json
import re

UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
TABLES = ('receipt_line_dispositions', 'stock_lots', 'stock_movements', 'stock_postings', 'stock_conversions',
          'pilot_venue_place_creations', 'pilot_venue_sealed_moves', 'stock_operations', 'physical_stock_events', 'receipts', 'receipt_lines',
          'receipt_money_components', 'pilot_pos_observations', 'pilot_pos_links',
          'pilot_pos_import_batches', 'pilot_pos_import_rows', 'pilot_pos_mapping_series',
          'pilot_pos_mapping_versions', 'pilot_pos_import_v2_batches', 'pilot_pos_import_v2_rows',
          'pilot_pos_mapping_bindings', 'pilot_count_sessions', 'pilot_count_exact_selectors',
          'pilot_count_reconciliations', 'pilot_count_bottle_snapshots', 'pilot_count_lot_snapshots')


def uid(value):
    if not isinstance(value, str) or not UUID.fullmatch(value):
        raise ValueError('Actual UUID required')
    return "'" + value + "'::uuid"


def query(scope, private_cost):
    owner, venue, actor, auth = (uid(scope[x]) for x in ('tenantId', 'venueId', 'actorId', 'actorUserId'))
    # Immutable rows are hashed inside PostgreSQL, including private payloads;
    # only IDs and hashes leave SQL. Baseline IDs allow later append-only checks.
    immutable = []
    for table in TABLES:
        predicate = f"to_jsonb(t)->>'owner_tenant_id'={owner}::text"
        if table == 'receipt_money_components' and not private_cost:
            continue
        if table == 'pilot_count_reconciliations':
            predicate = f"exists(select 1 from public.stock_operations o where o.id=t.operation_id and o.owner_tenant_id={owner} and o.venue_id={venue})"
        elif table == 'stock_conversions':
            predicate = f"exists(select 1 from public.stock_movements m where m.id=t.movement_id and m.owner_tenant_id={owner} and m.venue_id={venue})"
        elif table == 'receipt_lines':
            predicate = f"exists(select 1 from public.receipts r where r.id=t.receipt_id and r.owner_tenant_id={owner} and r.venue_id={venue})"
        else:
            # Some child tables intentionally carry no venue; exact tenant rows
            # are still included in immutable checks, never exposed as raw DTOs.
            predicate += f" and (not (to_jsonb(t)?'venue_id') or to_jsonb(t)->>'venue_id'={venue}::text)"
        immutable.append(f"select '{table}/'||coalesce(to_jsonb(t)->>'id',to_jsonb(t)->>'observation_id',to_jsonb(t)->>'place_id',to_jsonb(t)->>'operation_id',to_jsonb(t)->>'movement_id',concat_ws('/',to_jsonb(t)->>'session_id',to_jsonb(t)->>'bottle_id',to_jsonb(t)->>'lot_id',to_jsonb(t)->>'custody_location_id')) k,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h from public.{table} t where {predicate}")
    rows = '\nunion all\n'.join(immutable)
    private_permission = 'and g.can_receive and g.enter_cost and g.view_cost' if private_cost else ''
    authorized = f"exists(select 1 from public.actors a join public.scope_grants g on g.actor_id=a.id join public.tenants t on t.id=g.tenant_id join public.venues v on v.business_id=t.id where a.id={actor} and a.auth_user_id={auth} and a.disabled_at is null and t.id={owner} and t.archived_at is null and v.id={venue} and v.archived_at is null and g.revoked_at is null and g.tenant_kind='business' and (g.scope_kind='business_all' or g.scope_kind='venue' and g.venue_id={venue}) {private_permission})"
    money = "'[]'::jsonb"
    if private_cost:
        money = "coalesce((select jsonb_agg(jsonb_build_object('receiptId',r.id,'minor',m.amount_minor::text,'currency',m.currency,'basis',m.basis) order by r.id) from public.receipt_money_components m join public.receipt_lines l on l.id=m.receipt_line_id join public.receipts r on r.id=l.receipt_id where r.owner_tenant_id=" + owner + " and r.venue_id=" + venue + "),'[]')"
    return f"""set transaction read only;
with immutable as ({rows}),
b as (select p.*,l.package_id from public.physical_bottles p join public.stock_lots l on l.id=p.lot_id where p.owner_tenant_id={owner} and p.venue_id={venue}),
s as (select s.*,a.custody_location_id,l.package_id from public.stock_balances s join public.stock_lots l on l.id=s.lot_id join public.receipt_line_dispositions d on d.id=l.origin_disposition_id join public.receipt_lines rl on rl.id=d.receipt_line_id join public.receipts rc on rc.id=rl.receipt_id join public.stock_accounts a on a.id=s.account_id join public.custody_locations c on c.id=a.custody_location_id where s.owner_tenant_id={owner} and c.venue_id={venue} and a.kind='available_sealed' and a.unit_kind='package' and a.active and c.active and s.unit_kind='package' and s.quantity>=0 and a.owner_tenant_id={owner} and c.tenant_id={owner} and l.owner_tenant_id={owner} and d.owner_tenant_id={owner} and rl.owner_tenant_id={owner} and rc.owner_tenant_id={owner} and rl.venue_id={venue} and rc.venue_id={venue}),
o as (select * from public.stock_operations where owner_tenant_id={owner} and venue_id={venue}),
e as (select e.*,o.operation_key from public.physical_stock_events e join o on o.id=e.operation_id),
p as (select * from public.pilot_pos_observations where owner_tenant_id={owner} and venue_id={venue}),
ln as (select * from public.pilot_pos_links where owner_tenant_id={owner} and venue_id={venue}),
r as (select r.*,o.operation_key from public.receipts r join o on o.id=r.operation_id),
pl as (select * from public.custody_locations where tenant_id={owner} and venue_id={venue}),
ss as (select c.*,o.operation_key,x.selector,z.operation_key reconciled_key from public.pilot_count_sessions c join o on o.id=c.operation_id left join public.pilot_count_exact_selectors x on x.session_id=c.id left join public.pilot_count_reconciliations y on y.session_id=c.id left join o z on z.id=y.operation_id),
raw as (select jsonb_build_object(
'authorized',{authorized},
'internalRows',coalesce((select jsonb_object_agg(k,h) from immutable),'{{}}'),
'facts',jsonb_build_object(
'counts',jsonb_build_object('bottles',(select count(*) from b),'balances',(select count(*) from s),'events',(select count(*) from e),'observations',(select count(*) from p),'links',(select count(*) from ln),'operations',(select count(*) from o)),
'stockDigest',encode(sha256(convert_to(jsonb_build_array((select coalesce(jsonb_agg(to_jsonb(b) order by id),'[]') from b),(select coalesce(jsonb_agg(to_jsonb(s) order by lot_id,account_id),'[]') from s),(select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from e),(select coalesce(jsonb_object_agg(k,h),'{{}}') from immutable where split_part(k,'/',1) in ('receipts','receipt_lines','receipt_line_dispositions','stock_lots','stock_movements','stock_postings','stock_conversions')))::text,'UTF8')),'hex'),
'auditDigest',encode(sha256(convert_to(coalesce((select jsonb_object_agg(k,h) from immutable),'{{}}')::text,'UTF8')),'hex'),
'originalsDigest',repeat('0',64),
'bottles',coalesce((select jsonb_agg(jsonb_build_object('id',id,'lotId',lot_id,'packageId',package_id,'wineId',wine_id,'locationId',custody_location_id,'status',status,'retired',retired,'ml',remaining_ml,'version',state_version,'capacityMl',captured_capacity_ml) order by id) from b),'[]'),
'balances',coalesce((select jsonb_agg(jsonb_build_object('lotId',lot_id,'packageId',package_id,'locationId',custody_location_id,'accountId',account_id,'quantity',quantity,'version',posting_version) order by lot_id,account_id) from s),'[]'),
'operations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'key',operation_key,'kind',kind,'canonicalSha256',encode(sha256(convert_to(canonical_payload::text,'UTF8')),'hex')) order by id) from o),'[]'),
'events',coalesce((select jsonb_agg(jsonb_build_object('id',id,'operationKey',operation_key,'bottleId',bottle_id,'lotId',lot_id,'locationId',custody_location_id,'kind',event_kind,'reversesId',reverses_event_id,'before',before_state,'after',after_state) order by id) from e),'[]'),
'observations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'sourceEventId',source_event_id,'sourceSystem',source_system,'revision',source_revision,'status',financial_status,'packageId',package_id,'ml',quantity_ml) order by id) from p),'[]'),
'links',coalesce((select jsonb_agg(jsonb_build_object('id',id,'observationId',observation_id,'eventId',physical_event_id) order by id) from ln),'[]'),
'receipts',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'operationKey',r.operation_key,'packageId',l.received_package_id,'packages',l.received_packages,'volumeMl',l.package_volume_ml) order by r.id,l.id) from r join public.receipt_lines l on l.receipt_id=r.id),'[]'),
'money',{money},
'places',coalesce((select jsonb_agg(jsonb_build_object('id',id,'parentId',parent_location_id,'name',name,'kind',kind) order by id) from pl),'[]'),
'importRows',coalesce((select jsonb_agg(v order by v->>'id') from (select jsonb_build_object('id',t.id,'batchId',t.batch_id,'ordinal',t.ordinal,'disposition',t.disposition,'packageId',t.package_id,'ml',t.quantity_ml,'observationId',t.observation_id,'mappingVersionId',to_jsonb(t)->>'mapping_version_id') v from public.pilot_pos_import_rows t where t.owner_tenant_id={owner} and t.venue_id={venue} union all select jsonb_build_object('id',t.id,'batchId',t.batch_id,'ordinal',t.ordinal,'disposition',t.disposition,'packageId',t.package_id,'ml',t.quantity_ml,'observationId',t.observation_id,'mappingVersionId',t.mapping_version_id) from public.pilot_pos_import_v2_rows t where t.owner_tenant_id={owner} and t.venue_id={venue}) k),'[]'),
'mappings',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'seriesId',v.series_id,'ordinal',v.ordinal,'packageId',v.package_id,'from',v.effective_from,'numerator',v.recipe_numerator_ml,'denominator',v.recipe_denominator_units) order by v.id) from public.pilot_pos_mapping_versions v where v.owner_tenant_id={owner} and v.venue_id={venue}),'[]'),
'batches',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'version',t.schema_version,'rowCount',t.row_count,'operationId',t.operation_id) order by t.id) from (select id,schema_version,row_count,operation_id from public.pilot_pos_import_batches where owner_tenant_id={owner} and venue_id={venue} union all select id,schema_version,row_count,operation_id from public.pilot_pos_import_v2_batches where owner_tenant_id={owner} and venue_id={venue}) t),'[]'),
'sessions',coalesce((select jsonb_agg(jsonb_build_object('id',id,'operationKey',operation_key,'selector',coalesce(selector,'{{}}'),'cutoff',cutoff,'reconciledOperationKey',reconciled_key) order by id) from ss),'[]')
)) v)
select 'NEXT_TEN_FIXTURE='||replace(encode(convert_to(v::text,'UTF8'),'base64'),chr(10),'') from raw;
"""


def originals(current, baseline=None):
    if not isinstance(current, dict) or len(current) > 20000:
        raise ValueError('Unbounded immutable projection')
    keys = current if baseline is None else baseline
    retained = {key: current.get(key) for key in keys}
    return hashlib.sha256(json.dumps(retained, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
