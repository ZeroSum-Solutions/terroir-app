"""Fixed next-ten evidence contract. Future runtime fixtures are intentionally required.

Private manifest: runtime-manifest.json in GOAL, exact FIELDS below; no commands.
Private reviews: reviews/<criterion>.<kind>.json, .provenance.json; review packet
has version, criterion, source, status='approved', independent=True,
reviewer_session_id, implementer_session_id (different), provenance_sha256,
dispositions=[{id,status: fixed|not_applicable,evidence_sha256}],
reviewed_evidence=[{path,sha256}] (actual attempt artifacts under GOAL).
Claude provenance is its actual result JSON. Codex provenance is raw .jsonl
plus .launch.json with actual argv/exit/source/stdout hash, canonical clean
environment/cwd, pinned launcher/native identity and configuration constraints.
Model/tier are launch-pinned properties; never convert JSONL into Claude JSON.
All verdicts bind criterion/role/tree hash and REVIEW_EXECUTION:<nonce>.
Claude uses the explicit pinned CLI, private .prompt.txt and .launch.json;
per-review .auth-status.json and .auth-launch.json bind a capture <=300s before
that same source/session/execution. Status JSON alone proves no review lane.
Only actual Claude models enter that branch; GPT requires original Codex JSONL.
All required fixtures/reviews must be implemented and independently reviewed;
these interfaces do not assert that such evidence exists today.
"""
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import stat
import time

ROOT = Path(__file__).resolve().parents[3]
GOAL = Path.home() / '.terroir-local/next-ten'
MANIFEST = GOAL / 'runtime-manifest.json'
PROJECT = 'terroir-next-ten-20261014'
API, APP = 'http://127.0.0.1:58621', 'http://127.0.0.1:3130'
PORTS = [3130, 58620, 58621, 58622, 58623, 58624, 58627, 58628, 58629]
CRITERIA = ('T0', *(f'C{x}' for x in range(1, 11)), 'T11')
FIELDS = {'version', 'project', 'worktree', 'source', 'api', 'app', 'ports',
          'network', 'identities', 'ownership_sha256', 'synthetic', 'migrations'}
EXCLUDE = {'.git', 'node_modules', '.tmp', '.next', '.turbo', '__pycache__',
           '.pytest_cache', 'coverage', 'test-results', 'playwright-report', '.DS_Store',
           'tsconfig.tsbuildinfo', 'next-env.d.ts'}
PNPM = ['corepack', 'pnpm@10.34.1']
class Refusal(ValueError):
    pass
def require(condition, reason):
    if not condition:
        raise Refusal(reason)
def digest(value):
    return hashlib.sha256(value).hexdigest()
def budget(deadline):
    require(deadline is None or (type(deadline) is float and math.isfinite(deadline)
        and time.monotonic()<deadline), 'expired absolute read deadline')

def regular(path, base, private=False, limit=16 * 1024 * 1024, *, deadline=None):
    budget(deadline)
    path, base = Path(path), Path(base)
    require(path.is_absolute() and path.is_relative_to(base) and '..' not in path.parts,
            'foreign evidence path')
    parent = path.parent
    while True:
        budget(deadline)
        require(not parent.is_symlink() and parent.is_dir(), 'linked evidence directory')
        if parent == parent.parent: break
        parent = parent.parent
    budget(deadline);before = path.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'linked/nonregular evidence')
    require(not private or stat.S_IMODE(before.st_mode) == 0o600, 'nonprivate evidence')
    require(before.st_size <= limit, 'oversized evidence')
    budget(deadline)
    if deadline is not None:require(type(limit) is int and 0<limit<=16*1024*1024,'invalid active read bound')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | (os.O_NONBLOCK if deadline is not None else 0)), 'rb') as stream:
        actual = os.fstat(stream.fileno())
        require((actual.st_dev, actual.st_ino) == (before.st_dev, before.st_ino)
                and actual.st_nlink == 1 and (not private or stat.S_IMODE(actual.st_mode) == 0o600), 'replaced evidence')
        if deadline is not None:require(stat.S_ISREG(actual.st_mode),'nonregular opened evidence')
        budget(deadline);raw = stream.read(limit + 1)
        require(len(raw) <= limit, 'oversized evidence')
        if deadline is not None:
            after=os.fstat(stream.fileno());current=path.lstat();fields=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_nlink,x.st_uid,x.st_size,x.st_mtime_ns)
            require(fields(before)==fields(actual)==fields(after)==fields(current),'changed evidence')
    budget(deadline);return raw

def read_json(path, base=None, private=True, *, deadline=None):
    value=json.loads(regular(path, GOAL if base is None else base, private,deadline=deadline));budget(deadline);return value

def source_file(relative, *, deadline=None):
    return regular(ROOT / relative, ROOT,deadline=deadline)

def snapshot(revision, tracked=None, dirty=True, *, deadline=None):
    budget(deadline)
    require(bool(re.fullmatch('[0-9a-f]{40}', revision)), 'missing exact source revision')
    records = []
    walking=iter(os.walk(ROOT,followlinks=False))
    while True:
        budget(deadline)
        try:directory,dirs,names=next(walking)
        except StopIteration:break
        dirs[:] = sorted(x for x in dirs if x not in EXCLUDE)
        for name in dirs:
            budget(deadline)
            require(not (Path(directory) / name).is_symlink(), 'linked source directory')
        for name in sorted(names):
            budget(deadline)
            if name in EXCLUDE: continue
            path = Path(directory) / name
            require(not name.startswith('.env') or name.endswith('.example'), 'runtime dotenv source')
            records.append((path.relative_to(ROOT).as_posix(), digest(regular(path, ROOT,deadline=deadline))))
    require(len(records) > 100, 'empty source inventory')
    committed = not dirty and tracked is not None and set(tracked) == {name for name, _ in records}
    budget(deadline)
    result={'revision': revision, 'tree_sha256': digest(json.dumps(records, separators=(',', ':')).encode()),
            'committed': committed, 'revision_role': 'exact-committed-source' if committed else 'HEAD-context-only'}
    budget(deadline);return result

def migrations(*, deadline=None):
    budget(deadline)
    result=[{'path': p.relative_to(ROOT).as_posix(), 'sha256': digest(regular(p, ROOT,deadline=deadline))}
            for p in sorted((ROOT / 'supabase/migrations').glob('*.sql'))]
    budget(deadline);return result

def manifest(path, source, runtime, *, deadline=None):
    budget(deadline)
    require(Path(path) == MANIFEST, 'wrong fixed manifest path')
    value = read_json(MANIFEST,deadline=deadline)
    require(set(value) == FIELDS, 'manifest schema forbids commands or unknown fields')
    require(value['version'] == 1 and value['project'] == PROJECT and value['synthetic'] is True,
            'foreign/non-synthetic manifest')
    require(value['worktree'] == str(ROOT) and value['source'] == source, 'stale manifest source')
    require(value['api'] == API and value['app'] == APP and value['ports'] == PORTS
            and value['network'] == PROJECT + '-loopback', 'wrong runtime target')
    require(value['migrations'] == migrations(deadline=deadline), 'stale migration provenance')
    require(value['ownership_sha256'] == digest(runtime.p.private(runtime.STATE,deadline=deadline)), 'stale ownership binding')
    require(value['identities'] == runtime.owned(**({} if deadline is None else dict(deadline=deadline)))['identities'], 'replaced runtime resources')
    budget(deadline);return value

def required_reviews(criterion):
    kinds = ['opus_max', 'security']
    if criterion != 'T0': kinds.append('typescript')
    if criterion in {'T0', 'C2', 'C3', 'C4', 'C5', 'C6', 'C8', 'C10', 'T11'}:
        kinds.append('database')
    if criterion != 'T0': kinds.append('design')
    return kinds

def fresh_launch(launch, criterion, kind, source, session, raw):
    now = time.time()
    require(type(launch.get('actual_exit')) is int and launch['actual_exit'] == 0
            and launch.get('source') == source and launch.get('criterion') == criterion
            and launch.get('review_kind') == kind and launch.get('session_id') == session
            and launch.get('stdout_sha256') == digest(raw), 'unbound review execution')
    started, ended = launch.get('started_at'), launch.get('completed_at')
    require(type(started) in {int, float} and type(ended) in {int, float}
            and 0 <= now - ended <= 86400 and 0 <= ended - started <= 1800, 'stale review execution')
    nonce = launch.get('execution_id', '')
    require(bool(re.fullmatch('[0-9a-f]{32}', nonce)), 'missing review execution challenge')
    prompt = regular(GOAL / 'reviews' / f'{criterion}.{kind}.prompt.txt', GOAL, True)
    require(digest(prompt) == launch.get('stdin_sha256')
            and all(x.encode() in prompt for x in [source['tree_sha256'], criterion, kind, nonce]), 'unbound actual review prompt')
    return nonce

def max_auth(launch, criterion, kind, source, session):
    prefix = GOAL / 'reviews' / f'{criterion}.{kind}'
    raw_path = prefix.with_name(prefix.name + '.auth-status.json')
    raw = regular(raw_path, GOAL, True)
    auth = json.loads(raw)
    capture = read_json(prefix.with_name(prefix.name + '.auth-launch.json'))
    launch_policy = review_policy
    launch_policy.validate(capture, 'claude', criterion, kind, session, auth=True)
    require(type(capture.get('actual_exit')) is int and capture['actual_exit'] == 0
            and capture.get('source') == source and capture.get('session_id') == session
            and capture.get('criterion') == criterion and capture.get('review_kind') == kind
            and capture.get('execution_id') == launch['execution_id']
            and capture.get('stdout_sha256') == digest(raw)
            and capture.get('environment') == launch['environment'], 'missing actual Max auth capture execution')
    start, end = capture.get('started_at'), capture.get('completed_at')
    require(type(start) in {int, float} and type(end) in {int, float}
            and 0 <= end - start <= 30 and 0 <= launch['started_at'] - end <= 300
            and abs(raw_path.stat().st_mtime - end) <= 5, 'stale Max auth capture')
    require(auth.get('loggedIn') is True and auth.get('subscriptionType') == 'max'
            and auth.get('apiProvider') == 'firstParty' and auth.get('authMethod') in {'oauth_token', 'claude.ai'},
            'actual review launch lacks Max OAuth auth provenance')

def provider_result(packet, kind, criterion, source, session):
    provider = packet.get('provider')
    require(provider in {'claude', 'codex'} and packet.get('role') == kind
            and (kind != 'opus_max' or provider == 'claude'), 'incorrect review provider/role')
    extension = 'jsonl' if provider == 'codex' else 'json'
    raw = regular(GOAL / 'reviews' / f'{criterion}.{kind}.provenance.{extension}', GOAL, True)
    require(digest(raw) == packet.get('provenance_sha256'), 'review provenance hash mismatch')
    launch = read_json(GOAL / 'reviews' / f'{criterion}.{kind}.launch.json')
    review_policy.validate(launch, provider, criterion, kind, session)
    require(packet.get('lane') == launch.get('lane'), 'review packet contradicts actual launch lane')
    nonce = fresh_launch(launch, criterion, kind, source, session, raw)
    if provider == 'codex':
        events = [json.loads(line) for line in raw.decode().splitlines() if line.strip()]
        starts = [x for x in events if x.get('type') == 'thread.started']
        completed = [x for x in events if x.get('type') == 'turn.completed']
        require(len(starts) == 1 and starts[0].get('thread_id') == session and completed
                and not any(x.get('type') in {'turn.failed', 'error'} for x in events), 'failed/unbound actual Codex JSONL')
        require(all(x.get('usage', {}).get('input_tokens', 0) > 0
                    and x.get('usage', {}).get('output_tokens', 0) > 0 for x in completed), 'missing Codex token provenance')
        messages = [x.get('item', {}).get('text', '') for x in events
                    if x.get('type') == 'item.completed' and x.get('item', {}).get('type') == 'agent_message']
        require(bool(messages), 'missing terminal Codex agent message')
        body = messages[-1]
        last = regular(Path(str(review_policy.prefix(criterion, kind)) + '.last-message.txt'), GOAL, True)
        require(digest(last) == launch.get('last_message_sha256') and last.decode().strip() == body.strip(),
                'unbound actual Codex last message')
        models = {'gpt-6.1-sol'}
    else:
        provenance = json.loads(raw)
        require(provenance.get('type') == 'result' and provenance.get('subtype') == 'success'
                and provenance.get('is_error') is False and provenance.get('session_id') == session,
                'not an actual successful Claude provider result')
        body, usage = provenance.get('result', ''), provenance.get('modelUsage', {})
        require(isinstance(usage, dict) and set(usage) == {review_policy.ROLES[kind]}
                and all(isinstance(v, dict) and sum(v.get(k, 0) for k in
                        ['inputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens']) > 0
                        and v.get('outputTokens', 0) > 0 for v in usage.values()), 'wrong Claude model family/usage')
        max_auth(launch, criterion, kind, source, session)
        models = set(usage)
    require(isinstance(body, str) and len(body) >= 80
            and re.findall(r'(?m)^VERDICT: ([A-Z]+)\s*$', body) == ['APPROVED']
            and all(x in body for x in [source['tree_sha256'], criterion, kind, 'REVIEW_EXECUTION:' + nonce]),
            'empty/canned/unbound review result')
    return raw, models

def reviews(criterion, source):
    result = []
    for kind in required_reviews(criterion):
        path = GOAL / 'reviews' / f'{criterion}.{kind}.json'
        packet = read_json(path)
        require(packet.get('version') == 1 and packet.get('criterion') == criterion
                and packet.get('source') == source, 'stale review source binding')
        require(packet.get('status') == 'approved' and packet.get('independent') is True,
                'missing independent approved review')
        session = packet.get('reviewer_session_id')
        require(isinstance(session, str) and len(session) >= 8
                and session != packet.get('implementer_session_id')
                and bool(packet.get('implementer_session_id')), 'self-review/missing provenance')
        raw, models = provider_result(packet, kind, criterion, source, session)
        if kind == 'opus_max':
            require(models == {'claude-opus-5-5'} and packet.get('lane') == 'Claude Max OAuth',
                    'mandatory Opus Max lane unavailable')
        require(isinstance(packet.get('dispositions'), list), 'missing review dispositions')
        for item in packet['dispositions']:
            require(item.get('id') and item.get('status') in {'fixed', 'not_applicable'}
                    and re.fullmatch('[0-9a-f]{64}', item.get('evidence_sha256', '')),
                    'unresolved review finding')
            require(digest(regular(GOAL / item.get('evidence_path', ''), GOAL / 'attempts', True))
                    == item['evidence_sha256'], 'stale disposition evidence')
        evidence = packet.get('reviewed_evidence')
        require(isinstance(evidence, list) and bool(evidence), 'review omitted actual evidence')
        for item in evidence:
            evidence_path = GOAL / item['path']
            require(evidence_path.is_relative_to(GOAL / 'attempts'), 'foreign review evidence')
            require(digest(regular(evidence_path, GOAL, True)) == item['sha256'], 'stale reviewed evidence')
        result.append({'kind': kind, 'packet_sha256': digest(regular(path, GOAL, True)),
                       'provenance_sha256': digest(raw), 'session': session})
    return result

# One catalog for Auth execution, after-stop replay and registry admission. No
# test module is treated as a production dependency or executed as a driver.
AUTH_DRIVER = 'scripts/acceptance/next-ten/auth-http.py'
AUTH_COMPONENT_TESTS = tuple('scripts/local/next-ten/' + name for name in (
    'auth_http.test.py', 'auth_http_semantics.test.py', 'auth_http_evidence.test.py',
    'fixture_cases_registries.test.py', 'auth_http_wire.test.py', 'auth_http_response.test.py'))
AUTH_SOURCE_RUNNER = 'scripts/local/next-ten/auth_http_source.test.py'
AUTH_SOURCE_TESTS = (AUTH_SOURCE_RUNNER, *AUTH_COMPONENT_TESTS)
_inventory_spec=importlib.util.spec_from_file_location('next_ten_admission_inventory',
    Path(__file__).with_name('verify_admission_inventory.py'))
_admission_inventory=importlib.util.module_from_spec(_inventory_spec)
_inventory_spec.loader.exec_module(_admission_inventory)
ADMISSION_SOURCE_RUNNER=_admission_inventory.RUNNER
ADMISSION_IMPORT_SUPPORT=_admission_inventory.IMPORT_SUPPORT
ADMISSION_SOURCE_TESTS=(ADMISSION_SOURCE_RUNNER,*_admission_inventory.COMPONENTS)
AUTH_SOURCES = (AUTH_DRIVER, *('scripts/local/next-ten/' + name for name in (
    'auth_http.py', 'auth_http_assertions.py', 'auth_http_request.py',
    'auth_http_semantics.py', 'auth_http_evidence.py', 'auth_http_sql.py',
    'auth_http_wire_types.py', 'auth_http_canonical.py', 'auth_http_wire.py',
    'auth_http_read_schema.py', 'auth_http_private_read_schema.py', 'auth_http_error_schema.py')),
    'scripts/local/next-ten-types.py', 'scripts/local/next-ten-run.py',
    'scripts/local/next-ten-profile.py', 'scripts/local/next-ten-fixture.py',
    *('scripts/local/next-ten/' + name for name in ('verify_contract.py','verify_admission_inventory.py',
      'types_catalog.py', 'process.py', 'witness_broker_quarantine.py', 'fixture_binding.py', 'fixture_protocol.py',
      'fixture_seed.sql', 'fixture_cases.py', 'fixture_cases_helpers.sql',
      'fixture_cases_c10.sql', 'fixture_cases_validate.sql')),
    'supabase/next-ten-20261014/config.toml',
    'supabase/next-ten-20261014/migration-manifest.json')
# Reviewed production schema inventory plus fixed actual oracle imports/support.
AUTH_ACK_TEST = 'src/test/next-ten/auth-ack-contract.test.ts'
AUTH_SCHEMA_SOURCES = (
    'src/app/pilot/service/physical-client-api.ts',
    'src/app/pilot/service/venue-places-api.ts',
    'src/domains/custody/contract.ts',
    'src/domains/custody/physical-request.ts',
    'src/domains/custody/physical-command.ts',
    'src/domains/custody/count-selector.ts',
    'src/domains/custody/count-session.ts',
    'src/domains/custody/count-command.ts',
    'src/domains/custody/venue-place-contract.ts',
    'src/domains/custody/place-name.ts',
    'src/app/pilot/count/pos-import-api.ts',
    'src/app/pilot/count/pos-mappings-api.ts',
    'src/domains/pilot/pos/import-contract.ts',
    'src/domains/pilot/pos/import-v2-contract.ts',
    'src/domains/pilot/pos/import-csv.ts',
    'src/domains/pilot/pos/import-v2-csv.ts',
    'src/domains/pilot/pos/mapping-contract.ts',
    'src/domains/pilot/pos/mapping-resolution.ts',
    'src/app/pilot/receiving/receiving-api.ts',
    'src/domains/pilot/receiving/review-draft.ts',
    'src/domains/pilot/receiving/cost.ts',
    'src/domains/pilot/receiving/text-rules.ts',
    'src/adapters/pilot/receiving-ledger.ts',
    'src/app/api/pilot/receiving/route.ts',
    'src/lib/pilot/scope-context.ts',
    'package.json',
    'pnpm-lock.yaml',
)
AUTH_ORACLE_SUPPORT = (
    'src/app/pilot/count/pos-api.ts',
    'src/domains/custody/count-dispatch.ts',
    'src/domains/custody/count-storage-room.ts',
    'src/domains/custody/physical-recovery.ts',
    'src/domains/custody/retained-snapshot.ts',
    'src/domains/custody/stock-read.ts',
    'src/domains/custody/venue-place-recovery.ts',
    'src/domains/pilot/pos/contract.ts',
    'vitest.config.ts',
    'vitest.global-setup.ts',
    'vitest.setup.ts',
    'tsconfig.json',
)
AUTH_DATA_SUPPORT = ('scripts/local/next-ten/auth_http_wire_vectors.json',
                     'scripts/local/next-ten/auth_http_test_data.py')
# Import-only dependencies of the complete six-component Python packet.
# They are neither executed suites nor canonical HTTP/registry source roles.
AUTH_PYTHON_IMPORT_SUPPORT = ('scripts/local/next-ten-fixture.test.py',
    'scripts/local/next-ten/auth_http_response_test_data.py',
    'scripts/local/next-ten/fixture_cases_registries.py',
    'scripts/local/next-ten/fixture_cases_registry.sql',
    'scripts/local/next-ten/fixture_cases_registry_check.sql')
def auth_oracle_command():
    return PNPM + ['exec', 'vitest', 'run', AUTH_ACK_TEST, '--reporter=json',
                   '--maxWorkers=1', '--no-file-parallelism']

_node_spec=importlib.util.spec_from_file_location('next_ten_fixed_node_tests',Path(__file__).with_name('verify_node_tests.py'))
_node=importlib.util.module_from_spec(_node_spec);_node_spec.loader.exec_module(_node)
def source_command_files(args, files):
    support = auth_sources() if args in (['python3', '-B', AUTH_SOURCE_RUNNER],
        ['python3','-B',ADMISSION_SOURCE_RUNNER],auth_oracle_command()) else []
    if args == ['python3', '-B', AUTH_SOURCE_RUNNER]: support += list(AUTH_PYTHON_IMPORT_SUPPORT)
    if args == ['python3','-B',ADMISSION_SOURCE_RUNNER]:support+=list(ADMISSION_IMPORT_SUPPORT)
    return list(dict.fromkeys([*files, *support, *(_node.SUPPORT if args in (_node.command(),['python3','-B','scripts/local/next-ten-verify.test.py']) else ())]))
def source_test_files(criterion, args):
    matches = [files for argv, _kind, files in source_commands(criterion) if argv == args]
    require(len(matches) == 1, 'unregistered source test command')
    return matches[0]
def auth_sources(*, deadline=None):
    budget(deadline)
    # Admission reads the canonical migration inventory, never a caller list.
    import importlib
    import sys
    directory=Path(__file__).parent;existing=sys.modules.get('schema_admission')
    require(existing is None or Path(existing.__file__)==directory/'schema_admission.py','foreign schema admission module')
    if str(directory) not in sys.path:sys.path.insert(0,str(directory))
    admission=importlib.import_module('schema_admission')
    result=list(dict.fromkeys([*AUTH_SOURCES, *AUTH_SCHEMA_SOURCES, *AUTH_ORACLE_SUPPORT,*_node.AUTH_SUPPORT,
        *AUTH_DATA_SUPPORT,*admission.admission_sources(),*(item['path'] for item in migrations(deadline=deadline))]))
    budget(deadline);return result
def driver_sources(path):
    require(path in {AUTH_DRIVER, 'scripts/acceptance/next-ten/bootstrap-check.py'},
            'unregistered fixed HTTP driver')
    return auth_sources() if path==AUTH_DRIVER else [path,'scripts/local/next-ten/bootstrap.py',*auth_sources()]
def source_commands(criterion):
    if criterion == 'T0':
        return [(['python3', '-B', f'scripts/local/next-ten-{kind}.test.py'], 'unittest',
                 [f'scripts/local/next-ten-{kind}.test.py']) for kind in ['profile', 'run', 'app', 'verify']] + [
                     (['python3', '-B', 'scripts/local/next-ten/review_launch.test.py'], 'unittest',
                      ['scripts/local/next-ten/review_launch.test.py']),
                     (['python3', '-B', AUTH_SOURCE_RUNNER], 'unittest', list(AUTH_SOURCE_TESTS)),
                     (['python3','-B',ADMISSION_SOURCE_RUNNER],'unittest',list(ADMISSION_SOURCE_TESTS)),
                     (auth_oracle_command(), 'vitest', [AUTH_ACK_TEST]),(_node.command(),'node-tap',list(_node.SUITES))]
    files = ([f'src/test/next-ten/C{x}.test.ts' for x in range(1, 11)] if criterion == 'T11'
             else [f'src/test/next-ten/{criterion}.test.ts'])
    if criterion == 'C6':
        files += ['src/domains/custody/workflow-admission.test.ts',
                  'src/app/pilot/service/service-workflow-admission.test.tsx',
                  'src/app/pilot/service/use-service-editor.test.tsx']
    if criterion == 'C10':
        files += ['src/domains/custody/count-attempt.test.ts', 'src/app/pilot/count/count-client.test.tsx',
                  'src/app/pilot/count/count-progress.test.ts', 'src/app/pilot/count/count-frozen-recovery.test.ts']
    return [(PNPM + ['exec', 'vitest', 'run', *files, '--reporter=json', '--maxWorkers=1',
                     '--no-file-parallelism'], 'vitest', files)]

INTEGRATION = [PNPM + ['exec', 'eslint', 'src'], PNPM + ['exec', 'tsc', '--noEmit'],
               *[PNPM + ['run', name] for name in ['check:design', 'check:file-size',
                 'verify:api-contract', 'verify:product-conformance', 'downs:check',
                 'manifest:check', 'snapshot:check']], PNPM + ['run', 'build']]
