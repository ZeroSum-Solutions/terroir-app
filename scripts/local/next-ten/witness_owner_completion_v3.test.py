"""Actual strict completion leaf; no Parent, CompletedDisposal or Owner mint."""
from copy import deepcopy
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import witness_disposal as disposal
import witness_disposal_policy as policy
import witness_owner_publication as publication
import witness_owner_terminal_test_data as data

p=publication.p


class CompletionLeaf(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        base=Path(self.temp.name).resolve();self.folder=base/'backups';self.folder.mkdir(mode=0o700)
        self.archives=base/'archives';self.archives.mkdir(mode=0o700)
        f=data.fixture();binding=f['before']['binding'];attempt=binding['attempt_id']
        self.folder=self.folder/attempt;self.folder.mkdir(mode=0o700)
        self.destination=self.archives/attempt
        self.parent=SimpleNamespace(binding=binding,expected_source=f['before']['expected_source'],
            published_ref=f['published_ref'],checkpoint_ref=f['checkpoint_ref'],checkpoint=f['checkpoint'],
            disposal_deadline=time.monotonic()+30.)
        self.outcome=dict(version=3,kind='next-ten-staged-disposal',status='COMPLETE',
            started_at='2026-10-16T00:00:00Z',completed_at='2026-10-16T00:00:01Z',
            source=self.parent.expected_source,binding=binding,parent_publication=self.parent.published_ref,
            checkpoint=self.parent.checkpoint_ref,resources=self.parent.checkpoint['resources'],
            policy_sha256=policy.POLICY_SHA256,restore_tested=False,actions=[{}, {}, {}],
            backup_manifest=dict(path=str(self.folder/'backup-manifest.json'),sha256='a'*64),
            work_inventory=dict(path=str(self.folder/'work-inventory.json'),sha256='b'*64),
            workdir_archive=str(self.destination))
        self.session=SimpleNamespace(folder=self.folder,destination=self.destination,outcome=self.outcome,
            work_ref=deepcopy(self.outcome['work_inventory']),manifest=deepcopy(self.outcome['backup_manifest']))
        self.backups=patch.object(disposal,'BACKUPS',self.folder.parent);self.backups.start();self.addCleanup(self.backups.stop)
        self.work=patch.object(disposal,'WORK_ARCHIVES',self.archives);self.work.start();self.addCleanup(self.work.stop)
        self.save()
    def save(self):
        raw=p.canonical(self.outcome);path=self.folder/'complete.json'
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
        with os.fdopen(fd,'wb') as output:output.write(raw)
        self.session.completed_ref=dict(path=str(path),sha256=p.digest(raw))
    def test_exact_v3_fixed_leaf_is_read_and_defensive(self):
        value=publication._completed_record(self.parent,self.session)
        self.assertEqual(value,self.outcome);value['actions'].append({})
        self.assertEqual(len(self.outcome['actions']),3)
    def test_v2_wrong_policy_and_resealed_foreign_joins_refuse_before_read(self):
        for key,value in (('version',2),('policy_sha256','0'*64),('checkpoint',{'path':'/foreign','sha256':'c'*64}),
            ('workdir_archive','/foreign'),('extra',True)):
            old=deepcopy(self.outcome);self.outcome[key]=value;self.save()
            with self.subTest(key=key),patch.object(p,'read_ref',side_effect=AssertionError('NO_BAD_JOIN_READ')),\
              self.assertRaises(p.ProtocolError):publication._completed_record(self.parent,self.session)
            self.outcome.clear();self.outcome.update(old)
        self.save()
    def test_same_hash_foreign_work_manifest_and_complete_paths_refuse(self):
        for kind in ('work_inventory','backup_manifest','completion'):
            old=deepcopy(self.outcome);saved=deepcopy(self.session.completed_ref)
            if kind=='completion':self.session.completed_ref['path']=str(self.folder/'foreign.json')
            else:
                self.outcome[kind]['path']=str(self.folder/'foreign.json')
                if kind=='work_inventory':self.session.work_ref=deepcopy(self.outcome[kind])
                else:self.session.manifest=deepcopy(self.outcome[kind])
                self.save()
            with self.subTest(kind=kind),self.assertRaises(p.ProtocolError):
                publication._completed_record(self.parent,self.session)
            self.outcome.clear();self.outcome.update(old);self.session.completed_ref=saved
            self.session.work_ref=deepcopy(old['work_inventory']);self.session.manifest=deepcopy(old['backup_manifest'])
        self.save()
    def test_actual_tamper_and_expired_leaf_return_no_record(self):
        (self.folder/'complete.json').write_bytes(b'not-the-authenticated-completion')
        with self.assertRaises(p.ProtocolError):publication._completed_record(self.parent,self.session)
        self.parent.disposal_deadline=time.monotonic()-1.
        with patch.object(p.os,'open',side_effect=AssertionError('NO_EXPIRED_OPEN')),self.assertRaises(p.ProtocolError):
            publication._completed_record(self.parent,self.session)
    def test_old_parent_without_owner_runtime_refuses_explicitly_before_io(self):
        for parent in (SimpleNamespace(_owner_runtime=None),SimpleNamespace(),{}):
            with self.subTest(parent=parent),patch.object(p.os,'open',side_effect=AssertionError('NO_OLD_PARENT_IO')),\
              self.assertRaises(p.ProtocolError) as error:publication.deadline(parent)
            self.assertEqual(error.exception.code,'UNSUPPORTED')


if __name__=='__main__':unittest.main(verbosity=2)
