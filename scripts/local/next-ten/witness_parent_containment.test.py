"""Inert Source preparation quarantine; no native/runtime/helper process starts."""
from contextlib import ExitStack
import importlib.util
from pathlib import Path
import subprocess
import time
import unittest
from unittest.mock import patch
import witness_parent_containment as c
import witness_parent_prepare as prepare
import witness_parent_preflight as preflight
import witness_broker_quarantine as quarantine


spec=importlib.util.spec_from_file_location('containment_lease_fixture',Path(__file__).with_name('witness_parent_prepare.test.py'))
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


class Child(subprocess.Popen):
    def __init__(self):self.pid=12345;self.returncode=0
    def poll(self):return self.returncode
    def __del__(self):pass


class Preparation(unittest.TestCase):
    def setUp(self):
        self.fixture=fixture.LeaseOwnership('test_fixed_source_provider_acquires_same_three_until_explicit_close')
        self.fixture.setUp();self.addCleanup(self.fixture.doCleanups);self.root=self.fixture.root
        self.attempt=self.root/'.tmp/w-0123456789abcdef';self.effects=ExitStack();self.addCleanup(self.effects.close)
        self.effects.enter_context(patch.object(quarantine,'ROOT',self.root))
        model,_,_=fixture.preflight_fixture.model(self.attempt)
        self.effects.enter_context(patch.object(preflight,'observe_disks',return_value=model['storage']))
        self.effects.enter_context(patch.object(c.os,'getpgid',return_value=12345))
    def test_durable_global_marker_precedes_source_anchor_and_survives_unknown_failure(self):
        child=Child();seen=[]
        leases=prepare.acquire_leases();value=c.begin_preparation(self.attempt,leases,deadline=time.monotonic()+30.0)
        try:
          with c.activated(value),patch.object(c.os,'killpg',side_effect=AssertionError('NO SIGNAL IN PREP FAILURE')):
            self.assertTrue(quarantine.location(self.root).is_file())
            self.assertEqual(self.fixture.active,['controller','preview','witness'])
            token=c.before_spawn();c.track(child,admission=token);seen.append(c._ACTIVE)
        finally:c.failed(value);leases._close()
        self.assertEqual(seen[0]._marker.handles,[child]);self.assertTrue(seen[0]._marker.closed)
        self.assertTrue(quarantine.location(self.root).exists());self.assertIsNone(c._ACTIVE)
        self.assertEqual(self.fixture.active,[])
        with self.assertRaises(ValueError):quarantine.assert_clear(self.root)
    def test_insufficient_prelaunch_disk_creates_no_marker_or_child(self):
        model,_,_=fixture.preflight_fixture.model(self.attempt);disk=model['storage']['filesystems'][0]
        disk.update(frsize=1,bavail=1,free_bytes=1)
        leases=prepare.acquire_leases()
        with patch.object(preflight,'observe_disks',return_value=model['storage']),\
          patch.object(quarantine,'begin') as begin,patch.object(prepare,'anchored_source') as anchor:
            with self.assertRaises(c.p.ProtocolError):c.begin_preparation(self.attempt,leases,deadline=time.monotonic()+30.0)
        leases._close();begin.assert_not_called();anchor.assert_not_called();self.assertEqual(self.fixture.active,[])
    def test_no_json_lease_tracker_or_nested_activation_mints_process_authority(self):
        with self.assertRaises(c.p.ProtocolError):c.begin_preparation(self.attempt,{})
        with self.assertRaises(c.p.ProtocolError):c.PreparationContainment()
        leases=prepare.acquire_leases();value=c.begin_preparation(self.attempt,leases,deadline=time.monotonic()+30.0)
        with c.activated(value):
            with self.assertRaises(c.p.ProtocolError):
                with c.activated(value):pass
            token=c.before_spawn()
            with self.assertRaises(c.p.ProtocolError):c.track({'pid':12345},admission=token)
        value._marker.close_unknown();leases._close()
        with self.assertRaises(c.p.ProtocolError):c._preparation(value)
        self.assertTrue(quarantine.location(self.root).exists())
    def test_disposal_requires_genuine_published_parent_before_marker_or_private_io(self):
        with patch.object(quarantine,'begin') as begin,patch.object(c,'_DISPOSALS',{}):
            for value in ({},None,object()):
                with self.subTest(value=type(value)),self.assertRaises(c.p.ProtocolError):c.begin_disposal(value)
            begin.assert_not_called()
        with self.assertRaises(c.p.ProtocolError):c.DisposalContainment()
        with self.assertRaises(c.p.ProtocolError):c.finish_disposal({}, {})


if __name__=='__main__':unittest.main()
