"""Request/prestate-derived expectations, independent of observed result/postings."""
from datetime import datetime
import hashlib
import importlib.util
import json
from pathlib import Path

_wire_spec=importlib.util.spec_from_file_location('auth_semantic_wire',Path(__file__).with_name('auth_http_wire.py'))
w=importlib.util.module_from_spec(_wire_spec);_wire_spec.loader.exec_module(w)
# Observed JSON must retain JSON types, including nested numeric/boolean values.
equal=w.t.typed_json_equal

def check(ok,reason):
    if not ok:raise AssertionError(reason)

def one(rows,reason):
    check(isinstance(rows,list) and equal(len(rows),1),reason);return rows[0]

def at(value):
    return w.t.instant(value)

def same_time(a,b):return equal(at(a),at(b))

def rows(snapshot,table):
    part=snapshot[table];value=part.get('details');check(isinstance(value,list) and equal(len(value),part['count']),'complete independent '+table+' rows required');return value

def find(snapshot,table,identity):return one([r for r in rows(snapshot,table) if equal(r['id'],identity)],table+' identity missing/ambiguous')

def state(row):
    return dict(zip(('bottleId','tenantId','venueId','lotId','wineId','capturedCapacityMl','remainingMl','stateVersion','status'),(row[k] for k in ('id','owner_tenant_id','venue_id','lot_id','wine_id','captured_capacity_ml','remaining_ml','state_version','status'))))

def scoped(row,scope):
    check(equal(row['owner_tenant_id'],scope['tenantId']) and ('venue_id' not in row or equal(row['venue_id'],scope['venueId'])),'descendant owner/venue mismatch')

def place(snapshot,identity,scope,kind=None):
    row=find(snapshot,'custody_locations',identity);check(equal(row['tenant_id'],scope['tenantId']) and equal(row['venue_id'],scope['venueId']) and row['active'] is True and (kind is None or equal(row['kind'],kind)),'eligible exact place missing');return row

def place_path(snapshot,identity,scope):
    path=[];seen=set()
    while True:
        check(identity is not None and identity not in seen and len(path)<32,'place ancestry cycle/missing parent/depth')
        row=place(snapshot,identity,scope);check(row['kind'] in ('venue','room','bin'),'place ancestry kind')
        path.append(row);seen.add(identity)
        if row['kind']=='venue':
            check(row['parent_location_id'] is None,'place ancestry root parent');return path
        parent=place(snapshot,row['parent_location_id'],scope)
        check(row['kind']=='bin' or parent['kind'] in ('venue','room'),'place ancestry parent kind')
        identity=row['parent_location_id']

def lineage(snapshot,lot_id,scope):
    lot=find(snapshot,'stock_lots',lot_id);d=find(snapshot,'receipt_line_dispositions',lot['origin_disposition_id']);line=find(snapshot,'receipt_lines',d['receipt_line_id']);receipt=find(snapshot,'receipts',line['receipt_id'])
    for row in (lot,d,line,receipt):scoped(row,scope)
    check(equal(d['kind'],'accepted_available') and equal(d['condition_code'],'sound') and equal(lot['condition_state'],'sound') and equal(lot['package_id'],line['received_package_id']) and equal(lot['package_volume_ml'],line['package_volume_ml']),'canonical sound receipt lineage differs')
    return lot,d,line,receipt

def account(snapshot,scope,location,kind,unit):
    return one([a for a in rows(snapshot,'stock_accounts') if equal(a['owner_tenant_id'],scope['tenantId']) and equal(a['custody_location_id'],location) and equal(a['kind'],kind) and equal(a['unit_kind'],unit) and a['active'] is True],'exact eligible account missing/ambiguous')

def pg_text(value):
    if isinstance(value,dict):return '{'+', '.join(json.dumps(k,ensure_ascii=False)+': '+pg_text(value[k]) for k in sorted(value,key=lambda k:(len(k.encode()),k.encode())))+'}'
    if isinstance(value,list):return '['+', '.join(pg_text(v) for v in value)+']'
    return json.dumps(value,ensure_ascii=False,allow_nan=False)

def pg_digest(value):return '\\x'+hashlib.sha256(pg_text(value).encode()).hexdigest()

def operation(o,scope,actor,payload,grant,text):
    scoped(o,scope);check(equal(o['actor_id'],actor) and equal(o['payload_version'],1) and equal(o['canonical_payload'],payload),'operation full canonical binding')
    check(isinstance(text,str) and equal(json.loads(text),payload) and equal(o['payload_sha256'],'\\x'+hashlib.sha256(text.encode()).hexdigest()),'operation payload digest mismatch')
    check(grant is not None and equal(o['grant_id'],grant['id']) and equal(o['grant_scope_kind'],grant['scope_kind']) and equal(grant['actor_id'],actor) and equal(grant['tenant_id'],scope['tenantId']) and grant['scope_kind'] in ('venue','business_all') and (equal(grant['scope_kind'],'business_all') or equal(grant['venue_id'],scope['venueId'])),'operation exact covering grant binding')
    check(grant['revoked_at'] is None and at(grant['granted_at'])<=at(o['committed_at']),'operation grant not current')
    at(o['committed_at'])

def movement(m,o,scope,kind,receipt):
    scoped(m,scope);check(all(equal(m[k],v) for k,v in {'operation_id':o['id'],'receipt_id':receipt,'actor_id':o['actor_id'],'grant_id':o['grant_id'],'grant_scope_kind':o['grant_scope_kind'],'kind':kind}.items()) and same_time(m['occurred_at'],o['committed_at']),'movement lineage/actor/time differs')

def posting_tuple(p):return [p[k] for k in ('movement_id','owner_tenant_id','lot_id','account_id','unit_kind','quantity_delta','posting_ordinal')]

def postings(actual,expected):
    check(equal(len(actual),len(expected)) and equal(sorted(posting_tuple(p) for p in actual),sorted(list(p) for p in expected)),'complete expected posting tuples differ')

def expected_post(m,scope,lot,account_id,unit,delta,ordinal):return (m['id'],scope['tenantId'],lot,account_id,unit,delta,ordinal)

def bottle_prestate(before,c,scope):
    b=find(before,'physical_bottles',c['bottleId']);expected={'id':c['bottleId'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'lot_id':c['lotId'],'wine_id':c['wineId'],'captured_capacity_ml':c['capturedCapacityMl'],'remaining_ml':c['expectedRemainingMl'],'state_version':c['expectedVersion'],'status':c['expectedStatus'],'retired':False}
    if equal(c['kind'],'move'):expected['custody_location_id']=c['sourcePlaceId']
    check(all(equal(b[k],v) and type(b[k]) is type(v) for k,v in expected.items()),'independent original bottle prestate differs')
    place(before,b['custody_location_id'],scope);lot,_,line,receipt=lineage(before,b['lot_id'],scope)
    check(equal(line['identity_snapshot']['wine_id'],b['wine_id']) and equal(lot['package_volume_ml'],b['captured_capacity_ml']),'bottle original wine/capacity lineage differs')
    return b,lot,receipt

def create(c,o,before,after,facts,scope):
    check(not any(equal(p['id'],c['placeId']) for p in rows(before,'custody_locations')),'new place already existed')
    path=place_path(before,c['parentId'],scope)
    check(len(path)<32 and (c['placeKind']=='bin' or path[0]['kind'] in ('venue','room')),'new place parent kind/depth')
    p=place(after,c['placeId'],scope,c['placeKind']);check(equal(p['name'],c['name']) and equal(p['parent_location_id'],c['parentId']),'exact created place differs')
    audit=one(facts['creations'],'place audit missing');check(all(equal(audit[k],v) for k,v in {'place_id':c['placeId'],'parent_place_id':c['parentId'],'kind':c['placeKind'],'name':c['name'],'operation_id':o['id'],'actor_id':o['actor_id']}.items()) and same_time(audit['recorded_at'],o['committed_at']),'place audit binding differs')

def historical_service_command(value):
    # physical-command.ts serviceCommandSchema: only the two undo-eligible variants.
    fields={'version':w.t.literal(1),'operationKey':w.t.uuid,
            **dict.fromkeys(('actorId','tenantId','venueId','bottleId','lotId','wineId'),w.t.uuid),
            'capturedCapacityMl':w.c.I(1,2147483647),'expectedVersion':w.c.I(0,w.t.MAX_SAFE-1),
            'expectedRemainingMl':w.c.I(0,2147483647),'expectedStatus':w.t.enum('sealed','open','closed'),
            'kind':w.t.enum('pour','waste'),'amountMl':w.c.I(1,2147483647)}
    if value.get('kind')=='waste':
        fields['reason']=lambda v:w.t.string(v,1,500)
    result=w.t.object_schema(fields)(value)
    if result['kind']=='waste':
        trim='\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
        check(equal(result['reason'],result['reason'].strip(trim)),'historical waste reason must be canonical')
    return result

def physical(criterion,c,o,before,after,facts,scope):
    b,lot,receipt=bottle_prestate(before,c,scope);event=one(facts['events'],'physical event missing');m=one(facts['movements'],'physical movement missing');movement(m,o,scope,'move' if equal(criterion,'C6') else 'undo',receipt['id'])
    for row in (event,):scoped(row,scope)
    check(equal(event['operation_id'],o['id']) and equal(event['movement_id'],m['id']) and equal(event['bottle_id'],b['id']) and equal(event['lot_id'],lot['id']) and equal(event['actor_ref'],o['actor_id']) and equal(event['entry_ordinal'],0) and same_time(event['occurred_at'],o['committed_at']) and same_time(event['recorded_at'],o['committed_at']),'physical event exact lineage differs')
    if equal(criterion,'C6'):
        check(equal(b['status'],'sealed') and equal(b['remaining_ml'],b['captured_capacity_ml']) and c['expectedRetired'] is False and c['confirmsSameBottlePresent'] is True and equal(lot['package_id'],c['packageId']),'sealed original/package/confirmation differs')
        place_path(before,c['sourcePlaceId'],scope);place_path(before,c['destinationPlaceId'],scope)
        source=account(before,scope,c['sourcePlaceId'],'available_sealed','package');destination=account(after,scope,c['destinationPlaceId'],'available_sealed','package')
        balance=one([x for x in rows(before,'stock_balances') if equal(x['lot_id'],lot['id']) and equal(x['account_id'],source['id'])],'move independent source balance missing')
        check(equal(balance['owner_tenant_id'],scope['tenantId']) and equal(balance['unit_kind'],'package') and balance['quantity']>=1,'move source package unavailable')
        check(equal(m['source_ref'],c['reason']) and m['reason_code'] is None and equal(event['custody_location_id'],c['destinationPlaceId']),'move source/reason/place binding differs')
        expected=[expected_post(m,scope,lot['id'],source['id'],'package',-1,1),expected_post(m,scope,lot['id'],destination['id'],'package',1,2)]
        old={**state(b),'custodyLocationId':b['custody_location_id']};new={**old,'custodyLocationId':c['destinationPlaceId'],'stateVersion':b['state_version']+1}
        audit=one(facts['moves'],'move audit missing');wanted={'operation_id':o['id'],'bottle_id':b['id'],'lot_id':lot['id'],'package_id':lot['package_id'],'source_place_id':b['custody_location_id'],'destination_place_id':c['destinationPlaceId'],'before_state':old,'after_state':new,'event_id':event['id'],'movement_id':m['id'],'actor_id':o['actor_id']}
        check(all(equal(audit[k],v) for k,v in wanted.items()) and same_time(audit['recorded_at'],o['committed_at']),'move audit exact lineage differs');check(m['reverses_movement_id'] is None and event['reverses_event_id'] is None,'move unexpected reversal')
    else:
        check(equal(b['status'],'open') and c['confirmsSameBottlePresent'] is True and equal(m['source_ref'],'Physical service') and m['reason_code'] is None and equal(event['custody_location_id'],b['custody_location_id']),'undo status/confirmation/source/place differs')
        original=one([x for x in rows(before,'stock_operations') if equal(x['operation_key'],c['reversalOfOperationKey']) and equal(x['owner_tenant_id'],scope['tenantId']) and equal(x['venue_id'],scope['venueId'])],'undo original scoped operation missing')
        prior=one([x for x in rows(before,'physical_stock_events') if equal(x['operation_id'],original['id'])],'undo original event missing');scoped(prior,scope)
        check(equal(original['kind'],'physical_service') and prior['event_kind'] in ('pour','waste') and equal(prior['bottle_id'],b['id']) and equal(prior['lot_id'],lot['id']) and not any(equal(x['reverses_event_id'],prior['id']) for x in rows(before,'physical_stock_events')),'undo exact eligible original differs')
        restore=prior['before_state']['remainingMl']-prior['after_state']['remainingMl'];check(equal(restore,c['restoreMl']) and restore>0 and b['remaining_ml']+restore<=b['captured_capacity_ml'],'undo full original delta/headroom differs')
        check(type(original['canonical_payload']) is list and len(original['canonical_payload'])==5,'undo original payload must be exactly five elements')
        origin_c=original['canonical_payload'][4];check(type(origin_c) is dict,'undo original command must be an object');historical_service_command(origin_c)
        check(equal(original['payload_version'],1) and equal(original['payload_sha256'],pg_digest(original['canonical_payload'])) and equal(original['canonical_payload'],[1,scope['tenantId'],scope['venueId'],original['actor_id'],origin_c]) and equal(origin_c['kind'],prior['event_kind']) and equal(origin_c['operationKey'],original['operation_key']) and all(equal(origin_c[k],v) for k,v in {'actorId':original['actor_id'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'bottleId':b['id'],'lotId':lot['id'],'wineId':b['wine_id'],'capturedCapacityMl':b['captured_capacity_ml'],'expectedStatus':'open','expectedRemainingMl':prior['before_state']['remainingMl'],'expectedVersion':prior['before_state']['stateVersion'],'amountMl':restore}.items()),'undo original canonical request differs')
        expected_original={**state(b),'remainingMl':origin_c['expectedRemainingMl'],'stateVersion':origin_c['expectedVersion']}
        check(equal(prior['before_state'],expected_original) and equal(prior['actor_ref'],original['actor_id']) and equal(prior['entry_ordinal'],0) and equal(prior['custody_location_id'],b['custody_location_id']),'undo original complete physical identity differs')
        check(equal(prior['after_state'],{**prior['before_state'],'remainingMl':prior['before_state']['remainingMl']-restore,'stateVersion':prior['before_state']['stateVersion']+1}) and prior['reverses_event_id'] is None and same_time(prior['recorded_at'],original['committed_at']) and same_time(prior['occurred_at'],original['committed_at']),'undo original immutable transition/time differs')
        origin_keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','amountMl']+(['reason'] if equal(prior['event_kind'],'waste') else [])
        check(equal(set(origin_c),set(origin_keys)),'undo original complete command fields differ')
        origin_result={'version':1,'kind':'physical_service','operationKey':original['operation_key'],'actorId':original['actor_id'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'eventId':prior['id'],'postState':prior['after_state'],'canonicalPayload':json.dumps({k:origin_c[k] for k in origin_keys},ensure_ascii=False,separators=(',',':')),'replayed':False}
        w.validate_result('C3',original['result'])
        w.bottle(prior['before_state']);w.bottle(prior['after_state'])
        check(equal(original['result'],origin_result),'undo original complete receipt binding differs')
        origin_m=find(before,'stock_movements',prior['movement_id']);movement(origin_m,original,scope,prior['event_kind'],receipt['id'])
        check(equal(origin_m['source_ref'],'Physical service') and equal(origin_m['reason_code'],origin_c['reason'] if equal(prior['event_kind'],'waste') else None) and origin_m['reverses_movement_id'] is None,'undo original source/reason/reversal differs')
        original_posts=[x for x in rows(before,'stock_postings') if equal(x['movement_id'],origin_m['id'])];check(equal(len(original_posts),2),'undo original posting cardinality')
        source=account(before,scope,prior['custody_location_id'],'opened_volume','volume_ml');destination=account(before,scope,prior['custody_location_id'],'consumption' if equal(prior['event_kind'],'pour') else 'waste','volume_ml')
        postings(original_posts,[expected_post(origin_m,scope,lot['id'],source['id'],'volume_ml',-restore,1),expected_post(origin_m,scope,lot['id'],destination['id'],'volume_ml',restore,2)])
        expected=[expected_post(m,scope,lot['id'],p['account_id'],p['unit_kind'],-p['quantity_delta'],p['posting_ordinal']) for p in original_posts]
        check(equal(m['reverses_movement_id'],origin_m['id']) and equal(event['reverses_event_id'],prior['id']),'undo reversal relationships differ')
        old=state(b);new={**old,'remainingMl':b['remaining_ml']+restore,'stateVersion':b['state_version']+1}
    postings(facts['postings'],expected);check(equal(event['event_kind'],'move' if equal(criterion,'C6') else 'undo') and equal(event['before_state'],old) and equal(event['after_state'],new),'physical observed event states differ from independent prestate')
    return expected

def cutoff(c,o,before,after,facts,scope,request):
    for table in ('physical_bottles','stock_balances','stock_accounts','stock_lots','receipts','receipt_lines','receipt_line_dispositions','custody_locations'):check(equal(before[table],after[table]),'count source inventory changed across observation window')
    expected_b=[];expected_l=[];bindings=[];display={'bottles':[],'lots':[]}
    for identity in sorted(c['bottleIds']):
        b=find(before,'physical_bottles',identity);check(equal(b['owner_tenant_id'],scope['tenantId']) and equal(b['venue_id'],scope['venueId']) and equal(b['status'],'open') and b['retired'] is False,'count independent bottle ineligible');p=place(before,b['custody_location_id'],scope);_,_,line,_=lineage(before,b['lot_id'],scope);expected_b.append(state(b));display['bottles'].append({'bottleId':identity,'locationLabel':p['name'],'wineName':line['identity_snapshot']['wine_name']})
    for pair in sorted(c['lotLocations'],key=lambda p:(p['lotId'],p['custodyLocationId'])):
        lot,_,line,_=lineage(before,pair['lotId'],scope);p=place(before,pair['custodyLocationId'],scope);acc=account(before,scope,p['id'],'available_sealed','package')
        balance=one([x for x in rows(before,'stock_balances') if equal(x['lot_id'],lot['id']) and equal(x['account_id'],acc['id'])],'count independent exact balance missing')
        check(equal(balance['owner_tenant_id'],scope['tenantId']) and equal(balance['unit_kind'],'package') and type(balance['quantity']) is int and 0<=balance['quantity']<=1000 and type(balance['posting_version']) is int and 0<=balance['posting_version']<=9007199254740990 and any(equal(b['lot_id'],lot['id']) for b in rows(before,'physical_bottles')),'count balance/prepared eligibility differs')
        expected_l.append({**pair,'packageCount':balance['quantity'],'postingVersion':balance['posting_version']});bindings.append({**pair,'accountId':acc['id'],'unitKind':'package'});display['lots'].append({**pair,'locationLabel':p['name'],'wineName':line['identity_snapshot']['wine_name']})
    result=o['result'];s=one(facts['sessions'],'count actual session missing');x=one(facts['selectors'],'count actual selector missing')
    check(equal(result['bottles'],expected_b) and equal(result['lots'],expected_l) and equal(result['display'],display) and equal(x['bottle_snapshots'],expected_b) and equal(x['lot_snapshots'],expected_l) and equal(x['display'],display) and equal(x['lot_account_bindings'],bindings),'count snapshots differ from independent inventory')
    check(equal(s['id'],result['sessionId']) and equal(result['sessionId'],x['session_id']) and equal(s['operation_id'],o['id']) and equal(o['id'],x['operation_id']) and equal(s['actor_ref'],o['actor_id']) and equal(o['actor_id'],x['captured_actor_id']) and equal(x['auth_user_id'],request['actorUserId']) and same_time(s['cutoff'],x['captured_at']) and same_time(s['cutoff'],result['cutoff']) and same_time(s['cutoff'],o['committed_at']),'count exact session/time/Auth binding')
    for item in (s,x):scoped(item,scope)
    bs=[{'session_id':s['id'],'bottle_id':b['bottleId'],'owner_tenant_id':scope['tenantId'],'snapshot':b} for b in expected_b]
    ls=[{'session_id':s['id'],'lot_id':b['lotId'],'custody_location_id':b['custodyLocationId'],'owner_tenant_id':scope['tenantId'],'account_id':binding['accountId'],'unit_kind':'package','snapshot':b} for b,binding in zip(expected_l,bindings)]
    key=lambda v:json.dumps(v,sort_keys=True);check(equal(sorted(facts['bottleSnapshots'],key=key),sorted(bs,key=key)) and equal(sorted(facts['lotSnapshots'],key=key),sorted(ls,key=key)),'actual session snapshot relational rows differ')

def approved(prior,package,scope,when,approval=None):
    candidates=[x for x in prior['approvals'] if equal(x['package_id'],package) and equal(x['business_id'],scope['tenantId']) and equal(x['venue_id'],scope['venueId']) and x['withdrawn_at'] is None and x['effective_from']<=prior['observedDate'] and (x['effective_to'] is None or x['effective_to']>=prior['observedDate']) and (approval is None or equal(x['id'],approval))]
    check(bool(candidates),'independent approved package missing');return one([x for x in prior['catalog'] if equal(x['package_id'],package)],'independent canonical package missing')

def receiving(request,o,before,after,facts,prior,scope):
    r=one(facts['receipts'],'receipt missing');line=one(facts['lines'],'receipt line missing');d=one(facts['dispositions'],'disposition missing');lot=one(facts['lots'],'lot missing');m=one(facts['movements'],'receive movement missing')
    for row in (r,line,d,lot):scoped(row,scope)
    catalog=approved(prior,request['packageId'],scope,o['committed_at'],request['approvalId']);check(equal(catalog['volume_ml'],request['packageVolumeMl']) and equal(line['identity_snapshot'],catalog),'receiving independent package snapshot/volume differs')
    check(equal(r['operation_id'],o['id']) and equal(r['source_system'],'manual_pilot') and equal(r['received_by_actor_id'],o['actor_id']) and r['corrects_receipt_id'] is None and same_time(r['received_at'],o['committed_at']),'receipt authority/time/lineage differs')
    p=place(after,r['destination_location_id'],scope,'venue');check(p['parent_location_id'] is None,'receiving destination must be root')
    check(equal(line['receipt_id'],r['id']) and line['expected_package_id'] is None and line['source_line_ref'] is None and line['condition_note'] is None and equal(d['receipt_line_id'],line['id']) and equal(d['condition_code'],'sound') and equal(lot['condition_state'],'sound') and lot['parent_lot_id'] is None and lot['lineage_kind'] is None and equal(lot['package_volume_ml'],catalog['volume_ml']) and same_time(lot['created_at'],o['committed_at']),'complete receiving line/disposition/lot binding differs')
    movement(m,o,scope,'receive',r['id']);check(equal(m['source_ref'],request['sourceRef']) and m['reverses_movement_id'] is None and m['reason_code'] is None,'receive movement source/reversal differs')
    destination=account(after,scope,p['id'],'available_sealed','package');boundary=account(after,scope,None,'external_receipt','package');n=request['packageCount']
    expected=[expected_post(m,scope,lot['id'],destination['id'],'package',n,1),expected_post(m,scope,lot['id'],boundary['id'],'package',-n,2)];postings(facts['postings'],expected)
    if request.get('cost') is not None:
        money=one(facts['money'],'cost component missing');scoped(money,scope)
        wanted={'receipt_id':r['id'],'receipt_line_id':line['id'],'component_kind':'product','source_amount_text':request['cost']['costMinor'],'amount_minor':int(request['cost']['costMinor']),'currency':request['cost']['currency'],'basis':'per_package','normalization_status':'normalized','normalization_version':'minor_integer_v1','source_ref':request['sourceRef'],'recorded_by_actor_id':o['actor_id']}
        check(all(equal(money[k],v) for k,v in wanted.items()) and same_time(money['recorded_at'],o['committed_at']),'complete private money lineage differs')
    return expected

def mapping(c,o,before,facts,prior,scope):
    series=one([s for s in facts['mappingSeries'] if equal(s['id'],c['seriesId'])],'mapping actual series missing');scoped(series,scope)
    check(equal(series['source_namespace'],c['sourceNamespace']) and equal(series['source_item_id'],c['sourceItemId']) and equal(series['source_unit'],c['sourceUnit']),'mapping independent source key differs')
    versions=sorted([v for v in rows(before,'pilot_pos_mapping_versions') if equal(v['series_id'],series['id'])],key=lambda v:v['ordinal']);head=versions[-1] if versions else None
    check(equal(head['id'] if head else None,c['expectedHeadVersionId']),'mapping pre-write head differs')
    if head:check(at(c['effectiveFrom'])>at(head['effective_from']) and equal(find(before,'pilot_pos_mapping_series',series['id']),series),'mapping append interval/series differs')
    else:check(not any(equal(s['id'],series['id']) for s in rows(before,'pilot_pos_mapping_series')) and equal(series['creation_operation_id'],o['id']) and same_time(series['created_at'],o['committed_at']),'mapping initial series differs')
    v=one(facts['mappingVersions'],'mapping actual version missing');scoped(v,scope)
    check(equal(v['ordinal'],head['ordinal']+1 if head else 1) and equal(v['reviewer_actor_id'],o['actor_id']) and equal(v['operation_id'],o['id']) and same_time(v['reviewed_at'],o['committed_at']),'mapping ordinal/reviewer/time differs');approved(prior,c['packageId'],scope,o['committed_at'])

def observe_receipt(value):
    # src/domains/pilot/pos/contract.ts posReceiptSchema, observe variant.
    fields={**dict.fromkeys(('operationKey','tenantId','venueId','actorId','observationId'),w.t.uuid),
            'version':w.t.literal(1),'kind':w.t.literal('pos_corroboration'),
            'action':w.t.literal('observe'),'stockEffect':w.t.literal('none'),'replayed':w.t.boolean}
    return w.t.object_schema(fields)(value)

def imports(c,o,before,facts,prior,scope):
    v2=equal(c['sourceSystem'],'synthetic_csv_v2');batch=one(facts['v2Batches' if v2 else 'importBatches'],'import batch missing')
    wanted={'operation_id':o['id'],'actor_id':o['actor_id'],'file_name':c['fileName'],'source_system':c['sourceSystem'],'schema_version':c['schemaVersion'],'rights':c['rights'],'content':c['content'],'row_count':len(c['rows']),'content_sha256':'\\x'+c['contentSha256'],'review_sha256':'\\x'+c['reviewSha256']}
    check(all(equal(batch[k],v) for k,v in wanted.items()) and same_time(batch['recorded_at'],o['committed_at']),'complete import batch metadata differs');scoped(batch,scope)
    check(equal(hashlib.sha256(c['content'].encode()).hexdigest(),c['contentSha256']),'import actual source hash differs')
    header=['source_event_id','source_revision','item_label','quantity','unit','financial_status','occurred_at']+(['source_item_id','source_item_kind'] if v2 else [])
    source_keys=['sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt']+(['sourceItemId','sourceItemKind'] if v2 else [])
    lines=c['content'].removesuffix('\n').split('\n');check(equal(lines[0],','.join(header)) and equal(len(lines)-1,len(c['rows'])),'import exact source dialect/header/count differs')
    for ordinal,(line,review) in enumerate(zip(lines[1:],c['rows']),1):check(equal(line.split(','),[review[k] for k in source_keys]) and equal(review['ordinal'],ordinal),'import raw source row differs')
    review_keys=['ordinal']+source_keys[:7]+['disposition','reason','packageId','quantityMl']+(['sourceItemId','sourceItemKind','interpretation','mappingSeriesId','mappingVersionId','mappingOrdinal','mappingHeadVersionId','mappingEffectiveFrom','mappingEffectiveTo','mappingNumeratorMl','mappingDenominatorUnits'] if v2 else [])
    compact=json.dumps([{k:r[k] for k in review_keys} for r in c['rows']],ensure_ascii=False,separators=(',',':'))
    check(equal(hashlib.sha256(compact.encode()).hexdigest(),c['reviewSha256']),'import canonical reviewed digest differs')
    saved=sorted(facts['v2Rows' if v2 else 'importRows'],key=lambda r:r['ordinal']);check(equal(len(saved),len(c['rows'])),'import full ordered rows missing')
    observations={x['id']:x for x in facts['childObservations']};children={x['id']:x for x in facts['childOperations']}
    for review,row in zip(c['rows'],saved):
        scoped(row,scope);source={k:v for k,v in review.items() if k in ('ordinal','sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt','sourceItemId','sourceItemKind')}
        check(equal(row['batch_id'],batch['id']) and equal(row['source_record'],source) and equal(row['source_event_id'],review['sourceEventId']) and equal(row['source_revision'],review['sourceRevision']) and equal(row['package_id'],review['packageId']) and equal(row['quantity_ml'],review['quantityMl']),'import exact source/review identity differs')
        check(equal(row['review_record'],review) if v2 else equal(row['reason'],review['reason']),'import retained reason/review differs')
        if not equal(review['disposition'],'accepted'):check(row['observation_id'] is None,'excluded observation');continue
        observed=observations[row['observation_id']];child=children[observed['operation_id']];approved(prior,review['packageId'],scope,o['committed_at']);scoped(observed,scope)
        if v2:child_command={**{k:v for k,v in review.items() if k not in ('ordinal','disposition','reason')},'version':2,'kind':'observe','sourceSystem':'synthetic_csv_v2','sourceRef':'Synthetic CSV v2 reviewed evidence','provenance':'synthetic'}
        else:child_command={'version':1,'kind':'observe','sourceSystem':'synthetic_csv_v1','sourceEventId':review['sourceEventId'],'sourceRevision':review['sourceRevision'],'itemLabel':review['itemLabel'],'sourceQuantity':review['quantity'],'sourceUnit':review['unit'],'interpretationVersion':1,'packageId':review['packageId'],'quantityMl':review['quantityMl'],'financialStatus':review['financialStatus'],'occurredAt':review['occurredAt'],'sourceRef':'Synthetic CSV v1 reviewed evidence','provenance':'synthetic'}
        check(equal(child['payload_sha256'],pg_digest(child['canonical_payload'])) and equal(observed['payload_sha256'],pg_digest(child_command)),'child/observation payload digest differs')
        check(equal(child['canonical_payload'],[1,scope['tenantId'],scope['venueId'],o['actor_id'],child_command]) and equal(child['kind'],'pos_observe') and equal(child['grant_id'],o['grant_id']) and equal(child['grant_scope_kind'],o['grant_scope_kind']) and equal(child['payload_version'],1) and same_time(child['committed_at'],o['committed_at']),'accepted child full canonical operation differs')
        check(equal(observed['source_system'],c['sourceSystem']) and equal(observed['source_ref'],child_command['sourceRef']) and equal(observed['provenance'],'synthetic') and same_time(observed['recorded_at'],o['committed_at']) and same_time(observed['occurred_at'],review['occurredAt']),'accepted observation source/time differs')
        expected={'version':1,'kind':'pos_corroboration','action':'observe','operationKey':child['operation_key'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'actorId':o['actor_id'],'stockEffect':'none','replayed':False,'observationId':observed['id']}
        observe_receipt(child['result']);check(equal(child['result'],expected),'child observation complete receipt differs')
        if v2 and equal(review['interpretation'],'mapped'):
            binding=one([b for b in facts['bindings'] if equal(b['observation_id'],observed['id'])],'mapped exact observation binding missing')
            expected_binding={'observation_id':observed['id'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'series_id':review['mappingSeriesId'],'version_id':review['mappingVersionId'],'reviewed_head_version_id':review['mappingHeadVersionId'],'binding_record':{k:v for k,v in review.items() if k not in ('ordinal','disposition','reason')},'recorded_at':o['committed_at']}
            check(equal({k:v for k,v in binding.items() if k!='recorded_at'},{k:v for k,v in expected_binding.items() if k!='recorded_at'}) and same_time(binding['recorded_at'],o['committed_at']),'mapped full immutable observation binding differs')
            series=find(before,'pilot_pos_mapping_series',review['mappingSeriesId']);versions=sorted([v for v in rows(before,'pilot_pos_mapping_versions') if equal(v['series_id'],series['id'])],key=lambda v:v['ordinal']);version=one([v for v in versions if equal(v['id'],review['mappingVersionId'])],'mapped immutable version absent');head=versions[-1];next_v=next((v for v in versions if equal(v['ordinal'],version['ordinal']+1)),None)
            for item in (series,version,head):scoped(item,scope)
            check(equal(series['source_namespace'],'synthetic_csv') and equal(series['source_item_id'],review['sourceItemId']) and equal(series['source_unit'],review['unit']) and equal(head['id'],review['mappingHeadVersionId']) and equal(version['ordinal'],review['mappingOrdinal']) and equal(version['package_id'],review['packageId']) and equal(str(version['recipe_numerator_ml']),review['mappingNumeratorMl']) and equal(str(version['recipe_denominator_units']),review['mappingDenominatorUnits']) and same_time(version['effective_from'],review['mappingEffectiveFrom']) and ((next_v is None and review['mappingEffectiveTo'] is None) or next_v is not None and same_time(next_v['effective_from'],review['mappingEffectiveTo'])),'mapped full immutable recipe/head/interval differs')
            product=int(review['quantity'])*version['recipe_numerator_ml'];denominator=version['recipe_denominator_units'];check(0<int(review['quantity'])<=1000000 and product<=9223372036854775807 and equal(product%denominator,0) and equal(product//denominator,review['quantityMl']) and at(review['occurredAt'])>=at(version['effective_from']) and (next_v is None or at(review['occurredAt'])<at(next_v['effective_from'])),'mapped exact rational observation differs')

def validate(criterion,request,scope,actor,facts,before,after,normalized,prior):
    check(isinstance(prior,dict),'independent pre-write context missing');o=facts['operation'];operation(o,scope,actor,[1,scope['tenantId'],scope['venueId'],actor,normalized],facts['operationGrant'],facts['payloadText'])
    check(prior['operation'] is None,'first operation already existed')
    check(equal(prior['catalog'],facts['catalog']) and equal(prior['approvals'],facts['approvals']),'catalog/package authority changed across observation window')
    check(isinstance(prior.get('observedDate'),str) and equal(prior['observedDate'],facts['observedDate']) and equal(datetime.strptime(prior['observedDate'],'%Y-%m-%d').date().isoformat(),prior['observedDate']),'catalog authority date changed across observation window')
    capability={'C3':('can_service',),'C4':('can_reconcile_pos',),'C5':('can_reconcile_pos',),'C6':('can_view_catalog','can_manage_places' if equal(criterion,'C6') and equal(request['command']['kind'],'create') else 'can_place_sealed'),'C8':('can_receive','enter_cost','view_cost'),'C9':('can_receive',),'C10':('can_count',)}[criterion]
    check(all(facts['operationGrant'].get(key) is True for key in capability),'operation grant missing exact writer capability')
    for name in ('events','movements','postings','receipts','lines','dispositions','lots','money','importRows','v2Rows','importBatches','v2Batches','mappingVersions','mappingSeries','sessions','selectors','bottleSnapshots','lotSnapshots','bindings','childObservations','childOperations','creations','moves'):
        for row in facts.get(name,[]):scoped(row,scope)
    accounted_rows(facts,before,after)
    c=request.get('command',{})
    if criterion in ('C8','C9'):return receiving(request,o,before,after,facts,prior,scope)
    if equal(criterion,'C3') or equal(criterion,'C6') and equal(c['kind'],'move'):return physical(criterion,c,o,before,after,facts,scope)
    if equal(criterion,'C6'):create(c,o,before,after,facts,scope)
    elif equal(criterion,'C10'):cutoff(c,o,before,after,facts,scope,request)
    elif equal(c['kind'],'mapping'):mapping(c,o,before,facts,prior,scope)
    else:imports(c,o,before,facts,prior,scope)
    return []

def accounted_rows(facts,before,after):
    aliases={'stock_operations':'childOperations','receipts':'receipts','receipt_lines':'lines','receipt_line_dispositions':'dispositions','stock_lots':'lots','stock_movements':'movements','stock_postings':'postings','receipt_money_components':'money','physical_stock_events':'events','pilot_pos_observations':'childObservations','pilot_pos_import_batches':'importBatches','pilot_pos_import_rows':'importRows','pilot_pos_import_v2_batches':'v2Batches','pilot_pos_import_v2_rows':'v2Rows','pilot_pos_mapping_series':'mappingSeries','pilot_pos_mapping_versions':'mappingVersions','pilot_pos_mapping_bindings':'bindings','pilot_venue_place_creations':'creations','pilot_venue_sealed_moves':'moves','pilot_count_sessions':'sessions','pilot_count_exact_selectors':'selectors','pilot_count_bottle_snapshots':'bottleSnapshots','pilot_count_lot_snapshots':'lotSnapshots','stock_accounts':'postingAccounts','custody_locations':'createdPlaces'}
    keys={'pilot_pos_mapping_bindings':('observation_id',),'pilot_venue_place_creations':('place_id',),'pilot_venue_sealed_moves':('operation_id',),'pilot_count_exact_selectors':('session_id',),'pilot_count_bottle_snapshots':('session_id','bottle_id'),'pilot_count_lot_snapshots':('session_id','lot_id','custody_location_id')}
    for table,alias in aliases.items():
        fields=keys.get(table,('id',));key=lambda row:tuple(row[f] for f in fields)
        old={key(row) for row in rows(before,table)};new=[row for row in rows(after,table) if key(row) not in old];expected=list(facts.get(alias,[]))
        if equal(table,'stock_operations'):expected.append(facts['operation'])
        if equal(table,'custody_locations') and facts.get('receipts'):
            expected += [row for row in rows(after,table) if row['id'] in {r['destination_location_id'] for r in facts['receipts']}]
        expected={key(row):row for row in expected if key(row) not in old}
        check(equal({key(row) for row in new},set(expected)) and all(equal(row,expected[key(row)]) for row in new),'unaccounted or inconsistent new '+table+' row')
