"""Actual composition scopes, failure atomicity and model alias boundaries."""
import time
import unittest
from unittest.mock import patch
from pathlib import Path
import ast
import witness_semantic_indexes as ix
import witness_semantic_budget as b


def ledger():return b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)


class IndexTests(unittest.TestCase):
    def test_live_boundary_preallocation_and_poison_cleanup(self):
        owner=ledger();scope=owner.index_scope('diff');values=scope.mapping()
        for n in range(ix.MAX_LIVE-1):values[n]=n
        self.assertEqual(owner.index_live,ix.MAX_LIVE)
        before=dict(values)
        with self.assertRaises(b.BudgetAbort):values['overflow']=1
        self.assertEqual(values._data,before);scope.close()
        self.assertEqual(owner.index_live,0);self.assertTrue(owner.poisoned)
        self.assertEqual(owner.diagnostic()['index_peak'],ix.MAX_LIVE)
    def test_updates_allocate_nothing_and_closed_iterator_refuses(self):
        owner=ledger();scope=owner.index_scope('groups');values=scope.mapping();values['x']=1
        before=owner.index_live;values['x']=2;self.assertEqual(owner.index_live,before)
        iterator=iter(values);scope.close();scope.close()
        with self.assertRaises(b.BudgetAbort):next(iterator)
    def test_tracked_values_cannot_escape_to_semantic_containers(self):
        for method in ('attach','list','map'):
            owner=ledger();scope=owner.index_scope('diff');values=scope.mapping();values['x']=1
            with self.assertRaises(b.BudgetAbort):
                if method=='attach':owner.attach(values)
                elif method=='list':owner.list([values])
                else:owner.map({'x':values})
            scope.close();self.assertEqual(owner.index_live,0)
    def test_allocation_failure_poison_is_not_silently_recovered(self):
        owner=ledger();scope=owner.index_scope('diff')
        with self.assertRaises(RuntimeError):scope._mutate(lambda:(_ for _ in ()).throw(RuntimeError('synthetic')))
        self.assertTrue(owner.poisoned);scope.close()
        self.assertEqual(owner.index_live,0)
        self.assertEqual(owner.index_categories['diff'],0)
        self.assertEqual(owner.diagnostic()['index_cumulative'],1)
    def test_storage_creation_failure_releases_owned_reservation_and_original_error(self):
        for kind in ('mapping','sequence'):
            owner=ledger();scope=owner.index_scope('diff');error=MemoryError('owned synthetic')
            with patch.object(ix,'IndexMap' if kind=='mapping' else 'IndexSequence',side_effect=error):
                with self.assertRaises(MemoryError) as raised:getattr(scope,kind)()
            self.assertIs(raised.exception,error);scope.close()
            self.assertTrue(owner.poisoned);self.assertEqual(owner.index_live,0)

    def test_source_closed_helper_paths_regular_and_no_old_v2_index_calls(self):
        import witness_compare as compare
        directory=Path(__file__).parent;repo=directory.parents[2]
        required={'witness_semantic_indexes.py','witness_semantic_pair.py','witness_semantic_sort.py',
                  'witness_relation_indexes.py','witness_object_groups_v2.py','witness_semantic_budget.py'}
        names=set(compare.SOURCE_FILES)
        self.assertTrue({'scripts/local/next-ten/'+name for name in required}<=names)
        paths=[repo/name for name in names]
        self.assertTrue(all(path.is_file() and not path.is_symlink() and path.resolve()==path for path in paths))
        self.assertEqual(len(paths),len({path.resolve() for path in paths}))
        for name in ('witness_identity.py','witness_nodes.py','witness_ri.py','witness_compare.py',
                     'witness_object_groups_v2.py','witness_compare_v2.py','witness_catalog_views.py'):
            tree=ast.parse((directory/name).read_text())
            self.assertFalse(any(isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute)
                and node.func.attr=='index' for node in ast.walk(tree)),name)

    def test_premature_all_index_close_refuses(self):
        owner=ledger();owner.index_scope('identity').mapping()
        with self.assertRaises(b.BudgetAbort):owner.close_indexes()
        owner.close_indexes(abandon=True);self.assertEqual(owner.index_live,0)


if __name__=='__main__':unittest.main()
