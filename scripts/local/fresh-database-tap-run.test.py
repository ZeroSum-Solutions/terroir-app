#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).with_name("fresh-database-tap-run.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_tap_run", MODULE_PATH)
assert SPEC and SPEC.loader
tap = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = tap
SPEC.loader.exec_module(tap)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(path: Path, value: dict) -> str:
    data = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()
    path.write_bytes(data)
    path.chmod(0o600)
    return sha(data)


def extension_state(namespace: str = "extensions") -> dict:
    return {
        "condition": None,
        "config": None,
        "name": "pgtap",
        "namespace": namespace,
        "namespace_oid": "2200",
        "oid": "12345",
        "owner": "postgres",
        "owner_oid": "10",
        "relocatable": True,
        "version": "1.3.3",
    }


def combined_fingerprint() -> dict:
    return {
        "configured_port": 5432,
        "container_inet_server_port": None,
        "container_transport": "unix",
        "data_directory": "/var/lib/postgresql/data",
        "database": "postgres",
        "host_inet_server_port": 5432,
        "host_transport": "tcp",
        "server_version_num": "170006",
        "system_identifier": "7612345678901234567",
        "user": "postgres",
    }


class FakeRunner:
    def __init__(self, private_dir: Path | None = None) -> None:
        self.calls: list[tuple[str, list[str], int]] = []
        self.private_dir = private_dir
        self.active = None

    def run(self, label: str, argv: list[str], timeout: int, *, check: bool = True):
        del check
        self.calls.append((label, argv, timeout))
        return tap.base.CommandResult(0, b"", b"", False)


class NativeTapControllerTests(unittest.TestCase):
    def test_bootstrap_binding_accepts_only_the_eof1_receipt_identity(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-bootstrap-") as temporary:
            state_root = Path(temporary).resolve()
            private_dir = state_root / "private" / "fresh-db-20260908-a2-eof1"
            proof_dir = state_root / "proof"
            private_dir.mkdir(parents=True, mode=0o700)
            proof_dir.mkdir(mode=0o700)
            status_path = private_dir / "033-supabase-status.stdout"
            status_hash = write_json(status_path, {"DB_URL": "redacted-for-binding-test"})
            result_path = proof_dir / "fresh-db-20260908-a2-eof1-result.json"
            result = {
                "attempt": "fresh-db-20260908-a2-eof1",
                "cleanup_status": "NOT_NEEDED",
                "cleanup_unresolved_count": 0,
                "failure_code": None,
                "profile": tap.PROFILE,
                "project_id": tap.PROJECT_ID,
                "protected_after_match": True,
                "schema": tap.base.RESULT_SCHEMA,
                "status": "PASS",
                "status_sha256": status_hash,
            }
            result_hash = write_json(result_path, result)
            admission = {
                "bootstrap": {
                    "private_dir": str(private_dir),
                    "result_path": str(result_path),
                    "result_sha256": result_hash,
                    "status_stdout_path": str(status_path),
                },
                "paths": {"state_root": str(state_root)},
            }
            self.assertEqual(tap.validate_bootstrap(admission), result)

            result["attempt"] = "fresh-db-20260908-a2"
            result_hash = write_json(result_path, result)
            admission["bootstrap"]["result_sha256"] = result_hash
            with self.assertRaisesRegex(tap.TapError, "BOOTSTRAP_BINDING_INVALID"):
                tap.validate_bootstrap(admission)

    def test_frozen_adapter_and_pack_match_exact_bindings(self) -> None:
        self.assertEqual(sha(tap.ADAPTER_PATH.read_bytes()), tap.ADAPTER_SHA256)
        self.assertEqual(sha(tap.PACK_MANIFEST_PATH.read_bytes()), tap.PACK_MANIFEST_SHA256)
        self.assertEqual([plan for _, _, plan in tap.TEST_SPECS], [82, 40, 20, 7])
        self.assertEqual(sum(plan for _, _, plan in tap.TEST_SPECS), tap.TOTAL_TESTS)
        admission = {
            "test_pack": {
                "directory": str(tap.PACK_DIR),
                "files": [
                    {"path": str(tap.PACK_DIR / name), "plan": plan, "sha256": digest}
                    for name, digest, plan in tap.TEST_SPECS
                ],
                "manifest_path": str(tap.PACK_MANIFEST_PATH),
            }
        }
        tap.validate_test_pack(admission)

    def test_pgpass_is_exclusive_escaped_and_removed_by_identity(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            password = bytearray(b"alpha:beta\\gamma")
            content = tap.pgpass_bytes(password)
            path = root / "database.pgpass"
            identity = tap.write_secret_file(path, content)
            self.assertEqual(content, bytearray(len(content)))
            self.assertEqual(path.read_bytes(), b"127.0.0.1:58422:postgres:postgres:alpha\\:beta\\\\gamma\n")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                tap.write_secret_file(path, bytearray(b"replacement"))
            tap.unlink_exact(path, identity, "REMOVE_FAILED")
            self.assertFalse(path.exists())

    def test_pgpass_open_failure_zeroes_unwritten_content(self) -> None:
        content = bytearray(b"never-written-secret")
        with patch.object(tap.os, "open", side_effect=OSError("injected open failure")):
            with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                tap.write_secret_file(Path("/private/uncreated.pgpass"), content)
        self.assertEqual(content, bytearray(len(content)))

    def test_pgpass_fstat_failure_unlinks_the_created_inode(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-fstat-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            path = root / "database.pgpass"
            content = bytearray(b"secret")
            with patch.object(tap.os, "fstat", side_effect=OSError("injected fstat failure")):
                with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                    tap.write_secret_file(path, content)
            self.assertFalse(path.exists())
            self.assertEqual(content, bytearray(len(content)))

    def test_pgpass_write_failure_unlinks_the_created_inode(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-write-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            path = root / "database.pgpass"
            content = bytearray(b"secret")
            with patch.object(tap.os, "write", side_effect=OSError("injected write failure")):
                with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                    tap.write_secret_file(path, content)
            self.assertFalse(path.exists())
            self.assertEqual(content, bytearray(len(content)))

    def test_pgpass_file_fsync_failure_unlinks_the_created_inode(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-fsync-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            path = root / "database.pgpass"
            content = bytearray(b"secret")
            real_fsync = tap.os.fsync
            calls = 0

            def fail_first_fsync(fd):
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise OSError("injected file fsync failure")
                return real_fsync(fd)

            with patch.object(tap.os, "fsync", side_effect=fail_first_fsync):
                with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                    tap.write_secret_file(path, content)
            self.assertFalse(path.exists())
            self.assertEqual(content, bytearray(len(content)))

    def test_pgpass_parent_fsync_failure_unlinks_the_created_inode(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-parent-fsync-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            path = root / "database.pgpass"
            content = bytearray(b"secret")
            real_fsync = tap.os.fsync
            calls = 0

            def fail_second_fsync(fd):
                nonlocal calls
                calls += 1
                if calls == 2:
                    raise OSError("injected parent fsync failure")
                return real_fsync(fd)

            with patch.object(tap.os, "fsync", side_effect=fail_second_fsync):
                with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CREATE_FAILED"):
                    tap.write_secret_file(path, content)
            self.assertFalse(path.exists())
            self.assertEqual(content, bytearray(len(content)))

    def test_pgpass_parent_open_failure_unlinks_the_created_inode(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-secret-parent-open-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            path = root / "database.pgpass"
            content = bytearray(b"secret")
            real_open = tap.os.open

            def fail_parent_open(target, *args, **kwargs):
                if Path(target) == root:
                    raise OSError("injected parent open failure")
                return real_open(target, *args, **kwargs)

            with patch.object(tap.os, "open", side_effect=fail_parent_open):
                with self.assertRaisesRegex(tap.TapError, "PGPASSFILE_CLEANUP_FAILED"):
                    tap.write_secret_file(path, content)
            self.assertFalse(path.exists())
            self.assertEqual(content, bytearray(len(content)))

    def test_password_comes_only_from_exact_private_status_receipt(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-status-") as temporary:
            root = Path(temporary)
            status_path = root / "033-supabase-status.stdout"
            status_hash = write_json(
                status_path,
                {"DB_URL": "postgresql://postgres:alpha%3Abeta%5Cgamma@127.0.0.1:58422/postgres"},
            )
            result_path = root / "result.json"
            result_hash = write_json(result_path, {"status_sha256": status_hash})
            admission = {
                "bootstrap": {
                    "result_path": str(result_path),
                    "result_sha256": result_hash,
                    "status_stdout_path": str(status_path),
                }
            }
            self.assertEqual(tap.database_url_password(admission), bytearray(b"alpha:beta\\gamma"))
            status_path.write_text('{"DB_URL":"postgresql://postgres:wrong@localhost:58422/postgres"}\n')
            status_path.chmod(0o600)
            with self.assertRaisesRegex(tap.TapError, "CREDENTIAL_SOURCE_INVALID"):
                tap.database_url_password(admission)

    def test_command_shapes_are_scrubbed_and_secret_free(self) -> None:
        pgpass = Path("/private/database.pgpass")
        fingerprint = {"system_identifier": "123456", "data_directory": "/var/lib/postgresql/data"}
        admission = {
            "database": {"container_id": "a" * 64},
            "tools": {"docker": {"path": "/usr/local/bin/docker"}},
            "test_pack": {
                "files": [
                    {"path": str(tap.PACK_DIR / name), "plan": plan, "sha256": digest}
                    for name, digest, plan in tap.TEST_SPECS
                ]
            },
        }
        psql = tap.psql_argv(pgpass, "select 1;")
        self.assertEqual(psql[:4], ["/usr/bin/env", "-i", "LC_ALL=C", "PGPASSFILE=/private/database.pgpass"])
        self.assertNotIn("PGPASSWORD", " ".join(psql))
        harness = tap.harness_argv(admission, pgpass, fingerprint)
        self.assertEqual(harness[4:6], ["FRESH_DATABASE_SYSTEM_IDENTIFIER=123456", "FRESH_DATABASE_DATA_DIRECTORY=/var/lib/postgresql/data"])
        self.assertIn("--jobs", harness)
        self.assertEqual(harness[harness.index("--jobs") + 1], "1")
        self.assertEqual(harness[-4:], [item["path"] for item in admission["test_pack"]["files"]])
        container = tap.container_psql_argv(admission, tap.FINGERPRINT_SQL)
        self.assertEqual(container[0:6], ["/usr/local/bin/docker", "container", "exec", "--user", "postgres", "a" * 64])

    def test_fingerprint_is_exact_postgres_17_target(self) -> None:
        combined = combined_fingerprint()
        self.assertEqual(tap.validate_combined_fingerprint(combined), combined)
        valid = {
            **tap.canonical_fingerprint(combined),
            "inet_server_port": None,
            "transport": "unix",
        }
        self.assertEqual(tap.validate_fingerprint(valid, "unix"), valid)
        for key, value in (("database", "foreign"), ("configured_port", 5433), ("server_version_num", "160014")):
            with self.subTest(key=key):
                with self.assertRaisesRegex(tap.TapError, "DATABASE_FINGERPRINT_INVALID"):
                    tap.validate_fingerprint({**valid, key: value}, "unix")
        with self.assertRaisesRegex(tap.TapError, "DATABASE_FINGERPRINT_INVALID"):
            tap.validate_fingerprint({**valid, "transport": "tcp", "inet_server_port": 5432}, "unix")

    def harness_output(self, plans: list[int] | None = None, directive: str = "") -> bytes:
        selected = plans or [plan for _, _, plan in tap.TEST_SPECS]
        lines = []
        for index, ((name, _, _), plan) in enumerate(zip(tap.TEST_SPECS, selected, strict=True)):
            lines.extend((f"{tap.PACK_DIR / name} .. ", "TAP version 13", f"1..{plan}"))
            for assertion in range(1, plan + 1):
                suffix = directive if index == 0 and assertion == 1 else ""
                lines.append(f"ok {assertion} - case {assertion}{suffix}")
            lines.append("ok")
        lines.extend(("All tests successful.", f"Files=4, Tests={sum(selected)},  1 wallclock secs", "Result: PASS"))
        return ("\n".join(lines) + "\n").encode()

    def test_harness_parser_requires_all_clean_assertions(self) -> None:
        files = [
            {"path": str(tap.PACK_DIR / name), "plan": plan, "sha256": digest}
            for name, digest, plan in tap.TEST_SPECS
        ]
        summary = tap.validate_harness_output(self.harness_output(), files)
        self.assertEqual(summary["plans"], [82, 40, 20, 7])
        self.assertEqual(summary["assertions"], tap.TOTAL_TESTS)
        for bad in (
            self.harness_output(directive=" # SKIP hidden"),
            self.harness_output(directive=" # TODO hidden"),
            self.harness_output().replace(b"ok 1 - case 1", b"not ok 1 - case 1", 1),
            self.harness_output().replace(b"1..82", b"1..81", 1),
            self.harness_output().replace(b"Result: PASS", b"Result: FAIL"),
        ):
            with self.assertRaises(tap.TapError):
                tap.validate_harness_output(bad, files)

    def test_cleanup_marker_is_armed_before_create_sql(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-marker-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            marker_path = root / "cleanup.json"
            admission = {
                "attempt": tap.RUN_ATTEMPT,
                "bootstrap": {"result_sha256": "b" * 64},
                "database": {"container_id": "a" * 64},
                "paths": {"cleanup_marker": str(marker_path)},
                "source_sha256": {"controller": "c" * 64},
            }
            fingerprint = combined_fingerprint()
            runner = FakeRunner()
            original_run = runner.run

            def guarded_run(label, argv, timeout, *, check=True):
                self.assertTrue(marker_path.exists())
                return original_run(label, argv, timeout, check=check)

            runner.run = guarded_run
            created = [extension_state()]
            with (
                patch.object(tap, "capture_pgtap_state", side_effect=[([], b"[]"), (created, b"[{\"name\":\"pgtap\"}]")]),
                patch.object(tap, "capture_identity", return_value=fingerprint),
                patch.object(
                    tap,
                    "run_managed_command",
                    side_effect=lambda admission, active_runner, label, argv, timeout, **kwargs: active_runner.run(
                        label, argv, timeout, **kwargs
                    ),
                ),
            ):
                marker, _ = tap.prepare_pgtap(admission, runner, Path("/private/pass"), fingerprint)
                self.assertTrue(marker_path.exists())
                tap.ensure_pgtap(admission, runner, Path("/private/pass"), fingerprint, marker)
            self.assertEqual([label for label, _, _ in runner.calls], ["extensions-schema", "pgtap-create"])
            self.assertEqual(runner.calls[1][1][-1], tap.CREATE_PGTAP_SQL)

    def test_cleanup_marker_binds_raw_prestate_and_recovery_hash(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-marker-binding-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            marker_path = root / "cleanup.json"
            run_admission = {
                "attempt": tap.RUN_ATTEMPT,
                "bootstrap": {"result_sha256": "b" * 64},
                "database": {"container_id": "a" * 64},
                "paths": {"cleanup_marker": str(marker_path)},
                "source_sha256": {"controller": "c" * 64},
            }
            state = [extension_state()]
            raw = json.dumps(state, separators=(",", ":"), sort_keys=True).encode()
            marker, identity = tap.create_cleanup_marker(run_admission, combined_fingerprint(), state, raw)
            recovery_admission = {
                **run_admission,
                "attempt": "fresh-db-20260908-a2-native-tap-recovery-1",
                "cleanup_marker_sha256": sha(marker_path.read_bytes()),
                "mode": "recover",
            }
            restored, restored_identity = tap.read_cleanup_marker(recovery_admission)
            self.assertEqual(restored_identity, identity)
            self.assertEqual(restored, marker)
            self.assertEqual(restored["pre_state_json"].encode(), raw)
            self.assertEqual(restored["pre_state_sha256"], sha(raw))
            marker_path.write_bytes(marker_path.read_bytes() + b" ")
            with self.assertRaisesRegex(tap.TapError, "CLEANUP_MARKER_INVALID"):
                tap.read_cleanup_marker(recovery_admission)

    def test_retained_cleanup_marker_publication_is_exact_and_nofollow(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-marker-result-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            marker_path = root / "cleanup.json"
            tap.base.exclusive_json(marker_path, {"cleanup_required": True})
            admission = {"paths": {"cleanup_marker": str(marker_path)}}
            self.assertEqual(
                tap.retained_cleanup_marker(admission),
                (True, str(marker_path), sha(marker_path.read_bytes())),
            )
            marker_path.unlink()
            marker_path.symlink_to(root / "missing")
            with self.assertRaisesRegex(tap.TapError, "CLEANUP_MARKER_INVALID"):
                tap.retained_cleanup_marker(admission)

    def test_managed_command_records_and_clears_its_process_group(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-process-group-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            runner = tap.base.CommandRunner(root, tap.time.monotonic() + 30)
            runner.set_stage("TEST", tap.time.monotonic() + 30)
            process_marker = root / "process.json"
            admission = {
                "attempt": tap.RUN_ATTEMPT,
                "paths": {"process_marker": str(process_marker)},
                "source_sha256": {"controller": "c" * 64},
            }
            result = tap.run_managed_command(admission, runner, "local-true", ["/usr/bin/true"], 5)
            self.assertEqual(result.returncode, 0)
            self.assertFalse(process_marker.exists())
            self.assertEqual(len(runner.receipts), 1)
            pgid = runner.receipts[0]["process_group"]
            self.assertIsInstance(pgid, int)
            self.assertFalse(tap.process_group_exists(pgid))

    def test_managed_command_reaps_descendants_before_timeout_returns(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-process-timeout-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            runner = tap.base.CommandRunner(root, tap.time.monotonic() + 30)
            runner.set_stage("TEST", tap.time.monotonic() + 30)
            process_marker = root / "process.json"
            admission = {
                "attempt": tap.RUN_ATTEMPT,
                "paths": {"process_marker": str(process_marker)},
                "source_sha256": {"controller": "c" * 64},
            }
            with self.assertRaisesRegex(tap.TapError, "TIMEOUT_PROBE_TIMEOUT"):
                tap.run_managed_command(
                    admission,
                    runner,
                    "timeout-probe",
                    ["/bin/sh", "-c", "sleep 5 & wait"],
                    0.05,
                )
            self.assertFalse(process_marker.exists())
            self.assertIsNone(runner.active)
            self.assertTrue(runner.receipts[0]["timed_out"])
            self.assertFalse(tap.process_group_exists(runner.receipts[0]["process_group"]))

    def test_recovery_process_marker_is_cleared_only_after_empty_group(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-tap-recovery-process-") as temporary:
            root = Path(temporary)
            root.chmod(0o700)
            process_marker = root / "process.json"
            source_sha256 = {"controller": "c" * 64}
            tap.base.exclusive_json(
                process_marker,
                {
                    "attempt": "fresh-db-20260908-a2-native-tap-recovery-1",
                    "controller_pid": 12345,
                    "pgid": 23456,
                    "schema": tap.PROCESS_MARKER_SCHEMA,
                    "source_sha256": source_sha256,
                    "state": "active",
                },
            )
            admission = {"paths": {"process_marker": str(process_marker)}, "source_sha256": source_sha256}
            with patch.object(tap, "process_group_exists", return_value=False) as group_exists:
                tap.process_marker_gate(admission)
            group_exists.assert_called_once_with(23456)
            self.assertFalse(process_marker.exists())

    def test_absent_cleanup_drops_without_cascade_and_defers_marker_clear(self) -> None:
        admission = {"paths": {"cleanup_marker": "/private/cleanup.json"}}
        fingerprint = combined_fingerprint()
        marker = {"cleanup_required": True, "fingerprint": fingerprint, "pre_state": []}
        runner = FakeRunner()
        events = []
        with (
            patch.object(tap, "capture_identity", side_effect=lambda *args: events.append(args[3]) or fingerprint),
            patch.object(tap, "capture_pgtap_state", side_effect=[([extension_state()], b"[present]"), ([], b"[]")]),
            patch.object(
                tap,
                "run_managed_command",
                side_effect=lambda admission, active_runner, label, argv, timeout, **kwargs: active_runner.run(
                    label, argv, timeout, **kwargs
                ),
            ),
            patch.object(tap, "unlink_exact", side_effect=lambda *args: events.append("cleared")),
        ):
            restored = tap.restore_pgtap_state(admission, runner, Path("/private/pass"), marker)
        self.assertEqual(runner.calls[0][0], "cleanup-pgtap-drop")
        self.assertEqual(runner.calls[0][1][-1], "drop extension if exists pgtap;")
        self.assertNotIn("cascade", runner.calls[0][1][-1].lower())
        self.assertEqual(events, ["cleanup-before", "cleanup-after"])
        self.assertEqual(restored["post_state_sha256"], sha(b"[]"))

    def test_cleanup_failure_does_not_clear_recovery_marker(self) -> None:
        admission = {"paths": {"cleanup_marker": "/private/cleanup.json"}}
        fingerprint = combined_fingerprint()
        marker = {"cleanup_required": True, "fingerprint": fingerprint, "pre_state": []}
        runner = FakeRunner()
        with (
            patch.object(tap, "capture_identity", return_value=fingerprint),
            patch.object(tap, "capture_pgtap_state", return_value=([extension_state()], b"[present]")),
            patch.object(tap, "run_managed_command", side_effect=tap.TapError("DROP_UNCONFIRMED")),
            patch.object(tap, "unlink_exact") as clear,
        ):
            with self.assertRaisesRegex(tap.TapError, "DROP_UNCONFIRMED"):
                tap.restore_pgtap_state(
                    admission,
                    runner,
                    Path("/private/pass"),
                    marker,
                )
        clear.assert_not_called()

    def test_preexisting_cleanup_verifies_exact_state_without_drop(self) -> None:
        fingerprint = combined_fingerprint()
        state = [extension_state()]
        raw = json.dumps(state, separators=(",", ":"), sort_keys=True).encode()
        marker = {
            "cleanup_required": False,
            "fingerprint": fingerprint,
            "pre_state": state,
            "pre_state_sha256": sha(raw),
        }
        runner = FakeRunner()
        with (
            patch.object(tap, "capture_identity", return_value=fingerprint),
            patch.object(tap, "capture_pgtap_state", return_value=(state, raw)),
            patch.object(tap, "unlink_exact") as clear,
        ):
            tap.restore_pgtap_state(
                {"paths": {"cleanup_marker": "/private/cleanup.json"}},
                runner,
                Path("/private/pass"),
                marker,
            )
        self.assertEqual(runner.calls, [])
        clear.assert_not_called()

    def test_run_and_recovery_marker_clear_requires_group_and_credential_cleanup(self) -> None:
        admission = {"paths": {"cleanup_marker": "/private/cleanup.json"}}
        with patch.object(tap, "unlink_exact") as clear:
            for process_empty, credential_removed in ((False, False), (False, True), (True, False)):
                self.assertFalse(
                    tap.finalize_restored_cleanup(
                        admission,
                        (1, 2),
                        process_empty,
                        credential_removed,
                    )
                )
            clear.assert_not_called()
            self.assertTrue(tap.finalize_restored_cleanup(admission, (1, 2), True, True))
        clear.assert_called_once_with(
            Path("/private/cleanup.json"),
            (1, 2),
            "CLEANUP_MARKER_CLEAR_FAILED",
        )


if __name__ == "__main__":
    unittest.main()
