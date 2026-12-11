"""Retained completion predicates, no Owner/EntryScope/SQL or Ready admission."""
from copy import deepcopy
import json
import importlib.util
from pathlib import Path
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_commands as commands
import witness_original as original
import witness_historical_ready as historical
import fixture_completion_v2 as core
import fixture_completion_v2_contract as contract
import fixture_completion_v2_root as completion
import witness_ready_completion_test_data as data
import witness_ready_test_data as fx


def public_test(name):
    spec=importlib.util.spec_from_file_location('historical_ready_'+name.replace('.','_'),
        Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


class MissingInstalledBodies(Exception):pass


class C4Boundary(unittest.TestCase):
    def test_c4_data_constructor_and_equal_json_cannot_grant_custody_or_projection(self):
        with self.assertRaises(p.ProtocolError):historical.C4Origin()
        for value in ({},True,object.__new__(historical.C4Origin)):
            with self.subTest(type=type(value).__name__),self.assertRaises(p.ProtocolError):
                historical.validate_c4_origin(value)
            with patch.object(p,'read_ref',side_effect=AssertionError('NO_C4_PRIVATE_READ')),self.assertRaises(p.ProtocolError):
                historical.compile_c4_origin(value,deadline=time.monotonic()+10)

    def test_actual_three_ex_s_custody_without_bound_current_source_is_not_lineage(self):
        fixture=public_test('witness_c4_read.test.py').ReadCustody()
        fixture.setUp();self.addCleanup(fixture.doCleanups);c4=fixture.make()
        with patch.object(p,'read_ref',side_effect=AssertionError('NO_METADATA_READ')):
            with self.assertRaisesRegex(p.ProtocolError,'BINDING'):
                historical.compile_c4_origin(c4,deadline=c4.deadline)
        self.assertIs(__import__('witness_c4_read').validate(c4),c4)

    def test_actual_c4_original_deadline_cannot_be_refreshed_by_compile(self):
        fixture=public_test('witness_c4_read.test.py').ReadCustody()
        fixture.setUp();self.addCleanup(fixture.doCleanups);c4=fixture.make()
        with patch.object(p,'read_ref',side_effect=AssertionError('NO_METADATA_READ')):
            for deadline in (c4.deadline+1,1.0,True):
                with self.subTest(deadline=deadline),self.assertRaises(p.ProtocolError):
                    historical.compile_c4_origin(c4,deadline=deadline)


class ColdReadyBoundary(unittest.TestCase):
    """Real retained-reader and strict prior parser; no Ready admission positive."""
    @classmethod
    def setUpClass(cls):
        cls.owner=public_test('witness_parent_owner_records.test.py')
        cls.sealed=public_test('witness_prior_origin_schema.test.py')
        cls.value,args=cls.sealed.example();cls.binding=args['binding']
        cls.f=cls.owner.fixture();f=cls.f;cls.root=f['root'];f['source']=deepcopy(fx.SOURCE)
        import witness_engine as engine
        cls.files={name:(commands.f.ROOT/name).read_bytes() for name in engine.required_paths()}
        hashes={name:p.digest(raw) for name,raw in cls.files.items()}
        cls.inventory=engine.build_inventory(f['source'],execution_files=hashes,
            git_blobs={name:engine.blob_oid(raw,object_format='sha1') for name,raw in cls.files.items()},object_format='sha1')
        for body in (f['launch'],f['ack'],f['handoff'],f['preflight'],f['before']):body['epoch']='ready'
        f['launch'].update(source=f['source'],source_files=hashes,
            argv=cls.owner.records.argv(cls.root,epoch='ready',fds=f['launch']['fds']))
        ref=lambda stage,body:dict(path=str(cls.owner.records.stage_path(cls.root,stage)),sha256=p.digest(p.canonical(body)))
        f['launch']['preflight']=ref('owner-preflight',f['preflight'])
        f['handoff']['ack']=ref('owner-bootstrap',f['ack'])
        launch_ref=ref('owner-launch',f['launch']);f['handoff']['launch']=launch_ref
        handoff_ref=ref('owner-handoff',f['handoff'])
        ready_spec=fx.spec();e=fx.example();cls.base,cls.names=historical.store.paths(cls.root)
        f['before'].update(version=2,kind='next-ten-witness-parent-before',binding=cls.binding,
            expected_source=f['source'],expected_installed=dict(epoch='ready',identities=e['guard']['identities'],
                protected=e['guard']['protected'],preservation=ready_spec,
                observation=dict(identities=e['guard']['identities'],protected=e['guard']['protected'],
                    window=cls.binding['challenge'],preservation={k:ready_spec[k] for k in
                        ('journal_sha256','identities_sha256','protected_sha256','completion_sha256','registry_sha256')})),
            expected_legacy={},source_refs={name:dict(path=str(historical.store.source_directory(cls.root)/f'{i:04}.source'),sha256=hashes[name])
                for i,name in enumerate(sorted(hashes))},engine_id=engine.ENGINE_ID,
            execution_inventory=dict(path=str(cls.names['inventory']),sha256=p.digest(p.canonical(cls.inventory))),
            preflight=dict(path=str(cls.names['preflight']),sha256='a'*64),owner_launch=launch_ref,owner_handoff=handoff_ref)
        cls.evidence=dict(launch=f['launch'],launch_ref=launch_ref,bootstrap=f['ack'],handoff=f['handoff'],
            handoff_ref=handoff_ref,preflight=f['preflight'],uid=f['uid'])
        cls.value['facts']['marker']=deepcopy(f['launch']['marker'])
        cls.value['facts']['initial_freshness']['owner_launch']=launch_ref
        cls.resources_ref=dict(path=str(cls.root/p.ARTIFACT_NAMES['resources']),sha256='1'*64)
        dummy=dict(path=str(cls.root/'synthetic.json'),sha256='2'*64)
        cls.index=dict(version=2,epoch='ready',binding=cls.binding,**{k:dummy for k in
            ('profile','protected_before','protected_after','installed_before','installed_after','gateway',
             'comparison','shutdown','controller_launch','controller_wait','disposal_checkpoint')},
            resources=cls.resources_ref,phases=[],controller_exit=0,status='PASS')
        cls.index_raw=p.canonical(cls.index)
        cls.index_ref=dict(path=str(cls.root/p.ARTIFACT_NAMES['attempt-index']),sha256=p.digest(cls.index_raw))
        cls.record=dict(version=2,epoch='ready',kind='next-ten-witness-schema-conformance-v2',source=f['source'],
            migrations=[dict(path=f'supabase/migrations/{i:04}_synthetic.sql',sha256='a'*64) for i in range(140)],
            installed_identities=e['guard']['identities'],rehearsal_identities=dict(project=p.PROJECT,
                db_container='3'*64,network='4'*64,volume=p.VOLUME,jobs=['5'*64,'6'*64]),captured_application=cls.index_ref,
            **{k:dummy for k in ('installed_before','installed_after','rehearsal_catalog','comparison','legacy_provenance')})
        p.validate_record('ConformanceRecordV2',cls.record)

    def reader(self,value):
        import witness_engine as engine
        before=deepcopy(self.f['before']);raw=p.canonical(value)
        before['prior_origin']=dict(path=str(self.names['prior-origin']),sha256=p.digest(raw))
        historical.store.validate_before(before,root=self.root,expected_source=self.f['source'],
            expected_epoch='ready',identities=before['expected_installed']['identities'])
        retained=engine.SourceReaderV2(self.inventory,files=self.files,parent_before=before,
            parent_before_ref=dict(path=str(self.names['before']),sha256=p.digest(p.canonical(before))),
            owner_evidence=self.evidence)
        return retained,raw

    def run_boundary(self,value):
        retained,prior_raw=self.reader(value);deadline=time.monotonic()+30;reads=[]
        def read(ref,*,root,limit,deadline):
            p.read_budget(deadline);self.assertEqual(root,self.root);reads.append(ref)
            if ref==self.index_ref:return self.index_raw
            if ref==self.resources_ref:raise MissingInstalledBodies()
            self.fail('unexpected own or prior artifact read')
        def raw(path,*,base,deadline):
            p.read_budget(deadline);self.assertEqual(path,self.names['prior-origin']);return prior_raw
        with (patch.object(p,'read_ref',side_effect=read),patch.object(historical.store,'directory'),
              patch.object(historical.store,'_raw',side_effect=raw)):
            historical.validate_record(self.record,source_reader=retained,deadline=deadline)
        return reads

    def test_exact_sealed_v3_passes_prior_gate_then_requires_real_installed_bodies(self):
        with self.assertRaises(MissingInstalledBodies):self.run_boundary(self.value)

    def test_old_artifact_only_and_malformed_v3_refuse_before_installed_bodies(self):
        old=dict(version=2,kind='next-ten-ready-prior-origin-parent',binding=self.binding,
            facts={k:v for k,v in self.value['facts'].items() if k!='initial_freshness'})
        malformed=deepcopy(self.value);malformed['facts']['initial_freshness']['rows'].pop()
        for value in (old,malformed):
            with self.subTest(version=value['version']),self.assertRaises(p.ProtocolError):self.run_boundary(value)


class RetainedCompletion(unittest.TestCase):
    def setUp(self):
        self.c=original.completion_module();self.e=fx.example()
        self.state,self.raw,self.spec=data.initial(self.e['guard']['identities'])
        self.registry=data.registry(self.state);self.target=commands.Target('123')
        current=json.loads(self.e['ready_raw']);current['registry']=self.registry
        self.e['ready_raw']=p.canonical(current)
        self.e['receipt']['registry_sha256']=p.digest(p.canonical(self.registry))
        self.e['receipt']['ready_journal_sha256']=p.digest(self.e['ready_raw'])
        self.files={}
        def capture(name):
            raw=(commands.f.ROOT/name).read_bytes();self.files[name]=raw;return raw
        self.dependencies=core.source_dependencies_for_source(capture)
        capture('supabase/migrations/0151_pilot_scope_identity.sql')
        self.reader=self.files.__getitem__
        self.addCleanup(patch.stopall)
        patch.object(original,'completion_module',return_value=self.c).start()
        patch.object(completion,'legacy',return_value=self.c).start()

    def test_exact_dependency_inventory_matches_actual_existing_source_function(self):
        self.assertEqual(self.dependencies,self.c.f.source_dependencies())

    def test_same_five_stage_sql_bytes_use_retained_source_with_current_reads_denied(self):
        expected={stage:core.compile_stage(stage,self.state,self.spec,self.registry,self.target)
            for stage in contract.STAGES}
        with (patch.object(self.c.f.p,'regular',side_effect=AssertionError('NO_CURRENT_SOURCE')),
             patch.object(Path,'read_bytes',side_effect=AssertionError('NO_CURRENT_PATH')),
             patch.object(Path,'glob',side_effect=AssertionError('NO_CURRENT_GLOB'))):
            for stage in contract.STAGES:
                self.assertEqual(core.compile_stage(stage,self.state,self.spec,self.registry,self.target,
                    source_reader=self.reader),expected[stage])
            self.assertEqual(self.c.original_state(self.raw,{'identities':self.e['guard']['identities']},
                self.dependencies,source_reader=self.reader),self.state)

    def test_missing_or_changed_retained_seed_has_no_current_fallback(self):
        path='scripts/local/next-ten/fixture_seed.sql'
        for mutation in ('missing','changed'):
            files=dict(self.files)
            if mutation=='missing':files.pop(path)
            else:files[path]=b'changed synthetic seed'
            with (patch.object(self.c.f.p,'regular',side_effect=AssertionError('NO_FALLBACK')),
                 self.subTest(mutation=mutation),self.assertRaises((KeyError,ValueError,p.ProtocolError))):
                self.c.original_state(self.raw,{'identities':self.e['guard']['identities']},
                    self.dependencies,source_reader=files.__getitem__)

    def test_real_five_stage_replay_uses_retained_source_and_no_current_source_leaf(self):
        expected=deepcopy(self.e['expected']);expected['original']=self.spec
        expected['w0']['original_sha256']=p.digest(p.canonical(self.spec))
        origin=deepcopy(self.e['origin']);binding=json.loads(origin['binding_text'])
        binding['schema_sha256']=self.spec['expected']['public_schema_sha256']
        origin['binding_text']=p.canonical(binding).decode()
        origin['binding']=dict(path=str(completion.root_path()/'origin-binding.json'),
            sha256=p.digest(origin['binding_text'].encode()))
        expected['origin']=dict(path=str(completion.root_path()/'origin.json'),sha256=p.digest(p.canonical(origin)))
        values={expected['origin']['path']:p.canonical(origin),origin['binding']['path']:origin['binding_text'].encode()}
        confirmed,ref,_=data.confirmed(values,state=self.state,original_raw=self.raw,expected=expected,target=self.target)
        def read(ref):
            raw=values[ref['path']];self.assertEqual(p.digest(raw),ref['sha256']);return raw
        with (patch.object(self.c.f,'source_dependencies',side_effect=AssertionError('NO_CURRENT_DEPENDENCIES')),
              patch.object(self.c.f.p,'regular',side_effect=AssertionError('NO_CURRENT_SOURCE')),
              patch.object(Path,'read_bytes',side_effect=AssertionError('NO_CURRENT_MIGRATION'))):
            actual=completion.verify_confirmed(confirmed,expected=expected,identities=self.e['guard']['identities'],
                target=self.target,reader=read,source_reader=self.reader)
        self.assertEqual(actual,confirmed);self.assertEqual(len(actual['stages']),5)

    def test_snapshot_contract_never_looks_up_current_migrations_for_retained_reader(self):
        with patch.object(Path,'read_bytes',side_effect=AssertionError('NO_CURRENT_SOURCE')):
            checked=contract.validate(self.e['receipt'],expected=self.e['expected'],confirmed=True,source_reader=self.reader)
            state=contract.ready_state(self.e['ready_raw'],receipt=checked,expected=self.e['expected'],
                identities=self.e['guard']['identities'],registry_validator=self.c.f.validate_registry,source_reader=self.reader)
        self.assertEqual(state['journal_sha256'],p.digest(self.e['ready_raw']))

    def test_pending_and_actual_capture_windows_are_distinct_and_source_bound(self):
        import witness_ready as ready
        observer=ready.ReadyEpochObserver(ready.ReadyAuthority(lambda:deepcopy(self.e['guard']),
            lambda:(self.e['ready_raw'],self.e['receipt'],self.e['expected']),self.c.f.validate_registry))
        spec=observer.preservation_spec();launch=dict(nonce='a'*64)
        pending=historical.pending_observation(launch,spec=spec,identities=self.e['guard']['identities'],
            protected=self.e['guard']['protected'])
        actual=observer.observe()
        self.assertNotEqual(pending['window'],actual['window'])
        self.assertEqual({k:v for k,v in pending.items() if k!='window'},
            {k:v for k,v in actual.items() if k!='window'})
        other=historical.pending_observation(dict(nonce='b'*64),spec=spec,
            identities=self.e['guard']['identities'],protected=self.e['guard']['protected'])
        self.assertNotEqual(pending,other)
        with self.assertRaises(p.ProtocolError):historical.pending_observation(launch,spec=spec,
            identities={'changed':True},protected=self.e['guard']['protected'])


if __name__=='__main__':unittest.main()
