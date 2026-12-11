#!/usr/bin/env python3
"""Pure fixed-query parity/input checks; no PostgreSQL/runtime observation."""
import hashlib
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('schema_preservation_under_test', Path(__file__).with_name('fixture_schema_preservation.py'))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
# Nonsecret, reviewed source recipe. Never read its actual captures or GOAL.
REFERENCE = Path('/Users/zero/Documents/Codex/2026-10-14/terroir-next-ten-20261014/work/schema-phase4')


class FullSchema(unittest.TestCase):
    def test_cte_exact_bytes_match_reviewed_rehearsal_including_acl_backup_and_executor(self):
        original = (REFERENCE / 'snapshot.sql').read_text()
        recipe = (REFERENCE / 'rehearse.py').read_text()
        # Extract the literal replacement from the reviewed source without importing
        # or executing the root runtime recipe or reconstructing JSON documents.
        import ast
        tree = ast.parse(recipe)
        replacement = [node for node in ast.walk(tree) if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id == 'SNAPSHOT' and node.func.attr == 'replace']
        self.assertEqual(len(replacement), 1)
        before, after = [ast.literal_eval(arg) for arg in replacement[0].args]
        self.assertEqual(original.count(before), 1)
        original = original.replace(before, after)
        prefix = original[:original.rfind("\nSELECT\n  'NEXT_TEN_SNAPSHOT_V1 '")]
        self.assertTrue(prefix.startswith('SET LOCAL search_path = pg_catalog;\n\n'))
        self.assertEqual(m.CTE, prefix.removeprefix('SET LOCAL search_path = pg_catalog;\n\n'))
        # Pure source parity, not a claim that an actual database hash was observed.
        self.assertEqual(hashlib.sha256(m.CTE.encode()).digest(), hashlib.sha256(prefix.split('\n\n', 1)[1].encode()).digest())

    def test_entire_private_authorization_metadata_and_document_text_are_in_fixed_query(self):
        query = m.sql('a' * 64)
        for field in ("n.nspname IN ('public', 'stock_internal', 'scope_internal')", 'p.oid::bigint', 'p.proowner::bigint', 'p.prosrc::text', 'p.prosqlbody::text', 'pg_catalog.to_jsonb(p.proacl)', 'pg_catalog.pg_get_functiondef(p.oid)', 'pg_catalog.to_jsonb(p) AS catalog_row', 'n.nspacl', 'pg_catalog.pg_auth_members', 'm.oid', 'r.rolbypassrls', 'c.relrowsecurity', 'c.relforcerowsecurity', 'pg_catalog.pg_get_triggerdef(t.oid, false)', 'supabase_migrations.schema_migrations', "'installation_acl_backup'", "'executor_scope'", "pg_catalog.convert_to(doc::text, 'UTF8')", 'SELECT sha256 INTO observed_sha256 FROM fingerprint;', "IF observed_sha256 IS DISTINCT FROM '" + 'a' * 64 + "'", "RAISE EXCEPTION 'COMPLETION_PRIVATE_SCHEMA_CHANGED'"):
            self.assertIn(field, query)
        self.assertTrue(query.startswith('SET LOCAL search_path = pg_catalog;\nDO '))
        self.assertNotIn('NEXT_TEN_SNAPSHOT_V1 ', query)
        self.assertNotIn('document_text', query)
        self.assertNotIn('CREATE ', query)
        self.assertNotIn('DROP ', query)

    def test_expected_digest_only_no_query_target_or_document_override(self):
        for invalid in (None, 3, '', 'a' * 63, 'A' * 64, 'a' * 65, "a'; SELECT true;--", {'sha256': 'a' * 64}):
            with self.subTest(value=type(invalid).__name__), self.assertRaises(ValueError): m.sql(invalid)
        for arguments in [('a' * 64, 'SELECT true'), ('a' * 64, 'foreign-target')]:
            with self.assertRaises(TypeError): m.sql(*arguments)


if __name__ == '__main__': unittest.main()
