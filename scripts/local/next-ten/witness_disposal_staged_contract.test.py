"""Pure schema examples only; dictionaries never represent live authority."""
from copy import deepcopy
import unittest
from unittest.mock import patch
import witness_protocol as p
import witness_profile as f
import witness_disposal_policy as policy
import witness_disposal_staged_contract as c


def examples():
    source=dict(revision='a'*40,tree_sha256='b'*64,committed=True,revision_role='exact-committed-source')
    binding=dict(version=1,attempt_id='c'*32,challenge='d'*32,source=source,
      **{key:'e'*64 for key in ('profile_sha256','manifest_sha256','installed_identity_sha256','protected_inventory_sha256')})
    ref=lambda name:{'path':'/synthetic/'+name,'sha256':'f'*64}
    expected=dict(binding=binding,source=source,parent_publication=ref('published'),checkpoint=ref('checkpoint'),
      resources=dict(project=f.PROJECT,db_container='1'*64,network='2'*64,volume=f.VOLUME,jobs=['3'*64,'4'*64]),policy_sha256=policy.POLICY_SHA256)
    work_expected=dict(binding=binding,epoch='prefixture',policy_sha256=policy.POLICY_SHA256,
      workdir='/synthetic/work',destination='/synthetic/archive/'+binding['attempt_id'])
    work=dict(version=1,kind='next-ten-staged-work-inventory',**work_expected,
      inventory=[dict(path='a/file',sha256='5'*64,device=1,inode=2,mode=0o600)])
    intent=dict(version=3,kind='next-ten-staged-disposal',status='INCOMPLETE',started_at='2026-10-15T01:00:00+00:00',
      **expected,restore_tested=False,work_inventory=ref('work-inventory.json'))
    complete=dict(intent,status='COMPLETE',completed_at='2026-10-15T01:01:00+00:00',actions=[{}, {}, {}],
      backup_manifest=ref('backup-manifest.json'),workdir_archive=work_expected['destination'])
    manifest=dict(version=3,kind='stopped-witness-full-byte-backup',captures=[dict(archive='/synthetic/body'+str(n),sha256='6'*64,bytes=1,complete=True) for n in range(9)],inventories=[{} for _ in range(5)],
      coverage={},rootfs_changes=[],log_integrity={},limits={},restore_tested=False,
      host_backup_custody='existing-authorized-host-custody',exclusion_claim=False,external_daemon_exclusion_atomic=False,
      work_inventory=intent['work_inventory'])
    return expected,work_expected,work,intent,complete,manifest


class Contract(unittest.TestCase):
    def setUp(self):self.expected,self.we,self.work,self.intent,self.complete,self.manifest=examples()
    def test_both_epochs_canonical_defensive_sidecar(self):
        for epoch in ('prefixture','ready'):
            work=deepcopy(self.work);work['epoch']=epoch;expected=dict(self.we,epoch=epoch)
            self.assertEqual(c.encode_work(work,**expected),p.canonical(work))
            checked=c.validate_work(work,**expected);checked['inventory'].clear();self.assertTrue(work['inventory'])
    def test_exact_all_missing_and_extra_work_keys(self):
        for key in self.work:
            bad=deepcopy(self.work);del bad[key]
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):c.validate_work(bad,**self.we)
        with self.assertRaises(p.ProtocolError):c.validate_work(dict(self.work,extra=True),**self.we)
    def test_boolean_float_versions_rows_and_duplicate_or_unsorted_names_refuse(self):
        for version in (True,1.,2):
            with self.assertRaises(p.ProtocolError):c.validate_work(dict(self.work,version=version),**self.we)
        for field in ('device','inode','mode'):
            for value in (True,1.,-1):
                bad=deepcopy(self.work);bad['inventory'][0][field]=value
                with self.subTest(field=field,value=value),self.assertRaises(p.ProtocolError):c.validate_work(bad,**self.we)
        for names in (('a','a'),('z','a'),('../x',),('/absolute',),('a//b',),('bad\udcff',)):
            bad=deepcopy(self.work);bad['inventory']=[dict(bad['inventory'][0],path=name) for name in names]
            with self.subTest(names=names),self.assertRaises(p.ProtocolError):c.validate_work(bad,**self.we)
    def test_oversize_before_final_canonical_allocation_no_truncation(self):
        bad=deepcopy(self.work);bad['inventory']=[dict(self.work['inventory'][0],path=f'{n:04d}/'+'x'*4000) for n in range(600)]
        original=p.canonical;large=[]
        def canonical(value):
            if type(value) is dict and value.get('kind')=='next-ten-staged-work-inventory':large.append(value)
            return original(value)
        with patch.object(p,'canonical',side_effect=canonical):
            with self.assertRaisesRegex(p.ProtocolError,'LIMIT'):c.encode_work(bad,**self.we)
        self.assertEqual(large,[]);self.assertEqual(len(bad['inventory']),600)
    def test_independent_binding_epoch_policy_and_paths_required(self):
        for key,value in (('epoch','ready'),('policy_sha256','0'*64),('workdir','/foreign'),('destination','/foreign')):
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):c.validate_work(dict(self.work,**{key:value}),**self.we)
        bad=deepcopy(self.work);bad['binding']['challenge']='0'*32
        with self.assertRaises(p.ProtocolError):c.validate_work(bad,**self.we)
    def test_strict_intent_complete_and_manifest(self):
        self.assertEqual(c.validate_intent(self.intent,**self.expected),self.intent)
        self.assertEqual(c.validate_complete(self.complete,destination=self.we['destination'],**self.expected),self.complete)
        self.assertEqual(c.validate_manifest(self.manifest,work_ref=self.intent['work_inventory']),self.manifest)
    def test_old_versions_wrong_kinds_missing_and_extra_refuse_every_record(self):
        for value,validator in ((self.intent,lambda v:c.validate_intent(v,**self.expected)),
          (self.complete,lambda v:c.validate_complete(v,destination=self.we['destination'],**self.expected)),
          (self.manifest,lambda v:c.validate_manifest(v,work_ref=self.intent['work_inventory']))):
            for key in value:
                bad=deepcopy(value);del bad[key]
                with self.subTest(kind=value['kind'],missing=key),self.assertRaises(p.ProtocolError):validator(bad)
            for changes in ({'version':2},{'version':True},{'kind':'foreign'},{'unexpected':1}):
                with self.subTest(changes=changes),self.assertRaises(p.ProtocolError):validator(dict(value,**changes))
    def test_complete_foreign_refs_resources_time_and_manifest_refuse(self):
        for key,value in (('status','PRESERVED'),('workdir_archive','/foreign'),('restore_tested',True),
          ('parent_publication',{'path':'/foreign','sha256':'1'*64}),('policy_sha256','0'*64),
          ('completed_at','2026-10-14T00:00:00+00:00')):
            with self.subTest(key=key),self.assertRaises(p.ProtocolError):c.validate_complete(dict(self.complete,**{key:value}),destination=self.we['destination'],**self.expected)
        bad=deepcopy(self.manifest);bad['work_inventory']['sha256']='0'*64
        with self.assertRaises(p.ProtocolError):c.validate_manifest(bad,work_ref=self.intent['work_inventory'])
    def test_exact_finite_leaf_sets_and_no_failure_pending_names(self):
        self.assertEqual(len(c.leaves('CAPTURE')),2);self.assertEqual(len(c.leaves('READY')),21)
        self.assertEqual([len(c.leaves('DELETING',deleted=n)) for n in range(4)],[21,24,27,30])
        complete=c.leaves('COMPLETE');self.assertEqual(len(complete),32)
        self.assertFalse(complete&{'incomplete.json','preserved.json','.manifest-x.pending'})
        for value in (True,4,-1):
            with self.assertRaises(p.ProtocolError):c.leaves('DELETING',deleted=value)


if __name__=='__main__':unittest.main()
