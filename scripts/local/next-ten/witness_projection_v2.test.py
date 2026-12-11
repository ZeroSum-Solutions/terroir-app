"""Complete section bytes/modes reuse actual old predicates on owned models."""
import hashlib
import time
import unittest
import witness_compare as c
import witness_present_layout as present
import witness_projection_v2 as projection
import witness_semantic as semantic
import witness_test_fixtures as fx
import witness_protocol as p
from witness_projection_v2_test_data import sysattrs


def expected(raw,mode):
    method=c.other_layout_items if mode=='unmanaged' else present.project_layout_items
    digest=hashlib.sha256(b'next-ten-layout-v2\0'+mode.encode()+b'\0')
    for key,value in sorted(method(fx.encoded(raw),expected_server=fx.SERVER)):
        key=key.encode();value=p.canonical(value)
        digest.update(len(key).to_bytes(8,'big')+key+len(value).to_bytes(8,'big')+value)
    return digest.hexdigest()


class ProjectionTests(unittest.TestCase):
    def test_whole_sections_equal_old_outputs_and_zero_side_indexes(self):
        raw=fx.basic();sysattrs(raw)
        model=c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        actual=projection.sections(model)
        self.assertEqual(actual,{mode:expected(raw,mode) for mode in ('unmanaged','present')})
        self.assertEqual(model._budget.index_live,0);semantic.release_catalog_v2(model)
    def test_unmanaged_and_present_acl_modes_remain_distinct(self):
        raw=fx.basic();sysattrs(raw);fx.table(raw,200,'unmanaged',['a']);sysattrs(raw)
        attr=next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==200 and a['attnum']==1)
        attr['attacl']={'raw':[],'entries':[{'grantor':1,'grantee':2,'privilege_type':'UPDATE','is_grantable':False},
                                  {'grantor':1,'grantee':2,'privilege_type':'SELECT','is_grantable':False}]}
        model=c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        self.assertEqual(projection.sections(model),{mode:expected(raw,mode) for mode in ('unmanaged','present')})
        semantic.release_catalog_v2(model)


    def test_fragment_full_refuses_before_encoder_or_buffer_allocation(self):
        from unittest.mock import patch
        import witness_semantic_budget as budgets
        raw=fx.basic();sysattrs(raw)
        model=c.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        model._budget.fragments=budgets.MAX_FRAGMENTS
        with model._budget.index_scope('projection') as scope:
            with patch.object(projection,'_measure',side_effect=AssertionError('sized before initial reserve')), patch.object(projection,'_json',side_effect=AssertionError('encoded before reserve')):
                with self.assertRaises(budgets.BudgetAbort):projection.encoded({'x':'hello'},model._budget,scope)
        semantic.release_catalog_v2(model)
    def test_sizing_matches_core_unicode_escaping_and_integer_keys(self):
        import witness_semantic_budget as budgets
        model=c.normalize_v2(fx.encoded(sysattrs(fx.basic())),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        value={2:''.join(chr(n) for n in range(256))+'😀',1:[None,True,False,-1,1.25]}
        with model._budget.index_scope('projection') as scope:
            actual=projection.encoded(value,model._budget,scope)
        self.assertEqual(actual,(__import__('json').dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode());semantic.release_catalog_v2(model)


if __name__=='__main__':unittest.main()
