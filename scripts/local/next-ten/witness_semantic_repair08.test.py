"""Reviewed accepted-value and traceback ownership counterexamples, real paths."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_compare as compare
import witness_nodes as nodes
import witness_identity as identity
import witness_semantic as semantic
import witness_semantic_budget as budget
import witness_semantic_indexes as indexes
import witness_projection_v2 as projection
import witness_present_layout as present
import witness_test_fixtures as fx
from witness_projection_v2_test_data import sysattrs


def owner():return budget.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)


def retained_failure(call):
    try:call()
    except BaseException as error:return error
    raise AssertionError('expected failure')


class Repair08(unittest.TestCase):
    def test_parser_owned_string_wrapper_becomes_independent_sealed_semantics(self):
        ledger=owner();ids=identity.Identities(fx.basic(),budget=ledger)
        parsed=nodes.parse('"hello"',budget=ledger);original=parsed.tree
        result=nodes.normalize(parsed,ids,budget=ledger)
        self.assertEqual(original,{});self.assertEqual(result,{'string':'hello'})
        self.assertIsNot(result,original);self.assertTrue(result._sealed)
        self.assertEqual(b''.join(semantic._chunks(result,ledger)),p.canonical({'string':'hello'}))
        ledger.close_indexes(abandon=True)

    def test_actual_catalog_different_quoted_defaults_remain_different(self):
        values=[]
        for text in ('a','b'):
            raw=fx.basic();fx.select(raw,'pg_proc')[0]['proargdefaults']={'raw':'"'+text+'"','sql':None}
            body=fx.encoded(raw);old=compare.normalize(body,binding=fx.BINDING,expected_server=fx.SERVER)
            new=compare.normalize_v2(body,binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
            encoded=b''.join(semantic.iter_canonical_v2(new));self.assertEqual(encoded,p.canonical(old))
            values.append(semantic.logical_fingerprint_v2(new));semantic.release_catalog_v2(new)
        self.assertNotEqual(*values)

    def test_alias_TYPE_exception_clears_actual_plain_copies_not_borrowed_tree(self):
        raw=fx.basic();names=[{'string':a['attname']} for a in fx.select(raw,'pg_attribute') if a['attrelid']==100]
        tree=fx.complete_node({'tag':'RANGETBLENTRY','rtekind':0,'relid':100,
            'eref':{'tag':'ALIAS','aliasname':42,'colnames':names}})
        before=deepcopy(tree);ledger=owner();ids=identity.Identities(raw,budget=ledger)
        copies=[];method=indexes.Scope._plain
        def storage(scope,kind):
            result=method(scope,kind);copies.append(result);return result
        with patch.object(indexes.Scope,'_plain',new=storage):
            error=retained_failure(lambda:nodes.normalize(tree,ids,budget=ledger))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'TYPE')
        self.assertIsNotNone(error.__traceback__);self.assertTrue(copies)
        self.assertTrue(all(not value for value in copies));self.assertEqual(tree,before)
        self.assertEqual(ledger.index_categories['nodes'],0);ledger.close_indexes(abandon=True)

    def test_actual_positive_vector_traceback_storage_is_empty_before_zero_slots(self):
        raw=fx.basic();fx.select(raw,'pg_class')[0]['relnatts']+=1
        captured=[];original=compare.f.validate_attribute_count
        def validate(count,positive,*,budget=None):
            captured.append((positive,budget));return original(count,positive,budget=budget)
        with patch.object(compare.f,'validate_attribute_count',new=validate):
            error=retained_failure(lambda:compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,
                        expected_server=fx.SERVER,deadline=time.monotonic()+180))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'IDENTITY')
        self.assertTrue(captured);positive,ledger=captured[0]
        self.assertIs(type(positive),indexes.IndexSequence);self.assertEqual(positive._data,[])
        self.assertEqual(ledger.index_live,0)

    def test_present_ACL_keys_refuse_before_encoding_with_no_fragment_allowance(self):
        raw=sysattrs(fx.basic());attr=next(a for a in fx.select(raw,'pg_attribute') if a['attnum']==1)
        attr['attacl']={'raw':[],'entries':[
            {'grantor':1,'grantee':2,'privilege_type':'UPDATE','is_grantable':False},
            {'grantor':1,'grantee':2,'privilege_type':'SELECT','is_grantable':False}]}
        model=compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        refs=projection.ModelReferences(model);copies=[];original=indexes.Scope._plain
        def storage(scope,kind):
            result=original(scope,kind);copies.append(result);return result
        model._budget.fragments=budget.MAX_FRAGMENTS
        with patch.object(indexes.Scope,'_plain',new=storage):
            with model._budget.index_scope('projection') as scope:
                with patch.object(projection,'_measure',side_effect=AssertionError('encoded before initial reservation')):
                    error=retained_failure(lambda:present._attr(attr,refs,owner=scope))
        self.assertIsInstance(error,budget.BudgetAbort);self.assertIsNotNone(error.__traceback__)
        self.assertTrue(copies);self.assertTrue(all(not value for value in copies))
        self.assertEqual(model._budget.index_live,0);semantic.release_catalog_v2(model)

    def test_resolution_context_tuples_are_charged_and_own_frame_aliases_cleared(self):
        spec=importlib.util.spec_from_file_location('repair08_node_fixture',Path(__file__).with_name('witness_nodes.test.py'))
        fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
        tree=fixture.nested(2);inner=tree
        while inner['rtable'][0]['rtekind']==1:inner=inner['rtable'][0]['subquery']
        inner['targetList'][0]['expr']['varattno']=32767
        ledger=owner();ids=identity.Identities(fx.basic(),budget=ledger);live=[]
        original=ledger.resolution
        def resolving(key):
            live.append((len(key[5]),ledger.index_categories['nodes']))
            return original(key)
        with patch.object(ledger,'resolution',side_effect=resolving):
            error=retained_failure(lambda:nodes.normalize(tree,ids,budget=ledger))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'IDENTITY')
        self.assertTrue(live);self.assertTrue(all(slots>=12+length for length,slots in live))
        trace=error.__traceback__;columns=variables=0
        while trace:
            frame=trace.tb_frame
            if frame.f_code.co_name=='column':
                columns+=1
                for name in ('context','key','fallback','rte_source','source'):
                    self.assertIsNone(frame.f_locals[name])
                self.assertTrue(frame.f_locals['owner']._closed)
            if frame.f_code.co_name=='var_column':
                variables+=1;self.assertIsNone(frame.f_locals['source'])
                self.assertTrue(frame.f_locals['owner']._closed)
            trace=trace.tb_next
        self.assertGreater(columns,0);self.assertGreater(variables,0)
        self.assertEqual(ledger.active,set());self.assertEqual(ledger.index_categories['nodes'],0)
        ledger.close_indexes(abandon=True)

    def test_plain_storage_is_registered_before_fallible_population(self):
        ledger=owner();scope=ledger.index_scope('projection');seen=[]
        def items():
            yield ('borrowed',seen)
            raise RuntimeError('after first populated key')
        error=retained_failure(lambda:scope.plain_mapping(items()));storage=scope._storage[0].value
        self.assertTrue(storage);scope.close();self.assertEqual(storage,{})
        self.assertEqual(seen,[]);self.assertIsNotNone(error.__traceback__);self.assertEqual(ledger.index_live,0)


if __name__=='__main__':unittest.main()
