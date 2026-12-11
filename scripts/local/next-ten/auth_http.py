"""Root-executed real local Auth/application/PostgREST observations; never mocks."""
import argparse
import base64
from collections import Counter
import contextlib
from datetime import datetime
import http.cookiejar
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import signal
import sys
import time
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


HERE = Path(__file__).resolve().parent
# Reuse admission/catalog primitives only; no generation method is invoked.
types = load('next_ten_http_admission', HERE.parent / 'next-ten-types.py')
r, p, c = types.r, types.p, types.c
a = load('next_ten_http_assertions', HERE / 'auth_http_assertions.py')
sql = load('next_ten_http_sql', HERE / 'auth_http_sql.py')
e = load('next_ten_http_evidence', HERE / 'auth_http_evidence.py')
errors = load('next_ten_http_errors', HERE / 'auth_http_error_schema.py')
f = load('next_ten_http_fixture', HERE.parent / 'next-ten-fixture.py')
STATE = p.WORK / 'fixture-state.json'
SCENARIOS = p.WORK / 'auth-http-fixtures.json'
LIMIT, SECONDS = 16 * 1024 * 1024, 180
RPCS = {'pilot_commit_physical_service', 'pilot_commit_pos_import', 'pilot_commit_pos_mapping',
        'pilot_commit_venue_place', 'pilot_begin_count', 'pilot_commit_receipt', 'pilot_commit_prepared_receiving_cost'}
APP_METHODS = {('GET', x) for x in a.READS.values()} | {('POST', x) for paths in a.WRITERS.values() for x in paths} | {('POST', '/api/pilot/session'), ('GET', '/api/pilot/receiving/cost-permission')} | {('POST', '/api/pilot/service'), ('GET', '/api/pilot/pos/import'), ('GET', '/api/pilot/receiving/cost-draft')}


def encoded(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def read_json(raw):
    return e.loads(raw)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def target(origin, method, path):
    url = urllib.parse.urlsplit(path)
    a.check(not url.scheme and not url.netloc and not url.fragment and path.startswith('/') and '\\' not in path and not any(ord(x) < 32 for x in path), 'unsafe HTTP path')
    if origin == c.APP:
        a.check((method, url.path) in APP_METHODS, 'unregistered app method/path')
    else:
        a.check(origin == c.API and ((method, path) == ('GET', '/auth/v1/user') or method == 'POST' and url.path.startswith('/rest/v1/rpc/') and url.path.removeprefix('/rest/v1/rpc/') in RPCS and not url.query), 'unregistered local API request')
    return origin + path


def changed_request(criterion, request, registry):
    value = read_json(encoded(request))
    def different(text): return ('Y' if text.startswith('X') else 'X') + text[1:]
    if criterion in ('C8', 'C9'): value['sourceRef'] = different(value['sourceRef'])
    else:
        command = value['command']
        if criterion == 'C3': command['restoreMl'] += 1
        elif criterion in ('C4', 'C5') and command['kind'] == 'import': command['fileName'] = different(command['fileName'])
        elif criterion == 'C5': command['evidence'] = different(command['evidence'])
        elif criterion == 'C6':
            field = 'name' if command['kind'] == 'create' else 'reason'; command[field] = different(command[field])
        elif criterion == 'C10':
            if len(command['bottleIds']) + len(command['lotLocations']) > 1:
                command['bottleIds' if command['bottleIds'] else 'lotLocations'].pop()
            else:
                for lot in (registry['stock']['unmaterializedLotId'], registry['stock']['lotId']):
                    pair = {'lotId': lot, 'custodyLocationId': registry['stock']['rootId']}
                    if pair not in command['lotLocations']:
                        command['lotLocations'].append(pair); break
    a.check(value != request, 'changed-payload scenario did not change')
    return value


@contextlib.contextmanager
def absolute_http(seconds):
    """Own one main-thread timer across connect, headers and all body reads.

    SIGALRM interrupts blocking socket reads, unlike inactivity timeouts. urllib
    closes its connection if header acquisition raises; Run closes every returned
    response in finally. No timer, worker thread, process or credential argv leaks.
    """
    a.check(threading.current_thread() is threading.main_thread(), 'HTTP deadline requires main thread')
    a.check(0 < seconds <= 8 and signal.getitimer(signal.ITIMER_REAL) == (0.0,0.0), 'HTTP timer ownership unavailable')
    previous=signal.getsignal(signal.SIGALRM)
    def expired(_signal,_frame):raise TimeoutError('absolute HTTP deadline exceeded')
    signal.signal(signal.SIGALRM,expired)
    try:
        signal.setitimer(signal.ITIMER_REAL,seconds)
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL,0)
        signal.signal(signal.SIGALRM,previous)


def evidence_body(path,body):
    if urllib.parse.urlsplit(path).path=='/api/pilot/session' and isinstance(body,dict):
        return {key:('[REDACTED]' if key=='password' else value) for key,value in body.items()}
    return body


def evidence_headers(headers):
    result=[]
    for key,value in headers.items():
        if key.lower()=='set-cookie':
            first,*attributes=value.split(';');name,separator,_secret=first.partition('=')
            a.check(separator and re.fullmatch(r'[!#$%&*+.^_`|~0-9A-Za-z-]+',name.strip()),'invalid session cookie header')
            value=name.strip()+'=[REDACTED]'+''.join(';'+item for item in attributes)
        elif e.sensitive(key):
            value='[REDACTED]'
        result.append([key,value])
    return result


def redact_capture(raw,secrets):
    return e.prepare(raw,secrets).raw


class Run:
    def __init__(self, criterion, challenge, *, scope=None):
        a.check(criterion in a.READS and re.fullmatch('[0-9a-f]{32}', challenge), 'invalid criterion/challenge')
        self.criterion, self.challenge = criterion, challenge
        self.deadline = time.monotonic() + SECONDS
        self.scope=scope
        if scope is not None:
            types.schema().validate_scope(scope,purpose='auth')
            import admission_evidence as evidence
            scope.bind_run(evidence.run_binding(purpose='auth',criterion=criterion,challenge=challenge))
            self.deadline=min(self.deadline,scope.deadline)
        self.checks, self.requests, self.artifacts = Counter(), [], []
        self.directory = self.state = self.bound_source = self.fixture_raw = self.scenario_raw = None
        self.jars = {role: http.cookiejar.CookieJar() for role in a.ROLES}

    def remaining(self):
        result = self.deadline - time.monotonic(); a.check(result > 0, 'HTTP harness total deadline')
        return result

    def guard(self):
        self.remaining(); p.validate()
        if self.scope is not None:self.scope.guard_metadata()
        a.check(p.API == c.API == 'http://127.0.0.1:58621' and c.APP == p.APP == 'http://127.0.0.1:3130' and p.DB == 'postgresql://postgres:postgres@127.0.0.1:58622/postgres', 'wrong fixed target')
        state = r.owned()
        if self.state is not None: a.check(a.equal(state,self.state), 'HTTP ownership changed')
        self.remaining()
        return state

    def capture(self, label, raw, *, kind="json", complete=True):
        a.check(len(raw)<=LIMIT,'unsafe capture size')
        status=getattr(self,'status',{})
        secrets=[status.get(key) for key in ('ANON_KEY','SERVICE_ROLE_KEY','JWT_SECRET','SECRET_KEY_BASE')]
        for user in getattr(self,'fixture',{}).get('users',{}).values():
            secrets.extend(user.get(key) for key in ('password','accessToken','refreshToken'))
        evidence=e.prepare(raw,secrets,kind=kind,complete=complete)
        return self.persist(label,evidence)

    def persist(self,label,evidence):
        a.check(e.validated(evidence),"sanitized evidence required")
        raw=evidence.raw
        a.check(len(raw) <= LIMIT and re.fullmatch('[a-z0-9.-]+', label), 'unsafe capture')
        name = f'{len(self.artifacts):04d}-{label}.private'
        path = self.directory / name
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as out:
            out.write(raw); out.flush(); os.fsync(out.fileno())
        a.check(c.regular(path, c.GOAL, True) == raw, 'private capture changed')
        self.artifacts.append({'path': str(path), 'bytes': len(raw), 'sha256': c.digest(raw), 'credentialPolicy':evidence.status,'representation':evidence.representation,'complete':evidence.complete})
        return path

    def assert_case(self, case, condition):
        a.check(condition, case); self.checks[case] += 1

    def owner_read(self, expression):
        self.guard(); query = sql.wrap(expression); self.capture('owner-query', query.encode(),kind='text')
        stdout, previous = io.StringIO(), sys.stdin
        try:
            sys.stdin = io.StringIO(query)
            with contextlib.redirect_stdout(stdout): r.main('sql')
        finally: sys.stdin = previous
        raw = stdout.getvalue().encode()
        try:value=e.sql_envelope(raw)
        except ValueError:
            self.persist('owner-readback',e.withheld('sql_envelope_refused',len(raw),True,'sql-envelope'));raise AssertionError('owner readback refused') from None
        self.capture('owner-readback',encoded(value))
        a.check(self.artifacts[-1]['credentialPolicy']=='sanitized','owner evidence sanitization refused')
        self.guard()
        return value['value']

    def http(self, case, origin, method, path, *, role=None, body=None, rpc=False):
        self.guard(); url = target(origin, method, path)
        headers = {'Accept': 'application/json', 'Origin': c.APP}
        if origin == c.API:
            headers['apikey'] = self.status['ANON_KEY']
            headers['Authorization'] = 'Bearer ' + (self.fixture['users'][role]['accessToken'] if role else self.status['ANON_KEY'])
        payload = None if body is None else encoded(body)
        a.check(payload is None or len(payload) <= 3 * 1024 * 1024, 'HTTP request oversized')
        if payload is not None: headers['Content-Type'] = 'application/json'
        self.capture('http-request', encoded({'origin': origin, 'method': method, 'path': path, 'body': evidence_body(path,body)}))
        a.check(self.artifacts[-1]['credentialPolicy']=='sanitized','request evidence sanitization refused')
        handlers = [urllib.request.ProxyHandler({}), NoRedirect()]
        if origin == c.APP and role: handlers.append(urllib.request.HTTPCookieProcessor(self.jars[role]))
        opener = urllib.request.build_opener(*handlers)
        request = urllib.request.Request(url, data=payload, method=method, headers=headers)
        response, parts, body_saved = None, [], False
        observation = None
        with absolute_http(min(8,self.remaining())):
            try:
                try: response = opener.open(request, timeout=min(8, self.remaining()))
                except urllib.error.HTTPError as error: response = error
                a.check(response.geturl() == url, 'HTTP origin changed')
                code = response.status
                self.capture('http-response-headers', encoded(evidence_headers(response.headers)))
                a.check(self.artifacts[-1]['credentialPolicy']=='sanitized','header evidence sanitization refused')
                observation = {'case': case, 'method': method, 'path': path, 'status': code, 'origin': origin, 'bodyComplete': False}
                self.requests.append(observation)
                # Read in bounded chunks; socket timeout alone is not a total-body deadline.
                size = 0
                while True:
                    self.remaining(); part = response.read(min(65536, LIMIT + 1 - size))
                    if not part: break
                    parts.append(part); size += len(part); a.check(size <= LIMIT, 'HTTP body oversized')
                raw = b''.join(parts)
                observation['bodyComplete'] = True
                if code != 200:
                    try:errors.validate(origin,method,path,code,read_json(raw))
                    except (AssertionError,ValueError,TypeError,KeyError):
                        body_saved = True
                        self.persist('http-error-refused',e.withheld('http_error_schema_refused',len(raw),True,'json'))
                        raise AssertionError('unsafe or unexpected HTTP error response') from None
                kind='session' if code==200 and urllib.parse.urlsplit(path).path=='/api/pilot/session' else 'auth-user' if urllib.parse.urlsplit(path).path=='/auth/v1/user' else 'csv' if urllib.parse.urlsplit(path).path=='/api/pilot/stock/export' and code==200 else 'json'
                self.capture('http-response-body', raw,kind=kind); body_saved = True
                observation['bodyComplete'] = True
                a.check(self.artifacts[-1]['credentialPolicy']=='sanitized','response evidence sanitization refused')
                a.check(not 300 <= code < 400, 'HTTP redirects refused')
                if origin == c.APP:
                    tokens = {x.strip().lower() for x in response.headers.get('Cache-Control', '').split(',')}
                    a.check('no-store' in tokens and 'public' not in tokens, 'app response caching unsafe')
                return code, raw
            finally:
                if response is not None:
                    try:
                        if not body_saved and observation is not None:
                            observed = b''.join(parts); observation['bytesObserved'] = len(observed)
                            self.capture('http-response-incomplete',observed[:LIMIT],complete=False)
                    finally: response.close()
                self.guard()

    def prepare(self):
        self.state = self.guard(); self.bound_source = types.source()
        self.binding, self.manifest = (types.admission(self.bound_source,self.state) if self.scope is None
            else types.admission(self.bound_source,self.state,self.scope,phase='before'))
        a.check(c.digest(types.catalog(self.state)) == self.binding['schema_sha256'], 'HTTP schema binding drift')
        attempts = c.GOAL / 'attempts'; a.check(attempts.is_dir() and not attempts.is_symlink(), 'missing private attempts')
        self.directory = attempts / ('auth-http-' + self.criterion + '-' + self.challenge + '-' + uuid.uuid4().hex)
        self.directory.mkdir(mode=0o700)
        self.fixture_raw = c.regular(STATE, p.WORK, True, limit=512 * 1024); self.fixture = read_json(self.fixture_raw)
        v = self.fixture
        a.exact(v, ('schema', 'project', 'api', 'db', 'binding', 'runId', 'phase', 'users', 'registry', 'seedSha256', 'sourceDependencies'))
        a.check(v['seedSha256'] == c.digest(p.regular(f.SEED)), 'actual seed source changed since initialization')
        a.check(a.equal(v['sourceDependencies'],f.source_dependencies()), 'actual fixture source dependencies changed since initialization')
        a.check(a.equal(v.get('schema'),1) and v.get('project') == p.PROJECT and v.get('phase') == 'ready' and v.get('api') == c.API and v.get('db') == p.DB and v.get('binding') == c.digest(f.encoded(self.state['identities'])), 'actual fixture target/phase mismatch')
        f.validate_registry(v['registry'], v); self.registry = v['registry']
        a.check(set(v['users']) == set(a.ROLES), 'six actual Auth roles required')
        for role, user in v['users'].items():
            a.exact(user, ('email', 'password', 'phase', 'id', 'accessToken', 'refreshToken', 'expiresAt', 'verifiedAt'))
            a.check(user['phase'] == 'authenticated' and user['id'] == self.registry['roles'][role]['actorUserId'] and user['email'] == role.replace('_', '-') + '@' + v['runId'] + '.terroir.test', 'actual password-session identity mismatch')
            for key, limit in [('accessToken', 16384), ('password', 1024)]: a.check(isinstance(user[key], str) and 0 < len(user[key]) <= limit and not any(ord(x) < 32 for x in user[key]), 'actual session secret unavailable')
        self.status = read_json(c.regular(p.WORK / 'status.json', p.WORK, True, limit=512 * 1024))
        a.check(self.status['API_URL'] == c.API and self.status['DB_URL'] == p.DB, 'private status target drift')
        for key in ('ANON_KEY', 'SERVICE_ROLE_KEY'): a.check(isinstance(self.status[key], str) and 0 < len(self.status[key]) <= 8192 and not any(x.isspace() for x in self.status[key]), 'owned local credentials missing')
        a.check(self.status['ANON_KEY'] != self.status['SERVICE_ROLE_KEY'], 'public and service credentials cannot be the same')
        self.scenario = None
        if self.criterion in a.WRITERS:
            self.scenario_raw = c.regular(SCENARIOS, p.WORK, True, limit=4 * 1024 * 1024)
            fixture = read_json(self.scenario_raw)
            a.exact(fixture, ('version', 'project', 'source', 'identities', 'runId', 'criteria'))
            a.check(a.equal(fixture['version'],1) and fixture['project'] == p.PROJECT and fixture['source'] == self.bound_source and a.equal(fixture['identities'],self.state['identities']) and fixture['runId'] == v['runId'], 'reviewed HTTP scenario source/target drift')
            self.scenario = fixture['criteria'].get(self.criterion)
        self.writes = a.validate_scenario(self.criterion, self.scenario, self.registry, f.identifier)
        if self.criterion == 'C10':
            for request in [x['request'] for x in self.writes] + self.scenario['negativeSelectors']:
                observed = self.owner_read(sql.selector(request['command'], request['scope']))
                expected = request['command']
                a.check(a.equal(observed['bottleIds'],sorted(expected['bottleIds'])) and a.equal(observed['lotLocations'],sorted(expected['lotLocations'], key=lambda p: (p['lotId'], p['custodyLocationId']))), 'C10 real complete selector fixture identities/prestates missing')
        revoked = self.owner_read(sql.grant(self.registry, 'revoked'))
        a.check(revoked['revoked_at'] is not None and revoked['revoked_by_actor_id'] == self.registry['roles']['permitted']['actorId'] and self.fixture['users']['revoked']['verifiedAt'] <= datetime.fromisoformat(revoked['revoked_at'].replace('Z', '+00:00')).timestamp(), 'real owner SQL revocation must follow the retained Auth session')
        self.revocation = {'grantId': revoked['id'], 'revokedAt': revoked['revoked_at'], 'sessionVerifiedAt': self.fixture['users']['revoked']['verifiedAt']}

    def signin(self):
        for role in a.ROLES:
            user = self.fixture['users'][role]
            code, raw = self.http('actual_auth_user', c.API, 'GET', '/auth/v1/user', role=role)
            actual = read_json(raw); self.assert_case('real_auth_sessions', code == 200 and actual.get('id') == user['id'] and actual.get('email') == user['email'])
            code, raw = self.http('app_password_session', c.APP, 'POST', '/api/pilot/session', role=role, body={'email': user['email'], 'password': user['password']})
            self.assert_case('real_auth_sessions', code == 200 and a.w.t.typed_json_equal(a.reads.session(read_json(raw)),{'authenticated': True}) and any(cookie.name.startswith('sb-' + p.PROJECT + '-auth-token') for cookie in self.jars[role]))

    def query(self, base, *, venue=None, additions=None):
        params = {'businessId': self.registry['tenantId'], 'venueId': venue or self.registry['venueId']}; params.update(additions or {})
        return base + '?' + urllib.parse.urlencode(params)

    def reads(self):
        criterion, reg = self.criterion, self.registry
        role = 'cost' if criterion == 'C8' else 'pos_only' if criterion == 'C4' else 'permitted'
        additions = {'bottleId': reg['criteria']['C3']['bottleId']} if criterion == 'C3' else {'id': reg['criteria']['C8']['fixture']['privateRecordId']} if criterion == 'C8' else {}
        path = self.query(a.READS[criterion], venue=reg['criteria']['C8']['fixture']['venueId'] if criterion == 'C8' else None, additions=additions)
        first = None
        for index in range(2):
            code, raw = self.http('permitted_scope', c.APP, 'GET', path, role=role)
            self.assert_case('permitted_scope', code == 200)
            value = a.read_projection(criterion, raw if criterion == 'C7' else read_json(raw), reg, role, f.binding.project_c7)
            if index: self.assert_case('read_reload', a.w.t.typed_json_equal(value,first))
            first = value
        for case, denied in [('anonymous_denied', None), ('foreign_denied', 'foreign'), ('revoked_denied', 'revoked'), ('no_grant_denied', 'no_grant')]:
            code, _ = self.http(case, c.APP, 'GET', path, role=denied); self.assert_case(case, code in (401, 403))
        # Real separate same-venue cost capability and POS-only account, not a claim in a fixture.
        for role in ('permitted', 'pos_only', 'cost'):
            code, raw = self.http('capability_matrix', c.APP, 'GET', self.query('/api/pilot/receiving/cost-permission'), role=role)
            self.assert_case('capability_matrix', code == 200 and a.w.t.typed_json_equal(a.reads.permission(read_json(raw))['scope'],{'actorUserId':reg['roles'][role]['actorUserId'],'businessId':reg['tenantId'],'venueId':reg['venueId']}) and a.reads.permission(read_json(raw))['canEnterAndViewCost'] is (role == 'cost'))
        code, raw = self.http('capability_matrix', c.APP, 'GET', self.query('/api/pilot/pos/import'), role='pos_only')
        self.assert_case('capability_matrix', code == 200 and a.read_projection('C4',read_json(raw),reg,'pos_only',None)['actorUserId'] == reg['roles']['pos_only']['actorUserId'])
        for role in ('permitted', 'pos_only'):
            code, _ = self.http('cost_denied', c.APP, 'GET', self.query('/api/pilot/receiving/cost-draft', venue=reg['criteria']['C8']['fixture']['venueId'], additions={'id': reg['criteria']['C8']['fixture']['privateRecordId']}), role=role)
            self.assert_case('cost_denied', code == 403)
        old_scope = a.scope(reg, 'pos_only'); key = reg['criteria']['C4']['nonImportOperationKey']
        original = self.owner_read(sql.operation({'operationKey': key}, old_scope))['operation']
        self.assert_case('revoked_capability_replay', original is not None and original['actor_id'] == old_scope['actorId'] and original['kind'] == 'physical_service')
        grant = self.owner_read(sql.grant(reg, 'pos_only'))
        self.assert_case('revoked_capability_replay', grant['can_service'] is False and grant['can_reconcile_pos'] is True)
        for role in ('pos_only', 'cost'):
            denied_scope = a.scope(reg, role)
            command = {**original['canonical_payload'][4], 'actorId': denied_scope['actorId']}
            request = {'version': 1, 'actorUserId': reg['roles'][role]['actorUserId'], 'scope': denied_scope, 'operationKey': key, 'action': 'service', 'command': command}
            code, _ = self.http('service_capability_denied', c.APP, 'POST', self.query('/api/pilot/service'), role=role, body=request)
            self.assert_case('service_capability_denied', code == 403)
            params = {'p_tenant_id': denied_scope['tenantId'], 'p_venue_id': denied_scope['venueId'], 'p_operation_key': key, 'p_command': command}
            code, raw = self.http('service_capability_denied', c.API, 'POST', '/rest/v1/rpc/pilot_commit_physical_service', role=role, body=params)
            self.assert_case('service_capability_denied', code == 403 and read_json(raw).get('code') == '42501')

    def app_ack(self, request, raw, result, replay, facts):
        selected=a.w.c.profile(self.criterion,request)
        expected_scope=None
        if self.criterion in ('C8','C9'):
            venue=self.registry['criteria']['C8']['prepared_fixture']['venueId'] if self.criterion=='C8' else self.scenario['venueId']
            expected_scope={'actorUserId':request['expectedActorUserId'],'businessId':self.registry['tenantId'],'venueId':venue}
        a.w.validate_ack(selected,request,read_json(raw),result,facts,expected_scope,replay)
        self.assert_case('exact_acknowledgement',True)

    def write(self, item, index):
        criterion, request, role = self.criterion, item['request'], item['role']
        venue = self.registry['criteria']['C8']['prepared_fixture']['venueId'] if criterion == 'C8' else self.scenario['venueId'] if criterion == 'C9' else request['scope']['venueId']
        scope = a.scope(self.registry, role, venue); actor = self.registry['roles'][role]['actorId']
        route = a.WRITERS[criterion][min(index, len(a.WRITERS[criterion]) - 1)]
        path = self.query(route, venue=venue)
        rpc, params, normalized = a.rpc_request(criterion, request, scope, index)
        before = self.owner_read(sql.snapshot()); prior = self.owner_read(sql.operation(request, scope))
        self.assert_case('new_scoped_operation', prior['operation'] is None)
        if criterion == 'C8':
            prepared = self.registry['criteria']['C8']['prepared_fixture']
            a.check(a.w.t.typed_json_equal(request['costRecord'],{'id': prepared['privateRecordId'], 'revision': prepared['privateRevision']}) and a.w.t.typed_json_equal({k: v for k, v in request.items() if k != 'costRecord'},prepared['canonicalSubmission']) and len(prior['privateCost']) == 1 and prior['privateCost'][0]['state'] == 'prepared', 'C8 actual prepared review changed before first POST')
        code, raw = self.http('authorized_first_write', c.APP, 'POST', path, role=role, body=request)
        self.assert_case('authorized_first_write', code == 200)
        after = self.owner_read(sql.snapshot()); facts = self.owner_read(sql.operation(request, scope))
        result = a.first_write(criterion, request, scope, actor, facts, before, after, normalized,prior)
        self.checks['canonical_first_write'] += 1; self.app_ack(request, raw, result, False, facts)
        first_ack = read_json(raw)
        code, raw = self.http('exact_app_replay', c.APP, 'POST', path, role=role, body=request)
        self.assert_case('exact_replay', code == 200); self.app_ack(request, raw, result, True, facts)
        a.w.immutable_ack_equal(a.w.c.profile(criterion,request),first_ack,read_json(raw))
        self.assert_case('immutable_full_acknowledgement',True)
        code, raw = self.http('exact_rpc_replay', c.API, 'POST', '/rest/v1/rpc/' + rpc, role=role, body=params)
        self.assert_case('exact_replay', code == 200); a.receipt_equal(read_json(raw), result, True,profile=a.w.c.profile(criterion,request))
        for denied in ('no_grant', 'foreign', 'revoked'):
            code, raw = self.http('rpc_denied', c.API, 'POST', '/rest/v1/rpc/' + rpc, role=denied, body=params)
            self.assert_case('rpc_denied', code == 403 and read_json(raw).get('code') == '42501')
            code, _ = self.http('writer_denied', c.APP, 'POST', path, role=denied, body=request)
            self.assert_case('writer_denied', code in (401, 403))
        code, _ = self.http('changed_body_conflict', c.APP, 'POST', path, role=role, body=changed_request(criterion, request, self.registry))
        self.assert_case('changed_body_conflict', code == 409)
        a.unchanged(after, self.owner_read(sql.snapshot())); self.checks['no_stock_write'] += 1
        self.assert_case('immutable_full_receipt', a.w.t.typed_json_equal(self.owner_read(sql.operation(request, scope))['operation'],facts['operation']))

    def execute(self):
        report, successful = None, False
        try:
            self.prepare(); before = self.owner_read(sql.snapshot())
            self.signin(); self.reads()
            a.unchanged(before, self.owner_read(sql.snapshot())); self.checks['no_stock_write'] += 1
            for index, item in enumerate(self.writes): self.write(item, index)
            if self.criterion == 'C10':
                before = self.owner_read(sql.snapshot())
                for request in self.scenario['negativeSelectors']:
                    code, _ = self.http('selector_bound_denied', c.APP, 'POST', self.query('/api/pilot/count', venue=request['scope']['venueId']), role='permitted', body=request)
                    self.assert_case('selector_bound_denied', code == 400)
                a.unchanged(before, self.owner_read(sql.snapshot())); self.checks['no_stock_write'] += 1
            if self.criterion == 'C9':
                for row in self.scenario['deliveryRows']:
                    if not row['accepted']: self.assert_case('zero_excluded_no_operation', self.owner_read(sql.operation(row, a.scope(self.registry, 'permitted', self.scenario['venueId'])))['operation'] is None)
            self.guard(); a.check(types.source() == self.bound_source and c.regular(STATE, p.WORK, True, limit=512 * 1024) == self.fixture_raw, 'source/session fixture changed')
            if self.scenario_raw is not None: a.check(c.regular(SCENARIOS, p.WORK, True, limit=4 * 1024 * 1024) == self.scenario_raw, 'reviewed request fixture changed')
            a.check(c.digest(types.catalog(self.state)) == self.binding['schema_sha256'], 'schema changed during HTTP run')
            if self.scope is None:types.admission(self.bound_source,self.state)
            else:types.admission(self.bound_source,self.state,self.scope,phase='after')
            report = {'version': 1, 'criterion': self.criterion, 'challenge': self.challenge, 'source': self.bound_source,
                      'project': p.PROJECT, 'api': c.API, 'app': c.APP, 'transport': 'owned-local-http',
                      'permitted_auth': 'password-session', 'service_role_used_for_permitted_request': False,
                      'checks': [{'name': name, 'passed': True, 'assertions': count} for name, count in sorted(self.checks.items())],
                      'requests': list(self.requests), 'revocation': self.revocation, 'artifacts': list(self.artifacts)}
            self.capture('complete-report', encoded(report))
            if self.scope is not None:
                import admission_evidence
                report=admission_evidence.wrap(self.scope,report,criterion=self.criterion,challenge=self.challenge)
            successful = True
            return report
        finally:
            post_failure = None
            try:
                if self.state is not None: a.check(a.equal(r.owned(),self.state), 'final HTTP ownership changed')
            except BaseException as error:
                post_failure = error; successful = False
            if self.directory is not None:
                self.capture('attempt-receipt', encoded({'status': 'PASS' if successful else 'FAIL', 'criterion': self.criterion,
                             'challenge': self.challenge, 'source': self.bound_source, 'requests': self.requests, 'artifacts': list(self.artifacts)}))
            if post_failure: raise post_failure


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('criterion', choices=list(a.READS))
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--challenge', required=True)
    parser.add_argument('--witness-v2',action='store_true')
    args = parser.parse_args(argv)
    a.check(args.manifest == c.MANIFEST, 'wrong fixed manifest')
    p.validate()
    if args.witness_v2:
        with types.schema().entry_scope(purpose='auth') as scope:
            return Run(args.criterion,args.challenge,scope=scope).execute()
    with p.lease('controller'):
        return Run(args.criterion, args.challenge).execute()
