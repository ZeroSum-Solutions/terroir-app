"""Owned inert child/kernel tests; no CLI, daemon, private or admission use."""
from pathlib import Path
import importlib.util
import json
import os
import subprocess
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_c4_process as c4
from witness_launch import PYTHON


class Children(unittest.TestCase):
    def spawn(self,program):
        child=subprocess.Popen([PYTHON,'-I','-B','-c',program],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,
            env=c4.launch.clean_env())
        self.addCleanup(self.cleanup,child);return child
    @staticmethod
    def cleanup(child):
        if child.returncode is None:child.kill();child.wait(timeout=3)
        for stream in (child.stdin,child.stdout,child.stderr):
            if not stream.closed:stream.close()
    def test_actual_stdin_streams_wait_and_group_absence(self):
        child=self.spawn("import sys;raw=sys.stdin.buffer.read();sys.stdout.buffer.write(raw);sys.stderr.write('safe')")
        result,error=c4._collect(child,b'x'*8192,deadline=time.monotonic()+3)
        self.assertIsNone(error);self.assertEqual(result['stdout'],b'x'*8192);self.assertEqual(result['stderr'],b'safe')
        self.assertEqual(result['actual_exit'],0);self.assertTrue(result['reaped']);self.assertTrue(result['group_absent'])
        self.assertFalse(result['term_sent']);self.assertFalse(result['kill_sent']);self.assertIsNone(result['failure'])
    def test_actual_output_limit_cleanup_is_failure_not_truncated_success(self):
        child=self.spawn("import sys,time;sys.stdout.buffer.write(b'x'*70000);sys.stdout.flush();time.sleep(30)")
        result,error=c4._collect(child,b'',deadline=time.monotonic()+3)
        self.assertIsNone(error);self.assertEqual(result['failure'],'LIMIT');self.assertLessEqual(len(result['stdout']),65537)
        self.assertTrue(result['reaped']);self.assertTrue(result['group_absent'])
    def test_actual_timeout_retains_wait_and_never_authorizes_late_success(self):
        child=self.spawn('import time;time.sleep(30)')
        result,error=c4._collect(child,b'',deadline=time.monotonic()+.03)
        self.assertIsNone(error);self.assertTrue(result['late']);self.assertEqual(result['failure'],'LIMIT')
        self.assertTrue(result['reaped']);self.assertTrue(result['group_absent'])
    def fake_reaped(self):
        streams=[];writers=[]
        for _ in range(2):
            read,write=os.pipe();streams.append(os.fdopen(read,'rb',buffering=0));writers.append(write)
        stdin=os.fdopen(os.open(os.devnull,os.O_WRONLY),'wb',buffering=0)
        child=SimpleNamespace(pid=99999999,returncode=0,stdin=stdin,stdout=streams[0],stderr=streams[1],wait=lambda **_:0)
        for descriptor in writers:self.addCleanup(os.close,descriptor)
        return child
    def test_reaped_child_with_open_pipes_is_never_signaled_after_wait(self):
        child=self.fake_reaped()
        with patch.object(c4,'_absent',return_value=True),patch.object(c4.os,'killpg') as signal:
            result,error=c4._collect(child,b'',deadline=time.monotonic()+.02)
        signal.assert_not_called();self.assertIsNone(error);self.assertTrue(result['late']);self.assertEqual(result['failure'],'LIMIT')
    def test_group_unknown_after_wait_cannot_be_repaired_by_later_absence(self):
        child=self.fake_reaped()
        with patch.object(c4,'_absent',side_effect=[False,True]),patch.object(c4.os,'killpg') as signal:
            result,error=c4._collect(child,b'',deadline=time.monotonic()+1)
        signal.assert_not_called();self.assertIsNone(error);self.assertEqual(result['failure'],'GROUP_UNKNOWN')


class FixedParent(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('c4_parent_custody_fixture',
            Path(__file__).with_name('witness_c4_read.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        self.fixture=module.ReadCustody();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.value=self.fixture.make()
    def source_model(self):
        source=dict(revision='a'*40,tree_sha256='b'*64,committed=True,revision_role='exact-committed-source')
        c4.custody.bind_current(self.value,source=source,state=dict(identities={}))
        self.source_path=self.fixture.root/'fixed-source.py';self.source_path.write_bytes(b'original Source')
        expected={'scripts/local/next-ten/fixed-source.py':c4.p.digest(self.source_path.read_bytes())}
        object.__setattr__(self.value,'_execution_files',expected)
        object.__setattr__(self.value,'_c',SimpleNamespace(types=SimpleNamespace(c=SimpleNamespace(
            source_file=lambda name,deadline:self.source_path.read_bytes()))))
        return source
    def test_bound_map_and_source_guard_no_resample_adoption(self):
        source=self.source_model()
        with patch.object(c4.platform,'source',return_value=source):
            self.assertIs(c4.source_guard(self.value),self.value)
            self.source_path.write_bytes(b'changed helper')
            with self.assertRaisesRegex(c4.p.ProtocolError,'SOURCE'):c4.source_guard(self.value)
        with patch.object(c4.platform,'source',return_value={**source,'revision':'c'*40}):
            with self.assertRaisesRegex(c4.p.ProtocolError,'SOURCE'):c4.source_guard(self.value)
    def test_each_actual_leaf_boundary_refuses_changed_helper_before_popen(self):
        for index,name in enumerate(c4.LEAVES):
            with self.subTest(name=name):
                self.value.close();self.value=self.fixture.make();source=self.source_model()
                self.source_path.write_bytes(b'changed helper')
                row=c4._state(self.value);row['next']=index
                with patch.object(c4.platform,'source',return_value=source),\
                        patch.object(c4.platform,'binary_pins'),patch.object(c4.subprocess,'Popen') as spawn:
                    with self.assertRaisesRegex(c4.p.ProtocolError,'SOURCE'):
                        c4._run_owned(self.value,name,[],b'',leaf_deadline=self.value.deadline)
                spawn.assert_not_called()
    def test_foreign_source_reader_cannot_bind_a_dict_inventory(self):
        source=self.source_model();object.__setattr__(self.value,'_execution_files',None)
        with self.assertRaises(c4.p.ProtocolError):c4.bind_source(self.value,{'execution_files':{}})
        self.assertIsNone(self.value._execution_files)

    def test_validated_inventory_cannot_omit_the_executed_c4_helpers(self):
        import witness_engine as engine
        source=self.source_model();object.__setattr__(self.value,'_execution_files',None)
        with patch.object(engine,'validate_reader',return_value={'execution_files':{'unrelated.py':'a'*64}}):
            with self.assertRaisesRegex(c4.p.ProtocolError,'SOURCE'):c4.bind_source(self.value,object())
        self.assertIsNone(self.value._execution_files)

    def test_two_context_argv_and_original_refusal_order(self):
        def read(_value,name,argv,raw,*,leaf_deadline):
            self.assertIs(_value,self.value);self.assertEqual(raw,b'')
            self.assertLessEqual(leaf_deadline,self.value.deadline)
            self.assertLessEqual(leaf_deadline-time.monotonic(),30)
            self.assertEqual(argv,[c4.shutdown.DOCKER,'context','show' if name=='context-show' else 'inspect'])
            return (b'orbstack\n' if name=='context-show' else
                ('[{"Endpoints":{"docker":{"Host":"unix://'+str(Path.home()/'.orbstack/run/docker.sock')+'"}}}]').encode()),{},dict(path=name,sha256='a'*64)
        with patch.object(c4,'_run',side_effect=read) as run:
            result,refs=c4.context(self.value)
        self.assertEqual(run.call_count,2);self.assertEqual(result['name'],'orbstack');self.assertEqual(len(refs),2)
        with patch.object(c4,'_run',return_value=(b'foreign',{},{})) as run:
            with self.assertRaises(c4.p.ProtocolError):c4.context(self.value)
        self.assertEqual(run.call_count,1)
    def test_fixed_frame_and_expected_raw_hash_are_independent_of_reply(self):
        row=c4._state(self.value);row['next']=2;frames=[]
        def read(value,name,argv,raw,*,leaf_deadline):
            frame=json.loads(raw);frames.append(frame)
            self.assertEqual(argv,[c4.launch.PYTHON,'-I','-B',str(c4.f.ROOT/'scripts/local/next-ten/witness_c4_observe.py')])
            self.assertEqual(frame['overall_deadline'],self.value.deadline)
            self.assertEqual(frame['read_deadline'],leaf_deadline)
            self.assertEqual(set(frame),set(c4.observation.KEYS));self.assertLessEqual(len(raw),8192)
            result=dict(version=1,kind=c4.observation.RESULT,root=frame['root'],clearance=frame['clearance'],
                nonce=frame['nonce'],input_sha256='0'*64,daemon_sha256='a'*64,
                protected_sha256='b'*64,owned_sha256='c'*64,absent=[])
            return c4.p.canonical(result),{},dict(path='synthetic-wait',sha256='d'*64)
        with patch.object(c4,'_run',side_effect=read),self.assertRaisesRegex(c4.p.ProtocolError,'BINDING'):
            c4.observe(self.value)
        self.assertEqual(len(frames),1)
    def test_pre_spawn_failure_consumes_slot_and_blocks_next_leaf(self):
        with patch.object(c4,'_folder',side_effect=OSError('retained frame failure')):
            with self.assertRaises(OSError):c4._run(self.value,'context-show',[],b'',leaf_deadline=self.value.deadline)
        with self.assertRaisesRegex(c4.p.ProtocolError,'BINDING'):c4.context(self.value)


if __name__=='__main__':unittest.main()
