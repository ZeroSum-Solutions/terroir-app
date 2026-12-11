"""Real full-byte verifier with explicit modeled ancestry/environment IO edges.

No fixture here proves Root lineage, actual current freshness or EntryScope
admission. All nine archives/receipts/config/work predicates remain actual.
"""
from copy import deepcopy
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_entry_fresh as fresh
import witness_historical_inputs as compiler
import witness_disposal_stages as stages


def model():
    spec=importlib.util.spec_from_file_location('entry_fresh_staged_model',
        Path(__file__).with_name('witness_disposal_stages.test.py'))
    result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result


class Bytes(unittest.TestCase):
    def setUp(self):
        self.case=model().Model();self.case.setUp();self.addCleanup(self.case.doCleanups)
        case=self.case;old=case.backup;case.backup=case.root/case.parent.binding['attempt_id']
        old.rename(case.backup);case.daemon.root=case.backup
        self.patch(patch.object(fresh.disposal,'_backup_folder',return_value=case.backup))
        self.patch(patch.object(fresh.disposal,'BACKUPS',case.root))
        ready=stages.capture_all(stages.begin_capture(case.parent));self.session=ready._session
        stages.dispose(ready);s=self.session
        self.inputs=dict(before=dict(binding=case.parent.binding),source=case.parent.expected_source,
            published_ref=case.parent.published_ref,checkpoint_ref=case.parent.checkpoint_ref,
            checkpoint=s.pin,creation_label=case.parent.creation_label,epoch='prefixture',resources=s.resources,
            shutdown=s.shutdown,target=s.identifier,final_metadata=s.final,metadata_ref=s.final_ref,
            process=s.process,expected_argv=list(s.argv),completion=deepcopy(s.outcome),
            completion_ref=s.completed_ref,backup_manifest=s.manifest,work_inventory=s.work_ref)
        expected={key:value for key,value in dict(binding=case.parent.binding,epoch='prefixture',resources=s.resources,
            pin=s.pin,shutdown=s.shutdown,process=s.process,identifier=s.identifier,final=s.final,final_ref=s.final_ref,
            creation_label=case.parent.creation_label,
            intent={**{key:s.outcome[key] for key in fresh.contract.BASE_KEYS},'status':'INCOMPLETE'},
            argv=list(s.argv),destination=str(s.destination)).items()}
        self.historical=SimpleNamespace(facts=self.inputs,byte_inputs_sha256=p.digest(p.canonical(expected)))
        self.token=SimpleNamespace(deadline=s.deadline);self.cap=object()
        self.actor=self.patch(patch.object(fresh,'_actor',side_effect=self.validate_actor))
        self.compiled=self.patch(patch.object(compiler,'compile_registered',return_value=self.historical))
        self.patch(patch.object(compiler,'validate',side_effect=lambda value:self.assertIs(value,self.historical)))
        self.patch(patch.object(fresh,'ReadDaemon',return_value=object()))
        env={key:'a'*64 for key in ('protected_sha256','owned_sha256','source_sha256','observation_sha256','resource_absence_sha256')}
        self.environment=self.patch(patch.object(fresh,'_environment',side_effect=lambda *_a,**_k:(deepcopy(env),[])))
    def patch(self,value):
        result=value.start();self.addCleanup(value.stop);return result
    def validate_actor(self,value):
        self.assertIs(value,self.token);return value
    def verify(self):return fresh.verify_registration(self.token,self.cap,role='current_binding',
        installed_target=fresh.environment.commands.Target('123'),deadline=self.token.deadline)
    def test_complete_positive_runs_same_actual_nine_capture_byte_validator(self):
        with patch.object(fresh.verification,'_verify',wraps=fresh.verification._verify) as actual:
            result=self.verify()
        self.assertEqual(actual.call_count,1);self.assertEqual(result['captures'],9)
        self.assertEqual(result['work_files'],1);self.assertEqual(result['inputs_sha256'],self.historical.byte_inputs_sha256)
        self.assertEqual(result['expected_inputs_sha256'],p.digest(p.canonical(self.inputs)))
        self.assertNotEqual(result['inputs_sha256'],result['expected_inputs_sha256'])
        self.assertEqual(set(result),{'inputs_sha256','manifest','work_inventory','captures','work_files',
            'environment_before','environment_after','completion','expected_inputs_sha256'})
        self.assertEqual(self.environment.call_count,2)
    def test_changed_archive_cannot_be_accepted_as_current_backup(self):
        path=self.case.backup/'rootfs.tar';path.write_bytes(path.read_bytes()+b'corrupt')
        with self.assertRaises(p.ProtocolError):self.verify()
        self.assertEqual(self.environment.call_count,1)
    def test_original_expiry_rejects_before_any_compiler_or_archive_read(self):
        with patch.object(fresh.p.time,'monotonic',return_value=self.token.deadline+1):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):self.verify()
        self.compiled.assert_not_called();self.environment.assert_not_called()


class NoAuthority(unittest.TestCase):
    def test_forged_dict_refuses_before_history_or_body_io(self):
        with patch.object(compiler,'compile_registered',side_effect=AssertionError('no history')) as history:
            with self.assertRaises(p.ProtocolError):fresh.verify_registration({},object(),role='current_binding',
                installed_target=fresh.environment.commands.Target('123'),deadline=time.monotonic()+10)
        history.assert_not_called()


if __name__=='__main__':unittest.main()
