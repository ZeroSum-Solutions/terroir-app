"""Synthetic transport/file support only, not Ready/Parent/disposal proof."""
import importlib.util
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
import witness_protocol as p
import witness_disposal as disposal
import witness_disposal_archive as archive
import witness_disposal_namespace as namespace
import witness_disposal_state as state
import witness_startup_recipe as startup
import witness_owner_archive_test_data as data
import witness_owner_backup_io_test_data as backing
import witness_owner_disposal_test_data as wire


def metadata():
    path=Path(__file__).with_name('witness_disposal_metadata.test.py')
    spec=importlib.util.spec_from_file_location('owned_synthetic_metadata',path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module.value()


class ExternalModel(unittest.TestCase):
    def test_all_five_physical_captures_run_actual_namespace_and_config_validators(self):
        final=metadata();raws=data.physical_raws(identifier='123',expected_argv=startup.EXPECTED_ARGV,final_metadata=final)
        with tempfile.TemporaryDirectory() as name:
            root=Path(name);root.chmod(0o700);packages=[]
            for index,(path,raw) in enumerate(zip(('/',*state.PATHS),raws)):
                file=root/(str(index)+'.tar');file.write_bytes(raw);file.chmod(0o600)
                packages.append(archive.inventory(file,root=path))
            result=namespace.coverage_v2(packages,system_identifier='123',final_metadata=final,
                metadata_ref={'path':str(root/'metadata.json'),'sha256':p.digest(p.canonical(final))},
                expected_argv=startup.EXPECTED_ARGV,changes=[])
            self.assertFalse(result['restore_tested']);self.assertEqual(len(packages),5)
            with self.assertRaises(p.ProtocolError):
                namespace.coverage_v2(packages,system_identifier='124',final_metadata=final,
                    metadata_ref={'path':str(root/'metadata.json'),'sha256':p.digest(p.canonical(final))},
                    expected_argv=startup.EXPECTED_ARGV,changes=[])

    def test_fixed_backup_mapping_executes_real_exclusive_write_sync_and_readback(self):
        with tempfile.TemporaryDirectory() as name:
            base=Path(name).resolve();base.chmod(0o700);(base/'.tmp').mkdir(mode=0o700)
            target=base/'.tmp/backup-model';target.mkdir(mode=0o700)
            bound=time.monotonic()+30.0;raw=b'owned synthetic bytes\n'
            with backing.backup_namespace(SimpleNamespace(base=base)):
                path=disposal.BACKUPS/'finite-model.json'
                reference=disposal.durable.publish(path,raw,deadline=bound)
                self.assertEqual(reference,{'path':str(path),'sha256':p.digest(raw)})
                self.assertEqual(p.read_ref(reference,root=disposal.BACKUPS,limit=65536,deadline=bound),raw)
                self.assertEqual((target/path.name).read_bytes(),raw)
                with self.assertRaises((p.ProtocolError,FileExistsError)):
                    disposal.durable.publish(path,raw,deadline=bound)

    def test_external_wire_cannot_run_with_json_parent(self):
        with self.assertRaises(p.ProtocolError):
            with wire.disposal_wire(SimpleNamespace(parent={})):self.fail('forged authority entered')


if __name__=='__main__':unittest.main(verbosity=2)
