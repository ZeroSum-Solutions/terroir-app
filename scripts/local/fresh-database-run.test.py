#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE_PATH = Path(__file__).with_name("fresh-database-run.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_run", MODULE_PATH)
assert SPEC and SPEC.loader
run = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = run
SPEC.loader.exec_module(run)


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path: Path, value: dict) -> str:
    data = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


class FakeCommandRunner:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.global_deadline = float("inf")
        self._foreign_resource_identities: set[tuple[str, str]] = set()

    def set_stage(self, _stage: str, _deadline: float) -> None:
        pass

    def run(self, _label: str, argv: list[str], _timeout: int, *, check: bool = True):
        del check
        self.calls.append(argv)
        return run.CommandResult(0, b"", b"", False)

    def remember_foreign_resources(self, items) -> None:
        for item in items:
            self._foreign_resource_identities.add((item["kind"], item["identity_sha256"]))

    def foreign_resource_identities(self) -> list[dict[str, str]]:
        return [
            {"kind": kind, "identity_sha256": identity_sha256}
            for kind, identity_sha256 in sorted(self._foreign_resource_identities)
        ]


class FreshDatabaseRunTests(unittest.TestCase):
    def make_admission(self, root: Path) -> dict:
        (root / "private").mkdir(mode=0o700)
        (root / "proof").mkdir()
        review_path = root / "review.json"
        image_path = root / "images.json"
        capacity_path = root / "capacity.json"
        source_sha = {name: sha(path) for name, path in run.SOURCE_PATHS.items()}
        review_sha = write_json(
            review_path,
            {
                "profile_sha256": source_sha["profile"],
                "role": "independent",
                "runner_sha256": source_sha["runner"],
                "verdict": "PASS",
            },
        )
        digest = "sha256:" + "a" * 64
        containers = []
        for index, service in enumerate(run.SERVICES):
            containers.append(
                {
                    "bindings": [] if index else [{"container_port": "5432/tcp", "host_ip": "127.0.0.1", "host_port": 58422}],
                    "image_id": digest,
                    "image_ref": run.EXPECTED_IMAGE_REFS[service],
                    "name": f"supabase_{service}_{run.PROJECT_ID}",
                    "repo_digest": "example.invalid/image@sha256:" + "b" * 64,
                    "required_labels": dict(run.OFFICIAL_OWNERSHIP_LABELS),
                    "service": service,
                }
            )
        captured_epoch = int(time.time())
        image_sha = write_json(
            image_path,
            {
                "captured_epoch": captured_epoch,
                "profile": run.PROFILE,
                "services": [
                    {
                        "cached": True,
                        "image_id": item["image_id"],
                        "image_ref": item["image_ref"],
                        "platform": "linux/arm64",
                        "repo_digest": item["repo_digest"],
                        "service": item["service"],
                    }
                    for item in containers
                ],
                "supabase_cli_version": "2.109.1",
                "verdict": "PASS",
            },
        )
        capacity_sha = write_json(
            capacity_path,
            {
                "captured_epoch": captured_epoch,
                "docker_memory_bytes": 2,
                "free_disk_bytes": 10_000_000_000,
                "memory_free_percent": 50,
                "profile": run.PROFILE,
                "running_containers": 1,
                "swap_used_bytes": 0,
                "verdict": "PASS",
            },
        )
        for path in (review_path, image_path, capacity_path):
            path.chmod(0o600)
        return {
            "attempt": "fresh-db-20260908-a2-eof1",
            "capacity": {
                "max_running_containers": 100,
                "max_swap_used_bytes": 1,
                "min_docker_memory_bytes": 1,
                "min_free_disk_bytes": 10_000_000_000,
                "min_memory_free_percent": 1,
            },
            "deadline_epoch": int(time.time()) + 3600,
            "expected_containers": containers,
            "expected_volumes": [f"supabase_db_{run.PROJECT_ID}"],
            "lease": {
                "device": 1,
                "inode": 2,
                "path": str(run.LEASE_PATH),
                "sha256": "c" * 64,
            },
            "limits": {
                "cleanup_timeout_seconds": 300,
                "max_expected_volumes": 8,
                "max_protected_resources": 128,
                "max_resource_deltas": 24,
                "min_remaining_seconds": 1800,
                "postflight_timeout_seconds": 300,
                "prestart_timeout_seconds": 300,
                "start_timeout_seconds": 900,
            },
            "migration_count": 125,
            "network_labels": dict(run.NETWORK_LABELS),
            "ownership_labels": dict(run.OFFICIAL_OWNERSHIP_LABELS),
            "paths": {
                "private_dir": str(root / "private" / "fresh-db-20260908-a2-eof1"),
                "result_path": str(root / "proof" / "fresh-db-20260908-a2-eof1-result.json"),
                "state_root": str(root),
            },
            "profile": run.PROFILE,
            "project_id": run.PROJECT_ID,
            "protected_resources": [
                {"canonical_sha256": "d" * 64, "kind": "volume", "name": "protected-old-volume"}
            ],
            "receipts": {
                "capacity": {"path": str(capacity_path), "sha256": capacity_sha},
                "platform_images": {"path": str(image_path), "sha256": image_sha},
                "source_review": {"path": str(review_path), "sha256": review_sha},
            },
            "schema": run.ADMISSION_SCHEMA,
            "source_sha256": source_sha,
            "tools": {
                "docker": {
                    "client_version": "29.4.0",
                    "path": "/usr/local/bin/docker",
                    "resolved_path": "/usr/local/bin/docker",
                    "server_arch": "arm64",
                    "server_os": "linux",
                    "server_version": "29.4.0",
                    "sha256": "e" * 64,
                },
                "node": {
                    "path": "/usr/local/bin/node",
                    "resolved_path": "/usr/local/bin/node",
                    "sha256": "f" * 64,
                    "version": "24.0.0",
                },
                "supabase": {
                    "path": "/usr/local/bin/supabase",
                    "resolved_path": "/usr/local/bin/supabase",
                    "sha256": "1" * 64,
                    "version": "2.109.1",
                },
                "supabase_go": {
                    "path": "/usr/local/bin/supabase-go",
                    "resolved_path": "/usr/local/bin/supabase-go",
                    "sha256": "2" * 64,
                    "version": "2.109.1",
                },
            },
            "verdict": "PASS",
        }

    def test_a2_identity_constants_are_fixed_literals(self) -> None:
        self.assertEqual(run.PROFILE, "fresh-20260908-a2")
        self.assertEqual(run.PROJECT_ID, "terroir-rebuild-fresh-20260908-a2")
        self.assertEqual(run.WORKDIR, run.REPO_ROOT / ".tmp/fresh-db-20260908-a2-eof1")
        self.assertEqual(run.NETWORK, "terroir-rebuild-fresh-20260908-a2-loopback")
        self.assertEqual(run.PORTS, (3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429))
        self.assertEqual(
            run.OFFICIAL_OWNERSHIP_LABELS,
            {
                "com.docker.compose.project": "terroir-rebuild-fresh-20260908-a2",
                "com.supabase.cli.project": "terroir-rebuild-fresh-20260908-a2",
            },
        )
        self.assertEqual(
            run.NETWORK_LABELS,
            {
                "com.docker.compose.project": "terroir-rebuild-fresh-20260908-a2",
                "com.supabase.cli.project": "terroir-rebuild-fresh-20260908-a2",
                "terroir.fresh.attempt": "fresh-db-20260908-a2-eof1",
                "terroir.fresh.profile": "fresh-20260908-a2",
            },
        )

    def test_admission_rejects_every_historical_a1_identity_literal(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)

            for field, value in (
                ("profile", "fresh-20260908-a1"),
                ("project_id", "terroir-rebuild-fresh-20260908-a1"),
                ("attempt", "fresh-db-20260908-a1"),
            ):
                with self.subTest(field=field):
                    invalid = json.loads(json.dumps(admission))
                    invalid[field] = value
                    with self.assertRaisesRegex(run.RunnerError, "ADMISSION_IDENTITY_INVALID"):
                        run.validate_admission(invalid)

            for field, value in (
                ("private_dir", str(root / "private" / "fresh-db-20260908-a1")),
                ("result_path", str(root / "proof" / "fresh-db-20260908-a1-result.json")),
            ):
                with self.subTest(field=field):
                    invalid = json.loads(json.dumps(admission))
                    invalid["paths"][field] = value
                    with self.assertRaisesRegex(run.RunnerError, "ADMISSION_PATHS_INVALID"):
                        run.validate_admission(invalid)

            invalid = json.loads(json.dumps(admission))
            invalid["ownership_labels"] = {
                "com.docker.compose.project": "terroir-rebuild-fresh-20260908-a1",
                "com.supabase.cli.project": "terroir-rebuild-fresh-20260908-a1",
            }
            with self.assertRaisesRegex(run.RunnerError, "OWNERSHIP_LABELS_UNAVAILABLE"):
                run.validate_admission(invalid)

            invalid = json.loads(json.dumps(admission))
            invalid["network_labels"] = {
                "com.docker.compose.project": "terroir-rebuild-fresh-20260908-a1",
                "com.supabase.cli.project": "terroir-rebuild-fresh-20260908-a1",
                "terroir.fresh.attempt": "fresh-db-20260908-a1",
                "terroir.fresh.profile": "fresh-20260908-a1",
            }
            with self.assertRaisesRegex(run.RunnerError, "NETWORK_LABELS_UNAVAILABLE"):
                run.validate_admission(invalid)

    def test_admission_binds_exact_profile_sources_and_future_125_manifest(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            self.assertIs(run.validate_admission(admission), admission)
            admission["migration_count"] = 123
            with self.assertRaisesRegex(run.RunnerError, "ADMISSION_IDENTITY_INVALID"):
                run.validate_admission(admission)

    def test_admission_rejects_consumed_a2_attempt_outputs_and_attempt_label(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)

            invalid = json.loads(json.dumps(admission))
            invalid["attempt"] = "fresh-db-20260908-a2"
            with self.assertRaisesRegex(run.RunnerError, "ADMISSION_IDENTITY_INVALID"):
                run.validate_admission(invalid)

            for field, value in (
                ("private_dir", str(root / "private" / "fresh-db-20260908-a2")),
                ("result_path", str(root / "proof" / "fresh-db-20260908-a2-result.json")),
            ):
                with self.subTest(field=field):
                    invalid = json.loads(json.dumps(admission))
                    invalid["paths"][field] = value
                    with self.assertRaisesRegex(run.RunnerError, "ADMISSION_PATHS_INVALID"):
                        run.validate_admission(invalid)

            invalid = json.loads(json.dumps(admission))
            invalid["network_labels"]["terroir.fresh.attempt"] = "fresh-db-20260908-a2"
            with self.assertRaisesRegex(run.RunnerError, "NETWORK_LABELS_UNAVAILABLE"):
                run.validate_admission(invalid)

    def test_admission_rejects_missing_ownership_evidence_and_unreviewed_source(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            admission["ownership_labels"] = {}
            with self.assertRaisesRegex(run.RunnerError, "OWNERSHIP_LABELS_UNAVAILABLE"):
                run.validate_admission(admission)

        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            admission["source_sha256"]["runner"] = "0" * 64
            with self.assertRaisesRegex(run.RunnerError, "SOURCE_BINDING_INVALID"):
                run.validate_admission(admission)

        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            admission["expected_containers"][0]["image_ref"] = "public.ecr.aws/supabase/gotrue:unreviewed"
            with self.assertRaisesRegex(run.RunnerError, "IMAGE_BINDING_UNAVAILABLE"):
                run.validate_resource_contract(admission)

    def test_tool_contract_requires_exact_supabase_go_sibling(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-run-") as temporary:
            tools = self.make_admission(Path(temporary).resolve())["tools"]
            run.validate_tool_contract(tools)

            missing = json.loads(json.dumps(tools))
            missing.pop("supabase_go")
            with self.assertRaisesRegex(run.RunnerError, "TOOLS_INVALID"):
                run.validate_tool_contract(missing)

            for field in ("path", "resolved_path"):
                mismatched = json.loads(json.dumps(tools))
                mismatched["supabase_go"][field] = "/usr/local/libexec/supabase-go"
                with self.assertRaisesRegex(run.RunnerError, "TOOLS_INVALID"):
                    run.validate_tool_contract(mismatched)

    def test_verify_tool_rejects_supabase_go_hash_drift_and_missing_file(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-go-tool-") as temporary:
            path = Path(temporary) / "supabase-go"
            path.write_bytes(b"reviewed")
            path.chmod(0o700)
            tool = {
                "path": str(path),
                "resolved_path": str(path.resolve()),
                "sha256": sha(path),
                "version": "2.109.1",
            }
            run.verify_tool(tool, "supabase_go")

            drifted = dict(tool, sha256="0" * 64)
            with self.assertRaisesRegex(run.RunnerError, "TOOL_BINDING_INVALID"):
                run.verify_tool(drifted, "supabase_go")

            path.unlink()
            with self.assertRaisesRegex(run.RunnerError, "TOOL_BINDING_INVALID"):
                run.verify_tool(tool, "supabase_go")

    def test_start_argv_is_the_exact_reviewed_official_cli_shape(self) -> None:
        admission = {"tools": {"supabase": {"path": "/bound/supabase"}}}
        self.assertEqual(
            run.start_argv(admission),
            [
                run.BASH_PATH,
                str(run.CANDIDATE_ENV_PATH),
                "/bound/supabase",
                "start",
                "--debug",
                "--workdir",
                str(run.WORKDIR),
                "--network-id",
                run.NETWORK,
                "--exclude",
                ",".join(run.EXCLUSIONS),
            ],
        )
        joined = " ".join(run.start_argv(admission))
        for forbidden in ("--linked", "--db-url", "--ignore-health-check", "reset", "--all", "prune"):
            self.assertNotIn(forbidden, joined)

    def test_database_observer_state_requires_exact_full_id_name_image_and_labels(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-observer-state-") as temporary:
            admission = self.make_admission(Path(temporary).resolve())
            contract = run.database_container_contract(admission)
            container_id = "a" * 64
            values = [
                container_id,
                "/" + contract["name"],
                contract["image_id"],
                "running",
                True,
                False,
                0,
                "",
                "2026-09-08T00:00:00Z",
                "0001-01-01T00:00:00Z",
                0,
                "healthy",
                {**contract["required_labels"], "com.docker.compose.service": "db"},
            ]
            raw = "\t".join(json.dumps(value) for value in values).encode()
            selected = run.validate_database_observer_state(raw, contract, container_id)
            self.assertEqual(selected["id"], container_id)
            self.assertEqual(selected["name"], contract["name"])

            for index, value in (
                (0, "b" * 64),
                (1, "/wrong-name"),
                (2, "sha256:" + "b" * 64),
                (12, {"com.supabase.cli.project": run.PROJECT_ID}),
            ):
                with self.subTest(index=index):
                    invalid = list(values)
                    invalid[index] = value
                    invalid_raw = "\t".join(json.dumps(item) for item in invalid).encode()
                    with self.assertRaisesRegex(run.RunnerError, "DATABASE_OBSERVER_STATE_INVALID"):
                        run.validate_database_observer_state(invalid_raw, contract, container_id)

    def test_database_observer_retains_private_log_and_state_and_uses_only_read_commands(self) -> None:
        class LogProcess:
            pid = 321
            returncode = None

            def __init__(self, stdout):
                self.stdout = stdout

            def poll(self):
                return self.returncode

            def wait(self, timeout):
                del timeout
                self.returncode = -run.signal.SIGTERM
                return self.returncode

        with tempfile.TemporaryDirectory(prefix="fresh-observer-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            contract = run.database_container_contract(admission)
            private_dir = Path(admission["paths"]["private_dir"])
            private_dir.mkdir(mode=0o700)
            container_id = "a" * 64
            values = [
                container_id,
                "/" + contract["name"],
                contract["image_id"],
                "running",
                True,
                False,
                0,
                "PRIVATE-SENTINEL",
                "2026-09-08T00:00:00Z",
                "0001-01-01T00:00:00Z",
                0,
                "healthy",
                {**contract["required_labels"], "com.docker.compose.service": "db"},
            ]
            state_raw = "\t".join(json.dumps(value) for value in values).encode()
            capture_argv: list[list[str]] = []

            def capture(kind, argv):
                capture_argv.append(argv)
                if kind == "list":
                    stdout = f'{json.dumps(container_id)}\t{json.dumps(contract["name"])}\n'.encode()
                else:
                    stdout = state_raw
                return run.CommandResult(0, stdout, b"", False)

            read_fd, write_fd = run.os.pipe()
            run.os.write(write_fd, b"PRIVATE-LOG-SENTINEL")
            run.os.close(write_fd)
            process = LogProcess(run.os.fdopen(read_fd, "rb", buffering=0))
            observer = run.DatabaseObserver(admission, "/bound/docker", private_dir)
            signals: list[int] = []

            def killpg(_pid, sig):
                signals.append(sig)
                if sig == 0:
                    raise ProcessLookupError

            with patch.object(observer, "_capture", side_effect=capture), patch.object(
                run.subprocess, "Popen", return_value=process
            ) as popen, patch.object(run.os, "killpg", side_effect=killpg):
                observer.start()
                deadline = time.monotonic() + 1
                while observer.log_process is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                receipt = observer.finish()

            self.assertEqual(receipt["status"], "PASS")
            self.assertEqual(receipt["container_id"], container_id)
            self.assertNotIn("PRIVATE-SENTINEL", json.dumps(receipt))
            self.assertEqual(
                popen.call_args.args[0],
                ["/bound/docker", "logs", "--follow", "--timestamps", container_id],
            )
            self.assertEqual(signals[0], run.signal.SIGTERM)
            self.assertEqual(signals[-1], 0)
            self.assertEqual(capture_argv[0][1:3], ["container", "ls"])
            self.assertIn("--no-trunc", capture_argv[0])
            self.assertIn(f"name=^/{contract['name']}$", capture_argv[0])
            for key, value in sorted(contract["required_labels"].items()):
                self.assertIn(f"label={key}={value}", capture_argv[0])
            self.assertTrue(all(argv[1:3] in (["container", "ls"], ["container", "inspect"]) for argv in capture_argv))
            for name in ("database-observer.log", "database-observer-state.json"):
                path = private_dir / name
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(path.stat().st_nlink, 1)
            self.assertIn("PRIVATE-SENTINEL", (private_dir / "database-observer-state.json").read_text())
            self.assertEqual((private_dir / "database-observer.log").read_bytes(), b"PRIVATE-LOG-SENTINEL")
            process.stdout.close()

    def test_database_observer_rejects_ambiguous_or_truncated_candidates(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-observer-list-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            private_dir = Path(admission["paths"]["private_dir"])
            private_dir.mkdir(mode=0o700)
            observer = run.DatabaseObserver(admission, "/bound/docker", private_dir)
            name = run.database_container_contract(admission)["name"]
            ambiguous = (
                f'{json.dumps("a" * 64)}\t{json.dumps(name)}\n'
                f'{json.dumps("b" * 64)}\t{json.dumps(name)}\n'
            ).encode()
            with patch.object(observer, "_capture", return_value=run.CommandResult(0, ambiguous, b"", False)):
                with self.assertRaisesRegex(run.RunnerError, "DATABASE_OBSERVER_LIST_INVALID"):
                    observer._list_candidate()
            truncated = f'{json.dumps("a" * 12)}\t{json.dumps(name)}\n'.encode()
            with patch.object(observer, "_capture", return_value=run.CommandResult(0, truncated, b"", False)):
                with self.assertRaisesRegex(run.RunnerError, "DATABASE_OBSERVER_LIST_INVALID"):
                    observer._list_candidate()

    def test_database_observer_reap_waits_through_repeated_timeouts(self) -> None:
        class Process:
            pid = 321
            returncode = None

            def __init__(self):
                self.allow_exit = threading.Event()
                self.repeated_timeout = threading.Event()
                self.wait_calls = 0

            def poll(self):
                return self.returncode

            def wait(self, timeout):
                self.wait_calls += 1
                if self.allow_exit.is_set():
                    self.returncode = -run.signal.SIGKILL
                    return self.returncode
                if self.wait_calls >= 2:
                    self.repeated_timeout.set()
                raise run.subprocess.TimeoutExpired(["/bound/docker", "logs"], timeout)

        process = Process()
        signals: list[int] = []

        def killpg(_pid, sig):
            signals.append(sig)
            if sig == 0:
                raise ProcessLookupError

        with patch.object(run.os, "killpg", side_effect=killpg):
            thread = threading.Thread(target=run.DatabaseObserver._terminate_and_reap, args=(process,))
            thread.start()
            self.assertTrue(process.repeated_timeout.wait(1))
            self.assertTrue(thread.is_alive())
            process.allow_exit.set()
            thread.join(1)
        self.assertFalse(thread.is_alive())
        self.assertEqual(signals[:2], [run.signal.SIGTERM, run.signal.SIGKILL])
        self.assertEqual(signals[-1], 0)

    def test_database_observer_enforces_log_bound_while_draining(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-observer-bound-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            private_dir = Path(admission["paths"]["private_dir"])
            private_dir.mkdir(mode=0o700)
            observer = run.DatabaseObserver(admission, "/bound/docker", private_dir)
            read_fd, write_fd = run.os.pipe()
            run.os.write(write_fd, b"0123456789")
            run.os.close(write_fd)

            class Process:
                returncode = 0
                stdout = run.os.fdopen(read_fd, "rb", buffering=0)

            observer.log_process = Process()
            run.os.set_blocking(Process.stdout.fileno(), False)
            path = private_dir / "bounded.log"
            with run.CommandRunner._exclusive(path) as log_file, patch.object(run, "MAX_DATABASE_LOG_BYTES", 4):
                observer._drain_log(log_file)
            Process.stdout.close()
            self.assertEqual(path.read_bytes(), b"0123")
            self.assertEqual(observer.log_bytes, 4)
            self.assertTrue(observer.log_truncated)
            self.assertEqual(observer.failure_code, "DATABASE_OBSERVER_LOG_TOO_LARGE")

    def test_command_and_observer_callers_kill_descendant_after_leader_exits(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-descendant-") as temporary:
            root = Path(temporary).resolve()
            admission = self.make_admission(root)
            private_dir = Path(admission["paths"]["private_dir"])
            private_dir.mkdir(mode=0o700)
            for caller in ("command", "observer"):
                with self.subTest(caller=caller):
                    ready = root / f"{caller}-ready"
                    child_code = (
                        "import signal,sys,time; from pathlib import Path; "
                        "signal.signal(signal.SIGTERM, signal.SIG_IGN); "
                        "Path(sys.argv[1]).write_text('ready'); time.sleep(60)"
                    )
                    leader_code = (
                        "import os,subprocess,sys,time; from pathlib import Path; "
                        "child=subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]],"
                        "stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); "
                        "ready=Path(sys.argv[2]); "
                        "\nwhile not ready.exists(): time.sleep(0.01)\n"
                        "print(os.getpgrp(), child.pid, flush=True)"
                    )
                    argv = [sys.executable, "-c", leader_code, child_code, str(ready)]
                    pgid = child_pid = None
                    try:
                        if caller == "command":
                            runner = run.CommandRunner(private_dir)
                            result = runner.run("descendant", argv, 5)
                        else:
                            observer = run.DatabaseObserver(admission, "/bound/docker", private_dir)
                            result = observer._capture("list", argv)
                        pgid, child_pid = (int(value) for value in result.stdout.decode().split())
                        with self.assertRaises(ProcessLookupError):
                            run.os.kill(child_pid, 0)
                    finally:
                        if pgid is not None:
                            try:
                                run.os.killpg(pgid, run.signal.SIGKILL)
                            except ProcessLookupError:
                                pass

    def test_observed_start_finishes_observer_before_propagating_cli_failure(self) -> None:
        events: list[str] = []

        class Observer:
            def __init__(self, *_args):
                pass

            def start(self):
                events.append("observer-start")

            def finish(self):
                events.append("observer-finish")
                return {"status": "PASS"}

        class Runner:
            private_dir = Path("/private")

            def run(self, *_args):
                events.append("cli")
                raise run.RunnerError("SUPABASE_START_FAILED")

        admission = {"tools": {"supabase": {"path": "/bound/supabase"}}}
        with patch.object(run, "DatabaseObserver", Observer):
            receipt, error = run.run_observed_start(admission, Runner(), "/bound/docker")
        events.append("cleanup")
        self.assertEqual(receipt, {"status": "PASS"})
        self.assertIsInstance(error, run.RunnerError)
        self.assertEqual(error.code, "SUPABASE_START_FAILED")
        self.assertEqual(events, ["observer-start", "cli", "observer-finish", "cleanup"])

    def test_observed_start_rejects_success_without_observed_database(self) -> None:
        class Observer:
            def __init__(self, *_args):
                pass

            def start(self):
                pass

            def finish(self):
                return {"status": "NOT_OBSERVED"}

        class Runner:
            private_dir = Path("/private")

            def run(self, *_args):
                return run.CommandResult(0, b"", b"", False)

        admission = {"tools": {"supabase": {"path": "/bound/supabase"}}}
        with patch.object(run, "DatabaseObserver", Observer):
            receipt, error = run.run_observed_start(admission, Runner(), "/bound/docker")
        self.assertEqual(receipt["status"], "NOT_OBSERVED")
        self.assertIsInstance(error, run.RunnerError)
        self.assertEqual(error.code, "DATABASE_OBSERVER_INCOMPLETE")

    def test_materialize_and_status_argv_use_the_bound_bash_wrapper(self) -> None:
        admission = {
            "tools": {
                "node": {"path": "/bound/node"},
                "supabase": {"path": "/bound/supabase", "version": "2.109.1"},
            }
        }
        self.assertEqual(
            run.supabase_version_argv(admission),
            [run.BASH_PATH, str(run.CANDIDATE_ENV_PATH), "/bound/supabase", "--version"],
        )
        self.assertEqual(
            run.materialize_argv(admission),
            [
                run.BASH_PATH,
                str(run.CANDIDATE_ENV_PATH),
                "/bound/node",
                str(run.PROFILE_PATH),
                "materialize",
                "--profile",
                run.PROFILE,
                "--supabase-version",
                "2.109.1",
                "--workdir",
                str(run.WORKDIR),
            ],
        )
        self.assertEqual(
            run.status_argv(admission),
            [
                run.BASH_PATH,
                str(run.CANDIDATE_ENV_PATH),
                "/bound/supabase",
                "status",
                "--workdir",
                str(run.WORKDIR),
                "--output",
                "json",
            ],
        )

    def test_bash_launches_a_nonexecutable_clean_wrapper(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-wrapper-") as temporary:
            root = Path(temporary)
            private_dir = root / "private"
            private_dir.mkdir()
            wrapper = root / "wrapper.sh"
            wrapper.write_text("printf '%s\\n' \"$1\"\n")
            wrapper.chmod(0o600)
            self.assertFalse(wrapper.stat().st_mode & 0o111)
            runner = run.CommandRunner(private_dir)
            result = runner.run("wrapper-smoke", [run.BASH_PATH, str(wrapper), "2.109.1"], 5)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"2.109.1\n")

    def test_selected_projection_sorts_only_mount_rows(self) -> None:
        first = {
            "cmd": ["postgres", "-c", "x=1"],
            "mounts": [{"Destination": "/b", "RW": False}, {"Destination": "/a", "RW": True}],
        }
        permuted = {
            "cmd": ["postgres", "-c", "x=1"],
            "mounts": list(reversed(first["mounts"])),
        }
        reordered_command = {"cmd": ["-c", "postgres", "x=1"], "mounts": first["mounts"]}
        self.assertEqual(run.selected_sha256(first), run.selected_sha256(permuted))
        self.assertNotEqual(run.selected_sha256(first), run.selected_sha256(reordered_command))
        self.assertNotIn("Config.Env", run.CONTAINER_FORMAT)
        self.assertNotIn("{{json .}}", run.CONTAINER_FORMAT)

    def test_mounts_reject_host_paths_outside_the_fresh_workdir(self) -> None:
        with self.assertRaisesRegex(run.RunnerError, "CONTAINER_MOUNTS_INVALID"):
            run.validate_mounts([{"Type": "bind", "Source": "/private/tmp", "Destination": "/data"}], set())
        with self.assertRaisesRegex(run.RunnerError, "CONTAINER_MOUNTS_INVALID"):
            run.validate_mounts([{"Type": "volume", "Name": "foreign", "Destination": "/data"}], {"allowed"})

    def test_cleanup_stops_only_exact_ids_already_classified_owned(self) -> None:
        fake = FakeCommandRunner()
        owned = [
            {"id": "a" * 64, "name": f"supabase_db_{run.PROJECT_ID}", "state": "running"},
            {"id": "b" * 64, "name": f"supabase_auth_{run.PROJECT_ID}", "state": "exited"},
        ]
        inspected = [
            {**owned[0], "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS), "state": "running"},
            {**owned[0], "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS), "state": "exited"},
            {**owned[1], "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS), "state": "exited"},
            {**owned[1], "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS), "state": "exited"},
        ]
        deltas = {"foreign": [], "owned": {"containers": owned, "networks": [], "volumes": []}}
        final_deltas = {
            "foreign": [],
            "owned": {
                "containers": [{**item, "state": "exited"} for item in owned],
                "networks": [],
                "volumes": [],
            },
        }
        with patch.object(run, "classify_deltas", side_effect=[deltas, final_deltas]), patch.object(run, "docker_selected", side_effect=inspected):
            status, stopped, unresolved = run.cleanup_owned({}, fake, "/bound/docker", {"containers": [], "networks": [], "volumes": []})
        self.assertEqual(status, "PASS")
        self.assertEqual(unresolved, [])
        self.assertEqual({item["id"] for item in stopped}, {"a" * 64, "b" * 64})
        stop_calls = [call for call in fake.calls if call[1:3] == ["container", "stop"]]
        self.assertEqual(stop_calls, [["/bound/docker", "container", "stop", "--time", "10", "a" * 64]])

    def test_cleanup_never_stops_unresolved_identity(self) -> None:
        fake = FakeCommandRunner()
        deltas = {
            "foreign": [{"kind": "container", "identity_sha256": "foreign-id"}],
            "owned": {"containers": [], "networks": [], "volumes": []},
        }
        with patch.object(run, "classify_deltas", return_value=deltas):
            status, stopped, unresolved = run.cleanup_owned({}, fake, "/bound/docker", {"containers": [], "networks": [], "volumes": []})
        self.assertEqual(status, "FAIL")
        self.assertEqual(stopped, [])
        self.assertEqual(unresolved, ["foreign-id", "FINAL_CONTAINMENT_FAILED"])
        self.assertEqual(fake.calls, [])

    def test_random_named_project_helper_is_owned_but_foreign_delta_is_not(self) -> None:
        fake = FakeCommandRunner()
        before = {"containers": [("old", "old")], "networks": [], "volumes": []}
        current = {"containers": [("helper", "random-docker-name"), ("foreign", "foreign-name")], "networks": [], "volumes": []}
        helper = {"id": "h" * 64, "name": "random-docker-name", "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS)}
        foreign = {"id": "f" * 64, "name": "foreign-name", "labels": {}}
        with patch.object(run, "inventory", return_value=current), patch.object(run, "docker_selected", side_effect=[helper, foreign]):
            deltas = run.classify_deltas({}, fake, "/bound/docker", before)
        self.assertEqual([item["name"] for item in deltas["owned"]["containers"]], ["random-docker-name"])
        self.assertEqual(len(deltas["foreign"]), 1)

    def test_network_and_volume_deltas_are_both_classified(self) -> None:
        fake = FakeCommandRunner()
        before = {"containers": [], "networks": [], "volumes": []}
        current = {"containers": [], "networks": [("network", run.NETWORK)], "volumes": [("foreign-volume",)]}
        owned_network = {"id": "n" * 64, "name": run.NETWORK, "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS)}
        foreign_volume = {"name": "foreign-volume", "labels": {}}
        with patch.object(run, "inventory", return_value=current), patch.object(run, "docker_selected", side_effect=[owned_network, foreign_volume]):
            deltas = run.classify_deltas({}, fake, "/bound/docker", before)
        self.assertEqual([item["name"] for item in deltas["owned"]["networks"]], [run.NETWORK])
        self.assertEqual(deltas["owned"]["volumes"], [])
        self.assertEqual(len(deltas["foreign"]), 1)

    def test_preflight_requires_both_project_labels_empty_in_all_namespaces(self) -> None:
        fake = FakeCommandRunner()
        run.require_project_labels_empty(fake, "/bound/docker")
        self.assertEqual(len(fake.calls), 6)
        for key, value in run.OFFICIAL_OWNERSHIP_LABELS.items():
            for kind in ("container", "network", "volume"):
                self.assertTrue(
                    any(call[:3] == ["/bound/docker", kind, "ls"] and f"label={key}={value}" in call for call in fake.calls)
                )

    def test_status_requires_exact_local_endpoints_and_rejects_hosted_or_missing(self) -> None:
        valid = {
            "API_URL": "http://127.0.0.1:58421",
            "DB_URL": "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
            "INBUCKET_URL": "http://127.0.0.1:58424",
            "GRAPHQL_URL": "http://127.0.0.1:58421/graphql/v1",
        }
        self.assertEqual(len(run.validate_status(json.dumps(valid).encode())), 64)
        for invalid in ({}, {**valid, "API_URL": "https://example.com"}, {**valid, "INBUCKET_URL": None}):
            with self.assertRaises(run.RunnerError):
                run.validate_status(json.dumps(invalid).encode())
        with self.assertRaisesRegex(run.RunnerError, "STATUS_JSON_INVALID"):
            run.validate_status(b"not-json")

    def test_migration_history_requires_all_125_exact_ordered_versions(self) -> None:
        versions = run.expected_migration_versions()
        self.assertEqual(len(versions), 125)

        class HistoryRunner:
            def __init__(self, rows: list[str]):
                self.rows = rows

            def run(self, *_args, **_kwargs):
                return run.CommandResult(0, ("\n".join(self.rows) + "\n").encode(), b"", False)

        receipt = run.verify_migration_history(HistoryRunner(versions), "/bound/docker", "d" * 64)
        self.assertEqual(receipt["count"], 125)
        for rows in (versions[:-1], list(reversed(versions)), [*versions, "9999"]):
            with self.assertRaisesRegex(run.RunnerError, "MIGRATION_HISTORY_MISMATCH"):
                run.verify_migration_history(HistoryRunner(rows), "/bound/docker", "d" * 64)

    def test_extra_network_attachment_rejects_complete_state(self) -> None:
        contract = {
            "expected_containers": [
                {
                    "bindings": [],
                    "image_id": "sha256:" + "a" * 64,
                    "image_ref": "supabase/db:fixed",
                    "name": f"supabase_db_{run.PROJECT_ID}",
                    "repo_digest": "supabase/db@sha256:" + "b" * 64,
                    "required_labels": dict(run.OFFICIAL_OWNERSHIP_LABELS),
                    "service": "db",
                }
            ],
            "expected_volumes": [f"supabase_db_{run.PROJECT_ID}"],
        }
        selected = {
            "id": "a" * 64,
            "image_id": "sha256:" + "a" * 64,
            "labels": dict(run.OFFICIAL_OWNERSHIP_LABELS),
            "mounts": [],
            "name": f"supabase_db_{run.PROJECT_ID}",
            "networks": {run.NETWORK: {}, "foreign": {}},
            "ports": {},
            "state": "running",
        }
        deltas = {
            "foreign": [],
            "owned": {
                "containers": [selected],
                "networks": [{"name": run.NETWORK}],
                "volumes": [{"name": f"supabase_db_{run.PROJECT_ID}"}],
            },
        }
        with self.assertRaisesRegex(run.RunnerError, "CREATED_CONTAINER_CONTAINMENT_INVALID"):
            run.validate_fresh_resources(contract, deltas)

    def test_expired_deadline_prevents_subprocess_creation(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-deadline-") as temporary:
            runner = run.CommandRunner(Path(temporary), time.monotonic() - 1)
            with self.assertRaisesRegex(run.RunnerError, "DEADLINE_EXHAUSTED"):
                runner.run("must-not-start", ["/bin/false"], 10)

    def test_command_timeout_is_clamped_to_stage_and_global_deadline(self) -> None:
        class Process:
            returncode = 0
            pid = 123
            wait_timeout = None

            def wait(self, timeout):
                self.wait_timeout = timeout
                return 0

            def poll(self):
                return 0

        process = Process()
        with tempfile.TemporaryDirectory(prefix="fresh-deadline-") as temporary:
            runner = run.CommandRunner(Path(temporary), time.monotonic() + 2)
            runner.set_stage("TEST", time.monotonic() + 1)
            with patch.object(run.subprocess, "Popen", return_value=process), patch.object(
                run.os, "killpg", side_effect=ProcessLookupError
            ):
                runner.run("clamped", ["/bin/false"], 99)
        self.assertIsNotNone(process.wait_timeout)
        self.assertGreater(process.wait_timeout, 0)
        self.assertLessEqual(process.wait_timeout, 1)

    def test_timeout_retains_active_child_until_kill_is_confirmed_reaped(self) -> None:
        class Process:
            pid = 123
            returncode = None

            def __init__(self) -> None:
                self.allow_exit = threading.Event()
                self.repeated_timeout = threading.Event()
                self.wait_calls = 0

            def wait(self, timeout):
                self.wait_calls += 1
                if self.allow_exit.is_set():
                    self.returncode = -9
                    return self.returncode
                if self.wait_calls >= 3:
                    self.repeated_timeout.set()
                raise run.subprocess.TimeoutExpired(["/bin/false"], timeout)

            def poll(self):
                return self.returncode

        process = Process()
        released = threading.Event()
        errors: list[str] = []
        signals: list[int] = []

        def killpg(_pid, sig):
            signals.append(sig)
            if sig == 0:
                raise ProcessLookupError

        with tempfile.TemporaryDirectory(prefix="fresh-reap-") as temporary:
            runner = run.CommandRunner(Path(temporary))

            def invoke() -> None:
                try:
                    runner.run("timed-child", ["/bin/false"], 1)
                except run.RunnerError as error:
                    errors.append(error.code)
                finally:
                    released.set()

            with patch.object(run.subprocess, "Popen", return_value=process) as popen, patch.object(
                run.os, "killpg", side_effect=killpg
            ):
                thread = threading.Thread(target=invoke)
                thread.start()
                self.assertTrue(process.repeated_timeout.wait(1))
                self.assertFalse(released.is_set())
                self.assertIs(runner.active, process)
                self.assertEqual(popen.call_count, 1)
                process.allow_exit.set()
                thread.join(1)

        self.assertFalse(thread.is_alive())
        self.assertTrue(released.is_set())
        self.assertEqual(errors, ["TIMED_CHILD_TIMEOUT"])
        self.assertIsNone(runner.active)
        self.assertEqual(signals[:2], [run.signal.SIGTERM, run.signal.SIGKILL])
        self.assertEqual(signals[-1], 0)

    def test_run_rejects_an_existing_child_before_allocating_or_spawning(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-active-") as temporary:
            private_dir = Path(temporary)
            runner = run.CommandRunner(private_dir)
            runner.active = object()
            with patch.object(run.subprocess, "Popen") as popen:
                with self.assertRaisesRegex(run.RunnerError, "CHILD_STILL_ACTIVE"):
                    runner.run("cleanup", ["/bin/false"], 1)
            popen.assert_not_called()
            self.assertEqual(list(private_dir.iterdir()), [])

    def test_capacity_parsers_require_exact_host_shapes(self) -> None:
        self.assertEqual(run.parse_memory_free_percent(b"System-wide memory free percentage: 42%\n"), 42)
        self.assertEqual(run.parse_swap_used_bytes(b"total = 2048.00M  used = 1.50G  free = 512.00M\n"), int(1.5 * 1024**3))
        with self.assertRaisesRegex(run.RunnerError, "CAPACITY_READ_INVALID"):
            run.parse_memory_free_percent(b"unknown")

    def test_fsync_failure_never_leaves_a_final_pass_receipt(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-result-") as temporary:
            path = Path(temporary) / "result.json"
            with patch.object(run.os, "fsync", side_effect=OSError("synthetic fsync failure")):
                with self.assertRaises(OSError):
                    run.exclusive_json(path, {"status": "PASS"})
            self.assertFalse(path.exists())
            self.assertEqual(list(Path(temporary).glob(".result.json.*.tmp")), [])

    def test_second_directory_fsync_failure_rolls_back_final_and_staging(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-result-") as temporary:
            path = Path(temporary) / "result.json"
            with patch.object(run.os, "fsync", side_effect=[None, None, OSError("synthetic second directory fsync failure"), None]):
                with self.assertRaises(OSError):
                    run.exclusive_json(path, {"status": "PASS"})
            self.assertFalse(path.exists())
            self.assertEqual(list(Path(temporary).glob(".result.json.*.tmp")), [])

    def test_foreign_identity_survives_transient_disappearance_and_is_publishable(self) -> None:
        fake = FakeCommandRunner()
        before = {"containers": [], "networks": [], "volumes": []}
        current = {"containers": [("foreign", "private-name")], "networks": [], "volumes": []}
        empty = {"containers": [], "networks": [], "volumes": []}
        foreign = {"id": "f" * 64, "name": "private-name", "labels": {}}
        identity = run.sha256_bytes(b"container:foreign:private-name")
        with patch.object(run, "inventory", side_effect=[current, empty, empty]), patch.object(run, "docker_selected", return_value=foreign):
            initial = run.classify_deltas({}, fake, "/bound/docker", before)
            self.assertEqual(initial["foreign"], [{"kind": "container", "identity_sha256": identity}])
            status, stopped, unresolved = run.cleanup_owned({}, fake, "/bound/docker", before)
        self.assertEqual(status, "FAIL")
        self.assertEqual(stopped, [])
        self.assertEqual(unresolved, [identity])

        published: list[dict] = []
        result = {"cleanup_unresolved": unresolved, "failure_code": "FOREIGN_RESOURCE_DELTA", "status": "FAIL"}
        with patch.object(run, "exclusive_json", side_effect=lambda _path, value: published.append(dict(value))):
            self.assertEqual(
                run.publish_final_result(Path("/synthetic/result.json"), result, {}, fake, "/bound/docker", before, True),
                "FAIL",
            )
        self.assertEqual(
            published[0]["foreign_resource_identities"],
            [{"kind": "container", "identity_sha256": identity}],
        )
        self.assertNotIn("private-name", json.dumps(published[0]))

    def test_cleanup_discovery_failure_keeps_prior_foreign_identity(self) -> None:
        fake = FakeCommandRunner()
        identity = "a" * 64
        fake.remember_foreign_resources([{"kind": "network", "identity_sha256": identity}])
        with patch.object(run, "classify_deltas", side_effect=run.RunnerError("INVENTORY_FAILED")):
            status, stopped, unresolved = run.cleanup_owned(
                {}, fake, "/bound/docker", {"containers": [], "networks": [], "volumes": []}
            )
        self.assertEqual(status, "FAIL")
        self.assertEqual(stopped, [])
        self.assertEqual(unresolved, [identity, "DISCOVERY_FAILED"])

    def test_result_publication_failure_cleans_up_before_failure_receipt_retry(self) -> None:
        events: list[str] = []
        published: list[dict] = []

        def publish(_path, value):
            published.append(dict(value))
            events.append("publish")
            if len(published) == 1:
                raise OSError("synthetic publish failure")

        def cleanup(*_args):
            events.append("cleanup")
            return "PASS", [{"id": "a" * 64, "name": "owned"}], []

        def protected(*_args):
            events.append("protected")
            return {}

        result = {"failure_code": None, "status": "PASS"}
        fake = FakeCommandRunner()
        with patch.object(run, "exclusive_json", side_effect=publish), patch.object(run, "cleanup_owned", side_effect=cleanup), patch.object(run, "protected_snapshot", side_effect=protected):
            status = run.publish_final_result(
                Path("/synthetic/result.json"),
                result,
                {},
                fake,
                "/bound/docker",
                {"containers": [], "networks": [], "volumes": []},
                True,
            )
        self.assertEqual(status, "FAIL")
        self.assertEqual(events, ["publish", "cleanup", "protected", "publish"])
        self.assertEqual(published[1]["failure_code"], "RESULT_PUBLISH_FAILED")
        self.assertEqual(published[1]["status"], "FAIL")

    def test_result_writer_is_exclusive_and_private(self) -> None:
        with tempfile.TemporaryDirectory(prefix="fresh-result-") as temporary:
            path = Path(temporary) / "result.json"
            run.exclusive_json(path, {"status": "FAIL", "failure_code": "SAFE_CODE"})
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(path.stat().st_nlink, 1)
            self.assertEqual(list(Path(temporary).glob(".result.json.*.tmp")), [])
            self.assertEqual(json.loads(path.read_text())["failure_code"], "SAFE_CODE")
            with self.assertRaises(FileExistsError):
                run.exclusive_json(path, {"status": "PASS"})


if __name__ == "__main__":
    unittest.main()
