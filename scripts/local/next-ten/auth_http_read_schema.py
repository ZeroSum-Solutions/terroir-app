"""Pure complete application read schemas, before criterion-specific observed facts."""
import importlib.util
from pathlib import Path
import re


def load(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result

w=load('response_read_wire','auth_http_wire.py')
private=load('response_private_read','auth_http_private_read_schema.py')
t=w.t
U,S,B,I=t.uuid,t.string,t.boolean,w.c.I
CS=w.c.CS


def place_label(value):
    S(value,1,400);t.check(len(value)<=200);return value


def observation(value):
    result=t.object_schema({'startedAt':t.datetime_string,'completedAt':t.datetime_string,'consistency':t.literal('multiquery')})(value)
    # Exact rational monotonicity is a stronger proof requirement than Date.parse.
    t.check(t.instant(result['completedAt'])>=t.instant(result['startedAt']));return result


def identity(value):
    return t.object_schema({'wineId':U,'packageId':U,'producerName':lambda v:S(v,0,300),'wineName':lambda v:S(v,1,300),
        'vintageKind':t.enum('unknown','non_vintage','year'),'vintageYear':t.nullable(I(1000,9999)),'volumeMl':I(1,2147483647)})(value)


def located(value):
    result=t.object_schema({'bottle':w.bottle,'custodyLocationId':U,'locationLabel':place_label,'identity':identity})(value)
    t.check(result['bottle']['wineId']==result['identity']['wineId'] and result['bottle']['capturedCapacityMl']==result['identity']['volumeMl']);return result


def lot(value):
    result=t.object_schema({**dict.fromkeys(('lotId','tenantId','venueId','custodyLocationId'),U),'locationLabel':place_label,
        'packageCount':I(0,2147483647),'packageVolumeMl':I(1,2147483647),'materializedCount':I(0,2147483647),'identity':identity})(value)
    t.check(result['packageVolumeMl']==result['identity']['volumeMl']);return result


def stock(value):
    fields={'actorUserId':U,'scope':CS,'context':t.object_schema({'businessName':lambda v:S(v,1),'venueName':lambda v:S(v,1)}),
        'bottles':t.array(located,0,10000),'lots':t.array(lot,0,10000),'observation':observation}
    # The schema allows omission for legacy callers; the fresh route proof requires it.
    result=t.object_schema(fields)(value);scope=result['scope'];bs=result['bottles'];ls=result['lots']
    t.check(all(b['bottle']['tenantId']==scope['tenantId'] and b['bottle']['venueId']==scope['venueId'] for b in bs))
    t.check(all(l['tenantId']==scope['tenantId'] and l['venueId']==scope['venueId'] for l in ls))
    t.check(len({b['bottle']['bottleId'] for b in bs})==len(bs) and len({(l['lotId'],l['custodyLocationId']) for l in ls})==len(ls));return result


def package(value):
    return t.object_schema({'packageId':U,'label':lambda v:S(v,1,2200),'volumeMl':I(50,30000)})(value)


def catalog(value):
    return t.object_schema({'actorUserId':U,'scope':CS,'packages':t.array(package,0,10000)})(value)


def pos(value):
    obs=t.object_schema({**dict.fromkeys(('id','packageId'),U),'sourceSystem':t.enum('manual_pos','synthetic_toast','synthetic_csv_v1','synthetic_csv_v2'),
        'sourceEventId':lambda v:S(v,1,200),'sourceRevision':lambda v:S(v,1,100),'quantityMl':I(1,30000),
        'financialStatus':t.enum('sale','void','refund'),'occurredAt':t.datetime_string,'recordedAt':t.datetime_string,
        'sourceRef':lambda v:S(v,1,200),'provenance':t.enum('manual','synthetic')})
    event=t.object_schema({**dict.fromkeys(('id','packageId','bottleId'),U),'quantityMl':I(1,30000),'occurredAt':t.datetime_string,'undone':B})
    link=t.object_schema({**dict.fromkeys(('id','observationId','physicalEventId'),U),'linkedAt':t.datetime_string})
    period=t.object_schema({'from':t.datetime_string,'to':t.datetime_string,'latest':B,'shortened':B,'noOverlap':t.literal(True)},optional=('noOverlap',))
    result=t.object_schema({'actorUserId':U,'scope':CS,'permission':B,'packages':t.array(package,0,1000),
        'observations':t.array(obs,0,10000),'events':t.array(event,0,10000),'links':t.array(link,0,10000),
        'period':period,'testFiles':B},optional=('period','testFiles'))(value)
    t.check(result['permission'] or not any(result[k] for k in ('packages','observations','events','links')));return result


def history_time(value):
    t.datetime_string(value);fraction=re.search(r'\.([0-9]+)',value);t.check(fraction is None or len(fraction[1])<=6);return value


def history(value):
    event=t.object_schema({**dict.fromkeys(('eventId','operationKey','bottleId','lotId','custodyLocationId','actorRef'),U),
        'kind':t.enum('open','pour','waste','close','undo','count','move'),'occurredAt':history_time,'recordedAt':history_time,
        'before':w.bottle,'after':w.bottle,'reversesEventId':t.nullable(U)})
    result=t.object_schema({'version':t.literal(1),'actorUserId':U,'scope':CS,'bottle':w.bottle,'retired':B,'canService':B,
        'events':t.array(event,0,10000),'observation':observation})(value)
    b=result['bottle'];scope=result['scope'];events=result['events'];ids=set();reversed_ids=[];previous=None
    t.check(b['tenantId']==scope['tenantId'] and b['venueId']==scope['venueId'])
    for e in events:
        cursor=(t.instant(e['recordedAt']),e['eventId'])
        t.check(e['eventId'] not in ids and (previous is None or cursor>previous));ids.add(e['eventId']);previous=cursor
        t.check(e['bottleId']==b['bottleId'] and e['lotId']==b['lotId'] and e['after']['stateVersion']<=b['stateVersion'])
        t.check(all(s[k]==b[k] for s in (e['before'],e['after']) for k in ('bottleId','lotId','tenantId','venueId','wineId','capturedCapacityMl')))
        t.check((e['kind']=='undo')==(e['reversesEventId'] is not None))
        if e['reversesEventId'] is not None:reversed_ids.append(e['reversesEventId'])
    t.check(len(set(reversed_ids))==len(reversed_ids) and all(any(e['eventId']==identity and e['kind'] in ('pour','waste') for e in events) for identity in reversed_ids));return result


def mappings(value):
    version=t.object_schema({**dict.fromkeys(('seriesId','versionId','headVersionId','packageId','reviewerActorId'),U),
        'ordinal':I(1,10000),'sourceItemId':lambda v:w.c.ascii_text(v,mapping=True),'sourceUnit':w.c.unit,
        'recipeNumeratorMl':w.c.recipe,'recipeDenominatorUnits':w.c.recipe,'effectiveFrom':w.c.pos_time,
        'effectiveTo':t.nullable(w.c.pos_time),'reviewedAt':t.datetime_string,'evidence':lambda v:w.c.ascii_text(v,mapping=True)})
    mapping=t.object_schema({'actorUserId':U,'scope':CS,'versions':t.array(version,0,10000)})
    result=t.object_schema({'mappings':mapping,'catalog':catalog})(value);groups={};keys={};ids=set()
    for v in result['mappings']['versions']:
        key=(v['sourceItemId'],v['sourceUnit']);t.check(v['versionId'] not in ids and (key not in keys or keys[key]==v['seriesId']))
        ids.add(v['versionId']);keys[key]=v['seriesId'];groups.setdefault(v['seriesId'],[]).append(v)
    for versions in groups.values():
        ordered=sorted(versions,key=lambda v:v['ordinal']);head=ordered[-1]
        for index,v in enumerate(ordered):
            nxt=ordered[index+1] if index+1<len(ordered) else None
            t.check(v['ordinal']==index+1 and v['headVersionId']==head['versionId'] and v['sourceItemId']==head['sourceItemId'] and v['sourceUnit']==head['sourceUnit'])
            t.check(v['effectiveTo']==(nxt['effectiveFrom'] if nxt else None) and (nxt is None or t.instant(nxt['effectiveFrom'])>t.instant(v['effectiveFrom'])))
    return result


def places(value):
    place=t.object_schema({'placeId':U,'parentId':t.nullable(U),'kind':t.enum('venue','room','bin'),'name':w.c.place_name,'active':B})
    result=t.object_schema({'actorUserId':U,'scope':CS,'permissions':t.object_schema({'managePlaces':B,'placeSealed':B}),
        'places':t.array(place,0,10000)})(value);by_id={p['placeId']:p for p in result['places']}
    t.check(len(by_id)==len(result['places']) and sum(p['kind']=='venue' for p in by_id.values())==1)
    for start in by_id.values():
        current=start;seen=set()
        while True:
            t.check(current['placeId'] not in seen and len(seen)<32);seen.add(current['placeId'])
            if current['kind']=='venue':t.check(current['parentId'] is None);break
            t.check(current['parentId'] in by_id);parent=by_id[current['parentId']]
            t.check(current['kind']!='room' or parent['kind'] in ('room','venue'));current=parent
    return result


def permission(value):
    return t.object_schema({'scope':private.SCOPE,'canEnterAndViewCost':B})(value)


def session(value):
    return t.object_schema({'authenticated':t.literal(True)})(value)


def validate(criterion,value):
    parser={'C1':pos,'C3':history,'C4':catalog,'C5':mappings,'C6':places,'C8':private.envelope}.get(criterion,stock)
    return parser(value)
