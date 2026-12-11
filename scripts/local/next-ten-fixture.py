#!/usr/bin/env python3
"""Root-operated owned local synthetic fixtures. Creation/binding is never proof."""
import base64
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import secrets
import signal
import sys
import time
from types import SimpleNamespace
import urllib.error
import urllib.request
import uuid

spec = importlib.util.spec_from_file_location('next_ten_fixture_runtime', Path(__file__).with_name('next-ten-run.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
p = r.p
binding_spec = importlib.util.spec_from_file_location('next_ten_fixture_binding', Path(__file__).parent / 'next-ten/fixture_binding.py')
binding = importlib.util.module_from_spec(binding_spec)
binding_spec.loader.exec_module(binding)
protocol_spec = importlib.util.spec_from_file_location('next_ten_fixture_protocol', Path(__file__).parent / 'next-ten/fixture_protocol.py')
protocol = importlib.util.module_from_spec(protocol_spec)
protocol_spec.loader.exec_module(protocol)
STATE = p.WORK / 'fixture-state.json'
CAPTURES = p.WORK / 'fixture-captures.json'
SEED = Path(__file__).parent / 'next-ten/fixture_seed.sql'
ROLES = ('permitted', 'cost', 'no_grant', 'foreign', 'revoked', 'pos_only')
MAX_BYTES = 512 * 1024
MARKER = 'NEXT_TEN_FIXTURE='
ALLOWED_HTTP = {('GET', '/auth/v1/admin/users?page=1&per_page=1000'), ('POST', '/auth/v1/admin/users'),
                ('POST', '/auth/v1/token?grant_type=password'), ('GET', '/auth/v1/user')}
UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


def encoded(value):
    return json.dumps(value, separators=(',', ':'), sort_keys=True).encode()


def identifier(value):
    if not isinstance(value, str) or not UUID.fullmatch(value):
        raise ValueError('Missing actual UUID fixture identity')
    return value


def private_bounded(path, *, deadline=None):
    p.budget(deadline)
    if path.lstat().st_size > MAX_BYTES:
        raise ValueError('Fixture private file oversized')
    raw = p.private(path,**({} if deadline is None else dict(deadline=deadline)))
    p.budget(deadline)
    if len(raw) > MAX_BYTES:
        raise ValueError('Fixture private file grew beyond bound')
    return raw


def literal(value):
    return "'" + value.replace("'", "''") + "'"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise ValueError('Fixture HTTP redirects are refused')


class Fixture:
    def __init__(self, duration=600, *, deadline=None):
        if not 30 <= duration <= 600:
            raise ValueError('Fixture duration must be 30..600 seconds')
        p.budget(deadline)
        selected = time.monotonic() + duration
        self.deadline = selected if deadline is None else min(selected, deadline)
        p.budget(self.deadline)
        self.binding = None
        self.raw = None

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('Fixture deadline exceeded')
        return remaining

    def guard(self):
        self.remaining()
        if p.PROJECT != 'terroir-next-ten-20261014' or p.API != 'http://127.0.0.1:58621' or p.DB != 'postgresql://postgres:postgres@127.0.0.1:58622/postgres':
            raise ValueError('Fixture exact local profile mismatch')
        p.materialized(deadline=self.deadline)
        state = r.owned(deadline=self.deadline)
        value = hashlib.sha256(encoded(state['identities'])).hexdigest()
        if self.binding is not None and self.binding != value:
            raise ValueError('Fixture ownership identities changed')
        self.binding = value
        self.remaining()
        return state

    def credentials(self):
        self.guard()
        status = json.loads(private_bounded(p.WORK / 'status.json',deadline=self.deadline))
        if status.get('API_URL') != p.API or status.get('DB_URL') != p.DB:
            raise ValueError('Fixture credential target mismatch')
        for key in ('ANON_KEY', 'SERVICE_ROLE_KEY'):
            value = status.get(key)
            if not isinstance(value, str) or not 1 <= len(value) <= 8192 or any(c.isspace() for c in value):
                raise ValueError('Fixture private credential unavailable')
        self.guard()
        return status

    def http(self, method, path, key, body=None, token=None):
        self.guard()
        if (method, path) not in ALLOWED_HTTP:
            raise ValueError('Fixture HTTP path/method refused')
        payload = None if body is None else encoded(body)
        if payload is not None and len(payload) > 16384:
            raise ValueError('Fixture HTTP request oversized')
        headers = {'apikey': key, 'Authorization': 'Bearer ' + (token or key), 'Accept': 'application/json'}
        if payload is not None:
            headers['Content-Type'] = 'application/json'
        request = urllib.request.Request(p.API + path, data=payload, headers=headers, method=method)
        # Do not inherit proxies or permit redirects from this exact loopback origin.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        try:
            with opener.open(request, timeout=min(10, self.remaining())) as response:
                if response.geturl() != p.API + path or response.status not in (200, 201):
                    raise ValueError('Fixture HTTP target/status mismatch')
                raw = response.read(MAX_BYTES + 1)
                if len(raw) > MAX_BYTES:
                    raise ValueError('Fixture HTTP response oversized')
                value = json.loads(raw)
                if not isinstance(value, dict):
                    raise ValueError('Fixture HTTP response is not an object')
                return value
        except urllib.error.HTTPError as error:
            error.close()
            raise RuntimeError('Fixture HTTP refused; body withheld') from None
        finally:
            self.guard()

    def sql(self, sql):
        self.guard()
        if len(sql.encode()) > 1024 * 1024:
            raise ValueError('Fixture SQL oversized')
        # Same already-held controller lease; r.main invokes its guarded SQL path,
        # checks identities again and bounds/reaps its own psql process group.
        output = io.StringIO()
        previous = sys.stdin
        try:
            sys.stdin = io.StringIO(sql)
            with contextlib.redirect_stdout(output):
                r.main('sql', deadline=self.deadline)
        finally:
            sys.stdin = previous
            self.guard()
        raw = output.getvalue()
        if len(raw.encode()) > MAX_BYTES:
            raise ValueError('Fixture SQL response oversized')
        records = [line.strip()[len(MARKER):] for line in raw.splitlines() if line.strip().startswith(MARKER)]
        if len(records) != 1:
            raise ValueError('Fixture SQL actual result missing')
        try:
            result = json.loads(base64.b64decode(records[0], validate=True))
        except (ValueError, json.JSONDecodeError):
            raise ValueError('Fixture SQL actual result invalid') from None
        if not isinstance(result, dict):
            raise ValueError('Fixture SQL result must be an object')
        return result

    def read_state(self):
        self.guard()
        raw = private_bounded(STATE,deadline=self.deadline)
        if len(raw) > MAX_BYTES:
            raise ValueError('Fixture private state oversized')
        value = json.loads(raw)
        if value.get('schema') != 1 or value.get('project') != p.PROJECT or value.get('binding') != self.binding or value.get('api') != p.API or value.get('db') != p.DB:
            raise ValueError('Fixture state target mismatch')
        identifier(value.get('runId'))
        if value.get('sourceDependencies') != source_dependencies(deadline=self.deadline):
            raise ValueError('Fixture reviewed source dependencies changed')
        self.guard()
        self.raw = raw
        return value

    def save(self, value, *, create=False):
        self.guard()
        raw = encoded(value)
        if len(raw) > MAX_BYTES:
            raise ValueError('Fixture private state oversized')
        if create:
            descriptor = os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(descriptor, 'wb') as stream:
                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        else:
            if self.raw is None or p.private(STATE) != self.raw:
                raise ValueError('Fixture state changed; preserve it')
            temporary = STATE.with_name('fixture-state-' + secrets.token_hex(8) + '.new')
            try:
                with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
                    stream.write(raw); stream.flush(); os.fsync(stream.fileno())
                if p.private(STATE) != self.raw:
                    raise ValueError('Fixture state changed before save')
                temporary.replace(STATE)
            finally:
                temporary.unlink(missing_ok=True)
        self.raw = raw
        if p.private(STATE) != raw:
            raise ValueError('Fixture state write not retained')
        self.guard()

    def initialize(self):
        self.guard()
        if STATE.exists() or STATE.is_symlink():
            raise ValueError('Existing fixture state; no implicit retry, reset or user replacement')
        seed = p.regular(SEED).decode()
        # SQL preflight runs before any Auth mutation; the seed repeats it before
        # canonical writes. A failed partial initializer stays private and blocked.
        dependencies = source_dependencies()
        foundation = p.regular(p.ROOT / 'supabase/migrations/0152_scope_foundation.sql').decode()
        result = self.sql(protocol.preflight(binding, foundation, seed) + result_sql({'preflight': True, 'personalProbe': True}))
        if result != {'preflight': True, 'personalProbe': True}:
            raise ValueError('Actual pre-Auth rollback probe result missing')
        if source_dependencies() != dependencies:
            raise ValueError('Fixture reviewed dependencies changed before Auth')
        credentials = self.credentials()
        listed = self.http('GET', '/auth/v1/admin/users?page=1&per_page=1000', credentials['SERVICE_ROLE_KEY'])
        if listed.get('users') != []:
            raise ValueError('Existing local Auth users; no clobber')
        value = {'schema': 1, 'project': p.PROJECT, 'api': p.API, 'db': p.DB, 'binding': self.binding,
                 'runId': str(uuid.uuid4()), 'phase': 'creating_auth', 'users': {}, 'registry': None,
                 'seedSha256': hashlib.sha256(seed.encode()).hexdigest(), 'sourceDependencies': dependencies}
        self.save(value, create=True)
        for role in ROLES:
            email = role.replace('_', '-') + '@' + value['runId'] + '.terroir.test'
            password = secrets.token_urlsafe(32)
            # Persist intent before POST. A lost admin reply never triggers a
            # second user creation or guessed-ID recovery.
            value['users'][role] = {'email': email, 'password': password, 'phase': 'creating'}
            self.save(value)
            created = self.http('POST', '/auth/v1/admin/users', credentials['SERVICE_ROLE_KEY'], {'email': email, 'password': password, 'email_confirm': True})
            user_id = identifier(created.get('id'))
            value['users'][role].update(id=user_id, phase='created'); self.save(value)
            signed = self.http('POST', '/auth/v1/token?grant_type=password', credentials['ANON_KEY'], {'email': email, 'password': password})
            token = signed.get('access_token')
            if not isinstance(token, str) or not 1 <= len(token) <= 16384 or any(c.isspace() for c in token) or signed.get('user', {}).get('id') != user_id:
                raise ValueError('Actual Auth password sign-in failed')
            actual = self.http('GET', '/auth/v1/user', credentials['ANON_KEY'], token=token)
            if actual.get('id') != user_id or actual.get('email') != email:
                raise ValueError('Actual Auth user/token binding failed')
            value['users'][role].update(phase='authenticated', accessToken=token, refreshToken=signed.get('refresh_token'), expiresAt=signed.get('expires_at'), verifiedAt=time.time())
            self.save(value)
        value['phase'] = 'seeding'; self.save(value)
        seed_input = {'runId': value['runId'], 'users': {role: user['id'] for role, user in value['users'].items()}}
        if source_dependencies() != dependencies or hashlib.sha256(p.regular(SEED)).hexdigest() != value['seedSha256']:
            raise ValueError('Fixture reviewed seed changed')
        registry = self.sql("select set_config('terroir.next_ten.seed'," + literal(encoded(seed_input).decode()) + ",false);\n" + seed)
        validate_registry(registry, value)
        value.update(phase='validating', registry=registry); self.save(value)
        # A persisted phase ensures any baseline/attack failure remains blocked;
        # readiness cannot be requested independently or inferred from seed success.
        common = fixture_common(registry, 'permitted')
        result = self.sql(protocol.validation(binding, common) + protocol.attacks(binding, common)
                          + protocol.validation(binding, common) + result_sql({'validated': True}))
        if result != {'validated': True} or source_dependencies() != dependencies:
            raise ValueError('Actual fixture authority validation incomplete or source changed')
        value.update(phase='ready'); self.save(value)
        return {'phase': 'ready', 'project': p.PROJECT, 'users': len(ROLES), 'seeded': True, 'criterionProof': False}


def validate_registry(registry, state):
    if registry.get('schema') != 1 or registry.get('runId') != state['runId']:
        raise ValueError('Actual SQL registry binding missing')
    for key in ('actorId', 'actorUserId', 'tenantId', 'venueId', 'packageId', 'approvalId', 'wineId', 'foreignTenantId', 'foreignVenueId', 'foreignPackageId', 'foreignParentId'):
        identifier(registry.get(key))
    if set(registry.get('roles', {})) != set(ROLES) or not isinstance(registry.get('venues'), dict) or registry['venues'].get('main') != registry['venueId'] or registry['venues'].get('foreign') != registry['foreignVenueId']:
        raise ValueError('Registry exact roles/venues missing')
    if set(registry['venues']) != set(protocol.VENUES) or len(set(registry['venues'].values())) != len(protocol.VENUES):
        raise ValueError('Registry complete distinct fixture venues missing')
    for venue in registry['venues'].values(): identifier(venue)
    stock = required(registry.get('stock'), ['lotId', 'bottleIds', 'zeroLotId', 'zeroBottleId', 'unmaterializedLotId', 'rootId', 'roomIds', 'binIds'])
    for key, item in stock.items():
        if key in ('bottleIds', 'roomIds', 'binIds'):
            if not isinstance(item, list) or len(item) != (6 if key == 'bottleIds' else 2) or len(set(item)) != len(item):
                raise ValueError('Registry exact stock identity list missing')
            for actual in item: identifier(actual)
        elif key in ('lotId', 'zeroLotId', 'zeroBottleId', 'unmaterializedLotId', 'rootId'): identifier(item)
    for role in ROLES:
        row = registry.get('roles', {}).get(role, {})
        if identifier(row.get('actorUserId')) != state['users'][role]['id']:
            raise ValueError('Registry Auth identity mismatch')
        identifier(row.get('actorId'))
        if role != 'no_grant': identifier(row.get('grantId'))
    if len({row['actorUserId'] for row in registry['roles'].values()}) != len(ROLES):
        raise ValueError('Registry roles must be distinct actual accounts')


def required(value, keys):
    if not isinstance(value, dict) or any(value.get(key) is None for key in keys):
        raise ValueError('Required actual criterion fixture missing')
    return value


def validate_specific(criterion, specific, common):
    if 'revokedActorUserId' in specific and specific['revokedActorUserId'] != common['roles']['revoked']['actorUserId']:
        raise ValueError('Criterion revoked account mismatch')
    for key in ('actorUserId', 'actorId', 'tenantId'):
        if key in specific and specific[key] != common[key]:
            raise ValueError('Criterion fixture account/scope mismatch')
    if criterion == 'C1':
        ids = specific['ambiguousObservationIds']
        if not isinstance(ids, list) or len(ids) < 2 or len(set(ids)) != len(ids):
            raise ValueError('Actual ambiguous source revisions missing')
        for item in ids: identifier(item)
    if criterion == 'C5':
        for key in ('manual_pos', 'synthetic_toast', 'synthetic_csv_v1'):
            identifier(specific['nonV2ObservationIds'].get(key))
    if criterion == 'C2':
        for key in ('expectedSealedPackages', 'expectedPreparedSealed', 'expectedOpenBottles', 'expectedRemainingOpenMl'):
            if type(specific[key]) is not int or specific[key] < 0:
                raise ValueError('Actual observed quantity missing')
    if criterion == 'C6' and (type(specific['capacityMl']) is not int or not 50 <= specific['capacityMl'] <= 30000 or type(specific['stateVersion']) is not int or specific['stateVersion'] < 0):
        raise ValueError('Actual sealed prestate missing')
    for key, value in specific.items():
        if key.endswith('Id') or key.endswith('OperationKey'):
            identifier(value)


def validate_cost(cost, common):
    distinct = []
    for name in ('fixture', 'prepared_fixture'):
        value = cost[name]
        for key in ('privateRecordId', 'operationKey', 'tenantId', 'venueId', 'actorUserId', 'actorId'):
            identifier(value.get(key))
        if any(value[key] != common[key] for key in ('actorUserId', 'actorId', 'tenantId')) or value['venueId'] not in common['venues'].values():
            raise ValueError('Private cost fixture account/scope mismatch')
        if type(value['privateRevision']) is not int or value['privateRevision'] < 1:
            raise ValueError('Private cost revision missing')
        submission = required(value['canonicalSubmission'], ['operationKey', 'approvalId', 'packageId', 'packageCount', 'packageVolumeMl', 'sourceRef', 'expectedActorUserId', 'cost'])
        if set(submission) != {'operationKey', 'approvalId', 'packageId', 'packageCount', 'packageVolumeMl', 'sourceRef', 'expectedActorUserId', 'cost'} or not isinstance(submission['cost'], dict) or set(submission['cost']) != {'costMinor', 'currency', 'basis'}:
            raise ValueError('Private cost submission projection invalid')
        identifier(submission['approvalId']); identifier(submission['packageId'])
        if type(submission['packageCount']) is not int or not 1 <= submission['packageCount'] <= 2147483647 or type(submission['packageVolumeMl']) is not int or not 50 <= submission['packageVolumeMl'] <= 30000 or submission['cost']['currency'] not in ('USD', 'EUR', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'KWD', 'BHD'):
            raise ValueError('Private cost quantity/currency invalid')
        if submission['operationKey'] != value['operationKey'] or submission['expectedActorUserId'] != common['actorUserId'] or not isinstance(submission['cost'], dict) or submission['cost'].get('basis') != 'per_package':
            raise ValueError('Actual prepared non-null cost binding missing')
        if not isinstance(submission['cost'].get('costMinor'), str) or not re.fullmatch('0|[1-9][0-9]{0,18}', submission['cost']['costMinor']) or int(submission['cost']['costMinor']) > 9223372036854775807:
            raise ValueError('Actual minor cost missing')
        distinct.append((value['privateRecordId'], value['venueId']))
    identifier(cost['fixture']['receiptId']); identifier(cost['fixture']['qualifyingGrantId'])
    if cost['fixture']['costMinor'] != cost['fixture']['canonicalSubmission']['cost']['costMinor'] or cost['fixture']['currency'] != cost['fixture']['canonicalSubmission']['cost'].get('currency'):
        raise ValueError('Recorded cost binding mismatch')
    for key in ('sqlNull', 'jsonNull', 'reject'):
        value = required(cost['abandon_fixture'][key], ['id', 'venueId', 'revision'])
        identifier(value['id']); identifier(value['venueId'])
        if value['venueId'] not in common['venues'].values() or type(value['revision']) is not int or value['revision'] < 1:
            raise ValueError('Actual abandon fixture missing')
        distinct.append((value['id'], value['venueId']))
    if len({row[0] for row in distinct}) != 5 or len({row[1] for row in distinct}) != 5:
        raise ValueError('Private cost fixtures must be five distinct records/venues')


def capture_sources(captures, criteria=('C7', 'C9')):
    # Content binding is independent of the separately required HTTP/browser provenance.
    bodies = {}
    for criterion in criteria:
        if criterion not in captures: continue
        item = required(captures[criterion], ['sourceReceipt', 'sourceSha256', 'fixture'])
        path = Path(item['sourceReceipt'])
        suffix = '.csv' if criterion == 'C7' else '.json'
        if not path.is_absolute() or path.parent != p.WORK or not re.fullmatch('capture-' + criterion.lower() + r'-[a-z0-9-]{1,80}' + re.escape(suffix), path.name):
            raise ValueError('Capture must be a separate exact owned private capture file')
        if path.lstat().st_size > 16 * 1024 * 1024:
            raise ValueError('Capture file oversized')
        raw = p.private(path)
        if len(raw) > 16 * 1024 * 1024 or hashlib.sha256(raw).hexdigest() != item['sourceSha256']:
            raise ValueError('Actual capture bytes/hash changed')
        bodies[criterion] = raw
    return bodies


def source_dependencies(*, deadline=None):
    p.budget(deadline)
    paths = [Path(__file__), SEED, Path(binding.__file__), Path(protocol.__file__)]
    migrations=[];walking=iter((p.ROOT/'supabase/migrations').glob('*.sql'))
    while True:
        p.budget(deadline)
        try:path=next(walking)
        except StopIteration:break
        if re.match(r'^(015[2-9]|016[0-8])_',path.name):migrations.append(path)
    paths += sorted(migrations)
    paths += list(case_module(**({} if deadline is None else dict(deadline=deadline))).FILES)
    result={}
    for path in paths:
        p.budget(deadline)
        raw=p.regular(path,**({} if deadline is None else dict(deadline=deadline)))
        p.budget(deadline);result[str(path.relative_to(p.ROOT))]=hashlib.sha256(raw).hexdigest()
    p.budget(deadline);return result


def result_sql(value):
    return "select '" + MARKER + "'||replace(encode(convert_to(" + literal(encoded(value).decode()) + ",'UTF8'),'base64'),E'\\n','');\n"


def fixture_common(registry, role):
    common = {key: registry[key] for key in ('schema', 'runId', 'tenantId', 'venueId', 'packageId', 'approvalId', 'wineId', 'foreignTenantId', 'foreignVenueId', 'foreignPackageId', 'foreignParentId')}
    common['roles'] = {name: {key: identifier(row[key]) for key in ('actorUserId', 'actorId', 'grantId') if row.get(key) is not None} for name, row in registry['roles'].items()}
    common['venues'] = {name: identifier(value) for name, value in registry['venues'].items()}
    common['stock'] = {}
    for key in ('lotId', 'bottleIds', 'zeroLotId', 'zeroBottleId', 'unmaterializedLotId', 'rootId', 'roomIds', 'binIds'):
        if key in registry['stock']:
            value = registry['stock'][key]
            common['stock'][key] = [identifier(item) for item in value] if isinstance(value, list) else identifier(value)
    account = registry['roles'][role]
    common.update(actorUserId=account['actorUserId'], actorId=account['actorId'])
    return common


def binding_sql(state, criterion, captures=None, cases=None):
    if state.get('schema') != 1 or state.get('project') != p.PROJECT or state.get('api') != p.API or state.get('db') != p.DB:
        raise ValueError('Fixture state target mismatch')
    if state.get('phase') != 'ready':
        raise ValueError('Fixture initialization incomplete; preserve partial state')
    registry = state['registry']; validate_registry(registry, state)
    if criterion not in ('C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10'):
        raise ValueError('Unknown exact criterion')
    if criterion == 'C10':
        if cases is None: raise ValueError('C10 complete actual scenario registry required; targets-only context refused')
        return case_module().bind(case_api(), state, cases)
    role = 'cost' if criterion == 'C8' else 'pos_only' if criterion == 'C4' else 'permitted'
    account = registry['roles'][role]
    common = fixture_common(registry, role)
    aliases = {'test.next_ten.owned_target': 'reviewed_disposable', 'test.next_ten.fixture': encoded(common).decode(),
               'request.jwt.claims': encoded({'sub': account['actorUserId'], 'role': 'authenticated'}).decode(),
               'request.jwt.claim.sub': account['actorUserId'], 'request.jwt.claim.role': 'authenticated'}
    projected = {}
    cost = {}
    if criterion in ('C1', 'C2', 'C3', 'C4', 'C5', 'C6'):
        specific = registry.get('criteria', {}).get(criterion)
        keys = {'C1': ['saleObservationId', 'voidObservationId', 'refundObservationId', 'ambiguousObservationIds', 'linkedObservationId', 'linkedPourId', 'reversedLinkedObservationId', 'reversedLinkedPourId', 'unmatchedPourId', 'foreignObservationId', 'foreignPourId', 'revokedActorUserId'], 'C2': ['sealedBottleId', 'openBottleId', 'closedBottleId', 'lotId', 'placeId', 'zeroLotId', 'zeroPlaceId', 'expectedSealedPackages', 'expectedPreparedSealed', 'expectedOpenBottles', 'expectedRemainingOpenMl', 'foreignBottleId', 'foreignLotId', 'foreignPlaceId', 'revokedActorUserId'],
                'C3': ['bottleId', 'foreignBottleId', 'personalTenantId', 'personalBottleId', 'originalEventId', 'originalOperationKey', 'reversalEventId', 'restoreMl', 'originalBefore', 'originalAfter', 'foreignActorId'],
                'C4': ['revokedActorUserId', 'nonImportOperationKey'], 'C5': ['nonV2ObservationIds'],
                'C6': ['rootId', 'sourceId', 'destinationId', 'bottleId', 'lotId', 'capacityMl', 'stateVersion', 'foreignParentId'],
                }[criterion]
        required(specific, keys)
        validate_specific(criterion, specific, common)
        projected = {key: specific[key] for key in keys}
        if criterion == 'C5':
            projected['nonV2ObservationIds'] = {key: specific['nonV2ObservationIds'][key] for key in ('manual_pos', 'synthetic_toast', 'synthetic_csv_v1')}
        aliases[f'test.{criterion.lower()}.fixture'] = encoded({**common, **projected}).decode()
        aliases[f'test.{criterion.lower()}.owned_target'] = 'reviewed_disposable'
    elif criterion == 'C8':
        cost = registry.get('criteria', {}).get('C8', {})
        for name, keys in {'fixture': ['privateRecordId', 'privateRevision', 'receiptId', 'operationKey', 'canonicalSubmission', 'qualifyingGrantId', 'costMinor', 'currency'],
                           'prepared_fixture': ['privateRecordId', 'privateRevision', 'canonicalSubmission'],
                           'abandon_fixture': ['sqlNull', 'jsonNull', 'reject']}.items():
            required(cost.get(name), keys)
        validate_cost(cost, common)
        safe_cost = {}
        for name in ('fixture', 'prepared_fixture'):
            fields = ('actorUserId', 'actorId', 'tenantId', 'venueId', 'privateRecordId', 'privateRevision', 'operationKey', 'canonicalSubmission') + (('receiptId', 'qualifyingGrantId', 'costMinor', 'currency') if name == 'fixture' else ())
            safe_cost[name] = {key: cost[name][key] for key in fields}
            aliases['terroir.c8.' + name] = encoded({**common, **safe_cost[name]}).decode()
        safe_cost['abandon_fixture'] = {key: {field: cost['abandon_fixture'][key][field] for field in ('id', 'venueId', 'revision')} for key in ('sqlNull', 'jsonNull', 'reject')}
        aliases['terroir.c8.abandon_fixture'] = encoded({**common, **safe_cost['abandon_fixture']}).decode()
        cost = safe_cost
    else:
        if not isinstance(captures, dict) or captures.get('schema') != 1 or captures.get('project') != p.PROJECT or captures.get('runId') != state['runId']:
            raise ValueError('Actual private criterion capture is missing')
        captured = required(captures.get(criterion), ['fixture', 'sourceSha256', 'sourceReceipt'])
        if not re.fullmatch('[0-9a-f]{64}', captured['sourceSha256']) or not isinstance(captured['sourceReceipt'], str) or not captured['sourceReceipt']:
            raise ValueError('Actual capture provenance missing')
        bodies = capture_sources(captures, (criterion,))
        if criterion == 'C7':
            projected = binding.project_c7(bodies[criterion])
        else:
            projected, capture_actor = binding.project_c9(bodies[criterion])
            if capture_actor != common['actorUserId']:
                raise ValueError('Actual delivery capture actor mismatch')
        if captured['fixture'] != projected:
            raise ValueError('Actual capture projection does not equal the supplied fixture')
        if projected['tenantId'] != registry['tenantId'] or projected['venueId'] != registry['venueId']:
            raise ValueError('Actual capture scope/rows mismatch')
        aliases['terroir.' + criterion.lower() + '.fixture'] = encoded({**common, **projected}).decode()
    # No tokens/passwords are emitted. DO avoids SELECT echoing private fixture
    # values into controller output. These GUCs apply to THIS fresh SQL session.
    statements = ["perform set_config(" + literal(key) + ",convert_from(decode(" + literal(base64.b64encode(value.encode()).decode()) + ",'base64'),'UTF8'),false);" for key, value in aliases.items()]
    declarations = 'declare c jsonb:=' + binding.sql_json(common) + '; f jsonb:=' + binding.sql_json({**common, **projected}) + '; cost jsonb:=' + binding.sql_json(cost) + '; role_name text; item jsonb;'
    output = 'do $next_ten_bind$ ' + declarations + ' begin\n' + binding.assertions(criterion) + '\n' + '\n'.join(statements) + '\nend $next_ten_bind$;\n'
    if len(output.encode()) > 1024 * 1024:
        raise ValueError('Complete fixture SQL exceeds owned controller bound')
    return output


def case_module(*,deadline=None):
    p.budget(deadline)
    path=Path(__file__).parent/'next-ten/fixture_cases.py'
    spec=importlib.util.spec_from_file_location('next_ten_fixture_cases',path)
    module=importlib.util.module_from_spec(spec)
    if deadline is None:spec.loader.exec_module(module)
    else:
        raw=p.regular(path,deadline=deadline);p.budget(deadline)
        exec(compile(raw,str(path),'exec'),module.__dict__)
    p.budget(deadline);return module


def case_api():
    return SimpleNamespace(p=p, STATE=STATE, MAX_BYTES=MAX_BYTES, encoded=encoded, identifier=identifier,
                           private_bounded=private_bounded, literal=literal, validate_registry=validate_registry,
                           fixture_common=fixture_common, binding=binding, protocol=protocol, result_sql=result_sql)


def main(argv):
    if not argv or argv[0] not in ('initialize', 'extend-cases', 'emit-input', 'bind') or len(argv) != (2 if argv[0] == 'bind' else 1):
        raise ValueError('Use initialize, extend-cases, emit-input, or bind Cn only')
    p.environment()
    with p.lease('controller'):
        driver = Fixture(); driver.guard()
        if argv[0] == 'initialize':
            print(json.dumps(driver.initialize()))
        else:
            state = driver.read_state()
            if argv[0] == 'extend-cases':
                print(json.dumps(case_module().extend(case_api(), driver, state)))
            elif argv[0] == 'emit-input':
                if state.get('phase') != 'ready': raise ValueError('Fixture incomplete')
                validate_registry(state['registry'], state)
                roles = {name: {key: identifier(row[key]) for key in ('actorUserId', 'actorId', 'grantId') if row.get(key) is not None} for name, row in state['registry']['roles'].items()}
                print(json.dumps({'schema': 1, 'project': p.PROJECT, 'runId': state['runId'], 'roles': roles, 'venues': {name: identifier(value) for name, value in state['registry']['venues'].items()}, 'criterionProof': False}))
            else:
                captures = None
                if argv[1] in ('C7', 'C9'):
                    captures = json.loads(private_bounded(CAPTURES))
                cases = case_module().read(case_api(), driver, state) if argv[1] == 'C10' else None
                output = binding_sql(state, argv[1], captures, cases)
                driver.guard(); sys.stdout.write(output)
        driver.guard()


if __name__ == '__main__':
    def timed_out(_signal, _frame):
        raise TimeoutError('Fixture total deadline exceeded')
    signal.signal(signal.SIGALRM, timed_out)
    signal.alarm(600)
    try:
        main(sys.argv[1:])
    except Exception as error:
        print('Fixture action refused (' + type(error).__name__ + '); private output withheld', file=sys.stderr)
        sys.exit(1)
    finally:
        signal.alarm(0)
