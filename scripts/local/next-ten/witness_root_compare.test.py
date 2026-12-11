#!/usr/bin/env python3
"""Real conformance producers/consumers over explicitly synthetic in-memory rows."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).parent))
import witness_root_compare as producer
import witness_test_fixtures as fx

p=producer.p
spec=importlib.util.spec_from_file_location('root_compare_modeled',Path(__file__).with_name('witness_proof.test.py'))
modeled=importlib.util.module_from_spec(spec);spec.loader.exec_module(modeled)


class Compare(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.template=modeled.CatalogModel()
    def setUp(self):
        self.model=deepcopy(self.template);m=self.model;self.root=modeled.ATTEMPT
        self.captures={stage:producer.capture.Capture(reference=m.refs[stage],record=record,
            raw=m.read(record['raw_catalog']),receipt=p.decode(m.read(record['command_receipt']),'CommandReceipt')) for stage,record in m.records.items()}
        self.parts=list(m.parts)
        for phase in p.PRESENT_PHASE_IDS:
            item=self.captures['W_'+phase]
            self.parts.append({'id':phase,'direction':'READBACK','migrations':[],
                'input':item.receipt['stdin'],'command':item.record['command_receipt'],'catalogs':[item.reference],'jobs':[]})
        item=self.captures['W_PRESENT_READBACK']
        self.parts.append({'id':'PRESENT_READBACK','direction':'READBACK','migrations':[],
            'input':item.receipt['stdin'],'command':item.record['command_receipt'],'catalogs':[item.reference],'jobs':[]})
        self.parts=[m.obj('phase-record:'+str(i),part) for i,part in enumerate(self.parts,1)]
        m.put('present-program',modeled.source_reader(producer.present.PROGRAM_PATH))
        m.raw.pop(str(self.root/p.ARTIFACT_NAMES['comparison']))
    def test_actual_producer_recomputes_and_actual_proof_consumer_accepts_complete_synthetic_wire(self):
        m=self.model
        with patch.object(producer.capture,'reader',return_value=m.read),patch.object(p,'write_new',side_effect=lambda root,name,raw:m.put(name,raw)):
            comparison=producer.recompute(self.captures,self.parts,m.binding,self.root,source_reader=modeled.source_reader)
        wrapper=json.loads(m.read({'path':str(self.root/p.ARTIFACT_NAMES['rehearsal-catalog']),
            'sha256':p.digest(m.raw[str(self.root/p.ARTIFACT_NAMES['rehearsal-catalog'])])}))
        self.assertEqual(len(wrapper['standard']),58);self.assertEqual(len(wrapper['extra']),51)
        m.checker.capture(m.refs['I0'],'I0');m.checker.capture(m.refs['I1'],'I1')
        result=m.checker.recompute(wrapper,comparison_ref=comparison)
        self.assertEqual(result['status'],'PASS');self.assertTrue(all(check['equal'] is True for check in result['checks']))
    def test_standard_layout_events_derive_exact_actual_slots_and_cannot_omit_source_changes(self):
        standard={stage:self.captures[stage] for stage in producer.phases.standard_stages()}
        evidence=producer.layout_evidence(standard,binding=self.model.binding,server=fx.SERVER)
        self.assertEqual(len(evidence['events']),15);self.assertEqual(evidence['events'],self.model.le['events'])
        for stage in ('W_U1_0152','W_U1_0153','W_D1_0157','W_U2_0167'):
            broken=dict(standard);broken.pop(stage)
            with self.subTest(stage=stage),self.assertRaises(p.ProtocolError):producer.layout_evidence(broken,binding=self.model.binding,server=fx.SERVER)
    def test_flat_mutation_and_readback_records_are_distinct_and_both_required(self):
        extra={stage:self.captures[stage] for stage in p.PRESENT_STAGES}
        def run(refs):return producer.present_evidence(extra,refs,binding=self.model.binding,root=self.root,source_reader=modeled.source_reader,reader=self.model.read)
        result=run(self.parts);self.assertEqual(len(result['steps']),50)
        selected=next(ref for ref in self.parts if p.decode(self.model.read(ref),'Phase')['id']==p.PRESENT_PHASE_IDS[0])
        for refs in (self.parts+[selected],[ref for ref in self.parts if ref!=selected],self.parts[:-1]):
            with self.assertRaises(p.ProtocolError):run(refs)
        readback=next(ref for ref in self.parts if (lambda value:value['id']==p.PRESENT_PHASE_IDS[0] and value['direction']=='READBACK')(p.decode(self.model.read(ref),'Phase')))
        value=p.decode(self.model.read(readback),'Phase');value['command']=selected
        wrong=self.model.obj('synthetic-wrong-readback',value)
        with self.assertRaises(p.ProtocolError):run([wrong if ref==readback else ref for ref in self.parts])
    def test_capture_substitution_or_missing_complete_coverage_refuses_before_any_output(self):
        for mode in ('missing','raw','receipt'):
            broken=dict(self.captures)
            if mode=='missing':broken.pop('W_PRESENT_READBACK')
            else:
                from dataclasses import replace
                item=broken['W123'];broken['W123']=replace(item,**({'raw':b'{}'} if mode=='raw' else {'receipt':broken['I0'].receipt}))
            with self.subTest(mode=mode),patch.object(producer.capture,'reader',return_value=self.model.read),patch.object(p,'write_new') as write,self.assertRaises(p.ProtocolError):
                producer.recompute(broken,self.parts,self.model.binding,self.root,source_reader=modeled.source_reader)
            write.assert_not_called()


if __name__=='__main__':unittest.main(verbosity=2)
