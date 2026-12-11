"""Owned synthetic files only; no backup, service, runtime or disposal action."""
import errno
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_disposal_durable as durable
import witness_disposal_stream as stream


class WriteDeadline(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.clock=10.;self.deadline=20.
        clock=patch.object(p.time,'monotonic',side_effect=lambda:self.clock)
        clock.start();self.addCleanup(clock.stop)
        self.path=self.root/'result.json'

    def pending(self):return list(self.root.glob('.manifest-*.pending'))

    def test_actual_publish_and_exclusive_write_durability(self):
        ref=durable.publish(self.path,b'actual private bytes',deadline=self.deadline)
        self.assertEqual(ref,{'path':str(self.path),'sha256':p.digest(b'actual private bytes')})
        self.assertEqual(self.path.stat().st_mode&0o777,0o600);self.assertEqual(self.pending(),[])
        other=self.root/'other';stream.write(other,b'',deadline=self.deadline)
        self.assertEqual(other.read_bytes(),b'');self.assertEqual(other.stat().st_mode&0o777,0o600)

    def test_none_legacy_output_and_active_output_match(self):
        left=self.root/'left';right=self.root/'right'
        durable.publish(left,b'same');durable.publish(right,b'same',deadline=self.deadline)
        self.assertEqual(left.read_bytes(),right.read_bytes())
        for name,deadline in (('a',None),('b',self.deadline)):
            stream.write(self.root/name,b'written',deadline=deadline)
        self.assertEqual((self.root/'a').read_bytes(),(self.root/'b').read_bytes())

    def test_expired_entry_dispatches_no_open_mkdir_or_write(self):
        self.clock=20.
        with patch.object(os,'open',side_effect=AssertionError('late open')),\
          patch.object(os,'write',side_effect=AssertionError('late write')),\
          patch.object(Path,'mkdir',side_effect=AssertionError('late mkdir')):
            for operation in (lambda:durable.publish(self.path,b'x',deadline=self.deadline),
              lambda:stream.write(self.path,b'x',deadline=self.deadline),
              lambda:stream.directory(self.path,deadline=self.deadline),
              lambda:stream.sync(self.root,deadline=self.deadline)):
                with self.subTest(operation=operation),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):operation()

    def test_invalid_deadlines_are_not_new_windows(self):
        for deadline in (True,20,float('inf'),float('nan')):
            with self.subTest(deadline=deadline),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                durable.publish(self.path,b'x',deadline=deadline)
        self.assertFalse(self.path.exists());self.assertEqual(self.pending(),[])

    def test_preopen_rechecks_after_parent_validation(self):
        real=p.validate_root
        def validate(*args,**kwargs):
            result=real(*args,**kwargs);self.clock=20.;return result
        with patch.object(p,'validate_root',side_effect=validate),patch.object(os,'open',side_effect=AssertionError('late open')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):stream.write(self.path,b'x',deadline=self.deadline)
        self.assertFalse(self.path.exists())

    def test_open_and_partial_writes_use_regular_exclusive_nonblock_fd(self):
        real_open=os.open;real_write=os.write;counts=[];fds=[]
        def opened(path,flags,*args,**kwargs):
            for flag in (os.O_WRONLY,os.O_CREAT,os.O_EXCL,os.O_NOFOLLOW,os.O_NONBLOCK):self.assertTrue(flags&flag)
            fd=real_open(path,flags,*args,**kwargs);fds.append(fd);return fd
        def write(fd,raw):
            self.assertLessEqual(len(raw),1024*1024);counts.append(len(raw))
            return real_write(fd,raw[:max(1,len(raw)//2)])
        raw=b'x'*(2*1024*1024+3)
        with patch.object(os,'open',side_effect=opened),patch.object(os,'write',side_effect=write):
            durable.write_new(self.path,raw,deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),raw);self.assertGreater(len(counts),3)
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)

    def test_body_expiry_preserves_partial_and_no_fsync_or_second_write(self):
        real=os.write;calls=[]
        def write(fd,raw):
            calls.append(None);result=real(fd,raw);self.clock=20.;return result
        with patch.object(os,'write',side_effect=write),patch.object(os,'fsync',side_effect=AssertionError('late fsync')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):
                durable.publish(self.path,b'x'*(2*1024*1024),deadline=self.deadline)
        self.assertEqual(len(calls),1);self.assertFalse(self.path.exists())
        self.assertEqual(self.pending()[0].stat().st_size,1024*1024)

    def test_zero_write_is_error_and_partial_name_is_retained(self):
        with patch.object(os,'write',return_value=0):
            with self.assertRaisesRegex(p.ProtocolError,'IO'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(len(self.pending()),1);self.assertFalse(self.path.exists())

    def test_file_fsync_crossing_cannot_dispatch_fullfsync_or_dirsync(self):
        real=os.fsync
        def sync(fd):real(fd);self.clock=20.
        with patch.object(os,'fsync',side_effect=sync),\
          patch.object(durable.fcntl,'fcntl',side_effect=AssertionError('late fullfsync')),\
          patch.object(durable,'directory',side_effect=AssertionError('late directory')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.pending()[0].read_bytes(),b'x');self.assertFalse(self.path.exists())

    def test_fullfsync_failure_is_not_durable_success(self):
        with patch.object(durable.fcntl,'fcntl',side_effect=OSError('fullfsync failed')):
            with self.assertRaisesRegex(OSError,'fullfsync failed'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.pending()[0].read_bytes(),b'x');self.assertFalse(self.path.exists())

    def test_fullfsync_crossing_keeps_file_and_refuses_next_directory(self):
        real=durable.fcntl.fcntl
        def sync(*args):result=real(*args);self.clock=20.;return result
        with patch.object(durable.fcntl,'fcntl',side_effect=sync),\
          patch.object(durable,'directory',side_effect=AssertionError('late directory')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(len(self.pending()),1)

    def test_directory_sync_expiry_cannot_install(self):
        real=durable.directory
        def sync(*args,**kwargs):result=real(*args,**kwargs);self.clock=20.;return result
        with patch.object(durable,'directory',side_effect=sync):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertFalse(self.path.exists());self.assertEqual(len(self.pending()),1)

    def test_existing_destination_not_overwritten_pending_survives(self):
        self.path.write_bytes(b'old');self.path.chmod(0o600)
        with self.assertRaises(FileExistsError):durable.publish(self.path,b'new',deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),b'old');self.assertEqual(self.pending()[0].read_bytes(),b'new')

    def test_install_expiry_keeps_installed_bytes_and_returns_no_ref(self):
        real=durable.rename_exclusive
        def rename(*args,**kwargs):result=real(*args,**kwargs);self.clock=20.;return result
        with patch.object(durable,'rename_exclusive',side_effect=rename):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),b'x');self.assertEqual(self.pending(),[])

    def test_readback_uses_same_bound_and_late_valid_bytes_return_no_ref(self):
        real=p.read_ref;bounds=[]
        def read(*args,**kwargs):
            bounds.append(kwargs['deadline']);raw=real(*args,**kwargs);self.clock=20.;return raw
        with patch.object(p,'read_ref',side_effect=read):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(bounds,[self.deadline]);self.assertEqual(self.path.read_bytes(),b'x')

    def test_readback_corruption_is_not_authority(self):
        real=p.read_ref
        def read(ref,**kwargs):
            Path(ref['path']).write_bytes(b'corrupt');return real(ref,**kwargs)
        with patch.object(p,'read_ref',side_effect=read):
            with self.assertRaises(p.ProtocolError):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),b'corrupt')

    def test_mkdir_expiry_preserves_directory_without_late_sync(self):
        real=Path.mkdir
        def mkdir(path,*args,**kwargs):result=real(path,*args,**kwargs);self.clock=20.;return result
        with patch.object(Path,'mkdir',mkdir),patch.object(os,'open',side_effect=AssertionError('late open')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):stream.directory(self.path,deadline=self.deadline)
        self.assertTrue(self.path.is_dir())

    def test_fifo_and_symlink_never_open_for_blocking_write(self):
        fifo=self.root/'fifo';os.mkfifo(fifo,0o600)
        link=self.root/'link';link.symlink_to(fifo)
        for path in (fifo,link):
            with self.subTest(path=path),self.assertRaises(FileExistsError):stream.write(path,b'x',deadline=self.deadline)

    def test_nonregular_opened_fd_is_checked_before_write(self):
        fifo=self.root/'fifo';os.mkfifo(fifo,0o600);real=os.open;fds=[]
        def opened(*args,**kwargs):
            fd=real(fifo,os.O_RDWR|os.O_NONBLOCK);fds.append(fd);return fd
        with patch.object(os,'open',side_effect=opened),patch.object(os,'write',side_effect=AssertionError('FIFO write')):
            with self.assertRaisesRegex(p.ProtocolError,'PERMISSION'):durable.write_new(self.path,b'x',deadline=self.deadline)
        for fd in fds:
            with self.assertRaises(OSError):os.fstat(fd)

    def test_primary_and_close_errors_retained_no_double_close(self):
        real=os.close;closed=[]
        def close(fd):closed.append(fd);real(fd);raise OSError('synthetic close after actual close')
        with patch.object(os,'write',side_effect=ValueError('primary write')),patch.object(os,'close',side_effect=close):
            with self.assertRaises(BaseExceptionGroup) as error:durable.write_new(self.path,b'x',deadline=self.deadline)
        self.assertEqual(len(closed),1)
        self.assertEqual([str(value) for value in error.exception.exceptions],['primary write','synthetic close after actual close'])

    def test_close_failure_without_primary_is_not_retried_or_success(self):
        real=os.close;closed=[]
        def close(fd):closed.append(fd);real(fd);raise OSError('close unknown')
        with patch.object(os,'close',side_effect=close):
            with self.assertRaisesRegex(OSError,'close unknown'):durable.write_new(self.path,b'x',deadline=self.deadline)
        self.assertEqual(len(closed),1);self.assertEqual(self.path.read_bytes(),b'x')

    def test_postinstall_directory_sync_failure_keeps_installed_bytes(self):
        real=durable.directory;calls=[]
        def directory(*args,**kwargs):
            calls.append(None)
            if len(calls)==2:raise OSError('postinstall dir fsync')
            return real(*args,**kwargs)
        with patch.object(durable,'directory',side_effect=directory):
            with self.assertRaisesRegex(OSError,'postinstall dir fsync'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),b'x');self.assertEqual(self.pending(),[])

    def test_rename_failure_preserves_pending_no_destination(self):
        with patch.object(durable,'rename_exclusive',side_effect=OSError('install unknown')):
            with self.assertRaisesRegex(OSError,'install unknown'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertFalse(self.path.exists());self.assertEqual(self.pending()[0].read_bytes(),b'x')

    def test_readback_io_failure_keeps_installed_bytes_no_ref(self):
        with patch.object(p,'read_ref',side_effect=OSError('readback failed')):
            with self.assertRaisesRegex(OSError,'readback failed'):durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(self.path.read_bytes(),b'x')

    def test_close_crossing_blocks_following_directory_sync(self):
        real=os.close;closed=[]
        def close(fd):closed.append(fd);real(fd);self.clock=20.
        with patch.object(os,'close',side_effect=close),          patch.object(durable,'directory',side_effect=AssertionError('late directory')):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):stream.write(self.path,b'x',deadline=self.deadline)
        self.assertEqual(len(closed),1);self.assertEqual(self.path.read_bytes(),b'x')

    def test_actual_first_partial_write_then_enospc_retains_only_partial_bytes(self):
        real=os.write;calls=[]
        def write(fd,raw):
            calls.append(None)
            if len(calls)==1:return real(fd,raw[:3])
            raise OSError(errno.ENOSPC,'synthetic disk full after actual partial write')
        with patch.object(os,'write',side_effect=write),          patch.object(os,'fsync',side_effect=AssertionError('fsync after ENOSPC')):
            with self.assertRaises(OSError) as error:durable.publish(self.path,b'abcdef',deadline=self.deadline)
        self.assertEqual(error.exception.errno,errno.ENOSPC);self.assertEqual(len(calls),2)
        self.assertFalse(self.path.exists());self.assertEqual(self.pending()[0].read_bytes(),b'abc')

    def test_direct_fsync_eio_keeps_pending_and_never_fullsyncs_or_dirsyncs(self):
        with patch.object(os,'fsync',side_effect=OSError(errno.EIO,'synthetic fsync EIO')),          patch.object(durable.fcntl,'fcntl',side_effect=AssertionError('fullfsync after EIO')),          patch.object(durable,'directory',side_effect=AssertionError('dirsync after EIO')):
            with self.assertRaises(OSError) as error:durable.publish(self.path,b'x',deadline=self.deadline)
        self.assertEqual(error.exception.errno,errno.EIO)
        self.assertFalse(self.path.exists());self.assertEqual(self.pending()[0].read_bytes(),b'x')

    def test_sync_and_directory_reject_invalid_deadline_before_dispatch(self):
        for value in (True,20,float('inf'),float('nan')):
            for operation in (stream.sync,stream.directory):
                with self.subTest(value=value,operation=operation),                  patch.object(os,'open',side_effect=AssertionError('invalid bound open')),                  patch.object(Path,'mkdir',side_effect=AssertionError('invalid bound mkdir')):
                    with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):operation(self.path,deadline=value)


if __name__=='__main__':unittest.main()
