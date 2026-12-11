#!/usr/bin/env python3
"""Adversarial actual-predicate tests with full in-memory production row observations."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import json
import unittest
spec=importlib.util.spec_from_file_location('auth_http_baseline_tests',Path(__file__).with_name('auth_http.test.py'));b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)
h,a,q,data=b.h,b.a,b.q,b.data
uid,registry,counts=b.uid,b.registry,b.counts

def write(case,criterion):
    req,scope,facts,before,after,normalized=case
    return a.first_write(criterion,req,scope,scope['actorId'],facts,before,after,normalized,facts['_prior'])
def rehash(snapshot):
    for table in q.TABLES:snapshot[table]=data.fingerprint(h,table,snapshot[table]['details'])

def mapping_case():
    r=registry();scope=a.scope(r,'permitted');c={'version':1,'kind':'mapping','sourceNamespace':'synthetic_csv','seriesId':uid(92),'expectedHeadVersionId':None,'sourceItemId':'owned-item-auth_c5-stable-key','sourceUnit':'glass','effectiveFrom':'2026-10-14T00:00:00Z','packageId':uid(3),'recipeNumeratorMl':'150','recipeDenominatorUnits':'1','evidence':'Reviewed recipe'};req={'actorUserId':r['roles']['permitted']['actorUserId'],'scope':scope,'operationKey':uid(55),'command':c}
    result={'version':1,'kind':'pos_mapping','operationKey':req['operationKey'],'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'replayed':False,'seriesId':c['seriesId'],'versionId':uid(93),'ordinal':1,'command':c,'stockEffect':'none'}
    op={'operation_key':req['operationKey'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_id':scope['actorId'],'kind':'pos_mapping','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],c],'result':result}
    version={'id':uid(93),'series_id':uid(92),'ordinal':1,'expected_head_version_id':None,'package_id':uid(3),'recipe_numerator_ml':150,'recipe_denominator_units':1,'effective_from':c['effectiveFrom'],'evidence':c['evidence']};facts={'operation':op,'mappingSeries':[{'id':uid(92)}],'mappingVersions':[version]};before,after=counts(),counts();data.complete(h,'C5',req,scope,facts,before,after,c);return req,scope,deepcopy(facts),before,after,deepcopy(c)

def cutoff_case(bottles=1,lots=0):
    r=registry();scope=a.scope(r,'permitted');command={'version':2,'bottleIds':[uid(60+i) for i in range(bottles)],'lotLocations':[{'lotId':uid(40),'custodyLocationId':uid(41+i)} for i in range(lots)]};req={'version':1,'action':'begin_count','actorUserId':r['roles']['permitted']['actorUserId'],'scope':scope,'operationKey':uid(55),'command':command};bs=[dict(zip(a.BOTTLE_KEYS,[identity,scope['tenantId'],scope['venueId'],uid(40),uid(61),750,500,1,'open'])) for identity in command['bottleIds']];ls=[{**pair,'packageCount':6,'postingVersion':2} for pair in command['lotLocations']];display={'bottles':[{'bottleId':identity,'locationLabel':'Room','wineName':'Wine'} for identity in command['bottleIds']],'lots':[{**pair,'locationLabel':'Room','wineName':'Wine'} for pair in command['lotLocations']]};cutoff='2026-10-15T00:00:00.123456Z'
    result={'version':2,'kind':'count_session','operationKey':req['operationKey'],'sessionId':uid(75),'scope':scope,'replayed':False,'display':display,'selector':command,'bottles':bs,'lots':ls,'cutoff':cutoff};op={'id':uid(76),'operation_key':req['operationKey'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_id':scope['actorId'],'kind':'count_session','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],command],'result':result};selector={'selector':command,'auth_user_id':req['actorUserId'],'captured_actor_id':scope['actorId'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'bottle_snapshots':deepcopy(bs),'lot_snapshots':deepcopy(ls),'captured_at':cutoff,'display':display};facts={'operation':op,'sessions':[{'id':uid(75),'operation_id':uid(76),'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_ref':scope['actorId']}],'selectors':[selector],'movements':[]};before,after=counts(),counts();data.complete(h,'C10',req,scope,facts,before,after,command);return req,scope,deepcopy(facts),before,after,deepcopy(command)

def undo_case():
    req,scope,facts,before,after,_=b.move_case();move=req['command'];keys=('version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','reversalOfOperationKey','restoreMl','confirmsSameBottlePresent')
    c={'version':1,'operationKey':req['operationKey'],**scope,'bottleId':move['bottleId'],'lotId':move['lotId'],'wineId':move['wineId'],'capturedCapacityMl':750,'expectedVersion':2,'expectedRemainingMl':500,'expectedStatus':'open','kind':'undo','reversalOfOperationKey':uid(902),'restoreMl':125,'confirmsSameBottlePresent':True};req={'version':1,'action':'service','actorUserId':req['actorUserId'],'scope':scope,'operationKey':req['operationKey'],'command':c};old=before['physical_bottles']['details'][0];old.update(status='open',remaining_ml=500,state_version=2);new={**old,'remaining_ml':625,'state_version':3};after['physical_bottles']['details']=[new]
    accounts=before['stock_accounts']['details'];accounts[0].update(kind='opened_volume',unit_kind='volume_ml');accounts[1].update(kind='consumption',unit_kind='volume_ml',custody_location_id=move['sourcePlaceId']);after['stock_accounts']['details']=deepcopy(accounts);facts['postingAccounts']=deepcopy(accounts)
    origin_command={k:v for k,v in c.items() if k not in ('reversalOfOperationKey','restoreMl','confirmsSameBottlePresent')};origin_command.update(kind='pour',amountMl=125,expectedVersion=0,expectedRemainingMl=625,operationKey=uid(902));origin={**facts['operation'],'id':uid(901),'operation_key':uid(902),'kind':'physical_service','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],origin_command]};origin['payload_sha256']=data.digest(origin['canonical_payload']);origin['committed_at']='2026-10-14T00:00:00Z'
    original_before={**h.a._semantics.state(old),'remainingMl':625,'stateVersion':0};original_after={**original_before,'remainingMl':500,'stateVersion':1};event={**facts['events'][0],'occurred_at':origin['committed_at'],'recorded_at':origin['committed_at'],'id':uid(903),'operation_id':origin['id'],'event_kind':'pour','movement_id':uid(904),'custody_location_id':old['custody_location_id'],'before_state':original_before,'after_state':original_after};origin_m={**facts['movements'][0],'id':uid(904),'operation_id':origin['id'],'kind':'pour','occurred_at':origin['committed_at'],'source_ref':'Physical service'}
    origin_keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','amountMl']
    origin['result']={'version':1,'kind':'physical_service','operationKey':origin['operation_key'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'actorId':scope['actorId'],'eventId':event['id'],'postState':original_after,'canonicalPayload':json.dumps({k:origin_command[k] for k in origin_keys},separators=(',',':')),'replayed':False}
    original_posts=[{'id':uid(910+i),'movement_id':origin_m['id'],'owner_tenant_id':scope['tenantId'],'lot_id':c['lotId'],'account_id':acc['id'],'unit_kind':'volume_ml','quantity_delta':-125 if i==0 else 125,'posting_ordinal':i+1} for i,acc in enumerate(accounts)]
    o=facts['operation'];o.update(kind='physical_service',canonical_payload=[1,scope['tenantId'],scope['venueId'],scope['actorId'],c]);o['payload_sha256']=data.digest(o['canonical_payload']);facts['payloadText']=data.pg(o['canonical_payload']);o['result']={'version':1,'kind':'physical_service','actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'operationKey':req['operationKey'],'canonicalPayload':json.dumps({k:c[k] for k in keys},separators=(',',':')),'eventId':facts['events'][0]['id'],'postState':a._semantics.state(new),'replayed':False}
    m=facts['movements'][0];m.update(kind='undo',source_ref='Physical service',reverses_movement_id=origin_m['id']);e=facts['events'][0];e.update(event_kind='undo',custody_location_id=old['custody_location_id'],before_state=a._semantics.state(old),after_state=a._semantics.state(new),reverses_event_id=event['id']);facts['postings']=[{**p,'id':uid(920+i),'movement_id':m['id'],'quantity_delta':-p['quantity_delta']} for i,p in enumerate(original_posts)];facts.update(moves=[],reviewBottles=[new],reversalTarget=[event],reversalPostings=original_posts,reversalOperation=[origin],reversalMovement=[origin_m]);facts['_prior']['operation']=None
    for snapshot in (before,after):
        snapshot['stock_operations']['details']=[deepcopy(origin)];snapshot['stock_movements']['details']=[deepcopy(origin_m)];snapshot['stock_postings']['details']=deepcopy(original_posts);snapshot['physical_stock_events']['details']=[deepcopy(event)];snapshot['pilot_venue_sealed_moves']['details']=[]
    after['stock_operations']['details'].append(deepcopy(o));after['stock_movements']['details'].append(deepcopy(m));after['stock_postings']['details']+=deepcopy(facts['postings']);after['physical_stock_events']['details'].append(deepcopy(e))
    old_balances=[{'owner_tenant_id':scope['tenantId'],'lot_id':c['lotId'],'account_id':acc['id'],'unit_kind':'volume_ml','quantity':500 if i==0 else 125,'posting_version':2,'updated_at':'2026-10-14T00:00:00Z'} for i,acc in enumerate(accounts)];before['stock_balances']['details']=old_balances;after['stock_balances']['details']=[{**r,'quantity':r['quantity']+facts['postings'][i]['quantity_delta'],'posting_version':3,'updated_at':o['committed_at']} for i,r in enumerate(old_balances)];rehash(before);rehash(after);return req,scope,deepcopy(facts),before,after,deepcopy(c)

def v2_import_case():
    mapping=mapping_case();_,scope,_,_,mapped,_=mapping;r=registry();rows=[]
    for ordinal,disposition in enumerate(('accepted','excluded','invalid'),1):
        row={'ordinal':ordinal,'sourceEventId':'v2-event-'+str(ordinal),'sourceRevision':'opaque','itemLabel':'Wine','quantity':'1','unit':'glass','financialStatus':'sale','occurredAt':'2026-10-14T12:00:00Z','disposition':disposition,'reason':'Reviewed row','packageId':uid(3) if ordinal==1 else None,'quantityMl':150 if ordinal==1 else None,'sourceItemId':'owned-item-auth_c5-stable-key' if ordinal==1 else '', 'sourceItemKind':'catalog_item' if ordinal==1 else 'unknown','interpretation':'mapped' if ordinal==1 else 'manual','mappingSeriesId':uid(92) if ordinal==1 else None,'mappingVersionId':uid(93) if ordinal==1 else None,'mappingOrdinal':1 if ordinal==1 else None,'mappingHeadVersionId':uid(93) if ordinal==1 else None,'mappingEffectiveFrom':'2026-10-14T00:00:00Z' if ordinal==1 else None,'mappingEffectiveTo':None,'mappingNumeratorMl':'150' if ordinal==1 else None,'mappingDenominatorUnits':'1' if ordinal==1 else None};rows.append(row)
    header='source_event_id,source_revision,item_label,quantity,unit,financial_status,occurred_at,source_item_id,source_item_kind';source_keys=('sourceEventId','sourceRevision','itemLabel','quantity','unit','financialStatus','occurredAt','sourceItemId','sourceItemKind');content=header+'\n'+''.join(','.join(row[k] for k in source_keys)+'\n' for row in rows)
    c={'version':2,'kind':'import','sourceSystem':'synthetic_csv_v2','schemaVersion':2,'fileName':'owned-v2.csv','content':content,'contentSha256':h.c.digest(content.encode()),'reviewSha256':h.c.digest(h.encoded(rows)),'rights':'synthetic_fixture_owned','rows':rows};req={'actorUserId':r['roles']['permitted']['actorUserId'],'scope':scope,'operationKey':uid(56),'command':c}
    saved=[{'ordinal':row['ordinal'],'disposition':row['disposition'],'observation_id':uid(1001) if row['ordinal']==1 else None,'mapping_series_id':row['mappingSeriesId'],'mapping_version_id':row['mappingVersionId']} for row in rows];result={'version':2,'kind':'pos_import_v2','operationKey':req['operationKey'],'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId'],'batchId':uid(990),'sourceSha256':c['contentSha256'],'reviewSha256':c['reviewSha256'],'stockEffect':'none','replayed':False,'rows':[{'ordinal':x['ordinal'],'disposition':x['disposition'],'observationId':x['observation_id'],'mappingSeriesId':x['mapping_series_id'],'mappingVersionId':x['mapping_version_id']} for x in saved]}
    op={'id':uid(950),'operation_key':req['operationKey'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'actor_id':scope['actorId'],'kind':'pos_import_v2','canonical_payload':[1,scope['tenantId'],scope['venueId'],scope['actorId'],c],'result':result};observed={'id':uid(1001),'package_id':uid(3),'quantity_ml':150,'financial_status':'sale','source_event_id':rows[0]['sourceEventId'],'source_revision':'opaque'};binding={'observation_id':uid(1001),'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'series_id':uid(92),'version_id':uid(93),'reviewed_head_version_id':uid(93),'binding_record':{k:v for k,v in rows[0].items() if k not in ('ordinal','reason','disposition')},'recorded_at':'2026-10-15T00:00:01Z'}
    facts={'operation':op,'v2Rows':saved,'v2Batches':[{'id':uid(990),'content':content,'file_name':c['fileName'],'row_count':3}],'childObservations':[observed],'childOperations':[{'kind':'pos_observe','actor_id':scope['actorId'],'owner_tenant_id':scope['tenantId'],'venue_id':scope['venueId']}],'bindings':[binding]};before,after=deepcopy(mapped),deepcopy(mapped);data.complete(h,'C5',req,scope,facts,before,after,c);return req,scope,deepcopy(facts),before,after,deepcopy(c)

class SemanticPipelines(unittest.TestCase):
    def test_every_writer_full_pipeline_rejects_matching_wrong_application_and_database_result(self):
        cases=[('C3',undo_case),('C4',b.import_case),('C5',mapping_case),('C5',v2_import_case),('C6',b.create_case),('C6',b.move_case),('C8',lambda:b.receiving_case(True)),('C9',b.receiving_case),('C10',cutoff_case)]
        for criterion,maker in cases:
            case=maker();correct=write(case,criterion);a.receipt_equal(deepcopy(correct),correct,profile=a.w.c.profile(criterion,case[0]))
            bad=list(deepcopy(case));o=bad[2]['operation'];result=o['result']
            key='operation_key' if criterion in ('C8','C9') else 'operationKey';result[key]=uid(999)
            bad[4]['stock_operations']['details']=[deepcopy(o) if row['id']==o['id'] else row for row in bad[4]['stock_operations']['details']];rehash(bad[4])
            # Identical wrong returned/stored receipts pass equality, but fail correctness.
            a.receipt_equal(deepcopy(result),result,profile=a.w.c.profile(criterion,case[0]))
            with self.subTest(criterion=criterion,kind=case[0].get('command',{}).get('kind')),self.assertRaises(AssertionError):write(bad,criterion)
    def test_writer_capability_and_catalog_date_are_independent_observations(self):
        for criterion,maker,key in [('C3',undo_case,'can_service'),('C4',b.import_case,'can_reconcile_pos'),('C5',mapping_case,'can_reconcile_pos'),('C6',b.create_case,'can_manage_places'),('C6',b.move_case,'can_place_sealed'),('C8',lambda:b.receiving_case(True),'view_cost'),('C9',b.receiving_case,'can_receive'),('C10',cutoff_case,'can_count')]:
            case=list(maker());case[2]['operationGrant'][key]=False
            with self.subTest(criterion=criterion,key=key),self.assertRaises(AssertionError):write(case,criterion)
        case=list(b.receiving_case());case[2]['observedDate']='2026-10-16'
        with self.assertRaises(AssertionError):write(case,'C9')
    def test_undo_original_complete_receipt_and_movement_remain_bound_for_nonlatest_action(self):
        write(undo_case(),'C3')
        for mode in ('receipt_extra','receipt_canonical','receipt_replayed','movement_actor','movement_grant','movement_time'):
            case=list(undo_case());before=case[3];origin=before['stock_operations']['details'][0];movement=before['stock_movements']['details'][0]
            if mode=='receipt_extra':origin['result']['unreviewed']='value'
            elif mode=='receipt_canonical':origin['result']['canonicalPayload']='{}'
            elif mode=='receipt_replayed':origin['result']['replayed']=True
            elif mode=='movement_actor':movement['actor_id']=uid(999)
            elif mode=='movement_grant':movement['grant_id']=uid(999)
            else:movement['occurred_at']='2026-10-14T00:00:01Z'
            # Preserve immutable history in both observations; no fingerprint shortcut.
            for table in ('stock_operations','stock_movements'):
                case[4][table]['details']=[deepcopy(next(row for row in before[table]['details'] if row['id']==r['id'])) if any(row['id']==r['id'] for row in before[table]['details']) else r for r in case[4][table]['details']]
            rehash(before);rehash(case[4])
            with self.subTest(mode=mode),self.assertRaises(AssertionError):write(case,'C3')
    def test_c10_wire_order_is_canonicalized_without_changing_original_request(self):
        case=list(cutoff_case(2,2));canonical=deepcopy(case[5]);case[0]['command']['bottleIds'].reverse();case[0]['command']['lotLocations'].reverse();wire=deepcopy(case[0]);_,params,normalized=a.rpc_request('C10',wire,case[1],0)
        self.assertEqual(normalized,canonical);self.assertEqual(params['p_command'],wire['command']);self.assertEqual(a.canonical_wire_request('C10',wire)['command'],canonical);write(case,'C10');self.assertEqual(case[0],wire)
    def test_v2_binding_all_identity_time_and_source_fields_are_asserted(self):
        for field,value in [('observation_id',uid(999)),('series_id',uid(999)),('recorded_at','2026-10-15T00:00:02Z'),('binding_record',{'wrong':'source'})]:
            case=list(v2_import_case());case[2]['bindings'][0][field]=value;case[4]['pilot_pos_mapping_bindings']['details']=deepcopy(case[2]['bindings']);rehash(case[4])
            with self.subTest(field=field),self.assertRaises(AssertionError):write(case,'C5')
    def test_wire_scalar_bounds_reject_boolean_fractional_identity_and_noncanonical_text(self):
        cases=[('C9',b.receiving_case,'packageCount',True),('C9',b.receiving_case,'packageVolumeMl',750.0),('C3',undo_case,'expectedVersion',True),('C3',undo_case,'restoreMl',0),('C6',b.move_case,'confirmsSameBottlePresent',1),('C5',mapping_case,'recipeNumeratorMl','150.0'),('C5',mapping_case,'effectiveFrom','2026-02-30T00:00:00Z'),('C6',b.create_case,'name',' New room')]
        for criterion,maker,key,value in cases:
            case=maker();req=deepcopy(case[0]);target=req if criterion in ('C8','C9') else req['command'];target[key]=value
            with self.subTest(criterion=criterion,key=key),self.assertRaises((AssertionError,ValueError)):a.request_shape(criterion,req,h.f.identifier)
    def test_move_and_undo_positive_and_wrong_lot_with_consistent_balances_are_rejected(self):
        for criterion,maker in [('C6',b.move_case),('C3',undo_case)]:
            case=maker();write(case,criterion);req,scope,facts,before,after,c=deepcopy(case)
            for p in facts['postings']:p['lot_id']=uid(999)
            for snapshot in (before,after):
                for row in snapshot['stock_balances']['details']:row['lot_id']=uid(999)
            after['stock_postings']['details']=[{**p,'lot_id':uid(999)} if p['movement_id']==facts['movements'][0]['id'] else p for p in after['stock_postings']['details']];rehash(before);rehash(after)
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):write((req,scope,facts,before,after,c),criterion)
    def test_complete_bottle_prestate_is_independent_of_plausible_receipt(self):
        for criterion,maker in [('C6',b.move_case),('C3',undo_case)]:
            for field,value in [('state_version',99),('remaining_ml',499),('custody_location_id',uid(999)),('wine_id',uid(998)),('retired',True),('owner_tenant_id',uid(997))]:
                case=list(maker());case[3]['physical_bottles']['details'][0][field]=value;rehash(case[3])
                with self.subTest(criterion=criterion,field=field),self.assertRaises(AssertionError):write(case,criterion)
    def test_c10_complete_bottle_lot_mixed_one_and100(self):
        for bottles,lots in [(1,0),(0,1),(1,1),(100,0),(0,100),(50,50)]:
            with self.subTest(bottles=bottles,lots=lots):write(cutoff_case(bottles,lots),'C10')
    def test_c10_shared_wrong_snapshot_and_actual_session_rows_fail(self):
        for field,value in [('remainingMl',499),('wineId',uid(999)),('stateVersion',2)]:
            case=list(cutoff_case());facts=case[2];facts['operation']['result']['bottles'][0][field]=value;facts['selectors'][0]['bottle_snapshots'][0][field]=value;facts['bottleSnapshots'][0]['snapshot'][field]=value;case[4]['stock_operations']['details']=[deepcopy(facts['operation'])];case[4]['pilot_count_exact_selectors']['details']=deepcopy(facts['selectors']);case[4]['pilot_count_bottle_snapshots']['details']=deepcopy(facts['bottleSnapshots']);rehash(case[4])
            with self.subTest(field=field),self.assertRaises(AssertionError):write(case,'C10')
        for field,value in [('owner_tenant_id',uid(999)),('account_id',uid(998)),('unit_kind','volume_ml'),('snapshot',{'wrong':'snapshot'})]:
            case=list(cutoff_case(0,1));case[2]['lotSnapshots'][0][field]=value;case[4]['pilot_count_lot_snapshots']['details']=deepcopy(case[2]['lotSnapshots']);rehash(case[4])
            with self.subTest(field=field),self.assertRaises(AssertionError):write(case,'C10')
        for mode in ('missing','extra','window'):
            case=list(cutoff_case(1,1))
            if mode=='missing':case[2]['bottleSnapshots']=[];case[4]['pilot_count_bottle_snapshots']['details']=[]
            elif mode=='extra':row={**case[2]['bottleSnapshots'][0],'bottle_id':uid(998)};case[2]['bottleSnapshots'].append(row);case[4]['pilot_count_bottle_snapshots']['details'].append(deepcopy(row))
            else:case[4]['physical_bottles']['details'][0]['remaining_ml']=499
            rehash(case[4])
            with self.subTest(mode=mode),self.assertRaises(AssertionError):write(case,'C10')
    def test_mapping_text_key_real_contract_and_shared_wrong_receipt(self):
        case=mapping_case();req=case[0];a.request_shape('C5',req,h.f.identifier);write(case,'C5')
        for key,value in [('seriesId','not-a-uuid'),('sourceItemId',' x'),('sourceItemId','x,'),('sourceItemId','x"'),('sourceItemId','x'*201)]:
            bad=deepcopy(req);bad['command'][key]=value
            with self.subTest(key=key,value=value),self.assertRaises((AssertionError,ValueError)):a.request_shape('C5',bad,h.f.identifier)
        for field,value in [('source_item_id','wrong-text'),('reviewer_actor_id',uid(999)),('ordinal',2),('package_id',uid(998))]:
            bad=list(deepcopy(case));target=bad[2]['mappingSeries'][0] if field=='source_item_id' else bad[2]['mappingVersions'][0];target[field]=value
            if field=='ordinal':bad[2]['operation']['result']['ordinal']=2
            for table,alias in [('pilot_pos_mapping_series','mappingSeries'),('pilot_pos_mapping_versions','mappingVersions')]:bad[4][table]['details']=deepcopy(bad[2][alias])
            bad[4]['stock_operations']['details']=[deepcopy(bad[2]['operation'])];rehash(bad[4])
            with self.subTest(field=field),self.assertRaises(AssertionError):write(bad,'C5')

    def test_v2_import_manual_and_mapped_source_keys_full_child_lineage_and_wrong_result(self):
        case=v2_import_case();a.request_shape('C5',case[0],h.f.identifier);write(case,'C5')
        for mode in ('reason','source','child','binding','recipe','receipt','foreign'):
            bad=list(deepcopy(case));facts=bad[2]
            if mode=='reason':facts['v2Rows'][0]['review_record']['reason']='Changed reason'
            elif mode=='source':facts['v2Rows'][0]['source_record']['itemLabel']='Other wine'
            elif mode=='child':facts['childOperations'][0]['canonical_payload'][4]['quantityMl']=151
            elif mode=='binding':facts['bindings'][0]['reviewed_head_version_id']=uid(999)
            elif mode=='recipe':bad[3]['pilot_pos_mapping_versions']['details'][0]['recipe_numerator_ml']=151
            elif mode=='foreign':facts['v2Rows'][0]['owner_tenant_id']=uid(999)
            else:facts['operation']['result']['rows'][0]['observationId']=uid(999)
            for table,alias in [('pilot_pos_import_v2_rows','v2Rows'),('pilot_pos_mapping_bindings','bindings'),('pilot_pos_observations','childObservations')]:bad[4][table]['details']=deepcopy(facts[alias])
            # Recompute fingerprints; failure must come from semantics, not a stale hash.
            bad[4]['stock_operations']['details']=[row for row in bad[4]['stock_operations']['details'] if row['id'] not in {facts['operation']['id']}|{row['id'] for row in facts['childOperations']}]+deepcopy([facts['operation']]+facts['childOperations']);rehash(bad[3]);rehash(bad[4])
            with self.subTest(mode=mode),self.assertRaises(AssertionError):write(bad,'C5')
    def test_c10_lot_count_version_account_and_binding_independent_of_shared_receipts(self):
        for field,value in [('packageCount',5),('postingVersion',3)]:
            bad=list(cutoff_case(0,1));facts=bad[2]
            for row in (facts['operation']['result']['lots'][0],facts['selectors'][0]['lot_snapshots'][0],facts['lotSnapshots'][0]['snapshot']):row[field]=value
            bad[4]['stock_operations']['details']=[deepcopy(facts['operation'])];bad[4]['pilot_count_exact_selectors']['details']=deepcopy(facts['selectors']);bad[4]['pilot_count_lot_snapshots']['details']=deepcopy(facts['lotSnapshots']);rehash(bad[4])
            with self.subTest(field=field),self.assertRaises(AssertionError):write(bad,'C10')
    def test_all_receiving_lineage_and_grant_digest_wrong_receipts_fail(self):
        for cost in (False,True):
            criterion='C8' if cost else 'C9';case=b.receiving_case(cost);write(case,criterion)
            for field,value in [('receipt_id',uid(999)),('owner_tenant_id',uid(999)),('identity_snapshot',{'wrong':'wine'})]:
                bad=list(deepcopy(case));bad[2]['lines'][0][field]=value;bad[4]['receipt_lines']['details']=deepcopy(bad[2]['lines']);rehash(bad[4])
                with self.subTest(cost=cost,field=field),self.assertRaises(AssertionError):write(bad,criterion)
            for mode in ('grant','digest','receipt'):
                bad=list(deepcopy(case));o=bad[2]['operation']
                if mode=='grant':bad[2]['operationGrant']['venue_id']=uid(999)
                elif mode=='digest':o['payload_sha256']='\\x'+'0'*64
                else:o['result']['receipt_id']=uid(999)
                bad[4]['stock_operations']['details']=[deepcopy(o)];rehash(bad[4])
                with self.subTest(cost=cost,mode=mode),self.assertRaises(AssertionError):write(bad,criterion)



def physical_ack_case(criterion,replay=False):
    case=undo_case() if criterion=='C3' else cutoff_case(2,2)
    request,scope,facts,_,_,_=case;result=write(case,criterion)
    # Independent literal field order from physicalRequestSchema and its nested schemas.
    command=request['command']
    if criterion=='C3':
        keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','reversalOfOperationKey','restoreMl','confirmsSameBottlePresent']
        parsed_command={key:command[key] for key in keys}
    else:parsed_command={'version':2,'bottleIds':sorted(command['bottleIds']),'lotLocations':[{'lotId':p['lotId'],'custodyLocationId':p['custodyLocationId']} for p in sorted(command['lotLocations'],key=lambda p:(p['lotId'],p['custodyLocationId']))]}
    parsed={'version':1,'actorUserId':request['actorUserId'],'scope':{'actorId':scope['actorId'],'tenantId':scope['tenantId'],'venueId':scope['venueId']},'operationKey':request['operationKey'],'action':request['action'],'command':parsed_command}
    ack={'actorUserId':request['actorUserId'],'scope':scope,'operationKey':request['operationKey'],'canonicalRequest':json.dumps(parsed,separators=(',',':')),'receipt':{**deepcopy(result),'replayed':replay}}
    return h.Run(criterion,'a'*32),request,facts,result,ack


def receiving_ack_case(criterion):
    case=b.receiving_case(criterion=='C8');request,scope,facts,_,_,_=case;result=write(case,criterion);run=h.Run(criterion,'a'*32);run.registry=registry();run.scenario={'venueId':scope['venueId']}
    ack={'canonicalSubmission':json.dumps({key:request[key] for key in ('operationKey','approvalId','packageId','packageCount','packageVolumeMl','sourceRef','expectedActorUserId','cost','costRecord') if key in request},separators=(',',':')),'scope':{'actorUserId':request['expectedActorUserId'],'businessId':scope['tenantId'],'businessName':'Owned synthetic business','venueId':scope['venueId'],'venueName':'Owned synthetic venue','role':'staff'},'status':'committed','receipt':{'operationKey':result['operation_key'],'receiptId':result['receipt_id'],'eventIds':result['event_ids'],'committedAt':result['committed_at']},'balance':{'lotId':facts['lots'][0]['id'],'packageCount':request['packageCount'],'packageVolumeMl':request['packageVolumeMl'],'receivedAt':facts['receipts'][0]['received_at']}}
    return run,request,facts,result,ack


class AcknowledgementConsumers(unittest.TestCase):
    def test_physical_ack_exact_production_string_and_outer_key_accept_first_and_replay(self):
        for criterion in ('C3','C10'):
            for replay in (False,True):
                run,request,facts,result,ack=physical_ack_case(criterion,replay)
                # Valid input insertion order may differ; canonical output follows parsed schema.
                request={key:request[key] for key in reversed(request)};request['scope']={key:request['scope'][key] for key in reversed(request['scope'])};request['command']={key:request['command'][key] for key in reversed(request['command'])}
                if criterion=='C10':request['command']['bottleIds'].reverse();request['command']['lotLocations'].reverse()
                with self.subTest(criterion=criterion,replay=replay):run.app_ack(request,h.encoded(ack),result,replay,facts)
    def test_physical_ack_wrong_outer_key_rejects_even_with_exact_receipt_on_replay(self):
        for criterion in ('C3','C10'):
            for replay in (False,True):
                run,request,facts,result,ack=physical_ack_case(criterion,replay);ack['operationKey']=uid(999)
                a.receipt_equal(ack['receipt'],result,replay,profile=criterion)
                with self.subTest(criterion=criterion,replay=replay),self.assertRaises(AssertionError):run.app_ack(request,h.encoded(ack),result,replay,facts)
    def test_physical_ack_semantically_equal_noncanonical_strings_reject(self):
        for criterion in ('C3','C10'):
            for replay in (False,True):
                for mode in ('spaces','key_order','scope_order','command_order','unicode_escape'):
                    run,request,facts,result,ack=physical_ack_case(criterion,replay);parsed=json.loads(ack['canonicalRequest'])
                    if mode=='spaces':raw=json.dumps(parsed,indent=1)
                    elif mode=='key_order':raw=json.dumps(parsed,sort_keys=True,separators=(',',':'))
                    elif mode=='unicode_escape':raw=ack['canonicalRequest'].replace('00000000',r'\u00300000000',1)
                    else:
                        field='scope' if mode=='scope_order' else 'command';parsed[field]={key:parsed[field][key] for key in reversed(parsed[field])};raw=json.dumps(parsed,separators=(',',':'))
                    self.assertEqual(json.loads(raw),json.loads(ack['canonicalRequest']));self.assertNotEqual(raw,ack['canonicalRequest']);ack['canonicalRequest']=raw
                    with self.subTest(criterion=criterion,replay=replay,mode=mode),self.assertRaises(AssertionError):run.app_ack(request,h.encoded(ack),result,replay,facts)
    def test_receiving_ack_complete_balance_matches_independent_lot_and_receipt_time(self):
        for criterion in ('C8','C9'):
            for replay in (False,True):
                run,request,facts,result,ack=receiving_ack_case(criterion);ack['balance']['receivedAt']='2026-10-15T01:00:01.000000+01:00'
                with self.subTest(criterion=criterion,replay=replay):run.app_ack(request,h.encoded(ack),result,replay,facts)
    def test_receiving_ack_wrong_lot_time_or_incomplete_numeric_schema_rejects(self):
        mutations=[('lotId',uid(999)),('receivedAt','2026-10-15T00:00:02Z'),('receivedAt','2026-10-15 00:00:01Z'),('receivedAt','2026-02-30T00:00:01Z'),('receivedAt','2026-10-15T00:00:01+25:00'),('packageCount',True),('packageCount',2.0),('packageCount',-1),('packageVolumeMl',750.0),('packageVolumeMl',49),('privateCost','hidden'),('missing',None)]
        for criterion in ('C8','C9'):
            for replay in (False,True):
                for field,value in mutations:
                    run,request,facts,result,ack=receiving_ack_case(criterion)
                    if field=='missing':del ack['balance']['receivedAt']
                    else:ack['balance'][field]=value
                    self.assertEqual(ack['receipt']['receiptId'],result['receipt_id'])
                    with self.subTest(criterion=criterion,replay=replay,field=field,value=value),self.assertRaises(AssertionError):run.app_ack(request,h.encoded(ack),result,replay,facts)
    def test_c6_requires_catalog_and_command_capability_on_the_same_observed_grant(self):
        for maker,capability in ((b.create_case,'can_manage_places'),(b.move_case,'can_place_sealed')):
            case=maker();self.assertIs(case[2]['operationGrant']['can_view_catalog'],True);write(case,'C6')
            for mode in ('false','missing','truthy','other_grant'):
                bad=list(deepcopy(case));grant=bad[2]['operationGrant']
                if mode=='missing':del grant['can_view_catalog']
                else:grant['can_view_catalog']=1 if mode=='truthy' else False
                if mode=='other_grant':bad[2]['unselectedGrant']={**deepcopy(grant),'id':uid(999),'can_view_catalog':True,capability:False}
                self.assertIs(grant[capability],True)
                with self.subTest(kind=bad[0]['command']['kind'],mode=mode),self.assertRaises(AssertionError):write(bad,'C6')


def persist(case,table,values):
    # Rebind concrete observed rows and recompute all fingerprints, never fake a verdict.
    keys=q.KEYS[table];key=lambda row:tuple(row[k] for k in keys);updates={key(row):row for row in values}
    case[4][table]['details']=[deepcopy(updates.get(key(row),row)) for row in case[4][table]['details']];rehash(case[4])

def nested_create_case(depth=2,kind='room',parent_kind='room'):
    case=list(b.create_case());req,scope,facts,before,after,_=case;root=req['command']['parentId'];parent=root
    for n in range(1,depth):
        identity=uid(3000+n);row={'id':identity,'tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'parent_location_id':parent,'kind':parent_kind if n==depth-1 else 'room','name':'Same label','active':True}
        for snapshot in (before,after):snapshot['custody_locations']['details'].append(deepcopy(row))
        parent=identity
    req['command'].update(parentId=parent,placeKind=kind);case[5]=deepcopy(req['command']);o=facts['operation'];o['canonical_payload'][4]=deepcopy(req['command']);o['result']['command']=deepcopy(req['command']);o['result']['place'].update(parentId=parent,kind=kind)
    facts['createdPlaces'][0].update(parent_location_id=parent,kind=kind);facts['creations'][0].update(parent_place_id=parent,kind=kind);o['payload_sha256']=data.digest(o['canonical_payload']);facts['payloadText']=data.pg(o['canonical_payload'])
    for table,values in [('stock_operations',[o]),('custody_locations',facts['createdPlaces']),('pilot_venue_place_creations',facts['creations'])]:persist(case,table,values)
    rehash(before);return case

class PersistedSchemaRegressions(unittest.TestCase):
    def test_historical_nonlatest_service_receipt_and_states_reject_numeric_booleans(self):
        write(undo_case(),'C3')
        for field,value in [('version',True),('replayed',0),('postState',{'stateVersion':True}),('commandVersion',True),('beforeVersion',False)]:
            case=list(undo_case())
            for snapshot in (case[3],case[4]):
                origin=snapshot['stock_operations']['details'][0];result=origin['result']
                if field=='commandVersion':
                    c=origin['canonical_payload'][4];c['version']=value;origin['payload_sha256']=data.digest(origin['canonical_payload']);keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','amountMl'];result['canonicalPayload']=json.dumps({k:c[k] for k in keys},separators=(',',':'))
                elif field=='beforeVersion':snapshot['physical_stock_events']['details'][0]['before_state']['stateVersion']=value
                elif field=='postState':result[field].update(value)
                else:result[field]=value
                rehash(snapshot)
            with self.subTest(field=field),self.assertRaises(AssertionError):write(case,'C3')
    def test_entire_historical_payload_is_exactly_five_elements_not_a_valid_prefix(self):
        for extra in (True,None,{'receipt':'unexpected'},['duplicate command']):
            case=list(undo_case())
            for snapshot in (case[3],case[4]):
                row=snapshot['stock_operations']['details'][0];row['canonical_payload'].append(deepcopy(extra));row['payload_sha256']=data.digest(row['canonical_payload']);rehash(snapshot)
            with self.subTest(extra=extra),self.assertRaises(AssertionError):write(case,'C3')
        for mode in ('short','object','text','boolean_header','wrong_actor','null_command'):
            case=list(undo_case())
            for snapshot in (case[3],case[4]):
                row=snapshot['stock_operations']['details'][0];payload=row['canonical_payload']
                if mode=='short':row['canonical_payload']=payload[:4]
                elif mode=='object':row['canonical_payload']={'4':payload[4]}
                elif mode=='text':row['canonical_payload']='invalid'
                elif mode=='boolean_header':payload[0]=True
                elif mode=='wrong_actor':payload[3]=uid(999)
                else:payload[4]=None
                row['payload_sha256']=data.digest(row['canonical_payload']);rehash(snapshot)
            with self.subTest(mode=mode),self.assertRaises(AssertionError):write(case,'C3')

    def test_full_v1_and_v2_child_receipts_reject_numeric_booleans_extra_and_invalid_uuid(self):
        for criterion,maker in [('C4',b.import_case),('C5',v2_import_case)]:
            for field,value in [('version',True),('replayed',0),('extra','hidden'),('observationId','invalid-id')]:
                case=list(maker());case[2]['childOperations'][0]['result'][field]=value
                persist(case,'stock_operations',case[2]['childOperations'])
                with self.subTest(criterion=criterion,field=field),self.assertRaises(AssertionError):write(case,criterion)
    def test_nonlatest_waste_history_preserves_full_schema_and_canonical_reason(self):
        for reason in ('🍷'*250,True,'x'*501,' padded '):
            case=list(undo_case())
            for snapshot in (case[3],case[4]):
                origin=snapshot['stock_operations']['details'][0];c=origin['canonical_payload'][4];c.update(kind='waste',reason=reason);origin['payload_sha256']=data.digest(origin['canonical_payload']);keys=['version','operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','capturedCapacityMl','expectedVersion','expectedRemainingMl','expectedStatus','kind','amountMl','reason'];origin['result']['canonicalPayload']=json.dumps({k:c[k] for k in keys},separators=(',',':'),ensure_ascii=False)
                snapshot['physical_stock_events']['details'][0]['event_kind']='waste';snapshot['stock_movements']['details'][0].update(kind='waste',reason_code=reason)
                for row in snapshot['stock_accounts']['details']:
                    if row['kind']=='consumption':row['kind']='waste'
                rehash(snapshot)
            for row in case[2]['postingAccounts']:
                if row['kind']=='consumption':row['kind']='waste'
            case[2].update(reversalOperation=[deepcopy(case[3]['stock_operations']['details'][0])],reversalTarget=[deepcopy(case[3]['physical_stock_events']['details'][0])],reversalMovement=[deepcopy(case[3]['stock_movements']['details'][0])])
            if reason=='🍷'*250:write(case,'C3')
            else:
                with self.subTest(reason_type=type(reason).__name__),self.assertRaises(AssertionError):write(case,'C3')
    def test_c10_relational_and_selector_json_reject_boolean_state_versions(self):
        for alias,table,key in [('bottleSnapshots','pilot_count_bottle_snapshots','snapshot'),('selectors','pilot_count_exact_selectors','bottle_snapshots')]:
            case=list(cutoff_case());value=case[2][alias][0][key];target=value[0] if isinstance(value,list) else value;target['stateVersion']=True
            persist(case,table,case[2][alias])
            with self.subTest(alias=alias),self.assertRaises(AssertionError):write(case,'C10')
    def test_all_writer_operation_payload_json_distinguishes_boolean_one(self):
        for criterion,maker in [('C3',undo_case),('C4',b.import_case),('C5',mapping_case),('C5',v2_import_case),('C6',b.create_case),('C6',b.move_case),('C8',lambda:b.receiving_case(True)),('C9',b.receiving_case),('C10',cutoff_case)]:
            case=list(maker());o=case[2]['operation'];o['canonical_payload'][0]=True;o['payload_sha256']=data.digest(o['canonical_payload']);case[2]['payloadText']=data.pg(o['canonical_payload']);persist(case,'stock_operations',[o])
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):write(case,criterion)
    def test_observed_persisted_rows_must_typed_match_facts_for_every_writer(self):
        for criterion,maker in [('C3',undo_case),('C4',b.import_case),('C5',mapping_case),('C5',v2_import_case),('C6',b.create_case),('C6',b.move_case),('C8',lambda:b.receiving_case(True)),('C9',b.receiving_case),('C10',cutoff_case)]:
            case=list(maker());o=next(row for row in case[4]['stock_operations']['details'] if row['id']==case[2]['operation']['id']);o['payload_version']=True;rehash(case[4])
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):write(case,criterion)
    def test_nested_import_source_review_and_mapping_metadata_do_not_coerce_booleans(self):
        for criterion,maker,alias,table,key in [('C4',b.import_case,'importRows','pilot_pos_import_rows','source_record'),('C5',v2_import_case,'v2Rows','pilot_pos_import_v2_rows','review_record'),('C5',mapping_case,'mappingVersions','pilot_pos_mapping_versions',None)]:
            case=list(maker());row=case[2][alias][0];target=row[key] if key else row;target['ordinal']=True;persist(case,table,case[2][alias])
            with self.subTest(alias=alias),self.assertRaises(AssertionError):write(case,criterion)
    def test_receiving_independent_receipt_time_rejects_submicrosecond_difference(self):
        for cost in (False,True):
            criterion='C8' if cost else 'C9';case=list(b.receiving_case(cost));case[2]['operation']['result']['committed_at']='2026-10-15T00:00:01.0000001Z';persist(case,'stock_operations',[case[2]['operation']])
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):write(case,criterion)
            with self.subTest(criterion=criterion,entry='receipt'),self.assertRaises(AssertionError):a.correct_receipt(criterion,case[0],case[1],case[1]['actorId'],case[2])
    def test_c10_independent_cutoff_rejects_submicrosecond_difference(self):
        case=list(cutoff_case());case[2]['operation']['result']['cutoff']='2026-10-15T00:00:00.1234561Z';persist(case,'stock_operations',[case[2]['operation']])
        with self.assertRaises(AssertionError):write(case,'C10')
        with self.assertRaises(AssertionError):a.correct_receipt('C10',case[0],case[1],case[1]['actorId'],case[2])
    def test_equivalent_offset_and_fraction_receipt_instants_remain_valid(self):
        for criterion,maker,value in [('C9',b.receiving_case,'2026-10-15T01:00:01.0000000+01:00'),('C8',lambda:b.receiving_case(True),'2026-10-15T01:00:01.0000000+01:00'),('C10',cutoff_case,'2026-10-15T01:00:00.123456000+01:00')]:
            case=list(maker());case[2]['operation']['result']['cutoff' if criterion=='C10' else 'committed_at']=value;persist(case,'stock_operations',[case[2]['operation']])
            with self.subTest(criterion=criterion):write(case,criterion)
    def test_each_writer_independent_event_and_audit_time_retains_full_precision(self):
        cases=[('C3',undo_case,'events','physical_stock_events','recorded_at'),('C4',b.import_case,'importBatches','pilot_pos_import_batches','recorded_at'),('C5',mapping_case,'mappingVersions','pilot_pos_mapping_versions','reviewed_at'),('C5',v2_import_case,'bindings','pilot_pos_mapping_bindings','recorded_at'),('C6',b.create_case,'creations','pilot_venue_place_creations','recorded_at'),('C6',b.move_case,'moves','pilot_venue_sealed_moves','recorded_at'),('C8',lambda:b.receiving_case(True),'money','receipt_money_components','recorded_at'),('C9',b.receiving_case,'receipts','receipts','received_at'),('C10',cutoff_case,'selectors','pilot_count_exact_selectors','captured_at')]
        for criterion,maker,alias,table,key in cases:
            case=list(maker());row=case[2][alias][0];value=row[key];row[key]=value[:-1]+('1Z' if '.' in value else '.0000001Z');persist(case,table,case[2][alias])
            with self.subTest(criterion=criterion,alias=alias),self.assertRaises(AssertionError):write(case,criterion)
    def test_balance_and_private_cost_time_order_rejects_submicrosecond_backwards(self):
        for criterion,maker,table in [('C6',b.move_case,'stock_balances'),('C8',lambda:b.receiving_case(True),'pilot_receiving_cost_drafts')]:
            case=list(maker())
            for row in case[3][table]['details']:row['updated_at']='2026-10-15T00:00:01.0000001Z'
            rehash(case[3])
            with self.subTest(criterion=criterion),self.assertRaises(AssertionError):write(case,criterion)
    def test_nested_room_and_bin_creation_follow_exact_production_parent_and_depth_rules(self):
        for depth,kind,parent_kind in [(2,'room','room'),(31,'room','room'),(2,'bin','bin')]:
            with self.subTest(depth=depth,kind=kind,parent=parent_kind):write(nested_create_case(depth,kind,parent_kind),'C6')
    def test_sealed_moves_validate_source_and_nested_destination_ancestry(self):
        for mode in ('valid','inactive_ancestor','foreign_ancestor','destination_cycle','source_root_parent'):
            case=list(b.move_case());scope=case[1];c=case[0]['command']
            for snapshot in (case[3],case[4]):
                rows=snapshot['custody_locations']['details'];destination=next(row for row in rows if row['id']==c['destinationPlaceId']);root=next(row for row in rows if row['id']==c['sourcePlaceId']);parent={'id':uid(3001),'tenant_id':scope['tenantId'],'venue_id':scope['venueId'],'parent_location_id':root['id'],'kind':'room','name':'Same label','active':True};rows.append(parent);destination['parent_location_id']=parent['id']
                if mode=='inactive_ancestor':parent['active']=False
                elif mode=='foreign_ancestor':parent['tenant_id']=uid(999)
                elif mode=='destination_cycle':destination['parent_location_id']=destination['id']
                elif mode=='source_root_parent':root['parent_location_id']=parent['id']
                rehash(snapshot)
            if mode=='valid':write(case,'C6')
            else:
                with self.subTest(mode=mode),self.assertRaises(AssertionError):write(case,'C6')
    def test_nested_creation_refuses_inactive_foreign_missing_cyclic_or_invalid_ancestry(self):
        for mode in ('inactive_parent','inactive_root','foreign_tenant','foreign_venue','missing','cycle','root_parent','unknown_kind','room_under_bin','depth32','depth33'):
            case=nested_create_case(32 if mode=='depth32' else 33 if mode=='depth33' else 2)
            for snapshot in (case[3],case[4]):
                places=snapshot['custody_locations']['details'];parent=next(row for row in places if row['id']==case[0]['command']['parentId']);root=next(row for row in places if row['kind']=='venue')
                if mode=='inactive_parent':parent['active']=False
                elif mode=='inactive_root':root['active']=False
                elif mode=='foreign_tenant':parent['tenant_id']=uid(999)
                elif mode=='foreign_venue':parent['venue_id']=uid(999)
                elif mode=='missing':parent['parent_location_id']=uid(999)
                elif mode=='cycle':parent['parent_location_id']=parent['id']
                elif mode=='root_parent':root['parent_location_id']=parent['id']
                elif mode=='unknown_kind':parent['kind']='shelf'
                elif mode=='room_under_bin':root['kind']='bin'
                rehash(snapshot)
            with self.subTest(mode=mode),self.assertRaises(AssertionError):write(case,'C6')


if __name__=='__main__':unittest.main()
