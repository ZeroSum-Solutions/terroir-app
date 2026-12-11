"""Explicit synthetic Native/daemon IO; actual staged contract and byte readers."""
from copy import deepcopy
import importlib.util
import os
import time
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal as d
import witness_disposal_stages as s
import witness_disposal_staged_io as io

spec=importlib.util.spec_from_file_location('staged_io_model',Path(__file__).with_name('witness_disposal_stages.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


class Atomic(unittest.TestCase):
    setUp=model.Model.setUp
    begin_native=model.Model.begin_native
    validate_native=model.Model.validate_native
    finish_native=model.Model.finish_native
    source_reader=model.Model.source_reader
    write=model.Model.write
    command=model.Model.command
    _records=model.Model._records
    no_delete=model.Model.no_delete

    def test_actual_sidecar_intent_and_manifest_link_same_original_ram_bytes(self):
        cap=s.begin_capture(self.parent);session=cap._session
        raw=p.read_ref(session.work_ref,root=self.backup,limit=s.contract.MAX_WORK_BYTES,deadline=session.deadline)
        value=io.read_work(self.backup,session.work_ref,expected_values=io.expected(session),deadline=session.deadline)
        self.assertEqual(value['inventory'],session.work);self.assertEqual(raw,p.canonical(value))
        self.assertEqual(session.intent['version'],3);self.assertEqual(session.intent['work_inventory'],session.work_ref)
        ready=s.capture_all(cap);manifest=d._json((self.backup/'backup-manifest.json').read_bytes())
        self.assertEqual(manifest['version'],3);self.assertEqual(manifest['work_inventory'],session.work_ref)
        self.assertEqual(s.validate_disposal(ready),ready)

    def test_sidecar_write_failure_has_no_intent_terminal_or_capture_and_no_retry(self):
        real=d.io.write;seen=[];prepare=io.prepare
        def remembered(session):seen.append(session);return prepare(session)
        def write(path,raw,**kwargs):
            if path.name=='work-inventory.json':raise OSError('sidecar write failed')
            return real(path,raw,**kwargs)
        with patch.object(io,'prepare',side_effect=remembered),patch.object(d.io,'write',side_effect=write):
            with self.assertRaisesRegex(OSError,'sidecar write failed'):s.begin_capture(self.parent)
        self.assertIsNone(seen[0].intent);seen[0].terminal(ValueError('diagnostic'))
        for leaf in ('intent.json','incomplete.json','preserved.json'):self.assertFalse((self.backup/leaf).exists())
        self.assertEqual(self.daemon.calls,[]);self.assertTrue(self.marker_active)
        with self.assertRaisesRegex(p.ProtocolError,'EXISTS'):s.begin_capture(self.parent)

    def test_sidecar_reread_failure_is_preintent_terminal_and_not_adopted(self):
        real=p.read_ref
        def read(ref,**kwargs):
            value=real(ref,**kwargs)
            return value+b'changed' if ref['path'].endswith('/work-inventory.json') else value
        with patch.object(p,'read_ref',side_effect=read):
            with self.assertRaisesRegex(p.ProtocolError,'HASH'):s.begin_capture(self.parent)
        self.assertTrue((self.backup/'work-inventory.json').exists())
        self.assertFalse((self.backup/'intent.json').exists());self.assertEqual(self.daemon.calls,[])
        with self.assertRaisesRegex(p.ProtocolError,'EXISTS'):s.begin_capture(self.parent)

    def test_destination_preexisting_is_refused_without_adoption_or_sidecar_write(self):
        destination=self.archives/self.parent.binding['attempt_id'];destination.mkdir(mode=0o700)
        with self.assertRaisesRegex(p.ProtocolError,'EXISTS'):s.begin_capture(self.parent)
        self.assertFalse((self.backup/'work-inventory.json').exists());self.assertTrue(destination.is_dir());self.no_delete()

    def test_backup_below_work_or_destination_refuses_before_sidecar(self):
        nested=self.work/'backup';nested.mkdir(mode=0o700)
        with patch.object(d,'_backup_folder',return_value=nested):
            with self.assertRaisesRegex(p.ProtocolError,'PATH'):s.begin_capture(self.parent)
        self.assertFalse((nested/'work-inventory.json').exists());self.no_delete()

    def test_pending_or_foreign_leaf_cannot_be_ignored_by_ready(self):
        ready=s.capture_all(s.begin_capture(self.parent));(self.backup/'.manifest-unknown.pending').write_bytes(b'pending')
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.assertEqual(ready._session.phase,'UNKNOWN');self.no_delete()

    def test_allowlisted_symlink_or_missing_receipt_is_not_a_valid_leaf_set(self):
        ready=s.capture_all(s.begin_capture(self.parent));path=self.backup/'rootfs.tar.receipt.json'
        path.unlink();path.symlink_to(self.backup/'intent.json')
        with self.assertRaises(p.ProtocolError):s.validate_disposal(ready)
        self.no_delete();self.assertTrue(self.marker_active)

    def test_saved_receipt_change_refuses_before_any_delete(self):
        ready=s.capture_all(s.begin_capture(self.parent));path=self.backup/'rootfs.tar.receipt.json'
        path.write_bytes(path.read_bytes()+b' ')
        with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.no_delete()

    def test_coherently_resealed_v2_manifest_still_refuses_staged_verifier(self):
        ready=s.capture_all(s.begin_capture(self.parent));session=ready._session
        path=self.backup/'backup-manifest.json';value=d._json(path.read_bytes());value['version']=2
        raw=p.canonical(value);path.write_bytes(raw)
        session.manifest={'path':str(path),'sha256':p.digest(raw)};session.manifest_bytes=raw
        with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):s.validate_disposal(ready)
        self.no_delete()

    def test_manifest_work_ref_cannot_be_rebound_even_with_resealed_outer_hash(self):
        ready=s.capture_all(s.begin_capture(self.parent));session=ready._session
        path=self.backup/'backup-manifest.json';value=d._json(path.read_bytes());value['work_inventory']['sha256']='0'*64
        raw=p.canonical(value);path.write_bytes(raw);session.manifest_bytes=raw
        session.manifest={'path':str(path),'sha256':p.digest(raw)}
        with self.assertRaisesRegex(p.ProtocolError,'BINDING'):s.validate_disposal(ready)
        self.no_delete()

    def test_complete_phase_rejects_failure_diagnostic_even_after_all_resource_absences(self):
        ready=s.capture_all(s.begin_capture(self.parent));finish=self.finish_native
        def native(containment,completed):
            path=self.backup/'incomplete.json';path.write_bytes(b'{}');path.chmod(0o600)
            return finish(containment,completed)
        with patch.object(s,'_containment_module',return_value=type('Native',(),
          {'validate_disposal_containment':staticmethod(self.validate_native),'finish_disposal':staticmethod(native)})()):
            with self.assertRaises(p.ProtocolError):s.dispose(ready)
        self.assertTrue(self.marker_active);self.assertEqual(ready._session.phase,'UNKNOWN')

    def test_actual_large_inventory_refuses_before_sidecar_intent_or_capture(self):
        fd=os.open(self.work,os.O_RDONLY|os.O_DIRECTORY)
        try:
            for number in range(20):
                name=str(number)+'x'*188;os.mkdir(name,mode=0o700,dir_fd=fd)
                child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd);os.close(fd);fd=child
            for number in range(600):
                child=os.open(str(number),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=fd);os.close(child)
        finally:os.close(fd)
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):s.begin_capture(self.parent)
        self.assertFalse((self.backup/'work-inventory.json').exists());self.assertFalse((self.backup/'intent.json').exists())
        self.assertEqual(self.daemon.calls,[]);self.assertTrue(self.marker_active)

    def test_sidecar_read_crossing_original_deadline_never_writes_intent(self):
        bound=self.parent.disposal_deadline;clock=[time.monotonic()];read=p.read_ref
        def observed(ref,**kwargs):
            value=read(ref,**kwargs)
            if ref['path'].endswith('/work-inventory.json'):clock[0]=bound
            return value
        with patch.object(s.time,'monotonic',side_effect=lambda:clock[0]),patch.object(p,'read_ref',side_effect=observed):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):s.begin_capture(self.parent)
        self.assertTrue((self.backup/'work-inventory.json').exists());self.assertFalse((self.backup/'intent.json').exists())
        self.assertEqual(self.daemon.calls,[]);self.assertTrue(self.marker_active)

    def test_destination_walk_crossing_never_publishes_complete_or_clears(self):
        ready=s.capture_all(s.begin_capture(self.parent));walk=d._work_inventory
        bound=ready._session.deadline;clock=[time.monotonic()]
        def observed(path,**kwargs):
            self.assertEqual(kwargs['deadline'],bound);value=walk(path,**kwargs)
            if path==ready._session.destination:clock[0]=bound
            return value
        with patch.object(s.time,'monotonic',side_effect=lambda:clock[0]),patch.object(d,'_work_inventory',side_effect=observed):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):s.dispose(ready)
        self.assertFalse((self.backup/'complete.json').exists());self.assertEqual(self.native_finishes,[])
        self.assertEqual(ready._session.phase,'UNKNOWN');self.assertTrue(self.marker_active)


if __name__=='__main__':unittest.main()
