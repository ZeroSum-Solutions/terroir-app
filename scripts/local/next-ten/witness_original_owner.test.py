"""Retained-baseline constructor with actual temp leases; no live Owner proof.

The registry-local Owner model has no actual P wait/EX/marker provenance. These
checks cover the fixed constructor/guards, not successful _chain or admission.
"""
from contextlib import ExitStack
from copy import deepcopy
import importlib.util
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_original as original
import witness_owner_final_fresh as fresh
import witness_parent_prepare as prepare
import witness_parent_owner as outer
import witness_broker_quarantine as quarantine
import witness_owner_terminal_test_data as terminal_data
import owner_test_data

p=original.p
spec=importlib.util.spec_from_file_location('original_owner_recipe',Path(__file__).with_name('witness_original.test.py'))
data=importlib.util.module_from_spec(spec);spec.loader.exec_module(data)


class CapturedOriginal(unittest.TestCase):
    def setUp(self):
        self.effects=ExitStack();self.addCleanup(self.effects.close)
        self.example=owner_test_data.ready.example() # Public Source fixture before temp-root IO modeling.
        root=Path(self.effects.enter_context(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
        self.root=root
        (root/'.tmp').mkdir(mode=0o700);self.deadline=time.monotonic()+30.
        self.module=original.completion_module()
        self.effects.enter_context(patch.object(prepare.f,'ROOT',root))
        self.effects.enter_context(patch.object(self.module.f.p,'ROOT',root))
        self.effects.enter_context(patch.object(quarantine,'ROOT',root))
        self.effects.enter_context(patch.object(self.module.f.p,'quarantine_module',return_value=quarantine))
        self.effects.enter_context(patch.object(original,'completion_module',return_value=self.module))
        self.leases=prepare.acquire_leases(deadline=self.deadline);self.effects.callback(self.leases._stack.close)
        self.owner=object.__new__(outer.Owner)
        for key,value in dict(_pid=os.getpid(),_phase='TERMINAL_LOCKED',_returned=True,_epoch='prefixture',
            _child=SimpleNamespace(returncode=0),_known_waits=({'actual_exit':0},),
            _publication_anchor=p.canonical(dict(deadline_ns=int(self.deadline*1e9))),
            _wait_completed_ns=time.monotonic_ns(),_visibility=None,_marker=None,_final_leases=self.leases).items():
            object.__setattr__(self.owner,key,value)
        outer._OWNERS[id(self.owner)]=self.owner;self.effects.callback(outer._OWNERS.pop,id(self.owner))
        self.effects.callback(lambda:fresh._STATES.pop(id(self.owner),None))
        protected=dict(ids=dict(containers=[],networks=[],volumes=[]),containers={},networks={},volumes={})
        observation=dict(preservation=dict(journal_sha256='a'*64,identities_sha256='b'*64,
            protected_sha256=p.digest(p.canonical(protected))),protected=protected,identities={'model':'original'})
        self.expected=dict(epoch='prefixture',identities=observation['identities'],protected=protected,
            preservation=dict(version=2,epoch='prefixture',original=data.recipe()),observation=observation)
    def inside(self,function):
        # End deliberately without a result: this model must never become VERIFIED.
        with self.assertRaisesRegex(RuntimeError,'END_CONSTRUCTOR_MODEL'):
            with fresh._operation(self.owner):
                fresh._STATES[id(self.owner)]['inputs']=p.canonical({'before':{'expected_installed':self.expected}})
                function();raise RuntimeError('END_CONSTRUCTOR_MODEL')
        self.assertEqual(self.owner._phase,'UNKNOWN')
    def test_seeded_exact_original_spec_and_protected_projection_before_private_read(self):
        def check():
            with patch.object(self.module.f,'private_bounded',side_effect=AssertionError('NO_FIRST_READ_BASELINE')),\
              patch.object(self.module.f.r,'owned',side_effect=AssertionError('NO_FIRST_READ_BASELINE')):
                observer=original.owner_observer(self.owner)
            self.assertEqual(observer._spec,data.recipe())
            self.assertEqual(observer._baseline_ids,self.expected['protected']['ids'])
            self.assertEqual(observer._baseline_projection,self.expected['protected'])
            self.assertEqual(observer._owner_expected_observation,p.canonical(self.expected['observation']))
            self.assertEqual(observer._bound(),self.owner.effect_deadline())
            self.expected['protected']['ids']['volumes'].append('late-added')
            self.assertEqual(observer._baseline_ids['volumes'],[])
        self.inside(check)
    def test_no_operation_and_ready_tag_refuse_before_source_constructor(self):
        with patch.object(original,'OriginalObserver',side_effect=AssertionError('NO_UNBOUND_CONSTRUCTOR')),\
          self.assertRaises(p.ProtocolError):original.owner_observer(self.owner)
        self.expected['epoch']='ready';object.__setattr__(self.owner,'_epoch','ready')
        def check():
            with patch.object(original,'OriginalObserver',side_effect=AssertionError('NO_READY_FALLBACK')),\
              self.assertRaises(p.ProtocolError):original.owner_observer(self.owner)
        self.inside(check)
    def test_mismatch_and_missing_full_spec_refuse_before_constructor(self):
        self.expected['preservation']['original']={'hash':'a'*64}
        def check():
            with patch.object(original,'OriginalObserver',side_effect=AssertionError('NO_HASH_SPEC_ADOPTION')),\
              self.assertRaises(p.ProtocolError):original.owner_observer(self.owner)
        self.inside(check)
    def test_lease_close_and_expiry_revoke_later_observer_guard(self):
        def check():
            observer=original.owner_observer(self.owner)
            with patch.object(original.time,'monotonic',return_value=self.deadline+1),self.assertRaises(p.ProtocolError):
                observer._bound()
            self.leases._handles[0].close()
            with self.assertRaises(p.ProtocolError):observer._bound()
        self.inside(check)
    def test_actual_getter_passes_retained_before_identities_to_real_validator(self):
        from datetime import datetime,timedelta,timezone
        store=fresh.store;root=self.root/'.tmp/w-0123456789abcdef'
        at=lambda seconds:(datetime(2026,10,16,tzinfo=timezone.utc)+timedelta(seconds=seconds)).isoformat()
        with patch.object(owner_test_data.ready,'example',return_value=self.example):
            _launch,before=owner_test_data.baseline(root,epoch='prefixture',at=at)
        f=terminal_data.fixture();before.update(owner_launch=f['launch_ref'],owner_handoff=f['before']['owner_handoff'],
            owner_nonce=f['before']['owner_nonce'],preparation_completed_at=at(1),
            source_refs={'src/types/database.ts':dict(path=str(store.source_directory(root)/'0000.source'),sha256='0'*64)})
        published={**f['published'],'binding':before['binding']}
        base=store.directory(root,create=True)
        put=lambda stage,value:store._write(store.paths(root)[1][stage],p.canonical(value),base=base,deadline=self.owner.effect_deadline())
        before_ref=put('before',before);published['before']=before_ref;published_ref=put('published',published)
        for key,value in dict(_root=root,_source=before['expected_source'],_files={},_launch={'source_files':{}},
            _launch_ref=f['launch_ref'],_handoff={},_handoff_ref=f['before']['owner_handoff'],
            _parent_before=p.canonical(before),_parent_before_ref=p.canonical(before_ref),
            _parent_published=p.canonical(published),_parent_published_ref=p.canonical(published_ref),
            _publication_anchor_ref=p.canonical(f['anchor_ref']),_notice=b'{}',_publication_ack=b'{}',
            _wait_started_ns=time.monotonic_ns()).items():object.__setattr__(self.owner,key,value)
        actual=store.validate_before;seen=[]
        def stop_after_real_before(value,**kwargs):
            seen.append(deepcopy(kwargs['identities']));actual(value,**kwargs)
            raise RuntimeError('STOP_AFTER_REAL_BEFORE')
        def check():
            with patch.object(store,'validate_before',side_effect=stop_after_real_before),\
              self.assertRaisesRegex(RuntimeError,'STOP_AFTER_REAL_BEFORE'):
                fresh.owner_backup_inputs(self.owner)
        self.inside(check)
        self.assertEqual(seen,[before['expected_installed']['identities']])


if __name__=='__main__':unittest.main(verbosity=2)
