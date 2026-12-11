"""Synthetic private-file replay. Never starts a child, socket, DB or service."""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import importlib.util
import json
import os
from pathlib import Path
import shutil
import unittest
import uuid
import witness_protocol as p
import witness_proof as proof
import witness_proof_phases as phases
import witness_commands as commands
import witness_profile as profile
import witness_egress as egress
import witness_original as original
import witness_bootstrap as bootstrap

ROOT=Path(__file__).resolve().parents[3]


def load_test(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/'scripts/local/next-ten'/name.replace('_test','.test.py'))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


@contextmanager
def inert_root():
    root=ROOT/'.tmp'/('w-'+uuid.uuid4().hex[:16]);root.mkdir(mode=0o700,exist_ok=False)
    try:yield root
    finally:
        # Delete only the exclusive new inert fixture owned by this context.
        egress.attempt_root(root);p.validate_root(root);shutil.rmtree(root)
        if root.exists():raise AssertionError('synthetic attempt cleanup failed')


def recipe(identities):
    run='00000000-0000-4000-8000-000000000100'
    return original.validate_spec({'version':1,'journal_sha256':'1'*64,
        'identities_sha256':p.digest(p.canonical(identities)),
        'expected':{'schema_sha256':'2'*64,'public_schema_sha256':'3'*64,'auth_sha256':'4'*64},
        'users':{role:{'id':f'00000000-0000-4000-8000-{i:012}',
                      'email':role.replace('_','-')+'@'+run+'.terroir.test'}
                 for i,role in enumerate(original.ROLES,1)},
        'prerequisites':{'initializer':'5'*64,'schema':'6'*64,'trial':'7'*64}})


class Fixture:
    """A graph of synthetic observations, using actual production validators.

    The class does not claim actual execution. Each retained file is synthetic;
    the test exercises replay, reference hashes, permissions and source policies.
    """
    def __init__(self, root, model):
        self.root=root;self.model=deepcopy(model);self.old_root=model.replayer.root
        self.ids={'project':p.PROJECT,'db_container':'d'*64,'network':'a'*64,
                  'volume':p.VOLUME,'jobs':['e'*64,'f'*64]}
        self.identities=deepcopy(model.checker.installed)
        self.protected={'ids':{'containers':['0'*64],'networks':['9'*64],'volumes':['original']},
            'containers':{'0'*64:{'image':'sha256:'+'8'*64,'status':'running',
                'networks_sha256':'1'*64,'mounts_sha256':'2'*64}},
            'networks':{'9'*64:'3'*64},'volumes':{'original':'4'*64}}
        self.spec=recipe(self.identities)
        self.expected={'identities':self.identities,'protected':self.protected,'preservation':self.spec}
        self.binding={**model.binding,'installed_identity_sha256':p.digest(p.canonical(self.identities)),
                      'protected_inventory_sha256':p.digest(p.canonical(self.protected))}
        self.references={};self.memo={};self.changed_times={};self.changed_controls={}
        self.gateway,self.job_refs=self.gateway_fixture()
        self.ledger=self.read(self.gateway)['ledger_sha256']
        self.source_hashes={name:p.digest(self.source(name)) for name in proof.source_names()}

    def source(self,path):return (ROOT/path).read_bytes()

    def write(self,name,raw):
        path=self.root/p.ARTIFACT_NAMES.get(name,name+'.json')
        with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as stream:stream.write(raw)
        return {'path':str(path),'sha256':p.digest(raw)}

    def obj(self,name,value):return self.write(name,p.canonical(value))
    def bytes(self,ref):return p.read_ref(ref,root=self.root,limit=p.MAX_BYTES)
    def read(self,ref):return json.loads(self.bytes(ref))

    def gateway_fixture(self):
        d=load_test('witness_docker_test');h=d.Harness()
        h.state=replace(h.state,binding=self.binding)
        h.prepare().add('db').add('storage').finish('storage').add('auth').finish('auth')
        retainer=bootstrap.Retainer(root=self.root,binding=self.binding)
        events=[];logs={}
        at='2026-10-15T23:00:15+00:00'
        for event in h.state.events:
            event={**event,'at':at};events.append(event)
            raw=b'\x01\0\0\0\0\0\0\x02ok' if event['endpoint_id']=='logs' else None
            if raw is not None:logs[event['resource_id']]=raw
            retainer(event,raw)
        result={'failed':False,'events':events,'ledger':b''.join(p.canonical(e) for e in events),'logs':logs}
        _,gateway,jobs=retainer.finish(result,protected=frozenset(
            item for group in self.protected['ids'].values() for item in group))
        return gateway,jobs

    def rewrite(self,value):
        if type(value) is dict:
            if set(value)=={'path','sha256'} and value['path'] in self.model.raw:return self.ref(value)
            if value==self.model.binding:return deepcopy(self.binding)
            if value==self.model.checker.resources:return deepcopy(self.ids)
            result={key:self.rewrite(item) for key,item in value.items()}
            if 'command_id' in result and 'gateway_ledger_sha256' in result:
                early=result['phase_id'] in ('I0','INSTALLED_IDENTITY')
                result['gateway_ledger_sha256']=p.digest(b'') if early else self.ledger
            return result
        if type(value) is list:return [self.rewrite(item) for item in value]
        if type(value) is str and value.startswith(str(self.old_root)):return str(self.root)+value[len(str(self.old_root)):]
        return value

    def ref(self,ref):
        if ref['path'] in self.memo:return self.memo[ref['path']]
        raw=self.model.raw[ref['path']]
        if ref['path'] in self.changed_controls:raw=self.changed_controls[ref['path']]
        try:old=json.loads(raw);new=self.rewrite(old)
        except (json.JSONDecodeError,UnicodeError):new=None;old=None
        if ref['path'] in self.changed_times:new.update(self.changed_times[ref['path']])
        if new!=old:raw=p.canonical(new)
        name=Path(ref['path']).name
        if ref==self.model.pe['program']:name=p.ARTIFACT_NAMES['present-program']
        target=self.root/name
        with os.fdopen(os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as stream:stream.write(raw)
        result={'path':str(target),'sha256':p.digest(raw)};self.memo[ref['path']]=result;return result

    def prepare(self):
        self.flat=[]
        def add(phase,ref,*,direction='READBACK',migrations=None,catalogs=None,jobs=None):
            receipt=p.decode(self.model.read(ref),'CommandReceipt')
            self.flat.append({'id':phase,'direction':direction,'migrations':migrations or [],
                'input':receipt['stdin'],'command':ref,'catalogs':catalogs or [],'jobs':jobs or []})
        identities=[]
        for installed in (True,False):
            phase='INSTALLED_IDENTITY' if installed else 'BOOTSTRAP_IDENTITY'
            target=self.model.installed if installed else self.model.witness
            output=p.canonical({'system_identifier':target.system_identifier,'database':'postgres',
                'current_user':'postgres','session_user':'postgres','server_version_num':170006,'server_port':5432})
            ref,_=self.model.command(phase,'installed-identity' if installed else 'witness-identity',
                commands.installed_psql_argv() if installed else commands.psql_argv(read_only=True),commands.IDENTITY_SQL,output)
            identities.append(ref)
        self.identity_refs=identities
        self.preservations={}
        for stage in ('I0','I1'):
            ref,_=self.model.command(stage,'installed-preservation',commands.installed_psql_argv(),
                original.preservation_input(self.spec,target=self.model.installed),
                p.canonical({'auth_sha256':self.spec['expected']['auth_sha256'],'history_sha256':'5'*64}),
                name='capture:'+stage+':preservation')
            self.preservations[stage]=ref
        history=p.canonical({'version':1,'rows':[{'version':Path(item).name[:4],
            'row_sha256':p.digest(item.encode())} for item in profile.FOUNDATION_PATHS]})
        self.histories={}
        for phase in ('FOUNDATION_HISTORY','FINAL_HISTORY'):
            ref,_=self.model.command(phase,'witness-history',commands.psql_argv(read_only=True),
                commands.history_input(target=self.model.witness),history)
            self.histories[phase]=ref
        def capture(stage):add(phases.capture_phase(stage),self.model.records[stage]['command_receipt'],catalogs=[self.model.refs[stage]])
        add('INSTALLED_IDENTITY',identities[0]);add('I0',self.preservations['I0']);capture('I0')
        native=self.model.parts[0]
        add('FOUNDATION123',native['command'],direction='FOUNDATION',migrations=native['migrations'],jobs=self.job_refs)
        add('BOOTSTRAP_IDENTITY',identities[1]);capture('W123')
        add('FOUNDATION_HISTORY',self.histories['FOUNDATION_HISTORY'])
        boundary={'U1_0163':'W163','U1_0168':'W168_U1','D1_0164':'W163_D5','D1_0152':'W123_D12','U2_0168':'W168_U2'}
        byphase={part['id']:part for part in self.model.parts}
        for phase in phases.STANDARD_PHASES:
            part=byphase[phase];add(phase,part['command'],direction=part['direction'],migrations=part['migrations'])
            capture('W_'+phase)
            if phase in boundary:capture(boundary[phase])
        capture('W168_U2_READBACK')
        for phase in p.PRESENT_PHASE_IDS:
            part=byphase[phase];add(phase,part['command'],direction=part['direction'],migrations=part['migrations']);capture('W_'+phase)
        capture('W_PRESENT_READBACK');add('FINAL_HISTORY',self.histories['FINAL_HISTORY'])
        add('I1',self.preservations['I1']);capture('I1')
        start=datetime(2026,10,15,23,tzinfo=timezone.utc)
        for i,item in enumerate(self.flat):
            at=start+timedelta(seconds=5+i*3)
            receipt=p.decode(self.model.read(item['command']),'CommandReceipt');pid=1000+i*2
            observed=p.decode(self.model.read(receipt['observation']),'CommandObservation')
            self.changed_times[item['command']['path']]={'started_at':at.isoformat(),
                'completed_at':(at+timedelta(seconds=1)).isoformat(),
                'worker_pid':pid,'worker_pgid':pid,'child_pid':pid+1,'child_pgid':pid}
            self.changed_times[receipt['observation']['path']]={'worker_pid':pid,'worker_pgid':pid}
            self.changed_controls[observed['control']['path']]=(p.canonical({'event':'started','pid':pid+1,'pgid':pid})
                +p.canonical({'event':'finished','exit':0}))
        self.phase_refs=[self.obj('phase-record:'+str(i+1),self.rewrite(item)) for i,item in enumerate(self.flat)]
        self.wrapper=self.rewrite(self.model.wrapper)
        self.rehearsal_ref=self.obj('rehearsal-catalog',self.wrapper)
        self.comparison_ref=self.ref(self.model.comparison_ref)
        observation={'identities':self.identities,'protected':self.protected,
            'preservation':{'journal_sha256':self.spec['journal_sha256'],
                'identities_sha256':self.spec['identities_sha256'],
                'protected_sha256':p.digest(p.canonical(self.protected))}}
        self.original_refs={stage:self.obj('installed-'+('before' if stage=='I0' else 'after'),
            {'version':1,'binding':self.binding,'stage':stage,'catalog':self.ref(self.model.refs[stage]),
             'identity':self.ref(identities[0]),'preservation':self.ref(self.preservations[stage]),
             'recipe':self.spec,'observation':observation}) for stage in ('I0','I1')}
        self.resources_ref=self.obj('resources',{'version':1,'binding':self.binding,'ids':self.ids,
            'target_identity':self.ref(identities[1]),'installed_identity':self.ref(identities[0]),
            'source_pins':self.source_hashes,'staged_foundation':[
                {**item,'before':self.write(f'staged:before:{i}',self.source(item['path'])),
                 'after':self.write(f'staged:after:{i}',self.source(item['path']))}
                for i,item in enumerate(self.model.inventory['foundation'],1)]})
        self.profile_ref=self.obj('profile',profile.fixed_profile().record())
        self.protected_refs=[self.obj(name,self.protected) for name in ('protected-before','protected-after')]
        self.launch_and_shutdown()
        self.finish()

    def launch_and_shutdown(self):
        import witness_launch as launch
        import witness_shutdown as shutdown
        self.write('native-egress',egress.policy(self.root))
        program=self.ref(self.model.pe['program'])
        broker={'protocol':'anonymous-pipes-v1','request_fd':11,'response_fd':12,
            'request_dev':'0000000000000001','request_ino':'0000000000000002',
            'response_dev':'0000000000000001','response_ino':'0000000000000003'}
        value={'version':1,'binding':self.binding,'argv':launch.canonical_argv(self.root,broker=broker),
            'env':launch.clean_env(),'cwd':str(ROOT),'python':{'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},
            'policy':{'path':str(self.root/'native-network.sb'),'sha256':p.digest(egress.policy(self.root))},
            'source_files':self.source_hashes,'started_at':'2026-10-15T23:00:00+00:00',
            'deadline_at':'2026-10-15T23:40:00+00:00','pid':900,'pgid':900,
            'program':program,'program_selected_at':'2026-10-15T22:59:59+00:00',
            'broker':broker,'pass_fds':[11,12]}
        self.launch_ref=self.obj('controller-launch',value)
        workers=[]
        for seq,ref in enumerate(self.phase_refs,1):
            receipt=self.read(self.read(ref)['command'])
            workers.append({'seq':seq,'phase_id':receipt['phase_id'],'command_id':receipt['command_id'],
                'pid':receipt['worker_pid'],'pgid':receipt['worker_pgid'],
                'actual_exit':receipt['worker_exit'],'group_absent':True,'observation':receipt['observation']})
        self.wait_ref=self.obj('controller-exit',{'version':1,'binding':self.binding,'launch':self.launch_ref,
            'pid':900,'pgid':900,'actual_exit':0,'started_at':value['started_at'],'completed_at':'2026-10-15T23:30:00+00:00',
            'reaped':True,'timed_out':False,'cancelled':False,'stdout':self.write('controller:stdout',b''),
            'stderr':self.write('controller:stderr',b''),'workers':workers,
            'all_worker_groups_absent':True,'cleanup_status':'VERIFIED_ABSENT'})
        before={'container_id':self.ids['db_container'],'image_id':profile.IMAGES[0].image_id,
            'name':'/'+profile.DB_CONTAINER_NAME,'network_id':self.ids['network'],'volume':p.VOLUME,
            'config_sha256':'a'*64,'host_sha256':'b'*64,'mounts_sha256':'c'*64,
            'running':True,'status':'running','exit_code':0}
        command={'argv':list(shutdown.stop_argv(self.ids)),'pid':800,'pgid':800,'actual_exit':0,
            'started_at':'2026-10-15T23:20:00+00:00','completed_at':'2026-10-15T23:20:01+00:00',
            'reaped':True,'timed_out':False,'cancelled':False,'capture_complete':True,
            'stdout':self.write('shutdown:stdout',(self.ids['db_container']+'\n').encode()),
            'stderr':self.write('shutdown:stderr',b'')}
        self.shutdown_ref=self.obj('shutdown',{'version':1,'binding':self.binding,'resources':self.ids,
            'before':before,'after':{**before,'running':False,'status':'exited'},'command':command,
            'protected_before':self.obj('shutdown:protected-before',self.protected),
            'protected_after':self.obj('shutdown:protected-after',self.protected)})

    def finish(self):
        import witness_legacy as legacy
        refs={key:self.obj('legacy:'+key.replace('.',':'),{'synthetic_legacy_metadata':key}) for key in legacy.KEYS}
        self.expected_legacy={'version':1,'kind':'non-admitting-legacy-provenance',
            'past_execution_proven':False,'execution_admission':False,
            **{group:{**{key:refs[group+'.'+key] for key in ('receipt','launch','source_pins')},
                      'actual_child_exit':None} for group in ('foundation','canonical')},
            **{key:refs[key] for key in ('retained_schema','retained_trial','projection_inventory')},
            'uncertainties':list(legacy.UNCERTAINTIES)}
        self.legacy_ref=self.obj('legacy-provenance',self.expected_legacy)
        self.index={'version':1,'binding':self.binding,'profile':self.profile_ref,
            'protected_before':self.protected_refs[0],'protected_after':self.protected_refs[1],
            'installed_before':self.original_refs['I0'],'installed_after':self.original_refs['I1'],
            'resources':self.resources_ref,'gateway':self.gateway,'comparison':self.comparison_ref,
            'shutdown':self.shutdown_ref,'controller_launch':self.launch_ref,'controller_wait':self.wait_ref,
            'phases':self.phase_refs,'controller_exit':0,'status':'PASS'}
        self.index_ref=self.obj('attempt-index',self.index)
        self.record={'version':1,'kind':'next-ten-witness-schema-conformance','source':self.binding['source'],
            'migrations':self.model.inventory['foundation']+self.model.inventory['canonical']+self.model.inventory['extensions'],
            'installed_identities':self.identities,'rehearsal_identities':self.ids,'captured_application':self.index_ref,
            'installed_before':self.original_refs['I0'],'installed_after':self.original_refs['I1'],
            'rehearsal_catalog':self.rehearsal_ref,'comparison':self.comparison_ref,'legacy_provenance':self.legacy_ref}

    def call(self):
        return proof.replay(self.record,root=self.root,expected_source=self.binding['source'],
            expected_installed=self.expected,expected_legacy=self.expected_legacy,
            source_reader=self.source,route='PRESENTLAYOUTCONFORMANCE')

    def alter(self,ref,value):
        path=Path(ref['path']);path.write_bytes(p.canonical(value));path.chmod(0o600)
        return {'path':str(path),'sha256':p.digest(p.canonical(value))}


class RootFileReplay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):cls.template=load_test('witness_proof_test').CatalogModel()

    def test_complete_synthetic_attempt_replays_all_real_validators(self):
        with inert_root() as root:
            fixture=Fixture(root,self.template);fixture.prepare()
            record=proof.assemble(fixture.index_ref,rehearsal_catalog_ref=fixture.rehearsal_ref,
                legacy_ref=fixture.legacy_ref,root=root,expected_source=fixture.binding['source'],
                expected_installed=fixture.expected,expected_legacy=fixture.expected_legacy,
                source_reader=fixture.source,route='PRESENTLAYOUTCONFORMANCE')
            self.assertEqual(record,fixture.record)
            self.assertEqual(sum(len(item['migrations']) for item in fixture.flat),224)
            self.assertEqual(sum(item['direction'] in ('FOUNDATION','UP','DOWN') for item in fixture.flat),102)
            self.assertEqual(len(fixture.phase_refs),219)
            wait=fixture.read(fixture.wait_ref)
            self.assertEqual(len({worker['pid'] for worker in wait['workers']}),219)
            self.assertEqual(wait['cleanup_status'],'VERIFIED_ABSENT')
            self.assertTrue({'scripts/local/next-ten/'+name+'.py' for name in
                ('witness_broker','witness_broker_program','witness_broker_quarantine')}
                <= proof.source_names())
            self.assertEqual(len(record['migrations']),140)
            comparison=fixture.read(fixture.comparison_ref)
            self.assertEqual(comparison['status'],'PASS')
            self.assertFalse(comparison['identity_coverage']['execution_admission'])
            self.assertIsNone(fixture.expected_legacy['foundation']['actual_child_exit'])
        self.assertFalse(root.exists())

    def test_independent_wait_stagedbytes_and_legacy_cannot_be_substituted(self):
        errors={'outer_boolean':'TYPE','wait_missing':'IO','staged_changed':'HASH',
            'legacy_exit':'VALUE','phase_missing':'SHAPE','broker_missing':'SHAPE',
            'fd_alias':'IDENTITY','workers_missing':'SHAPE','worker_pid':'IDENTITY',
            'worker_observation':'PATH','worker_boolean_exit':'VALUE','cleanup_unknown':'VALUE'}
        for kind in errors:
            with self.subTest(kind=kind),inert_root() as root:
                fixture=Fixture(root,self.template);fixture.prepare()
                if kind=='outer_boolean':
                    fixture.index['controller_exit']=False
                    fixture.record['captured_application']=fixture.alter(fixture.index_ref,fixture.index)
                elif kind=='wait_missing':Path(fixture.wait_ref['path']).unlink()
                elif kind=='staged_changed':
                    ref=fixture.read(fixture.resources_ref)['staged_foundation'][0]['after'];Path(ref['path']).write_bytes(b'changed SQL')
                elif kind=='legacy_exit':
                    value=deepcopy(fixture.expected_legacy);value['foundation']['actual_child_exit']=0
                    fixture.record['legacy_provenance']=fixture.alter(fixture.legacy_ref,value)
                elif kind=='phase_missing':
                    fixture.index['phases'].pop()
                    fixture.record['captured_application']=fixture.alter(fixture.index_ref,fixture.index)
                elif kind in ('broker_missing','fd_alias'):
                    value=fixture.read(fixture.launch_ref)
                    if kind=='broker_missing':value.pop('broker')
                    else:value['pass_fds']=[12,12]
                    fixture.index['controller_launch']=fixture.alter(fixture.launch_ref,value)
                    fixture.record['captured_application']=fixture.alter(fixture.index_ref,fixture.index)
                else:
                    value=fixture.read(fixture.wait_ref)
                    if kind=='workers_missing':value['workers'].pop()
                    elif kind=='worker_pid':value['workers'][0]['pid']=9999
                    elif kind=='worker_observation':value['workers'][0]['observation']=value['workers'][1]['observation']
                    elif kind=='worker_boolean_exit':value['workers'][0]['actual_exit']=False
                    else:value['cleanup_status']='UNKNOWN'
                    fixture.index['controller_wait']=fixture.alter(fixture.wait_ref,value)
                    fixture.record['captured_application']=fixture.alter(fixture.index_ref,fixture.index)
                with self.assertRaises(p.ProtocolError) as error:fixture.call()
                self.assertEqual(error.exception.code,errors[kind])

    def test_new_private_reader_rejects_modified_nonprivate_and_symlink_artifacts(self):
        with inert_root() as root:
            path=root/'owned.json';path.write_bytes(b'{}\n');path.chmod(0o600)
            ref={'path':str(path),'sha256':p.digest(b'{}\n')}
            self.assertEqual(p.read_ref(ref,root=root,limit=100),b'{}\n')
            path.chmod(0o644)
            with self.assertRaises(p.ProtocolError):p.read_ref(ref,root=root,limit=100)
            path.chmod(0o600);path.write_bytes(b'[]\n')
            with self.assertRaises(p.ProtocolError):p.read_ref(ref,root=root,limit=100)
            alias=root/'alias';alias.symlink_to(path)
            with self.assertRaises(p.ProtocolError):p.read_ref({'path':str(alias),'sha256':p.digest(b'[]\n')},root=root,limit=100)
        self.assertFalse(root.exists())


if __name__=='__main__':unittest.main(verbosity=2)
