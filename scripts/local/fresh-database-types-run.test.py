#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import time
import unittest
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).with_name("fresh-database-types-run.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_types_run", MODULE_PATH)
assert SPEC and SPEC.loader
types = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = types
SPEC.loader.exec_module(types)


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def write_private_json(path: Path, value: dict) -> tuple[int, int]:
    path.write_bytes(types.base.json_bytes(value))
    path.chmod(0o600)
    info = path.stat()
    return info.st_dev, info.st_ino


def fingerprint() -> dict:
    return {
        "configured_port": 5432,
        "container_inet_server_port": None,
        "container_transport": "unix",
        "data_directory": "/var/lib/postgresql/data",
        "database": "postgres",
        "host_inet_server_port": 5432,
        "host_transport": "tcp",
        "server_version_num": "170006",
        "system_identifier": "1234567890",
        "user": "postgres",
    }


def admission(root: Path) -> dict:
    source_sha256 = {name: "1" * 64 for name in types.SOURCE_PATHS}
    helper_image = {
        "architecture": "arm64",
        "id": "sha256:" + "a" * 64,
        "image_ref": types.HELPER_IMAGE_REF,
        "os": "linux",
        "repo_digest": "public.ecr.aws/supabase/postgres-meta@sha256:" + "b" * 64,
    }
    return {
        "_admission_sha256": "2" * 64,
        "action": "compare",
        "attempt": types.RUN_ATTEMPT,
        "database": {"network_id": "c" * 64},
        "helper_image": helper_image,
        "paths": {
            "helper_marker": str(root / "helper.json"),
            "process_marker": str(root / "process.json"),
        },
        "source_sha256": source_sha256,
        "recover_from_admission_sha256": None,
        "recover_from_attempt": None,
        "tools": {
            "docker": {"path": "/bound/docker"},
            "env": {"path": "/usr/bin/env"},
            "python": {"path": str(types.PYTHON_PATH)},
            "supabase": {"path": "/bound/supabase"},
        },
    }


def eof1_admission_json(action: str = "drift") -> dict:
    """A syntactically-complete admission body bound to the exact EOF1 target
    (terroir-rebuild-fresh-20260908-a2, network, workdir). Tests that only care
    about the top-level EOF1 binding patch out the deep sub-validators (paths,
    lease, capacity, bootstrap/tap, source review, database binding) rather
    than constructing their real fixtures."""
    return {
        "action": action,
        "attempt": types.RUN_ATTEMPT,
        "bootstrap": {},
        "capacity": {},
        "database": {},
        "deadline_epoch": int(time.time()) + types.MIN_REMAINING_SECONDS + 60,
        "helper_image": {},
        "helper_marker_sha256": None,
        "lease": {},
        "limits": dict(types.EXPECTED_LIMITS),
        "native_tap": {},
        "network": types.NETWORK,
        "paths": {},
        "pgmeta_version": {},
        "preexisting_helper_ids": [],
        "profile": types.PROFILE,
        "project_id": types.PROJECT_ID,
        "promotion_marker_sha256": None,
        "receipts": {},
        "recover_from_admission_sha256": None,
        "recover_from_attempt": None,
        "rest_version": {},
        "schema": types.ADMISSION_SCHEMA,
        "schema_catalog_sha256": "5" * 64,
        "source_sha256": {},
        "target_preimage": {},
        "tools": {},
        "verdict": "PASS",
        "workdir": str(types.WORKDIR),
    }


def helper_snapshot_raw(container_id: str, created: float | None = None) -> bytes:
    created_text = datetime.fromtimestamp(created or time.time(), timezone.utc).isoformat().replace("+00:00", "Z")
    values = (
        container_id,
        created_text,
        "sha256:" + "a" * 64,
        types.HELPER_IMAGE_REF,
        {},
        ["node", "dist/server/server.js"],
        True,
        types.NETWORK,
        [],
        {types.NETWORK: {"NetworkID": "c" * 64}},
    )
    return ("\t".join(json.dumps(value, separators=(",", ":")) for value in values) + "\n").encode()


def generated_body(extra: str = "") -> bytes:
    required = """export type Json = string | number | boolean | null
export type Database = {
  public: {
    Tables: {
      actors: {}
      scope_grants: {}
      stock_operations: {}
      tenants: {}
      venues: {}
      pilot_commit_receipt: {}
    }
  }
}
"""
    return (required + extra + "// " + "x" * types.MIN_GENERATED_BYTES).encode()


class FakeRunner:
    def __init__(self) -> None:
        self.calls: list[tuple[str, list[str], int, bool]] = []

    def run(self, label: str, argv: list[str], timeout: int, *, check: bool = True):
        self.calls.append((label, argv, timeout, check))
        return types.base.CommandResult(0, b"", b"", False)


class FakeGenerationProcess:
    pid = 424242

    def __init__(self, stdout_file, stderr_file, stdout: bytes, stderr: bytes) -> None:
        stdout_file.write(stdout)
        stdout_file.flush()
        stderr_file.write(stderr)
        stderr_file.flush()
        self.returncode = 0
        self.polls = 0

    def poll(self):
        self.polls += 1
        return None if self.polls == 1 else self.returncode


class FreshDatabaseTypesRunTests(unittest.TestCase):
    def assert_code(self, code: str, function, *args) -> None:
        with self.assertRaises(types.base.RunnerError) as caught:
            function(*args)
        self.assertEqual(caught.exception.code, code)

    def test_fixed_identity_and_cli_argv(self) -> None:
        spec = admission(Path("/tmp/unused"))
        argv = types.generation_argv(spec)
        self.assertEqual(
            argv,
            [
                "/usr/bin/env",
                "SUPABASE_INTERNAL_IMAGE_REGISTRY=public.ecr.aws",
                "/bound/supabase",
                "gen",
                "types",
                "--local",
                "--lang",
                "typescript",
                "--schema",
                "public",
                "--workdir",
                str(types.WORKDIR),
                "--network-id",
                types.NETWORK,
            ],
        )
        self.assertEqual(types.HOST_PORT, 58422)
        self.assertNotIn("583", " ".join(argv))
        self.assertNotIn("--project-id", argv)
        self.assertNotIn("--linked", argv)

    def test_helper_inventory_requires_unique_full_ids(self) -> None:
        first = "a" * 64
        second = "b" * 64
        self.assertEqual(types.parse_helper_inventory((json.dumps(first) + "\n" + json.dumps(second) + "\n").encode()), [first, second])
        self.assert_code("HELPER_INVENTORY_INVALID", types.parse_helper_inventory, (json.dumps("a" * 12) + "\n").encode())
        self.assert_code("HELPER_INVENTORY_INVALID", types.parse_helper_inventory, (json.dumps(first) + "\n" + json.dumps(first) + "\n").encode())

    def test_helper_snapshot_accepts_exact_sanitized_identity(self) -> None:
        spec = admission(Path("/tmp/unused"))
        container_id = "d" * 64
        selected = types.validate_helper_snapshot(
            helper_snapshot_raw(container_id), spec["helper_image"], spec["database"]["network_id"], time.time() - 1, container_id
        )
        self.assertEqual(selected["id"], container_id)
        self.assertNotIn("env", selected)

    def test_helper_snapshot_rejects_wrong_lifecycle_fields(self) -> None:
        spec = admission(Path("/tmp/unused"))
        container_id = "d" * 64
        raw = helper_snapshot_raw(container_id)
        selected = types.base.parse_selected(raw, types.HELPER_FIELDS, "BAD")
        for key, invalid in (
            ("labels", {"foreign": "true"}),
            ("cmd", ["sh"]),
            ("auto_remove", False),
            ("network_mode", "bridge"),
            ("mounts", [{"Type": "bind"}]),
            ("image_ref", "foreign:latest"),
            ("image_id", "sha256:" + "e" * 64),
        ):
            changed = {**selected, key: invalid}
            changed_raw = ("\t".join(json.dumps(changed[name], separators=(",", ":")) for name in types.HELPER_FIELDS) + "\n").encode()
            self.assert_code(
                "HELPER_INSPECT_INVALID",
                types.validate_helper_snapshot,
                changed_raw,
                spec["helper_image"],
                spec["database"]["network_id"],
                time.time() - 1,
                container_id,
            )

    def test_helper_snapshot_rejects_container_and_network_substitution(self) -> None:
        spec = admission(Path("/tmp/unused"))
        container_id = "d" * 64
        self.assert_code(
            "HELPER_INSPECT_INVALID",
            types.validate_helper_snapshot,
            helper_snapshot_raw(container_id),
            spec["helper_image"],
            "e" * 64,
            time.time() - 1,
            "f" * 64,
        )

    def test_helper_snapshot_rejects_prelaunch_creation(self) -> None:
        spec = admission(Path("/tmp/unused"))
        container_id = "d" * 64
        created = time.time() - 10
        self.assert_code(
            "HELPER_INSPECT_INVALID",
            types.validate_helper_snapshot,
            helper_snapshot_raw(container_id, created),
            spec["helper_image"],
            spec["database"]["network_id"],
            time.time(),
            container_id,
        )

    def test_generated_body_and_artifact_are_canonical(self) -> None:
        body = types.validate_generated_body(generated_body())
        artifact = types.compose_artifact(body + "\n\n")
        self.assertTrue(artifact.startswith(types.ARTIFACT_HEADER.encode()))
        self.assertTrue(artifact.endswith(b"\n"))
        self.assertFalse(artifact.endswith(b"\n\n"))

    def test_generated_body_rejects_missing_table_and_nonpublic_schema(self) -> None:
        missing = generated_body().replace(b"      actors: {}\n", b"")
        self.assert_code("GENERATED_TYPES_INVALID", types.validate_generated_body, missing)
        extra_schema = generated_body("  auth: {\n    Tables: {}\n  }\n")
        self.assert_code("GENERATED_TYPES_INVALID", types.validate_generated_body, extra_schema)

    def test_generated_body_rejects_control_bytes_and_small_output(self) -> None:
        self.assert_code("GENERATED_TYPES_INVALID", types.validate_generated_body, b"export type Json = null\n")
        self.assert_code("GENERATED_TYPES_INVALID", types.validate_generated_body, generated_body() + b"\x1b")

    def test_generation_stderr_accepts_only_pinned_connection_diagnostic(self) -> None:
        value = types.validate_generation_stderr(b"Connecting to db 5432\n")
        self.assertEqual(value["sha256"], sha256_bytes(b"Connecting to db 5432\n"))
        for raw in (b"", b"Connecting to db 5432", b"Connecting to db 58422\n", b"warning\n"):
            self.assert_code("GENERATION_STDERR_INVALID", types.validate_generation_stderr, raw)

    def test_promotion_replaces_only_admitted_preimage(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "database.ts"
            path.write_bytes(b"old\n")
            path.chmod(0o644)
            preimage = {"path": str(path), **types.destination_state(path)}
            artifact = b"new\n"
            journal = Path(temporary) / "promotion.json"
            with patch.object(types, "DESTINATION_PATH", path):
                result = types.promote_artifact(
                    path, artifact, preimage, "test", journal, "2" * 64, {"controller": "1" * 64}
                )
            self.assertEqual(path.read_bytes(), artifact)
            self.assertEqual(result["sha256"], sha256_bytes(artifact))
            self.assertTrue(journal.exists())
            self.assertFalse((path.parent / ".database.ts.test.tmp").exists())

    def test_promotion_refuses_changed_preimage_without_staging_residue(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "database.ts"
            path.write_bytes(b"old\n")
            path.chmod(0o644)
            preimage = {"path": str(path), **types.destination_state(path)}
            path.write_bytes(b"changed\n")
            journal = Path(temporary) / "promotion.json"
            with patch.object(types, "DESTINATION_PATH", path):
                self.assert_code(
                    "DESTINATION_PREIMAGE_CHANGED", types.promote_artifact, path, b"new\n", preimage,
                    "test", journal, "2" * 64, {"controller": "1" * 64},
                )
            self.assertEqual(path.read_bytes(), b"changed\n")
            self.assertFalse(journal.exists())
            self.assertFalse((path.parent / ".database.ts.test.tmp").exists())

    def test_promotion_recovery_reconciles_crash_after_replace(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "database.ts"
            path.write_bytes(b"old\n")
            path.chmod(0o644)
            preimage = {"path": str(path), **types.destination_state(path)}
            journal = root / "promotion.json"
            real_replace = os.replace

            def replace_then_fail(source, destination):
                if Path(destination) != path:
                    return real_replace(source, destination)
                real_replace(source, destination)
                raise OSError("simulated crash after replace")

            source_sha256 = {"controller": "1" * 64}
            with patch.object(types, "DESTINATION_PATH", path), patch.object(types.os, "replace", side_effect=replace_then_fail):
                with self.assertRaises(OSError):
                    types.promote_artifact(
                        path, b"new\n", preimage, types.RUN_ATTEMPT, journal, "2" * 64, source_sha256
                    )
            self.assertEqual(path.read_bytes(), b"new\n")
            self.assertTrue(journal.exists())
            recovery = admission(root)
            recovery.update({
                "action": "recover",
                "attempt": "fresh-db-20260908-a2-types-recovery-1",
                "promotion_marker_sha256": types.base.sha256_path(journal),
                "recover_from_admission_sha256": "2" * 64,
                "recover_from_attempt": types.RUN_ATTEMPT,
            })
            recovery["source_sha256"] = source_sha256
            recovery["paths"]["promotion_marker"] = str(journal)
            with patch.object(types, "DESTINATION_PATH", path):
                result = types.recover_promotion(recovery)
            self.assertTrue(result["changed"])
            self.assertEqual(result["state"], "verified")
            self.assertEqual(json.loads(journal.read_text())["state"], "verified")

    def test_promotion_recovery_finishes_exact_staged_artifact(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "database.ts"
            path.write_bytes(b"old\n")
            path.chmod(0o644)
            preimage = {"path": str(path), **types.destination_state(path)}
            journal = root / "promotion.json"
            source_sha256 = {"controller": "1" * 64}
            real_replace = os.replace

            def fail_before_replace(source, destination):
                if Path(destination) == path:
                    raise OSError("before replace")
                return real_replace(source, destination)

            with patch.object(types, "DESTINATION_PATH", path), patch.object(types.os, "replace", side_effect=fail_before_replace):
                with self.assertRaises(OSError):
                    types.promote_artifact(
                        path, b"new\n", preimage, types.RUN_ATTEMPT, journal, "2" * 64, source_sha256
                    )
            staging = path.parent / f".{path.name}.{types.RUN_ATTEMPT}.tmp"
            self.assertTrue(staging.exists())
            recovery = admission(root)
            recovery.update({
                "action": "recover",
                "attempt": "fresh-db-20260908-a2-types-recovery-1",
                "promotion_marker_sha256": types.base.sha256_path(journal),
                "recover_from_admission_sha256": "2" * 64,
                "recover_from_attempt": types.RUN_ATTEMPT,
            })
            recovery["source_sha256"] = source_sha256
            recovery["paths"]["promotion_marker"] = str(journal)
            with patch.object(types, "DESTINATION_PATH", path):
                result = types.recover_promotion(recovery)
            self.assertTrue(result["changed"])
            self.assertEqual(path.read_bytes(), b"new\n")
            self.assertFalse(staging.exists())

    def test_compare_is_nonmutating_even_when_generated_bytes_differ(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "database.ts"
            path.write_bytes(b"tracked\n")
            path.chmod(0o644)
            before = types.destination_state(path)
            preimage = {"path": str(path), **before}
            with patch.object(types, "DESTINATION_PATH", path):
                self.assert_code(
                    "GENERATED_TYPES_DRIFT", types.settle_artifact, "compare", b"generated\n", preimage,
                    "test", Path(temporary) / "promotion.json", "2" * 64, {"controller": "1" * 64},
                )
            self.assertEqual(types.destination_state(path), before)
            self.assertEqual(path.read_bytes(), b"tracked\n")

    def test_pgmeta_version_allows_only_absent_empty_or_exact(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pgmeta-version"
            with patch.object(types, "PGMETA_VERSION_PATH", path):
                self.assertEqual(types.validate_pgmeta_version({"path": str(path), "sha256": None, "state": "absent"})["state"], "absent")
                path.write_bytes(b"")
                self.assertEqual(
                    types.validate_pgmeta_version({"path": str(path), "sha256": sha256_bytes(b""), "state": "empty"})["state"], "empty"
                )
                path.write_bytes(b"0.96.6")
                self.assertEqual(
                    types.validate_pgmeta_version({"path": str(path), "sha256": sha256_bytes(path.read_bytes()), "state": "exact"})["state"], "exact"
                )

    def test_pgmeta_version_rejects_arbitrary_or_non_utf8_content(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pgmeta-version"
            with patch.object(types, "PGMETA_VERSION_PATH", path):
                for raw in (b"0.96.7\n", b"v0.96.6", b"0.96.6\n", b"\xff"):
                    path.write_bytes(raw)
                    self.assert_code(
                        "PGMETA_VERSION_CHANGED",
                        types.validate_pgmeta_version,
                        {"path": str(path), "sha256": sha256_bytes(raw), "state": "exact"},
                    )

    def test_rest_version_requires_pristine_local_absence(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "rest-version"
            with patch.object(types, "REST_VERSION_PATH", path):
                expected = {"path": str(path), "state": "absent"}
                self.assertEqual(types.validate_rest_version(expected), expected)
                path.write_bytes(b"v14.14")
                self.assert_code("REST_VERSION_CHANGED", types.validate_rest_version, expected)

    def test_capacity_contract_is_exact_and_reserves_one_helper(self) -> None:
        self.assertEqual(types.validate_capacity_contract(dict(types.EXPECTED_CAPACITY)), types.EXPECTED_CAPACITY)
        changed = {**types.EXPECTED_CAPACITY, "max_running_containers": types.EXPECTED_CAPACITY["max_running_containers"] + 1}
        self.assert_code("CAPACITY_CONTRACT_INVALID", types.validate_capacity_contract, changed)

    def test_transient_capacity_reserve_applies_only_to_generation(self) -> None:
        ceiling = types.EXPECTED_CAPACITY["max_running_containers"]
        types.validate_transient_capacity("compare", {"running_containers": ceiling - 1}, types.EXPECTED_CAPACITY)
        self.assert_code(
            "TRANSIENT_CAPACITY_INSUFFICIENT",
            types.validate_transient_capacity,
            "promote",
            {"running_containers": ceiling},
            types.EXPECTED_CAPACITY,
        )
        types.validate_transient_capacity("recover", {"running_containers": ceiling}, types.EXPECTED_CAPACITY)

    def test_python_runtime_is_absolute_byte_and_version_bound(self) -> None:
        tool = {
            "path": str(types.PYTHON_PATH),
            "resolved_path": str(types.PYTHON_PATH.resolve(strict=True)),
            "sha256": "a" * 64,
            "version": types.PYTHON_VERSION,
        }

        class PythonRunner(FakeRunner):
            def run(self, label, argv, timeout, *, check=True):
                self.calls.append((label, argv, timeout, check))
                return types.base.CommandResult(0, f"{types.PYTHON_VERSION}\n".encode(), b"", False)

        runner = PythonRunner()
        with patch.object(types.base, "verify_tool"):
            types.validate_python_runtime(tool, runner)
            self.assertEqual(runner.calls, [("python-version", [str(types.PYTHON_PATH), "--version"], 15, True)])
            self.assert_code(
                "PYTHON_RUNTIME_INVALID",
                types.validate_python_runtime,
                {**tool, "path": "/usr/bin/python3"},
                runner,
            )
            with patch.object(types.sys, "executable", "/usr/bin/python3"):
                self.assert_code("PYTHON_RUNTIME_INVALID", types.validate_python_runtime, tool, runner)

    def test_materialized_config_must_equal_reviewed_source_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.toml"
            materialized = root / "workdir/supabase/config.toml"
            materialized.parent.mkdir(parents=True)
            source.write_bytes(b'project_id = "fixed"\n')
            materialized.write_bytes(source.read_bytes())
            source_hashes = {"config": sha256_bytes(source.read_bytes())}
            with patch.object(types, "CONFIG_PATH", source), patch.object(types, "MATERIALIZED_CONFIG_PATH", materialized):
                result = types.validate_materialized_config(source_hashes)
                self.assertEqual(result["sha256"], source_hashes["config"])
                materialized.write_bytes(b'project_id = "foreign"\n')
                self.assert_code("MATERIALIZED_CONFIG_INVALID", types.validate_materialized_config, source_hashes)

    def test_schema_catalog_requires_full_c7_projection_and_exact_migrations(self) -> None:
        value = {key: [] for key in types.CATALOG_KEYS}
        value["migration_history"] = types.c7.expected_migration_history()
        raw = types.base.json_bytes(value)

        class CatalogRunner(FakeRunner):
            def run(self, label, argv, timeout, *, check=True):
                self.calls.append((label, argv, timeout, check))
                return types.base.CommandResult(0, raw, b"", False)

        runner = CatalogRunner()
        result = types.capture_schema_catalog(
            admission(Path("/tmp/unused")), runner, Path("/tmp/private.pgpass"), "catalog", sha256_bytes(raw)
        )
        self.assertEqual(result["migration_count"], 125)
        self.assertIn(types.c7.CATALOG_EVIDENCE_SQL, runner.calls[0][1])
        self.assert_code(
            "SCHEMA_CATALOG_CHANGED",
            types.capture_schema_catalog,
            admission(Path("/tmp/unused")),
            runner,
            Path("/tmp/private.pgpass"),
            "catalog",
            "0" * 64,
        )

    def test_run_generation_observes_helper_and_hard_limits_child(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir(mode=0o700)
            spec = admission(root)
            marker = types.helper_marker_value(spec, fingerprint())
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            runner.set_stage("GENERATION", time.monotonic() + 20)
            container_id = "d" * 64
            snapshot = types.base.parse_selected(helper_snapshot_raw(container_id), types.HELPER_FIELDS, "BAD")
            popen_kwargs = {}

            def spawn(_argv, **kwargs):
                popen_kwargs.update(kwargs)
                return FakeGenerationProcess(kwargs["stdout"], kwargs["stderr"], generated_body(), types.EXPECTED_GENERATION_STDERR)

            with (
                patch.object(types.subprocess, "Popen", side_effect=spawn),
                patch.object(types, "probe_helper_ids", return_value=[container_id]),
                patch.object(types, "inspect_helper", return_value=snapshot),
                patch.object(types.tap, "terminate_known_group"),
                patch.object(types.tap, "process_group_exists", return_value=False),
                patch.object(types.time, "sleep"),
            ):
                result, observed, _ = types.run_generation(spec, runner, spec["helper_image"], marker_id)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(observed["container_id"], container_id)
            self.assertEqual(observed["snapshot"], snapshot)
            self.assertIs(popen_kwargs["preexec_fn"], types.set_child_output_limit)
            self.assertFalse(Path(spec["paths"]["process_marker"]).exists())

    def test_run_generation_rejects_unobserved_auto_removed_helper(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir(mode=0o700)
            spec = admission(root)
            marker = types.helper_marker_value(spec, fingerprint())
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            runner.set_stage("GENERATION", time.monotonic() + 20)

            def spawn(_argv, **kwargs):
                return FakeGenerationProcess(kwargs["stdout"], kwargs["stderr"], generated_body(), types.EXPECTED_GENERATION_STDERR)

            with (
                patch.object(types.subprocess, "Popen", side_effect=spawn),
                patch.object(types, "probe_helper_ids", return_value=[]),
                patch.object(types.tap, "terminate_known_group"),
                patch.object(types.tap, "process_group_exists", return_value=False),
                patch.object(types.time, "sleep"),
            ):
                self.assert_code("HELPER_NOT_OBSERVED", types.run_generation, spec, runner, spec["helper_image"], marker_id)
            self.assertFalse(Path(spec["paths"]["process_marker"]).exists())
            self.assertEqual(json.loads(Path(spec["paths"]["helper_marker"]).read_text())["state"], "active")

    def test_run_generation_stops_at_output_boundary(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir(mode=0o700)
            spec = admission(root)
            marker = types.helper_marker_value(spec, fingerprint())
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            runner.set_stage("GENERATION", time.monotonic() + 20)

            def spawn(_argv, **kwargs):
                return FakeGenerationProcess(
                    kwargs["stdout"], kwargs["stderr"], b"x" * (types.MAX_CAPTURE_BYTES + 1), types.EXPECTED_GENERATION_STDERR
                )

            with (
                patch.object(types.subprocess, "Popen", side_effect=spawn),
                patch.object(types, "probe_helper_ids") as helper_probe,
                patch.object(types.tap, "terminate_known_group"),
                patch.object(types.tap, "process_group_exists", return_value=False),
            ):
                self.assert_code(
                    "GENERATION_OUTPUT_TOO_LARGE", types.run_generation, spec, runner, spec["helper_image"], marker_id
                )
            helper_probe.assert_not_called()
            self.assertEqual((private / "001-supabase-gen-types.stdout").stat().st_size, types.MAX_CAPTURE_BYTES + 1)

    def test_mocked_compare_run_is_nonmutating_and_publishes_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "proof").mkdir()
            lease = root / "lease"
            lease.write_bytes(b"")
            destination = root / "database.ts"
            artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(artifact)
            destination.chmod(0o644)
            spec = admission(root)
            spec.update({
                "_expected_fingerprint": fingerprint(),
                "bootstrap": {"result_sha256": "3" * 64},
                "capacity": dict(types.EXPECTED_CAPACITY),
                "deadline_epoch": int(time.time()) + 3600,
                "lease": {},
                "native_tap": {"result_sha256": "4" * 64},
                "pgmeta_version": {},
                "rest_version": {},
                "schema_catalog_sha256": "5" * 64,
                "target_preimage": {"path": str(destination), **types.destination_state(destination)},
            })
            spec["paths"].update({
                "private_dir": str(root / "private"),
                "promotion_marker": str(root / "promotion.json"),
                "result_path": str(root / "proof/result.json"),
            })
            helper_id = "d" * 64
            helper_snapshot = types.base.parse_selected(helper_snapshot_raw(helper_id), types.HELPER_FIELDS, "BAD")
            cleanup_evidence = {
                "captured_id_present_before": False,
                "filtered_before": [],
                "filtered_after": [],
                "snapshot": helper_snapshot,
            }
            generation_result = types.base.CommandResult(0, generated_body(), types.EXPECTED_GENERATION_STDERR, False)
            initial_destination = types.destination_state(destination)

            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types.base, "assert_clean_environment"),
                patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)),
                patch.object(types, "read_admission", return_value=spec),
                patch.object(types.base, "verify_lease_binding"),
                patch.object(types, "validate_tools"),
                patch.object(types.base, "verify_capacity", return_value={"running_containers": 6}),
                patch.object(types, "validate_helper_image", return_value=spec["helper_image"]),
                patch.object(types, "validate_pgmeta_version"),
                patch.object(types, "validate_rest_version"),
                patch.object(types, "validate_materialized_config", return_value={"sha256": "6" * 64}),
                patch.object(types.tap, "database_url_password", return_value=bytearray(b"private")),
                patch.object(types, "capture_identity", return_value=fingerprint()),
                patch.object(types, "capture_schema_catalog", return_value={"bytes": 100, "migration_count": 125, "sha256": "5" * 64}),
                patch.object(types, "probe_helper_ids", return_value=[]),
                patch.object(types, "probe_exact_helper_id", return_value=[]),
                patch.object(
                    types,
                    "run_generation",
                    side_effect=lambda _admission, _runner, _helper, marker_id: (
                        generation_result,
                        {"container_id": helper_id, "probe_count": 1, "snapshot": helper_snapshot, "snapshot_sha256": types.base.selected_sha256(helper_snapshot)},
                        marker_id,
                    ),
                ),
                patch.object(
                    types,
                    "cleanup_helper",
                    side_effect=lambda _admission, _runner, _marker, marker_id: (
                        True, marker_id, helper_id, cleanup_evidence
                    ),
                ),
                patch.object(types, "validate_source_hashes"),
            ):
                outcome = types.run(root / "admission.json", "a" * 64)
            self.assertEqual(outcome["status"], "PASS", (root / "proof/result.json").read_text())
            self.assertEqual(types.destination_state(destination), initial_destination)
            result = json.loads((root / "proof/result.json").read_text())
            self.assertEqual(result["status"], "PASS")
            self.assertTrue(result["generated"]["matches_preimage"])
            self.assertEqual(result["catalog"]["after"]["migration_count"], 125)
            self.assertEqual(result["helper"]["snapshot"]["id"], helper_id)
            self.assertTrue(result["helper_absent"])
            self.assertTrue(result["credential_removed"])

    def test_mocked_recovery_run_binds_original_journal_without_old_destination_preimage(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "proof").mkdir()
            lease = root / "lease"
            lease.write_bytes(b"")
            destination = root / "database.ts"
            destination.write_bytes(b"old\n")
            destination.chmod(0o644)
            preimage = {"path": str(destination), **types.destination_state(destination)}
            artifact = b"promoted\n"
            source_sha256 = admission(root)["source_sha256"]
            journal = root / "promotion.json"
            staging = destination.parent / f".{destination.name}.{types.RUN_ATTEMPT}.tmp"
            with patch.object(types, "DESTINATION_PATH", destination):
                marker = types.promotion_marker_value(
                    artifact, preimage, types.RUN_ATTEMPT, "2" * 64, source_sha256, staging
                )
            marker["state"] = "staged"
            write_private_json(journal, marker)
            destination.write_bytes(artifact)
            destination.chmod(0o644)

            spec = admission(root)
            spec.update({
                "_expected_fingerprint": fingerprint(),
                "action": "recover",
                "attempt": "fresh-db-20260908-a2-types-recovery-1",
                "bootstrap": {"result_sha256": "3" * 64},
                "capacity": dict(types.EXPECTED_CAPACITY),
                "deadline_epoch": int(time.time()) + 3600,
                "helper_marker_sha256": None,
                "lease": {},
                "native_tap": {"result_sha256": "4" * 64},
                "pgmeta_version": {},
                "promotion_marker_sha256": types.base.sha256_path(journal),
                "recover_from_admission_sha256": "2" * 64,
                "recover_from_attempt": types.RUN_ATTEMPT,
                "rest_version": {},
                "schema_catalog_sha256": "5" * 64,
                "target_preimage": None,
            })
            spec["paths"].update({
                "private_dir": str(root / "recovery-private"),
                "promotion_marker": str(journal),
                "result_path": str(root / "proof/recovery-result.json"),
            })

            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types.base, "assert_clean_environment"),
                patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)),
                patch.object(types, "read_admission", return_value=spec),
                patch.object(types.base, "verify_lease_binding"),
                patch.object(types, "validate_tools"),
                patch.object(
                    types.base,
                    "verify_capacity",
                    return_value={"running_containers": types.EXPECTED_CAPACITY["max_running_containers"]},
                ),
                patch.object(types, "validate_helper_image", return_value=spec["helper_image"]),
                patch.object(types, "validate_pgmeta_version"),
                patch.object(types, "validate_rest_version"),
                patch.object(types, "validate_materialized_config", return_value={"sha256": "6" * 64}),
                patch.object(types.tap, "database_url_password", return_value=bytearray(b"private")),
                patch.object(types, "capture_identity", return_value=fingerprint()),
                patch.object(types, "capture_schema_catalog", return_value={"bytes": 100, "migration_count": 125, "sha256": "5" * 64}),
                patch.object(types, "probe_helper_ids", return_value=[]),
            ):
                outcome = types.run(root / "recovery-admission.json", "a" * 64)
            self.assertEqual(outcome["status"], "PASS", (root / "proof/recovery-result.json").read_text())
            result = json.loads((root / "proof/recovery-result.json").read_text())
            self.assertEqual(result["promotion"]["state"], "verified")
            self.assertEqual(destination.read_bytes(), artifact)
            self.assertTrue(result["credential_removed"])

    def test_process_marker_clears_only_dead_bound_group(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            spec = admission(root)
            path = Path(spec["paths"]["process_marker"])
            value = {
                "attempt": spec["attempt"],
                "pgid": 1234,
                "schema": types.PROCESS_MARKER_SCHEMA,
                "source_sha256": spec["source_sha256"],
                "state": "active",
            }
            write_private_json(path, value)
            with patch.object(types.tap, "process_group_exists", return_value=False):
                types.process_marker_gate(path, spec["attempt"], spec["source_sha256"])
            self.assertFalse(path.exists())

    def test_process_marker_preserves_live_or_mismatched_evidence(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            spec = admission(root)
            path = Path(spec["paths"]["process_marker"])
            value = {
                "attempt": spec["attempt"],
                "pgid": 1234,
                "schema": types.PROCESS_MARKER_SCHEMA,
                "source_sha256": spec["source_sha256"],
                "state": "active",
            }
            write_private_json(path, value)
            with patch.object(types.tap, "process_group_exists", return_value=True):
                self.assert_code("PROCESS_GROUP_UNRESOLVED", types.process_marker_gate, path, spec["attempt"], spec["source_sha256"])
            self.assertTrue(path.exists())
            path.unlink()
            value["attempt"] = "foreign"
            write_private_json(path, value)
            self.assert_code("PROCESS_MARKER_INVALID", types.process_marker_gate, path, spec["attempt"], spec["source_sha256"])
            self.assertTrue(path.exists())

    def test_cleanup_refuses_ambiguous_helpers_without_commands(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            spec = admission(Path(temporary))
            marker = types.helper_marker_value(spec, fingerprint())
            marker["launch_epoch"] = time.time()
            marker["state"] = "active"
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = FakeRunner()
            with patch.object(types, "probe_helper_ids", return_value=["d" * 64, "e" * 64]):
                self.assert_code("HELPER_ATTRIBUTION_AMBIGUOUS", types.cleanup_helper, spec, runner, marker, marker_id)
            self.assertEqual(runner.calls, [])

    def test_cleanup_targets_only_observed_full_id(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            spec = admission(Path(temporary))
            container_id = "d" * 64
            marker = types.helper_marker_value(spec, fingerprint())
            marker.update({"helper_container_id": container_id, "launch_epoch": time.time(), "state": "observed"})
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = FakeRunner()
            snapshot = types.base.parse_selected(helper_snapshot_raw(container_id), types.HELPER_FIELDS, "BAD")
            with (
                patch.object(types, "probe_helper_ids", side_effect=[[container_id], []]),
                patch.object(types, "probe_exact_helper_id", side_effect=[[container_id], [container_id], [], []]),
                patch.object(types, "inspect_helper", return_value=snapshot),
            ):
                absent, _, observed, _ = types.cleanup_helper(spec, runner, marker, marker_id)
            self.assertTrue(absent)
            self.assertEqual(observed, container_id)
            self.assertEqual(len(runner.calls), 1)
            self.assertEqual(runner.calls[0][1], ["/bound/docker", "container", "stop", "--time", "10", container_id])
            self.assertFalse(runner.calls[0][3])

    def test_cleanup_inspects_captured_id_when_filtered_inventory_is_empty(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            spec = admission(Path(temporary))
            container_id = "d" * 64
            snapshot = types.base.parse_selected(helper_snapshot_raw(container_id), types.HELPER_FIELDS, "BAD")
            marker = types.helper_marker_value(spec, fingerprint())
            marker.update({
                "helper_container_id": container_id,
                "helper_snapshot": snapshot,
                "helper_snapshot_sha256": types.base.selected_sha256(snapshot),
                "launch_epoch": time.time(),
                "state": "observed",
            })
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = FakeRunner()
            with (
                patch.object(types, "probe_helper_ids", side_effect=[[], []]),
                patch.object(types, "probe_exact_helper_id", side_effect=[[container_id], [container_id], [], []]),
                patch.object(types, "inspect_helper", return_value=snapshot),
            ):
                absent, _, observed, evidence = types.cleanup_helper(spec, runner, marker, marker_id)
            self.assertTrue(absent)
            self.assertEqual(observed, container_id)
            self.assertEqual(evidence["filtered_before"], [])
            self.assertEqual(runner.calls[0][1][-1], container_id)

    def test_cleanup_refuses_unbound_candidate_without_commands(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            spec = admission(Path(temporary))
            marker = types.helper_marker_value(spec, fingerprint())
            marker.update({"helper_container_id": "d" * 64, "launch_epoch": time.time(), "state": "observed"})
            marker_id = write_private_json(Path(spec["paths"]["helper_marker"]), marker)
            runner = FakeRunner()
            with (
                patch.object(types, "probe_helper_ids", return_value=["e" * 64]),
                patch.object(types, "probe_exact_helper_id", return_value=["d" * 64]),
            ):
                self.assert_code("HELPER_ATTRIBUTION_AMBIGUOUS", types.cleanup_helper, spec, runner, marker, marker_id)
            self.assertEqual(runner.calls, [])

    def test_helper_marker_requires_exact_source_and_shape(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            spec = admission(Path(temporary))
            marker = types.helper_marker_value(spec, fingerprint())
            self.assertEqual(types.validate_helper_marker_value(spec, marker), marker)
            self.assert_code("HELPER_MARKER_INVALID", types.validate_helper_marker_value, spec, {**marker, "extra": True})
            changed = {**marker, "source_sha256": {**spec["source_sha256"], "controller": "2" * 64}}
            self.assert_code("HELPER_MARKER_INVALID", types.validate_helper_marker_value, spec, changed)

    def test_recovery_marker_binds_original_attempt_and_admission(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            original = admission(root)
            marker = types.helper_marker_value(original, fingerprint())
            recovery = admission(root)
            recovery.update({
                "action": "recover",
                "attempt": "fresh-db-20260908-a2-types-recovery-1",
                "recover_from_admission_sha256": original["_admission_sha256"],
                "recover_from_attempt": types.RUN_ATTEMPT,
            })
            self.assertEqual(types.validate_helper_marker_value(recovery, marker), marker)
            recovery["recover_from_admission_sha256"] = "3" * 64
            self.assert_code("HELPER_MARKER_INVALID", types.validate_helper_marker_value, recovery, marker)

    def test_child_output_limit_is_hard_bound(self) -> None:
        with patch.object(types.resource, "setrlimit") as set_limit:
            types.set_child_output_limit()
        set_limit.assert_called_once_with(types.resource.RLIMIT_FSIZE, (types.MAX_CAPTURE_BYTES, types.MAX_CAPTURE_BYTES))

    def test_lease_and_database_bindings_reject_substitution(self) -> None:
        lease = {"device": 1, "inode": 2, "path": str(types.base.LEASE_PATH), "sha256": "a" * 64}
        self.assertEqual(types.validate_lease(lease), lease)
        self.assert_code("LEASE_BINDING_INVALID", types.validate_lease, {**lease, "path": "/tmp/foreign.lock"})
        database = {
            "container_id": "a" * 64,
            "container_selected_sha256": "b" * 64,
            "image_id": "sha256:" + "c" * 64,
            "image_ref": types.base.EXPECTED_IMAGE_REFS["db"],
            "network_id": "d" * 64,
            "network_selected_sha256": "e" * 64,
            "repo_digest": "example.invalid/db@sha256:" + "f" * 64,
            "volume_destination": "/var/lib/postgresql/data",
            "volume_name": "db-data_" + types.PROJECT_ID,
            "volume_selected_sha256": "1" * 64,
        }
        self.assertEqual(types.validate_database_binding({"database": database}), database)
        self.assert_code("DATABASE_BINDING_INVALID", types.validate_database_binding, {"database": {**database, "network_id": "short"}})

    def test_main_rejects_unreviewed_invocation_without_running(self) -> None:
        with patch.object(types, "run") as execute, redirect_stderr(StringIO()):
            self.assertEqual(types.main([]), 2)
        execute.assert_not_called()

    def test_main_help_exits_zero_without_running(self) -> None:
        for argv in (
            ["--help"],
            ["-h"],
            ["--admission", "/tmp/a.json", "--help"],
            ["--help", "--admission", "/tmp/a.json", "--admission-sha256", "a" * 64],
            ["--admission", "/tmp/a.json", "--admission-sha256", "a" * 64, "-h"],
        ):
            with self.subTest(argv=argv):
                with patch.object(types, "run") as execute, redirect_stdout(StringIO()) as out:
                    self.assertEqual(types.main(argv), 0)
                execute.assert_not_called()
                self.assertIn("--admission", out.getvalue())

    def test_main_help_prints_the_exact_usage_text_and_exits_zero(self) -> None:
        # The negative cases above (test_main_help_detection_is_exact_argv_membership)
        # pin that non-help argv never prints usage; this pins the positive
        # case a review advisory noted was missing: exact `--help` and `-h`
        # must themselves print the USAGE heading, not just some string that
        # happens to contain "--admission".
        for argv in (["--help"], ["-h"]):
            with self.subTest(argv=argv):
                with patch.object(types, "run") as execute, redirect_stdout(StringIO()) as out:
                    self.assertEqual(types.main(argv), 0)
                execute.assert_not_called()
                self.assertEqual(out.getvalue(), types.USAGE)
                self.assertIn(
                    "usage: fresh-database-types-run.py --admission <absolute-path> --admission-sha256 <sha256>",
                    out.getvalue(),
                )

    def test_main_help_detection_is_exact_argv_membership(self) -> None:
        # "-h" / "--help" must be whole argv ELEMENTS, never substrings of
        # another argument: an unrelated flag that merely contains "-h" is a
        # refused invocation (exit 2), not a help request.
        for argv in (
            ["--host", "127.0.0.1"],
            ["--admission", "/tmp/a.json", "--admission-sha256", "a" * 64, "--with-help"],
            ["--admission", "/tmp/some-help-dir/a.json", "--admission-sha256", "a" * 64, "--dry-run-h"],
        ):
            with self.subTest(argv=argv):
                with (
                    patch.object(types, "run") as execute,
                    redirect_stdout(StringIO()) as out,
                    redirect_stderr(StringIO()),
                ):
                    self.assertEqual(types.main(argv), 2)
                execute.assert_not_called()
                self.assertEqual(out.getvalue(), "")

    def test_main_never_indexes_past_a_short_argv(self) -> None:
        for argv in ([], ["--admission"], ["--admission", "/tmp/a.json"]):
            with self.subTest(argv=argv):
                with patch.object(types, "run") as execute, redirect_stderr(StringIO()):
                    self.assertEqual(types.main(argv), 2)
                execute.assert_not_called()

    def _read_eof1_admission(self, root: Path, action: str, mutate: dict | None = None) -> dict:
        body = eof1_admission_json(action)
        if mutate:
            body.update(mutate)
        admissions_dir = root / "admissions"
        admissions_dir.mkdir(parents=True, exist_ok=True)
        path = admissions_dir / f"{body['attempt']}-admission.json"
        raw = types.base.json_bytes(body)
        path.write_bytes(raw)
        path.chmod(0o600)
        sha256 = sha256_bytes(raw)
        with (
            patch.object(types, "GOAL_ROOT", root),
            patch.object(types, "validate_paths", return_value=body["paths"]),
            patch.object(types, "validate_source_hashes", return_value=body["source_sha256"]),
            patch.object(types, "validate_lease", return_value=body["lease"]),
            patch.object(types, "validate_capacity_contract", return_value=body["capacity"]),
            patch.object(types, "validate_destination_preimage", return_value=body["target_preimage"]),
            patch.object(types, "validate_pgmeta_version", return_value=body["pgmeta_version"]),
            patch.object(types, "validate_rest_version", return_value=body["rest_version"]),
            patch.object(types, "validate_database_binding", return_value=body["database"]),
            patch.object(types, "validate_bootstrap_and_tap", return_value=({}, {"fingerprint": {"a": 1}})),
            patch.object(types, "validate_source_review", return_value=None),
        ):
            return types.read_admission(path, sha256)

    def test_drift_action_is_accepted_and_binds_expected_fingerprint(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            result = self._read_eof1_admission(Path(temporary), "drift")
        self.assertEqual(result["action"], "drift")
        self.assertEqual(result["_expected_fingerprint"], {"a": 1})

    def test_read_admission_refuses_non_eof1_targets(self) -> None:
        for field, bad_value in (
            ("project_id", "some-other-project"),
            ("workdir", "/tmp/some-other-workdir"),
            ("network", "some-other-network"),
        ):
            with self.subTest(field=field):
                with tempfile.TemporaryDirectory() as temporary:
                    self.assert_code(
                        "ADMISSION_INVALID",
                        self._read_eof1_admission,
                        Path(temporary),
                        "drift",
                        {field: bad_value},
                    )

    def _write_admission_file(self, root: Path, body: dict) -> tuple[Path, str]:
        admissions_dir = root / "admissions"
        admissions_dir.mkdir(parents=True, exist_ok=True)
        path = admissions_dir / f"{body['attempt']}-admission.json"
        raw = types.base.json_bytes(body)
        path.write_bytes(raw)
        path.chmod(0o600)
        return path, sha256_bytes(raw)

    def test_run_refuses_non_eof1_admission_via_real_read_admission_before_generation(self) -> None:
        # types.run() itself parses the admission through the real,
        # unmocked read_admission — unlike the full-run tests elsewhere in
        # this file, which patch read_admission entirely. Every leg of the
        # EOF1 target identity (project, workdir, container network) must be
        # refused by the top-level identity gate before any of
        # read_admission's own sub-validators run, and long before
        # run_generation is ever reached.
        for field, bad_value in (
            ("project_id", "some-other-project"),
            ("workdir", "/tmp/some-other-workdir"),
            ("network", "some-other-network-loopback"),
        ):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                lease = root / "lease"
                lease.write_bytes(b"")
                body = eof1_admission_json("drift")
                body[field] = bad_value
                path, sha256 = self._write_admission_file(root, body)
                with (
                    patch.object(types, "GOAL_ROOT", root),
                    patch.object(types.base, "assert_clean_environment"),
                    patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)),
                    patch.object(types, "validate_paths") as paths_validator,
                    patch.object(types, "run_generation") as generation,
                ):
                    self.assert_code("ADMISSION_INVALID", types.run, path, sha256)
                paths_validator.assert_not_called()
                generation.assert_not_called()

    def _drift_run_through_real_read_admission(self, root: Path, *, mock_preimage: bool) -> tuple[dict, Path, bytes]:
        # Unlike test_mocked_drift_run_reports_drift_without_mutating_destination,
        # read_admission itself is not mocked: this drives types.run() with a
        # real EOF1 admission file on disk (temp dir, mode 0600) through the
        # real read_admission, proving the whole EOF1 binding chain, not just
        # the post-admission pipeline. With mock_preimage=False the
        # destination preimage is captured for real from a temp file and
        # re-verified for real at admission, before generation, and again
        # inside write_drift_report.
        (root / "proof").mkdir()
        lease = root / "lease"
        lease.write_bytes(b"")
        destination = root / "database.ts"
        committed_artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
        destination.write_bytes(committed_artifact)
        destination.chmod(0o644)
        target_preimage = {"path": str(destination), **types.destination_state(destination)}
        helper_image = admission(root)["helper_image"]

        body = eof1_admission_json("drift")
        body.update({
            "target_preimage": dict(target_preimage),
            "bootstrap": {"result_sha256": "3" * 64},
            "capacity": dict(types.EXPECTED_CAPACITY),
            "database": {"network_id": "c" * 64},
            "deadline_epoch": int(time.time()) + 3600,
            "helper_image": helper_image,
            "native_tap": {"result_sha256": "4" * 64},
            "paths": {
                "helper_marker": str(root / "helper.json"),
                "private_dir": str(root / "private"),
                "process_marker": str(root / "process.json"),
                "promotion_marker": str(root / "promotion.json"),
                "result_path": str(root / "proof/result.json"),
            },
            "source_sha256": {name: "1" * 64 for name in types.SOURCE_PATHS},
            "tools": {
                "docker": {"path": "/bound/docker"},
                "env": {"path": "/usr/bin/env"},
                "python": {"path": str(types.PYTHON_PATH)},
                "supabase": {"path": "/bound/supabase"},
            },
        })
        path, sha256 = self._write_admission_file(root, body)

        helper_id = "d" * 64
        helper_snapshot = types.base.parse_selected(helper_snapshot_raw(helper_id), types.HELPER_FIELDS, "BAD")
        cleanup_evidence = {
            "captured_id_present_before": False,
            "filtered_before": [],
            "filtered_after": [],
            "snapshot": helper_snapshot,
        }
        generation_result = types.base.CommandResult(0, generated_body(), types.EXPECTED_GENERATION_STDERR, False)

        with ExitStack() as stack:
            enter = stack.enter_context
            enter(patch.object(types, "GOAL_ROOT", root))
            enter(patch.object(types, "DESTINATION_PATH", destination))
            # read_admission's own deep sub-validators (not read_admission
            # itself, which runs for real):
            enter(patch.object(types, "validate_paths", return_value=body["paths"]))
            enter(patch.object(types, "validate_source_hashes", return_value=body["source_sha256"]))
            enter(patch.object(types, "validate_lease", return_value=body["lease"]))
            enter(patch.object(types, "validate_capacity_contract", return_value=body["capacity"]))
            if mock_preimage:
                enter(patch.object(types, "validate_destination_preimage", return_value=target_preimage))
            enter(patch.object(types, "validate_pgmeta_version"))
            enter(patch.object(types, "validate_rest_version"))
            enter(patch.object(types, "validate_database_binding", return_value=body["database"]))
            enter(patch.object(types, "validate_bootstrap_and_tap", return_value=({}, {"fingerprint": {"a": 1}})))
            enter(patch.object(types, "validate_source_review", return_value=None))
            # The rest of run()'s own external dependencies:
            enter(patch.object(types.base, "assert_clean_environment"))
            enter(patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)))
            enter(patch.object(types.base, "verify_lease_binding"))
            enter(patch.object(types, "validate_tools"))
            enter(patch.object(types.base, "verify_capacity", return_value={"running_containers": 6}))
            enter(patch.object(types, "validate_helper_image", return_value=helper_image))
            enter(patch.object(types, "validate_materialized_config", return_value={"sha256": "6" * 64}))
            enter(patch.object(types.tap, "database_url_password", return_value=bytearray(b"private")))
            enter(patch.object(types, "capture_identity", return_value=fingerprint()))
            enter(patch.object(types, "capture_schema_catalog", return_value={"bytes": 100, "migration_count": 125, "sha256": "5" * 64}))
            enter(patch.object(types, "probe_helper_ids", return_value=[]))
            enter(patch.object(types, "probe_exact_helper_id", return_value=[]))
            generation = enter(patch.object(
                types,
                "run_generation",
                side_effect=lambda _admission, _runner, _helper, marker_id: (
                    generation_result,
                    {"container_id": helper_id, "probe_count": 1, "snapshot": helper_snapshot, "snapshot_sha256": types.base.selected_sha256(helper_snapshot)},
                    marker_id,
                ),
            ))
            enter(patch.object(
                types,
                "cleanup_helper",
                side_effect=lambda _admission, _runner, _marker, marker_id: (
                    True, marker_id, helper_id, cleanup_evidence
                ),
            ))
            outcome = types.run(path, sha256)
        generation.assert_called_once()
        return outcome, destination, committed_artifact

    def test_run_end_to_end_through_real_read_admission_completes_drift_check(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            outcome, destination, committed_artifact = self._drift_run_through_real_read_admission(
                root, mock_preimage=True
            )
            self.assertEqual(outcome["status"], "PASS", (root / "proof/result.json").read_text())
            self.assertFalse(outcome["drift"]["drifted"])
            self.assertEqual(destination.read_bytes(), committed_artifact)

    def test_run_end_to_end_captures_and_reverifies_a_real_destination_preimage(self) -> None:
        # No validate_destination_preimage mock anywhere on this path: the
        # preimage is captured from a real temp file, carried in the real
        # admission JSON, re-verified for real at admission time, again
        # before generation, and once more inside write_drift_report — and
        # the report is written from that same verified read.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            outcome, destination, committed_artifact = self._drift_run_through_real_read_admission(
                root, mock_preimage=False
            )
            self.assertEqual(outcome["status"], "PASS", (root / "proof/result.json").read_text())
            self.assertFalse(outcome["drift"]["drifted"])
            self.assertEqual(destination.read_bytes(), committed_artifact)
            report_path = Path(outcome["drift"]["report_path"])
            report = json.loads(report_path.read_text())
            self.assertEqual(report["committed_sha256"], sha256_bytes(committed_artifact))
            self.assertEqual(report["committed_path"], str(destination))
            self.assertEqual(report["schema"], types.DRIFT_REPORT_SCHEMA)
            self.assertEqual(report["normalized_line_delta"], 0)
            self.assertEqual(Path(report["generated_path"]).read_bytes(), committed_artifact)

    def test_build_drift_report_ignores_ambient_internal_supabase_block(self) -> None:
        committed = generated_body().decode()
        committed_full = (
            "  // Allows to automatically instantiate createClient with right options\n"
            "  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)\n"
            "  __InternalSupabase: {\n    PostgrestVersion: \"13.0.5\"\n  }\n" + committed
        )
        generated_full = (
            "  // Allows to automatically instantiate createClient with right options\n"
            "  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)\n"
            "  __InternalSupabase: {\n    PostgrestVersion: \"14.5\"\n  }\n" + committed
        )
        report = types.build_drift_report(
            Path("/repo/src/types/database.ts"),
            committed_full.encode(),
            Path("/tmp/generated.ts"),
            generated_full.encode(),
        )
        self.assertFalse(report["drifted"])
        self.assertEqual(report["normalized_line_delta"], 0)
        # Both sides carry the same number of raw lines here; only the
        # PostgrestVersion string differs.
        self.assertEqual(report["raw_line_delta"], 0)
        self.assertEqual(report["symbols_added"], [])
        self.assertEqual(report["symbols_removed"], [])
        self.assertEqual(report["schema"], types.DRIFT_REPORT_SCHEMA)
        # The raw bytes genuinely differ (different PostgrestVersion string);
        # only the normalized comparison ignores that. If the sha256 pair were
        # computed over normalized text instead of the raw artifact bytes,
        # this would incorrectly come back equal too.
        self.assertNotEqual(report["committed_sha256"], report["generated_sha256"])
        self.assertNotEqual(committed_full.encode(), generated_full.encode())

    def test_normalize_strips_a_nested_internal_supabase_block_whole(self) -> None:
        body = generated_body().decode()
        nested_block = (
            "  // Allows to automatically instantiate createClient with right options\n"
            "  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)\n"
            "  __InternalSupabase: {\n"
            "    PostgrestVersion: \"13.0.5\"\n"
            "    Runtime: {\n"
            "      Nested: { Deeper: \"1\" }\n"
            "      Brace: \"} not a real close {\"\n"
            "    }\n"
            "  }\n"
        )
        # A non-nested regex would stop at the first `}` and leave the tail of
        # the nested object behind, turning an ambient-only difference into
        # false drift.
        self.assertEqual(types.normalize_ambient_type_fields(nested_block + body), body)
        report = types.build_drift_report(
            Path("/repo/src/types/database.ts"),
            (nested_block + body).encode(),
            Path("/tmp/generated.ts"),
            (nested_block.replace("13.0.5", "14.5") + body).encode(),
        )
        self.assertFalse(report["drifted"])
        self.assertEqual(report["normalized_line_delta"], 0)
        self.assertEqual(report["raw_line_delta"], 0)
        self.assertNotEqual(report["committed_sha256"], report["generated_sha256"])

    def test_normalize_ignores_braces_inside_comments_within_the_block(self) -> None:
        body = generated_body().decode()
        commented_block = (
            "  __InternalSupabase: {\n"
            "    // an unbalanced { brace in a line comment\n"
            "    /* and a } brace in a block comment {{{ */\n"
            "    /* spanning\n"
            "       several } lines { */\n"
            "    PostgrestVersion: \"13.0.5\"\n"
            "  }\n"
        )
        # Braces inside // and /* */ comments are not structure: counting
        # them would either close the block early (leaving a tail behind) or
        # never close it at all.
        self.assertEqual(types.normalize_ambient_type_fields(commented_block + body), body)

    def test_normalize_refuses_an_unclosed_internal_supabase_block(self) -> None:
        body = generated_body().decode()
        unclosed = "  __InternalSupabase: {\n    PostgrestVersion: \"13.0.5\"\n"
        # Without a refusal the scanner would swallow the whole remainder of
        # the file and report false agreement.
        self.assert_code("DRIFT_INPUT_MALFORMED", types.normalize_ambient_type_fields, unclosed + body)
        self.assert_code(
            "DRIFT_INPUT_MALFORMED", types.build_drift_report,
            Path("/repo/src/types/database.ts"), (unclosed + body).encode(),
            Path("/tmp/generated.ts"), body.encode(),
        )

    def test_main_maps_an_unclosed_ambient_block_to_exit_two_on_a_drift_run(self) -> None:
        with (
            patch.object(types, "run", return_value={
                "action": "drift",
                "drift": None,
                "failure_code": "DRIFT_INPUT_MALFORMED",
                "result_path": "/tmp/r.json",
                "status": "FAIL",
            }),
            redirect_stdout(StringIO()),
        ):
            self.assertEqual(
                types.main(["--admission", "/tmp/a.json", "--admission-sha256", "a" * 64]), 2
            )

    def test_normalized_and_raw_line_deltas_can_disagree(self) -> None:
        body = generated_body().decode()
        committed = (
            "  __InternalSupabase: {\n"
            "    PostgrestVersion: \"13.0.5\"\n"
            "  }\n" + body
        )
        # The generated side carries no ambient block at all: identical after
        # normalization, three raw lines shorter before it.
        report = types.build_drift_report(
            Path("/repo/src/types/database.ts"), committed.encode(), Path("/tmp/generated.ts"), body.encode()
        )
        self.assertFalse(report["drifted"])
        self.assertEqual(report["normalized_line_delta"], 0)
        self.assertEqual(report["raw_line_delta"], -3)

    def test_build_drift_report_rejects_non_utf8_or_empty_input(self) -> None:
        valid = generated_body()
        self.assert_code(
            "DRIFT_INPUT_MALFORMED", types.build_drift_report,
            Path("/repo/database.ts"), b"\xff\xfe not utf-8", Path("/tmp/generated.ts"), valid,
        )
        self.assert_code(
            "DRIFT_INPUT_MALFORMED", types.build_drift_report,
            Path("/repo/database.ts"), valid, Path("/tmp/generated.ts"), b"\xff\xfe not utf-8",
        )
        self.assert_code(
            "DRIFT_INPUT_MALFORMED", types.build_drift_report,
            Path("/repo/database.ts"), b"", Path("/tmp/generated.ts"), valid,
        )
        self.assert_code(
            "DRIFT_INPUT_MALFORMED", types.build_drift_report,
            Path("/repo/database.ts"), valid, Path("/tmp/generated.ts"), b"",
        )

    def _drift_fixture(self, root: Path) -> tuple[Path, bytes, dict, object]:
        private = root / "private"
        private.mkdir(exist_ok=True)
        destination = root / "database.ts"
        artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
        destination.write_bytes(artifact)
        destination.chmod(0o644)
        preimage = {"path": str(destination), **types.destination_state(destination)}
        return destination, artifact, preimage, types.base.CommandRunner(private, time.monotonic() + 30)

    def test_write_drift_report_maps_an_unwritable_journal_directory_to_write_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination, artifact, preimage, _ = self._drift_fixture(root)
            # private_dir does not exist, so the O_CREAT write for the
            # generated artifact fails with ENOENT. That is an I/O fault on
            # our own journal, not a malformed comparison input.
            runner = types.base.CommandRunner(root / "does-not-exist", time.monotonic() + 30)
            with patch.object(types, "DESTINATION_PATH", destination):
                self.assert_code(
                    "DRIFT_JOURNAL_WRITE_FAILED", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )

    def test_write_drift_report_refuses_to_overwrite_a_previous_attempts_artifact(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination, artifact, preimage, runner = self._drift_fixture(root)
            stale = runner.private_dir / "drift-test-attempt-drift-generated.ts"
            stale.write_bytes(b"// left behind by an earlier attempt\n")
            with patch.object(types, "DESTINATION_PATH", destination):
                self.assert_code(
                    "DRIFT_ARTIFACT_EXISTS", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertEqual(stale.read_bytes(), b"// left behind by an earlier attempt\n")

    def test_write_drift_report_removes_the_partial_artifact_when_the_report_cannot_be_written(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination, artifact, preimage, runner = self._drift_fixture(root)
            generated_path = runner.private_dir / "drift-test-attempt-drift-generated.ts"
            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types.base, "exclusive_json", side_effect=OSError("no space left on device")),
            ):
                self.assert_code(
                    "DRIFT_JOURNAL_WRITE_FAILED", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertFalse(generated_path.exists())
            self.assertEqual(list(runner.private_dir.iterdir()), [])

    def test_write_drift_report_maps_a_stale_report_file_to_the_conflict_code(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination, artifact, preimage, runner = self._drift_fixture(root)
            stale_report = runner.private_dir / "drift-test-attempt-drift-report.json"
            stale_report.write_bytes(b"{}\n")
            generated_path = runner.private_dir / "drift-test-attempt-drift-generated.ts"
            with patch.object(types, "DESTINATION_PATH", destination):
                self.assert_code(
                    "DRIFT_ARTIFACT_EXISTS", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertFalse(generated_path.exists())
            self.assertEqual(stale_report.read_bytes(), b"{}\n")

    def test_write_drift_report_removes_the_partial_artifact_when_the_input_is_malformed(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination, artifact, preimage, runner = self._drift_fixture(root)
            generated_path = runner.private_dir / "drift-test-attempt-drift-generated.ts"
            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types, "build_drift_report", side_effect=types.TypesError("DRIFT_INPUT_MALFORMED")),
            ):
                self.assert_code(
                    "DRIFT_INPUT_MALFORMED", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertFalse(generated_path.exists())

    def test_main_maps_malformed_drift_failure_to_exit_two_only_for_the_drift_action(self) -> None:
        def outcome(action: str, failure_code: str) -> dict:
            return {
                "action": action,
                "drift": None,
                "failure_code": failure_code,
                "result_path": "/tmp/r.json",
                "status": "FAIL",
            }

        argv = ["--admission", "/tmp/a.json", "--admission-sha256", "a" * 64]
        for action, failure_code, expected in (
            ("drift", "DRIFT_INPUT_MALFORMED", 2),
            # The same code out of a non-drift action is not a drift verdict;
            # so are the journal-write failures, which are ordinary failures.
            ("compare", "DRIFT_INPUT_MALFORMED", 1),
            ("drift", "DRIFT_JOURNAL_WRITE_FAILED", 1),
            ("drift", "DRIFT_ARTIFACT_EXISTS", 1),
            ("drift", "GENERATED_TYPES_INVALID", 1),
        ):
            with self.subTest(action=action, failure_code=failure_code):
                with (
                    patch.object(types, "run", return_value=outcome(action, failure_code)),
                    redirect_stdout(StringIO()) as out,
                ):
                    self.assertEqual(types.main(argv), expected)
                self.assertEqual(out.getvalue(), "FAIL /tmp/r.json\n")
        with (
            patch.object(types, "run", side_effect=types.TypesError("DRIFT_INPUT_MALFORMED")),
            redirect_stderr(StringIO()),
        ):
            self.assertEqual(types.main(argv), 1)

    def test_build_drift_report_detects_added_and_removed_symbols_and_line_deltas(self) -> None:
        committed = "export type Json = string\nexport type Old = {}\n"
        generated = "export type Json = string\nexport type New = {}\nexport type Newer = {}\n"
        report = types.build_drift_report(
            Path("/repo/src/types/database.ts"),
            committed.encode(),
            Path("/tmp/generated.ts"),
            generated.encode(),
        )
        self.assertTrue(report["drifted"])
        self.assertEqual(report["symbols_added"], ["New", "Newer"])
        self.assertEqual(report["symbols_removed"], ["Old"])
        self.assertEqual(report["normalized_line_delta"], 1)
        self.assertEqual(report["raw_line_delta"], 1)
        self.assertEqual(report["committed_sha256"], sha256_bytes(committed.encode()))
        self.assertEqual(report["generated_sha256"], sha256_bytes(generated.encode()))

    def test_write_drift_report_leaves_committed_file_byte_identical(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir()
            destination = root / "database.ts"
            artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(artifact)
            destination.chmod(0o644)
            before_bytes = destination.read_bytes()
            preimage = {"path": str(destination), **types.destination_state(destination)}
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            with patch.object(types, "DESTINATION_PATH", destination):
                report = types.write_drift_report(runner, "drift-test-attempt", artifact, preimage)
            self.assertFalse(report["drifted"])
            self.assertEqual(destination.read_bytes(), before_bytes)
            self.assertEqual(report["committed_sha256"], sha256_bytes(before_bytes))
            generated_path = private / "drift-test-attempt-drift-generated.ts"
            report_path = private / "drift-test-attempt-drift-report.json"
            self.assertEqual(generated_path.read_bytes(), artifact)
            self.assertEqual(json.loads(report_path.read_text())["schema"], types.DRIFT_REPORT_SCHEMA)

    def test_write_drift_report_refuses_changed_preimage_and_writes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir()
            destination = root / "database.ts"
            artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(artifact)
            destination.chmod(0o644)
            preimage = {"path": str(destination), **types.destination_state(destination)}
            # The committed file changes after the admitted preimage was
            # captured; write_drift_report must refuse rather than diff
            # against stale bytes, and must not write anything to the
            # journal directory.
            destination.write_bytes(artifact + b"// changed\n")
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            with patch.object(types, "DESTINATION_PATH", destination):
                self.assert_code(
                    "DESTINATION_PREIMAGE_CHANGED", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertEqual(list(private.iterdir()), [])

    def test_write_drift_report_refuses_same_content_inode_swap(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            private = root / "private"
            private.mkdir()
            destination = root / "database.ts"
            artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(artifact)
            destination.chmod(0o644)
            preimage = {"path": str(destination), **types.destination_state(destination)}
            # Replace the committed file with a byte-identical file at a new
            # inode (e.g. an atomic rewrite that happens to reproduce the
            # same bytes). sha256/bytes/mode still match the preimage, so
            # exact_file() alone would accept this; only re-checking the
            # device/inode pair via validate_destination_preimage catches it.
            destination.unlink()
            destination.write_bytes(artifact)
            destination.chmod(0o644)
            self.assertNotEqual(types.destination_state(destination)["inode"], preimage["inode"])
            self.assertEqual(types.destination_state(destination)["sha256"], preimage["sha256"])
            runner = types.base.CommandRunner(private, time.monotonic() + 30)
            with patch.object(types, "DESTINATION_PATH", destination):
                self.assert_code(
                    "DESTINATION_PREIMAGE_CHANGED", types.write_drift_report, runner, "drift-test-attempt", artifact, preimage
                )
            self.assertEqual(list(private.iterdir()), [])

    def test_mocked_drift_run_reports_drift_without_mutating_destination(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "proof").mkdir()
            lease = root / "lease"
            lease.write_bytes(b"")
            destination = root / "database.ts"
            committed_artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(committed_artifact)
            destination.chmod(0o644)
            spec = admission(root)
            spec.update({
                "_expected_fingerprint": fingerprint(),
                "action": "drift",
                "bootstrap": {"result_sha256": "3" * 64},
                "capacity": dict(types.EXPECTED_CAPACITY),
                "deadline_epoch": int(time.time()) + 3600,
                "lease": {},
                "native_tap": {"result_sha256": "4" * 64},
                "pgmeta_version": {},
                "rest_version": {},
                "schema_catalog_sha256": "5" * 64,
                "target_preimage": {"path": str(destination), **types.destination_state(destination)},
            })
            spec["paths"].update({
                "private_dir": str(root / "private"),
                "promotion_marker": str(root / "promotion.json"),
                "result_path": str(root / "proof/result.json"),
            })
            helper_id = "d" * 64
            helper_snapshot = types.base.parse_selected(helper_snapshot_raw(helper_id), types.HELPER_FIELDS, "BAD")
            cleanup_evidence = {
                "captured_id_present_before": False,
                "filtered_before": [],
                "filtered_after": [],
                "snapshot": helper_snapshot,
            }
            drifted_body = generated_body(extra="export type Extra = {}\n")
            generation_result = types.base.CommandResult(0, drifted_body, types.EXPECTED_GENERATION_STDERR, False)
            initial_destination = types.destination_state(destination)

            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types.base, "assert_clean_environment"),
                patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)),
                patch.object(types, "read_admission", return_value=spec),
                patch.object(types.base, "verify_lease_binding"),
                patch.object(types, "validate_tools"),
                patch.object(types.base, "verify_capacity", return_value={"running_containers": 6}),
                patch.object(types, "validate_helper_image", return_value=spec["helper_image"]),
                patch.object(types, "validate_pgmeta_version"),
                patch.object(types, "validate_rest_version"),
                patch.object(types, "validate_materialized_config", return_value={"sha256": "6" * 64}),
                patch.object(types.tap, "database_url_password", return_value=bytearray(b"private")),
                patch.object(types, "capture_identity", return_value=fingerprint()),
                patch.object(types, "capture_schema_catalog", return_value={"bytes": 100, "migration_count": 125, "sha256": "5" * 64}),
                patch.object(types, "probe_helper_ids", return_value=[]),
                patch.object(types, "probe_exact_helper_id", return_value=[]),
                patch.object(
                    types,
                    "run_generation",
                    side_effect=lambda _admission, _runner, _helper, marker_id: (
                        generation_result,
                        {"container_id": helper_id, "probe_count": 1, "snapshot": helper_snapshot, "snapshot_sha256": types.base.selected_sha256(helper_snapshot)},
                        marker_id,
                    ),
                ),
                patch.object(
                    types,
                    "cleanup_helper",
                    side_effect=lambda _admission, _runner, _marker, marker_id: (
                        True, marker_id, helper_id, cleanup_evidence
                    ),
                ),
                patch.object(types, "validate_source_hashes"),
            ):
                outcome = types.run(root / "admission.json", "a" * 64)
            self.assertEqual(outcome["status"], "PASS", (root / "proof/result.json").read_text())
            self.assertTrue(outcome["drift"]["drifted"])
            self.assertEqual(types.destination_state(destination), initial_destination)
            self.assertEqual(destination.read_bytes(), committed_artifact)
            result = json.loads((root / "proof/result.json").read_text())
            self.assertEqual(result["drift"]["drifted"], True)
            self.assertIsNone(result["promotion"])
            with patch.object(types, "run", return_value=outcome), redirect_stdout(StringIO()) as out:
                self.assertEqual(types.main(["--admission", str(root / "admission.json"), "--admission-sha256", "a" * 64]), 3)
            # stdout must agree with the exit code: a drift-detected run is
            # not a PASS.
            self.assertEqual(out.getvalue(), f"DRIFT {outcome['result_path']}\n")

    def test_mocked_drift_run_exits_zero_when_no_drift(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "proof").mkdir()
            lease = root / "lease"
            lease.write_bytes(b"")
            destination = root / "database.ts"
            committed_artifact = types.compose_artifact(types.validate_generated_body(generated_body()))
            destination.write_bytes(committed_artifact)
            destination.chmod(0o644)
            spec = admission(root)
            spec.update({
                "_expected_fingerprint": fingerprint(),
                "action": "drift",
                "bootstrap": {"result_sha256": "3" * 64},
                "capacity": dict(types.EXPECTED_CAPACITY),
                "deadline_epoch": int(time.time()) + 3600,
                "lease": {},
                "native_tap": {"result_sha256": "4" * 64},
                "pgmeta_version": {},
                "rest_version": {},
                "schema_catalog_sha256": "5" * 64,
                "target_preimage": {"path": str(destination), **types.destination_state(destination)},
            })
            spec["paths"].update({
                "private_dir": str(root / "private"),
                "promotion_marker": str(root / "promotion.json"),
                "result_path": str(root / "proof/result.json"),
            })
            helper_id = "d" * 64
            helper_snapshot = types.base.parse_selected(helper_snapshot_raw(helper_id), types.HELPER_FIELDS, "BAD")
            cleanup_evidence = {
                "captured_id_present_before": False,
                "filtered_before": [],
                "filtered_after": [],
                "snapshot": helper_snapshot,
            }
            generation_result = types.base.CommandResult(0, generated_body(), types.EXPECTED_GENERATION_STDERR, False)

            with (
                patch.object(types, "DESTINATION_PATH", destination),
                patch.object(types.base, "assert_clean_environment"),
                patch.object(types.base, "acquire_lease", side_effect=lambda: os.open(lease, os.O_RDWR)),
                patch.object(types, "read_admission", return_value=spec),
                patch.object(types.base, "verify_lease_binding"),
                patch.object(types, "validate_tools"),
                patch.object(types.base, "verify_capacity", return_value={"running_containers": 6}),
                patch.object(types, "validate_helper_image", return_value=spec["helper_image"]),
                patch.object(types, "validate_pgmeta_version"),
                patch.object(types, "validate_rest_version"),
                patch.object(types, "validate_materialized_config", return_value={"sha256": "6" * 64}),
                patch.object(types.tap, "database_url_password", return_value=bytearray(b"private")),
                patch.object(types, "capture_identity", return_value=fingerprint()),
                patch.object(types, "capture_schema_catalog", return_value={"bytes": 100, "migration_count": 125, "sha256": "5" * 64}),
                patch.object(types, "probe_helper_ids", return_value=[]),
                patch.object(types, "probe_exact_helper_id", return_value=[]),
                patch.object(
                    types,
                    "run_generation",
                    side_effect=lambda _admission, _runner, _helper, marker_id: (
                        generation_result,
                        {"container_id": helper_id, "probe_count": 1, "snapshot": helper_snapshot, "snapshot_sha256": types.base.selected_sha256(helper_snapshot)},
                        marker_id,
                    ),
                ),
                patch.object(
                    types,
                    "cleanup_helper",
                    side_effect=lambda _admission, _runner, _marker, marker_id: (
                        True, marker_id, helper_id, cleanup_evidence
                    ),
                ),
                patch.object(types, "validate_source_hashes"),
            ):
                outcome = types.run(root / "admission.json", "a" * 64)
            self.assertEqual(outcome["status"], "PASS", (root / "proof/result.json").read_text())
            self.assertFalse(outcome["drift"]["drifted"])
            with patch.object(types, "run", return_value=outcome), redirect_stdout(StringIO()) as out:
                self.assertEqual(types.main(["--admission", str(root / "admission.json"), "--admission-sha256", "a" * 64]), 0)
            self.assertEqual(out.getvalue(), f"PASS {outcome['result_path']}\n")


if __name__ == "__main__":
    unittest.main()
