"""Inert modeled evidence. No child/runtime/SQL execution or execution credit."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import unittest
import witness_protocol as p
import witness_profile as profile
import witness_commands as commands
import witness_egress as egress
import witness_pg17 as pg
import witness_layout as layout
import witness_present_layout as present
import witness_compare as compare
import witness_proof_phases as phases
import witness_proof_catalogs as catalogs
import witness_proof as proof
import witness_test_fixtures as fx

ROOT = Path(__file__).resolve().parents[3]
ATTEMPT = ROOT / '.tmp/w-0123456789abcdef'  # lexical pure fixture only; never opened
START = '2026-10-15T23:00:00+00:00'
END = '2026-10-15T23:30:00+00:00'
RESOURCES = {'project':p.PROJECT,'db_container':'1'*64,'network':'2'*64,
             'volume':p.VOLUME,'jobs':['3'*64,'4'*64]}
INSTALLED = {'db':'5'*64,'project':'terroir-next-ten-20261014'}


def source_reader(path):
    # Test source reads only. The final proof applies an exact production allowlist.
    return (ROOT/path).read_bytes()


class Model:
    """Actual shared receipt validator consumes explicit synthetic observations."""
    def __init__(self):
        self.raw = {}; self.tick = 0
        self.binding = deepcopy(fx.BINDING)
        self.inventory = profile.validate_source(self.binding['source'],reader=source_reader)
        self.binding.update(profile_sha256=self.inventory['profile_sha256'],
                            manifest_sha256=self.inventory['manifest_sha256'])
        self.witness,self.installed = commands.Target('123456'),commands.Target('654321')
        self.ledger = 'f'*64

    def put(self, name, raw):
        ref={'path':str(ATTEMPT/p.ARTIFACT_NAMES.get(name,name.replace(':','_')+'.json')),'sha256':p.digest(raw)}
        if ref['path'] in self.raw:p.require(self.raw[ref['path']]==raw,'EXISTS')
        self.raw[ref['path']]=raw;return ref

    def obj(self,name,value):return self.put(name,p.canonical(value))

    def replace(self,ref,value):
        raw=p.canonical(value);self.raw[ref['path']]=raw
        return {'path':ref['path'],'sha256':p.digest(raw)}

    def read(self,ref):
        raw=self.raw[ref['path']];p.require(p.digest(raw)==ref['sha256'],'HASH');return raw

    def command(self,phase,command_id,argv,stdin,stdout=b'',name=None):
        name=name or 'phase:'+phase;self.tick+=2
        at=datetime(2026,10,15,23,tzinfo=timezone.utc)+timedelta(seconds=self.tick)
        control=self.put(name+':control',p.canonical({'event':'started','pid':21,'pgid':20})
                         +p.canonical({'event':'finished','exit':0}))
        observed={'version':1,'binding':self.binding,'phase_id':phase,'command_id':command_id,
                  'worker_pid':20,'worker_pgid':20,'worker_exit':0,'control':control,'group_absent':True}
        receipt={'version':1,'binding':self.binding,'phase_id':phase,'command_id':command_id,
            'argv':list(argv),'stdin':None if stdin is None else self.put(name+':input',stdin),
            'started_at':at.isoformat(),'completed_at':(at+timedelta(seconds=1)).isoformat(),
            'worker_pid':20,'worker_pgid':20,'child_pid':21,'child_pgid':20,
            'worker_exit':0,'child_exit':0,'stdout':self.put(name+':stdout',stdout),
            'stderr':self.put(name+':stderr',b''),'observation':self.obj(name+':observation',observed),
            'timed_out':False,'cancelled':False,'reaped':True,
            'gateway_ledger_sha256':p.digest(b'') if (phase=='INSTALLED_IDENTITY'
                or phase=='I0' and command_id in ('installed-catalog','installed-preservation')) else self.ledger}
        return self.obj(name+(':receipt' if name.startswith('capture:') else ':receipt.json'),receipt),receipt

    def replay(self):
        return phases.Replay(binding=self.binding,root=ATTEMPT,reader=self.read,
            source_reader=source_reader,ledger_sha256=self.ledger,started_at=START,
            completed_at=END,witness_target=self.witness,installed_target=self.installed)

    def migration_phases(self):
        result=[]; hashes={x['path']:x['sha256'] for x in
            [*self.inventory['canonical'],*self.inventory['extensions'],*self.inventory['downs']]}
        self.jobs=[self.obj('job-'+role,{'pure':role}) for role in ('storage','auth')]
        for phase,direction,migrations in phases.specifications(self.inventory):
            native=phase=='FOUNDATION123'
            stdin=None if native else commands.mutation_input(phase,target=self.witness,
                reader=source_reader,source_hashes=hashes)
            ref,receipt=self.command(phase,'native-bootstrap' if native else 'witness-migration',
                egress.native_argv(ATTEMPT) if native else commands.psql_argv(read_only=False),stdin)
            result.append({'id':phase,'direction':direction,'migrations':migrations,
                'input':receipt['stdin'],'command':ref,'catalogs':[],'jobs':self.jobs if native else []})
        return result


class MigrationReplay(unittest.TestCase):
    def setUp(self):self.model=Model();self.parts=self.model.migration_phases()

    def run_parts(self,parts=None):
        return self.model.replay().migrations(self.parts if parts is None else parts,
                                             inventory=self.model.inventory,jobs=self.model.jobs)

    def test_source_derived224_applications102_commands_and140_unique_sources(self):
        result=self.run_parts();self.assertEqual(result['migration_applications'],224)
        self.assertEqual(result['migration_commands'],102)
        self.assertEqual(len(result['source_coverage']),140)
        self.assertEqual(len(phases.standard_stages()),58)

    def test_missing_extra_reordered_substituted_and_fake_pass_phase_refuse(self):
        for kind in ('missing','extra','order','substitute','pass'):
            parts=deepcopy(self.parts)
            if kind=='missing':parts.pop()
            elif kind=='extra':parts.append(deepcopy(parts[-1]))
            elif kind=='order':parts[1],parts[2]=parts[2],parts[1]
            elif kind=='substitute':parts[1]['migrations']=parts[2]['migrations']
            else:parts[1]['passed']=True
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):self.run_parts(parts)

    def test_supplied_sql_argv_sourcehash_and_foreign_target_refuse(self):
        for kind in ('sql','argv','sourcehash','target'):
            model=Model();parts=model.migration_phases();receipt=p.decode(model.read(parts[1]['command']),'CommandReceipt')
            if kind=='sql':receipt['stdin']=model.put('evil-input',b'SELECT true;')
            elif kind=='argv':receipt['argv']+=['-c','SELECT true']
            elif kind=='sourcehash':parts[1]['migrations'][0]['sha256']='0'*64
            else:receipt['stdin']=model.put('foreign-input',commands.target_guard(commands.Target('999'))+b'SELECT 1;')
            parts[1]['command']=model.replace(parts[1]['command'],receipt)
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):
                model.replay().migrations(parts,inventory=model.inventory,jobs=model.jobs)

    def test_no_separate_observation_and_boolean_or_nonzero_child_exit_refuse(self):
        for kind in ('observation','boolean','nonzero','reaping','alias'):
            model=Model();parts=model.migration_phases();receipt=p.decode(model.read(parts[1]['command']),'CommandReceipt')
            if kind=='observation':receipt.pop('observation')
            elif kind=='boolean':receipt['child_exit']=False
            elif kind=='nonzero':receipt['worker_exit']=1
            elif kind=='reaping':receipt['reaped']=False
            else:parts[2]['command']=parts[1]['command']
            parts[1]['command']=model.replace(parts[1]['command'],receipt)
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):
                model.replay().migrations(parts,inventory=model.inventory,jobs=model.jobs)

    def test_different_clusters_window_boundaries_and_phase_order_required(self):
        with self.assertRaises(p.ProtocolError):
            phases.Replay(binding=self.model.binding,root=ATTEMPT,reader=self.model.read,
                source_reader=source_reader,ledger_sha256='f'*64,started_at=START,
                completed_at=END,witness_target=self.model.witness,installed_target=self.model.witness)
        with self.assertRaises(p.ProtocolError):
            phases.Replay(binding=self.model.binding,root=ATTEMPT,reader=self.model.read,
                source_reader=source_reader,ledger_sha256='f'*64,started_at=START,
                completed_at='2026-10-16T23:30:00+00:00',witness_target=self.model.witness,
                installed_target=self.model.installed)
        parts=deepcopy(self.parts);receipt=p.decode(self.model.read(parts[-1]['command']),'CommandReceipt')
        receipt.update(started_at=START,completed_at='2026-10-15T23:00:01+00:00')
        parts[-1]['command']=self.model.replace(parts[-1]['command'],receipt)
        with self.assertRaises(p.ProtocolError):self.run_parts(parts)


def modeled_catalogs():
    spec=importlib.util.spec_from_file_location('witness_present_pure_fixture',
        ROOT/'scripts/local/next-ten/witness_present_layout.test.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module.packet()


class CatalogModel(Model):
    def __init__(self):
        super().__init__();self.parts=self.migration_phases();self.replayer=self.replay()
        self.replayer.migrations(self.parts,inventory=self.inventory,jobs=self.jobs)
        self.checker=catalogs.Catalogs(self.replayer,resources=RESOURCES,
            installed=INSTALLED,expected_server=fx.SERVER,
            source_hashes={commands.CATALOG:p.digest(source_reader(commands.CATALOG))})
        self.standard,self.le,self.extra,self.pe,self.installed_raw=modeled_catalogs()
        self.le['binding']=self.pe['binding']=self.binding
        self.refs={};self.raw_refs={};self.records={}
        self.add_capture('I0',self.installed_raw);self.add_capture('I1',self.installed_raw)
        oldrefs={r['path']:s for s,r in zip(self.standard,self.le['captures'])}
        for stage,raw in self.standard.items():self.add_capture(stage,raw)
        for stage,raw in list(self.extra.items())[1:]:self.add_capture(stage,raw)
        self.le['captures']=[self.raw_refs[s] for s in self.standard]
        for event in self.le['events']:
            for key in ('before_capture','after_capture'):event[key]=self.raw_refs[oldrefs[event[key]['path']]]
        self.pe['captures']=[{'stage':s,'raw_catalog':self.raw_refs[s]} for s in self.extra]
        migration_refs={part['id']:part['command'] for part in self.parts}
        for i,step in enumerate(self.pe['steps']):
            phase=step['phase_id'];step.update(command=migration_refs[phase],
                before_capture=self.raw_refs[list(self.extra)[i]],
                after_capture=self.raw_refs['W_'+phase])
        self.pe['readback_command']=self.records['W_PRESENT_READBACK']['command_receipt']
        self.pe['program']=self.put('selected-source-program',source_reader(present.PROGRAM_PATH))
        wr=layout.validate_layout(self.standard,self.le,expected_path='witness',binding=self.binding,expected_server=fx.SERVER)
        pr=present.validate_present_layout(self.standard,self.le,self.extra,self.pe,self.installed_raw,self.installed_raw,
            binding=self.binding,expected_server=fx.SERVER,program_bytes=source_reader(present.PROGRAM_PATH))
        self.wrapper={'version':1,'binding':self.binding,'route':'PRESENTLAYOUTCONFORMANCE',
            'standard':[self.refs[s] for s in phases.standard_stages()],
            'standard_layout':self.obj('standard-layout',self.le),
            'extra':[self.refs[s] for s in p.PRESENT_STAGES[1:]],
            'present_layout':self.obj('present-layout',self.pe),
            'layout_reports':[self.obj('standard-report',wr),self.obj('present-report',pr)],
            'validator_sources':{name:p.digest(source_reader(name)) for name in catalogs.validator_names()}}
        result=compare.compare(self.installed_raw,self.installed_raw,self.standard,
            binding=self.binding,expected_server=fx.SERVER,installed_layout=None,witness_layout=self.le,
            validator_sources=self.wrapper['validator_sources'],inputs=sorted(self.raw_refs.values(),key=lambda r:r['path']),
            layout_reports=self.wrapper['layout_reports'],layout_route='PRESENTLAYOUTCONFORMANCE',
            present_layout={'captures':self.extra,'evidence':self.pe,'program_bytes':source_reader(present.PROGRAM_PATH)})
        p.require(result['status']=='PASS','VALUE');self.comparison_ref=self.obj('comparison',result)

    def add_capture(self,stage,raw):
        installed=stage in ('I0','I1');target=self.installed if installed else self.witness
        stdin=commands.catalog_input(target=target,reader=source_reader,query_sha256=p.digest(source_reader(commands.CATALOG)))
        ref,receipt=self.command(phases.capture_phase(stage),'installed-catalog' if installed else 'witness-catalog',
            commands.installed_psql_argv() if installed else commands.psql_argv(read_only=True),stdin,raw,name='capture:'+stage)
        record={'version':1,'binding':self.binding,'cluster':'installed' if installed else 'witness',
            'stage':stage,'resources':INSTALLED if installed else RESOURCES,
            'query_sha256':p.digest(source_reader(commands.CATALOG)),
            'field_manifest_sha256':p.digest(p.canonical(list(pg.field_manifest()))),
            'raw_catalog':receipt['stdout'],'command_receipt':ref}
        self.refs[stage]=self.obj('capture:'+stage,record)
        self.records[stage]=record;self.raw_refs[stage]=record['raw_catalog']

    def run(self):
        self.checker.capture(self.refs['I0'],'I0');self.checker.capture(self.refs['I1'],'I1')
        return self.checker.recompute(self.wrapper,comparison_ref=self.comparison_ref)


class CatalogReplay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.model=CatalogModel()

    def copy(self):return deepcopy(self.model)

    def test_genuine_shared_modules_recompute_complete_modeled109_witness_captures(self):
        model=self.copy();result=model.run()
        self.assertEqual(result['status'],'PASS')
        self.assertEqual(len(model.checker.captures),111)
        self.assertGreater(len(result['checks']),30)
        self.assertTrue(all(x['equal'] is True for x in result['checks']))
        self.assertFalse(result['identity_coverage']['execution_admission'])

    def test_missing_unknown_route_capture_source_and_canned_report_refuse(self):
        for kind in ('missing','extra','route','source','report','pass'):
            model=self.copy()
            if kind=='missing':model.wrapper['standard'].pop()
            elif kind=='extra':model.wrapper['extra'].append(model.wrapper['extra'][-1])
            elif kind=='route':model.wrapper['route']='FULLHISTORY'
            elif kind=='source':model.wrapper['validator_sources'].pop(present.PROGRAM_PATH)
            elif kind=='report':model.wrapper['layout_reports'][0]=model.obj('canned-report',{'status':'PASS'})
            else:model.comparison_ref=model.obj('canned-comparison',{'status':'PASS'})
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):model.run()

    def test_wrong_resources_query_field_manifest_stage_and_stdout_refuse(self):
        for kind in ('resources','query','manifest','stage','stdout','command'):
            model=self.copy();record=deepcopy(model.records['W123'])
            if kind=='resources':record['resources']['db_container']='9'*64
            elif kind=='query':record['query_sha256']='9'*64
            elif kind=='manifest':record['field_manifest_sha256']='9'*64
            elif kind=='stage':record['stage']='W163'
            elif kind=='stdout':record['raw_catalog']=model.raw_refs['W163']
            else:record['command_receipt']=model.parts[1]['command']
            model.wrapper['standard'][0]=model.replace(model.wrapper['standard'][0],record)
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):model.run()

    def test_present_command_alias_and_unauthenticated_raw_capture_refuse(self):
        for kind in ('command','raw'):
            model=self.copy();pe=deepcopy(model.pe)
            if kind=='command':pe['steps'][0]['command']=model.parts[1]['command']
            else:pe['captures'][1]['raw_catalog']=model.put('unauthenticated-raw',model.extra['W_P1_D_0168'])
            model.wrapper['present_layout']=model.obj('wrong-present-layout',pe)
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):model.run()


class HistoryReplay(unittest.TestCase):
    def packet(self,change=None):
        model=Model();items=[]
        rows=[{'version':Path(path).name[:4],'row_sha256':p.digest(path.encode())}
              for path in profile.FOUNDATION_PATHS]
        for phase in ('FOUNDATION_HISTORY','FINAL_HISTORY'):
            body={'version':1,'rows':deepcopy(rows)}
            if phase=='FINAL_HISTORY' and change:
                if change=='row':body['rows'][0]['row_sha256']='9'*64
                elif change=='missing':body['rows'].pop()
                elif change=='extra':body['rows'].append(deepcopy(body['rows'][-1]))
                elif change=='order':body['rows'].reverse()
                elif change=='boolean':body['version']=True
            ref,_=model.command(phase,'witness-history',commands.psql_argv(read_only=True),
                commands.history_input(target=model.witness),p.canonical(body))
            items.append({'id':phase,'command':ref})
        return model,items

    def test_source_fixed123_history_is_unchanged_by_all_manual_work(self):
        model,items=self.packet();proof._history(items,model.replay())

    def test_changed_missing_extra_unordered_and_boolean_history_refuse(self):
        for change in ('row','missing','extra','order','boolean'):
            model,items=self.packet(change)
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):proof._history(items,model.replay())
        model,items=self.packet()
        with self.assertRaises(p.ProtocolError):proof._history(items[:1],model.replay())


class StagingReplay(unittest.TestCase):
    def packet(self):
        model=Model();rows=[]
        for i,item in enumerate(model.inventory['foundation'],1):
            rows.append({**item,'before':model.put(f'staged:before:{i}',source_reader(item['path'])),
                'after':model.put(f'staged:after:{i}',source_reader(item['path']))})
        envelope={'version':1,'binding':model.binding,'ids':RESOURCES,
            'target_identity':model.obj('identity-witness',{'synthetic':True}),
            'installed_identity':model.obj('identity-original',{'synthetic':True}),
            'source_pins':{'source-fixed':'1'*64},'staged_foundation':rows}
        return model,envelope

    def run_packet(self,model,value):
        # Gateway validation has its own actual shared tests; here only its
        # already-validated role/identity facts reach this source-byte boundary.
        events=[{'endpoint_id':'create','resource_id':RESOURCES['db_container'],
                 'observation':{'facts':{'role':'db'}}},
                {'endpoint_id':'network','resource_id':RESOURCES['network']}]
        jobs=[{'container_id':cid,'network_id':RESOURCES['network']} for cid in RESOURCES['jobs']]
        return proof._resources(value,binding=model.binding,protected=frozenset({'0'*64}),
            source_hashes={'source-fixed':'1'*64},inventory=model.inventory,events=events,jobs=jobs,
            root=ATTEMPT,reader=model.read,source_reader=source_reader)

    def test_all123_source_copies_before_and_after_are_read_not_expected_list_only(self):
        model,value=self.packet();self.assertEqual(self.run_packet(model,value),RESOURCES)

    def test_expected_only_changed_before_after_alias_extra_and_sourcehash_refuse(self):
        for kind in ('expected_only','before','after','alias','missing','extra','sourcehash','path'):
            model,value=self.packet();rows=value['staged_foundation']
            if kind=='expected_only':value['staged_foundation']=model.inventory['foundation']
            elif kind in ('before','after'):model.raw[rows[0][kind]['path']]=b'changed staged SQL'
            elif kind=='alias':rows[0]['after']=rows[0]['before']
            elif kind=='missing':rows.pop()
            elif kind=='extra':rows.append(deepcopy(rows[-1]))
            elif kind=='sourcehash':rows[0]['sha256']='9'*64
            else:rows[0]['path']=rows[1]['path']
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):self.run_packet(model,value)


if __name__=='__main__':unittest.main(verbosity=2)
