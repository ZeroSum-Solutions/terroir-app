"""Real shared P byte validator; Native/daemon edges are explicit synthetic IO."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal as d
import witness_disposal_stages as s
import witness_disposal_verify as v

spec=importlib.util.spec_from_file_location('verify_staged_model',Path(__file__).with_name('witness_disposal_staged_io.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


class Verify(unittest.TestCase):
    setUp=model.Atomic.setUp
    begin_native=model.Atomic.begin_native
    validate_native=model.Atomic.validate_native
    finish_native=model.Atomic.finish_native
    source_reader=model.Atomic.source_reader
    write=model.Atomic.write
    command=model.Atomic.command
    _records=model.Atomic._records
    no_delete=model.Atomic.no_delete
    def test_parent_shared_core_rebuilds_real_bytes_and_returns_only_registered_result(self):
        ready=s.capture_all(s.begin_capture(self.parent))
        result=ready._session.verify_backup()
        self.assertIs(type(result),v.VerifiedBackup);self.no_delete()
        with self.assertRaises(p.ProtocolError):v.VerifiedBackup()
        with self.assertRaises(p.ProtocolError):v.validate_owner_result(result,owner={})
    def test_owner_dict_and_forged_result_refuse_before_any_body_io(self):
        with patch.object(p,'read_ref',side_effect=AssertionError('no body IO for forged actor')):
            with self.assertRaises(p.ProtocolError):v.verify_owner({})
            with self.assertRaises(p.ProtocolError):v.validate_owner_result(object.__new__(v.VerifiedBackup),owner={})
    def test_full_selected_config_body_change_never_gets_same_verdict(self):
        ready=s.capture_all(s.begin_capture(self.parent));path=self.backup/'rootfs.tar'
        path.write_bytes(path.read_bytes()+b'changed')
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.assertEqual(ready._session.phase,'UNKNOWN');self.assertTrue(self.marker_active);self.no_delete()
    def test_sidecar_byte_change_prevents_deletion_even_if_manifest_stays_valid(self):
        ready=s.capture_all(s.begin_capture(self.parent));path=self.backup/'work-inventory.json'
        path.write_bytes(path.read_bytes()+b' ')
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.no_delete();self.assertTrue(self.marker_active)
    def test_v2_complete_is_not_a_finish_input_and_does_not_clear_marker(self):
        ready=s.capture_all(s.begin_capture(self.parent));finish=self.finish_native
        def native(containment,completed):
            completed._session.outcome['version']=2
            return finish(containment,completed)
        module=type('Native',(),{'validate_disposal_containment':staticmethod(self.validate_native),
          'finish_disposal':staticmethod(native)})()
        with patch.object(s,'_containment_module',return_value=module):
            with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):s.dispose(ready)
        self.assertTrue(self.marker_active);self.assertEqual(self.native_finishes,[])
    def test_expired_verify_has_no_body_read_and_cannot_reenter_after_restoration(self):
        ready=s.capture_all(s.begin_capture(self.parent));bound=ready._session.deadline
        with patch.object(s.time,'monotonic',return_value=bound+1),\
          patch.object(p,'read_ref',side_effect=AssertionError('late read')):
            with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.assertEqual(ready._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)


if __name__=='__main__':unittest.main()
