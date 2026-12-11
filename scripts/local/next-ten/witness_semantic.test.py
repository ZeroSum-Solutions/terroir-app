"""Public synthetic models; strict streaming parity and immutable boundary."""
from copy import deepcopy
import json
import time
import unittest
from unittest.mock import patch
import witness_compare as c
import witness_protocol as p
import witness_semantic as s
import witness_semantic_budget as b
import witness_test_fixtures as fx


def model(raw=None):
    return c.normalize_v2(fx.encoded(raw or fx.basic()),binding=fx.BINDING,
                          expected_server=fx.SERVER,deadline=time.monotonic()+180)


class SemanticTests(unittest.TestCase):
    def test_cached_normalizer_large_prosrc_exact_v1_order(self):
        raw=fx.basic()
        for number in range(16):fx.function(raw,2000+number,'owned_large_'+str(number),body='x'*60000)
        old=c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER);new=model(raw)
        self.assertEqual(b''.join(s.iter_canonical_v2(new)),p.canonical(old))
        self.assertTrue(all(hasattr(record,'_encoding') for record in new['objects']))

    def test_small_model_stream_is_byte_identical_to_v1(self):
        raw=fx.basic();old=c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER)
        new=model(raw);self.assertEqual(b''.join(s.iter_canonical_v2(new)),p.canonical(old))
        self.assertEqual(s.summary_v2(new)['canonical_bytes'],len(p.canonical(old)))
        self.assertEqual(s.validate_catalog_v2(new,binding=fx.BINDING),new)
    def test_unicode_numeric_escape_parity(self):
        for value in ('\x00\x1f\x7f\n\t"\\é😀',1,1.0,-0.0,True,False,None):
            ledger=b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
            data=ledger.map({'x':value})
            self.assertEqual(b''.join(s._chunks(data,ledger)),p.canonical({'x':value}))
    def test_fingerprints_domains_and_logical_oid_independence(self):
        raw=fx.basic();left=model(raw);right=model(fx.change_oids(raw,10000))
        self.assertNotEqual(s.fingerprint_v2(left),s.fingerprint_v2(right))
        self.assertEqual(s.logical_fingerprint_v2(left),s.logical_fingerprint_v2(right))
        self.assertNotEqual(s.fingerprint_v2(left,domain='catalog'),s.fingerprint_v2(left,domain='layout'))
    def test_closed_model_and_mutation_are_refused(self):
        new=model()
        with self.assertRaises(p.ProtocolError):s.DerivedCatalogV2()
        with self.assertRaises(b.BudgetAbort):new['objects'].append(None)
        with self.assertRaises(p.ProtocolError):s.summary_v2(new)
    def test_raw_alias_cannot_mutate_owned_model(self):
        raw=fx.basic();new=model(raw);before=s.fingerprint_v2(new)
        fx.select(raw,'pg_proc')[0]['prosrc']='changed'
        self.assertEqual(s.fingerprint_v2(new),before)
    def test_poisoned_encoder_maps_limit_not_fallback(self):
        new=model();new._budget.deadline=0
        with self.assertRaises(p.ProtocolError) as error:b''.join(s.iter_canonical_v2(new))
        self.assertEqual(error.exception.code,'LIMIT')
        self.assertTrue(new._budget.poisoned)
    def test_wrong_binding_and_wrong_model_rejected(self):
        new=model();other=deepcopy(fx.BINDING);other['challenge']='9'*32
        with self.assertRaises(p.ProtocolError):s.validate_catalog_v2(new,binding=other)
        with self.assertRaises(p.ProtocolError):s.summary_v2({})
    def test_cached_key_cannot_bypass_terminal_poison(self):
        ledger=b.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
        key=ledger.list(['identity',1]);s.fragment_bytes(key,ledger,key=True)
        ledger.work=b.MAX_WORK
        with self.assertRaises(b.BudgetAbort):ledger.step()
        with self.assertRaises(b.BudgetAbort):s.fragment_bytes(key,ledger,key=True)
    def test_explicit_release_breaks_full_model_owner_cycle(self):
        new=model();budget=new._budget;s.release_catalog_v2(new)
        self.assertIsNone(new._value);self.assertIsNone(budget._root)
        s.release_catalog_v2(new)
        with self.assertRaises(p.ProtocolError):s.summary_v2(new)
    def test_dependency_multiplicity_retained_not_duplicate_rows(self):
        raw=fx.basic();item=fx.add(raw,'pg_depend',classid=raw['catalog_fields']['pg_proc']['oid'],objid=30,objsubid=0,
          refclassid=raw['catalog_fields']['pg_namespace']['oid'],refobjid=10,refobjsubid=0,deptype='n')
        raw['rows'].extend(deepcopy(raw['rows'][-1]) for _ in range(2))
        new=model(raw);old=c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER)
        self.assertEqual(b''.join(s.iter_canonical_v2(new)),p.canonical(old))
        self.assertEqual([x['fields']['multiplicity'] for x in new['objects'] if x['catalog']=='pg_depend'].count(3),1)
    def test_RI_actual_topology_uses_budgeted_key_encoder_and_preserves_guards(self):
        import witness_ri as ri
        raw=fx.with_fk();old=c.normalize(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER)
        with patch.object(ri,'encoded',side_effect=AssertionError('unbudgeted key')):new=model(raw)
        self.assertEqual(b''.join(s.iter_canonical_v2(new)),p.canonical(old))
        next(t for t in fx.select(raw,'pg_trigger') if t['tgisinternal'])['tgdeferrable']=True
        with self.assertRaises(p.ProtocolError):model(raw)
    def test_deadline_at_entry_refuses_without_returning_model(self):
        with self.assertRaises(p.ProtocolError) as error:
            c.normalize_v2(fx.encoded(fx.basic()),binding=fx.BINDING,expected_server=fx.SERVER,deadline=0)
        self.assertEqual(error.exception.code,'LIMIT')

    def test_complete_large_public_catalog_crosses_generic_limits_without_large_wire_IO(self):
        raw=fx.basic()
        for number in range(512):
            oid=20000+number;fn=fx.function(raw,oid,'owned_scale_'+str(number));fn['proargtypes']=[20]*100
            for target,value in (('pg_namespace',10),('pg_type',20),('pg_authid',1),('pg_language',40)):
                fx.add(raw,'pg_depend',classid=raw['catalog_fields']['pg_proc']['oid'],objid=oid,objsubid=0,
                  refclassid=raw['catalog_fields'][target]['oid'],refobjid=value,refobjsubid=0,deptype='n')
        encoded=fx.encoded(raw)
        with self.assertRaises(p.ProtocolError) as error:c.normalize(encoded,binding=fx.BINDING,expected_server=fx.SERVER)
        self.assertEqual(error.exception.code,'LIMIT')
        actual=c.normalize_v2(encoded,binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        facts=s.summary_v2(actual)
        self.assertGreater(facts['nodes'],p.MAX_NODES)
        self.assertGreater(facts['canonical_bytes'],p.MAX_BYTES)
        self.assertEqual(sum(map(len,s.iter_canonical_v2(actual))),facts['canonical_bytes'])



class FragmentStorage(unittest.TestCase):
    def test_100000_null_arguments_stream_without_join_length_hint_vector(self):
        from unittest.mock import patch
        import witness_semantic as semantic
        import witness_semantic_budget as budgets
        ledger=budgets.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
        value=ledger.list(None for _ in range(100000));original=semantic._chunks
        class NoVector:
            def __init__(self,items):self.items=iter(items)
            def __iter__(self):return self
            def __next__(self):return next(self.items)
            def __length_hint__(self):raise AssertionError('implicit chunk-reference vector')
        with patch.object(semantic,'_chunks',side_effect=lambda *a,**kw:NoVector(original(*a,**kw))):
            actual=semantic.fragment_bytes(value,ledger)
        self.assertEqual(actual,b'['+b','.join([b'null']*100000)+b']\n')
        self.assertEqual(ledger.index_live,0)

if __name__=='__main__':unittest.main()
