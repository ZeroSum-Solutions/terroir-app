"""Actual v2 comparison and optional fixed public111-corpus Source stress."""
from copy import deepcopy
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import stat
import tempfile
import sys
import time
import unittest
import witness_protocol as p
import witness_compare_v2 as compare
import witness_layout_v2 as historical
import witness_present_layout_v2 as present
import witness_catalog_views as views
import witness_pg17 as pg


def fixtures():
    spec=importlib.util.spec_from_file_location('compare_v2_public_fixture',Path(__file__).with_name('witness_present_layout_v2.test.py'))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


def reports(source,le,pe,program):
    values=[historical.validate_layout_v2(source,le),present.validate_present_layout_v2(source,pe,program_bytes=program)]
    return [{'path':'/private/synthetic-v2/'+name+'.report','sha256':p.digest(p.canonical(value))}
            for name,value in zip(('historical','present'),values)]


class ComparisonV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.fixture=fixtures();cls.parts=cls.fixture.public.packet()
    def test_full111_fields_and_genuine_transitions_small_report(self):
        source,le,pe,*_=self.fixture.fixture(self.parts);program=self.fixture.public.PROGRAM
        refs=reports(source,le,pe,program)
        result=compare.compare_v2(source,standard_evidence=le,present_evidence=pe,program_bytes=program,layout_reports=refs)
        self.assertEqual(result['status'],'PASS');self.assertEqual(result['mismatches'],[])
        self.assertEqual(len(result['coverage']['catalogs']),111)
        self.assertEqual(result['coverage']['worker_commands'],219)
        self.assertEqual(result['coverage']['migration_applications'],224)
        self.assertLess(len(p.canonical(result)),100000)
        self.assertEqual(source._models,0);self.assertEqual(source._decoded,0)
        counts=source.computation_counts()
        unique=len({item['record']['raw_catalog']['sha256'] for item in source._captures.values()})
        # Both report passes use fresh predicate owners, plus two final raw pairs.
        self.assertEqual(counts['normalizations'],unique+2*(58+2+2*50+2*2)+2*2)
        print('SYNTHETIC_WORKLOAD_ONLY '+json.dumps({'unique_raw_hashes':unique,**counts},sort_keys=True))
    def test_complete_field_mismatch_labels_no_body_values_or_field_hashes(self):
        parts=deepcopy(self.parts);raw=p.decode(parts[-1],'RawCatalog')
        function=next(row['values'] for row in raw['rows'] if row['catalog']=='pg_proc' and row['values']['proname']=='catalog_io')
        function['prosrc']='owned-private-synthetic-body-must-not-be-reported';parts=(*parts[:-1],p.canonical(raw))
        source,le,pe,*_=self.fixture.fixture(parts);program=self.fixture.public.PROGRAM
        refs=reports(source,le,pe,program)
        result=compare.compare_v2(source,standard_evidence=le,present_evidence=pe,program_bytes=program,layout_reports=refs)
        self.assertEqual(result['status'],'FAIL');self.assertTrue(any(row['field']=='prosrc' for row in result['mismatches']))
        self.assertNotIn(function['prosrc'],p.canonical(result).decode())
        self.assertTrue(all(set(row)=={'qualifiedkey','field','differs'} for row in result['mismatches']))
    def test_pg_depend_multiplicity_difference_reaches_real_mismatch_merge(self):
        import witness_test_fixtures as fx
        from witness_report_v2 import ReportV2
        fixture=fixtures();source,le,pe,parts,files,captures=fixture.fixture(self.parts)
        raw=p.decode(parts[-1],'RawCatalog');item=next(row for row in raw['rows'] if row['catalog']=='pg_depend')
        raw['rows'].append(deepcopy(item));body=p.canonical(raw);pair=captures['I0']
        # Reconstruct with a changed actual capture, not an injected digest.
        altered=list(parts);altered[-1]=body;source,*_=fixture.fixture(tuple(altered))
        report=ReportV2(source);compare.field_mismatches(source,report,'I0','W168_U2')
        self.assertTrue(any(row['field']=='multiplicity' for row in report.mismatches))


CORPUS=Path('/Users/zero/Inbox/notes/terroir-next-ten-completion-20261015/preflight/synthetic-semantic-111-02/corpus')


def bounded_file(path,limit):
    before=path.lstat();p.require(stat.S_ISREG(before.st_mode) and before.st_size<=limit,'PATH')
    with path.open('rb') as handle:
        opened=os.fstat(handle.fileno())
        p.require((before.st_dev,before.st_ino,before.st_size)==
                  (opened.st_dev,opened.st_ino,opened.st_size),'PATH')
        raw=handle.read(limit+1)
        after=os.fstat(handle.fileno())
    p.require(len(raw)==before.st_size and len(raw)<=limit and
              (opened.st_size,opened.st_mtime_ns)==(after.st_size,after.st_mtime_ns),'LIMIT')
    return raw


class StressInputBounds(unittest.TestCase):
    def test_real_bounded_regular_file_and_oversize_symlink_refusal(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'input';path.write_bytes(b'owned-public')
            self.assertEqual(bounded_file(path,12),b'owned-public')
            with self.assertRaises(p.ProtocolError):bounded_file(path,11)
            link=Path(folder)/'link';link.symlink_to(path)
            with self.assertRaises(p.ProtocolError):bounded_file(link,12)


def corpus_stress():
    """Fixed public files only; no old fixture generator imports or admissions.

    Root runs this under an independent bounded direct-child timer. The model
    deadline is the same initial2400seconds for all phases and the fresh replay.
    No corpus path, clock, Source module, SQL or runtime callback comes from argv.
    """
    started=time.monotonic();deadline=started+2400;root=Path(__file__).resolve().parents[3]
    def document(name):
        path=CORPUS/name;raw=bounded_file(path,1024*1024)
        value=json.loads(raw,object_pairs_hook=p._pairs,parse_constant=p._nonfinite);p.json_value(value);return value
    index=document('index.json');entries=index['entries'];p.require(len(entries)==111,'SHAPE')
    bystage={row['stage']:row for row in entries};p.require(set(bystage)==set(p.STAGES),'SOURCE')
    le,pe=document('historical-layout.json'),document('present-layout.json')
    binding=p.validate_record('Binding',le['binding']);p.validate_binding(pe['binding'],binding)
    source_names=set(views.engine.ENGINE_FILES)|set(views._NEW)
    def source_reader(name):
        views.engine.public_path(name);p.require(name in source_names,'SOURCE')
        return bounded_file(root/name,p.MAX_BYTES)
    source_hashes={name:p.digest(source_reader(name)) for name in sorted(source_names)}
    synthetic={};captures={};raw_paths=set()
    for stage in p.STAGES:
        item=bystage[stage];path=str(CORPUS/(stage+'.json'))
        p.require(item['path']==path,'PATH');p.hex_value(item['sha256']);p.integer(item['bytes'],1,p.MAX_BYTES)
        raw_paths.add(path);record={'version':2,'epoch':'prefixture','binding':binding,
          'cluster':'installed' if stage in ('I0','I1') else 'witness','stage':stage,
          'resources':{} if stage in ('I0','I1') else {'project':p.PROJECT,'volume':p.VOLUME,
             'db_container':'a'*64,'network':'b'*64,'jobs':['c'*64,'d'*64]},
          'query_sha256':source_hashes['scripts/local/next-ten/witness_catalog.sql'],
          'field_manifest_sha256':p.digest(p.canonical(list(pg.field_manifest()))),
          'raw_catalog':{'path':path,'sha256':item['sha256']},
          'command_receipt':{'path':'/private/SOURCE-SYNTHETIC-NO-COMMAND/'+stage,'sha256':'e'*64}}
        body=p.canonical(record);ref={'path':'/private/SOURCE-SYNTHETIC-CAPTURE/'+stage,'sha256':p.digest(body)}
        synthetic[ref['path']]=body;captures[stage]={'reference':ref,'record':record}
    def reader(ref):
        if ref['path'] in synthetic:return synthetic[ref['path']]
        p.require(ref['path'] in raw_paths,'PATH');path=Path(ref['path'])
        raw=bounded_file(path,p.MAX_BYTES)
        p.require(len(raw)==bystage[path.stem]['bytes'],'HASH');return raw
    def new_source():return views.CatalogSourceV2(captures,binding=binding,expected_epoch='prefixture',
       server={'version_num':170006,'version':'17.6','encoding':'UTF8','integer_datetimes':True},
       engine_sources=source_hashes,reader=reader,source_reader=source_reader,deadline=deadline)
    program=source_reader('docs/contracts/next-ten-present-layout-program.json');results=[]
    for mode in ('producer','fresh-independent-replay'):
        pass_started=time.monotonic();source=new_source();refs=reports(source,le,pe,program)
        result=compare.compare_v2(source,standard_evidence=le,present_evidence=pe,program_bytes=program,layout_reports=refs)
        results.append({'mode':mode,'seconds':time.monotonic()-pass_started,'cumulative_seconds':time.monotonic()-started,'status':result['status'],
                        'report_sha256':p.digest(p.canonical(result)),'report_bytes':len(p.canonical(result)),
                        'compact_entries':len(source._cache),'compact_bytes':source._cache_bytes,
                        'computation_counts':source.computation_counts()})
        p.require(result['status']=='PASS','VALUE')
    p.require(all(p.digest(source_reader(name))==sha for name,sha in source_hashes.items()),'SOURCE')
    output={'kind':'source-only-public-synthetic-111-stress','runtime_proof':False,'command_admission':False,
       'sql_created':False,'unique_raw_sha_count':len({row['sha256'] for row in entries}),
       'max_raw_bytes':max(row['bytes'] for row in entries),'source_hashes':source_hashes,'results':results,'elapsed_seconds':time.monotonic()-started}
    print(json.dumps(output,sort_keys=True));return 0


if __name__=='__main__':
    if sys.argv[1:]==['--corpus']:sys.exit(corpus_stress())
    unittest.main()
