"""Synthetic full219 graph; no actual Native or runtime execution credit."""
from copy import deepcopy
import unittest
import witness_protocol as p
import witness_admission as admission
import witness_proof_v2_graph_test_data as data


class Edges(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.model=data.Graph()

    def test_actual_before_launch_wait_gateway_resources_219_control_receipts_and_joins(self):
        replay,checker,coverage=self.model.validate_nonsemantic()
        self.assertEqual(len(replay.commands),219);self.assertEqual(len(checker.captures),111)
        self.assertEqual(coverage['migration_applications'],224);self.assertEqual(len(self.model.workers),219)
        self.assertEqual(len(self.model.flat),219);self.assertEqual(len(self.model.phase_refs),219)
        self.assertTrue(all(value[2] is None for value in replay.commands.values()))
        self.assertNotEqual(self.model.checkpoint_ref['path'],self.model.private['checkpoint'][1]['path'])
        self.assertEqual(self.model.checkpoint_ref['sha256'],self.model.private['checkpoint'][1]['sha256'])

    def test_missing_worker_alias_target_and_private_public_checkpoint_refuse(self):
        for change in ('worker','order','checkpoint','private','raw','gateway','retarget'):
            model=deepcopy(self.model)
            if change=='worker':model.wait['workers'].pop()
            elif change=='order':model.wait['workers'][10],model.wait['workers'][11]=model.wait['workers'][11],model.wait['workers'][10]
            elif change=='checkpoint':model.checkpoint_ref=model.private['checkpoint'][1]
            elif change=='private':model.private['identity'][0]['target']='999999'
            elif change=='retarget':model.retarget_private_identity()
            elif change=='gateway':
                ref=model.events[0]['daemon_response'];model.raw[ref['path']]+=b'tampered'
            else:
                ref=model.captures['W123'].record['raw_catalog'];model.raw[ref['path']]+=b'tampered'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError) as error:model.validate_nonsemantic()
            if change=='retarget':self.assertEqual(error.exception.code,'IDENTITY')


class FullGraph(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model=data.Graph();cls.model.produce()

    def test_actual_replay_v2_entire_modeled_219_graph_and_recomputed_comparison(self):
        model=self.model
        ref=model.obj('conformance',model.record)
        with model.io():
            result=admission.replay({'witness':ref,'epoch':model.epoch},
                expected_source=model.binding['source'],expected_installed=model.expected,
                expected_legacy=model.legacy,source_reader=model.source,reader=model.read,
                deadline=__import__('time').monotonic()+600)
        p.exact(result,('record','coverage','comparison','epoch','installed'))
        self.assertEqual(result['epoch'],model.epoch)
        installed=result['installed']
        p.exact(installed,('system_identifier','history_sha256','identity_receipt',
            'preservation_receipt','preservation_spec','protected','protected_source','parent_before'))
        snapshot=p.decode(model.read(model.originals[0]),'OriginalSnapshotV2')
        observed=p.decode(model.read(snapshot['preservation']),'CommandReceiptV2')
        preservation=admission.decode(model.read(observed['stdout']))
        self.assertEqual(installed['system_identifier'],model.installed.system_identifier)
        self.assertEqual(installed['history_sha256'],preservation['history_sha256'])
        self.assertEqual(installed['identity_receipt'],snapshot['identity'])
        self.assertEqual(installed['preservation_receipt'],snapshot['preservation'])
        self.assertEqual(installed['preservation_spec'],model.expected['preservation'])
        self.assertEqual(installed['protected'],model.protected)
        self.assertEqual(installed['protected_source'],'retained-root-before')
        self.assertEqual(installed['parent_before'],model.before_ref)
        self.assertEqual(result['comparison']['status'],'PASS')
        self.assertEqual(result['coverage']['migration_applications'],224)
        self.assertEqual(result['record'],self.model.record)
        self.assertEqual(result['comparison']['coverage']['captures'],111)
        self.assertEqual(result['comparison']['coverage']['worker_commands'],219)

    def test_actual_full_verifier_rejects_resealed_parent_wait_epoch_and_result(self):
        for change in ('wait','epoch','comparison','private','resource','retarget'):
            model=deepcopy(self.model)
            if change=='epoch':model.record['epoch']='ready'
            elif change=='private':model.private['identity'][0]['target']='999999'
            elif change=='retarget':
                model.retarget_private_identity()
                index=p.decode(model.read(model.index_ref),'AttemptIndexV2');index['disposal_checkpoint']=model.checkpoint_ref
                model.record['captured_application']=model.replace(model.index_ref,index)
            else:
                index=p.decode(model.read(model.index_ref),'AttemptIndexV2')
                if change=='wait':
                    value=deepcopy(model.wait);value['workers'].pop()
                    index['controller_wait']=model.replace(model.wait_ref,value)
                elif change=='comparison':
                    index['comparison']=model.replace(model.comparison,{'status':'PASS'})
                    model.record['comparison']=index['comparison']
                else:
                    value=deepcopy(model.resource_value);value['ids']['db_container']='9'*64
                    index['resources']=model.replace(model.resource_ref,value)
                model.record['captured_application']=model.replace(model.index_ref,index)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError) as error:model.run_full()
            if change=='retarget':self.assertEqual(error.exception.code,'IDENTITY')


if __name__=='__main__':unittest.main(verbosity=2)
