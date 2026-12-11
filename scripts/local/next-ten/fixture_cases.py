"""Explicit canonical fixture extension. SOURCE only until root invokes it."""
import hashlib
import json
import os
from pathlib import Path
import secrets

HERE = Path(__file__).resolve().parent
FILES = tuple(HERE / name for name in ('fixture_cases.py', 'fixture_cases_helpers.sql', 'fixture_cases_c10.sql', 'fixture_cases_validate.sql'))
C10_FIELDS = ('actorUserId', 'actorId', 'tenantId', 'venueId', 'approvalId', 'rootId', 'operationKey', 'selector', 'sessionId', 'unselectedBottleId', 'unselectedLotId', 'unselectedLocationId', 'closedBottleId', 'otherAuthUserId', 'unsupportedSelector', 'unpreparedSelector', 'foreignSelector', 'splitSessionIds', 'manyLotId', 'minimumEligible', 'wrongAccountId')


def path(f): return f.p.WORK / 'fixture-cases.json'


def dependencies(f):
    return {str(file.relative_to(f.p.ROOT)): hashlib.sha256(f.p.regular(file)).hexdigest() for file in FILES}


def exact(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys): raise ValueError('Complete exact cases schema required')


def validate_c10(f, value):
    exact(value, ('version', 'fixture', 'business_fixture', 'personal_fixture', 'account_race', 'race_inputs'))
    if value['version'] != 1: raise ValueError('Cases schema version invalid')
    main = value['fixture']; exact(main, C10_FIELDS)
    for key in C10_FIELDS:
        if key not in ('selector', 'unsupportedSelector', 'unpreparedSelector', 'foreignSelector', 'splitSessionIds', 'minimumEligible'): f.identifier(main[key])
    for name in ('selector', 'unsupportedSelector', 'unpreparedSelector', 'foreignSelector'):
        selector = main[name]; exact(selector, ('version', 'bottleIds', 'lotLocations'))
        if selector['version'] != 2 or not isinstance(selector['bottleIds'], list) or not isinstance(selector['lotLocations'], list) or not 1 <= len(selector['bottleIds']) + len(selector['lotLocations']) <= 100: raise ValueError('Complete actual selector required')
        for identifier in selector['bottleIds']: f.identifier(identifier)
        pairs = []
        for pair in selector['lotLocations']:
            exact(pair, ('lotId', 'custodyLocationId')); pairs.append((f.identifier(pair['lotId']), f.identifier(pair['custodyLocationId'])))
        if selector['bottleIds'] != sorted(set(selector['bottleIds'])) or pairs != sorted(set(pairs)): raise ValueError('Canonical unique selector required')
    if len(main['selector']['bottleIds']) < 1 or len(main['selector']['lotLocations']) < 2 or type(main['minimumEligible']) is not int or main['minimumEligible'] < 251: raise ValueError('C10 complete coverage fixture required')
    if not isinstance(main['splitSessionIds'], list) or len(main['splitSessionIds']) != 2 or len(set(main['splitSessionIds'])) != 2: raise ValueError('Two actual split sessions required')
    for identifier in main['splitSessionIds']: f.identifier(identifier)
    business = value['business_fixture']; exact(business, ('actorUserId', 'actorId', 'tenantId', 'venueId', 'approvalId', 'placeP', 'placeQ', 'placeR', 'receiptOperationKey', 'receiptCommand'))
    for key, identifier in business.items():
        if key != 'receiptCommand': f.identifier(identifier)
    personal = value['personal_fixture']; exact(personal, ('actorUserId', 'actorId', 'tenantId', 'placeId', 'lotId'))
    for identifier in personal.values(): f.identifier(identifier)
    exact(value['account_race'], ('accountId',)); f.identifier(value['account_race']['accountId'])
    race = value['race_inputs']; exact(race, ('mainSessionId', 'splitSessionIds', 'selector', 'actorId', 'grantId', 'lotId'))
    if race['mainSessionId'] != main['sessionId'] or race['splitSessionIds'] != main['splitSessionIds'] or race['selector'] != main['selector'] or race['actorId'] != main['actorId'] or race['lotId'] != main['manyLotId']: raise ValueError('Race inputs must bind actual captured identities')
    f.identifier(race['grantId'])
    if len({main['venueId'], business['venueId']}) != 2 or main['tenantId'] != business['tenantId'] or main['actorId'] != business['actorId'] or main['actorUserId'] != business['actorUserId'] or personal['actorId'] != main['actorId'] or personal['actorUserId'] != main['actorUserId'] or personal['tenantId'] == main['tenantId']: raise ValueError('Dedicated actual scenario scopes required')
    return value


def validation_sql(f, state, value):
    validate_c10(f, value)
    common = f.fixture_common(state['registry'], 'permitted')
    return ('do $cases_validate$ declare c jsonb:=' + f.binding.sql_json(common) + ';cases jsonb:=' + f.binding.sql_json(value) + ';f jsonb;role_name text;item jsonb;begin\n'
            + f.binding.schema_assertions() + '\n' + f.binding.COMMON_ASSERTIONS + '\n' + f.p.regular(HERE / 'fixture_cases_validate.sql').decode() + '\nend $cases_validate$;\n')


def bind(f, state, value):
    validate_c10(f, value)
    common = f.fixture_common(state['registry'], 'permitted')
    aliases = {'test.next_ten.owned_target': 'reviewed_disposable', 'test.next_ten.fixture': f.encoded(common).decode(),
               'request.jwt.claims': f.encoded({'sub': common['actorUserId'], 'role': 'authenticated'}).decode(), 'request.jwt.claim.sub': common['actorUserId'], 'request.jwt.claim.role': 'authenticated'}
    for key in ('fixture', 'business_fixture', 'personal_fixture', 'account_race', 'race_inputs'):
        aliases['terroir.c10.' + key] = f.encoded(value[key]).decode()
    statements = ['perform set_config(' + f.literal(key) + ',' + f.literal(item) + ',false);' for key, item in aliases.items()]
    # Validate the stored actual capture before installing this session's claims.
    return validation_sql(f, state, value) + 'do $cases_bind$ begin\n' + '\n'.join(statements) + '\nend $cases_bind$;\n'


def validate_journal(f, state, value, base_state_raw):
    """Pure journal admission shared with the verifier; no live guard or reads."""
    exact(value, ('version', 'project', 'runId', 'binding', 'phase', 'sourceDependencies', 'baseStateSha256', 'C10'))
    if type(value['version']) is not int or value['version'] != 1 or value['project'] != f.p.PROJECT or value['runId'] != state['runId'] or value['binding'] != state['binding'] or value['phase'] != 'ready' or state.get('phase') != 'ready' or value['sourceDependencies'] != dependencies(f) or value['baseStateSha256'] != hashlib.sha256(base_state_raw).hexdigest() or json.loads(base_state_raw, object_pairs_hook=f.binding.unique_object) != state: raise ValueError('Cases missing, partial, stale or wrong target; preserve journal')
    result = validate_c10(f, value['C10'])
    if result['race_inputs']['grantId'] != state['registry']['roles']['permitted']['grantId']: raise ValueError('Race authority must equal actual permitted grant')
    return result


def read(f, driver, state):
    driver.guard(); value = json.loads(f.private_bounded(path(f)), object_pairs_hook=f.binding.unique_object)
    result = validate_journal(f, state, value, f.p.private(f.STATE)); driver.guard(); return result


def persist(f, value, previous=None):
    target = path(f); raw = f.encoded(value)
    if len(raw) > f.MAX_BYTES: raise ValueError('Cases journal oversized')
    temporary = target if previous is None else target.with_name('fixture-cases-' + secrets.token_hex(8) + '.new')
    if previous is not None and f.p.private(target) != previous: raise ValueError('Cases journal changed')
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
        stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    if previous is not None:
        if f.p.private(target) != previous: raise ValueError('Cases journal changed before save')
        temporary.replace(target)
    directory = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(directory)
    finally: os.close(directory)
    if f.p.private(target) != raw: raise ValueError('Cases journal write changed')
    return raw


def extend(f, driver, state):
    if state.get('phase') != 'ready': raise ValueError('Ready baseline required')
    f.validate_registry(state['registry'], state); driver.guard()
    if path(f).exists() or path(f).is_symlink(): raise ValueError('Cases already attempted; preserve journal, no implicit retry')
    bound = dependencies(f); base_raw = f.p.private(f.STATE)
    journal = {'version': 1, 'project': f.p.PROJECT, 'runId': state['runId'], 'binding': state['binding'], 'phase': 'started', 'sourceDependencies': bound, 'baseStateSha256': hashlib.sha256(base_raw).hexdigest(), 'C10': None}
    previous = persist(f, journal)  # Durable BEFORE first possible mutation.
    body = f.p.regular(HERE / 'fixture_cases_helpers.sql').decode() + '\n' + f.p.regular(HERE / 'fixture_cases_c10.sql').decode()
    context = {**state['registry'], 'mode': 'c10'}
    baseline = f.protocol.validation(f.binding, f.fixture_common(state['registry'], 'permitted'))
    result = driver.sql(baseline + "select set_config('terroir.next_ten.cases_input'," + f.literal(f.encoded(context).decode()) + ',false);\n' + body)
    validate_c10(f, result); journal.update(phase='validating', C10=result); previous = persist(f, journal, previous)
    if dependencies(f) != bound or f.p.private(f.STATE) != base_raw: raise ValueError('Cases source/baseline changed')
    observed = driver.sql(validation_sql(f, state, result) + f.result_sql({'validated': True}))
    if observed != {'validated': True} or dependencies(f) != bound or f.p.private(f.STATE) != base_raw: raise ValueError('Cases validation incomplete or changed')
    driver.guard(); journal['phase'] = 'ready'; persist(f, journal, previous)
    return {'phase': 'ready', 'project': f.p.PROJECT, 'extension': 'C10', 'criterionProof': False}
