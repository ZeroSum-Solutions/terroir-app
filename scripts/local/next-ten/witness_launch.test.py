#!/usr/bin/env python3
"""Pure fixed-launch/admission tests and owned synthetic children. No controller runs."""
from contextlib import contextmanager,ExitStack
from copy import deepcopy
from datetime import datetime,timedelta,timezone
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
sys.path.insert(0,str(Path(__file__).parent))
import witness_launch as l
import witness_launch_process as runtime
import witness_test_fixtures as fx
import witness_broker as broker

p,f=l.p,l.f
REAL_ROOT=f.ROOT


def utc(seconds):return (datetime(2026,10,15,tzinfo=timezone.utc)+timedelta(seconds=seconds)).isoformat()


class LaunchFixtures(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir="/tmp");self.project=Path(self.tmp.name).resolve()/'project';self.project.mkdir(mode=0o700);(self.project/'.tmp').mkdir(mode=0o700)
        self.root=self.project/'.tmp/w-0123456789abcdef';self.stack=ExitStack();self.stack.enter_context(patch.object(f,'ROOT',self.project))
        self.pipes=broker.Pipes();self.addCleanup(self.pipes.close);self.meta=self.pipes.metadata()
        names=l.source_names();self.source={name:(REAL_ROOT/name).read_bytes() for name in names};self.reader=lambda name:self.source[name]
        self.binding=deepcopy(fx.BINDING);self.binding['profile_sha256']=p.digest(p.canonical(f.fixed_profile().record()));self.binding['manifest_sha256']=f.MANIFEST_SHA256
    def tearDown(self):self.stack.close();self.tmp.cleanup()
    def record(self):
        return dict(version=1,binding=self.binding,broker=self.meta,pass_fds=list(self.pipes.child_fds()),argv=l.canonical_argv(self.root,broker=self.meta),env=l.clean_env(),cwd=str(f.ROOT),python={'path':l.PYTHON,'sha256':l.PYTHON_SHA256},
            policy=l.ref(self.root,'native-network.sb',p.digest(l.e.policy(self.root))),source_files=l.source_hashes(self.reader),started_at=utc(1),deadline_at=utc(2401),pid=98765,pgid=98765,
            program=l.ref(self.root,'present-program.json',l.present.PROGRAM_SHA256),program_selected_at=utc(0))
    def worker_fixtures(self,outputs=None):
        workers=[]
        for seq,(mode,phase,prefix,_target) in enumerate(broker.program.program(),1):
            observed=dict(version=1,binding=self.binding,phase_id=phase,command_id=broker.process.COMMAND_IDS[mode],worker_pid=200000+seq,worker_pgid=200000+seq,worker_exit=0,control=l.ref(self.root,p.ARTIFACT_NAMES[prefix+':control'],p.digest(b'')),group_absent=True)
            raw=p.canonical(observed);reference=l.ref(self.root,p.ARTIFACT_NAMES[prefix+':observation'],p.digest(raw))
            if outputs is not None:outputs[reference['path']]=raw
            elif self.root.exists():runtime.exclusive(Path(reference['path']),raw)
            workers.append(dict(seq=seq,phase_id=phase,command_id=observed['command_id'],pid=200000+seq,pgid=200000+seq,actual_exit=0,group_absent=True,observation=reference))
        return workers
    def prepare(self,record=None):
        record=record or self.record();self.root.mkdir(mode=0o700)
        for name,raw in {'profile.json':p.canonical(f.fixed_profile().record()),'manifest.json':self.reader(f.SOURCE_FILES[2]),'present-program.json':self.reader(l.present.PROGRAM_PATH),
            'native-network.sb':l.e.policy(self.root),'controller-launch.json':p.canonical(record),'controller.stdout':b'','controller.stderr':b''}.items():runtime.exclusive(self.root/name,raw)
        return record
    def go(self,value=None):
        value=value or {key:self.binding[key] for key in ('version','attempt_id','challenge')};return p.canonical(value)
    def admit(self,raw=None,env=None):
        read,write=os.pipe();os.write(write,self.go() if raw is None else raw);os.close(write)
        with os.fdopen(read,'rb',buffering=0) as stream,patch.object(l,'public_source_reader',side_effect=self.reader),patch.object(l.os,'getpid',return_value=98765),patch.object(l.os,'getpgrp',return_value=98765),patch.object(l.sys,'orig_argv',l.canonical_argv(self.root,broker=self.meta)),patch.dict(l.os.environ,l.clean_env() if env is None else env,clear=True):return l.admit_child(self.root,stream=stream)


class PureValidators(LaunchFixtures):
    def test_exact_launch_validates_real_public_source_policy_and_program_without_private_reads(self):
        record=self.record();self.assertEqual(l.validate_launch(record,root=self.root,binding=self.binding,source_reader=self.reader),record)
        self.assertFalse(self.root.exists());self.assertNotIn(l.e.SANDBOX,record['argv']);self.assertEqual(record['policy']['sha256'],p.digest(l.e.policy(self.root)))
    def test_fixed_source_command_environment_pin_and_program_cannot_be_overridden(self):
        mutations=[lambda r:r['argv'].append('--bypass'),lambda r:r['argv'].__setitem__(0,'python3'),lambda r:r['env'].update(OPENAI_API_KEY='forbidden'),lambda r:r['env'].update(HOME='/tmp'),lambda r:r.update(cwd='/tmp'),lambda r:r['python'].update(sha256='a'*64),lambda r:r['policy'].update(path=str(self.root/'other.sb')),lambda r:r['program'].update(sha256='b'*64),lambda r:r.update(program_selected_at=utc(2)),lambda r:r.update(deadline_at=utc(2402)),lambda r:r.update(pid=True),lambda r:r.update(pgid=123),lambda r:r.update(extra=True),lambda r:r['source_files'].pop(next(iter(r['source_files']))) ]
        for index,mutate in enumerate(mutations):
            record=self.record();mutate(record)
            with self.subTest(index=index),self.assertRaises(p.ProtocolError):l.validate_launch(record,root=self.root,binding=self.binding,source_reader=self.reader)
    def test_framework_inner_pin_is_shared_by_parent_argv_and_platform_without_fallback(self):
        import witness_root_platform as platform
        expected='/opt/homebrew/Cellar/python@3.14/3.14.6/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python'
        sha='c20a7f6c6532e65769289bba11fe22150e33e1872e2000be5ab60f1231315eaa'
        self.assertEqual((l.PYTHON,l.PYTHON_SHA256),(expected,sha));self.assertIn((expected,sha),platform.BINARY_PINS)
        self.assertEqual(l.canonical_argv(self.root,broker=self.meta)[0],expected)
        self.assertEqual(l.clean_env()['__CF_USER_TEXT_ENCODING'],'0x1F5:0x0:0x0')
        for path,binary_hash in ((expected+'-foreign',sha),(expected,'a'*64),('/opt/homebrew/Cellar/python@3.14/3.14.6/Frameworks/Python.framework/Versions/3.14/bin/python3.14','4f00ea2ad53d62437a6a3946b73c73614a97e8accdc5b96dc095ea1a0d9c6a56')):
            value=self.record();value['argv'][0]=path;value['python']={'path':path,'sha256':binary_hash}
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):l.validate_launch(value,root=self.root,binding=self.binding,source_reader=self.reader)
    def test_framework_environment_field_is_exact_in_launch_record_and_actual_admission(self):
        self.prepare()
        missing=l.clean_env();missing.pop('__CF_USER_TEXT_ENCODING')
        variants=(missing,{**l.clean_env(),'__CF_USER_TEXT_ENCODING':'0x0:0x0:0x0'},{**l.clean_env(),'__CF_USER_TEXT_ENCODING':'0x1F5:0x0:0x0;extra'},{**l.clean_env(),'FOREIGN_FIELD':'1'})
        for env in variants:
            value=self.record();value['env']=env
            with self.subTest(env=env),self.assertRaises(p.ProtocolError):l.validate_launch(value,root=self.root,binding=self.binding,source_reader=self.reader)
            with self.subTest(actual_env=env),self.assertRaises(p.ProtocolError):self.admit(env=env)

    def test_consumed_source_and_binding_changes_fail_even_with_well_formed_maps(self):
        record=self.record();bad=deepcopy(self.binding);bad['challenge']='c'*32
        with self.assertRaises(p.ProtocolError):l.validate_launch(record,root=self.root,binding=bad,source_reader=self.reader)
        path='scripts/local/next-ten/witness_launch.py';self.source[path]+=b'\n# changed\n'
        with self.assertRaises(p.ProtocolError):l.validate_launch(record,root=self.root,binding=self.binding,source_reader=self.reader)
    def test_wait_requires_actual_zero_reaping_and_full_launch_and_stream_bindings(self):
        launch=self.record();launch_ref=l.ref(self.root,'controller-launch.json',p.digest(p.canonical(launch)));outputs={launch_ref['path']:p.canonical(launch),str(self.root/'controller.stdout'):b'output',str(self.root/'controller.stderr'):b''}
        reader=lambda reference:outputs[reference['path']]
        value=dict(version=1,binding=self.binding,launch=launch_ref,pid=launch['pid'],pgid=launch['pgid'],actual_exit=0,started_at=launch['started_at'],completed_at=utc(2),reaped=True,timed_out=False,cancelled=False,
            stdout=l.ref(self.root,'controller.stdout',p.digest(b'output')),stderr=l.ref(self.root,'controller.stderr',p.digest(b'')),workers=self.worker_fixtures(outputs),all_worker_groups_absent=True,cleanup_status='VERIFIED_ABSENT')
        self.assertEqual(l.validate_wait(value,launch=launch,launch_ref=launch_ref,reader=reader),value)
        for key,wrong in [('actual_exit',True),('actual_exit',2),('reaped',False),('timed_out',True),('cancelled',True),('pid',99999),('completed_at',utc(2402)),('started_at',utc(0)),('stdout',l.ref(self.root,'other',p.digest(b'output'))),('launch',{**launch_ref,'sha256':'a'*64})]:
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):l.validate_wait({**value,key:wrong},launch=launch,launch_ref=launch_ref,reader=reader)
        outputs[str(self.root/'controller.stdout')]=b'tampered'
        with self.assertRaises(p.ProtocolError):l.validate_wait(value,launch=launch,launch_ref=launch_ref,reader=reader)
    def test_parent_worker_wait_inventory_cannot_omit_forge_or_reorder_an_observation(self):
        outputs={};workers=self.worker_fixtures(outputs);base=dict(workers=workers,all_worker_groups_absent=True)
        reader=lambda reference:outputs[reference['path']]
        l.validate_workers(base,root=self.root,binding=self.binding,reader=reader)
        mutations=[lambda v:v.update(all_worker_groups_absent=False),lambda v:v['workers'].pop(),lambda v:v['workers'].reverse(),lambda v:v['workers'][0].update(pid=True),lambda v:v['workers'][0].update(actual_exit=9),lambda v:v['workers'][0]['observation'].update(sha256='a'*64),lambda v:v['workers'][0]['observation'].update(path=str(self.root/'foreign.json'))]
        for mutate in mutations:
            value=deepcopy(base);mutate(value)
            with self.subTest(mutate=mutate),self.assertRaises(p.ProtocolError):l.validate_workers(value,root=self.root,binding=self.binding,reader=reader)
        first=workers[0]['observation'];outputs[first['path']]=p.canonical({**json.loads(outputs[first['path']]),'worker_exit':7})
        with self.assertRaises(p.ProtocolError):l.validate_workers(base,root=self.root,binding=self.binding,reader=reader)

    def test_wait_does_not_trust_a_changed_launch_argv_or_child_claim_in_stdout(self):
        record=self.record();record['argv'][0]='untrusted';reference=l.ref(self.root,'controller-launch.json',p.digest(p.canonical(record)))
        with self.assertRaises(p.ProtocolError):l.validate_wait({},launch=record,launch_ref=reference,reader=lambda _:p.canonical(record))
    def test_admission_is_module_minted_immutable_and_bound_to_go_and_precreated_bytes(self):
        self.prepare();cap=self.admit();self.addCleanup(cap.broker.close);self.assertIs(l.validate_admission(cap),cap);self.assertFalse((self.root/'home').exists());copy=cap.binding;copy['attempt_id']='c'*32;self.assertEqual(cap.binding,self.binding)
        forged=l.AdmittedLaunch(cap.root,cap._raw,cap._ref)
        with self.assertRaises(p.ProtocolError):l.validate_admission(forged)
        with self.assertRaises(Exception):cap.root=Path('/tmp')
    def test_missing_wrong_nonce_duplicate_noncanonical_or_extra_go_fails_before_admission(self):
        self.prepare()
        for raw in (b'',self.go({**{k:self.binding[k] for k in ('version','attempt_id','challenge')},'challenge':'c'*32}),b'{"version":1,"version":1}',json.dumps({k:self.binding[k] for k in ('version','attempt_id','challenge')}).encode(),self.go()+b'{}'):
            with self.subTest(raw=raw),self.assertRaises(p.ProtocolError):self.admit(raw)
    def test_no_go_times_out_without_reading_any_private_artifact(self):
        read,write=os.pipe()
        try:
            with os.fdopen(read,'rb',buffering=0) as stream,patch.object(l,'private_bytes') as private,self.assertRaises(p.ProtocolError):l.admit_child(self.root,stream=stream,timeout=0.01)
            private.assert_not_called()
        finally:os.close(write)
    def test_admission_rejects_extra_files_links_wrong_mode_existing_home_or_changed_policy(self):
        for mode in ('extra','symlink','mode','home','home-link','policy','stdout'):
            with self.subTest(mode=mode):
                if self.root.exists():
                    import shutil;shutil.rmtree(self.root)
                self.prepare()
                if mode=='extra':runtime.exclusive(self.root/'extra.json',b'{}')
                elif mode=='symlink':(self.root/'manifest.json').unlink();(self.root/'manifest.json').symlink_to(self.root/'profile.json')
                elif mode=='mode':(self.root/'profile.json').chmod(0o644)
                elif mode=='home':(self.root/'home').mkdir(mode=0o700)
                elif mode=='home-link':(self.root/'home').symlink_to(self.root/'absent')
                elif mode=='policy':(self.root/'native-network.sb').write_bytes(b'wrong')
                else:(self.root/'controller.stdout').write_bytes(b'early unadmitted output')
                with self.assertRaises(p.ProtocolError):self.admit()


class ParentAndReaping(LaunchFixtures):
    def fake_parent(self,*,collect=None,hashes=None,exclusive=None):
        """No controller executes; real source/receipt checks stay active."""
        child=SimpleNamespace(pid=98765,stdin=io.BytesIO(),stdout=io.BytesIO(),stderr=io.BytesIO())
        writes=[]
        class Input(io.BytesIO):
            def write(inner,raw):writes.append(raw);return super().write(raw)
        child.stdin=Input()
        @contextmanager
        def lease(_name):yield
        assembly=unittest.mock.Mock()
        def observed(_child,**options):
            return {'actual_exit':0,'reaped':True,'timed_out':False,'cancelled':options['cancelled'][0],'workers':self.worker_fixtures(),'all_worker_groups_absent':True}
        stack=ExitStack();stack.enter_context(patch.object(runtime.quarantine,'begin'));stack.enter_context(patch.object(runtime.subprocess,'Popen',return_value=child));stack.enter_context(patch.object(runtime.os,'getpgid',return_value=child.pid))
        stack.enter_context(patch.object(runtime,'collect',side_effect=collect or observed))
        if hashes:stack.enter_context(patch.object(l,'source_hashes',side_effect=hashes))
        if exclusive:stack.enter_context(patch.object(runtime,'exclusive',side_effect=exclusive))
        return stack,lease,assembly,writes
    def test_source_drift_or_failed_launch_persistence_never_sends_go_or_assembles(self):
        real_hashes=l.source_hashes;real_exclusive=runtime.exclusive
        for failure in ('source-drift','launch-fsync'):
            with self.subTest(failure=failure):
                if self.root.exists():
                    import shutil;shutil.rmtree(self.root)
                calls=[0]
                def hashes(reader):
                    calls[0]+=1;value=real_hashes(reader)
                    if calls[0]==3:value={**value,next(iter(value)):'f'*64}
                    return value
                def exclusive(path,raw=b''):
                    if path.name=='controller-launch.json':raise OSError('synthetic fsync refusal')
                    return real_exclusive(path,raw)
                stack,lease,assembly,writes=self.fake_parent(hashes=hashes if failure=='source-drift' else None,exclusive=exclusive if failure=='launch-fsync' else None)
                with stack,self.assertRaises((p.ProtocolError,OSError)):l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=assembly)
                assembly.assert_not_called();self.assertEqual(writes,[])
                record=json.loads((self.root/'controller-exit.json').read_bytes());self.assertTrue(record['cancelled']);self.assertEqual(record['launch'] is None,failure=='launch-fsync')
    def test_failed_or_unreaped_actual_wait_cannot_reach_parent_assembly(self):
        for delta in ({'actual_exit':9},{'reaped':False},{'timed_out':True},{'cancelled':True}):
            with self.subTest(delta=delta):
                if self.root.exists():
                    import shutil;shutil.rmtree(self.root)
                def collect(_child,**_options):return dict(actual_exit=0,reaped=True,timed_out=False,cancelled=False,workers=self.worker_fixtures(),all_worker_groups_absent=True)|delta
                stack,lease,assembly,writes=self.fake_parent(collect=collect)
                with stack,self.assertRaises(p.ProtocolError):l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=assembly)
                assembly.assert_not_called();self.assertEqual(writes,[self.go()])
                record=json.loads((self.root/'controller-exit.json').read_bytes())
                for key,value in delta.items():self.assertEqual(record[key],value)
    def test_unknown_collect_latches_quarantine_before_exit_receipt_or_replay(self):
        def unknown(_child,**_):return dict(actual_exit=0,reaped=False,timed_out=False,cancelled=False,workers=self.worker_fixtures(),all_worker_groups_absent=True)
        stack,lease,assembly,_=self.fake_parent(collect=unknown)
        with stack:
            marker=runtime.quarantine.begin.return_value.__enter__.return_value
            actual=runtime.exclusive
            def write(path,raw=b''):
                if path.name=='controller-exit.json':marker.invalidate_cleanup.assert_called_once_with()
                return actual(path,raw)
            with patch.object(runtime,'exclusive',side_effect=write),self.assertRaises(p.ProtocolError):l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=assembly)
            marker.invalidate_cleanup.assert_called_once_with();assembly.assert_not_called()
    def test_collect_exception_latches_quarantine_without_successful_wait_artifact(self):
        stack,lease,assembly,_=self.fake_parent(collect=lambda *_args,**_kwargs:(_ for _ in ()).throw(OSError('synthetic collect failure')))
        with stack:
            marker=runtime.quarantine.begin.return_value.__enter__.return_value
            with self.assertRaisesRegex(OSError,'synthetic collect'):l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=assembly)
            marker.invalidate_cleanup.assert_called_once_with();assembly.assert_not_called()
        self.assertFalse((self.root/'controller-exit.json').exists())
    def test_parent_holds_ordered_leases_fsyncs_launch_before_go_and_assembles_only_after_wait(self):
        events=[];pid=98765;write_end=[];actual_fsync=os.fsync
        @contextmanager
        def lease(name):events.append('enter:'+name);yield;events.append('exit:'+name)
        class Stdin(io.BytesIO):
            def write(inner,raw):
                self.assertIn('launch-fsynced',events);record=json.loads((self.root/'controller-launch.json').read_bytes());self.assertEqual(record['pid'],pid);self.assertEqual(raw,self.go());events.append('GO');return super().write(raw)
        def fsync(fd):
            actual_fsync(fd)
            path=self.root/'controller-launch.json'
            if path.exists() and os.fstat(fd).st_ino==path.stat().st_ino:events.append('launch-fsynced')
        def popen(argv,**options):
            self.assertEqual(argv[:6],[l.PYTHON,'-I','-B',str(f.ROOT/l.ENTRY),'--run',str(self.root)]);self.assertEqual(options['pass_fds'],(int(argv[7]),int(argv[9])));self.assertEqual(options['env'],l.clean_env());self.assertTrue(options['start_new_session']);self.assertTrue(options['close_fds'])
            self.assertFalse((self.root/'home').exists());self.assertFalse((self.root/'home').is_symlink())
            outputs=[]
            for _ in range(2):read,write=os.pipe();os.close(write);outputs.append(os.fdopen(read,'rb',buffering=0))
            return SimpleNamespace(pid=pid,stdin=Stdin(),stdout=outputs[0],stderr=outputs[1],wait=lambda timeout=None:0)
        def assemble(**kwargs):
            self.assertTrue((self.root/'controller-exit.json').exists());wait=json.loads((self.root/'controller-exit.json').read_bytes());self.assertEqual(wait['actual_exit'],0);self.assertTrue(wait['reaped']);self.assertNotIn('exit:witness',events);events.append('assemble');return kwargs
        def collected(_child,**_options):
            return dict(actual_exit=0,reaped=True,timed_out=False,cancelled=False,workers=self.worker_fixtures(),all_worker_groups_absent=True)
        with patch.object(runtime.quarantine,'begin'),patch.object(runtime,'collect',side_effect=collected),patch.object(runtime.subprocess,'Popen',side_effect=popen),patch.object(runtime.os,'getpgid',return_value=pid),patch.object(runtime,'group_exists',return_value=False),patch.object(runtime.os,'fsync',side_effect=fsync):
            value=l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=assemble)
        self.assertEqual(events[:3],['enter:controller','enter:preview','enter:witness']);self.assertEqual(events[-3:],['exit:witness','exit:preview','exit:controller']);self.assertEqual(value['controller_wait']['path'],str(self.root/'controller-exit.json'))
    def test_fresh_attempt_parent_link_is_synced_after_root_before_any_popen(self):
        self.root.mkdir(mode=0o700);events=[];actual=os.fsync
        root_inode=self.root.stat().st_ino;parent_inode=self.root.parent.stat().st_ino
        def sync(fd):events.append(os.fstat(fd).st_ino);return actual(fd)
        with patch.object(runtime.os,'fsync',side_effect=sync):runtime.persist_attempt_link(self.root)
        self.assertEqual(events,[root_inode,parent_inode])
    def test_fresh_attempt_parent_link_fsync_failure_blocks_popen_and_retains_marker(self):
        import witness_broker_quarantine as quarantine
        actual=os.fsync;events=[];parent_inode=self.root.parent.stat().st_ino
        @contextmanager
        def lease(_):yield
        def sync(fd):
            if os.fstat(fd).st_ino==parent_inode and self.root.exists():events.append('parent-link-failure');raise OSError('synthetic parent-link persistence failure')
            return actual(fd)
        with patch.object(quarantine,'ROOT',self.project),patch.object(runtime.os,'fsync',side_effect=sync),patch.object(runtime.subprocess,'Popen') as popen,self.assertRaisesRegex(ValueError,'UNKNOWN'):
            l.launch(root=self.root,binding=self.binding,source_reader=self.reader,lease=lease,assemble=unittest.mock.Mock())
        popen.assert_not_called();self.assertEqual(events,['parent-link-failure']);self.assertTrue(self.root.exists())
        with patch.object(quarantine,'ROOT',self.project),self.assertRaisesRegex(ValueError,'RECONCILIATION'):quarantine.assert_clear(self.project)

    def test_owned_synthetic_child_is_directly_waited_and_streams_are_retained(self):
        self.root.mkdir(mode=0o700)
        for name in ('stdout','stderr'):runtime.exclusive(self.root/('controller.'+name))
        child=subprocess.Popen([l.PYTHON,'-I','-B','-c','import sys;sys.stdout.write("synthetic-out");sys.stderr.write("synthetic-err")'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        result=runtime.collect(child,root=self.root,deadline=time_now()+3,cancelled=[False]);self.assertEqual(result['actual_exit'],0);self.assertTrue(result['reaped']);self.assertTrue(result['group_absent']);self.assertFalse(result['timed_out']);self.assertEqual((self.root/'controller.stdout').read_bytes(),b'synthetic-out')
    def test_owned_synthetic_timeout_never_looks_like_success(self):
        self.root.mkdir(mode=0o700)
        for name in ('stdout','stderr'):runtime.exclusive(self.root/('controller.'+name))
        child=subprocess.Popen([l.PYTHON,'-I','-B','-c','import time;time.sleep(30)'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        result=runtime.collect(child,root=self.root,deadline=time_now()+0.05,cancelled=[False]);self.assertTrue(result['timed_out']);self.assertNotEqual(result['actual_exit'],0);self.assertFalse(result['reaped']);self.assertTrue(result['group_absent']);self.assertEqual(result['cleanup_status'],'UNKNOWN')
    def test_exclusive_artifacts_cannot_overwrite_prior_attempts(self):
        self.root.mkdir(mode=0o700);runtime.exclusive(self.root/'controller-launch.json',b'original')
        with self.assertRaises(FileExistsError):runtime.exclusive(self.root/'controller-launch.json',b'changed')
        self.assertEqual((self.root/'controller-launch.json').read_bytes(),b'original')


def time_now():
    import time;return time.monotonic()


class TerminationSchedules(unittest.TestCase):
    def test_broker_poll_reaped_same_handle_before_stop_never_signals_numeric_group(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve();pipes=[]
            for name in ('stdout','stderr'):
                runtime.exclusive(root/('controller.'+name));read,write=os.pipe();os.close(write)
                pipes.append(os.fdopen(read,'rb',buffering=0))
            child=SimpleNamespace(pid=98765,stdout=pipes[0],stderr=pipes[1],returncode=None)
            def wait(**kwargs):
                child.returncode=7
                raise subprocess.TimeoutExpired('synthetic-poll-interleaving',0)
            child.wait=wait
            class EmptySelector:
                def __enter__(self):return self
                def __exit__(self,*_):pass
                def register(self,*_):pass
                def get_map(self):return {}
                def select(self,*_):return []
            with patch.object(runtime.selectors,'DefaultSelector',EmptySelector),\
                 patch.object(runtime,'group_exists',return_value=True),patch.object(runtime,'send') as send:
                result=runtime.collect(child,root=root,deadline=time_now()+3,cancelled=[True])
            send.assert_not_called();self.assertFalse(result['reaped'])
            self.assertEqual(result['actual_exit'],7);self.assertEqual(result['cleanup_status'],'UNKNOWN')
    def test_reappearing_group_after_actual_wait_and_absence_is_never_signalled(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve();pipes=[]
            for name in ('stdout','stderr'):
                runtime.exclusive(root/('controller.'+name));read,write=os.pipe();os.close(write)
                pipes.append(os.fdopen(read,'rb',buffering=0))
            child=SimpleNamespace(pid=98765,stdout=pipes[0],stderr=pipes[1],wait=lambda **_:0)
            class EmptySelector:
                def __enter__(self):return self
                def __exit__(self,*_):pass
                def register(self,*_):pass
                def get_map(self):return {}
            with patch.object(runtime.selectors,'DefaultSelector',EmptySelector),patch.object(runtime,'group_exists',side_effect=[False,True]) as probe,patch.object(runtime,'send') as send:
                result=runtime.collect(child,root=root,deadline=time_now()+3,cancelled=[False])
            self.assertEqual(probe.call_count,2);send.assert_not_called()
            self.assertEqual(result['actual_exit'],0);self.assertFalse(result['group_absent'])
            self.assertFalse(result['reaped']);self.assertEqual(result['cleanup_status'],'UNKNOWN')
    def test_term_receives_full15_seconds_before_kill_and_cleanup_is_not_restarted(self):
        for lingering in (False,True):
            with self.subTest(lingering=lingering),tempfile.TemporaryDirectory() as temporary:
                root=Path(temporary).resolve();clock=[0.0];signals=[];killed=[False];pid=98765;pipes=[]
                for name in ('stdout','stderr'):
                    runtime.exclusive(root/('controller.'+name));read,write=os.pipe();os.close(write);pipes.append(os.fdopen(read,'rb',buffering=0))
                def wait(timeout=None):
                    if lingering:return 0
                    if killed[0]:return -signal.SIGKILL
                    clock[0]+=timeout or 0;raise subprocess.TimeoutExpired('synthetic-only',timeout)
                child=SimpleNamespace(pid=pid,stdout=pipes[0],stderr=pipes[1],wait=wait)
                def send(group,value):
                    self.assertEqual(group,pid);signals.append((value,clock[0]))
                    if value==signal.SIGKILL:killed[0]=True
                class Selector:
                    def __init__(self):self.items={}
                    def __enter__(self):return self
                    def __exit__(self,*_):pass
                    def register(self,pipe,_,name):self.items[pipe]=SimpleNamespace(fileobj=pipe,data=name)
                    def unregister(self,pipe):self.items.pop(pipe)
                    def get_map(self):return self.items
                    def select(self,_):clock[0]+=0.1;return [(item,0) for item in self.items.values()]
                with patch.object(runtime,'send',side_effect=send),patch.object(runtime,'group_exists',side_effect=lambda _:lingering or not killed[0]),patch.object(runtime.selectors,'DefaultSelector',Selector),patch.object(runtime.time,'sleep',side_effect=lambda delay:clock.__setitem__(0,clock[0]+delay)):
                    result=runtime.collect(child,root=root,deadline=100,cancelled=[True],clock=lambda:clock[0])
                self.assertTrue(result['cancelled'])
                if lingering:
                    self.assertEqual(signals,[]);self.assertEqual(result['failure'],'GROUP_OWNERSHIP_UNKNOWN')
                else:
                    self.assertEqual(signals[0][0],signal.SIGTERM)
                    kills=[at for sig,at in signals if sig==signal.SIGKILL];self.assertTrue(kills)
                    self.assertGreaterEqual(kills[0]-signals[0][1],15)
                self.assertLessEqual(clock[0],20.2)
                self.assertFalse(result['reaped']);self.assertEqual(result['group_absent'],not lingering)
    def test_owned_synthetic_output_overflow_is_bounded_and_cancelled_even_if_exit_zero(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary).resolve()
            for name in ('stdout','stderr'):runtime.exclusive(root/('controller.'+name))
            child=subprocess.Popen([l.PYTHON,'-I','-B','-c','import sys;sys.stdout.write("x"*4096)'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
            with patch.object(l,'MAX_OUTPUT',1024):result=runtime.collect(child,root=root,deadline=time_now()+3,cancelled=[False])
            self.assertTrue(result['cancelled']);self.assertLessEqual((root/'controller.stdout').stat().st_size,1024);self.assertTrue(result['group_absent']);self.assertEqual(result['reaped'],result['actual_exit']==0)


class PublicReaderDeadline(unittest.TestCase):
    def test_actual_source_open_crossing_deadline_never_reads_body(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as directory:
            root=Path(directory);(root/'package.json').write_bytes(b'fixed Source')
            clock=[599.9];real_open=os.open;real_fdopen=os.fdopen;reads=[];handles=[]
            def opened(path,flags,*args,**kwargs):
                self.assertTrue(flags&os.O_NONBLOCK);fd=real_open(path,flags,*args,**kwargs);clock[0]=601.0;return fd
            def fdopen(fd,*args,**kwargs):
                stream=real_fdopen(fd,*args,**kwargs);handles.append(stream)
                class Watched:
                    def __enter__(self):return self
                    def __exit__(self,*exc):return stream.__exit__(*exc)
                    def fileno(self):return stream.fileno()
                    def read(self,*args):reads.append(True);return stream.read(*args)
                return Watched()
            with patch.object(f,'ROOT',root),patch.object(l,'source_names',return_value=('package.json',)),patch.object(l.time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=fdopen):
                with self.assertRaises(p.ProtocolError):l.public_source_reader('package.json',deadline=600.0)
            self.assertEqual(reads,[]);self.assertTrue(handles[0].closed)


if __name__=='__main__':unittest.main(verbosity=2)
