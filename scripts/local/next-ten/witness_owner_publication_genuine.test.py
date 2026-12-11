"""Required genuine-publication subgraphs, never a published Parent fixture yet.

Only owned synthetic files and modeled Docker observations are used. The real
Original observer, journal/proof parsers and capture joins run without success
patches. This reaches Source preparation/broker caps only; no Owner/ACK or runtime proof.
"""
from copy import deepcopy
import importlib.util
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import witness_original as original
import witness_protocol as p


def source_fixture():
    path=Path(__file__).with_name('fixture_completion.test.py')
    spec=importlib.util.spec_from_file_location('genuine_original_fixture',path)
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value


class OriginalPreparation(unittest.TestCase):
    """A prerequisite only: no publication/ACK or full 219 replay claim."""
    def setUp(self):
        self.fx=source_fixture();self.observer=original.OriginalObserver(deadline=time.monotonic()+60)
        self.c=self.observer._c
        # The public test-data builder uses precisely this fresh Source module.
        self.fx.g=self.c
        self.base=Path(self.enterContext(tempfile.TemporaryDirectory(dir='/private/tmp'))).resolve()
        self.base.chmod(0o700);self.work=self.base/'work';self.work.mkdir(mode=0o700)
        self.goal=self.base/'synthetic-goal';self.goal.mkdir(mode=0o700)
        self.state_path=self.work/'fixture-state.json'
        self.enterContext(patch.object(self.c,'GOAL',self.goal))
        self.enterContext(patch.object(self.c.f.p,'WORK',self.work))
        self.enterContext(patch.object(self.c.f,'STATE',self.state_path))
        self.state=self.fx.state();self.raw=self.c.f.encoded(self.state)
        self.artifacts,self.files,self.trial=self.fx.proof_files(self.state,self.raw)
        self.files[self.state_path]=self.raw
        for path,raw in self.files.items():
            self.assertTrue(path.is_relative_to(self.base))
            parent=path.parent;missing=[]
            while not parent.exists():missing.append(parent);parent=parent.parent
            for directory in reversed(missing):directory.mkdir(mode=0o700)
            with open(path,'xb',opener=lambda name,flags:os.open(name,flags,0o600)) as stream:stream.write(raw)
        self.owned=deepcopy(self.fx.OWNED)
        self.enterContext(patch.object(self.c.f.r,'owned',side_effect=lambda **kw:deepcopy(self.owned)))
        ids=self.owned['identities'];self.container=ids['containers']['db'];self.network=ids['network']
        self.volume='synthetic-protected-volume'
        self.inventory=dict(containers=[self.container],networks=[self.network],volumes=[self.volume])
        self.enterContext(patch.object(self.c.f.r,'inventory',side_effect=lambda **kw:deepcopy(self.inventory)))
        self.calls=[]
        def daemon(argv,**kwargs):
            self.calls.append(tuple(argv))
            if argv==['docker','inspect',self.container]:return [dict(Id=self.container,Image='synthetic-image',
                State=dict(Status='running'),NetworkSettings=dict(Networks={}),Mounts=[])]
            if argv==['docker','network','inspect',self.network]:return [dict(Id=self.network,Name='synthetic-network')]
            if argv==['docker','volume','inspect',self.volume]:return [dict(Name=self.volume,Driver='local')]
            raise AssertionError('No unmodeled Docker observation: '+repr(argv))
        self.enterContext(patch.object(self.c.f.r,'data',side_effect=daemon))

    def test_actual_original_chain_and_complete_protected_observation(self):
        observed=self.observer.observe();spec=self.observer.preservation_spec()
        self.assertEqual(spec['journal_sha256'],p.digest(self.raw))
        self.assertEqual(spec['expected']['schema_sha256'],self.trial['schema_sha256'])
        self.assertEqual(spec['users'],{role:{key:user[key] for key in ('id','email')}
            for role,user in self.state['users'].items()})
        self.assertEqual(observed['identities'],self.owned['identities'])
        self.assertEqual(observed['protected']['ids'],self.inventory)
        self.assertEqual(self.calls,[('docker','inspect',self.container),
            ('docker','network','inspect',self.network),('docker','volume','inspect',self.volume)])
        # A second complete observation re-reads the actual owned proof files.
        self.assertEqual(self.observer.observe(),observed);self.assertEqual(len(self.calls),6)

    def test_changed_actual_trial_capture_refuses_before_protected_observation(self):
        path=self.goal/'attempts'/self.c.TRIAL/'independent-empty-readback/auth-fingerprint.json'
        path.write_bytes(b'{}')
        with self.assertRaises(ValueError):self.observer.observe()
        self.assertEqual(self.calls,[])

    def test_changed_journal_or_missing_phase_cannot_be_replaced_with_summary(self):
        self.observer.observe();self.calls.clear()
        path=self.goal/'attempts'/self.c.SCHEMA/'U2-readback/input.sql';path.unlink()
        with self.assertRaises((ValueError,OSError)):self.observer.observe()
        self.assertEqual(self.calls,[])

    def test_actual_protected_drift_refuses_against_first_complete_observation(self):
        self.observer.observe();self.inventory['volumes']=[]
        with self.assertRaisesRegex(p.ProtocolError,'IDENTITY'):self.observer.observe()


class PreparedArtifactInputs(unittest.TestCase):
    """No positive prepared cap is synthesized by these boundary checks."""
    def test_cold_or_json_parent_refuses_before_artifact_or_source_reads(self):
        import witness_proof_v2_graph_test_data as graph
        import witness_parent_authority
        import witness_owner_runtime
        for value in ({},object(),SimpleNamespace(_phase='prepared')):
            with self.subTest(kind=type(value).__name__),patch.object(Path,'read_bytes',
              side_effect=AssertionError('NO_FORGED_IO')),self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):
                graph.Graph(prepared_parent=value,legacy_bytes={})

    def test_prepared_constructor_forbids_independent_baseline_override(self):
        import witness_proof_v2_graph_test_data as graph
        for kwargs in (dict(root=Path('/synthetic')),dict(source={}),dict(installed_identities={}),
                       dict(types_source=b'x'),dict(preservation={}),dict(start_offset=1)):
            with self.subTest(field=next(iter(kwargs))),patch.object(Path,'read_bytes',
              side_effect=AssertionError('NO_OVERRIDE_IO')),self.assertRaisesRegex(p.ProtocolError,'BINDING'):
                graph.Graph(prepared_parent=object(),legacy_bytes={},**kwargs)

    def test_unimplemented_cold_ready_route_still_refuses_before_io(self):
        import witness_proof_v2_graph_test_data as graph
        with (patch.object(Path,'read_bytes',side_effect=AssertionError('NO_COLD_READY_IO')),
              self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED')):
            graph.Graph(epoch='ready')

    def test_modeled_ready_sql_observation_runs_real_epoch_parser(self):
        import owner_test_data as data
        import witness_epoch as epoch
        import witness_engine as engine
        import witness_ready_test_data as public
        e=public.example();snapshot=public.snapshot()
        spec=dict(version=2,epoch='ready',source=public.SOURCE,origin_source=public.SOURCE,
            completion_sha256='1'*64,journal_sha256='2'*64,registry_sha256='3'*64,
            identities_sha256='4'*64,protected_sha256='5'*64,users=e['expected']['original']['users'],
            expected={key:snapshot[key] for key in ('schema_sha256','public_schema_sha256','identity_sha256','history_sha256')})
        def source(name,*,deadline=None):
            p.read_budget(deadline);engine.public_path(name)
            return (Path(__file__).parents[3]/name).read_bytes()
        model=SimpleNamespace(epoch='ready',expected={'preservation':spec},source=source)
        raw=data.preservation_stdout(model)
        parsed=epoch.preservation_result_for_source(raw,spec=spec,expected_epoch='ready',source_reader=source)
        self.assertEqual(parsed,snapshot)
        bad=dict(snapshot,identity_sha256='0'*64)
        with self.assertRaisesRegex(p.ProtocolError,'HASH'):
            epoch.preservation_result_for_source(p.canonical(bad),spec=spec,expected_epoch='ready',source_reader=source)


class AdmittedCustody(unittest.TestCase):
    def test_actual_admit_adopt_owns_same_kernel_fds_in_both_epoch_models(self):
        import owner_test_data as data
        import witness_owner_runtime as runtime
        import witness_owner_admission as channel
        for epoch in ('prefixture','ready'):
            with self.subTest(epoch=epoch):
                with data.admitted_runtime_model(epoch=epoch) as fixture:
                    value=runtime.validate(fixture.runtime)
                    self.assertIs(channel.validate(fixture.admitted),fixture.admitted)
                    self.assertIs(value.guard(),value);self.assertEqual(value.epoch,epoch)
                    self.assertEqual([handle.fileno() for handle in value._leases._handles],fixture.fdlist[:3])
                    self.assertEqual(value._visibility._fd,fixture.fdlist[3])
                    self.assertEqual(value._marker.raw,fixture.marker.raw)
                    self.assertIsNone(value._parent);self.assertIsNone(value._accepted_ack)
                    self.assertIsNone(value._leases._readonly)
                    self.assertEqual(value.deadline,fixture.admitted.evidence['launch']['clock']['deadline_ns']/1e9)
                with self.assertRaisesRegex(p.ProtocolError,'BINDING'):runtime.validate(value)


class HistoricalAttestations(unittest.TestCase):
    def test_cold_owner_terminal_graph_uses_actual_record_joins_not_live_authority(self):
        import owner_test_data as data
        import witness_proof_v2_graph_test_data as graph
        import witness_owner_graph as historical
        import witness_owner_publication as publication
        model=graph.Graph()
        reference=model.obj('conformance',{'synthetic-historical-body-not-replayed':True})
        published=dict(version=2,epoch=model.epoch,kind='next-ten-witness-parent-published',root=str(model.root),
            binding=model.binding,before=model.before_ref,execution_inventory=model.before['execution_inventory'],
            controller_wait=model.wait_ref,conformance=reference,published_at=model.at(510),
            **{key:model.private[key][1] for key in ('created','identity','checkpoint')})
        published_ref=model.private_obj('published',published);f=data.historical_terminal(model,reference)
        kwargs=dict(before=model.before,before_ref=model.before_ref,published=published,published_ref=published_ref,
            launch_value=model.owner_evidence['launch'],launch_ref=model.owner_evidence['launch_ref'])
        with model.io():verified=historical.load(model.root,**kwargs)
        self.assertEqual(verified['completion']['version'],3)
        self.assertEqual(verified['clearance'],f['clearance'])
        self.assertIs(type(verified),dict)
        with self.assertRaises(p.ProtocolError):publication.validate_accepted(verified,parent=None)
        # A rehashed private body cannot rewrite Source's independent anchor.
        model.private['publication-anchor'][0]['deadline_ns']+=1
        with model.io(),self.assertRaisesRegex(p.ProtocolError,'LIMIT'):historical.load(model.root,**kwargs)


class ActualPreparation(unittest.TestCase):
    def test_real_preparation_and_exact_graph_binding_without_publication_claim(self):
        import witness_owner_preparation_test_data as fixtures
        import witness_parent_authority as authority
        import witness_proof_v2_graph_test_data as graph
        import witness_process as process
        with fixtures.prepared_parent_model() as fixture:
            parent=authority.validate_parent(fixture.parent,stage='prepared')
            model=graph.Graph(prepared_parent=parent,legacy_bytes=fixture.legacy_bytes)
            self.assertIs(model.source,parent.source_reader)
            self.assertEqual(model.before,parent.before);self.assertEqual(model.before_ref,parent.before_ref)
            self.assertEqual(model.binding,parent.binding);self.assertEqual(model.epoch,parent.epoch)
            self.assertEqual(model.compute_deadline(),parent.deadline)
            self.assertEqual(len(model.workers),219);self.assertEqual(len(model.captures),111)
            self.assertTrue(fixture.children)
            for child in fixture.children:
                self.assertEqual(child.wait(timeout=0),0);self.assertTrue(process._group_absent(child.pid))
            self.assertIsNone(parent._owner_runtime._accepted_ack)
            self.assertEqual(parent._phase,'prepared')
        with self.assertRaises(p.ProtocolError):authority.validate_parent(parent,stage='prepared')


class ActualBrokerLeaf(unittest.TestCase):
    def test_first_three_broker_leaves_use_real_worker_waits_and_capture_parsers(self):
        import witness_owner_preparation_test_data as fixtures
        import witness_owner_broker_test_data as broker_fixture
        import witness_parent_authority as authority
        import witness_process as process
        import witness_capture as capture
        with fixtures.prepared_parent_model() as fixture:
            observed=broker_fixture.installed_readonly_broker_model(fixture)
            parent=authority.validate_parent(fixture.parent,stage='running')
            receipt=observed.receipt
            self.assertEqual(receipt['worker_exit'],0);self.assertEqual(receipt['child_exit'],0)
            self.assertTrue(receipt['reaped']);self.assertNotEqual(receipt['worker_pid'],receipt['child_pid'])
            self.assertEqual(receipt['worker_pid'],observed.children[0].pid)
            self.assertEqual(observed.children[0].wait(timeout=0),0)
            self.assertTrue(process._group_absent(observed.children[0].pid))
            self.assertEqual(observed.controller.wait(timeout=0),0)
            self.assertTrue(process._group_absent(observed.controller.pid))
            self.assertEqual(len(observed.receipts),3)
            self.assertEqual(len(observed.children),3)
            for request,actual,reference in observed.receipts:
                self.assertEqual(actual['worker_exit'],0);self.assertEqual(actual['child_exit'],0)
                self.assertTrue(actual['reaped'])
                self.assertTrue(process._group_absent(actual['worker_pid']))
            self.assertEqual(observed.catalog.record['stage'],'I0')
            self.assertFalse(hasattr(observed.catalog,'raw'))
            self.assertEqual(observed.catalog.record['command_receipt'],observed.receipts[2][2])
            self.assertEqual(observed.preserved['auth_sha256'],
                parent.expected_installed['preservation']['original']['expected']['auth_sha256'])
            request=observed.receipts[0][0]
            plan=process.compile_request_v2(request,expected_epoch='prefixture',reader=parent.source_reader)
            capture.success_v2(receipt,observed.reference,expected_epoch='prefixture',root=parent.root,
                binding=parent.binding,plan=plan,phase='INSTALLED_IDENTITY',command_id='installed-identity',
                ledger=p.digest(b''),deadline=parent.deadline)
            self.assertEqual(observed.broker.targets['installed'].system_identifier,'654321')
            self.assertIsNone(parent._owner_runtime._accepted_ack)
            self.assertIsNone(parent._created)


class NativeCheckpoint(unittest.TestCase):
    def test_actual_source_creation_identity_and_private_public_checkpoint(self):
        import witness_owner_preparation_test_data as fixtures
        import witness_owner_broker_test_data as broker_fixture
        import witness_parent_authority as authority
        import witness_parent_store as store
        import witness_process as process
        with fixtures.prepared_parent_model() as fixture:
            observed=broker_fixture.native_checkpoint_model(fixture)
            parent=authority.validate_parent(fixture.parent,stage='running')
            self.assertEqual(len(observed.children),5);self.assertEqual(len(observed.receipts),5)
            for _,receipt,_ in observed.receipts:
                self.assertEqual(receipt['worker_exit'],0);self.assertEqual(receipt['child_exit'],0)
                self.assertTrue(receipt['reaped']);self.assertTrue(process._group_absent(receipt['worker_pid']))
            created,created_ref=store.read_stage(parent.root,'created',deadline=parent.deadline)
            identity,identity_ref=store.read_stage(parent.root,'identity',deadline=parent.deadline)
            checkpoint,private_ref=store.read_stage(parent.root,'checkpoint',deadline=parent.deadline)
            self.assertEqual(created_ref,observed.created_ref);self.assertEqual(identity['created'],created_ref)
            self.assertEqual(identity['command'],observed.identity_ref)
            self.assertEqual(identity['target'],observed.target.system_identifier)
            public_path=parent.root/p.ARTIFACT_NAMES['disposal-resource-checkpoint']
            public_ref=dict(path=str(public_path),sha256=p.digest(p.canonical(checkpoint)))
            self.assertNotEqual(private_ref['path'],public_ref['path'])
            self.assertEqual(p.read_ref(public_ref,root=parent.root,limit=p.MAX_BYTES,deadline=parent.deadline),p.canonical(checkpoint))
            self.assertIsNone(parent._owner_runtime._accepted_ack);self.assertIsNone(parent._published_ref)


class GenuineOuterPreparation(unittest.TestCase):
    def test_actual_outer_prepare_mints_real_leases_ex_marker_and_original_clock(self):
        import witness_owner_outer_test_data as fixtures
        import witness_parent_owner as owner
        import witness_parent_visibility as visibility
        import witness_parent_owner_records as records
        import witness_parent_preflight as preflight
        with fixtures.prepared_outer_model() as fixture:
            outer=owner.validate(fixture.owner);self.assertEqual(outer._phase,'PREPARING')
            self.assertIs(outer.guard(),outer);self.assertEqual(len(outer._leases._handles),3)
            outer._leases.guard(deadline=outer.deadline)
            self.assertIs(visibility._check(outer._visibility,deadline=outer.deadline),outer._visibility)
            self.assertIs(outer._marker.verify_owned(deadline=outer.deadline),outer._marker)
            self.assertEqual(outer._deadline_ns-outer._started_ns,records.TOTAL_NS)
            self.assertIsNone(outer._child);self.assertIsNone(outer._launch)
            self.assertEqual(outer._source['revision'],'a'*40)
            preflight.validate_disks(outer._preflight['storage'],root=outer.root,floor='prelaunch')
            self.assertTrue(fixture.children)
        with self.assertRaises(p.ProtocolError):owner.validate(outer)


class GenuineOuterSpawn(unittest.TestCase):
    def test_actual_outer_spawn_and_inherited_child_prepare_same_launch_handoff(self):
        import witness_owner_outer_test_data as fixtures
        import witness_parent_owner as owner
        import witness_parent_store as store
        import witness_parent_owner_records as records
        with fixtures.prepared_outer_model() as fixture:
            result=fixtures.spawn_prepared_child(fixture)
            outer=owner.validate(fixture.owner)
            self.assertEqual(outer._phase,'HANDED_OFF');self.assertEqual(outer._child.returncode,0)
            self.assertEqual(result['phase'],'prepared');self.assertEqual(result['workers_modeled'],219)
            self.assertEqual(result['captures_modeled'],111);self.assertGreater(result['actual_host_children'],0)
            before,ref=store.read_stage(outer.root,'before',deadline=outer.deadline)
            self.assertEqual(result['before'],ref);self.assertEqual(result['binding'],before['binding'])
            self.assertEqual(before['owner_launch'],outer._launch_ref)
            self.assertEqual(before['owner_handoff'],outer._handoff_ref)
            self.assertEqual(before['owner_nonce'],outer._nonce)
            self.assertEqual(result['deadline_ns'],outer._deadline_ns)
            launch,launch_ref=store.read_stage(outer.root,'owner-launch',deadline=outer.deadline)
            handoff,handoff_ref=store.read_stage(outer.root,'owner-handoff',deadline=outer.deadline)
            bootstrap,_=store.read_stage(outer.root,'owner-bootstrap',deadline=outer.deadline)
            records.validate_before_launch_handoff(before,root=outer.root,expected_source=outer._source,
                expected_epoch='prefixture',launch_value=launch,launch_ref=launch_ref,bootstrap_value=bootstrap,
                handoff_value=handoff,handoff_ref=handoff_ref,preflight_value=outer._preflight,
                expected_files=launch['source_files'],expected_uid=os.geteuid())
            # Source detects exit; no test phase assignment or published cap exists.
            with self.assertRaises(p.ProtocolError):outer.guard()
            self.assertIsNone(outer._publication_anchor if hasattr(outer,'_publication_anchor') else None)


class GenuinePublication(unittest.TestCase):
    def test_real_source_owner_parent_publish_full_replay_and_accepted_ack(self):
        import witness_owner_outer_test_data as fixtures
        import witness_parent_owner as owner
        import witness_parent_store as store
        with fixtures.prepared_outer_model() as fixture:
            result=fixtures.spawn_published_child(fixture)
            outer=owner.validate(fixture.owner);self.assertEqual(outer._phase,'TERMINAL_LOCKED')
            self.assertEqual(outer._child.returncode,0);self.assertEqual(result['phase'],'published')
            self.assertEqual(result['accepted_ack_type'],'AcceptedACK')
            self.assertEqual(result['actual_worker_waits'],219);self.assertEqual(result['captures'],111)
            self.assertEqual(result['coverage']['migration_applications'],224)
            published,reference=store.read_stage(outer.root,'published',deadline=outer.effect_deadline())
            self.assertEqual(reference,result['published']);self.assertEqual(published['before'],result['before'])
            self.assertEqual(published['conformance']['sha256'],result['record_sha256'])
            self.assertIsNone(outer._semantic_cutoff_ns if hasattr(outer,'_semantic_cutoff_ns') else None)


class GenuineStagedPreparation(unittest.TestCase):
    def test_real_owner_child_stages_source123_and_waits_first_five(self):
        import witness_owner_outer_test_data as fixtures
        with fixtures.prepared_outer_model() as fixture:
            result=fixtures.spawn_staged_child(fixture)
            self.assertEqual(result['actual_worker_waits'],5)
            self.assertEqual((result['before_files'],result['after_files']),(123,123))
            self.assertEqual(result['epoch'],'prefixture')
            self.assertEqual(result['expected_argv'],['/nix/var/nix/profiles/default/bin/postgres','-D','/etc/postgresql'])
            self.assertEqual(fixture.owner._child.returncode,0)


class GenuineOriginalClearance(unittest.TestCase):
    """Necessary prior WA/W0 building block, never one of the six Ready gates."""
    def test_real_original_owner_parent_staged_complete_and_source_clearance(self):
        import witness_owner_outer_test_data as fixtures
        with fixtures.prepared_outer_model() as fixture:
            result=fixtures.spawn_disposed_child_and_finalize(fixture)
            self.assertEqual(result['actual_worker_waits'],219)
            self.assertEqual(result['captures'],111)
            self.assertEqual(result['coverage']['migration_applications'],224)
            self.assertEqual(result['completion']['version'],3)
            self.assertEqual(result['owner_phase'],'ADMIN_COMPLETE')
            self.assertEqual(fixture.owner._child.returncode,0)


if __name__=='__main__':unittest.main(verbosity=2)
