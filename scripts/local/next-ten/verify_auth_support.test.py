#!/usr/bin/env python3
"""Pure support-map/command/replay tests; all execution uses local fakes."""
import copy
import ast
import importlib.util
import json
from pathlib import Path
import re
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('auth_support_legacy_tests', HERE.parent / 'next-ten-verify.test.py')
legacy = importlib.util.module_from_spec(spec); spec.loader.exec_module(legacy)
c, engine, parsers = legacy.c, legacy.engine, legacy.parsers
ACTUAL = HERE.parents[2]
TARGETS = ('scripts/local/next-ten/auth_http_wire_vectors.json',
           'scripts/local/next-ten/auth_http_canonical.py',
           'src/domains/custody/contract.ts')
PYTHON_TARGETS = ('scripts/local/next-ten-fixture.test.py',
                  'scripts/local/next-ten/auth_http_response_test_data.py',
                  'scripts/local/next-ten/fixture_cases_registries.py',
                  'scripts/local/next-ten/fixture_cases_registry.sql',
                  'scripts/local/next-ten/fixture_cases_registry_check.sql')
PYTHON_ASSETS = frozenset('scripts/local/next-ten/' + name for name in (
    'auth_http_wire_vectors.json', 'fixture_seed.sql', 'fixture_cases_c10.sql',
    'fixture_cases_helpers.sql', 'fixture_cases_validate.sql',
    'fixture_cases_registry.sql', 'fixture_cases_registry_check.sql'))


def allowed_source(name):
    if type(name) is not str or not name or name.startswith('/') or '\\' in name: return False
    parts = name.split('/')
    return (parts[0] in ('scripts', 'src', 'supabase')
            and all(part and not part.startswith('.') and part not in c.EXCLUDE for part in parts)
            and (name.endswith('.py') or name in PYTHON_ASSETS))


def static_python_closure(root, starters):
    """Inspect local importlib targets and fixed source assets without imports.

    Resolve only import targets and SQL/corpus asset basenames. Before any path
    probe, exclude hidden/runtime trees. Stdlib imports stay external.
    """
    found, pending = set(), list(starters)
    def expression(node, file):
        if isinstance(node, ast.Constant) and type(node.value) is str: return node.value
        if isinstance(node, ast.Name): return {'__file__': file, 'HERE': file.parent}.get(node.id)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
            left, right = expression(node.left, file), expression(node.right, file)
            return left / right if isinstance(left, Path) and type(right) is str else None
        if isinstance(node, ast.Attribute) and node.attr == 'parent':
            base = expression(node.value, file); return base.parent if isinstance(base, Path) else None
        if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Attribute) and node.value.attr == 'parents':
            base = expression(node.value.value, file)
            return base.parents[node.slice.value] if isinstance(base, Path) and isinstance(node.slice, ast.Constant) and type(node.slice.value) is int else None
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id == 'Path' and len(node.args) == 1:
                value = expression(node.args[0], file); return Path(value) if isinstance(value, (Path, str)) else None
            if isinstance(node.func, ast.Attribute):
                base = expression(node.func.value, file)
                if isinstance(base, Path) and node.func.attr == 'resolve' and not node.args: return base
                if isinstance(base, Path) and node.func.attr == 'with_name' and len(node.args) == 1:
                    name = expression(node.args[0], file); return base.with_name(name) if type(name) is str else None
        return None
    while pending:
        name = pending.pop()
        if not allowed_source(name): raise ValueError('not registered source')
        if name in found: continue
        found.add(name)
        if not name.endswith('.py'): continue
        file = root / name; tree = ast.parse(file.read_bytes())
        for node in ast.walk(tree):
            candidates = []
            if isinstance(node, ast.Call) and len(node.args) >= 2:
                called = node.func.id if isinstance(node.func, ast.Name) else node.func.attr if isinstance(node.func, ast.Attribute) else ''
                if called in ('load', 'spec_from_file_location'):
                    value = expression(node.args[1], file)
                    if isinstance(value, Path): candidates.append(value)
                    elif type(value) is str: candidates.append(file.parent / value)
            if isinstance(node, ast.Constant) and type(node.value) is str and (re.fullmatch(r'[a-zA-Z0-9_-]+\.sql', node.value) or node.value == 'auth_http_wire_vectors.json'):
                candidates.append(file.parent / node.value)
            for candidate in candidates:
                if not candidate.is_relative_to(root): continue
                relative = candidate.relative_to(root)
                if not allowed_source(relative.as_posix()): continue
                candidate = candidate.resolve()
                if candidate.is_relative_to(root) and allowed_source(candidate.relative_to(root).as_posix()) and candidate.is_file(): pending.append(str(candidate.relative_to(root)))
    return found


class SupportBindings(unittest.TestCase):
    setUp = legacy.AuthSourceBinding.setUp

    def oracle_payload(self):
        value = legacy.vitest_payload(); value['testResults'][0]['name'] = c.AUTH_ACK_TEST
        return json.dumps(value)

    def selected(self, oracle=True):
        argv=c.auth_oracle_command() if oracle else ['python3','-B',c.AUTH_SOURCE_RUNNER]
        return next(row for row in c.source_commands('T0') if row[0]==argv)

    def prepare_tests(self):
        names = static_python_closure(ACTUAL, c.AUTH_SOURCE_TESTS)
        for argv, _kind, files in c.source_commands('T0'):
            names.update(c.source_command_files(argv, files))
        for name in names:
            path = c.ROOT / name; path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((ACTUAL / name).read_bytes())

    def test_complete_six_component_python_static_closure_is_bound_in_command(self):
        argv, _kind, executable = self.selected(False)
        bound = set(c.source_command_files(argv, executable))
        closure = static_python_closure(ACTUAL, c.AUTH_SOURCE_TESTS)
        self.assertTrue(closure <= bound, sorted(closure - bound))
        self.assertTrue(set(PYTHON_TARGETS) <= closure)
        self.assertGreater(len({name for name in closure if name.endswith('.py')}), len(c.AUTH_SOURCE_TESTS))
        # Import-only test helpers do not become executed suites or production
        # HTTP/registry dependencies; registry's own sources stay production.
        self.assertNotIn(PYTHON_TARGETS[0], executable)
        self.assertNotIn(PYTHON_TARGETS[0], c.auth_sources())
        self.assertFalse(set(PYTHON_TARGETS) & set(c.source_command_files(c.auth_oracle_command(), [c.AUTH_ACK_TEST])))

    def test_static_closure_detects_new_transitive_helper_instead_of_four_name_allowlist(self):
        self.prepare_tests()
        importer = c.ROOT / 'scripts/local/next-ten/fixture_cases_registries.py'
        helper = importer.with_name('new_imported_helper.py'); helper.write_text('VALUE = 1\n')
        importer.write_bytes(importer.read_bytes() + b"\nextra = load('new_helper', HERE / 'new_imported_helper.py')\n")
        closure = static_python_closure(c.ROOT, c.AUTH_SOURCE_TESTS)
        name = str(helper.relative_to(c.ROOT)); self.assertIn(name, closure)
        self.assertNotIn(name, c.source_command_files(self.selected(False)[0], c.AUTH_SOURCE_TESTS))

    def test_private_status_ownership_traversal_and_absolute_literals_never_probe_files(self):
        entry = c.ROOT / 'scripts/local/entry.py'; entry.parent.mkdir(parents=True, exist_ok=True)
        entry.write_text("from pathlib import Path\nHERE=Path(__file__).parent\n"
            "spec_from_file_location('bad', HERE / '../../.tmp/ownership.json')\n"
            "spec_from_file_location('bad', HERE / 'status.json')\n"
            "spec_from_file_location('bad', Path('/foreign/private.py'))\n"
            "spec_from_file_location('bad', HERE / '../.hidden/private.py')\n"
            "STATUS='.tmp/next-ten-20261014-ownership.json'\n")
        calls = []
        def guarded(method, original):
            def run(path, *args, **kwargs):
                name = path.relative_to(c.ROOT).as_posix() if path.is_relative_to(c.ROOT) else str(path)
                if not allowed_source(name): raise AssertionError('forbidden filesystem probe: ' + method)
                calls.append((method, name)); return original(path, *args, **kwargs)
            return run
        with legacy.ExitStack() as stack:
            for method in ('exists', 'is_file', 'stat', 'lstat', 'open', 'resolve'):
                stack.enter_context(patch.object(Path, method, guarded(method, getattr(Path, method))))
            self.assertEqual(static_python_closure(c.ROOT, ['scripts/local/entry.py']), {'scripts/local/entry.py'})
            for name in ('.tmp/private.py', '/foreign/private.py', 'scripts/../private.py', 'scripts/local/status.json'):
                with self.assertRaises(ValueError): static_python_closure(c.ROOT, [name])
        self.assertEqual(calls, [('open', 'scripts/local/entry.py')])

    def test_python_support_missing_or_changed_during_command_is_refused(self):
        self.prepare_tests(); selected = self.selected(False)
        for name in PYTHON_TARGETS:
            path = c.ROOT / name; raw = path.read_bytes()
            for missing in (True, False):
                attempt = engine.Execution('T0', 'source'); record = {}
                def execute(argv, **_kwargs):
                    if argv == ['node', '--version']: return 'v24.18.0\n', '', {}
                    path.write_bytes(raw + b'\nchanged imported support\n'); return '', '', record
                attempt.execute = Mock(side_effect=execute)
                try:
                    if missing: path.unlink()
                    with self.subTest(name=name, missing=missing), patch.object(c, 'source_commands', return_value=[selected]), self.assertRaises(FileNotFoundError if missing else c.Refusal):
                        attempt.source_tests()
                    self.assertNotIn('source_files', record)
                    if missing: self.assertEqual(attempt.execute.call_count, 1)
                finally: path.write_bytes(raw)

    def test_python_support_saved_hash_and_live_bytes_required_by_after_stop_replay(self):
        self.prepare_tests()
        for name in PYTHON_TARGETS:
            proof, directory, plan = self.replay_fixture(False)
            path = c.ROOT / name; raw = path.read_bytes()
            with patch.object(parsers, 'execution_plan', return_value=plan):
                bad = copy.deepcopy(proof); bad['commands'][0]['source_files'].pop(name, None)
                with self.subTest(name=name), self.assertRaises(c.Refusal): parsers.replay(bad, {}, directory)
                try:
                    path.write_bytes(raw + b'\nchanged imported support\n')
                    with self.assertRaises(c.Refusal): parsers.replay(proof, {}, directory)
                    path.unlink()
                    with self.assertRaises(FileNotFoundError): parsers.replay(proof, {}, directory)
                finally: path.write_bytes(raw)

    def test_fixed_27_schemas_and_actual_oracle_transitive_imports_are_support(self):
        self.assertEqual(len(c.AUTH_SCHEMA_SOURCES), 27)
        self.assertEqual(len(c.AUTH_COMPONENT_TESTS), 6)
        self.assertEqual(len(c.source_commands('T0')), 9)
        self.assertEqual(c.source_commands('T0')[-2], (c.auth_oracle_command(), 'vitest', [c.AUTH_ACK_TEST]))
        self.assertIn('--reporter=json', c.auth_oracle_command())
        self.assertIn('--maxWorkers=1', c.auth_oracle_command())
        self.assertIn('--no-file-parallelism', c.auth_oracle_command())
        self.assertTrue(set(c.AUTH_SCHEMA_SOURCES) <= set(c.auth_sources()))
        seen, todo = set(), [c.AUTH_ACK_TEST, 'vitest.config.ts', 'vitest.setup.ts', 'vitest.global-setup.ts']
        while todo:
            name = todo.pop()
            if name in seen: continue
            seen.add(name); path = ACTUAL / name
            for target in re.findall(r'''(?:from\s*|import\s*\(\s*|import\s*)["']([^"']+)["']''', path.read_text()):
                if target.startswith('@/'): base = ACTUAL / 'src' / target[2:]
                elif target.startswith('.'): base = path.parent / target
                else: continue
                candidates = [base, *(Path(str(base) + ext) for ext in ('.ts', '.tsx', '.js')), base / 'index.ts', base / 'index.tsx']
                resolved = [candidate for candidate in candidates if candidate.is_file()]
                self.assertTrue(resolved, (name, target)); todo.append(str(resolved[0].resolve().relative_to(ACTUAL)))
        self.assertTrue(seen - {c.AUTH_ACK_TEST} <= set(c.auth_sources()))
        for name in ('package.json', 'pnpm-lock.yaml', 'tsconfig.json', *TARGETS): self.assertIn(name, c.auth_sources())
        self.assertFalse(any('.test.' in name for name in c.auth_sources()))

    def test_executor_checks_markers_only_in_executables_and_captures_support_before_after(self):
        self.prepare_tests(); attempt = engine.Execution('T0', 'source'); seen = []
        def execute(argv, **_kwargs):
            seen.append(argv)
            if argv == ['node', '--version']: return 0, 'v24.18.0\n', ''
            if argv==c._node.command():return 0,legacy.AUDITED_TAP,''
            if argv == c.auth_oracle_command(): return 0, self.oracle_payload(), ''
            return 0, '', '...\nRan 1 test in 0.1s\n\nOK\n'
        def binary(**_):
            code,out,err=execute(c._node.command());return code,out.encode(),err.encode()
        with patch.object(legacy.v.r.p, 'environment'),patch.object(c._node,'runtime_files',return_value=dict(c._node._INPUTS['runtime_pins'])),patch.object(legacy.v.r.process,'node_source_tests',side_effect=binary), patch.object(legacy.v.r.process, 'bounded', side_effect=execute):
            attempt.source_tests()
        self.assertEqual(len(seen), 10)
        plan = parsers.execution_plan('T0', attempt.directory, attempt.nonce)
        for argv, kind, files in (self.selected(False), self.selected(True)):
            captured = next(record for record in attempt.commands if record['argv'] == argv)
            planned = next(row for row in plan if row[1] == argv)
            dependencies = c.source_command_files(argv, files)
            self.assertEqual(planned, (kind, argv, dependencies))
            self.assertEqual(captured['source_files'], {name: c.digest(c.source_file(name)) for name in dependencies})
            self.assertTrue(set(TARGETS) <= set(captured['source_files']))
            self.assertEqual(c.source_test_files('T0', argv), files)
        # Corpus remains JSON and never needs a fake executable assertion marker.
        self.assertIsInstance(json.loads(c.source_file(TARGETS[0])), dict)
        self.assertEqual(attempt.commands[-2]['results']['suites'], [c.AUTH_ACK_TEST])

    def test_missing_corpus_new_module_or_schema_refuses_each_source_command_before_dispatch(self):
        self.prepare_tests()
        for oracle in (False, True):
            selected = self.selected(oracle)
            for name in TARGETS:
                path = c.ROOT / name; raw = path.read_bytes(); path.unlink()
                attempt = engine.Execution('T0', 'source')
                attempt.execute = Mock(return_value=('v24.18.0\n', '', {}))
                try:
                    with self.subTest(oracle=oracle, name=name), patch.object(c, 'source_commands', return_value=[selected]), self.assertRaises(FileNotFoundError): attempt.source_tests()
                    self.assertEqual(attempt.execute.call_args_list, [unittest.mock.call(['node', '--version'], timeout=10)])
                finally: path.write_bytes(raw)

    def test_changed_corpus_new_module_or_schema_during_source_execution_refuses(self):
        self.prepare_tests()
        for oracle in (False, True):
            selected = self.selected(oracle)
            for name in TARGETS:
                path = c.ROOT / name; raw = path.read_bytes(); record = {}
                attempt = engine.Execution('T0', 'source')
                def execute(argv, **_kwargs):
                    if argv == ['node', '--version']: return 'v24.18.0\n', '', {}
                    path.write_bytes(raw + b'\nchanged support\n'); return '', '', record
                attempt.execute = Mock(side_effect=execute)
                try:
                    with self.subTest(oracle=oracle, name=name), patch.object(c, 'source_commands', return_value=[selected]), self.assertRaisesRegex(c.Refusal, 'dependency changed'):
                        attempt.source_tests()
                    self.assertNotIn('source_files', record)
                finally: path.write_bytes(raw)

    def replay_fixture(self, oracle=True):
        argv, kind, executable = self.selected(oracle)
        files = c.source_command_files(argv, executable)
        attempt = engine.Execution('T0', 'source')
        out, err = (self.oracle_payload(), '') if oracle else ('', 'Ran 1 test in 0.1s\n\nOK\n')
        record = {'argv': argv, 'actual_exit': 0, 'source': legacy.SOURCE, 'challenge': legacy.NONCE,
                  'criterion': 'T0', 'source_files': {name: c.digest(c.source_file(name)) for name in files},
                  'started_at': 1, 'completed_at': 1,
                  'results': parsers.vitest(out, executable) if oracle else parsers.unittest_result(out, err)}
        for stream, text in (('stdout', out), ('stderr', err)):
            path = attempt.directory / ('0000.' + stream + '.private'); path.write_text(text); path.chmod(0o600)
            record.update({stream + '_path': str(path), stream + '_sha256': c.digest(text.encode()), stream + '_characters': len(text)})
        proof = {'version':1,'criterion': 'T0', 'challenge': legacy.NONCE, 'source': legacy.SOURCE,
                 'started_at': 0, 'completed_at': 2, 'commands': [record]}
        return proof, attempt.directory, [(kind, argv, files)]

    def test_after_stop_replay_binds_support_but_parses_only_real_suite_names(self):
        self.prepare_tests()
        for oracle in (False, True):
            proof, directory, plan = self.replay_fixture(oracle)
            # Narrow pure replay unit: unrelated runtime layers are not fabricated.
            with patch.object(parsers, 'execution_plan', return_value=plan), patch.object(legacy.v.r, 'owned', side_effect=AssertionError('no live owned read')), patch.object(legacy.v.r.p, 'environment', side_effect=AssertionError('no live environment')):
                parsers.replay(proof, {}, directory)

    def test_replay_rejects_missing_saved_support_hash_and_changed_or_absent_source(self):
        self.prepare_tests()
        for oracle in (False, True):
            for name in TARGETS:
                proof, directory, plan = self.replay_fixture(oracle)
                incomplete = copy.deepcopy(proof); del incomplete['commands'][0]['source_files'][name]
                with self.subTest(oracle=oracle, name=name), patch.object(parsers, 'execution_plan', return_value=plan):
                    with self.assertRaisesRegex(c.Refusal, 'stale executed fixture'): parsers.replay(incomplete, {}, directory)
                    path = c.ROOT / name; raw = path.read_bytes()
                    try:
                        path.write_bytes(raw + b'\nchanged support\n')
                        with self.assertRaisesRegex(c.Refusal, 'stale executed fixture'): parsers.replay(proof, {}, directory)
                        path.unlink()
                        with self.assertRaises(FileNotFoundError): parsers.replay(proof, {}, directory)
                    finally: path.write_bytes(raw)

    def test_auth_driver_uses_same_support_catalog_and_rejects_support_drift(self):
        for name in TARGETS:
            path = c.ROOT / name; raw = path.read_bytes(); attempt = engine.Execution('C1', 'all')
            attempt.verify_runtime = Mock(); record = {}
            def execute(*_args, **_kwargs):
                path.write_bytes(raw + b'\nchanged during HTTP fake\n'); return 'mocked report', '', record
            attempt.execute = Mock(side_effect=execute)
            try:
                with self.subTest(name=name), patch.object(parsers, 'live_report') as parse, self.assertRaisesRegex(c.Refusal, 'dependency changed'):
                    attempt.driver(c.AUTH_DRIVER, legacy.SOURCE, {})
                parse.assert_not_called(); self.assertNotIn('source_files', record)
            finally: path.write_bytes(raw)

    def test_actual_registry_producer_inherits_same_fixed_support_and_refuses_missing(self):
        spec = importlib.util.spec_from_file_location('registry_support_test', HERE / 'fixture_cases_registries.py')
        registry = importlib.util.module_from_spec(spec); spec.loader.exec_module(registry)
        before = registry.sources(); original = registry.f.p.regular
        self.assertTrue(set(c.AUTH_SCHEMA_SOURCES) | set(c.AUTH_ORACLE_SUPPORT) | set(TARGETS) <= set(before))
        for name in TARGETS:
            target = registry.f.p.ROOT / name
            def changed(path): return original(path) + (b'\nchanged support\n' if path == target else b'')
            with self.subTest(name=name), patch.object(registry.f.p, 'regular', side_effect=changed):
                after = registry.sources(); self.assertNotEqual(before[name], after[name])
            def missing(path):
                if path == target: raise FileNotFoundError('missing support')
                return original(path)
            with patch.object(registry.f.p, 'regular', side_effect=missing), self.assertRaises(FileNotFoundError): registry.sources()


if __name__ == '__main__': unittest.main()
