#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
import uuid
from pathlib import Path


MODULE_PATH = Path(__file__).with_name("fresh-database-testpack.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_testpack", MODULE_PATH)
assert SPEC and SPEC.loader
testpack = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = testpack
SPEC.loader.exec_module(testpack)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FreshDatabaseTestpackTests(unittest.TestCase):
    def target(self) -> Path:
        return testpack.TMP_ROOT / f"fresh-testpack-test-{uuid.uuid4().hex}"

    def test_materializes_exact_files_and_hash_manifest(self) -> None:
        target = self.target()
        try:
            manifest = testpack.materialize(str(target))
            stored = json.loads((target / "manifest.json").read_text())
            self.assertEqual(stored, manifest)
            plans = [item["tap_plan"] for item in manifest["outputs"]]
            self.assertEqual(plans, [82, 40, 20, 7])
            self.assertEqual(sum(plans), 149)
            self.assertEqual(set(testpack.SOURCE_SHA256), {item["path"] for item in manifest["inputs"]})
            for item in manifest["inputs"]:
                self.assertEqual(item["sha256"], testpack.SOURCE_SHA256[item["path"]])
            for item in manifest["outputs"]:
                data = (target / item["path"]).read_bytes()
                self.assertEqual(item["sha256"], digest(data))
                self.assertNotIn(b"\\ir ", data)
        finally:
            if target.exists():
                shutil.rmtree(target)

    def test_scope_down_memberships_are_balanced_and_independently_exercised(self) -> None:
        sources = {
            relative: testpack.read_exact_regular(testpack.REPO_ROOT, relative, expected)
            for relative, expected in testpack.SOURCE_SHA256.items()
        }
        down = sources["supabase/migrations/down/0152_scope_foundation.down.sql"]
        wrapper = sources["supabase/tests/0152_scope_foundation_down_assertions.sql"]
        grant = (
            b"GRANT scope_authorizer TO CURRENT_USER\n"
            b"  WITH SET FALSE, INHERIT TRUE, ADMIN FALSE\n"
            b"  GRANTED BY CURRENT_USER;"
        )
        revoke = (
            b"REVOKE scope_authorizer FROM CURRENT_USER\n"
            b"  GRANTED BY CURRENT_USER\n"
            b"  RESTRICT;"
        )

        self.assertEqual(down.count(grant), 1)
        self.assertEqual(down.count(revoke), 1)
        self.assertLess(down.index(b"$precondition$;"), down.index(grant))
        self.assertLess(down.index(grant), down.index(b"FROM scope_internal.pre_0152_public_create_acl"))
        self.assertLess(down.index(b"DROP SCHEMA scope_internal;"), down.index(revoke))
        self.assertLess(down.index(revoke), down.index(b"DROP ROLE scope_authorizer;"))

        self.assertEqual(wrapper.count(grant), 1)
        self.assertEqual(wrapper.count(revoke), 1)
        self.assertLess(wrapper.index(grant), wrapper.index(b"CREATE TEMP TABLE expected_0152_public_create_acl"))
        self.assertLess(wrapper.index(b"FROM scope_internal.pre_0152_public_create_acl"), wrapper.index(revoke))
        self.assertLess(wrapper.index(revoke), wrapper.index(b"SELECT plan(20);"))
        self.assertLess(wrapper.index(b"SELECT plan(20);"), wrapper.index(b"\\ir ../migrations/down/0153_stock_ledger.down.sql"))
        self.assertIn(b"NOT rolsuper AND rolcreaterole", wrapper)
        self.assertIn(b"'scope_authorizer', 'SET'", wrapper)
        self.assertIn(b"'scope_authorizer', 'USAGE'", wrapper)

    def test_stock_down_is_inside_the_assertion_transaction_without_rewriting_inputs(self) -> None:
        sources = {
            relative: testpack.read_exact_regular(testpack.REPO_ROOT, relative, expected)
            for relative, expected in testpack.SOURCE_SHA256.items()
        }
        output, transformation = testpack.compose_stock_down(sources)
        assertion = sources[testpack.STOCK_DOWN_SOURCE]
        down = sources[testpack.STOCK_DOWN_MIGRATION]
        offset = transformation["insertion_offset"]
        self.assertEqual(output[:offset], assertion[:offset])
        self.assertEqual(output[offset : offset + len(down)], down)
        self.assertEqual(output[offset + len(down) :], assertion[offset:])
        self.assertEqual(output.count(b"begin;\n"), 1)
        self.assertTrue(output.endswith(b"rollback;\n"))

    def test_rejects_existing_or_outside_target(self) -> None:
        target = self.target()
        target.mkdir()
        try:
            with self.assertRaisesRegex(testpack.TestpackError, "TARGET_ALREADY_EXISTS"):
                testpack.materialize(str(target))
            with self.assertRaisesRegex(testpack.TestpackError, "TARGET_OUTSIDE_REPO_TMP"):
                testpack.materialize(str(target.parent.parent / "outside"))
        finally:
            target.rmdir()

    def test_rejects_unexpected_include_and_path_escape(self) -> None:
        source = "supabase/tests/0152_scope_foundation.sql"
        with self.assertRaisesRegex(testpack.TestpackError, "INCLUDE_NOT_ALLOWLISTED"):
            testpack.expand_source(source, {source: b"\\ir fixtures/unreviewed.sql\n"}, [])
        with self.assertRaisesRegex(testpack.TestpackError, "INCLUDE_PATH_ESCAPE"):
            testpack.normalize_include("entry.sql", "../outside.sql")

    def test_rejects_symlink_source(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-testpack-source-") as temporary:
            root = Path(temporary).resolve()
            real = root / "real.sql"
            link = root / "link.sql"
            real.write_bytes(b"select 1;\n")
            link.symlink_to(real)
            with self.assertRaisesRegex(testpack.TestpackError, "SOURCE_INVALID"):
                testpack.read_exact_regular(root, "link.sql", digest(real.read_bytes()))


if __name__ == "__main__":
    unittest.main()
