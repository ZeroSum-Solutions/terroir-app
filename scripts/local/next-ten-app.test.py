#!/usr/bin/env python3
"""Source-only preview checks; synthetic local files and mocked processes."""
from contextlib import ExitStack
import errno
import importlib.util
import json
import os
from pathlib import Path
import signal
import tempfile
import unittest
from unittest.mock import Mock,patch

loader=importlib.util.spec_from_file_location('source_only_preview',Path(__file__).with_name('next-ten-app.py'))
a=importlib.util.module_from_spec(loader);loader.loader.exec_module(a)


class PreviewTargetTests(unittest.TestCase):
    def test_exact_provider_optin_and_duration(self):
        self.assertEqual(a.preview_arguments(['preview']),(600,False))
        self.assertEqual(a.preview_arguments(['preview','120','--jev-synthetic']),(120,True))
        for args in (['preview','120','--provider'],['preview','120','--jev-synthetic','extra']):
            with self.assertRaises(ValueError):a.preview_arguments(args)
        with patch.object(a.p,'validate') as validate:
            for duration in (0,29,1801):
                with self.assertRaises(ValueError):a.main(duration)
            validate.assert_not_called()

    def test_local_credentials_only_and_default_provider_disabled(self):
        status={'API_URL':a.p.API,'DB_URL':a.p.DB,'ANON_KEY':'SOURCE_ONLY_ANON','SERVICE_ROLE_KEY':'SOURCE_ONLY_SERVICE'}
        with patch.object(a.p,'private',return_value=json.dumps(status).encode()), \
             patch.dict(os.environ,{'PATH':'/SOURCE_ONLY','OPENROUTER_API_KEY':'NEVER_FORWARD'},clear=True), \
             patch.object(a,'enable_synthetic_jev') as jev:
            first=a.environment();second=a.environment()
        self.assertEqual(first['SUPABASE_SERVICE_ROLE_KEY'],'SOURCE_ONLY_SERVICE')
        self.assertEqual(first['NEXT_PUBLIC_SUPABASE_URL'],a.p.API)
        self.assertEqual(first['TERROIR_AGENT_MODEL'],'guided-demo')
        self.assertNotIn('OPENROUTER_API_KEY',first);self.assertNotIn('TYPESAFE_API_KEY',first)
        self.assertNotEqual(first['ACTIVE_RESTAURANT_COOKIE_SECRET'],second['ACTIVE_RESTAURANT_COOKIE_SECRET'])
        jev.assert_not_called()
        with patch.object(a.p,'private',return_value=json.dumps(dict(status,API_URL='https://foreign.invalid')).encode()):
            with self.assertRaises(ValueError):a.environment()

    def test_optional_lookup_stays_private_and_bounded(self):
        env={};helper={'TERROIR_SECRET_HELPER':'/tmp/terroir-fixture/bin/secret-helper'}  # changed: helper from the environment
        with patch.dict(a.os.environ,helper),patch.object(a.r,'command',return_value='SOURCE_ONLY_KEY\n') as command:a.enable_synthetic_jev(env)
        self.assertEqual(env,{'TYPESAFE_API_KEY':'SOURCE_ONLY_KEY'})
        self.assertEqual(command.call_args.kwargs['timeout'],20)
        self.assertEqual(command.call_args.args[0][0],helper['TERROIR_SECRET_HELPER'])
        for value in ('','bad token','x'*8193):
            with patch.dict(a.os.environ,helper),patch.object(a.r,'command',return_value=value),self.assertRaises(ValueError):a.enable_synthetic_jev({})
        with patch.dict(a.os.environ,{'TERROIR_SECRET_HELPER':''}),patch.object(a.r,'command') as command,self.assertRaises(ValueError):a.enable_synthetic_jev({})
        command.assert_not_called()

    def test_real_lsof_descriptor_lines_are_structural_but_other_fields_refuse(self):
        child=Mock(pid=424242)
        with patch.object(a.r,'command',return_value='p123\nf122\nn127.0.0.1:3130\n'), \
             patch.object(a.os,'getpgid',return_value=child.pid):self.assertEqual(a.listener(child),[123])
        for raw in ('p123\nf12u\nn127.0.0.1:3130\n','p123\nf\nn127.0.0.1:3130\n',
                    'p123\ncnode\nn127.0.0.1:3130\n','p123\nf122\nn*:3130\n'):
            with patch.object(a.r,'command',return_value=raw),patch.object(a.os,'getpgid',return_value=child.pid),self.assertRaises(ValueError):
                a.listener(child)
        with patch.object(a.r,'command',return_value='p123\nf122\nn127.0.0.1:3130\n'), \
             patch.object(a.os,'getpgid',return_value=999),self.assertRaises(ValueError):a.listener(child)

    def test_reusable_port_probe_retains_active_bind_denial(self):
        sock=Mock()
        with patch.object(a.socket,'socket') as factory:
            factory.return_value.__enter__.return_value=sock;a.port_free()
        self.assertEqual(sock.method_calls[0],unittest.mock.call.setsockopt(a.socket.SOL_SOCKET,a.socket.SO_REUSEADDR,1))
        self.assertEqual(sock.method_calls[1],unittest.mock.call.bind(('127.0.0.1',3130)))
        sock.bind.side_effect=OSError('SOURCE_ONLY_ACTIVE_LISTENER')
        with patch.object(a.socket,'socket') as factory:
            factory.return_value.__enter__.return_value=sock
            with self.assertRaises(OSError):a.port_free()

    def test_live_guard_uses_fresh_finite_sixty_second_deadline(self):
        guard=Mock()
        with patch.object(a.time,'monotonic',return_value=100.):a.live_guard(guard)
        guard.assert_called_once_with(deadline=160.)


class PreviewCustodyTests(unittest.TestCase):
    def child(self):
        child=Mock(pid=424242,returncode=None)
        def waited(*,timeout):child.returncode=-9;return -9
        child.wait.side_effect=waited
        return child

    def test_both_signals_precede_one_final_wait_and_no_poll(self):
        child=self.child();events=[]
        wait=child.wait.side_effect
        def waited(**kwargs):events.append('wait');return wait(**kwargs)
        child.wait.side_effect=waited
        def signal_group(pid,sig):
            events.append(sig)
            if sig==0:raise ProcessLookupError
        with patch.object(a.os,'killpg',side_effect=signal_group),patch.object(a.time,'sleep'):
            result=a.close_owned_group(child)
        self.assertEqual(events,[signal.SIGTERM,signal.SIGKILL,'wait',0])
        child.wait.assert_called_once();child.poll.assert_not_called();self.assertTrue(result['group_absent'])

    def test_returned_or_unknown_wait_never_restores_numeric_authority(self):
        child=self.child();child.returncode=0
        with patch.object(a.os,'killpg') as kill,self.assertRaises(a.cap.UnsafeCleanup):a.close_owned_group(child)
        kill.assert_not_called()
        child=self.child();child.wait.side_effect=KeyboardInterrupt('SOURCE_ONLY_WAIT_UNKNOWN')
        with patch.object(a.os,'killpg') as kill,patch.object(a.time,'sleep'),self.assertRaises(a.cap.UnsafeCleanup):
            a.close_owned_group(child)
        self.assertEqual([call.args[1] for call in kill.call_args_list],[signal.SIGTERM,signal.SIGKILL])
        child.wait.assert_called_once()

    def test_post_wait_retries_observe_only_and_never_signal_again(self):
        child=self.child()
        with patch.object(a.os,'killpg') as kill,patch.object(a.time,'sleep'), \
             patch.object(a.cap,'group_absent',side_effect=[False,False,True]) as absent:
            self.assertTrue(a.close_owned_group(child)['group_absent'])
        child.wait.assert_called_once();self.assertEqual(absent.call_count,3)
        self.assertEqual([call.args[1] for call in kill.call_args_list],[signal.SIGTERM,signal.SIGKILL])

    def test_sigkill_eperm_requires_returned_wait_and_observed_absence(self):
        child=self.child();events=[]
        def waited(*,timeout):
            events.append('wait');child.returncode=-15;return -15
        child.wait.side_effect=waited
        def signal_group(pid,sig):
            events.append(sig)
            if sig==signal.SIGKILL:raise PermissionError(errno.EPERM,'SOURCE_ONLY_EPERM')
            if sig==0:raise ProcessLookupError
        with patch.object(a.os,'killpg',side_effect=signal_group),patch.object(a.time,'sleep'):
            result=a.close_owned_group(child)
        self.assertEqual(events,[signal.SIGTERM,signal.SIGKILL,'wait',0])
        self.assertEqual(result['actual_wait_exit'],-15);self.assertTrue(result['group_absent'])
        self.assertEqual(result['signal_observations'],[{'signal':9,'result':'PermissionError','errno':errno.EPERM}])
        child.wait.assert_called_once_with(timeout=5);child.poll.assert_not_called()

    def test_term_eperm_and_other_signal_errors_remain_fatal(self):
        for failing_signal,error in ((signal.SIGTERM,PermissionError(errno.EPERM,'SOURCE_ONLY_TERM')),
            (signal.SIGKILL,PermissionError(errno.EACCES,'SOURCE_ONLY_NOT_EPERM')),
            (signal.SIGKILL,OSError(errno.EIO,'SOURCE_ONLY_IO'))):
            with self.subTest(signal=failing_signal,error=type(error).__name__):
                child=self.child()
                def signal_group(pid,sig):
                    if sig==failing_signal:raise error
                with patch.object(a.os,'killpg',side_effect=signal_group) as kill,patch.object(a.time,'sleep'), \
                     patch.object(a.cap,'group_absent') as absent,self.assertRaises(type(error)):
                    a.close_owned_group(child)
                child.wait.assert_not_called();absent.assert_not_called()
                self.assertEqual([call.args[1] for call in kill.call_args_list],
                    [signal.SIGTERM] if failing_signal==signal.SIGTERM else [signal.SIGTERM,signal.SIGKILL])

    def test_sigkill_eperm_does_not_recover_unknown_or_timed_out_wait(self):
        for error in (KeyboardInterrupt('SOURCE_ONLY_UNKNOWN'),a.subprocess.TimeoutExpired('SOURCE_ONLY',5)):
            with self.subTest(error=type(error).__name__):
                child=self.child();child.wait.side_effect=error
                def signal_group(pid,sig):
                    if sig==signal.SIGKILL:raise PermissionError(errno.EPERM,'SOURCE_ONLY_EPERM')
                with patch.object(a.os,'killpg',side_effect=signal_group) as kill,patch.object(a.time,'sleep'), \
                     patch.object(a.cap,'group_absent') as absent,self.assertRaises(a.cap.UnsafeCleanup):
                    a.close_owned_group(child)
                child.wait.assert_called_once_with(timeout=5);absent.assert_not_called()
                self.assertEqual([call.args[1] for call in kill.call_args_list],[signal.SIGTERM,signal.SIGKILL])

    def test_sigkill_eperm_and_returned_wait_do_not_prove_group_absence(self):
        child=self.child()
        def signal_group(pid,sig):
            if sig==signal.SIGKILL:raise PermissionError(errno.EPERM,'SOURCE_ONLY_EPERM')
        with patch.object(a.os,'killpg',side_effect=signal_group) as kill,patch.object(a.time,'sleep'), \
             patch.object(a.cap,'group_absent',return_value=False) as absent,self.assertRaises(a.cap.UnsafeCleanup):
            a.close_owned_group(child)
        child.wait.assert_called_once_with(timeout=5);self.assertEqual(absent.call_count,10)
        self.assertEqual([call.args[1] for call in kill.call_args_list],[signal.SIGTERM,signal.SIGKILL])

    def test_signal_flag_during_live_retires_via_known_cleanup_and_private_creation(self):
        child=self.child();handlers={};events=[]
        def sethandler(sig,value):handlers[sig]=value
        def report(*args):events.append('LIVE');handlers[signal.SIGTERM](signal.SIGTERM,None)
        with tempfile.TemporaryDirectory() as folder,ExitStack() as stack:
            attempt=Path(folder).resolve()
            for owner,key,value in ((a.signal,'getsignal',Mock(return_value='PRIOR')),
                (a.signal,'signal',sethandler),(a.subprocess,'Popen',Mock(return_value=child)),
                (a.os,'getpgid',Mock(return_value=child.pid)),(a,'ready',Mock(return_value={'GET_login_status':200})),
                (a,'listener',Mock(return_value=[child.pid])),(a.time,'sleep',Mock()),
                (a,'close_owned_group',Mock(return_value={'group_absent':True,'actual_wait_exit':-9}))):
                stack.enter_context(patch.object(owner,key,value))
            result=a.run_owned_preview(['SOURCE_ONLY'],cwd=attempt,env={'PRIVATE_KEY':'NEVER_EMIT'},duration=30,
                report=report,before_stop=lambda value:events.append('STOP_MARKER') or a.close_owned_group(value),attempt=attempt)
            creation=(attempt/'creation.json').read_bytes()
            self.assertNotIn(b'NEVER_EMIT',creation)
        self.assertEqual(events,['LIVE','STOP_MARKER']);self.assertEqual(result['received_signals'],[signal.SIGTERM])
        child.poll.assert_not_called();self.assertEqual(set(handlers.values()),{'PRIOR'})

    def test_stop_marker_failure_cannot_leave_live_admission_during_group_cleanup(self):
        events=[];child=self.child()
        def mark():events.append('MARKER_FAILED');raise OSError('SOURCE_ONLY_MARKER_FAILURE')
        with patch.object(a,'close_owned_group',side_effect=lambda _:events.append('GROUP_CLEANUP')):
            with self.assertRaises(OSError):a.stop_preview(child,revoke=lambda:events.append('LIVE_REVOKED'),mark=mark)
        self.assertEqual(events,['LIVE_REVOKED','MARKER_FAILED','GROUP_CLEANUP'])
        with patch.object(a,'close_owned_group') as close,self.assertRaises(OSError):
            a.stop_preview(child,revoke=Mock(side_effect=OSError('UNLOCK_UNKNOWN')),mark=Mock())
        close.assert_not_called()

    def test_readiness_disallows_redirect_before_second_request(self):
        self.assertIsNone(a.NoRedirect().redirect_request(None,None,302,'moved',{},'https://foreign.invalid'))


if __name__=='__main__':unittest.main()
