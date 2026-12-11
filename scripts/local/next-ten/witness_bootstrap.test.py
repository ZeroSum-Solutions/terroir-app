"""Source staging and durable fake gateway evidence; no sockets or daemon."""
from copy import deepcopy
from pathlib import Path
import runpy
import tempfile
import time
import unittest
from unittest.mock import patch
import witness_bootstrap as b
import witness_protocol as p
import witness_profile as f
import witness_egress as e
from witness_test_fixtures import BINDING

REPO=Path(__file__).parents[3]
HELPERS=runpy.run_path(str(Path(__file__).with_name('witness_docker.test.py')))


class Bootstrap(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/private/tmp');self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name).resolve();(self.base/'.tmp').mkdir(mode=0o700)
        self.root=self.base/'.tmp/w-0123456789abcdef';self.root.mkdir(mode=0o700)
        self.work=self.base/'staged';self.binding=deepcopy(BINDING)
        self.binding.update(profile_sha256=p.digest(p.canonical(f.fixed_profile().record())),manifest_sha256=f.MANIFEST_SHA256)
        self.patch=patch.object(f,'ROOT',self.base);self.patch.start();self.addCleanup(self.patch.stop)
        self.workpatch=patch.object(f,'WORKDIR',self.work);self.workpatch.start();self.addCleanup(self.workpatch.stop)
        p.write_new(self.root,'native-egress',e.policy(self.root))
        allowed=set((*f.SOURCE_FILES,*f.FOUNDATION_PATHS))
        allowed.update('supabase/migrations/'+name for name in f.CANONICAL+f.EXTENSIONS)
        allowed.update('supabase/migrations/down/'+name.removesuffix('.sql')+'.down.sql' for name in f.CANONICAL+f.EXTENSIONS)
        def read(name):
            self.assertIn(name,allowed);return (REPO/name).read_bytes()
        self.read=read

    def stage(self,reader=None):
        return b.stage(root=self.root,binding=self.binding,reader=reader or self.read,attempt_started_ns=time.time_ns())

    def test_stages_only_exact123_and_truthful_empty_cache(self):
        value=self.stage();self.assertEqual(len(value['foundation']),123)
        files=sorted(str(path.relative_to(self.work)) for path in self.work.rglob('*') if path.is_file())
        self.assertEqual(len(files),125);self.assertNotIn('supabase/seed.sql',files)
        for path in self.work.rglob('*'):
            self.assertEqual(path.stat().st_mode&0o777,0o600 if path.is_file() else 0o700)
        self.assertEqual((self.work/f.UPDATE_CACHE).read_bytes(),b'')
        self.assertFalse(any('0152_' in name for name in files))

    def test_existing_work_never_overwritten(self):
        self.work.mkdir();marker=self.work/'original';marker.write_bytes(b'kept')
        with self.assertRaises(p.ProtocolError):self.stage()
        self.assertEqual(marker.read_bytes(),b'kept')

    def test_dirty_home_and_changed_foundation_refuse_before_work_creation(self):
        (self.root/'home').mkdir(mode=0o700);(self.root/'home'/'provider.json').write_text('synthetic')
        with self.assertRaises(p.ProtocolError):self.stage()
        self.assertFalse(self.work.exists())
        (self.root/'home'/'provider.json').unlink()
        def changed(name):return b'changed' if name==f.FOUNDATION_PATHS[0] else self.read(name)
        with self.assertRaises(p.ProtocolError):self.stage(changed)
        self.assertFalse(self.work.exists())

    def test_missing_parent_policy_refuses_and_preserves_staged_failure(self):
        (self.root/p.ARTIFACT_NAMES['native-egress']).unlink()
        with self.assertRaises(p.ProtocolError):self.stage()
        self.assertTrue(self.work.exists())

    def test_actual_staged_bytes_copies_are_distinct_and_changed_file_refuses(self):
        value=self.stage()
        before=b.staged_capture(root=self.root,foundation=value['foundation'],side='before')
        after=b.staged_capture(root=self.root,foundation=value['foundation'],side='after')
        self.assertEqual(len(before),123);self.assertEqual(len(after),123)
        self.assertEqual([v['sha256'] for v in before],[v['sha256'] for v in after])
        self.assertTrue(all(a['path']!=z['path'] for a,z in zip(before,after)))
        for item,ref in zip(value['foundation'],before):self.assertEqual(p.read_ref(ref,root=self.root,limit=p.MAX_BYTES),self.read(item['path']))

    def test_staged_mutation_and_symlink_cannot_become_retained_source(self):
        value=self.stage();path=self.work/'supabase/migrations'/Path(value['foundation'][0]['path']).name
        path.write_bytes(b'changed')
        with self.assertRaises(p.ProtocolError):b.staged_capture(root=self.root,foundation=value['foundation'],side='before')
        self.assertFalse((self.root/p.ARTIFACT_NAMES['staged:before:1']).exists())
        path.unlink();path.symlink_to(self.root/'native-network.sb')
        with self.assertRaises(p.ProtocolError):b.staged_capture(root=self.root,foundation=value['foundation'],side='after')

    def harness(self):return HELPERS['Harness']().prepare().add('db').add('storage').finish('storage').add('auth').finish('auth')

    def retained(self):
        h=self.harness();r=b.Retainer(root=self.root,binding=BINDING);body=b'\x01\0\0\0\0\0\0\x02ok'
        for event in h.state.events:
            r(event,body if event['endpoint_id']=='logs' else None)
            self.assertEqual(p.decode(p.read_ref(r.references[event['seq']],root=self.root,limit=p.MAX_BYTES),'GatewayEvent'),event)
            if event['endpoint_id']=='logs':
                role=event['observation']['facts']['role']
                self.assertEqual(p.read_ref(r.logs[role],root=self.root,limit=p.MAX_BYTES),body)
        return h,r

    def test_logs_exit_and_every_event_durable_before_delete_and_final_envelope(self):
        h,r=self.retained();body=b'\x01\0\0\0\0\0\0\x02ok'
        result=dict(failed=False,events=h.state.events,ledger=HELPERS['d'].ledger(h.state),logs={HELPERS['IDS'][role]:body for role in ('storage','auth')})
        ids,gateway,jobs=r.finish(result,protected=frozenset({'0'*64,'original'}))
        self.assertEqual(len(jobs),2);self.assertEqual(ids['db_container'],HELPERS['IDS']['db'])
        self.assertFalse((self.root/p.ARTIFACT_NAMES['resources']).exists())
        import json
        envelope=json.loads(p.read_ref(gateway,root=self.root,limit=p.MAX_BYTES))
        self.assertEqual(envelope['ledger_sha256'],r.digest());self.assertEqual(len(envelope['events']),len(h.state.events))

    def test_wrong_sequence_or_log_digest_cannot_release_response(self):
        h=self.harness();r=b.Retainer(root=self.root,binding=BINDING)
        with self.assertRaises(p.ProtocolError):r(h.state.events[1],None)
        self.assertEqual(r.events,[])
        for event in h.state.events:
            if event['endpoint_id']=='logs':
                with self.assertRaises(p.ProtocolError):r(event,b'changed')
                self.assertNotIn(event['seq'],r.references);break
            r(event,None)

    def test_failed_gateway_cannot_publish_jobs_or_resources(self):
        _h,r=self.retained()
        with self.assertRaises(p.ProtocolError):r.finish(dict(failed=True,events=r.events,ledger=b'',logs={}),protected=frozenset())
        self.assertFalse((self.root/p.ARTIFACT_NAMES['gateway']).exists())


if __name__=='__main__':unittest.main()
