"""Fresh sealed model pair owns one remaining LEFT allowance, never two."""
import time
import unittest
import witness_compare as c
import witness_semantic as s
import witness_semantic_pair as pair
import witness_semantic_budget as b
import witness_test_fixtures as fx
import witness_protocol as p


def model(deadline):return c.normalize_v2(fx.encoded(fx.basic()),binding=fx.BINDING,expected_server=fx.SERVER,deadline=deadline)


class PairTests(unittest.TestCase):
    def test_both_foreign_fields_stream_on_one_left_work_ledger(self):
        deadline=time.monotonic()+180;left,right=model(deadline),model(deadline)
        before=right._budget.work
        with pair.pair(left,right,deadline=deadline) as owner:
            self.assertTrue(s.equal_fragments(left['objects'],right['objects'],owner))
            self.assertEqual(right._budget.work,before)
            with self.assertRaises(p.ProtocolError):
                with pair.pair(left,right,deadline=deadline):pass
        self.assertEqual(left._budget.index_live,0)
        with self.assertRaises(p.ProtocolError):pair.validate(owner)
        s.release_catalog_v2(left);s.release_catalog_v2(right)
    def test_combined_index_allowance_and_no_new_work_allowance(self):
        deadline=time.monotonic()+180;left,right=model(deadline),model(deadline)
        with pair.pair(left,right,deadline=deadline) as owner:
            scope=owner.index_scope('diff');a=scope.sequence();z=scope.sequence()
            for _ in range(100000):a.append(None)
            with self.assertRaises(b.BudgetAbort):
                for _ in range(100000):z.append(None)
        self.assertEqual(left._budget.index_live,0)
        s.release_catalog_v2(left);s.release_catalog_v2(right)
        deadline=time.monotonic()+180;left,right=model(deadline),model(deadline)
        left._budget.work=b.MAX_WORK
        with pair.pair(left,right,deadline=deadline) as owner:
            with self.assertRaises(b.BudgetAbort):owner.step()
        s.release_catalog_v2(left);s.release_catalog_v2(right)
    def test_right_ledger_cannot_open_separate_pair_allowance(self):
        deadline=time.monotonic()+180;left,right=model(deadline),model(deadline)
        with pair.pair(left,right,deadline=deadline):
            with self.assertRaises(b.BudgetAbort):right._budget.index_scope('diff')
        s.release_catalog_v2(left);s.release_catalog_v2(right)

    def test_compact_projection_and_deadline_substitution_cannot_mint(self):
        deadline=time.monotonic()+180;left,right=model(deadline),model(deadline)
        with self.assertRaises(p.ProtocolError):
            with pair.pair(dict(s.summary_v2(left)),right,deadline=deadline):pass
        with self.assertRaises(p.ProtocolError):
            with pair.pair(left,right,deadline=deadline+1):pass
        with self.assertRaises(p.ProtocolError):pair.PairLedger()
        s.release_catalog_v2(left);s.release_catalog_v2(right)


if __name__=='__main__':unittest.main()
