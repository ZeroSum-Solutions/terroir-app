"""Kernel ownership leaf tests with genuine synthetic leases/parent, no Native proof."""
from copy import deepcopy
import importlib.util
import errno
import os
import threading
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_parent_visibility as lock
import witness_parent_authority as authority
import witness_parent_prepare as prepare
import witness_parent_containment as containment
import witness_broker_quarantine as q
import witness_original as original
import witness_protocol as p
import witness_ready_test_data as data

spec=importlib.util.spec_from_file_location('visibility_lease_model',Path(__file__).with_name('witness_parent_prepare.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


class Ownership(unittest.TestCase):
    def setUp(self):
        self.f=model.LeaseOwnership('test_fixed_source_provider_acquires_same_three_until_explicit_close')
        self.f.setUp();self.addCleanup(self.f.doCleanups);self.root=self.f.root
        self.leases=prepare.acquire_leases();self.addCleanup(self.close)
        self.attempt=self.root/'.tmp/w-0123456789abcdef'
        seen=self.f.example['guard'];expected=dict(epoch='prefixture',identities=seen['identities'],
            protected=seen['protected'],preservation=dict(version=2,epoch='prefixture',
            original=self.f.example['expected']['original']),observation={})
        self.parent=authority._mint(root=self.attempt,leases=self.leases,source=data.SOURCE,
            expected=expected,observer=object.__new__(original.OriginalObserver),
            files={'package.json':b'synthetic public'},binding=model.BINDING,creation_label='8'*64,
            expected_legacy={},deadline=10**12*1.0,daemon=object(),ctx=object())
        object.__setattr__(self.parent,'_phase','running');object.__setattr__(self.parent,'_writing','published')
        self.qpatch=patch.object(q,'ROOT',self.root);self.qpatch.start();self.addCleanup(self.qpatch.stop)
        self.marker=q.begin(self.root,attempt_root=self.attempt)
        object.__setattr__(self.parent,'_marker',self.marker)
        # Only external baseline/source observations are elided in this descriptor
        # leaf. No complete Native publication/backup/disposal is claimed.
        self.guard=patch.object(authority.ParentAuthority,'guard',return_value=self.parent)
        self.guard.start();self.addCleanup(self.guard.stop)

    def close(self):
        try:self.leases._close()
        except p.ProtocolError:pass # negative unknown-close test deliberately seals it
        if not self.marker.closed:self.marker.close_unknown()

    def retain(self):
        with lock.visibility(self.attempt,write=True) as value:
            self.assertIs(lock.retain(self.parent),value)
        return value

    def test_same_actual_ex_descriptor_remains_after_context_and_blocks_public_readers(self):
        value=self.retain();self.assertIs(lock.validate_held(self.parent),value)
        self.assertTrue(lock.writer_active(self.attempt));self.assertEqual(self.f.active,['controller','preview','witness'])
        with self.assertRaises(p.ProtocolError):
            with lock.visibility(self.attempt,write=False):pass
        object.__setattr__(self.parent,'_phase','published')
        with lock.parent_visibility(self.parent) as same:self.assertIs(same,value)
        self.assertEqual(os.fstat(value._fd).st_ino,value._identity[1])

    def test_forged_parent_cap_wrong_owner_and_replaced_lock_refuse(self):
        with self.assertRaises(p.ProtocolError):lock.retain({})
        value=self.retain();path=value._path
        path.rename(path.with_suffix('.retained'));path.write_bytes(b'foreign');path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):lock.validate_held(self.parent)
        with self.assertRaises(p.ProtocolError):lock.Visibility()

    def test_real_marker_release_keeps_restoration_fd_and_ex_owner_live(self):
        value=self.retain();self.marker.controller=SimpleNamespace(poll=lambda:0)
        self.marker.handles=[self.marker.controller]
        with patch.object(q,'_absent',return_value=True):
            self.assertIs(type(self.marker.finish_checked(self.parent)),float)
        self.assertFalse(self.marker.closed);self.assertFalse(q.location(self.root).exists())
        self.assertIs(lock.validate_held(self.parent),value)
        with self.assertRaises(p.ProtocolError):
            with lock.visibility(self.attempt,write=False):pass

    def test_stack_abandonment_restores_unknown_before_actual_lock_close(self):
        value=self.retain();q.location(self.root).unlink()
        self.leases._close()
        self.assertEqual(value._state,'CLOSED');self.assertTrue(self.marker.closed)
        self.assertEqual(q.location(self.root).read_bytes(),self.marker.raw)
        self.assertEqual(self.f.active,[])

    def test_disposal_directory_close_unknown_restores_while_same_ex_still_blocks(self):
        import witness_disposal_stages as stages
        value=self.retain();self.marker.controller=SimpleNamespace(poll=lambda:0)
        self.marker.handles=[self.marker.controller]
        with patch.object(q,'_absent',return_value=True):self.marker.finish_checked(self.parent)
        object.__setattr__(self.parent,'_phase','published')
        object.__setattr__(self.parent,'_disposal_deadline',10**12*1.0)
        disposable=q.begin(self.root,attempt_root=self.attempt)
        token=containment._mint_disposal(self.parent,disposable)
        object.__setattr__(token,'_clearing',(threading.get_ident(),123))
        actual_close=os.close;attempts=[]
        def fail_once(fd):
            if fd==disposable.directory:attempts.append(fd);raise OSError('MODELED_DIRECTORY_CLOSE_UNKNOWN')
            return actual_close(fd)
        # This descriptor-boundary leaf models the already-validated completed
        # stage; it does not claim a full retained-backup/CompletedDisposal graph.
        with patch.object(stages,'validate_completed_disposal'),patch.object(q.os,'close',side_effect=fail_once),\
          self.assertRaises(q.RemovalPersistenceError) as raised:
            disposable.finish_disposal(self.parent,token,object())
        self.assertEqual(attempts,[disposable.directory])
        self.assertTrue(raised.exception.restoration['restored_durable'])
        self.assertEqual(q.location(self.root).read_bytes(),disposable.raw)
        self.assertEqual(value._state,'OPEN');self.assertTrue(disposable.closed)
        with self.assertRaises(p.ProtocolError):
            with lock.visibility(self.attempt,write=False):pass
        # Injected close never executed; explicit unit-owned descriptor cleanup.
        actual_close(disposable.directory)

    def test_unknown_close_never_retries_the_numeric_fd_or_claims_a_durable_failure(self):
        value=self.retain();real=os.close;attempts=[]
        def failed(fd):
            if fd==value._fd:attempts.append(fd);raise OSError('MODELED_CLOSE_UNKNOWN')
            return real(fd)
        with patch.object(lock.os,'close',side_effect=failed),self.assertRaises(OSError):lock._abandon(self.parent,value)
        self.assertEqual(attempts,[value._fd]);self.assertEqual(value._state,'CLOSE_UNKNOWN')
        with patch.object(lock.os,'close',side_effect=AssertionError('NO FD RETRY')):
            with self.assertRaises(p.ProtocolError):lock._abandon(self.parent,value)
        self.assertTrue(q.location(self.root).exists())
        real(value._fd) # explicit unit-owned model: the injected close did not execute

    def test_failed_disposal_restoration_keeps_ex_when_old_publication_marker_is_closed(self):
        import witness_disposal_stages as stages
        value=self.retain();self.marker.controller=SimpleNamespace(poll=lambda:0)
        self.marker.handles=[self.marker.controller]
        with patch.object(q,'_absent',return_value=True):self.marker.finish_checked(self.parent)
        self.marker.close_unknown() # Exact reviewed sequence: old marker cannot restore.
        object.__setattr__(self.parent,'_phase','published')
        object.__setattr__(self.parent,'_disposal_deadline',10**12*1.0)
        disposable=q.begin(self.root,attempt_root=self.attempt)
        token=containment._mint_disposal(self.parent,disposable)
        real_close=os.close;real_open=os.open;closed=[]
        def close_then_raise(fd):
            if fd==disposable.directory:
                closed.append(fd);real_close(fd);raise OSError(errno.EIO,'MODELED_CLOSE_AFTER_RELEASE')
            return real_close(fd)
        def no_restore(path,flags,*args,**kwargs):
            if Path(path)==q.location(self.root).parent and flags&os.O_DIRECTORY:
                raise OSError(errno.EMFILE,'MODELED_NO_RESTORATION_DESCRIPTOR')
            return real_open(path,flags,*args,**kwargs)
        # Descriptor failure leaf only: completed-backup validation is external
        # to this test and supplies no full Native/CompletedDisposal proof.
        with patch.object(stages,'validate_completed_disposal'),\
          patch.object(q.os,'close',side_effect=close_then_raise),\
          patch.object(q.os,'open',side_effect=no_restore),self.assertRaises(q.RemovalPersistenceError) as error:
            containment.finish_disposal(token,object())
        self.assertFalse(error.exception.restoration['restored_durable'])
        self.assertTrue(token._closed);self.assertTrue(self.marker.closed)
        self.assertFalse(q.location(self.root).exists());self.assertEqual(closed,[disposable.directory])
        self.assertTrue(containment.disposal_restoration_unknown(self.parent))
        with patch.object(lock.os,'close',side_effect=AssertionError('NO_EX_CLOSE_WITHOUT_DURABLE_BLOCKER')),\
          self.assertRaises(p.ProtocolError):self.leases._close()
        self.assertEqual(value._state,'RESTORATION_UNKNOWN')
        self.assertEqual(os.fstat(value._fd).st_ino,value._identity[1])
        with self.assertRaises(p.ProtocolError):
            with lock.visibility(self.attempt,write=False):pass
        real_close(value._fd) # Only this synthetic test owns this retained handle.


if __name__=='__main__':unittest.main(verbosity=2)
