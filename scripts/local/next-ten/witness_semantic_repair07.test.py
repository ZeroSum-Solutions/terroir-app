"""Concrete Source06 counterexamples through real production boundaries."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_compare as compare
import witness_layout as layout
import witness_nodes as nodes
import witness_semantic_budget as budget
import witness_semantic_indexes as indexes
import witness_semantic_sort as sort
import witness_catalog_views as views
import witness_relation_indexes as relations
import witness_identity as identity
import witness_semantic as semantic
import witness_test_fixtures as fx

spec=importlib.util.spec_from_file_location('repair07_view_fixture',Path(__file__).with_name('witness_catalog_views.test.py'))
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)


def owner():return budget.new_budget_v2('a'*64,'b'*64,time.monotonic()+180)
def expression(count=2):
    return ('{RTEPERMISSIONINFO :relid 100 :inh true :requiredPerms 2 :checkAsUser 0 '
            ':selectedCols (b '+' '.join('8' for _ in range(count))+') :insertedCols (b) :updatedCols (b)}')


class Repairs(unittest.TestCase):
    def test_unfinished_output_clears_before_slot_release_even_with_traceback(self):
        ledger=owner();output=sort.Output(ledger);output.append(ledger.map({'value':1}))
        backing=output._records;ledger.deadline=0;retained=None
        try:output.sort()
        except budget.BudgetAbort as error:retained=error
        self.assertIsNotNone(retained);self.assertTrue(backing)
        ledger.close_indexes(abandon=True)
        self.assertEqual(backing,[]);self.assertEqual(ledger.index_categories['output'],0)
        self.assertEqual(ledger.index_live,0)
        self.assertIsNotNone(retained.__traceback__)

    def test_actual_normalizer_cleanup_clears_unfinished_output_in_retained_exception(self):
        original=sort.Output.sort;vectors=[];ledgers=[];failure=None
        def expire(output):
            if output._records and 'catalog' in output._records[0]:
                vectors.append(output._records);ledgers.append(output._ledger);output._ledger.deadline=0
            return original(output)
        with patch.object(sort.Output,'sort',new=expire):
            try:compare.normalize_v2(fx.encoded(fx.basic()),binding=fx.BINDING,
                    expected_server=fx.SERVER,deadline=time.monotonic()+180)
            except p.ProtocolError as error:failure=error
        self.assertIsNotNone(failure);self.assertEqual(failure.code,'LIMIT')
        self.assertIsNotNone(failure.__traceback__);self.assertTrue(vectors)
        self.assertTrue(all(not vector for vector in vectors))
        self.assertEqual(ledgers[0].index_categories['output'],0);self.assertEqual(ledgers[0].index_live,0)

    def test_failed_normalization_clears_owned_AST_but_never_borrowed_caller_AST(self):
        text=expression().replace(':inh true',':unexpected 1 :inh true')
        for owned in (False,True):
            ledger=owner();ids=identity.Identities(fx.basic(),budget=ledger)
            tree=nodes.parse(text,budget=ledger) if owned else nodes.parse(text)
            alias=tree.tree if owned else tree;before=deepcopy(alias)
            with self.assertRaises(p.ProtocolError):nodes.normalize(tree,ids,budget=ledger)
            self.assertEqual(alias,{} if owned else before)
            self.assertEqual(ledger.index_categories['nodes'],0);ledger.close_indexes(abandon=True)

    def test_parent_context_vector_reserves_before_append_on_real_QUERY(self):
        node_spec=importlib.util.spec_from_file_location('repair07_node_fixture',Path(__file__).with_name('witness_nodes.test.py'))
        node_fixture=importlib.util.module_from_spec(node_spec);node_spec.loader.exec_module(node_fixture)
        nested=node_fixture.nested
        ledger=owner();ids=identity.Identities(fx.basic(),budget=ledger)
        original=indexes.IndexSequence.append;blocked=[];fill=[]
        def append(sequence,value):
            if isinstance(value,indexes.IndexMap) and '_source' in value and not blocked:
                padding=ledger.index_scope('projection');fill.append(padding)
                padding._workspace(indexes.MAX_LIVE-ledger.index_live);blocked.append(sequence)
                self.assertEqual(sequence._data,[])
            return original(sequence,value)
        with patch.object(indexes.IndexSequence,'append',new=append):
            with self.assertRaises(budget.BudgetAbort):nodes.normalize(nested(1),ids,budget=ledger)
        self.assertTrue(blocked);self.assertTrue(all(x._data==[] for x in blocked))
        self.assertEqual(ledger.index_categories['nodes'],0)
        ledger.close_indexes(abandon=True);self.assertEqual(ledger.index_live,0)

    def test_parser_token_field_AST_overlap_refuses_before_200001st_slot(self):
        ledger=owner();padding=ledger.index_scope('projection');padding._workspace(30000)
        captured=[];real=nodes._plain
        def allocated(scope,kind):
            value=real(scope,kind);captured.append(value);return value
        with patch.object(nodes,'_plain',side_effect=allocated):
            with self.assertRaises(budget.BudgetAbort):nodes.parse(expression(90000),budget=ledger)
        self.assertEqual(ledger.index_peak,indexes.MAX_LIVE);self.assertTrue(captured)
        self.assertTrue(all(not value for value in captured))
        self.assertEqual(ledger.index_categories['nodes'],0);self.assertEqual(ledger.index_live,30000)
        padding.close();self.assertEqual(ledger.index_live,0)

    def test_parser_AST_stays_owned_through_normalize_then_clears_all_aliases(self):
        ledger=owner();ids=identity.Identities(fx.basic(),budget=ledger)
        handle=nodes.parse(expression(),budget=ledger);tree=handle.tree;selected=tree['selectedCols']
        parse_slots=ledger.index_categories['nodes'];self.assertGreater(parse_slots,0)
        real=nodes._normalize;observed=[]
        def normalize(*args,**kwargs):
            observed.append(ledger.index_categories['nodes']);return real(*args,**kwargs)
        with patch.object(nodes,'_normalize',side_effect=normalize):result=nodes.normalize(handle,ids,budget=ledger)
        self.assertGreaterEqual(observed[0],parse_slots);self.assertEqual((tree,selected),({},[]))
        self.assertIsNone(handle.tree);self.assertEqual(ledger.index_categories['nodes'],0)
        old=nodes.normalize(nodes.parse(expression()),identity.Identities(fx.basic()))
        self.assertEqual(b''.join(semantic._chunks(result,ledger)),p.canonical(old))
        ledger.close_indexes(abandon=True)

    def test_historical_missing_events_precedes_milestone_lookup(self):
        raw=fx.encoded(fx.basic());captures={'W123':raw,'W168_U2_READBACK':raw}
        refs=[{'path':'/synthetic/'+stage,'sha256':p.digest(raw)} for stage in captures]
        evidence={'version':1,'binding':deepcopy(fx.BINDING),'cluster':'witness',
                  'source_files':layout.MIGRATIONS,'captures':refs,'events':[]}
        with self.assertRaises(p.ProtocolError) as raised:
            layout.validate_layout(captures,evidence,expected_path='witness',binding=fx.BINDING,expected_server=fx.SERVER)
        self.assertEqual(raised.exception.code,'SOURCE')

    def test_nested_raw_refuses_before_any_RIGHT_normalization_or_parse(self):
        make,*_=fixture.fixture();source=make()
        with source.raw('I0') as left:
            count=source.computation_counts()['normalizations'];self.assertTrue(left)
            with patch.object(compare,'normalize_v2',side_effect=AssertionError('third graph')):
                with self.assertRaises(p.ProtocolError) as raised:
                    with source.raw('I1'):self.fail('nested raw yielded')
            self.assertEqual(raised.exception.code,'LIMIT')
            self.assertEqual(source.computation_counts()['normalizations'],count)
            self.assertEqual(source._decoded,1);self.assertEqual(source._models,1)
        self.assertEqual(left,{});self.assertEqual((source._decoded,source._models),(0,0))

    def test_foreign_regular_symlink_or_missing_loaded_helper_cannot_use_canonical_hash(self):
        make,*_=fixture.fixture();canonical=relations.__file__
        with tempfile.TemporaryDirectory() as directory:
            foreign=Path(directory)/'foreign.py';foreign.write_text('class Relations:\n    def __init__(self,*args):raise RuntimeError("FOREIGN")\n')
            alias=Path(directory)/'alias.py';alias.symlink_to(foreign)
            for file in (foreign,alias):
                spec=importlib.util.spec_from_file_location('witness_relation_indexes',file)
                module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
                with patch.dict(sys.modules,{'witness_relation_indexes':module}):
                    with self.assertRaises(p.ProtocolError) as raised:make().view('I0')
                self.assertEqual(raised.exception.code,'SOURCE')
            with patch.dict(sys.modules,{'witness_relation_indexes':None}):
                with self.assertRaises(p.ProtocolError):make().view('I0')
        self.assertEqual(relations.__file__,canonical);self.assertGreater(make().view('I0')['objects'],0)

    def test_actual_helper_disk_bytes_must_match_authenticated_Source_map(self):
        make,_,sources,_=fixture.fixture();name='scripts/local/next-ten/witness_relation_indexes.py'
        sources[name]+=b'\n# fake canonical reader bytes\n'
        # Rebuild expected hashes too: a supplied consistent reader/hash pair
        # still cannot authorize bytes other than the actual consumed helper.
        with self.assertRaises(p.ProtocolError):
            make(engine_sources={n:p.digest(raw) for n,raw in sources.items()}).view('I0')

    def test_ACL_settings_sort_matches_v1_and_owns_vector_and_2n_workspace(self):
        for kind in ('acl','settings'):
            raw=fx.basic();row=fx.select(raw,'pg_proc')[0]
            if kind=='acl':row['proacl']={'raw':[], 'entries':[
                {'grantor':1,'grantee':2,'privilege_type':'EXECUTE','is_grantable':False},
                {'grantor':1,'grantee':3,'privilege_type':'EXECUTE','is_grantable':True}]}
            else:row['proconfig']=[{'kind':'safe','key':'search_path','value':'public'},
                                  {'kind':'safe','key':'lock_timeout','value':'5s'}]
            body=fx.encoded(raw);old=compare.normalize(body,binding=fx.BINDING,expected_server=fx.SERVER)
            observed=[];real=sort.Output.sort
            def sorted_owned(output):
                if output._records and ('grantor' in output._records[0] or 'kind' in output._records[0]):
                    observed.append((len(output._records),output._ledger.index_categories['output']))
                return real(output)
            with patch.object(sort.Output,'sort',new=sorted_owned):
                new=compare.normalize_v2(body,binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
            self.assertTrue(observed);self.assertTrue(all(slots>=n+1 for n,slots in observed))
            self.assertEqual(b''.join(semantic.iter_canonical_v2(new)),p.canonical(old))
            self.assertGreaterEqual(new._budget.index_category_peak['sort_workspace'],2*observed[0][0])
            semantic.release_catalog_v2(new)

    def test_inner_ACL_sort_refuses_before_builtin_sort_with_no_workspace(self):
        raw=fx.basic();fx.select(raw,'pg_proc')[0]['proacl']={'raw':[], 'entries':[
            {'grantor':1,'grantee':2,'privilege_type':'EXECUTE','is_grantable':False}]}
        real=sort.Output.sort;seen=[];ledgers=[]
        def refuse(output):
            if output._records and 'grantor' in output._records[0]:
                ledger=output._ledger;ledgers.append(ledger);seen.append(output._records)
                padding=ledger.index_scope('projection');padding._workspace(indexes.MAX_LIVE-ledger.index_live)
                try:return real(output)
                finally:padding.close()
            return real(output)
        with patch.object(sort.Output,'sort',new=refuse):
            with self.assertRaises(p.ProtocolError) as raised:
                compare.normalize_v2(fx.encoded(raw),binding=fx.BINDING,expected_server=fx.SERVER,deadline=time.monotonic()+180)
        self.assertEqual(raised.exception.code,'LIMIT');self.assertTrue(seen)
        self.assertTrue(all(not vector for vector in seen));self.assertEqual(ledgers[0].index_live,0)


if __name__=='__main__':unittest.main()
