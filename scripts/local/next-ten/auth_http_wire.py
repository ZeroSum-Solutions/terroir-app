"""One fixed schema-first acknowledgement boundary for all nine writer profiles."""
import hashlib
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('auth_wire_canonical', Path(__file__).with_name('auth_http_canonical.py'))
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
t = c.t
U, S, B = t.uuid, t.string, t.boolean
I = c.I
CS = c.CS


def bottle(value, placed=False):
    fields = {**dict.fromkeys(('tenantId', 'venueId', 'bottleId', 'lotId', 'wineId'), U),
              'capturedCapacityMl': I(1, 2147483647), 'remainingMl': I(0, 2147483647),
              'stateVersion': I(), 'status': t.enum('sealed', 'open', 'closed')}
    if placed:
        fields['custodyLocationId'] = U
    result = t.object_schema(fields)(value)
    if not placed:
        t.check(result['remainingMl'] <= result['capturedCapacityMl'])
        t.check(result['status'] != 'sealed' or result['remainingMl'] == result['capturedCapacityMl'])
        t.check(result['status'] != 'closed' or result['remainingMl'] == 0)
    return result


def count_receipt(value):
    lot = t.object_schema({'lotId': U, 'custodyLocationId': U, 'packageCount': I(0, 1000), 'postingVersion': I(0, t.MAX_SAFE - 1)})
    db = t.object_schema({'bottleId': U, 'locationLabel': lambda v: S(v, 1, 500), 'wineName': lambda v: S(v, 1, 500)})
    dl = t.object_schema({'lotId': U, 'custodyLocationId': U, 'locationLabel': lambda v: S(v, 1, 500), 'wineName': lambda v: S(v, 1, 500)})
    fields = {'version': t.literal(2), 'kind': t.literal('count_session'), 'sessionId': U, 'operationKey': U,
              'cutoff': t.datetime_string, 'scope': CS, 'bottles': t.array(bottle), 'lots': t.array(lot),
              'display': t.object_schema({'bottles': t.array(db), 'lots': t.array(dl)}),
              'replayed': B, 'selector': lambda v: c.command('C10', v)}
    result = t.object_schema(fields)(value)
    bs, ls, display = result['bottles'], result['lots'], result['display']
    bkeys = [b['bottleId'] for b in bs]
    lkeys = [(l['lotId'], l['custodyLocationId']) for l in ls]
    t.check(1 <= len(bs) + len(ls) <= 100 and len(set(bkeys)) == len(bkeys) and len(set(lkeys)) == len(lkeys))
    t.check(all(b['tenantId'] == result['scope']['tenantId'] and b['venueId'] == result['scope']['venueId'] and b['status'] == 'open' for b in bs))
    t.check(sorted(bkeys) == sorted(b['bottleId'] for b in display['bottles']) and len(display['bottles']) == len(set(b['bottleId'] for b in display['bottles'])))
    t.check(sorted(lkeys) == sorted((l['lotId'], l['custodyLocationId']) for l in display['lots']) and len(display['lots']) == len(set((l['lotId'], l['custodyLocationId']) for l in display['lots'])))
    t.check(sorted(bkeys) == result['selector']['bottleIds'] and sorted(lkeys) == [(p['lotId'], p['custodyLocationId']) for p in result['selector']['lotLocations']])
    return result


def validate_result(selected, value):
    t.check(selected in c.PROFILES)
    if selected in ('C8', 'C9'):
        rid = lambda v: U(v, lower=False)
        fields = {'version': t.literal(1), 'operation_id': rid, 'operation_key': rid, 'kind': t.literal('receive'),
                  'receipt_id': rid, 'reversed_receipt_id': t.literal(None), 'event_ids': t.array(rid, 1, 2), 'committed_at': t.datetime_string}
    elif selected == 'C10':
        return count_receipt(value)
    else:
        kinds = {'C3': 'physical_service', 'C4': 'pos_import', 'C5_import': 'pos_import_v2',
                 'C5_mapping': 'pos_mapping', 'C6_create': 'venue_place_create', 'C6_move': 'venue_sealed_move'}
        fields = {'version': t.literal(2 if selected == 'C5_import' else 1), 'kind': t.literal(kinds[selected]),
                  'operationKey': U, 'actorId': U, 'tenantId': U, 'venueId': U, 'replayed': B}
        if selected == 'C3':
            fields.update(canonicalPayload=S, eventId=U, postState=bottle)
        elif selected in ('C4', 'C5_import'):
            row_fields = {'ordinal': I(1, 1000), 'disposition': t.enum('accepted', 'excluded', 'invalid'), 'observationId': t.nullable(U)}
            if selected == 'C5_import':
                row_fields.update(mappingSeriesId=t.nullable(U), mappingVersionId=t.nullable(U))
            fields.update(batchId=U, sourceSha256=t.digest, reviewSha256=t.digest, stockEffect=t.literal('none'),
                          rows=t.array(t.object_schema(row_fields), 1, 1000))
        elif selected == 'C5_mapping':
            fields.update(seriesId=U, versionId=U, ordinal=I(1, 10000), command=lambda v: c.command(selected, v), stockEffect=t.literal('none'))
        else:
            fields['command'] = lambda v: c.command(selected, v)
            if selected == 'C6_create':
                fields['place'] = t.object_schema({'placeId': U, 'parentId': t.nullable(U), 'kind': t.enum('venue', 'room', 'bin'), 'name': c.place_name, 'active': B})
            else:
                fields.update(eventId=U, movementId=U, packageId=U, before=lambda v: bottle(v, True), after=lambda v: bottle(v, True))
    return t.object_schema(fields)(value)


def parse_ack(selected, value):
    t.check(selected in c.PROFILES)
    if selected in ('C8', 'C9'):
        rid = lambda v: U(v, lower=False)
        scope_fields = {'actorUserId': rid, 'businessId': rid, 'businessName': S, 'venueId': rid, 'venueName': S, 'role': S}
        receipt_fields = {'operationKey': rid, 'receiptId': rid, 'committedAt': t.datetime_string, 'eventIds': t.array(rid, 1, 2)}
        # TS plain objects strip unknowns; the owned server proof profile requires
        # its exact known shape and affirmative balance, including server eventIds.
        balance = t.object_schema({'lotId': rid,
            'packageCount': lambda v: t.number(v, 0, t.MAX_SAFE, wire_integer=True),
            'packageVolumeMl': lambda v: t.number(v, 50, 30000, wire_integer=True), 'receivedAt': t.datetime_string})
        return t.object_schema({'canonicalSubmission': S, 'scope': t.object_schema(scope_fields), 'status': t.literal('committed'),
                                'receipt': t.object_schema(receipt_fields), 'balance': balance})(value)
    fields = {'actorUserId': S if selected.startswith('C6') else U, 'scope': CS,
              'canonicalRequest': S, 'receipt': lambda v: validate_result(selected, v)}
    if selected in ('C3', 'C10'):
        fields['operationKey'] = U
    if selected in ('C4', 'C5_import', 'C6_create', 'C6_move'):
        fields['requestSha256'] = t.digest
    return t.object_schema(fields)(value)


def receipt_equal(selected, actual, saved, replay=False):
    t.check(type(replay) is bool)
    expected = validate_result(selected, saved)
    observed = validate_result(selected, actual)
    if 'replayed' in expected:
        expected['replayed'] = replay
    t.check(t.typed_json_equal(observed, expected), 'immutable_full_receipt_mismatch')


def validate_ack(selected, request, value, saved, facts, expected_scope, replay=False):
    # Complete nested schemas first; no counted acknowledgement comparison precedes this.
    actual = parse_ack(selected, value)
    result = validate_result(selected, saved)
    expected_request = c.request_value(selected, request)
    if selected in ('C8', 'C9'):
        t.check(type(expected_scope) is dict and type(facts) is dict)
        for key in ('actorUserId', 'businessId', 'venueId'):
            t.check(actual['scope'][key] == expected_scope[key], 'ack_scope_mismatch')
        t.check(request['expectedActorUserId'] == expected_scope['actorUserId'])
        canonical = c.canonical_request(selected, request, expected_scope['actorUserId'])
        t.check(actual['canonicalSubmission'] == canonical, 'noncanonical_submission')
        t.check(len(facts['lots']) == len(facts['receipts']) == 1)
        balance = actual['balance']
        t.check(balance['lotId'] == facts['lots'][0]['id'] and balance['packageCount'] == expected_request['packageCount'] and balance['packageVolumeMl'] == expected_request['packageVolumeMl'])
        t.check(t.instant(balance['receivedAt']) == t.instant(facts['receipts'][0]['received_at']), 'ack_receipt_time_mismatch')
        expected_receipt = {'operationKey': result['operation_key'], 'receiptId': result['receipt_id'], 'eventIds': result['event_ids'], 'committedAt': result['committed_at']}
        t.check(t.typed_json_equal(actual['receipt'], expected_receipt), 'ack_receipt_mismatch')
    else:
        t.check(actual['actorUserId'] == expected_request['actorUserId'] and t.typed_json_equal(actual['scope'], expected_request['scope']), 'ack_scope_mismatch')
        if selected in ('C3', 'C10'):
            t.check(actual['operationKey'] == expected_request['operationKey'], 'ack_outer_key_mismatch')
        canonical = c.canonical_request(selected, request)
        t.check(actual['canonicalRequest'] == canonical, 'noncanonical_request')
        if 'requestSha256' in actual:
            t.check(actual['requestSha256'] == hashlib.sha256(canonical.encode()).hexdigest(), 'ack_digest_mismatch')
        receipt_equal(selected, actual['receipt'], result, replay)
    return actual


def immutable_ack_equal(selected, first, replayed):
    parse_ack(selected, first)
    parse_ack(selected, replayed)
    expected = {**first, 'receipt': dict(first['receipt'])}
    if 'replayed' in expected['receipt']:
        expected['receipt']['replayed'] = True
    t.check(t.typed_json_equal(expected, replayed), 'immutable_full_acknowledgement_mismatch')
