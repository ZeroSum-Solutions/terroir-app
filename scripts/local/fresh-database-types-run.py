#!/usr/bin/env python3
"""Generate and optionally promote database types from one admitted EOF1 target."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import resource
import shutil
import signal
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_RUNNER_PATH = Path(__file__).with_name("fresh-database-run.py")
TAP_RUNNER_PATH = Path(__file__).with_name("fresh-database-tap-run.py")
C7_RUNNER_PATH = Path(__file__).with_name("fresh-database-c7-run.py")
CONTROLLER_PATH = Path(__file__).resolve()
CONTROLLER_TEST_PATH = Path(__file__).with_name("fresh-database-types-run.test.py")
GENERATOR_PATH = REPO_ROOT / "scripts/generate-supabase-types.mjs"
DRIFT_CHECKER_PATH = REPO_ROOT / "scripts/check-types-drift.mjs"
CONFIG_PATH = REPO_ROOT / "supabase/fresh/config.toml"
MANIFEST_PATH = REPO_ROOT / "supabase/fresh/migration-manifest.json"
DESTINATION_PATH = REPO_ROOT / "src/types/database.ts"
VERIFICATION_CONTRACT_PATH = Path(
    "/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-verification-helper-contract.md"
)
SOURCE_REVIEW_PATH = Path(
    "/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c8-types-source-review.json"
)
GOAL_ROOT = Path("/Users/zero/.claude/goal-state/terroir-fresh-database-20260908")


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


base = _load_module("fresh_database_run_for_types", BASE_RUNNER_PATH)
tap = _load_module("fresh_database_tap_for_types", TAP_RUNNER_PATH)
c7 = _load_module("fresh_database_c7_for_types", C7_RUNNER_PATH)

PROFILE = "fresh-20260908-a2"
PROJECT_ID = "terroir-rebuild-fresh-20260908-a2"
WORKDIR = REPO_ROOT / ".tmp/fresh-db-20260908-a2-eof1"
NETWORK = "terroir-rebuild-fresh-20260908-a2-loopback"
HOST_PORT = 58422
HELPER_IMAGE_REF = "public.ecr.aws/supabase/postgres-meta:v0.96.6"
PGMETA_VERSION = "0.96.6"
PGMETA_VERSION_PATH = WORKDIR / "supabase/.temp/pgmeta-version"
REST_VERSION_PATH = WORKDIR / "supabase/.temp/rest-version"
MATERIALIZED_CONFIG_PATH = WORKDIR / "supabase/config.toml"
RUN_ATTEMPT = "fresh-db-20260908-a2-types-a1"
RECOVERY_ATTEMPT = re.compile(r"^fresh-db-20260908-a2-types-recovery-[1-9][0-9]*$")

ADMISSION_SCHEMA = "fresh-database-types-admission-v1"
RESULT_SCHEMA = "fresh-database-types-result-v1"
SOURCE_REVIEW_SCHEMA = "fresh-database-types-source-review-v1"
PROCESS_MARKER_SCHEMA = "fresh-database-types-process-marker-v1"
HELPER_MARKER_SCHEMA = "fresh-database-types-helper-marker-v1"
COMMAND_RECEIPT_SCHEMA = "fresh-database-types-command-receipts-v1"
PROMOTION_MARKER_SCHEMA = "fresh-database-types-promotion-marker-v1"
DRIFT_REPORT_SCHEMA = "fresh-database-types-drift-report-v1"

ENV_PATH = Path("/usr/bin/env")
PYTHON_PATH = Path("/opt/homebrew/bin/python3")
PYTHON_VERSION = "Python 3.14.6"
PSQL_PATH = Path("/opt/homebrew/bin/psql")
PSQL_VERSION = "psql (PostgreSQL) 16.14 (Homebrew)"
SUPABASE_VERSION = "2.109.1"
MAX_CAPTURE_BYTES = 4 * 1024 * 1024
MIN_GENERATED_BYTES = 16 * 1024
PREFLIGHT_TIMEOUT_SECONDS = 180
GENERATION_TIMEOUT_SECONDS = 300
CLEANUP_TIMEOUT_SECONDS = 120
POSTFLIGHT_TIMEOUT_SECONDS = 180
MIN_REMAINING_SECONDS = 780
PROCESS_TERM_SECONDS = 10
HELPER_POLL_SECONDS = 0.05
HELPER_PROBE_TIMEOUT_SECONDS = 3
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
EXPECTED_PATH = "/usr/bin:/bin:/opt/homebrew/bin"
EXPECTED_GENERATION_STDERR = b"Connecting to db 5432\n"
EXPECTED_CAPACITY = dict(c7.EXPECTED_CAPACITY)
CATALOG_KEYS = {
    "auth_identities", "auth_projection", "auth_users", "columns", "constraints", "cron",
    "default_acls", "extensions", "functions", "indexes", "memberships", "migration_history",
    "policies", "publication_tables", "publications", "relations", "roles", "schemas", "settings",
    "storage_buckets", "storage_objects", "triggers", "types",
}
EXPECTED_LIMITS = {
    "cleanup_timeout_seconds": CLEANUP_TIMEOUT_SECONDS,
    "generation_timeout_seconds": GENERATION_TIMEOUT_SECONDS,
    "max_capture_bytes": MAX_CAPTURE_BYTES,
    "min_remaining_seconds": MIN_REMAINING_SECONDS,
    "postflight_timeout_seconds": POSTFLIGHT_TIMEOUT_SECONDS,
    "preflight_timeout_seconds": PREFLIGHT_TIMEOUT_SECONDS,
}

ARTIFACT_HEADER = """// Generated types for the public schema. Do not edit by hand.
// Re-run after every migration.
//
// Regeneration: `pnpm db:types` on the stack `pnpm db:bootstrap` builds, and
// `pnpm db:types --check` to compare (the CLI generator in this file is not
// compatible with Supabase CLI 3.5.0 output). Hosted: `pnpm run types:gen`
// (needs SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_ID). The "Rebuild source
// checks" workflow does not run either comparison.

"""

# Mirrors scripts/check-types-drift.mjs: the __InternalSupabase block reports
# the PostgREST version the artifact was generated against, which is ambient
# (depends on what is running locally, not on schema) and must be stripped
# from both sides before a drift comparison, the same way the committed file
# is never rewritten to remove it.
#
# The JS original matches the block with a non-greedy `[^}]*?`, which stops at
# the FIRST `}` and so would leave a stray tail behind if a future generator
# ever nested an object inside this block. A small brace-depth scanner
# (normalize_ambient_type_fields below) is used here instead, so nesting is
# stripped correctly rather than silently mis-normalized into false drift.
AMBIENT_INTERNAL_OPEN = re.compile(r"^[ \t]*__InternalSupabase:\s*\{")
AMBIENT_INTERNAL_COMMENTS = (
    "// Allows to automatically instantiate createClient with right options",
    "// instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)",
)
EXPORT_SYMBOL_RE = re.compile(r"(?m)^export (?:type|const|interface|function|class)\s+([A-Za-z_$][\w$]*)")

SOURCE_PATHS = {
    "bootstrap_runner": BASE_RUNNER_PATH,
    "c7_runner": C7_RUNNER_PATH,
    "config": CONFIG_PATH,
    "controller": CONTROLLER_PATH,
    "controller_test": CONTROLLER_TEST_PATH,
    "drift_checker": DRIFT_CHECKER_PATH,
    "generator": GENERATOR_PATH,
    "migration_manifest": MANIFEST_PATH,
    "tap_runner": TAP_RUNNER_PATH,
    "verification_contract": VERIFICATION_CONTRACT_PATH,
}


class TypesError(base.RunnerError):
    pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def exact_hash(value: Any, code: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise TypesError(code)
    return value


def path_present(path: Path) -> bool:
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    except OSError as error:
        raise TypesError("PATH_STATE_INVALID") from error
    return True


def exact_regular_file(path: Path, code: str, mode: int | None = None) -> os.stat_result:
    try:
        info = path.lstat()
    except OSError as error:
        raise TypesError(code) from error
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
        or (mode is not None and info.st_mode & 0o777 != mode)
    ):
        raise TypesError(code)
    return info


def exact_file(path: Path, expected_hash: str, code: str, mode: int | None = None) -> bytes:
    exact_regular_file(path, code, mode)
    try:
        raw = path.read_bytes()
    except OSError as error:
        raise TypesError(code) from error
    if sha256_bytes(raw) != expected_hash:
        raise TypesError(code)
    return raw


def marker_identity(path: Path, code: str) -> tuple[int, int]:
    info = exact_regular_file(path, code, 0o600)
    return info.st_dev, info.st_ino


def unlink_exact(path: Path, identity: tuple[int, int], code: str) -> None:
    if marker_identity(path, code) != identity:
        raise TypesError(code)
    try:
        path.unlink()
        directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    except OSError as error:
        raise TypesError(code) from error


def durable_replace_json(path: Path, value: dict[str, Any], identity: tuple[int, int]) -> tuple[int, int]:
    if marker_identity(path, "MARKER_INVALID") != identity:
        raise TypesError("MARKER_INVALID")
    staging = path.parent / f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp"
    raw = base.json_bytes(value)
    fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        view = memoryview(raw)
        while view:
            written = os.write(fd, view)
            if written < 1:
                raise OSError("short write")
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)
    try:
        os.replace(staging, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    except BaseException:
        try:
            staging.unlink()
        except OSError:
            pass
        raise
    return marker_identity(path, "MARKER_INVALID")


def create_private_directory(path: Path) -> None:
    if path_present(path):
        raise TypesError("PRIVATE_DIRECTORY_EXISTS")
    try:
        path.mkdir(mode=0o700)
    except OSError as error:
        raise TypesError("PRIVATE_DIRECTORY_CREATE_FAILED") from error
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o777 != 0o700 or info.st_uid != os.geteuid():
        raise TypesError("PRIVATE_DIRECTORY_CREATE_FAILED")


def remaining_stage_deadline(global_deadline: float, current: int, reserved: int) -> float:
    remaining = global_deadline - time.monotonic()
    if remaining <= reserved:
        raise TypesError("DEADLINE_RESERVE_INSUFFICIENT")
    return min(global_deadline - reserved, time.monotonic() + current)


def validate_deadline(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypesError("DEADLINE_INVALID")
    remaining = value - time.time()
    if remaining < MIN_REMAINING_SECONDS or remaining > 12 * 60 * 60:
        raise TypesError("DEADLINE_INVALID")
    return value


def parse_timestamp(value: Any, code: str) -> float:
    if not isinstance(value, str) or not value.endswith("Z"):
        raise TypesError(code)
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00").astimezone(timezone.utc).timestamp()
    except ValueError as error:
        raise TypesError(code) from error


def destination_state(path: Path) -> dict[str, Any]:
    info = exact_regular_file(path, "DESTINATION_INVALID")
    return {
        "bytes": info.st_size,
        "device": info.st_dev,
        "inode": info.st_ino,
        "mode": info.st_mode & 0o777,
        "sha256": base.sha256_path(path),
    }


def validate_destination_preimage(spec: Any) -> dict[str, Any]:
    value = base.exact_keys(spec, ("bytes", "device", "inode", "mode", "path", "sha256"), "DESTINATION_PREIMAGE_INVALID")
    if (
        Path(value["path"]) != DESTINATION_PATH
        or any(isinstance(value[key], bool) or not isinstance(value[key], int) or value[key] < 0 for key in ("bytes", "device", "inode"))
        or value["mode"] != 0o644
    ):
        raise TypesError("DESTINATION_PREIMAGE_INVALID")
    exact_hash(value["sha256"], "DESTINATION_PREIMAGE_INVALID")
    if destination_state(DESTINATION_PATH) != {key: value[key] for key in ("bytes", "device", "inode", "mode", "sha256")}:
        raise TypesError("DESTINATION_PREIMAGE_CHANGED")
    return value


def validate_pgmeta_version(spec: Any) -> dict[str, Any]:
    value = base.exact_keys(spec, ("path", "sha256", "state"), "PGMETA_VERSION_INVALID")
    if Path(value["path"]) != PGMETA_VERSION_PATH or value["state"] not in ("absent", "empty", "exact"):
        raise TypesError("PGMETA_VERSION_INVALID")
    if value["state"] == "absent":
        if value["sha256"] is not None or path_present(PGMETA_VERSION_PATH):
            raise TypesError("PGMETA_VERSION_CHANGED")
        return value
    expected = exact_hash(value["sha256"], "PGMETA_VERSION_INVALID")
    raw = exact_file(PGMETA_VERSION_PATH, expected, "PGMETA_VERSION_CHANGED")
    if (value["state"] == "empty" and raw != b"") or (
        value["state"] == "exact" and raw != PGMETA_VERSION.encode("ascii")
    ):
        raise TypesError("PGMETA_VERSION_CHANGED")
    return value


def validate_rest_version(spec: Any) -> dict[str, Any]:
    value = base.exact_keys(spec, ("path", "state"), "REST_VERSION_INVALID")
    if Path(value["path"]) != REST_VERSION_PATH or value["state"] != "absent":
        raise TypesError("REST_VERSION_INVALID")
    if path_present(REST_VERSION_PATH):
        raise TypesError("REST_VERSION_CHANGED")
    return value


def validate_materialized_config(source_sha256: dict[str, str]) -> dict[str, Any]:
    source = exact_file(CONFIG_PATH, source_sha256["config"], "MATERIALIZED_CONFIG_INVALID")
    materialized = exact_regular_file(MATERIALIZED_CONFIG_PATH, "MATERIALIZED_CONFIG_INVALID")
    raw = exact_file(MATERIALIZED_CONFIG_PATH, sha256_bytes(source), "MATERIALIZED_CONFIG_INVALID")
    if raw != source:
        raise TypesError("MATERIALIZED_CONFIG_INVALID")
    return {
        "bytes": len(raw),
        "device": materialized.st_dev,
        "inode": materialized.st_ino,
        "sha256": sha256_bytes(raw),
    }


def validate_capacity_contract(spec: Any) -> dict[str, int]:
    try:
        base.validate_capacity_contract(spec)
    except (base.RunnerError, c7.C7Error) as error:
        raise TypesError(error.code) from error
    if spec != EXPECTED_CAPACITY:
        raise TypesError("CAPACITY_CONTRACT_INVALID")
    return spec


def validate_transient_capacity(action: str, observed: dict[str, Any], required: dict[str, int]) -> None:
    running = observed.get("running_containers")
    if isinstance(running, bool) or not isinstance(running, int) or running < 0:
        raise TypesError("CAPACITY_READ_INVALID")
    if action != "recover" and running + 1 > required["max_running_containers"]:
        raise TypesError("TRANSIENT_CAPACITY_INSUFFICIENT")


def validate_source_hashes(spec: Any) -> dict[str, str]:
    value = base.exact_keys(spec, tuple(sorted(SOURCE_PATHS)), "SOURCE_BINDING_INVALID")
    for key, path in SOURCE_PATHS.items():
        expected = exact_hash(value[key], "SOURCE_BINDING_INVALID")
        if base.sha256_path(path) != expected:
            raise TypesError("SOURCE_BINDING_INVALID")
    return value


def validate_source_review(admission: dict[str, Any]) -> None:
    receipt = base.exact_keys(admission["receipts"], ("source_review",), "SOURCE_REVIEW_INVALID")["source_review"]
    spec = base.exact_keys(receipt, ("path", "sha256"), "SOURCE_REVIEW_INVALID")
    if Path(spec["path"]) != SOURCE_REVIEW_PATH:
        raise TypesError("SOURCE_REVIEW_INVALID")
    raw = exact_file(SOURCE_REVIEW_PATH, exact_hash(spec["sha256"], "SOURCE_REVIEW_INVALID"), "SOURCE_REVIEW_INVALID", 0o600)
    try:
        review = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("SOURCE_REVIEW_INVALID") from error
    expected = {
        "bootstrap_runner_sha256": admission["source_sha256"]["bootstrap_runner"],
        "c7_runner_sha256": admission["source_sha256"]["c7_runner"],
        "controller_sha256": admission["source_sha256"]["controller"],
        "controller_test_sha256": admission["source_sha256"]["controller_test"],
        "role": "independent",
        "schema": SOURCE_REVIEW_SCHEMA,
        "tap_runner_sha256": admission["source_sha256"]["tap_runner"],
        "verification_contract_sha256": admission["source_sha256"]["verification_contract"],
        "verdict": "PASS",
    }
    if review != expected:
        raise TypesError("SOURCE_REVIEW_INVALID")


def validate_bootstrap_and_tap(admission: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    try:
        bootstrap = tap.validate_bootstrap(admission)
    except (base.RunnerError, tap.TapError) as error:
        raise TypesError(error.code) from error
    tap_spec = base.exact_keys(admission["native_tap"], ("result_path", "result_sha256"), "NATIVE_TAP_BINDING_INVALID")
    tap_path = GOAL_ROOT / "proof/fresh-db-20260908-a2-native-tap-a1-result.json"
    if Path(tap_spec["result_path"]) != tap_path:
        raise TypesError("NATIVE_TAP_BINDING_INVALID")
    raw = exact_file(tap_path, exact_hash(tap_spec["result_sha256"], "NATIVE_TAP_BINDING_INVALID"), "NATIVE_TAP_BINDING_INVALID", 0o600)
    try:
        tap_result = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("NATIVE_TAP_BINDING_INVALID") from error
    pgtap = tap_result.get("pgtap")
    if (
        tap_result.get("schema") != tap.RESULT_SCHEMA
        or tap_result.get("status") != "PASS"
        or tap_result.get("failure_code") is not None
        or tap_result.get("profile") != PROFILE
        or tap_result.get("project_id") != PROJECT_ID
        or tap_result.get("test_count") != 149
        or tap_result.get("bootstrap_result_sha256") != admission["bootstrap"]["result_sha256"]
        or tap_result.get("database") != admission["database"]
        or tap_result.get("credential_removed") is not True
        or tap_result.get("process_group_empty") is not True
        or tap_result.get("cleanup_status") != "PASS"
        or not isinstance(pgtap, dict)
        or pgtap.get("cleanup_marker_remaining") is not False
    ):
        raise TypesError("NATIVE_TAP_BINDING_INVALID")
    try:
        tap.validate_combined_fingerprint(tap_result.get("fingerprint"))
    except (base.RunnerError, tap.TapError, TypeError) as error:
        raise TypesError("NATIVE_TAP_BINDING_INVALID") from error
    if (
        bootstrap.get("manifest_sha256") != admission["source_sha256"]["migration_manifest"]
        or bootstrap.get("migration_count") != 125
        or bootstrap.get("migration_history") != {
            "count": 125,
            "sha256": base.sha256_bytes(base.json_bytes(base.expected_migration_versions())),
            "versions": base.expected_migration_versions(),
        }
    ):
        raise TypesError("BOOTSTRAP_BINDING_INVALID")
    return bootstrap, tap_result


def validate_database_binding(admission: dict[str, Any]) -> dict[str, Any]:
    database = base.exact_keys(
        admission["database"],
        (
            "container_id", "container_selected_sha256", "image_id", "image_ref", "network_id",
            "network_selected_sha256", "repo_digest", "volume_destination", "volume_name",
            "volume_selected_sha256",
        ),
        "DATABASE_BINDING_INVALID",
    )
    if (
        not isinstance(database["container_id"], str)
        or re.fullmatch(r"[0-9a-f]{64}", database["container_id"]) is None
        or database["image_ref"] != base.EXPECTED_IMAGE_REFS["db"]
        or not isinstance(database["image_id"], str)
        or re.fullmatch(r"sha256:[0-9a-f]{64}", database["image_id"]) is None
        or not isinstance(database["repo_digest"], str)
        or "@sha256:" not in database["repo_digest"]
        or not isinstance(database["network_id"], str)
        or re.fullmatch(r"[0-9a-f]{64}", database["network_id"]) is None
        or not isinstance(database["volume_name"], str)
        or not database["volume_name"].endswith(f"_{PROJECT_ID}")
        or not isinstance(database["volume_destination"], str)
        or not database["volume_destination"].startswith("/")
    ):
        raise TypesError("DATABASE_BINDING_INVALID")
    for key in ("container_selected_sha256", "network_selected_sha256", "volume_selected_sha256"):
        exact_hash(database[key], "DATABASE_BINDING_INVALID")
    return database


def validate_lease(spec: Any) -> dict[str, Any]:
    lease = base.exact_keys(spec, ("device", "inode", "path", "sha256"), "LEASE_BINDING_INVALID")
    if (
        lease["path"] != str(base.LEASE_PATH)
        or any(isinstance(lease[key], bool) or not isinstance(lease[key], int) for key in ("device", "inode"))
    ):
        raise TypesError("LEASE_BINDING_INVALID")
    exact_hash(lease["sha256"], "LEASE_BINDING_INVALID")
    return lease


def validate_python_runtime(tool_spec: Any, runner: base.CommandRunner) -> None:
    tool = base.exact_keys(tool_spec, ("path", "resolved_path", "sha256", "version"), "TOOLS_INVALID")
    if not all(isinstance(tool[key], str) and tool[key] for key in tool):
        raise TypesError("TOOLS_INVALID")
    try:
        base.verify_tool(tool, "python")
        running_resolved = Path(sys.executable).resolve(strict=True)
        expected_resolved = PYTHON_PATH.resolve(strict=True)
    except (base.RunnerError, OSError) as error:
        raise TypesError("PYTHON_RUNTIME_INVALID") from error
    if (
        Path(tool["path"]) != PYTHON_PATH
        or Path(tool["resolved_path"]) != expected_resolved
        or running_resolved != expected_resolved
        or tool["version"] != PYTHON_VERSION
        or sys.version_info[:3] != (3, 14, 6)
    ):
        raise TypesError("PYTHON_RUNTIME_INVALID")
    version = runner.run("python-version", [tool["path"], "--version"], 15)
    if version.stdout != f"{PYTHON_VERSION}\n".encode("ascii") or version.stderr:
        raise TypesError("PYTHON_VERSION_MISMATCH")


def validate_tools(admission: dict[str, Any], runner: base.CommandRunner) -> None:
    tools = admission["tools"]
    base.exact_keys(tools, ("docker", "env", "node", "psql", "python", "supabase", "supabase_go"), "TOOLS_INVALID")
    try:
        base.validate_tool_contract({name: tools[name] for name in ("docker", "node", "supabase", "supabase_go")})
        for name in ("env", "psql"):
            tool = base.exact_keys(tools[name], ("path", "resolved_path", "sha256", "version"), "TOOLS_INVALID")
            if not all(isinstance(tool[key], str) and tool[key] for key in tool):
                raise TypesError("TOOLS_INVALID")
        base.verify_tools(admission, runner)
        base.verify_tool(tools["psql"], "psql")
        base.verify_tool(tools["env"], "env")
    except base.RunnerError as error:
        raise TypesError(error.code) from error
    validate_python_runtime(tools["python"], runner)
    if (
        Path(tools["psql"]["path"]) != PSQL_PATH
        or Path(tools["env"]["path"]) != ENV_PATH
        or tools["psql"].get("version") != PSQL_VERSION
        or tools["supabase"].get("version") != SUPABASE_VERSION
        or os.environ.get("PATH") != EXPECTED_PATH
        or Path(shutil.which("docker") or "") != Path(tools["docker"]["path"])
        or shutil.which("podman") is not None
    ):
        raise TypesError("TOOLS_INVALID")
    version = runner.run("psql-version", [tools["psql"]["path"], "--version"], 15)
    if version.stdout.decode("utf-8", "strict").strip() != PSQL_VERSION or version.stderr:
        raise TypesError("PSQL_VERSION_MISMATCH")


def capture_schema_catalog(
    admission: dict[str, Any], runner: base.CommandRunner, pgpass_path: Path, label: str, expected_sha256: str
) -> dict[str, Any]:
    result = runner.run(label, tap.psql_argv(pgpass_path, c7.CATALOG_EVIDENCE_SQL), 180)
    try:
        value = c7.parse_json(result.stdout.strip(), "SCHEMA_CATALOG_INVALID")
        if not isinstance(value, dict) or set(value) != CATALOG_KEYS:
            raise TypesError("SCHEMA_CATALOG_INVALID")
        c7.validate_catalog_migration_history(value)
    except (base.RunnerError, c7.C7Error) as error:
        raise TypesError(error.code) from error
    raw = base.json_bytes(value)
    actual_sha256 = sha256_bytes(raw)
    if actual_sha256 != expected_sha256:
        raise TypesError("SCHEMA_CATALOG_CHANGED")
    return {
        "bytes": len(raw),
        "migration_count": len(value["migration_history"]),
        "sha256": actual_sha256,
    }


def validate_helper_image(spec: Any, runner: base.CommandRunner, docker: str) -> dict[str, Any]:
    value = base.exact_keys(spec, ("architecture", "id", "image_ref", "os", "repo_digest"), "HELPER_IMAGE_INVALID")
    if (
        value["image_ref"] != HELPER_IMAGE_REF
        or re.fullmatch(r"sha256:[0-9a-f]{64}", value["id"] or "") is None
        or not isinstance(value["repo_digest"], str)
        or not value["repo_digest"].startswith("public.ecr.aws/supabase/postgres-meta@sha256:")
        or value["os"] != "linux"
        or value["architecture"] != "arm64"
    ):
        raise TypesError("HELPER_IMAGE_INVALID")
    result = runner.run(
        "pgmeta-image",
        [docker, "image", "inspect", "--format", "{{json .Id}}\t{{json .RepoDigests}}\t{{json .Os}}\t{{json .Architecture}}", HELPER_IMAGE_REF],
        30,
    )
    selected = base.parse_selected(result.stdout, ("id", "repo_digests", "os", "architecture"), "HELPER_IMAGE_INVALID")
    if selected["id"] != value["id"] or value["repo_digest"] not in selected["repo_digests"] or selected["os"] != "linux" or selected["architecture"] != "arm64":
        raise TypesError("HELPER_IMAGE_CHANGED")
    return value


def validate_paths(admission: dict[str, Any]) -> dict[str, Any]:
    paths = base.exact_keys(
        admission["paths"],
        ("helper_marker", "private_dir", "process_marker", "promotion_marker", "proof_dir", "result_path", "state_root"),
        "PATHS_INVALID",
    )
    attempt = admission["attempt"]
    state_root = Path(paths["state_root"])
    private_dir = Path(paths["private_dir"])
    proof_dir = Path(paths["proof_dir"])
    if (
        state_root != GOAL_ROOT
        or proof_dir != GOAL_ROOT / "proof"
        or private_dir != GOAL_ROOT / "private" / attempt
        or Path(paths["result_path"]) != proof_dir / f"{attempt}-result.json"
        or Path(paths["process_marker"]) != GOAL_ROOT / "private/fresh-db-20260908-a2-types-process-active.json"
        or Path(paths["helper_marker"]) != GOAL_ROOT / "private/fresh-db-20260908-a2-types-helper-cleanup-required.json"
        or Path(paths["promotion_marker"]) != GOAL_ROOT / f"private/{RUN_ATTEMPT}/promotion-journal.json"
    ):
        raise TypesError("PATHS_INVALID")
    tap.exact_owned_directory(state_root, 0o755, "PATHS_INVALID")
    tap.exact_owned_directory(state_root / "private", 0o700, "PATHS_INVALID")
    tap.exact_owned_directory(proof_dir, 0o755, "PATHS_INVALID")
    if private_dir.exists() or Path(paths["result_path"]).exists():
        raise TypesError("OUTPUT_NOT_FRESH")
    return paths


def read_admission(path: Path, expected_sha256: str) -> dict[str, Any]:
    if path.parent != GOAL_ROOT / "admissions":
        raise TypesError("ADMISSION_PATH_INVALID")
    raw = exact_file(path, expected_sha256, "ADMISSION_INVALID", 0o600)
    try:
        admission = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("ADMISSION_INVALID") from error
    base.exact_keys(
        admission,
        (
            "action", "attempt", "bootstrap", "capacity", "database", "deadline_epoch", "helper_image",
            "helper_marker_sha256", "lease", "limits", "native_tap", "network", "paths", "pgmeta_version",
            "preexisting_helper_ids", "profile", "project_id", "promotion_marker_sha256", "receipts",
            "recover_from_admission_sha256", "recover_from_attempt", "rest_version", "schema",
            "schema_catalog_sha256", "source_sha256", "target_preimage", "tools", "verdict", "workdir",
        ),
        "ADMISSION_INVALID",
    )
    action = admission["action"]
    attempt = admission["attempt"]
    if (
        admission["schema"] != ADMISSION_SCHEMA
        or action not in ("compare", "promote", "drift", "recover")
        or (action in ("compare", "promote", "drift") and attempt != RUN_ATTEMPT)
        or (action == "recover" and RECOVERY_ATTEMPT.fullmatch(attempt or "") is None)
        or admission["profile"] != PROFILE
        or admission["project_id"] != PROJECT_ID
        or admission["workdir"] != str(WORKDIR)
        or admission["network"] != NETWORK
        or admission["preexisting_helper_ids"] != []
        or admission["verdict"] != "PASS"
        or admission["limits"] != EXPECTED_LIMITS
        or path != GOAL_ROOT / "admissions" / f"{attempt}-admission.json"
    ):
        raise TypesError("ADMISSION_INVALID")
    validate_deadline(admission["deadline_epoch"])
    validate_paths(admission)
    validate_source_hashes(admission["source_sha256"])
    validate_lease(admission["lease"])
    validate_capacity_contract(admission["capacity"])
    if action == "recover":
        if admission["target_preimage"] is not None:
            raise TypesError("DESTINATION_PREIMAGE_INVALID")
    else:
        validate_destination_preimage(admission["target_preimage"])
    validate_pgmeta_version(admission["pgmeta_version"])
    validate_rest_version(admission["rest_version"])
    exact_hash(admission["schema_catalog_sha256"], "SCHEMA_CATALOG_INVALID")
    validate_database_binding(admission)
    _, native_tap = validate_bootstrap_and_tap(admission)
    validate_source_review(admission)
    helper_hash = admission["helper_marker_sha256"]
    promotion_hash = admission["promotion_marker_sha256"]
    if action == "recover":
        exact_hash(admission["recover_from_admission_sha256"], "RECOVERY_BINDING_INVALID")
        if admission["recover_from_attempt"] != RUN_ATTEMPT:
            raise TypesError("RECOVERY_BINDING_INVALID")
        if helper_hash is not None:
            exact_hash(helper_hash, "HELPER_MARKER_BINDING_INVALID")
        if promotion_hash is not None:
            exact_hash(promotion_hash, "PROMOTION_MARKER_BINDING_INVALID")
        if helper_hash is None and promotion_hash is None:
            raise TypesError("RECOVERY_MARKER_MISSING")
    elif any(value is not None for value in (helper_hash, promotion_hash, admission["recover_from_admission_sha256"], admission["recover_from_attempt"])):
        raise TypesError("RECOVERY_BINDING_INVALID")
    admission["_admission_sha256"] = expected_sha256
    admission["_expected_fingerprint"] = native_tap["fingerprint"]
    return admission


def capture_identity(
    admission: dict[str, Any], runner: base.CommandRunner, pgpass_path: Path, label: str, expected: dict[str, Any] | None = None
) -> dict[str, Any]:
    tap.inspect_target(admission, runner, label)
    local = runner.run(f"{label}-container-fingerprint", tap.container_psql_argv(admission, tap.FINGERPRINT_SQL), 30)
    tcp = runner.run(f"{label}-tcp-fingerprint", tap.psql_argv(pgpass_path, tap.FINGERPRINT_SQL), 30)
    local_value = tap.validate_fingerprint(tap.parse_json_line(local.stdout, "DATABASE_FINGERPRINT_INVALID"), "unix")
    tcp_value = tap.validate_fingerprint(tap.parse_json_line(tcp.stdout, "DATABASE_FINGERPRINT_INVALID"), "tcp")
    if tap.canonical_fingerprint(local_value) != tap.canonical_fingerprint(tcp_value):
        raise TypesError("DATABASE_FINGERPRINT_MISMATCH")
    fingerprint = tap.validate_combined_fingerprint(
        {
            **tap.canonical_fingerprint(local_value),
            "container_inet_server_port": local_value["inet_server_port"],
            "container_transport": local_value["transport"],
            "host_inet_server_port": tcp_value["inet_server_port"],
            "host_transport": tcp_value["transport"],
        }
    )
    if expected is not None and fingerprint != expected:
        raise TypesError("DATABASE_FINGERPRINT_CHANGED")
    return fingerprint


def helper_inventory_argv(docker: str, helper_image_id: str) -> list[str]:
    return [
        docker, "container", "ls", "-a", "--no-trunc", "--filter", f"ancestor={helper_image_id}",
        "--filter", f"network={NETWORK}", "--format", "{{json .ID}}",
    ]


def helper_exact_inventory_argv(docker: str, container_id: str) -> list[str]:
    if re.fullmatch(r"[0-9a-f]{64}", container_id) is None:
        raise TypesError("HELPER_ID_INVALID")
    return [
        docker, "container", "ls", "-a", "--no-trunc", "--filter", f"id={container_id}",
        "--format", "{{json .ID}}",
    ]


HELPER_FORMAT = "\t".join(
    (
        "{{json .Id}}", "{{json .Created}}", "{{json .Image}}", "{{json .Config.Image}}",
        "{{json .Config.Labels}}", "{{json .Config.Cmd}}", "{{json .HostConfig.AutoRemove}}",
        "{{json .HostConfig.NetworkMode}}", "{{json .Mounts}}", "{{json .NetworkSettings.Networks}}",
    )
)
HELPER_FIELDS = (
    "id", "created", "image_id", "image_ref", "labels", "cmd", "auto_remove",
    "network_mode", "mounts", "networks",
)


def parse_helper_inventory(raw: bytes) -> list[str]:
    try:
        lines = raw.decode("utf-8", "strict").splitlines()
        values = [json.loads(line) for line in lines if line]
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("HELPER_INVENTORY_INVALID") from error
    if any(not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None for value in values) or len(values) != len(set(values)):
        raise TypesError("HELPER_INVENTORY_INVALID")
    return values


def validate_helper_snapshot(
    raw: bytes, helper: dict[str, Any], network_id: str, launch_epoch: float, expected_id: str
) -> dict[str, Any]:
    selected = base.parse_selected(raw, HELPER_FIELDS, "HELPER_INSPECT_INVALID")
    networks = selected["networks"]
    created_epoch = parse_timestamp(selected["created"], "HELPER_INSPECT_INVALID")
    if (
        selected["id"] != expected_id
        or selected["image_id"] != helper["id"]
        or selected["image_ref"] != helper["image_ref"]
        or selected["labels"] not in (None, {})
        or selected["cmd"] != ["node", "dist/server/server.js"]
        or selected["auto_remove"] is not True
        or selected["network_mode"] != NETWORK
        or selected["mounts"] != []
        or not isinstance(networks, dict)
        or set(networks) != {NETWORK}
        or not isinstance(networks[NETWORK], dict)
        or networks[NETWORK].get("NetworkID") != network_id
        or created_epoch < launch_epoch - 2
        or created_epoch > time.time() + 5
    ):
        raise TypesError("HELPER_INSPECT_INVALID")
    return selected


def probe_command(argv: list[str], timeout: int = HELPER_PROBE_TIMEOUT_SECONDS) -> base.CommandResult:
    process = subprocess.Popen(
        argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        shell=False, close_fds=True, start_new_session=True,
    )
    timed_out = False
    try:
        try:
            stdout, stderr = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            stdout, stderr = b"", b""
    finally:
        base.terminate_and_reap_process_group(process, PROCESS_TERM_SECONDS)
    if timed_out:
        raise TypesError("HELPER_PROBE_TIMEOUT")
    if process.returncode != 0 or stderr or len(stdout) > 256 * 1024:
        raise TypesError("HELPER_PROBE_FAILED")
    return base.CommandResult(process.returncode, stdout, stderr, timed_out)


def set_child_output_limit() -> None:
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_CAPTURE_BYTES, MAX_CAPTURE_BYTES))


def probe_helper_ids(docker: str, helper_image_id: str) -> list[str]:
    return parse_helper_inventory(probe_command(helper_inventory_argv(docker, helper_image_id)).stdout)


def probe_exact_helper_id(docker: str, container_id: str) -> list[str]:
    values = parse_helper_inventory(probe_command(helper_exact_inventory_argv(docker, container_id)).stdout)
    if any(value != container_id for value in values) or len(values) > 1:
        raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
    return values


def inspect_helper(docker: str, container_id: str, helper: dict[str, Any], network_id: str, launch_epoch: float) -> dict[str, Any]:
    result = probe_command([docker, "container", "inspect", "--format", HELPER_FORMAT, container_id])
    return validate_helper_snapshot(result.stdout, helper, network_id, launch_epoch, container_id)


def generation_argv(admission: dict[str, Any]) -> list[str]:
    tools = admission["tools"]
    return [
        tools["env"]["path"], "SUPABASE_INTERNAL_IMAGE_REGISTRY=public.ecr.aws",
        tools["supabase"]["path"], "gen", "types", "--local", "--lang", "typescript",
        "--schema", "public", "--workdir", str(WORKDIR), "--network-id", NETWORK,
    ]


def write_marker(path: Path, value: dict[str, Any]) -> tuple[int, int]:
    base.exclusive_json(path, value)
    return marker_identity(path, "MARKER_INVALID")


def process_marker_gate(path: Path, attempt: str, source_sha256: dict[str, str]) -> None:
    if not path_present(path):
        return
    identity = marker_identity(path, "PROCESS_MARKER_INVALID")
    try:
        value = json.loads(path.read_text("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("PROCESS_MARKER_INVALID") from error
    if not isinstance(value, dict):
        raise TypesError("PROCESS_MARKER_INVALID")
    base.exact_keys(value, ("attempt", "pgid", "schema", "source_sha256", "state"), "PROCESS_MARKER_INVALID")
    if (
        value["schema"] != PROCESS_MARKER_SCHEMA
        or value["attempt"] != attempt
        or value["source_sha256"] != source_sha256
        or value["state"] not in ("starting", "active")
        or (value["pgid"] is not None and (isinstance(value["pgid"], bool) or not isinstance(value["pgid"], int) or value["pgid"] <= 1))
    ):
        raise TypesError("PROCESS_MARKER_INVALID")
    if value["pgid"] is not None and tap.process_group_exists(value["pgid"]):
        raise TypesError("PROCESS_GROUP_UNRESOLVED")
    unlink_exact(path, identity, "PROCESS_MARKER_CLEAR_FAILED")


def run_generation(
    admission: dict[str, Any], runner: base.CommandRunner, helper: dict[str, Any], helper_marker_identity: tuple[int, int]
) -> tuple[base.CommandResult, dict[str, Any], tuple[int, int]]:
    if runner.active is not None:
        raise TypesError("CHILD_STILL_ACTIVE")
    remaining = min(runner.stage_deadline, runner.global_deadline) - time.monotonic()
    if remaining <= 0:
        raise TypesError("GENERATION_DEADLINE_EXHAUSTED")
    timeout = min(GENERATION_TIMEOUT_SECONDS, remaining)
    runner.sequence += 1
    prefix = f"{runner.sequence:03d}-supabase-gen-types"
    stdout_path = runner.private_dir / f"{prefix}.stdout"
    stderr_path = runner.private_dir / f"{prefix}.stderr"
    process_marker = Path(admission["paths"]["process_marker"])
    helper_marker = Path(admission["paths"]["helper_marker"])
    argv = generation_argv(admission)
    launch_epoch = time.time()
    launch_mono = time.monotonic()
    process_identity = write_marker(
        process_marker,
        {
            "attempt": admission["attempt"],
            "pgid": None,
            "schema": PROCESS_MARKER_SCHEMA,
            "source_sha256": admission["source_sha256"],
            "state": "starting",
        },
    )
    observed_id: str | None = None
    snapshot: dict[str, Any] | None = None
    probe_count = 0
    timed_out = False
    interrupted = False
    returncode = -1
    process: subprocess.Popen[bytes] | None = None
    pending: BaseException | None = None
    with runner._exclusive(stdout_path) as stdout_file, runner._exclusive(stderr_path) as stderr_file:
        try:
            process = subprocess.Popen(
                argv, stdin=subprocess.DEVNULL, stdout=stdout_file, stderr=stderr_file,
                shell=False, close_fds=True, start_new_session=True, preexec_fn=set_child_output_limit,
            )
            runner.active = process
            process_identity = durable_replace_json(
                process_marker,
                {
                    "attempt": admission["attempt"],
                    "pgid": process.pid,
                    "schema": PROCESS_MARKER_SCHEMA,
                    "source_sha256": admission["source_sha256"],
                    "state": "active",
                },
                process_identity,
            )
            helper_marker_identity = durable_replace_json(
                helper_marker,
                {
                    **json.loads(helper_marker.read_text("utf-8")),
                    "launch_epoch": launch_epoch,
                    "state": "active",
                },
                helper_marker_identity,
            )
            while process.poll() is None:
                if time.monotonic() - launch_mono >= timeout:
                    timed_out = True
                    break
                if stdout_path.stat().st_size > MAX_CAPTURE_BYTES or stderr_path.stat().st_size > MAX_CAPTURE_BYTES:
                    raise TypesError("GENERATION_OUTPUT_TOO_LARGE")
                probe_count += 1
                ids = probe_helper_ids(admission["tools"]["docker"]["path"], helper["id"])
                if len(ids) > 1:
                    raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
                if ids:
                    candidate = ids[0]
                    if observed_id is not None and candidate != observed_id:
                        raise TypesError("HELPER_ID_CHANGED")
                    try:
                        candidate_snapshot = inspect_helper(
                            admission["tools"]["docker"]["path"], candidate, helper,
                            admission["database"]["network_id"], launch_epoch,
                        )
                    except TypesError as error:
                        if error.code != "HELPER_PROBE_FAILED":
                            raise
                    else:
                        observed_id = candidate
                        snapshot = candidate_snapshot
                time.sleep(HELPER_POLL_SECONDS)
            if process.poll() is not None:
                returncode = process.returncode
        except BaseException as error:
            pending = error
            interrupted = not isinstance(error, TypesError)
        finally:
            if process is not None:
                try:
                    tap.terminate_known_group(runner, process, process.pid)
                    returncode = process.returncode
                    runner.active = None
                    if tap.process_group_exists(process.pid):
                        raise TypesError("PROCESS_GROUP_UNRESOLVED")
                    unlink_exact(process_marker, process_identity, "PROCESS_MARKER_CLEAR_FAILED")
                except BaseException as error:
                    pending = pending or error
            else:
                try:
                    unlink_exact(process_marker, process_identity, "PROCESS_MARKER_CLEAR_FAILED")
                except BaseException as error:
                    pending = pending or error
    stdout_size = stdout_path.stat().st_size
    stderr_size = stderr_path.stat().st_size
    stdout = stdout_path.read_bytes() if stdout_size <= MAX_CAPTURE_BYTES else b""
    stderr = stderr_path.read_bytes() if stderr_size <= MAX_CAPTURE_BYTES else b""
    runner.receipts.append(
        {
            "argv": argv,
            "elapsed_ms": int((time.monotonic() - launch_mono) * 1000),
            "helper_observed": observed_id is not None,
            "interrupted": interrupted,
            "label": "supabase-gen-types",
            "process_group": process.pid if process is not None else None,
            "returncode": returncode,
            "stage": runner.stage,
            "stderr_bytes": stderr_size,
            "stderr_sha256": base.sha256_path(stderr_path),
            "stdout_bytes": stdout_size,
            "stdout_sha256": base.sha256_path(stdout_path),
            "timed_out": timed_out,
        }
    )
    if pending is not None:
        raise pending
    if stdout_size > MAX_CAPTURE_BYTES or stderr_size > MAX_CAPTURE_BYTES:
        raise TypesError("GENERATION_OUTPUT_TOO_LARGE")
    if timed_out:
        raise TypesError("GENERATION_TIMEOUT")
    if returncode != 0:
        raise TypesError("GENERATION_FAILED")
    if observed_id is None or snapshot is None:
        raise TypesError("HELPER_NOT_OBSERVED")
    helper_marker_identity = durable_replace_json(
        helper_marker,
        {
            **json.loads(helper_marker.read_text("utf-8")),
            "helper_container_id": observed_id,
            "helper_snapshot": snapshot,
            "helper_snapshot_sha256": base.selected_sha256(snapshot),
            "state": "observed",
        },
        helper_marker_identity,
    )
    return base.CommandResult(returncode, stdout, stderr, timed_out), {
        "container_id": observed_id,
        "probe_count": probe_count,
        "snapshot": snapshot,
        "snapshot_sha256": base.selected_sha256(snapshot),
    }, helper_marker_identity


def validate_generated_body(raw: bytes) -> str:
    if not MIN_GENERATED_BYTES <= len(raw) <= MAX_CAPTURE_BYTES or b"\x00" in raw or b"\x1b" in raw or b"\r" in raw:
        raise TypesError("GENERATED_TYPES_INVALID")
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise TypesError("GENERATED_TYPES_INVALID") from error
    if (
        not text.startswith("export type Json =")
        or "export type Database = {" not in text
        or re.search(r"\n\s+public:\s*\{", text) is None
        or any(re.search(rf"\n  {schema}:\s*\{{", text) for schema in ("auth", "storage", "graphql_public"))
        or any(re.search(rf"\b{name}:\s*\{{", text) is None for name in (
            "actors", "scope_grants", "stock_operations", "tenants", "venues", "pilot_commit_receipt",
        ))
    ):
        raise TypesError("GENERATED_TYPES_INVALID")
    return text


def validate_generation_stderr(raw: bytes) -> dict[str, Any]:
    if raw != EXPECTED_GENERATION_STDERR:
        raise TypesError("GENERATION_STDERR_INVALID")
    return {"bytes": len(raw), "sha256": sha256_bytes(raw)}


def compose_artifact(body: str) -> bytes:
    return (ARTIFACT_HEADER + body.rstrip() + "\n").encode("utf-8")


def brace_delta(line: str, in_block_comment: bool = False) -> tuple[int, bool]:
    """Net `{` minus `}` on one line, ignoring braces inside quoted strings,
    `//` line comments and `/* */` block comments. Returns the delta and
    whether a block comment is still open at end of line."""
    depth = 0
    quote = ""
    index = 0
    while index < len(line):
        char = line[index]
        pair = line[index:index + 2]
        if in_block_comment:
            if pair == "*/":
                in_block_comment = False
                index += 2
                continue
        elif quote:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = ""
        elif pair == "//":
            break
        elif pair == "/*":
            in_block_comment = True
            index += 2
            continue
        elif char in "\"'`":
            quote = char
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
        index += 1
    return depth, in_block_comment


def normalize_ambient_type_fields(text: str) -> str:
    """Strip the ambient __InternalSupabase block (and the two comment lines
    that introduce it) with a brace-depth scanner, so a nested object inside
    the block is removed whole instead of leaving its tail behind."""
    lines = text.splitlines(keepends=True)
    kept: list[str] = []
    index = 0
    while index < len(lines):
        if AMBIENT_INTERNAL_OPEN.match(lines[index]) is None:
            kept.append(lines[index])
            index += 1
            continue
        while kept and kept[-1].strip() in AMBIENT_INTERNAL_COMMENTS:
            kept.pop()
        depth = 0
        closed = False
        in_block_comment = False
        while index < len(lines):
            delta, in_block_comment = brace_delta(lines[index], in_block_comment)
            depth += delta
            index += 1
            if depth <= 0:
                closed = True
                break
        if not closed:
            # An ambient block that never closes would otherwise swallow the
            # whole remainder of the file and report false agreement.
            raise TypesError("DRIFT_INPUT_MALFORMED")
    return "".join(kept)


def exported_symbol_names(text: str) -> set[str]:
    return set(EXPORT_SYMBOL_RE.findall(text))


def build_drift_report(
    committed_path: Path, committed_raw: bytes, generated_path: Path, generated_raw: bytes
) -> dict[str, Any]:
    if not committed_raw or not generated_raw:
        raise TypesError("DRIFT_INPUT_MALFORMED")
    try:
        committed_source = committed_raw.decode("utf-8", "strict")
        generated_source = generated_raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise TypesError("DRIFT_INPUT_MALFORMED") from error
    committed_text = normalize_ambient_type_fields(committed_source)
    generated_text = normalize_ambient_type_fields(generated_source)
    committed_symbols = exported_symbol_names(committed_text)
    generated_symbols = exported_symbol_names(generated_text)
    return {
        "committed_path": str(committed_path),
        "committed_sha256": sha256_bytes(committed_raw),
        "drifted": committed_text != generated_text,
        "generated_path": str(generated_path),
        "generated_sha256": sha256_bytes(generated_raw),
        # `drifted` and the symbol sets are computed on the NORMALIZED text
        # while the sha256 pair is over the raw artifact bytes, so both line
        # deltas are reported under names that say which text they measure.
        "normalized_line_delta": len(generated_text.splitlines()) - len(committed_text.splitlines()),
        "raw_line_delta": len(generated_source.splitlines()) - len(committed_source.splitlines()),
        "schema": DRIFT_REPORT_SCHEMA,
        "symbols_added": sorted(generated_symbols - committed_symbols),
        "symbols_removed": sorted(committed_symbols - generated_symbols),
    }


def discard_journal_file(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


def write_journal_bytes(path: Path, data: bytes) -> None:
    """Create one private journal file exclusively. An existing file (a retry
    over a previous attempt's output) and an I/O fault are distinct failures,
    and neither leaves a partial file behind."""
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except FileExistsError as error:
        raise TypesError("DRIFT_ARTIFACT_EXISTS") from error
    except OSError as error:
        raise TypesError("DRIFT_JOURNAL_WRITE_FAILED") from error
    try:
        try:
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                if written < 1:
                    raise OSError("short write")
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError as error:
        discard_journal_file(path)
        raise TypesError("DRIFT_JOURNAL_WRITE_FAILED") from error


def write_drift_report(
    runner: base.CommandRunner, attempt: str, artifact: bytes, preimage: dict[str, Any]
) -> dict[str, Any]:
    """Write the generated artifact and a drift report into the run's private
    journal directory only. This never reads or writes DESTINATION_PATH itself
    beyond the read already performed to confirm the preimage still matches."""
    # Three distinct failure families, never conflated:
    #   DESTINATION_PREIMAGE_CHANGED  a concurrently modified committed file
    #   DRIFT_INPUT_MALFORMED         the compared bytes are unusable
    #   DRIFT_JOURNAL_WRITE_FAILED /  our own journal files could not be
    #   DRIFT_ARTIFACT_EXISTS         written (I/O fault, or a retry landing
    #                                 on files a previous attempt left behind)
    #
    # Re-verify the FULL admitted preimage identity (device, inode, size,
    # mode, sha256) immediately before writing anything. exact_file alone
    # only re-checks mode/sha256 plus regular-file safety properties
    # (nlink, owner) — it does not compare device/inode, so a same-content
    # replacement of the committed file between admission and this call
    # (new inode, identical bytes) would otherwise pass unnoticed. Reuse the
    # same preimage helper used at admission time rather than duplicating
    # its comparison here.
    validate_destination_preimage(preimage)
    committed_raw = exact_file(DESTINATION_PATH, preimage["sha256"], "DESTINATION_PREIMAGE_CHANGED", preimage["mode"])
    generated_path = runner.private_dir / f"{attempt}-drift-generated.ts"
    report_path = runner.private_dir / f"{attempt}-drift-report.json"
    write_journal_bytes(generated_path, artifact)
    try:
        report = build_drift_report(DESTINATION_PATH, committed_raw, generated_path, artifact)
        try:
            base.exclusive_json(report_path, report)
        except FileExistsError as error:
            raise TypesError("DRIFT_ARTIFACT_EXISTS") from error
        except OSError as error:
            raise TypesError("DRIFT_JOURNAL_WRITE_FAILED") from error
    except BaseException:
        # The generated artifact is only ever evidence for a report; without
        # one it is a partial write, so it does not survive the failure.
        discard_journal_file(generated_path)
        raise
    return {**report, "report_path": str(report_path)}


def promotion_marker_value(
    artifact: bytes,
    preimage: dict[str, Any],
    attempt: str,
    admission_sha256: str,
    source_sha256: dict[str, str],
    staging: Path,
) -> dict[str, Any]:
    return {
        "admission_sha256": admission_sha256,
        "artifact_bytes": len(artifact),
        "artifact_sha256": sha256_bytes(artifact),
        "attempt": attempt,
        "destination_path": str(DESTINATION_PATH),
        "preimage": preimage,
        "schema": PROMOTION_MARKER_SCHEMA,
        "source_sha256": source_sha256,
        "staging_identity": None,
        "staging_path": str(staging),
        "state": "prepared",
    }


def validate_promotion_marker(admission: dict[str, Any], marker: Any) -> dict[str, Any]:
    if not isinstance(marker, dict):
        raise TypesError("PROMOTION_MARKER_INVALID")
    base.exact_keys(
        marker,
        (
            "admission_sha256", "artifact_bytes", "artifact_sha256", "attempt", "destination_path",
            "preimage", "schema", "source_sha256", "staging_identity", "staging_path", "state",
        ),
        "PROMOTION_MARKER_INVALID",
    )
    expected_attempt = admission["recover_from_attempt"] if admission["action"] == "recover" else admission["attempt"]
    expected_admission = (
        admission["recover_from_admission_sha256"] if admission["action"] == "recover" else admission["_admission_sha256"]
    )
    staging = DESTINATION_PATH.parent / f".{DESTINATION_PATH.name}.{expected_attempt}.tmp"
    preimage = base.exact_keys(
        marker["preimage"], ("bytes", "device", "inode", "mode", "path", "sha256"), "PROMOTION_MARKER_INVALID"
    )
    if (
        marker["schema"] != PROMOTION_MARKER_SCHEMA
        or marker["attempt"] != expected_attempt
        or marker["admission_sha256"] != expected_admission
        or marker["source_sha256"] != admission["source_sha256"]
        or marker["destination_path"] != str(DESTINATION_PATH)
        or marker["staging_path"] != str(staging)
        or marker["state"] not in ("prepared", "staged", "replaced", "verified", "reconciled_preimage")
        or isinstance(marker["artifact_bytes"], bool)
        or not isinstance(marker["artifact_bytes"], int)
        or marker["artifact_bytes"] < 1
        or Path(preimage["path"]) != DESTINATION_PATH
        or preimage["mode"] != 0o644
        or any(isinstance(preimage[key], bool) or not isinstance(preimage[key], int) or preimage[key] < 0 for key in ("bytes", "device", "inode"))
    ):
        raise TypesError("PROMOTION_MARKER_INVALID")
    exact_hash(marker["artifact_sha256"], "PROMOTION_MARKER_INVALID")
    exact_hash(preimage["sha256"], "PROMOTION_MARKER_INVALID")
    identity = marker["staging_identity"]
    if identity is not None:
        identity = base.exact_keys(identity, ("device", "inode"), "PROMOTION_MARKER_INVALID")
        if any(isinstance(identity[key], bool) or not isinstance(identity[key], int) for key in identity):
            raise TypesError("PROMOTION_MARKER_INVALID")
    return marker


def promote_artifact(
    path: Path,
    artifact: bytes,
    preimage: dict[str, Any],
    attempt: str,
    promotion_path: Path,
    admission_sha256: str,
    source_sha256: dict[str, str],
) -> dict[str, Any]:
    if destination_state(path) != {key: preimage[key] for key in ("bytes", "device", "inode", "mode", "sha256")}:
        raise TypesError("DESTINATION_PREIMAGE_CHANGED")
    staging = path.parent / f".{path.name}.{attempt}.tmp"
    if path_present(staging) or path_present(promotion_path):
        raise TypesError("PROMOTION_STAGING_EXISTS")
    marker = promotion_marker_value(artifact, preimage, attempt, admission_sha256, source_sha256, staging)
    marker_identity = write_marker(promotion_path, marker)
    fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), preimage["mode"])
    staging_identity: tuple[int, int] | None = None
    try:
        info = os.fstat(fd)
        staging_identity = (info.st_dev, info.st_ino)
        view = memoryview(artifact)
        while view:
            written = os.write(fd, view)
            if written < 1:
                raise OSError("short write")
            view = view[written:]
        os.fsync(fd)
        os.close(fd)
        fd = -1
        marker = {
            **marker,
            "staging_identity": {"device": staging_identity[0], "inode": staging_identity[1]},
            "state": "staged",
        }
        marker_identity = durable_replace_json(promotion_path, marker, marker_identity)
        if destination_state(path) != {key: preimage[key] for key in ("bytes", "device", "inode", "mode", "sha256")}:
            raise TypesError("DESTINATION_PREIMAGE_CHANGED")
        os.replace(staging, path)
        directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
        marker = {**marker, "state": "replaced"}
        marker_identity = durable_replace_json(promotion_path, marker, marker_identity)
    except BaseException:
        if fd >= 0:
            os.close(fd)
        raise
    final = destination_state(path)
    if final["sha256"] != sha256_bytes(artifact) or final["bytes"] != len(artifact) or final["mode"] != preimage["mode"]:
        raise TypesError("PROMOTION_VERIFY_FAILED")
    marker = {**marker, "state": "verified"}
    durable_replace_json(promotion_path, marker, marker_identity)
    return {**final, "journal_path": str(promotion_path), "journal_sha256": base.sha256_path(promotion_path)}


def read_promotion_marker(admission: dict[str, Any]) -> tuple[dict[str, Any], tuple[int, int]]:
    path = Path(admission["paths"]["promotion_marker"])
    identity = marker_identity(path, "PROMOTION_MARKER_INVALID")
    raw = exact_file(path, admission["promotion_marker_sha256"], "PROMOTION_MARKER_INVALID", 0o600)
    try:
        marker = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("PROMOTION_MARKER_INVALID") from error
    return validate_promotion_marker(admission, marker), identity


def recover_promotion(admission: dict[str, Any]) -> dict[str, Any] | None:
    if admission["promotion_marker_sha256"] is None:
        return None
    marker, identity = read_promotion_marker(admission)
    destination = destination_state(DESTINATION_PATH)
    preimage = marker["preimage"]
    preimage_state = {key: preimage[key] for key in ("bytes", "device", "inode", "mode", "sha256")}
    artifact_matches = (
        destination["bytes"] == marker["artifact_bytes"]
        and destination["sha256"] == marker["artifact_sha256"]
        and destination["mode"] == preimage["mode"]
    )
    staging = Path(marker["staging_path"])
    staging_present = path_present(staging)
    if artifact_matches:
        if staging_present:
            raise TypesError("PROMOTION_RECOVERY_AMBIGUOUS")
    elif destination == preimage_state:
        if marker["state"] == "prepared" and not staging_present:
            marker = {**marker, "state": "reconciled_preimage"}
            durable_replace_json(Path(admission["paths"]["promotion_marker"]), marker, identity)
            return {"changed": False, "final": destination, "state": marker["state"]}
        if marker["state"] != "staged" or not staging_present or marker["staging_identity"] is None:
            raise TypesError("PROMOTION_RECOVERY_AMBIGUOUS")
        info = exact_regular_file(staging, "PROMOTION_RECOVERY_AMBIGUOUS", preimage["mode"])
        if (
            {"device": info.st_dev, "inode": info.st_ino} != marker["staging_identity"]
            or info.st_size != marker["artifact_bytes"]
            or base.sha256_path(staging) != marker["artifact_sha256"]
        ):
            raise TypesError("PROMOTION_RECOVERY_AMBIGUOUS")
        os.replace(staging, DESTINATION_PATH)
        directory_fd = os.open(DESTINATION_PATH.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
        destination = destination_state(DESTINATION_PATH)
        artifact_matches = destination["bytes"] == marker["artifact_bytes"] and destination["sha256"] == marker["artifact_sha256"]
    else:
        raise TypesError("PROMOTION_RECOVERY_AMBIGUOUS")
    if not artifact_matches:
        raise TypesError("PROMOTION_VERIFY_FAILED")
    marker = {**marker, "state": "verified"}
    durable_replace_json(Path(admission["paths"]["promotion_marker"]), marker, identity)
    return {"changed": True, "final": destination, "state": "verified"}


def settle_artifact(
    action: str,
    artifact: bytes,
    preimage: dict[str, Any],
    attempt: str,
    promotion_path: Path,
    admission_sha256: str,
    source_sha256: dict[str, str],
) -> dict[str, Any]:
    if action not in ("compare", "promote"):
        raise TypesError("ACTION_INVALID")
    matches = sha256_bytes(artifact) == preimage["sha256"] and len(artifact) == preimage["bytes"]
    if action == "promote" and not matches:
        final = promote_artifact(
            DESTINATION_PATH, artifact, preimage, attempt, promotion_path, admission_sha256, source_sha256
        )
        return {"action": action, "changed": True, "final": final, "preimage_sha256": preimage["sha256"]}
    validate_destination_preimage(preimage)
    if action == "compare" and not matches:
        raise TypesError("GENERATED_TYPES_DRIFT")
    return {
        "action": action,
        "changed": False,
        "final": destination_state(DESTINATION_PATH),
        "preimage_sha256": preimage["sha256"],
    }


def helper_marker_value(admission: dict[str, Any], fingerprint: dict[str, Any]) -> dict[str, Any]:
    return {
        "admission_sha256": admission["_admission_sha256"],
        "attempt": admission["attempt"],
        "database_fingerprint": fingerprint,
        "helper_container_id": None,
        "helper_image": admission["helper_image"],
        "helper_snapshot": None,
        "helper_snapshot_sha256": None,
        "launch_epoch": None,
        "network": NETWORK,
        "network_id": admission["database"]["network_id"],
        "schema": HELPER_MARKER_SCHEMA,
        "source_sha256": admission["source_sha256"],
        "state": "armed",
    }


def validate_helper_marker_value(admission: dict[str, Any], marker: Any) -> dict[str, Any]:
    if not isinstance(marker, dict):
        raise TypesError("HELPER_MARKER_INVALID")
    base.exact_keys(
        marker,
        (
            "admission_sha256", "attempt", "database_fingerprint", "helper_container_id", "helper_image",
            "helper_snapshot", "helper_snapshot_sha256", "launch_epoch", "network", "network_id", "schema",
            "source_sha256", "state",
        ),
        "HELPER_MARKER_INVALID",
    )
    if (
        marker["attempt"] != (admission["recover_from_attempt"] if admission.get("action") == "recover" else admission["attempt"])
        or marker["admission_sha256"] != (
            admission["recover_from_admission_sha256"] if admission.get("action") == "recover" else admission["_admission_sha256"]
        )
        or marker["database_fingerprint"] != tap.validate_combined_fingerprint(marker["database_fingerprint"])
        or marker["schema"] != HELPER_MARKER_SCHEMA
        or marker["helper_image"] != admission["helper_image"]
        or marker["network"] != NETWORK
        or marker["network_id"] != admission["database"]["network_id"]
        or marker["source_sha256"] != admission["source_sha256"]
        or marker["state"] not in ("armed", "active", "observed", "cleanup")
        or (marker["helper_container_id"] is not None and re.fullmatch(r"[0-9a-f]{64}", marker["helper_container_id"]) is None)
        or (marker["helper_snapshot_sha256"] is not None and re.fullmatch(r"[0-9a-f]{64}", marker["helper_snapshot_sha256"]) is None)
        or (marker["launch_epoch"] is not None and (isinstance(marker["launch_epoch"], bool) or not isinstance(marker["launch_epoch"], (int, float))))
    ):
        raise TypesError("HELPER_MARKER_INVALID")
    if (marker["helper_snapshot"] is None) != (marker["helper_snapshot_sha256"] is None):
        raise TypesError("HELPER_MARKER_INVALID")
    if marker["helper_snapshot"] is not None:
        snapshot = marker["helper_snapshot"]
        if not isinstance(snapshot, dict) or set(snapshot) != set(HELPER_FIELDS) or base.selected_sha256(snapshot) != marker["helper_snapshot_sha256"]:
            raise TypesError("HELPER_MARKER_INVALID")
    return marker


def read_helper_marker(admission: dict[str, Any]) -> tuple[dict[str, Any], tuple[int, int]]:
    path = Path(admission["paths"]["helper_marker"])
    identity = marker_identity(path, "HELPER_MARKER_INVALID")
    raw = exact_file(path, admission["helper_marker_sha256"], "HELPER_MARKER_INVALID", 0o600)
    try:
        marker = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TypesError("HELPER_MARKER_INVALID") from error
    return validate_helper_marker_value(admission, marker), identity


def cleanup_helper(
    admission: dict[str, Any], runner: base.CommandRunner, marker: dict[str, Any], marker_id: tuple[int, int]
) -> tuple[bool, tuple[int, int], str | None, dict[str, Any]]:
    marker = validate_helper_marker_value(admission, marker)
    docker = admission["tools"]["docker"]["path"]
    helper = admission["helper_image"]
    filtered_before = probe_helper_ids(docker, helper["id"])
    captured_id = marker["helper_container_id"]
    exact_before = probe_exact_helper_id(docker, captured_id) if captured_id is not None else []
    if captured_id is not None and not exact_before:
        if filtered_before:
            raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
        return True, marker_id, captured_id, {
            "captured_id_present_before": False,
            "filtered_before": filtered_before,
            "filtered_after": [],
            "snapshot": marker["helper_snapshot"],
        }
    if captured_id is None:
        if not filtered_before:
            return True, marker_id, None, {
                "captured_id_present_before": False,
                "filtered_before": [],
                "filtered_after": [],
                "snapshot": None,
            }
        if len(filtered_before) != 1:
            raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
        container_id = filtered_before[0]
    else:
        if any(value != captured_id for value in filtered_before) or len(filtered_before) > 1:
            raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
        container_id = captured_id
    if marker.get("launch_epoch") is None:
        raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
    snapshot = inspect_helper(docker, container_id, helper, admission["database"]["network_id"], marker["launch_epoch"])
    if marker["helper_snapshot"] is not None and snapshot != marker["helper_snapshot"]:
        raise TypesError("HELPER_ATTRIBUTION_AMBIGUOUS")
    marker = {
        **marker,
        "helper_container_id": container_id,
        "helper_snapshot": snapshot,
        "helper_snapshot_sha256": base.selected_sha256(snapshot),
        "state": "cleanup",
    }
    marker_id = durable_replace_json(Path(admission["paths"]["helper_marker"]), marker, marker_id)
    for label, argv in (
        ("pgmeta-stop", [docker, "container", "stop", "--time", "10", container_id]),
        ("pgmeta-kill", [docker, "container", "kill", container_id]),
        ("pgmeta-remove", [docker, "container", "rm", "--force", container_id]),
    ):
        if not probe_exact_helper_id(docker, container_id):
            break
        runner.run(label, argv, 30, check=False)
    if probe_exact_helper_id(docker, container_id):
        raise TypesError("HELPER_CLEANUP_UNRESOLVED")
    filtered_after = probe_helper_ids(docker, helper["id"])
    if filtered_after:
        raise TypesError("HELPER_CLEANUP_UNRESOLVED")
    return True, marker_id, container_id, {
        "captured_id_present_before": True,
        "filtered_before": filtered_before,
        "filtered_after": filtered_after,
        "snapshot": snapshot,
    }


def run(admission_path: Path, expected_admission_sha256: str) -> dict[str, Any]:
    if re.fullmatch(r"[0-9a-f]{64}", expected_admission_sha256) is None:
        raise TypesError("ADMISSION_HASH_INVALID")
    base.assert_clean_environment(dict(os.environ))
    started_epoch = int(time.time())
    started_mono = time.monotonic()
    admission: dict[str, Any] | None = None
    lease_fd: int | None = None
    runner: base.CommandRunner | None = None
    result_path: Path | None = None
    pgpass_path: Path | None = None
    pgpass_identity: tuple[int, int] | None = None
    credential_removed = False
    fingerprint: dict[str, Any] | None = None
    helper_marker: dict[str, Any] | None = None
    helper_marker_id: tuple[int, int] | None = None
    helper_public: dict[str, Any] | None = None
    helper_absent = False
    process_group_empty = True
    generated_public: dict[str, Any] | None = None
    generation_stderr_public: dict[str, Any] | None = None
    promotion_public: dict[str, Any] | None = None
    drift_public: dict[str, Any] | None = None
    capacity_public: dict[str, Any] | None = None
    catalog_public: dict[str, Any] | None = None
    materialized_public: dict[str, Any] | None = None
    commands_sha256: str | None = None
    status = "FAIL"
    failure_code: str | None = None
    stage = "LEASE"

    try:
        lease_fd = base.acquire_lease()
        stage = "ADMISSION"
        admission = read_admission(admission_path, expected_admission_sha256)
        expected_fingerprint = admission.pop("_expected_fingerprint")
        base.verify_lease_binding(lease_fd, admission["lease"])
        result_path = Path(admission["paths"]["result_path"])
        marker_attempt = admission["recover_from_attempt"] if admission["action"] == "recover" else admission["attempt"]
        process_marker_gate(Path(admission["paths"]["process_marker"]), marker_attempt, admission["source_sha256"])
        helper_path = Path(admission["paths"]["helper_marker"])
        promotion_path = Path(admission["paths"]["promotion_marker"])
        if admission["action"] == "recover":
            if path_present(helper_path) != (admission["helper_marker_sha256"] is not None):
                raise TypesError("HELPER_MARKER_BINDING_INVALID")
            if path_present(promotion_path) != (admission["promotion_marker_sha256"] is not None):
                raise TypesError("PROMOTION_MARKER_BINDING_INVALID")
        elif path_present(helper_path) or path_present(promotion_path):
            raise TypesError("RECOVERY_REQUIRED")

        create_private_directory(Path(admission["paths"]["private_dir"]))
        global_deadline = time.monotonic() + (admission["deadline_epoch"] - time.time())
        runner = base.CommandRunner(Path(admission["paths"]["private_dir"]), global_deadline)
        runner.set_stage("PREFLIGHT", remaining_stage_deadline(global_deadline, PREFLIGHT_TIMEOUT_SECONDS, GENERATION_TIMEOUT_SECONDS + CLEANUP_TIMEOUT_SECONDS + POSTFLIGHT_TIMEOUT_SECONDS))
        stage = "TOOLS"
        validate_tools(admission, runner)
        capacity_public = base.verify_capacity(admission, runner, admission["tools"]["docker"]["path"])
        validate_transient_capacity(admission["action"], capacity_public, admission["capacity"])
        helper_image = validate_helper_image(admission["helper_image"], runner, admission["tools"]["docker"]["path"])
        validate_pgmeta_version(admission["pgmeta_version"])
        validate_rest_version(admission["rest_version"])
        materialized_public = validate_materialized_config(admission["source_sha256"])

        password = tap.database_url_password(admission)
        content = tap.pgpass_bytes(password)
        for index in range(len(password)):
            password[index] = 0
        pgpass_path = runner.private_dir / "database.pgpass"
        pgpass_identity = tap.write_secret_file(pgpass_path, content)

        stage = "IDENTITY"
        fingerprint = capture_identity(admission, runner, pgpass_path, "initial", expected_fingerprint)
        catalog_public = {
            "before": capture_schema_catalog(
                admission, runner, pgpass_path, "schema-catalog-before", admission["schema_catalog_sha256"]
            )
        }
        if admission["action"] == "recover":
            if admission["helper_marker_sha256"] is not None:
                helper_marker, helper_marker_id = read_helper_marker(admission)
                if helper_marker["database_fingerprint"] != fingerprint:
                    raise TypesError("HELPER_MARKER_TARGET_CHANGED")
            else:
                helper_absent = True
        else:
            preflight_ids = probe_helper_ids(admission["tools"]["docker"]["path"], helper_image["id"])
            if preflight_ids:
                raise TypesError("PREEXISTING_HELPER")
            helper_marker = helper_marker_value(admission, fingerprint)
            helper_marker_id = write_marker(helper_path, helper_marker)
            helper_public = {
                "container_id": None,
                "preflight_inventory": preflight_ids,
                "probe_count": 0,
                "snapshot": None,
                "snapshot_sha256": None,
            }

        stage = "GENERATION" if admission["action"] != "recover" else "RECOVERY"
        runner.set_stage(stage, remaining_stage_deadline(global_deadline, GENERATION_TIMEOUT_SECONDS if admission["action"] != "recover" else CLEANUP_TIMEOUT_SECONDS, CLEANUP_TIMEOUT_SECONDS + POSTFLIGHT_TIMEOUT_SECONDS if admission["action"] != "recover" else POSTFLIGHT_TIMEOUT_SECONDS))
        generation_result: base.CommandResult | None = None
        if admission["action"] != "recover":
            generation_result, observed_public, helper_marker_id = run_generation(
                admission, runner, helper_image, helper_marker_id
            )
            helper_public = {**helper_public, **observed_public}

        stage = "HELPER_CLEANUP"
        runner.set_stage("CLEANUP", remaining_stage_deadline(global_deadline, CLEANUP_TIMEOUT_SECONDS, POSTFLIGHT_TIMEOUT_SECONDS))
        helper_cleanup_public: dict[str, Any] | None = None
        helper_id: str | None = None
        if helper_marker_id is not None:
            helper_marker = json.loads(helper_path.read_text("utf-8"))
            helper_absent, helper_marker_id, helper_id, helper_cleanup_public = cleanup_helper(
                admission, runner, helper_marker, helper_marker_id
            )
            if helper_public is None:
                helper_public = {
                    "container_id": helper_id,
                    "preflight_inventory": helper_cleanup_public["filtered_before"],
                    "probe_count": 0,
                    "snapshot": helper_cleanup_public["snapshot"],
                    "snapshot_sha256": helper_marker.get("helper_snapshot_sha256"),
                }
            helper_public["cleanup"] = helper_cleanup_public
        if admission["action"] == "recover":
            promotion_public = recover_promotion(admission)

        stage = "POSTFLIGHT"
        runner.set_stage("POSTFLIGHT", remaining_stage_deadline(global_deadline, POSTFLIGHT_TIMEOUT_SECONDS, 0))
        capture_identity(admission, runner, pgpass_path, "final", fingerprint)
        validate_materialized_config(admission["source_sha256"])
        validate_pgmeta_version(admission["pgmeta_version"])
        validate_rest_version(admission["rest_version"])
        catalog_public["after"] = capture_schema_catalog(
            admission, runner, pgpass_path, "schema-catalog-after", admission["schema_catalog_sha256"]
        )
        validate_helper_image(admission["helper_image"], runner, admission["tools"]["docker"]["path"])
        postflight_ids = probe_helper_ids(admission["tools"]["docker"]["path"], helper_image["id"])
        exact_postflight = probe_exact_helper_id(
            admission["tools"]["docker"]["path"], helper_public["container_id"]
        ) if helper_public is not None and helper_public["container_id"] is not None else []
        if postflight_ids or exact_postflight:
            raise TypesError("HELPER_CLEANUP_UNRESOLVED")
        if helper_public is not None:
            helper_public["postflight_inventory"] = postflight_ids
            helper_public["postflight_exact_id_inventory"] = exact_postflight
        helper_absent = True

        if admission["action"] == "recover":
            status = "PASS"
            stage = "COMPLETE"
        else:
            assert generation_result is not None
            generation_stderr_public = validate_generation_stderr(generation_result.stderr)
            body = validate_generated_body(generation_result.stdout)
            artifact = compose_artifact(body)
            validate_source_hashes(admission["source_sha256"])
            validate_materialized_config(admission["source_sha256"])
            preimage = validate_destination_preimage(admission["target_preimage"])
            generated_public = {
                "artifact_bytes": len(artifact),
                "artifact_sha256": sha256_bytes(artifact),
                "body_bytes": len(generation_result.stdout),
                "body_sha256": sha256_bytes(generation_result.stdout),
                "matches_preimage": sha256_bytes(artifact) == preimage["sha256"] and len(artifact) == preimage["bytes"],
            }
            if admission["action"] == "drift":
                stage = "DRIFT_REPORT"
                drift_public = write_drift_report(runner, admission["attempt"], artifact, preimage)
            else:
                if admission["action"] == "promote" and not generated_public["matches_preimage"]:
                    stage = "PROMOTION"
                promotion_public = settle_artifact(
                    admission["action"], artifact, preimage, admission["attempt"], promotion_path,
                    admission["_admission_sha256"], admission["source_sha256"],
                )
            status = "PASS"
            stage = "COMPLETE"
    except base.RunnerInterrupted:
        failure_code = "RUN_INTERRUPTED"
    except KeyboardInterrupt:
        failure_code = "RUN_INTERRUPTED"
    except (tap.TapError, c7.C7Error) as error:
        failure_code = error.code
    except base.RunnerError as error:
        failure_code = error.code
    except BaseException:
        failure_code = "UNEXPECTED_CONTROLLER_ERROR"
    finally:
        if runner is not None:
            if runner.active is not None:
                active = runner.active
                try:
                    runner._reap_active()
                except BaseException:
                    process_group_empty = False
                    failure_code = failure_code or "PROCESS_GROUP_UNRESOLVED"
                finally:
                    if active.poll() is not None:
                        runner.active = None
            if admission is not None:
                try:
                    process_marker_gate(
                        Path(admission["paths"]["process_marker"]),
                        admission["recover_from_attempt"] if admission["action"] == "recover" else admission["attempt"],
                        admission["source_sha256"],
                    )
                except BaseException:
                    process_group_empty = False
                    failure_code = failure_code or "PROCESS_GROUP_UNRESOLVED"
                if helper_marker_id is not None and not helper_absent:
                    try:
                        helper_marker = json.loads(Path(admission["paths"]["helper_marker"]).read_text("utf-8"))
                        helper_absent, helper_marker_id, _, helper_cleanup_public = cleanup_helper(
                            admission, runner, helper_marker, helper_marker_id
                        )
                        if helper_public is not None:
                            helper_public["cleanup"] = helper_cleanup_public
                    except BaseException:
                        helper_absent = False
                        failure_code = failure_code or "HELPER_CLEANUP_UNRESOLVED"
            process_group_empty = process_group_empty and runner.active is None
            if process_group_empty and pgpass_path is not None:
                if pgpass_identity is None:
                    credential_removed = not path_present(pgpass_path)
                else:
                    try:
                        tap.unlink_exact(pgpass_path, pgpass_identity, "PGPASSFILE_REMOVE_FAILED")
                        credential_removed = True
                    except BaseException:
                        failure_code = failure_code or "PGPASSFILE_REMOVE_FAILED"
            if admission is not None and helper_marker_id is not None and helper_absent and process_group_empty and credential_removed:
                try:
                    unlink_exact(Path(admission["paths"]["helper_marker"]), helper_marker_id, "HELPER_MARKER_CLEAR_FAILED")
                except BaseException:
                    helper_absent = False
                    failure_code = failure_code or "HELPER_MARKER_CLEAR_FAILED"
            commands_path = runner.private_dir / "command-receipts.json"
            try:
                base.exclusive_json(commands_path, {"commands": runner.receipts, "schema": COMMAND_RECEIPT_SCHEMA})
                commands_sha256 = base.sha256_path(commands_path)
            except BaseException:
                failure_code = failure_code or "COMMAND_RECEIPT_PUBLISH_FAILED"

        if failure_code is not None or not helper_absent or not process_group_empty or not credential_removed:
            status = "FAIL"
        if admission is not None and result_path is not None:
            helper_path = Path(admission["paths"]["helper_marker"])
            helper_marker_remaining = path_present(helper_path)
            result = {
                "action": admission["action"],
                "attempt": admission["attempt"],
                "bootstrap_result_sha256": admission["bootstrap"]["result_sha256"],
                "capacity": capacity_public,
                "catalog": catalog_public,
                "command_count": len(runner.receipts) if runner is not None else 0,
                "command_receipts_sha256": commands_sha256,
                "credential_removed": credential_removed,
                "drift": drift_public,
                "elapsed_seconds": round(time.monotonic() - started_mono, 3),
                "failure_code": failure_code,
                "finished_epoch": int(time.time()),
                "generated": generated_public,
                "generation_stderr": generation_stderr_public,
                "helper": helper_public,
                "helper_absent": helper_absent,
                "helper_marker_path": admission["paths"]["helper_marker"] if helper_marker_remaining else None,
                "helper_marker_sha256": base.sha256_path(helper_path) if helper_marker_remaining else None,
                "native_tap_result_sha256": admission["native_tap"]["result_sha256"],
                "process_group_empty": process_group_empty,
                "profile": PROFILE,
                "project_id": PROJECT_ID,
                "promotion": promotion_public,
                "promotion_marker_path": admission["paths"]["promotion_marker"] if path_present(Path(admission["paths"]["promotion_marker"])) else None,
                "promotion_marker_sha256": base.sha256_path(Path(admission["paths"]["promotion_marker"])) if path_present(Path(admission["paths"]["promotion_marker"])) else None,
                "schema": RESULT_SCHEMA,
                "source_sha256": admission["source_sha256"],
                "stage": stage,
                "started_epoch": started_epoch,
                "status": status,
                "target_fingerprint": fingerprint,
                "materialized_config": materialized_public,
            }
            try:
                base.exclusive_json(result_path, result)
            except BaseException:
                status = "FAIL"
                failure_code = failure_code or "RESULT_PUBLISH_FAILED"
        if lease_fd is not None:
            try:
                import fcntl

                fcntl.flock(lease_fd, fcntl.LOCK_UN)
            finally:
                os.close(lease_fd)

    if admission is None or result_path is None:
        raise TypesError(failure_code or "ADMISSION_UNAVAILABLE")
    return {
        "action": admission["action"],
        "drift": drift_public,
        "failure_code": failure_code,
        "result_path": str(result_path),
        "status": status,
    }


USAGE = (
    "usage: fresh-database-types-run.py --admission <absolute-path> --admission-sha256 <sha256>\n"
    "\n"
    "Executes one reviewed EOF1 (terroir-rebuild-fresh-20260908-a2) admission for\n"
    "'compare', 'promote', 'drift' or 'recover'. The admission file's own 'action'\n"
    "field selects the mode; this controller never targets any other host, port\n"
    "or project.\n"
    "\n"
    "The 'drift' action generates candidate types from the admitted EOF1 target\n"
    "into a file under the run's private journal directory only, then writes a\n"
    "JSON drift report there (committed/generated paths, their sha256, added and\n"
    "removed exported symbol names, and both the normalized and raw line\n"
    "deltas). It never writes to src/types/database.ts. Exit codes: 0 no drift\n"
    "(stdout 'PASS <result path>'), 3 drift detected (stdout 'DRIFT <result\n"
    "path>'), 2 refused invocation or malformed drift input (bad encoding or\n"
    "empty compared bytes), 1 any other failure, including a journal artifact\n"
    "that could not be written.\n"
)

# Failure codes that mean the drift comparison itself could not be formed from
# the compared bytes (as opposed to a normal admission/generation refusal, or
# a failure writing our own journal files): on a 'drift' run these map to exit
# 2 rather than the generic exit 1 for "any other failure".
MALFORMED_DRIFT_FAILURE_CODES = frozenset({"DRIFT_INPUT_MALFORMED"})


def main(argv: list[str]) -> int:
    if "--help" in argv or "-h" in argv:
        print(USAGE, end="")
        return 0
    try:
        runtime_matches = (
            Path(sys.executable).resolve(strict=True) == PYTHON_PATH.resolve(strict=True)
            and sys.version_info[:3] == (3, 14, 6)
        )
    except OSError:
        runtime_matches = False
    if not runtime_matches:
        print("PYTHON_RUNTIME_INVALID", file=sys.stderr)
        return 2
    if (
        len(argv) != 4
        or argv[0] != "--admission"
        or argv[2] != "--admission-sha256"
        or not Path(argv[1]).is_absolute()
        or re.fullmatch(r"[0-9a-f]{64}", argv[3]) is None
    ):
        print("REFUSING: use one absolute reviewed C8 types admission path and its exact SHA-256.", file=sys.stderr)
        return 2
    old_term = signal.signal(signal.SIGTERM, base.signal_handler)
    old_int = signal.signal(signal.SIGINT, base.signal_handler)
    try:
        outcome = run(Path(argv[1]), argv[3])
        drift = outcome["drift"]
        # stdout always names the exit code's own outcome: PASS only for 0,
        # DRIFT only for 3, FAIL for every failing exit.
        if outcome["status"] == "PASS" and drift is not None and drift["drifted"]:
            print(f"DRIFT {outcome['result_path']}")
            return 3
        print(f"{outcome['status']} {outcome['result_path']}")
        if outcome["status"] == "PASS":
            return 0
        if outcome["action"] == "drift" and outcome["failure_code"] in MALFORMED_DRIFT_FAILURE_CODES:
            return 2
        return 1
    except base.RunnerError as error:
        # run() only raises when no admission was ever admitted, so no action
        # is known here and the drift-specific exit 2 cannot apply.
        print(error.code, file=sys.stderr)
        return 1
    finally:
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
