"""Pure Root-evidence join checks; no live parent/registered/runtime credit."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import witness_parent_authority as authority
import witness_protocol as p
import witness_profile as f
import witness_proof

SOURCE_ROOT=Path(__file__).resolve().parents[3]
spec=importlib.util.spec_from_file_location('parent_checkpoint_model',
    Path(__file__).with_name('witness_disposal_checkpoint.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


def packet(epoch='prefixture'):
    joined=model.model();binding=joined['binding'];resources=joined['resources'];raw={}
    def put(path,value):
        raw[path]=p.canonical(value);return {'path':path,'sha256':p.digest(raw[path])}
    def read(ref):
        value=raw[ref['path']];p.require(p.digest(value)==ref['sha256'],'HASH');return value
    output=put('/synthetic/stdout',{'system_identifier':'123','database':'postgres',
        'current_user':'postgres','session_user':'postgres','server_version_num':170006,'server_port':5432})
    ref=lambda name:{'path':'/synthetic/'+name,'sha256':'a'*64}
    receipt={'version':2,'epoch':epoch,'binding':binding,'phase_id':'BOOTSTRAP_IDENTITY',
        'command_id':'witness-identity','argv':['/synthetic/psql'],'stdin':ref('input'),
        'started_at':'2026-10-15T00:59:40Z','completed_at':'2026-10-15T00:59:41Z',
        'worker_pid':20,'worker_pgid':20,'child_pid':21,'child_pgid':20,
        'worker_exit':0,'child_exit':0,'stdout':output,'stderr':ref('stderr'),
        'observation':ref('observation'),'timed_out':False,'cancelled':False,'reaped':True,
        'gateway_ledger_sha256':'b'*64}
    command=put('/synthetic/identity',receipt)
    joined['witness_identity']['command']=command
    container={'Created':joined['created_at'],'Id':resources['db_container'],
        'Image':f.IMAGES[0].image_id,'Name':'/'+f.DB_CONTAINER_NAME,'RestartCount':0,
        'Config':{'Labels':dict(f.LABELS),'Env':['SYNTHETIC_PRIVATE_VALUE=not-printed']},
        'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0},'AutoRemove':False},
        'Mounts':[{'Name':f.VOLUME}],
        'State':{'Running':True,'Status':'running','ExitCode':0,'Error':'','OOMKilled':False,
            'Dead':False,'Paused':False,'Restarting':False,'Pid':80,
            'StartedAt':joined['running_lifecycle']['started_at'],
            'FinishedAt':joined['running_lifecycle']['finished_at']}}
    for key,field in (('config_sha256','Config'),('host_sha256','HostConfig'),('mounts_sha256','Mounts')):
        joined['container'][key]=p.digest(p.canonical(container[field]))
    created={'version':2,'epoch':epoch,'binding':binding,'resources':resources,
        'creation_label':model.NONCE,'observed_at':'2026-10-15T00:59:30Z',
        'container':container,'volume':deepcopy(joined['volume']),
        'network':{**deepcopy(joined['network']),'Containers':{resources['db_container']:{}}}}
    created_ref=put('/synthetic/created',created)
    identity={'version':2,'epoch':epoch,'binding':binding,'created':created_ref,'command':command,'target':'123'}
    before={'epoch':epoch,'binding':binding,'creation_label':model.NONCE,'prepared_at':'2026-10-15T00:59:00Z',
        'preparation_completed_at':'2026-10-15T00:59:10Z'}
    published={'created':deepcopy(created_ref),'published_at':'2026-10-15T01:02:00Z'}
    return dict(created=created,identity=identity,joined=joined,before=before,published=published,
        resources=resources,root=SOURCE_ROOT/'.tmp/w-0123456789abcdef',reader=read,
        shutdown={'command':{'started_at':'2026-10-15T01:01:00Z'}})


class ParentEvidenceJoin(unittest.TestCase):
    def test_both_epoch_joins_use_real_single_checkpoint_validator_with_clock_skew(self):
        for epoch in ('prefixture','ready'):
            values=packet(epoch)
            self.assertEqual(authority._private_join(**values),values['joined'])
            self.assertGreater(values['joined']['created_at'],values['joined']['captured_at'])

    def test_changed_parent_raw_resource_nonce_config_or_lifecycle_refuses(self):
        for change in ('nonce','created_ref','volume','config','network','lifecycle','daemon_created','epoch'):
            values=packet();created=values['created']
            if change=='nonce':created['creation_label']='0'*64
            elif change=='created_ref':values['identity']['created']['sha256']='0'*64
            elif change=='volume':created['volume']['Options']={'foreign':'value'}
            elif change=='config':created['container']['Config']['Labels']['foreign']='value'
            elif change=='network':created['network']['Containers']['foreign']={}
            elif change=='lifecycle':created['container']['State']['Pid']=0
            elif change=='daemon_created':created['container']['Created']='invalid'
            else:values['identity']['epoch']='ready'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):authority._private_join(**values)

    def test_identity_target_ref_or_parent_chronology_mismatch_refuses(self):
        for change in ('target','command','before','after'):
            values=packet()
            if change=='target':values['identity']['target']='124'
            elif change=='command':values['identity']['command']['sha256']='0'*64
            elif change=='before':values['created']['observed_at']='2026-10-15T00:59:50Z'
            else:values['joined']['captured_at']='2026-10-15T01:03:00Z'
            with self.subTest(change=change),self.assertRaises(p.ProtocolError):authority._private_join(**values)

    def test_missing_full_v2_verifier_and_unapproved_constructor_refuse_before_store_io(self):
        ref={'path':str(SOURCE_ROOT/'.tmp/w-0123456789abcdef/conformance.json'),'sha256':'a'*64}
        with patch.object(authority.store,'load',side_effect=AssertionError('no private access')),\
          patch.object(witness_proof,'replay_v2',None,create=True):
            # Missing dependency is a negative edge; no successful verifier stub.
            with self.assertRaises(p.ProtocolError) as raised:
                authority.load_registered(ref,expected_source=model.BINDING['source'],
                    expected_epoch='prefixture',identities={'db':'synthetic'},
                    current_engine_source_reader=lambda _:self.fail('no source callback'))
            self.assertEqual(raised.exception.code,'UNSUPPORTED')
        with self.assertRaises(p.ProtocolError):authority.RegisteredWitness()
        with self.assertRaises(p.ProtocolError):authority.RegisteredWitness(root=ref['path'])


class C4Loader(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('native_c4_kernel_model',
            Path(__file__).with_name('witness_c4_read.test.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        self.fixture=module.ReadCustody();self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.cap=self.fixture.make()

    def load(self,ref,**kwargs):
        return authority.load_registered_for_c4(self.cap,ref,expected_source=model.BINDING['source'],expected_epoch='prefixture',
            identities={'synthetic':'only'},current_engine_source_reader=lambda *_a,**_k:self.fail('NO_SOURCE_READ'),**kwargs)

    def test_genuine_c4_root_cannot_load_an_arbitrary_other_root(self):
        other=self.fixture.root/'.tmp/w-fedcba9876543210'
        with patch.object(authority.store,'read_stage',side_effect=AssertionError('NO_OTHER_ROOT_READ')),self.assertRaises(p.ProtocolError):
            self.load(dict(path=str(other/'conformance.json'),sha256='a'*64),deadline=self.cap.deadline)

    def test_default_loader_inherits_same_real_c4_deadline_before_decode(self):
        bound=self.cap.deadline;clock=[bound-.1];reads=[]
        def slow(path,*,base,deadline):
            self.assertEqual(deadline,bound);reads.append(path);clock[0]=bound+1;return b'{}\n'
        with (patch.object(authority.store.time,'monotonic',side_effect=lambda:clock[0]),
              patch.object(authority.store,'visibility',side_effect=AssertionError('NO_NESTED_SH')),
              patch.object(authority.store,'directory'),patch.object(authority.store,'_raw',side_effect=slow),
              patch.object(authority.store,'_json',side_effect=AssertionError('NO_LATE_DECODE')),
              self.assertRaisesRegex(p.ProtocolError,'LIMIT')):
            self.load(dict(path=str(self.cap.root/'conformance.json'),sha256='a'*64))
        self.assertEqual(len(reads),1)


if __name__=='__main__':unittest.main(verbosity=2)
