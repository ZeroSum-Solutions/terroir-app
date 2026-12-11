#!/usr/bin/env python3
"""Explicit root-only actual input producer; creation is never feature proof."""
import csv
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time

HERE = Path(__file__).resolve().parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module


f = load('registry_fixture', HERE.parent / 'next-ten-fixture.py')
k = load('registry_cases', HERE / 'fixture_cases.py')
auth = load('registry_auth_contract', HERE / 'auth_http_assertions.py')
types = load('registry_admission', HERE.parent / 'next-ten-types.py')
MATRIX = ('320-daylight', '320-nocturne', '390-daylight', '390-nocturne')
CRITERIA = tuple('C' + str(n) for n in range(1, 11))
AUTH_CASES = ('C3', 'C4', 'C5', 'C6', 'C9', 'C10')
FILES = (Path(__file__).resolve(), HERE / 'fixture_cases_registry.sql', HERE / 'fixture_cases_registry_check.sql')


def sources():
    paths = (*FILES, *k.FILES, *(f.p.ROOT / name for name in types.c.auth_sources()))
    return {str(path.relative_to(f.p.ROOT)): hashlib.sha256(f.p.regular(path)).hexdigest() for path in paths}


def keys():
    return [('browser', criterion, matrix) for criterion in CRITERIA for matrix in MATRIX] + [('auth', criterion, None) for criterion in AUTH_CASES]


def label(purpose, criterion, matrix):
    if (purpose, criterion, matrix) not in keys(): raise ValueError('Unregistered producer case')
    return purpose + '_' + criterion.lower() + (('_' + matrix.replace('-', '_')) if matrix else '')


def journal_path(): return f.p.WORK / 'fixture-registry-journal.json'


def save(target, value, previous=None):
    raw = f.encoded(value)
    return _save_raw(target,raw,previous)


def _parent_identity(target,directory):
    opened=os.fstat(directory);current=target.parent.stat(follow_symlinks=False)
    if (not stat.S_ISDIR(opened.st_mode) or opened.st_uid!=os.getuid()
        or stat.S_IMODE(opened.st_mode)!=0o700
        or (opened.st_dev,opened.st_ino)!=(current.st_dev,current.st_ino)):
        raise ValueError('Registry parent directory changed or unsafe')


def _save_raw(target,raw,previous=None):
    if len(raw)>2*1024*1024:raise ValueError('Registry artifact oversized')
    directory=os.open(target.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        _parent_identity(target,directory)
        temporary=target if previous is None else target.with_suffix('.new')
        if previous is not None and f.p.private(target)!=previous:raise ValueError('Registry journal changed')
        fd=os.open(temporary.name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=directory)
        with os.fdopen(fd,'wb') as stream:
            stream.write(raw);stream.flush();os.fsync(stream.fileno())
        if previous is not None:
            if f.p.private(target)!=previous:raise ValueError('Registry journal changed before save')
            os.replace(temporary.name,target.name,src_dir_fd=directory,dst_dir_fd=directory)
        _parent_identity(target,directory)
        os.fsync(directory)  # creation/rename is durable BEFORE publication readback
        _parent_identity(target,directory)
        if f.p.private(target)!=raw:raise ValueError('Registry artifact changed after save')
        return raw
    finally:os.close(directory)


def seed_sql(state, purpose, criterion, matrix):
    name = label(purpose, criterion, matrix)
    helpers = f.p.regular(HERE / 'fixture_cases_helpers.sql').decode()
    definitions = f.p.regular(HERE / 'fixture_cases_c10.sql').decode().split('do $case_setup$')
    if len(definitions) != 2: raise ValueError('Frozen C10 helper boundary changed')
    value = {**state['registry'], 'purpose': purpose, 'criterion': criterion, 'matrix': matrix, 'label': name}
    return (f.protocol.validation(f.binding, f.fixture_common(state['registry'], 'permitted')) + helpers + '\n' + definitions[0]
            + "select set_config('terroir.next_ten.registry_input'," + f.literal(f.encoded(value).decode()) + ',false);\n' + f.p.regular(HERE / 'fixture_cases_registry.sql').decode())


def check_sql(state, observed, purpose, criterion, matrix, *, include_common=True, marker=True):
    common = f.fixture_common(state['registry'], 'permitted')
    value = {**observed, 'purpose': purpose, 'criterion': criterion, 'matrix': matrix, 'label': label(purpose, criterion, matrix)}
    return ('do $registry_check$ declare c jsonb:=' + f.binding.sql_json(common) + ';r jsonb:=' + f.binding.sql_json(value) + ';item jsonb;role_name text;begin\n'
            + (f.binding.schema_assertions() + '\n' + f.binding.COMMON_ASSERTIONS + '\n' if include_common else '') + f.p.regular(HERE / 'fixture_cases_registry_check.sql').decode()
            + '\nend $registry_check$;\n' + (f.result_sql({'validated': True}) if marker else ''))


def text(value, minimum, maximum):
    if not isinstance(value, str) or not minimum <= len(value) <= maximum or any(ord(char) < 32 for char in value): raise ValueError('Bounded scenario text required')


def place_name(value, minimum=1):
    text(value, minimum, 200)
    trim = ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
    if value != value.strip(trim) or any(127 <= ord(char) <= 159 for char in value): raise ValueError('Canonical trimmed place name required')


def browser_values(criterion, scenario):
    for key in {'C3': ('bottleId', 'undoEventId'), 'C5': ('packageId',), 'C6': ('rootId', 'bottleId', 'sourceId'), 'C10': ('sameLotId',)}.get(criterion, ()):
        f.identifier(scenario[key])
    if criterion == 'C4':
        text(scenario['fileName'], 1, 200)
        if not isinstance(scenario['csv'], str) or not 0 < len(scenario['csv'].encode()) <= 1048576 or not isinstance(scenario['rows'], list) or not 3 <= len(scenario['rows']) <= 1000: raise ValueError('Complete bounded browser CSV required')
        for row in scenario['rows']:
            k.exact(row, ('ordinal', 'disposition', 'packageId', 'quantityMl', 'reason'))
            if type(row['ordinal']) is not int or not 1 <= row['ordinal'] <= 1000 or row['disposition'] not in ('accepted', 'excluded', 'invalid') or not isinstance(row['quantityMl'], str) or not re.fullmatch(r'\d{1,5}', row['quantityMl']): raise ValueError('Typed browser row review required')
            if row['packageId'] is not None: f.identifier(row['packageId'])
            text(row['reason'], 1, 200)
    elif criterion == 'C5':
        text(scenario['sourceItemId'], 80, 200); text(scenario['sourceUnit'], 1, 32); text(scenario['evidence'], 1, 200); text(scenario['fileName'], 1, 200)
        for field in ('effectiveFrom', 'nextEffectiveFrom'):
            if not isinstance(scenario[field], str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ', scenario[field]): raise ValueError('Exact whole-second UTC mapping input required')
        start, end = [f.binding.timestamp(scenario[field]) for field in ('effectiveFrom', 'nextEffectiveFrom')]
        if not start < end: raise ValueError('Increasing mapping interval required')
        for field in ('numerator', 'denominator'):
            if not isinstance(scenario[field], str) or not re.fullmatch(r'[1-9]\d{0,9}', scenario[field]): raise ValueError('Positive rational recipe input required')
        if not isinstance(scenario['csv'], str) or len(scenario['csv'].encode()) > 1048576: raise ValueError('Bounded v2 CSV required')
        rows = list(csv.DictReader(io.StringIO(scenario['csv']), strict=True))
        if not 21 <= len(rows) <= 1000 or len({(row['source_event_id'], row['source_revision']) for row in rows}) != len(rows): raise ValueError('At least21 distinct browser v2 rows required')
        for row in rows:
            if row['source_item_id'] != scenario['sourceItemId'] or row['unit'] != scenario['sourceUnit'] or row['source_item_kind'] != 'catalog_item' or not start <= f.binding.timestamp(row['occurred_at']) < end: raise ValueError('V2 rows must bind exact first interval/item/unit')
    elif criterion == 'C6': place_name(scenario['roomName'], 80); text(scenario['reason'], 1, 400)
    elif criterion == 'C8': text(scenario['search'], 1, 200); text(scenario['sourceRef'], 1, 390)
    elif criterion == 'C9':
        if len(scenario['csv'].encode()) > 65536 or not 3 <= len(scenario['rows']) <= 100: raise ValueError('Bounded delivery fixture required')
        for row in scenario['rows']:
            for field in ('planned', 'arrived', 'accepted', 'excluded', 'ordinal'):
                if type(row[field]) is not int or row[field] < 0: raise ValueError('Whole reviewed delivery quantities required')
            if row['arrived'] != row['accepted'] + row['excluded'] or row['disposition'] not in ('delivery_difference', 'damage', 'substitution', 'excluded'): raise ValueError('Complete explicit delivery disposition required')
            text(row['search'], 1, 200); text(row['reason'], 1, 400); f.identifier(row['packageId'])
    elif criterion == 'C10':
        if type(scenario['minimumEligible']) is not int or not 251 <= scenario['minimumEligible'] <= 20000: raise ValueError('Actual251plus browser targets required')


def project(purpose, criterion, matrix, observed, registry):
    k.exact(observed, ('scope', 'role', 'longLabel', 'scenario', 'requests', 'packageId', 'approvalId', 'wineId'))
    scope = observed['scope']; k.exact(scope, ('actorUserId', 'actorId', 'tenantId', 'venueId'))
    for identifier in list(scope.values()) + [observed[x] for x in ('packageId', 'approvalId', 'wineId')]: f.identifier(identifier)
    expected_role = 'pos_only' if criterion == 'C4' else 'cost' if criterion == 'C8' else 'permitted'
    if observed['role'] != expected_role or scope['actorUserId'] != registry['roles'][expected_role]['actorUserId'] or scope['actorId'] != registry['roles'][expected_role]['actorId'] or scope['tenantId'] != registry['tenantId']: raise ValueError('Registry real actor/scope mismatch')
    if not isinstance(observed['requests'], list) or not isinstance(observed['scenario'], dict): raise ValueError('Complete typed inputs required')
    scenario = observed['scenario']
    if criterion == 'C9':
        k.exact(scenario, ('rows',)); rows = scenario['rows']
        if not isinstance(rows, list) or len(rows) != 3: raise ValueError('Complete three-row delivery required')
        stream = io.StringIO(newline=''); writer = csv.writer(stream, lineterminator='\n'); writer.writerow(('product', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'note', 'source_ref'))
        for row in rows:
            k.exact(row, ('ordinal', 'search', 'packageId', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'reason', 'operationKey', 'sourceRef'))
            f.identifier(row['operationKey']); f.identifier(row['packageId']); writer.writerow((row['search'], row['planned'], row['arrived'], row['accepted'], row['excluded'], row['disposition'], row['reason'], row['sourceRef']))
        if purpose == 'browser': scenario = {'csv': stream.getvalue(), 'rows': [{**{key: row[key] for key in ('search', 'packageId', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'reason')}, 'ordinal': row['ordinal'] + 1} for row in rows]}
        else: scenario = {'venueId': scope['venueId'], 'deliveryRows': [{key: row[key] for key in ('operationKey', 'sourceRef', 'planned', 'arrived', 'accepted', 'excluded', 'disposition', 'reason')} for row in rows]}
    if purpose == 'browser':
        if not isinstance(observed['longLabel'], str) or not 80 <= len(observed['longLabel']) <= 200: raise ValueError('Actual long catalog identity required')
        expected = {'C1': (), 'C2': (), 'C3': ('bottleId', 'undoEventId'), 'C4': ('fileName', 'csv', 'rows'), 'C5': ('sourceItemId', 'sourceUnit', 'packageId', 'effectiveFrom', 'nextEffectiveFrom', 'numerator', 'denominator', 'evidence', 'fileName', 'csv'), 'C6': ('rootId', 'bottleId', 'sourceId', 'roomName', 'reason'), 'C7': (), 'C8': ('search', 'sourceRef'), 'C9': ('csv', 'rows'), 'C10': ('sameLotId', 'minimumEligible')}[criterion]
        k.exact(scenario, expected)
        browser_values(criterion, scenario)
        return {'scope': scope, 'role': expected_role, 'longLabel': observed['longLabel'], 'scenario': scenario}
    if criterion != 'C9' and criterion != 'C10': scenario = {}
    if criterion == 'C6':
        for request in observed['requests']:
            if request.get('command', {}).get('kind') == 'create': place_name(request['command']['name'])
    value = {**scenario, 'writes': [{'role': expected_role, 'request': request} for request in observed['requests']]}
    auth.validate_scenario(criterion, value, registry, f.identifier)
    return value


def prepared_sql(state, *, include_common=True, marker=True):
    prepared = f.required(state['registry']['criteria']['C8']['prepared_fixture'], ('actorUserId', 'actorId', 'tenantId', 'venueId', 'operationKey', 'privateRecordId', 'privateRevision', 'canonicalSubmission'))
    for key in ('actorUserId', 'actorId', 'tenantId', 'venueId', 'operationKey', 'privateRecordId'): f.identifier(prepared[key])
    if type(prepared['privateRevision']) is not int or prepared['privateRevision'] < 1: raise ValueError('Exact prepared revision required')
    common = f.fixture_common(state['registry'], 'permitted')
    body = r"""
if p->>'actorUserId' is distinct from c->'roles'->'cost'->>'actorUserId' or p->>'actorId' is distinct from c->'roles'->'cost'->>'actorId'
 or p->>'tenantId' is distinct from c->>'tenantId' or p->>'venueId' is distinct from c->'venues'->>'cost_prepared'
 or p->'canonicalSubmission'->>'operationKey' is distinct from p->>'operationKey' or p->'canonicalSubmission'->>'expectedActorUserId' is distinct from p->>'actorUserId'
 then raise exception 'REGISTRY_C8_PREPARED_SCOPE_REQUIRED';end if;
if not exists(select 1 from public.pilot_receiving_cost_drafts d where d.id=(p->>'privateRecordId')::uuid and d.actor_id=(p->>'actorId')::uuid
 and d.owner_tenant_id=(p->>'tenantId')::uuid and d.venue_id=(p->>'venueId')::uuid and d.state='prepared' and d.revision=(p->>'privateRevision')::integer
 and d.submission=p->'canonicalSubmission' and d.draft->'scope'->>'actorUserId'=p->>'actorUserId'
 and d.draft->'scope'->>'businessId'=p->>'tenantId' and d.draft->'scope'->>'venueId'=p->>'venueId')
 or exists(select 1 from public.stock_operations where owner_tenant_id=(p->>'tenantId')::uuid and operation_key=(p->>'operationKey')::uuid)
 then raise exception 'REGISTRY_C8_PREPARED_CONSUMED_OR_CHANGED';end if;
if not exists(select 1 from public.pilot_catalog_approvals a join public.pilot_packages pkg on pkg.id=a.package_id
 where a.id=(p->'canonicalSubmission'->>'approvalId')::uuid and a.business_id=(p->>'tenantId')::uuid and a.venue_id=(p->>'venueId')::uuid
 and a.package_id=(p->'canonicalSubmission'->>'packageId')::uuid and pkg.volume_ml=(p->'canonicalSubmission'->>'packageVolumeMl')::integer
 and a.withdrawn_at is null and a.effective_from<=current_date and (a.effective_to is null or a.effective_to>=current_date)) then raise exception 'REGISTRY_C8_PREPARED_APPROVAL_STALE';end if;
"""
    prefix = (f.binding.schema_assertions() + '\n' + f.binding.COMMON_ASSERTIONS + '\n') if include_common else ''
    return ('do $registry_prepared$ declare c jsonb:=' + f.binding.sql_json(common) + ';p jsonb:=' + f.binding.sql_json(prepared)
            + ';role_name text;item jsonb;begin\n' + prefix + body + '\nend $registry_prepared$;\n' + (f.result_sql({'validated': True}) if marker else ''))


def publication_sql(state, observations):
    expected = {label(*key) for key in keys()}
    if not isinstance(observations, dict) or set(observations) != expected: raise ValueError('All retained cases required before publication')
    common = f.fixture_common(state['registry'], 'permitted')
    parts = ['set local transaction_read_only=on;\n', f.protocol.validation(f.binding, common), prepared_sql(state, include_common=False, marker=False)]
    for purpose, criterion, matrix in keys():
        observed = observations[label(purpose, criterion, matrix)]
        project(purpose, criterion, matrix, observed, state['registry'])
        parts.append(check_sql(state, observed, purpose, criterion, matrix, include_common=False, marker=False))
    body = ''.join(parts) + f.result_sql({'validated': True})
    if len(body.encode()) > 1024 * 1024: raise ValueError('Complete publication validation exceeds owned SQL bound')
    return body


def publish_outputs(driver, state, observations, envelope, browsers, http,*,scope=None,producer=None,producer_challenge=None):
    if driver.sql(publication_sql(state, observations)) != {'validated': True}: raise ValueError('Final retained case rows or C8 prepared review changed')
    driver.guard()
    values={'browser':{**envelope,'cases':browsers},'auth':{**envelope,'criteria':http}}
    publication=None
    if scope is not None:
        import producer_record as provenance
        import admission_evidence
        types.schema().validate_scope(scope,purpose='fixture')
        if provenance.reference(producer,suffix='before.json')!=producer_challenge:raise ValueError('Producer challenge mismatch')
        digests={key:provenance.p.digest(provenance.p.canonical(value)) for key,value in values.items()}
        admitted=admission_evidence.publish(scope,digests,criterion='REGISTRY',challenge=producer_challenge)
        values={key:dict(version=2,kind=admission_evidence.REGISTRY,registry=value,admission=admitted,producer=producer) for key,value in values.items()}
        publication=dict(admission=admitted,outputs={})
    for key,name in (('browser','browser-fixtures.json'),('auth','auth-http-fixtures.json')):
        target=f.p.WORK/name
        if publication is None:save(target,values[key])
        else:
            raw=provenance.registry_bytes(values[key]);_save_raw(target,raw)
            publication['outputs'][key]={'path':str(target),'sha256':hashlib.sha256(raw).hexdigest()}
    return publication


def produce(driver,scope=None,*,producer=None,producer_challenge=None):
    if scope is not None:
        import admission_evidence as evidence
        types.schema().validate_scope(scope,purpose='fixture');scope.guard_metadata()
        scope.bind_run(evidence.run_binding(purpose='fixture',criterion='REGISTRY',challenge=producer_challenge))
    state = driver.read_state()
    if state.get('phase') != 'ready': raise ValueError('Ready baseline required')
    f.validate_registry(state['registry'], state); k.read(f.case_api(), driver, state)
    source = types.source(); binding, manifest = (types.admission(source,driver.guard()) if scope is None
        else types.admission(source,driver.guard(),scope,phase='before'))
    if hashlib.sha256(types.catalog(driver.guard())).hexdigest() != binding['schema_sha256']: raise ValueError('Actual registry schema mismatch')
    targets = [journal_path(), f.p.WORK / 'browser-fixtures.json', f.p.WORK / 'auth-http-fixtures.json']
    if any(path.exists() or path.is_symlink() for path in targets): raise ValueError('Registry namespace already attempted; no implicit retry')
    dependencies = sources(); base = f.p.private(f.STATE)
    journal = {'version': 1, 'project': f.p.PROJECT, 'source': source, 'identities': manifest['identities'], 'runId': state['runId'], 'baseSha256': hashlib.sha256(base).hexdigest(), 'sourceDependencies': dependencies, 'phase': 'started', 'pending': None, 'observations': {}}
    if scope is not None:
        import producer_record
        if producer_record.reference(producer,suffix='before.json')!=producer_challenge:raise ValueError('Producer authority mismatch')
        journal.update(version=2,producer=producer,producer_challenge=producer_challenge)
    previous = save(targets[0], journal)
    if driver.sql('set local transaction_read_only=on;\n' + prepared_sql(state)) != {'validated': True}: raise ValueError('Initial C8 prepared review unavailable')
    browsers = {criterion: {} for criterion in CRITERIA}; http = {}
    for purpose, criterion, matrix in keys():
        driver.guard()
        if scope is not None:scope.guard_metadata()
        if sources() != dependencies or f.p.private(f.STATE) != base: raise ValueError('Producer source/baseline changed')
        name = label(purpose, criterion, matrix); journal['pending'] = name; previous = save(targets[0], journal, previous)
        observed = driver.sql(seed_sql(state, purpose, criterion, matrix))
        projected = project(purpose, criterion, matrix, observed, state['registry'])
        if driver.sql(check_sql(state, observed, purpose, criterion, matrix)) != {'validated': True}: raise ValueError('Actual case validation missing')
        journal['observations'][name] = observed; journal['pending'] = None; previous = save(targets[0], journal, previous)
        if purpose == 'browser': browsers[criterion][matrix] = projected
        else: http[criterion] = projected
    # C8 uses the actual prepared record and absent operation from base setup.
    prepared = state['registry']['criteria']['C8']['prepared_fixture']
    request = {**prepared['canonicalSubmission'], 'costRecord': {'id': prepared['privateRecordId'], 'revision': prepared['privateRevision']}}
    http['C8'] = {'writes': [{'role': 'cost', 'request': request}]}; auth.validate_scenario('C8', http['C8'], state['registry'], f.identifier)
    # Validate all future request inputs before publishing either immutable file.
    for criterion in auth.WRITERS: auth.validate_scenario(criterion, http[criterion], state['registry'], f.identifier)
    mutable_venues = [value['scope']['venueId'] for criterion, cases in browsers.items() if criterion not in ('C1', 'C2', 'C7') for value in cases.values()]
    if len(mutable_venues) != len(set(mutable_venues)): raise ValueError('Browser mutable scopes must be distinct')
    if types.source()!=source or sources()!=dependencies or f.p.private(f.STATE)!=base:raise ValueError('Registry final source/schema/identity drift')
    admitted=types.admission(source,driver.guard()) if scope is None else types.admission(source,driver.guard(),scope,phase='after')
    if admitted[1]!=manifest or hashlib.sha256(types.catalog(driver.guard())).hexdigest()!=binding['schema_sha256']:raise ValueError('Registry final source/schema/identity drift')
    envelope = {'version': 1, 'project': f.p.PROJECT, 'source': source, 'identities': manifest['identities'], 'runId': state['runId']}
    journal['phase'] = 'publishing'; previous = save(targets[0], journal, previous)
    publication=(publish_outputs(driver,state,journal['observations'],envelope,browsers,http) if scope is None
        else publish_outputs(driver,state,journal['observations'],envelope,browsers,http,scope=scope,producer=producer,producer_challenge=producer_challenge))
    driver.guard(); journal['phase'] = 'ready'; save(targets[0], journal, previous)
    if scope is not None:
        return dict(version=2,kind='next-ten-registry-produced',phase='ready',source=source,identities=manifest['identities'],
            producer=producer,producer_challenge=producer_challenge,**publication,browserCases=40,authWriterCriteria=7,criterionProof=False)
    return {'phase': 'ready', 'browserCases': 40, 'authWriterCriteria': 7, 'criterionProof': False}


def _produce_main(scope=None,producer_challenge=None):
    producer=None
    if scope is not None:
        import producer_record
        producer=producer_record.admit_producer(scope,producer_challenge)
    seconds=600 if scope is None else max(.001,scope.deadline-time.monotonic())
    driver=f.Fixture(seconds);driver.guard();previous=signal.getsignal(signal.SIGALRM)
    def deadline(_number,_frame):raise TimeoutError('Registry producer absolute deadline')
    signal.signal(signal.SIGALRM,deadline);signal.alarm(max(1,int(seconds)))
    try:return produce(driver) if scope is None else produce(driver,scope,producer=producer,producer_challenge=producer_challenge)
    finally:
        try:driver.guard()
        finally:signal.alarm(0);signal.signal(signal.SIGALRM,previous)


def main(argv):
    v2=len(argv)==4 and argv[:3]==['produce','--witness-v2','--producer-challenge'] and re.fullmatch(r'[0-9a-f]{32}',argv[3]) is not None
    if argv!=['produce'] and not v2:raise ValueError('Use explicit produce only; v2 requires Root producer challenge; no retry/resume/target override')
    f.p.environment()
    if v2:
        with types.schema().entry_scope(purpose='fixture') as scope:return _produce_main(scope,argv[3])
    with f.p.lease('controller'):return _produce_main()


if __name__ == '__main__':
    try: print(json.dumps(main(sys.argv[1:])))
    except (Exception, KeyboardInterrupt) as error:
        print('Registry creation NOT PROVEN (' + type(error).__name__ + '); preserve private journal', file=sys.stderr); sys.exit(1)
