"""Owned temp leases/marker + inert children only; no Owner baseline or runtime."""
from contextlib import ExitStack
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_parent_containment as c
import witness_parent_prepare as prepare
import witness_parent_preflight as preflight
import witness_root_platform as platform
import witness_launch as launch


spec=importlib.util.spec_from_file_location('spawn_preflight_data',Path(__file__).with_name('witness_parent_preflight.test.py'))
data=importlib.util.module_from_spec(spec);spec.loader.exec_module(data)


class SpawnCustody(unittest.TestCase):
    def setUp(self):
        self.effects=ExitStack();self.addCleanup(self.effects.close)
        self.root=Path(self.effects.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
        (self.root/'.tmp').mkdir(mode=0o700);self.attempt=self.root/'.tmp/w-0123456789abcdef'
        module=prepare.original.completion_module()
        for effect in (patch.object(prepare.f,'ROOT',self.root),patch.object(c.quarantine,'ROOT',self.root),
            patch.object(module.f.p,'ROOT',self.root),patch.object(module.f.p,'quarantine_module',return_value=c.quarantine),
            patch.object(prepare.original,'completion_module',return_value=module)):
            self.effects.enter_context(effect)
        self.deadline=time.monotonic()+30.0
        self.leases=prepare.acquire_leases(deadline=self.deadline);self.effects.callback(self.leases._close)
        disk,_,_=data.model(self.attempt)
        self.effects.enter_context(patch.object(preflight,'observe_disks',return_value=disk['storage']))
        self.context=c.begin_preparation(self.attempt,self.leases,deadline=self.deadline)
        self.effects.callback(lambda:self.context._marker.close_unknown() if not self.context._marker.closed else None)
    def child(self):
        child=subprocess.Popen([launch.PYTHON,'-I','-B','-c','import time;time.sleep(30)'],env=launch.clean_env(),
            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True,close_fds=True)
        def close():
            if child.poll() is None:child.kill()
            child.wait(timeout=3)
        self.effects.callback(close);return child
    def fast_child(self,code=0,*,group=None):
        options={'start_new_session':True} if group is None else {'process_group':group}
        child=subprocess.Popen([launch.PYTHON,'-I','-B','-c',f'import os;os._exit({code})'],
            env=launch.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,close_fds=True,**options)
        self.effects.callback(lambda:child.wait(timeout=3));time.sleep(.08);return child
    def interrupted_caller(self,module,call):
        from types import SimpleNamespace
        child=subprocess.Popen([launch.PYTHON,'-I','-B','-c','import os;os._exit(7)'],
            env=launch.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            start_new_session=True,close_fds=True)
        self.effects.callback(lambda:child.wait(timeout=3));time.sleep(.08)
        def interrupted_poll():
            self.assertEqual(child.wait(timeout=0),7)
            child.returncode=None # Model the waitpid->returncode-assignment interruption.
            raise KeyboardInterrupt('modeled interrupted poll after actual reap')
        factory=SimpleNamespace(Popen=lambda *args,**kwargs:child,DEVNULL=subprocess.DEVNULL,
            PIPE=subprocess.PIPE,TimeoutExpired=subprocess.TimeoutExpired)
        killpg=os.killpg;calls=[]
        def probe(pid,sig):calls.append(sig);self.assertEqual(sig,0);return killpg(pid,sig)
        with c.activated(self.context),patch.object(module,'subprocess',factory),\
          patch.object(child,'poll',side_effect=interrupted_poll),patch.object(c.os,'killpg',side_effect=probe),\
          self.assertRaises(c.p.ProtocolError):call()
        self.assertEqual(c.reap_state(child),'UNKNOWN')
        self.assertEqual(calls,[0]);self.assertTrue(child.stdout.closed and child.stderr.closed)
        self.assertEqual(self.context._marker.handles,[child]);self.assertTrue(self.context._closed)
        # A later ECHILD-derived0/cached poll never restores signal permission.
        child.poll();self.assertEqual(c.reap_state(child),'UNKNOWN')
        with self.assertRaises(c.p.ProtocolError):c._reap_attempt(child)
    def test_interrupted_reap_in_actual_git_caller_never_signals_or_claims_success(self):
        self.interrupted_caller(prepare,lambda:prepare._git('format',deadline=self.deadline))
    def test_interrupted_reap_in_actual_platform_caller_never_signals_or_claims_success(self):
        self.interrupted_caller(platform,lambda:platform.command('memory',deadline=self.deadline))
    def test_actual_fast_exit_and_nonzero_preserve_cached_wait_without_signal(self):
        getpgid=os.getpgid;killpg=os.killpg;missing=[];signals=[]
        def group(pid):
            try:return getpgid(pid)
            except ProcessLookupError:missing.append(pid);raise
        def probe(pid,sig):
            signals.append(sig);self.assertEqual(sig,0);return killpg(pid,sig)
        with c.activated(self.context),patch.object(c.os,'getpgid',side_effect=group),patch.object(c.os,'killpg',side_effect=probe):
            for code in (0,7):
                token=c.before_spawn();child=self.fast_child(code);c.track(child,admission=token)
                self.assertIs(token._child,child);self.assertEqual(child.wait(timeout=0),code)
                self.assertEqual(child.returncode,code);self.assertEqual(c.reap_state(child),'RETURNED')
        self.assertEqual(len(missing),2);self.assertEqual(signals,[0,0])
        self.assertEqual(len(self.context._marker.handles),2)
    def test_actual_surviving_group_after_reaped_leader_refuses_without_effect_signal(self):
        # Two DIRECT retained children share a test-only same-session group.
        # This is a negative group-presence model, not a Source spawn builder.
        leader=subprocess.Popen([launch.PYTHON,'-I','-B','-c','import sys;sys.stdin.buffer.read(1)'],
            env=launch.clean_env(),stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,process_group=0,close_fds=True)
        survivor=subprocess.Popen([launch.PYTHON,'-I','-B','-c','import time;time.sleep(30)'],
            env=launch.clean_env(),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,process_group=leader.pid,close_fds=True)
        def cleanup():
            if survivor.poll() is None:survivor.kill()
            survivor.wait(timeout=3);leader.stdin.close();leader.wait(timeout=3)
        self.effects.callback(cleanup);killpg=os.killpg;calls=[]
        def probe(pid,sig):calls.append(sig);self.assertEqual(sig,0);return killpg(pid,sig)
        with c.activated(self.context):
            token=c.before_spawn();leader.stdin.write(b'x');leader.stdin.flush();self.assertEqual(leader.wait(timeout=3),0)
            with patch.object(c.os,'killpg',side_effect=probe),self.assertRaises(c.p.ProtocolError):c.track(leader,admission=token)
        self.assertEqual(calls,[0]);self.assertEqual(self.context._marker.handles,[leader])
        self.assertTrue(self.context._closed);self.assertIsNone(survivor.poll())
    def test_fallback_reaped_child_still_requires_postguard_and_retains_on_expiry(self):
        with c.activated(self.context):
            token=c.before_spawn();child=self.fast_child()
            with patch.object(c.time,'monotonic',return_value=self.deadline+1),self.assertRaises(c.p.ProtocolError):
                c.track(child,admission=token)
        self.assertEqual(child.returncode,0);self.assertEqual(self.context._marker.handles,[child])
        self.assertTrue(self.context._closed)
    def test_missing_group_with_live_actual_handle_is_not_exit_authority(self):
        with c.activated(self.context):
            token=c.before_spawn();child=self.child()
            with patch.object(c.os,'getpgid',side_effect=ProcessLookupError),\
              patch.object(c.os,'killpg',side_effect=AssertionError('NO_GROUP_AUTHORITY')),self.assertRaises(c.p.ProtocolError):
                c.track(child,admission=token)
        self.assertIsNone(child.poll());self.assertEqual(self.context._marker.handles,[child])
        self.assertTrue(self.context._closed)
    def test_actual_child_retained_once_before_any_postguard(self):
        with c.activated(self.context):
            token=c.before_spawn(deadline=self.deadline-1.0);child=self.child()
            c.track(child,admission=token)
            self.assertIs(token._child,child);self.assertEqual(self.context._marker.handles,[child])
            self.assertEqual(token._deadline,self.deadline-1.0)
            with self.assertRaises(c.p.ProtocolError):c.track(child,admission=token)
            self.assertEqual(self.context._marker.handles,[child])
    def test_activation_tighter_window_cannot_be_extended_by_command_bound(self):
        with c.activated(self.context,deadline=self.deadline-10):
            token=c.before_spawn(deadline=self.deadline+10)
            self.assertEqual(token._deadline,self.deadline-10);c.abandon_spawn(token)
    def test_foreign_thread_token_refuses_before_handle_adoption(self):
        import threading
        with c.activated(self.context):
            token=c.before_spawn();errors=[]
            def other():
                try:c.track({'not':'an actual handle'},admission=token)
                except c.p.ProtocolError as error:errors.append(error.code)
            thread=threading.Thread(target=other);thread.start();thread.join(timeout=2)
            self.assertFalse(thread.is_alive());self.assertEqual(errors,['BINDING'])
            self.assertEqual(token._state,'READY');self.assertEqual(self.context._marker.handles,[])
            c.abandon_spawn(token)
    def test_expiry_after_actual_popen_keeps_child_and_poisoned_marker(self):
        with c.activated(self.context):
            token=c.before_spawn();child=self.child()
            with patch.object(c.time,'monotonic',return_value=self.deadline+1),self.assertRaises(c.p.ProtocolError):
                c.track(child,admission=token)
        self.assertEqual(self.context._marker.handles,[child]);self.assertIs(token._child,child)
        self.assertTrue(self.context._closed);self.assertTrue(self.context._marker._cleanup_invalid)
        self.assertTrue(c.quarantine.location(self.root).is_file())
        self.assertTrue(all(not handle.closed for handle in self.leases._handles))
    def test_activation_ended_after_issue_still_retains_actual_child_first(self):
        with c.activated(self.context):token=c.before_spawn()
        child=self.child()
        with self.assertRaises(c.p.ProtocolError):c.track(child,admission=token)
        self.assertEqual(self.context._marker.handles,[child]);self.assertTrue(self.context._closed)
    def test_closed_context_after_issue_still_retains_actual_child_first(self):
        with c.activated(self.context):
            token=c.before_spawn();object.__setattr__(self.context,'_closed',True);child=self.child()
            with self.assertRaises(c.p.ProtocolError):c.track(child,admission=token)
        self.assertEqual(self.context._marker.handles,[child])
    def test_abandon_is_once_terminal_and_never_closes_leases_or_marker(self):
        with c.activated(self.context):
            token=c.before_spawn();c.abandon_spawn(token)
            with self.assertRaises(c.p.ProtocolError):c.abandon_spawn(token)
            with self.assertRaises(c.p.ProtocolError):c.before_spawn()
        self.assertEqual(token._state,'ABANDONED');self.assertTrue(self.context._closed)
        self.assertFalse(self.context._marker.closed);self.assertTrue(all(not h.closed for h in self.leases._handles))
    def test_missing_foreign_or_constructed_tokens_fail_without_ledger_adoption(self):
        with c.activated(self.context):
            with self.assertRaises(c.p.ProtocolError):c.SpawnAdmission()
            for token in (None,{},True):
                with self.assertRaises(c.p.ProtocolError):c.track({'pid':12345},admission=token)
        self.assertEqual(self.context._marker.handles,[])
    def test_pre_effect_guard_has_no_source_git_or_platform_recursion(self):
        with c.activated(self.context),patch.object(prepare,'public_source',side_effect=AssertionError('NO_SOURCE')),\
          patch.object(prepare,'_git',side_effect=AssertionError('NO_GIT')),\
          patch.object(platform,'command',side_effect=AssertionError('NO_PLATFORM')):
            token=c.before_spawn();c.abandon_spawn(token)
    def test_git_popen_failure_abandons_exact_token(self):
        with c.activated(self.context),patch.object(prepare.subprocess,'Popen',side_effect=OSError('synthetic Popen failure')):
            with self.assertRaises(c.p.ProtocolError):prepare._git('format',deadline=self.deadline)
        self.assertTrue(self.context._closed);self.assertTrue(self.context._marker._cleanup_invalid)
    def test_platform_popen_failure_abandons_exact_token(self):
        with c.activated(self.context),patch.object(platform.subprocess,'Popen',side_effect=OSError('synthetic Popen failure')):
            with self.assertRaises(c.p.ProtocolError):platform.command('memory',deadline=self.deadline)
        self.assertTrue(self.context._closed);self.assertTrue(self.context._marker._cleanup_invalid)
    def test_no_active_context_preserves_ordinary_none_contract(self):
        self.assertIsNone(c.before_spawn());self.assertIsNone(c.track({'legacy':'not adopted'}))
        self.assertIsNone(c.abandon_spawn(None))


if __name__=='__main__':unittest.main(verbosity=2)
