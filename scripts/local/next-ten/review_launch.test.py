#!/usr/bin/env python3
"""Pure canonical-launch and terminal-chain regressions. No providers or runtimes."""
import copy
from contextlib import ExitStack
import importlib.util
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec); spec.loader.exec_module(result)
    return result

cap = load('capture_test', HERE.parent / 'next-ten-review.py')
base = load('verifier_fixtures', HERE.parent / 'next-ten-verify.test.py')
c, policy = cap.c, cap.policy
SOURCE, SESSION, NONCE = base.SOURCE, base.SESSION, base.NONCE


class LaunchTests(unittest.TestCase):
    def setUp(self):
        self.fixture = base.ContractTests(); self.fixture.setUp()
        self.temp = self.fixture.goal; self.stack = ExitStack()
        self.stack.enter_context(patch.object(c, 'GOAL', self.temp))
        self.stack.enter_context(patch.object(c, 'ROOT', self.temp / 'source'))
        self.stack.enter_context(patch.object(policy, 'binary_identity', return_value={'native': 'pinned', 'launcher': 'pinned'}))
        self.stack.enter_context(patch.object(policy, 'config_constraints', return_value=[]))

    def tearDown(self):
        self.stack.close(); self.fixture.tearDown()

    def launch(self, provider='codex', kind='security'):
        return {**policy.context(provider), 'argv': policy.argv(provider, 'C1', kind, SESSION),
                'lane': 'Codex ChatGPT OAuth' if provider == 'codex' else 'Claude Max OAuth', 'service_tier': 'priority'}

    def test_independent_exact_vectors_and_role_policy(self):
        expected = ['/opt/homebrew/bin/codex', 'exec', '--ignore-user-config', '--model', 'gpt-6.1-sol',
                    '-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"',
                    '-c', 'model_reasoning_effort="xhigh"', '-c', 'service_tier="priority"',
                    '-c', 'mcp_servers.terroir_components={command="bash",args=["scripts/mcp/shadcn.sh"],enabled=false}',
                    '-c', 'mcp_servers.terroir_21st={url="https://21st.dev/api/mcp",enabled=false}',
                    '-c', 'mcp_servers.terroir_jev={command="bash",args=["scripts/mcp/launch.sh","jev"],enabled=false}',
                    '--sandbox', 'read-only', '--ephemeral', '--json', '--output-last-message',
                    str(self.temp / 'reviews/C1.security.last-message.txt'), '-']
        self.assertEqual(policy.argv('codex', 'C1', 'security', SESSION), expected)
        controls = ['--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
                    '--setting-sources', '', '--tools', 'Read,Glob,Grep', '--no-session-persistence']
        self.assertEqual(policy.argv('claude', 'C1', 'opus_max', SESSION),
                         [policy.CLAUDE, '-p', *controls, '--model', 'claude-opus-5-5', '--output-format', 'json', '--session-id', SESSION])
        self.assertEqual(policy.argv('claude', 'C1', 'opus_max', SESSION, True), [policy.CLAUDE, *controls, 'auth', 'status'])
        for provider, kind in [('codex', 'security'), ('claude', 'opus_max'), ('claude', 'security')]:
            policy.validate(self.launch(provider, kind), provider, 'C1', kind, SESSION)

    def test_every_noncanonical_alias_duplicate_override_or_omission_rejected(self):
        extensions = [['--model', 'gpt-6-astra'], ['--model', 'gpt-6.1-sol'], ['-m', 'gpt-6.1-sol'], ['--model=gpt-6.1-sol'],
                      ['-c', 'model_provider="external"'], ['-c', 'forced_login_method="api"'], ['-c', 'service_tier="default"'],
                      ['-c', 'model_reasoning_effort="low"'], ['-c', 'model_providers.openai.base_url="https://foreign"'],
                      ['-c', 'mcp_servers.terroir_21st.enabled=true'],
                      ['--profile', 'other'], ['--oss'], ['--enable', 'foreign'], ['--dangerously-bypass-approvals-and-sandbox'], ['extra prompt']]
        for extra in extensions:
            launch = self.launch(); launch['argv'] += extra
            with self.subTest(extra=extra), self.assertRaises(c.Refusal): policy.validate(launch, 'codex', 'C1', 'security', SESSION)
        for flag in ['--ignore-user-config', '--sandbox', '--ephemeral', '--json', '--output-last-message', '-']:
            launch = self.launch(); launch['argv'].remove(flag)
            with self.subTest(flag=flag), self.assertRaises(c.Refusal): policy.validate(launch, 'codex', 'C1', 'security', SESSION)
        for name in policy.DISABLED_MCP:
            launch = self.launch(); index = launch['argv'].index(f'mcp_servers.{name}={policy.DISABLED_MCP[name]}')
            del launch['argv'][index-1:index+1]
            with self.subTest(server=name), self.assertRaises(c.Refusal): policy.validate(launch, 'codex', 'C1', 'security', SESSION)
        for extra in [['--bare'], ['--settings', '{}'], ['--fallback-model', 'other'], ['--plugin-dir', '/foreign'], ['--mcp-config', '{}'], ['--tools', 'Bash']]:
            launch = self.launch('claude'); launch['argv'] += extra
            with self.assertRaises(c.Refusal): policy.validate(launch, 'claude', 'C1', 'security', SESSION)

    def test_actual_environment_cwd_and_native_identity_must_match(self):
        self.assertEqual(policy.environment()['HOME'], str(Path.home()))  # changed: derived from the running user
        self.assertTrue(policy.environment()['PATH'].startswith(str(Path.home() / '.nvm/versions/node/v24.18.0/bin') + ':'))
        for key, value in [('HOME', '/foreign'), ('PATH', '/foreign'), ('OPENAI_API_KEY', 'synthetic'), ('HTTP_PROXY', 'http://foreign'), ('CODEX_HOME', '/foreign')]:
            launch = self.launch(); launch['environment'][key] = value
            with self.assertRaises(c.Refusal): policy.validate(launch, 'codex', 'C1', 'security', SESSION)
        for field, value in [('cwd', '/foreign'), ('binary_identity', {'native': 'swapped'}), ('config_constraints', [{'state': 'present'}]), ('environment_keys', ['HOME', 'PATH'])]:
            launch = self.launch(); launch[field] = value
            with self.assertRaises(c.Refusal): policy.validate(launch, 'codex', 'C1', 'security', SESSION)

    def test_native_swap_and_applicable_configuration_block_before_execution(self):
        real_policy = load('binary_check_policy', HERE / 'review_launch.py'); real_policy.install(c)
        data = b'pinned-test-binary'; sha = base.c.digest(data)
        pins = {path: sha for path in real_policy.PINS}
        def resolve(path):
            return Path(real_policy.LAUNCHER) if str(path) == real_policy.CODEX else path
        with patch.object(real_policy, 'PINS', pins), patch.object(Path, 'resolve', resolve), patch.object(Path, 'is_file', return_value=True), patch.object(Path, 'stat', return_value=SimpleNamespace(st_nlink=1)), patch.object(Path, 'exists', return_value=False):
            def opened(path, *args, **kwargs): return io.BytesIO(b'swapped' if str(path) == real_policy.NATIVE else data)
            with patch.object(Path, 'open', opened), self.assertRaisesRegex(c.Refusal, 'binary change'): real_policy.binary_identity('codex')
        # Use an independently loaded policy without fixture patches.
        checker = load('config_check_policy', HERE / 'review_launch.py'); checker.install(c)
        for provider in ['codex', 'claude']:
            with patch.object(Path, 'exists', lambda path: path != c.ROOT / '.codex/config.toml'), patch.object(Path, 'open') as opened, self.assertRaises(c.Refusal): checker.config_constraints(provider)
            opened.assert_not_called()

    def test_only_reviewed_repository_bytes_are_admitted_with_mcp_disabled(self):
        checker = load('project_config_policy', HERE / 'review_launch.py'); checker.install(c)
        path = c.ROOT / '.codex/config.toml'; path.parent.mkdir(parents=True)
        raw = (HERE.parents[2] / '.codex/config.toml').read_bytes(); path.write_bytes(raw)
        self.assertEqual(base.c.digest(raw), checker.PROJECT_CONFIG_SHA)
        with patch.object(Path, 'exists', lambda candidate: candidate == path):
            result = checker.config_constraints('codex')
            self.assertEqual(result[0], {'path': str(path), 'state': 'admitted_mcp_disabled', 'sha256': checker.PROJECT_CONFIG_SHA})
            path.write_bytes(raw + b'\n[mcp_servers.unreviewed]\nenabled=true\n')
            with self.assertRaisesRegex(c.Refusal, 'unreviewed repository'): checker.config_constraints('codex')
            path.write_bytes(raw)
            with patch.object(Path, 'is_symlink', lambda candidate: candidate == path), self.assertRaises(c.Refusal): checker.config_constraints('codex')
        extra = c.ROOT.parent / '.codex/config.toml'
        with patch.object(Path, 'exists', lambda candidate: candidate in (path, extra)), self.assertRaises(c.Refusal): checker.config_constraints('codex')

    def template(self):
        path = self.temp / 'reviews/C1.security.prompt-template.txt'; path.parent.mkdir(exist_ok=True)
        path.write_text('Inspect only the admitted source and synthetic evidence.'); path.chmod(0o600)

    def test_mock_capture_uses_canonical_child_and_preserves_original_outputs(self):
        self.template(); calls = []
        def execute(argv, **kwargs):
            calls.append((argv, kwargs)); prompt = kwargs['input']; nonce = prompt.split('REVIEW_EXECUTION:')[1].split()[0]
            text = 'C1 security source ' + SOURCE['tree_sha256'] + '\nREVIEW_EXECUTION:' + nonce + '\nVERDICT: APPROVED\n'
            Path(argv[argv.index('--output-last-message') + 1]).write_text(text)
            events = [{'type': 'thread.started', 'thread_id': SESSION}, {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}},
                      {'type': 'turn.completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}}]
            return 0, ''.join(json.dumps(x) + '\n' for x in events), ''
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'synthetic-not-forwarded', 'HOME': '/foreign'}):
            launch = cap.capture('C1', 'security', 'codex', executor=execute, source_reader=lambda: SOURCE)
        self.assertEqual(calls[0][0], policy.argv('codex', 'C1', 'security', SESSION))
        self.assertEqual(calls[0][1]['env'], policy.environment()); self.assertEqual(calls[0][1]['cwd'], c.ROOT)
        self.assertEqual(launch['actual_exit'], 0); self.assertNotIn('model', launch)  # model/tier are launch-pinned, not provider fields
        self.assertFalse((self.temp / 'reviews/C1.security.json').exists())

    def test_failed_mock_capture_keeps_nonzero_exit_and_bytes_without_fallback(self):
        self.template(); calls = []
        def failed(argv, **kwargs): calls.append(argv); return 9, 'original-output', 'original-error'
        with self.assertRaises(c.Refusal): cap.capture('C1', 'security', 'codex', executor=failed, source_reader=lambda: SOURCE)
        launch = json.loads((self.temp / 'reviews/C1.security.launch.json').read_text())
        self.assertEqual(launch['actual_exit'], 9); self.assertEqual(len(calls), 1)
        self.assertEqual((self.temp / 'reviews/C1.security.provenance.jsonl').read_text(), 'original-output')
        self.assertEqual((self.temp / 'reviews/C1.security.stderr.private').read_text(), 'original-error')

    def test_malformed_zero_exit_retains_original_receipt_and_private_outputs(self):
        self.template()
        with self.assertRaises(c.Refusal):
            cap.capture('C1', 'security', 'codex', executor=lambda *a, **k: (0, 'malformed-jsonl', 'original-error'), source_reader=lambda: SOURCE)
        launch = json.loads((self.temp / 'reviews/C1.security.launch.json').read_text())
        self.assertEqual(launch['actual_exit'], 0)
        for name, content in [('provenance.jsonl', 'malformed-jsonl'), ('stderr.private', 'original-error')]:
            path = self.temp / ('reviews/C1.security.' + name)
            self.assertEqual(path.read_text(), content); self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_interrupted_executor_retains_partial_receipt_without_invented_exit_or_streams(self):
        self.template()
        def interrupted(*args, **kwargs): raise RuntimeError('synthetic executor termination')
        with self.assertRaises(RuntimeError):
            cap.capture('C1', 'security', 'codex', executor=interrupted, source_reader=lambda: SOURCE)
        launch = json.loads((self.temp / 'reviews/C1.security.launch.json').read_text())
        self.assertIsNone(launch['actual_exit']); self.assertNotIn('stdout_sha256', launch)
        self.assertFalse((self.temp / 'reviews/C1.security.provenance.jsonl').exists())

    def test_mock_claude_auth_and_review_share_controls_context_and_binding(self):
        self.template(); calls = []
        def execute(argv, **kwargs):
            calls.append((argv, kwargs))
            if argv[-2:] == ['auth', 'status']:
                return 0, json.dumps({'loggedIn': True, 'subscriptionType': 'max', 'apiProvider': 'firstParty', 'authMethod': 'oauth_token'}), ''
            prompt = kwargs['input']; nonce = prompt.split('REVIEW_EXECUTION:')[1].split()[0]
            body = 'C1 security source ' + SOURCE['tree_sha256'] + '\nREVIEW_EXECUTION:' + nonce + '\nVERDICT: APPROVED\n'
            return 0, json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'session_id': argv[-1],
                'result': body, 'modelUsage': {'claude-sonnet-5-5': {'inputTokens': 12, 'outputTokens': 20}}}), ''
        launch = cap.capture('C1', 'security', 'claude', executor=execute, source_reader=lambda: SOURCE)
        self.assertEqual(len(calls), 2)
        for index, (argv, kwargs) in enumerate(calls):
            self.assertEqual(argv, policy.argv('claude', 'C1', 'security', launch['session_id'], auth=index == 0))
            self.assertEqual(kwargs['env'], policy.environment()); self.assertEqual(kwargs['cwd'], c.ROOT)
        auth = json.loads((self.temp / 'reviews/C1.security.auth-launch.json').read_text())
        self.assertEqual(auth['execution_id'], launch['execution_id']); self.assertEqual(auth['source'], launch['source'])

    def test_900_second_review_authentication_is_fresh_at_launch(self):
        self.fixture.review_packets(); b = base.c; prefix = self.temp / 'reviews/C1.opus_max'
        path = Path(str(prefix) + '.launch.json'); launch = json.loads(path.read_text()); launch.update(started_at=time.time() - 900, completed_at=time.time() - 1); base.write(path, launch)
        auth_path = Path(str(prefix) + '.auth-launch.json'); auth = json.loads(auth_path.read_text())
        auth.update(started_at=launch['started_at'] - 2, completed_at=launch['started_at'] - 1); base.write(auth_path, auth)
        os.utime(Path(str(prefix) + '.auth-status.json'), (auth['completed_at'], auth['completed_at']))
        self.assertEqual(len(b.reviews('C1', SOURCE)), 4)


class TerminalChainTests(unittest.TestCase):
    def setUp(self):
        self.fixture = base.ContractTests(); self.fixture.setUp()
        self.c, self.e, self.p = base.c, base.engine, base.parsers
        self.goal = self.fixture.goal; self.target = self.fixture.manifest(); base.write(self.c.MANIFEST, self.target)
        self.stack = ExitStack(); self.stack.enter_context(patch.object(self.c, 'reviews', return_value=[]))
        # This class tests terminal proof-chain binding, not fixture admission.
        # Its child proofs/outputs are synthetic throughout. Keep production C10
        # unsupported; the real pure-binder adversarial tests live in base.
        def terminal_unit_bundle(criterion, challenge, manifest, sql_path=None):
            self.assertEqual(manifest, self.target)
            selected = self.p.sql_paths(criterion)[0] if sql_path is None else sql_path
            self.assertIn(selected,self.p.sql_paths(criterion))
            text = '-- explicit terminal-chain unit fixture ' + criterion + ':' + selected + '\n' + challenge
            return text, self.c.digest(('terminal-unit-context:' + criterion + ':' + selected).encode())
        self.stack.enter_context(patch.object(self.p, 'sql_bundle', side_effect=terminal_unit_bundle))
        (self.c.ROOT / 'src/types').mkdir(parents=True); (self.c.ROOT / 'src/types/database.ts').write_text('synthetic schema')

    def tearDown(self): self.stack.close(); self.fixture.tearDown()

    def proof(self, criterion):
        obj = self.e.Execution(criterion, 'all'); obj.bound_source = SOURCE
        plan = self.p.execution_plan(criterion, obj.directory, obj.nonce)
        for kind, _, files in plan:
            for name in files:
                path = self.c.ROOT / name; path.parent.mkdir(parents=True, exist_ok=True)
                if not path.exists(): path.write_text('stable synthetic assertion source')
        for kind, argv, files in plan:
            results, err, stdin = None, '', None
            if kind == 'head': out = SOURCE['revision']
            elif kind == 'status': out = ''
            elif kind == 'tracked': out = 'tracked-source\0'
            elif kind == 'node': out = 'v24.18.0'
            elif kind == 'unittest': out, err = '', 'Ran 1 test in 0.1s\nOK\n'; results = self.p.unittest_result(out, err)
            elif kind == 'vitest':
                executable = self.c.source_test_files(criterion, argv)
                wire = base.vitest_payload(); wire['numTotalTests'] = wire['numPassedTests'] = len(executable)
                wire['testResults'] = [{**copy.deepcopy(wire['testResults'][0]), 'name': name} for name in executable]
                out = json.dumps(wire); results = self.p.vitest(out, executable)
            elif kind == 'verify': out = json.dumps({'status': 'PASS', 'project': self.c.PROJECT, 'identities': self.target['identities']}); results = {'owned_runtime_verified': True}
            elif kind == 'tap':
                count=self.p.sql_assertions(criterion,files[0]) or 1
                out = '1..'+str(count)+'\n'+''.join('ok '+str(n)+' - scoped ledger '+str(n)+'\n' for n in range(1,count+1))+'NEXT_TEN_FINISH:'+obj.nonce
                stdin=self.p.sql_bundle(criterion,obj.nonce,self.target,files[0])[0];results=self.p.tap(out,obj.nonce,self.p.sql_assertions(criterion,files[0]))
            elif kind in {'live', 'bootstrap'}:
                wire = base.ParserTests().live(); wire.update(criterion=criterion, challenge=obj.nonce)
                if kind == 'bootstrap':
                    wire.update(checks=[{'name': x, 'passed': True, 'assertions': 1} for x in self.p.T0_CHECKS], migrations=[], generated_types_sha256=self.c.digest(self.c.source_file('src/types/database.ts')))
                out = json.dumps(wire); results = self.p.live_report(out, criterion, SOURCE, obj.nonce, kind == 'bootstrap', self.target)
            elif kind == 'browser':
                folder = obj.directory / 'browser'; folder.mkdir(mode=0o700); out = json.dumps(base.browser_report(folder, criterion)); results = self.p.browser(out, criterion, folder)
            elif kind == 'integration': out = 'Compiled successfully\nRoute (app)' if argv[-1] == 'build' else ''; results = {'executed_integration': True, 'production_build': argv[-1] == 'build'}
            elif kind == 'stop': out = json.dumps({'status': 'PASS', 'project': self.c.PROJECT, 'phase': 'stopped'}); results = {'owned_shutdown_verified': True, 'preview_group_absent': True, 'protected_resources_unchanged': True}
            else: self.fail('unknown producer')
            with patch.object(base.v.r.process, 'bounded', return_value=(0, out, err)):
                _, _, record = obj.execute(argv, input=stdin)
            if kind == 'tap': record['fixture_context_sha256'] = self.p.sql_bundle(criterion, obj.nonce, self.target, files[0])[1]
            if files: record['source_files'] = {name: self.c.digest(self.c.source_file(name)) for name in files}
            if results is not None: record['results'] = results
        value = {'version': 1, 'criterion': criterion, 'layer': 'all', 'status': 'VERIFIED', 'complete': True,
                 'source': SOURCE, 'reviews': [], 'commands': obj.commands, 'challenge': obj.nonce,
                 'started_at': obj.started_at, 'completed_at': time.time(), 'target': self.target['identities'],
                 'manifest_sha256': self.c.digest(self.c.regular(self.c.MANIFEST, self.goal, True)), '_attempt_directory': str(obj.directory)}
        if criterion == 'T11':
            self.e.retain_terminal_inputs(value, obj.directory)
            self.e.terminal_chain(value, self.target)  # exact same gate as creation and replay
            value['terminal_ownership_sha256'] = self.c.digest(self.stopped)
        self.store(value)
        return value

    def store(self, value):
        path = Path(value['_attempt_directory']) / 'attempt.json'; inner = copy.deepcopy(value); inner.pop('attempt', None)
        base.write(path, inner); value['attempt'] = {'path': str(path), 'sha256': self.c.digest(path.read_bytes())}
        base.write(self.goal / 'proof' / (value['criterion'] + '.txt'), value)

    def linked_terminal(self):
        children = [self.proof(name) for name in self.c.CRITERIA if name != 'T11']
        images = {x['sha256'] for child in children for record in child['commands'] for x in record.get('results', {}).get('screenshots', [])}
        common = {'source': SOURCE, 'project': self.c.PROJECT, 'app': self.c.APP, 'target': self.target['identities']}
        base.write(self.goal / 'evidence/browser-shown.json', {**common, 'artifact_hashes': sorted(images), 'surface': 'ego-lite', 'observed_at': time.time()})
        base.write(self.goal / 'evidence/preview-shutdown.json', {**common, 'child_pgid': 424242, 'completed_at': time.time()})
        self.stopped = json.dumps({'phase': 'stopped', 'identities': self.target['identities']}).encode()
        self.stack.enter_context(patch.object(base.v.r.p, 'private', return_value=self.stopped))
        self.stack.enter_context(patch.object(base.v.r, 'identities', return_value=self.target['identities']))
        self.stack.enter_context(patch.object(base.v.r, 'data', return_value=[{'State': {'Running': False}}]))
        self.stack.enter_context(patch.object(base.v.r, 'preserved'))
        terminal = self.proof('T11')
        self.assertTrue(self.e.validate_proof('T11', SOURCE, self.target)['complete'])
        return terminal

    def test_valid_complete_children_and_retained_receipts_replay(self):
        value = self.linked_terminal()
        self.assertEqual(len(value['prerequisites']), 11)
        self.assertNotEqual(value['terminal_ownership_sha256'], self.target['ownership_sha256'])

    def test_missing_extra_stale_foreign_children_and_missing_or_altered_receipts_rejected(self):
        original = self.linked_terminal()
        snapshot = {p: p.read_bytes() for p in self.goal.rglob('*') if p.is_file()}
        for mutation in ['missing_child', 'extra_child', 'stale_child', 'foreign_child', 'missing_shown', 'altered_shown', 'missing_shutdown', 'altered_shutdown']:
            for path, raw in snapshot.items(): path.write_bytes(raw); path.chmod(0o600)
            value = copy.deepcopy(original)
            if mutation == 'missing_child': (self.goal / 'proof/C5.txt').unlink()
            elif mutation == 'extra_child': value['prerequisites'].append({'criterion': 'C99', 'proof_sha256': 'f' * 64}); self.store(value)
            elif mutation == 'stale_child':
                path = self.goal / 'proof/C3.txt'; path.write_bytes(path.read_bytes() + b'\n')
            elif mutation == 'foreign_child':
                path = self.goal / 'proof/C4.txt'; child = json.loads(path.read_text()); child['source'] = {}; base.write(path, child)
            else:
                kind = 'browser-shown' if mutation.endswith('shown') else 'preview-shutdown'; path = self.goal / 'evidence' / (kind + '.json')
                if mutation.startswith('missing'): path.unlink()
                else: path.write_text('{}')
            with self.subTest(mutation=mutation), self.assertRaises((self.c.Refusal, FileNotFoundError)):
                self.e.validate_proof('T11', SOURCE, self.target)


if __name__ == '__main__': unittest.main()
