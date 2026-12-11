#!/usr/bin/env python3
"""Pure fixed profile/source-reader tests. No engine/cache/runtime observation."""
import copy
from dataclasses import FrozenInstanceError
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

PATH = Path(__file__).with_name('witness_profile.py')
spec = importlib.util.spec_from_file_location('witness_profile_tested', PATH)
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
p = m.protocol()
ROOT = Path(__file__).parents[3]
SOURCE = {'revision': 'a' * 40, 'tree_sha256': 'b' * 64, 'committed': True, 'revision_role': 'exact-committed-source'}


def source_reader(name):
    # Source files only: no binary invocation, runtime/private artifacts or paths
    # from JSON. Production independently supplies its guarded committed reader.
    return (ROOT / name).read_bytes()


class Profile(unittest.TestCase):
    def test_fixed_immutable_target_pins_and_only_new_db_publication(self):
        fixed = m.fixed_profile(); record = fixed.record(); self.assertEqual(m.validate_profile(record), record)
        self.assertEqual(fixed.project, p.PROJECT); self.assertEqual(fixed.db_port, 58632)
        self.assertEqual(fixed.host_ip, '127.0.0.1'); self.assertEqual(fixed.reserved_ports, (58630, 58631, 58632))
        self.assertEqual(dict(fixed.network_options)['com.docker.network.bridge.host_binding_ipv4'], '127.0.0.1')
        self.assertEqual(m.native_argv(), (m.NATIVE, 'db', 'start', '--workdir', str(m.WORKDIR), '--network-id', m.NETWORK))
        self.assertTrue(fixed.native_build_modified); self.assertTrue(fixed.native_egress_guard_required)
        with self.assertRaises(FrozenInstanceError): fixed.db_port = 58622
        with self.assertRaises(FrozenInstanceError): fixed.images[0].image_id = 'wrong'
        record['images'][0]['image_id'] = 'wrong'; self.assertNotEqual(record, fixed.record())

    def test_profile_wrong_ports_foreign_ids_memory_bool_and_unknown_fields_refuse(self):
        for key, value in [('project', 'old-project'), ('db_port', 58622), ('host_ip', '0.0.0.0'), ('network_internal', False), ('db_memory', True), ('job_memory', 2147483648), ('native_build_modified', False), ('network', 'protected-network'), ('volume', 'foreign-volume'), ('extra', True), ('native', '/opt/homebrew/bin/supabase')]:
            with self.subTest(key=key), self.assertRaises(p.ProtocolError): m.validate_profile({**m.fixed_profile().record(), key: value})

    def test_observed_binaries_images_repo_digest_arch_and_cached_pin_changes_refuse(self):
        good = m.expected_pins(); self.assertEqual(m.validate_pins(good), good)
        for mode in ('native', 'wrapper', 'image', 'digest', 'reference', 'architecture', 'os', 'unknown'):
            bad = copy.deepcopy(good)
            if mode in ('native', 'wrapper'): bad['binaries'][mode]['sha256'] = '0' * 64
            elif mode == 'unknown': bad['images']['foreign'] = bad['images']['db']
            else: bad['images']['db'][{'image': 'image_id', 'digest': 'repo_digest', 'reference': 'reference', 'architecture': 'architecture', 'os': 'os'}[mode]] = 'unreviewed'
            with self.subTest(mode=mode), self.assertRaises(p.ProtocolError): m.validate_pins(bad)

    def test_clean_home_and_gateway_only_env_no_provider_vault_registry_or_docker_fallback(self):
        root = Path('/new-witness-attempt'); gateway = root / 'gateway.sock'
        env = m.clean_env(attempt_root=root, gateway=gateway, home_entries=())
        self.assertEqual(env['HOME'], str(root / 'home')); self.assertEqual(env['DOCKER_HOST'], 'unix://' + str(gateway))
        self.assertEqual(env['SUPABASE_TELEMETRY_DISABLED'], '1'); self.assertEqual(env['DO_NOT_TRACK'], '1')
        self.assertEqual(m.validate_env(env, attempt_root=root, gateway=gateway, home_entries=()), env)
        for key, value in [('HOME', '/Users/zero'), ('DOCKER_HOST', 'unix:///Users/zero/.orbstack/run/docker.sock'), ('SUPABASE_ACCESS_TOKEN', 'NEVER_READ'), ('ANTHROPIC_API_KEY', 'NEVER_READ'), ('SUPABASE_INTERNAL_IMAGE_REGISTRY', 'foreign'), ('VAULT_TOKEN', 'NEVER_READ')]:
            with self.subTest(key=key), self.assertRaises(p.ProtocolError): m.validate_env({**env, key: value}, attempt_root=root, gateway=gateway, home_entries=())
        for entries in (('.docker/config.json',), ('.supabase/access-token',), ('.config/zs-api-keys.env',)):
            with self.assertRaises(p.ProtocolError): m.clean_env(attempt_root=root, gateway=gateway, home_entries=entries)
        with self.assertRaises(p.ProtocolError): m.clean_env(attempt_root=root, gateway=Path('/foreign/gateway.sock'), home_entries=())
        with self.assertRaises(p.ProtocolError): m.clean_env(attempt_root=Path('/Users/zero/.claude/goal-state/terroir-next-ten-20261014'), gateway=Path('/Users/zero/.claude/goal-state/terroir-next-ten-20261014/gateway.sock'), home_entries=())

    def test_clean_env_rejects_double_slash_absolute_root_and_gateway(self):
        for root in (Path('//new-witness-attempt'), Path('//Users/zero/.claude/goal-state/terroir-next-ten-20261014')):
            with self.subTest(root=str(root)), self.assertRaises(p.ProtocolError):
                m.clean_env(attempt_root=root, gateway=root / 'gateway.sock', home_entries=())
        with self.assertRaises(p.ProtocolError):
            m.clean_env(attempt_root=Path('/new-witness-attempt'), gateway=Path('//new-witness-attempt/gateway.sock'), home_entries=())

    def test_resource_headroom_ports_and_existing_target_never_admit_reuse(self):
        m.validate_headroom(4 * 1024 ** 3); m.validate_ports({str(n): False for n in m.RESERVED_PORTS})
        for amount in (True, 1.5, 4 * 1024 ** 3 - 1):
            with self.assertRaises(p.ProtocolError): m.validate_headroom(amount)
        for mutation in ({'58632': True}, {'58632': 0}, {'58621': False}):
            with self.assertRaises(p.ProtocolError): m.validate_ports({**{str(n): False for n in m.RESERVED_PORTS}, **mutation})
        empty = {'workdir_exists': False, 'home_exists': False, 'containers': [], 'networks': [], 'volumes': []}; m.validate_target_inventory(empty)
        for key in empty:
            with self.assertRaises(p.ProtocolError): m.validate_target_inventory({**empty, key: True if key.endswith('exists') else ['existing']})

    def test_manifest_foundation123_12_5_down17_exact_source_and_config_hashes(self):
        bound = m.validate_source(SOURCE, reader=source_reader)
        self.assertEqual(len(bound['foundation']), 123); self.assertEqual(len(bound['canonical']), 12); self.assertEqual(len(bound['extensions']), 5); self.assertEqual(len(bound['downs']), 17)
        self.assertEqual(bound['foundation'][-1]['path'], 'supabase/migrations/0151_pilot_scope_identity.sql')
        self.assertTrue(all(item['path'][:25] != 'supabase/migrations/0152' for item in bound['foundation']))
        import tomllib
        config = tomllib.loads(source_reader(m.SOURCE_FILES[1]).decode())
        self.assertTrue(config['auth']['enabled']); self.assertTrue(config['storage']['enabled']); self.assertFalse(config['realtime']['enabled']); self.assertFalse(config['api']['enabled'])
        self.assertFalse(config['db']['seed']['enabled']); self.assertEqual(config['db']['seed']['sql_paths'], []); self.assertEqual(config['db']['migrations']['schema_paths'], [])
        self.assertEqual(config['auth']['additional_redirect_urls'], []); self.assertEqual(config['auth']['site_url'], 'http://127.0.0.1:58631')
        self.assertEqual(set(bound['source_files']), set(m.SOURCE_FILES))
        for name in (m.SOURCE_FILES[1], m.SOURCE_FILES[2], bound['foundation'][0]['path']):
            def changed(path): return source_reader(path) + (b'\n' if path == name else b'')
            with self.subTest(name=name), self.assertRaises(p.ProtocolError): m.validate_source(SOURCE, reader=changed)
        with self.assertRaises(p.ProtocolError): m.validate_source({**SOURCE, 'committed': False}, reader=source_reader)

    def test_staging_forbids_custom_roles_templates_vault_seed_and_manual_history(self):
        bound = m.validate_source(SOURCE, reader=source_reader)
        names = ['supabase/config.toml', m.UPDATE_CACHE, *('supabase/migrations/' + Path(item['path']).name for item in bound['foundation'])]
        m.validate_staged_inventory(names, foundation=bound['foundation'])
        for extra in ('supabase/roles.sql', 'supabase/seed.sql', 'supabase/templates/recovery.html', 'supabase/.env', 'supabase/vault.json', 'supabase/migrations/0152_scope_foundation.sql'):
            with self.subTest(extra=extra), self.assertRaises(p.ProtocolError): m.validate_staged_inventory([*names, extra], foundation=bound['foundation'])
        with self.assertRaises(p.ProtocolError): m.validate_staged_inventory(names + [names[0]], foundation=bound['foundation'])

    def test_staging_requires_all_123_distinct_exact_pinned_foundation_paths(self):
        foundation = m.validate_source(SOURCE, reader=source_reader)['foundation']
        variants = []
        duplicate = copy.deepcopy(foundation); duplicate[-1] = copy.deepcopy(duplicate[0]); variants.append(duplicate)
        foreign = copy.deepcopy(foundation); foreign[-1]['path'] = 'foreign/' + Path(foreign[-1]['path']).name; variants.append(foreign)
        invented = copy.deepcopy(foundation); invented[-1]['path'] = 'supabase/migrations/0150_invented.sql'; variants.append(invented)
        for bad in variants:
            # Supply the matching incomplete/forged inventory, reproducing the
            # old set-collapse/basename behavior rather than only wrong names.
            names = ['supabase/config.toml', m.UPDATE_CACHE, *sorted({'supabase/migrations/' + Path(item['path']).name for item in bad})]
            with self.subTest(path=bad[-1]['path']), self.assertRaises(p.ProtocolError):
                m.validate_staged_inventory(names, foundation=bad)

    def test_fresh_empty_update_sentinel_is_not_a_claimed_release_check(self):
        metadata = {'mode': 0o600, 'nlink': 1, 'mtime_ns': 10000000000, 'attempt_started_ns': 9000000000, 'now_ns': 11000000000}
        m.validate_update_cache(b'', **metadata)
        for key, value in [('mode', 0o644), ('nlink', 2), ('mtime_ns', 8000000000), ('mtime_ns', 12000000000), ('now_ns', 4000000000000), ('nlink', True)]:
            with self.subTest(key=key), self.assertRaises(p.ProtocolError): m.validate_update_cache(b'', **{**metadata, key: value})
        with self.assertRaises(p.ProtocolError): m.validate_update_cache(b'v2.109.1', **metadata)
        self.assertIn('not-release-proof', m.fixed_profile().update_cache_purpose)
        self.assertTrue(m.fixed_profile().native_egress_guard_required)

    def test_job_database_urls_are_exact_role_witness_host_and_ram_password_only(self):
        secret = 'SYNTHETIC_RAM_ONLY'
        for role, user in [('storage', 'supabase_storage_admin'), ('auth', 'supabase_auth_admin')]:
            raw = 'postgresql://' + user + ':' + secret + '@' + m.DB_CONTAINER_NAME + ':5432/postgres'
            self.assertIsNone(m.validate_job_database_url(raw, role=role, password=secret))
            for bad in (raw.replace(m.DB_CONTAINER_NAME, 'supabase_db_original'), raw.replace('5432', '58622'), raw.replace(user, 'postgres'), raw.replace(secret, 'DIFFERENT'), raw + '?sslmode=disable'):
                with self.assertRaises(p.ProtocolError) as caught: m.validate_job_database_url(bad, role=role, password=secret)
                self.assertNotIn(secret, str(caught.exception))

    def test_import_has_no_source_artifact_env_or_process_io(self):
        import subprocess
        with patch('builtins.open', side_effect=AssertionError('IO at import')), patch.object(os, 'open', side_effect=AssertionError('IO at import')), patch.object(os, 'getenv', side_effect=AssertionError('env at import')), patch.object(subprocess, 'Popen', side_effect=AssertionError('process at import')):
            spec = importlib.util.spec_from_file_location('witness_profile_no_io', PATH); module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        self.assertEqual(module.fixed_profile().project, m.PROJECT)


if __name__ == '__main__': unittest.main()
