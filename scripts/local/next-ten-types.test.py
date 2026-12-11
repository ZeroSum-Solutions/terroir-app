#!/usr/bin/env python3
"""Pure mocked type-controller tests. No CLI, Docker, SQL or generator executes."""
from contextlib import ExitStack, nullcontext
from copy import deepcopy
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import signal
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('types_controller', Path(__file__).with_name('next-ten-types.py'))
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
CID = 'c' * 64
DB = 'd' * 64
SOURCE = {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True, 'revision_role': 'exact-committed-source'}
STATE = {'identities': {'containers': {'db': DB}, 'network': 'owned-network', 'volumes': {}}}
BEFORE = {'ids': {'containers': [DB], 'networks': ['owned-network'], 'volumes': []}, 'states': {}, 'networks': {}, 'volumes': {}}


def body():
    return (b'export type Json = string\nexport type Database = {\n public: {\n'
            b'actors: {}\nscope_grants: {}\nstock_operations: {}\ntenants: {}\nvenues: {}\npilot_commit_receipt: {}\n' + b' ' * 17000 + b'\n }}\n\n')


def helper():
    return {'Id': CID, 'Created': datetime.now(timezone.utc).isoformat(), 'Image': t.IMAGE_ID,
            'Config': {'Image': t.IMAGE, 'Labels': {}, 'Cmd': ['node', 'dist/server/server.js'],
                       'Env': ['PG_META_DB_URL=postgresql://postgres:synthetic-secret@db:5432/postgres?sslmode=disable',
                               'PG_META_GENERATE_TYPES=typescript', 'PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS=public']},
            'HostConfig': {'AutoRemove': True, 'NetworkMode': t.p.NETWORK, 'PortBindings': {}}, 'Mounts': [],
            'NetworkSettings': {'Networks': {t.p.NETWORK: {'NetworkID': 'owned-network'}}, 'Ports': {'8080/tcp': None}}}


class TypesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.goal = self.root / 'goal'; self.goal.mkdir(mode=0o700)
        self.stack = ExitStack()
        for obj, key, val in [(t.c, 'GOAL', self.goal), (t.c, 'MANIFEST', self.goal / 'runtime-manifest.json'),
                              (t, 'SCHEMA_BINDING', self.goal / 'type-generation-schema.json'),
                              (t, 'APPLIED', self.goal / 'schema-application.json'), (t.p, 'ROOT', self.root),
                              (t.p, 'WORK', self.root / '.tmp/next-ten-20261014'),
                              (t, 'DESTINATION', self.root / 'src/types/database.ts')]:
            self.stack.enter_context(patch.object(obj, key, val))
        self.stack.enter_context(patch.dict(os.environ, {'PATH': '/usr/bin', 'HOME': str(self.root)}, clear=True))
        t.DESTINATION.parent.mkdir(parents=True)
        t.DESTINATION.write_bytes(b'original source types\n')

    def tearDown(self):
        self.stack.close(); self.tmp.cleanup()

    def private(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(value if isinstance(value, bytes) else json.dumps(value).encode())
        path.chmod(0o600)
        return {'path': str(path), 'sha256': t.c.digest(path.read_bytes())}

    def binding(self):
        phases = []
        for name in ['foundation', 'canonical']:
            refs = {k: self.private(self.goal / 'attempts' / (name + '-' + k), (name + k).encode()) for k in ['input', 'readback']}
            receipt = {'version': 1, 'kind': 'next-ten-schema-phase', 'project': t.p.PROJECT, 'identities': STATE['identities'],
                       'migrations': [{'path': 'actual.sql', 'sha256': 'f' * 64}], 'input_sha256': refs['input']['sha256'],
                       'readback_sha256': refs['readback']['sha256'], 'outer_exit': 0, 'actual_exit': 0}
            refs['receipt'] = self.private(self.goal / 'attempts' / (name + '-receipt'), receipt)
            phases.append({**refs, 'actual_exit': 0, 'outer_exit': 0})
        applied = {'version': 1, 'status': 'PASS', 'project': t.p.PROJECT, 'identities': STATE['identities'], 'migrations': [{'path': 'actual.sql', 'sha256': 'f' * 64}], 'phases': phases}
        ref = self.private(t.APPLIED, applied)
        binding = {'version': 1, 'project': t.p.PROJECT, 'source': SOURCE, 'identities': STATE['identities'],
                   'migrations': applied['migrations'], 'schema_sha256': 'e' * 64, 'applied_receipt': ref}
        self.private(t.SCHEMA_BINDING, binding)
        return binding

    def test_all_failure_stages_and_nested_timeout_cancellation_facts_retained(self):
        record={}
        first=ValueError('private output limit');second=RuntimeError('private reap detail');third=OSError('private observation detail')
        second.cancelled=True;second.timed_out=True
        second.failure_events=[{'stage':'command_cleanup','exception_class':'RuntimeError'}]
        for error,stage in [(first,'generate'),(second,'reap'),(third,'final_helper_observation')]:t.latch_error(record,error,stage)
        self.assertTrue(record['cancelled']);self.assertTrue(record['timed_out'])
        self.assertEqual(record['failure_events'],[{'stage':'generate','exception_class':'ValueError'},
            {'stage':'reap','exception_class':'RuntimeError'},{'stage':'command_cleanup','exception_class':'RuntimeError'},
            {'stage':'final_helper_observation','exception_class':'OSError'}])
        self.assertNotIn('private',json.dumps(record))

    def test_fixed_command_and_clean_environment(self):
        args = t.argv()
        self.assertEqual(args, [t.r.SUPABASE, 'gen', 'types', '--local', '--lang', 'typescript', '--schema', 'public', '--workdir', str(t.p.WORK), '--network-id', t.p.NETWORK])
        self.assertNotIn('--db-url', args)
        self.assertNotIn('58422', ' '.join(args))
        env = t.child_environment()
        self.assertEqual(env['DOCKER_HOST'], t.r.DOCKER_ENDPOINT)
        self.assertEqual(env['SUPABASE_INTERNAL_IMAGE_REGISTRY'], 'public.ecr.aws')
        self.assertFalse(any('TOKEN' in k or 'PASSWORD' in k or 'API_KEY' in k for k in env))
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'synthetic-forbidden'}):
            with self.assertRaisesRegex(ValueError, 'environment'): t.child_environment()
        with patch.object(t.p, 'lease') as lease:
            with self.assertRaises(SystemExit): t.main(['--db-url', 'postgres://localhost:58422/postgres'])
            lease.assert_not_called()

    def test_source_requires_real_clean_committed_snapshot(self):
        with patch.object(t.r, 'command', side_effect=['a' * 40, ' M source', 'file\0']), patch.object(t.c, 'snapshot', return_value={**SOURCE, 'committed': False}) as snapshot:
            with self.assertRaisesRegex(ValueError, 'committed'): t.source()
            self.assertTrue(snapshot.call_args.kwargs['dirty'])

    def test_binding_checks_actual_shape_hashes_target_and_all_phases(self):
        binding = self.binding()
        with patch.object(t.c, 'manifest', return_value={'migrations': binding['migrations']}):
            self.assertEqual(t.admission(SOURCE, STATE)[0], binding)
            for mutation in ['status', 'exit', 'artifact', 'migrations', 'claimed_receipt', 'coverage']:
                self.binding()
                applied = json.loads(t.APPLIED.read_bytes())
                if mutation == 'status': applied['status'] = 'DECLARED'
                if mutation == 'exit': applied['phases'][0]['actual_exit'] = 1
                if mutation == 'artifact': Path(applied['phases'][1]['readback']['path']).write_bytes(b'changed')
                if mutation == 'migrations': applied['migrations'] = []
                if mutation in ('claimed_receipt', 'coverage'):
                    for phase in applied['phases']:
                        rec = json.loads(Path(phase['receipt']['path']).read_bytes())
                        if mutation == 'claimed_receipt': rec['actual_exit'] = 9
                        else: rec['migrations'] = []
                        phase['receipt'] = self.private(Path(phase['receipt']['path']), rec)
                ref = self.private(t.APPLIED, applied)
                binding['applied_receipt'] = ref; self.private(t.SCHEMA_BINDING, binding)
                with self.subTest(mutation=mutation), self.assertRaises(ValueError): t.admission(SOURCE, STATE)
            t.SCHEMA_BINDING.unlink()
            with self.assertRaises(FileNotFoundError): t.admission(SOURCE, STATE)

    def test_image_requires_exact_cached_architecture_digest_and_override(self):
        value = {'Id': t.IMAGE_ID, 'RepoDigests': [t.REPO_DIGEST], 'Os': 'linux', 'Architecture': 'arm64'}
        with patch.object(t.r, 'data', return_value=[value]) as data:
            self.assertEqual(t.image()['id'], t.IMAGE_ID)
            self.assertEqual(data.call_args.args[0], ['docker', 'image', 'inspect', t.IMAGE])
            for key, wrong in [('Id', 'wrong'), ('RepoDigests', []), ('Architecture', 'amd64')]:
                with patch.object(t.r, 'data', return_value=[{**value, key: wrong}]):
                    with self.assertRaises(ValueError): t.image()
            override = t.p.WORK / 'supabase/.temp/pgmeta-version'; override.parent.mkdir(parents=True); override.write_text('v9.9.9')
            with self.assertRaisesRegex(ValueError, 'override'): t.image()

    def test_owned_db_alias_must_resolve_only_to_owned_db(self):
        net = {'NetworkSettings': {'Networks': {t.p.NETWORK: {'Aliases': ['db'], 'NetworkID': 'owned-network'}}}}
        with patch.object(t.r, 'data', return_value=[net]):
            t.db_alias(STATE, BEFORE)
            with self.assertRaisesRegex(ValueError, 'ambiguous'): t.db_alias(STATE, {**BEFORE, 'ids': {**BEFORE['ids'], 'containers': [DB, 'foreign']}})

    def test_helper_exact_identity_and_private_database_metadata(self):
        value = helper(); launched = time.time() - 1
        result = t.helper(value, CID, BEFORE, STATE, launched)
        self.assertTrue(result['database_metadata_verified'])
        self.assertNotIn('synthetic-secret', json.dumps(result)); self.assertNotIn('Env', result)
        mutations = [lambda v: v.update(Image='wrong'), lambda v: v['Config'].update(Image='other'),
                     lambda v: v.update(Created='2020-01-01T00:00:00Z'), lambda v: v['Config'].update(Cmd=['sh']),
                     lambda v: v['Config'].update(Entrypoint=['sh']), lambda v: v['HostConfig'].update(AutoRemove=False),
                     lambda v: v['HostConfig'].update(ExtraHosts=['db:203.0.113.1']),
                     lambda v: v['Config']['Env'].append('PG_META_DB_HOST=foreign'),
                     lambda v: v.update(Mounts=[{'Type': 'bind'}]), lambda v: v['NetworkSettings']['Ports'].update({'8080/tcp': [{'HostPort': '9999'}]}),
                     lambda v: v['NetworkSettings']['Networks'].update({'foreign': {}}),
                     lambda v: v['Config']['Env'].__setitem__(0, 'PG_META_DB_URL=postgresql://postgres:x@foreign:5432/postgres'),
                     lambda v: v['Config']['Env'].__setitem__(0, 'PG_META_DB_URL=postgresql://other:x@db:5432/postgres'),
                     lambda v: v['Config']['Env'].__setitem__(0, 'PG_META_DB_URL=postgresql://postgres:x@db:5432/postgres?host=foreign')]
        for change in mutations:
            changed = deepcopy(value); change(changed)
            with self.subTest(change=change), self.assertRaises(ValueError): t.helper(changed, CID, BEFORE, STATE, launched)
        with self.assertRaisesRegex(ValueError, 'not new'): t.helper(value, CID, {**BEFORE, 'ids': {'containers': [DB, CID]}}, STATE, launched)

    def test_ambiguous_new_container_is_never_cleaned(self):
        with patch.object(t.r, 'command', return_value=DB + '\n' + CID + '\n' + 'e' * 64) as command:
            with self.assertRaisesRegex(ValueError, 'multiple'): t.observe(BEFORE, STATE, time.time(), None)
            self.assertEqual(command.call_count, 1)
    def generation(self, *, code=0, observed=True, timeout=False, oversize=False, foreign_remaining=False, observations=None):
        directory = t.output_directory(); record = {}
        child = Mock(); child.poll.return_value = code; child.returncode = code
        def spawn(args, **kwargs):
            kwargs['stdout'].write(b'x' * 101 if oversize else body()); kwargs['stdout'].flush()
            kwargs['stderr'].write(b'private diagnostic'); kwargs['stderr'].flush()
            self.assertTrue(kwargs['start_new_session']); self.assertFalse(kwargs['shell'])
            self.assertEqual(kwargs['env']['DOCKER_HOST'], t.r.DOCKER_ENDPOINT)
            return child
        with ExitStack() as stack:
            stack.enter_context(patch.object(t.subprocess, 'Popen', side_effect=spawn))
            reap = stack.enter_context(patch.object(t.r.process, 'reap'))
            stack.enter_context(patch.object(t, 'observe', side_effect=observations, return_value={'id': CID} if observed else None))
            command = stack.enter_context(patch.object(t.r, 'command', return_value=DB+'\n'+CID if foreign_remaining else DB))
            if timeout: stack.enter_context(patch.object(t, 'SECONDS', 0))
            if oversize: stack.enter_context(patch.object(t, 'LIMIT', 100))
            if code or not observed or timeout or oversize or foreign_remaining or observations:
                with self.assertRaises(ValueError): t.generate(directory, BEFORE, STATE, record)
            else:
                self.assertEqual(t.generate(directory, BEFORE, STATE, record), body())
            reap.assert_called_once_with(child)
            self.assertTrue(command.call_args_list)
            self.assertTrue(all(call.args[0] == ['docker', 'ps', '-aq', '--no-trunc'] for call in command.call_args_list))
        self.assertEqual(record['actual_exit'], code)
        self.assertTrue(record['process_group_absent'])
        self.assertNotIn('private diagnostic', json.dumps(record))
        for name in ('generator.stdout.private', 'generator.stderr.private'):
            self.assertEqual((directory / name).stat().st_mode & 0o777, 0o600)
        return record

    def test_actual_exit_capture_and_success(self): self.generation()
    def test_cli_failure_preserves_actual_exit(self): self.assertEqual(self.generation(code=7)['actual_exit'], 7)
    def test_unobserved_helper_cannot_claim_target(self): self.generation(observed=False)
    def test_timeout_reaps_process_and_helper(self): self.generation(timeout=True)
    def test_output_limit_reaps_without_reading_oversized_capture(self): self.generation(oversize=True)
    def test_failed_cli_preserves_sole_matching_foreign_helper(self):
        record=self.generation(code=7, foreign_remaining=True)
        self.assertTrue(record['reconciliation_required']);self.assertEqual(record['helper_ownership'],'UNPROVEN')
        self.assertFalse(record['helper_stop_authority']);self.assertEqual(record['helper_cleanup'],'CLI_AUTO_REMOVE_ONLY')
    def test_timeout_preserves_helpers_without_docker_mutation(self):
        record=self.generation(timeout=True, foreign_remaining=True)
        self.assertTrue(record['timed_out']);self.assertTrue(record['reconciliation_required'])
    def test_transient_ambiguity_is_not_erased_by_a_later_match(self):
        record=self.generation(observations=[ValueError('multiple new containers'),{'id':CID}])
        self.assertEqual(record['helper_observation'],'AMBIGUOUS');self.assertTrue(record['reconciliation_required'])
        self.assertEqual(record['helper_observations'],['AMBIGUOUS','MATCHED'])
    def test_secondary_nested_timeout_and_cancellation_are_latched(self):
        for error in [t.r.process.BoundedTimeout('synthetic bounded timeout'),KeyboardInterrupt()]:
            record=self.generation(oversize=True,observations=[error])
            self.assertTrue(record['timed_out'] if isinstance(error,t.r.process.BoundedTimeout) else record['cancelled'])

    def test_compose_normalization_and_body_validation(self):
        artifact = t.compose(body())
        self.assertTrue(artifact.startswith(t.HEADER.encode())); self.assertTrue(artifact.endswith(b'\n'))
        self.assertFalse(artifact.endswith(b'\n\n')); self.assertNotIn(b'MCP', artifact)
        for raw in (b'junk', body().replace(b'public:', b'auth:'), body() + b'\0'):
            with self.assertRaises(ValueError): t.compose(raw)

    def test_no_overwrite_private_outputs_and_promotion_cas(self):
        directory = t.output_directory(); target = directory / 'artifact'
        t.private_bytes(target, b'one')
        with self.assertRaises(FileExistsError): t.private_bytes(target, b'two')
        t.promote(b'new generated types', b'original source types\n', lambda:None)
        self.assertEqual(t.DESTINATION.read_bytes(), b'new generated types')
        with self.assertRaisesRegex(ValueError, 'changed'): t.promote(b'wrong replacement', b'original source types\n', lambda:None)

    def test_cancellation_immediately_before_replace_preserves_destination(self):
        def cancelled():raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):t.promote(b'refused replacement',b'original source types\n',cancelled)
        self.assertEqual(t.DESTINATION.read_bytes(),b'original source types\n')

    def test_final_guard_cannot_overwrite_a_new_destination_edit(self):
        def edit():t.DESTINATION.write_bytes(b'new entered edit during final guard\n')
        with self.assertRaisesRegex(ValueError,'during final guard'):t.promote(b'generated replacement',b'original source types\n',edit)
        self.assertEqual(t.DESTINATION.read_bytes(),b'new entered edit during final guard\n')

    def test_v2_requires_minted_scope_and_does_not_fall_back_to_v1(self):
        self.private(t.SCHEMA_BINDING,{'version':2})
        with patch.object(t,'_admission_v1') as old,self.assertRaisesRegex(ValueError,'minted'):t.admission(SOURCE,STATE)
        old.assert_not_called()
        with self.assertRaises(ValueError):t.admission(SOURCE,STATE,Mock())

    def test_v2_entry_selects_source_purpose_without_outer_legacy_lease(self):
        scope=Mock();scope_context=Mock();scope_context.__enter__=Mock(return_value=scope);scope_context.__exit__=Mock(return_value=False)
        module=Mock();module.entry_scope.return_value=scope_context
        with patch.object(t,'schema',return_value=module),patch.object(t,'run',return_value='synthetic receipt') as run,patch.object(t.p,'lease') as old:
            self.assertEqual(t.main(['--check','--witness-v2']),'synthetic receipt')
        module.entry_scope.assert_called_once_with(purpose='types');run.assert_called_once_with('check',scope);old.assert_not_called()

    def test_v2_write_retains_actual_input_binding_and_prepost_artifacts(self):
        scope=Mock();binding={'schema_sha256':t.c.digest(b'catalog'),'epoch':'prefixture',
            'witness':dict(path='/private/tmp/synthetic-conformance.json',sha256='a'*64)}
        with self.run_stack(),patch.object(t,'admission',return_value=(binding,{})):
            path=t.run('write',scope)
        receipt=json.loads(path.read_bytes())
        self.assertEqual((receipt['version'],receipt['kind'],receipt['promotion_performed']),
            (2,'next-ten-types-witness',True))
        self.assertEqual(scope.guard_metadata.call_count,1)
        for key in ('binding','manifest','preimage','postimage'):
            ref=receipt['admission'][key];self.assertEqual(t.c.digest(Path(ref['path']).read_bytes()),ref['sha256'])
        self.assertEqual(Path(receipt['admission']['preimage']['path']).read_bytes(),b'original source types\n')
        self.assertEqual(Path(receipt['admission']['postimage']['path']).read_bytes(),t.DESTINATION.read_bytes())

    def test_v2_final_metadata_refusal_preserves_old_types_and_truthful_failed_receipt(self):
        scope=Mock();scope.guard_metadata.side_effect=ValueError('source changed')
        binding={'schema_sha256':t.c.digest(b'catalog'),'epoch':'prefixture',
            'witness':dict(path='/private/tmp/synthetic-conformance.json',sha256='a'*64)}
        with self.run_stack(),patch.object(t,'admission',return_value=(binding,{})),self.assertRaises(t.Failure) as failed:t.run('write',scope)
        receipt=json.loads(failed.exception.receipt.read_bytes())
        self.assertFalse(receipt['promotion_performed']);self.assertEqual(receipt['status'],'FAIL')
        self.assertEqual(t.DESTINATION.read_bytes(),b'original source types\n')

    def run_stack(self, *, changed=False, bad_catalog=False):
        stack = ExitStack()
        binding = {'schema_sha256': t.c.digest(b'catalog')}
        self.private(t.SCHEMA_BINDING, {'test': True}); self.private(t.c.MANIFEST, {'test': True})
        stack.enter_context(patch.object(t.p, 'validate'))
        stack.enter_context(patch.object(t.r, 'owned', return_value=STATE))
        stack.enter_context(patch.object(t, 'source', return_value=SOURCE))
        stack.enter_context(patch.object(t, 'admission', return_value=(binding, {})))
        stack.enter_context(patch.object(t.p, 'regular', return_value=b'binary'))
        stack.enter_context(patch.object(t.r, 'SUPABASE_HASH', t.c.digest(b'binary')))
        stack.enter_context(patch.object(t.r, 'command', return_value=t.p.CLI))
        stack.enter_context(patch.object(t, 'image', return_value={}))
        stack.enter_context(patch.object(t, 'inventory', side_effect=[BEFORE, {**BEFORE, 'states': {'foreign': 'changed'}} if changed else BEFORE, BEFORE]))
        stack.enter_context(patch.object(t, 'db_alias'))
        stack.enter_context(patch.object(t, 'catalog', return_value=b'wrong' if bad_catalog else b'catalog'))
        stack.enter_context(patch.object(t, 'generate', return_value=body()))
        return stack

    def test_check_uses_fresh_cli_body_and_never_promotes(self):
        t.DESTINATION.write_bytes(t.compose(body()))
        with self.run_stack(), patch.object(t, 'promote') as promote:
            path = t.run('check'); self.assertEqual(json.loads(path.read_bytes())['status'], 'PASS'); promote.assert_not_called()
        with self.run_stack(), patch.object(t, 'promote') as promote:
            t.DESTINATION.write_bytes(b'drift')
            with self.assertRaises(RuntimeError): t.run('check')
            promote.assert_not_called()

    def test_inventory_or_schema_drift_prevents_any_write(self):
        for kwargs in ({'changed': True}, {'bad_catalog': True}):
            with self.run_stack(**kwargs), patch.object(t, 'promote') as promote:
                with self.assertRaises(RuntimeError): t.run('write')
                promote.assert_not_called()
                self.assertEqual(t.DESTINATION.read_bytes(), b'original source types\n')

    def test_transient_inventory_drift_remains_unknown_after_resources_return(self):
        with self.run_stack(changed=True),patch.object(t,'promote') as promote:
            with self.assertRaises(t.Failure) as result:t.run('write')
            receipt=json.loads(result.exception.receipt.read_bytes())
            self.assertEqual(receipt['status'],'UNKNOWN');self.assertEqual(receipt['inventory_status'],'CHANGED')
            self.assertEqual(receipt['inventory_observations'],['CHANGED','IDENTICAL'])
            self.assertEqual(receipt['before'],receipt['after']);self.assertTrue(receipt['reconciliation_required'])
            promote.assert_not_called()

    def test_capture_failure_and_missing_final_manifest_never_write_generated_types(self):
        with self.run_stack(), patch.object(t, 'private_bytes', side_effect=OSError('disk refused')), patch.object(t, 'promote') as promote:
            with self.assertRaises(OSError): t.run('write')
            promote.assert_not_called()
        with self.run_stack(), patch.object(t, 'admission', side_effect=ValueError('missing fixed manifest')), patch.object(t, 'generate') as generate:
            with self.assertRaises(RuntimeError): t.run('write')
            generate.assert_not_called()
            self.assertEqual(t.DESTINATION.read_bytes(), b'original source types\n')

    def test_signal_and_spawn_failure_do_not_adopt_or_cleanup_unknown_resources(self):
        for interrupted in (False, True):
            directory = t.output_directory(); record = {}; child = Mock(); child.returncode = -15
            def spawn(*args, **kwargs):
                if not interrupted: raise OSError('spawn refused')
                signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
                return child
            with patch.object(t.subprocess, 'Popen', side_effect=spawn), patch.object(t.r.process, 'reap') as reap, patch.object(t, 'observe', return_value=None) as observe, patch.object(t, 'added_containers',return_value=set()) as added:
                with self.assertRaises(BaseException): t.generate(directory, BEFORE, STATE, record)
                self.assertEqual(reap.call_count, int(interrupted))
                if interrupted:
                    added.assert_called_once_with(BEFORE)
                else:
                    observe.assert_not_called(); added.assert_not_called()
                self.assertIsNone(record['helper'])

    def test_failed_spawn_cannot_adopt_even_a_matching_foreign_helper(self):
        directory = t.output_directory(); record = {}
        with patch.object(t.subprocess, 'Popen', side_effect=OSError('spawn refused')), patch.object(t, 'observe', return_value={'id': CID}) as observe, patch.object(t, 'added_containers') as added:
            with self.assertRaises(OSError): t.generate(directory, BEFORE, STATE, record)
            observe.assert_not_called(); added.assert_not_called()
        self.assertIsNone(record['helper']); self.assertIsNone(record['actual_exit'])

    def test_signal_during_each_final_cleanup_step_prevents_success(self):
        for step in ('reap', 'observe', 'disappearance'):
            with self.subTest(step=step):
                directory = t.output_directory(); record = {}; child = Mock(); child.returncode = 0; child.poll.return_value = 0
                def spawn(*args, **kwargs):
                    kwargs['stdout'].write(body()); kwargs['stdout'].flush(); return child
                count = 0
                def observe(*args, **kwargs):
                    nonlocal count
                    count += 1
                    if step == 'observe' and count == 2: signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
                    return {'id': CID}
                def cancel(*args): signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
                previous = signal.getsignal(signal.SIGTERM)
                def remaining(*_args):
                    if step=='disappearance':cancel()
                    return set()
                with patch.object(t.subprocess, 'Popen', side_effect=spawn), patch.object(t.r.process, 'reap', side_effect=cancel if step == 'reap' else None), patch.object(t, 'observe', side_effect=observe), patch.object(t, 'added_containers',side_effect=remaining):
                    with self.assertRaises(KeyboardInterrupt): t.generate(directory, BEFORE, STATE, record)
                self.assertEqual(signal.getsignal(signal.SIGTERM), previous)
                self.assertEqual(record['actual_exit'], 0)

    def test_signal_during_postchecks_never_promotes(self):
        real_promote=t.promote
        for at in ('catalog','inventory','admission','promotion'):
            with self.subTest(at=at),self.run_stack(),patch.object(t,'promote', wraps=t.promote) as promote:
                def cancelled(*args):
                    signal.getsignal(signal.SIGTERM)(signal.SIGTERM,None)
                    if at=='catalog':return b'catalog'
                    if at=='inventory':return BEFORE
                    return ({'schema_sha256':t.c.digest(b'catalog')},{})
                with ExitStack() as checks:
                    if at in ('catalog','inventory','admission'):
                        target={'catalog':'catalog','inventory':'inventory','admission':'admission'}[at]
                        calls=0
                        def delayed(*args):
                            nonlocal calls
                            calls+=1
                            if calls==2:return cancelled()
                            return b'catalog' if at=='catalog' else BEFORE if at=='inventory' else ({'schema_sha256':t.c.digest(b'catalog')},{})
                        checks.enter_context(patch.object(t,target,side_effect=delayed))
                    else:
                        def before_replace(raw,expected,check):
                            signal.getsignal(signal.SIGTERM)(signal.SIGTERM,None)
                            return real_promote(raw,expected,check)
                        promote.side_effect=before_replace
                    with self.assertRaises(t.Failure):t.run('write')
                self.assertEqual(t.DESTINATION.read_bytes(),b'original source types\n')
                if at!='promotion':promote.assert_not_called()


    def test_main_uses_controller_lease_and_only_explicit_write(self):
        with patch.object(t.p, 'lease', return_value=nullcontext()) as lease, patch.object(t, 'run') as run:
            t.main([]); self.assertEqual(run.call_args.args, ('capture',))
            t.main(['--write']); self.assertEqual(run.call_args.args, ('write',))
            t.main(['--check']); self.assertEqual(run.call_args.args, ('check',))
            lease.assert_called_with('controller')


if __name__ == '__main__':
    unittest.main()
