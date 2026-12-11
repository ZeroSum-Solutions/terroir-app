"""Shared identity/cache constructor charges and exact v1 parity."""
import time
import unittest
import witness_identity as i
import witness_semantic_budget as b
import witness_semantic as s
import witness_protocol as p
import witness_test_fixtures as fx


def ledger(raw):return b.new_budget_v2(p.digest(fx.encoded(raw)),p.digest(p.canonical(fx.BINDING)),time.monotonic()+180)


class IdentityBudgetTests(unittest.TestCase):
    def test_complete_cache_matches_v1_and_repeated_embedding_charges(self):
        raw=fx.basic();budget=ledger(raw);new=i.Identities(raw,budget=budget);old=i.Identities(raw)
        self.assertEqual({k:i.encoded(v) for k,v in new.cache.items()},{k:i.encoded(v) for k,v in old.cache.items()})
        key=new.ref('pg_proc',30);first=budget.list([key]);before=budget.nodes
        second=budget.list([new.ref('pg_proc',30)])
        self.assertEqual(budget.nodes,before+1+key._summary.nodes);self.assertEqual(first,second)
    def test_new_raw_catalog_cannot_reuse_one_budget(self):
        raw=fx.basic();budget=ledger(raw);i.Identities(raw,budget=budget)
        with self.assertRaises(b.BudgetAbort):i.Identities(fx.basic(),budget=budget)
    def test_index_limit_interrupts_actual_identity_construction(self):
        raw=fx.basic();budget=ledger(raw);budget.index_live=200000
        with self.assertRaises(b.BudgetAbort):i.Identities(raw,budget=budget)
        self.assertTrue(budget.poisoned)
    def test_qualified_key_reservation_happens_before_formatting(self):
        raw=fx.basic();budget=ledger(raw);ids=i.Identities(raw,budget=budget)
        key=ids.attribute(100,1);budget.fragments=b.MAX_FRAGMENTS
        with self.assertRaises(b.BudgetAbort):ids.encoded(key)
        self.assertFalse(hasattr(key,'_encoding'))
    def test_long_acyclic_toast_chain_poisoned_before_python_recursion(self):
        raw=fx.basic()
        for number in range(2000):
            fx.add(raw,'pg_class',oid=10000+number,relname='toast_'+str(number),relnamespace=10,
                   relkind='t',reltoastrelid=10000+number-1 if number else 0)
        budget=ledger(raw);instance=i.Identities.__new__(i.Identities)
        with self.assertRaises(b.BudgetAbort):instance.__init__(raw,budget=budget)
        self.assertTrue(budget.poisoned);self.assertEqual(instance.active,set())
        with self.assertRaises(b.BudgetAbort):budget.step()
    def test_resolution_error_unwinds_active_addresses(self):
        raw=fx.basic();fx.select(raw,'pg_class')[0]['reltoastrelid']=100
        budget=ledger(raw);instance=i.Identities.__new__(i.Identities)
        with self.assertRaises(p.ProtocolError):instance.__init__(raw,budget=budget)
        self.assertEqual(instance.active,set())

    def test_nonallowlisted_normalized_identity_collision_still_refuses(self):
        raw=fx.basic();fx.function(raw,31,'pilot_commit_receipt')
        for budget in (None,ledger(raw)):
            with self.assertRaises(p.ProtocolError):i.Identities(raw,budget=budget)


if __name__=='__main__':unittest.main()
