"""Witness wire/artifact schemas only. No runtime, environment or default goal."""
import hashlib
from datetime import datetime
import json
import math
import os
from pathlib import Path
import re
import stat
import time
from types import MappingProxyType

_SURROGATE = re.compile(r'[\ud800-\udfff]')

SOURCE_FILES = ('scripts/local/next-ten/witness_protocol.py',)
PROJECT = 'terroir-next-ten-witness-20261015'
VOLUME = 'supabase_db_' + PROJECT
MAX_BYTES, MAX_DEPTH, MAX_NODES = 16 * 1024 * 1024, 64, 1000000
ERRORS = ('JSON_INVALID', 'JSON_DUPLICATE', 'JSON_NONFINITE', 'LIMIT', 'SHAPE', 'TYPE', 'VALUE', 'BINDING', 'PATH', 'PERMISSION', 'EXISTS', 'HASH', 'UNSUPPORTED', 'SOURCE', 'PROFILE', 'IDENTITY', 'IO')
PRESENT_PHASE_IDS = tuple(f'P{cycle}_{direction}_{n:04}' for cycle in range(1, 6)
                          for direction, numbers in (('D', (168,167,166,165,164)), ('U', (164,165,166,167,168))) for n in numbers)
PRESENT_STAGES = ('W168_U2_READBACK',) + tuple('W_' + phase for phase in PRESENT_PHASE_IDS) + ('W_PRESENT_READBACK',)
PHASE_IDS = ('INSTALLED_IDENTITY', 'BOOTSTRAP_IDENTITY', 'FOUNDATION_HISTORY', 'FINAL_HISTORY', 'I0', 'FOUNDATION123', 'UP12', 'UP5', 'DOWN5', 'DOWN12', 'REAPPLY12', 'REAPPLY5', 'FINAL_READBACK', 'I1', 'SHUTDOWN') + tuple(f'{cycle}_{n:04}' for cycle in ('U1', 'D1', 'U2') for n in range(152, 169)) + PRESENT_PHASE_IDS + ('PRESENT_READBACK',)
STAGES = ('I0', 'I1', 'W123', 'W163', 'W168_U1', 'W163_D5', 'W123_D12', 'W168_U2', 'W168_U2_READBACK') + tuple('W_' + phase for phase in PHASE_IDS if phase[:3] in ('U1_', 'D1_', 'U2_')) + PRESENT_STAGES[1:]
KEY_TAGS = ('namespace', 'schema', 'role', 'relation', 'type', 'function', 'constraint', 'column', 'trigger', 'internal_fk', 'policy', 'index', 'extension', 'collation', 'language', 'operator', 'operator_class', 'operator_family', 'access_method', 'rewrite', 'default_acl', 'sequence', 'dependency', 'system_column', 'whole_row', 'whole_object', 'no_parent', 'public_role', 'dropped_column', 'aggregate', 'transform', 'cast', 'toast')


class ProtocolError(ValueError):
    def __init__(self, code):
        self.code = code if code in ERRORS else 'UNSUPPORTED'
        super().__init__(self.code)


def require(condition, code='VALUE'):
    if not condition: raise ProtocolError(code)


def exact(value, keys):
    require(type(value) is dict and set(value) == set(keys), 'SHAPE')
    return value


def integer(value, minimum=0, maximum=9223372036854775807):
    require(type(value) is int, 'TYPE'); require(minimum <= value <= maximum, 'VALUE'); return value


def text(value, maximum=1048576):
    require(type(value) is str, 'TYPE')
    require(len(value) <= maximum and _SURROGATE.search(value) is None, 'LIMIT'); return value


def hex_value(value, length=64):
    text(value, length); require(re.fullmatch('[0-9a-f]{' + str(length) + '}', value) is not None); return value


def enum(value, values):
    require(type(value) is str and value in values); return value


def json_value(value):
    count = 0
    def visit(item, depth):
        nonlocal count
        count += 1; require(depth <= MAX_DEPTH and count <= MAX_NODES, 'LIMIT')
        if item is None or type(item) is bool: return
        if type(item) is int: integer(item, -9223372036854775808); return
        if type(item) is float: require(math.isfinite(item), 'JSON_NONFINITE'); return
        if type(item) is str: text(item); return
        if type(item) is list:
            require(len(item) <= 100000, 'LIMIT')
            for child in item: visit(child, depth + 1)
            return
        require(type(item) is dict, 'TYPE'); require(len(item) <= 10000, 'LIMIT')
        for key, child in item.items(): text(key, 4096); visit(child, depth + 1)
    visit(value, 0); return value


def canonical(value):
    json_value(value)
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')
    require(len(raw) <= MAX_BYTES, 'LIMIT'); return raw


def digest(raw):
    require(type(raw) is bytes, 'TYPE'); return hashlib.sha256(raw).hexdigest()


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'JSON_DUPLICATE'); result[key] = value
    return result


def _nonfinite(_value): raise ProtocolError('JSON_NONFINITE')


def decode(raw, schema_id):
    require(type(raw) is bytes, 'TYPE'); require(0 < len(raw) <= MAX_BYTES, 'LIMIT')
    try: value = json.loads(raw.decode('utf-8'), object_pairs_hook=_pairs, parse_constant=_nonfinite)
    except ProtocolError: raise
    except (ValueError, UnicodeError, RecursionError): raise ProtocolError('JSON_INVALID') from None
    return validate_record(schema_id, value)


def _bool(value): require(type(value) is bool, 'TYPE')
def _one(value): require(type(value) is int and value == 1, 'VALUE')
def _true(value): require(value is True, 'VALUE')
def _nullable(validator): return lambda value: None if value is None else validator(value)
def _record(name): return lambda value: _validate(name, value)
def _choice(*values): return lambda value: enum(value, values)
def _array(validator, maximum=100000):
    def check(value):
        require(type(value) is list, 'TYPE'); require(len(value) <= maximum, 'LIMIT')
        for item in value: validator(item)
    return check

def _map(value):
    require(type(value) is dict, 'TYPE'); json_value(value)

def _qualified(value):
    require(type(value) is list and 1 <= len(value) <= 32, 'SHAPE'); enum(value[0], KEY_TAGS); json_value(value)

def _path(value):
    text(value, 4096); path = Path(value)
    require(path.anchor == '/' and '..' not in path.parts and '\x00' not in value and str(path) == value, 'PATH')

def _source_path(value):
    text(value, 4096); path = Path(value)
    require(not path.is_absolute() and '..' not in path.parts and '\x00' not in value and str(path) == value and len(path.parts) > 1, 'PATH')

def _migration(value):
    exact(value, ('path', 'sha256')); _source_path(value['path']); hex_value(value['sha256'])
    require(re.fullmatch(r'supabase/migrations/(?:down/)?[0-9]{4}_[a-z0-9_]+(?:\.down)?\.sql', value['path']) is not None, 'SOURCE')


def _source_files(value):
    require(type(value) is dict and bool(value), 'SHAPE')
    for key, sha in value.items(): _source_path(key); hex_value(sha)


def _time(value):
    text(value, 64)
    require(re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)', value) is not None)
    try: return datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError: raise ProtocolError('VALUE') from None


S = {'version': _one, 'binding': _record('Binding')}
R = _record('ArtifactRef'); RS = _array(R); H = hex_value; J = json_value; T = text
SCHEMAS = MappingProxyType({name: MappingProxyType(fields) for name, fields in {
 'ArtifactRef': {'path': _path, 'sha256': H},
 'Source': {'revision': lambda v: H(v, 40), 'tree_sha256': H, 'committed': _true, 'revision_role': _choice('exact-committed-source')},
 'Binding': {'version': _one, 'attempt_id': lambda v: H(v, 32), 'challenge': lambda v: H(v, 32), 'source': _record('Source'), **{k: H for k in ('profile_sha256', 'manifest_sha256', 'installed_identity_sha256', 'protected_inventory_sha256')}},
 'ObjectAddress': {'classid': lambda v: integer(v, 1, 4294967295), 'objid': lambda v: integer(v, 1, 4294967295), 'objsubid': lambda v: integer(v, -32768, 2147483647)},
 'QualifiedKey': {},
 'ResourceIds': {'project': _choice(PROJECT), 'db_container': H, 'network': H, 'volume': _choice(VOLUME), 'jobs': _array(H, 2)},
 'Check': {'id': T, 'input_sha256s': _array(H), 'actual': J, 'expected': J, 'equal': _bool},
 'ServerPin': {'version_num': lambda v: integer(v, 170000, 179999), 'version': T, 'encoding': _choice('UTF8'), 'integer_datetimes': _true},
 'RawCatalog': {'version': _one, 'server': _record('ServerPin'), 'scope': _array(T, 5), 'catalog_fields': _map, 'rows': _array(_record('CatalogRow')), 'installation': _array(_record('InstallationRow'), 4)},
 'CatalogRow': {'catalog': T, 'values': _map},
 'InstallationRow': {'role_name': _choice('PUBLIC', 'anon', 'authenticated', 'service_role'), 'is_grantable': _bool},
 'FieldSpec': {k: T for k in ('catalog', 'column', 'scalar_kind', 'reference_kind', 'null_rule', 'semantic_rule', 'sensitive_rule')},
 'CatalogCapture': {**S, 'cluster': _choice('installed', 'witness'), 'stage': lambda v: enum(v, STAGES), 'resources': _map, 'query_sha256': H, 'field_manifest_sha256': H, 'raw_catalog': R, 'command_receipt': R},
 'LayoutEvent': {'phase_id': lambda v: enum(v, PHASE_IDS), 'relation_key': _qualified, 'incarnation': T, 'operation': _choice('CREATE_TABLE', 'ADD_COLUMNS', 'DROP_COLUMNS', 'DROP_TABLE'), 'columns': _array(J), 'before_capture': R, 'after_capture': R},
 'LayoutEvidence': {**S, 'cluster': _choice('installed', 'witness'), 'source_files': _source_files, 'captures': RS, 'events': _array(_record('LayoutEvent'))},
 'PresentLayoutCapture': {'stage': lambda v: enum(v, PRESENT_STAGES), 'raw_catalog': R},
 'PresentLayoutStep': {'phase_id': lambda v: enum(v, PRESENT_PHASE_IDS), 'source_path': _source_path, 'source_sha256': H, 'before_capture': R, 'after_capture': R, 'command': R},
 'PresentLayoutEvidence': {**S, 'route': _choice('PRESENTLAYOUTCONFORMANCE'), 'program': R, 'source_files': _source_files, 'captures': _array(_record('PresentLayoutCapture'), 52), 'steps': _array(_record('PresentLayoutStep'), 50), 'readback_command': R},
 'PresentLayoutReport': {**S, 'route': _choice('present-layout-conformance'), 'past_execution_proven': lambda v: require(v is False), 'execution_admission': lambda v: require(v is False), 'program_sha256': H, 'source_files': _source_files, 'standard_layout_sha256': H, 'capture_hashes': _array(H, 52), 'checks': _array(_record('Check')), 'terminal_layouts': J, 'status': _choice('PASS', 'FAIL')},
 'SemanticCatalog': {**S, 'capture_sha256': H, 'field_manifest_sha256': H, **{k: J for k in ('objects', 'reference_map', 'attribute_map', 'raw_layout', 'ri_topology')}},
 'ComparisonReport': {**S, 'inputs': RS, 'validator_sources': _source_files, 'layout_reports': RS, 'identity_coverage': J, 'checks': _array(_record('Check')), 'status': _choice('PASS', 'FAIL')},
 'GatewayEvent': {**S, 'seq': lambda v: integer(v, 1), 'at': _time, 'request_id': lambda v: H(v, 32), 'method': _choice('GET', 'POST', 'DELETE', 'HEAD'), 'endpoint_id': T, 'request_sha256': H, 'decision': _choice('ALLOW', 'DENY'), 'reason_id': T, 'resource_id': _nullable(T), 'request_before_sha256': H, 'request_after_sha256': H, 'response_status': _nullable(lambda v: integer(v, 100, 599)), 'response_sha256': _nullable(H), 'observation': _record('Observation')},
 'Observation': {'kind': _choice('create', 'start', 'inspect', 'exec', 'logs', 'delete', 'transport_error'), 'facts': _map},
 'JobEvidence': {**S, 'role': _choice('storage', 'auth'), 'container_id': H, 'image_id': lambda v: _image_id(v), 'repo_digest': T, 'network_id': H, 'command_profile': _choice('storage-migrate', 'auth-migrate'), **{k: R for k in ('created_event', 'started_event', 'wait_event', 'inspected_exit_event', 'logs', 'delete_event')}},
 'CommandObservation': {**S, 'phase_id': lambda v: enum(v, PHASE_IDS), 'command_id': T, 'worker_pid': _nullable(lambda v: integer(v, 1, 2147483647)), 'worker_pgid': _nullable(lambda v: integer(v, 1, 2147483647)), 'worker_exit': _nullable(lambda v: integer(v, -255, 255)), 'control': R, 'group_absent': _bool},
 'CommandReceipt': {**S, 'phase_id': lambda v: enum(v, PHASE_IDS), 'command_id': T, 'argv': _array(lambda v: text(v, 8192), 128), 'stdin': _nullable(R), 'started_at': _time, 'completed_at': _time, **{k: _nullable(lambda v: integer(v, 1, 2147483647)) for k in ('worker_pid', 'worker_pgid', 'child_pid', 'child_pgid')}, **{k: _nullable(lambda v: integer(v, -255, 255)) for k in ('worker_exit', 'child_exit')}, 'stdout': R, 'stderr': R, 'observation': R, 'timed_out': _bool, 'cancelled': _bool, 'reaped': _bool, 'gateway_ledger_sha256': H},
 'Phase': {'id': lambda v: enum(v, PHASE_IDS), 'direction': _choice('FOUNDATION', 'UP', 'DOWN', 'READBACK', 'SHUTDOWN'), 'migrations': _array(_migration, 140), 'input': _nullable(R), 'command': R, 'catalogs': RS, 'jobs': RS},
 'AttemptIndex': {**S, **{k: R for k in ('profile', 'protected_before', 'protected_after', 'installed_before', 'installed_after', 'resources', 'gateway', 'comparison', 'shutdown', 'controller_launch', 'controller_wait')}, 'phases': RS, 'controller_exit': lambda v: integer(v, -255, 255), 'status': _choice('PASS', 'FAIL')},
 'ConformanceRecord': {'version': _one, 'kind': _choice('next-ten-witness-schema-conformance'), 'source': _record('Source'), 'migrations': _array(_migration, 140), 'installed_identities': _map, 'rehearsal_identities': _record('ResourceIds'), **{k: R for k in ('captured_application', 'installed_before', 'installed_after', 'rehearsal_catalog', 'comparison', 'legacy_provenance')}}
}.items()})


def _two(value): require(type(value) is int and value == 2, 'TYPE')


_EPOCH = _choice('prefixture', 'ready')
_V2 = {'version': _two, 'epoch': _EPOCH}


def _v2_source_files(value):
    # Deferred until a record is validated: protocol and the engine can import
    # each other without import-time IO or a second path-policy implementation.
    from witness_engine import file_map
    file_map(value)


_V2_SCHEMAS = {
 'SourceInventoryV2': {'version': _two, 'kind': _choice('next-ten-witness-execution-inventory-v2'),
    'source': _record('Source'), 'engine_id': _choice('next-ten-witness-replay-v2-1'),
    'object_format': _choice('sha1', 'sha256'), 'engine_files': _v2_source_files,
    'execution_files': _v2_source_files, 'git_blobs': _map},
 'ParentBeforeV2': {**_V2, 'kind': _choice('next-ten-witness-parent-before'), 'root': _path,
    'binding': _record('Binding'), 'expected_source': _record('Source'),
    **{k: _map for k in ('expected_installed', 'expected_legacy', 'source_refs')},
    'execution_inventory': R, 'engine_id': _choice('next-ten-witness-replay-v2-1'),
    'creation_label': H, 'disposal_policy_sha256': H, 'preflight': R, 'prior_origin': _nullable(R),
    'owner_launch': R, 'owner_handoff': R, 'owner_nonce': H,
    'prepared_at': _time, 'preparation_completed_at': _time, 'deadline_at': _time},
 'ParentPublishedV2': {**_V2, 'kind': _choice('next-ten-witness-parent-published'),
    'root': _path, 'binding': _record('Binding'),
    **{k: R for k in ('before', 'created', 'identity', 'checkpoint', 'execution_inventory',
                     'controller_wait', 'conformance')}, 'published_at': _time},
 'NativePolicyV2': {**_V2, 'creation_label': H, 'restart_policy': _map,
    'policy_id': _choice('next-ten-witness-native-v2-1')},
 'GatewayEventV2': {**SCHEMAS['GatewayEvent'], **_V2, 'native_policy_sha256': H,
    **{k: R for k in ('native_request','effective_request')}, 'daemon_response': _nullable(R)},
 'OriginalSnapshotV2': {**_V2, 'binding': _record('Binding'), 'stage': _choice('I0','I1'),
    **{k: R for k in ('catalog','identity','preservation')}, 'recipe': _map, 'observation': _map},
 'CommandObservationV2': {**SCHEMAS['CommandObservation'], **_V2},
 'CommandReceiptV2': {**SCHEMAS['CommandReceipt'], **_V2},
 'CatalogCaptureV2': {**SCHEMAS['CatalogCapture'], **_V2},
 'AttemptIndexV2': {**SCHEMAS['AttemptIndex'], **_V2, 'disposal_checkpoint': R},
 'ConformanceRecordV2': {**SCHEMAS['ConformanceRecord'], **_V2,
    'kind': _choice('next-ten-witness-schema-conformance-v2')},
}
SCHEMAS = MappingProxyType({**SCHEMAS,
    **{name: MappingProxyType(fields) for name,fields in _V2_SCHEMAS.items()}})

SCHEMA_IDS = tuple(SCHEMAS)


def _image_id(value):
    text(value, 71); require(value.startswith('sha256:')); H(value[7:])


def _validate(kind, value):
    require(type(kind) is str and kind in SCHEMAS, 'UNSUPPORTED')
    if kind == 'QualifiedKey': _qualified(value); return
    spec = SCHEMAS[kind]; exact(value, spec)
    for key, validator in spec.items(): validator(value[key])
    if kind == 'Binding': require(value['attempt_id'] != value['challenge'], 'BINDING')
    if kind == 'ResourceIds': require(len(value['jobs']) == 2 and len(set([value['db_container'], value['network'], *value['jobs']])) == 4, 'IDENTITY')
    if kind == 'RawCatalog': require(value['scope'] == ['auth', 'public', 'scope_internal', 'stock_internal', 'storage'], 'SHAPE')
    if kind == 'Check': require(value['equal'] is (canonical(value['actual']) == canonical(value['expected'])), 'VALUE')
    if kind in ('CatalogCapture', 'CatalogCaptureV2'):
        if value['cluster'] == 'witness': _validate('ResourceIds', value['resources']); require(value['stage'].startswith('W'))
        else: require(value['stage'] in ('I0', 'I1'))
    if kind in ('CommandReceipt', 'CommandReceiptV2'): require(_time(value['completed_at']) >= _time(value['started_at']))
    if kind in ('GatewayEvent', 'GatewayEventV2'): require((value['response_status'] is None) == (value['response_sha256'] is None))
    if kind == 'GatewayEventV2': require((value['daemon_response'] is None) == (value['response_sha256'] is None))
    if kind in ('ConformanceRecord', 'ConformanceRecordV2'): require(len(value['migrations']) == 140 and len({r['path'] for r in value['migrations']}) == 140, 'SOURCE')


def validate_record(kind, value):
    json_value(value); _validate(kind, value)
    # Fresh caller-owned data; no shared mutable schema/record values escape.
    return json.loads(canonical(value))


def validate_binding(actual, expected):
    require(validate_record('Binding', actual) == validate_record('Binding', expected), 'BINDING')



def validate_resources(actual, *, protected):
    value = validate_record('ResourceIds', actual)
    require(type(protected) in (tuple, list, set, frozenset) and all(type(item) is str for item in protected), 'TYPE')
    require(not set([value['db_container'], value['network'], value['volume'], *value['jobs']]) & set(protected), 'IDENTITY')
    return value

def read_budget(deadline):
    if deadline is not None:
        require(type(deadline) is float and math.isfinite(deadline) and time.monotonic()<deadline,'LIMIT')


def validate_root(root, *, deadline=None):
    read_budget(deadline)
    require(type(root) is Path or isinstance(root, Path), 'PATH')
    _path(str(root)); require(not root.is_relative_to('/Users/zero/.claude/goal-state/terroir-next-ten-20261014'), 'PATH')
    current = root
    while True:
        read_budget(deadline)
        try: info = current.lstat()
        except OSError: raise ProtocolError('PATH') from None
        require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode), 'PATH')
        if current == root: require(stat.S_IMODE(info.st_mode) == 0o700 and info.st_uid == os.getuid(), 'PERMISSION')
        if current == current.parent: break
        current = current.parent
    read_budget(deadline);return root


def read_ref(ref, *, root, limit, deadline=None):
    read_budget(deadline)
    ref = validate_record('ArtifactRef', ref); validate_root(root,deadline=deadline); integer(limit, 1, MAX_BYTES)
    path = Path(ref['path']); require(path.is_relative_to(root) and path != root, 'PATH')
    parent = path.parent
    while parent != root:
        read_budget(deadline);validate_root(parent,deadline=deadline); parent = parent.parent
    try:
        read_budget(deadline)
        before = path.lstat()
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'PATH')
        require(stat.S_IMODE(before.st_mode) == 0o600 and before.st_uid == os.getuid(), 'PERMISSION')
        require(before.st_size <= limit, 'LIMIT')
        read_budget(deadline) # PRE-OPEN; active readonly opens cannot block on a swapped FIFO.
        flags=os.O_RDONLY|os.O_NOFOLLOW|(os.O_NONBLOCK if deadline is not None else 0)
        with os.fdopen(os.open(path, flags), 'rb') as stream:
            opened = os.fstat(stream.fileno()); require((before.st_dev, before.st_ino) == (opened.st_dev, opened.st_ino) and opened.st_nlink == 1, 'PATH')
            if deadline is not None:require(stat.S_ISREG(opened.st_mode) and stat.S_IMODE(opened.st_mode)==0o600 and opened.st_uid==os.getuid(),'PERMISSION')
            read_budget(deadline) # PRE-CONTENT. The remaining tail is this same bounded file only.
            raw = stream.read(limit + 1); after = os.fstat(stream.fileno())
        require((opened.st_size, opened.st_mtime_ns, opened.st_nlink, opened.st_mode) == (after.st_size, after.st_mtime_ns, after.st_nlink, after.st_mode), 'IO')
    except ProtocolError: raise
    except OSError: raise ProtocolError('IO') from None
    require(len(raw) <= limit, 'LIMIT'); require(digest(raw) == ref['sha256'], 'HASH');read_budget(deadline);return raw


_NAMES = {name: name + '.json' for name in ('profile', 'manifest', 'protected-before', 'protected-after', 'installed-before', 'installed-after', 'resources', 'gateway', 'comparison', 'shutdown', 'controller-launch', 'controller-exit', 'controller-result', 'attempt-index', 'conformance', 'legacy-provenance', 'layout-installed', 'layout-witness', 'layout-present', 'present-program', 'present-evidence')}
_NAMES['native-egress'] = 'native-network.sb'
_NAMES['rehearsal-catalog'] = 'rehearsal-catalog.json'
for _name in ('layout-witness-evidence', 'layout-witness-report', 'egress-probe'):
    _NAMES[_name] = _name + '.json'
_NAMES.update({'capture:' + stage: 'capture-' + stage + '.json' for stage in STAGES})
_NAMES.update({'capture:' + stage + ':' + stream: 'capture-' + stage + '.' + stream
              for stage in STAGES for stream in ('stdout', 'stderr', 'input', 'receipt', 'control', 'observation')})
_NAMES.update({'capture:' + stage + ':preservation:' + stream:
              'capture-' + stage + '.preservation.' + stream
              for stage in ('I0', 'I1') for stream in ('stdout', 'stderr', 'input', 'receipt', 'control', 'observation')})
_NAMES.update({'phase:' + phase + ':' + stream: 'phase-' + phase + '.' + stream for phase in PHASE_IDS for stream in ('stdout', 'stderr', 'input', 'receipt.json', 'control', 'observation')})
_NAMES.update({'gateway:event:' + str(seq): f'gateway-event-{seq:05}.json' for seq in range(1, 10001)})
_NAMES.update({'gateway:' + stream + ':' + str(seq): f'gateway-{stream}-{seq:05}.raw'
              for stream in ('request','effective','response') for seq in range(1, 10001)})
_NAMES.update({'phase-record:' + str(seq): f'phase-record-{seq:03}.json' for seq in range(1, 513)})
_NAMES.update({'controller:' + stream: 'controller.' + stream for stream in ('stdout', 'stderr')})
_NAMES.update({'shutdown:' + name: 'shutdown.' + name for name in ('stdout', 'stderr', 'protected-before', 'protected-after')})
_NAMES.update({'staged:' + phase + ':' + str(seq): f'staged-{phase}-{seq:03}.sql'
              for phase in ('before', 'after') for seq in range(1, 124)})
_NAMES.update({'legacy:' + group + ':' + name: 'legacy-' + group + '-' + name + '.json'
              for group in ('foundation', 'canonical') for name in ('receipt', 'launch', 'source_pins')})
_NAMES.update({'legacy:' + name: 'legacy-' + name + '.json'
              for name in ('retained_schema', 'retained_trial', 'projection_inventory')})
_NAMES.update({'job:' + role + ':' + field: 'job-' + role + '.' + field for role in ('storage', 'auth') for field in ('create', 'start', 'wait', 'inspect', 'stdout', 'stderr', 'logs', 'delete', 'evidence')})
_NAMES['disposal-resource-checkpoint'] = 'disposal-resource-checkpoint.json'
ARTIFACT_NAMES = MappingProxyType(_NAMES)


def write_new(root, name_id, raw):
    validate_root(root); require(type(name_id) is str and name_id in ARTIFACT_NAMES, 'UNSUPPORTED'); require(type(raw) is bytes, 'TYPE'); require(len(raw) <= MAX_BYTES, 'LIMIT')
    path = root / ARTIFACT_NAMES[name_id]
    try:
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
            stream.write(raw); stream.flush(); os.fsync(stream.fileno())
        directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try: os.fsync(directory)
        finally: os.close(directory)
    except FileExistsError: raise ProtocolError('EXISTS') from None
    except OSError: raise ProtocolError('IO') from None
    ref = {'path': str(path), 'sha256': digest(raw)}
    require(read_ref(ref, root=root, limit=MAX_BYTES) == raw, 'IO'); return ref
