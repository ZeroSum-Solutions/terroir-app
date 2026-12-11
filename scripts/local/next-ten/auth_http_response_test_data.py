"""Full synthetic response rows for pure tests only; never runtime fixtures or proof."""
from copy import deepcopy
from pathlib import Path
import importlib.util

spec=importlib.util.spec_from_file_location('response_semantic_tests',Path(__file__).with_name('auth_http_semantics.test.py'))
s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
b,h,a,uid=s.b,s.h,s.a,s.uid
NOW='2026-10-15T00:00:01Z'
OBS={'startedAt':'2026-10-15T00:00:00Z','completedAt':NOW,'consistency':'multiquery'}


def stock(reg=None,role='permitted'):
    reg=reg or b.registry();scope=a.scope(reg,role);identity=dict(zip(a.IDENTITY_KEYS,[uid(61),uid(3),'Producer','Wine','non_vintage',None,750]))
    bottles=[]
    for identity_id,remaining,status,version in [(60,750,'sealed',0),(62,500,'open',1)]:
        bottle=dict(zip(a.BOTTLE_KEYS,[uid(identity_id),scope['tenantId'],scope['venueId'],uid(40),uid(61),750,remaining,version,status]))
        bottles.append({'bottle':bottle,'custodyLocationId':uid(41),'locationLabel':'Same label','identity':deepcopy(identity)})
    lot={'lotId':uid(40),'tenantId':scope['tenantId'],'venueId':scope['venueId'],'custodyLocationId':uid(41),'locationLabel':'Same label','packageCount':1,'packageVolumeMl':750,'materializedCount':1,'identity':deepcopy(identity)}
    reg['criteria']['C2']={'lotId':uid(40),'placeId':uid(41),'expectedSealedPackages':1,'expectedPreparedSealed':1,'expectedOpenBottles':1,'expectedRemainingOpenMl':500}
    return reg,{'actorUserId':reg['roles'][role]['actorUserId'],'scope':scope,'context':{'businessName':'Business','venueName':'Venue'},'bottles':bottles,'lots':[lot],'observation':deepcopy(OBS)}


def profile(criterion,reg=None,role='permitted'):
    reg=reg or b.registry();scope=a.scope(reg,role);base={'actorUserId':reg['roles'][role]['actorUserId'],'scope':scope}
    catalog={**base,'packages':[{'packageId':uid(3),'label':'Wine','volumeMl':750}]}
    if criterion=='C4':return reg,catalog
    if criterion=='C1':
        f={'saleObservationId':uid(101),'voidObservationId':uid(102),'refundObservationId':uid(103),'ambiguousObservationIds':[uid(104),uid(105)],'reversedLinkedPourId':uid(203),'unmatchedPourId':uid(204),'foreignObservationId':uid(999),'foreignPourId':uid(998)};reg['criteria']['C1']=f
        observations=[{'id':uid(101+n),'packageId':uid(3),'sourceSystem':'manual_pos','sourceEventId':'row'+str(n),'sourceRevision':'opaque','quantityMl':150,'financialStatus':('sale','void','refund','sale','sale')[n],'occurredAt':NOW,'recordedAt':NOW,'sourceRef':'Owned','provenance':'manual'} for n in range(5)]
        events=[{'id':uid(i),'packageId':uid(3),'bottleId':uid(60),'quantityMl':150,'occurredAt':NOW,'undone':i==203} for i in (202,203,204)]
        return reg,{**base,'permission':True,'packages':catalog['packages'],'observations':observations,'events':events,'links':[]}
    if criterion=='C3':
        case=s.undo_case();facts=case[2];current=a._semantics.state(facts['reviewBottles'][0]);reg['criteria']['C3']={'bottleId':current['bottleId'],'originalEventId':case[3]['physical_stock_events']['details'][0]['id'],'reversalEventId':facts['events'][0]['id']};operations={row['id']:row for row in case[4]['stock_operations']['details']};events=[]
        for row in case[4]['physical_stock_events']['details']:
            events.append({'eventId':row['id'],'operationKey':operations[row['operation_id']]['operation_key'],'bottleId':row['bottle_id'],'lotId':row['lot_id'],'custodyLocationId':row['custody_location_id'],'actorRef':row['actor_ref'],'kind':row['event_kind'],'occurredAt':row['occurred_at'],'recordedAt':row['recorded_at'],'before':row['before_state'],'after':row['after_state'],'reversesEventId':row['reverses_event_id']})
        return reg,{'version':1,**base,'bottle':current,'retired':False,'canService':True,'events':events,'observation':deepcopy(OBS)}
    if criterion=='C5':
        case=s.mapping_case();v=case[2]['mappingVersions'][0];c=case[0]['command'];version={'seriesId':v['series_id'],'versionId':v['id'],'ordinal':v['ordinal'],'headVersionId':v['id'],'sourceItemId':c['sourceItemId'],'sourceUnit':c['sourceUnit'],'packageId':c['packageId'],'recipeNumeratorMl':c['recipeNumeratorMl'],'recipeDenominatorUnits':c['recipeDenominatorUnits'],'effectiveFrom':v['effective_from'],'effectiveTo':None,'reviewerActorId':v['reviewer_actor_id'],'reviewedAt':v['reviewed_at'],'evidence':v['evidence']}
        return reg,{'mappings':{**base,'versions':[version]},'catalog':catalog}
    if criterion=='C6':return reg,{**base,'permissions':{'managePlaces':True,'placeSealed':True},'places':[{'placeId':uid(41),'parentId':None,'kind':'venue','name':'Venue','active':True},{'placeId':uid(50),'parentId':uid(41),'kind':'room','name':'Same label','active':False},{'placeId':uid(51),'parentId':uid(50),'kind':'bin','name':'Same label','active':True}]}
    if criterion=='C8':
        req,_,_,_,_,_=b.receiving_case(True);scope={'actorUserId':reg['roles']['cost']['actorUserId'],'businessId':reg['tenantId'],'venueId':reg['venueId']};submission={k:v for k,v in req.items() if k!='costRecord'};candidate={'approvalId':req['approvalId'],'packageId':req['packageId'],'producerName':'Producer','wineName':'Wine','vintageKind':'non_vintage','vintageYear':None,'packageKind':'bottle','volumeMl':750,'countryCode':None,'canonicalIdentity':'Owned package'}
        draft={'version':2,'scope':scope,'query':'Wine','packageCount':'2','sourceRef':req['sourceRef'],'attempt':{'operationKey':req['operationKey'],'candidate':candidate},'costAmount':'1.23','costCurrency':'USD','costConfirmed':True}
        record={'version':1,'id':req['costRecord']['id'],'revision':2,'state':'recorded','scope':scope,'draft':draft,'submission':submission};reg['criteria']['C8']['fixture'].update(privateRecordId=record['id'],canonicalSubmission=deepcopy(submission))
        return reg,{'scope':scope,'record':record}
    return stock(reg,role)
