"""Explicit wire UUID/text admission matching the production POS source-key contract."""
import re
from datetime import datetime

def check(ok,reason):
    if not ok:raise AssertionError(reason)

def exact(value,keys):check(isinstance(value,dict) and set(value)==set(keys),'unknown or missing fields')

def source_item(value,empty=False):
    check(isinstance(value,str) and (empty and value=='' or 1<=len(value)<=200 and value==value.strip() and re.fullmatch(r'[\x20-\x7e]+',value) is not None and not any(c in value for c in '\",')),'invalid bounded source item text')

def identifier(value):
    check(isinstance(value,str) and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',value) is not None,'invalid UUID field')

def integer(value,minimum,maximum):check(type(value) is int and minimum<=value<=maximum,'integer field out of bounds')

def text(value,maximum,ascii_only=False):
    check(isinstance(value,str) and 1<=len(value)<=maximum and value==value.strip(' ') and re.search('[\x00-\x1f\x7f-\x9f]',value) is None and (not ascii_only or re.fullmatch('[\x20-\x7e]+',value) is not None),'bounded text field invalid')

def instant(value):
    check(isinstance(value,str) and re.fullmatch('[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z',value) is not None,'invalid source timestamp')
    try:datetime.strptime(value,'%Y-%m-%dT%H:%M:%SZ')
    except ValueError:raise AssertionError('invalid source timestamp') from None

def term(value):check(isinstance(value,str) and re.fullmatch('[1-9][0-9]{0,9}',value) is not None and int(value)<=2147483647,'invalid exact rational term')

def scalar_fields(criterion,request):
    c=request.get('command',{})
    if criterion in ('C8','C9'):
        integer(request['packageCount'],1,2147483647);integer(request['packageVolumeMl'],50,30000);text(request['sourceRef'],400)
        if criterion=='C8':
            integer(request['costRecord']['revision'],1,2147483647)
            if request['cost'] is not None:
                cost=request['cost'];exact(cost,('costMinor','currency','basis'));check(isinstance(cost['costMinor'],str) and re.fullmatch('(0|[1-9][0-9]{0,18})',cost['costMinor']) is not None and int(cost['costMinor'])<=9223372036854775807 and cost['currency'] in ('USD','EUR','GBP','CAD','AUD','JPY','KWD') and cost['basis']=='per_package','invalid cost value/basis')
        return
    integer(c['version'],2 if criterion=='C10' or c.get('sourceSystem')=='synthetic_csv_v2' else 1,2 if criterion=='C10' or c.get('sourceSystem')=='synthetic_csv_v2' else 1)
    if criterion=='C3' or criterion=='C6' and c['kind']=='move':
        integer(c['capturedCapacityMl'],50,30000);integer(c['expectedRemainingMl'],0,c['capturedCapacityMl']);integer(c['expectedVersion'],0,9007199254740990)
        check(c['expectedStatus']==('open' if criterion=='C3' else 'sealed') and c['confirmsSameBottlePresent'] is True,'invalid physical status/confirmation')
        if criterion=='C3':
            check(request['action']=='service' and c['kind']=='undo' and c['operationKey']==request['operationKey'] and {k:c[k] for k in request['scope']}==request['scope'],'invalid undo envelope binding');integer(c['restoreMl'],1,30000)
        else:check(c['expectedRetired'] is False and c['sourcePlaceId']!=c['destinationPlaceId'] and c['reason']==c['reason'].strip(),'invalid sealed move');text(c['reason'],200)
    elif criterion=='C6':check(c['kind']=='create' and c['placeKind'] in ('room','bin') and c['name']==c['name'].strip(),'invalid place kind/name');text(c['name'],200)
    elif criterion=='C10':check(request['action']=='begin_count' and len(c['bottleIds'])+len(c['lotLocations'])<=101,'invalid bounded selector fixture')
    elif c['kind']=='mapping':
        check(c['sourceNamespace']=='synthetic_csv' and re.fullmatch('[a-z][a-z0-9_]{0,31}',c['sourceUnit']) is not None,'invalid mapping namespace/unit');instant(c['effectiveFrom']);term(c['recipeNumeratorMl']);term(c['recipeDenominatorUnits']);source_item(c['evidence'])
    else:
        check(c['kind']=='import' and c['sourceSystem'] in ('synthetic_csv_v1','synthetic_csv_v2') and c['rights']=='synthetic_fixture_owned','invalid import dialect/rights');integer(c['schemaVersion'],c['version'],c['version']);text(c['fileName'],200,True)
        for key in ('contentSha256','reviewSha256'):check(isinstance(c[key],str) and re.fullmatch('[0-9a-f]{64}',c[key]) is not None,'invalid import digest')
        for ordinal,row in enumerate(c['rows'],1):
            integer(row['ordinal'],ordinal,ordinal)
            for key,maximum in [('sourceEventId',200),('sourceRevision',100),('itemLabel',200),('reason',200)]:text(row[key],maximum,True)
            check(isinstance(row['quantity'],str) and re.fullmatch('[1-9][0-9]{0,6}',row['quantity']) is not None and int(row['quantity'])<=1000000 and re.fullmatch('[a-z][a-z0-9_]{0,31}',row['unit']) is not None and row['financialStatus'] in ('sale','void','refund'),'invalid commercial row');instant(row['occurredAt'])
            if row['quantityMl'] is not None:integer(row['quantityMl'],1,30000)
            if c['sourceSystem']=='synthetic_csv_v2':
                check(row['sourceItemKind'] in ('catalog_item','open_item','special_request','unknown'),'invalid source item kind')
                if row['interpretation']=='mapped':
                    integer(row['mappingOrdinal'],1,10000);instant(row['mappingEffectiveFrom']);term(row['mappingNumeratorMl']);term(row['mappingDenominatorUnits'])
                    if row['mappingEffectiveTo'] is not None:instant(row['mappingEffectiveTo'])

def request_shape(criterion, request, identifier):
    receiving = criterion in ('C8', 'C9')
    if receiving:
        required = {'operationKey', 'approvalId', 'packageId', 'packageCount', 'packageVolumeMl', 'sourceRef', 'expectedActorUserId'}
        check(required <= set(request) <= required | {'cost', 'costRecord'}, 'receiving wire fields')
        if criterion == 'C8':
            check('cost' in request and 'costRecord' in request, 'reviewed private cost reference missing')
            exact(request['costRecord'], ('id', 'revision')); identifier(request['costRecord']['id'])
        else: check('cost' not in request and 'costRecord' not in request, 'C9 private cost input not authorized')
        for key in ('operationKey','approvalId','packageId','expectedActorUserId'): identifier(request[key])
        scalar_fields(criterion,request)
        return
    physical = criterion in ('C3', 'C10')
    exact(request, ('version', 'action', 'actorUserId', 'scope', 'operationKey', 'command') if physical else ('actorUserId', 'scope', 'operationKey', 'command'))
    if physical: integer(request['version'],1,1)
    identifier(request['actorUserId']);identifier(request['operationKey']);exact(request['scope'],('actorId','tenantId','venueId'))
    for value in request['scope'].values():identifier(value)
    command = request['command'];check(isinstance(command,dict),'command object required')
    if criterion == 'C3':
        exact(command, ('version', 'kind', 'operationKey', 'actorId', 'tenantId', 'venueId', 'bottleId', 'lotId', 'wineId', 'capturedCapacityMl', 'expectedVersion', 'expectedRemainingMl', 'expectedStatus', 'reversalOfOperationKey', 'restoreMl', 'confirmsSameBottlePresent'))
    elif criterion == 'C10':
        exact(command, ('version', 'bottleIds', 'lotLocations'))
        check(isinstance(command['bottleIds'], list) and isinstance(command['lotLocations'], list), 'selector arrays missing')
        for key in command['bottleIds']: identifier(key)
        for pair in command['lotLocations']:
            exact(pair, ('lotId', 'custodyLocationId')); identifier(pair['lotId']); identifier(pair['custodyLocationId'])
        check(len(set(command['bottleIds'])) == len(command['bottleIds']) and len({(p['lotId'], p['custodyLocationId']) for p in command['lotLocations']}) == len(command['lotLocations']), 'selector duplicates')
    elif criterion == 'C6':
        exact(command, ('version', 'kind', 'placeId', 'parentId', 'placeKind', 'name') if command['kind'] == 'create' else ('version', 'kind', 'bottleId', 'lotId', 'packageId', 'wineId', 'capturedCapacityMl', 'expectedVersion', 'expectedRemainingMl', 'expectedStatus', 'expectedRetired', 'sourcePlaceId', 'destinationPlaceId', 'reason', 'confirmsSameBottlePresent'))
    elif criterion == 'C5' and command['kind'] == 'mapping':
        exact(command, ('version', 'kind', 'sourceNamespace', 'seriesId', 'expectedHeadVersionId', 'sourceItemId', 'sourceUnit', 'effectiveFrom', 'packageId', 'recipeNumeratorMl', 'recipeDenominatorUnits', 'evidence'))
    else:
        exact(command, ('version', 'kind', 'sourceSystem', 'schemaVersion', 'fileName', 'content', 'contentSha256', 'reviewSha256', 'rights', 'rows'))
        check(isinstance(command['rows'], list) and 1 <= len(command['rows']) <= 1000 and isinstance(command['content'], str) and len(command['content'].encode()) <= 1024 * 1024, 'bounded reviewed CSV missing')
        for row in command['rows']:
            keys = ['ordinal', 'sourceEventId', 'sourceRevision', 'itemLabel', 'quantity', 'unit', 'financialStatus', 'occurredAt', 'disposition', 'reason', 'packageId', 'quantityMl']
            if command['sourceSystem'] == 'synthetic_csv_v2': keys += ['sourceItemId', 'sourceItemKind', 'interpretation', 'mappingSeriesId', 'mappingVersionId', 'mappingOrdinal', 'mappingHeadVersionId', 'mappingEffectiveFrom', 'mappingEffectiveTo', 'mappingNumeratorMl', 'mappingDenominatorUnits']
            exact(row, keys)
            if row['packageId'] is not None:identifier(row['packageId'])
            check(row['disposition'] in ('accepted','excluded','invalid'), 'invalid row disposition')
            check((row['packageId'] is not None and type(row['quantityMl']) is int and row['quantityMl']>0) if row['disposition']=='accepted' else row['packageId'] is None and row['quantityMl'] is None,'row observation identity inconsistent')
            if command['sourceSystem']=='synthetic_csv_v2':
                source_item(row['sourceItemId'],empty=row['interpretation']=='manual')
                fields=('mappingSeriesId','mappingVersionId','mappingHeadVersionId')
                for key in fields:
                    if row[key] is not None:identifier(row[key])
                binding=fields+('mappingOrdinal','mappingEffectiveFrom','mappingEffectiveTo','mappingNumeratorMl','mappingDenominatorUnits')
                if row['interpretation']=='manual':check(all(row[key] is None for key in binding),'manual row mapping must be absent')
                else:check(row['interpretation']=='mapped' and row['disposition']=='accepted' and row['sourceItemKind']=='catalog_item' and all(row[key] is not None for key in binding if key!='mappingEffectiveTo'),'mapped row binding missing')
    if criterion=='C3':fields=('operationKey','actorId','tenantId','venueId','bottleId','lotId','wineId','reversalOfOperationKey')
    elif criterion=='C6':fields=('placeId','parentId') if command['kind']=='create' else ('bottleId','lotId','packageId','wineId','sourcePlaceId','destinationPlaceId')
    elif criterion=='C5' and command['kind']=='mapping':
        fields=('seriesId','expectedHeadVersionId','packageId');source_item(command['sourceItemId'])
    else:fields=()
    for key in fields:
        if key!='expectedHeadVersionId' or command[key] is not None:identifier(command[key])
    scalar_fields(criterion,request)
