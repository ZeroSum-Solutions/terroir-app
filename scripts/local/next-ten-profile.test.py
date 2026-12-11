#!/usr/bin/env python3
import importlib.util
import os
import fcntl
import json
import time
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('profile', Path(__file__).with_name('next-ten-profile.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class SourceGuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        shutil.copytree(p.SOURCE, self.root / 'supabase/next-ten-20261014')
        shutil.copytree(p.ROOT / 'supabase/migrations', self.root / 'supabase/migrations')
        self.env = patch.dict(os.environ, {'PATH': '/usr/bin'}, clear=True)
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def test_exact_foundation_accepts(self):
        self.assertEqual(len(p.validate(self.root)[1]['files']), 123)

    def test_config_host_and_seed_drift_rejected(self):
        target = self.root / 'supabase/next-ten-20261014/config.toml'
        target.write_text(target.read_text().replace('sql_paths = []', 'sql_paths = ["seed.sql"]'))
        with self.assertRaisesRegex(ValueError, 'profile drift'):
            p.validate(self.root)

    def test_manifest_byte_drift_rejected(self):
        target = self.root / 'supabase/next-ten-20261014/migration-manifest.json'
        target.write_text(target.read_text() + ' ')
        with self.assertRaisesRegex(ValueError, 'manifest byte drift'):
            p.validate(self.root)

    def test_sql_tampering_rejected(self):
        target = self.root / 'supabase/migrations/0151_pilot_scope_identity.sql'
        target.write_text(target.read_text() + '\n-- modified\n')
        with self.assertRaisesRegex(ValueError, 'migration byte drift'):
            p.validate(self.root)

    def test_new_migration_is_not_part_of_foundation_manifest(self):
        (self.root / 'supabase/migrations/9999_unreviewed.sql').write_text('select 1;')
        self.assertNotIn('9999_unreviewed.sql', [x['path'] for x in p.validate(self.root)[1]['files']])

    def test_migration_link_rejected(self):
        target = self.root / 'supabase/migrations/0151_pilot_scope_identity.sql'
        target.unlink()
        target.symlink_to(p.ROOT / 'supabase/migrations/0151_pilot_scope_identity.sql')
        with self.assertRaisesRegex(ValueError, 'linked or nonregular'):
            p.validate(self.root)

    def test_provider_environment_rejected(self):
        os.environ['OPENROUTER_API_KEY'] = 'synthetic-do-not-forward'
        with self.assertRaisesRegex(ValueError, 'environment'):
            p.validate(self.root)

    def test_normalized_ci_only(self):
        for value in ['', '1']:
            with patch.dict(os.environ, {'CI': value}):
                self.assertEqual(len(p.validate(self.root)[1]['files']), 123)
        for value in ['true', 'false', '0', 'yes', ' 1', '1\n']:
            with patch.dict(os.environ, {'CI': value}):
                with self.assertRaisesRegex(ValueError, 'environment'):
                    p.validate(self.root)

    def test_only_fixed_outer_launcher_locale_is_admitted(self):
        with patch.dict(os.environ, {'LC_ALL':'en_US.UTF-8'}):p.environment()
        for value in ('C','arbitrary','en_US.UTF-8\n'):
            with patch.dict(os.environ, {'LC_ALL':value}),self.assertRaisesRegex(ValueError,'environment'):
                p.environment()

    def test_exact_target_and_config_are_new(self):
        self.assertEqual(p.PROJECT, 'terroir-next-ten-20261014')
        self.assertEqual(p.NETWORK, p.PROJECT + '-loopback')
        self.assertEqual(p.PORTS, (3130, 58620, 58621, 58622, 58623, 58624, 58627, 58628, 58629))
        config = p.validate(self.root)[0].decode()
        self.assertIn('http://127.0.0.1:3130', config)
        self.assertNotIn('5852', config)
        self.assertNotIn('3120', config)

    def test_dotenv_and_linked_source_directory_rejected(self):
        target = self.root / '.env.local'
        target.write_text('SYNTHETIC=1')
        with self.assertRaisesRegex(ValueError, 'dotenv'):
            p.validate(self.root)
        target.unlink()
        source = self.root / 'supabase/next-ten-20261014'
        source.rename(source.with_name('saved'))
        source.symlink_to(source.with_name('saved'), target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'linked source'):
            p.validate(self.root)

    def test_materialized_profile_drift_is_rejected(self):
        result = p.validate(self.root)
        work = self.root / '.tmp/next-ten-20261014'
        with patch.object(p, 'ROOT', self.root), patch.object(p, 'WORK', work), patch.object(p, 'validate', return_value=result):
            p.materialize()
            p.materialized()
            with self.assertRaisesRegex(ValueError, 'existing target'):
                p.materialize()
            (work / 'supabase/config.toml').write_text('changed')
            with self.assertRaisesRegex(ValueError, 'config drift'):
                p.materialized()

    def test_quarantine_blocks_every_controller_preview_and_witness_lease(self):
        temporary=self.root/'.tmp';temporary.mkdir(mode=0o700)
        latch=temporary/'next-ten-witness-quarantine.json'
        quarantine=p.quarantine_module()
        with patch.object(p,'ROOT',self.root),patch.object(quarantine,'ROOT',self.root),patch.object(p,'quarantine_module',return_value=quarantine):
            for name in ('controller','preview','witness'):
                with p.lease(name):pass
            latch.write_bytes(b'{}');latch.chmod(0o600)
            for name in ('controller','preview','witness'):
                with self.subTest(name=name),self.assertRaises(ValueError):
                    with p.lease(name):self.fail('quarantine yielded a lease')

    def test_private_state_and_linked_lock_fail_closed(self):
        state = self.root / 'state.json'
        state.write_text('{}')
        state.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'nonprivate'):
            p.private(state)
        state.chmod(0o600)
        self.assertEqual(p.private(state), b'{}')
        temporary = self.root / '.tmp'
        temporary.mkdir()
        (temporary / 'next-ten-20261014-controller.lock').symlink_to(state)
        with patch.object(p, 'ROOT', self.root):
            with self.assertRaises(OSError):
                with p.lease('controller'):
                    self.fail('Linked lock acquired')


class PreviewCustodyTests(unittest.TestCase):
    def fixture(self,root,*,expired=False):
        work=root/'.tmp';work.mkdir();attempt='w-'+'a'*16
        folder=work/attempt;folder.mkdir(mode=0o700)
        admission=b'SOURCE_ONLY_ADMISSION';(folder/'admission.json').write_bytes(admission)
        (folder/'admission.json').chmod(0o600)
        started=time.monotonic()-(700 if expired else 1)
        value={'version':1,'status':'LIVE','project':p.PROJECT,'app':p.APP,'attempt':attempt,
            'admission_sha256':p.digest(admission),'started_ns':time.time_ns(),'expires_ns':time.time_ns()+600*1000000000,
            'started_monotonic':started,'expires_monotonic':started+600}
        launch=json.dumps(value).encode();(folder/'launch.json').write_bytes(launch);(folder/'launch.json').chmod(0o600)
        value['launch_sha256']=p.digest(launch)
        path=work/'next-ten-preview-custody.json';path.write_text(json.dumps(value));path.chmod(0o600)
        return path

    def test_live_exclusive_owner_allows_then_simulated_hard_crash_denies(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();path=self.fixture(root)
            fd=os.open(path,os.O_RDWR);os.set_inheritable(fd,False);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            try:
                with patch.object(p,'ROOT',root):p.preview_custody()
                self.assertFalse(os.get_inheritable(fd))
            finally:os.close(fd)
            with patch.object(p,'ROOT',root),self.assertRaisesRegex(ValueError,'supervisor absent'):
                p.preview_custody()

    def test_exclusive_owner_cannot_extend_expired_or_malformed_custody(self):
        for expired in (True,False):
            with tempfile.TemporaryDirectory() as directory:
                root=Path(directory).resolve();path=self.fixture(root,expired=expired)
                if not expired:path.write_text('{}')
                fd=os.open(path,os.O_RDWR);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
                try:
                    with patch.object(p,'ROOT',root),self.assertRaises(ValueError):p.preview_custody()
                finally:os.close(fd)

    def test_nonprivate_or_replaced_inode_refuses(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory).resolve();path=self.fixture(root);path.chmod(0o644)
            with patch.object(p,'ROOT',root),self.assertRaises(ValueError):p.preview_custody()
            path.chmod(0o600);fd=os.open(path,os.O_RDWR);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            original_flock=fcntl.flock
            def replace_before_check(other,operation):
                moved=path.with_suffix('.replacement');moved.write_bytes(path.read_bytes());moved.chmod(0o600);os.replace(moved,path)
                return original_flock(other,operation)
            try:
                with patch.object(p,'ROOT',root),patch.object(p.fcntl,'flock',side_effect=replace_before_check),self.assertRaises(ValueError):
                    p.preview_custody()
            finally:os.close(fd)


if __name__ == '__main__':
    unittest.main()
