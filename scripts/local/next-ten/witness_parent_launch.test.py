"""Negative/inert parent glue checks. No successful full-native graph claimed."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_parent_launch as parent
import witness_parent_authority as authority
import witness_protocol as p
import witness_proof as proof


class ParentLaunchBoundaries(unittest.TestCase):
    def test_wrong_or_unminted_parent_refuses_before_any_private_read_marker_or_popen(self):
        for cap in (None,{},object()):
            with patch.object(parent.quarantine,'begin',side_effect=AssertionError('NO_MARKER')),\
                 patch.object(parent.subprocess,'Popen',side_effect=AssertionError('NO_PROCESS')),\
                 patch.object(Path,'lstat',side_effect=AssertionError('NO_PRIVATE_READ')),\
                 self.assertRaises(p.ProtocolError):parent.launch_parent_v2(cap)
        with self.assertRaises(p.ProtocolError):authority.ParentAuthority()

    def test_missing_actual_full_replay_or_assembly_refuses_without_success_stub(self):
        for name in ('assemble_v2','replay_v2'):
            with patch.object(proof,name,None,create=True),\
                 patch.object(parent.subprocess,'Popen',side_effect=AssertionError('NO_PROCESS')),\
                 patch.object(parent.quarantine,'begin',side_effect=AssertionError('NO_MARKER')),\
                 self.assertRaises(p.ProtocolError) as raised:parent._dependencies()
            self.assertEqual(raised.exception.code,'UNSUPPORTED')

    def test_import_has_no_runtime_git_private_authority_or_lease_effect(self):
        spec=importlib.util.spec_from_file_location('inert_parent_launch',parent.__file__)
        module=importlib.util.module_from_spec(spec)
        with patch.object(parent.subprocess,'Popen',side_effect=AssertionError('NO_PROCESS')),\
             patch.object(parent.quarantine,'begin',side_effect=AssertionError('NO_MARKER')),\
             patch.object(authority,'prepare_prefixture',side_effect=AssertionError('NO_PREPARE')):
            spec.loader.exec_module(module)


if __name__=='__main__':unittest.main(verbosity=2)
