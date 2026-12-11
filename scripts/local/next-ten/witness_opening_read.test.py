"""Isolated real-kernel custody tests; no private runtime input or graph verdict."""
from contextlib import contextmanager,ExitStack
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import fcntl
import json
import os
import tempfile
import threading
import time
import unittest
import schema_admission as schema
import witness_opening_read as opening
import witness_entry_policy as policy
import witness_profile as f
import witness_broker_quarantine as q

SOURCE={'revision':'a'*40,'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'}
IDS={'db':'d'*64}


class Custody(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir="/private/tmp");self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        (self.root/'.tmp').mkdir(mode=0o700);self.goal=self.root/'goal';self.goal.mkdir(mode=0o700)
        self.binding=self.goal/'binding.json'
        self.ref=dict(path=str(self.root/'.tmp/w-0123456789abcdef/conformance.json'),sha256='a'*64)
        self.binding.write_text(json.dumps({'witness':self.ref}));self.binding.chmod(0o600)
        self.lock=self.root/'.tmp/next-ten-witness-publication.lock';self.lock.touch(mode=0o600)
        self.names=[]
        @contextmanager
        def lease(name,*,deadline=None):
            self.names.append(name);path=self.root/'.tmp'/('next-ten-20261014-'+name+'.lock')
            with os.fdopen(os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600),'a') as stream:
                fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB);yield stream
        def regular(path,*args,**kwargs):return path.read_bytes()
        profile=SimpleNamespace(ROOT=self.root,lease=lease,validate=lambda **_:None)
        self.c=SimpleNamespace(GOAL=self.goal,f=SimpleNamespace(p=profile),types=SimpleNamespace(
            SCHEMA_BINDING=self.binding,c=SimpleNamespace(regular=regular)))
        self.patches=ExitStack();self.addCleanup(self.patches.close)
        for target,name,value in ((f,'ROOT',self.root),(q,'ROOT',self.root),(schema,'_legacy',lambda:self.c)):
            self.patches.enter_context(patch.object(target,name,value))
        self.values=[]
        self.addCleanup(self.close_values)
    def close_values(self):
        for value in self.values:
            if value._phase!='CLOSED':value.close()
    def make(self,purpose='auth'):
        value=opening.open_entry(purpose=purpose,deadline=time.monotonic()+30)
        self.values.append(value);return value
    def bind(self,value):return opening._bind(value,source=SOURCE,state={'identities':IDS})
    def test_policy_is_exact_effective04_no_old_hash_union(self):
        self.assertEqual(policy.record()['policy_id'],'next-ten-authority-v3-2')
        self.assertEqual(policy.POLICY_SHA256,'b2f1742fdec1bcae352a4009d80ccd6b9c8aad7b86dea7613cc6e8d409ae791f')
    def test_auth_two_roles_and_same_real_sh_until_close(self):
        value=self.make();self.bind(value)
        self.assertEqual(self.names,['controller','witness']);self.assertEqual(value.identities,IDS)
        with self.lock.open('r+') as other:
            with self.assertRaises(BlockingIOError):fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
            value.close();fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def test_bootstrap_genuinely_takes_preview_and_describes_data(self):
        value=self.make('bootstrap');self.bind(value);self.assertIs(opening.require_three(value),value)
        self.assertEqual(self.names,['controller','preview','witness'])
        data=opening.describe(value);self.assertEqual(data['publication']['mode'],'SH')
        self.assertEqual(tuple(row['name'] for row in data['roles']),policy.PURPOSE_ROLES['bootstrap'])
        with self.assertRaises(ValueError):opening.guard(SimpleNamespace(**data))
    def test_preview_contention_refuses_bootstrap_no_two_role_fallback(self):
        path=self.root/'.tmp/next-ten-20261014-preview.lock';path.touch(mode=0o600)
        with path.open('r+') as other:
            fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):self.make('bootstrap')
        self.assertEqual(self.names,['controller','preview'])
    def test_nonconstructible_foreign_closed_and_cross_thread_caps(self):
        with self.assertRaisesRegex(ValueError,'UNSUPPORTED'):opening.OpeningRead()
        value=self.make();errors=[]
        worker=threading.Thread(target=lambda:self.thread_guard(value,errors));worker.start();worker.join()
        self.assertEqual(errors,['BINDING']);value.close()
        with self.assertRaisesRegex(ValueError,'BINDING'):opening.guard(value)
    @staticmethod
    def thread_guard(value,errors):
        try:opening.guard(value)
        except ValueError as e:errors.append(str(e))
    def test_same_bytes_new_binding_inode_is_not_accepted(self):
        value=self.make();body=self.binding.read_bytes();self.binding.unlink()
        self.binding.write_bytes(body);self.binding.chmod(0o600)
        with self.assertRaisesRegex(ValueError,'IDENTITY'):value.guard()
        self.assertEqual(value._phase,'FAILED')
    def test_changed_bytes_and_restore_cannot_revive_failed_custody(self):
        value=self.make();body=self.binding.read_bytes();self.binding.write_bytes(body+b' ')
        with self.assertRaisesRegex(ValueError,'HASH'):value.guard()
        self.binding.write_bytes(body)
        with self.assertRaisesRegex(ValueError,'BINDING'):value.guard()
    def test_actual_binding_and_publication_handle_must_remain_open(self):
        value=self.make();value._binding.close()
        with self.assertRaises(ValueError):value.guard()
    def test_bootstrap_leftover_blocker_refuses_auth_browser_bootstrap_before_leases(self):
        path=self.root/'.tmp'/policy.BOOTSTRAP_BLOCKER;path.write_text('denial not authority');path.chmod(0o600)
        for purpose in ('auth','browser','bootstrap'):
            with self.subTest(purpose=purpose),self.assertRaisesRegex(ValueError,'EXISTS'):self.make(purpose)
        self.assertEqual(self.names,[])
    def test_quarantine_marker_blocks_before_any_role_or_binding_read(self):
        (self.root/'.tmp'/q.NAME).touch(mode=0o600)
        with patch.object(self.c.types.c,'regular',side_effect=AssertionError('no route IO')):
            with self.assertRaisesRegex(ValueError,'EXISTS'):self.make()
    def test_expiry_is_original_and_refuses_before_next_read(self):
        value=self.make();old=value.deadline
        with patch.object(opening.time,'monotonic',return_value=old+1):
            with self.assertRaisesRegex(ValueError,'LIMIT'):value.guard()
        self.assertEqual(value.deadline,old)
    def test_three_role_requirement_never_upgrades_auth_custody(self):
        value=self.make();self.bind(value)
        with self.assertRaisesRegex(ValueError,'BINDING'):opening.require_three(value)
        self.assertEqual(self.names,['controller','witness'])
    def test_symlink_binding_refuses_no_follow(self):
        old=self.goal/'other';self.binding.rename(old);self.binding.symlink_to(old)
        with self.assertRaises(OSError):self.make()
    def test_role_file_replacement_refuses_even_with_identical_mode(self):
        value=self.make();path=self.root/'.tmp/next-ten-20261014-controller.lock'
        path.unlink();path.touch(mode=0o600)
        with self.assertRaisesRegex(ValueError,'IDENTITY'):value.guard()


if __name__=='__main__':unittest.main()
