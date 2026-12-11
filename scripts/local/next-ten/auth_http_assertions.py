"""Independent observed HTTP/SQL predicates. Inputs supply requests, never verdicts."""
import json
import importlib.util
from pathlib import Path
import re
from collections import defaultdict

READS = {'T0': '/api/pilot/stock', 'C1': '/api/pilot/pos', 'C2': '/api/pilot/stock',
         'C3': '/api/pilot/physical/history', 'C4': '/api/pilot/pos/import', 'C5': '/api/pilot/pos/mappings',
         'C6': '/api/pilot/places', 'C7': '/api/pilot/stock/export', 'C8': '/api/pilot/receiving/cost-draft',
         'C9': '/api/pilot/stock', 'C10': '/api/pilot/stock'}
WRITERS = {'C3': ('/api/pilot/service',), 'C4': ('/api/pilot/pos/import',),
           'C5': ('/api/pilot/pos/mappings', '/api/pilot/pos/import'), 'C6': ('/api/pilot/places', '/api/pilot/places'),
           'C8': ('/api/pilot/receiving',), 'C9': ('/api/pilot/receiving',), 'C10': ('/api/pilot/count', '/api/pilot/count')}
ROLES = ('permitted', 'cost', 'no_grant', 'foreign', 'revoked', 'pos_only')


def check(ok, reason):
    if not ok:
        raise AssertionError(reason)


def scope(registry, role, venue=None):
    return {'actorId': registry['roles'][role]['actorId'], 'tenantId': registry['tenantId'], 'venueId': venue or registry['venueId']}


def exact(value, keys):
    check(isinstance(value, dict) and equal(set(value),set(keys)), 'unknown or missing fields')


def unchanged(before, after):
    check(equal(before,after), 'read/denial/replay changed canonical stock or audit rows')


def row_key(*values): return json.dumps(list(values), ensure_ascii=False)


def observed_table(table):
    check(isinstance(table,dict) and type(table.get('count')) is int and table['count']>=0
          and isinstance(table.get('rowHashes'),dict) and equal(len(table['rowHashes']),table['count'])
          and all(isinstance(k,str) and isinstance(v,str) and re.fullmatch('[0-9a-f]{64}',v) for k,v in table['rowHashes'].items()),
          'incomplete per-row snapshot')


def changed_only(before, after, allowed, deltas, mutable=None):
    check(equal(set(before),set(after)), 'incomplete table observation')
    mutable=mutable or {}
    for name in before:
        observed_table(before[name]);observed_table(after[name])
        if name not in allowed: check(equal(before[name],after[name]), 'unrelated canonical table changed')
        old,new=before[name]['rowHashes'],after[name]['rowHashes']
        for key,digest in old.items():
            check(key in new and (key in mutable.get(name,set()) or equal(new[key],digest)), 'unrelated existing canonical row changed or removed')
        if name in deltas: check(equal(after[name]['count'] - before[name]['count'],deltas[name]), 'canonical row cardinality delta')


def exact_balance_delta(before,after,postings,tenant):
    def indexed(table):
        observed_table(table);rows=table.get('details');check(isinstance(rows,list) and equal(len(rows),table['count']),'balance row details incomplete')
        result={}
        for row in rows:
            exact(row,('owner_tenant_id','lot_id','account_id','unit_kind','quantity','posting_version','updated_at'))
            key=(row['owner_tenant_id'],row['lot_id'],row['account_id'],row['unit_kind'])
            check(key not in result and type(row['quantity']) is int and type(row['posting_version']) is int and row['posting_version']>0,'balance identity/value invalid');result[key]=row
        check(equal({row_key(k[1],k[2]) for k in result},set(table['rowHashes'])),'balance fingerprint identity differs')
        return result
    old,new=indexed(before),indexed(after);totals=defaultdict(int);increments=defaultdict(int)
    for posting in postings:
        check(equal(posting.get('owner_tenant_id'),tenant) and type(posting['quantity_delta']) is int,'posting owner/delta invalid')
        key=(posting['owner_tenant_id'],posting['lot_id'],posting['account_id'],posting['unit_kind'])
        totals[key]+=posting['quantity_delta'];increments[key]+=1
    check(equal(set(new),set(old)|set(totals)),'balance rows missing or unrelated rows added')
    for key,row in new.items():
        if key not in totals:check(equal(row,old[key]),'unrelated existing balance changed')
        else:
            prior=old.get(key);check(equal(row['quantity'],(prior['quantity'] if prior else 0)+totals[key])
                  and equal(row['posting_version'],(prior['posting_version'] if prior else 0)+increments[key]),'exact account/lot/unit balance delta missing')
            updated=instant(row['updated_at'])
            if prior:check(updated>=instant(prior['updated_at']),'balance timestamp moved backward')
    return {row_key(key[1],key[2]) for key in totals}


def exact_bottle_transition(before,after,command,facts):
    old_rows=before.get('details');new_rows=after.get('details')
    check(isinstance(old_rows,list) and isinstance(new_rows,list) and equal(len(old_rows),before['count']) and equal(len(new_rows),after['count']),'physical bottle row details incomplete')
    old={row['id']:row for row in old_rows};new={row['id']:row for row in new_rows}
    check(equal(len(old),len(old_rows)) and equal(len(new),len(new_rows)) and equal(set(old),set(new))
          and equal({row_key(key) for key in old},set(before['rowHashes'])) and equal({row_key(key) for key in new},set(after['rowHashes'])),'physical bottle identity set changed')
    target=command['bottleId'];check(target in old,'original exact bottle missing')
    for identity,prior in old.items():
        current=new[identity]
        if not equal(identity,target):check(equal(current,prior),'unrelated physical bottle changed')
        else:
            changes={'state_version':command['expectedVersion']+1}
            if equal(command['kind'],'move'):changes['custody_location_id']=command['destinationPlaceId']
            else:changes['remaining_ml']=command['expectedRemainingMl']+command['restoreMl']
            check(equal(current,{**prior,**changes}) and equal(facts['reviewBottles'],[current]),'exact first bottle transition changed other fields')
    return {row_key(target)}


def exact_cost_transition(before,after,request,scope_value,actor,facts):
    old_rows=before.get('details');new_rows=after.get('details')
    check(isinstance(old_rows,list) and isinstance(new_rows,list),'cost draft row details missing')
    key=lambda row:row_key(row['id'],row['actor_id'],row['owner_tenant_id'],row['venue_id'])
    old={key(row):row for row in old_rows};new={key(row):row for row in new_rows}
    check(equal(len(old),before['count']) and equal(before['count'],len(old_rows)) and equal(len(new),after['count']) and equal(after['count'],len(new_rows))
          and equal(set(old),set(before['rowHashes'])) and equal(set(new),set(after['rowHashes'])) and equal(set(old),set(new)),'cost draft identity set changed')
    expected_key=row_key(request['costRecord']['id'],actor,scope_value['tenantId'],scope_value['venueId']);check(expected_key in old,'prepared private row missing')
    for identity,prior in old.items():
        current=new[identity]
        if not equal(identity,expected_key):check(equal(current,prior),'unrelated private cost draft changed')
        else:
            check(equal(prior['state'],'prepared') and equal(prior['revision'],request['costRecord']['revision']) and equal(prior['submission'],{k:v for k,v in request.items() if not equal(k,'costRecord')}),'prepared cost binding differs')
            check(equal(current,{**prior,'state':'recorded','updated_at':current['updated_at']}),'private cost first transition changed other fields')
            check(instant(current['updated_at'])>=instant(prior['updated_at']),'private cost timestamp moved backward')
            check(equal(facts['privateCost'],[current]),'private cost operation readback differs')
    return {expected_key}


_semantics_spec=importlib.util.spec_from_file_location('next_ten_auth_semantics',Path(__file__).with_name('auth_http_semantics.py'))
_semantics=importlib.util.module_from_spec(_semantics_spec);_semantics_spec.loader.exec_module(_semantics)

_request_spec=importlib.util.spec_from_file_location('next_ten_auth_request',Path(__file__).with_name('auth_http_request.py'))
_request_module=importlib.util.module_from_spec(_request_spec);_request_spec.loader.exec_module(_request_module)
request_shape=_request_module.request_shape

_wire_spec=importlib.util.spec_from_file_location('next_ten_auth_wire',Path(__file__).with_name('auth_http_wire.py'))
w=importlib.util.module_from_spec(_wire_spec);_wire_spec.loader.exec_module(w)
# Type-aware at every persisted JSON boundary; time uses exact rational instants.
equal=w.t.typed_json_equal
instant=w.t.instant

_read_spec=importlib.util.spec_from_file_location('next_ten_http_read_schema',Path(__file__).with_name('auth_http_read_schema.py'))
reads=importlib.util.module_from_spec(_read_spec);_read_spec.loader.exec_module(reads)


def validate_scenario(criterion, scenario, registry, identifier):
    if criterion not in WRITERS:
        check(scenario is None, 'read-only criterion cannot carry writes')
        return []
    exact(scenario, ('writes', 'deliveryRows', 'venueId') if equal(criterion,'C9') else ('writes', 'negativeSelectors') if equal(criterion,'C10') else ('writes',))
    writes = scenario['writes']; check(isinstance(writes, list) and 1 <= len(writes) <= 100, 'missing complete HTTP request fixture')
    expected = len(WRITERS[criterion])
    check(equal(len(writes),expected) or equal(criterion,'C9'), 'missing criterion write variants')
    keys = set()
    for index, row in enumerate(writes):
        exact(row, ('role', 'request'))
        role = 'cost' if equal(criterion,'C8') else 'pos_only' if equal(criterion,'C4') else 'permitted'
        check(equal(row['role'],role), 'incorrect fixture authority role')
        request = row['request']; request_shape(criterion, request, identifier); identifier(request['operationKey'])
        check(request['operationKey'] not in keys, 'duplicate first-write key'); keys.add(request['operationKey'])
        if criterion in ('C8', 'C9'):
            check(equal(request.get('expectedActorUserId'),registry['roles'][role]['actorUserId']), 'receiving account mismatch')
            if equal(criterion,'C8'):check(request['cost'] is not None,'C8 nonnull private cost proof missing')
            for name in ('approvalId', 'packageId'): identifier(request[name])
            check(type(request['packageCount']) is int and request['packageCount'] > 0, 'receiving accepted quantity')
        else:
            check(equal(request.get('actorUserId'),registry['roles'][role]['actorUserId']) and equal(request.get('scope'),scope(registry, role, request.get('scope', {}).get('venueId'))) and request['scope']['venueId'] in registry['venues'].values() and not equal(request['scope']['venueId'],registry['foreignVenueId']), 'request fixture actor/scope')
            command = request['command']; check(isinstance(command, dict), 'missing canonical command')
            if equal(criterion,'C3'): check(equal(request.get('action'),'service') and equal(command.get('kind'),'undo'), 'C3 explicit undo request missing')
            if equal(criterion,'C4'):
                check(equal(command.get('sourceSystem'),'synthetic_csv_v1') and equal({r['disposition'] for r in command['rows']},{'accepted', 'excluded', 'invalid'})
                      and equal({r['financialStatus'] for r in command['rows'] if equal(r['disposition'],'accepted')},{'sale', 'void', 'refund'}), 'C4 all-disposition/status fixture missing')
            if equal(criterion,'C5'): check(equal(command.get('kind'),'mapping' if equal(index,0) else 'import') and (equal(index,0) or equal(command.get('sourceSystem'),'synthetic_csv_v2') and any(equal(r.get('interpretation'),'mapped') for r in command['rows'])), 'C5 mapping and pinned-v2 fixtures missing')
            if equal(criterion,'C6'): check(equal(command.get('kind'),'create' if equal(index,0) else 'move'), 'C6 create and exact move fixtures missing')
            if equal(criterion,'C10'):
                check(equal(request.get('action'),'begin_count') and equal(command.get('version'),2), 'C10 exact cutoff fixture missing')
                check(equal(len(command['bottleIds']) + len(command['lotLocations']),1 if equal(index,0) else 100), 'C10 one/hundred cutoff coverage missing')
    if equal(criterion,'C6'): check(equal(len({r['request']['scope']['venueId'] for r in writes}),1), 'C6 create/move venues differ')
    if equal(criterion,'C9'):
        identifier(scenario['venueId']); check(scenario['venueId'] in registry['venues'].values() and not equal(scenario['venueId'],registry['foreignVenueId']), 'C9 reviewed venue not registered')
        reviewed = scenario['deliveryRows']; check(isinstance(reviewed, list) and 2 <= len(reviewed) <= 100, 'C9 full delivery review missing')
        check(any(equal(r['accepted'],0) for r in reviewed) and any(r['excluded'] > 0 for r in reviewed), 'C9 excluded/zero fixture missing')
        requests = {r['request']['operationKey']: r['request'] for r in writes}
        check(equal(len({r['operationKey'] for r in reviewed}),len(reviewed)), 'C9 duplicate review identity')
        for row in reviewed:
            exact(row, ('operationKey', 'sourceRef', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'reason'))
            identifier(row['operationKey'])
            check(all(type(row[k]) is int and row[k] >= 0 for k in ('planned', 'arrived', 'accepted', 'excluded')) and equal(row['arrived'],row['accepted'] + row['excluded']), 'C9 quantity review inconsistent')
            check(row['disposition'] in ('none', 'delivery_difference', 'excluded', 'damage', 'substitution') and (not row['excluded'] and equal(row['planned'],row['arrived']) or bool(row['reason'].strip())), 'C9 unresolved reason')
            if row['accepted']:
                check(row['operationKey'] in requests and equal(requests[row['operationKey']]['packageCount'],row['accepted']) and equal(requests[row['operationKey']]['sourceRef'],row['sourceRef']), 'C9 accepted request differs from review')
            else: check(row['operationKey'] not in requests, 'C9 zero row would write')
        check(equal({r['operationKey'] for r in reviewed if r['accepted']},set(requests)), 'C9 omitted or extra accepted row')
    if equal(criterion,'C10'):
        cases = scenario['negativeSelectors']; check(isinstance(cases, list) and equal(len(cases),2), 'C10 zero/101 selectors missing')
        for index, request in enumerate(cases):
            request_shape('C10', request, identifier); identifier(request['operationKey']); command = request['command']
            check(equal(request.get('scope'),scope(registry, 'permitted', request.get('scope', {}).get('venueId'))) and request['scope']['venueId'] in registry['venues'].values() and not equal(request['scope']['venueId'],registry['foreignVenueId']) and equal(request.get('actorUserId'),registry['roles']['permitted']['actorUserId']) and equal(request.get('action'),'begin_count') and equal(command.get('version'),2)
                  and equal(len(command['bottleIds']) + len(command['lotLocations']),0 if equal(index,0) else 101), 'C10 negative selector identity/bound')
    return writes


BOTTLE_KEYS = ('bottleId', 'tenantId', 'venueId', 'lotId', 'wineId', 'capturedCapacityMl', 'remainingMl', 'stateVersion', 'status')
IDENTITY_KEYS = ('wineId', 'packageId', 'producerName', 'wineName', 'vintageKind', 'vintageYear', 'volumeMl')


def read_projection(criterion, value, registry, role, c7):
    expected = scope(registry, role, registry['criteria']['C8']['fixture']['venueId'] if equal(criterion,'C8') else None)
    user = registry['roles'][role]['actorUserId']
    if equal(criterion,'C7'):
        projection = c7(value)
        check(equal(projection['tenantId'],expected['tenantId']) and equal(projection['venueId'],expected['venueId']) and bool(projection['rows']), 'export scoped nonempty observed rows')
        return projection['rows']
    value=reads.validate(criterion,value)
    if equal(criterion,'C5'):
        for part in value.values():check(equal(part['actorUserId'],user) and equal(part['scope'],expected),'mapping scoped envelope')
        return value
    if equal(criterion,'C8'):
        record=value['record']
        check(equal(value['scope'],{'actorUserId':user,'businessId':expected['tenantId'],'venueId':expected['venueId']}) and record is not None,'cost scoped record')
        check(record['state']=='recorded' and record['submission'].get('cost') is not None and equal(record['id'],registry['criteria']['C8']['fixture']['privateRecordId']) and equal(record['submission'],registry['criteria']['C8']['fixture']['canonicalSubmission']),'private cost exact original record')
        return record
    check(equal(value['actorUserId'],user) and equal(value['scope'],expected),'read actor/scope mismatch')
    if equal(criterion,'C1'):
        f=registry['criteria']['C1'];obs={r['id']:r for r in value['observations']};events={r['id']:r for r in value['events']}
        check(value['permission'] is True and equal(len(obs),len(value['observations'])) and equal(len(events),len(value['events'])),'unique POS evidence')
        for key,status in [('saleObservationId','sale'),('voidObservationId','void'),('refundObservationId','refund')]:check(equal(obs[f[key]]['financialStatus'],status),'commercial status changed')
        check(all(x in obs for x in f['ambiguousObservationIds']) and events[f['reversedLinkedPourId']]['undone'] is True and events[f['unmatchedPourId']]['undone'] is False,'missing ambiguous/reversed/unmatched evidence')
        check(f['foreignObservationId'] not in obs and f['foreignPourId'] not in events,'foreign POS evidence leaked')
        return value
    if equal(criterion,'C3'):
        f=registry['criteria']['C3'];events=value['events']
        check(equal(value['bottle']['bottleId'],f['bottleId']),'history exact bottle')
        ids={e['eventId'] for e in events};check(f['originalEventId'] in ids and f['reversalEventId'] in ids,'history lost original/reversal')
        check(equal(sum(equal(e['reversesEventId'],f['originalEventId']) for e in events),1),'history duplicate reversal')
        return events
    if equal(criterion,'C4'):
        check(any(equal(p['packageId'],registry['packageId']) for p in value['packages']),'approved package absent')
        return value
    if equal(criterion,'C6'):
        check(registry['stock']['rootId'] in {p['placeId'] for p in value['places']},'venue place identity incomplete')
        check(equal(value['permissions'],{'managePlaces':True,'placeSealed':True}),'separate venue authority missing')
        return value
    if equal(criterion,'C2'):
        f=registry['criteria']['C2'];bottles=[r for r in value['bottles'] if equal(r['bottle']['lotId'],f['lotId']) and equal(r['custodyLocationId'],f['placeId'])]
        lots=[r for r in value['lots'] if equal(r['lotId'],f['lotId']) and equal(r['custodyLocationId'],f['placeId'])]
        check(equal(sum(l['packageCount'] for l in lots),f['expectedSealedPackages']) and equal(sum(equal(r['bottle']['status'],'sealed') for r in bottles),f['expectedPreparedSealed'])
              and equal(sum(equal(r['bottle']['status'],'open') for r in bottles),f['expectedOpenBottles']) and equal(sum(r['bottle']['remainingMl'] for r in bottles if equal(r['bottle']['status'],'open')),f['expectedRemainingOpenMl']),'exact lot/place observed availability differs')
    return {k:v for k,v in value.items() if not equal(k,'observation')}


def normalized_selector(command):
    return {'version':command['version'],'bottleIds':sorted(command['bottleIds']),'lotLocations':sorted(command['lotLocations'],key=lambda p:(p['lotId'],p['custodyLocationId']))}

def canonical_wire_request(criterion,request):
    return {**request,'command':normalized_selector(request['command'])} if equal(criterion,'C10') else request


def canonical_physical_request(request):
    return w.c.canonical_request('C3' if equal(request.get('action'),'service') else 'C10',request)


def rpc_request(criterion, request, scope_value, index):
    if criterion in ('C8', 'C9'):
        body = {'version': 1, 'kind': 'receive', 'approval_id': request['approvalId'], 'package_id': request['packageId'], 'package_count': str(request['packageCount']), 'source_ref': request['sourceRef'], 'cost': None}
        if equal(criterion,'C8'):
            cost = request.get('cost'); body['cost'] = None if cost is None else {'cost_minor': cost['costMinor'], 'currency': cost['currency']}
            command = {k: v for k, v in request.items() if not equal(k,'costRecord')}
            ref = request['costRecord']
            return 'pilot_commit_prepared_receiving_cost', {'p_business_id': scope_value['tenantId'], 'p_venue_id': scope_value['venueId'], 'p_id': ref['id'], 'p_revision': ref['revision'], 'p_submission': command}, body
        return 'pilot_commit_receipt', {'p_business_id': scope_value['tenantId'], 'p_venue_id': scope_value['venueId'], 'p_operation_key': request['operationKey'], 'p_command': body}, body
    name = {'C3': 'pilot_commit_physical_service', 'C4': 'pilot_commit_pos_import', 'C5': 'pilot_commit_pos_mapping' if equal(index,0) else 'pilot_commit_pos_import', 'C6': 'pilot_commit_venue_place', 'C10': 'pilot_begin_count'}[criterion]
    return name, {'p_tenant_id': scope_value['tenantId'], 'p_venue_id': scope_value['venueId'], 'p_operation_key': request['operationKey'], 'p_command': request['command']}, normalized_selector(request['command']) if equal(criterion,'C10') else request['command']


def receipt_equal(actual,saved,replay=False,*,profile):
    return w.receipt_equal(profile,actual,saved,replay)


def persisted_bottle(row, expected, location=None):
    columns = {'bottleId': 'id', 'tenantId': 'owner_tenant_id', 'venueId': 'venue_id', 'lotId': 'lot_id', 'wineId': 'wine_id', 'capturedCapacityMl': 'captured_capacity_ml', 'remainingMl': 'remaining_ml', 'stateVersion': 'state_version', 'status': 'status'}
    check(all(equal(row[sql],expected[key]) for key, sql in columns.items()) and row['retired'] is False, 'persisted exact active bottle identity/state')
    if location is not None: check(equal(row['custody_location_id'],location), 'persisted exact bottle place')


def correct_receipt(criterion,request,scope_value,actor,facts):
    o=facts['operation'];result=o['result'];command=request.get('command',{})
    w.validate_result(w.c.profile(criterion,request),result)
    if criterion in ('C8','C9'):
        exact(result,('version','operation_id','operation_key','kind','receipt_id','reversed_receipt_id','event_ids','committed_at'))
        check(type(result['version']) is int and equal(result['version'],1) and equal(result['kind'],'receive') and equal(result['operation_id'],o['id']) and equal(result['operation_key'],request['operationKey'])
              and equal(result['receipt_id'],facts['receipts'][0]['id']) and result['reversed_receipt_id'] is None
              and equal(result['event_ids'],[m['id'] for m in facts['movements']]), 'receiving receipt identities differ from actual rows')
        check(equal(instant(result['committed_at']),instant(facts['receipts'][0]['received_at'])),'receiving receipt committed time differs')
        return
    if equal(criterion,'C10'):
        exact(result,('version','kind','operationKey','sessionId','cutoff','scope','bottles','lots','display','selector','replayed'))
        check(type(result['version']) is int and equal(result['version'],2) and equal(result['kind'],'count_session') and equal(result['operationKey'],request['operationKey']) and equal(result['scope'],scope_value) and result['replayed'] is False,'count receipt complete header')
        session=facts['sessions'][0];check(equal(result['sessionId'],session['id']) and equal(session['operation_id'],o['id']) and equal(session['owner_tenant_id'],scope_value['tenantId']) and equal(session['venue_id'],scope_value['venueId']) and equal(session['actor_ref'],actor) and equal(instant(result['cutoff']),instant(session['cutoff'])),'count receipt exact persisted session')
        check(equal(result['display'],facts['selectors'][0]['display']),'count receipt immutable display differs')
        exact(result['display'],('bottles','lots'))
        for row in result['bottles']:
            exact(row,BOTTLE_KEYS)
            check(all(isinstance(row[key],str) and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',row[key]) for key in ('bottleId','tenantId','venueId','lotId','wineId')),'count bottle UUID schema')
            check(all(type(row[key]) is int for key in ('capturedCapacityMl','remainingMl','stateVersion')) and 50<=row['capturedCapacityMl']<=30000 and 0<=row['remainingMl']<=row['capturedCapacityMl'] and 0<=row['stateVersion']<=9007199254740990 and equal(row['status'],'open') and equal(row['tenantId'],scope_value['tenantId']) and equal(row['venueId'],scope_value['venueId']),'count bottle complete numeric/scope schema')
        for row in result['lots']:
            exact(row,('lotId','custodyLocationId','packageCount','postingVersion'))
            check(all(isinstance(row[key],str) and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',row[key]) for key in ('lotId','custodyLocationId')) and type(row['packageCount']) is int and 0<=row['packageCount']<=1000 and type(row['postingVersion']) is int and row['postingVersion']>=0,'count lot complete schema')
        for row in result['display']['bottles']:exact(row,('bottleId','locationLabel','wineName'))
        for row in result['display']['lots']:exact(row,('lotId','custodyLocationId','locationLabel','wineName'))
        check(equal(sorted(row['bottleId'] for row in result['display']['bottles']),sorted(row['bottleId'] for row in result['bottles']))
              and equal(sorted((row['lotId'],row['custodyLocationId']) for row in result['display']['lots']),sorted((row['lotId'],row['custodyLocationId']) for row in result['lots'])),'count receipt display coverage')
        return
    base=('version','kind','operationKey','actorId','tenantId','venueId','replayed')
    fields={'C3':('canonicalPayload','eventId','postState'), 'import':('batchId','sourceSha256','reviewSha256','stockEffect','rows'),
            'mapping':('seriesId','versionId','ordinal','command','stockEffect'), 'create':('command','place'),
            'move':('command','eventId','movementId','packageId','before','after')}
    tag='C3' if equal(criterion,'C3') else command['kind'];exact(result,base+fields[tag])
    check(type(result['version']) is int and equal(result['version'],2 if equal(criterion,'C5') and equal(tag,'import') else 1) and equal(result['kind'],o['kind']) and equal(result['operationKey'],request['operationKey'])
          and equal(result['actorId'],actor) and equal(result['tenantId'],scope_value['tenantId']) and equal(result['venueId'],scope_value['venueId']) and result['replayed'] is False,'receipt complete actor/scope/request binding')
    if equal(tag,'C3'):
        keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','reversalOfOperationKey','restoreMl','confirmsSameBottlePresent']
        canonical=json.dumps({key:command[key] for key in keys},separators=(',',':'),ensure_ascii=False)
        check(equal(result['canonicalPayload'],canonical) and equal(result['eventId'],facts['events'][0]['id']),'service receipt canonical command/event')
    elif equal(tag,'create'):
        check(equal(result['command'],command) and equal(result['place'],{'placeId':command['placeId'],'parentId':command['parentId'],'kind':command['placeKind'],'name':command['name'],'active':True}),'created place receipt not the requested persisted place')
    elif equal(tag,'move'):check(equal(result['command'],command) and equal(result['packageId'],command['packageId']) and equal(result['eventId'],facts['events'][0]['id']) and equal(result['movementId'],facts['movements'][0]['id']),'move receipt persisted exact event/movement/package')
    elif equal(tag,'mapping'):
        row=facts['mappingVersions'][0];check(equal(result['command'],command) and equal(result['seriesId'],row['series_id']) and equal(result['versionId'],row['id']) and type(result['ordinal']) is int and equal(result['ordinal'],row['ordinal']) and equal(result['stockEffect'],'none'),'mapping receipt exact persisted version')
    else:
        check(equal(result['stockEffect'],'none') and all(type(row['ordinal']) is int for row in result['rows']),'import receipt no-stock/ordinal schema')


def first_write(criterion, request, scope_value, actor, facts, before, after, normalized, prior=None):
    request_shape(criterion,request,_request_module.identifier)
    w.validate_result(w.c.profile(criterion,request),facts['operation']['result'])
    try:expected_postings=_semantics.validate(criterion,request,scope_value,actor,facts,before,after,normalized,prior)
    except (KeyError,TypeError,ValueError,IndexError):raise AssertionError('incomplete semantic observation') from None
    o = facts['operation']; check(o is not None and equal(o['operation_key'],request['operationKey']) and equal(o['owner_tenant_id'],scope_value['tenantId']) and equal(o['venue_id'],scope_value['venueId']) and equal(o['actor_id'],actor), 'canonical operation identity')
    check(equal(o['canonical_payload'],[1, scope_value['tenantId'], scope_value['venueId'], actor, normalized]), 'canonical whole payload mismatch')
    c = normalized_selector(request['command']) if equal(criterion,'C10') else request.get('command', {}); result = o['result']; allowed = {'stock_operations'}; deltas = {'stock_operations': 1}
    if criterion in ('C8', 'C9'):
        n = request['packageCount']; check(equal(o['kind'],'receive') and equal(len(facts['receipts']),len(facts['lines'])) and equal(len(facts['lines']),len(facts['dispositions'])) and equal(len(facts['dispositions']),len(facts['movements'])) and equal(len(facts['movements']),1) and equal(len(facts['postings']),2), 'receive canonical lineage cardinality')
        line = facts['lines'][0]; check(equal(line['received_package_id'],request['packageId']) and equal(line['received_packages'],n) and equal(line['approval_id'],request['approvalId']) and equal(line['package_volume_ml'],request['packageVolumeMl']), 'receive accepted package quantity')
        check(equal(facts['receipts'][0]['source_ref'],request['sourceRef']) and equal(facts['dispositions'][0]['kind'],'accepted_available') and equal(facts['dispositions'][0]['package_count'],n) and equal(len(facts['lots']),1) and equal(facts['lots'][0]['origin_disposition_id'],facts['dispositions'][0]['id']) and equal(facts['lots'][0]['package_id'],request['packageId']), 'receive exact immutable lot/disposition lineage')
        accounts = {x['id']: x for x in facts['postingAccounts']}
        check(equal(len(accounts),2) and all(equal(p['lot_id'],facts['lots'][0]['id']) and equal(accounts[p['account_id']]['owner_tenant_id'],scope_value['tenantId']) and equal(accounts[p['account_id']]['kind'],'available_sealed' if p['quantity_delta'] > 0 else 'external_receipt') for p in facts['postings']), 'receive exact lot/account ownership')
        check(equal(sorted(p['quantity_delta'] for p in facts['postings']),[-n, n]) and all(equal(p['unit_kind'],'package') for p in facts['postings']), 'receive balanced accepted stock')
        check(equal(len(facts['money']),1 if request.get('cost') is not None else 0), 'receiving cost cardinality')
        if request.get('cost') is not None:
            money = facts['money'][0]; check(equal(str(money['amount_minor']),request['cost']['costMinor']) and equal(money['currency'],request['cost']['currency']) and equal(money['basis'],'per_package') and equal(money['normalization_status'],'normalized'), 'exact private money evidence')
        if equal(criterion,'C8'): check(equal(len(facts['privateCost']),1) and equal(facts['privateCost'][0]['state'],'recorded') and equal(facts['privateCost'][0]['submission'],{k: v for k, v in request.items() if not equal(k,'costRecord')}), 'prepared cost capture not recorded exactly')
        allowed.add('custody_locations');deltas['custody_locations']=after['custody_locations']['count']-before['custody_locations']['count']
        allowed |= {'receipts', 'receipt_lines', 'receipt_line_dispositions', 'stock_lots', 'stock_accounts', 'stock_movements', 'stock_postings', 'stock_balances', 'receipt_money_components'}
        deltas.update(receipts=1, receipt_lines=1, receipt_line_dispositions=1, stock_lots=1, stock_movements=1, stock_postings=2, receipt_money_components=len(facts['money']))
    elif equal(criterion,'C3'):
        check(equal(o['kind'],'physical_service') and equal(len(facts['events']),len(facts['movements'])) and equal(len(facts['movements']),1) and equal(len(facts['postings']),2), 'undo canonical cardinality')
        e = facts['events'][0]; check(equal(len(facts['reversalTarget']),1) and equal(e['reverses_event_id'],facts['reversalTarget'][0]['id']), 'undo exact original event')
        check(equal(sorted([p['account_id'], p['unit_kind'], p['quantity_delta']] for p in facts['postings']),sorted([p['account_id'], p['unit_kind'], -p['quantity_delta']] for p in facts['reversalPostings'])), 'undo exact original account postings')
        expected_before = {'tenantId': scope_value['tenantId'], 'venueId': scope_value['venueId'], 'bottleId': c['bottleId'], 'lotId': c['lotId'], 'wineId': c['wineId'], 'capturedCapacityMl': c['capturedCapacityMl'], 'remainingMl': c['expectedRemainingMl'], 'stateVersion': c['expectedVersion'], 'status': c['expectedStatus']}
        check(equal(e['before_state'],expected_before), 'undo complete identity prestate')
        check(equal(e['event_kind'],'undo') and equal(e['bottle_id'],c['bottleId']) and e['reverses_event_id'] is not None and equal(e['before_state']['stateVersion'],c['expectedVersion']) and equal(e['before_state']['remainingMl'],c['expectedRemainingMl']), 'undo original physical snapshot')
        expected = {**e['before_state'], 'remainingMl': c['expectedRemainingMl'] + c['restoreMl'], 'stateVersion': c['expectedVersion'] + 1}
        check(equal(e['after_state'],expected) and equal(result['postState'],expected) and equal(sorted(p['quantity_delta'] for p in facts['postings']),[-c['restoreMl'], c['restoreMl']]), 'undo exact conserved restore')
        persisted_bottle(facts['reviewBottles'][0], expected)
        allowed |= {'physical_bottles', 'physical_stock_events', 'stock_movements', 'stock_postings', 'stock_balances'}; deltas.update(physical_stock_events=1, stock_movements=1, stock_postings=2, physical_bottles=0)
    elif criterion in ('C4', 'C5') and equal(c['kind'],'import'):
        v2 = equal(c['sourceSystem'],'synthetic_csv_v2'); check(equal(o['kind'],'pos_import_v2' if v2 else 'pos_import') and equal(result['stockEffect'],'none'), 'import parent kind/no-stock contract'); rs = facts['v2Rows' if v2 else 'importRows']; batches = facts['v2Batches' if v2 else 'importBatches']
        accepted = [x for x in c['rows'] if equal(x['disposition'],'accepted')]
        check(equal(result['sourceSha256'],c['contentSha256']) and equal(result['reviewSha256'],c['reviewSha256']), 'import immutable source/review digest')
        check(equal(len(batches),1) and equal(batches[0]['content'],c['content']) and equal(batches[0]['file_name'],c['fileName']) and equal(batches[0]['row_count'],len(c['rows'])), 'batch raw source/row count binding')
        check(equal(len(facts['childOperations']),len(accepted)) and all(equal(child['kind'],'pos_observe') and equal(child['actor_id'],actor) and equal(child['owner_tenant_id'],scope_value['tenantId']) and equal(child['venue_id'],scope_value['venueId']) for child in facts['childOperations']), 'accepted child operation actor/scope lineage')
        check(equal(len(batches),1) and equal(len(rs),len(c['rows'])) and equal(len(facts['childObservations']),len(accepted)), 'atomic complete reviewed import lineage')
        check(equal(result['batchId'],batches[0]['id']) and equal(len(result['rows']),len(rs)), 'import receipt complete batch/rows')
        for saved, returned in zip(sorted(rs, key=lambda r: r['ordinal']), result['rows']):
            expected_row = {'ordinal': saved['ordinal'], 'disposition': saved['disposition'], 'observationId': saved['observation_id']}
            if v2: expected_row.update(mappingSeriesId=saved['mapping_series_id'], mappingVersionId=saved['mapping_version_id'])
            check(equal(returned,expected_row), 'immutable complete row acknowledgement')
        check(equal([[r['ordinal'], r['disposition']] for r in sorted(rs, key=lambda r: r['ordinal'])],[[r['ordinal'], r['disposition']] for r in c['rows']]), 'durable row dispositions differ')
        obs = {x['id']: x for x in facts['childObservations']}
        for row, saved in zip(c['rows'], sorted(rs, key=lambda r: r['ordinal'])):
            if equal(row['disposition'],'accepted'):
                observed = obs[saved['observation_id']]; check(equal(observed['package_id'],row['packageId']) and equal(observed['quantity_ml'],row['quantityMl']) and equal(observed['financial_status'],row['financialStatus']) and equal(observed['source_event_id'],row['sourceEventId']) and equal(observed['source_revision'],row['sourceRevision']), 'accepted observation exact source/quantity/package')
            else: check(saved['observation_id'] is None, 'excluded row created observation')
        mapped = [x for x in accepted if equal(x.get('interpretation'),'mapped')]
        check(equal(len(facts['bindings']),len(mapped)), 'mapped immutable binding cardinality')
        for row in mapped: check(any(equal(b['version_id'],row['mappingVersionId']) and equal(b['reviewed_head_version_id'],row['mappingHeadVersionId']) and equal(b['binding_record'],{k: v for k, v in row.items() if k not in ('ordinal', 'reason', 'disposition')}) for b in facts['bindings']), 'mapping version/quantity result not pinned')
        prefix = 'pilot_pos_import_v2_' if v2 else 'pilot_pos_import_'; allowed |= {prefix + 'batches', prefix + 'rows', 'pilot_pos_observations', 'pilot_pos_mapping_bindings'}
        deltas.update(stock_operations=1 + len(accepted), pilot_pos_observations=len(accepted), pilot_pos_mapping_bindings=len(mapped)); deltas.update({prefix + 'batches': 1, prefix + 'rows': len(c['rows'])})
    elif equal(criterion,'C5'):
        check(equal(o['kind'],'pos_mapping') and equal(len(facts['mappingVersions']),1), 'mapping immutable version cardinality')
        v = facts['mappingVersions'][0]; check(equal(v['expected_head_version_id'],c['expectedHeadVersionId']) and equal(instant(v['effective_from']),instant(c['effectiveFrom'])) and equal(v['evidence'],c['evidence']), 'mapping exact reviewed head/instant/evidence')
        check(equal(v['series_id'],c['seriesId']) and equal(v['package_id'],c['packageId']) and equal(str(v['recipe_numerator_ml']),c['recipeNumeratorMl']) and equal(str(v['recipe_denominator_units']),c['recipeDenominatorUnits']), 'mapping recipe/package basis')
        allowed |= {'pilot_pos_mapping_series', 'pilot_pos_mapping_versions'}; deltas.update(pilot_pos_mapping_versions=1, pilot_pos_mapping_series=1 if c['expectedHeadVersionId'] is None else 0)
    elif equal(criterion,'C6'):
        if equal(c['kind'],'create'):
            check(equal(o['kind'],'venue_place_create') and equal(len(facts['creations']),1) and not facts['events'] and not facts['postings'], 'place create canonical cardinality')
            a = facts['creations'][0]; check(equal(len(facts['createdPlaces']),1) and equal(facts['createdPlaces'][0]['id'],c['placeId']) and equal(facts['createdPlaces'][0]['tenant_id'],scope_value['tenantId']) and equal(facts['createdPlaces'][0]['venue_id'],scope_value['venueId']) and equal(facts['createdPlaces'][0]['parent_location_id'],c['parentId']) and equal(facts['createdPlaces'][0]['kind'],c['placeKind']) and equal(facts['createdPlaces'][0]['name'],c['name']) and facts['createdPlaces'][0]['active'] is True, 'persisted exact created place')
            check(equal(a['place_id'],c['placeId']) and equal(a['parent_place_id'],c['parentId']) and equal(a['name'],c['name']) and equal(a['kind'],c['placeKind']), 'created exact parent/name/kind')
            allowed |= {'custody_locations', 'pilot_venue_place_creations'}; deltas.update(custody_locations=1, pilot_venue_place_creations=1)
        else:
            check(equal(o['kind'],'venue_sealed_move') and equal(len(facts['moves']),len(facts['events'])) and equal(len(facts['events']),len(facts['movements'])) and equal(len(facts['movements']),1) and equal(len(facts['postings']),2), 'sealed move exact cardinality')
            e = facts['events'][0]; old = e['before_state']; new = e['after_state']
            expected_old = {'tenantId': scope_value['tenantId'], 'venueId': scope_value['venueId'], 'bottleId': c['bottleId'], 'lotId': c['lotId'], 'wineId': c['wineId'], 'capturedCapacityMl': c['capturedCapacityMl'], 'remainingMl': c['expectedRemainingMl'], 'stateVersion': c['expectedVersion'], 'status': 'sealed', 'custodyLocationId': c['sourcePlaceId']}
            check(equal(old,expected_old) and equal(facts['moves'][0]['package_id'],c['packageId']), 'sealed move complete original identity/package')
            check(equal(old['custodyLocationId'],c['sourcePlaceId']) and equal(old['stateVersion'],c['expectedVersion']) and equal(old['status'],'sealed') and equal(old['remainingMl'],c['capturedCapacityMl']), 'sealed move exact original')
            check(equal(new,{**old, 'custodyLocationId': c['destinationPlaceId'], 'stateVersion': c['expectedVersion'] + 1}) and equal(result['before'],old) and equal(result['after'],new) and equal(facts['reviewBottles'][0]['custody_location_id'],c['destinationPlaceId']), 'sealed move changed identity/volume/owner or wrong destination')
            persisted_bottle(facts['reviewBottles'][0], new, c['destinationPlaceId'])
            accounts = {x['id']: x for x in facts['postingAccounts']}
            check(equal(len(accounts),2) and all(equal(accounts[p['account_id']]['kind'],'available_sealed') and equal(accounts[p['account_id']]['owner_tenant_id'],scope_value['tenantId']) and equal(accounts[p['account_id']]['custody_location_id'],c['sourcePlaceId'] if p['quantity_delta'] < 0 else c['destinationPlaceId']) for p in facts['postings']), 'sealed move exact source/destination accounts')
            check(equal(sorted(p['quantity_delta'] for p in facts['postings']),[-1, 1]) and all(equal(p['unit_kind'],'package') for p in facts['postings']), 'sealed move conserved package')
            allowed |= {'physical_bottles', 'physical_stock_events', 'stock_movements', 'stock_postings', 'stock_balances', 'stock_accounts', 'pilot_venue_sealed_moves'}; deltas.update(physical_stock_events=1, stock_movements=1, stock_postings=2, pilot_venue_sealed_moves=1, physical_bottles=0)
    elif equal(criterion,'C10'):
        keys = sorted(['bottle:' + x for x in c['bottleIds']] + ['lot:' + x['lotId'] + ':' + x['custodyLocationId'] for x in c['lotLocations']])
        returned = sorted(['bottle:' + x['bottleId'] for x in result['bottles']] + ['lot:' + x['lotId'] + ':' + x['custodyLocationId'] for x in result['lots']])
        check(equal(o['kind'],'count_session') and equal(result['version'],2) and equal(result['selector'],c) and equal(keys,returned) and equal(len(facts['sessions']),len(facts['selectors'])) and equal(len(facts['selectors']),1) and not facts['movements'], 'exact bounded cutoff omitted/duplicated identity')
        selector = facts['selectors'][0]; check(equal(selector['selector'],c) and equal(selector['auth_user_id'],request['actorUserId']) and equal(selector['captured_actor_id'],actor) and equal(selector['owner_tenant_id'],scope_value['tenantId']) and equal(selector['venue_id'],scope_value['venueId']) and equal(selector['bottle_snapshots'],result['bottles']) and equal(selector['lot_snapshots'],result['lots']) and equal(instant(selector['captured_at']),instant(result['cutoff'])), 'persisted exact count cutoff binding')
        allowed |= {'pilot_count_sessions', 'pilot_count_exact_selectors', 'pilot_count_bottle_snapshots', 'pilot_count_lot_snapshots'}; deltas.update(pilot_count_sessions=1, pilot_count_exact_selectors=1, pilot_count_bottle_snapshots=len(result['bottles']), pilot_count_lot_snapshots=len(result['lots']))
    else: raise AssertionError('unimplemented write predicate')
    correct_receipt(criterion,request,scope_value,actor,facts)
    mutable={}
    if 'stock_balances' in allowed:mutable['stock_balances']=exact_balance_delta(before['stock_balances'],after['stock_balances'],[dict(zip(('movement_id','owner_tenant_id','lot_id','account_id','unit_kind','quantity_delta','posting_ordinal'),p)) for p in expected_postings],scope_value['tenantId'])
    if equal(criterion,'C3') or equal(criterion,'C6') and equal(c['kind'],'move'):mutable['physical_bottles']=exact_bottle_transition(before['physical_bottles'],after['physical_bottles'],c,facts)
    if equal(criterion,'C8'):
        allowed.add('pilot_receiving_cost_drafts');deltas['pilot_receiving_cost_drafts']=0
        mutable['pilot_receiving_cost_drafts']=exact_cost_transition(before['pilot_receiving_cost_drafts'],after['pilot_receiving_cost_drafts'],request,scope_value,actor,facts)
    changed_only(before, after, allowed, deltas,mutable)
    return result
