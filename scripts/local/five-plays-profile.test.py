#!/usr/bin/env python3
import importlib.util
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('profile', Path(__file__).with_name('five-plays-profile.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class SourceGuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        shutil.copytree(p.SOURCE, self.root / 'supabase/five-plays-a3')
        shutil.copytree(p.ROOT / 'supabase/migrations', self.root / 'supabase/migrations')
        self.env = patch.dict(os.environ, {'PATH': '/usr/bin'}, clear=True)
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def test_exact_foundation_accepts(self):
        self.assertEqual(len(p.validate(self.root)[1]['files']), 123)

    def test_config_host_and_seed_drift_rejected(self):
        target = self.root / 'supabase/five-plays-a3/config.toml'
        target.write_text(target.read_text().replace('sql_paths = []', 'sql_paths = ["seed.sql"]'))
        with self.assertRaisesRegex(ValueError, 'profile drift'):
            p.validate(self.root)

    def test_manifest_byte_drift_rejected(self):
        target = self.root / 'supabase/five-plays-a3/migration-manifest.json'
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


if __name__ == '__main__':
    unittest.main()
