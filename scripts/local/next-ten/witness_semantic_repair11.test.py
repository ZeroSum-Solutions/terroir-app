"""Real partial-success projection encoding failures release actual owned state."""
from pathlib import Path
import importlib.util
import io
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_compare as compare
import witness_catalog_views as views
import witness_projection_v2 as projection
import witness_semantic as semantic
import witness_semantic_budget as budgets
import witness_semantic_indexes as indexes
import witness_view_output_v2 as output
import witness_test_fixtures as fx
from witness_projection_v2_test_data import sysattrs

spec=importlib.util.spec_from_file_location('repair11_views',Path(__file__).with_name('witness_catalog_views.test.py'))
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


def example():
    raw=sysattrs(fx.basic());attr=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==100 and a['attnum']==1)
    attr['attoptions']=['x'*600000];fx.table(raw,200,'zz_missing',['a']);return raw


def bound_source(raw):
    make,files,_,captures=fixture.fixture();pair=captures['I0'];record=pair['record']
    body=fx.encoded(raw);files[record['raw_catalog']['path']]=body;record['raw_catalog']['sha256']=p.digest(body)
    body=p.canonical(record);files[pair['reference']['path']]=body;pair['reference']['sha256']=p.digest(body)
    return make()


def model(raw):
    return compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)


class Repair11(unittest.TestCase):
    def test_later_actual_present_error_clears_section_encoding_aliases(self):
        actual=model(example());sizes=[];original=projection._encoded
        def encode(value,ledger,scope):
            result=original(value,ledger,scope);sizes.append(len(result));return result
        try:
            with patch.object(projection,'_encoded',new=encode):error=failure(lambda:projection._section(actual,'present'))
            self.assertEqual(error.code,'IDENTITY');self.assertGreater(max(sizes),600000)
            local=next(frames(error,'_section')).f_locals
            for name in ('encoded','rawkey','key','value','attrs','row','rel','fields','record','ids','model'):
                self.assertIsNone(local[name])
            self.assertEqual(actual._budget.index_live,0)
        finally:semantic.release_catalog_v2(actual)

    def test_real_source_view_retries_leave_no_derived_frames_or_actual_storage(self):
        source=bound_source(example());errors=[];sizes=[];storage=[];semantic_storage=[];pending=[]
        encode=projection._encoded;plain=indexes.Scope._plain;own=budgets.ConstructionBudgetV2.own;init=output.PendingView.__init__
        def encoded(value,ledger,scope):
            result=encode(value,ledger,scope);sizes.append(len(result));return result
        def plain_storage(scope,kind):
            value=plain(scope,kind);storage.append(value);return value
        def semantic_owned(ledger,value):semantic_storage.append(value);return own(ledger,value)
        def initialized(owner,*args):init(owner,*args);pending.append(owner)
        with patch.object(projection,'_encoded',new=encoded),patch.object(indexes.Scope,'_plain',new=plain_storage),patch.object(budgets.ConstructionBudgetV2,'own',new=semantic_owned),patch.object(output.PendingView,'__init__',new=initialized):
            for _ in range(3):errors.append(failure(lambda:source.view('I0')))
        self.assertGreater(max(sizes),600000);self.assertTrue(storage);self.assertTrue(semantic_storage);self.assertEqual(len(pending),3)
        for error in errors:
            self.assertEqual(error.code,'IDENTITY');self.assertIsNone(error.__context__)
            self.assertFalse(list(frames(error,'_section')));self.assertFalse(list(frames(error,'_view')))
        self.assertTrue(all(not value for value in storage+semantic_storage))
        self.assertTrue(all(owner.closed and owner.encoded is None and owner.result is None and owner._head is None for owner in pending))
        self.assertTrue(all(owner.ledger.index_live==0 and owner.ledger._root is None for owner in pending))
        self.assertEqual((source._models,source._decoded,source._view_pending_bytes,source._cache_bytes),(0,0,0,0));self.assertFalse(source._cache)

    def test_unexpected_later_projection_fault_keeps_identity_trace_and_actual_cleanup(self):
        source=bound_source(example());marker=RuntimeError('later actual boundary fault');original=projection.present.present_layout_item;owners=[];sizes=[]
        init=output.PendingView.__init__;encode=projection._encoded
        def initialized(owner,*args):init(owner,*args);owners.append(owner)
        def encoded(value,ledger,scope):
            result=encode(value,ledger,scope);sizes.append(len(result));return result
        def checked(rel,*args,**kwargs):
            if rel['oid']==200:raise marker
            return original(rel,*args,**kwargs)
        with patch.object(output.PendingView,'__init__',new=initialized),patch.object(projection,'_encoded',new=encoded),patch.object(projection.present,'present_layout_item',new=checked):error=failure(lambda:source.view('I0'))
        self.assertIs(error,marker);self.assertTrue(list(frames(error,'checked')));self.assertGreater(max(sizes),600000)
        local=next(frames(error,'_section')).f_locals
        for name in ('encoded','rawkey','value','key'):self.assertIsNone(local[name])
        self.assertTrue(all(owner.closed and owner.ledger._root is None and owner.ledger.index_live==0 for owner in owners))
        self.assertEqual(source._models,0);self.assertEqual(source._view_pending_bytes,0)

    def test_failed_large_view_keeps_independently_committed_cache_intact(self):
        source=bound_source(example());warm=source.view('W123');before=views.plain_view(warm);size=source._cache_bytes
        error=failure(lambda:source.view('I0'));self.assertEqual(error.code,'IDENTITY')
        self.assertEqual(source._cache_bytes,size);self.assertEqual(views.plain_view(warm),before)
        self.assertIs(source.view('W123'),warm);self.assertEqual(source._view_pending_bytes,0)
        self.assertEqual(source._models,0)

    def test_projection_encoder_partial_write_deadline_closes_real_buffer_and_aliases(self):
        actual=model(sysattrs(fx.basic()));buffers=[];sizes=[];emit=projection._json
        class Buffer(io.BytesIO):
            def __init__(self):super().__init__();buffers.append(self)
            def write(self,raw):sizes.append(len(raw));return super().write(raw)
        def expire(value,ledger,scope,depth=0):
            for chunk in emit(value,ledger,scope,depth):
                yield chunk
                if sum(sizes)>550000:ledger.deadline=0
        try:
            with actual._budget.index_scope('projection') as scope:
                with patch.object(projection.io,'BytesIO',new=Buffer),patch.object(projection,'_json',new=expire):
                    error=failure(lambda:projection.encoded({'a':'x'*600000,'z':'later'},actual._budget,scope))
            self.assertIsInstance(error,budgets.BudgetAbort);self.assertGreater(sum(sizes),550000);self.assertTrue(all(buffer.closed for buffer in buffers))
            local=next(frames(error,'encoded')).f_locals
            for name in ('result','chunk','buffer','value'):self.assertIsNone(local[name])
            self.assertEqual(actual._budget.index_live,0)
        finally:semantic.release_catalog_v2(actual)

    def test_projection_encoder_unexpected_post_encoding_error_clears_real_result(self):
        actual=model(sysattrs(fx.basic()));marker=RuntimeError('after actual encoding');original=projection.p.require;captured=[]
        def require(condition,code='VALUE'):
            if code=='IDENTITY' and condition is True:
                captured.append(True);raise marker
            return original(condition,code)
        try:
            with actual._budget.index_scope('projection') as scope:
                with patch.object(projection.p,'require',new=require):error=failure(lambda:projection.encoded({'a':'x'*600000},actual._budget,scope))
            self.assertIs(error,marker);self.assertTrue(captured)
            local=next(frames(error,'encoded')).f_locals
            for name in ('result','chunk','buffer','value'):self.assertIsNone(local[name])
        finally:semantic.release_catalog_v2(actual)

    def test_model_hash_later_error_clears_chunk_and_value_aliases(self):
        actual=model(sysattrs(fx.basic()));original=semantic._chunks;sizes=[];marker=RuntimeError('second actual fragment')
        def chunks(value,ledger):
            if value is None:raise marker
            for raw in original(value,ledger):sizes.append(len(raw));yield raw
        try:
            with patch.object(semantic,'_chunks',new=chunks):error=failure(lambda:views.model_hash(actual,'test',[('large','x'*600000),('later',None)]))
            self.assertIs(error,marker);self.assertGreater(sum(sizes),600000)
            local=next(frames(error,'model_hash')).f_locals
            for name in ('raw','value','label','values','model'):self.assertIsNone(local[name])
        finally:semantic.release_catalog_v2(actual)


if __name__=='__main__':unittest.main()
