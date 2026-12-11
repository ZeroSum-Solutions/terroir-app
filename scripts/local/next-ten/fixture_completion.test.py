#!/usr/bin/env python3
"""Pure fake receipts/files/controller tests; never execute SQL/Auth/HTTP."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module


g = load('completion_under_test', Path(__file__).with_name('fixture_completion.py'))
h = load('completion_fixture_test', Path(__file__).parents[1] / 'next-ten-fixture.test.py')
OWNED = {'identities': {'containers': {'db': 'mock-owned-db'}, 'network': 'mock-owned-network'}}
SOURCE = {'revision': 'a' * 40, 'committed': True, 'tree_sha256': 'b' * 64}
TRIAL = {'schema_sha256': 'e' * 64, 'public_schema_sha256': 'c' * 64, 'retained_auth_sha256': 'd' * 64}


def state():
    value = h.ready(); value.update(phase='seeding', registry=None, binding=g.sha(g.f.encoded(OWNED['identities'])), seedSha256=g.sha(g.f.p.regular(g.f.SEED)))
    for role, user in value['users'].items():
        user.update(email=role.replace('_', '-') + '@' + value['runId'] + '.terroir.test', phase='authenticated', refreshToken='OPAQUE_REFRESH', expiresAt=123, verifiedAt=122)
    value['sourceDependencies'][g.CHANGED] = '0' * 64
    return value


def primary(app='e' * 32):
    return ['docker', '--context', g.f.r.DOCKER_CONTEXT, 'exec', '-i', '-e', 'PGAPPNAME=next-ten-' + app, '-e', 'PGOPTIONS=-c transaction_timeout=115s -c statement_timeout=110s -c lock_timeout=30s -c idle_in_transaction_session_timeout=60s', OWNED['identities']['containers']['db'], 'psql', '-X', '-1', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres']


def proof_files(original, raw):
    artifacts, files = {}, {}
    def put(attempt, name, value):
        encoded = g.f.encoded(value); artifacts[(attempt, name)] = (value, encoded)
        files[g.GOAL / 'attempts' / attempt / name] = encoded
        return encoded
    deps = g.f.source_dependencies(); seed_input = {'runId': original['runId'], 'users': {role: user['id'] for role, user in original['users'].items()}}
    seed = "select set_config('terroir.next_ten.seed'," + g.f.literal(g.f.encoded(seed_input).decode()) + ",false);\n" + g.f.p.regular(g.f.SEED).decode()
    preflight = g.f.protocol.preflight(g.f.binding, g.f.p.regular(g.f.p.ROOT / 'supabase/migrations/0152_scope_foundation.sql').decode(), g.f.p.regular(g.f.SEED).decode()) + g.f.result_sql({'preflight': True, 'personalProbe': True})
    cleanup = ['docker', '--context', g.f.r.DOCKER_CONTEXT, 'exec', OWNED['identities']['containers']['db'], 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-c', "select pg_terminate_backend(pid) from pg_stat_activity where application_name='next-ten-" + 'e' * 32 + "'"]
    commands = []
    for n, body in enumerate((preflight, seed, '')):
        command = {'argv': primary() if n < 2 else cleanup, 'actual_exit': 3 if n == 1 else 0}
        for stream, field, content in [('input', 'stdin', body.encode()), ('stdout', 'stdout', b'actual mocked output'), ('stderr', 'stderr', b'')]:
            files[g.GOAL / 'attempts' / g.INIT / (f'sql-{n:02d}.' + stream + '.private')] = content
            command[field + '_sha256'] = g.sha(content)
        commands.append(command)
    events = [('GET', '/auth/v1/admin/users?page=1&per_page=1000')] + [('POST', '/auth/v1/admin/users'), ('POST', '/auth/v1/token?grant_type=password'), ('GET', '/auth/v1/user')] * 6
    put(g.INIT, 'launch.json', {'source_commit': 'a' * 40, 'argv': ['python3', '-B', 'scripts/local/next-ten-fixture.py', 'initialize'], 'cwd': str(g.f.p.ROOT), 'source_dependencies': original['sourceDependencies']})
    put(g.INIT, 'receipt.json', {'source_commit': 'a' * 40, 'actual_exit': 1, 'source_unchanged': True, 'feature_complete': False, 'source_dependencies': original['sourceDependencies'], 'sql_commands': commands, 'auth_requests': [{'method': m, 'path': p, 'validated_success': True} for m, p in events], 'stdout_sha256': g.sha(b''), 'stderr_sha256': g.sha(b'')})
    for stream in ('stdout', 'stderr'): files[g.GOAL / 'attempts' / g.INIT / (stream + '.private')] = b''
    hashes = {str(path.relative_to(g.f.p.ROOT)): g.sha(g.f.p.regular(path)) for path in (g.f.p.ROOT / 'supabase/migrations').glob('*.sql') if '0151' <= path.name[:4] <= '0168'}
    hashes.update({str(path.relative_to(g.f.p.ROOT)): g.sha(g.f.p.regular(path)) for path in (g.f.p.ROOT / 'supabase/migrations/down').glob('*.down.sql') if '0164' <= path.name[:4] <= '0168'})
    schema_doc, public_doc, auth_doc = 'mock internal schema document', 'mock public schema document', 'mock Auth relation hash document'
    schema_hash, public_hash, auth_hash = [g.sha(v.encode()) for v in (schema_doc, public_doc, auth_doc)]
    schema_raw = put(g.SCHEMA, 'final.json', {'status': 'PASS', 'feature_complete': False, 'source_commit': 'b' * 40, 'retained_auth_users': 6, 'retained_journal_sha256': g.sha(raw), 'retained_auth_sha256': auth_hash, 'final_public_schema_sha256': public_hash, 'final_sha256': schema_hash, 'files_sha256': hashes})
    put(g.SCHEMA, 'launch.json', {'source_commit': 'b' * 40, 'project': g.f.p.PROJECT, 'identities': OWNED['identities'], 'retained_journal_sha256': g.sha(raw), 'files_sha256': hashes})
    trial = {'status': 'PASS', 'feature_complete': False, 'source_commit': 'b' * 40, 'retained_auth_users': 6, 'journal_sha256': g.sha(raw), 'retained_auth_sha256': auth_hash, 'public_schema_sha256': public_hash, 'schema_sha256': schema_hash, 'business_tables_empty': 52, 'trial_only': True, 'registry_ids_discarded': True, 'source_dependencies': deps}
    put(g.TRIAL, 'final.json', trial)
    put(g.TRIAL, 'launch.json', {'source_commit': 'b' * 40, 'identities': OWNED['identities'], 'journal_sha256': g.sha(raw), 'schema_receipt_sha256': g.sha(schema_raw), 'source_dependencies': deps})
    token = g.f.binding.sql_json({'trialPlaceholder': True})
    rendered = ''.join(builder(g.f.binding, {'trialPlaceholder': True}).replace(token, "(current_setting('terroir.next_ten.registry')::jsonb)") for builder in (g.f.protocol.validation, g.f.protocol.attacks, g.f.protocol.validation))
    trial_input = 'SAVEPOINT original_auth_seed_trial;\n' + seed + rendered + 'ROLLBACK TO SAVEPOINT original_auth_seed_trial;\n'
    for attempt, names in [(g.SCHEMA, ('predecessor-readback', 'D0-to-0163', 'B-readback', 'U1', 'U1-readback', 'D', 'D-readback', 'U2', 'U2-readback')), (g.TRIAL, ('trial', 'independent-empty-readback'))]:
        for name in names:
            folder = g.GOAL / 'attempts' / attempt / name
            body = trial_input.encode() if name == 'trial' else b'fixed reviewed phase input'
            output = []
            for filename, prefix, doc, digest in [('snapshot.json', 'NEXT_TEN_SNAPSHOT_V1 ', schema_doc, schema_hash), ('public-schema.json', 'NEXT_TEN_PUBLIC_SCHEMA_V1 ', public_doc, public_hash), ('auth-fingerprint.json', 'NEXT_TEN_AUTH_PRESERVATION ', auth_doc, auth_hash)]:
                value = {'document_text': doc, 'sha256': digest}; files[folder / filename] = g.f.encoded(value); output.append(prefix + json.dumps(value))
            if name == 'trial': output.append('ORIGINAL_AUTH_SEED_TRIAL_PASSED')
            output = ('\n'.join(output) + '\n').encode()
            files[folder / 'input.sql'] = body; files[folder / 'psql.stdout.private'] = output; files[folder / 'psql.stderr.private'] = b''
            put(attempt, name + '/receipt.json', {'phase': name, 'target_project': g.f.p.PROJECT, 'outer_exit': 0, 'actual_exit': 0, 'commit_state': 'confirmed', 'input_sha256': g.sha(body), 'underlying_commands': [{'argv': primary(), 'actual_exit': 0, 'stdin_sha256': g.sha(body), 'stdout_sha256': g.sha(output), 'stderr_sha256': g.sha(b'')}]})
    return artifacts, files, trial


class Completion(unittest.TestCase):
    def test_late_phase_receipt_stops_before_any_input_or_output_read(self):
        clock=[599.9];seen=[]
        def artifact(*args,**kwargs):
            seen.append((args,kwargs));clock[0]=601.0;return {},b'synthetic receipt'
        with patch.object(g.f.p.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(g,'artifact',side_effect=artifact),\
          patch.object(g,'private',side_effect=AssertionError('NO_LATE_CAPTURE_READ')),self.assertRaises(ValueError):
            g.phase(g.TRIAL,'trial','owned-db',deadline=600.0)
        self.assertEqual(seen,[((g.TRIAL,'trial/receipt.json'),dict(deadline=600.0))])

    def test_fixture_source_loop_stops_at_first_expired_file(self):
        clock=[599.9];seen=[]
        def read(path,**kwargs):seen.append((path,kwargs));clock[0]=601.0;return b'synthetic public source'
        with patch.object(g.f.p.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(g.f.p,'regular',side_effect=read),self.assertRaises(ValueError):
            g.f.source_dependencies(deadline=600.0)
        self.assertEqual(len(seen),1);self.assertEqual(seen[0][1],dict(deadline=600.0))

    def setup_completion(self, work):
        original = state(); raw = g.f.encoded(original); path = work / 'fixture-state.json'; path.write_bytes(raw); path.chmod(0o600)
        driver = g.f.Fixture(); driver.guard = Mock(return_value=OWNED); driver.http = Mock(side_effect=AssertionError('No Auth HTTP permitted')); driver.credentials = Mock(side_effect=AssertionError('No status/credential reads permitted'))
        self.enterContext(patch.object(g.f.p, 'WORK', work)); self.enterContext(patch.object(g.f, 'STATE', path))
        self.enterContext(patch.object(g.types, 'source', return_value=SOURCE)); self.enterContext(patch.object(g, 'proofs', return_value=(TRIAL, {'actualInputs': 'unit-test-only'})))
        return original, raw, driver

    def test_original_phase_exact_six_identity_target_and_only164_change(self):
        good = state(); deps = g.f.source_dependencies()
        self.assertEqual(g.original_state(g.f.encoded(good), OWNED, deps), good)
        for mode in ('ready', 'registry', 'foreign', 'account', 'missing', 'extra_source', 'seed', 'opaque'):
            bad = copy.deepcopy(good)
            if mode == 'ready': bad['phase'] = 'ready'
            elif mode == 'registry': bad['registry'] = {}
            elif mode == 'foreign': bad['binding'] = 'foreign'
            elif mode == 'account': bad['users']['cost']['id'] = bad['users']['permitted']['id']
            elif mode == 'missing': del bad['users']['pos_only']
            elif mode == 'extra_source': bad['sourceDependencies']['scripts/local/next-ten-fixture.py'] = '0' * 64
            elif mode == 'seed': bad['seedSha256'] = '0' * 64
            else: del bad['users']['cost']['refreshToken']
            with self.subTest(mode=mode), self.assertRaises(ValueError): g.original_state(g.f.encoded(bad), OWNED, deps)

    def test_marker_and_immutable_backup_before_any_sql_preserve_original_users(self):
        with tempfile.TemporaryDirectory() as tmp:
            original, raw, driver = self.setup_completion(Path(tmp)); registry = h.ready()['registry']; calls = []
            def sql(body):
                self.assertTrue(g.marker().exists()); self.assertEqual(g.f.p.private(g.backup()), raw)
                self.assertEqual(g.marker().stat().st_mode & 0o777, 0o600); self.assertEqual(g.backup().stat().st_mode & 0o777, 0o600)
                observed = json.loads(g.f.p.private(g.f.STATE)); calls.append(observed['phase'])
                if len(calls) == 1:
                    self.assertEqual(observed, original); self.assertTrue(body.startswith('set local transaction_read_only=on;')); return {'unchanged': True}
                if len(calls) == 2:
                    self.assertEqual(observed['phase'], 'seeding_repair'); self.assertIn(original['runId'], body)
                    for user in original['users'].values(): self.assertIn(user['id'], body); self.assertNotIn(user['password'], body); self.assertNotIn(user['accessToken'], body)
                    self.assertEqual(body.count(g.f.p.regular(g.f.SEED).decode()), 1); return registry
                self.assertEqual(observed['phase'], 'validating')
                common = g.f.fixture_common(registry, 'permitted')
                expected = g.f.protocol.validation(g.f.binding, common) + g.f.protocol.attacks(g.f.binding, common) + g.f.protocol.validation(g.f.binding, common)
                self.assertTrue(body.startswith(g.private_schema.sql(TRIAL['schema_sha256']) + expected)); return {'validated': True}
            driver.sql = Mock(side_effect=sql)
            result = g.complete(driver); final = json.loads(g.f.p.private(g.f.STATE))
            self.assertEqual(calls, ['seeding', 'seeding_repair', 'validating']); self.assertEqual(final['phase'], 'ready')
            self.assertEqual(final['users'], original['users']); self.assertEqual(final['runId'], original['runId']); self.assertFalse(result['criterionProof'])
            self.assertEqual(json.loads(g.f.p.private(g.marker()))['phase'], 'ready'); driver.http.assert_not_called(); driver.credentials.assert_not_called()
            driver.sql.reset_mock()
            with self.assertRaisesRegex(ValueError, 'already attempted'): g.complete(driver)
            driver.sql.assert_not_called()

    def test_seed_failure_is_one_attempt_with_retained_intent_no_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            original, raw, driver = self.setup_completion(Path(tmp)); driver.sql = Mock(side_effect=[{'unchanged': True}, RuntimeError('unknown SQL exit')])
            with self.assertRaises(RuntimeError): g.complete(driver)
            observed = json.loads(g.f.p.private(g.f.STATE)); self.assertEqual(observed['phase'], 'seeding_repair'); self.assertEqual(observed['users'], original['users']); self.assertIsNone(observed['registry'])
            self.assertEqual(g.f.p.private(g.backup()), raw)
            with self.assertRaises(ValueError): g.complete(driver)
            self.assertEqual(driver.sql.call_count, 2)

    def test_attacks_failure_never_ready_even_after_seed_committed(self):
        for result in (RuntimeError('actual authority attack failed'), {'validated': False}):
            with self.subTest(result=type(result).__name__), tempfile.TemporaryDirectory() as tmp:
                original, raw, driver = self.setup_completion(Path(tmp)); driver.sql = Mock(side_effect=[{'unchanged': True}, h.ready()['registry'], result])
                with self.assertRaises((RuntimeError, ValueError)): g.complete(driver)
                observed = json.loads(g.f.p.private(g.f.STATE)); self.assertEqual(observed['phase'], 'validating'); self.assertEqual(observed['users'], original['users'])
                self.assertEqual(json.loads(g.f.p.private(g.marker()))['phase'], 'validating')

    def test_missing_proof_source_or_foreign_identity_fails_before_marker_and_sql(self):
        for mode in ('proof', 'source', 'foreign'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                original, raw, driver = self.setup_completion(Path(tmp)); driver.sql = Mock()
                if mode == 'proof': g.proofs.side_effect = FileNotFoundError('required actual trial absent')
                elif mode == 'source': g.types.source.side_effect = ValueError('source not committed')
                else: driver.guard.return_value = {'identities': {'containers': {'db': 'foreign'}}}
                with self.assertRaises((FileNotFoundError, ValueError)): g.complete(driver)
                driver.sql.assert_not_called(); self.assertFalse(g.marker().exists()); self.assertEqual(g.f.p.private(g.f.STATE), raw)

    def test_fresh_readback_or_source_drift_blocks_before_seed_and_preserves_marker(self):
        for mode in ('readback', 'source'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                original, raw, driver = self.setup_completion(Path(tmp))
                def sql(_body):
                    if mode == 'source': g.types.source.return_value = {**SOURCE, 'tree_sha256': 'f' * 64}; return {'unchanged': True}
                    raise RuntimeError('Auth/catalog/empty state changed')
                driver.sql = Mock(side_effect=sql)
                with self.assertRaises((ValueError, RuntimeError)): g.complete(driver)
                self.assertEqual(driver.sql.call_count, 1); self.assertEqual(g.f.p.private(g.f.STATE), raw); self.assertTrue(g.marker().exists())

    def test_source_or_proof_drift_after_authority_attacks_prevents_ready(self):
        for mode in ('source', 'proof'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                original, raw, driver = self.setup_completion(Path(tmp)); calls = []
                def sql(body):
                    calls.append(body)
                    if len(calls) == 1: return {'unchanged': True}
                    if len(calls) == 2: return h.ready()['registry']
                    if mode == 'source': g.types.source.return_value = {**SOURCE, 'tree_sha256': 'f' * 64}
                    else: g.proofs.return_value = (TRIAL, {'changed': True})
                    return {'validated': True}
                driver.sql = Mock(side_effect=sql)
                with self.assertRaises(ValueError): g.complete(driver)
                self.assertEqual(json.loads(g.f.p.private(g.f.STATE))['phase'], 'validating')
                self.assertEqual(g.f.p.private(g.backup()), raw)

    def test_backup_write_failure_leaves_one_attempt_marker_and_original_journal(self):
        with tempfile.TemporaryDirectory() as tmp:
            original, raw, driver = self.setup_completion(Path(tmp)); driver.sql = Mock(); real_write = g.write
            def write(path, body):
                if path == g.backup(): raise OSError('unit filesystem failure')
                return real_write(path, body)
            with patch.object(g, 'write', side_effect=write):
                with self.assertRaises(OSError): g.complete(driver)
            self.assertTrue(g.marker().exists()); self.assertEqual(g.f.p.private(g.f.STATE), raw); driver.sql.assert_not_called()
            with self.assertRaises(ValueError): g.complete(driver)

    def test_foreign_or_changed_actual_phase_input_exit_and_output_refused(self):
        receipt = {'phase': 'trial', 'target_project': g.f.p.PROJECT, 'outer_exit': 0, 'actual_exit': 0, 'commit_state': 'confirmed', 'input_sha256': g.sha(b'fixed source SQL'), 'underlying_commands': [{'argv': primary(), 'actual_exit': 0, 'stdin_sha256': g.sha(b'fixed source SQL'), 'stdout_sha256': g.sha(b'output'), 'stderr_sha256': g.sha(b'')}]}
        files = {'input.sql': b'fixed source SQL', 'psql.stdout.private': b'output', 'psql.stderr.private': b''}
        for mode in ('good', 'input', 'exit', 'boolean_exit', 'target', 'output'):
            value = copy.deepcopy(receipt); actual = dict(files)
            if mode == 'input': actual['input.sql'] += b'changed'
            elif mode == 'exit': value['underlying_commands'][0]['actual_exit'] = 3
            elif mode == 'boolean_exit': value['actual_exit'] = False
            elif mode == 'target': value['underlying_commands'][0]['argv'][9] = 'foreign-db'
            elif mode == 'output': actual['psql.stdout.private'] += b'changed'
            with self.subTest(mode=mode), patch.object(g, 'artifact', return_value=(value, b'private actual receipt')), patch.object(g, 'private', side_effect=lambda p: actual[p.name]):
                if mode == 'good': self.assertEqual(g.phase(g.TRIAL, 'trial', OWNED['identities']['containers']['db']), g.sha(b'private actual receipt'))
                else:
                    with self.assertRaises(ValueError): g.phase(g.TRIAL, 'trial', OWNED['identities']['containers']['db'])

    def test_all52_empty_public_catalog_auth_hash_query_is_fixed_and_no_values_exposed(self):
        body = g.empty_sql() + g.schema_sql(TRIAL['public_schema_sha256']) + g.auth.sql(state()['users'], TRIAL['retained_auth_sha256'])
        for predicate in ('SET LOCAL search_path=pg_catalog;', 'COMPLETION_TABLE_MISSING', 'COMPLETION_NOT_EMPTY', 'COMPLETION_STORAGE_NOT_EMPTY', 'COMPLETION_PUBLIC_SCHEMA_CHANGED', 'RETAINED_AUTH_ROWS_CHANGED', 'auth.users', "ns.nspname='auth'", "c.relkind IN ('r','p')", 'to_jsonb(rows)', 'jsonb_agg(row_hash ORDER BY row_hash)'): self.assertIn(predicate, body)
        for value in ('NEVER_EMIT_PASSWORD', 'NEVER_EMIT_TOKEN', 'OPAQUE_REFRESH'): self.assertNotIn(value, body)
        self.assertNotIn('NEXT_TEN_AUTH_PRESERVATION ', body)
        with self.assertRaises(ValueError): g.schema_sql('injected')
        with self.assertRaises(ValueError): g.auth.sql(state()['users'], 'injected')

    def test_full_required_receipt_chain_admits_only_bound_actual_inputs_and_preserved_capture_hashes(self):
        original = state(); raw = g.f.encoded(original)
        for mode in ('good', 'missing', 'journal', 'schema', 'auth', 'dependency', 'identity', 'failed_seed_input', 'capture', 'trial_attacks'):
            artifacts, files, trial = proof_files(original, raw)
            if mode == 'missing': del artifacts[(g.TRIAL, 'final.json')]
            elif mode == 'journal': artifacts[(g.TRIAL, 'final.json')][0]['journal_sha256'] = '0' * 64
            elif mode == 'schema': artifacts[(g.SCHEMA, 'final.json')][0]['final_public_schema_sha256'] = '0' * 64
            elif mode == 'auth': artifacts[(g.TRIAL, 'final.json')][0]['retained_auth_sha256'] = '0' * 64
            elif mode == 'dependency': artifacts[(g.TRIAL, 'launch.json')][0]['source_dependencies'] = {}
            elif mode == 'identity': artifacts[(g.TRIAL, 'launch.json')][0]['identities'] = {'foreign': True}
            elif mode == 'failed_seed_input': files[g.GOAL / 'attempts' / g.INIT / 'sql-01.input.private'] = b'wrong original IDs'
            elif mode == 'capture': files[g.GOAL / 'attempts' / g.TRIAL / 'independent-empty-readback/auth-fingerprint.json'] = b'{}'
            elif mode == 'trial_attacks':
                path = g.GOAL / 'attempts' / g.TRIAL / 'trial/input.sql'; body = files[path].replace(b'ROLLBACK TO SAVEPOINT original_auth_seed_trial;', b'COMMIT;'); files[path] = body
                receipt = artifacts[(g.TRIAL, 'trial/receipt.json')][0]; receipt['input_sha256'] = receipt['underlying_commands'][0]['stdin_sha256'] = g.sha(body)
            with self.subTest(mode=mode), patch.object(g, 'artifact', side_effect=lambda a, n: artifacts[(a, n)]), patch.object(g, 'private', side_effect=lambda p: files[p]):
                if mode == 'good': self.assertEqual(g.proofs(original, raw, OWNED, g.f.source_dependencies())[0], trial)
                else:
                    with self.assertRaises((ValueError, KeyError)): g.proofs(original, raw, OWNED, g.f.source_dependencies())

    def test_full_private_document_drift_at_each_live_boundary_blocks_ready(self):
        # Raw synthetic catalog-document bytes stand in for PostgreSQL doc::text.
        # The model hashes the observed document itself, never a supplied PASS or
        # incremented hash counter. SQL execution and actual hash parity remain
        # root runtime gates; the companion test proves fixed-query source parity.
        base = {'format': 1, 'functions': [{'oid': 901, 'proowner': 10, 'nspname': 'scope_internal', 'proname': 'scope_visible', 'definition': 'SELECT scope_internal.scope_capability($1,$2,\'view\')', 'proacl': ['postgres=X/postgres', 'scope_authorizer=X/postgres']}], 'schemas': [{'oid': 900, 'nspname': 'scope_internal', 'nspacl': ['scope_authorizer=UC/postgres']}], 'roles': [{'oid': 10, 'rolname': 'scope_authorizer', 'rolbypassrls': False}], 'memberships': [{'oid': 950, 'admin_option': False}], 'triggers': [{'definition': 'CREATE TRIGGER scope_grants_membership_gate BEFORE INSERT'}]}
        def document(value): return json.dumps(value, separators=(', ', ': ')).encode()
        original_document = document(base)
        for mode in ('unchanged', 'scope_visible_select_true', 'execute_acl', 'function_oid', 'namespace_acl', 'role_bypass', 'membership_admin', 'trigger'):
            for boundary in (1, 2, 3):
                with self.subTest(mode=mode, boundary=boundary), tempfile.TemporaryDirectory() as tmp:
                    original, raw, driver = self.setup_completion(Path(tmp))
                    trial = {**TRIAL, 'schema_sha256': g.sha(original_document)}
                    g.proofs.return_value = (trial, {'actualInputs': 'unit-test-only'})
                    changed = copy.deepcopy(base)
                    if mode == 'scope_visible_select_true': changed['functions'][0]['definition'] = 'SELECT true'
                    elif mode == 'execute_acl': changed['functions'][0]['proacl'].append('=X/postgres')
                    elif mode == 'function_oid': changed['functions'][0]['oid'] += 1
                    elif mode == 'namespace_acl': changed['schemas'][0]['nspacl'].append('=UC/postgres')
                    elif mode == 'role_bypass': changed['roles'][0]['rolbypassrls'] = True
                    elif mode == 'membership_admin': changed['memberships'][0]['admin_option'] = True
                    elif mode == 'trigger': changed['triggers'][0]['definition'] = 'ALTER TABLE scope_grants DISABLE TRIGGER scope_grants_membership_gate'
                    bodies = []
                    full = g.private_schema.sql(trial['schema_sha256'])
                    def sql(body):
                        bodies.append(body); index = len(bodies)
                        self.assertEqual(body.count(full), 1 if index == 1 else 2)
                        if index == 2:
                            self.assertLess(body.index(full), body.index(g.f.p.regular(g.f.SEED).decode()))
                            self.assertGreater(body.rindex(full), body.index(g.f.p.regular(g.f.SEED).decode()))
                        if index == 3:
                            self.assertTrue(body.startswith(full)); self.assertGreater(body.rindex(full), body.index('do $fixture_attacks$'))
                        import re
                        expected = re.findall(r"IF observed_sha256 IS DISTINCT FROM '([0-9a-f]{64})'", body)
                        self.assertTrue(expected)
                        observed = document(changed) if index == boundary else original_document
                        if any(g.sha(observed) != value for value in expected): raise RuntimeError('COMPLETION_PRIVATE_SCHEMA_CHANGED')
                        return {'unchanged': True} if index == 1 else h.ready()['registry'] if index == 2 else {'validated': True}
                    driver.sql = Mock(side_effect=sql)
                    if mode == 'unchanged':
                        self.assertEqual(g.complete(driver)['phase'], 'ready'); self.assertEqual(len(bodies), 3)
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'COMPLETION_PRIVATE_SCHEMA_CHANGED'): g.complete(driver)
                        self.assertEqual(len(bodies), boundary)
                        self.assertEqual(json.loads(g.f.p.private(g.f.STATE))['phase'], {1: 'seeding', 2: 'seeding_repair', 3: 'validating'}[boundary])
                        self.assertNotEqual(json.loads(g.f.p.private(g.marker()))['phase'], 'ready')
                    self.assertEqual(json.loads(g.f.p.private(g.f.STATE))['users'], original['users']); self.assertEqual(g.f.p.private(g.backup()), raw)
                    driver.http.assert_not_called(); driver.credentials.assert_not_called()

    def test_exact_entrypoint_refuses_retry_flags_before_any_guard(self):
        for argv in ([], ['initialize'], ['complete', '--retry'], ['complete', '--target', 'foreign']):
            with self.subTest(argv=argv), patch.object(g.f, 'Fixture') as driver:
                with self.assertRaises(ValueError): g.main(argv)
                driver.assert_not_called()

    def test_marker_cas_detects_external_change(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(g.f.p, 'WORK', Path(tmp)):
            g.write(g.marker(), b'old')
            with self.assertRaises(ValueError): g.save_marker({'phase': 'ready'}, b'not old')
            self.assertEqual(g.f.p.private(g.marker()), b'old')


if __name__ == '__main__': unittest.main()
