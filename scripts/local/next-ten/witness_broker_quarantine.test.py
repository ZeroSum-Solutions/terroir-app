"""Quarantine tests use only isolated roots and owned synthetic Popen children."""
import json
import os
from pathlib import Path
import subprocess
import stat
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import witness_parent_authority as authority
import witness_protocol as p
import witness_broker_quarantine as q
from witness_launch import PYTHON


class Quarantine(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.attempt=self.root/'.tmp/w-0123456789abcdef'
        self.patch=patch.object(q,'ROOT',self.root);self.patch.start();self.addCleanup(self.patch.stop)
    def begin(self):return q.begin(self.root,attempt_root=self.attempt)
    def completed_controller(self,marker,code=0):
        child=subprocess.Popen([PYTHON,'-I','-B','-c','raise SystemExit('+str(code)+')'],start_new_session=True)
        marker.track(child,controller=True);self.assertEqual(child.wait(timeout=3),code);return child
    def test_begin_is_durable_private_exclusive_before_any_work_and_no_public_clear(self):
        q.assert_clear(self.root);calls=[];actual=os.fsync
        def sync(fd):calls.append(os.fstat(fd).st_mode);return actual(fd)
        with patch.object(q.os,'fsync',side_effect=sync):marker=self.begin()
        path=q.location(self.root);self.assertEqual(path.stat().st_mode&0o777,0o600);self.assertEqual(len(calls),2)
        value=json.loads(path.read_bytes());self.assertEqual(value['status'],'INFLIGHT');self.assertFalse(value['reaped']);self.assertFalse(value['all_worker_groups_absent'])
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
        before=path.read_bytes()
        with self.assertRaises(FileExistsError):self.begin()
        self.assertEqual(path.read_bytes(),before);self.completed_controller(marker);self.assertTrue(marker.finish());q.assert_clear(self.root)
    def test_any_existing_marker_blocks_without_reading_or_following_it(self):
        path=q.location(self.root);path.symlink_to(self.root/'absent')
        with patch.object(Path,'read_bytes',side_effect=AssertionError('no marker read')),self.assertRaises(ValueError):q.assert_clear(self.root)
        with self.assertRaises(FileExistsError):self.begin()
        self.assertFalse((self.root/'absent').exists())
    def test_readonly_and_completion_presence_block_without_payload_authority(self):
        for name in (q.COMPLETION_NAME,q.READONLY_NAME):
            path=self.root/'.tmp'/name;path.symlink_to(self.root/'absent')
            with patch.object(Path,'read_bytes',side_effect=AssertionError('no marker read')),self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
            path.unlink()
    def test_wrong_target_attempt_modes_and_forged_capability_refuse(self):
        with self.assertRaises(ValueError):q.assert_clear(self.root/'foreign')
        for name in ('w-','w-0123456789abcdef-extra','w-0123456789abcdeg'):
            with self.subTest(name=name),self.assertRaises(ValueError):q.begin(self.root,attempt_root=self.root/'.tmp'/name)
        forged=q.Marker(root=self.root,directory=-1,inode=(0,0),raw=b'')
        with self.assertRaises(ValueError):forged.finish()
        self.assertFalse(q.location(self.root).exists());(self.root/'.tmp').chmod(0o755)
        with self.assertRaises(ValueError):self.begin()
    def test_begin_fsync_failure_aborts_and_partial_marker_blocks(self):
        with patch.object(q.os,'fsync',side_effect=OSError('synthetic disk failure')),self.assertRaises(OSError):self.begin()
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
    def test_exact_actual_owned_wait_and_group_absence_authorize_removal_only_after_exit(self):
        marker=self.begin();child=subprocess.Popen([PYTHON,'-I','-B','-c','import time;time.sleep(30)'],start_new_session=True)
        self.addCleanup(lambda:child.poll() is None and child.kill());self.addCleanup(child.wait,timeout=3)
        marker.track(child,controller=True)
        with patch.object(q,'_absent',return_value=False):self.assertFalse(marker.finish())
        # Unknown persists independently of any later process exit. No retry/clear.
        child.terminate();child.wait(timeout=3)
        with self.assertRaises(ValueError):marker.finish()
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
    def test_nonzero_actual_controller_keeps_marker_even_when_its_group_is_gone(self):
        marker=self.begin();child=self.completed_controller(marker,7);self.assertTrue(q._absent(child))
        before=q.location(self.root).read_bytes();self.assertFalse(marker.finish())
        self.assertEqual(q.location(self.root).read_bytes(),before)
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
    def test_only_actual_zero_controller_and_unchanged_marker_authorize_removal(self):
        marker=self.begin();self.completed_controller(marker);self.assertTrue(marker.finish());self.assertFalse(q.location(self.root).exists())
        marker=self.begin();self.completed_controller(marker);path=q.location(self.root);path.write_bytes(b'changed')
        with self.assertRaises(ValueError):marker.finish()
        self.assertEqual(path.read_bytes(),b'changed')
    def test_source_unknown_latch_cannot_be_cleared_by_later_actual_absence(self):
        marker=self.begin();child=self.completed_controller(marker);self.assertTrue(q._absent(child))
        path=q.location(self.root);before=path.read_bytes();marker.invalidate_cleanup();marker.invalidate_cleanup()
        with patch.object(q,'_absent',side_effect=AssertionError('UNKNOWN cannot regain cleanup authority')):
            self.assertFalse(marker.finish())
        self.assertEqual(path.read_bytes(),before)
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
        with self.assertRaises(ValueError):marker.invalidate_cleanup()
        forged=q.Marker(root=self.root,directory=-1,inode=(0,0),raw=b'')
        with self.assertRaises(ValueError):forged.invalidate_cleanup()
    def test_removal_directory_fsync_failure_restores_private_blocker_before_raising(self):
        marker=self.begin();self.completed_controller(marker);path=q.location(self.root);raw=path.read_bytes();events=[];actual=os.fsync
        def sync(fd):
            if fd==marker.directory and not path.exists():events.append('unlink-directory-fsync-failed');raise OSError('synthetic removal persistence failure')
            events.append('restored-file' if stat.S_ISREG(os.fstat(fd).st_mode) else 'restored-directory');return actual(fd)
        with patch.object(q.os,'fsync',side_effect=sync),self.assertRaises(q.RemovalPersistenceError) as raised:marker.finish()
        self.assertEqual(events,['unlink-directory-fsync-failed','restored-file','restored-directory'])
        self.assertEqual(raised.exception.restoration,dict(attempted=True,marker_present=True,restored_durable=True))
        self.assertEqual(path.read_bytes(),raw);self.assertEqual(path.stat().st_mode&0o777,0o600);self.assertTrue(marker.closed)
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)
    def test_unwritable_restoration_reports_absence_without_a_false_durability_claim(self):
        marker=self.begin();self.completed_controller(marker);path=q.location(self.root);actual_open=os.open
        def opened(name,flags,*args,**kwargs):
            if name==q.NAME and flags&os.O_CREAT:raise OSError('synthetic storage unavailable')
            return actual_open(name,flags,*args,**kwargs)
        with patch.object(q.os,'fsync',side_effect=OSError('synthetic persistence failure')),patch.object(q.os,'open',side_effect=opened),self.assertRaises(q.RemovalPersistenceError) as raised:marker.finish()
        self.assertEqual(raised.exception.restoration,dict(attempted=True,marker_present=False,restored_durable=False));self.assertFalse(path.exists());self.assertTrue(marker.closed)
    def test_restore_file_fsync_failure_keeps_presence_but_does_not_claim_durability(self):
        marker=self.begin();self.completed_controller(marker)
        with patch.object(q.os,'fsync',side_effect=OSError('synthetic storage unavailable')),self.assertRaises(q.RemovalPersistenceError) as raised:marker.finish()
        self.assertEqual(raised.exception.restoration,dict(attempted=True,marker_present=True,restored_durable=False))
        with self.assertRaisesRegex(ValueError,'RECONCILIATION'):q.assert_clear(self.root)

    def test_unknown_exit_keeps_preexisting_durable_bytes_when_all_future_writes_fail(self):
        marker=self.begin();self.completed_controller(marker);before=q.location(self.root).read_bytes()
        with patch.object(q,'_absent',return_value=False),patch.object(q.os,'open',side_effect=OSError('disk unwritable')):
            marker.handles=[object()]
            with self.assertRaisesRegex(ValueError,'UNKNOWN'):marker.__exit__(None,None,None)
        self.assertEqual(q.location(self.root).read_bytes(),before)


class CheckedPublication(unittest.TestCase):
    """Only fake direct-wait/authority edges, no actual child or signal."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve();(self.root/'.tmp').mkdir(mode=0o700)
        self.patch=patch.object(q,'ROOT',self.root);self.patch.start();self.addCleanup(self.patch.stop)
        self.marker=q.begin(self.root,attempt_root=self.root/'.tmp/w-0123456789abcdef')
        self.marker.controller=SimpleNamespace(poll=lambda:0);self.marker.handles=[self.marker.controller]
        self.cap=SimpleNamespace(_marker=self.marker,_writing='published',guard=lambda:None,deadline=10**12*1.0)
        self.validate=patch.object(authority,'validate_parent',return_value=self.cap)
        self.valid=self.validate.start();self.addCleanup(self.validate.stop)
        self.absent=patch.object(q,'_absent',return_value=True);self.absent.start();self.addCleanup(self.absent.stop)
        # Marker-only leaf model; held-kernel ownership has separate genuine-cap tests.
        import witness_parent_visibility as visibility
        self.visibility=patch.object(visibility,'validate_held',return_value=None)
        self.visibility.start();self.addCleanup(self.visibility.stop)
    def tearDown(self):
        if not self.marker.closed:os.close(self.marker.directory);self.marker.closed=True
    def test_checked_success_requires_exact_live_cap_and_owned_marker_before_removal(self):
        self.assertTrue(self.marker.finish_checked(self.cap));self.assertFalse(self.marker.closed)
        self.valid.assert_called_once_with(self.cap,stage='running');q.assert_clear(self.root)
    def test_wrong_cap_marker_or_writer_refuses_without_closing_actual_marker(self):
        self.cap._marker=object()
        with self.assertRaises(ValueError):self.marker.finish_checked(self.cap)
        self.assertFalse(self.marker.closed);self.assertTrue(q.location(self.root).exists())
        self.cap._marker=self.marker;self.cap._writing=None
        with self.assertRaises(ValueError):self.marker.finish_checked(self.cap)
        self.assertFalse(self.marker.closed)
    def test_late_total_postcheck_restores_exact_private_blocker(self):
        raw=self.marker.raw;count=0
        def guard():
            nonlocal count
            count+=1
            if count==4:raise p.ProtocolError('LIMIT')
        self.cap.guard=guard
        with self.assertRaises(q.RemovalPersistenceError) as raised:self.marker.finish_checked(self.cap)
        self.assertEqual(q.location(self.root).read_bytes(),raw)
        self.assertTrue(raised.exception.restoration['restored_durable']);self.assertTrue(self.marker.closed)
    def test_final_publication_clock_expiry_restores_before_owned_fd_closes(self):
        self.cap.deadline=100.0
        with patch.object(q.time,'monotonic',return_value=101.0),\
             self.assertRaises(q.RemovalPersistenceError):self.marker.finish_checked(self.cap)
        self.assertEqual(q.location(self.root).read_bytes(),self.marker.raw)
        self.assertTrue(self.marker.closed)
    def test_unlink_directory_fsync_failure_restores_and_cannot_report_clean(self):
        actual=os.fsync;path=q.location(self.root)
        def fsync(fd):
            if fd==self.marker.directory and not path.exists():raise OSError('SYNTHETIC_DISK')
            actual(fd)
        with patch.object(q.os,'fsync',side_effect=fsync),self.assertRaises(q.RemovalPersistenceError):
            self.marker.finish_checked(self.cap)
        self.assertEqual(path.read_bytes(),self.marker.raw)
        with self.assertRaises(ValueError):q.assert_clear(self.root)
    def test_foreign_pending_inode_never_removed_or_overwritten(self):
        path=q.location(self.root);path.rename(path.with_suffix('.retained'))
        path.write_bytes(b'foreign');path.chmod(0o600)
        with self.assertRaises(ValueError):self.marker.finish_checked(self.cap)
        self.assertEqual(path.read_bytes(),b'foreign')
    def test_late_failure_and_failed_restoration_remain_explicit_unknown(self):
        actual=os.open;path=q.location(self.root)
        def guard():
            if not path.exists():raise p.ProtocolError('LIMIT')
        def opened(name,flags,*args,**kwargs):
            if name==q.NAME and flags&os.O_CREAT:raise OSError('SYNTHETIC_DISK')
            return actual(name,flags,*args,**kwargs)
        self.cap.guard=guard
        with patch.object(q.os,'open',side_effect=opened),self.assertRaises(q.RemovalPersistenceError) as raised:
            self.marker.finish_checked(self.cap)
        self.assertFalse(raised.exception.restoration['restored_durable'])
        self.assertFalse(raised.exception.restoration['marker_present']);self.assertTrue(self.marker.closed)


if __name__=='__main__':unittest.main(verbosity=2)
