"""Fixed dispatcher tests: real owned pipe, modeled external Popen/group IO."""
import errno
import inspect
import os
from pathlib import Path
import time
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import process


class FixedPostflightProcess(unittest.TestCase):
    def setUp(self):
        self.transport=process._transport()
        self.deadline=time.monotonic()+30.0
        self.cwd=Path(process.__file__).resolve().parents[3]
        self.env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin'}
        self.child=Mock(pid=999999,returncode=0,poll=Mock(return_value=0),
                        communicate=Mock(return_value=('modeled output','')))

    def prepared(self):
        return self.transport.prepare('T0','a'*32,self.deadline)

    def test_fixed_argv_single_inherited_slot_and_consumption_metadata(self):
        with self.prepared() as prepared,patch.object(process.subprocess,'Popen',return_value=self.child)as spawn,\
                patch.object(process.os,'killpg',side_effect=ProcessLookupError):
            frame_sha=prepared.sha256
            result=process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertFalse(prepared._open)
            self.assertEqual(spawn.call_args.args[0],['python3','-B','scripts/local/next-ten-run.py','verify'])
            options=spawn.call_args.kwargs
            self.assertEqual(options['pass_fds'],(198,));self.assertTrue(options['close_fds'])
            self.assertEqual(options['stdin'],process.subprocess.DEVNULL)
            self.assertEqual(options['env'],{**self.env,self.transport.ENV_KEY:self.transport.ENV_VALUE})
            self.assertEqual(result[:3],(0,'modeled output',''))
            self.assertEqual(result[3]['frame_sha256'],frame_sha)
            self.assertEqual(result[3]['deadline'],self.deadline)
            self.assertTrue(result[3]['actual_wait_returned'])
            self.assertTrue(result[3]['group_absence_observed'])
        self.assertNotIn(self.transport.ENV_KEY,self.env)

    def test_ordinary_runner_preserves_three_tuple_and_no_fd_options(self):
        with patch.object(process.subprocess,'Popen',return_value=self.child)as spawn,\
                patch.object(process.os,'killpg',side_effect=ProcessLookupError):
            result=process.bounded(['fixed-test-command'],cwd=self.cwd,env=self.env,timeout=2)
        self.assertEqual(result,(0,'modeled output',''))
        self.assertNotIn('pass_fds',spawn.call_args.kwargs)
        self.assertNotIn('pass_fds',inspect.signature(process.bounded).parameters)

    def test_spawn_failure_closes_only_the_owned_pipe(self):
        with self.prepared() as prepared,patch.object(process.subprocess,'Popen',side_effect=OSError('modeled spawn')):
            with self.assertRaises(OSError)as failure:
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertFalse(prepared._open)
            self.assertFalse(failure.exception.postflight_observation['actual_wait_returned'])
            with self.assertRaises(OSError)as closed:os.fstat(198)
            self.assertEqual(closed.exception.errno,errno.EBADF)

    def test_expired_input_refuses_without_spawn_and_caller_closes(self):
        with self.prepared() as prepared,patch.object(time,'monotonic',return_value=self.deadline),\
                patch.object(process.subprocess,'Popen')as spawn:
            with self.assertRaises(ValueError):
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertTrue(prepared._open)
            spawn.assert_not_called()
        self.assertFalse(prepared._open)

    def test_wrong_cwd_or_existing_literal_refuses_before_spawn(self):
        for cwd,env in ((Path('/foreign'),self.env),(self.cwd,{**self.env,self.transport.ENV_KEY:'postflight-v1'})):
            with self.subTest(cwd=cwd,env=env),self.prepared()as prepared,\
                    patch.object(process.subprocess,'Popen')as spawn:
                with self.assertRaises(ValueError):
                    process.postflight_verify(prepared,cwd=cwd,env=env,deadline=self.deadline)
                spawn.assert_not_called();self.assertTrue(prepared._open)

    def test_changed_frame_bound_refuses_without_spawning(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen')as spawn:
            value=dict(prepared.value);value['deadline']+=1.0
            prepared.frame=self.transport.canonical(value)
            with self.assertRaises(ValueError):
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            spawn.assert_not_called()

    def test_close_failure_after_spawn_keeps_child_cleanup_and_never_signals_after_wait(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',return_value=self.child),\
                patch.object(process.os,'killpg',side_effect=ProcessLookupError)as probe:
            actual_close=prepared.close
            def close_once():
                if prepared._open:
                    actual_close()
                    raise OSError('modeled close report after kernel close')
            with patch.object(prepared,'close',side_effect=close_once):
                with self.assertRaises(OSError)as failure:
                    process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertEqual(failure.exception.postflight_observation['child_pid'],self.child.pid)
            self.assertFalse(prepared._open)
            self.assertTrue(all(c.args==(self.child.pid,0)for c in probe.call_args_list))

    def test_frame_nonce_mutation_is_rejected_against_preloaded_bytes(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen')as spawn:
            value=dict(prepared.value);value['nonce']='b'*32
            prepared.frame=self.transport.canonical(value)
            with self.assertRaises(ValueError):
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            spawn.assert_not_called()

    def test_tracking_precedes_close_even_when_close_reports_failure(self):
        events=[]
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',return_value=self.child),\
                patch.object(process.os,'killpg',side_effect=ProcessLookupError),\
                patch.dict(sys.modules,{'witness_parent_containment':SimpleNamespace(
                    before_spawn=lambda **_:None,track=lambda child,**_:events.append('track'))}):
            actual_close=prepared.close
            def close_once():
                if prepared._open:
                    events.append('close');actual_close();raise OSError('modeled close')
            with patch.object(prepared,'close',side_effect=close_once):
                with self.assertRaises(OSError):
                    process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
        self.assertEqual(events,['track','close'])

    def test_token_admission_immediately_precedes_spawn_and_is_retained_before_close(self):
        events=[];token=object()
        def before_spawn(*,deadline):
            self.assertLessEqual(deadline,self.deadline);events.append('admit');return token
        def spawn(*args,**kwargs):events.append('spawn');return self.child
        def track(child,*,admission):
            self.assertIs(child,self.child);self.assertIs(admission,token);events.append('track')
        owner=SimpleNamespace(before_spawn=before_spawn,track=track,abandon_spawn=Mock())
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',side_effect=spawn),\
                patch.object(process.os,'killpg',side_effect=ProcessLookupError),\
                patch.dict(sys.modules,{'witness_parent_containment':owner}):
            actual_close=prepared.close
            def close():
                if prepared._open:events.append('close')
                actual_close()
            with patch.object(prepared,'close',side_effect=close):
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
        self.assertEqual(events,['admit','spawn','track','close']);owner.abandon_spawn.assert_not_called()

    def test_failed_popen_abandons_issued_token_once(self):
        token=object();owner=SimpleNamespace(before_spawn=Mock(return_value=token),
            track=Mock(),abandon_spawn=Mock())
        with patch.dict(sys.modules,{'witness_parent_containment':owner}),\
                patch.object(process.subprocess,'Popen',side_effect=OSError('modeled spawn')):
            with self.assertRaises(OSError):
                process.bounded(['fixed-test-command'],cwd=self.cwd,env=self.env,timeout=2,deadline=self.deadline)
        owner.abandon_spawn.assert_called_once_with(token);owner.track.assert_not_called()

    def test_pre_spawn_refusal_never_starts_or_abandons_an_unissued_token(self):
        owner=SimpleNamespace(before_spawn=Mock(side_effect=RuntimeError('modeled custody loss')),
            track=Mock(),abandon_spawn=Mock())
        with patch.dict(sys.modules,{'witness_parent_containment':owner}),\
                patch.object(process.subprocess,'Popen')as spawn:
            with self.assertRaises(RuntimeError):
                process.bounded(['fixed-test-command'],cwd=self.cwd,env=self.env,timeout=2,deadline=self.deadline)
        spawn.assert_not_called();owner.track.assert_not_called();owner.abandon_spawn.assert_not_called()

    def test_cleanup_returned_wait_fact_survives_tracking_refusal(self):
        owner=SimpleNamespace(before_spawn=Mock(return_value=object()),
            track=Mock(side_effect=RuntimeError('modeled postspawn loss')),abandon_spawn=Mock())
        self.child.returncode=None
        def cleanup(child):child.returncode=7;raise RuntimeError('modeled unknown group after wait')
        with self.prepared()as prepared,patch.dict(sys.modules,{'witness_parent_containment':owner}),\
                patch.object(process.subprocess,'Popen',return_value=self.child),patch.object(process,'reap',side_effect=cleanup):
            with self.assertRaises(RuntimeError)as failure:
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
        observation=failure.exception.postflight_observation
        self.assertTrue(observation['actual_wait_returned']);self.assertEqual(observation['actual_exit'],7)
        self.assertNotIn('group_absence_observed',observation);owner.abandon_spawn.assert_not_called()
    def test_unknown_tracker_cached_zero_is_never_recorded_as_actual_wait(self):
        owner=SimpleNamespace(before_spawn=Mock(return_value=object()),
            track=Mock(side_effect=KeyboardInterrupt('modeled waitpid interruption')),
            abandon_spawn=Mock(),reap_state=Mock(return_value='UNKNOWN'))
        self.child.returncode=0 # A later CPython ECHILD cache is not evidence.
        with self.prepared()as prepared,patch.dict(sys.modules,{'witness_parent_containment':owner}),\
                patch.object(process.subprocess,'Popen',return_value=self.child),\
                patch.object(process.os,'killpg',side_effect=AssertionError('unknown must not signal')):
            with self.assertRaises(KeyboardInterrupt)as failure:
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
        observation=failure.exception.postflight_observation
        self.assertFalse(observation['actual_wait_returned']);self.assertTrue(observation['wait_unknown'])
        self.assertNotIn('actual_exit',observation);self.assertNotIn('group_absence_observed',observation)
        self.child.poll.assert_not_called();owner.abandon_spawn.assert_not_called()

    def test_interrupted_communicate_cached_zero_is_never_an_actual_wait_fact(self):
        self.child.returncode=None
        def interrupted(**_kwargs):
            self.child.returncode=0 # Model waitpid reaping before asynchronous interruption.
            raise KeyboardInterrupt('modeled communicate waitpid interruption')
        self.child.communicate.side_effect=interrupted
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',return_value=self.child),\
                patch.object(process.os,'killpg',side_effect=AssertionError('ambiguous wait must not signal')):
            with self.assertRaises(KeyboardInterrupt)as failure:
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
        observation=failure.exception.postflight_observation
        self.assertFalse(observation['actual_wait_returned']);self.assertTrue(observation['wait_unknown'])
        self.assertNotIn('actual_exit',observation);self.assertNotIn('group_absence_observed',observation)
        self.child.poll.assert_not_called();self.child.communicate.assert_called_once()

    def test_spawn_and_final_close_failures_both_survive_with_metadata(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',side_effect=OSError('modeled spawn')):
            actual_close=prepared.close
            def close_once():
                if prepared._open:
                    actual_close();raise OSError('modeled close')
            with patch.object(prepared,'close',side_effect=close_once):
                with self.assertRaises(BaseExceptionGroup)as failure:
                    process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertEqual(len(failure.exception.exceptions),2)
            self.assertFalse(failure.exception.postflight_observation['actual_wait_returned'])
            self.assertEqual(failure.exception.failure_events[-1]['stage'],'postflight_pipe_close')

    def test_private_factoring_cannot_inherit_into_another_command(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen')as spawn:
            with self.assertRaises(ValueError):
                process._bounded(['python3','-c','pass'],cwd=self.cwd,env=self.env,
                    timeout=180,deadline=self.deadline,_postflight=prepared)
            spawn.assert_not_called()

    def test_excessive_bound_refuses_before_spawn(self):
        with patch.object(time,'monotonic',return_value=10.0):
            with self.transport.prepare('T0','a'*32,190.1)as prepared,\
                    patch.object(process.subprocess,'Popen')as spawn:
                with self.assertRaises(ValueError):
                    process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=190.1)
                spawn.assert_not_called()

    def test_wait_return_then_existing_group_retains_true_wait_fact_and_never_signals(self):
        with self.prepared()as prepared,patch.object(process.subprocess,'Popen',return_value=self.child),\
                patch.object(process.os,'killpg',return_value=None)as probe:
            with self.assertRaises(RuntimeError)as failure:
                process.postflight_verify(prepared,cwd=self.cwd,env=self.env,deadline=self.deadline)
            self.assertTrue(failure.exception.postflight_observation['actual_wait_returned'])
            self.assertEqual(failure.exception.postflight_observation['actual_exit'],0)
            self.assertTrue(all(c.args==(self.child.pid,0)for c in probe.call_args_list))


if __name__=='__main__':unittest.main(verbosity=2)
