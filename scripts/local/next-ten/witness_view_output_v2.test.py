"""Pending view capacity, real failure storage, and committed detachment."""
from pathlib import Path
import importlib.util
import sys
import weakref
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_semantic_budget as budget
import witness_view_output_v2 as output
import witness_catalog_views as views

spec=importlib.util.spec_from_file_location('view_output_fixture',Path(__file__).with_name('witness_catalog_views.test.py'))
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def failure(call):
    try:call()
    except BaseException as error:return error
    raise AssertionError('expected refusal')


def storage(head):
    result=[]
    while head is not None:result.append(head);head=head._next
    return result


class PendingOutput(unittest.TestCase):
    def test_positive_exact_canonical_and_conservative_metadata_charge(self):
        source=fixture.fixture()[0]();value={'é':['😀',None,True,1.25], 'numbers':{1:'one'}}
        with source._model(source._read('I0')) as model:
            with output.PendingView(source,model) as pending:
                overhead=sum(sys.getsizeof(item) for item in (pending,pending.__dict__,pending.scratch,pending.scratch.__dict__,pending.scratch._storage))
                self.assertLessEqual(overhead,output.OWNER_BYTES)
                root=pending.copy(value)
                expected={'é':['😀',None,True,1.25], 'numbers':{'1':'one'}}
                self.assertEqual(pending.shape+1,len(p.canonical(expected)))
                result=pending.publish(('a'*64,source._context_sha),root)
                self.assertEqual(pending.encoded,p.canonical(expected))
                self.assertGreater(source._view_pending_bytes,source._cache_bytes)
                self.assertGreaterEqual(source._cache_bytes,len(pending.encoded))
                mutable=storage(pending._head)
        self.assertEqual(source._view_pending_bytes,0)
        self.assertTrue(all(not item and item._owner is None for item in mutable))
        self.assertEqual(views.plain_view(result),expected)
        with self.assertRaises(TypeError):result['x']=1
        with self.assertRaises(TypeError):result['é'][0]='x'
        self.assertLessEqual(sys.getsizeof(result)+sys.getsizeof(result._data),output.CONTAINER+output.SLOT*len(result))

    def test_committed_cleanup_chain_cannot_retain_view_after_source_drop(self):
        source=fixture.fixture()[0]();result=source.view('I0');reference=weakref.ref(result)
        self.assertIsNone(result._next);del result,source
        self.assertIsNone(reference()) # Refcount release; never gc.collect().

    def test_aggregate_refuses_before_serialization_or_freeze_and_clears_graph(self):
        source=fixture.fixture()[0]();retained=[]
        with source._model(source._read('I0')) as model:
            try:
                with output.PendingView(source,model) as pending:
                    root=pending.mapping();pending.put(root,'left','a'*600000)
                    retained.extend(storage(pending._head))
                    with patch.object(pending,'_freeze',side_effect=AssertionError('oversize frozen')):
                        error=failure(lambda:pending.put(root,'right','b'*600000))
                    self.assertIsInstance(error,budget.BudgetAbort)
            finally:self.assertTrue(all(not item for item in retained))
        self.assertEqual(source._view_pending_bytes,0);self.assertFalse(source._cache)

    def test_failed_full_freeze_clears_mutable_and_readonly_aliases_before_release(self):
        source=fixture.fixture()[0]();committed=source.view('I0');before=views.plain_view(committed)
        old_bytes=source._cache_bytes;retained=[];original=output.PendingView._freeze
        def fail_after_copy(pending,value,depth=0):
            result=original(pending,value,depth)
            if depth==0:
                retained.extend(storage(pending._head));retained.extend(storage(pending._frozen))
                raise RuntimeError('freeze after full graph')
            return result
        with source._model(source._read('I1')) as model:
            with output.PendingView(source,model) as pending:
                root=pending.copy({'a':[{'b':'kept only on success'}]})
                with patch.object(output.PendingView,'_freeze',new=fail_after_copy):
                    error=failure(lambda:pending.publish(('f'*64,source._context_sha),root))
                self.assertIsInstance(error,RuntimeError);self.assertIsNotNone(error.__traceback__)
        self.assertTrue(all(not (item._data if isinstance(item,(output.FrozenMap,output.FrozenList)) else item) for item in retained))
        self.assertEqual(source._view_pending_bytes,0);self.assertEqual(source._cache_bytes,old_bytes)
        self.assertEqual(views.plain_view(committed),before)

    def test_encoding_and_freeze_overlap_share_cache_with_seen_before_allocation(self):
        source=fixture.fixture()[0]();retained=[]
        with source._model(source._read('I0')) as model:
            with output.PendingView(source,model) as pending:
                root=pending.copy({'a':['x'*1024]});retained.extend(storage(pending._head))
                source._cache_bytes=output.CACHE_LIMIT-source._seen_store.live_bytes-source._view_pending_bytes
                with patch.object(pending,'_freeze',side_effect=AssertionError('no capacity')):
                    error=failure(lambda:pending.publish(('f'*64,source._context_sha),root))
                self.assertIsInstance(error,budget.BudgetAbort)
        self.assertEqual(source._view_pending_bytes,0);self.assertTrue(all(not item for item in retained))

    def test_expiry_after_full_freeze_cannot_publish_and_clears_frozen_graph(self):
        source=fixture.fixture()[0]();retained=[];original=output.PendingView._freeze
        def expire(pending,value,depth=0):
            result=original(pending,value,depth)
            if depth==0:
                retained.extend(storage(pending._frozen));pending.ledger.deadline=0
            return result
        with patch.object(output.PendingView,'_freeze',new=expire):error=failure(lambda:source.view('I0'))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'LIMIT')
        self.assertTrue(retained);self.assertTrue(all(not item._data for item in retained))
        self.assertEqual(source._view_pending_bytes,0);self.assertFalse(source._cache)
        self.assertEqual(source._cache_bytes,0);self.assertEqual(source._models,0)

    def test_alias_reattach_is_refused_before_undermeasured_output(self):
        source=fixture.fixture()[0]()
        with source._model(source._read('I0')) as model:
            with output.PendingView(source,model) as pending:
                root=pending.mapping();child=pending.copy({'x':[1,2]})
                pending.put(root,'a',child)
                with self.assertRaises(p.ProtocolError):pending.put(root,'b',child)
        self.assertEqual(source._view_pending_bytes,0)


if __name__=='__main__':unittest.main()
