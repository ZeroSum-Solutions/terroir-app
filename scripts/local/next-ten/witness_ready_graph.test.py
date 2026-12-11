"""Synthetic type/completion subgraphs and219 topology; not Ready admission proof."""
from copy import deepcopy
import json
from pathlib import Path
import unittest
import fixture_completion_v2_contract as contract
import fixture_completion_v2_root as completion
import types_evidence
import types_transition
import witness_engine as engine
import witness_parent_store as store
import witness_parent_owner_records as owner
import witness_protocol as p
import witness_ready_graph_test_data as data
import witness_ready_types_test_data as typed
import witness_ready_completion_test_data as completed

COPIES=Path('/Users/zero/Inbox/notes/terroir-next-ten-completion-20261015/runtime-source/ready-legacy-test-inputs-01')
MANIFEST='eaed7b3d8c9410ac96ff7690edcc7c35e3b28803b4e074b5eb6e281f8bc94a4b'


def copied_legacy():
    raw=(COPIES/'manifest.json').read_bytes();p.require(p.digest(raw)==MANIFEST,'HASH')
    value=json.loads(raw);result={}
    for key in data.legacy.KEYS:
        row=value['inputs'][key];path=COPIES/(key.replace('.','-')+'.json')
        p.require(row['path']==str(path),'PATH');body=path.read_bytes()
        p.require(len(body)==row['bytes'] and p.digest(body)==row['sha256'],'HASH');result[key]=body
    return result


class ReadySubgraphs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.fixture=data.ReadyGraphFixture(legacy_bytes=copied_legacy())

    def test_distinct_historical_roots_source_types_and_all219_source_compiled_receipts(self):
        f=self.fixture
        self.assertNotEqual(f.wa.root,f.w0.root);self.assertNotEqual(f.sa,f.s0)
        self.assertEqual(f.wa.source(typed.PATH),f.preimage)
        self.assertEqual(f.w0.source(typed.PATH),f.generated)
        self.assertEqual(f.wa.source.execution_inventory['engine_files'],f.w0.source.execution_inventory['engine_files'])
        for model in (f.wa,f.w0):
            self.assertEqual(len(model.flat),219);self.assertEqual(len(model.captures),111)
            self.assertEqual(model.before['root'],str(model.root))
            self.assertEqual(model.source.parent_before_ref,model.before_ref)
            store.validate_before(model.before,root=model.root,expected_source=model.binding['source'],
                expected_epoch='prefixture',identities=f.identities)
        self.assertLess(p._time(f.wa.wait['completed_at']),p._time(f.w0.launch['started_at']))

    def test_actual_owner_preflight_launch_handoff_and_retained_reader_are_cold_only(self):
        for model in (self.fixture.wa,self.fixture.w0):
            evidence=model.owner_evidence
            self.assertEqual(set(evidence),{'launch','launch_ref','bootstrap','handoff','handoff_ref','preflight','uid'})
            engine.validate_reader(model.source,expected_source=model.binding['source'])
            data.graph.launch.validate_launch_v2(model.launch,expected_epoch=model.epoch,root=model.root,
                binding=model.binding,source_reader=model.source)
            for field in ('started_at','program_selected_at'):
                altered=deepcopy(model.launch);altered[field]=model.at(.5)
                with self.subTest(field=field),self.assertRaises(p.ProtocolError):
                    data.graph.launch.validate_launch_v2(altered,expected_epoch=model.epoch,root=model.root,
                        binding=model.binding,source_reader=model.source)
            self.assertNotIn('daemon',evidence['preflight'])
            self.assertEqual((p._time(model.before['deadline_at'])-p._time(model.before['prepared_at'])).total_seconds(),2400)
            self.assertLess(p._time(evidence['launch']['spawned_at']),p._time(model.before['preparation_completed_at']))
            self.assertGreaterEqual(p._time(model.launch['program_selected_at']),p._time(model.before['preparation_completed_at']))
            self.assertNotEqual(self.fixture.wa.before['owner_nonce'],self.fixture.w0.before['owner_nonce'])
            self.assertTrue({'owner-preflight','owner-launch','owner-bootstrap','owner-handoff'}<=set(model.private))
            self.assertTrue({'clearance','owner-exit','commit-observation','disposal-commit'}.isdisjoint(model.private))

    def test_resealed_old_owner_or_missing_preflight_cannot_authenticate_new_reader(self):
        model=self.fixture.w0
        for change in ('missing','wrong-source','late-preparation','before-go','foreign-nonce','weak-disk'):
            before=deepcopy(model.before);evidence=deepcopy(model.owner_evidence)
            if change=='missing':evidence.pop('preflight')
            elif change=='wrong-source':evidence['launch']['source']=deepcopy(self.fixture.sa)
            elif change=='late-preparation':before['prepared_at']=evidence['launch']['spawned_at']
            elif change=='before-go':before['preparation_completed_at']=model.at(.5)
            elif change=='foreign-nonce':before['owner_nonce']=self.fixture.wa.before['owner_nonce']
            else:
                evidence['preflight']['storage']['filesystems'][0].update(free_bytes=4096,bavail=1)
                evidence['launch']['preflight']['sha256']=p.digest(p.canonical(evidence['preflight']))
            # Reseal every wrapper affected by the changed observation. Rejection
            # must come from actual owner/clock/storage predicates, not stale refs.
            evidence['launch_ref']['sha256']=p.digest(p.canonical(evidence['launch']))
            evidence['handoff']['launch']=deepcopy(evidence['launch_ref'])
            evidence['handoff_ref']['sha256']=p.digest(p.canonical(evidence['handoff']))
            before['owner_launch']=deepcopy(evidence['launch_ref']);before['owner_handoff']=deepcopy(evidence['handoff_ref'])
            ref={**model.before_ref,'sha256':p.digest(p.canonical(before))}
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                engine.SourceReaderV2(model.source.execution_inventory,files=model.files,
                    parent_before=before,parent_before_ref=ref,owner_evidence=evidence)

    def evidence(self):
        f=self.fixture;values={}
        # Explicit partial scope: these two modeled references are not used as
        # registration/full graph results by these independent parser tests.
        wa_ref=typed.put(values,f.wa.root/'conformance.json',{'partial-fixture':'WA'})
        w0_ref=typed.put(values,f.w0.root/'conformance.json',{'partial-fixture':'W0'})
        write,_=typed.receipt(values,graph=f.wa,witness_ref=wa_ref,mode='write',token='a',
            started_at=f.wa.at(600),preimage=f.preimage)
        transition=typed.transition(values,wa=f.wa,w0=f.w0,write=write,write_witness=wa_ref,
            preimage=f.preimage,started_at=f.wa.at(700))
        check,binding=typed.receipt(values,graph=f.w0,witness_ref=w0_ref,mode='check',token='b',
            started_at=f.w0.at(600),preimage=f.generated)
        folder=completion.root_path();text=p.canonical(binding)
        bundle=dict(version=2,kind='next-ten-fixture-origin',source=f.s0,
            binding=typed.put(values,folder/'origin-binding.json',text),binding_text=text.decode(),
            w0=w0_ref,check=check,types=transition)
        expected=dict(source=f.s0,w0=dict(source=f.s0,epoch='prefixture',record_sha256=w0_ref['sha256'],
            original_sha256=p.digest(p.canonical(f.spec))),type_check=dict(source=f.s0,mode='check',
            receipt_sha256=check['sha256'],actual_exit=0,witness_sha256=w0_ref['sha256']),original=f.spec,
            history_sha256='f'*64,protected_sha256=p.digest(p.canonical(f.w0.protected)),
            completion_sources=completion.source_hashes(),origin=typed.put(values,folder/'origin.json',bundle))
        confirmed,_,ready=completed.confirmed(values,state=f.state,original_raw=f.original_raw,
            expected=expected,target=f.w0.installed)
        def read(ref):
            raw=values[ref['path']];p.require(p.digest(raw)==ref['sha256'],'HASH');return raw
        return values,read,write,transition,check,binding,expected,confirmed,ready

    def test_real_type_write_transition_check_and_five_stage_completion_parsers(self):
        _,read,write,transition,check,binding,expected,confirmed,ready=self.evidence();f=self.fixture
        self.assertEqual(types_evidence.verify(write,mode='write',source=f.sa,identities=f.identities,reader=read)['mode'],'write')
        self.assertEqual(types_transition.verify(transition,source=f.s0,identities=f.identities,
            reader=read,source_reader=f.w0.source)['after'],f.generated)
        self.assertEqual(types_evidence.verify(check,mode='check',source=f.s0,identities=f.identities,
            reader=read,binding_value=binding)['mode'],'check')
        actual=completion.verify_confirmed(confirmed,expected=expected,identities=f.identities,
            target=f.w0.installed,reader=read)
        self.assertEqual(actual,confirmed)
        self.assertEqual(contract.ready_state(ready,receipt=actual,expected=expected,identities=f.identities,
            registry_validator=completion.legacy().f.validate_registry)['run_id'],f.state['runId'])

    def test_changed_type_or_actual_stage_input_refuses_without_success_patches(self):
        values,read,_,transition,_,_,expected,confirmed,_=self.evidence();f=self.fixture
        with self.assertRaises(p.ProtocolError):types_transition.verify(transition,source=f.s0,
            identities=f.identities,reader=read,source_reader=lambda _:b'changed generated types')
        ref=confirmed['stages'][2]['command'];receipt=json.loads(values[ref['path']]);body=receipt['input']
        values[body['path']]+=b'-- changed actual retained SQL\n'
        with self.assertRaises(p.ProtocolError):completion.verify_confirmed(confirmed,expected=expected,
            identities=f.identities,target=f.w0.installed,reader=read)

    def test_registered_fixture_uses_source_pinned_copied_legacy_bytes(self):
        model=self.fixture.w0
        self.assertEqual(model.legacy,data.legacy.expected_legacy(model.root,source_reader=model.source))
        data.legacy.validate_legacy(model.legacy,expected=model.legacy,reader=model.read)
        changed=copied_legacy();changed['foundation.receipt']+=b' '
        with self.assertRaises(p.ProtocolError):data.RetainedGraph(legacy_bytes=changed)


class ReadyUnsupported(unittest.TestCase):
    def test_ready_epoch_cannot_reuse_prefixture_or_generic_ready_example(self):
        with self.assertRaises(p.ProtocolError) as raised:data.graph.Graph(epoch='ready')
        self.assertEqual(raised.exception.code,'UNSUPPORTED')



if __name__=='__main__':unittest.main(verbosity=2)
