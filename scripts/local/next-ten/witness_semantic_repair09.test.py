"""Actual reviewed Source09 lifecycle/expiry/parser counterexamples."""
from pathlib import Path
import importlib.util
import json
import time
import unittest
import weakref
from unittest.mock import patch
import witness_protocol as p
import witness_pg17 as pg
import witness_compare as compare
import witness_semantic as semantic
import witness_semantic_budget as budget
import witness_semantic_indexes as indexes
import witness_projection_v2 as projection
import witness_catalog_views as views
import witness_test_fixtures as fx
from witness_projection_v2_test_data import sysattrs

spec=importlib.util.spec_from_file_location('repair09_view_fixture',Path(__file__).with_name('witness_catalog_views.test.py'))
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def failure(call):
    try:call()
    except BaseException as error:return error
    raise AssertionError('expected refusal')


def frames(error,name):
    trace=error.__traceback__
    while trace:
        if trace.tb_frame.f_code.co_name==name:yield trace.tb_frame
        trace=trace.tb_next


class Ownership09(unittest.TestCase):
    def test_unmanaged_actual_outputs_are_registered_and_cleared_on_encode_refusal(self):
        raw=sysattrs(fx.basic());fx.table(raw,200,'unmanaged',['a']);sysattrs(raw)
        attr=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==200 and a['attnum']==1)
        attr['attacl']={'raw':[],'entries':[{'grantor':1,'grantee':2,'privilege_type':'UPDATE','is_grantable':False}]}
        model=compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        originals=[];method=indexes.Scope._plain
        def capture(scope,kind):
            result=method(scope,kind);originals.append(result);return result
        model._budget.fragments=budget.MAX_FRAGMENTS
        with patch.object(indexes.Scope,'_plain',new=capture):error=failure(lambda:projection.sections(model))
        self.assertIsInstance(error,budget.BudgetAbort);self.assertTrue(originals)
        self.assertTrue(all(not value for value in originals));self.assertEqual(model._budget.index_live,0)
        self.assertTrue(attr['attacl']['entries']);semantic.release_catalog_v2(model)

    def test_resolution_entry_deadline_clears_retained_generator_key(self):
        ledger=budget.new_budget_v2('a'*64,'b'*64,time.monotonic()+180);key=('kind',('context',1))
        context=ledger.resolution(key);ledger.deadline=0
        error=failure(context.__enter__);self.assertIsInstance(error,budget.BudgetAbort)
        actual=list(frames(error,'resolution'));self.assertEqual(len(actual),1)
        self.assertIsNone(actual[0].f_locals['key']);self.assertFalse(ledger.active)

    def test_model_vectors_nested_maps_and_encodings_clear_before_next_pair(self):
        source=fixture.fixture()[0]();retained=[]
        try:
            with source.models('I0','I1') as pair:
                for model in pair:
                    vector=model['objects'];record=vector[0];fields=record['fields']
                    semantic.fragment_bytes(vector,model._budget,key=True)
                    retained.extend((vector,record,fields))
                raise RuntimeError('consumer retains nested models')
        except RuntimeError as error:self.assertIsNotNone(error.__traceback__)
        self.assertEqual(source._models,0);self.assertTrue(all(not value for value in retained))
        self.assertTrue(all(value._encoding is None for value in retained))
        with source.models('W123','W163') as pair:
            self.assertEqual(source._models,2);self.assertTrue(all(not value for value in retained))
            self.assertTrue(all(model['objects'] for model in pair))

    def test_partial_semantic_and_raw_normalization_failure_clears_actual_storage(self):
        raw=fx.basic();fx.select(raw,'pg_class')[0]['relnatts']+=1
        compounds=[];graphs=[];own=budget.ConstructionBudgetV2.own;decode=pg._decode_owned
        def capture(ledger,value):compounds.append(value);return own(ledger,value)
        def raw_capture(raw,server,owner):
            value=decode(raw,server,owner);graphs.extend((value,value['rows'],value['rows'][0]['values']));return value
        with patch.object(budget.ConstructionBudgetV2,'own',new=capture),patch.object(pg,'_decode_owned',side_effect=raw_capture):
            error=failure(lambda:compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'IDENTITY')
        self.assertTrue(compounds);self.assertTrue(all(not item for item in compounds));self.assertEqual(graphs,[{},[],{}])
        self.assertTrue(all(item._encoding is None for item in compounds))

    def test_actual_hook_duplicate_nonfinite_schema_and_pg_failures_clear_aliases(self):
        valid=fx.basic();bad=fx.basic();fx.select(bad,'pg_proc')[0]['prolang']=True
        bodies=[b'{"x":{"a":[1]},"x":{"b":[2]}}',b'[{"x":[1,2]},NaN]',b'{"x":[{"y":[1]}]}',fx.encoded(bad)]
        for body in bodies:
            aliases=[];original=pg._RawOwner.own
            def own(owner,value):aliases.append(value);return original(owner,value)
            with patch.object(pg._RawOwner,'own',new=own):error=failure(lambda:pg.validate_owned_raw(body,expected_server=fx.SERVER))
            self.assertIsInstance(error,p.ProtocolError);self.assertTrue(aliases)
            self.assertTrue(all(not value for value in aliases));self.assertIsNotNone(error.__traceback__)
        captured=[]
        def broken(value,server):
            captured.extend((value,value['rows'],value['rows'][0]['values']));raise p.ProtocolError('TYPE')
        with patch.object(pg,'_validate_raw_value',side_effect=broken):
            error=failure(lambda:pg.validate_owned_raw(fx.encoded(valid),expected_server=fx.SERVER))
        self.assertEqual(error.code,'TYPE');self.assertEqual(captured,[{},[],{}])

    def test_raw_cleanup_entry_abort_clears_exposed_arrays_and_retained_frame_arguments(self):
        ledger=budget.new_budget_v2('a'*64,'b'*64,time.monotonic()+180);retained=[];original=pg._RawOwner.own
        def expire(owner,value):
            original(owner,value);retained.append(value)
            if type(value) is list:owner.ledger.work=budget.MAX_WORK
        def parse():
            with pg.owned_raw(b'{"x":[[1,2],[3,4]]}',expected_server=fx.SERVER,ledger=ledger):pass
        with patch.object(pg._RawOwner,'own',new=expire):error=failure(parse)
        self.assertIsInstance(error,budget.BudgetAbort);self.assertTrue(retained)
        self.assertTrue(all(not value for value in retained))
        for frame in frames(error,'expose'):
            self.assertIsNone(frame.f_locals['value']);self.assertIsNone(frame.f_locals['item'])
        for frame in frames(error,'pairs'):
            self.assertEqual(frame.f_locals['pairs'],[])
            self.assertIsNone(frame.f_locals['value']);self.assertIsNone(frame.f_locals['result'])

    def test_normalizer_parses_one_raw_graph_and_drops_it_before_model_yield(self):
        graphs=[];loads=json.loads
        def observe(*args,**kwargs):
            result=loads(*args,**kwargs)
            if type(result) is dict and 'catalog_fields' in result:graphs.append(result)
            return result
        with patch.object(json,'loads',side_effect=observe):
            model=compare.normalize_v2(fx.encoded(fx.basic()),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        self.assertEqual(len(graphs),1);self.assertEqual(graphs[0],{});self.assertTrue(model['objects'])
        semantic.release_catalog_v2(model)

    def test_expiry_after_sections_cannot_cache_or_publish_view(self):
        source=fixture.fixture()[0]();original=projection.sections;pending=[]
        def expire(model):
            value=original(model);pending.append(model._budget);model._budget.deadline=0;return value
        with patch.object(projection,'sections',side_effect=expire):error=failure(lambda:source.view('I0'))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'LIMIT')
        self.assertFalse(source._cache);self.assertEqual(source._cache_bytes,0)
        self.assertEqual(source._view_pending_bytes,0);self.assertEqual(source._models,0)
        self.assertEqual(pending[0].index_live,0)

    def test_two_large_managed_fragments_refuse_before_final_encoding(self):
        raw=fx.basic();fx.table(raw,101,'scope_grants',__import__('witness_layout').GRANTS);sysattrs(raw)
        for rel in (100,101):next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==rel and a['attnum']==1)['attoptions']=['x'*600000]
        make,files,sources,captures=fixture.fixture()
        body=fx.encoded(raw)
        for pair in captures.values():
            record=pair['record'];ref=record['raw_catalog'];files[ref['path']]=body;ref['sha256']=p.digest(body)
            encoded=p.canonical(record);files[pair['reference']['path']]=encoded;pair['reference']['sha256']=p.digest(encoded)
        source=make()
        import witness_view_output_v2 as output
        with patch.object(output.PendingView,'publish',side_effect=AssertionError('oversized aggregate reached serializer')):
            error=failure(lambda:source.view('I0'))
        self.assertIsInstance(error,p.ProtocolError);self.assertEqual(error.code,'LIMIT')
        self.assertEqual(source._view_pending_bytes,0);self.assertFalse(source._cache)

    def test_weak_seen_backedges_do_not_retain_source_cache_or_store(self):
        source=fixture.fixture()[0]();view=source.view('I0');store=source._seen_store
        source_ref=weakref.ref(source);del source
        self.assertIsNone(source_ref());self.assertGreater(view['objects'],0)
        with self.assertRaises(p.ProtocolError):store.source
        source=fixture.fixture()[0]()
        with source.predicate('I0') as inputs:
            rows=inputs.scratch.mapping();inputs.seen_add(rows,'x',1);snapshot=inputs.snapshot(rows)
        del inputs,rows
        store_ref=weakref.ref(source._seen_store);source_ref=weakref.ref(source);del source
        self.assertIsNone(source_ref());self.assertIsNone(store_ref())
        with self.assertRaises(p.ProtocolError):snapshot._store


if __name__=='__main__':unittest.main()
