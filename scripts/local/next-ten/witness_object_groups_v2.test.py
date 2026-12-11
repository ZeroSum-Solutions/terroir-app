"""Actual multiset and emission first-refusal order, not count-only mocks."""
import time
import unittest
from unittest.mock import patch
import witness_compare as c
import witness_fields as f
import witness_semantic_budget as b
import witness_protocol as p
import witness_test_fixtures as fx
from witness_object_groups_v2 import ObjectGroupsV2


def ledger():return b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)


class GroupTests(unittest.TestCase):
    def group(self,bad_fields=False):
        owner=ledger();raw={'x':1};group=ObjectGroupsV2({'pg_depend':[raw]},owner)
        fields={'multiplicity':1}
        record=owner.map({'catalog':'pg_depend','key':owner.list(['depend','x']), 'fields':owner.map(fields)})
        group.add(record,raw)
        if bad_fields:
            bad=owner.map({'catalog':'pg_proc','key':owner.list(['function','public','bad',owner.list([])]),
                           'fields':owner.map({'multiplicity':1})})
            group.add(bad,{})
        return owner,group
    def test_conservation_precedes_computed_field_error_as_exact774(self):
        owner,group=self.group(True);signature=next(iter(group.raw['pg_depend']))
        group.raw['pg_depend'][signature]=2
        with self.assertRaises(p.ProtocolError) as raised:group.finish()
        self.assertEqual(raised.exception.code,'IDENTITY');owner.close_indexes(abandon=True)
        owner,group=self.group(True)
        with self.assertRaises(p.ProtocolError) as raised:group.finish()
        self.assertEqual(raised.exception.code,'SHAPE');owner.close_indexes(abandon=True)
    def test_ordinal_and_enum_errors_precede_group_finish(self):
        for mode in ('ordinal','enum'):
            raw=fx.basic()
            if mode=='ordinal':fx.select(raw,'pg_class')[0]['relnatts']+=1
            else:fx.add(raw,'pg_enum',oid=90000,enumtypid=999999,enumsortorder=1,enumlabel='bad')
            with patch.object(ObjectGroupsV2,'finish',side_effect=AssertionError('late conservation reached')):
                with self.assertRaises(p.ProtocolError) as raised:
                    c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
            self.assertEqual(raised.exception.code,'IDENTITY')
    def test_group_conservation_closes_before_output_sort(self):
        owner,group=self.group();output=group.finish()
        self.assertEqual(owner.index_categories['conservation'],0)
        self.assertEqual(owner.index_categories['groups'],0)
        self.assertEqual(owner.index_categories['raw_counter'],0)
        self.assertEqual(owner.index_categories['raw_memo'],0)
        self.assertGreater(owner.index_categories['output'],0)
        output.sort();self.assertEqual(owner.index_categories['sort_workspace'],0)
        output.close();self.assertEqual(owner.index_live,0)


if __name__=='__main__':unittest.main()
