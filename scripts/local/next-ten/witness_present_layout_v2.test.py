"""Real modeled50-transition fixtures through ref-backed v2, never execution."""
from copy import deepcopy
from pathlib import Path
import importlib.util
import time
import unittest
import witness_protocol as p
import witness_pg17 as pg
import witness_catalog_views as views
import witness_present_layout_v2 as present
import witness_layout_v2 as historical
import witness_test_fixtures as fx

spec=importlib.util.spec_from_file_location('present_v2_public_fixture',Path(__file__).with_name('witness_present_layout.test.py'))
public=importlib.util.module_from_spec(spec);spec.loader.exec_module(public)


def fixture(parts=None):
    parts=deepcopy(parts or public.packet());standard,evidence,extra,pe,installed=parts
    raw={**standard,**extra,'I0':installed,'I1':installed}
    refs={stage:ref for stage,ref in zip(standard,evidence['captures'])}
    refs.update({row['stage']:row['raw_catalog'] for row in pe['captures']})
    for stage in ('I0','I1'):refs[stage]={'path':'/private/synthetic-v2/'+stage+'.raw','sha256':p.digest(raw[stage])}
    root=Path(__file__).resolve().parents[3]
    sources={name:(root/name).read_bytes() for name in set(views.engine.ENGINE_FILES)|set(views._NEW)}
    hashes={name:p.digest(body) for name,body in sources.items()};files={};captures={}
    resources={'project':p.PROJECT,'db_container':'a'*64,'network':'b'*64,'volume':p.VOLUME,'jobs':['c'*64,'d'*64]}
    for stage in p.STAGES:
        files[refs[stage]['path']]=raw[stage]
        record={'version':2,'epoch':'prefixture','binding':deepcopy(fx.BINDING),
          'cluster':'installed' if stage in ('I0','I1') else 'witness','stage':stage,
          'resources':{} if stage in ('I0','I1') else deepcopy(resources),
          'query_sha256':hashes['scripts/local/next-ten/witness_catalog.sql'],
          'field_manifest_sha256':p.digest(p.canonical(list(pg.field_manifest()))),
          'raw_catalog':refs[stage],'command_receipt':{'path':'/private/synthetic-v2/'+stage+'.command','sha256':'e'*64}}
        body=p.canonical(record);path='/private/synthetic-v2/'+stage+'.capture';files[path]=body
        captures[stage]={'reference':{'path':path,'sha256':p.digest(body)},'record':record}
    source=views.CatalogSourceV2(captures,binding=fx.BINDING,expected_epoch='prefixture',server=fx.SERVER,
        engine_sources=hashes,reader=lambda ref:files[ref['path']],source_reader=sources.__getitem__,deadline=time.monotonic()+180)
    return source,evidence,pe,parts,files,captures


class PresentV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.parts=public.packet()
    def test_all52_observations50_transitions_templates_defaults_writers(self):
        source,le,pe,*_=fixture(self.parts)
        history=historical.validate_layout_v2(source,le)
        result=present.validate_present_layout_v2(source,pe,program_bytes=public.PROGRAM)
        self.assertEqual(history['events_validated'],15);self.assertEqual(result['status'],'PASS')
        self.assertEqual(len(result['capture_hashes']),52);self.assertEqual(len(result['checks']),105)
        self.assertFalse(result['execution_admission']);self.assertFalse(result['past_execution_proven'])
        self.assertEqual(source._models,0);self.assertEqual(source._decoded,0)
        import witness_seen_v2 as seen
        self.assertEqual(source._seen_store.live_bytes,seen.STORE_BYTES)
        self.assertIsNone(source._seen_store.current);self.assertIsNone(source._seen_store.pending)
    def test_shared_managed_constructor_retains_all_cycle_tombstones(self):
        source,*_=fixture(self.parts)
        for stage in ('W123','W163','W168_U2','W_P5_U_0168'):
            actual=historical.managed(source,stage)
            with source.raw(stage) as raw:
                for name in public.old.MANAGED:self.assertEqual(actual[name],public.old._table(raw,name))
        self.assertEqual(historical.managed(source,'W_P5_U_0168')['scope_grants']['relnatts'],32)
    def test_bad_phase_order_or_same_template_is_not_complete_cycle(self):
        source,le,pe,*_=fixture(self.parts);pe['steps'][0],pe['steps'][1]=pe['steps'][1],pe['steps'][0]
        with self.assertRaises(p.ProtocolError):present.validate_present_layout_v2(source,pe,program_bytes=public.PROGRAM)
        source,le,pe,parts,*_=fixture(self.parts)
        pe['captures'].pop()
        with self.assertRaises(p.ProtocolError):present.validate_present_layout_v2(source,pe,program_bytes=public.PROGRAM)
    def test_changed_physical_tombstone_or_missing_default_refuses(self):
        parts=deepcopy(self.parts)
        def mutation(raw):
            table=public.old._table(raw,'scope_grants')
            next(a for a in fx.select(raw,'pg_attribute') if a['attrelid']==table['oid'] and a['attnum']==21)['attlen']=7
        public.rebound(parts,'W_P1_D_0167',mutation)
        source,le,pe,*_=fixture(parts)
        with self.assertRaises(p.ProtocolError):present.validate_present_layout_v2(source,pe,program_bytes=public.PROGRAM)


if __name__=='__main__':unittest.main()
