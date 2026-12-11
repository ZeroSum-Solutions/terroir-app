"""Actual record/normalizer cache boundary on synthetic evidence, no execution."""
from copy import deepcopy
import time
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_catalog_views as v
import witness_protocol as p
import witness_pg17 as pg
import witness_test_fixtures as fx
from witness_projection_v2_test_data import sysattrs


def fixture():
    root=Path(__file__).resolve().parents[3]
    sources={name:(root/name).read_bytes() for name in set(v.engine.ENGINE_FILES)|set(v._NEW)}
    hashes={name:p.digest(raw) for name,raw in sources.items()};files={};captures={}
    resources={'project':p.PROJECT,'db_container':'a'*64,'network':'b'*64,'volume':p.VOLUME,'jobs':['c'*64,'d'*64]}
    for stage in p.STAGES:
        raw=fx.encoded(sysattrs(fx.basic()));path='/private/synthetic-catalog/'+stage+'.raw'
        rawref={'path':path,'sha256':p.digest(raw)};files[path]=raw
        record={'version':2,'epoch':'prefixture','binding':deepcopy(fx.BINDING),
          'cluster':'installed' if stage in ('I0','I1') else 'witness','stage':stage,
          'resources':{} if stage in ('I0','I1') else deepcopy(resources),
          'query_sha256':hashes['scripts/local/next-ten/witness_catalog.sql'],
          'field_manifest_sha256':p.digest(p.canonical(list(pg.field_manifest()))),
          'raw_catalog':rawref,'command_receipt':{'path':'/private/synthetic-catalog/'+stage+'.receipt','sha256':'e'*64}}
        body=p.canonical(record);recordpath='/private/synthetic-catalog/'+stage+'.json';files[recordpath]=body
        captures[stage]={'reference':{'path':recordpath,'sha256':p.digest(body)},'record':record}
    def construct(**changes):
        options={'binding':fx.BINDING,'expected_epoch':'prefixture','server':fx.SERVER,
          'engine_sources':hashes,'reader':lambda ref:files[ref['path']],
          'source_reader':sources.__getitem__,'deadline':time.monotonic()+180}
        options.update(changes);return v.CatalogSourceV2(captures,**options)
    return construct,files,sources,captures


class Views(unittest.TestCase):
    def test_models_fresh_cache_hit_miss_canonical_and_counter_parity(self):
        import witness_semantic as semantic
        snapshots=[]
        for warm in (False,True):
            make,*_=fixture();source=make()
            if warm:source.view('I0');source.view('I1')
            before=source.computation_counts()['normalizations']
            with source.models('I0','I1') as (left,right):
                snapshots.append((b''.join(semantic.iter_canonical_v2(left)),
                    b''.join(semantic.iter_canonical_v2(right)),left._budget.diagnostic(),right._budget.diagnostic()))
                self.assertEqual(left._budget.deadline,source.deadline)
                self.assertEqual(right._budget.deadline,source.deadline)
            self.assertEqual(source.computation_counts()['normalizations']-before,2)
        self.assertEqual(snapshots[0],snapshots[1])
    def test_models_pair_limit_identical_on_cache_hit_and_miss(self):
        import witness_semantic_budget as budget
        snapshots=[]
        for warm in (False,True):
            make,*_=fixture();source=make();models=[]
            if warm:source.view('I0');source.view('I1')
            with self.assertRaises(p.ProtocolError) as raised:
                with source.models('I0','I1') as (left,right):
                    models.extend((left,right));left._budget.work=budget.MAX_WORK
                    source.pair_ledger().step()
            self.assertEqual(raised.exception.code,'LIMIT');self.assertTrue(source._poisoned)
            snapshots.append(tuple(model._budget.diagnostic() for model in models))
            self.assertTrue(all(model._value is None for model in models))
        self.assertEqual(snapshots[0],snapshots[1])

    def test_complete_real_normalization_compact_immutable_cache(self):
        make,files,sources,captures=fixture();source=make();first=source.view('I0')
        self.assertGreater(first['objects'],0)
        with self.assertRaises(TypeError):first['objects']=0
        with patch.object(v.compare,'normalize_v2',side_effect=AssertionError('cache renormalized')):
            self.assertIs(first,source.view('I0'))
        self.assertLess(source._cache_bytes,v.VIEW_LIMIT)
    def test_hit_rehashes_raw_record_and_every_source(self):
        for kind in ('raw','record','source'):
            make,files,sources,captures=fixture();source=make();source.view('I0')
            if kind=='source':sources[next(iter(sources))]+=b'changed'
            else:
                ref=captures['I0']['reference'] if kind=='record' else captures['I0']['record']['raw_catalog']
                files[ref['path']]+=b' '
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):source.view('I0')
    def test_missing_v1_epoch_and_duplicate_path_refuse(self):
        for kind in ('missing','v1','epoch','path'):
            make,files,sources,captures=fixture()
            if kind=='missing':captures.pop('I1')
            elif kind=='v1':captures['I0']['record']['version']=1
            elif kind=='epoch':captures['I0']['record']['epoch']='ready'
            else:captures['I1']['record']['raw_catalog']=captures['I0']['record']['raw_catalog']
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):make()
    def test_canonical_map_order_never_selects_capture_chronology(self):
        make,files,sources,captures=fixture();captures['I0']=captures.pop('I0')
        source=make()
        self.assertEqual(source.inputs,[captures[stage]['record']['raw_catalog'] for stage in p.STAGES])
    def test_source_query_and_model_binding_not_self_asserted(self):
        make,files,sources,captures=fixture();captures['I0']['record']['query_sha256']='f'*64
        record=captures['I0'];body=p.canonical(record['record']);files[record['reference']['path']]=body
        record['reference']['sha256']=p.digest(body)
        with self.assertRaises(p.ProtocolError):make().view('I0')
    def test_model_release_even_when_consumer_raises_and_nested_limits(self):
        make,*_=fixture();source=make();models=[]
        with self.assertRaisesRegex(RuntimeError,'consumer'):
            with source.models('I0','I1') as pair:
                models.extend(pair)
                with self.assertRaises(p.ProtocolError):
                    with source.models('W123','W163'):pass
                raise RuntimeError('consumer')
        self.assertEqual(source._models,0);self.assertTrue(all(x._value is None for x in models))
        with source.raw_pair('I0','I1'):
            with self.assertRaises(p.ProtocolError):
                with source.raw('W123'):pass
        self.assertEqual(source._decoded,0)
    def test_owned_decoded_graphs_and_nested_aliases_clear_before_reentry(self):
        make,*_=fixture();source=make()
        with source.raw_pair('I0','I1') as (before,after):
            first=before;rows=before['rows'];nested=rows[0]['values'];second=after
            self.assertEqual(source._decoded,2);self.assertTrue(nested)
        self.assertEqual((first,second,rows,nested),({},{},[],{}))
        with source.raw_pair('W123','W163') as current:
            self.assertEqual(source._decoded,2)
            self.assertEqual((first,second,rows,nested),({},{},[],{}))
            self.assertTrue(all(current))
        self.assertEqual(source._decoded,0)
    def test_cleanup_precharge_failure_still_clears_actual_graph(self):
        import witness_semantic_budget as budget
        make,*_=fixture();source=make();retained=[]
        def refuse(value,ledger,*args):retained.extend((value,value['rows'],value['rows'][0]['values']));ledger.abort()
        with patch.object(v,'_cleanup_charge',side_effect=refuse):
            with self.assertRaises(p.ProtocolError):
                with source.raw('I0'):self.fail('poison yielded')
        self.assertEqual(retained,[{},[],{}]);self.assertEqual(source._decoded,0);self.assertEqual(source._models,0)

    def test_local_deadline_checked_on_hit_without_clock_artifact(self):
        make,*_=fixture();source=make();source.view('I0')
        with patch.object(v.time,'monotonic',return_value=source.deadline+1):
            with self.assertRaises(p.ProtocolError):source.view('I0')
        with self.assertRaises(p.ProtocolError):source.view('I0')
    def test_real_large_raw_mutation_not_adopted_from_prior_cache(self):
        make,files,sources,captures=fixture();source=make();source.view('I0')
        files[captures['I0']['record']['raw_catalog']['path']]=b'x'*(p.MAX_BYTES+1)
        with self.assertRaises(p.ProtocolError) as error:source.view('I0')
        self.assertEqual(error.exception.code,'LIMIT')


if __name__=='__main__':unittest.main()
