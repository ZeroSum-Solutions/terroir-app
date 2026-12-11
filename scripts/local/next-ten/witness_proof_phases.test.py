"""Pure synthetic v2 migration receipts, not actual execution evidence."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
import witness_engine as engine
import witness_protocol as p
import witness_proof_phases as phases

ROOT=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location('witness_v1_phase_test_model',
    ROOT/'scripts/local/next-ten/witness_proof.test.py')
model_module=importlib.util.module_from_spec(spec);spec.loader.exec_module(model_module)


class Model(model_module.Model):
    def __init__(self,epoch='prefixture'):
        super().__init__();self.epoch=epoch
        files={}
        for name in engine.required_paths():
            # A missing production authority is modeled only as trusted public
            # test bytes. This fixture does not grant launch/authority credit.
            path=ROOT/name
            files[name]=path.read_bytes() if path.is_file() else b'synthetic pending public helper'
        self.files=files;source=self.binding['source']
        inventory=engine.build_inventory(source,execution_files={n:p.digest(v) for n,v in files.items()},
            git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in files.items()},object_format='sha1')
        before={'epoch':epoch,'binding':self.binding,'expected_source':source,
            'execution_inventory':{'path':'/synthetic/inventory.json','sha256':p.digest(p.canonical(inventory))}}
        self.retained=engine.SourceReaderV2(inventory,files=files,parent_before=before,
            parent_before_ref={'path':'/synthetic/before.json','sha256':p.digest(p.canonical(before))})

    def command(self,*args,**kwargs):
        ref,value=super().command(*args,**kwargs)
        observed=p.decode(self.read(value['observation']),'CommandObservation')
        observed.update(version=2,epoch=self.epoch)
        value.update(version=2,epoch=self.epoch)
        value['observation']=self.replace(value['observation'],observed)
        return self.replace(ref,value),value

    def replay(self,*,epoch=None,source_reader=None):
        return phases.ReplayV2(expected_epoch=self.epoch if epoch is None else epoch,
            binding=self.binding,root=model_module.ATTEMPT,reader=self.read,
            source_reader=self.retained if source_reader is None else source_reader,
            ledger_sha256=self.ledger,started_at=model_module.START,completed_at=model_module.END,
            witness_target=self.witness,installed_target=self.installed)


class V2PhaseReplay(unittest.TestCase):
    def test_full102_receipts224_source_applications_for_both_epochs(self):
        for epoch in ('prefixture','ready'):
            model=Model(epoch);parts=model.migration_phases()
            result=model.replay().migrations(parts,inventory=model.inventory,jobs=model.jobs)
            self.assertEqual(result['migration_commands'],102)
            self.assertEqual(result['migration_applications'],224)
            self.assertEqual(len(result['source_coverage']),140)

    def test_wrong_epoch_reader_type_or_parent_binding_refuses(self):
        model=Model()
        for bad in ('ready','other',False):
            with self.subTest(epoch=bad),self.assertRaises(p.ProtocolError):model.replay(epoch=bad)
        with self.assertRaises(p.ProtocolError):model.replay(source_reader=model.files.__getitem__)
        model.binding=deepcopy(model.binding);model.binding['challenge']='9'*32
        with self.assertRaises(p.ProtocolError):model.replay()

    def test_epoch_cross_version_raw_input_and_child_exit_negatives(self):
        for change in ('epoch','v1','sql','child_bool','observation_epoch','observation_v1'):
            model=Model();parts=model.migration_phases();row=parts[1]
            value=p.decode(model.read(row['command']),'CommandReceiptV2')
            if change=='epoch':value['epoch']='ready'
            elif change=='v1':value['version']=1;value.pop('epoch')
            elif change=='sql':value['stdin']=model.put('wrong-sql',b'SELECT true;')
            elif change=='child_bool':value['child_exit']=False
            else:
                observed=p.decode(model.read(value['observation']),'CommandObservationV2')
                if change=='observation_epoch':observed['epoch']='ready'
                else:observed['version']=1;observed.pop('epoch')
                value['observation']=model.replace(value['observation'],observed)
            row['command']=model.replace(row['command'],value)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                model.replay().migrations(parts,inventory=model.inventory,jobs=model.jobs)

    def test_missing_extra_reordered_duplicate_and_migration_hash_refuse(self):
        model=Model();parts=model.migration_phases()
        for change in ('missing','extra','reordered','duplicate','hash'):
            supplied=deepcopy(parts)
            if change=='missing':supplied.pop()
            elif change=='extra':supplied.append(deepcopy(supplied[-1]))
            elif change=='reordered':supplied[1],supplied[2]=supplied[2],supplied[1]
            elif change=='duplicate':supplied[2]['command']=supplied[1]['command']
            else:supplied[1]['migrations'][0]['sha256']='0'*64
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                model.replay().migrations(supplied,inventory=model.inventory,jobs=model.jobs)

    def test_v1_replayer_rejects_v2_without_schema_conversion(self):
        model=Model();parts=model.migration_phases()
        with self.assertRaises(p.ProtocolError):
            model_module.Model.replay(model).migrations(parts,inventory=model.inventory,jobs=model.jobs)


if __name__=='__main__':unittest.main(verbosity=2)
