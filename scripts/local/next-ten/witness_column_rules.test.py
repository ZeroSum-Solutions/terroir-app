"""Same actual default/flag predicates through Source-owned fresh inputs."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import unittest
from unittest.mock import patch
import witness_column_rules as rules
import witness_present_layout as old
import witness_layout as historical
import witness_semantic_budget as budgets
import witness_protocol as p
import witness_test_fixtures as fx


def fixtures():
    spec=importlib.util.spec_from_file_location('owned_predicate_fixtures',Path(__file__).with_name('witness_present_layout_v2.test.py'))
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value


class OwnedPredicates(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.fixture=fixtures();cls.parts=cls.fixture.public.packet()
    def test_defaults_flags_same_result_without_unbudgeted_identity_constructor(self):
        source,*_=self.fixture.fixture(self.parts)
        with source.predicate('W168_U2') as inputs:
            expected=rules.validate_defaults(deepcopy(inputs.raw));expected_flags=old._flag_defaults(deepcopy(inputs.raw))
            self.assertEqual(dict(inputs.relations()),old._relations(deepcopy(inputs.raw)))
            with patch.object(rules,'Identities',side_effect=AssertionError('whole identity rebuild')):
                self.assertEqual(inputs.defaults(),expected)
            with patch.object(old,'Identities',side_effect=AssertionError('whole identity rebuild')):
                self.assertEqual(list(inputs.flags()),expected_flags)
            self.assertGreater(inputs.budget.index_live,0)
        self.assertEqual(source._models,0);self.assertEqual(source._decoded,0)
    def test_actual_pair_remaining_left_limit_and_forged_raw_refusal(self):
        source,*_=self.fixture.fixture(self.parts)
        with self.assertRaises(p.ProtocolError) as error:
            with source.predicate_pair('W168_U2_READBACK','W_P1_D_0168') as (left,right):
                with self.assertRaises(p.ProtocolError):rules.validate_defaults(deepcopy(right.raw),inputs=right)
                self.assertIs(left.budget,right.budget)
                left.budget.left.work=budgets.MAX_WORK;right.defaults()
        self.assertEqual(error.exception.code,'LIMIT');self.assertEqual(source._decoded,0)
    def test_seen_snapshot_rollback_detaches_and_does_not_adopt_mutation(self):
        source,*_=self.fixture.fixture(self.parts)
        with source.predicate('W168_U2_READBACK') as inputs:
            seen=inputs.scratch.mapping()
            for key,row in inputs.relations().items():inputs.seen_add(seen,key,row['oid'])
            snapshot=inputs.snapshot(seen)
        original=snapshot._payload
        with self.assertRaisesRegex(RuntimeError,'rollback'):
            with source.predicate_pair('W168_U2_READBACK','W_P1_D_0168') as (left,right):
                edited=left.restore_seen(snapshot);left.seen_add(edited,'synthetic-new-relation',12345)
                updated=left.snapshot(edited);updated.close()
                raise RuntimeError('rollback')
        self.assertEqual(snapshot._payload,original)
        self.assertTrue(snapshot._used)
        with source.predicate('W168_U2') as inputs:
            with self.assertRaises(p.ProtocolError):inputs.restore_seen(snapshot)
            bounded=inputs.scratch.mapping();inputs.seen_add(bounded,'x'*(1024*1024),1)
            with self.assertRaises(budgets.BudgetAbort):inputs.snapshot(bounded)
        snapshot.close();self.assertEqual(source._seen_store.live_bytes,__import__('witness_seen_v2').STORE_BYTES)
    def test_concrete_default_sql_or_dependency_change_refuses(self):
        for field in ('sql','dependency'):
            parts=deepcopy(self.parts)
            def mutate(raw):
                relation=historical._table(raw,'pilot_packages')
                definition=next(row for row in fx.select(raw,'pg_attrdef') if row['adrelid']==relation['oid'])
                if field=='sql':definition['adbin']['sql']='synthetic-incorrect-default'
                else:
                    dep=next(row for row in fx.select(raw,'pg_depend') if row['classid']==raw['catalog_fields']['pg_attrdef']['oid'] and row['objid']==definition['oid'])
                    dep['deptype']='n'
            self.fixture.public.rebound(parts,'W_P1_U_0168',mutate);source,*_=self.fixture.fixture(parts)
            with self.assertRaises(p.ProtocolError):
                with source.predicate('W_P1_U_0168') as inputs:inputs.defaults()


if __name__=='__main__':unittest.main()
