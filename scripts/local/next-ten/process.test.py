"""Pure direct-handle reaping models; no process is spawned or signalled."""
import signal
import subprocess
import unittest
from unittest.mock import Mock,patch
import process as process


class ReturnedWait(unittest.TestCase):
    def test_reaped_before_first_probe_never_signals_reused_group(self):
        for code in (0,8,-15):
            child=Mock(pid=424242,poll=Mock(return_value=code))
            with self.subTest(code=code),patch.object(process.os,'killpg') as kill:
                with self.assertRaises(RuntimeError):process.reap(child)
            self.assertTrue(process._ended[child]['unknown'])
            self.assertTrue(all(call.args==(child.pid,0) for call in kill.call_args_list))
            with patch.object(process.os,'killpg',side_effect=AssertionError('unknown is permanent')):
                with self.assertRaises(RuntimeError):process.reap(child)

    def test_reaped_and_absent_can_complete_without_signals(self):
        child=Mock(pid=424242,poll=Mock(return_value=7))
        with patch.object(process.os,'killpg',side_effect=ProcessLookupError) as kill:
            process.reap(child)
        self.assertTrue(all(call.args==(child.pid,0) for call in kill.call_args_list))
        child.communicate.assert_called_once_with(timeout=1)

    def test_returned_communicate_ends_signals_before_following_group_probe(self):
        child=Mock(pid=424242,poll=Mock(return_value=None),communicate=Mock(return_value=('','')))
        with patch.object(process.os,'killpg') as kill:
            with self.assertRaises(RuntimeError):process.reap(child)
        self.assertEqual([call.args for call in kill.call_args_list if call.args[1]!=0],
            [(child.pid,signal.SIGTERM)])
    def test_interrupted_reap_never_restores_signals_from_later_cached_zero(self):
        child=Mock(pid=424242,poll=Mock(side_effect=KeyboardInterrupt))
        with patch.object(process.os,'killpg',side_effect=AssertionError('ambiguous reaping forbids signals')):
            with self.assertRaises(KeyboardInterrupt):process.reap(child)
            child.poll.side_effect=None;child.poll.return_value=0
            with self.assertRaises(RuntimeError):process.reap(child)
        self.assertTrue(process._ended[child]['wait_unknown']);child.poll.assert_called_once()
    def test_tracker_unknown_refuses_before_any_poll_or_group_signal(self):
        child=Mock(pid=424242,poll=Mock(side_effect=AssertionError('must not repoll UNKNOWN')))
        with patch.object(process,'_native_reap_state',return_value='UNKNOWN'),\
                patch.object(process.os,'killpg',side_effect=AssertionError('must not signal UNKNOWN')):
            with self.assertRaises(RuntimeError):process.reap(child)
        child.poll.assert_not_called();self.assertTrue(process._ended[child]['wait_unknown'])

    def test_interrupted_cleanup_communicate_permanently_ends_effect_signals(self):
        child=Mock(pid=424242,poll=Mock(return_value=None),communicate=Mock(side_effect=KeyboardInterrupt))
        with patch.object(process.os,'killpg')as kill:
            with self.assertRaises(KeyboardInterrupt):process.reap(child)
        self.assertEqual([call.args for call in kill.call_args_list if call.args[1]!=0],
                         [(child.pid,signal.SIGTERM)])
        child.poll.return_value=0
        with patch.object(process.os,'killpg',side_effect=AssertionError('unknown must never signal')):
            with self.assertRaises(RuntimeError):process.reap(child)
        child.poll.assert_called_once();self.assertTrue(process._ended[child]['wait_unknown'])

    def test_ordinary_communicate_timeout_can_continue_but_normal_return_ends_signals(self):
        child=Mock(pid=424242,communicate=Mock(side_effect=[subprocess.TimeoutExpired('fixed',.2),('out','err')]))
        with self.assertRaises(subprocess.TimeoutExpired):process._communicate(child,timeout=.2)
        self.assertFalse(process._ended[child]['wait_unknown']);self.assertFalse(process._ended[child]['unknown'])
        self.assertEqual(process._communicate(child,timeout=.2),('out','err'))
        self.assertTrue(process._ended[child]['ended']);self.assertFalse(process._ended[child]['wait_unknown'])


if __name__=='__main__':unittest.main(verbosity=2)
