"""Actual v2 catalog replay over modeled complete Source/command artifacts."""
from copy import deepcopy
import json
import unittest
import witness_capture as capture
import witness_protocol as p
import witness_proof_v2_test_data as data


class CaptureReplay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.model=data.Model()

    def test_real213_command_replays_preserve_refs_without_stream_accumulation(self):
        checker=self.model.checker()
        for stage in p.STAGES:
            if stage not in ('I0','I1'):checker.capture(self.model.captures[stage].reference,stage)
        self.assertEqual(len(checker.captures),111);self.assertEqual(len(checker.replay.commands),213)
        self.assertTrue(all(v[1] is None for v in checker.captures.values()))
        self.assertTrue(all(v[2] is None for v in checker.replay.commands.values()))

    def test_resealed_control_failure_and_same_ref_raw_change_refuse_actual_reader(self):
        for change in ('control','raw','resource','duplicate'):
            model=deepcopy(self.model);item=model.captures['W123'];ref=item.reference
            if change=='raw':model.raw[item.record['raw_catalog']['path']]+=b'changed'
            elif change=='resource':
                record=deepcopy(item.record);record['resources']['network']='9'*64
                ref=model.replace(ref,record)
            elif change=='control':
                receipt=deepcopy(item.receipt)
                observed=p.decode(model.read(receipt['observation']),'CommandObservationV2')
                raw=p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':1})
                model.raw[observed['control']['path']]=raw;observed['control']['sha256']=p.digest(raw)
                receipt['observation']=model.replace(receipt['observation'],observed)
                receipt_ref=model.replace(item.record['command_receipt'],receipt)
                ref=model.replace(ref,{**item.record,'command_receipt':receipt_ref})
            checker=model.checker()
            if change=='duplicate':checker.capture(ref,'W123')
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):checker.capture(ref,'W123')


class Replay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model=data.Model();cls.result,cls.wrapper=cls.model.produce()

    def test_full111_real_comparator_all58_history_and50_present_transitions(self):
        result,checker=self.model.run()
        self.assertEqual(result,self.result);self.assertEqual(set(checker.captures),set(p.STAGES))
        self.assertEqual(len(self.wrapper['standard']),58);self.assertEqual(len(self.wrapper['extra']),51)
        le=p.decode(self.model.read(self.wrapper['standard_layout']),'LayoutEvidence')
        pe=p.decode(self.model.read(self.wrapper['present_layout']),'PresentLayoutEvidence')
        self.assertEqual(len(le['captures']),58);self.assertEqual(len(pe['steps']),50)
        self.assertEqual(len(pe['captures']),52)
        self.assertFalse(any(hasattr(item,'raw') for item in self.model.captures.values()))
        self.assertTrue(all(item[1] is None for item in checker.captures.values()))

    def test_wrapper_missing_capture_route_epoch_source_and_canned_comparison_refuse(self):
        for change in ('missing','extra','route','epoch','source','comparison','report'):
            model=deepcopy(self.model);wrapper=deepcopy(self.wrapper);comparison=model.comparison
            if change=='missing':wrapper['standard'].pop()
            elif change=='extra':wrapper['extra'].append(wrapper['extra'][-1])
            elif change=='route':wrapper['route']='FULLHISTORY'
            elif change=='epoch':wrapper['epoch']='ready'
            elif change=='source':wrapper['validator_sources'].pop(next(iter(wrapper['validator_sources'])))
            elif change=='report':
                ref=wrapper['layout_reports'][0];wrapper['layout_reports'][0]=model.replace(ref,{'status':'PASS'})
            else:comparison=model.replace(comparison,{'status':'PASS'})
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):model.run(wrapper,comparison)

    def test_resealed_capture_resources_query_stdout_and_wrong_migration_refuse(self):
        for change in ('resources','query','stdout','migration','field','epoch'):
            model=deepcopy(self.model);wrapper=deepcopy(self.wrapper)
            ref=wrapper['standard'][0];record=json.loads(model.read(ref))
            if change=='resources':record['resources']['db_container']='9'*64
            elif change=='query':record['query_sha256']='9'*64
            elif change=='stdout':record['raw_catalog']=model.captures['W163'].record['raw_catalog']
            elif change=='migration':record['command_receipt']=model.parts[1]['command']
            elif change=='field':record['field_manifest_sha256']='9'*64
            else:record['epoch']='ready'
            wrapper['standard'][0]=model.replace(ref,record)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):model.run(wrapper)

    def test_resealed_bad_control_bool_child_exit_and_observation_epoch_refuse(self):
        for change in ('control','child','observation'):
            model=deepcopy(self.model);item=model.captures['W123'];receipt=deepcopy(item.receipt)
            observed=p.decode(model.read(receipt['observation']),'CommandObservationV2')
            if change=='control':
                raw=p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':1})
                model.raw[observed['control']['path']]=raw;observed['control']['sha256']=p.digest(raw)
            elif change=='child':receipt['child_exit']=False
            else:observed['epoch']='ready'
            receipt['observation']=model.replace(receipt['observation'],observed)
            ref=model.replace(item.record['command_receipt'],receipt)
            record={**item.record,'command_receipt':ref}
            model.replace(item.reference,record)
            wrapper=deepcopy(self.wrapper);wrapper['standard'][0]={**item.reference,'sha256':p.digest(p.canonical(record))}
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):model.run(wrapper)

    def test_present_migration_alias_and_unproven_raw_refuse(self):
        for change in ('command','capture'):
            model=deepcopy(self.model);wrapper=deepcopy(self.wrapper)
            pe=p.decode(model.read(wrapper['present_layout']),'PresentLayoutEvidence')
            if change=='command':pe['steps'][0]['command']=model.parts[1]['command']
            else:pe['captures'][1]['raw_catalog']=model.captures['W123'].record['raw_catalog']
            wrapper['present_layout']=model.replace(wrapper['present_layout'],pe)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):model.run(wrapper)


if __name__=='__main__':unittest.main(verbosity=2)
