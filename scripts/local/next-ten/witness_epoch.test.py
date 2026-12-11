"""Explicit strategy dispatch, no live observer or capture execution."""
from copy import deepcopy
import unittest
from unittest.mock import patch
import witness_commands as commands
import witness_epoch as epoch
import witness_protocol as p
import witness_ready_test_data as fx


class Epoch(unittest.TestCase):
    def test_prefixture_builder_and_parser_are_exact_existing_path(self):
        original=fx.example()['expected']['original'];spec={'version':2,'epoch':'prefixture','original':original};target=commands.Target('123')
        self.assertEqual(epoch.preservation_input(spec,target=target,expected_epoch='prefixture'),
                         epoch.original.preservation_input(original,target=target))
        raw=p.canonical({'auth_sha256':original['expected']['auth_sha256'],'history_sha256':'f'*64})
        self.assertEqual(epoch.preservation_result(raw,spec=spec,expected_epoch='prefixture'),epoch.original.preservation_result(raw,spec=original))

    def test_wrong_epoch_unknown_boolean_and_legacy_tags_never_fall_through(self):
        for spec,expected in ((fx.spec(),'prefixture'),(fx.example()['expected']['original'],'ready'),(fx.spec(),True),(fx.spec(),'unreviewed')):
            with self.subTest(expected=expected),patch.object(epoch.original,'preservation_input') as old,patch.object(epoch.ready,'preservation_input') as new,self.assertRaises(p.ProtocolError):
                epoch.preservation_input(spec,target=commands.Target('123'),expected_epoch=expected)
            old.assert_not_called();new.assert_not_called()

    def test_ready_comparison_binds_current_rows_and_all_immutable_digests(self):
        spec=fx.spec();before=fx.snapshot()
        self.assertEqual(epoch.compare_results(before,before,spec=spec,expected_epoch='ready'),before)
        for change in (fx.snapshot(business=1),fx.snapshot(auth_count=1),{**before,'identity_sha256':'0'*64},
                       {**before,'history_sha256':'0'*64}):
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):epoch.compare_results(before,change,spec=spec,expected_epoch='ready')
        for mutate in (lambda s:s.update(version=True),lambda s:s.update(epoch='prefixture'),lambda s:s.update(extra='forbidden')):
            changed=deepcopy(spec);mutate(changed)
            with self.assertRaises(p.ProtocolError):epoch.validate_spec(changed,expected_epoch='ready')


if __name__=='__main__':unittest.main()
