"""Fixed read-only evidence queries. No query text or table name comes from inputs."""
import json
import re

TABLES = ('custody_locations', 'stock_operations', 'receipts', 'receipt_lines', 'receipt_line_dispositions',
          'stock_lots', 'stock_accounts', 'stock_movements', 'stock_postings', 'stock_balances', 'receipt_money_components',
          'physical_bottles', 'physical_stock_events', 'stock_conversions', 'pilot_pos_observations', 'pilot_pos_links',
          'pilot_pos_import_batches', 'pilot_pos_import_rows', 'pilot_pos_mapping_series', 'pilot_pos_mapping_versions',
          'pilot_pos_import_v2_batches', 'pilot_pos_import_v2_rows', 'pilot_pos_mapping_bindings',
          'pilot_venue_place_creations', 'pilot_venue_sealed_moves', 'pilot_count_sessions',
          'pilot_count_bottle_snapshots', 'pilot_count_lot_snapshots', 'pilot_count_reconciliations', 'pilot_count_exact_selectors',
          'pilot_receiving_cost_drafts')
UUID = re.compile('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def uid(value):
    if not isinstance(value, str) or not UUID.fullmatch(value):
        raise ValueError('missing exact actual UUID')
    return "'" + value + "'::uuid"


KEYS = {name: ('id',) for name in TABLES}
KEYS.update(stock_balances=('lot_id','account_id'), stock_conversions=('movement_id',),
            pilot_venue_place_creations=('place_id',),pilot_venue_sealed_moves=('operation_id',),
            pilot_count_bottle_snapshots=('session_id','bottle_id'),pilot_count_lot_snapshots=('session_id','lot_id','custody_location_id'),
            pilot_count_reconciliations=('session_id',),pilot_count_exact_selectors=('session_id',),
            pilot_pos_mapping_bindings=('observation_id',),pilot_receiving_cost_drafts=('id','actor_id','owner_tenant_id','venue_id'))


def snapshot():
    pairs = []
    for name in TABLES:
        identity = 'jsonb_build_array(' + ','.join('t.'+key for key in KEYS[name]) + ')::text'
        value = "jsonb_build_object('count',count(*),'sha256',encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]')::text,'UTF8')),'hex'),'rowHashes',coalesce(jsonb_object_agg(" + identity + ",encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')),'{}')"
        value += ",'details',coalesce(jsonb_agg(to_jsonb(t) order by " + identity + "),'[]')"
        value += ')'
        pairs.append("'"+name+"',(select "+value+' from public.'+name+' t)')
    return 'jsonb_build_object(' + ','.join(pairs) + ')'


def rows(table, predicate):
    if table not in TABLES + ('pilot_receiving_cost_drafts',):
        raise ValueError('unregistered fixed query table')
    return "(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]') from public." + table + ' x where ' + predicate + ')'


def operation(request, scope):
    tenant, venue, key = uid(scope['tenantId']), uid(scope['venueId']), uid(request['operationKey'])
    op = '(select id from public.stock_operations where owner_tenant_id=' + tenant + ' and venue_id=' + venue + ' and operation_key=' + key + ')'
    fields = ["'observedDate',current_date::text", "'operation',(select to_jsonb(o) from public.stock_operations o where o.id=" + op + ')',
              "'payloadText',(select canonical_payload::text from public.stock_operations where id="+op+')',
              "'operationGrant',(select to_jsonb(g) from public.scope_grants g where g.id=(select grant_id from public.stock_operations where id="+op+'))']
    direct = {'physical_stock_events': 'events', 'stock_movements': 'movements', 'pilot_pos_observations': 'observations',
              'pilot_pos_import_batches': 'importBatches', 'pilot_pos_import_v2_batches': 'v2Batches',
              'pilot_venue_place_creations': 'creations', 'pilot_venue_sealed_moves': 'moves', 'receipts': 'receipts',
              'pilot_count_sessions': 'sessions', 'pilot_count_exact_selectors': 'selectors'}
    for table, name in direct.items():
        fields.append("'" + name + "'," + rows(table, 'x.operation_id=' + op))
    fields.extend([
        "'bottleSnapshots',"+rows('pilot_count_bottle_snapshots','x.session_id in(select id from public.pilot_count_sessions where operation_id='+op+')'),
        "'lotSnapshots',"+rows('pilot_count_lot_snapshots','x.session_id in(select id from public.pilot_count_sessions where operation_id='+op+')'),
        "'postings'," + rows('stock_postings', 'x.movement_id in(select id from public.stock_movements where operation_id=' + op + ')'),
        "'lines'," + rows('receipt_lines', 'x.receipt_id in(select id from public.receipts where operation_id=' + op + ')'),
        "'lots'," + rows('stock_lots', 'x.origin_disposition_id in(select id from public.receipt_line_dispositions where receipt_line_id in(select id from public.receipt_lines where receipt_id in(select id from public.receipts where operation_id=' + op + ')))'),
        "'money'," + rows('receipt_money_components', 'x.receipt_id in(select id from public.receipts where operation_id=' + op + ')'),
        "'importRows'," + rows('pilot_pos_import_rows', 'x.batch_id in(select id from public.pilot_pos_import_batches where operation_id=' + op + ')'),
        "'v2Rows'," + rows('pilot_pos_import_v2_rows', 'x.batch_id in(select id from public.pilot_pos_import_v2_batches where operation_id=' + op + ')'),
        "'mappingVersions'," + rows('pilot_pos_mapping_versions', 'x.operation_id=' + op),
        "'privateCost'," + rows('pilot_receiving_cost_drafts', "x.owner_tenant_id=" + tenant + ' and x.venue_id=' + venue + " and x.submission->>'operationKey'=" + key + '::text'),
    ])
    child_ids = '(select observation_id from public.pilot_pos_import_rows where batch_id in(select id from public.pilot_pos_import_batches where operation_id=' + op + ') union select observation_id from public.pilot_pos_import_v2_rows where batch_id in(select id from public.pilot_pos_import_v2_batches where operation_id=' + op + '))'
    fields.extend(["'childObservations'," + rows('pilot_pos_observations', 'x.id in' + child_ids),
                   "'bindings'," + rows('pilot_pos_mapping_bindings', 'x.observation_id in' + child_ids),
                   "'childOperations'," + rows('stock_operations', 'x.id in(select operation_id from public.pilot_pos_observations where id in' + child_ids + ')'),
                   "'createdPlaces'," + rows('custody_locations', 'x.id in(select place_id from public.pilot_venue_place_creations where operation_id=' + op + ')')])
    fields.append("'mappingSeries',"+rows('pilot_pos_mapping_series','x.id in(select series_id from public.pilot_pos_mapping_versions where operation_id='+op+')'))
    fields.extend(["'dispositions'," + rows('receipt_line_dispositions', 'x.receipt_line_id in(select id from public.receipt_lines where receipt_id in(select id from public.receipts where operation_id=' + op + '))'),
                   "'postingAccounts',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.stock_accounts a where a.id in(select account_id from public.stock_postings where movement_id in(select id from public.stock_movements where operation_id=" + op + ')))'])
    command = request.get('command', {})
    packages={request['packageId']} if request.get('packageId') else set()
    if command.get('packageId'): packages.add(command['packageId'])
    for row in command.get('rows', []):
        if row.get('packageId'): packages.add(row['packageId'])
    package_ids=','.join(uid(x) for x in sorted(packages))
    condition='p.id in('+package_ids+')' if package_ids else 'false'
    fields.append("'catalog',(select coalesce(jsonb_agg(jsonb_build_object('package_id',p.id,'package_kind',p.package_kind,'volume_ml',p.volume_ml,'release_id',re.id,'wine_id',w.id,'producer_id',pr.id,'vintage_kind',re.vintage_kind,'vintage_year',re.vintage_year,'wine_name',w.name,'producer_name',pr.name,'package_source_system',p.source_system,'package_source_id',p.source_id) order by p.id),'[]') from public.pilot_packages p join public.pilot_releases re on re.id=p.release_id join public.pilot_wines w on w.id=re.wine_id join public.pilot_producers pr on pr.id=w.producer_id where "+condition+')')
    fields.append("'approvals',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.pilot_catalog_approvals a where "+('a.package_id in('+package_ids+')' if package_ids else 'false')+')')
    if command.get('reversalOfOperationKey'):
        original = '(select e.id from public.physical_stock_events e join public.stock_operations o on o.id=e.operation_id where o.owner_tenant_id=' + tenant + ' and o.venue_id=' + venue + ' and o.operation_key=' + uid(command['reversalOfOperationKey']) + ' and e.bottle_id=' + uid(command['bottleId']) + ')'
        fields.extend(["'reversalTarget'," + rows('physical_stock_events', 'x.id=' + original), "'reversalPostings'," + rows('stock_postings', 'x.movement_id in(select movement_id from public.physical_stock_events where id=' + original + ')'),
                       "'reversalOperation',"+rows('stock_operations','x.id in(select operation_id from public.physical_stock_events where id='+original+')'),
                       "'reversalMovement',"+rows('stock_movements','x.id in(select movement_id from public.physical_stock_events where id='+original+')')])
    bottle_ids = ([command['bottleId']] if command.get('bottleId') else command.get('bottleIds', []))
    fields.append("'reviewBottles'," + rows('physical_bottles', 'x.id in(' + ','.join(uid(x) for x in bottle_ids) + ')' if bottle_ids else 'false'))
    return 'jsonb_build_object(' + ','.join(fields) + ')'


def selector(command, scope):
    tenant, venue = uid(scope['tenantId']), uid(scope['venueId'])
    ids = ','.join(uid(x) for x in command['bottleIds'])
    bottles = "(select coalesce(jsonb_agg(id::text order by id),'[]') from public.physical_bottles where " + ('id in(' + ids + ')' if ids else 'false') + ' and owner_tenant_id=' + tenant + ' and venue_id=' + venue + " and status='open' and not retired)"
    conditions = []
    for pair in command['lotLocations']:
        conditions.append('(l.id=' + uid(pair['lotId']) + ' and a.custody_location_id=' + uid(pair['custodyLocationId']) + ')')
    lots = "(select coalesce(jsonb_agg(jsonb_build_object('lotId',l.id,'custodyLocationId',a.custody_location_id) order by l.id,a.custody_location_id),'[]') from public.stock_lots l join public.stock_balances b on b.lot_id=l.id and b.owner_tenant_id=l.owner_tenant_id join public.stock_accounts a on a.id=b.account_id and a.owner_tenant_id=l.owner_tenant_id join public.custody_locations p on p.id=a.custody_location_id and p.tenant_id=l.owner_tenant_id where (" + (' or '.join(conditions) if conditions else 'false') + ') and l.owner_tenant_id=' + tenant + ' and p.venue_id=' + venue + " and p.active and a.active and a.kind='available_sealed' and b.unit_kind='package' and b.quantity between 0 and 1000)"
    return "jsonb_build_object('bottleIds'," + bottles + ",'lotLocations'," + lots + ')'


def grant(registry, role):
    item = registry['roles'][role]
    return "(select to_jsonb(g) from public.scope_grants g where g.id=" + uid(item['grantId']) + ' and g.actor_id=' + uid(item['actorId']) + ')'


def wrap(expression):
    # r.main('sql') opens its own transaction. Set it read-only before its first query.
    return ("set local transaction_read_only=on; set local search_path=pg_catalog,public; set local statement_timeout='15s';\n"
            "select 'NEXT_TEN_HTTP_SQL='||replace(encode(convert_to(jsonb_build_object('database',current_database(),"
            "'actor',current_user,'readOnly',current_setting('transaction_read_only'),'value'," + expression + ")::text,'UTF8'),'base64'),E'\\n','');\n")
