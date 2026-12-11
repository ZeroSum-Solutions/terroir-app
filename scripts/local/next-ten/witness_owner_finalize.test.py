"""Negative coordinator boundaries and owned-file admin primitives only.

Primitive tests install a registry-local modeled authorization to isolate actual
fsync/atomic-rename/marker behavior. They never invoke successful finalize, mint a genuine
t1 authorization, prove a live Owner or grant operational admission.
"""
import ast
import os
from pathlib import Path
import stat
import tempfile
import threading
import unittest
from unittest.mock import patch
import witness_owner_finalize as final
import witness_owner_terminal_test_data as data

p=final.p


class FixedAdministrativeIO(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(temp.cleanup)
        self.repo=Path(temp.name).resolve();(self.repo/'.tmp').mkdir(mode=0o700)
        self.root=self.repo/'.tmp/w-0123456789abcdef'
        for target in (final.store.f,final.quarantine):
            patched=patch.object(target,'ROOT',self.repo);patched.start();self.addCleanup(patched.stop)
        self.base=final.store.directory(self.root,create=True)
        self.fd=os.open(self.base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        self.stage_open=True
        self.addCleanup(lambda:os.close(self.fd) if self.stage_open else None)
        self.marker=final.quarantine.begin(self.repo,attempt_root=self.root)
        self.addCleanup(lambda:self.marker.close_unknown() if not self.marker.closed else None)
        info=os.fstat(self.marker.directory);entry=final.store.paths(self.root)[1]['clearance']
        auth=object.__new__(final.SourceClearanceAuthorizationV2)
        for key,value in dict(_pid=os.getpid(),_thread=threading.get_ident(),_phase='ADMINISTRATIVE',
            _directory=self.fd,_directory_identity=(self.base.stat().st_dev,self.base.stat().st_ino),
            _root=self.root,_raw=p.canonical(data.fixture()['clearance']),_name=entry.name,
            _marker=self.marker,_marker_raw=self.marker.raw,_reference=None,_rename=final._prepare_rename(),
            _marker_projection=dict(dev=self.marker.inode[0],ino=self.marker.inode[1],
                directory_dev=info.st_dev,directory_ino=info.st_ino,sha256=p.digest(self.marker.raw))).items():
            object.__setattr__(auth,key,value)
        self.auth=auth;final._AUTHORIZATIONS[id(auth)]=auth;self.addCleanup(final._AUTHORIZATIONS.pop,id(auth))
        self.path=entry
    def test_actual_file_fsync_precedes_exclusive_final_and_directory_fsync(self):
        calls=[];sync=os.fsync;rename=final._rename_exclusive
        def synced(fd):calls.append('dirsync' if stat.S_ISDIR(os.fstat(fd).st_mode) else 'filesync');return sync(fd)
        def renamed(*args,**kwargs):calls.append('install');return rename(*args,**kwargs)
        with patch.object(final.os,'fsync',side_effect=synced),patch.object(final,'_rename_exclusive',side_effect=renamed):
            final._install(self.auth)
        self.assertEqual(calls,['filesync','install','dirsync'])
        self.assertEqual(self.path.read_bytes(),self.auth._raw);self.assertEqual(self.path.stat().st_nlink,1)
        self.assertTrue(final.quarantine.location(self.repo).exists())
    def test_file_fsync_failure_never_exposes_final_s(self):
        with patch.object(final.os,'fsync',side_effect=OSError('modeled fsync failure')),self.assertRaises(OSError):
            final._install(self.auth)
        self.assertFalse(self.path.exists());self.assertTrue(self.path.with_name(self.path.name+'.pending').exists())
        self.assertTrue(final.quarantine.location(self.repo).exists())
    def test_existing_final_s_is_never_replaced_or_adopted(self):
        self.path.write_bytes(b'foreign-existing-S');self.path.chmod(0o600)
        with self.assertRaises(FileExistsError):final._install(self.auth)
        self.assertEqual(self.path.read_bytes(),b'foreign-existing-S')
    def test_visible_s_directory_fsync_failure_preserves_valid_bytes_and_marker(self):
        sync=os.fsync
        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):raise OSError('modeled directory failure')
            return sync(fd)
        with patch.object(final.os,'fsync',side_effect=fail_directory),self.assertRaises(OSError):final._install(self.auth)
        self.assertEqual(self.path.read_bytes(),self.auth._raw);self.assertEqual(self.path.stat().st_nlink,1)
        self.assertFalse(self.path.with_name(self.path.name+'.pending').exists())
        self.assertTrue(final.quarantine.location(self.repo).exists())
    def test_crash_cut_immediately_after_atomic_rename_has_one_readable_final_link(self):
        rename=final._rename_exclusive
        def crash(auth,temporary):rename(auth,temporary);raise SystemExit('modeled crash after rename before dirsync')
        with patch.object(final,'_rename_exclusive',side_effect=crash),self.assertRaises(SystemExit):final._install(self.auth)
        self.assertEqual(self.path.stat().st_nlink,1)
        self.assertEqual(final.store._raw(self.path,base=self.base),self.auth._raw)
        self.assertFalse(self.path.with_name(self.path.name+'.pending').exists())
        self.assertTrue(final.quarantine.location(self.repo).exists())
    def test_rename_failure_preserves_only_pending_and_original_marker(self):
        with patch.object(final,'_rename_exclusive',side_effect=OSError('modeled rename failure')),self.assertRaises(OSError):
            final._install(self.auth)
        self.assertFalse(self.path.exists());self.assertTrue(self.path.with_name(self.path.name+'.pending').exists())
        self.assertTrue(final.quarantine.location(self.repo).exists())
    def test_actual_marker_writable_closed_field_and_owned_descriptor_cleanup(self):
        from contextlib import ExitStack
        from types import SimpleNamespace
        import fcntl
        handles=[];stack=ExitStack();self.addCleanup(stack.close)
        for role in ('controller','preview','witness'):
            path=self.repo/'.tmp'/('owned-'+role);path.write_bytes(b'');path.chmod(0o600)
            handle=path.open('a');fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB);handles.append(handle);stack.callback(handle.close)
        context=final.visibility.visibility(self.root,write=True);held=context.__enter__();visible_fd=held._fd
        # No Owner capability is minted: this is the existing admin primitive,
        # with a registry-local modeled S auth and actual owned kernel handles.
        owner=SimpleNamespace(_marker=self.marker,_visibility=held,
            _final_leases=SimpleNamespace(_closed=False,_stack=stack,_handles=tuple(handles)))
        object.__setattr__(self.auth,'_owner',owner)
        with patch.object(final.time,'monotonic',side_effect=AssertionError('NO_ADMIN_CLOCK')):final._close_owned(self.auth)
        self.stage_open=False
        self.assertIs(type(self.marker.closed),bool);self.assertTrue(self.marker.closed)
        self.assertNotIn('_closed',vars(self.marker));self.assertTrue(all(handle.closed for handle in handles))
        for fd in (self.fd,self.marker.directory,visible_fd):
            with self.assertRaises(OSError):os.fstat(fd)
        self.assertTrue(final.quarantine.location(self.repo).exists())
        # This ordinary context was not Source-retained by a genuine Owner.
        # Its own postcheck must refuse; no whole-finalizer success is claimed.
        with self.assertRaises(p.ProtocolError):context.__exit__(None,None,None)
    def test_exact_held_dir_marker_and_same_bytes_replacement_detection(self):
        final._marker_check(self.auth)
        path=final.quarantine.location(self.repo);path.rename(path.with_name('old-marker'))
        path.write_bytes(self.marker.raw);path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):final._marker_check(self.auth)
    def test_terminal_auth_cannot_repeat_effects(self):
        object.__setattr__(self.auth,'_phase','COMPLETE')
        with patch.object(final.os,'open',side_effect=AssertionError('NO_TERMINAL_OPEN')),self.assertRaises(p.ProtocolError):
            final._install(self.auth)


class CoordinatorBoundaries(unittest.TestCase):
    def test_records_forged_caps_and_plain_flags_cannot_start(self):
        with self.assertRaises(p.ProtocolError):final.SourceClearanceAuthorizationV2()
        for value in ({'actual_exit':0},None,object.__new__(final.SourceClearanceAuthorizationV2)):
            with patch.object(final.os,'open',side_effect=AssertionError('NO_UNAUTHENTICATED_IO')),\
              self.assertRaises(p.ProtocolError):final.finalize(value)
    def test_unlink_successors_have_no_semantic_clock_guard_restore_or_callback(self):
        tree=ast.parse(Path(final.__file__).read_bytes())
        function=next(row for row in tree.body if isinstance(row,ast.FunctionDef) and row.name=='_administer')
        body=next(row for row in function.body if isinstance(row,ast.Try)).body
        position=next(i for i,row in enumerate(body) if isinstance(row,ast.Expr) and isinstance(row.value,ast.Call)
            and isinstance(row.value.func,ast.Attribute) and row.value.func.attr=='unlink')
        attrs={row.attr for statement in body[position+1:] for row in ast.walk(statement) if isinstance(row,ast.Attribute)}
        self.assertFalse(attrs&{'guard','read_budget','source','observe','verify_owner_result','_restore_blocker','write'})
    def test_actual_open_crossing_expiry_does_not_write_any_body_or_ref(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as temp:
            base=Path(temp).resolve();path=base/'pending-record';clock=[599.9];opened=os.open
            def cross(name,*args,**kwargs):
                fd=opened(name,*args,**kwargs)
                if Path(name)==path:clock[0]=601.
                return fd
            with patch.object(final.store.time,'monotonic',side_effect=lambda:clock[0]),\
              patch.object(final.store.os,'open',side_effect=cross),self.assertRaises(p.ProtocolError):
                final.store._write(path,b'not-after-deadline',base=base,deadline=600.)
            self.assertEqual(path.read_bytes(),b'')


if __name__=='__main__':unittest.main(verbosity=2)
