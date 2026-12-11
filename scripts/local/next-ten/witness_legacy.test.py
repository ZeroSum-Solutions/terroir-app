#!/usr/bin/env python3
"""Synthetic legacy documents only. Never read the original metadata paths."""
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
import unittest
import witness_legacy as legacy
import witness_protocol as p


class Legacy(unittest.TestCase):
    def setUp(self):
        self.raw={};refs={}
        for n,key in enumerate(legacy.KEYS):
            path='/synthetic/legacy-'+str(n)+'.json';self.raw[path]=p.canonical({'synthetic':key})
            refs[key]={'path':path,'sha256':p.digest(self.raw[path])}
        self.expected={'version':1,'kind':'non-admitting-legacy-provenance',
          'past_execution_proven':False,'execution_admission':False,
          **{group:{**{key:refs[group+'.'+key] for key in ('receipt','launch','source_pins')},
                    'actual_child_exit':None} for group in ('foundation','canonical')},
          **{key:refs[key] for key in ('retained_schema','retained_trial','projection_inventory')},
          'uncertainties':list(legacy.UNCERTAINTIES)}

    def validate(self,value):
        return legacy.validate_legacy(value,expected=self.expected,reader=lambda ref:self.raw[ref['path']])

    def test_nonadmitting_metadata_retains_nulls_and_uncertainties(self):
        self.assertEqual(self.validate(deepcopy(self.expected)),self.expected)

    def test_execution_inference_and_manufactured_old_exit_refuse(self):
        for key in ('past_execution_proven','execution_admission'):
            bad=deepcopy(self.expected);bad[key]=True
            with self.assertRaises(p.ProtocolError):self.validate(bad)
        for group in ('foundation','canonical'):
            bad=deepcopy(self.expected);bad[group]['actual_child_exit']=0
            with self.assertRaises(p.ProtocolError):self.validate(bad)

    def test_metadata_hash_drift_alias_and_removed_uncertainty_refuse(self):
        bad=deepcopy(self.expected);bad['uncertainties']=[]
        with self.assertRaises(p.ProtocolError):self.validate(bad)
        bad=deepcopy(self.expected);bad['canonical']['receipt']=bad['foundation']['receipt']
        with self.assertRaises(p.ProtocolError):self.validate(bad)
        ref=self.expected['retained_schema'];self.raw[ref['path']]=b'{"changed":true}'
        with self.assertRaises(p.ProtocolError):self.validate(self.expected)

    def test_expected_constructor_only_reads_fixed_public_source_asset(self):
        root=Path(__file__).resolve().parents[3];calls=[]
        def source(name):
            calls.append(name);self.assertEqual(name,legacy.ASSET);return (root/name).read_bytes()
        with patch.object(legacy,'revalidate_originals',side_effect=AssertionError('private originals not allowed')):
            expected=legacy.expected_legacy(Path('/synthetic'),source_reader=source)
        self.assertEqual(calls,[legacy.ASSET]);self.assertIsNone(expected['foundation']['actual_child_exit'])
        with self.assertRaises(p.ProtocolError):legacy.sealed_pins(source_reader=lambda name:b'changed source metadata pins')


class OriginalFileDeadlines(unittest.TestCase):
    def fixture(self):
        import tempfile,os
        temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(temp.cleanup)
        root=Path(temp.name).resolve();refs={}
        for index,key in enumerate(legacy.KEYS):
            path=root/(str(index)+'.json');raw=p.canonical({'synthetic':index});path.write_bytes(raw);path.chmod(0o600)
            refs[key]={'path':str(path),'sha256':p.digest(raw)}
        self.patch=patch.object(legacy,'sealed_pins',return_value=refs);self.patch.start();self.addCleanup(self.patch.stop)
        return root,refs
    def test_active_original_open_crossing_never_reads_body(self):
        import os
        _,refs=self.fixture();clock=[599.9];actual=os.open;fdopen=os.fdopen;reads=[];streams=[]
        def opened(path,flags,*args,**kwargs):
            self.assertTrue(flags&os.O_NONBLOCK);fd=actual(path,flags,*args,**kwargs);clock[0]=601.0;return fd
        def watched(fd,*args,**kwargs):
            stream=fdopen(fd,*args,**kwargs);streams.append(stream)
            class Watch:
                def __enter__(self):return self
                def __exit__(self,*exc):return stream.__exit__(*exc)
                def fileno(self):return stream.fileno()
                def read(self,*args):reads.append(True);return stream.read(*args)
            return Watch()
        with patch.object(p.time,'monotonic',side_effect=lambda:clock[0]),patch.object(os,'open',side_effect=opened),patch.object(os,'fdopen',side_effect=watched):
            with self.assertRaises(p.ProtocolError):legacy.revalidate_originals(source_reader=lambda _:b'',deadline=600.0)
        self.assertEqual(reads,[]);self.assertTrue(streams[0].closed)
        self.assertEqual(set(refs),set(legacy.KEYS))
    def test_first_hash_expiry_prevents_next_original_open(self):
        import os
        self.fixture();clock=[599.9];actual=p.digest;opened=[];actual_open=os.open
        def digest(raw):clock[0]=601.0;return actual(raw)
        def tracked(path,*args,**kwargs):opened.append(path);return actual_open(path,*args,**kwargs)
        with patch.object(p.time,'monotonic',side_effect=lambda:clock[0]),patch.object(p,'digest',side_effect=digest),patch.object(os,'open',side_effect=tracked):
            with self.assertRaises(p.ProtocolError):legacy.revalidate_originals(source_reader=lambda _:b'',deadline=600.0)
        self.assertEqual(len(opened),1)
    def test_ancestor_expiry_prevents_original_open(self):
        import os
        root,_=self.fixture();clock=[599.9];actual=Path.lstat
        def stat(path,*args,**kwargs):
            value=actual(path,*args,**kwargs)
            if path==root:clock[0]=601.0
            return value
        with patch.object(p.time,'monotonic',side_effect=lambda:clock[0]),patch.object(Path,'lstat',stat),patch.object(os,'open') as opened:
            with self.assertRaises(p.ProtocolError):legacy.revalidate_originals(source_reader=lambda _:b'',deadline=600.0)
        opened.assert_not_called()
    def test_active_sealed_source_callback_receives_same_bound(self):
        root=Path(__file__).resolve().parents[3];raw=(root/legacy.ASSET).read_bytes();seen=[]
        def source(name,*,deadline):seen.append((name,deadline));return raw
        with patch.object(p.time,'monotonic',return_value=599.9):legacy.sealed_pins(source_reader=source,deadline=600.0)
        self.assertEqual(seen,[(legacy.ASSET,600.0)])
    def test_default_original_reads_stay_nonadmitting_and_preserve_all_nine(self):
        _,refs=self.fixture();actual=legacy.revalidate_originals(source_reader=lambda _:b'')
        self.assertEqual(set(actual),set(legacy.KEYS))
        self.assertTrue(all(p.digest(actual[key])==ref['sha256'] for key,ref in refs.items()))


if __name__=='__main__':unittest.main()
