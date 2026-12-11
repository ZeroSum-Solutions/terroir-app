"""Offline truthful fake-daemon policy/transport tests; actual shared imports."""
from dataclasses import replace
import base64
import copy
import hashlib
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from witness_protocol import canonical, digest, ProtocolError
import witness_profile as p
import witness_docker_native as native
import witness_docker as d
from witness_framing import decode_request, decode_response, Reader, read_request, read_response
from witness_docker_transport import OwnedSocket, FixedDockerSocket, serve

HERE = Path(__file__).parent
REPO = HERE.parents[2]
BINDING = {'version': 1, 'attempt_id': '1' * 32, 'challenge': '2' * 32, 'source': {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True, 'revision_role': 'exact-committed-source'}, **{k: 'c' * 64 for k in ('profile_sha256', 'manifest_sha256', 'installed_identity_sha256', 'protected_inventory_sha256')}}
IDS = {'db': 'd' * 64, 'storage': 'e' * 64, 'auth': 'f' * 64}
NET = 'a' * 64
SECRET = native.Secrets()


def ctx(): return native.context(SECRET, reader=lambda name: (REPO / name).read_bytes())
def req(method, path, body=None):
    raw = b'' if body is None else canonical(body)
    wire = (method + ' ' + path + ' HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Length: ' + str(len(raw)) + '\r\n\r\n').encode() + raw
    return decode_request([wire])
def resp(status, body=None, headers=None, *, method='GET', chunked=False):
    raw = b'' if body is None else (body if type(body) is bytes else canonical(body))
    head = 'HTTP/1.1 ' + str(status) + ' Result\r\n' + ''.join(k + ': ' + v + '\r\n' for k, v in (headers or {}).items())
    if chunked: head += 'Transfer-Encoding: chunked\r\n'; wire = head.encode() + b'\r\n' + hex(len(raw))[2:].encode() + b'\r\n' + raw + b'\r\n0\r\n\r\n'
    else: wire = (head + 'Content-Length: ' + str(len(raw)) + '\r\n\r\n').encode() + (b'' if method == 'HEAD' else raw)
    return decode_response([wire], method=method)
def path(value): return '/v1.51' + value


def create(role):
    body = native.native_config(role, ctx()); body['HostConfig'] = dict(native.HOST_ZERO, NetworkMode=p.NETWORK)
    body['NetworkingConfig'] = {'EndpointsConfig': None}
    if role == 'db':
        body['HostConfig'].update(Binds=[p.VOLUME + ':/var/lib/postgresql/data'], PortBindings={'5432/tcp': [{'HostIp': '', 'HostPort': str(p.DB_PORT)}]}, RestartPolicy={'Name': 'unless-stopped', 'MaximumRetryCount': 0})
        body['NetworkingConfig'] = {'EndpointsConfig': {p.NETWORK: {'Aliases': ['db', 'db.supabase.internal']}}}
    return body


def inspected(role, *, running=True, exit_code=0):
    body = create(role); host = copy.deepcopy(body['HostConfig'])
    # Independent source-fixture defaults from actual29 adapt/create/log config;
    # never call the inspector's expected-value builder to manufacture success.
    memory = p.DB_MEMORY if role == 'db' else p.JOB_MEMORY
    host.update(Memory=memory, NanoCpus=p.DB_NANOCPUS if role == 'db' else p.JOB_NANOCPUS,
                MemorySwap=memory * 2, ShmSize=67108864, IpcMode='private', CgroupnsMode='private',
                OomKillDisable=False, Runtime='runc', LogConfig={'Type': 'json-file', 'Config': {}})
    if role != 'db': host['RestartPolicy'] = {'Name': 'no', 'MaximumRetryCount': 0}
    config = {k: v for k, v in body.items() if k not in ('HostConfig', 'NetworkingConfig')}; config['Tty'] = False
    config.setdefault('Cmd', None); config.setdefault('Entrypoint', None)
    return {'Id': IDS[role], 'Image': next(i.image_id for i in p.IMAGES if i.role == role), 'Config': config, 'HostConfig': host, 'State': {'Running': running, 'ExitCode': exit_code, 'Status': 'running' if running else 'exited', 'OOMKilled': False, 'Dead': False, 'Error': ''}, 'NetworkSettings': {'Networks': {p.NETWORK: {'NetworkID': NET}}, 'Ports': {'5432/tcp': [{'HostIp': p.HOST_IP, 'HostPort': str(p.DB_PORT)}]} if role == 'db' else {}}, 'Mounts': [{'Type': 'volume', 'Name': p.VOLUME, 'Destination': '/var/lib/postgresql/data'}] if role == 'db' else []}


class Harness:
    def __init__(self):
        self.state = d.initial_state(binding=BINDING, protected=frozenset({'0' * 64, 'original'}), ctx=ctx()); self.script = []
    def step(self, request, response):
        decision = d.evaluate(request, self.state, profile=p.fixed_profile())
        self.state, event = d.observe(decision, response, self.state, at='2026-10-15T00:00:00Z', request_id=f'{len(self.script)+1:032x}')
        self.script.append((request, decision, response)); return event
    def prepare(self):
        self.step(req('HEAD', '/_ping'), resp(200, headers={'Api-Version': p.DAEMON_API_VERSION}, method='HEAD'))
        self.step(req('GET', path('/networks/' + p.NETWORK)), resp(200, {'Id': NET, 'Name': p.NETWORK, 'Driver': 'bridge', 'Internal': True, 'Labels': dict(p.LABELS), 'Options': dict(p.NETWORK_OPTIONS), 'Containers': {}}))
        self.step(req('GET', path('/containers/' + p.DB_CONTAINER_NAME + '/json')), resp(404, {'message': 'missing'}))
        self.step(req('GET', path('/volumes/' + p.VOLUME)), resp(404, {'message': 'missing'}))
        self.step(req('POST', path('/volumes/create'), {'Name': p.VOLUME, 'Labels': dict(p.LABELS)}), resp(201, {'Name': p.VOLUME, 'Driver': 'local', 'Labels': dict(p.LABELS), 'Options': None}))
        for pin in p.IMAGES:
            self.step(req('GET', path('/images/' + pin.reference + '/json')), resp(200, {'Id': pin.image_id, 'RepoDigests': [pin.repo_digest], 'Os': 'linux', 'Architecture': 'arm64', 'Config': {}}))
        return self
    def add(self, role):
        self.step(req('POST', path('/networks/create'), {'Name': p.NETWORK, 'Labels': dict(p.LABELS)}), resp(409, {'message': 'network exists'}))
        self.step(req('POST', path('/containers/create') + ('?name=' + p.DB_CONTAINER_NAME if role == 'db' else ''), create(role)), resp(201, {'Id': IDS[role], 'Warnings': []}))
        self.step(req('POST', path('/containers/' + IDS[role] + '/start')), resp(204))
        if role == 'db': self.step(req('GET', path('/containers/' + p.DB_CONTAINER_NAME + '/json')), resp(200, inspected(role)))
        return self
    def finish(self, role):
        self.step(req('GET', path('/containers/' + IDS[role] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, b'\x01\0\0\0\0\0\0\x02ok', chunked=True))
        self.step(req('GET', path('/containers/' + IDS[role] + '/json')), resp(200, inspected(role, running=False)))
        self.step(req('DELETE', path('/containers/' + IDS[role]) + '?force=1&v=1'), resp(204)); return self


class PolicyTests(unittest.TestCase):
    def setUp(self): self.h = Harness().prepare()
    def denied(self, request): self.assertFalse(d.evaluate(request, self.h.state, profile=p.fixed_profile()).allowed)
    def test_full_success_and_resource_only_edit(self):
        self.h.add('db').add('storage').finish('storage').add('auth').finish('auth')
        self.assertFalse(self.h.state.failed)
        for request, decision, _response in self.h.script:
            if decision.endpoint == 'create':
                before = d.load_json(request.body); after = d.load_json(decode_request([decision.wire]).body)
                for key in ('Memory', 'NanoCpus'): before['HostConfig'][key] = after['HostConfig'][key]
                self.assertEqual(digest(canonical(before)), digest(canonical(after)))
                self.assertNotEqual(decision.before, decision.after)
        self.assertNotIn(('POSTGRES_PASSWORD=' + SECRET.password).encode(), d.ledger(self.h.state)); self.assertNotIn(SECRET.jwt.encode(), d.ledger(self.h.state))
    def test_altered_create_fields(self):
        for edit in ('Image', 'Env', 'Entrypoint', 'Labels', 'Cmd', 'Unknown'):
            body = create('db'); body[edit] = 'foreign'
            with self.subTest(edit=edit): self.denied(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, body))
    def test_altered_security_host_fields(self):
        for key, value in (('NetworkMode', 'host'), ('Binds', ['/etc:/host']), ('Mounts', [{'Type': 'bind'}]), ('Privileged', True), ('ExtraHosts', ['x:host-gateway']), ('CapAdd', ['SYS_ADMIN']), ('Devices', [{}]), ('Memory', 2), ('NanoCpus', 1), ('PidMode', 'host'), ('SecurityOpt', ['seccomp=unconfined']), ('PortBindings', {'5432/tcp': [{'HostIp': '0.0.0.0', 'HostPort': '58632'}]})):
            body = create('db'); body['HostConfig'][key] = value
            with self.subTest(key=key): self.denied(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, body))
    def test_foreign_network_alias_volume(self):
        for body in ({**create('db'), 'NetworkingConfig': {'EndpointsConfig': {'foreign': {}}}}, {**create('db'), 'Volumes': {'/foreign': {}}}): self.denied(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, body))
    def test_unknown_mutations_and_exec(self):
        for endpoint in ('/images/create', '/images/x', '/build', '/containers/prune', '/volumes/prune', '/networks/prune', '/containers/foreign/start', '/containers/' + IDS['db'] + '/exec', '/exec/' + 'a' * 64 + '/start', '/containers/' + IDS['db'] + '/attach'):
            with self.subTest(endpoint=endpoint): self.denied(req('POST', path(endpoint), {}))
    def test_path_normalization_and_query(self):
        for target in ('/v1.51/containers//create', '/v1.51/../containers/create', '/v1.51/%63ontainers/create', '/v1.51/%2563ontainers/create', '/v1.52/containers/create', 'http://foreign/v1.51/containers/create', path('/containers/create') + '?name=x&name=y', path('/containers/create') + '?name=%252f'):
            with self.subTest(target=target): self.denied(req('POST', target, create('db')))
    def test_denial_latches_despite_later_cli_success(self):
        self.h.step(req('POST', path('/containers/prune')), None)
        self.assertTrue(self.h.state.failed)
        self.denied(req('GET', path('/images/' + p.IMAGES[0].reference + '/json')))
    def test_actual_daemon_create_foreign_id(self):
        self.h.step(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, create('db')), resp(201, {'Id': '0' * 64}))
        self.assertTrue(self.h.state.failed)
    def test_network_and_image_mismatch(self):
        for field, value in (('Id', '0' * 64), ('RepoDigests', []), ('Architecture', 'amd64')):
            h = Harness().prepare(); pin = p.IMAGES[0]; body = {'Id': pin.image_id, 'RepoDigests': [pin.repo_digest], 'Os': 'linux', 'Architecture': 'arm64', 'Config': {}}; body[field] = value
            h.step(req('GET', path('/images/' + pin.reference + '/json')), resp(200, body)); self.assertTrue(h.state.failed)
    def test_premature_delete_and_missing_logs(self):
        self.h.add('db').add('storage')
        self.denied(req('DELETE', path('/containers/' + IDS['storage']) + '?force=1&v=1'))
        self.h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, inspected('storage', running=False)))
        self.assertTrue(self.h.state.failed)
    def test_exit_missing_boolean_nonzero_running(self):
        for exit_value in (None, False, True, 1, 137):
            h = Harness().prepare().add('db').add('storage'); h.step(req('GET', path('/containers/' + IDS['storage'] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, b'', chunked=False))
            h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, inspected('storage', running=False, exit_code=exit_value)))
            with self.subTest(exit=exit_value): self.assertTrue(h.state.failed)
            if type(exit_value) is int and exit_value != 0: self.assertEqual(h.state.events[-1]['observation']['facts']['exit_code'], exit_value)
    def test_unobserved_exit_cannot_delete(self):
        self.h.add('db').add('storage')
        self.h.step(req('GET', path('/containers/' + IDS['storage'] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, b''))
        self.denied(req('DELETE', path('/containers/' + IDS['storage']) + '?force=1&v=1'))
    def test_inspect_identity_and_attachments(self):
        for key, value in (('Id', IDS['auth']), ('Image', p.IMAGES[1].image_id), ('Mounts', [{'Type': 'bind', 'Source': '/etc'}]), ('NetworkSettings', {'Networks': {'foreign': {'NetworkID': NET}}})):
            h = Harness().prepare().add('db').add('storage'); body = inspected('storage'); body[key] = value
            h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, body))
            with self.subTest(key=key): self.assertTrue(h.state.failed)
    def test_truncated_multiplex(self):
        self.h.add('db').add('storage'); self.h.step(req('GET', path('/containers/' + IDS['storage'] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, b'\x01\0\0'))
        self.assertTrue(self.h.state.failed)
    def test_job_order_and_duplicate_creation(self):
        self.denied(req('POST', path('/containers/create'), create('auth')))
        self.h.add('db'); self.denied(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, create('db')))
    def test_ping_head_to_get(self):
        h = Harness(); h.step(req('HEAD', '/_ping'), resp(405, method='HEAD')); self.assertFalse(h.state.failed)
        h.step(req('GET', '/_ping'), resp(200, b'OK', {'Api-Version': p.DAEMON_API_VERSION})); self.assertEqual(h.state.version, '1.51')
        self.assertEqual(h.state.events[-1]['observation']['facts']['server_api_version'], '1.56')
    def test_unknown_api_response_and_secret_errors(self):
        h = Harness(); h.step(req('HEAD', '/_ping'), resp(200, headers={'Api-Version': '1.99'}, method='HEAD')); self.assertTrue(h.state.failed)
        self.assertNotIn(SECRET.password, repr(self.h.state)); self.assertNotIn(SECRET.password, repr(ctx()))
    def test_actual_go_endpoint_zero_fields(self):
        body = create('db'); endpoint = body['NetworkingConfig']['EndpointsConfig'][p.NETWORK]
        endpoint.update(IPAMConfig=None, Links=None, MacAddress='', DriverOpts=None, GwPriority=0, NetworkID='', EndpointID='', Gateway='', IPAddress='', IPPrefixLen=0, IPv6Gateway='', GlobalIPv6Address='', GlobalIPv6PrefixLen=0, DNSNames=None)
        self.assertTrue(d.evaluate(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, body), self.h.state, profile=p.fixed_profile()).allowed)
        endpoint['IPAMConfig'] = {'IPv4Address': '1.2.3.4'}; self.denied(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, body))
    def test_db_actual_loopback_ports_and_memory(self):
        self.h.add('db'); self.h.step(req('GET', path('/containers/' + p.DB_CONTAINER_NAME + '/json')), resp(200, inspected('db')))
        self.assertFalse(self.h.state.failed)
        body = inspected('db'); body['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp'] = '0.0.0.0'
        self.h.step(req('GET', path('/containers/' + p.DB_CONTAINER_NAME + '/json')), resp(200, body)); self.assertTrue(self.h.state.failed)
    def test_forged_typed_request_is_reparsed(self):
        request = req('POST', path('/containers/prune'))
        self.denied(replace(request, target=path('/containers/create'), body=canonical(create('db'))))
    def test_wrong_body_types_and_duplicate_json(self):
        for raw in (b'{"Name":"a","Name":"b"}', b'{"Name":NaN}', b'[]'):
            request = req('POST', path('/containers/create')); request = decode_request([request.raw.split(b'\r\n', 1)[0] + b'\r\nContent-Length: ' + str(len(raw)).encode() + b'\r\n\r\n' + raw])
            self.denied(request)
    def test_native_default_password_root_key_and_template_pins(self):
        for password, key in (('short', native.DEFAULT_ROOT_KEY), (native.DEFAULT_PASSWORD, '0' * 64)):
            with self.subTest(password=password), self.assertRaises(ProtocolError): native.Secrets(password, SECRET.jwt, SECRET.anon, SECRET.service, key)
        with self.assertRaises(ProtocolError): native.context(SECRET, reader=lambda _name: b'changed')
        for field in ('jwt', 'anon', 'service'):
            with self.subTest(field=field), self.assertRaises(ProtocolError): replace(SECRET, **{field: 'different'})
    def test_logs_never_return_env_urls_or_tokens(self):
        for payload in (SECRET.jwt.encode(), b'postgresql://postgres:postgres@db', b'PASSWORD=postgres'):
            h = Harness().prepare().add('db').add('storage'); raw = b'\x01\0\0\0' + len(payload).to_bytes(4, 'big') + payload
            event = h.step(req('GET', path('/containers/' + IDS['storage'] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, raw))
            with self.subTest(payload=payload[:3]):
                self.assertTrue(h.state.failed); self.assertEqual(event['observation']['facts'], {}); self.assertNotIn(payload, d.ledger(h.state))
    def test_forged_typed_response_is_reparsed(self):
        actual = resp(201, {'Id': IDS['db']}); self.h.step(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, create('db')), replace(actual, status=200))
        self.assertTrue(self.h.state.failed)
    def test_source_exact_image_default_merge(self):
        pin = next(i for i in p.IMAGES if i.role == 'db')
        image_config = {'Labels': {'org.opencontainers.image.title': 'fixture', 'com.supabase.cli.project': 'image-default'}, 'Env': ['PATH=/image/bin', 'JWT_SECRET=image-default', 'PATH=/ignored/duplicate'], 'Cmd': ['image-command-must-not-inherit'], 'Entrypoint': ['image-entrypoint-must-not-inherit'], 'Healthcheck': {'StartPeriod': 5000000000}}
        self.h.step(req('GET', path('/images/' + pin.reference + '/json')), resp(200, {'Id': pin.image_id, 'RepoDigests': [pin.repo_digest], 'Os': 'linux', 'Architecture': 'arm64', 'Config': image_config}))
        self.h.step(req('POST', path('/containers/create') + '?name=' + p.DB_CONTAINER_NAME, create('db')), resp(201, {'Id': IDS['db']}))
        self.h.step(req('POST', path('/containers/' + IDS['db'] + '/start')), resp(204))
        body = inspected('db'); body['Config']['Labels']['org.opencontainers.image.title'] = 'fixture'; body['Config']['Env'].append('PATH=/image/bin'); body['Config']['Healthcheck']['StartPeriod'] = 5000000000
        self.h.step(req('GET', path('/containers/' + IDS['db'] + '/json')), resp(200, body)); self.assertFalse(self.h.state.failed)
    def test_default_hs256_independent_signature_vector(self):
        # Independent two-hash HMAC construction, not a claimed official fixture.
        for role, token in (('anon', SECRET.anon), ('service_role', SECRET.service)):
            header, payload, signature = token.split('.')
            decode = lambda text: base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))
            self.assertEqual(decode(header), b'{"alg":"HS256","typ":"JWT"}')
            self.assertEqual(decode(payload), ('{"iss":"supabase-demo","role":"' + role + '","exp":1983812996}').encode())
            key = SECRET.jwt.encode().ljust(64, b'\0'); message = (header + '.' + payload).encode()
            inner = hashlib.sha256(bytes(v ^ 0x36 for v in key) + message).digest()
            expected = hashlib.sha256(bytes(v ^ 0x5c for v in key) + inner).digest()
            self.assertEqual(digest(decode(signature)), digest(expected))
    def test_observed_host_pid_ipc_host_refuses_and_preserves(self):
        for field in ('PidMode', 'IpcMode'):
            h = Harness().prepare().add('db').add('storage')
            h.step(req('GET', path('/containers/' + IDS['storage'] + '/logs') + '?follow=1&stderr=1&stdout=1&tail='), resp(200, b''))
            body = inspected('storage', running=False); body['HostConfig'][field] = 'host'
            h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, body))
            with self.subTest(field=field):
                self.assertTrue(h.state.failed); self.assertFalse(h.state.containers[-1]['deleted'])
                self.assertFalse(d.evaluate(req('DELETE', path('/containers/' + IDS['storage']) + '?force=1&v=1'), h.state, profile=p.fixed_profile()).allowed)
    def test_observed_host_unknown_security_changes_or_missing_refuse(self):
        for field, value in (('CgroupnsMode', 'host'), ('UTSMode', 'host'), ('UsernsMode', 'host'), ('Runtime', 'foreign'), ('ReadonlyRootfs', True), ('DeviceCgroupRules', ['a *:* rwm']), ('SecurityOpt', ['seccomp=unconfined']), ('MaskedPaths', []), ('PidsLimit', -1), ('Umask', 0), ('UnknownIsolation', False), ('MemorySwap', -1), ('OomKillDisable', True)):
            h = Harness().prepare().add('db').add('storage'); body = inspected('storage'); body['HostConfig'][field] = value
            h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, body))
            with self.subTest(field=field): self.assertTrue(h.state.failed)
        h = Harness().prepare().add('db').add('storage'); body = inspected('storage'); del body['HostConfig']['PidMode']
        h.step(req('GET', path('/containers/' + IDS['storage'] + '/json')), resp(200, body)); self.assertTrue(h.state.failed)
    def test_actual_server_offer_clamps_without_rewriting_and_unknown_refuses(self):
        response = resp(200, headers={'Api-Version': p.DAEMON_API_VERSION}, method='HEAD'); h = Harness()
        event = h.step(req('HEAD', '/_ping'), response)
        self.assertEqual(event['observation']['facts'], {'api_version': '1.51', 'server_api_version': '1.56', 'head_fallback': False})
        self.assertEqual(event['response_sha256'], digest(response.raw))
        for offered in ('1.51', '1.55', '1.57'):
            h = Harness(); h.step(req('HEAD', '/_ping'), resp(200, headers={'Api-Version': offered}, method='HEAD'))
            with self.subTest(offered=offered): self.assertTrue(h.state.failed)


def evidence(h):
    artifacts, jobs = {}, []
    def ref(name, raw):
        pointer = {'path': '/private/test-attempt/' + name, 'sha256': digest(raw)}; artifacts[pointer['path']] = raw; return pointer
    for role in ('storage', 'auth'):
        pin = next(i for i in p.IMAGES if i.role == role)
        job = {'version': 1, 'binding': BINDING, 'role': role, 'container_id': IDS[role], 'image_id': pin.image_id, 'repo_digest': pin.repo_digest, 'network_id': NET, 'command_profile': role + '-migrate'}
        for field, endpoint in (('created_event', 'create'), ('started_event', 'start'), ('wait_event', 'logs'), ('inspected_exit_event', 'inspect'), ('delete_event', 'delete')):
            event = next(v for v in h.state.events if v['resource_id'] == IDS[role] and v['endpoint_id'] == endpoint)
            job[field] = ref(role + '-' + field, canonical(event))
        logs = next(response.body for _request, decision, response in h.script if decision.role == role and decision.endpoint == 'logs')
        job['logs'] = ref(role + '-logs', logs); jobs.append(job)
    return jobs, lambda item: artifacts[item['path']]


class ReplayTests(unittest.TestCase):
    def setUp(self): self.h = Harness().prepare().add('db').add('storage').finish('storage').add('auth').finish('auth'); self.jobs, self.reader = evidence(self.h)
    def validate(self, events=None, jobs=None): return d.validate_ledger(self.h.state.events if events is None else events, self.jobs if jobs is None else jobs, binding=BINDING, protected=self.h.state.protected, profile=p.fixed_profile(), reader=self.reader)
    def test_producer_same_replay(self): self.assertEqual(self.validate()['status'], 'PASS')
    def test_missing_jobs_events_and_reordered_ledger(self):
        for events in ([], self.h.state.events[:-1], tuple(reversed(self.h.state.events))):
            with self.subTest(count=len(events)), self.assertRaises(ProtocolError): self.validate(events=events)
        with self.assertRaises(ProtocolError): self.validate(jobs=[])
    def test_forged_exit_and_arbitrary_safe_facts(self):
        for field, value in (('exit_code', False), ('running', True), ('secret', SECRET.password)):
            events = copy.deepcopy(list(self.h.state.events)); event = next(v for v in events if v['endpoint_id'] == 'inspect' and v['resource_id'] == IDS['storage']); event['observation']['facts'][field] = value
            with self.subTest(field=field), self.assertRaises(ProtocolError): self.validate(events=events)
    def test_foreign_job_and_tampered_reference(self):
        for field, value in (('container_id', '0' * 64), ('network_id', '0' * 64), ('command_profile', 'auth-migrate'), ('logs', {'path': '/private/test-attempt/storage-logs', 'sha256': '0' * 64})):
            jobs = copy.deepcopy(self.jobs); jobs[0][field] = value
            with self.subTest(field=field), self.assertRaises(ProtocolError): self.validate(jobs=jobs)
    def test_denied_latched_event_cannot_replay(self):
        events = copy.deepcopy(list(self.h.state.events)); events[-1]['decision'] = 'DENY'
        with self.assertRaises(ProtocolError): self.validate(events=events)
    def test_changed_demultiplex_projection_cannot_replay(self):
        events = copy.deepcopy(list(self.h.state.events)); next(v for v in events if v['endpoint_id'] == 'logs')['observation']['facts']['stdout_sha256'] = '0' * 64
        with self.assertRaises(ProtocolError): self.validate(events=events)


class TransportTests(unittest.TestCase):
    def test_denied_request_is_never_forwarded(self):
        stop, output, calls = threading.Event(), [], []
        def forbidden_factory(timeout): calls.append(timeout); raise AssertionError('DENIED_REQUEST_CONNECTED')
        with tempfile.TemporaryDirectory(prefix='witness-deny-') as temporary:
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); address = str(Path(temporary) / 'fake.sock'); listener.bind(address); listener.listen(1)
            thread = threading.Thread(target=lambda: output.append(serve(OwnedSocket(listener), FixedDockerSocket(forbidden_factory), binding=BINDING, profile=p.fixed_profile(), stop=stop, protected=frozenset(), ctx=ctx(), retain=lambda event,body: None)), daemon=True); thread.start()
            try:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                    client.settimeout(5); client.connect(address); client.sendall(req('POST', path('/containers/prune')).raw)
                    response = read_response(Reader(lambda timeout: self.recv(client, timeout)), method='POST'); self.assertEqual(response.status, 403)
                thread.join(3); self.assertEqual(calls, [])
                self.assertTrue(output[0]['failed']); self.assertEqual(output[0]['events'][0]['decision'], 'DENY')
            finally: stop.set(); listener.close(); thread.join(3)
    def test_truthful_full_bootstrap_unix_daemon(self):
        h = Harness().prepare().add('db').add('storage').finish('storage').add('auth').finish('auth')
        self.exchange(h)
    def test_daemon_close_closes_keepalive_frontend_and_reconnects(self):
        h = Harness()
        for original, _decision, response in Harness().prepare().script[:2]: h.step(original, response)
        self.exchange(h, keepalive=True)
    def test_retention_failure_blocks_response_and_latches_gateway_failure(self):
        self.exchange(Harness().prepare(), retention_failure=True)
    def exchange(self, h, *, keepalive=False, retention_failure=False):
        stop, failures, output, daemons, opened, closed = threading.Event(), [], [], [], [], []
        retained = []
        def retain(event, body):
            retained.append((event, body))
            if retention_failure: raise OSError('synthetic disk failure')
        script = []
        for original, decision, response in h.script:
            if keepalive:
                original = decode_request([original.raw.replace(b'Connection: close', b'Connection: keep-alive')])
                wire = decision.wire.replace(b'Connection: close', b'Connection: keep-alive')
                decision = replace(decision, request=original, wire=wire, before=digest(original.raw), after=digest(wire))
            raw = response.raw.replace(b'\r\n', b'\r\nConnection: close\r\n', 1)
            script.append((original, decision, decode_response([raw], method=original.method)))
        with tempfile.TemporaryDirectory(prefix='witness-fake-') as temporary:
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); address = str(Path(temporary) / 'fake.sock'); listener.bind(address); listener.listen(2)
            def factory(timeout):
                upstream, fake_daemon = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
                _original, decision, response = script[len(opened)]; opened.append(upstream)
                def daemon():
                    try:
                        with fake_daemon:
                            reader = Reader(lambda wait: self.recv(fake_daemon, wait)); actual = read_request(reader)
                            self.assertEqual(digest(actual.raw), digest(decision.wire))
                            self.assertEqual(dict(actual.headers)['connection'], 'keep-alive' if keepalive else 'close')
                            fake_daemon.sendall(response.raw)
                        closed.append(True)  # Real daemon honors close after this response.
                    except BaseException as error: failures.append(error); stop.set()
                worker = threading.Thread(target=daemon, daemon=True); daemons.append(worker); worker.start()
                return upstream
            def gateway():
                try: output.append(d.serve(OwnedSocket(listener), FixedDockerSocket(factory), binding=BINDING, profile=p.fixed_profile(), stop=stop, protected=h.state.protected, ctx=ctx(), retain=retain))
                except BaseException as error: failures.append(error); stop.set()
            threads = [threading.Thread(target=gateway, daemon=True)]
            for thread in threads: thread.start()
            try:
                for index, (original, _decision, response) in enumerate(script):
                    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                        client.settimeout(5); client.connect(address); client.sendall(original.raw)
                        if retention_failure:
                            with self.assertRaises(ProtocolError):
                                read_response(Reader(lambda timeout: self.recv(client, timeout)), method=original.method)
                            break
                        try: actual = read_response(Reader(lambda timeout: self.recv(client, timeout)), method=original.method)
                        except BaseException as error: raise AssertionError((index, failures)) from error
                        self.assertEqual(digest(actual.raw), digest(response.raw))
                        self.assertEqual(retained[-1][0]['seq'], index + 1)
                        if retained[-1][0]['endpoint_id'] == 'logs':
                            self.assertEqual(retained[-1][1], response.body)
                        self.assertEqual(client.recv(1), b'')
            finally:
                stop.set()
                for thread in threads + daemons: thread.join(3)
                listener.close()
                for upstream in opened: upstream.close()
            self.assertEqual(failures, []); self.assertTrue(all(not thread.is_alive() for thread in threads + daemons))
            if retention_failure:
                self.assertEqual(len(opened),1);self.assertTrue(output[0]['failed'])
                return
            self.assertEqual(len(opened), len(script)); self.assertEqual(len(closed), len(script))
            self.assertFalse(output[0]['failed']); self.assertEqual(len(output[0]['logs']), sum(decision.endpoint == 'logs' for _request, decision, _response in script))
            self.assertEqual(len(output[0]['events']), len(h.state.events))
    @staticmethod
    def recv(sock, timeout): sock.settimeout(timeout); return sock.recv(65536)


if __name__ == '__main__': unittest.main()
