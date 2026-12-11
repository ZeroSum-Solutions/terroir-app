"""Transition tests replay synthetic Git artifacts; no Git process executes."""
from copy import deepcopy
from datetime import datetime,timezone
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import types_transition as tr
import witness_protocol as p
from witness_launch import PYTHON

spec=importlib.util.spec_from_file_location('transition_evidence_fixture',Path(__file__).with_name('types_evidence.test.py'))
ef=importlib.util.module_from_spec(spec);spec.loader.exec_module(ef)
OUT={**ef.SOURCE,'revision':'9'*40,'tree_sha256':'8'*64}
WORK=Path('/private/tmp/next-ten-synthetic-transition-work')


def fixture():
    f=ef.fixture('write');root=WORK/'types-transition-v2';save=f['save']
    outputs=dict(parent=(ef.SOURCE['revision']+'\n').encode(),
        parents=(OUT['revision']+' '+ef.SOURCE['revision']+'\n').encode(),paths=(tr.PATH+'\0').encode(),
        before=f['preimage'],after=f['generated'])
    refs=[];now=datetime.fromtimestamp(f['receipt']['completed_at']+1,timezone.utc).isoformat()
    for i,name in enumerate(tr.NAMES):
        receipt=dict(version=2,kind='next-ten-types-transition-command',name=name,
            argv=list(tr.argv(name,OUT,ef.SOURCE)),started_at=now,completed_at=now,
            actual_exit=0,pid=100+i,pgid=100+i,group_absent=True,failure=None,truncated=False,
            stdout=save(root/(name+'.stdout.private'),outputs[name]),stderr=save(root/(name+'.stderr.private'),b''))
        refs.append(save(root/(name+'.json'),receipt))
    record=dict(version=2,kind='next-ten-types-transition',input_source=ef.SOURCE,source=OUT,path=tr.PATH,
        write=f['ref'],write_witness=f['witness'],generated_sha256=p.digest(f['generated']),
        preimage_sha256=p.digest(f['preimage']),schema_sha256=f['binding']['schema_sha256'],commands=refs)
    value=dict(input_source=ef.SOURCE,write=f['ref'],write_witness=f['witness'],
        commit=save(root/'transition.json',record),generated_sha256=record['generated_sha256'],path=tr.PATH)
    f.update(types=value,transition=record,root=root,outputs=outputs);return f


class Transition(unittest.TestCase):
    def setUp(self):
        value=SimpleNamespace(types=ef.t,GOAL=ef.GOAL,f=SimpleNamespace(p=SimpleNamespace(WORK=WORK)))
        self.patcher=patch.object(tr.original,'completion_module',return_value=value);self.patcher.start();self.addCleanup(self.patcher.stop)
    def verify(self,f):
        return tr.verify(f['types'],source=OUT,identities=ef.IDS,
            reader=lambda ref:f['files'][ref['path']],source_reader=lambda name:f['generated'] if name==tr.PATH else self.fail('only fixed types path'))
    def change_command(self,f,name,mutate):
        i=tr.NAMES.index(name);ref=f['transition']['commands'][i]
        receipt=tr.a.decode(f['files'][ref['path']]);mutate(receipt)
        f['transition']['commands'][i]=f['save'](Path(ref['path']),receipt)
        f['types']['commit']=f['save'](f['root']/'transition.json',f['transition'])
    def test_actual_fixed_readback_graph_matches_write_and_current_types(self):
        f=fixture();result=self.verify(f)
        self.assertEqual(result['source'],OUT);self.assertEqual(result['before'],f['preimage'])
        self.assertEqual(result['generated_sha256'],p.digest(f['generated']))
    def test_argv_source_only_readonly_and_exact_types_path(self):
        for name in tr.NAMES:
            args=tr.argv(name,OUT,ef.SOURCE)
            self.assertEqual(args[:len(tr.platform.GIT)],tr.platform.GIT)
            self.assertFalse(set(args)&{'checkout','commit','reset','clean','push','apply'})
        for bad in ('other','../../status',''):
            with self.assertRaises(ValueError):tr.argv(bad,OUT,ef.SOURCE)
        with self.assertRaises(ValueError):tr.argv('before',{**OUT,'revision':'$(bad)'},ef.SOURCE)
    def test_merge_multiple_paths_wrong_parent_and_renamed_types_reject(self):
        for name,body in (('parents',(OUT['revision']+' '+ef.SOURCE['revision']+' '+'7'*40+'\n').encode()),
            ('paths',(tr.PATH+'\0another.py\0').encode()),('parent',b'7'*40+b'\n'),('paths',b'other.ts\0')):
            f=fixture()
            self.change_command(f,name,lambda r:r.update(stdout=f['save'](f['root']/(name+'.stdout.private'),body)))
            with self.subTest(name=name,body=body),self.assertRaises(ValueError):self.verify(f)
    def test_actual_exits_cleanup_argv_and_unknown_keys_cannot_be_claimed(self):
        for key,value in (('actual_exit',False),('actual_exit',1),('group_absent',False),('failure','Error'),
                          ('argv',['/usr/bin/git','commit']),('pgid',999),('unknown',True)):
            f=fixture();self.change_command(f,'parent',lambda r:r.update({key:value}))
            with self.subTest(key=key),self.assertRaises(ValueError):self.verify(f)
    def test_changed_or_missing_raw_output_and_write_preimage_reject(self):
        for name in ('parent.stdout.private','before.stdout.private','after.stdout.private'):
            f=fixture();f['files'][str(f['root']/name)]=b'changed'
            with self.subTest(name=name),self.assertRaises(ValueError):self.verify(f)
        f=fixture();self.change_command(f,'before',lambda r:r.update(stdout=f['save'](f['root']/'before.stdout.private',b'forged old types')))
        with self.assertRaises(ValueError):self.verify(f)
    def test_wrong_source_current_bytes_and_foreign_receipt_path_refuse(self):
        f=fixture()
        with self.assertRaises(ValueError):tr.verify(f['types'],source=ef.SOURCE,identities=ef.IDS,reader=lambda ref:self.fail('no read on same revision'),source_reader=lambda _:b'')
        with self.assertRaises(ValueError):tr.verify(f['types'],source=OUT,identities=ef.IDS,reader=lambda ref:f['files'][ref['path']],source_reader=lambda _:b'changed')
        f['types']['commit']['path']='/private/tmp/ownership.json'
        with self.assertRaises(ValueError):tr.verify(f['types'],source=OUT,identities=ef.IDS,reader=lambda ref:self.fail('no private read'),source_reader=lambda _:b'')

    def test_source_reader_is_sampled_once_and_git_readbacks_follow_write(self):
        f=fixture();reads=[]
        def source(name):reads.append(name);return f['generated']
        result=tr.verify(f['types'],source=OUT,identities=ef.IDS,reader=lambda ref:f['files'][ref['path']],source_reader=source)
        self.assertEqual(reads,[tr.PATH]);self.assertEqual(result['write']['source'],ef.SOURCE)
        self.assertLessEqual(p._time(result['started_at']),p._time(result['completed_at']))
    def test_resealed_time_travel_or_overlapping_git_commands_refuse(self):
        f=fixture();old=datetime.fromtimestamp(f['receipt']['started_at']-2,timezone.utc).isoformat()
        for name in tr.NAMES:self.change_command(f,name,lambda r:r.update(started_at=old,completed_at=old))
        with self.assertRaises(p.ProtocolError):self.verify(f)
        f=fixture();future=datetime.fromtimestamp(f['receipt']['completed_at']+3,timezone.utc).isoformat()
        self.change_command(f,'parent',lambda r:r.update(completed_at=future))
        with self.assertRaises(p.ProtocolError):self.verify(f)


class FixedExecution(unittest.TestCase):
    def execute(self,code,*,seconds=2,limit=tr.LIMIT,spawn_error=False):
        case=self;actual=subprocess.Popen
        class Fake(actual):
            def __init__(self,args,**kwargs):
                case.assertEqual(tuple(args),tr.argv('parent',OUT,ef.SOURCE))
                case.assertEqual(kwargs['env'],tr.launch.clean_env())
                case.assertEqual(kwargs['cwd'],tr.platform.f.ROOT)
                case.assertIs(kwargs['stdin'],subprocess.DEVNULL)
                case.assertIs(kwargs['start_new_session'],True)
                case.assertIs(kwargs['close_fds'],True)
                if spawn_error:raise OSError('synthetic failed spawn')
                super().__init__([PYTHON,'-I','-B','-c',code],**kwargs)
        with tempfile.TemporaryDirectory(dir='/private/tmp') as tmp:
            root=Path(tmp).resolve();(root/'.tmp').mkdir(mode=0o700);failure=None
            with patch.object(tr.completion_lifetime.q,'ROOT',root),patch.object(tr.subprocess,'Popen',Fake),patch.object(tr,'LIMIT',limit):
                owner=tr.completion_lifetime.readonly(root)
                try:tr._execute('parent',source=OUT,input_source=ef.SOURCE,root=root,deadline=time.monotonic()+seconds,owner=owner)
                except BaseException as error:failure=error
                self.assertTrue(owner.finish())
            record=json.loads((root/'parent.json').read_bytes())
            stdout=(root/'parent.stdout.private').read_bytes()
            self.assertEqual((root/'parent.json').stat().st_mode&0o777,0o600)
            return record,stdout,failure
    def test_fixed_requested_git_argv_replaced_only_with_owned_synthetic_python(self):
        record,stdout,failure=self.execute('import time;time.sleep(.05);print("synthetic-readback")')
        self.assertIsNone(failure);self.assertEqual(record['actual_exit'],0);self.assertTrue(record['group_absent'])
        self.assertFalse(record['truncated']);self.assertEqual(stdout,b'synthetic-readback\n')
    def test_nonzero_observed_exit_never_becomes_success(self):
        record,_,failure=self.execute('import time;time.sleep(.05);raise SystemExit(7)')
        self.assertIsNotNone(failure);self.assertEqual(record['actual_exit'],7);self.assertTrue(record['group_absent'])
        self.assertIsNotNone(record['failure'])
    def test_timeout_reaps_only_owned_silent_fake_and_retains_actual_failure(self):
        record,_,failure=self.execute('import time;time.sleep(30)',seconds=.04)
        self.assertIsNotNone(failure);self.assertEqual(record['actual_exit'],-15);self.assertTrue(record['group_absent'])
    def test_bounded_output_retains_prefix_and_explicit_truncation_failure(self):
        record,stdout,failure=self.execute('import sys,time;time.sleep(.05);sys.stdout.write("x"*5000)',limit=4096)
        self.assertIsNotNone(failure);self.assertTrue(record['truncated']);self.assertEqual(len(stdout),4096)
        self.assertTrue(record['group_absent']);self.assertIsNotNone(record['failure'])
    def test_spawn_failure_has_no_pid_wait_or_group_claim(self):
        record,stdout,failure=self.execute('',spawn_error=True)
        self.assertIsInstance(failure,OSError);self.assertIsNone(record['pid']);self.assertIsNone(record['actual_exit'])
        self.assertFalse(record['group_absent']);self.assertEqual(stdout,b'')


if __name__=='__main__':unittest.main(verbosity=2)
