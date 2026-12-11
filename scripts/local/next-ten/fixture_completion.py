"""One admitted completion of the original failed seed, never an initializer retry."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import signal

HERE = Path(__file__).resolve().parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module


f = load('completion_fixture', HERE.parent / 'next-ten-fixture.py')
types = load('completion_source', HERE.parent / 'next-ten-types.py')
auth = load('completion_auth', HERE / 'fixture_auth_preservation.py')
private_schema = load('completion_private_schema', HERE / 'fixture_schema_preservation.py')
GOAL = types.c.GOAL
CHANGED = 'supabase/migrations/0164_private_receiving_cost_recovery.sql'
FILES = (HERE.parent / 'next-ten-fixture-complete.py', Path(__file__).resolve(), HERE / 'fixture_auth_preservation.py', HERE / 'fixture_schema_preservation.py')
INIT = 'fixture-initialize-01'
SCHEMA = 'schema-auth-preserved-164-168-01'
TRIAL = 'fixture-trial-original-auth-01'


def require(ok, reason):
    if not ok: raise ValueError(reason)


def sha(raw): return hashlib.sha256(raw).hexdigest()
def marker(): return f.p.WORK / 'fixture-completion.json'
def backup(): return f.p.WORK / 'fixture-original-seeding.private'


def _read(function,*args,deadline=None,**kwargs):
    f.p.budget(deadline)
    value=function(*args,**kwargs,**({} if deadline is None else dict(deadline=deadline)))
    f.p.budget(deadline);return value


def private(path, *, deadline=None): return _read(types.c.regular,path, GOAL if path.is_relative_to(GOAL) else f.p.WORK, True, limit=16 * 1024 * 1024,deadline=deadline)


def artifact(attempt, name, *, deadline=None):
    path = GOAL / 'attempts' / attempt / name
    raw = _read(private,path,deadline=deadline)
    return json.loads(raw), raw


def source_files():
    return {str(path.relative_to(f.p.ROOT)): sha(f.p.regular(path)) for path in FILES}


def original_state(raw, owned, dependencies, *, deadline=None, source_reader=None):
    value = json.loads(raw)
    require(set(value) == {'schema', 'project', 'api', 'db', 'binding', 'runId', 'phase', 'users', 'registry', 'seedSha256', 'sourceDependencies'}, 'Original journal shape changed')
    require(value['schema'] == 1 and value['project'] == f.p.PROJECT and value['api'] == f.p.API and value['db'] == f.p.DB
            and value['binding'] == sha(f.encoded(owned['identities'])), 'Original journal target changed')
    require(value['phase'] == 'seeding' and value['registry'] is None and set(value['users']) == set(f.ROLES), 'Exact original seeding phase required')
    f.identifier(value['runId'])
    ids = []
    for role, user in value['users'].items():
        require(set(user) == {'email', 'password', 'phase', 'id', 'accessToken', 'refreshToken', 'expiresAt', 'verifiedAt'}, 'Original Auth journal shape changed')
        ids.append(f.identifier(user['id']))
        require(user['phase'] == 'authenticated' and user['email'] == role.replace('_', '-') + '@' + value['runId'] + '.terroir.test', 'Original verified Auth identity required')
        require(all(isinstance(user[k], str) and 0 < len(user[k]) <= 16384 for k in ('password', 'accessToken', 'refreshToken'))
                and type(user['expiresAt']) in (int, float) and type(user['verifiedAt']) in (int, float), 'Original opaque Auth fields missing')
    require(len(set(ids)) == 6, 'Six distinct actual Auth identities required')
    old = value['sourceDependencies']
    require(isinstance(old, dict) and set(old) == set(dependencies)
            and {key for key in dependencies if old[key] != dependencies[key]} == {CHANGED}, 'Only reviewed 0164 source change admitted')
    if source_reader is None:seed=_read(f.p.regular,f.SEED,deadline=deadline)
    else:
        f.p.budget(deadline);seed=source_reader(str(f.SEED.relative_to(f.p.ROOT)))
        require(type(seed) is bytes and len(seed)<=16*1024*1024,'Retained seed bytes missing')
        f.p.budget(deadline)
    require(value['seedSha256'] == sha(seed), 'Original seed bytes changed')
    return value



def sql_argv(argv, db, cleanup_app=None):
    prefix = ['docker', '--context', f.r.DOCKER_CONTEXT, 'exec']
    if cleanup_app is not None:
        expected = prefix + [db, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-c', "select pg_terminate_backend(pid) from pg_stat_activity where application_name='" + cleanup_app + "'"]
        require(argv == expected, 'Original cleanup target/command changed')
        return None
    require(isinstance(argv, list) and len(argv) == 19 and argv[:7] == prefix + ['-i', '-e', argv[6]]
            and re.fullmatch(r'PGAPPNAME=next-ten-[0-9a-f]{32}', argv[6]) is not None
            and argv[7:] == ['-e', 'PGOPTIONS=-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=30s -c idle_in_transaction_session_timeout=60s', db, 'psql', '-X', '-1', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], 'Actual SQL target/command changed')
    return argv[6].split('=', 1)[1]

def phase(attempt, name, db, *, deadline=None):
    receipt, raw = _read(artifact,attempt, name + '/receipt.json',deadline=deadline)
    require(receipt.get('phase') == name and receipt.get('target_project') == f.p.PROJECT
            and type(receipt.get('outer_exit')) is int and receipt['outer_exit'] == 0 and type(receipt.get('actual_exit')) is int and receipt['actual_exit'] == 0 and receipt.get('commit_state') == 'confirmed', 'Unconfirmed actual rehearsal phase')
    root = GOAL / 'attempts' / attempt / name
    require(sha(_read(private,root / 'input.sql',deadline=deadline)) == receipt['input_sha256'], 'Rehearsal SQL input changed')
    commands = receipt.get('underlying_commands')
    require(isinstance(commands, list) and len(commands) == 1 and type(commands[0]['actual_exit']) is int and commands[0]['actual_exit'] == 0
            and commands[0]['stdin_sha256'] == receipt['input_sha256'], 'Unbound actual rehearsal exit/input')
    sql_argv(commands[0].get('argv'), db)
    for stream in ('stdout', 'stderr'):
        require(sha(_read(private,root / ('psql.' + stream + '.private'),deadline=deadline)) == commands[0][stream + '_sha256'], 'Actual rehearsal output changed')
    return sha(raw)


def proofs(state, raw, owned, dependencies, *, deadline=None):
    failed, failed_raw = _read(artifact,INIT, 'receipt.json',deadline=deadline); launch, launch_raw = _read(artifact,INIT, 'launch.json',deadline=deadline)
    require(type(failed.get('actual_exit')) is int and failed['actual_exit'] == 1 and failed.get('source_unchanged') is True and failed.get('feature_complete') is False
            and failed.get('source_dependencies') == state['sourceDependencies'] == launch.get('source_dependencies')
            and failed.get('source_commit') == launch.get('source_commit') and re.fullmatch('[0-9a-f]{40}', launch['source_commit']) is not None
            and launch.get('argv') == ['python3', '-B', 'scripts/local/next-ten-fixture.py', 'initialize'] and launch.get('cwd') == str(f.p.ROOT), 'Original failed initializer binding missing')
    expected_events = [('GET', '/auth/v1/admin/users?page=1&per_page=1000')] + [('POST', '/auth/v1/admin/users'), ('POST', '/auth/v1/token?grant_type=password'), ('GET', '/auth/v1/user')] * 6
    require(failed.get('auth_requests') == [{'method': method, 'path': path, 'validated_success': True} for method, path in expected_events], 'Original six verified Auth users not evidenced')
    commands = failed.get('sql_commands'); require(isinstance(commands, list) and len(commands) == 3, 'Original initializer SQL inventory changed')
    seed_input = {'runId': state['runId'], 'users': {role: user['id'] for role, user in state['users'].items()}}
    seed = "select set_config('terroir.next_ten.seed'," + f.literal(f.encoded(seed_input).decode()) + ",false);\n" + _read(f.p.regular,f.SEED,deadline=deadline).decode()
    expected_preflight = f.protocol.preflight(f.binding, _read(f.p.regular,f.p.ROOT / 'supabase/migrations/0152_scope_foundation.sql',deadline=deadline).decode(), _read(f.p.regular,f.SEED,deadline=deadline).decode()) + f.result_sql({'preflight': True, 'personalProbe': True})
    seed_app = None
    for n, command in enumerate(commands):
        require(type(command.get('actual_exit')) is int and command['actual_exit'] == (3 if n == 1 else 0), 'Original actual SQL exits changed')
        argv = command.get('argv', []); db = owned['identities']['containers']['db']
        app = sql_argv(argv, db, seed_app if n == 2 else None)
        if n == 1: seed_app = app
        for stream, field in [('input', 'stdin'), ('stdout', 'stdout'), ('stderr', 'stderr')]:
            body = _read(private,GOAL / 'attempts' / INIT / (f'sql-{n:02d}.' + stream + '.private'),deadline=deadline)
            require(sha(body) == command[field + '_sha256'], 'Original SQL capture changed')
            if stream == 'input': require(body == (expected_preflight if n == 0 else seed if n == 1 else '').encode(), 'Original initializer input mismatch')
    for stream in ('stdout', 'stderr'):
        require(sha(_read(private,GOAL / 'attempts' / INIT / (stream + '.private'),deadline=deadline)) == failed[stream + '_sha256'], 'Original initializer output changed')
    schema, schema_raw = _read(artifact,SCHEMA, 'final.json',deadline=deadline); sl, sl_raw = _read(artifact,SCHEMA, 'launch.json',deadline=deadline)
    trial, trial_raw = _read(artifact,TRIAL, 'final.json',deadline=deadline); tl, tl_raw = _read(artifact,TRIAL, 'launch.json',deadline=deadline)
    require(schema.get('status') == trial.get('status') == 'PASS' and schema.get('feature_complete') is False and trial.get('feature_complete') is False
            and schema.get('retained_auth_users') == trial.get('retained_auth_users') == 6
            and schema.get('retained_journal_sha256') == trial.get('journal_sha256') == sha(raw)
            and schema.get('retained_auth_sha256') == trial.get('retained_auth_sha256')
            and schema.get('final_public_schema_sha256') == trial.get('public_schema_sha256')
            and schema.get('final_sha256') == trial.get('schema_sha256') and trial.get('business_tables_empty') == 52
            and trial.get('trial_only') is True and trial.get('registry_ids_discarded') is True, 'Required preserved-schema/trial PASS chain missing')
    for key in ('retained_auth_sha256', 'public_schema_sha256', 'schema_sha256'):
        require(isinstance(trial.get(key), str) and re.fullmatch('[0-9a-f]{64}', trial[key]), 'Missing actual trial digest')
    require(schema.get('source_commit') == sl.get('source_commit') and trial.get('source_commit') == tl.get('source_commit'), 'Rehearsal source revision mismatch')
    require(sl.get('identities') == tl.get('identities') == owned['identities'] and sl.get('project') == f.p.PROJECT
            and sl.get('retained_journal_sha256') == tl.get('journal_sha256') == sha(raw)
            and tl.get('schema_receipt_sha256') == sha(schema_raw) and tl.get('source_dependencies') == trial.get('source_dependencies') == dependencies
            and sl.get('files_sha256') == schema.get('files_sha256'), 'Trial launch target/source chain mismatch')
    for relative, digest in schema['files_sha256'].items():
        require(re.fullmatch(r'supabase/migrations/(?:down/)?(?:015[1-9]|016[0-8])_[a-z_]+(?:\.down)?\.sql', relative) is not None, 'Unknown rehearsal source file')
        path = f.p.ROOT / relative
        require('..' not in Path(relative).parts and sha(_read(f.p.regular,path,deadline=deadline)) == digest, 'Applied migration source changed')
    require(set(schema['files_sha256']) == {str(path.relative_to(f.p.ROOT)) for path in sorted((f.p.ROOT / 'supabase/migrations').glob('*.sql')) if '0151' <= path.name[:4] <= '0168'} | {str(path.relative_to(f.p.ROOT)) for path in sorted((f.p.ROOT / 'supabase/migrations/down').glob('*.down.sql')) if '0164' <= path.name[:4] <= '0168'}, 'Incomplete rehearsal migration inventory')
    phase_hashes = {}
    for attempt, names in [(SCHEMA, ('predecessor-readback', 'D0-to-0163', 'B-readback', 'U1', 'U1-readback', 'D', 'D-readback', 'U2', 'U2-readback')), (TRIAL, ('trial', 'independent-empty-readback'))]:
        for name in names: phase_hashes[attempt + '/' + name] = _read(phase,attempt, name, owned['identities']['containers']['db'],deadline=deadline)
    _read(verify_trial_input,state,deadline=deadline)
    for attempt, name in [(SCHEMA, 'U2-readback'), (TRIAL, 'trial'), (TRIAL, 'independent-empty-readback')]:
        _read(captures,attempt, name, trial,deadline=deadline)
    require(_read(private,GOAL / 'attempts' / TRIAL / 'trial/psql.stdout.private',deadline=deadline).decode().splitlines().count('ORIGINAL_AUTH_SEED_TRIAL_PASSED') == 1, 'Actual rollback trial success marker missing')
    return trial, {'initializer': sha(failed_raw), 'initializerLaunch': sha(launch_raw), 'schema': sha(schema_raw), 'schemaLaunch': sha(sl_raw), 'trial': sha(trial_raw), 'trialLaunch': sha(tl_raw), 'phases': phase_hashes}


def verify_trial_input(state, *, deadline=None):
    body = _read(private,GOAL / 'attempts' / TRIAL / 'trial/input.sql',deadline=deadline).decode()
    seed_input = {'runId': state['runId'], 'users': {role: user['id'] for role, user in state['users'].items()}}
    seed = "select set_config('terroir.next_ten.seed'," + f.literal(f.encoded(seed_input).decode()) + ",false);\n" + _read(f.p.regular,f.SEED,deadline=deadline).decode()
    placeholder = {'trialPlaceholder': True}; token = f.binding.sql_json(placeholder)
    def render(builder):
        result = builder(f.binding, placeholder)
        require(result.count(token) == 1, 'Production trial protocol boundary changed')
        return result.replace(token, "(current_setting('terroir.next_ten.registry')::jsonb)")
    protocol = render(f.protocol.validation) + render(f.protocol.attacks) + render(f.protocol.validation)
    first, last = 'SAVEPOINT original_auth_seed_trial;\n', 'ROLLBACK TO SAVEPOINT original_auth_seed_trial;\n'
    require(body.splitlines().count(first.rstrip('\n')) == 1 and body.splitlines().count(last.rstrip('\n')) == 1 and body.count(seed) == 1 and body.count(protocol) == 1
            and body.index(first) < body.index(seed) < body.index(protocol) < body.index(last), 'Actual trial did not execute original seed/production attacks/rollback')


def captures(attempt, name, trial, *, deadline=None):
    folder = GOAL / 'attempts' / attempt / name
    output = _read(private,folder / 'psql.stdout.private',deadline=deadline).decode()
    for filename, prefix, expected in [('snapshot.json', 'NEXT_TEN_SNAPSHOT_V1 ', trial['schema_sha256']), ('public-schema.json', 'NEXT_TEN_PUBLIC_SCHEMA_V1 ', trial['public_schema_sha256']), ('auth-fingerprint.json', 'NEXT_TEN_AUTH_PRESERVATION ', trial['retained_auth_sha256'])]:
        stored = json.loads(_read(private,folder / filename,deadline=deadline))
        lines = [line.strip()[len(prefix):] for line in output.splitlines() if line.strip().startswith(prefix)]
        require(len(lines) == 1 and json.loads(lines[0]) == stored and sha(stored['document_text'].encode()) == stored['sha256'] == expected, 'Actual rehearsal fingerprint/capture mismatch')


def empty_sql(*, deadline=None):
    f.p.budget(deadline);tables = [];paths=[];walking=iter((f.p.ROOT/'supabase/migrations').glob('*.sql'))
    while True:
        f.p.budget(deadline)
        try:path=next(walking)
        except StopIteration:break
        paths.append(path)
    for path in sorted(paths):
        f.p.budget(deadline)
        if '0151' <= path.name[:4] <= '0168': tables += re.findall(r'(?i)create\s+table\s+(?:if\s+not\s+exists\s+)?((?:public|scope_internal|stock_internal)\.[a-z_0-9]+)', _read(f.p.regular,path,deadline=deadline).decode())
    tables = sorted(set(tables) - {'scope_internal.pre_0152_public_create_acl'})
    require(len(tables) == 52, 'Exact 52 business-table inventory required')
    result="DO $completion_empty$ DECLARE rel text;used boolean;BEGIN IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'COMPLETION_TARGET_REQUIRED';END IF; FOR rel IN SELECT unnest(ARRAY[" + ','.join(f.literal(t) for t in tables) + "]) LOOP IF to_regclass(rel) IS NULL THEN RAISE EXCEPTION 'COMPLETION_TABLE_MISSING';END IF; EXECUTE format('select exists(select 1 from %s)',to_regclass(rel)) INTO used;IF used THEN RAISE EXCEPTION 'COMPLETION_NOT_EMPTY';END IF;END LOOP;IF EXISTS(SELECT 1 FROM storage.objects) THEN RAISE EXCEPTION 'COMPLETION_STORAGE_NOT_EMPTY';END IF;END $completion_empty$;\n"
    f.p.budget(deadline);return result


def schema_sql(expected):
    require(re.fullmatch('[0-9a-f]{64}', expected) is not None, 'Actual public catalog digest required')
    expression = types.CATALOG_SQL.split('SELECT ', 1)[1].rsplit('\nROLLBACK;', 1)[0].strip().removesuffix(';')
    require(expression.startswith('json_build_object(') and 'BEGIN' not in expression, 'Fixed public catalog query changed')
    return "SET LOCAL search_path=pg_catalog;\nDO $completion_catalog$ DECLARE doc jsonb;BEGIN SELECT (" + expression + ")::jsonb INTO doc;IF doc->>'database'<>'postgres' OR jsonb_array_length(doc->'schema')<101 OR encode(sha256(convert_to(doc::text,'UTF8')),'hex')<>" + f.literal(expected) + " THEN RAISE EXCEPTION 'COMPLETION_PUBLIC_SCHEMA_CHANGED';END IF;END $completion_catalog$;\n"


def write(path, raw):
    require(len(raw) <= 2 * 1024 * 1024, 'Completion artifact oversized')
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
        stream.write(raw); stream.flush(); os.fsync(stream.fileno())
    require(f.p.private(path) == raw, 'Completion artifact changed')


def save_marker(value, old):
    require(f.p.private(marker()) == old, 'Completion marker changed')
    raw = f.encoded(value); temporary = marker().with_suffix('.new')
    write(temporary, raw)
    require(f.p.private(marker()) == old, 'Completion marker changed before save')
    temporary.replace(marker()); require(f.p.private(marker()) == raw, 'Completion marker not retained')
    return raw


def complete(driver):
    require(not marker().exists() and not marker().is_symlink() and not backup().exists() and not backup().is_symlink(), 'Completion already attempted; preserve unknown outcome')
    owned = driver.guard(); dependencies = f.source_dependencies(); source = types.source(); module_sources = source_files()
    raw = f.private_bounded(f.STATE); state = original_state(raw, owned, dependencies)
    trial, receipts = proofs(state, raw, owned, dependencies)
    record = {'version': 1, 'project': f.p.PROJECT, 'runId': state['runId'], 'binding': state['binding'], 'identities': owned['identities'], 'source': source, 'completionSources': module_sources, 'originalJournalSha256': sha(raw), 'receipts': receipts, 'phase': 'admitted'}
    previous = f.encoded(record); write(marker(), previous); write(backup(), raw)
    def guard():
        require(driver.guard()['identities'] == owned['identities'] and f.source_dependencies() == dependencies
                and types.source() == source and source_files() == module_sources and f.p.private(backup()) == raw, 'Completion source/ownership/original backup changed')
        require(f.p.private(f.STATE) == driver.raw and f.p.private(marker()) == previous, 'Completion journal/marker changed')
        require(proofs(state, raw, owned, dependencies) == (trial, receipts), 'Completion prerequisite evidence changed')
    driver.raw = raw; guard()
    full_schema = private_schema.sql(trial['schema_sha256'])
    preserved = full_schema + auth.sql(state['users'], trial['retained_auth_sha256'])
    fixed = empty_sql() + schema_sql(trial['public_schema_sha256']) + preserved
    require(driver.sql('set local transaction_read_only=on;\n' + fixed + f.result_sql({'unchanged': True})) == {'unchanged': True}, 'Fresh empty/schema/Auth readback required')
    guard(); value = copy.deepcopy(state); value.update(phase='seeding_repair', sourceDependencies=dependencies); driver.save(value)
    record['phase'] = 'seeding_repair'; previous = save_marker(record, previous)
    guard()
    seed_input = {'runId': state['runId'], 'users': {role: user['id'] for role, user in state['users'].items()}}
    sql = fixed + "select set_config('terroir.next_ten.seed'," + f.literal(f.encoded(seed_input).decode()) + ",false);\n" + f.p.regular(f.SEED).decode() + '\n' + preserved
    registry = driver.sql(sql); f.validate_registry(registry, value); guard()
    value.update(phase='validating', registry=registry); driver.save(value)
    record['phase'] = 'validating'; previous = save_marker(record, previous)
    common = f.fixture_common(registry, 'permitted'); guard()
    validation = full_schema + f.protocol.validation(f.binding, common) + f.protocol.attacks(f.binding, common) + f.protocol.validation(f.binding, common) + preserved + f.result_sql({'validated': True})
    require(driver.sql(validation) == {'validated': True}, 'Production authority validation incomplete')
    guard(); require(value['users'] == state['users'] and value['runId'] == state['runId'], 'Original Auth fields changed')
    value['phase'] = 'ready'; driver.save(value); guard()
    record['phase'] = 'ready'; save_marker(record, previous)
    return {'phase': 'ready', 'project': f.p.PROJECT, 'users': 6, 'seeded': True, 'criterionProof': False}


def main(argv):
    require(argv == ['complete'], 'Use complete only; no reset, retry, repair flags or target overrides')
    f.p.environment()
    with f.p.lease('controller'), f.p.lease('preview'):
        signals = (signal.SIGALRM, signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        old = {number: signal.getsignal(number) for number in signals}
        def interrupted(number, _frame):
            if number == signal.SIGALRM: raise TimeoutError('Completion absolute deadline')
            raise KeyboardInterrupt('Completion interrupted; preserve intent')
        for number in signals: signal.signal(number, interrupted)
        signal.alarm(600)
        driver = f.Fixture(600)
        try: return complete(driver)
        finally:
            try: driver.guard()
            finally:
                signal.alarm(0)
                for number, handler in old.items(): signal.signal(number, handler)
