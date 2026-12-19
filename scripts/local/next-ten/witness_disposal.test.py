"""Pure proof-graph/private-inventory boundaries, never actual disposal."""
import builtins
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch
import witness_disposal as d
import witness_protocol as p


class DisposalBoundaries(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.addCleanup(self.temp.cleanup)

    def write(self,name,raw):
        path=self.root/name;path.write_bytes(raw);path.chmod(0o600)
        return {'path':str(path),'sha256':p.digest(raw)}

    def test_ignore_policy_requires_exact_source_bytes_and_no_tracked_archive_paths(self):
        raw=(Path(d.__file__).parents[3]/'.gitignore').read_bytes()
        self.assertEqual(d.ignore_policy(raw,b'.gitignore\0src/file.py\0')['tracked_archive_paths'],0)
        cases=[(raw+b'\n',b'.gitignore\0'),(raw,b'.gitignore'),
          (raw,b'.gitignore\0.tmp/next-ten-witness-archives/a\0'),
          (raw,b'.gitignore\0.gitignore\0'),(raw,b'.gitignore\0../elsewhere\0')]
        for rule,names in cases:
            with self.subTest(names=names),self.assertRaises(p.ProtocolError):d.ignore_policy(rule,names)

    def test_missing_real_parent_authority_refuses_before_any_source_or_runtime_edge(self):
        real_import=builtins.__import__
        def import_edge(name,*args,**kwargs):
            if name=='witness_parent_authority':raise ModuleNotFoundError(name)
            return real_import(name,*args,**kwargs)
        with patch.object(builtins,'__import__',side_effect=import_edge),\
          patch.object(d.platform,'source',side_effect=AssertionError('source must not run')),\
          patch.object(d.io,'DisposalDaemon',side_effect=AssertionError('daemon must not run')):
            with self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):d.dispose(object())

    def test_missing_disposal_api_or_unsupported_fact_profile_refuses_before_io(self):
        cap=SimpleNamespace(disposal_profile=model.policy(),guard=Mock(side_effect=AssertionError('no runtime')))
        for authority in (SimpleNamespace(validate_parent=lambda value,**_:value),
          SimpleNamespace(validate_parent=lambda value,**_:value,validate_disposal=lambda value:value)):
            if hasattr(authority,'validate_disposal'):cap.disposal_profile['vault']['script']='/unobserved/vault'
            with patch.object(d,'parent_module',return_value=authority),self.assertRaisesRegex(p.ProtocolError,'UNSUPPORTED'):
                d.dispose(cap)
        cap.guard.assert_not_called()

    def test_graph_recursively_hashes_actual_reachable_files_and_refuses_substitution(self):
        leaf=self.write('leaf.sql',b'SELECT 1;\n')
        child=self.write('child.json',p.canonical({'output':leaf}))
        record={'captured':child,'duplicate':leaf}
        self.assertEqual(d.graph(record,root=self.root),{child['path']:child['sha256'],leaf['path']:leaf['sha256']})
        (self.root/'leaf.sql').write_bytes(b'SELECT 2;\n')
        with self.assertRaises(p.ProtocolError):d.graph(record,root=self.root)

    def test_graph_forged_duplicate_ref_escape_and_noncanonical_json_refuse(self):
        leaf=self.write('leaf.sql',b'bytes')
        for value in ({'a':leaf,'b':{**leaf,'sha256':'0'*64}},
          {'a':{'path':str(self.root.parent/'outside'),'sha256':'0'*64}},
          {'a':self.write('duplicate.json',b'{"x":1,"x":2}')},
          {'a':self.write('nan.json',b'{"x":NaN}')},
          {'a':self.write('array.json',b'[true,Infinity]')}):
            with self.subTest(value=value),self.assertRaises(p.ProtocolError):d.graph(value,root=self.root)

    def test_work_inventory_is_exact_no_links_and_content_changes_are_detectable(self):
        nested=self.root/'sub';nested.mkdir(mode=0o700)
        self.write('sub/file',b'original')
        rows=d._work_inventory(self.root)
        self.assertEqual(len(rows),1);self.assertEqual(rows[0]['path'],'sub/file')
        self.assertEqual(rows[0]['sha256'],p.digest(b'original'))
        (nested/'file').write_bytes(b'changed')
        self.assertNotEqual(d._work_inventory(self.root),rows)
        os.link(nested/'file',nested/'hardlink')
        with self.assertRaises(p.ProtocolError):d._work_inventory(self.root)
        (nested/'hardlink').unlink();(nested/'link').symlink_to('file')
        with self.assertRaises(p.ProtocolError):d._work_inventory(self.root)




# Explicit synthetic model edges: parent capability/proof and daemon transport.
# All retained-file, lifecycle, namespace, PGcontrol, capture and schedule checks
# below are the production implementations. This is not parent/runtime proof.
from copy import deepcopy
import importlib.util
import json
import time
from types import SimpleNamespace
import witness_disposal_state as state
import witness_disposal_namespace as namespace
import witness_disposal_durable as durable
import witness_docker_native as native

spec=importlib.util.spec_from_file_location('disposal_schedule_data',Path(__file__).with_name('witness_disposal_namespace.test.py'))
model=importlib.util.module_from_spec(spec);spec.loader.exec_module(model)


def stopped_info():
    resources=model.RESOURCES;cid=resources['db_container'];policy=model.policy()
    host=deepcopy(native.HOST_ZERO)
    host.update(NetworkMode=d.f.NETWORK,Memory=d.f.DB_MEMORY,MemorySwap=2*d.f.DB_MEMORY,
      NanoCpus=d.f.DB_NANOCPUS,IpcMode='private',CgroupnsMode='private',ShmSize=67108864,
      Runtime='runc',OomKillDisable=False,LogConfig={'Type':'json-file','Config':{}},
      RestartPolicy={'Name':'no','MaximumRetryCount':0},Binds=[d.f.VOLUME+':'+state.PATHS[0]],
      PortBindings={'5432/tcp':[{'HostIp':'','HostPort':'58632'}]})
    return {'Id':cid,'Image':d.f.IMAGES[0].image_id,'Name':'/'+d.f.DB_CONTAINER_NAME,
      'Created':'2026-10-15T01:00:00Z','RestartCount':0,
      'Config':{'Labels':dict(d.f.LABELS),'Tty':False,'Volumes':{state.PATHS[0]:{}},
        **policy['process'],'Env':['SYNTHETIC_SECRET=private-not-printed']},'HostConfig':host,
      'Mounts':[{'Type':'volume','Name':resources['volume'],'Destination':state.PATHS[0],
        'Source':'/var/lib/docker/volumes/'+d.f.VOLUME+'/_data','RW':True,'Driver':'local','Mode':'','Propagation':''}],
      'NetworkSettings':{'Networks':{d.f.NETWORK:{'NetworkID':resources['network']}}},
      **policy['implicit_paths'],'ShmPath':'/var/lib/docker/containers/'+cid+'/mounts/shm',
      'State':{'Running':False,'Status':'exited','ExitCode':0,'Error':'','OOMKilled':False,
        'Dead':False,'Paused':False,'Restarting':False,'Pid':0,
        'StartedAt':'2026-10-15T01:00:01Z','FinishedAt':'2026-10-15T01:02:00Z'}}


def projection(info):
    r=model.RESOURCES
    return {'container_id':info['Id'],'image_id':info['Image'],'name':info['Name'],
      'network_id':r['network'],'volume':r['volume'],
      **{key+'_sha256':p.digest(p.canonical(info[source])) for key,source in
        (('config','Config'),('host','HostConfig'),('mounts','Mounts'))},
      'running':False,'status':'exited','exit_code':0}


class FakeDaemon:
    def __init__(self,root):
        self.root=root;self.info=stopped_info();self.policy=model.policy();r=model.RESOURCES
        self.identity=(str(Path.home()/'.orbstack/run/docker.sock'),1,2,501)
        self.volume={'Name':d.f.VOLUME,'Driver':'local','Scope':'local',
          'Mountpoint':'/var/lib/docker/volumes/'+d.f.VOLUME+'/_data','CreatedAt':'2026-10-15T01:00:00Z',
          'Labels':{**dict(d.f.LABELS),state.CREATION_LABEL:'a'*64},'Options':None}
        self.network={'Id':r['network'],'Name':d.f.NETWORK,'Driver':'bridge','Internal':True,
          'Labels':dict(d.f.LABELS),'Options':dict(d.f.NETWORK_OPTIONS),'Containers':{r['db_container']:{}}}
        self.phase='all';self.calls=[];self.corrupt=False;self.unknown=False;self.reject_absence=False
        self.foreign=False;self.drift=False;self.tamper=False;self.capture_count=0
    def inventory(self):
        r=model.RESOURCES
        return {'containers':[r['db_container']] if self.phase=='all' else [],
          'volumes':[r['volume']] if self.phase in ('all','container-gone') else [],
          'networks':[r['network']] if self.phase!='gone' else []}
    def get(self,path):
        r=model.RESOURCES
        if path=='/containers/json?all=1':return ([{'Id':r['db_container']}] if self.phase=='all' else [])+([{'Id':'f'*64}] if self.foreign else [])
        if path=='/containers/'+r['db_container']+'/json':
            value=deepcopy(self.info)
            if self.drift and self.capture_count:value['RestartCount']=1
            return value
        if path=='/containers/'+'f'*64+'/json':return {'Id':'f'*64,'Mounts':[{'Type':'volume','Name':d.f.VOLUME}],
          'HostConfig':{},'NetworkSettings':{'Networks':{}}}
        if path=='/volumes/'+r['volume']:return deepcopy(self.volume)
        if path=='/networks/'+r['network']:
            value=deepcopy(self.network)
            if self.phase!='all':value['Containers']={}
            return value
        raise AssertionError('unexpected synthetic request')
    def changes(self,cid):return [{'Path':'/etc','Kind':0}]
    def capture(self,cid,*,kind,folder,path=None,limit=0):
        self.capture_count+=1;self.calls.append(('capture',kind,path))
        raws=model.sources()
        if kind in ('rootfs','archive'):
            index=0 if kind=='rootfs' else state.PATHS.index(path)+1
            raw=raws[index];name='rootfs.tar' if index==0 else str(index)+'.tar'
            if self.corrupt and index==1:raw=raw[:-1]
        elif kind=='logs':raw=b'\1\0\0\0\0\0\0\2ok';name='logs.multiplex'
        else:
            source={'container-inspect':self.info,'volume-inspect':self.volume,'network-inspect':self.network}[kind]
            raw=p.canonical(source);name=kind+'.json'
            if kind=='network-inspect' and self.tamper:
                (folder/'rootfs.tar').write_bytes(b'changed after inventory')
        p.require(len(raw)<=limit,'LIMIT');output=folder/name;d.io.write(output,raw)
        receipt={'version':1,'kind':'synthetic-transport-capture','archive':str(output),
          'sha256':p.digest(raw),'bytes':len(raw),'complete':True}
        return output,receipt
    def delete(self,kind,resources):
        self.calls.append(('delete',kind));manifest=self.root/'backup-manifest.json'
        if not manifest.exists():raise AssertionError('no manifest before DELETE')
        if self.unknown:raise TimeoutError('synthetic unknown transport outcome')
        self.phase={'container':'container-gone','volume':'volume-gone','network':'gone'}[kind]
        return {'method':'DELETE','target':state.delete_request(kind,resources),'status':204}
    def absent(self,kind,resources):self.calls.append(('absent',kind));return not self.reject_absence


class Schedule(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.root.chmod(0o700)
        self.work=self.root/'work';self.work.mkdir(mode=0o700);(self.work/'proof').write_bytes(b'synthetic proof')
        (self.work/'proof').chmod(0o600)
        self.backup=self.root/'backup';self.backup.mkdir(mode=0o700)
        self.archives=self.root/'archives';self.archives.mkdir(mode=0o700)
        self.daemon=FakeDaemon(self.backup);r=model.RESOURCES;observed={'protected':{'ids':{'containers':[],'volumes':[],'networks':[]}}}
        binding={'version':1,'attempt_id':'b'*32,'challenge':'c'*32,'source':{'revision':'a'*40,
          'tree_sha256':'b'*64,'committed':True,'revision_role':'exact-committed-source'},
          **{key:'d'*64 for key in ('profile_sha256','manifest_sha256','installed_identity_sha256','protected_inventory_sha256')}}
        self.parent=SimpleNamespace(root=self.root,expected_source=binding['source'],
          expected_installed={'protected':observed['protected']},disposal_profile=model.policy(),
          expected_legacy={},binding=binding,record={},creation_label='a'*64,
          observer=SimpleNamespace(observe=lambda:deepcopy(observed)),before_observation=observed,
          published_ref={'path':'/synthetic/published','sha256':'1'*64},checkpoint_ref={'path':'/synthetic/checkpoint','sha256':'2'*64},guard=lambda:None)
        def valid(value,**_):p.require(value is self.parent,'IDENTITY');return value
        self.authority=SimpleNamespace(validate_parent=valid,validate_disposal=valid)
        pin={'volume':self.daemon.volume,'network':{k:v for k,v in self.daemon.network.items() if k!='Containers'},
          'created_at':self.daemon.info['Created'],'running_lifecycle':{'started_at':'2026-10-15T01:00:01Z',
            'finished_at':'0001-01-01T00:00:00Z','restart_count':0,'pid':80,'running':True,
            'paused':False,'restarting':False,'oom_killed':False,'dead':False},
          'version':1,'kind':'next-ten-parent-witness-resource-creation','binding':binding,'resources':r,
          'container':{**projection(self.daemon.info),'running':True,'status':'running'},
          'captured_at':'2026-10-15T01:00:30Z','creation_label':'a'*64,
          'witness_identity':{'system_identifier':'123','command':{'path':'/synthetic/identity','sha256':'a'*64}}}
        pin=d.checkpoint.validate(pin,binding=binding,resources=r,creation_label='a'*64,not_after='2026-10-15T01:01:00Z')
        wait={'actual_exit':0,'reaped':True,'timed_out':False,'cancelled':False,
          'all_worker_groups_absent':True,'cleanup_status':'VERIFIED_ABSENT','pgid':100,
          'workers':[{'actual_exit':0,'group_absent':True,'pgid':101+i} for i in range(219)]}
        replay=({},r,{'after':projection(self.daemon.info),'command':{
          'started_at':'2026-10-15T01:01:00Z','completed_at':'2026-10-15T01:03:00Z'}},pin,'123',wait)
        patches=[patch.object(d,'parent_module',return_value=self.authority),patch.object(d,'replay',return_value=replay),
          patch.object(d.platform,'source',return_value=self.parent.expected_source),
          patch.object(d.platform,'command',return_value=b'.gitignore\0'),
          patch.object(d.launch,'public_source_reader',return_value=(Path(d.__file__).parents[3]/'.gitignore').read_bytes()),
          patch.object(d.shutdown,'_absent',return_value=True),patch.object(d.io,'DisposalDaemon',return_value=self.daemon),
          patch.object(d,'_backup_folder',return_value=self.backup),patch.object(d.f,'WORKDIR',self.work),
          patch.object(d,'WORK_ARCHIVES',self.archives),
          patch.object(durable,'flush',side_effect=lambda fd,**kwargs:os.fsync(fd)),
          patch.object(durable,'rename_exclusive',side_effect=lambda src,dst,**kwargs:os.rename(src,dst)),
          patch.object(d,'rename_exclusive',side_effect=lambda src,dst,**kwargs:os.rename(src,dst))]
        for item in patches:item.start();self.addCleanup(item.stop)
    def test_complete_model_keeps_all_bytes_before_exact_ordered_deletes(self):
        value=d.dispose(self.parent);self.assertEqual(value['status'],'COMPLETE')
        self.assertEqual([row for row in self.daemon.calls if row[0]=='delete'],
          [('delete','container'),('delete','volume'),('delete','network')])
        manifest=json.loads((self.backup/'backup-manifest.json').read_bytes())
        self.assertEqual(len(manifest['captures']),9)
        self.assertIs(manifest['restore_tested'],False)
        self.assertEqual(value['backup_manifest']['sha256'],p.digest(p.canonical(manifest)))
        self.assertTrue((self.archives/('b'*32)/'proof').exists())
        self.assertIn(b'SYNTHETIC_SECRET', (self.backup/'container-inspect.json').read_bytes())
        self.assertNotIn('SYNTHETIC_SECRET',str(value)+str(manifest))
    def refuses_without_delete(self,field):
        setattr(self.daemon,field,True)
        with self.assertRaises(p.ProtocolError):d.dispose(self.parent)
        self.assertFalse(any(x[0]=='delete' for x in self.daemon.calls))
    def test_cumulative_backup_cap_is_enforced_before_more_bytes_or_deletion(self):
        self.parent.disposal_profile['limits']['total_bytes']=10240
        with self.assertRaises(p.ProtocolError):d.dispose(self.parent)
        self.assertFalse(any(x[0]=='delete' for x in self.daemon.calls))
        self.assertEqual(len(self.daemon.calls),1)

    def test_expired_deadline_never_backs_up_or_deletes(self):
        value=d.Disposal(self.parent);value.deadline=0
        with self.assertRaises(p.ProtocolError):value.run()
        self.assertEqual(self.daemon.calls,[])
    def test_corrupt_capture_prevents_all_deletes(self):self.refuses_without_delete('corrupt')
    def test_changed_stopped_epoch_prevents_all_deletes(self):self.refuses_without_delete('drift')
    def test_foreign_consumer_prevents_all_deletes(self):self.refuses_without_delete('foreign')
    def test_post_inventory_tamper_prevents_all_deletes(self):self.refuses_without_delete('tamper')
    def test_unknown_delete_never_queries_absence_or_advances(self):
        self.daemon.unknown=True
        with self.assertRaises(TimeoutError):d.dispose(self.parent)
        self.assertEqual([x for x in self.daemon.calls if x[0] in ('delete','absent')],[('delete','container')])
        value=json.loads((self.backup/'incomplete.json').read_bytes())
        self.assertEqual(len(value['unknown_actions']),1);self.assertEqual(value['actions'],[])
    def test_failed_absence_keeps_unknown_action_and_never_deletes_volume(self):
        self.daemon.reject_absence=True
        with self.assertRaises(p.ProtocolError):d.dispose(self.parent)
        self.assertEqual([x for x in self.daemon.calls if x[0]=='delete'],[('delete','container')])
        self.assertEqual(len(json.loads((self.backup/'incomplete.json').read_bytes())['unknown_actions']),1)
    def test_fullsync_failure_never_deletes(self):
        with patch.object(durable,'flush',side_effect=OSError('synthetic durability failure')):
            with self.assertRaises(OSError):d.dispose(self.parent)
        self.assertFalse(any(x[0]=='delete' for x in self.daemon.calls))




class ManifestPublication(unittest.TestCase):
    def test_actual_synthetic_noreplace_publish_full_reread_and_collision(self):
        with tempfile.TemporaryDirectory() as name:
            folder=Path(name).resolve();folder.chmod(0o700);path=folder/'manifest.json';raw=p.canonical({'synthetic':'complete'})
            with patch.object(durable,'flush',side_effect=lambda fd,**kwargs:os.fsync(fd)):
                ref=durable.publish(path,raw)
                self.assertEqual(p.read_ref(ref,root=folder,limit=1024),raw)
                with self.assertRaises(OSError):durable.publish(path,b'changed')
            self.assertEqual(path.read_bytes(),raw);self.assertEqual(path.stat().st_mode&0o777,0o600)
    def test_publication_sync_or_reread_error_never_returns_manifest_authority(self):
        with tempfile.TemporaryDirectory() as name:
            folder=Path(name).resolve();folder.chmod(0o700);path=folder/'manifest.json'
            with patch.object(durable,'flush',side_effect=OSError('synthetic fullsync failure')):
                with self.assertRaises(OSError):durable.publish(path,b'{}')
            self.assertFalse(path.exists())


class LegacyGolden(unittest.TestCase):
    setUp=Schedule.setUp
    def test_legacy_v2_manifest_matches_frozen_golden_bytes(self):
        session=d.Disposal(self.parent);session.folder=self.backup
        ref=session.capture_all();value=d._json(p.read_ref(ref,root=self.backup,limit=p.MAX_BYTES))
        def normalize(value):
            if type(value) is str:return '/CAPTURE'+value[len(str(self.backup)):] if value.startswith(str(self.backup)) else value
            if type(value) is dict:return {key:normalize(item) for key,item in value.items()}
            if type(value) is list:return [normalize(item) for item in value]
            return value
        self.assertEqual(p.digest(p.canonical(normalize(value))),
          '556faf55b703e0e8a06a4911456a167dcc361a91084bcdca1016b46cfd1715f1')
        self.assertEqual(value['version'],2);self.assertNotIn('work_inventory',value)

    def test_legacy_readback_rejects_staged_v3_even_with_new_hash(self):
        session=d.Disposal(self.parent);session.folder=self.backup;publish=session._publish_manifest
        def altered(raw):
            value=d._json(raw);value['version']=3;value['work_inventory']={'path':'/synthetic/work','sha256':'a'*64}
            return publish(p.canonical(value))
        with patch.object(session,'_publish_manifest',side_effect=altered):
            with self.assertRaises(p.ProtocolError):session.capture_all()
        self.assertFalse(any(row[0]=='delete' for row in self.daemon.calls))

if __name__=='__main__':unittest.main()
