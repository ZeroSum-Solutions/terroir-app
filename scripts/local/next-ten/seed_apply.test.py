"""SOURCE ONLY; no actual plan, private journal, SQL or runtime execution."""
import base64
import importlib.util
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock,patch

ENTRY = Path(__file__).parents[1]/'next-ten-seed-apply.py'
loader = importlib.util.spec_from_file_location('source_only_seed_apply',ENTRY)
a = importlib.util.module_from_spec(loader)
with patch('subprocess.Popen',side_effect=AssertionError('NO IMPORT EXECUTION')):
    loader.loader.exec_module(a)


def encoded(value):
    return b'NEXT_TEN_FIXTURE='+base64.b64encode(a.cap.canonical(value))+b'\n'


def spec():
    run = '11111111-1111-1111-1111-111111111111'
    return {'version':1,'journal_sha256':'a'*64,'identities_sha256':'b'*64,
        'expected':{'public_schema_sha256':'c'*64,'schema_sha256':'d'*64,'auth_sha256':'e'*64},
        'prerequisites':{key:'f'*64 for key in ('initializer','schema','trial')},
        'users':{role:{'id':f'00000000-0000-0000-0000-{n:012d}',
            'email':role.replace('_','-')+'@'+run+'.terroir.test'}
            for n,role in enumerate(a.retained.original.ROLES,1)}}


class SourceOnly(unittest.TestCase):
    def test_exactly_one_strict_sentinel_and_existing_registry_validator(self):
        c = a.retained.original.completion_module()
        value = {'registry':'SOURCE_ONLY'}
        with patch.object(c.f,'validate_registry') as validate:
            state = {'SOURCE_ONLY_STATE':True}
            self.assertEqual(a.parse_result(encoded(value),fixture=c.f,state=state),value)
            validate.assert_called_once_with(value,state)
            validate.side_effect=ValueError('REGISTRY_BINDING_REFUSED')
            with self.assertRaises(ValueError):a.parse_result(encoded(value),fixture=c.f,state=state)
        for bad in (b'', b'no sentinel', encoded(value)*2, b'NEXT_TEN_FIXTURE=!!\n',
                    b'NEXT_TEN_FIXTURE='+base64.b64encode(b'{"x":1,"x":2}'), encoded([])):
            with self.subTest(bad=bad[:40]),self.assertRaises(Exception):
                a.parse_result(bad,fixture=c.f)

    def test_readback_uses_fresh_read_only_target_schema_auth_and_validation_without_writes(self):
        c = a.retained.original.completion_module()
        raw,sentinel = a.readback_sql(spec(),registry={'source_only_registry':True},
                                     target=a.commands.Target(a.seed.SYSTEM_ID),completion=c)
        self.assertTrue(raw.startswith(b'BEGIN READ ONLY;\nSET LOCAL search_path=pg_catalog;'))
        self.assertTrue(raw.endswith(b'ROLLBACK;\n'))
        for marker in (b'WITNESS_TARGET_MISMATCH', b'COMPLETION_PUBLIC_SCHEMA_CHANGED',
                       b'COMPLETION_PRIVATE_SCHEMA_CHANGED', b'RETAINED_AUTH_ROWS_CHANGED',
                       b'do $fixture_validate$'):
            self.assertIn(marker,raw)
        for marker in (b'COMPLETION_NOT_EMPTY',b'fixture_attacks',b'terroir.next_ten.seed',b'COMMIT;'):
            self.assertNotIn(marker,raw)
        self.assertTrue(sentinel['committed_registry_valid'])
        self.assertEqual(a.parse_result(encoded(sentinel),fixture=c.f),sentinel)

    def test_child_timeout_or_unknown_cleanup_opens_no_further_artifacts(self):
        cases = ({'failure':'TimeoutError'},a.cap.UnsafeCleanup('UNKNOWN_FD'))
        for result in cases:
            with self.subTest(result=type(result).__name__), \
                 patch.object(a.cap,'executable'),patch.object(a.cap,'write_new') as write, \
                 patch.object(a.cap,'supervised',side_effect=result if isinstance(result,Exception) else None,
                              return_value=result) as child:
                with self.assertRaises(a.cap.UnsafeCleanup):
                    a.command(Path('/SOURCE_ONLY'),'seed-once',b'COMMIT;',{},[],time.monotonic()+10.)
                child.assert_called_once();self.assertEqual(write.call_count,1)

    def test_nonzero_write_exit_is_captured_then_refuses_without_retry(self):
        result = {'failure':None,'actual_wait_exit':3,'group_absent':True,
                  'stdout':b'SOURCE_ONLY_TENTATIVE_REGISTRY','stderr':b'SOURCE_ONLY_REFUSAL'}
        records=[]
        with patch.object(a.cap,'executable'),patch.object(a.cap,'write_new') as write, \
             patch.object(a.cap,'supervised',return_value=result) as child:
            with self.assertRaises(Exception):
                a.command(Path('/SOURCE_ONLY'),'seed-once',b'COMMIT;',{},records,time.monotonic()+10.)
            child.assert_called_once();self.assertEqual(write.call_count,4)
            self.assertEqual(len(records),1);self.assertEqual(records[0]['actual_wait_exit'],3)

    def test_known_success_uses_fixed_argv_and_actual_private_stream_hashes(self):
        result = {'failure':None,'actual_wait_exit':0,'group_absent':True,
                  'stdout':b'SOURCE_ONLY_RESULT','stderr':b''}
        with tempfile.TemporaryDirectory() as root,patch.object(a.cap,'executable'), \
             patch.object(a.cap,'supervised',return_value=result):
            folder=Path(root).resolve();records=[]
            raw=a.command(folder,'SOURCE_ONLY',b'SELECT 1;',{},records,time.monotonic()+10.)
            self.assertEqual(raw,result['stdout'])
            self.assertEqual(records[0]['argv'],list(a.commands.installed_psql_argv()))
            self.assertEqual(records[0]['stdout_sha256'],a.cap.digest(raw))
            self.assertEqual((folder/'SOURCE_ONLY.stdout').read_bytes(),raw)
            for path in folder.iterdir():self.assertEqual(path.stat().st_mode & 0o777,0o600)

    def test_signals_raise_for_existing_supervisor_cleanup(self):
        with self.assertRaises(KeyboardInterrupt):a.interrupted(15,None)


if __name__=='__main__':unittest.main()
