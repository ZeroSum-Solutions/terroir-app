"""Negative wait leaves only: no preparation, live Owner or terminal cap proof."""
import json
import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import witness_parent_owner as owner


class WaitLeaves(unittest.TestCase):
    def model(self,child):
        # Deliberate registry-local negative model. Every tested path fails before
        # fresh leases or terminal facts; this is not a successful Owner fixture.
        value=object.__new__(owner.Owner);end=time.monotonic()+10.0
        marker=SimpleNamespace(_cleanup_invalid=True,verify_owned=lambda **_:None)
        for key,item in dict(_pid=os.getpid(),_phase='PUBLICATION_ACCEPTED',
            _deadline_ns=int(end*1e9),_publication_anchor=json.dumps(dict(deadline_ns=int(end*1e9))),
            _child=child,_returned=False,_marker=marker,_visibility=None,_pipes=None,
            _wait_started_ns=None,_wait_completed_ns=None,_known_waits=None).items():object.__setattr__(value,key,item)
        owner._OWNERS[id(value)]=value
        self.addCleanup(owner._OWNERS.pop,id(value));return value

    def test_already_exited_child_reaches_direct_wait_without_poll_first(self):
        calls=[]
        class Child:
            pid=43210;returncode=0
            def wait(self,*,timeout):calls.append('wait');return 0
            def poll(self):
                calls.append('poll')
                if calls[0]!='wait':raise AssertionError('POLL_BEFORE_DIRECT_WAIT')
                return 0
        value=self.model(Child())
        with patch.object(owner.os,'killpg',side_effect=ProcessLookupError) as signal,\
          self.assertRaises(owner.p.ProtocolError):owner.wait_completed(value)
        self.assertEqual(calls,['wait','poll','wait'])
        self.assertTrue(value._returned);self.assertEqual(value._phase,'UNKNOWN')
        self.assertEqual([call.args[1] for call in signal.call_args_list],[0])
        self.assertIsNone(value._wait_completed_ns)

    def test_unknown_direct_wait_revokes_signal_authority_before_cleanup(self):
        calls=[]
        class Child:
            pid=43210;returncode=None
            def wait(self,*,timeout):calls.append('wait');raise OSError('unknown wait')
            def poll(self):calls.append('poll');return None
        value=self.model(Child())
        with patch.object(owner.os,'killpg') as signal,self.assertRaises(OSError):
            owner.wait_completed(value)
        self.assertEqual(calls,['wait','poll','wait']);signal.assert_not_called()
        self.assertTrue(value._returned);self.assertEqual(value._phase,'UNKNOWN')

    def test_expired_anchor_blocks_wait_and_leaves_unknown(self):
        class Child:
            pid=43210;returncode=None
            def wait(self,*,timeout):raise AssertionError('EXPIRED_WAIT')
            def poll(self):return 0
        value=self.model(Child())
        object.__setattr__(value,'_publication_anchor',json.dumps(dict(deadline_ns=1)))
        # Cleanup is clock-independent; model its retained handle wait separately.
        with patch.object(owner,'abort_publication') as cleanup,\
          self.assertRaises(owner.p.ProtocolError):owner.wait_completed(value)
        cleanup.assert_called_once_with(value);self.assertEqual(value._phase,'UNKNOWN')

    def test_plain_object_cannot_enter_wait_or_reacquire_leases(self):
        with patch.object(owner.os,'open') as opened,self.assertRaises(owner.p.ProtocolError):
            owner.wait_completed(SimpleNamespace(_phase='PUBLICATION_ACCEPTED'))
        opened.assert_not_called()

    def test_known_child_requires_retained_wait_not_a_poll_value(self):
        calls=[]
        class Child:
            pid=43210;returncode=0
            def wait(self,*,timeout):calls.append('parent-wait');return 0
            def poll(self):calls.append('cleanup-poll');return 0
        class Helper:
            pid=43211
            def wait(self,*,timeout):
                calls.append('helper-wait');raise owner.subprocess.TimeoutExpired('owned-helper',timeout)
            def poll(self):raise AssertionError('POLL_CANNOT_REPLACE_HELPER_WAIT')
        child=Child();value=self.model(child);value._marker._cleanup_invalid=False
        value._marker.handles=[child,Helper()]
        with patch.object(owner.os,'killpg',side_effect=ProcessLookupError) as signal,\
          patch.object(owner,'terminal_leases') as leases,self.assertRaises(owner.subprocess.TimeoutExpired):
            owner.wait_completed(value)
        self.assertIn('helper-wait',calls);leases.assert_not_called()
        self.assertTrue(value._returned);self.assertEqual(value._phase,'UNKNOWN')
        self.assertIsNone(value._known_waits)
        self.assertTrue(all(call.args[1]==0 for call in signal.call_args_list))


if __name__=='__main__':unittest.main(verbosity=2)
