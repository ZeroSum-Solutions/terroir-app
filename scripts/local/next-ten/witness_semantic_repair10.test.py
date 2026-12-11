"""Real validator/normalizer error storage and post-canonical traversal parity."""
import json
import time
import unittest
from unittest.mock import patch
import witness_compare as compare
import witness_pg17 as pg
import witness_protocol as p
import witness_semantic as semantic
import witness_semantic_budget as budgets
import witness_test_fixtures as fx


def failure(call):
    try:call()
    except BaseException as error:return error
    raise AssertionError('expected refusal')


def frames(error,name=None):
    trace=error.__traceback__
    while trace:
        if name is None or trace.tb_frame.f_code.co_name==name:yield trace.tb_frame
        trace=trace.tb_next


def new(body):
    return compare.normalize_v2(body,binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)


def clean_error(test,error,code):
    test.assertIsInstance(error,p.ProtocolError);test.assertEqual(error.code,code)
    test.assertIsNone(error.__context__);test.assertIsNone(error.__cause__)
    names={frame.f_code.co_name for frame in frames(error)}
    test.assertFalse(names.intersection({'canonical','loads','raw_decode','decode','_validate_raw_value','_normalize','__init__'}))


class Repair10(unittest.TestCase):
    def test_large_PG_signature_seen_and_all_row_aliases_clear_on_late_TYPE(self):
        raw=fx.basic()
        for i in range(12):fx.function(raw,1000+i,'large_'+str(i),body='x'*600000)
        fx.select(raw,'pg_proc')[-1]['prolang']=True
        error=failure(lambda:pg._validate_raw_value(raw,fx.SERVER))
        self.assertEqual(error.code,'TYPE');actual=list(frames(error,'_validate_raw_value'));self.assertEqual(len(actual),1)
        local=actual[0].f_locals;self.assertEqual(local['seen'],set());self.assertEqual(local['catalog_oids'],set())
        for name in ('value','row','key','field','val','vals','item','meta'):self.assertIsNone(local[name])
        self.assertEqual(len(fx.select(raw,'pg_proc')[-1]['prosrc']),600000)

    def test_ACL_50000_keys_and_aliases_clear_after_actual_duplicate(self):
        entries=[{'grantor':i+1,'grantee':2,'privilege_type':'EXECUTE','is_grantable':False} for i in range(50000)]
        entries.append(dict(entries[0]));raw={'raw':[],'entries':entries}
        error=failure(lambda:pg._acl(raw));self.assertEqual(error.code,'IDENTITY')
        local=next(frames(error,'_acl')).f_locals;self.assertEqual(local['seen'],set())
        for name in ('value','entry','key','item'):self.assertIsNone(local[name])
        self.assertEqual(len(entries),50001)

    def test_settings_duplicate_clears_actual_seen_and_large_scalar_alias(self):
        raw=[{'kind':'safe','key':'search_path','value':'x'*1000000}]*2
        error=failure(lambda:pg._settings_items(raw));self.assertEqual(error.code,'IDENTITY')
        local=next(frames(error,'_settings_items')).f_locals;self.assertEqual(local['seen'],set())
        for name in ('value','item','kind','key','val'):self.assertIsNone(local[name])
        self.assertEqual(len(raw[0]['value']),1000000)

    def test_noncanonical_competing_default_and_ACL_reference_keep_lexical_first_error(self):
        for reverse in (False,True):
            raw=fx.basic();row=fx.select(raw,'pg_proc')[0]
            row['proacl']={'raw':[],'entries':[{'grantor':999,'grantee':2,'privilege_type':'EXECUTE','is_grantable':False}]}
            row['proargdefaults']={'raw':'{BAD}','sql':None}
            keys=['proargdefaults','proacl']+[key for key in row if key not in ('proargdefaults','proacl')]
            if reverse:keys.reverse()
            reordered={key:row[key] for key in keys};row.clear();row.update(reordered)
            body=json.dumps(raw,ensure_ascii=True).encode()
            old=failure(lambda:compare.normalize(body,binding=fx.BINDING,expected_server=fx.SERVER))
            current=failure(lambda:new(body));self.assertEqual(old.code,'IDENTITY');clean_error(self,current,old.code)

    def test_noncanonical_PG_scalar_competing_errors_keep_lexical_first_error(self):
        raw=fx.basic();row=fx.select(raw,'pg_proc')[0];row['prosrc']=False;row['proacl']={'raw':[],'entries':[{'grantor':1,'grantee':2,'privilege_type':'INVALID','is_grantable':False}]}
        keys=['prosrc']+[key for key in row if key!='prosrc'];copy={key:row[key] for key in keys};row.clear();row.update(copy)
        body=json.dumps(raw).encode();old=failure(lambda:pg.validate_raw(body,expected_server=fx.SERVER))
        current=failure(lambda:pg.validate_owned_raw(body,expected_server=fx.SERVER))
        self.assertEqual(old.code,'VALUE');clean_error(self,current,old.code)

    def test_noncanonical_valid_input_has_exact_old_semantic_bytes(self):
        raw=fx.basic()
        for item in raw['rows']:
            row=item['values'];items=list(row.items());row.clear();row.update(reversed(items))
        body=json.dumps(raw).encode();old=compare.normalize(body,binding=fx.BINDING,expected_server=fx.SERVER)
        model=new(body)
        try:self.assertEqual(b''.join(semantic.iter_canonical_v2(model)),p.canonical(old))
        finally:semantic.release_catalog_v2(model)

    def test_shared_attribute_and_ACL_projection_matches_postcanonical_v1(self):
        import witness_present_layout as present
        import witness_projection_v2 as projection
        import witness_identity as identity
        raw=fx.basic();attr=fx.select(raw,'pg_attribute')[0]
        attr['attacl']={'raw':[],'entries':[
            {'privilege_type':'UPDATE','is_grantable':False,'grantor':1,'grantee':2},
            {'privilege_type':'SELECT','is_grantable':True,'grantor':1,'grantee':2}]}
        attr['attoptions']=[{'value':'x','kind':'safe','key':'search_path'}]
        body=json.dumps(raw).encode();old=pg.validate_raw(body,expected_server=fx.SERVER)
        oldattr=fx.select(old,'pg_attribute')[0];ids=identity.Identities(old);model=new(body)
        try:
            refs=projection.ModelReferences(model)
            with model._budget.index_scope('projection') as scope:
                actual=present._attr(attr,refs,owner=scope);expected=present._attr(oldattr,ids)
                self.assertEqual(actual,expected)
                actual=compare.other_attribute(attr,refs,owner=scope)
                self.assertEqual(actual,compare.other_attribute(oldattr,ids))
        finally:semantic.release_catalog_v2(model)

    def test_Unicode_canonical_LIMIT_drops_derived_encoding_context_and_real_storage(self):
        raw=fx.basic();row=fx.select(raw,'pg_proc')[0];row['prosrc']='\U0001f600'*800000;row['proname']='\U0001f600'*800000
        body=json.dumps(raw,ensure_ascii=False).encode();self.assertLess(len(body),p.MAX_BYTES)
        aliases=[];original=pg._RawOwner.own
        def capture(owner,value):aliases.append(value);return original(owner,value)
        with patch.object(pg._RawOwner,'own',new=capture):error=failure(lambda:pg.validate_owned_raw(body,expected_server=fx.SERVER))
        clean_error(self,error,'LIMIT');self.assertTrue(aliases);self.assertTrue(all(not value for value in aliases))
        self.assertEqual(len(row['prosrc']),800000)

    def test_large_invalid_JSON_drops_decoder_doc_and_real_exposed_storage(self):
        body=b'{"valid":{"child":[1,2]},"large":"'+b'x'*3000000+b'",invalid}'
        aliases=[];original=pg._RawOwner.own
        def capture(owner,value):aliases.append(value);return original(owner,value)
        with patch.object(pg._RawOwner,'own',new=capture):error=failure(lambda:pg.validate_owned_raw(body,expected_server=fx.SERVER))
        clean_error(self,error,'JSON_INVALID');self.assertTrue(aliases);self.assertTrue(all(not value for value in aliases))
        self.assertFalse(any('doc' in frame.f_locals for frame in frames(error)))

    def test_duplicate_and_nonfinite_decoder_errors_have_clean_code_boundary(self):
        for body,code in ((b'{"x":{"a":[1]},"x":2}','JSON_DUPLICATE'),(b'{"x":{"a":[1]},"n":NaN}','JSON_NONFINITE')):
            error=failure(lambda:pg.validate_owned_raw(body,expected_server=fx.SERVER));clean_error(self,error,code)

    def test_duplicate_qualified_function_drops_derived_ident_helper_frames_after_real_cleanup(self):
        raw=fx.basic()
        for oid in (1000,1001):
            fx.function(raw,oid,'duplicate');fx.select(raw,'pg_proc')[-1]['proargtypes']=[20]*10000
        owned=[];decoded=[];original=budgets.ConstructionBudgetV2.own;own_raw=pg._RawOwner.own
        def capture(ledger,value):owned.append(value);return original(ledger,value)
        def capture_raw(owner,value):decoded.append(value);return own_raw(owner,value)
        with patch.object(budgets.ConstructionBudgetV2,'own',new=capture),patch.object(pg._RawOwner,'own',new=capture_raw):error=failure(lambda:new(fx.encoded(raw)))
        clean_error(self,error,'IDENTITY');self.assertTrue(owned);self.assertTrue(decoded)
        self.assertTrue(all(not value for value in owned+decoded));self.assertTrue(all(getattr(value,'_encoding',None) is None for value in owned))
        self.assertEqual(len(fx.select(raw,'pg_proc')[-1]['proargtypes']),10000)

    def test_unexpected_validator_error_retains_type_identity_and_trace_but_clears_raw(self):
        marker=RuntimeError('actual validator fault');aliases=[];original=pg._RawOwner.own
        def capture(owner,value):aliases.append(value);return original(owner,value)
        def broken(value,server):raise marker
        with patch.object(pg._RawOwner,'own',new=capture),patch.object(pg,'_validate_raw_value',new=broken):
            error=failure(lambda:new(fx.encoded(fx.basic())))
        self.assertIs(error,marker);self.assertTrue(any(frame.f_code.co_name=='broken' for frame in frames(error)))
        self.assertTrue(aliases);self.assertTrue(all(not value for value in aliases))


if __name__=='__main__':unittest.main()
