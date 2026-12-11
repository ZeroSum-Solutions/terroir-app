"""Byte-backed synthetic WA/S0/W0/type/completion chain, never runtime proof.

Graph generation uses actual Source recipes. Finalization runs the real full
semantic producer, and is deliberately explicit because it is an expensive
pure operation. No RegisteredWitness, _establish or verifier result is faked.
"""
from copy import deepcopy
from pathlib import Path
import json
import fixture_completion_v2_contract as contract
import fixture_completion_v2_root as completion
import types_evidence
import types_transition
import witness_admission as admission
import witness_engine as engine
import witness_parent_store as store
import witness_legacy as legacy
import witness_protocol as p
import witness_proof_v2_graph_test_data as graph
import witness_ready_completion_test_data as completed
import witness_ready_types_test_data as typed

SA={'revision':'1'*40,'tree_sha256':'2'*64,'committed':True,'revision_role':'exact-committed-source'}
S0={**SA,'revision':'9'*40,'tree_sha256':'8'*64}


class RetainedGraph(graph.Graph):
    """The nine permitted copied bytes replace only the old synthetic fixtures."""
    def __init__(self,*,legacy_bytes,**kwargs):
        self.legacy_bytes=dict(legacy_bytes);super().__init__(**kwargs)
    def legacy_fixture(self):
        p.require(set(self.legacy_bytes)==set(legacy.KEYS),'SOURCE')
        expected=legacy.expected_legacy(self.root,source_reader=self.files.__getitem__)
        for key,raw in self.legacy_bytes.items():
            actual=self.put(legacy._name(key),raw)
            wanted=expected[key] if '.' not in key else expected[key.split('.')[0]][key.split('.')[1]]
            p.require(actual==wanted,'HASH')
        return expected
    def publication(self,record_ref):
        value=dict(version=2,epoch=self.epoch,kind='next-ten-witness-parent-published',root=str(self.root),
            binding=self.binding,before=self.before_ref,execution_inventory=self.before['execution_inventory'],
            controller_wait=self.wait_ref,conformance=record_ref,published_at=self.at(510),
            **{key:self.private[key][1] for key in ('created','identity','checkpoint')})
        p.validate_record('ParentPublishedV2',value);return self.private_obj('published',value)


class ReadyGraphFixture:
    def __init__(self,*,legacy_bytes,root=None,sa=None,s0=None,installed_identities=None):
        base=graph.data.ROOT if root is None else Path(root)
        self.sa=deepcopy(SA if sa is None else sa);self.s0=deepcopy(S0 if s0 is None else s0)
        ids=graph.owner_data.ready.example()['guard']['identities']
        self.identities=deepcopy(ids if installed_identities is None else installed_identities)
        self.state,self.original_raw,self.spec=completed.initial(self.identities)
        self.preimage=b'export type SyntheticBefore = string\n';self.generated=typed.generated()
        common=dict(epoch='prefixture',installed_identities=self.identities,legacy_bytes=legacy_bytes,
            preservation=dict(version=2,epoch='prefixture',original=self.spec))
        self.wa=RetainedGraph(root=base/'.tmp/w-aaaaaaaaaaaaaaaa',source=self.sa,
            types_source=self.preimage,start_offset=0,**common)
        self.w0=RetainedGraph(root=base/'.tmp/w-bbbbbbbbbbbbbbbb',source=self.s0,
            types_source=self.generated,start_offset=1000,**common)
        self.values={};self.finalized=False

    def read(self,ref):
        p.validate_record('ArtifactRef',ref)
        body=self.values[ref['path']]
        p.require(type(body) is bytes and p.digest(body)==ref['sha256'],'HASH');return body

    def finalize(self):
        """Real 2×219/111 producer calls; requires a coherent compatible Source."""
        p.require(not self.finalized,'EXISTS')
        for model in (self.wa,self.w0):
            model.produce();self.values.update(model.raw)
        self.wa_ref=typed.put(self.values,self.wa.root/'conformance.json',self.wa.record)
        self.w0_ref=typed.put(self.values,self.w0.root/'conformance.json',self.w0.record)
        self.wa.publication(self.wa_ref);self.w0.publication(self.w0_ref)
        self.write,self.wa_binding=typed.receipt(self.values,graph=self.wa,witness_ref=self.wa_ref,
            mode='write',token='a',started_at=self.wa.at(600),preimage=self.preimage)
        self.types=typed.transition(self.values,wa=self.wa,w0=self.w0,write=self.write,
            write_witness=self.wa_ref,preimage=self.preimage,started_at=self.wa.at(700))
        self.check,self.binding=typed.receipt(self.values,graph=self.w0,witness_ref=self.w0_ref,
            mode='check',token='b',started_at=self.w0.at(600),preimage=self.generated)
        folder=completion.root_path();text=p.canonical(self.binding)
        self.origin=dict(version=2,kind='next-ten-fixture-origin',source=self.s0,
            binding=typed.put(self.values,folder/'origin-binding.json',text),binding_text=text.decode(),
            w0=self.w0_ref,check=self.check,types=self.types)
        self.expected=dict(source=self.s0,w0=dict(source=self.s0,epoch='prefixture',
            record_sha256=self.w0_ref['sha256'],original_sha256=p.digest(p.canonical(self.spec))),
            type_check=dict(source=self.s0,mode='check',receipt_sha256=self.check['sha256'],actual_exit=0,
                witness_sha256=self.w0_ref['sha256']),original=self.spec,history_sha256='f'*64,
            protected_sha256=p.digest(p.canonical(self.w0.protected)),completion_sources=completion.source_hashes(),
            origin=typed.put(self.values,folder/'origin.json',self.origin))
        self.confirmed,self.confirmed_ref,self.ready_raw=completed.confirmed(self.values,state=self.state,
            original_raw=self.original_raw,expected=self.expected,target=self.w0.installed)
        self.finalized=True;return self

    def verify_types_completion(self):
        """No registration stub: only the independent actual pure subgraphs."""
        p.require(self.finalized,'BINDING')
        write=types_evidence.verify(self.write,mode='write',source=self.sa,identities=self.identities,reader=self.read)
        transition=types_transition.verify(self.types,source=self.s0,identities=self.identities,
            reader=self.read,source_reader=self.w0.source)
        check=types_evidence.verify(self.check,mode='check',source=self.s0,identities=self.identities,
            reader=self.read,binding_value=self.binding)
        confirmed=completion.verify_confirmed(self.confirmed,expected=self.expected,identities=self.identities,
            target=self.w0.installed,reader=self.read)
        ready=contract.ready_state(self.ready_raw,receipt=confirmed,expected=self.expected,
            identities=self.identities,registry_validator=completion.legacy().f.validate_registry)
        return dict(write=write,transition=transition,check=check,confirmed=confirmed,ready=ready)

    def retained_bytes(self):
        """Exact inputs for the real private-store loader; never a capability."""
        p.require(self.finalized,'BINDING');result=dict(self.values)
        for model in (self.wa,self.w0):
            for name,raw in model.files.items():result[model.before['source_refs'][name]['path']]=raw
            for name,value in (('before',model.before),('inventory',model.source.execution_inventory)):
                result[str(store.paths(model.root)[1][name])]=p.canonical(value)
            for value,ref in model.private.values():result[ref['path']]=p.canonical(value)
        return result
