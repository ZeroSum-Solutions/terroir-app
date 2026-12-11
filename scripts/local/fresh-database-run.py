#!/usr/bin/env python3
"""One-shot controller for the reviewed fresh-20260908-a2 local profile.

The module is intentionally fixed to one profile.  It performs no action unless
an independently reviewed runtime admission binds its source, tools, inputs,
images, resource names, limits, and protected-resource projections.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlparse


REPO_ROOT = Path(__file__).resolve().parents[2]
PROFILE = "fresh-20260908-a2"
PROJECT_ID = "terroir-rebuild-fresh-20260908-a2"
WORKDIR = REPO_ROOT / ".tmp/fresh-db-20260908-a2-eof1"
NETWORK = "terroir-rebuild-fresh-20260908-a2-loopback"
LEASE_PATH = REPO_ROOT / ".tmp/candidate-runtime.lock"
PROFILE_PATH = REPO_ROOT / "scripts/local/fresh-database-profile.mjs"
CANDIDATE_ENV_PATH = REPO_ROOT / "scripts/local/candidate-env.sh"
CANDIDATE_TARGET_PATH = REPO_ROOT / "scripts/local/candidate-target.mjs"
CONFIG_PATH = REPO_ROOT / "supabase/fresh/config.toml"
MANIFEST_PATH = REPO_ROOT / "supabase/fresh/migration-manifest.json"
PORTS = (3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429)
EXCLUSIONS = (
    "analytics",
    "edge-runtime",
    "functions",
    "imgproxy",
    "meta",
    "realtime",
    "studio",
    "vector",
)
SERVICES = ("auth", "db", "inbucket", "kong", "rest", "storage")
EXPECTED_IMAGE_REFS = {
    "auth": "public.ecr.aws/supabase/gotrue:v2.192.0",
    "db": "public.ecr.aws/supabase/postgres:17.6.1.143",
    "inbucket": "public.ecr.aws/supabase/mailpit:v1.30.2",
    "kong": "public.ecr.aws/supabase/kong:2.8.1",
    "rest": "public.ecr.aws/supabase/postgrest:v14.14",
    "storage": "public.ecr.aws/supabase/storage-api:v1.62.5",
}
START_TIMEOUT_SECONDS = 900
POSTFLIGHT_TIMEOUT_SECONDS = 300
CLEANUP_TIMEOUT_SECONDS = 300
PRESTART_TIMEOUT_SECONDS = 300
MIN_REMAINING_SECONDS = 1800
MAX_PROTECTED_RESOURCES = 128
MAX_EXPECTED_VOLUMES = 8
MAX_RESOURCE_DELTAS = 24
MAX_CAPTURE_BYTES = 4 * 1024 * 1024
MAX_DATABASE_LOG_BYTES = 32 * 1024 * 1024
BASH_PATH = "/bin/bash"
RESULT_SCHEMA = "fresh-database-runtime-result-v1"
ADMISSION_SCHEMA = "fresh-database-runtime-admission-v1"
DATABASE_OBSERVER_SCHEMA = "fresh-database-observer-v1"
OFFICIAL_OWNERSHIP_LABELS = {
    "com.docker.compose.project": PROJECT_ID,
    "com.supabase.cli.project": PROJECT_ID,
}
NETWORK_LABELS = {
    **OFFICIAL_OWNERSHIP_LABELS,
    "terroir.fresh.attempt": "fresh-db-20260908-a2-eof1",
    "terroir.fresh.profile": PROFILE,
}

SOURCE_PATHS = {
    "runner": Path(__file__).resolve(),
    "profile": PROFILE_PATH,
    "candidate_env": CANDIDATE_ENV_PATH,
    "candidate_target": CANDIDATE_TARGET_PATH,
    "config": CONFIG_PATH,
    "migration_manifest": MANIFEST_PATH,
}

ALLOWED_ENV = {
    "DO_NOT_TRACK",
    "HOME",
    "LANG",
    "LC_CTYPE",
    "NEXT_TELEMETRY_DISABLED",
    "PATH",
    "PUPPETEER_SKIP_DOWNLOAD",
    "PWD",
    "SHLVL",
    "TMPDIR",
    "_",
    "__CF_USER_TEXT_ENCODING",
}

CONTAINER_FORMAT = "\t".join(
    (
        "{{json .Id}}",
        "{{json .Name}}",
        "{{json .Image}}",
        "{{json .State.Status}}",
        "{{json .Config.Labels}}",
        "{{json .Config.Entrypoint}}",
        "{{json .Config.Cmd}}",
        "{{json .Path}}",
        "{{json .Args}}",
        "{{json .Mounts}}",
        "{{json .NetworkSettings.Networks}}",
        "{{json .NetworkSettings.Ports}}",
    )
)
CONTAINER_FIELDS = (
    "id",
    "name",
    "image_id",
    "state",
    "labels",
    "entrypoint",
    "cmd",
    "path",
    "args",
    "mounts",
    "networks",
    "ports",
)
VOLUME_FORMAT = "\t".join(
    (
        "{{json .Name}}",
        "{{json .Driver}}",
        "{{json .Labels}}",
        "{{json .Options}}",
        "{{json .Mountpoint}}",
        "{{json .Scope}}",
    )
)
VOLUME_FIELDS = ("name", "driver", "labels", "options", "mountpoint", "scope")
NETWORK_FORMAT = "\t".join(
    (
        "{{json .Id}}",
        "{{json .Name}}",
        "{{json .Driver}}",
        "{{json .Internal}}",
        "{{json .Attachable}}",
        "{{json .Ingress}}",
        "{{json .Labels}}",
        "{{json .Options}}",
        "{{json .IPAM}}",
    )
)
NETWORK_FIELDS = (
    "id",
    "name",
    "driver",
    "internal",
    "attachable",
    "ingress",
    "labels",
    "options",
    "ipam",
)
DATABASE_OBSERVER_FORMAT = "\t".join(
    (
        "{{json .Id}}",
        "{{json .Name}}",
        "{{json .Image}}",
        "{{json .State.Status}}",
        "{{json .State.Running}}",
        "{{json .State.OOMKilled}}",
        "{{json .State.ExitCode}}",
        "{{json .State.Error}}",
        "{{json .State.StartedAt}}",
        "{{json .State.FinishedAt}}",
        "{{json .RestartCount}}",
        "{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}",
        "{{json .Config.Labels}}",
    )
)
DATABASE_OBSERVER_FIELDS = (
    "id",
    "name",
    "image_id",
    "status",
    "running",
    "oom_killed",
    "exit_code",
    "error",
    "started_at",
    "finished_at",
    "restart_count",
    "health",
    "labels",
)


class RunnerError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class RunnerInterrupted(BaseException):
    pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_path(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_regular_bytes(path: Path, code: str) -> bytes:
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError as error:
        raise RunnerError(code) from error
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise RunnerError(code)
        chunks: list[bytes] = []
        while True:
            chunk = os.read(fd, 1024 * 1024)
            if not chunk:
                break
            chunks.append(chunk)
        return b"".join(chunks)
    finally:
        os.close(fd)


def exact_keys(value: Any, keys: Iterable[str], code: str) -> dict[str, Any]:
    expected = sorted(keys)
    if not isinstance(value, dict) or sorted(value) != expected:
        raise RunnerError(code)
    return value


def exact_directory(path: Path, code: str) -> None:
    try:
        info = path.lstat()
        resolved = path.resolve(strict=True)
    except OSError as error:
        raise RunnerError(code) from error
    if not stat.S_ISDIR(info.st_mode) or resolved != path:
        raise RunnerError(code)


def json_bytes(value: Any) -> bytes:
    return (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()


def canonicalize_selected(value: Any, parent: str = "") -> Any:
    if isinstance(value, dict):
        return {key: canonicalize_selected(value[key], key) for key in sorted(value)}
    if isinstance(value, list):
        rows = [canonicalize_selected(item, parent) for item in value]
        if parent == "mounts":
            return sorted(rows, key=lambda item: json.dumps(item, sort_keys=True, separators=(",", ":")))
        return rows
    return value


def selected_sha256(value: Any) -> str:
    return sha256_bytes(json_bytes(canonicalize_selected(value)))


def parse_selected(raw: bytes, fields: tuple[str, ...], code: str) -> dict[str, Any]:
    try:
        line = raw.decode("utf-8", "strict").strip()
        parts = line.split("\t")
        if len(parts) != len(fields):
            raise ValueError
        values = [json.loads(part) for part in parts]
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
        raise RunnerError(code) from error
    selected = dict(zip(fields, values, strict=True))
    if "name" in selected and isinstance(selected["name"], str):
        selected["name"] = selected["name"].removeprefix("/")
    return canonicalize_selected(selected)


def parse_inventory(raw: bytes, columns: int, code: str) -> list[tuple[str, ...]]:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise RunnerError(code) from error
    rows: list[tuple[str, ...]] = []
    seen: set[tuple[str, ...]] = set()
    for line in text.splitlines():
        parts = line.split("\t")
        if len(parts) != columns:
            raise RunnerError(code)
        try:
            row = tuple(json.loads(part) for part in parts)
        except json.JSONDecodeError as error:
            raise RunnerError(code) from error
        if any(not isinstance(item, str) or not item for item in row) or row in seen:
            raise RunnerError(code)
        seen.add(row)
        rows.append(row)
    return rows


@dataclass(frozen=True)
class CommandResult:
    returncode: int
    stdout: bytes
    stderr: bytes
    timed_out: bool


def terminate_and_reap_process_group(process: subprocess.Popen[bytes], wait_seconds: int) -> None:
    pgid = process.pid
    pending: BaseException | None = None
    if process.poll() is None:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except BaseException as error:
            pending = error
        try:
            process.wait(timeout=wait_seconds)
        except subprocess.TimeoutExpired:
            pass
        except BaseException as error:
            pending = pending or error
    if process.poll() is None:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except BaseException as error:
            pending = pending or error
        while process.poll() is None:
            try:
                process.wait(timeout=wait_seconds)
            except subprocess.TimeoutExpired:
                continue
            except BaseException as error:
                pending = pending or error
                continue
    while True:
        try:
            os.killpg(pgid, 0)
        except ProcessLookupError:
            break
        except BaseException as error:
            pending = pending or error
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            continue
        except BaseException as error:
            pending = pending or error
        try:
            time.sleep(0.05)
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending


class CommandRunner:
    def __init__(self, private_dir: Path, global_deadline: float = float("inf")):
        self.private_dir = private_dir
        self.global_deadline = global_deadline
        self.stage_deadline = global_deadline
        self.stage = "UNSET"
        self.sequence = 0
        self.receipts: list[dict[str, Any]] = []
        self.active: subprocess.Popen[bytes] | None = None
        self._foreign_resource_identities: set[tuple[str, str]] = set()

    @staticmethod
    def _exclusive(path: Path):
        fd = os.open(
            path,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
            0o600,
        )
        return os.fdopen(fd, "wb", buffering=0)

    def set_stage(self, stage: str, deadline: float) -> None:
        self.stage = stage
        self.stage_deadline = min(deadline, self.global_deadline)

    def run(
        self,
        label: str,
        argv: list[str],
        timeout: int,
        *,
        check: bool = True,
    ) -> CommandResult:
        if not label or any(not isinstance(item, str) or not item for item in argv):
            raise RunnerError("COMMAND_INVALID")
        if self.active is not None:
            raise RunnerError("CHILD_STILL_ACTIVE")
        remaining = min(self.stage_deadline, self.global_deadline) - time.monotonic()
        if remaining <= 0:
            raise RunnerError(f"{self.stage}_DEADLINE_EXHAUSTED")
        timeout = min(timeout, remaining)
        self.sequence += 1
        prefix = f"{self.sequence:03d}-{label}"
        stdout_path = self.private_dir / f"{prefix}.stdout"
        stderr_path = self.private_dir / f"{prefix}.stderr"
        started = time.monotonic()
        timed_out = False
        interrupted = False
        returncode = -1
        with self._exclusive(stdout_path) as stdout_file, self._exclusive(stderr_path) as stderr_file:
            try:
                self.active = subprocess.Popen(
                    argv,
                    stdin=subprocess.DEVNULL,
                    stdout=stdout_file,
                    stderr=stderr_file,
                    shell=False,
                    close_fds=True,
                    start_new_session=True,
                )
                try:
                    returncode = self.active.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    timed_out = True
                except BaseException:
                    interrupted = True
                    raise
            finally:
                process = self.active
                if process is not None:
                    try:
                        self._reap_active()
                    finally:
                        if process.poll() is not None:
                            returncode = process.returncode
                            self.active = None
        stdout_size = stdout_path.stat().st_size
        stderr_size = stderr_path.stat().st_size
        stdout_hash = sha256_path(stdout_path)
        stderr_hash = sha256_path(stderr_path)
        stdout = stdout_path.read_bytes() if stdout_size <= MAX_CAPTURE_BYTES else b""
        stderr = stderr_path.read_bytes() if stderr_size <= MAX_CAPTURE_BYTES else b""
        receipt = {
            "argv": argv,
            "elapsed_ms": int((time.monotonic() - started) * 1000),
            "interrupted": interrupted,
            "label": label,
            "returncode": returncode,
            "stderr_bytes": stderr_size,
            "stderr_sha256": stderr_hash,
            "stdout_bytes": stdout_size,
            "stdout_sha256": stdout_hash,
            "timed_out": timed_out,
            "stage": self.stage,
        }
        self.receipts.append(receipt)
        if stdout_size > MAX_CAPTURE_BYTES or stderr_size > MAX_CAPTURE_BYTES:
            raise RunnerError("COMMAND_OUTPUT_TOO_LARGE")
        if timed_out:
            raise RunnerError(f"{label.upper().replace('-', '_')}_TIMEOUT")
        if check and returncode != 0:
            raise RunnerError(f"{label.upper().replace('-', '_')}_FAILED")
        return CommandResult(returncode, stdout, stderr, timed_out)

    def _reap_active(self) -> None:
        process = self.active
        if process is None:
            return
        terminate_and_reap_process_group(process, 10)

    def remember_foreign_resources(self, items: Iterable[dict[str, str]]) -> None:
        for item in items:
            self._foreign_resource_identities.add((item["kind"], item["identity_sha256"]))

    def foreign_resource_identities(self) -> list[dict[str, str]]:
        return [
            {"kind": kind, "identity_sha256": identity_sha256}
            for kind, identity_sha256 in sorted(self._foreign_resource_identities)
        ]


def database_container_contract(admission: dict[str, Any]) -> dict[str, Any]:
    matches = [item for item in admission["expected_containers"] if item["service"] == "db"]
    if len(matches) != 1 or matches[0]["name"] != f"supabase_db_{PROJECT_ID}":
        raise RunnerError("DATABASE_OBSERVER_CONTRACT_INVALID")
    return matches[0]


def validate_database_observer_state(
    raw: bytes,
    contract: dict[str, Any],
    expected_id: str,
) -> dict[str, Any]:
    selected = parse_selected(raw, DATABASE_OBSERVER_FIELDS, "DATABASE_OBSERVER_STATE_INVALID")
    if (
        not re.fullmatch(r"[0-9a-f]{64}", expected_id)
        or selected["id"] != expected_id
        or selected["name"] != contract["name"]
        or selected["image_id"] != contract["image_id"]
        or not isinstance(selected["labels"], dict)
        or not labels_contain(selected["labels"], contract["required_labels"])
        or selected["status"] not in ("created", "running", "paused", "restarting", "removing", "exited", "dead")
        or not isinstance(selected["running"], bool)
        or not isinstance(selected["oom_killed"], bool)
        or isinstance(selected["exit_code"], bool)
        or not isinstance(selected["exit_code"], int)
        or not isinstance(selected["error"], str)
        or not isinstance(selected["started_at"], str)
        or not isinstance(selected["finished_at"], str)
        or isinstance(selected["restart_count"], bool)
        or not isinstance(selected["restart_count"], int)
        or (selected["health"] is not None and not isinstance(selected["health"], str))
    ):
        raise RunnerError("DATABASE_OBSERVER_STATE_INVALID")
    return selected


class DatabaseObserver:
    """Retain one exact fresh database container's logs through CLI cleanup."""

    def __init__(self, admission: dict[str, Any], docker: str, private_dir: Path):
        self.docker = docker
        self.private_dir = private_dir
        self.contract = database_container_contract(admission)
        self.log_path = private_dir / "database-observer.log"
        self.state_path = private_dir / "database-observer-state.json"
        self.stop_event = threading.Event()
        self.ready_event = threading.Event()
        self.thread = threading.Thread(target=self._watch, name="fresh-database-observer", daemon=False)
        self.active: subprocess.Popen[bytes] | None = None
        self.log_process: subprocess.Popen[bytes] | None = None
        self.container_id: str | None = None
        self.snapshots: list[dict[str, Any]] = []
        self.probe_counts = {"inspect": 0, "list": 0}
        self.inspect_unavailable = False
        self.failure_code: str | None = None
        self.log_bytes = 0
        self.log_returncode: int | None = None
        self.log_truncated = False
        self.public_receipt: dict[str, Any] | None = None

    @staticmethod
    def _terminate_and_reap(process: subprocess.Popen[bytes]) -> None:
        terminate_and_reap_process_group(process, 5)

    def _capture(self, kind: str, argv: list[str]) -> CommandResult:
        if self.active is not None:
            raise RunnerError("DATABASE_OBSERVER_CHILD_ACTIVE")
        timed_out = False
        process = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            close_fds=True,
            start_new_session=True,
        )
        self.active = process
        try:
            try:
                stdout, stderr = process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                timed_out = True
                stdout, stderr = b"", b""
            finally:
                self._terminate_and_reap(process)
        finally:
            if process.poll() is not None:
                self.active = None
        self.probe_counts[kind] += 1
        if timed_out:
            raise RunnerError("DATABASE_OBSERVER_COMMAND_TIMEOUT")
        if len(stdout) > MAX_CAPTURE_BYTES or len(stderr) > MAX_CAPTURE_BYTES:
            raise RunnerError("DATABASE_OBSERVER_OUTPUT_TOO_LARGE")
        return CommandResult(process.returncode, stdout, stderr, False)

    def _list_candidate(self) -> str | None:
        argv = [self.docker, "container", "ls", "-a", "--no-trunc"]
        for key, value in sorted(self.contract["required_labels"].items()):
            argv.extend(("--filter", f"label={key}={value}"))
        argv.extend(
            (
                "--filter",
                f"name=^/{self.contract['name']}$",
                "--format",
                "{{json .ID}}\t{{json .Names}}",
            )
        )
        result = self._capture("list", argv)
        if result.returncode != 0:
            raise RunnerError("DATABASE_OBSERVER_LIST_FAILED")
        rows = parse_inventory(result.stdout, 2, "DATABASE_OBSERVER_LIST_INVALID")
        if len(rows) > 1:
            raise RunnerError("DATABASE_OBSERVER_LIST_INVALID")
        if not rows:
            return None
        container_id, name = rows[0]
        if name != self.contract["name"] or not re.fullmatch(r"[0-9a-f]{64}", container_id):
            raise RunnerError("DATABASE_OBSERVER_LIST_INVALID")
        return container_id

    def _inspect(self, required: bool) -> bool:
        if self.container_id is None:
            raise RunnerError("DATABASE_OBSERVER_STATE_INVALID")
        result = self._capture(
            "inspect",
            [
                self.docker,
                "container",
                "inspect",
                "--format",
                DATABASE_OBSERVER_FORMAT,
                self.container_id,
            ],
        )
        if result.returncode != 0:
            if required:
                raise RunnerError("DATABASE_OBSERVER_INSPECT_FAILED")
            self.inspect_unavailable = True
            return False
        selected = validate_database_observer_state(result.stdout, self.contract, self.container_id)
        if not self.snapshots or selected != self.snapshots[-1]:
            self.snapshots.append(selected)
        return True

    def _drain_log(self, log_file: Any) -> None:
        if self.log_process is None or self.log_process.stdout is None:
            return
        while True:
            try:
                chunk = os.read(self.log_process.stdout.fileno(), 64 * 1024)
            except BlockingIOError:
                return
            if not chunk:
                return
            remaining = max(0, MAX_DATABASE_LOG_BYTES - self.log_bytes)
            retained = chunk[:remaining]
            while retained:
                written = os.write(log_file.fileno(), retained)
                if written < 1:
                    raise OSError("short database observer log write")
                self.log_bytes += written
                retained = retained[written:]
            if len(chunk) > remaining:
                self.log_truncated = True
                self.failure_code = self.failure_code or "DATABASE_OBSERVER_LOG_TOO_LARGE"

    def _watch(self) -> None:
        log_file = None
        try:
            log_file = CommandRunner._exclusive(self.log_path)
            while not self.stop_event.is_set():
                candidate = self._list_candidate()
                self.ready_event.set()
                if candidate is None:
                    self.stop_event.wait(0.1)
                    continue
                self.container_id = candidate
                self._inspect(required=True)
                self.log_process = subprocess.Popen(
                    [self.docker, "logs", "--follow", "--timestamps", candidate],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    shell=False,
                    close_fds=True,
                    start_new_session=True,
                )
                if self.log_process.stdout is None:
                    raise RunnerError("DATABASE_OBSERVER_LOG_FAILED")
                os.set_blocking(self.log_process.stdout.fileno(), False)
                while not self.stop_event.is_set() and self.log_process.poll() is None:
                    self._drain_log(log_file)
                    self._inspect(required=False)
                    self.stop_event.wait(0.1)
                self._drain_log(log_file)
                ended_before_stop = not self.stop_event.is_set()
                if ended_before_stop and self._inspect(required=False):
                    raise RunnerError("DATABASE_OBSERVER_LOG_FAILED")
                break
        except RunnerError as error:
            self.failure_code = error.code
        except BaseException:
            self.failure_code = "DATABASE_OBSERVER_FAILED"
        finally:
            self.ready_event.set()
            if self.log_process is not None:
                try:
                    self._drain_log(log_file)
                    self._terminate_and_reap(self.log_process)
                    self._drain_log(log_file)
                    self.log_returncode = self.log_process.returncode
                except BaseException:
                    self.failure_code = self.failure_code or "DATABASE_OBSERVER_REAP_FAILED"
            if self.active is not None:
                try:
                    self._terminate_and_reap(self.active)
                except BaseException:
                    self.failure_code = self.failure_code or "DATABASE_OBSERVER_REAP_FAILED"
                finally:
                    if self.active.poll() is not None:
                        self.active = None
            if log_file is not None:
                try:
                    os.fsync(log_file.fileno())
                except BaseException:
                    self.failure_code = self.failure_code or "DATABASE_OBSERVER_LOG_SYNC_FAILED"
                finally:
                    log_file.close()

    def start(self) -> None:
        self.thread.start()
        if not self.ready_event.wait(10) or self.failure_code is not None:
            self.finish()
            raise RunnerError("DATABASE_OBSERVER_START_FAILED")

    def finish(self) -> dict[str, Any]:
        if self.public_receipt is not None:
            return self.public_receipt
        self.stop_event.set()
        pending: BaseException | None = None
        while self.thread.is_alive():
            try:
                self.thread.join(timeout=5)
            except BaseException as error:
                pending = pending or error
        if not self.log_path.exists():
            raise RunnerError("DATABASE_OBSERVER_EVIDENCE_INVALID")
        log_info = self.log_path.lstat()
        if (
            not stat.S_ISREG(log_info.st_mode)
            or log_info.st_nlink != 1
            or log_info.st_mode & 0o777 != 0o600
            or log_info.st_size > MAX_DATABASE_LOG_BYTES
        ):
            raise RunnerError("DATABASE_OBSERVER_EVIDENCE_INVALID")
        status = "FAIL" if self.failure_code else ("PASS" if self.container_id else "NOT_OBSERVED")
        state = {
            "container_id": self.container_id,
            "failure_code": self.failure_code,
            "inspect_unavailable": self.inspect_unavailable,
            "log_bytes": self.log_bytes,
            "log_returncode": self.log_returncode,
            "log_truncated": self.log_truncated,
            "probe_counts": self.probe_counts,
            "schema": DATABASE_OBSERVER_SCHEMA,
            "snapshots": self.snapshots,
            "status": status,
        }
        exclusive_json(self.state_path, state)
        self.public_receipt = {
            "container_id": self.container_id,
            "failure_code": self.failure_code,
            "log_bytes": log_info.st_size,
            "log_sha256": sha256_path(self.log_path),
            "log_truncated": self.log_truncated,
            "state_bytes": self.state_path.stat().st_size,
            "state_sha256": sha256_path(self.state_path),
            "status": status,
        }
        if pending is not None:
            raise pending
        return self.public_receipt


def assert_clean_environment(env: dict[str, str]) -> None:
    if any(key not in ALLOWED_ENV for key in env):
        raise RunnerError("ENVIRONMENT_NOT_CLEAN")


def read_json_file(path: Path, expected_sha256: str, code: str) -> dict[str, Any]:
    data = read_regular_bytes(path, code)
    if sha256_bytes(data) != expected_sha256:
        raise RunnerError(code)
    try:
        value = json.loads(data.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RunnerError(code) from error
    if not isinstance(value, dict):
        raise RunnerError(code)
    return value


def validate_admission(admission: dict[str, Any]) -> dict[str, Any]:
    exact_keys(
        admission,
        (
            "attempt",
            "capacity",
            "deadline_epoch",
            "expected_containers",
            "expected_volumes",
            "lease",
            "limits",
            "migration_count",
            "network_labels",
            "ownership_labels",
            "paths",
            "profile",
            "project_id",
            "protected_resources",
            "receipts",
            "schema",
            "source_sha256",
            "tools",
            "verdict",
        ),
        "ADMISSION_FIELDS_INVALID",
    )
    if (
        admission["schema"] != ADMISSION_SCHEMA
        or admission["verdict"] != "PASS"
        or admission["profile"] != PROFILE
        or admission["project_id"] != PROJECT_ID
        or admission["attempt"] != "fresh-db-20260908-a2-eof1"
        or admission["migration_count"] != 125
        or not isinstance(admission["deadline_epoch"], int)
    ):
        raise RunnerError("ADMISSION_IDENTITY_INVALID")
    exact_keys(
        admission["limits"],
        (
            "cleanup_timeout_seconds",
            "max_expected_volumes",
            "max_protected_resources",
            "max_resource_deltas",
            "min_remaining_seconds",
            "postflight_timeout_seconds",
            "prestart_timeout_seconds",
            "start_timeout_seconds",
        ),
        "ADMISSION_LIMITS_INVALID",
    )
    if admission["limits"] != {
        "cleanup_timeout_seconds": CLEANUP_TIMEOUT_SECONDS,
        "max_expected_volumes": MAX_EXPECTED_VOLUMES,
        "max_protected_resources": MAX_PROTECTED_RESOURCES,
        "max_resource_deltas": MAX_RESOURCE_DELTAS,
        "min_remaining_seconds": MIN_REMAINING_SECONDS,
        "postflight_timeout_seconds": POSTFLIGHT_TIMEOUT_SECONDS,
        "prestart_timeout_seconds": PRESTART_TIMEOUT_SECONDS,
        "start_timeout_seconds": START_TIMEOUT_SECONDS,
    }:
        raise RunnerError("ADMISSION_LIMITS_INVALID")
    if admission["deadline_epoch"] - int(time.time()) < MIN_REMAINING_SECONDS:
        raise RunnerError("ADMISSION_TIME_INSUFFICIENT")

    lease = exact_keys(admission["lease"], ("device", "inode", "path", "sha256"), "LEASE_BINDING_UNAVAILABLE")
    if (
        lease["path"] != str(LEASE_PATH)
        or isinstance(lease["device"], bool)
        or not isinstance(lease["device"], int)
        or isinstance(lease["inode"], bool)
        or not isinstance(lease["inode"], int)
        or not isinstance(lease["sha256"], str)
        or len(lease["sha256"]) != 64
    ):
        raise RunnerError("LEASE_BINDING_UNAVAILABLE")

    exact_keys(admission["paths"], ("private_dir", "result_path", "state_root"), "ADMISSION_PATHS_INVALID")
    state_root = Path(admission["paths"]["state_root"])
    private_dir = Path(admission["paths"]["private_dir"])
    result_path = Path(admission["paths"]["result_path"])
    if (
        not state_root.is_absolute()
        or not private_dir.is_absolute()
        or not result_path.is_absolute()
        or private_dir.parent != state_root / "private"
        or result_path.parent != state_root / "proof"
        or private_dir.name != "fresh-db-20260908-a2-eof1"
        or result_path.name != "fresh-db-20260908-a2-eof1-result.json"
    ):
        raise RunnerError("ADMISSION_PATHS_INVALID")
    exact_directory(state_root, "STATE_ROOT_INVALID")
    exact_directory(private_dir.parent, "PRIVATE_PARENT_INVALID")
    exact_directory(result_path.parent, "PROOF_PARENT_INVALID")
    for directory, maximum_mode in ((state_root, 0o755), (private_dir.parent, 0o700), (result_path.parent, 0o755)):
        info = directory.stat()
        if info.st_uid != os.geteuid() or info.st_mode & 0o022 or (info.st_mode & 0o777) > maximum_mode:
            raise RunnerError("OUTPUT_PARENT_PERMISSIONS_INVALID")
    if private_dir.exists() or result_path.exists():
        raise RunnerError("OUTPUT_NOT_FRESH")

    source_hashes = exact_keys(admission["source_sha256"], SOURCE_PATHS, "SOURCE_BINDING_INVALID")
    for name, path in SOURCE_PATHS.items():
        expected = source_hashes[name]
        if not isinstance(expected, str) or sha256_bytes(read_regular_bytes(path, "SOURCE_BINDING_INVALID")) != expected:
            raise RunnerError("SOURCE_BINDING_INVALID")

    exact_keys(admission["receipts"], ("capacity", "platform_images", "source_review"), "RECEIPTS_INVALID")
    receipt_values: dict[str, dict[str, Any]] = {}
    for kind, receipt in admission["receipts"].items():
        exact_keys(receipt, ("path", "sha256"), "RECEIPTS_INVALID")
        if not isinstance(receipt["path"], str) or not isinstance(receipt["sha256"], str):
            raise RunnerError("RECEIPTS_INVALID")
        receipt_path = Path(receipt["path"])
        info = receipt_path.lstat()
        if info.st_uid != os.geteuid() or info.st_mode & 0o777 != 0o600:
            raise RunnerError("RECEIPTS_INVALID")
        receipt_values[kind] = read_json_file(receipt_path, receipt["sha256"], "RECEIPTS_INVALID")
    review_spec = admission["receipts"]["source_review"]
    review = read_json_file(Path(review_spec["path"]), review_spec["sha256"], "SOURCE_REVIEW_INVALID")
    if (
        review.get("verdict") != "PASS"
        or review.get("role") != "independent"
        or review.get("runner_sha256") != source_hashes["runner"]
        or review.get("profile_sha256") != source_hashes["profile"]
    ):
        raise RunnerError("SOURCE_REVIEW_INVALID")

    now = int(time.time())
    capacity_receipt = receipt_values["capacity"]
    if (
        capacity_receipt.get("verdict") != "PASS"
        or capacity_receipt.get("profile") != PROFILE
        or not isinstance(capacity_receipt.get("captured_epoch"), int)
        or not 0 <= now - capacity_receipt["captured_epoch"] <= 900
        or capacity_receipt.get("free_disk_bytes", 0) < admission["capacity"]["min_free_disk_bytes"]
        or capacity_receipt.get("docker_memory_bytes", 0) < admission["capacity"]["min_docker_memory_bytes"]
        or capacity_receipt.get("running_containers", admission["capacity"]["max_running_containers"] + 1) > admission["capacity"]["max_running_containers"]
        or capacity_receipt.get("memory_free_percent", 0) < admission["capacity"]["min_memory_free_percent"]
        or capacity_receipt.get("swap_used_bytes", admission["capacity"]["max_swap_used_bytes"] + 1) > admission["capacity"]["max_swap_used_bytes"]
    ):
        raise RunnerError("CAPACITY_RECEIPT_INVALID")
    images_receipt = receipt_values["platform_images"]
    if (
        images_receipt.get("verdict") != "PASS"
        or images_receipt.get("profile") != PROFILE
        or images_receipt.get("supabase_cli_version") != "2.109.1"
        or not isinstance(images_receipt.get("captured_epoch"), int)
        or not 0 <= now - images_receipt["captured_epoch"] <= 900
        or images_receipt.get("services") != [
            {
                "cached": True,
                "image_id": item["image_id"],
                "image_ref": item["image_ref"],
                "platform": "linux/arm64",
                "repo_digest": item["repo_digest"],
                "service": item["service"],
            }
            for item in admission["expected_containers"]
        ]
    ):
        raise RunnerError("PLATFORM_IMAGES_RECEIPT_INVALID")

    validate_tool_contract(admission["tools"])
    validate_resource_contract(admission)
    validate_capacity_contract(admission["capacity"])
    return admission


def validate_tool_contract(tools: Any) -> None:
    exact_keys(tools, ("docker", "node", "supabase", "supabase_go"), "TOOLS_INVALID")
    for name in ("node", "supabase"):
        tool = exact_keys(tools[name], ("path", "resolved_path", "sha256", "version"), "TOOLS_INVALID")
        if not all(isinstance(tool[key], str) and tool[key] for key in tool):
            raise RunnerError("TOOLS_INVALID")
    supabase_go = exact_keys(tools["supabase_go"], ("path", "resolved_path", "sha256", "version"), "TOOLS_INVALID")
    if not all(isinstance(supabase_go[key], str) and supabase_go[key] for key in supabase_go):
        raise RunnerError("TOOLS_INVALID")
    docker = exact_keys(
        tools["docker"],
        ("client_version", "path", "resolved_path", "server_arch", "server_os", "server_version", "sha256"),
        "TOOLS_INVALID",
    )
    if not all(isinstance(docker[key], str) and docker[key] for key in docker):
        raise RunnerError("TOOLS_INVALID")
    expected_supabase_go = Path(tools["supabase"]["resolved_path"]).parent / "supabase-go"
    if (
        tools["supabase"]["version"] != "2.109.1"
        or supabase_go["version"] != "2.109.1"
        or Path(supabase_go["path"]) != expected_supabase_go
        or Path(supabase_go["resolved_path"]) != expected_supabase_go
        or tools["docker"]["server_os"] != "linux"
        or tools["docker"]["server_arch"] != "arm64"
    ):
        raise RunnerError("TOOLS_INVALID")


def validate_resource_contract(admission: dict[str, Any]) -> None:
    ownership = admission["ownership_labels"]
    network_labels = admission["network_labels"]
    if ownership != OFFICIAL_OWNERSHIP_LABELS:
        raise RunnerError("OWNERSHIP_LABELS_UNAVAILABLE")
    if network_labels != NETWORK_LABELS:
        raise RunnerError("NETWORK_LABELS_UNAVAILABLE")

    containers = admission["expected_containers"]
    if not isinstance(containers, list) or len(containers) != len(SERVICES):
        raise RunnerError("CONTAINER_CONTRACT_INVALID")
    seen_services: set[str] = set()
    seen_names: set[str] = set()
    for item in containers:
        exact_keys(item, ("bindings", "image_id", "image_ref", "name", "repo_digest", "required_labels", "service"), "CONTAINER_CONTRACT_INVALID")
        service = item["service"]
        expected_name = f"supabase_{service}_{PROJECT_ID}"
        if service not in SERVICES or service in seen_services or item["name"] != expected_name or item["name"] in seen_names:
            raise RunnerError("CONTAINER_CONTRACT_INVALID")
        if (
            not isinstance(item["image_id"], str)
            or len(item["image_id"]) != 71
            or not item["image_id"].startswith("sha256:")
            or item["image_ref"] != EXPECTED_IMAGE_REFS[service]
            or not isinstance(item["repo_digest"], str)
            or "@sha256:" not in item["repo_digest"]
        ):
            raise RunnerError("IMAGE_BINDING_UNAVAILABLE")
        if not isinstance(item["required_labels"], dict) or any(item["required_labels"].get(key) != value for key, value in ownership.items()):
            raise RunnerError("CONTAINER_CONTRACT_INVALID")
        if not isinstance(item["bindings"], list):
            raise RunnerError("CONTAINER_CONTRACT_INVALID")
        for binding in item["bindings"]:
            exact_keys(binding, ("container_port", "host_ip", "host_port"), "CONTAINER_CONTRACT_INVALID")
            if binding["host_ip"] not in ("127.0.0.1", "::1") or binding["host_port"] not in PORTS or not isinstance(binding["container_port"], str):
                raise RunnerError("CONTAINER_CONTRACT_INVALID")
        seen_services.add(service)
        seen_names.add(item["name"])
    if tuple(sorted(seen_services)) != tuple(sorted(SERVICES)):
        raise RunnerError("CONTAINER_CONTRACT_INVALID")

    volumes = admission["expected_volumes"]
    if not isinstance(volumes, list) or not volumes or len(volumes) > MAX_EXPECTED_VOLUMES or len(volumes) != len(set(volumes)) or any(not isinstance(name, str) or not name.endswith(f"_{PROJECT_ID}") for name in volumes):
        raise RunnerError("VOLUME_CONTRACT_INVALID")
    protected = admission["protected_resources"]
    if not isinstance(protected, list) or not protected or len(protected) > MAX_PROTECTED_RESOURCES:
        raise RunnerError("PROTECTED_CONTRACT_INVALID")
    identities: set[tuple[str, str]] = set()
    for item in protected:
        exact_keys(item, ("canonical_sha256", "kind", "name"), "PROTECTED_CONTRACT_INVALID")
        identity = (item["kind"], item["name"])
        if item["kind"] not in ("container", "network", "volume") or identity in identities or not isinstance(item["canonical_sha256"], str) or len(item["canonical_sha256"]) != 64:
            raise RunnerError("PROTECTED_CONTRACT_INVALID")
        identities.add(identity)


def validate_capacity_contract(capacity: Any) -> None:
    exact_keys(
        capacity,
        (
            "max_running_containers",
            "max_swap_used_bytes",
            "min_docker_memory_bytes",
            "min_free_disk_bytes",
            "min_memory_free_percent",
        ),
        "CAPACITY_CONTRACT_INVALID",
    )
    for value in capacity.values():
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise RunnerError("CAPACITY_CONTRACT_INVALID")
    if (
        capacity["min_free_disk_bytes"] < 10_000_000_000
        or capacity["min_docker_memory_bytes"] < 1
        or capacity["max_running_containers"] < 1
        or not 1 <= capacity["min_memory_free_percent"] <= 100
    ):
        raise RunnerError("CAPACITY_CONTRACT_INVALID")


def verify_tool(tool: dict[str, str], name: str) -> None:
    invocation = Path(tool["path"])
    resolved = Path(tool["resolved_path"])
    if not invocation.is_absolute() or not resolved.is_absolute():
        raise RunnerError("TOOL_BINDING_INVALID")
    try:
        actual_resolved = invocation.resolve(strict=True)
        info = actual_resolved.stat()
    except OSError as error:
        raise RunnerError("TOOL_BINDING_INVALID") from error
    if actual_resolved != resolved or not stat.S_ISREG(info.st_mode) or not os.access(invocation, os.X_OK) or sha256_path(resolved) != tool["sha256"]:
        raise RunnerError("TOOL_BINDING_INVALID")
    if name == "node" and Path(shutil.which("node") or "") != invocation:
        raise RunnerError("TOOL_BINDING_INVALID")


def verify_tools(admission: dict[str, Any], runner: CommandRunner) -> None:
    tools = admission["tools"]
    for name in ("docker", "node", "supabase", "supabase_go"):
        verify_tool(tools[name], name)
    node = runner.run("node-version", [tools["node"]["path"], "--version"], 15)
    if node.stdout.decode("utf-8", "strict").strip().removeprefix("v") != tools["node"]["version"]:
        raise RunnerError("NODE_VERSION_MISMATCH")
    supabase = runner.run(
        "supabase-version",
        supabase_version_argv(admission),
        30,
    )
    if supabase.stdout.decode("utf-8", "strict").strip() != tools["supabase"]["version"]:
        raise RunnerError("SUPABASE_VERSION_MISMATCH")
    supabase_go = runner.run("supabase-go-version", [tools["supabase_go"]["path"], "--version"], 30)
    if supabase_go.stdout.decode("utf-8", "strict").strip() != tools["supabase_go"]["version"]:
        raise RunnerError("SUPABASE_GO_VERSION_MISMATCH")
    docker = runner.run(
        "docker-version",
        [
            tools["docker"]["path"],
            "version",
            "--format",
            "{{.Client.Version}}|{{.Server.Version}}|{{.Server.Os}}|{{.Server.Arch}}",
        ],
        30,
    )
    expected = "|".join(
        (
            tools["docker"]["client_version"],
            tools["docker"]["server_version"],
            tools["docker"]["server_os"],
            tools["docker"]["server_arch"],
        )
    )
    if docker.stdout.decode("utf-8", "strict").strip() != expected:
        raise RunnerError("DOCKER_VERSION_MISMATCH")


def docker_selected(runner: CommandRunner, docker: str, kind: str, identity: str, label: str) -> dict[str, Any]:
    formats = {
        "container": (CONTAINER_FORMAT, CONTAINER_FIELDS),
        "network": (NETWORK_FORMAT, NETWORK_FIELDS),
        "volume": (VOLUME_FORMAT, VOLUME_FIELDS),
    }
    format_string, fields = formats[kind]
    result = runner.run(label, [docker, kind, "inspect", "--format", format_string, identity], 30)
    return parse_selected(result.stdout, fields, f"{kind.upper()}_INSPECT_INVALID")


def docker_selected_many(runner: CommandRunner, docker: str, kind: str, identities: list[str], label: str) -> list[dict[str, Any]]:
    if not identities:
        return []
    formats = {
        "container": (CONTAINER_FORMAT, CONTAINER_FIELDS),
        "network": (NETWORK_FORMAT, NETWORK_FIELDS),
        "volume": (VOLUME_FORMAT, VOLUME_FIELDS),
    }
    format_string, fields = formats[kind]
    result = runner.run(label, [docker, kind, "inspect", "--format", format_string, *identities], 30)
    lines = result.stdout.splitlines()
    if len(lines) != len(identities):
        raise RunnerError("PROTECTED_INSPECT_INVALID")
    return [parse_selected(line, fields, "PROTECTED_INSPECT_INVALID") for line in lines]


def inventory(runner: CommandRunner, docker: str) -> dict[str, list[tuple[str, ...]]]:
    containers = runner.run(
        "container-inventory",
        [docker, "container", "ls", "-a", "--format", "{{json .ID}}\t{{json .Names}}"],
        30,
    )
    networks = runner.run(
        "network-inventory",
        [docker, "network", "ls", "--format", "{{json .ID}}\t{{json .Name}}"],
        30,
    )
    volumes = runner.run(
        "volume-inventory",
        [docker, "volume", "ls", "--format", "{{json .Name}}"],
        30,
    )
    return {
        "containers": parse_inventory(containers.stdout, 2, "CONTAINER_INVENTORY_INVALID"),
        "networks": parse_inventory(networks.stdout, 2, "NETWORK_INVENTORY_INVALID"),
        "volumes": parse_inventory(volumes.stdout, 1, "VOLUME_INVENTORY_INVALID"),
    }


def require_project_labels_empty(runner: CommandRunner, docker: str) -> None:
    formats = {
        "container": "{{json .ID}}\t{{json .Names}}",
        "network": "{{json .ID}}\t{{json .Name}}",
        "volume": "{{json .Name}}",
    }
    for kind, format_string in formats.items():
        for index, (key, value) in enumerate(sorted(OFFICIAL_OWNERSHIP_LABELS.items())):
            result = runner.run(
                f"{kind}-label-empty-{index}",
                [docker, kind, "ls", *( ["-a"] if kind == "container" else [] ), "--filter", f"label={key}={value}", "--format", format_string],
                30,
            )
            if result.stdout.strip():
                raise RunnerError("PREEXISTING_PROJECT_LABEL_RESOURCE")


def require_fresh_names(admission: dict[str, Any], current: dict[str, list[tuple[str, ...]]]) -> None:
    expected_containers = {item["name"] for item in admission["expected_containers"]}
    expected_volumes = set(admission["expected_volumes"])
    container_names = {row[1] for row in current["containers"]}
    network_names = {row[1] for row in current["networks"]}
    volume_names = {row[0] for row in current["volumes"]}
    all_names = container_names | network_names | volume_names
    if expected_containers & container_names or NETWORK in network_names or expected_volumes & volume_names:
        raise RunnerError("FRESH_RESOURCE_COLLISION")
    if any(PROJECT_ID in name for name in all_names):
        raise RunnerError("FRESH_RESOURCE_COLLISION")


def verify_ports_free() -> None:
    sockets: list[socket.socket] = []
    try:
        for port in PORTS:
            for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
                sock = socket.socket(family, socket.SOCK_STREAM)
                sockets.append(sock)
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
                try:
                    sock.bind((host, port))
                except OSError as error:
                    raise RunnerError("PORT_NOT_FREE") from error
    finally:
        for sock in sockets:
            sock.close()


def parse_memory_free_percent(raw: bytes) -> int:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise RunnerError("CAPACITY_READ_INVALID") from error
    match = re.search(r"System-wide memory free percentage:\s*(\d+)%", text)
    if not match:
        raise RunnerError("CAPACITY_READ_INVALID")
    value = int(match.group(1))
    if not 0 <= value <= 100:
        raise RunnerError("CAPACITY_READ_INVALID")
    return value


def parse_swap_used_bytes(raw: bytes) -> int:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise RunnerError("CAPACITY_READ_INVALID") from error
    match = re.search(r"used\s*=\s*([0-9]+(?:\.[0-9]+)?)([KMG])", text)
    if not match:
        raise RunnerError("CAPACITY_READ_INVALID")
    scale = {"K": 1024, "M": 1024**2, "G": 1024**3}[match.group(2)]
    return int(float(match.group(1)) * scale)


def verify_capacity(admission: dict[str, Any], runner: CommandRunner, docker: str) -> dict[str, Any]:
    required = admission["capacity"]
    free_disk = shutil.disk_usage(REPO_ROOT).free
    info = runner.run("docker-memory", [docker, "info", "--format", "{{json .MemTotal}}"], 30)
    running = runner.run("running-containers", [docker, "container", "ls", "-q"], 30)
    memory_pressure = runner.run("memory-pressure", ["/usr/bin/memory_pressure", "-Q"], 30)
    swap = runner.run("swap-usage", ["/usr/sbin/sysctl", "-n", "vm.swapusage"], 30)
    docker_usage = runner.run("docker-usage", [docker, "system", "df", "--format", "{{json .}}"], 30)
    try:
        docker_memory = json.loads(info.stdout.decode("utf-8", "strict").strip())
        running_count = len([line for line in running.stdout.decode("utf-8", "strict").splitlines() if line])
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RunnerError("CAPACITY_READ_INVALID") from error
    memory_free_percent = parse_memory_free_percent(memory_pressure.stdout)
    swap_used_bytes = parse_swap_used_bytes(swap.stdout)
    if (
        isinstance(docker_memory, bool)
        or not isinstance(docker_memory, int)
        or free_disk < required["min_free_disk_bytes"]
        or docker_memory < required["min_docker_memory_bytes"]
        or running_count > required["max_running_containers"]
        or memory_free_percent < required["min_memory_free_percent"]
        or swap_used_bytes > required["max_swap_used_bytes"]
    ):
        raise RunnerError("CAPACITY_INSUFFICIENT")
    return {
        "docker_memory_bytes": docker_memory,
        "docker_usage_sha256": sha256_bytes(docker_usage.stdout),
        "free_disk_bytes": free_disk,
        "memory_free_percent": memory_free_percent,
        "running_containers": running_count,
        "swap_used_bytes": swap_used_bytes,
    }


def verify_images(admission: dict[str, Any], runner: CommandRunner, docker: str) -> None:
    seen: set[str] = set()
    for item in admission["expected_containers"]:
        if item["image_ref"] in seen:
            continue
        seen.add(item["image_ref"])
        result = runner.run(
            f"image-{item['service']}",
            [docker, "image", "inspect", "--format", "{{json .Id}}\t{{json .RepoDigests}}\t{{json .Os}}\t{{json .Architecture}}", item["image_ref"]],
            30,
        )
        selected = parse_selected(result.stdout, ("id", "repo_digests", "os", "architecture"), "IMAGE_INSPECT_INVALID")
        if selected["id"] != item["image_id"] or item["repo_digest"] not in selected["repo_digests"] or selected["os"] != "linux" or selected["architecture"] != "arm64":
            raise RunnerError("IMAGE_BINDING_INVALID")


def protected_snapshot(admission: dict[str, Any], runner: CommandRunner, docker: str, phase: str) -> dict[str, str]:
    observed: dict[str, str] = {}
    for kind in ("container", "network", "volume"):
        items = [item for item in admission["protected_resources"] if item["kind"] == kind]
        selected_rows = docker_selected_many(runner, docker, kind, [item["name"] for item in items], f"protected-{phase}-{kind}")
        selected_by_name = {row["name"]: row for row in selected_rows}
        if len(selected_by_name) != len(items):
            raise RunnerError("PROTECTED_INSPECT_INVALID")
        for item in items:
            selected = selected_by_name.get(item["name"])
            if selected is None or selected_sha256(selected) != item["canonical_sha256"]:
                raise RunnerError("PROTECTED_RESOURCE_CHANGED")
            observed[f"{kind}:{item['name']}"] = item["canonical_sha256"]
    return observed


def create_network(admission: dict[str, Any], runner: CommandRunner, docker: str) -> tuple[str, str]:
    argv = [docker, "network", "create", "--driver", "bridge", "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1"]
    for key, value in sorted(admission["network_labels"].items()):
        argv.extend(("--label", f"{key}={value}"))
    argv.append(NETWORK)
    result = runner.run("network-create", argv, 30)
    network_id = result.stdout.decode("utf-8", "strict").strip()
    if len(network_id) != 64 or any(character not in "0123456789abcdef" for character in network_id):
        raise RunnerError("NETWORK_CREATE_ID_INVALID")
    selected = docker_selected(runner, docker, "network", network_id, "network-created-inspect")
    if (
        selected["id"] != network_id
        or selected["name"] != NETWORK
        or selected["driver"] != "bridge"
        or selected["internal"] is not False
        or selected["attachable"] is not False
        or selected["ingress"] is not False
        or selected["labels"] != admission["network_labels"]
        or selected["options"] != {"com.docker.network.bridge.host_binding_ipv4": "127.0.0.1"}
    ):
        raise RunnerError("NETWORK_CONTAINMENT_INVALID")
    return network_id, selected_sha256(selected)


def candidate_env_argv(*argv: str) -> list[str]:
    return [BASH_PATH, str(CANDIDATE_ENV_PATH), *argv]


def start_argv(admission: dict[str, Any]) -> list[str]:
    return candidate_env_argv(
        admission["tools"]["supabase"]["path"],
        "start",
        "--debug",
        "--workdir",
        str(WORKDIR),
        "--network-id",
        NETWORK,
        "--exclude",
        ",".join(EXCLUSIONS),
    )


def run_observed_start(
    admission: dict[str, Any],
    runner: CommandRunner,
    docker: str,
) -> tuple[dict[str, Any], BaseException | None]:
    observer = DatabaseObserver(admission, docker, runner.private_dir)
    command_error: BaseException | None = None
    try:
        observer.start()
        runner.run("supabase-start", start_argv(admission), START_TIMEOUT_SECONDS)
    except BaseException as error:
        command_error = error
    try:
        receipt = observer.finish()
    except BaseException as observer_error:
        if command_error is not None:
            raise command_error from observer_error
        raise
    if command_error is None and receipt["status"] != "PASS":
        command_error = RunnerError("DATABASE_OBSERVER_INCOMPLETE")
    return receipt, command_error


def supabase_version_argv(admission: dict[str, Any]) -> list[str]:
    return candidate_env_argv(admission["tools"]["supabase"]["path"], "--version")


def materialize_argv(admission: dict[str, Any]) -> list[str]:
    return candidate_env_argv(
        admission["tools"]["node"]["path"],
        str(PROFILE_PATH),
        "materialize",
        "--profile",
        PROFILE,
        "--supabase-version",
        admission["tools"]["supabase"]["version"],
        "--workdir",
        str(WORKDIR),
    )


def status_argv(admission: dict[str, Any]) -> list[str]:
    return candidate_env_argv(
        admission["tools"]["supabase"]["path"],
        "status",
        "--workdir",
        str(WORKDIR),
        "--output",
        "json",
    )


def materialize(admission: dict[str, Any], runner: CommandRunner) -> None:
    result = runner.run("profile-materialize", materialize_argv(admission), 120)
    try:
        receipt = json.loads(result.stdout.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RunnerError("MATERIALIZE_RECEIPT_INVALID") from error
    if (
        receipt.get("status") != "PASS"
        or receipt.get("profile") != PROFILE
        or receipt.get("workdir") != str(WORKDIR)
        or receipt.get("migrationCount") != admission["migration_count"]
        or receipt.get("manifestSha256") != admission["source_sha256"]["migration_manifest"]
    ):
        raise RunnerError("MATERIALIZE_RECEIPT_INVALID")


def validate_status(raw: bytes) -> str:
    try:
        value = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RunnerError("STATUS_JSON_INVALID") from error
    required = {
        "API_URL": "http://127.0.0.1:58421",
        "DB_URL": "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
        "INBUCKET_URL": "http://127.0.0.1:58424",
    }
    if not isinstance(value, dict) or any(value.get(key) != expected for key, expected in required.items()):
        raise RunnerError("STATUS_ENDPOINTS_INVALID")
    for key, endpoint in value.items():
        if not key.endswith("_URL"):
            continue
        if not isinstance(endpoint, str):
            raise RunnerError("STATUS_ENDPOINTS_INVALID")
        parsed = urlparse(endpoint)
        try:
            port = parsed.port
        except ValueError as error:
            raise RunnerError("STATUS_ENDPOINTS_INVALID") from error
        if parsed.hostname not in ("127.0.0.1", "::1", "localhost") or port not in PORTS:
            raise RunnerError("STATUS_ENDPOINTS_INVALID")
    return sha256_bytes(raw)


def expected_migration_versions() -> list[str]:
    try:
        manifest = json.loads(read_regular_bytes(MANIFEST_PATH, "MIGRATION_MANIFEST_INVALID").decode("utf-8", "strict"))
        paths = [item["path"] for item in manifest["files"]]
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError) as error:
        raise RunnerError("MIGRATION_MANIFEST_INVALID") from error
    versions = [path.split("_", 1)[0] for path in paths]
    if len(versions) != 125 or len(set(versions)) != 125 or versions != sorted(versions) or any(not version.isdigit() or len(version) != 4 for version in versions):
        raise RunnerError("MIGRATION_MANIFEST_INVALID")
    return versions


def verify_migration_history(runner: CommandRunner, docker: str, db_container_id: str) -> dict[str, Any]:
    query = 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version COLLATE "C";'
    result = runner.run(
        "migration-history",
        [
            docker,
            "container",
            "exec",
            "--user",
            "postgres",
            db_container_id,
            "psql",
            "--no-psqlrc",
            "--dbname",
            "postgres",
            "--tuples-only",
            "--no-align",
            "--set=ON_ERROR_STOP=1",
            "--command",
            query,
        ],
        60,
    )
    try:
        versions = [line.strip() for line in result.stdout.decode("utf-8", "strict").splitlines() if line.strip()]
    except UnicodeDecodeError as error:
        raise RunnerError("MIGRATION_HISTORY_INVALID") from error
    expected = expected_migration_versions()
    if versions != expected:
        raise RunnerError("MIGRATION_HISTORY_MISMATCH")
    return {"count": len(versions), "sha256": sha256_bytes(json_bytes(versions)), "versions": versions}


def labels_contain(actual: Any, required: dict[str, str]) -> bool:
    return isinstance(actual, dict) and all(actual.get(key) == value for key, value in required.items())


def normalized_bindings(ports: Any) -> list[dict[str, Any]]:
    if not isinstance(ports, dict):
        raise RunnerError("CONTAINER_PORTS_INVALID")
    rows: list[dict[str, Any]] = []
    for container_port, values in ports.items():
        if values is None:
            continue
        if not isinstance(values, list):
            raise RunnerError("CONTAINER_PORTS_INVALID")
        for value in values:
            if not isinstance(value, dict) or set(value) != {"HostIp", "HostPort"}:
                raise RunnerError("CONTAINER_PORTS_INVALID")
            try:
                host_port = int(value["HostPort"])
            except (TypeError, ValueError) as error:
                raise RunnerError("CONTAINER_PORTS_INVALID") from error
            rows.append({"container_port": container_port, "host_ip": value["HostIp"], "host_port": host_port})
    return sorted(rows, key=lambda row: (row["host_port"], row["container_port"], row["host_ip"]))


def validate_mounts(mounts: Any, allowed_volumes: set[str]) -> None:
    if not isinstance(mounts, list):
        raise RunnerError("CONTAINER_MOUNTS_INVALID")
    for mount in mounts:
        if not isinstance(mount, dict) or mount.get("Type") not in ("bind", "volume", "tmpfs"):
            raise RunnerError("CONTAINER_MOUNTS_INVALID")
        if mount["Type"] == "bind":
            source = Path(mount.get("Source", ""))
            try:
                source.resolve(strict=True).relative_to(WORKDIR)
            except (OSError, ValueError) as error:
                raise RunnerError("CONTAINER_MOUNTS_INVALID") from error
        if mount["Type"] == "volume" and mount.get("Name") not in allowed_volumes:
            raise RunnerError("CONTAINER_MOUNTS_INVALID")


def classify_deltas(
    admission: dict[str, Any],
    runner: CommandRunner,
    docker: str,
    before: dict[str, list[tuple[str, ...]]],
) -> dict[str, Any]:
    current = inventory(runner, docker)
    owned = {"containers": [], "networks": [], "volumes": []}
    foreign: list[dict[str, str]] = []
    before_container_ids = {row[0] for row in before["containers"]}
    before_network_ids = {row[0] for row in before["networks"]}
    before_volume_names = {row[0] for row in before["volumes"]}
    for container_id, name in current["containers"]:
        if container_id in before_container_ids:
            continue
        try:
            selected = docker_selected(runner, docker, "container", container_id, f"delta-container-{len(owned['containers']):03d}")
        except RunnerError:
            foreign.append({"kind": "container", "identity_sha256": sha256_bytes(f"container:{container_id}:{name}".encode())})
            continue
        if labels_contain(selected["labels"], OFFICIAL_OWNERSHIP_LABELS):
            owned["containers"].append(selected)
        else:
            foreign.append({"kind": "container", "identity_sha256": sha256_bytes(f"container:{container_id}:{name}".encode())})
    for network_id, name in current["networks"]:
        if network_id in before_network_ids:
            continue
        try:
            selected = docker_selected(runner, docker, "network", network_id, f"delta-network-{len(owned['networks']):03d}")
        except RunnerError:
            foreign.append({"kind": "network", "identity_sha256": sha256_bytes(f"network:{network_id}:{name}".encode())})
            continue
        if labels_contain(selected["labels"], OFFICIAL_OWNERSHIP_LABELS):
            owned["networks"].append(selected)
        else:
            foreign.append({"kind": "network", "identity_sha256": sha256_bytes(f"network:{network_id}:{name}".encode())})
    for (name,) in current["volumes"]:
        if name in before_volume_names:
            continue
        try:
            selected = docker_selected(runner, docker, "volume", name, f"delta-volume-{len(owned['volumes']):03d}")
        except RunnerError:
            foreign.append({"kind": "volume", "identity_sha256": sha256_bytes(f"volume:{name}".encode())})
            continue
        if labels_contain(selected["labels"], OFFICIAL_OWNERSHIP_LABELS):
            owned["volumes"].append(selected)
        else:
            foreign.append({"kind": "volume", "identity_sha256": sha256_bytes(f"volume:{name}".encode())})
    runner.remember_foreign_resources(foreign)
    if sum(len(rows) for rows in owned.values()) + len(foreign) > MAX_RESOURCE_DELTAS:
        raise RunnerError("RESOURCE_DELTA_LIMIT_EXCEEDED")
    return {"current": current, "foreign": foreign, "owned": owned}


def validate_fresh_resources(
    admission: dict[str, Any],
    deltas: dict[str, Any],
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    if deltas["foreign"]:
        raise RunnerError("FOREIGN_RESOURCE_DELTA")
    owned = deltas["owned"]
    expected = {item["name"]: item for item in admission["expected_containers"]}
    actual = {item["name"]: item for item in owned["containers"]}
    if len(actual) != len(owned["containers"]) or set(actual) != set(expected):
        raise RunnerError("CREATED_CONTAINER_SET_INVALID")
    volume_names = set(admission["expected_volumes"])
    public_containers: list[dict[str, str]] = []
    for name in sorted(expected):
        selected = actual[name]
        contract = expected[name]
        if (
            selected["state"] != "running"
            or selected["image_id"] != contract["image_id"]
            or not labels_contain(selected["labels"], contract["required_labels"])
            or not isinstance(selected["networks"], dict)
            or set(selected["networks"]) != {NETWORK}
            or normalized_bindings(selected["ports"]) != sorted(contract["bindings"], key=lambda row: (row["host_port"], row["container_port"], row["host_ip"]))
        ):
            raise RunnerError("CREATED_CONTAINER_CONTAINMENT_INVALID")
        validate_mounts(selected["mounts"], volume_names)
        public_containers.append(
            {
                "id": selected["id"],
                "image_id": selected["image_id"],
                "image_ref": contract["image_ref"],
                "name": name,
                "repo_digest": contract["repo_digest"],
                "selected_sha256": selected_sha256(selected),
            }
        )
    actual_volumes = {item["name"] for item in owned["volumes"]}
    actual_networks = {item["name"] for item in owned["networks"]}
    if actual_volumes != volume_names or actual_networks != {NETWORK}:
        raise RunnerError("CREATED_VOLUME_SET_INVALID")
    public_volumes = [
        {"name": selected["name"], "selected_sha256": selected_sha256(selected)}
        for selected in sorted(owned["volumes"], key=lambda item: item["name"])
    ]
    return public_containers, public_volumes


def cleanup_owned(
    admission: dict[str, Any],
    runner: CommandRunner,
    docker: str,
    before: dict[str, list[tuple[str, ...]]],
) -> tuple[str, list[dict[str, str]], list[str]]:
    deadline = min(runner.global_deadline, time.monotonic() + CLEANUP_TIMEOUT_SECONDS)
    runner.set_stage("CLEANUP", deadline)
    try:
        deltas = classify_deltas(admission, runner, docker, before)
    except BaseException:
        failures = [item["identity_sha256"] for item in runner.foreign_resource_identities()]
        failures.append("DISCOVERY_FAILED")
        return "FAIL", [], failures
    stopped: list[dict[str, str]] = []
    runner.remember_foreign_resources(deltas["foreign"])
    failures = [item["identity_sha256"] for item in runner.foreign_resource_identities()]
    for selected in deltas["owned"]["containers"]:
        if time.monotonic() >= deadline:
            failures.append(selected["id"])
            continue
        try:
            selected = docker_selected(runner, docker, "container", selected["id"], "cleanup-ownership-inspect")
        except BaseException:
            failures.append(selected["id"])
            continue
        if not labels_contain(selected["labels"], OFFICIAL_OWNERSHIP_LABELS):
            failures.append(selected["id"])
            continue
        if selected["state"] not in ("exited", "dead", "created"):
            try:
                runner.run("cleanup-stop", [docker, "container", "stop", "--time", "10", selected["id"]], min(30, max(1, int(deadline - time.monotonic()))))
            except BaseException:
                failures.append(selected["id"])
                continue
        try:
            after = docker_selected(runner, docker, "container", selected["id"], "cleanup-inspect")
        except BaseException:
            failures.append(selected["id"])
            continue
        if after["state"] not in ("exited", "dead", "created"):
            failures.append(selected["id"])
            continue
        stopped.append({"id": selected["id"], "name": selected["name"]})
    try:
        final_deltas = classify_deltas(admission, runner, docker, before)
        runner.remember_foreign_resources(final_deltas["foreign"])
        for item in runner.foreign_resource_identities():
            if item["identity_sha256"] not in failures:
                failures.append(item["identity_sha256"])
        if final_deltas["foreign"] or any(
            selected["state"] not in ("exited", "dead", "created")
            for selected in final_deltas["owned"]["containers"]
        ):
            failures.append("FINAL_CONTAINMENT_FAILED")
    except BaseException:
        failures.append("FINAL_CONTAINMENT_FAILED")
    return ("PASS" if not failures else "FAIL"), stopped, failures


def publish_final_result(
    path: Path,
    result: dict[str, Any],
    admission: dict[str, Any],
    runner: CommandRunner,
    docker: str,
    before: dict[str, list[tuple[str, ...]]],
    freshness_confirmed: bool,
) -> str:
    result["foreign_resource_identities"] = runner.foreign_resource_identities()
    try:
        exclusive_json(path, result)
        return result["status"]
    except BaseException:
        if result["status"] == "PASS" and freshness_confirmed:
            cleanup_status, stopped, unresolved = cleanup_owned(admission, runner, docker, before)
            try:
                protected_snapshot(admission, runner, docker, "publish-failure")
                protected_match = True
            except BaseException:
                protected_match = False
                cleanup_status = "FAIL"
            result.update(
                {
                    "cleanup_status": cleanup_status,
                    "cleanup_stopped": stopped,
                    "cleanup_unresolved": unresolved,
                    "cleanup_unresolved_count": len(unresolved),
                    "failure_code": "RESULT_PUBLISH_FAILED",
                    "protected_after_match": protected_match,
                    "status": "FAIL",
                    "stage": "RESULT_PUBLICATION",
                }
            )
            result["foreign_resource_identities"] = runner.foreign_resource_identities()
        else:
            result["failure_code"] = result.get("failure_code") or "RESULT_PUBLISH_FAILED"
            result["stage"] = "RESULT_PUBLICATION"
            result["status"] = "FAIL"
        if not path.exists():
            try:
                exclusive_json(path, result)
            except BaseException:
                pass
        return "FAIL"


def exclusive_json(path: Path, value: dict[str, Any]) -> None:
    data = json_bytes(value)
    staging = path.parent / f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp"
    directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    staging_identity: tuple[int, int] | None = None
    final_linked = False
    try:
        fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            info = os.fstat(fd)
            staging_identity = (info.st_dev, info.st_ino)
            remaining = memoryview(data)
            while remaining:
                written = os.write(fd, remaining)
                if written < 1:
                    raise OSError("short write")
                remaining = remaining[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.link(staging, path, follow_symlinks=False)
        final_linked = True
        os.fsync(directory_fd)
        staging.unlink()
        os.fsync(directory_fd)
        final_info = path.lstat()
        if (
            staging_identity is None
            or (final_info.st_dev, final_info.st_ino) != staging_identity
            or not stat.S_ISREG(final_info.st_mode)
            or final_info.st_nlink != 1
        ):
            raise RunnerError("RESULT_IDENTITY_INVALID")
    except BaseException:
        if final_linked and staging_identity is not None:
            try:
                final_info = path.lstat()
                if (final_info.st_dev, final_info.st_ino) == staging_identity:
                    path.unlink()
            except OSError:
                pass
        try:
            staging_info = staging.lstat()
            if staging_identity is None or (staging_info.st_dev, staging_info.st_ino) == staging_identity:
                staging.unlink()
        except OSError:
            pass
        try:
            os.fsync(directory_fd)
        except BaseException:
            pass
        raise
    finally:
        os.close(directory_fd)


def acquire_lease(expected: dict[str, Any] | None = None) -> int:
    fd = os.open(LEASE_PATH, os.O_RDWR | getattr(os, "O_NOFOLLOW", 0))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise RunnerError("LEASE_IDENTITY_INVALID")
        if expected is not None and (info.st_dev != expected["device"] or info.st_ino != expected["inode"]):
            raise RunnerError("LEASE_IDENTITY_INVALID")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BaseException:
        os.close(fd)
        raise


def verify_lease_binding(fd: int, expected: dict[str, Any]) -> None:
    info = os.fstat(fd)
    if info.st_dev != expected["device"] or info.st_ino != expected["inode"]:
        raise RunnerError("LEASE_IDENTITY_INVALID")
    digest = hashlib.sha256()
    offset = 0
    while True:
        chunk = os.pread(fd, 4096, offset)
        if not chunk:
            break
        digest.update(chunk)
        offset += len(chunk)
    if digest.hexdigest() != expected["sha256"]:
        raise RunnerError("LEASE_IDENTITY_INVALID")


def signal_handler(_signum: int, _frame: Any) -> None:
    raise RunnerInterrupted


def run(admission_path: Path, expected_admission_sha256: str) -> dict[str, Any]:
    if len(expected_admission_sha256) != 64 or any(character not in "0123456789abcdef" for character in expected_admission_sha256):
        raise RunnerError("ADMISSION_HASH_INVALID")
    started_wall = int(time.time())
    started_mono = time.monotonic()
    stage = "LEASE"
    failure_code: str | None = None
    cleanup_status = "NOT_NEEDED"
    cleanup_stopped: list[dict[str, str]] = []
    cleanup_unresolved: list[str] = []
    before_inventory: dict[str, list[tuple[str, ...]]] = {"containers": [], "networks": [], "volumes": []}
    admission: dict[str, Any] | None = None
    runner: CommandRunner | None = None
    lease_fd: int | None = None
    network_public: dict[str, str] | None = None
    containers_public: list[dict[str, str]] = []
    volumes_public: list[dict[str, str]] = []
    protected_before: dict[str, str] = {}
    protected_after_match = False
    freshness_confirmed = False
    capacity: dict[str, int] = {}
    database_observer: dict[str, Any] | None = None
    migration_history: dict[str, Any] | None = None
    status_sha256: str | None = None
    status = "FAIL"
    start_attempted = False

    try:
        assert_clean_environment(dict(os.environ))
        lease_fd = acquire_lease()
        stage = "ADMISSION"
        admission_info = admission_path.lstat()
        if admission_info.st_uid != os.geteuid() or admission_info.st_mode & 0o777 != 0o600:
            raise RunnerError("ADMISSION_FILE_INVALID")
        admission_raw = read_regular_bytes(admission_path, "ADMISSION_FILE_INVALID")
        if sha256_bytes(admission_raw) != expected_admission_sha256:
            raise RunnerError("ADMISSION_HASH_MISMATCH")
        try:
            admission_value = json.loads(admission_raw.decode("utf-8", "strict"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise RunnerError("ADMISSION_FILE_INVALID") from error
        admission = validate_admission(admission_value)
        verify_lease_binding(lease_fd, admission["lease"])

        wall_remaining = admission["deadline_epoch"] - time.time()
        global_deadline = time.monotonic() + wall_remaining
        prestart_deadline = min(time.monotonic() + PRESTART_TIMEOUT_SECONDS, global_deadline - START_TIMEOUT_SECONDS - POSTFLIGHT_TIMEOUT_SECONDS - CLEANUP_TIMEOUT_SECONDS)

        private_dir = Path(admission["paths"]["private_dir"])
        private_dir.mkdir(mode=0o700)
        runner = CommandRunner(private_dir, global_deadline)
        runner.set_stage("PRESTART", prestart_deadline)
        docker = admission["tools"]["docker"]["path"]

        stage = "TOOLS"
        verify_tools(admission, runner)
        stage = "PROTECTED_BEFORE"
        protected_before = protected_snapshot(admission, runner, docker, "before")
        stage = "CAPACITY"
        capacity = verify_capacity(admission, runner, docker)
        stage = "IMAGE_PREFLIGHT"
        verify_images(admission, runner, docker)
        stage = "FRESHNESS"
        require_project_labels_empty(runner, docker)
        before_inventory = inventory(runner, docker)
        require_fresh_names(admission, before_inventory)
        freshness_confirmed = True
        verify_ports_free()
        stage = "MATERIALIZE"
        materialize(admission, runner)
        stage = "NETWORK_CREATE"
        network_id, network_hash = create_network(admission, runner, docker)
        network_public = {"id": network_id, "name": NETWORK, "selected_sha256": network_hash}
        verify_ports_free()
        verify_tool(admission["tools"]["supabase_go"], "supabase_go")
        stage = "START"
        runner.set_stage("START", min(time.monotonic() + START_TIMEOUT_SECONDS, global_deadline - POSTFLIGHT_TIMEOUT_SECONDS - CLEANUP_TIMEOUT_SECONDS))
        start_attempted = True
        database_observer, start_error = run_observed_start(admission, runner, docker)
        if start_error is not None:
            raise start_error
        stage = "STATUS"
        runner.set_stage("POSTFLIGHT", min(time.monotonic() + POSTFLIGHT_TIMEOUT_SECONDS, global_deadline - CLEANUP_TIMEOUT_SECONDS))
        status_result = runner.run(
            "supabase-status",
            status_argv(admission),
            POSTFLIGHT_TIMEOUT_SECONDS,
        )
        status_sha256 = validate_status(status_result.stdout)
        stage = "CONTAINMENT"
        deltas = classify_deltas(admission, runner, docker, before_inventory)
        containers_public, volumes_public = validate_fresh_resources(admission, deltas)
        verify_images(admission, runner, docker)
        db_id = next(item["id"] for item in containers_public if item["name"] == f"supabase_db_{PROJECT_ID}")
        migration_history = verify_migration_history(runner, docker, db_id)
        stage = "PROTECTED_AFTER"
        protected_snapshot(admission, runner, docker, "after")
        protected_after_match = True
        status = "PASS"
        stage = "COMPLETE"
    except RunnerInterrupted:
        failure_code = "RUN_INTERRUPTED"
    except KeyboardInterrupt:
        failure_code = "RUN_INTERRUPTED"
    except RunnerError as error:
        failure_code = error.code
    except BaseException:
        failure_code = "UNEXPECTED_CONTROLLER_ERROR"
    finally:
        if admission is not None and runner is not None:
            docker = admission["tools"]["docker"]["path"]
            if status != "PASS" and freshness_confirmed:
                cleanup_status, cleanup_stopped, cleanup_unresolved = cleanup_owned(admission, runner, docker, before_inventory)
                try:
                    protected_snapshot(admission, runner, docker, "cleanup")
                    protected_after_match = True
                except BaseException:
                    protected_after_match = False
                    cleanup_status = "FAIL"
            elif status != "PASS":
                cleanup_status = "NOT_SAFE"
            commands_path = runner.private_dir / "command-receipts.json"
            try:
                exclusive_json(commands_path, {"commands": runner.receipts, "schema": "fresh-database-command-receipts-v1"})
                commands_sha = sha256_path(commands_path)
            except BaseException:
                commands_sha = None
                status = "FAIL"
                failure_code = failure_code or "COMMAND_RECEIPT_PUBLISH_FAILED"
                if freshness_confirmed and cleanup_status == "NOT_NEEDED":
                    cleanup_status, cleanup_stopped, cleanup_unresolved = cleanup_owned(admission, runner, docker, before_inventory)
                    try:
                        protected_snapshot(admission, runner, docker, "receipt-failure")
                        protected_after_match = True
                    except BaseException:
                        protected_after_match = False
                        cleanup_status = "FAIL"
            result = {
                "attempt": admission["attempt"],
                "capacity": capacity,
                "cleanup_status": cleanup_status,
                "cleanup_stopped": cleanup_stopped,
                "cleanup_unresolved": cleanup_unresolved,
                "cleanup_unresolved_count": len(cleanup_unresolved),
                "command_count": len(runner.receipts),
                "command_receipts_sha256": commands_sha,
                "containers": containers_public,
                "database_observer": database_observer,
                "elapsed_seconds": round(time.monotonic() - started_mono, 3),
                "failure_code": failure_code,
                "finished_epoch": int(time.time()),
                "manifest_sha256": admission["source_sha256"]["migration_manifest"],
                "migration_count": admission["migration_count"],
                "migration_history": migration_history,
                "network": network_public,
                "official_cli_image_policy": "official-release-tags-prechecked-and-postflight-identities-required",
                "official_cli_may_remove_new_exact_project_labelled_resources_on_start_failure": start_attempted and status != "PASS",
                "profile": PROFILE,
                "project_id": PROJECT_ID,
                "protected_after_match": protected_after_match,
                "protected_count": len(protected_before),
                "schema": RESULT_SCHEMA,
                "stage": stage,
                "started_epoch": started_wall,
                "status": status,
                "status_sha256": status_sha256,
                "volumes": volumes_public,
            }
            status = publish_final_result(
                Path(admission["paths"]["result_path"]),
                result,
                admission,
                runner,
                docker,
                before_inventory,
                freshness_confirmed,
            )
            failure_code = result["failure_code"]
        if lease_fd is not None:
            try:
                fcntl.flock(lease_fd, fcntl.LOCK_UN)
            finally:
                os.close(lease_fd)

    if admission is None:
        raise RunnerError(failure_code or "ADMISSION_UNAVAILABLE")
    return {
        "failure_code": failure_code,
        "result_path": admission["paths"]["result_path"],
        "status": status,
    }


def main(argv: list[str]) -> int:
    if (
        len(argv) != 4
        or argv[0] != "--admission"
        or argv[2] != "--admission-sha256"
        or not Path(argv[1]).is_absolute()
        or len(argv[3]) != 64
        or any(character not in "0123456789abcdef" for character in argv[3])
    ):
        print("REFUSING: use one absolute reviewed admission path and its exact SHA-256.", file=sys.stderr)
        return 2
    old_term = signal.signal(signal.SIGTERM, signal_handler)
    old_int = signal.signal(signal.SIGINT, signal_handler)
    try:
        outcome = run(Path(argv[1]), argv[3])
        print(f"{outcome['status']} {outcome['result_path']}")
        return 0 if outcome["status"] == "PASS" else 1
    except RunnerError as error:
        print(error.code, file=sys.stderr)
        return 1
    finally:
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
