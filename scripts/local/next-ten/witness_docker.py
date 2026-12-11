"""Bootstrap-only Docker policy. evaluate/observe are pure; transport is explicit."""
from dataclasses import dataclass, field, replace
import json
import re
from urllib.parse import unquote, parse_qsl
from witness_protocol import (ProtocolError, require, canonical, digest, hex_value,
                              integer, validate_record, validate_binding, _pairs, _nonfinite)
import witness_profile as p
from witness_docker_native import validate_create, native_config, validate_inspected_host
from witness_framing import Request, Response, multiplex, decode_request, decode_response

SOURCE_FILES = ('scripts/local/next-ten/witness_docker.py',)
API_VERSIONS = (p.SDK_API_MAX,)
TRANSFORM = 'native-bootstrap-resources-v1'


def load_json(raw):
    require(type(raw) is bytes and 0 < len(raw) <= 8 * 1024 * 1024, 'LIMIT')
    try: value = json.loads(raw, object_pairs_hook=_pairs, parse_constant=_nonfinite)
    except ProtocolError: raise
    except (ValueError, UnicodeError, RecursionError): raise ProtocolError('JSON_INVALID') from None
    require(type(value) is dict, 'SHAPE'); canonical(value); return value


@dataclass(frozen=True, repr=False)
class PolicyState:
    binding: dict = field(repr=False)
    protected: frozenset
    ctx: object = field(repr=False)
    version: str = ''
    server_api_version: str = ''
    head_fallback: bool = False
    network: str = ''
    absent_volume: bool = False
    volume: bool = False
    images: tuple = field(default=(), repr=False)
    containers: tuple = field(default=(), repr=False)
    events: tuple = field(default=(), repr=False)
    failed: bool = False


@dataclass(frozen=True, repr=False)
class Decision:
    request: Request = field(repr=False)
    endpoint: str
    target: str
    role: str
    allowed: bool
    reason: str
    wire: bytes = field(repr=False)
    before: str
    after: str


def initial_state(*, binding, protected, ctx):
    binding = validate_record('Binding', binding)
    require(type(protected) is frozenset and all(type(v) is str for v in protected), 'TYPE')
    require(not {p.NETWORK, p.VOLUME, p.PROJECT} & protected, 'IDENTITY')
    return PolicyState(binding, protected, ctx)


def _path(request, state):
    require(type(request) is Request, 'TYPE')
    target = request.target
    require(not any(c in target for c in ('\\', '#', '\x00')) and target.startswith('/') and '//' not in target, 'PATH')
    path, _, query = target.partition('?')
    # Docker image path uses literal slashes/colon. Only query percent escaping
    # from Go url.Values is admitted; never normalize or double-decode a path.
    require('%' not in path and all(v not in ('.', '..') for v in path.split('/')), 'PATH')
    if path == '/_ping': require(not query, 'PATH'); return 'ping', '', {}
    match = re.fullmatch(r'/v(1\.[0-9]{2})(/.*)', path)
    require(match is not None and match[1] == state.version and state.version in API_VERSIONS, 'UNSUPPORTED')
    pairs = parse_qsl(query, keep_blank_values=True, strict_parsing=True) if query else []
    require(len(pairs) == len(dict(pairs)) and all('%' not in v for pair in pairs for v in pair), 'PATH')
    return match[2], '', dict(pairs)


def _route(request, state):
    path, _unused, query = _path(request, state)
    method = request.method
    if path == 'ping':
        require(not request.body and not query and ((method == 'HEAD') or (method == 'GET' and state.head_fallback)), 'UNSUPPORTED')
        return 'ping', '', '', None
    require(not request.body or method == 'POST', 'SHAPE')
    if method == 'GET' and path.startswith('/images/') and path.endswith('/json'):
        name = path[8:-5]; pin = next((i for i in p.IMAGES if i.reference == name), None)
        require(pin is not None and not query, 'PROFILE'); return 'image', name, pin.role, None
    if path == '/networks/' + p.NETWORK and method == 'GET':
        require(not query, 'SHAPE'); return 'network', p.NETWORK, '', None
    if path == '/networks/create' and method == 'POST':
        require(state.network and not query, 'IDENTITY'); body = load_json(request.body)
        require(body.get('Name') == p.NETWORK and body.get('Labels') == dict(p.LABELS), 'PROFILE')
        zeros = {'Driver': '', 'Scope': '', 'EnableIPv4': None, 'EnableIPv6': None, 'IPAM': None, 'Internal': False, 'Attachable': False, 'Ingress': False, 'ConfigOnly': False, 'ConfigFrom': None, 'Options': None}
        require(set(body) <= {'Name', 'Labels'} | set(zeros), 'UNSUPPORTED')
        for k in set(body) - {'Name', 'Labels'}: require(type(body[k]) is type(zeros[k]) and body[k] == zeros[k], 'PROFILE')
        return 'network-conflict', p.NETWORK, '', None
    if path == '/volumes/' + p.VOLUME and method == 'GET':
        require(not state.volume and not query, 'IDENTITY'); return 'volume-absent', p.VOLUME, '', None
    if path == '/volumes/create' and method == 'POST':
        require(state.absent_volume and not state.volume and not query, 'IDENTITY')
        body = load_json(request.body)
        require(body == {'Name': p.VOLUME, 'Labels': dict(p.LABELS)} or body == {'Name': p.VOLUME, 'Labels': dict(p.LABELS), 'Driver': '', 'DriverOpts': None}, 'PROFILE')
        return 'volume-create', p.VOLUME, '', None
    if path == '/containers/create' and method == 'POST':
        body = load_json(request.body); pins = {i.reference: i.role for i in p.IMAGES}
        role = pins.get(body.get('Image')); require(role is not None and role in dict(state.images), 'PROFILE')
        current = {entry['role']: entry for entry in state.containers}
        require(role not in current and state.network and state.volume, 'IDENTITY')
        require((role == 'db' and not current and query == {'name': p.DB_CONTAINER_NAME}) or
                (role == 'storage' and set(current) == {'db'} and current['db']['started'] and current['db']['inspected'] and not query) or
                (role == 'auth' and set(current) == {'db', 'storage'} and current['storage']['deleted'] and not query), 'IDENTITY')
        validate_create(body, role=role, ctx=state.ctx)
        edited = load_json(request.body); edited['HostConfig']['Memory'] = p.DB_MEMORY if role == 'db' else p.JOB_MEMORY
        edited['HostConfig']['NanoCpus'] = p.DB_NANOCPUS if role == 'db' else p.JOB_NANOCPUS
        return 'create', '', role, canonical(edited)
    match = re.fullmatch(r'/containers/([^/]+)(/json|/start|/logs)?', path)
    require(match is not None, 'UNSUPPORTED'); target, suffix = match[1], match[2]
    known = next((v for v in state.containers if v['id'] == target or (v['role'] == 'db' and target == p.DB_CONTAINER_NAME)), None)
    if known is None:
        require(target == p.DB_CONTAINER_NAME and suffix == '/json' and method == 'GET' and not state.containers and not query, 'IDENTITY')
        return 'db-absent', target, 'db', None
    require(target not in state.protected and not known['deleted'], 'IDENTITY')
    if suffix == '/json' and method == 'GET' and not query: return 'inspect', known['id'], known['role'], None
    if suffix == '/start' and method == 'POST' and not query:
        require(not known['started'] and request.body in (b'', b'{}', b'{}\n'), 'IDENTITY')
        return 'start', known['id'], known['role'], None
    if suffix == '/logs' and method == 'GET':
        require(known['role'] != 'db' and known['started'] and not known['logs'] and query == {'follow': '1', 'stderr': '1', 'stdout': '1', 'tail': ''}, 'PROFILE')
        return 'logs', known['id'], known['role'], None
    if suffix is None and method == 'DELETE':
        require(target == known['id'] and known['role'] != 'db' and known['logs'] and known['exit'] == 0 and type(known['exit']) is int and query == {'force': '1', 'v': '1'}, 'IDENTITY')
        return 'delete', known['id'], known['role'], None
    raise ProtocolError('UNSUPPORTED')


def evaluate(request, state, *, profile):
    require(type(state) is PolicyState, 'TYPE')
    return _evaluate(request, state, profile=profile, route=_route)


def _evaluate(request, state, *, profile, route):
    before = digest(request.raw)
    try:
        require(profile == p.fixed_profile() and not state.failed, 'PROFILE')
        require(request == decode_request([request.raw]), 'SHAPE')
        endpoint, target, role, body = route(request, state)
        wire = request.raw
        if body is not None:
            head, _separator, _original_body = request.raw.partition(b'\r\n\r\n')
            lines = head.split(b'\r\n'); found = False
            for index, line in enumerate(lines[1:], 1):
                if line.split(b':', 1)[0].lower() == b'content-length':
                    lines[index] = line.split(b':', 1)[0] + b': ' + str(len(body)).encode(); found = True
            require(found, 'SHAPE')
            wire = b'\r\n'.join(lines) + b'\r\n\r\n' + body
        return Decision(request, endpoint, target, role, True, 'VALIDATED', wire, before, digest(wire))
    except (ProtocolError, ValueError):
        return Decision(request, 'denied', '', '', False, 'POLICY_DENIED', b'', before, before)


def _inspect(body, item, state, *, host_validator=validate_inspected_host):
    require(item['started'], 'IDENTITY')
    require(body.get('Id') == item['id'] and body.get('Image') == next(i.image_id for i in p.IMAGES if i.role == item['role']), 'IDENTITY')
    cfg, host = body.get('Config'), body.get('HostConfig'); require(type(cfg) is dict and type(host) is dict, 'SHAPE')
    expected = native_config(item['role'], state.ctx)
    image = dict(state.images)[item['role']]
    # actual moby 29.8.2/8af9fe3 daemon/commit.go: user values take precedence,
    # image Env keys append in order; explicit Entrypoint suppresses image Cmd.
    labels = dict(image.get('Labels') or {}); labels.update(dict(p.LABELS))
    require(cfg.get('Labels') == labels and cfg.get('Tty') is False, 'IDENTITY')
    env = list(expected['Env']); keys = {v.split('=', 1)[0] for v in env}
    for value in image.get('Env', []) or []:
        require(type(value) is str and '=' in value, 'PROFILE'); key = value.split('=', 1)[0]
        if key not in keys: env.append(value); keys.add(key)
    require(cfg.get('Env') == env, 'PROFILE')
    require(cfg.get('Cmd') == expected.get('Cmd') and cfg.get('Entrypoint') == expected.get('Entrypoint', image.get('Entrypoint')), 'PROFILE')
    if item['role'] == 'db':
        health = dict(image.get('Healthcheck') or {}); health.update(expected['Healthcheck'])
        require(cfg.get('Healthcheck') == health, 'PROFILE')
    host_validator(host, role=item['role'])
    networks = body.get('NetworkSettings', {}).get('Networks'); require(type(networks) is dict and set(networks) == {p.NETWORK}, 'IDENTITY')
    require(networks[p.NETWORK].get('NetworkID') == state.network, 'IDENTITY')
    mounts = body.get('Mounts'); require(type(mounts) is list, 'SHAPE')
    if item['role'] == 'db':
        require(len(mounts) == 1 and mounts[0].get('Type') == 'volume' and mounts[0].get('Name') == p.VOLUME and mounts[0].get('Destination') == '/var/lib/postgresql/data', 'PROFILE')
        require(host.get('Binds') == [p.VOLUME + ':/var/lib/postgresql/data'], 'PROFILE')
        require(host.get('PortBindings') == {'5432/tcp': [{'HostIp': '', 'HostPort': str(p.DB_PORT)}]}, 'PROFILE')
        require(body.get('NetworkSettings', {}).get('Ports') == {'5432/tcp': [{'HostIp': p.HOST_IP, 'HostPort': str(p.DB_PORT)}]}, 'PROFILE')
    else: require(not mounts and not host.get('Binds') and not host.get('PortBindings'), 'PROFILE')
    actual = body.get('State'); require(type(actual) is dict and type(actual.get('Running')) is bool, 'SHAPE')
    integer(actual.get('ExitCode'), -255, 255)
    if not actual['Running']:
        require(item['role'] != 'db' and item['logs'] and actual.get('Status') == 'exited' and actual.get('OOMKilled') is False and actual.get('Dead') is False and actual.get('Error') == '', 'IDENTITY')
        item['exit'] = actual['ExitCode']
    item['inspected'] = True
    return {'role': item['role'], 'running': actual['Running'], 'exit_code': actual['ExitCode']}


def observe(decision, daemon_response, state, *, at, request_id):
    """Validate daemon provenance before any response is released to native CLI."""
    require(type(state) is PolicyState, 'TYPE')
    return _observe(decision, daemon_response, state, at=at, request_id=request_id,
        evaluator=evaluate, inspector=_inspect, volume_labels=dict(p.LABELS),
        schema='GatewayEvent', extra={}, transformation=TRANSFORM)


def _observe(decision, daemon_response, state, *, at, request_id, evaluator,
             inspector, volume_labels, schema, extra, transformation):
    require(type(decision) is Decision and (daemon_response is None or type(daemon_response) is Response), 'TYPE')
    endpoint, target, role = decision.endpoint, decision.target, decision.role
    new = replace(state); facts = {}; kind = 'inspect'; failed = not decision.allowed
    try:
        require(decision.allowed and not state.failed and daemon_response is not None, 'IDENTITY')
        require(decision == evaluator(decision.request, state, profile=p.fixed_profile()), 'IDENTITY')
        require(daemon_response == decode_response([daemon_response.raw], method=decision.request.method), 'SHAPE')
        response = daemon_response; status = response.status
        if endpoint == 'ping':
            if status in (404, 405) and decision.request.method == 'HEAD': new = replace(new, head_fallback=True)
            else:
                require(status == 200 and (decision.request.method == 'HEAD' or response.body == b'OK'), 'IDENTITY')
                offered = dict(response.headers).get('api-version')
                require(offered == p.DAEMON_API_VERSION and state.version in ('', p.SDK_API_MAX), 'UNSUPPORTED')
                # SDK v28.5.2 api/common.go + client.go376: clamp the newer
                # pinned daemon offer to client max; preserve response bytes.
                new = replace(new, version=p.SDK_API_MAX, server_api_version=offered, head_fallback=False)
            facts = {'api_version': new.version, 'server_api_version': new.server_api_version, 'head_fallback': new.head_fallback}
        elif endpoint in ('db-absent', 'volume-absent', 'network-conflict'):
            require(status == (409 if endpoint == 'network-conflict' else 404), 'IDENTITY')
            if endpoint == 'volume-absent': new = replace(new, absent_volume=True)
            facts = {'absent': endpoint != 'network-conflict'}
        elif endpoint == 'image':
            require(status == 200, 'IDENTITY'); body = load_json(response.body); pin = next(i for i in p.IMAGES if i.role == role)
            require(body.get('Id') == pin.image_id and pin.repo_digest in body.get('RepoDigests', []) and body.get('Os') == pin.os and body.get('Architecture') == pin.architecture, 'IDENTITY')
            require(type(body.get('Config')) is dict, 'SHAPE')
            volumes = body['Config'].get('Volumes')
            require(volumes in (None, {}) if role != 'db' else volumes in (None, {}, {'/var/lib/postgresql/data': {}}), 'PROFILE')
            images = dict(new.images); images[role] = body['Config']; new = replace(new, images=tuple(images.items()))
            facts = {'role': role, 'image_id': pin.image_id, 'repo_digest': pin.repo_digest}
        elif endpoint == 'network':
            require(status == 200 and not state.containers, 'IDENTITY'); body = load_json(response.body); nid = hex_value(body.get('Id'))
            require(nid not in state.protected and state.network in ('', nid) and body.get('Name') == p.NETWORK and body.get('Driver') == 'bridge' and body.get('Internal') is True and body.get('Labels') == dict(p.LABELS) and body.get('Options') == dict(p.NETWORK_OPTIONS) and body.get('Containers') == {}, 'IDENTITY')
            new = replace(new, network=nid); target = nid; facts = {'network_id': nid}
        elif endpoint == 'volume-create':
            require(status == 201, 'IDENTITY'); body = load_json(response.body)
            require(body.get('Name') == p.VOLUME and body.get('Driver') == 'local' and body.get('Labels') == volume_labels and not body.get('Options'), 'IDENTITY')
            new = replace(new, volume=True); kind = 'create'; facts = {'volume': p.VOLUME}
        elif endpoint == 'create':
            require(status == 201, 'IDENTITY'); body = load_json(response.body); target = hex_value(body.get('Id'))
            require(target not in state.protected and target != state.network and target not in [v['id'] for v in state.containers], 'IDENTITY')
            item = {'id': target, 'role': role, 'started': False, 'inspected': False, 'logs': '', 'exit': None, 'deleted': False}
            new = replace(new, containers=state.containers + (item,)); kind = 'create'
            facts = {'role': role, 'network_id': state.network, 'transformation': transformation}
        else:
            items = [dict(v) for v in state.containers]; item = next(v for v in items if v['id'] == target)
            if endpoint == 'start': require(status == 204, 'IDENTITY'); item['started'] = True; kind = 'start'; facts = {'role': role}
            elif endpoint == 'logs':
                require(status == 200, 'IDENTITY'); out, err = multiplex(response.body)
                # Retain original approved log bytes or fail; never rewrite them.
                for secret in (state.ctx.secrets.jwt, state.ctx.secrets.anon, state.ctx.secrets.service, state.ctx.secrets.root_key):
                    require(secret.encode() not in out and secret.encode() not in err, 'IDENTITY')
                require(not any(marker in out or marker in err for marker in (b'://', b'PASSWORD=', b'SECRET=', b'ANON_KEY=', b'SERVICE_KEY=')), 'IDENTITY')
                item['logs'] = digest(response.body); kind = 'logs'
                facts = {'role': role, 'logs_sha256': item['logs'], 'stdout_sha256': digest(out), 'stderr_sha256': digest(err), 'bytes': len(response.body), 'complete': True}
            elif endpoint == 'inspect':
                require(status == 200, 'IDENTITY'); facts = inspector(load_json(response.body), item, state)
                if not facts['running'] and facts['exit_code'] != 0: failed = True
            elif endpoint == 'delete': require(status == 204, 'IDENTITY'); item['deleted'] = True; kind = 'delete'; facts = {'role': role, 'exit_code': item['exit'], 'logs_sha256': item['logs']}
            else: raise ProtocolError('UNSUPPORTED')
            new = replace(new, containers=tuple(items))
    except (ProtocolError, ValueError, KeyError, StopIteration, TypeError):
        failed = True; facts = {}; kind = 'transport_error'; new = state
    event = {'version': 1, 'binding': state.binding, 'seq': len(state.events) + 1, 'at': at, 'request_id': request_id, 'method': decision.request.method, 'endpoint_id': endpoint, 'request_sha256': decision.before, 'decision': 'DENY' if failed else 'ALLOW', 'reason_id': 'OBSERVATION_FAILED' if failed else 'VALIDATED', 'resource_id': target or None, 'request_before_sha256': decision.before, 'request_after_sha256': decision.after, 'response_status': None if daemon_response is None else daemon_response.status, 'response_sha256': None if daemon_response is None else digest(daemon_response.raw), 'observation': {'kind': kind, 'facts': facts}}
    event = validate_record(schema, {**event, **extra})
    return replace(new, events=state.events + (event,), failed=state.failed or failed), event


def ledger(state):
    return b''.join(canonical(event) for event in state.events)


def serve(listener, upstream, *, binding, profile, stop, protected, ctx, retain):
    # Fixed source-owned transport, delayed solely to keep pure imports acyclic.
    from witness_docker_transport import serve as owned_serve
    return owned_serve(listener, upstream, binding=binding, profile=profile,
                       stop=stop, protected=protected, ctx=ctx, retain=retain)


def validate_ledger(events, jobs, *, binding, protected, profile, reader):
    """Replay fixed safe facts and independently retained event/log references.

    reader is the proof's explicit-root hash-checking artifact reader. It has no
    runtime callback. Bootstrap wait_event is log EOF, never client/CLI exit.
    """
    return _validate_ledger(events, jobs, binding=binding, protected=protected,
        profile=profile, reader=reader, schema='GatewayEvent', transformation=TRANSFORM,
        changed=('create',))


def _validate_ledger(events, jobs, *, binding, protected, profile, reader, schema,
                     transformation, changed):
    require(profile == p.fixed_profile() and callable(reader), 'PROFILE')
    require(type(events) in (tuple, list) and 1 <= len(events) <= 10000, 'LIMIT')
    require(type(protected) is frozenset, 'TYPE')
    sequence, images, containers, network, volume = [], set(), {}, '', False
    shapes = {'ping': ('api_version', 'server_api_version', 'head_fallback'), 'db-absent': ('absent',), 'volume-absent': ('absent',), 'network-conflict': ('absent',), 'image': ('role', 'image_id', 'repo_digest'), 'network': ('network_id',), 'volume-create': ('volume',), 'create': ('role', 'network_id', 'transformation'), 'start': ('role',), 'logs': ('role', 'logs_sha256', 'stdout_sha256', 'stderr_sha256', 'bytes', 'complete'), 'inspect': ('role', 'running', 'exit_code'), 'delete': ('role', 'exit_code', 'logs_sha256')}
    seen_requests, absent, version = set(), False, ''
    for index, raw in enumerate(events, 1):
        event = validate_record(schema, raw); validate_binding(event['binding'], binding)
        require(event['seq'] == index and event['decision'] == 'ALLOW' and event['reason_id'] == 'VALIDATED' and event['request_id'] not in seen_requests, 'IDENTITY'); seen_requests.add(event['request_id'])
        endpoint = event['endpoint_id']; require(endpoint in shapes, 'UNSUPPORTED'); facts = event['observation']['facts']
        kind = {'create': 'create', 'volume-create': 'create', 'start': 'start', 'logs': 'logs', 'delete': 'delete'}.get(endpoint, 'inspect')
        require(event['observation']['kind'] == kind, 'SHAPE')
        method = {'create': 'POST', 'volume-create': 'POST', 'network-conflict': 'POST', 'start': 'POST', 'delete': 'DELETE'}.get(endpoint, 'GET')
        require(event['method'] in ('GET', 'HEAD') if endpoint == 'ping' else event['method'] == method, 'SHAPE')
        require(set(facts) == set(shapes[endpoint]), 'SHAPE'); target = event['resource_id']
        require(target not in protected and event['response_status'] is not None and event['request_sha256'] == event['request_before_sha256'], 'IDENTITY')
        if endpoint not in changed: require(event['request_before_sha256'] == event['request_after_sha256'], 'HASH')
        if endpoint == 'ping':
            require(facts['api_version'] in ('', *API_VERSIONS) and type(facts['head_fallback']) is bool, 'UNSUPPORTED')
            require(facts['server_api_version'] == (p.DAEMON_API_VERSION if facts['api_version'] else ''), 'UNSUPPORTED')
            if facts['api_version']: require(version in ('', facts['api_version']), 'IDENTITY'); version = facts['api_version']
            require(event['response_status'] in ((404, 405) if facts['head_fallback'] else (200,)), 'IDENTITY')
        else:
            require(bool(version), 'IDENTITY')
            if endpoint in ('db-absent', 'volume-absent', 'network-conflict'):
                require(event['response_status'] == (409 if endpoint == 'network-conflict' else 404) and facts['absent'] is (endpoint != 'network-conflict'), 'IDENTITY')
                require(target == {'db-absent': p.DB_CONTAINER_NAME, 'volume-absent': p.VOLUME, 'network-conflict': p.NETWORK}[endpoint], 'IDENTITY')
                if endpoint == 'network-conflict': require(bool(network), 'IDENTITY')
                if endpoint == 'db-absent': require(not containers, 'IDENTITY')
                if endpoint == 'volume-absent': require(not volume, 'IDENTITY'); absent = True
            elif endpoint == 'network':
                require(event['response_status'] == 200 and not containers and target == facts['network_id'] and network in ('', target), 'IDENTITY'); network = hex_value(target)
            elif endpoint == 'image':
                pin = next((i for i in p.IMAGES if i.role == facts['role']), None)
                require(pin is not None and target == pin.reference and facts['image_id'] == pin.image_id and facts['repo_digest'] == pin.repo_digest and event['response_status'] == 200, 'IDENTITY'); images.add(pin.role)
            elif endpoint == 'volume-create': require(absent and not volume and target == p.VOLUME and facts['volume'] == p.VOLUME and event['response_status'] == 201, 'IDENTITY'); volume = True
            elif endpoint == 'create':
                role = facts['role']; hex_value(target)
                require(role in images and role not in containers and network and volume and facts['network_id'] == network and facts['transformation'] == transformation and event['response_status'] == 201, 'IDENTITY')
                require(target != network and target not in [v['id'] for v in containers.values()], 'IDENTITY')
                require((role == 'db' and not containers) or (role == 'storage' and set(containers) == {'db'} and containers['db']['started'] and containers['db']['inspected']) or (role == 'auth' and set(containers) == {'db', 'storage'} and containers['storage']['deleted']), 'IDENTITY')
                require(event['request_before_sha256'] != event['request_after_sha256'], 'HASH')
                containers[role] = {'id': target, 'started': False, 'inspected': False, 'logs': '', 'exit': None, 'deleted': False}
            else:
                role = facts['role']; item = containers.get(role)
                require(item is not None and item['id'] == target and not item['deleted'], 'IDENTITY')
                if endpoint == 'start': require(not item['started'] and event['response_status'] == 204, 'IDENTITY'); item['started'] = True
                elif endpoint == 'logs':
                    require(role != 'db' and item['started'] and not item['logs'] and facts['complete'] is True and event['response_status'] == 200, 'IDENTITY')
                    integer(facts['bytes'], 0, 8 * 1024 * 1024)
                    for key in ('logs_sha256', 'stdout_sha256', 'stderr_sha256'): hex_value(facts[key])
                    item['logs'] = facts['logs_sha256']
                elif endpoint == 'inspect':
                    require(item['started'] and type(facts['running']) is bool and event['response_status'] == 200, 'TYPE'); integer(facts['exit_code'], -255, 255); item['inspected'] = True
                    if not facts['running']: require(role != 'db' and item['logs'] and facts['exit_code'] == 0, 'IDENTITY'); item['exit'] = 0
                elif endpoint == 'delete':
                    require(role != 'db' and item['logs'] and item['exit'] == 0 and type(facts['exit_code']) is int and facts['exit_code'] == 0 and facts['logs_sha256'] == item['logs'] and event['response_status'] == 204, 'IDENTITY'); item['deleted'] = True
        sequence.append(event)
    require(set(containers) == {'db', 'storage', 'auth'} and all(containers[r]['deleted'] for r in ('storage', 'auth')), 'IDENTITY')
    require(type(jobs) in (tuple, list) and len(jobs) == 2, 'SHAPE')
    for job, role in zip(jobs, ('storage', 'auth')):
        job = validate_record('JobEvidence', job); validate_binding(job['binding'], binding)
        pin = next(i for i in p.IMAGES if i.role == role)
        require(job['role'] == role and job['container_id'] == containers[role]['id'] and job['image_id'] == pin.image_id and job['repo_digest'] == pin.repo_digest and job['network_id'] == network and job['command_profile'] == role + '-migrate', 'IDENTITY')
        order = []
        for key, endpoint in (('created_event', 'create'), ('started_event', 'start'), ('wait_event', 'logs'), ('inspected_exit_event', 'inspect'), ('delete_event', 'delete')):
            raw = reader(job[key]); require(digest(raw) == job[key]['sha256'], 'HASH'); retained = load_json(raw)
            require(retained in sequence and canonical(retained) == raw and retained['endpoint_id'] == endpoint and retained['resource_id'] == job['container_id'], 'IDENTITY'); order.append(retained['seq'])
            if endpoint == 'inspect': require(retained['observation']['facts']['running'] is False and type(retained['observation']['facts']['exit_code']) is int and retained['observation']['facts']['exit_code'] == 0, 'IDENTITY')
        require(order == sorted(set(order)), 'IDENTITY')
        logs = reader(job['logs']); require(digest(logs) == job['logs']['sha256'] == containers[role]['logs'], 'HASH'); out, err = multiplex(logs)
        facts = next(v['observation']['facts'] for v in sequence if v['endpoint_id'] == 'logs' and v['resource_id'] == job['container_id'])
        require(facts['bytes'] == len(logs) and facts['stdout_sha256'] == digest(out) and facts['stderr_sha256'] == digest(err), 'HASH')
        require(not any(marker in out or marker in err for marker in (b'://', b'PASSWORD=', b'SECRET=', b'ANON_KEY=', b'SERVICE_KEY=')), 'IDENTITY')
    return {'status': 'PASS', 'ledger_sha256': digest(b''.join(canonical(v) for v in sequence)), 'events': len(sequence), 'jobs': 2}
