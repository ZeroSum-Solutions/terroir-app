"""Real fixed-file historical joins with modeled upstream Source attestations.

No live Owner, upstream Before admission, archive proof or fresh IO is claimed.
"""
from copy import deepcopy
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_owner_graph as graph
import witness_owner_terminal_test_data as data
import witness_parent_store as store
import witness_protocol as p


class HistoricalGraph(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(temp.cleanup)
        self.repo=Path(temp.name).resolve();(self.repo/'.tmp').mkdir(mode=0o700)
        self.patch=patch.object(store.f,'ROOT',self.repo);self.patch.start();self.addCleanup(self.patch.stop)
        self.backup=self.repo/'backups';self.backup.mkdir(mode=0o700)
        self.other=patch.object(graph.preflight,'BACKUP_ROOT',self.backup);self.other.start();self.addCleanup(self.other.stop)
        self.f=data.fixture();f=self.f;policy=graph.policy.POLICY_SHA256
        f['expected_policy_sha256']=policy;f['before']['disposal_policy_sha256']=policy;f['launch_value']['policy_sha256']=policy
        for key in ('anchor','disposal_commit','owner_exit','observation','clearance'):f[key]['policy_sha256']=policy
        data.rebind(f);self.root=f['root'];self.base=store.directory(self.root,create=True)
        folder=self.backup/f['before']['binding']['attempt_id'];folder.mkdir(mode=0o700);self.folder=folder
        destination=self.repo/'.tmp/next-ten-witness-archives'/f['before']['binding']['attempt_id']
        work=dict(version=1,kind='next-ten-staged-work-inventory',binding=f['before']['binding'],epoch='prefixture',
            policy_sha256=policy,workdir=str(graph.f.WORKDIR),destination=str(destination),inventory=[])
        self.work_ref=self.backup_file('work-inventory.json',work)
        captures=[dict(archive=str(folder/name),sha256='e'*64,bytes=1,complete=True)
            for name in graph.staged.CAPTURE_NAMES]
        manifest=dict(version=3,kind='stopped-witness-full-byte-backup',captures=captures,
            inventories=[{} for _ in range(5)],coverage={},rootfs_changes=[],log_integrity={},limits={},
            restore_tested=False,host_backup_custody='existing-authorized-host-custody',exclusion_claim=False,
            external_daemon_exclusion_atomic=False,work_inventory=self.work_ref)
        manifest_ref=self.backup_file('backup-manifest.json',manifest)
        complete=dict(version=3,kind='next-ten-staged-disposal',status='COMPLETE',
            started_at='2026-10-16T00:03:30Z',completed_at='2026-10-16T00:04:30Z',
            source=f['before']['expected_source'],binding=f['before']['binding'],parent_publication=f['published_ref'],
            checkpoint=f['checkpoint_ref'],resources=f['checkpoint']['resources'],policy_sha256=policy,
            restore_tested=False,work_inventory=self.work_ref,backup_manifest=manifest_ref,
            workdir_archive=str(destination),actions=[{}, {}, {}])
        complete_ref=self.backup_file('complete.json',complete)
        f['expected_completion']=complete_ref;f['expected_backup_manifest']=manifest_ref
        for key in ('disposal_commit','observation'):
            f[key]['completion']=complete_ref;f[key]['backup_manifest']=manifest_ref
        notice=dict(version=2,kind='next-ten-owner-publication-notice-v2',root=str(self.root),epoch='prefixture',
            nonce=f['before']['owner_nonce'],before=f['before_ref'],published=f['published_ref'],publication_anchor=f['anchor_ref'])
        ack={k:('next-ten-owner-publication-accepted-v2' if k=='kind' else notice[k])
            for k in ('version','kind','root','epoch','nonce','publication_anchor')}
        for key in ('disposal_commit','owner_exit'):
            f[key]['notice_sha256']=p.digest(p.canonical(notice));f[key]['ack_sha256']=p.digest(p.canonical(ack))
        data.rebind(f);self.save()
    def backup_file(self,name,value):
        raw=p.canonical(value);path=self.folder/name
        with path.open('wb') as output:output.write(raw)
        path.chmod(0o600);return dict(path=str(path),sha256=p.digest(raw))
    def save(self):
        for key,stage in (('checkpoint','checkpoint'),('anchor','publication-anchor'),('disposal_commit','disposal-commit'),
            ('owner_exit','owner-exit'),('observation','commit-observation'),('clearance','clearance')):
            path=store.paths(self.root)[1][stage]
            if path.exists():path.write_bytes(p.canonical(self.f[key]))
            else:store._write(path,p.canonical(self.f[key]),base=self.base)
    def load(self,deadline=None):
        return graph.load(**{key:self.f[key] for key in ('root','before','before_ref','published','published_ref','launch_value','launch_ref')},deadline=deadline)
    def test_fixed_complete_chain_returns_defensive_data_never_a_cap(self):
        value=self.load();self.assertEqual(value['clearance'],self.f['clearance'])
        self.assertEqual(value['completion_ref'],self.f['expected_completion'])
        value['clearance']['owner_nonce']='changed'
        self.assertNotEqual(value['clearance'],self.load()['clearance'])
        self.assertIs(type(value),dict)
    def test_missing_each_terminal_stage_refuses_not_adopted(self):
        for stage in ('publication-anchor','disposal-commit','owner-exit','commit-observation','clearance'):
            path=store.paths(self.root)[1][stage];raw=path.read_bytes();path.unlink()
            with self.subTest(stage=stage),self.assertRaises(p.ProtocolError):self.load()
            path.write_bytes(raw);path.chmod(0o600)
    def test_resealed_false_absence_wait_epoch_policy_and_late_cutoff_refuse(self):
        for key,field,value in (('owner_exit','group_absent',False),('owner_exit','reaped',False),
            ('owner_exit','actual_exit',1),('observation','epoch','ready'),('clearance','policy_sha256','0'*64),
            ('clearance','semantic_cutoff_ns',self.f['anchor']['deadline_ns'])):
            saved=deepcopy(self.f);self.f[key][field]=value;data.rebind(self.f);self.save()
            with self.subTest(field=field),self.assertRaises(p.ProtocolError):self.load()
            self.f=saved;self.save()
    def test_changed_marker_projection_breaks_authenticated_launch_binding(self):
        self.f['launch_value']['marker']['ino']+=1
        with self.assertRaises(p.ProtocolError):self.load()
    def test_body_hash_and_noncanonical_bytes_refuse(self):
        path=self.folder/'complete.json';saved=path.read_bytes();path.write_bytes(saved+b' ')
        with self.assertRaises(p.ProtocolError):self.load()
        path.write_bytes(saved)
        path=store.paths(self.root)[1]['clearance'];path.write_text(json.dumps(self.f['clearance']))
        with self.assertRaises(p.ProtocolError):self.load()
    def test_expiry_blocks_dispatch_and_next_stage_after_actual_read(self):
        with patch.object(p.os,'open',side_effect=AssertionError('NO_EXPIRED_OPEN')),self.assertRaises(p.ProtocolError):
            self.load(time.monotonic()-1.)
        clock=[599.9];reads=[];actual=store._raw
        def crossing(path,**kwargs):
            result=actual(path,**kwargs);reads.append(path);clock[0]=601.;return result
        with patch.object(store.time,'monotonic',side_effect=lambda:clock[0]),patch.object(store,'_raw',side_effect=crossing),\
          self.assertRaises(p.ProtocolError):self.load(600.)
        self.assertEqual(len(reads),1)


if __name__=='__main__':unittest.main(verbosity=2)
