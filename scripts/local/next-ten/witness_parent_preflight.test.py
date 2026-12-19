"""Synthetic preflight bytes and private temporary filesystem effects only."""
from copy import deepcopy
from datetime import datetime,timezone
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_parent_preflight as pre
import witness_parent_store as store
import witness_protocol as p
import witness_root_daemon as daemon
from witness_test_fixtures import BINDING


def model(root,binding=None):
    binding=deepcopy(BINDING if binding is None else binding);selected=pre.source_policy();d=selected['daemon']
    version=dict(Version=d['ServerVersion'],ApiVersion=d['APIVersion'],MinAPIVersion=d['MinAPIVersion'],
        GitCommit=d['GitCommit'],Os=d['OS'],Arch=d['Architecture'])
    info={key:d[key] for key in ('ID','Name','ServerVersion','Driver','DriverStatus','DockerRootDir')}
    info.update(Architecture='aarch64',OSType='linux',OperatingSystem='OrbStack',LoggingDriver='json-file',
        MemTotal=6*1024**3,NCPU=10,HTTPProxy='http://synthetic-user:PRIVATE_SENTINEL@proxy.test',
        Labels=['PRIVATE_SENTINEL'])
    raw={};refs={}
    for key,stage,value in (('version_raw','preflight-version',version),('info_raw','preflight-info',info)):
        body=p.canonical(value);path=str(store.paths(root)[1][stage]);raw[path]=body
        refs[key]=dict(path=path,sha256=p.digest(body))
    storage=dict(roots=[dict(selector=selector,requested_root=str(path),ancestor=str(path.parent),dev=7,ino=ino)
        for selector,path,ino in (('SOURCE-attempt',root,100),('SOURCE-backup',pre.BACKUP_ROOT,200))],
        filesystems=[dict(dev=7,bavail=4*1024**2,frsize=4096,free_bytes=16*1024**3)])
    value=dict(version=2,kind='next-ten-witness-parent-preflight',binding=binding,
        policy_sha256=pre.policy.POLICY_SHA256,observed_at=datetime.now(timezone.utc).isoformat(),
        daemon=dict(**refs,projection=pre.daemon_projection(*raw.values()),socket=dict(
            path=d['socket'],resolved='/synthetic/daemon.sock',dev=8,ino=9,uid=os.getuid())),storage=storage)
    def reader(ref):
        body=raw[ref['path']];p.require(p.digest(body)==ref['sha256'],'HASH');return body
    return value,raw,reader


class PreflightValidation(unittest.TestCase):
    def setUp(self):self.root=pre.f.ROOT/'.tmp/w-0123456789abcdef'
    def test_actual_raw_hashes_bind_safe_projection_and_same_device_is_not_double_counted(self):
        value,raw,read=model(self.root)
        self.assertEqual(pre.validate(value,root=self.root,binding=BINDING,reader=read),value)
        self.assertEqual(len(value['storage']['filesystems']),1)
        self.assertIn('PRIVATE_SENTINEL',b''.join(raw.values()).decode())
        self.assertNotIn('PRIVATE_SENTINEL',p.canonical(value).decode())
        self.assertEqual(value['daemon']['projection']['version']['Arch'],'arm64')
        self.assertEqual(value['daemon']['projection']['info']['Architecture'],'aarch64')
    def test_unknown_or_malformed_paths_policy_shape_and_storage_refuse_before_reader(self):
        value,_,_=model(self.root)
        for kind in ('policy','version_bool','extra','raw_path','foreign_root','ancestor','zero','boolean','arithmetic','duplicate_fs'):
            bad=deepcopy(value)
            if kind=='policy':bad['policy_sha256']='0'*64
            elif kind=='version_bool':bad['version']=True
            elif kind=='extra':bad['extra']=True
            elif kind=='raw_path':bad['daemon']['info_raw']['path']='/private/foreign'
            elif kind=='foreign_root':bad['storage']['roots'][1]['requested_root']='/foreign'
            elif kind=='ancestor':bad['storage']['roots'][1]['ancestor']=str(Path.home()/'.ssh')
            elif kind=='zero':bad['storage']['filesystems'][0]['frsize']=0
            elif kind=='boolean':bad['storage']['filesystems'][0]['bavail']=True
            elif kind=='arithmetic':bad['storage']['filesystems'][0]['free_bytes']+=1
            else:bad['storage']['filesystems']*=2
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):
                pre.validate(bad,root=self.root,binding=BINDING,reader=lambda _:self.fail('NO_RAW_CALLBACK'))
    def test_both_unique_filesystems_must_meet_floor_independently(self):
        value,_,_=model(self.root);storage=value['storage']
        storage['roots'][1]['dev']=8;storage['filesystems'].append({**storage['filesystems'][0],'dev':8})
        pre.validate_disks(storage,root=self.root,floor='prelaunch')
        for free in (0,pre.STORAGE['prelaunch_minimum_free_bytes']-1):
            bad=deepcopy(storage);bad['filesystems'][1].update(frsize=1,bavail=free,free_bytes=free)
            with self.assertRaises(p.ProtocolError):pre.validate_disks(bad,root=self.root,floor='prelaunch')
        bad=deepcopy(storage);free=pre.STORAGE['continuous_minimum_free_bytes']
        for row in bad['filesystems']:row.update(frsize=1,bavail=free,free_bytes=free)
        pre.validate_disks(bad,root=self.root,floor='continuous')
        with self.assertRaises(p.ProtocolError):pre.validate_disks(bad,root=self.root,floor='prelaunch')
    def test_swapped_raw_projection_alias_and_tampered_hash_refuse(self):
        value,raw,read=model(self.root)
        for kind in ('hash','arch','projection','socket_owner','socket_path','binding'):
            bad=deepcopy(value)
            if kind=='hash':bad['daemon']['info_raw']['sha256']='0'*64
            elif kind=='arch':bad['daemon']['projection']['info']['Architecture']='arm64'
            elif kind=='projection':bad['daemon']['projection']['info']['NCPU']+=1
            elif kind=='socket_owner':bad['daemon']['socket']['uid']+=1
            elif kind=='socket_path':bad['daemon']['socket']['path']='/foreign/daemon.sock'
            else:bad['binding']['challenge']='0'*32
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):pre.validate(bad,root=self.root,binding=BINDING,reader=read)
        for body in (b'{"secret":"PRIVATE_SENTINEL","secret":1}',b'{"secret":NaN}',b'PRIVATE_SENTINEL'):
            with self.assertRaises(p.ProtocolError) as raised:pre._json(body)
            self.assertNotIn('PRIVATE_SENTINEL',str(raised.exception))
    def test_old_policy_without_storage_cannot_enable_capture_or_validation(self):
        value,_,read=model(self.root);old=pre.policy.record();old.pop('storage')
        with patch.object(pre.policy,'record',return_value=old),self.assertRaises(p.ProtocolError):
            pre.validate(value,root=self.root,binding=BINDING,reader=read)


class DiskEffects(unittest.TestCase):
    def test_pending_allocation_is_reserved_before_spending_continuous_floor(self):
        root=pre.f.ROOT/'.tmp/w-0123456789abcdef';value,_,_=model(root)
        disk=value['storage']['filesystems'][0];floor=pre.STORAGE['continuous_minimum_free_bytes']
        disk.update(frsize=4096,bavail=(floor+4096)//4096,free_bytes=floor+4096)
        for size in (65536,True,-1):
            with self.subTest(size=size),self.assertRaises(p.ProtocolError):
                pre.validate_reservation(value['storage'],root=root,pending_bytes=size)
        self.assertIs(pre.validate_reservation(value['storage'],root=root,pending_bytes=4096),value['storage'])
        disk.update(bavail=(floor+65536)//4096,free_bytes=floor+65536)
        pre.validate_reservation(value['storage'],root=root,pending_bytes=65536)
    def test_nearest_ancestors_are_unlinked_checked_and_statvfs_once_per_actual_device(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as name:
            repo=Path(name).resolve();(repo/'.tmp').mkdir(mode=0o700);backup=repo/'backups/new/witness'
            root=repo/'.tmp/w-0123456789abcdef'
            with patch.object(pre.f,'ROOT',repo),patch.object(pre,'BACKUP_ROOT',backup),\
                 patch.object(pre.os,'fstatvfs',return_value=SimpleNamespace(f_bavail=4*1024**2,f_frsize=4096)) as observed:
                value=pre.observe_disks(root)
            self.assertEqual(observed.call_count,1);self.assertEqual(len(value['filesystems']),1)
            self.assertEqual([row['ancestor'] for row in value['roots']],[str(root.parent),str(repo)])
            (repo/'backups').symlink_to(repo/'.tmp')
            with patch.object(pre.f,'ROOT',repo),patch.object(pre,'BACKUP_ROOT',backup),self.assertRaises(p.ProtocolError):pre.observe_disks(root)
    def test_daemon_raw_method_has_two_fixed_readonly_targets_and_no_unknown_requests(self):
        value,raw,_=model(pre.f.ROOT/'.tmp/w-0123456789abcdef');bodies=iter(raw.values());targets=[]
        instance=object.__new__(daemon.Daemon);instance.deadline=10**12*1.0
        class Connection:
            def __enter__(self):return self
            def __exit__(self,*_):pass
        def exchange(connected,method,target,body,seconds):
            self.assertEqual(method,'GET');self.assertIsNone(body);targets.append(target)
            return SimpleNamespace(status=200,body=next(bodies))
        with patch.object(instance,'open_verified',return_value=Connection()),patch.object(instance,'_exchange',side_effect=exchange):
            version,info=instance.preflight_raw()
        self.assertEqual((version,info),tuple(raw.values()))
        self.assertEqual(targets,['/v'+pre.f.SDK_API_MAX+'/version','/v'+pre.f.SDK_API_MAX+'/info'])
        with self.assertRaises(p.ProtocolError):daemon.request_shape('GET','/v'+pre.f.SDK_API_MAX+'/info?credentials=1',None,200)


if __name__=='__main__':unittest.main(verbosity=2)
