"""Synthetic resource/reference predicates; never inspects a daemon."""
from copy import deepcopy
import unittest
import witness_protocol as p
import witness_profile as f
import witness_disposal_state as s

RESOURCES={'project':f.PROJECT,'db_container':'1'*64,'network':'2'*64,'volume':f.VOLUME,'jobs':['3'*64,'4'*64]}


def volume():return {'Name':f.VOLUME,'Driver':'local','Scope':'local',
  'Mountpoint':'/var/lib/docker/volumes/'+f.VOLUME+'/_data','CreatedAt':'2026-10-15T01:00:00Z',
  'Labels':{**dict(f.LABELS),s.CREATION_LABEL:'a'*64},'Options':None}


def foreign():return {'Id':'f'*64,'Mounts':[],'HostConfig':{'NetworkMode':'none','PidMode':'','IpcMode':'private','VolumesFrom':None},'NetworkSettings':{'Networks':{}}}


class State(unittest.TestCase):
    def test_creation_nonce_metadata_and_exact_nonforcing_requests(self):
        self.assertEqual(s.volume(volume(),creation_label='a'*64),volume())
        self.assertIn('force=false&v=false',s.delete_request('container',RESOURCES))
        self.assertIn('/containers/'+'1'*64,s.delete_request('container',RESOURCES))
        self.assertEqual(s.delete_request('volume',RESOURCES),'/v1.51/volumes/'+f.VOLUME+'?force=false')
        for field,value in (('CreatedAt','bad'),('Driver','other'),('Name','other'),('Options',{'x':'y'}),('Labels',dict(f.LABELS))):
            bad=volume();bad[field]=value
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):s.volume(bad,creation_label='a'*64)

    def test_every_foreign_stopped_network_namespace_and_volume_reference_refuses(self):
        s.consumers([foreign()],resources=RESOURCES,allowed_container=None,volume_pin=volume())
        for mutate in (
          lambda x:x['NetworkSettings']['Networks'].update({f.NETWORK:{'NetworkID':RESOURCES['network']}}),
          lambda x:x['HostConfig'].update(NetworkMode=f.NETWORK),
          lambda x:x['HostConfig'].update(PidMode='container:'+RESOURCES['db_container']),
          lambda x:x['HostConfig'].update(IpcMode='container:'+f.DB_CONTAINER_NAME),
          lambda x:x['HostConfig'].update(VolumesFrom=[f.DB_CONTAINER_NAME+':ro']),
          lambda x:x['Mounts'].append({'Type':'volume','Name':f.VOLUME}),
          lambda x:x['Mounts'].append({'Type':'bind','Source':volume()['Mountpoint']})):
            row=foreign();mutate(row)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):s.consumers([row],resources=RESOURCES,allowed_container=None,volume_pin=volume())

    def test_lifecycle_restart_policy_and_stopped_fields_are_strict(self):
        info={'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0},'AutoRemove':False},
          'State':{'Running':False,'StartedAt':'2026-10-15T01:00:00Z','FinishedAt':'2026-10-15T01:01:00Z',
          'Pid':0,'Status':'exited','ExitCode':0,'Paused':False,'Restarting':False,'Dead':False,'OOMKilled':False}}
        self.assertEqual(s.lifecycle(info,running=False)['pid'],0)
        for mutate in (lambda x:x['State'].update(Pid=3),lambda x:x['State'].update(Paused=True),
          lambda x:x['State'].update(Restarting=True),lambda x:x['State'].update(OOMKilled=True),
          lambda x:x['HostConfig']['RestartPolicy'].update(Name='always'),lambda x:x['HostConfig'].update(AutoRemove=True),
          lambda x:x.update(RestartCount=False)):
            bad=deepcopy(info);mutate(bad)
            with self.subTest(change=mutate),self.assertRaises(p.ProtocolError):s.lifecycle(bad,running=False)

    def test_full_rootfs_diff_allows_finite_canonical_paths_but_not_traversal(self):
        s.changes([{'Path':s.PATHS[0]+'/PG_VERSION','Kind':0},{'Path':'/etc','Kind':0},{'Path':'/removed','Kind':2}])
        for path,kind in (('/etc/../other',0),('relative',1),('/x',True)):
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):s.changes([{'Path':path,'Kind':kind}])




class BindConsumers(unittest.TestCase):
    def check(self,source):
        row=foreign();row['Mounts']=[{'Type':'bind','Source':source}]
        return s.consumers([row],resources=RESOURCES,allowed_container=None,volume_pin=volume())
    def test_ancestor_descendant_equal_and_normalized_overlap_refuse(self):
        target=volume()['Mountpoint']
        for path in ('/','/var/lib/docker/volumes',target,target+'/base',target+'/base/../base',
          '//var//lib/docker/volumes/.', '/var/lib/docker/other/../volumes',target+'/'):
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):self.check(path)
    def test_component_boundary_nonoverlap_and_normalized_siblings_remain_allowed(self):
        target=volume()['Mountpoint']
        for path in (target+'-other',target.rsplit('/',1)[0]+'-other/_data',
          '/var/lib/docker/volume','/var/lib/docker/other/./file',target+'/../elsewhere','/outside'):
            with self.subTest(path=path):self.assertEqual(self.check(path),1)
    def test_owned_exact_volume_and_unrelated_foreign_bind_remain_allowed(self):
        owned=foreign();owned['Id']=RESOURCES['db_container']
        owned['Mounts']=[{'Type':'volume','Name':RESOURCES['volume'],'Source':volume()['Mountpoint']}]
        unrelated=foreign();unrelated['Mounts']=[{'Type':'bind','Source':'/unrelated'}]
        self.assertEqual(s.consumers([owned,unrelated],resources=RESOURCES,
          allowed_container=RESOURCES['db_container'],volume_pin=volume()),2)
    def test_unknown_relative_nul_and_nonstring_bind_paths_refuse(self):
        for path in (None,False,'relative','/bad\0path'):
            with self.subTest(path=path),self.assertRaises(p.ProtocolError):self.check(path)


if __name__=='__main__':unittest.main()
