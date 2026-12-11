"""Actual shared AST walker: dual VAR expansion, scope and budget fallback."""
import time
import unittest
from unittest.mock import patch
import witness_nodes as n
import witness_identity as identity
import witness_semantic_budget as b
import witness_semantic as s
import witness_protocol as p
import witness_test_fixtures as fx


def nested(count):
    def var():return {'tag':'VAR','varno':1,'varattno':1,'vartype':20,'varlevelsup':0}
    rte={'tag':'RANGETBLENTRY','rtekind':0,'relid':100}
    tree=None
    for _ in range(count+1):
        tree=fx.complete_node({'tag':'QUERY','commandType':1,'rtable':[rte],
          'targetList':[{'tag':'TARGETENTRY','expr':var(),'resjunk':False}]})
        rte={'tag':'RANGETBLENTRY','rtekind':1,'subquery':tree}
    return tree


def context():
    raw=fx.basic();ledger=b.new_budget_v2(p.digest(fx.encoded(raw)),p.digest(p.canonical(fx.BINDING)),time.monotonic()+180)
    return ledger,identity.Identities(raw,budget=ledger)


class NodeBudgetTests(unittest.TestCase):
    def test_actual_both_VAR_branches_preserve_v1_complete_tree(self):
        tree=nested(2);ledger,ids=context();new=n.normalize(tree,ids,budget=ledger)
        old=n.normalize(tree,identity.Identities(fx.basic()))
        self.assertEqual(b''.join(s._chunks(new,ledger)),p.canonical(old))
        expression=new['targetList'][0]['expr']
        self.assertEqual(expression['varattno'],expression['varattnosyn'])
        inner_budget,inner_ids=context()
        inner=n.normalize(nested(1),inner_ids,budget=inner_budget)
        self.assertGreater(new._summary.nodes,inner._summary.nodes)
    def test_alias_kept_names_copy_is_counted_and_matches_raw_v1(self):
        raw=fx.basic();names=[{'string':row['attname']} for row in
             sorted((row for row in fx.select(raw,'pg_attribute') if row['attnum']>0),key=lambda row:row['attnum'])]
        tree=fx.complete_node({'tag':'RANGETBLENTRY','rtekind':0,'relid':100,
          'eref':{'tag':'ALIAS','aliasname':'p','colnames':names}})
        owner,ids=context();new=n.normalize(tree,ids,budget=owner)
        old=n.normalize(tree,identity.Identities(raw))
        self.assertEqual(b''.join(s._chunks(new,owner)),p.canonical(old))
        self.assertEqual(owner.index_categories['nodes'],0)
        self.assertGreater(owner.index_category_peak['nodes'],0)

    def test_real_nested_VAR_exhaustion_cannot_enter_Exception_fallback(self):
        ledger,ids=context();ledger.nodes=b.MAX_NODES-30;fallback=[]
        def wrapped():
            try:return n.normalize(nested(3),ids,budget=ledger)
            except Exception:fallback.append(True);return {'WRONG':'fallback'}
        with self.assertRaises(b.BudgetAbort):wrapped()
        self.assertEqual(fallback,[]);self.assertTrue(ledger.poisoned)
        with self.assertRaises(b.BudgetAbort):ledger.list([1])
    def test_CPU_deadline_interrupts_nested_walk_not_only_final_encoder(self):
        ledger,ids=context();ledger.deadline=180;calls=iter(range(100000))
        with patch.object(b.time,'monotonic',side_effect=lambda:0 if next(calls)<200 else 181):
            with self.assertRaises(b.BudgetAbort):n.normalize(nested(3),ids,budget=ledger)
        self.assertTrue(ledger.poisoned)
    def test_parser_checks_budget_before_token_append(self):
        ledger,ids=context();ledger.work=b.MAX_WORK
        with self.assertRaises(b.BudgetAbort):n.parse('{VAR :varno 1}',budget=ledger)
    def test_v1_default_rejects_partial_nodes_as_before(self):
        with self.assertRaises(p.ProtocolError):n.normalize({'tag':'VAR'},identity.Identities(fx.basic()))


if __name__=='__main__':unittest.main()
