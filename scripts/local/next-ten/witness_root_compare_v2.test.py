"""Synthetic complete producer bridge, never Native/runtime evidence."""
from copy import deepcopy
import time
import unittest
import witness_capture as capture
import witness_protocol as p
import witness_root_compare_v2 as bridge
import witness_proof_v2_test_data as data


class Authentication(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.model=data.Model()

    def auth(self,model):
        return bridge.authenticate(model.captures,binding=model.binding,root=data.ATTEMPT,
            reader=model.read,source_reader=model.source,expected_epoch=model.epoch,
            deadline=time.monotonic()+600,resources=data.RESOURCES,
            installed_target=model.installed,witness_target=model.witness,ledger=model.ledger)

    def test_all111_actual_v2_capture_records_and_schema2_observations(self):
        model=self.model;server,refs=self.auth(model)
        self.assertEqual(server['version_num'],170006)
        self.assertEqual(set(refs),set(p.STAGES));self.assertEqual(len(refs),111)
        self.assertEqual(len(model.parts),102);self.assertEqual(model.coverage['migration_applications'],224)
        self.assertEqual(len(p.PRESENT_PHASE_IDS),50)
        self.assertTrue(all(type(x) is capture.CaptureV2 and not hasattr(x,'raw') for x in model.captures.values()))
        for item in model.captures.values():
            observed=p.decode(model.read(item.receipt['observation']),'CommandObservationV2')
            self.assertEqual(observed['epoch'],'prefixture')

    def test_missing_unknown_epoch_query_stage_fieldmanifest_and_raw_refuse(self):
        for change in ('missing','epoch','query','stage','field','raw','v1','binding','receipt'):
            model=deepcopy(self.model);item=model.captures['W123'];record=deepcopy(item.record)
            if change=='missing':model.captures.pop('W123')
            elif change=='raw':model.raw[record['raw_catalog']['path']]=b'changed actual raw'
            else:
                if change=='epoch':record['epoch']='ready'
                elif change=='query':record['query_sha256']='9'*64
                elif change=='stage':record['stage']='W163'
                elif change=='field':record['field_manifest_sha256']='9'*64
                elif change=='v1':record['version']=1;record.pop('epoch')
                elif change=='binding':record['binding']['challenge']='9'*32
                else:record['command_receipt']=model.parts[1]['command']
                ref=model.replace(item.reference,record)
                model.captures['W123']=capture.CaptureV2(ref,record,item.receipt)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):self.auth(model)

    def test_resealed_foreign_resource_and_failed_actual_control_refuse(self):
        for change in ('resource','control','stdin','time','exit'):
            model=deepcopy(self.model);item=model.captures['W123']
            record=deepcopy(item.record);receipt=deepcopy(item.receipt)
            if change=='resource':record['resources']['db_container']='9'*64
            elif change=='stdin':
                model.raw[receipt['stdin']['path']]=b'SELECT true;';receipt['stdin']['sha256']=p.digest(b'SELECT true;')
                record['command_receipt']=model.replace(record['command_receipt'],receipt)
            elif change=='time':
                receipt['started_at']='2026-10-15T22:59:58+00:00';receipt['completed_at']='2026-10-15T22:59:59+00:00'
                record['command_receipt']=model.replace(record['command_receipt'],receipt)
            elif change=='exit':
                receipt['child_exit']=1;record['command_receipt']=model.replace(record['command_receipt'],receipt)
            else:
                observed=p.decode(model.read(receipt['observation']),'CommandObservationV2')
                raw=p.canonical({'event':'started','pid':21,'pgid':20})+p.canonical({'event':'finished','exit':1})
                model.raw[observed['control']['path']]=raw;observed['control']['sha256']=p.digest(raw)
                receipt['observation']=model.replace(receipt['observation'],observed)
                record['command_receipt']=model.replace(record['command_receipt'],receipt)
            ref=model.replace(item.reference,record)
            model.captures['W123']=capture.CaptureV2(ref,record,receipt)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):self.auth(model)

    def test_wrong_reader_epoch_and_expired_deadline_refuse(self):
        for change in ('reader','epoch','deadline'):
            model=self.model
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                bridge.authenticate(model.captures,binding=model.binding,root=data.ATTEMPT,reader=model.read,
                    source_reader=model.files.__getitem__ if change=='reader' else model.source,
                    expected_epoch='ready' if change=='epoch' else model.epoch,
                    deadline=time.monotonic()-1 if change=='deadline' else time.monotonic()+600,
                    resources=data.RESOURCES,installed_target=model.installed,witness_target=model.witness,ledger=model.ledger)


class Producer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model=data.Model();cls.result,cls.wrapper=cls.model.produce()

    def test_actual_producer_new_comparison_and_fresh_root_memo_recompute(self):
        result,checker=self.model.run()
        self.assertEqual(result,self.result);self.assertEqual(result['version'],2)
        self.assertEqual(result['kind'],'next-ten-comparison-v2');self.assertEqual(result['status'],'PASS')
        self.assertEqual(result['coverage']['captures'],111);self.assertEqual(result['coverage']['standard'],58)
        self.assertEqual(result['coverage']['present'],52);self.assertEqual(result['coverage']['worker_commands'],219)
        self.assertEqual(len(checker.captures),111);self.assertTrue(all(v[1] is None for v in checker.captures.values()))
        self.assertTrue(all(v[2] is None for v in checker.replay.commands.values()))
        self.assertGreater(len(result['checks']),30);self.assertTrue(all(c['equal'] for c in result['checks']))
        self.assertEqual(self.wrapper['version'],2);self.assertEqual(self.wrapper['epoch'],'prefixture')

    def test_changed_actual_raw_after_producer_refuses_fresh_root(self):
        model=deepcopy(self.model);ref=model.captures['W_PRESENT_READBACK'].record['raw_catalog']
        model.raw[ref['path']]+=b'changed'
        with self.assertRaises(p.ProtocolError):model.run()


if __name__=='__main__':unittest.main(verbosity=2)
