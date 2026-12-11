"""Fixed production parsed-schema ordering; no response-derived canonical strings."""
import importlib.util
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


t = load('auth_wire_primitives', 'auth_http_wire_types.py')
S, B, U = t.string, t.boolean, t.uuid
I = lambda low=0, high=t.MAX_SAFE: lambda v: t.number(v, low, high)
CS = t.object_schema(dict.fromkeys(('actorId', 'tenantId', 'venueId'), U))
PROFILES = ('C3', 'C4', 'C5_mapping', 'C5_import', 'C6_create', 'C6_move', 'C8', 'C9', 'C10')


def profile(criterion, request):
    if criterion in ('C5', 'C6'):
        kind = request.get('command', {}).get('kind')
        selected = criterion + '_' + str(kind)
    else:
        selected = criterion
    t.check(selected in PROFILES, 'unknown_wire_profile')
    return selected


def ascii_text(value, maximum=200, mapping=False, empty=False):
    S(value, 0 if empty else 1, maximum)
    t.check(value == value.strip() and (empty and value == '' or re.fullmatch('[\x20-\x7e]+', value) is not None))
    t.check(not mapping or not any(c in value for c in '\",'))
    return value


def place_name(value):
    S(value, 1, 400)
    # ECMAScript trim characters, not Python's larger whitespace set.
    trim = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
    t.check(len(value) <= 200 and value == value.strip(trim) and re.search('[\x00-\x1f\x7f-\x9f]', value) is None)
    return value


def source_ref(value):
    S(value)
    t.check(1 <= len(value) <= 400 and value == value.strip(' ') and re.search('[\x00-\x1f\x7f-\x9f\ud800-\udfff]', value) is None)
    return value


def pos_time(value):
    t.check(type(value) is str and re.fullmatch('[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z', value) is not None)
    return t.datetime_string(value)


def recipe(value):
    t.check(type(value) is str and re.fullmatch('[1-9][0-9]{0,9}', value) is not None and int(value) <= 2147483647)
    return value


def unit(value):
    t.check(type(value) is str and re.fullmatch('[a-z][a-z0-9_]{0,31}', value) is not None)
    return value


def import_row(value, v2=False):
    fields = {'ordinal': I(1, 1000), 'sourceEventId': lambda v: ascii_text(v),
              'sourceRevision': lambda v: ascii_text(v, 100), 'itemLabel': lambda v: ascii_text(v),
              'quantity': recipe, 'unit': unit, 'financialStatus': t.enum('sale', 'void', 'refund'),
              'occurredAt': pos_time, 'disposition': t.enum('accepted', 'excluded', 'invalid'),
              'reason': lambda v: ascii_text(v), 'packageId': t.nullable(U), 'quantityMl': t.nullable(I(1, 30000))}
    if v2:
        fields.update(sourceItemId=lambda v: ascii_text(v, mapping=True, empty=True),
                      sourceItemKind=t.enum('catalog_item', 'open_item', 'special_request', 'unknown'),
                      interpretation=t.enum('manual', 'mapped'), mappingSeriesId=t.nullable(U),
                      mappingVersionId=t.nullable(U), mappingOrdinal=t.nullable(I(1, 10000)),
                      mappingHeadVersionId=t.nullable(U), mappingEffectiveFrom=t.nullable(pos_time),
                      mappingEffectiveTo=t.nullable(pos_time), mappingNumeratorMl=t.nullable(recipe),
                      mappingDenominatorUnits=t.nullable(recipe))
    row = t.object_schema(fields)(value)
    t.check(int(row['quantity']) <= 1000000 and len(row['quantity']) <= 7)
    accepted = row['disposition'] == 'accepted'
    t.check((row['packageId'] is not None and row['quantityMl'] is not None) if accepted else row['packageId'] is None and row['quantityMl'] is None)
    if v2:
        binding = [row[k] for k in fields if k.startswith('mapping')]
        if row['interpretation'] == 'manual':
            t.check(all(item is None for item in binding))
        else:
            t.check(accepted and row['sourceItemKind'] == 'catalog_item' and bool(row['sourceItemId']))
            t.check(all(row[k] is not None for k in fields if k.startswith('mapping') and k != 'mappingEffectiveTo'))
            product = int(row['quantity']) * int(row['mappingNumeratorMl'])
            denominator = int(row['mappingDenominatorUnits'])
            t.check(product <= 9223372036854775807 and product % denominator == 0 and product // denominator == row['quantityMl'])
            t.check(t.instant(row['occurredAt']) >= t.instant(row['mappingEffectiveFrom']))
            t.check(row['mappingEffectiveTo'] is None or t.instant(row['occurredAt']) < t.instant(row['mappingEffectiveTo']))
    return row


def command(selected, value):
    t.check(selected in PROFILES)
    if selected == 'C3':
        fields = {'version': t.literal(1), 'operationKey': U, **dict.fromkeys(('actorId', 'tenantId', 'venueId', 'bottleId', 'lotId', 'wineId'), U),
                  'capturedCapacityMl': I(1, 2147483647), 'expectedVersion': I(0, t.MAX_SAFE - 1),
                  'expectedRemainingMl': I(0, 2147483647), 'expectedStatus': t.enum('sealed', 'open', 'closed'),
                  'kind': t.literal('undo'), 'reversalOfOperationKey': U, 'restoreMl': I(1, 2147483647),
                  'confirmsSameBottlePresent': t.literal(True)}
    elif selected == 'C10':
        result = t.object_schema({'version': t.literal(2), 'bottleIds': t.array(U),
                                  'lotLocations': t.array(t.object_schema({'lotId': U, 'custodyLocationId': U}))})(value)
        ids, pairs = result['bottleIds'], result['lotLocations']
        t.check(1 <= len(ids) + len(pairs) <= 100 and len(set(ids)) == len(ids))
        t.check(len({(p['lotId'], p['custodyLocationId']) for p in pairs}) == len(pairs))
        return {**result, 'bottleIds': sorted(ids), 'lotLocations': sorted(pairs, key=lambda p: (p['lotId'], p['custodyLocationId']))}
    elif selected == 'C5_mapping':
        fields = {'version': t.literal(1), 'kind': t.literal('mapping'), 'sourceNamespace': t.literal('synthetic_csv'),
                  'seriesId': U, 'expectedHeadVersionId': t.nullable(U), 'sourceItemId': lambda v: ascii_text(v, mapping=True),
                  'sourceUnit': unit, 'effectiveFrom': pos_time, 'packageId': U, 'recipeNumeratorMl': recipe,
                  'recipeDenominatorUnits': recipe, 'evidence': lambda v: ascii_text(v, mapping=True)}
    elif selected == 'C6_create':
        fields = {'version': t.literal(1), 'kind': t.literal('create'), 'placeId': U, 'parentId': U,
                  'placeKind': t.enum('room', 'bin'), 'name': place_name}
    elif selected == 'C6_move':
        fields = {'version': t.literal(1), 'kind': t.literal('move'), **dict.fromkeys(('bottleId', 'lotId', 'packageId', 'wineId'), U),
                  'capturedCapacityMl': I(50, 30000), 'expectedVersion': I(0, t.MAX_SAFE - 2),
                  'expectedRemainingMl': I(50, 30000), 'expectedStatus': t.literal('sealed'),
                  'expectedRetired': t.literal(False), 'sourcePlaceId': U, 'destinationPlaceId': U,
                  'reason': place_name, 'confirmsSameBottlePresent': t.literal(True)}
    else:
        t.check(selected in ('C4', 'C5_import'))
        v2 = selected == 'C5_import'
        fields = {'version': t.literal(2 if v2 else 1), 'kind': t.literal('import'),
                  'sourceSystem': t.literal('synthetic_csv_v2' if v2 else 'synthetic_csv_v1'),
                  'schemaVersion': t.literal(2 if v2 else 1), 'fileName': lambda v: ascii_text(v),
                  'content': lambda v: S(v, 0, 1048576), 'contentSha256': t.digest, 'reviewSha256': t.digest,
                  'rights': t.literal('synthetic_fixture_owned'), 'rows': t.array(lambda v: import_row(v, v2), 1, 1000)}
    result = t.object_schema(fields)(value)
    if selected == 'C6_move':
        t.check(result['sourcePlaceId'] != result['destinationPlaceId'] and result['expectedRemainingMl'] == result['capturedCapacityMl'])
    return result


def receiving_submission(value, expected_actor=None):
    candidate = dict(value)
    if expected_actor is not None:
        candidate['expectedActorUserId'] = expected_actor
    rid = lambda v: U(v, lower=False)
    def cost(v):
        def minor(text):
            t.check(type(text) is str and re.fullmatch('(0|[1-9][0-9]{0,18})', text) is not None and int(text) <= 9223372036854775807)
            return text
        return t.object_schema({'costMinor': minor, 'currency': t.enum('USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'KWD'), 'basis': t.literal('per_package')})(v)
    fields = {'operationKey': rid, 'approvalId': rid, 'packageId': rid, 'packageCount': I(1, 2147483647),
              'packageVolumeMl': I(50, 30000), 'sourceRef': source_ref, 'expectedActorUserId': rid,
              'cost': t.nullable(cost), 'costRecord': t.object_schema({'id': rid, 'revision': I(1, 2147483647)})}
    return t.object_schema(fields, ('cost', 'costRecord'))(candidate)


def request_value(selected, value, expected_actor=None):
    if selected in ('C8', 'C9'):
        return receiving_submission(value, expected_actor)
    fields = {'actorUserId': U, 'scope': CS, 'operationKey': U, 'command': lambda v: command(selected, v)}
    if selected in ('C3', 'C10'):
        fields = {'version': t.literal(1), **{k: fields[k] for k in ('actorUserId', 'scope', 'operationKey')},
                  'action': t.literal('service' if selected == 'C3' else 'begin_count'), 'command': fields['command']}
    result = t.object_schema(fields)(value)
    if selected == 'C3':
        t.check(result['operationKey'] == result['command']['operationKey'])
        t.check(all(result['scope'][key] == result['command'][key] for key in result['scope']))
    return result


def canonical_request(selected, request, expected_actor=None):
    return t.stringify(request_value(selected, request, expected_actor))
