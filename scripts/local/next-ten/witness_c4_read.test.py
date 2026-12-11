"""Real isolated C4 locks/FDs; synthetic S metadata grants no replay verdict."""
from contextlib import ExitStack
from pathlib import Path
from types import SimpleNamespace
import fcntl
import os
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_profile as f
import witness_c4_read as c4
import witness_parent_store as store
import witness_owner_commit_records as records
import witness_broker_quarantine as q


class ReadCustody(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        (self.root/'.tmp').mkdir(mode=0o700);self.attempt=self.root/'.tmp/w-0123456789abcdef'
        self.attempt.mkdir(mode=0o700);self.stack=ExitStack();self.addCleanup(self.stack.close)
        for mod,name,value in ((f,'ROOT',self.root),(q,'ROOT',self.root)):
            self.stack.enter_context(patch.object(mod,name,value))
        self.base,paths=store.paths(self.attempt);self.base.mkdir(mode=0o700)
        marker=p.canonical(dict(attempt_root=str(self.attempt),kind='synthetic-deny-marker'))
        self.marker=q.location(self.root);self.marker.write_bytes(marker);self.marker.chmod(0o600)
        info=self.marker.stat();directory=self.marker.parent.stat()
        launch=dict(marker=dict(dev=info.st_dev,ino=info.st_ino,directory_dev=directory.st_dev,
            directory_ino=directory.st_ino,sha256=p.digest(marker)))
        owner=p.canonical(launch);paths['owner-launch'].write_bytes(owner);paths['owner-launch'].chmod(0o600)
        self.clearance={key:None for key in (*records.COMMON,*records.FIELDS['clearance'])}
        self.clearance.update(version=2,kind=records.KINDS['clearance'],root=str(self.attempt),
            owner_launch=dict(path=str(paths['owner-launch']),sha256=p.digest(owner)))
        self.s=paths['clearance'];self.s.write_bytes(p.canonical(self.clearance));self.s.chmod(0o600)
        for name in ('controller','preview','witness'):
            (self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')).touch(mode=0o600)
        self.publication=self.root/'.tmp/next-ten-witness-publication.lock';self.publication.touch(mode=0o600)
        import schema_admission
        self.stack.enter_context(patch.object(schema_admission,'_legacy',return_value=SimpleNamespace(
            f=SimpleNamespace(p=SimpleNamespace(validate=lambda **_:None)))))
        self.values=[];self.addCleanup(self.close_all)
    def close_all(self):
        for value in self.values:
            if value._phase!='CLOSED':value.close()
    def make(self):
        value=c4.open_existing(self.attempt,deadline=time.monotonic()+30);self.values.append(value);return value
    def test_genuine_three_existing_roles_and_publication_ex_remain_held(self):
        value=self.make();self.assertIs(c4.validate(value),value)
        for path in [self.publication,*[self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')
                for name in ('controller','preview','witness')]]:
            with path.open('r+') as other:
                with self.assertRaises(BlockingIOError):fcntl.flock(other,fcntl.LOCK_SH|fcntl.LOCK_NB)
        value.close()
        with self.publication.open('r+') as other:fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def test_synthetic_s_does_not_create_owner_parent_or_entry_authority(self):
        value=self.make()
        with self.assertRaises(p.ProtocolError):c4.C4Read()
        with self.assertRaises(p.ProtocolError):c4.validate(SimpleNamespace(**value.__dict__))
        import schema_admission
        with self.assertRaises(p.ProtocolError):schema_admission.validate_scope(value)
    def test_same_bytes_s_replacement_and_restore_cannot_revive(self):
        value=self.make();raw=self.s.read_bytes();self.s.unlink();self.s.write_bytes(raw);self.s.chmod(0o600)
        with self.assertRaisesRegex(p.ProtocolError,'IDENTITY'):value.guard()
        with self.assertRaisesRegex(p.ProtocolError,'BINDING'):value.guard()
    def test_marker_replacement_during_custody_refuses(self):
        value=self.make();raw=self.marker.read_bytes();self.marker.unlink();self.marker.write_bytes(raw);self.marker.chmod(0o600)
        with self.assertRaisesRegex(p.ProtocolError,'IDENTITY'):value.guard()
    def test_source_restored_same_marker_bytes_new_inode_before_open_is_held(self):
        raw=self.marker.read_bytes();self.marker.unlink();self.marker.write_bytes(raw);self.marker.chmod(0o600)
        value=self.make();self.assertEqual(value._marker_id,(self.marker.stat().st_dev,self.marker.stat().st_ino))
    def test_publication_or_preview_contention_never_reacquires_other_mode(self):
        for path in (self.publication,self.root/'.tmp/next-ten-20261014-preview.lock'):
            with path.open('r+') as other:
                fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
                with self.assertRaises(BlockingIOError):self.make()
    def test_missing_existing_role_never_creates_replacement(self):
        path=self.root/'.tmp/next-ten-20261014-witness.lock';path.unlink()
        with self.assertRaises(FileNotFoundError):self.make()
        self.assertFalse(path.exists())
    def test_unrelated_completion_or_bootstrap_blocker_refuses(self):
        for name in (q.COMPLETION_NAME,'next-ten-bootstrap-preview-inflight.json'):
            path=self.root/'.tmp'/name;path.touch(mode=0o600)
            with self.assertRaisesRegex(p.ProtocolError,'EXISTS'):self.make()
            path.unlink()
    def test_other_attempt_marker_bytes_refuse(self):
        self.marker.write_bytes(p.canonical(dict(attempt_root=str(self.root/'.tmp/w-fedcba9876543210'))))
        with self.assertRaises(p.ProtocolError):self.make()
    def test_expired_d_cannot_open_profile_or_route(self):
        import schema_admission
        with patch.object(schema_admission,'_legacy',side_effect=AssertionError('no IO')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):c4.open_existing(self.attempt,deadline=1.0)


if __name__=='__main__':unittest.main()
