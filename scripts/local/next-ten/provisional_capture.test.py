"""SOURCE ONLY mock/pure checks. No SQL, runtime, credential or process authority."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import selectors
import tempfile
import time
import unittest
from unittest.mock import patch, Mock
import provisional_capture as c
import witness_commands as commands

ENTRY = Path(__file__).parents[1] / 'next-ten-provisional-capture.py'
spec = importlib.util.spec_from_file_location('source_only_provisional_entry', ENTRY)
entry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(entry)


class Pipe:
    def __init__(self, fd):self.fd, self.closed = fd, False
    def fileno(self):return self.fd
    def close(self):self.closed = True


class Child:
    pid = 123456789
    def __init__(self):
        self.stdin, self.stdout, self.stderr = [Pipe(n) for n in (101, 102, 103)]
        self.returncode = None
        self.waits = []
    def wait(self, timeout):
        self.waits.append(timeout)
        self.returncode = 0
        return 0


class Selector:
    def __init__(self):self.keys = {}
    def register(self, stream, event, name):
        self.keys[stream.fileno()] = Mock(fileobj=stream, fd=stream.fileno(), data=name)
    def unregister(self, stream):del self.keys[stream.fileno()]
    def get_map(self):return self.keys
    def select(self, timeout):return [(key, 1) for key in list(self.keys.values())]
    def close(self):pass


class SourceOnly(unittest.TestCase):
    def test_fixed_queries_have_same_backend_read_only_target_guard(self):
        target = commands.Target('123456')
        for name in ('public', 'private', 'history'):
            raw = c.payload(name, target)
            self.assertTrue(raw.startswith(b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;'))
            self.assertIn(b"<>\'123456\'", raw)
            self.assertTrue(raw.rstrip().endswith(b'ROLLBACK;'))
            self.assertNotIn(b'auth.users', raw)
        self.assertIn(b'pg_policy', c.payload('private', target))
        self.assertIn(b'a.defaclnamespace=0', c.payload('private', target))
        with self.assertRaises(ValueError):c.payload('arbitrary SQL', target)

    def test_uppercase_exception_secret_is_redacted(self):
        self.assertEqual(entry.category(ValueError('SYNTHETIC_UPPERCASE_SECRET')), 'ValueError')
        self.assertEqual(entry.category(commands.p.ProtocolError('SOURCE')), 'SOURCE')

    def test_identity_wrong_target_refuses(self):
        valid = dict(system_identifier='123456', database='postgres', current_user='postgres',
            session_user='postgres', server_version_num=170006, server_port=5432)
        for field, value in (('database', 'customer'), ('server_port', 58622),
                             ('server_version_num', 160014), ('system_identifier', "1';DROP")):
            with self.subTest(field=field), self.assertRaises(Exception):
                commands.identity_result(json.dumps(dict(valid, **{field:value})).encode())

    def test_changed_executable_fails_before_child(self):
        profile = Mock()
        profile.regular.return_value = b'changed executable'
        with patch.object(c.subprocess, 'Popen') as spawn, self.assertRaises(ValueError):
            c.executable(profile, deadline=time.monotonic()+2)
        spawn.assert_not_called()

    def test_marker_is_private_exclusive_and_unknown_marker_blocks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory);(root/'.tmp').mkdir()
            marker = c.new_marker(root, root/'.tmp/w-1234567890abcdef', 'a'*32)
            self.assertEqual(marker[0].stat().st_mode & 0o777, 0o600)
            with self.assertRaises(ValueError):c.assert_clear(root)
            with self.assertRaises(FileExistsError):c.new_marker(root, root/'.tmp/another', 'b'*32)
            c.remove_own_marker(marker)
            c.assert_clear(root)
            marker[0].symlink_to(root/'missing')
            with self.assertRaises(ValueError):c.assert_clear(root)

    def test_marker_blocks_actual_profile_lease_source_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory);(root/'.tmp').mkdir()
            for name in (c.MARKER, 'next-ten-bootstrap-preview-inflight.json'):
                blocker = root/'.tmp'/name;blocker.write_text('unknown')
                with patch.object(entry.p, 'ROOT', root), patch.object(entry.p, 'quarantine_module', return_value=Mock(assert_clear=Mock())):
                    with self.assertRaises(ValueError), entry.p.lease('controller'):
                        self.fail('pending marker allowed lease')
                blocker.unlink()

    def supervise(self, child=None, read=None, kill=None, **extra):
        child = child or Child()
        read = read or (lambda fd, size: b'')
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(c.subprocess, 'Popen', return_value=child))
        stack.enter_context(patch.object(c.selectors, 'DefaultSelector', Selector))
        stack.enter_context(patch.object(c.os, 'set_blocking'))
        stack.enter_context(patch.object(c.os, 'read', side_effect=read))
        stack.enter_context(patch.object(c.os, 'write', side_effect=lambda fd, raw: len(raw)))
        stack.enter_context(patch.object(c.os, 'killpg', side_effect=kill or ProcessLookupError))
        return child, c.supervised(b'fixed source SQL', env={'PGPASSWORD':'SOURCE_ONLY_SECRET'},
            cwd=Path('/SOURCE_ONLY'), deadline=time.monotonic()+3, **extra)

    def test_real_wait_exit_is_consumed_not_assumed(self):
        child, result = self.supervise()
        self.assertEqual(len(child.waits), 1)
        self.assertEqual(result['actual_wait_exit'], 0)
        self.assertTrue(result['group_absent'])

    def test_oversize_kills_reaps_and_reports_bounded_failure(self):
        with patch.object(c, 'LIMIT', 32):
            child, result = self.supervise(read=lambda fd, size: b'x'*33)
        self.assertEqual(result['failure'], 'OverflowError')
        self.assertLessEqual(len(result['stdout']), 32)
        self.assertTrue(child.waits)

    def test_wait_failure_cannot_be_claimed_reaped(self):
        child = Child();child.wait = Mock(side_effect=TimeoutError)
        with self.assertRaises(c.UnsafeCleanup):self.supervise(child=child)

    def test_reaped_then_interrupted_wait_never_signals_numeric_group(self):
        child=Child();kill=Mock(side_effect=ProcessLookupError)
        def reaped(*,timeout):
            child.returncode=0
            raise KeyboardInterrupt('SOURCE_ONLY_REAPED_WAIT')
        child.wait=Mock(side_effect=reaped)
        with self.assertRaises(c.UnsafeCleanup):self.supervise(child=child,kill=kill)
        kill.assert_not_called()

    def test_unknown_interrupted_wait_never_signals_or_assumes_exit(self):
        child=Child();kill=Mock(side_effect=ProcessLookupError)
        child.wait=Mock(side_effect=KeyboardInterrupt('SOURCE_ONLY_UNKNOWN_WAIT'))
        with self.assertRaises(c.UnsafeCleanup):self.supervise(child=child,kill=kill)
        kill.assert_not_called();self.assertIsNone(child.returncode)
        # A documented timeout is different: owned termination and actual reap
        # remain available, and the failed command can never become success.
        child=Child();kill=Mock(side_effect=ProcessLookupError);wait=child.wait
        def timeout_then_reap(*,timeout):
            if not child.waits:
                child.waits.append(timeout)
                raise c.subprocess.TimeoutExpired('SOURCE_ONLY_PSQL',timeout)
            return wait(timeout=timeout)
        child.wait=Mock(side_effect=timeout_then_reap)
        _,result=self.supervise(child=child,kill=kill)
        kill.assert_any_call(child.pid,c.signal.SIGKILL)
        self.assertEqual(result['failure'],'TimeoutExpired');self.assertEqual(result['actual_wait_exit'],0)

    def test_timeout_kills_reaps_and_is_not_success(self):
        with patch.object(c, 'budget', side_effect=[None, TimeoutError('SOURCE_ONLY_TIMEOUT')]):
            child, result = self.supervise()
        self.assertEqual(result['failure'], 'TimeoutError')
        self.assertTrue(child.waits)

    def test_expired_deadline_never_spawns(self):
        with patch.object(c.subprocess, 'Popen') as spawn, self.assertRaises(TimeoutError):
            c.supervised(b'fixed SQL', env={}, cwd=Path('/SOURCE_ONLY'), deadline=0.)
        spawn.assert_not_called()

    def test_unknown_group_cleanup_fails_closed(self):
        with patch.object(c, 'group_absent', return_value=False), self.assertRaises(c.UnsafeCleanup):
            self.supervise()

    def test_unknown_artifact_close_stops_publication(self):
        with tempfile.TemporaryDirectory() as directory:
            close = os.close
            def unknown(fd):close(fd);raise OSError('SOURCE_ONLY_UNKNOWN_CLOSE')
            with patch.object(c.os, 'close', side_effect=unknown), self.assertRaises(c.UnsafeCleanup):
                c.write_new(Path(directory)/'private', b'private data')

    def test_provisional_partial_keeps_facts_before_historical_refusal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory);(root/'.tmp').mkdir()
            identity = dict(system_identifier='123456', database='postgres', current_user='postgres',
                session_user='postgres', server_version_num=170006, server_port=5432)
            calls = []
            def capture_fake(raw, **kwargs):
                calls.append(raw)
                return dict(started_ns=1, ended_ns=2, actual_wait_exit=0, group_absent=True,
                    failure=None, stdout=json.dumps(identity).encode() if len(calls)==1 else b'{}',
                    stderr=b'SOURCE_ONLY_SECRET_MUST_STAY_PRIVATE')
            with contextlib.ExitStack() as stack:
                for obj, attr, value in ((entry.p,'ROOT',root),(entry.p,'validate',Mock()),
                    (entry.p,'lease',lambda *a,**k:contextlib.nullcontext()),
                    (entry,'source_hashes',lambda d:{'source':'a'*64}),
                    (entry.runtime,'owned',lambda **k:{'owned':'fixed'}),
                    (entry.runtime,'preserved',lambda *a,**k:{'resources':'fixed'}),
                    (c,'executable',Mock()),(c,'supervised',capture_fake),
                    (commands,'installed_psql_env',lambda **k:{'PGOPTIONS':'fixed'}),
                    (entry.retained,'preservation_spec',Mock(side_effect=commands.p.ProtocolError('SOURCE')))):
                    stack.enter_context(patch.object(obj,attr,value))
                output=io.StringIO()
                with contextlib.redirect_stdout(output):self.assertEqual(entry.run(),2)
            self.assertEqual(len(calls),4)
            self.assertNotIn('SOURCE_ONLY_SECRET',output.getvalue())
            self.assertNotIn('system_identifier',output.getvalue())
            attempts=list((root/'.tmp').glob('w-*'));self.assertEqual(len(attempts),1)
            receipt=json.loads((attempts[0]/'final-receipt.json').read_text())
            self.assertFalse(receipt['admission']);self.assertFalse(receipt['historical_equality_proven'])
            self.assertEqual(receipt['refusal']['category'],'SOURCE')
            self.assertEqual(len(receipt['captures']),4)
            self.assertFalse((root/'.tmp'/c.MARKER).exists())


    def test_auth_evidence_survives_later_combined_schema_refusal(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'.tmp').mkdir()
            spec={'version':1,'journal_sha256':'a'*64,'identities_sha256':'b'*64,
                'expected':{'schema_sha256':'c'*64,'public_schema_sha256':'d'*64,'auth_sha256':'e'*64},
                'users':{role:{'id':f'00000000-0000-0000-0000-{n:012d}',
                    'email':role.replace('_','-')+'@11111111-1111-1111-1111-111111111111.terroir.test'}
                    for n,role in enumerate(entry.original.ROLES,1)},
                'prerequisites':{name:'f'*64 for name in ('initializer','schema','trial')}}
            identity=dict(system_identifier='123456',database='postgres',current_user='postgres',
                session_user='postgres',server_version_num=170006,server_port=5432)
            calls=[]
            def supervised_fake(raw,**kwargs):
                calls.append(raw);n=len(calls)
                output=json.dumps(identity).encode() if n==1 else (
                    json.dumps({'auth_sha256':'e'*64}).encode() if n==5 else b'{}')
                return dict(started_ns=1,ended_ns=2,actual_wait_exit=3 if n==6 else 0,
                    group_absent=True,failure=None,stdout=output,stderr=b'SOURCE_ONLY_SCHEMA_REFUSAL' if n==6 else b'')
            with contextlib.ExitStack() as stack:
                for obj,attr,value in ((entry.p,'ROOT',root),(entry.p,'validate',Mock()),
                    (entry.p,'lease',lambda *a,**k:contextlib.nullcontext()),
                    (entry,'source_hashes',lambda d:{'source':'a'*64}),
                    (entry.runtime,'owned',lambda **k:{'owned':'fixed'}),
                    (entry.runtime,'preserved',lambda *a,**k:{'resources':'fixed'}),
                    (c,'executable',Mock()),(c,'supervised',supervised_fake),
                    (commands,'installed_psql_env',lambda **k:{'PGOPTIONS':'fixed'}),
                    (entry.retained,'preservation_spec',lambda **k:(spec,{'admission':False}))):
                    stack.enter_context(patch.object(obj,attr,value))
                with contextlib.redirect_stdout(io.StringIO()):self.assertEqual(entry.run(),2)
            self.assertEqual(len(calls),6)
            self.assertIn(b'RETAINED_AUTH_ROWS_CHANGED',calls[4])
            self.assertNotIn(b'COMPLETION_PRIVATE_SCHEMA_CHANGED',calls[4])
            self.assertIn(b'COMPLETION_PRIVATE_SCHEMA_CHANGED',calls[5])
            attempt=next((root/'.tmp').glob('w-*'))
            self.assertEqual(json.loads((attempt/'original-auth-preservation.stdout').read_bytes()),
                {'auth_sha256':'e'*64})
            receipt=json.loads((attempt/'final-receipt.json').read_bytes())
            self.assertEqual(receipt['refusal']['phase'],'historical-preservation')
            self.assertEqual(len(receipt['captures']),6)
            self.assertFalse(receipt['historical_equality_proven']);self.assertFalse(receipt['admission'])


if __name__ == '__main__':
    unittest.main()
