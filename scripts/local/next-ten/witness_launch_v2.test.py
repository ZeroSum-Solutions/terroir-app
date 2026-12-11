"""Pure v2 launch/wait metadata; no fd creation, child, private input or runtime."""
from copy import deepcopy
from datetime import datetime,timedelta,timezone
from pathlib import Path
import unittest
import witness_engine as engine
import witness_launch as launch
import witness_parent_store as store
import witness_protocol as p
import witness_profile as f
import witness_docker_native as native
import witness_ready_test_data as data
import witness_test_fixtures as fx

ROOT=Path(__file__).resolve().parents[3]
ATTEMPT=ROOT/'.tmp/w-0123456789abcdef'
META={'protocol':'anonymous-pipes-v1','request_fd':10,'response_fd':11,
    'request_dev':'0'*16,'request_ino':'1'*16,'response_dev':'0'*16,'response_ino':'2'*16}


def at(second):return (datetime(2026,10,15,tzinfo=timezone.utc)+timedelta(seconds=second)).isoformat()


def fixture(epoch='prefixture'):
    example=data.example();identities=example['guard']['identities'];protected=example['guard']['protected']
    spec={'version':2,'epoch':'prefixture','original':example['expected']['original']} if epoch=='prefixture' else data.spec()
    inner=spec['original'] if epoch=='prefixture' else spec
    binding=deepcopy(fx.BINDING);binding.update(source=data.SOURCE,challenge='7'*32,
        installed_identity_sha256=p.digest(p.canonical(identities)),
        protected_inventory_sha256=p.digest(p.canonical(protected)))
    files={name:(ROOT/name).read_bytes() for name in (*engine.required_paths(),*store.EXTRA_SOURCE_INPUTS,*engine.PUBLIC_ROOT_FILES)}
    inventory=engine.build_inventory(data.SOURCE,execution_files={n:p.digest(v) for n,v in files.items()},
        git_blobs={n:engine.blob_oid(v,object_format='sha1') for n,v in files.items()},object_format='sha1')
    bound=f.validate_source(data.SOURCE,reader=files.__getitem__)
    binding.update(profile_sha256=bound['profile_sha256'],manifest_sha256=bound['manifest_sha256'])
    observed={'identities':identities,'protected':protected,'preservation':{
        'journal_sha256':inner['journal_sha256'],'identities_sha256':inner['identities_sha256'],
        'protected_sha256':p.digest(p.canonical(protected))}}
    if epoch=='ready':
        observed['window']=binding['challenge'];observed['preservation'].update({k:inner[k] for k in ('completion_sha256','registry_sha256')})
    names=store.paths(ATTEMPT)[1]
    inventory_ref={'path':str(names['inventory']),'sha256':p.digest(p.canonical(inventory))}
    before={'prior_origin':None,'version':2,'epoch':epoch,'kind':'next-ten-witness-parent-before','root':str(ATTEMPT),
        'binding':binding,'expected_source':data.SOURCE,'expected_installed':{
            'epoch':epoch,'identities':identities,'protected':protected,'preservation':spec,'observation':observed},
        'expected_legacy':{},'source_refs':{n:{'path':str(store.source_directory(ATTEMPT)/f'{i:04}.source'),
            'sha256':p.digest(files[n])} for i,n in enumerate(sorted(files))},
        'execution_inventory':inventory_ref,'engine_id':engine.ENGINE_ID,
        'creation_label':'8'*64,'disposal_policy_sha256':__import__('witness_disposal_policy').POLICY_SHA256,
        'preflight':{'path':str(names['preflight']),'sha256':'a'*64},'prepared_at':at(0),'deadline_at':at(2400)}
    before_ref={'path':str(names['before']),'sha256':p.digest(p.canonical(before))}
    reader=engine.SourceReaderV2(inventory,files=files,parent_before=before,parent_before_ref=before_ref)
    value={'version':2,'epoch':epoch,'binding':binding,'broker':META,'pass_fds':[10,11],
        'argv':launch.canonical_argv_v2(ATTEMPT,expected_epoch=epoch,broker=META),
        'env':launch.clean_env(),'cwd':str(ROOT),'python':{'path':launch.PYTHON,'sha256':launch.PYTHON_SHA256},
        'policy':launch.ref(ATTEMPT,'native-network.sb',p.digest(launch.e.policy(ATTEMPT))),
        'source_files':inventory['execution_files'],'started_at':at(1),'deadline_at':at(2400),
        'pid':98765,'pgid':98765,'program':launch.ref(ATTEMPT,'present-program.json',launch.present.PROGRAM_SHA256),
        'program_selected_at':at(0),'parent_before':before_ref,'execution_inventory':inventory_ref,
        'native_policy':native.policy_v2(expected_epoch=epoch,creation_label=before['creation_label'])}
    return value,reader


def wait_fixture(value):
    raw={}
    def put(path,obj):
        content=p.canonical(obj) if type(obj) is not bytes else obj
        raw[path]=content;return {'path':path,'sha256':p.digest(content)}
    launch_ref=put(str(ATTEMPT/'controller-launch.json'),value);workers=[]
    for seq,(mode,phase,prefix,_) in enumerate(launch.broker.program.program(),1):
        observed={'version':2,'epoch':value['epoch'],'binding':value['binding'],'phase_id':phase,
            'command_id':launch.broker.process.COMMAND_IDS[mode],'worker_pid':200000+seq,
            'worker_pgid':200000+seq,'worker_exit':0,'control':{'path':str(ATTEMPT/p.ARTIFACT_NAMES[prefix+':control']),
                'sha256':p.digest(b'')},'group_absent':True}
        ref=put(str(ATTEMPT/p.ARTIFACT_NAMES[prefix+':observation']),observed)
        workers.append({'seq':seq,'phase_id':phase,'command_id':observed['command_id'],
            'pid':200000+seq,'pgid':200000+seq,'actual_exit':0,'group_absent':True,'observation':ref})
    wait={'version':2,'epoch':value['epoch'],'binding':value['binding'],'launch':launch_ref,
        'pid':98765,'pgid':98765,'actual_exit':0,'started_at':at(1),'completed_at':at(2300),
        'reaped':True,'timed_out':False,'cancelled':False,'cleanup_status':'VERIFIED_ABSENT',
        'all_worker_groups_absent':True,'workers':workers,
        **{n:put(str(ATTEMPT/('controller.'+n)),b'') for n in ('stdout','stderr')}}
    def read(ref):
        result=raw[ref['path']];p.require(p.digest(result)==ref['sha256'],'HASH');return result
    return wait,launch_ref,read,raw


class LaunchV2(unittest.TestCase):
    def validate(self,value,reader,epoch='prefixture'):
        return launch.validate_launch_v2(value,expected_epoch=epoch,root=ATTEMPT,
            binding=value['binding'],source_reader=reader)

    def test_exact_both_epochs_retain_full_inventory_including_four_root_files(self):
        for epoch in ('prefixture','ready'):
            value,reader=fixture(epoch);self.assertEqual(self.validate(value,reader,epoch),value)
            self.assertTrue(engine.PUBLIC_ROOT_FILES<=set(value['source_files']))
            self.assertIn('--run-v2',value['argv']);self.assertNotIn('--run',value['argv'])

    def test_candidate_epoch_source_policy_before_or_argv_cannot_choose_authority(self):
        for change in ('epoch','v1','argv','source','before','inventory','nonce','restart','env','deadline','pid'):
            value,reader=fixture()
            if change=='epoch':value['epoch']='ready'
            elif change=='v1':value['version']=1
            elif change=='argv':value['argv']+=['--epoch','ready']
            elif change=='source':value['source_files']['package.json']='0'*64
            elif change=='before':value['parent_before']['sha256']='0'*64
            elif change=='inventory':value['execution_inventory']['path']='/candidate/inventory.json'
            elif change=='nonce':value['native_policy']['creation_label']='0'*64
            elif change=='restart':value['native_policy']['restart_policy']['Name']='always'
            elif change=='env':value['env']['FOREIGN']='1'
            elif change=='deadline':value['deadline_at']=at(2401)
            else:value['pgid']=42
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):self.validate(value,reader)

    def test_plain_reader_and_v1_launch_validator_cannot_admit_v2(self):
        value,reader=fixture()
        with self.assertRaises(p.ProtocolError):self.validate(value,lambda n:reader(n))
        with self.assertRaises(p.ProtocolError):launch.validate_launch(value,root=ATTEMPT,
            binding=value['binding'],source_reader=reader)
        with self.assertRaises(p.ProtocolError):self.validate(value,reader,'ready')

    def test_wait_binds_all219_distinct_epoch_observations_and_parent_actual_wait(self):
        for epoch in ('prefixture','ready'):
            value,source=fixture(epoch);wait,ref,reader,_=wait_fixture(value)
            self.assertEqual(launch.validate_wait_v2(wait,expected_epoch=epoch,launch=value,
                launch_ref=ref,reader=reader,source_reader=source),wait)
            self.assertEqual(len(wait['workers']),219)

    def test_wait_nonzero_unknown_reaping_missing_reordered_or_epoch_worker_refuse(self):
        for change in ('epoch','exit_bool','exit_nonzero','unknown','reaped','missing','order','worker_epoch','worker_v1'):
            value,source=fixture();wait,ref,reader,raw=wait_fixture(value)
            if change=='epoch':wait['epoch']='ready'
            elif change=='exit_bool':wait['actual_exit']=False
            elif change=='exit_nonzero':wait['actual_exit']=1
            elif change=='unknown':wait['cleanup_status']='UNKNOWN'
            elif change=='reaped':wait['reaped']=False
            elif change=='missing':wait['workers'].pop()
            elif change=='order':wait['workers'][1],wait['workers'][2]=wait['workers'][2],wait['workers'][1]
            else:
                import json
                observed=wait['workers'][0]['observation'];doc=json.loads(raw[observed['path']])
                if change=='worker_epoch':doc['epoch']='ready'
                else:doc['version']=1;doc.pop('epoch')
                raw[observed['path']]=p.canonical(doc);observed['sha256']=p.digest(raw[observed['path']])
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):
                launch.validate_wait_v2(wait,expected_epoch='prefixture',launch=value,
                    launch_ref=ref,reader=reader,source_reader=source)


if __name__=='__main__':unittest.main(verbosity=2)
