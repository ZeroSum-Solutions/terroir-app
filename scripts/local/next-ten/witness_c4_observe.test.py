"""Synthetic Daemon replies through real fixed observation predicates."""
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
import json
import os
import time
import unittest
from unittest.mock import patch
import witness_c4_observe as c4


class Connection:
    def __enter__(self):return self
    def __exit__(self,*_):pass


class Observe(unittest.TestCase):
    def setUp(self):
        self.profile=c4._profile();self.project=self.profile.PROJECT;self.network='7'*64
        self.ids={name:str(i)*64 for i,name in enumerate(c4.SERVICES,1)}
        self.volume='supabase_db_'+self.project;self.records={};self.calls=[];self.changed_status=None
        self.net=dict(Id=self.network,Name=self.profile.NETWORK,Driver='bridge',
            Options={'com.docker.network.bridge.host_binding_ipv4':'127.0.0.1'},
            Labels={'terroir.owner':self.project},Containers={cid:{} for cid in self.ids.values()})
        self.vol=dict(Name=self.volume,CreatedAt='synthetic',Driver='local',Options=None,Labels={})
        for name,cid in self.ids.items():
            ports={'db':{'5432/tcp':[dict(HostIp='127.0.0.1',HostPort='58622')]},
                'kong':{'8000/tcp':[dict(HostIp='127.0.0.1',HostPort='58621')]}}.get(name,{})
            self.records[cid]=dict(Id=cid,Name='/supabase_'+name+'_'+self.project,Image='a'*64,Config=dict(Env=['NEVER_EXPORT_SECRET'],
                Labels={'com.supabase.cli.project':self.project}),
                Mounts=[dict(Type='volume',Name=self.volume)] if name=='db' else [],
                State=dict(Running=True,Status='running'),HostConfig=dict(PortBindings=ports),
                NetworkSettings=dict(Ports=ports,Networks={self.profile.NETWORK:dict(NetworkID=self.network)}))
        self.listed=[dict(Id=cid,Names=['/supabase_'+name+'_'+self.project],
            Labels={'com.supabase.cli.project':self.project}) for name,cid in self.ids.items()]
        self.installed=dict(network=self.network,containers=self.ids,volumes={self.volume:self.vol})
        protected=dict(ids=dict(containers=list(self.ids.values()),networks=[self.network],volumes=[self.volume]),
            containers={cid:dict(image=row['Image'],status=row['State']['Status'],
                networks_sha256=c4.p.digest(c4.p.canonical(row['NetworkSettings']['Networks'])),
                mounts_sha256=c4.p.digest(c4.p.canonical(row['Mounts']))) for cid,row in self.records.items()},
            networks={self.network:c4.p.digest(c4.p.canonical(self.net))},
            volumes={self.volume:c4.p.digest(c4.p.canonical(self.vol))})
        daemon=c4.preflight.source_policy()['daemon']
        self.version=dict(c4.daemon.VERSION)
        self.info={key:daemon[key] for key in ('ID','Name','ServerVersion','Driver','DriverStatus','DockerRootDir')}
        self.info.update(Architecture='aarch64',OSType='linux',OperatingSystem='OrbStack',
            LoggingDriver='json-file',MemTotal=6*1024**3,NCPU=10)
        initial=dict(daemon=dict(socket=dict(resolved='/private/tmp/fake-docker.sock',dev=1,ino=2,uid=os.getuid()),
            projection=c4.preflight.daemon_projection(c4.p.canonical(self.version),c4.p.canonical(self.info))))
        self.old=dict(db_container='d'*64,network='e'*64,volume=c4.f.VOLUME,jobs=[])
        self.known=dict(before=dict(expected_installed=dict(identities=self.installed,protected=protected)),
            resources=self.old,preflight=initial)
        root=c4.f.ROOT/'.tmp/w-0123456789abcdef'
        self.frame=dict(version=1,kind=c4.REQUEST,root=str(root),nonce='f'*32,
            clearance=dict(path=str(c4.store.paths(root)[1]['clearance']),sha256='b'*64),
            overall_deadline=time.monotonic()+60,read_deadline=time.monotonic()+20)
    def exchange(self,_self,_connection,_method,target,_body,_seconds):
        self.calls.append(target);prefix='/v'+c4.f.SDK_API_MAX;path=target.removeprefix(prefix)
        absent=('/containers/'+self.old['db_container']+'/json','/networks/'+self.old['network'],'/volumes/'+self.old['volume'])
        if path in absent:return SimpleNamespace(status=404 if self.changed_status is None else self.changed_status,body=b'{}')
        if path=='/version':value=self.version
        elif path=='/info':value=self.info
        elif path=='/containers/json?all=1':value=self.listed
        elif path=='/networks':value=[self.net]
        elif path=='/volumes':value=dict(Volumes=[self.vol],Warnings=None)
        elif path=='/networks/'+self.network:value=self.net
        elif path=='/volumes/'+self.volume:value=self.vol
        elif path.startswith('/containers/'):value=self.records[path.split('/')[2]]
        elif path.startswith('/images/'):
            pin=next(pin for pin in c4.f.IMAGES if path=='/images/'+pin.reference+'/json')
            value=dict(Id=pin.image_id,RepoDigests=[pin.repo_digest],Os=pin.os,Architecture=pin.architecture,Config={})
        else:raise AssertionError('No unexpected request: '+path)
        return SimpleNamespace(status=200,body=c4.p.canonical(value))
    def run_observation(self):
        identity=('/private/tmp/fake-docker.sock',1,2,os.getuid())
        with patch.object(c4,'inputs',return_value=deepcopy(self.known)),\
                patch.object(c4.Observer,'socket_identity',return_value=identity),\
                patch.object(c4.Observer,'open_verified',return_value=Connection()),\
                patch.object(c4.Observer,'_exchange',autospec=True,side_effect=self.exchange):
            return c4.observe(self.frame)
    def test_real_projection_all_six_services_full_protected_and_exact_404(self):
        raw=self.run_observation();result=json.loads(raw)
        self.assertEqual(result['owned_sha256'],c4.p.digest(c4.p.canonical(self.installed)))
        self.assertEqual(result['protected_sha256'],c4.p.digest(c4.p.canonical(self.known['before']['expected_installed']['protected'])))
        self.assertEqual(result['input_sha256'],c4.p.digest(c4.p.canonical(self.frame)))
        self.assertEqual(result['absent'],[dict(kind='container',id='d'*64,status=404),
            dict(kind='network',id='e'*64,status=404),dict(kind='volume',name=c4.f.VOLUME,status=404)])
        self.assertNotIn(b'NEVER_EXPORT_SECRET',raw);self.assertLessEqual(len(raw),65536)
        self.assertTrue(all(path.startswith('/v'+c4.f.SDK_API_MAX+'/') for path in self.calls))
    def test_no_false_404_from_200_or_boolean_or_unknown(self):
        for status in (200,True,500,301):
            self.changed_status=status
            with self.subTest(status=status),self.assertRaises(c4.p.ProtocolError):self.run_observation()
    def test_network_container_map_change_is_protected_not_dropped(self):
        self.net['Containers']['foreign-id']={}
        with self.assertRaisesRegex(c4.p.ProtocolError,'IDENTITY'):self.run_observation()
    def test_full_volume_metadata_and_protected_status_changes_refuse(self):
        self.vol['Options']={'changed':'not-equivalent'}
        with self.assertRaises((c4.p.ProtocolError,ValueError)):self.run_observation()
        self.vol['Options']=None;self.records[self.ids['auth']]['State']['Status']='paused'
        with self.assertRaisesRegex(c4.p.ProtocolError,'IDENTITY'):self.run_observation()
    def test_foreign_port_or_project_inventory_refuses(self):
        self.records[self.ids['db']]['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp']='0.0.0.0'
        with self.assertRaises(ValueError):self.run_observation()
        self.records[self.ids['db']]['NetworkSettings']['Ports']['5432/tcp'][0]['HostIp']='127.0.0.1'
        self.listed.append(dict(Id='9'*64,Names=['/supabase_extra_'+self.project],
            Labels={'com.supabase.cli.project':self.project}))
        with self.assertRaises(ValueError):self.run_observation()
    def test_same_ids_with_renamed_inspected_service_refuse(self):
        self.records[self.ids['auth']]['Name']='/supabase_db_'+self.project
        with self.assertRaisesRegex(c4.p.ProtocolError,'IDENTITY'):self.run_observation()
    def test_no_endpoint_operation_or_clock_renewal_from_frame(self):
        for key,value in (('endpoint','unix:///foreign'),('operation','delete'),('read_deadline',self.frame['overall_deadline']+1)):
            frame={**self.frame,key:value}
            with patch.object(c4.store,'read_stage',side_effect=AssertionError('no IO')):
                with self.assertRaises(c4.p.ProtocolError):c4.frame(frame)


if __name__=='__main__':unittest.main()
