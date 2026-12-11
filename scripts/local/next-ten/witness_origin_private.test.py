"""Private-cap boundaries and real inherited-pipe liveness; not a Ready graph."""
import importlib.util
import math
import os
from pathlib import Path
import time
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock,patch
import witness_origin_private as origin
import witness_admission as admission
import witness_protocol as p
import witness_parent_store as store


def load(name):
    spec=importlib.util.spec_from_file_location(name.replace('.','_'),Path(__file__).with_name(name))
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value


class PrivateBoundaries(unittest.TestCase):
    def test_internal_mint_rejects_fake_owner_before_facts_or_private_io(self):
        for owner in ({},None,object()):
            with patch.object(p,'canonical',side_effect=AssertionError('NO_FACT_SERIALIZATION')),\
              self.assertRaises(p.ProtocolError):origin._mint(owner,{})
    def test_no_constructor_or_json_cap_can_reach_marker_source_or_private_store(self):
        with self.assertRaises(p.ProtocolError):origin.PriorOriginRead()
        for cap in ({},None,object(),object.__new__(origin.PriorOriginRead)):
            with self.subTest(type=type(cap).__name__),patch.object(Path,'lstat',side_effect=AssertionError('NO_PRIVATE_IO')),\
              self.assertRaises(p.ProtocolError):origin.guard(cap)
            with patch.object(store,'read_stage',side_effect=AssertionError('NO_PARENT_STORE')),\
              self.assertRaises(p.ProtocolError):origin.load_registered(cap,{},expected_source={},expected_epoch='ready',
                  identities={},current_engine_source_reader=lambda _:b'')
    def test_three_roles_are_fixed_and_no_callback_or_arbitrary_command_selects_one(self):
        self.assertEqual(origin._ROLES,('current_binding','w0','types_write'))
        for role in ('other','ready','w0/../../private',{},True):
            with patch.object(origin,'guard',side_effect=AssertionError('NO_OWNER_READ')),self.assertRaises(p.ProtocolError):
                origin.registered({}, {},role=role,source={},identities={},source_reader=lambda _:b'',reader=lambda _:b'')
    def test_public_registered_signature_has_no_private_or_marker_bypass(self):
        import inspect
        self.assertNotIn('private',inspect.signature(admission.registered).parameters)
        self.assertNotIn('private',inspect.signature(store.load).parameters)
        self.assertNotIn('ignore',inspect.signature(store.load).parameters)
    def test_prior_role_filter_rejects_own_root_before_any_future_s_read(self):
        import witness_parent_ready as ready
        prior=ready.f.ROOT/'.tmp'/('w-'+'a'*16);active=ready.f.ROOT/'.tmp'/('w-'+'b'*16)
        prep=ready._begin(active)
        ref=dict(path=str(prior/'conformance.json'),sha256='c'*64)
        facts=dict(roles={role:dict(ref=ref,source={},epoch='prefixture') for role in origin._ROLES})
        cap=origin._mint(prep,facts)
        with patch.object(store,'read_stage',side_effect=AssertionError('NO_FUTURE_S_READ')):
            origin._prior_root(prior,cap)
            for root in (active,ready.f.ROOT/'.tmp'/('w-'+'d'*16)):
                with self.subTest(root=root),self.assertRaises(p.ProtocolError):origin._prior_root(root,cap)
    def test_genuine_prefixture_child_pipe_is_live_but_cannot_mint_ready_origin(self):
        model=load('witness_runtime_v2.test.py')
        fixture=model.AdmissionV2('test_actual_source_store_and_inherited_pipe_identity_mint_only_v2_admission')
        fixture.setUp();self.addCleanup(fixture.doCleanups)
        cap=fixture.admit();self.addCleanup(cap.broker.close)
        fixture.pipes.request_write=fixture.pipes.response_read=None
        self.assertIsNone(origin._pipe(cap))
        with patch.object(store,'read_stage',side_effect=AssertionError('NO_READY_PRIVATE_READ')),self.assertRaises(p.ProtocolError):
            origin.for_child(cap,deadline=time.monotonic()+10)
        os.close(fixture.pipes.response_write);fixture.pipes.response_write=None
        with self.assertRaises(p.ProtocolError):origin._pipe(cap)

    def test_actual_broker_fd_replacement_or_unexpected_response_is_not_parent_continuity(self):
        model=load('witness_runtime_v2.test.py')
        fixture=model.AdmissionV2('test_actual_source_store_and_inherited_pipe_identity_mint_only_v2_admission')
        fixture.setUp();self.addCleanup(fixture.doCleanups)
        cap=fixture.admit();self.addCleanup(cap.broker.close)
        fixture.pipes.request_write=fixture.pipes.response_read=None
        os.write(fixture.pipes.response_write,b'not a pending command response')
        with self.assertRaises(p.ProtocolError):origin._pipe(cap)

class ChildMarker(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.directory=self.root/'.tmp';self.directory.mkdir(mode=0o700)
        import witness_broker_quarantine as q
        self.qpatch=patch.object(q,'ROOT',self.root);self.qpatch.start();self.addCleanup(self.qpatch.stop)
        self.path=q.location(self.root);self.path.write_bytes(b'fixed synthetic preparation marker');self.path.chmod(0o600)
        info=self.path.stat();directory=self.directory.stat()
        self.expected=dict(dev=info.st_dev,ino=info.st_ino,directory_dev=directory.st_dev,
            directory_ino=directory.st_ino,sha256=p.digest(self.path.read_bytes()))
        self.patch=patch.object(origin.f,'ROOT',self.root);self.patch.start();self.addCleanup(self.patch.stop)
    def test_exact_fixed_directory_and_marker_are_read_through_same_pinned_descriptors(self):
        origin._child_marker(self.expected)
        for key in ('dev','ino','directory_dev','directory_ino'):
            wrong=dict(self.expected);wrong[key]+=1
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):origin._child_marker(wrong)
    def test_hash_mode_symlink_and_directory_replacement_refuse(self):
        self.path.write_bytes(b'changed')
        with self.assertRaises(p.ProtocolError):origin._child_marker(self.expected)
        self.path.write_bytes(b'fixed synthetic preparation marker');self.path.chmod(0o644)
        with self.assertRaises(p.ProtocolError):origin._child_marker(self.expected)
        self.path.chmod(0o600);saved=self.path.with_name('saved');self.path.rename(saved);self.path.symlink_to(saved)
        with self.assertRaises((p.ProtocolError,OSError)):origin._child_marker(self.expected)
        self.path.unlink();saved.rename(self.path)
        self.directory.rename(self.root/'retained');self.directory.mkdir(mode=0o700)
        with self.assertRaises(p.ProtocolError):origin._child_marker(self.expected)
    def test_marker_replacement_during_read_refuses_without_reading_a_selected_path(self):
        original=os.fdopen
        def opened(fd,*args,**kwargs):
            stream=original(fd,*args,**kwargs)
            self.path.rename(self.path.with_name('old-marker'))
            self.path.write_bytes(b'fixed synthetic preparation marker');self.path.chmod(0o600)
            return stream
        with patch.object(origin.os,'fdopen',side_effect=opened),self.assertRaises(p.ProtocolError):
            origin._child_marker(self.expected)



class Deadlines(unittest.TestCase):
    def close_expired_scope(self,context):
        # The new retained SH lifetime truthfully reports its expired final
        # observation while ExitStack still releases actual owned descriptors.
        with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):context.close()
        self.assertTrue(context._closed)
    def test_stage_read_crossing_active600_stops_before_decode_or_next_read(self):
        clock=[599.9];root=store.f.ROOT/'.tmp'/('w-'+'a'*16)
        def slow(*args,**kwargs):clock[0]=601.0;return b'{}\n'
        with patch.object(store.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(store,'directory'),patch.object(store,'_raw',side_effect=slow) as read,\
          patch.object(store,'_json',side_effect=AssertionError('NO_LATE_DECODE')),self.assertRaises(p.ProtocolError):
            store.read_stage(root,'before',deadline=600.0)
        self.assertEqual(read.call_count,1)
        with patch.object(store.time,'monotonic',return_value=601.0),\
          patch.object(store,'directory',side_effect=AssertionError('NO_LATE_PRIVATE_IO')),self.assertRaises(p.ProtocolError):
            store.read_stage(root,'before',deadline=600.0)
    def test_private_loader_propagates_same_active_deadline_to_authority(self):
        from contextlib import nullcontext
        import witness_parent_ready as ready
        import witness_parent_authority as authority
        root=ready.f.ROOT/'.tmp'/('w-'+'a'*16);ref=dict(path=str(root/'conformance.json'),sha256='b'*64)
        facts=dict(roles={role:dict(ref=ref,source={},epoch='prefixture') for role in origin._ROLES},identities={'fixed':'model'})
        with tempfile.TemporaryDirectory(dir='/private/tmp') as temp,patch.object(ready.f,'ROOT',Path(temp).resolve()):
            prep=ready._begin(ready.f.ROOT/'.tmp'/('w-'+'b'*16));cap=origin._mint(prep,facts)
        seen=[];clock=[599.9]
        def guard(value,*,scope_deadline=None):
            self.assertIs(value,cap);seen.append(scope_deadline);store.budget(scope_deadline)
        def slow(*args,**kwargs):
            self.assertEqual(kwargs['deadline'],600.0);clock[0]=601.0;raise p.ProtocolError('LIMIT')
        # Only elapsed external-load failure is modeled. No RegisteredWitness or graph result is minted.
        with patch.object(origin,'guard',side_effect=guard),patch.object(store,'visibility',return_value=nullcontext()),\
          patch.object(store.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(Path,'lstat',side_effect=FileNotFoundError),patch.object(authority,'_load_registered',side_effect=slow),\
          self.assertRaises(p.ProtocolError):origin.load_registered(cap,ref,expected_source={},expected_epoch='prefixture',
                identities=facts['identities'],current_engine_source_reader=lambda _:b'',deadline=600.0)
        self.assertTrue(seen);self.assertTrue(all(value==600.0 for value in seen))
    def test_private_origin_final_guard_cannot_outlive_explicit_active_scope(self):
        clock=[599.9];calls=[]
        def last(_value,*,scope_deadline):
            calls.append(scope_deadline)
            if len(calls)==2:clock[0]=601.0
        # Deadline-only negative: the subgraph result is deliberately irrelevant.
        with patch.object(admission.time,'monotonic',side_effect=lambda:clock[0]),\
          patch.object(origin,'guard',side_effect=last),patch.object(admission,'_verify_origin',return_value={}),\
          self.assertRaises(p.ProtocolError):
            admission.verify_origin_private(object(),{},expected={},identities={},target=None,
                source_reader=lambda _:b'',reader=lambda _:b'',deadline=600.0)
        self.assertEqual(calls,[600.0,600.0])
    def test_real_scope_final_private_guard_cannot_return_at601_or_mint_a_run(self):
        import schema_admission as schema
        import admission_evidence as evidence
        model=load('schema_admission.test.py');fixture=model.Scope('test_other_entry_scopes_own_three_leases_in_fixed_order')
        fixture.setUp();self.addCleanup(fixture.doCleanups);clock=[0.0]
        with patch.object(schema.time,'monotonic',side_effect=lambda:clock[0]):
            context=schema.entry_scope(purpose='types');self.addCleanup(self.close_expired_scope,context)
            context._origin_private=object();calls=[]
            def slow_guard(value,*,scope_deadline):
                self.assertIs(value,context._origin_private);self.assertEqual(scope_deadline,context.deadline)
                calls.append(scope_deadline)
                if len(calls)==2:clock[0]=601.0
            # Models only elapsed time at the final guard; no Origin/graph verdict.
            with patch.object(origin,'guard',side_effect=slow_guard):
                for action in (context.guard_metadata,lambda:context.bind_run(evidence.run_binding(
                        purpose='types',criterion='check',challenge='a'*32))):
                    calls.clear();clock[0]=599.9
                    with self.assertRaises(p.ProtocolError):action()
                    self.assertEqual(calls,[600.0,600.0]);self.assertIsNone(context._run)
    def test_bind_run_fsync_crossing_original_scope_deadline_refuses_return(self):
        import schema_admission as schema
        import admission_evidence as evidence
        model=load('schema_admission.test.py');fixture=model.Scope('test_other_entry_scopes_own_three_leases_in_fixed_order')
        fixture.setUp();self.addCleanup(fixture.doCleanups);clock=[0.0]
        with patch.object(schema.time,'monotonic',side_effect=lambda:clock[0]):
            context=schema.entry_scope(purpose='types');self.addCleanup(self.close_expired_scope,context);clock[0]=599.9
            def delayed(_):clock[0]=601.0
            with patch.object(schema.os,'fsync',side_effect=delayed),self.assertRaises(p.ProtocolError):
                context.bind_run(evidence.run_binding(purpose='types',criterion='check',challenge='b'*32))
    def test_historical_migration_data_reads_inherit_the_original_scope_deadline(self):
        model=load('witness_admission.test.py');value,_=model.fixture()
        raw=b'fixed synthetic migration Source'
        for row in value['migrations']:row['sha256']=p.digest(raw)
        clock=[9.0];reads=[]
        def read(name,*,deadline):
            self.assertEqual(deadline,10.0);reads.append(name)
            if len(reads)==140:clock[0]=11.0
            return raw
        with patch.object(admission.time,'monotonic',side_effect=lambda:clock[0]),self.assertRaises(p.ProtocolError):
            admission.migration_bytes(value,admission._budget_reader(read,10.0))
        self.assertEqual(reads,[row['path'] for row in value['migrations']])
    def test_near_expiry_reader_does_not_return_after_original_window(self):
        clock=[9.0]
        def read(_,*,deadline):
            self.assertEqual(deadline,10.0);clock[0]=11.0;return b'actual bounded synthetic bytes'
        with patch.object(admission.time,'monotonic',side_effect=lambda:clock[0]):
            reader=admission._budget_reader(read,10.0)
            with self.assertRaises(p.ProtocolError):reader('fixed-role')
    def test_expired_original_window_refuses_before_any_reader_or_registration(self):
        reader=Mock(side_effect=AssertionError('NO_LATE_READER'))
        with patch.object(admission.time,'monotonic',return_value=10.0),self.assertRaises(p.ProtocolError):
            admission.registered({},source={},identities={},source_reader=reader,reader=reader,deadline=10.0)
        reader.assert_not_called()
    def test_standalone_historical_none_does_not_mint_or_refresh_a_live_deadline(self):
        reader=lambda _:b'bounded synthetic bytes'
        with patch.object(admission.time,'monotonic',side_effect=AssertionError('NO_NEW_WINDOW')):
            self.assertIs(admission._budget_reader(reader,None),reader)
        for invalid in (True,10,float('nan'),float('inf'),{}):
            with self.subTest(invalid=type(invalid).__name__),self.assertRaises(p.ProtocolError):admission._budget_reader(reader,invalid)


class BindingIdentity(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.goal=Path(self.temp.name).resolve();self.path=self.goal/'binding.json'
        self.raw=b'{"fixed":"synthetic binding bytes"}\n';self.path.write_bytes(self.raw);self.path.chmod(0o600)
        self.contract=load('verify_contract.py')
        self.c=SimpleNamespace(GOAL=self.goal,types=SimpleNamespace(c=self.contract,SCHEMA_BINDING=self.path))
    def test_retained_raw_and_inode_accept_only_the_same_actual_binding(self):
        raw,identity=origin._binding(self.c);self.assertEqual(raw,self.raw)
        self.assertEqual(origin._binding(self.c,expected=identity),(raw,identity))
        self.path.rename(self.goal/'old-binding.json');self.path.write_bytes(raw);self.path.chmod(0o600)
        with patch.object(self.contract,'regular',side_effect=AssertionError('NO_REPLACED_BINDING_READ')),\
          self.assertRaises(p.ProtocolError):origin._binding(self.c,expected=identity)
    def test_same_byte_replacement_after_actual_open_is_rejected(self):
        fdopen=os.fdopen
        def replaced(*args):
            stream=fdopen(*args);self.path.rename(self.goal/'old-binding.json')
            self.path.write_bytes(self.raw);self.path.chmod(0o600);return stream
        with patch.object(origin.os,'fdopen',side_effect=replaced),self.assertRaises(p.ProtocolError):
            origin._binding(self.c)
    def test_B_descriptor_restored_to_A_path_before_poststat_still_refuses(self):
        old=self.path.stat();opened=os.open;replacement=self.goal/'other.json'
        replacement.write_bytes(self.raw);replacement.chmod(0o600)
        def substitute(path,*args,**kwargs):
            self.path.rename(self.goal/'retained-A.json');replacement.rename(self.path)
            descriptor=opened(path,*args,**kwargs)
            self.path.rename(replacement);(self.goal/'retained-A.json').rename(self.path)
            return descriptor
        with patch.object(origin.os,'open',side_effect=substitute),self.assertRaises(p.ProtocolError):origin._binding(self.c)
        self.assertEqual(self.path.stat().st_ino,old.st_ino)
    def test_genuine_preparation_binding_leaf_uses_retained_actual_inode(self):
        import witness_parent_ready as ready
        root=ready.f.ROOT/'.tmp'/('w-'+'a'*16)
        with patch.object(ready.f,'ROOT',self.goal):
            preparation=ready._begin(self.goal/'.tmp'/('w-'+'a'*16))
            private=origin._mint(preparation,dict(binding_identity={
                'dev':self.path.stat().st_dev,'ino':self.path.stat().st_ino}))
        object.__setattr__(preparation,'_private',private)
        scope=SimpleNamespace(_c=self.c,_raw_binding=self.raw)
        ready._binding_guard(preparation,scope)
        self.path.rename(self.goal/'old-binding.json');self.path.write_bytes(self.raw);self.path.chmod(0o600)
        with self.assertRaises(p.ProtocolError):ready._binding_guard(preparation,scope)


if __name__=='__main__':unittest.main(verbosity=2)
