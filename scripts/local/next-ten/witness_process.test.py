"""Pure/fake-child process tests. Never launches a native or database binary."""
from contextlib import ExitStack
import copy
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import threading
import unittest
from unittest.mock import Mock, patch
import witness_process as m
import witness_protocol as p
from witness_test_fixtures import BINDING

FAKE = r'''
import json,os,subprocess,sys,time
fd=int(sys.argv[1]);mode=sys.argv[2];json.load(sys.stdin)
code="import sys,time;sys.stdout.write('synthetic stdout');sys.stderr.write('synthetic stderr');sys.exit(17)" if mode=='child17' else "import sys,time;sys.stdout.write('x'*256 if "+repr(mode)+"=='overflow' else 'synthetic stdout');sys.stderr.write('synthetic stderr');time.sleep(.3 if "+repr(mode)+"=='timeout' else 0)"
child=subprocess.Popen([sys.executable,'-I','-c',code],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
if len(sys.argv)>3:
 with os.fdopen(os.open(sys.argv[3],os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as facts:json.dump({'worker_pid':os.getpid(),'worker_pgid':os.getpgrp(),'child_pid':child.pid,'child_pgid':os.getpgid(child.pid),'uid':os.getuid()},facts)
def frame(value):os.write(fd,(json.dumps(value)+'\n').encode())
frame({'event':'started','pid':child.pid,'pgid':os.getpgrp()})
out,err=child.communicate();os.write(1,out);os.write(2,err)
frame({'event':'finished','exit':True if mode=='bool' else child.returncode})
sys.exit(9 if mode=='worker9' else 0)
'''


class Process(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir="/private/tmp");self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.fake=self.base/'fake_worker.py';self.fake.write_text(FAKE)
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(m.f,'ROOT',self.base))
        self.value=m.request(binding=BINDING,root=self.root,mode='native',phase_id='FOUNDATION123',source_hashes={'scripts/local/next-ten/witness_process.py':'a'*64})
        self.plan=m.Plan(('fixed-reviewed-native',),{'HOME':'synthetic'},None,5,self.base,'not-executed','a'*64)
        self.stack.enter_context(patch.object(m,'compile_request',return_value=self.plan))
        self.spawned=[];self.facts=self.base/'facts.json';self.cancel_ready=None

    def proxy(self, mode, cancel=False):
        def start(argv,**kwargs):
            from witness_launch import PYTHON
            self.assertEqual(argv[:3],(PYTHON,'-I','-B'))
            self.assertEqual(argv[3:5],(str(Path(m.__file__)),'--worker'))
            self.assertEqual(kwargs['pass_fds'],(int(argv[-1]),));self.assertTrue(kwargs['start_new_session'])
            self.assertEqual(set(kwargs['env']),{'HOME','PATH','LANG','LC_ALL'})
            self.assertEqual(kwargs['cwd'],self.base)
            child=subprocess.Popen([sys.executable,'-I',str(self.fake),argv[-1],mode,str(self.facts)],**kwargs)
            self.spawned.append(child);self.addCleanup(child.wait,timeout=3)
            if cancel:
                def cancel_when_child_exists():
                    deadline=time.monotonic()+1
                    while time.monotonic()<deadline:
                        if self.facts.exists():
                            try:observed=json.loads(self.facts.read_bytes())
                            except ValueError:time.sleep(.005);continue
                            if observed['worker_pid']==child.pid and observed['child_pgid']==child.pid:
                                self.cancel_ready=observed;os.kill(os.getpid(),signal.SIGINT)
                            return
                        time.sleep(.005)
                watcher=threading.Thread(target=cancel_when_child_exists);watcher.start();self.addCleanup(watcher.join,timeout=2)
            return child
        return start

    def run_fake(self, mode, cancel=False):
        return m.execute(self.value,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=time.monotonic()+(.15 if mode=='timeout' else 10),ledger_sha256=lambda:p.digest(b'actual synthetic ledger'),popen=self.proxy(mode,cancel))

    def test_actual_separate_worker_and_child_waits_control_artifacts_and_group_absence(self):
        value,ref=self.run_fake('ok')
        self.assertEqual(value['worker_exit'],0);self.assertEqual(value['child_exit'],0);self.assertTrue(value['reaped'])
        self.assertEqual(value['worker_pid'],value['worker_pgid']);self.assertEqual(value['child_pgid'],value['worker_pid'])
        self.assertNotEqual(value['child_pid'],value['worker_pid']);self.assertFalse(value['timed_out']);self.assertFalse(value['cancelled'])
        read=lambda r:p.read_ref(r,root=self.root,limit=p.MAX_BYTES)
        self.assertEqual(p.decode(read(ref),'CommandReceipt'),value)
        observation=p.decode(read(value['observation']),'CommandObservation')
        self.assertEqual(observation['worker_exit'],0);self.assertTrue(observation['group_absent'])
        frames=[json.loads(line) for line in read(observation['control']).splitlines()]
        self.assertEqual(frames[0]['pid'],value['child_pid']);self.assertEqual(frames[1]['exit'],0)
        self.assertEqual(read(value['stdout']),b'synthetic stdout');self.assertEqual(read(value['stderr']),b'synthetic stderr')
        self.assertEqual((self.root/'phase-FOUNDATION123.stdout').stat().st_mode&0o777,0o600)

    def test_observation_is_retained_before_ledger_failure_and_trusted_parent_receives_it(self):
        seen=[]
        def observed(value,reference):
            self.assertTrue(p.read_ref(reference,root=self.root,limit=p.MAX_BYTES));seen.append((value,reference))
        def broken_ledger():raise OSError('synthetic ledger unavailable')
        with self.assertRaises(OSError):m.execute(self.value,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=time.monotonic()+10,ledger_sha256=broken_ledger,popen=self.proxy('ok'),on_observed=observed)
        self.assertEqual(len(seen),1);self.assertTrue(seen[0][0]['group_absent']);self.assertEqual(seen[0][0]['worker_exit'],0)
        self.assertFalse((self.root/p.ARTIFACT_NAMES['phase:FOUNDATION123:receipt.json']).exists())

    def test_dead_controller_refuses_worker_spawn_and_preserves_cancellation(self):
        spawn=Mock(side_effect=AssertionError('must not spawn'))
        value,_ref=m.execute(self.value,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=time.monotonic()+10,ledger_sha256=p.digest(b''),popen=spawn,owner_alive=lambda:False)
        spawn.assert_not_called();self.assertTrue(value['cancelled']);self.assertFalse(value['reaped'])

    def test_worker_absolute_attempt_deadline_bounds_silent_real_fake_client(self):
        read,write=os.pipe();children=[]
        def proxy(argv,**kwargs):
            self.assertEqual(argv,self.plan.argv);self.assertFalse(kwargs['start_new_session'])
            child=subprocess.Popen([sys.executable,'-I','-c','import time;time.sleep(30)'],**kwargs);children.append(child);return child
        started=time.monotonic()
        try:
            with patch.object(m,'_binary'),self.assertRaises(p.ProtocolError):m.worker(self.value,write,attempt_deadline=started+.05,popen=proxy)
        finally:os.close(write)
        with os.fdopen(read,'rb') as stream:frames=[json.loads(line) for line in stream]
        self.assertEqual(len(children),1);self.assertIsNotNone(children[0].returncode);self.assertLess(time.monotonic()-started,3)
        self.assertEqual(frames[0]['pid'],children[0].pid);self.assertEqual(frames[-1]['exit'],children[0].returncode)

    def test_worker_zero_does_not_invent_child_zero(self):
        value,_ref=self.run_fake('child17');self.assertEqual(value['worker_exit'],0);self.assertEqual(value['child_exit'],17)

    def test_child_zero_does_not_invent_worker_zero(self):
        value,_ref=self.run_fake('worker9');self.assertEqual(value['worker_exit'],9);self.assertEqual(value['child_exit'],0)

    def test_boolean_child_exit_cannot_enter_receipt(self):
        value,_ref=self.run_fake('bool');self.assertIsNone(value['child_exit']);self.assertEqual(value['worker_exit'],0)

    def test_timeout_reaps_only_created_fake_group_and_retains_failure(self):
        with patch.object(m.os,'killpg',wraps=os.killpg) as killed:
            value,_ref=self.run_fake('timeout')
        self.assertTrue(value['timed_out']);self.assertIsNone(value['child_exit'])
        self.assertTrue(value['reaped']);self.assertIsNotNone(value['worker_exit'])
        self.assertTrue(killed.call_args_list)
        self.assertEqual({call.args[0] for call in killed.call_args_list},{self.spawned[0].pid})

    def test_cancellation_is_retained_and_signal_handlers_restored(self):
        before={sig:signal.getsignal(sig) for sig in m.SIGNALS}
        value,_ref=self.run_fake('timeout',True)
        self.assertTrue(value['cancelled']);self.assertIsNone(value['child_exit']);self.assertTrue(value['reaped'])
        self.assertEqual(self.cancel_ready['uid'],os.getuid());self.assertEqual(self.cancel_ready['worker_pgid'],self.spawned[0].pid)
        self.assertEqual({sig:signal.getsignal(sig) for sig in m.SIGNALS},before)

    def test_output_limit_blocks_confirmation_and_preserves_bounded_artifacts(self):
        with patch.object(m,'STREAM_LIMIT',64):value,_ref=self.run_fake('overflow')
        self.assertIsNone(value['child_exit']);self.assertTrue(value['reaped'])
        self.assertLessEqual(len(p.read_ref(value['stdout'],root=self.root,limit=p.MAX_BYTES)),64)

    def test_scoped_worker_cancellation_restores_active_outer_handler(self):
        import witness_runtime as runtime
        with runtime.Cancellation() as cancellation:
            value,_=self.run_fake('timeout',True)
            self.assertTrue(value['cancelled']);self.assertTrue(value['reaped'])
            with self.assertRaises(runtime.ControlledStop):os.kill(os.getpid(),signal.SIGHUP)
            self.assertEqual(cancellation.received,[signal.SIGHUP])

    def test_cleanup_policy_targets_only_the_created_group_and_waits_before_absence(self):
        child=Mock(pid=12345,returncode=None);child.poll.return_value=None
        with patch.object(m,'_group_absent',side_effect=[False,False,True]) as absent,patch.object(m.os,'killpg') as kill:
            self.assertTrue(m.reap(child))
        kill.assert_called_once_with(12345,signal.SIGTERM);child.poll.assert_called()
        self.assertEqual({call.args[0] for call in absent.call_args_list},{12345})

    def test_cleanup_permission_denial_cannot_claim_reaped(self):
        with patch.object(m,'_group_absent',side_effect=PermissionError('synthetic denied')):
            value,_=self.run_fake('ok')
        self.assertFalse(value['reaped']);self.assertEqual(value['child_exit'],0)

    def test_expired_attempt_does_not_spawn_or_touch_artifacts(self):
        spawn=Mock()
        with self.assertRaises(p.ProtocolError):m.execute(self.value,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=0,ledger_sha256='a'*64,popen=spawn)
        spawn.assert_not_called();self.assertEqual(list(self.root.iterdir()),[])

    def test_spawn_failure_never_adopts_or_reaps_any_other_process(self):
        with patch.object(m,'reap') as reap:
            value,_ref=m.execute(self.value,root=self.root,prefix='phase:FOUNDATION123',attempt_deadline=time.monotonic()+10,ledger_sha256=p.digest(b''),popen=Mock(side_effect=OSError('synthetic spawn refusal')))
        reap.assert_not_called();self.assertIsNone(value['worker_exit']);self.assertIsNone(value['child_exit']);self.assertFalse(value['reaped'])

    def test_native_compile_checks_actual_policy_again_before_popen(self):
        import witness_egress as e
        self.stack.close()  # Release only these explicit test patches.
        with patch.object(m.f,'ROOT',self.base):
            binding={**BINDING,'manifest_sha256':m.f.MANIFEST_SHA256}
            names=set((*m.SOURCE_FILES,*m.p.SOURCE_FILES,*m.f.SOURCE_FILES,*m.e.SOURCE_FILES,*m.c.SOURCE_FILES))
            raw=b'synthetic source bytes';hashes={name:p.digest(raw) for name in names}
            request=m.request(binding=binding,root=self.root,mode='native',phase_id='FOUNDATION123',source_hashes=hashes)
            bound={'profile_sha256':binding['profile_sha256']}
            with patch.object(m.f,'validate_source',return_value=bound):
                with self.assertRaises(p.ProtocolError):m.compile_request(request,reader=lambda _:raw)
                p.write_new(self.root,'native-egress',e.policy(self.root))
                plan=m.compile_request(request,reader=lambda _:raw)
                self.assertEqual(plan.argv,e.native_argv(self.root))
                (self.root/'native-network.sb').write_bytes(b'(allow default)')
                with self.assertRaises(p.ProtocolError):m.compile_request(request,reader=lambda _:raw)

    def test_request_rejects_arbitrary_command_sql_env_foreign_target_before_reader(self):
        for key,data in (('argv',['evil']),('sql','DROP DATABASE'),('env',{'TOKEN':'secret'}),('mode','generic'),('root','//foreign/path')):
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):m.validate_request({**self.value,key:data})
        for target in ('1;DROP DATABASE',True,'postgresql://foreign'):
            with self.assertRaises(p.ProtocolError):m.validate_request({**self.value,'mode':'catalog','target':target})

    def test_source_reader_rejects_hidden_private_absolute_and_unknown_paths_before_io(self):
        with patch.object(Path,'lstat',side_effect=AssertionError('not permitted IO')):
            for name in ('.tmp/status.json','scripts/../private.py','/foreign/private.py','scripts/local/status.json'):
                with self.subTest(name=name),self.assertRaises(p.ProtocolError):m.source_reader(name)


class ReapedWorkerSafety(unittest.TestCase):
    def test_returned_wait_poll_or_uncertain_wait_never_signals_reused_group(self):
        for returned in (0,17,-15):
            child=Mock(pid=12345,returncode=returned);child.poll.return_value=returned
            with self.subTest(returned=returned),patch.object(m,'_group_absent',return_value=False),patch.object(m.os,'killpg') as killed:
                self.assertFalse(m.reap(child));killed.assert_not_called()
        child=Mock(pid=12345,returncode=None);child.poll.return_value=0
        with patch.object(m,'_group_absent',return_value=False),patch.object(m.os,'killpg') as killed:
            self.assertFalse(m.reap(child));killed.assert_not_called()
        child.poll.return_value=None
        with patch.object(m,'_group_absent',return_value=False),patch.object(m.os,'killpg') as killed:
            self.assertFalse(m.reap(child,signal_ended=True));killed.assert_not_called()

    def test_reaped_same_handle_plus_absence_is_positive_without_signal(self):
        child=Mock(pid=12345,returncode=0);child.poll.return_value=0
        with patch.object(m,'_group_absent',return_value=True),patch.object(m.os,'killpg') as killed:
            self.assertTrue(m.reap(child,signal_ended=True));killed.assert_not_called()

    def test_running_leader_can_term_but_returned_poll_blocks_further_kill(self):
        child=Mock(pid=12345,returncode=None);child.poll.side_effect=[None,0]
        with patch.object(m,'_group_absent',return_value=False),patch.object(m.os,'killpg') as killed:
            self.assertFalse(m.reap(child,clock=lambda:1.0))
        killed.assert_called_once_with(12345,signal.SIGTERM)


if __name__=='__main__':unittest.main()
