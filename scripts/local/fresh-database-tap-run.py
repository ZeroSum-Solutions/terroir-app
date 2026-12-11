#!/usr/bin/env python3
"""Run the reviewed A2 pgTAP pack against one admitted fresh database."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse


REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_RUNNER_PATH = Path(__file__).with_name("fresh-database-run.py")
CONTROLLER_PATH = Path(__file__).resolve()
CONTROLLER_TEST_PATH = Path(__file__).with_name("fresh-database-tap-run.test.py")
ADAPTER_PATH = Path(__file__).with_name("fresh-database-tap.sh")
PACK_DIR = REPO_ROOT / ".tmp/fresh-database-testpack-20260908-a2-downfix"
PACK_MANIFEST_PATH = PACK_DIR / "manifest.json"

BASE_SPEC = importlib.util.spec_from_file_location("fresh_database_run_for_tap", BASE_RUNNER_PATH)
assert BASE_SPEC and BASE_SPEC.loader
base = importlib.util.module_from_spec(BASE_SPEC)
sys.modules[BASE_SPEC.name] = base
BASE_SPEC.loader.exec_module(base)

PROFILE = "fresh-20260908-a2"
PROJECT_ID = "terroir-rebuild-fresh-20260908-a2"
NETWORK = "terroir-rebuild-fresh-20260908-a2-loopback"
RUN_ATTEMPT = "fresh-db-20260908-a2-native-tap-a1"
RECOVERY_ATTEMPT = re.compile(r"^fresh-db-20260908-a2-native-tap-recovery-[1-9][0-9]*$")
ADMISSION_SCHEMA = "fresh-database-native-tap-admission-v1"
RESULT_SCHEMA = "fresh-database-native-tap-result-v1"
SOURCE_REVIEW_SCHEMA = "fresh-database-native-tap-source-review-v1"
CLEANUP_MARKER_SCHEMA = "fresh-database-native-tap-cleanup-marker-v1"
PROCESS_MARKER_SCHEMA = "fresh-database-native-tap-process-marker-v1"

PSQL_PATH = Path("/opt/homebrew/bin/psql")
PROVE_PATH = Path("/usr/bin/prove")
ENV_PATH = Path("/usr/bin/env")
PSQL_VERSION = "psql (PostgreSQL) 16.14 (Homebrew)"
PROVE_VERSION = "TAP::Harness v3.43 and Perl v5.34.1"
HOST = "127.0.0.1"
HOST_PORT = 58422
DATABASE = "postgres"
DATABASE_USER = "postgres"
SERVER_MAJOR_MIN = 170000
SERVER_MAJOR_MAX = 179999
INTERNAL_PORT = 5432

PREFLIGHT_TIMEOUT_SECONDS = 180
HARNESS_TIMEOUT_SECONDS = 600
CLEANUP_TIMEOUT_SECONDS = 300
POSTFLIGHT_TIMEOUT_SECONDS = 180
MIN_REMAINING_SECONDS = 1500
PROCESS_TERM_SECONDS = 10
MAX_CAPTURE_BYTES = 4 * 1024 * 1024
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()

ADAPTER_SHA256 = "288e9002a7898cd46eaa35dc7c701bcc6f5e9198c8d5f9f2c5f90fe1ed082dd3"
PACK_MANIFEST_SHA256 = "feb072d23c266faafcc8ab6d8726ab24ddd661b330be742ee2bb6f0478172e37"
TEST_SPECS = (
    ("0152-scope-foundation-82.sql", "fdce9778f480989b26fa1e6402a5109d37687d5a908ec854841acc154c6ea329", 82),
    ("0153-stock-ledger-40.sql", "78867180233ccb25aa54055fb847a5287ad2db9bcbfc4b101240dcdc855cd929", 40),
    ("0152-scope-foundation-down-20.sql", "ec61b3973d0c29f548815c4ece56af8e619ea694dfd2caaae04ddaff159024c9", 20),
    ("0153-stock-ledger-down-7.sql", "5b8f2fffd4ef155b40de6af0dd1156ed1a1bf68ebe908a30a0310d661f86574f", 7),
)
TOTAL_TESTS = 149

FINGERPRINT_SQL = """select jsonb_build_object(
  'system_identifier', c.system_identifier::text,
  'database', current_database(),
  'user', current_user,
  'server_version_num', current_setting('server_version_num'),
  'data_directory', current_setting('data_directory'),
  'configured_port', current_setting('port')::integer,
  'transport', case when inet_server_addr() is null then 'unix' else 'tcp' end,
  'inet_server_port', inet_server_port()
)::text from pg_catalog.pg_control_system() c;"""

PGTAP_STATE_SQL = """select coalesce(
  jsonb_agg(
    jsonb_build_object(
      'oid', e.oid,
      'name', e.extname,
      'version', e.extversion,
      'relocatable', e.extrelocatable,
      'namespace_oid', e.extnamespace,
      'namespace', n.nspname,
      'owner_oid', e.extowner,
      'owner', r.rolname,
      'config', e.extconfig,
      'condition', e.extcondition
    ) order by e.oid
  ),
  '[]'::jsonb
)::text
from pg_catalog.pg_extension e
join pg_catalog.pg_namespace n on n.oid = e.extnamespace
join pg_catalog.pg_roles r on r.oid = e.extowner
where e.extname = 'pgtap';"""

EXTENSIONS_SCHEMA_SQL = "select 1 / ((pg_catalog.to_regnamespace('extensions') is not null)::integer);"
CREATE_PGTAP_SQL = "create extension if not exists pgtap with schema extensions;"
DROP_PGTAP_SQL = "drop extension if exists pgtap;"


class TapError(base.RunnerError):
    pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def path_present(path: Path) -> bool:
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    except OSError as error:
        raise TapError("MARKER_PATH_INVALID") from error
    return True


def exact_file(path: Path, expected_hash: str, code: str, mode: int | None = None) -> bytes:
    try:
        info = path.lstat()
    except OSError as error:
        raise TapError(code) from error
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
        or (mode is not None and info.st_mode & 0o777 != mode)
    ):
        raise TapError(code)
    data = base.read_regular_bytes(path, code)
    if sha256_bytes(data) != expected_hash:
        raise TapError(code)
    return data


def exact_hash(value: Any, code: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise TapError(code)
    return value


def exact_owned_directory(path: Path, maximum_mode: int, code: str) -> None:
    base.exact_directory(path, code)
    info = path.stat()
    if info.st_uid != os.geteuid() or info.st_mode & 0o022 or (info.st_mode & 0o777) > maximum_mode:
        raise TapError(code)


def source_paths() -> dict[str, Path]:
    return {
        "adapter": ADAPTER_PATH,
        "bootstrap_runner": BASE_RUNNER_PATH,
        "controller": CONTROLLER_PATH,
        "controller_test": CONTROLLER_TEST_PATH,
        "testpack_manifest": PACK_MANIFEST_PATH,
    }


def validate_test_pack(admission: dict[str, Any]) -> None:
    pack = base.exact_keys(admission["test_pack"], ("directory", "files", "manifest_path"), "TEST_PACK_INVALID")
    if Path(pack["directory"]) != PACK_DIR or Path(pack["manifest_path"]) != PACK_MANIFEST_PATH:
        raise TapError("TEST_PACK_INVALID")
    exact_owned_directory(PACK_DIR, 0o700, "TEST_PACK_INVALID")
    manifest_raw = exact_file(PACK_MANIFEST_PATH, PACK_MANIFEST_SHA256, "TEST_PACK_INVALID", 0o600)
    try:
        manifest = json.loads(manifest_raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("TEST_PACK_INVALID") from error
    expected_names = [name for name, _, _ in TEST_SPECS]
    if (
        not isinstance(manifest, dict)
        or manifest.get("schema") != "fresh-database-testpack-v1"
        or manifest.get("execution_order") != expected_names
        or not isinstance(manifest.get("outputs"), list)
    ):
        raise TapError("TEST_PACK_INVALID")
    manifest_outputs = {
        item.get("path"): item
        for item in manifest["outputs"]
        if isinstance(item, dict) and isinstance(item.get("path"), str)
    }
    expected_files = []
    for name, digest, plan in TEST_SPECS:
        path = PACK_DIR / name
        raw = exact_file(path, digest, "TEST_PACK_INVALID", 0o600)
        output = manifest_outputs.get(name)
        if (
            output is None
            or output.get("sha256") != digest
            or output.get("size_bytes") != len(raw)
            or output.get("tap_plan") != plan
        ):
            raise TapError("TEST_PACK_INVALID")
        expected_files.append({"path": str(path), "plan": plan, "sha256": digest})
    if pack["files"] != expected_files or len(manifest_outputs) != len(TEST_SPECS):
        raise TapError("TEST_PACK_INVALID")


def validate_source_review(admission: dict[str, Any]) -> None:
    receipt = base.exact_keys(admission["source_review"], ("path", "sha256"), "SOURCE_REVIEW_INVALID")
    review_path = Path(receipt["path"])
    review_hash = exact_hash(receipt["sha256"], "SOURCE_REVIEW_INVALID")
    raw = exact_file(review_path, review_hash, "SOURCE_REVIEW_INVALID", 0o600)
    try:
        review = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("SOURCE_REVIEW_INVALID") from error
    expected = {
        "adapter_sha256": ADAPTER_SHA256,
        "bootstrap_runner_sha256": admission["source_sha256"]["bootstrap_runner"],
        "controller_sha256": admission["source_sha256"]["controller"],
        "controller_test_sha256": admission["source_sha256"]["controller_test"],
        "role": "independent",
        "schema": SOURCE_REVIEW_SCHEMA,
        "testpack_manifest_sha256": PACK_MANIFEST_SHA256,
        "verdict": "PASS",
    }
    if review != expected:
        raise TapError("SOURCE_REVIEW_INVALID")


def validate_bootstrap(admission: dict[str, Any]) -> dict[str, Any]:
    bootstrap = base.exact_keys(
        admission["bootstrap"],
        ("private_dir", "result_path", "result_sha256", "status_stdout_path"),
        "BOOTSTRAP_BINDING_INVALID",
    )
    state_root = Path(admission["paths"]["state_root"])
    result_path = Path(bootstrap["result_path"])
    private_dir = Path(bootstrap["private_dir"])
    status_path = Path(bootstrap["status_stdout_path"])
    if (
        result_path.parent != state_root / "proof"
        or result_path.name != "fresh-db-20260908-a2-eof1-result.json"
        or private_dir.parent != state_root / "private"
        or private_dir.name != "fresh-db-20260908-a2-eof1"
        or status_path.parent != private_dir
        or not re.fullmatch(r"[0-9]{3}-supabase-status\.stdout", status_path.name)
    ):
        raise TapError("BOOTSTRAP_BINDING_INVALID")
    exact_owned_directory(private_dir, 0o700, "BOOTSTRAP_BINDING_INVALID")
    result_hash = exact_hash(bootstrap["result_sha256"], "BOOTSTRAP_BINDING_INVALID")
    raw = exact_file(result_path, result_hash, "BOOTSTRAP_BINDING_INVALID", 0o600)
    try:
        result = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("BOOTSTRAP_BINDING_INVALID") from error
    status_hash = exact_hash(result.get("status_sha256"), "BOOTSTRAP_BINDING_INVALID")
    status_raw = exact_file(status_path, status_hash, "BOOTSTRAP_BINDING_INVALID", 0o600)
    if (
        result.get("schema") != base.RESULT_SCHEMA
        or result.get("status") != "PASS"
        or result.get("failure_code") is not None
        or result.get("profile") != PROFILE
        or result.get("project_id") != PROJECT_ID
        or result.get("attempt") != "fresh-db-20260908-a2-eof1"
        or result.get("protected_after_match") is not True
        or result.get("cleanup_status") != "NOT_NEEDED"
        or result.get("cleanup_unresolved_count") != 0
        or result.get("status_sha256") != sha256_bytes(status_raw)
    ):
        raise TapError("BOOTSTRAP_BINDING_INVALID")
    return result


def validate_admission(value: Any) -> dict[str, Any]:
    admission = base.exact_keys(
        value,
        (
            "attempt",
            "bootstrap",
            "cleanup_marker_sha256",
            "database",
            "deadline_epoch",
            "lease",
            "limits",
            "mode",
            "paths",
            "profile",
            "project_id",
            "schema",
            "source_review",
            "source_sha256",
            "test_pack",
            "tools",
            "verdict",
        ),
        "ADMISSION_FIELDS_INVALID",
    )
    mode = admission["mode"]
    attempt = admission["attempt"]
    cleanup_marker_sha256 = admission["cleanup_marker_sha256"]
    if (
        admission["schema"] != ADMISSION_SCHEMA
        or admission["verdict"] != "PASS"
        or admission["profile"] != PROFILE
        or admission["project_id"] != PROJECT_ID
        or mode not in ("run", "recover")
        or (mode == "run" and attempt != RUN_ATTEMPT)
        or (mode == "recover" and (not isinstance(attempt, str) or RECOVERY_ATTEMPT.fullmatch(attempt) is None))
        or (mode == "run" and cleanup_marker_sha256 is not None)
        or (
            mode == "recover"
            and (
                not isinstance(cleanup_marker_sha256, str)
                or re.fullmatch(r"[0-9a-f]{64}", cleanup_marker_sha256) is None
            )
        )
        or isinstance(admission["deadline_epoch"], bool)
        or not isinstance(admission["deadline_epoch"], int)
        or admission["deadline_epoch"] - int(time.time()) < MIN_REMAINING_SECONDS
    ):
        raise TapError("ADMISSION_IDENTITY_INVALID")

    expected_limits = {
        "cleanup_timeout_seconds": CLEANUP_TIMEOUT_SECONDS,
        "harness_timeout_seconds": HARNESS_TIMEOUT_SECONDS,
        "min_remaining_seconds": MIN_REMAINING_SECONDS,
        "postflight_timeout_seconds": POSTFLIGHT_TIMEOUT_SECONDS,
        "preflight_timeout_seconds": PREFLIGHT_TIMEOUT_SECONDS,
        "process_term_seconds": PROCESS_TERM_SECONDS,
    }
    if admission["limits"] != expected_limits:
        raise TapError("ADMISSION_LIMITS_INVALID")

    paths = base.exact_keys(
        admission["paths"],
        ("cleanup_marker", "private_dir", "process_marker", "result_path", "state_root"),
        "ADMISSION_PATHS_INVALID",
    )
    state_root = Path(paths["state_root"])
    private_dir = Path(paths["private_dir"])
    result_path = Path(paths["result_path"])
    private_parent = state_root / "private"
    proof_parent = state_root / "proof"
    if (
        not state_root.is_absolute()
        or private_dir != private_parent / attempt
        or result_path != proof_parent / f"{attempt}-result.json"
        or Path(paths["cleanup_marker"]) != private_parent / "fresh-db-20260908-a2-native-tap-cleanup-required.json"
        or Path(paths["process_marker"]) != private_parent / "fresh-db-20260908-a2-native-tap-process-active.json"
    ):
        raise TapError("ADMISSION_PATHS_INVALID")
    exact_owned_directory(state_root, 0o755, "ADMISSION_PATHS_INVALID")
    exact_owned_directory(private_parent, 0o700, "ADMISSION_PATHS_INVALID")
    exact_owned_directory(proof_parent, 0o755, "ADMISSION_PATHS_INVALID")
    if private_dir.exists() or result_path.exists():
        raise TapError("OUTPUT_NOT_FRESH")

    lease = base.exact_keys(admission["lease"], ("device", "inode", "path", "sha256"), "LEASE_BINDING_INVALID")
    if (
        lease["path"] != str(base.LEASE_PATH)
        or isinstance(lease["device"], bool)
        or not isinstance(lease["device"], int)
        or isinstance(lease["inode"], bool)
        or not isinstance(lease["inode"], int)
    ):
        raise TapError("LEASE_BINDING_INVALID")
    exact_hash(lease["sha256"], "LEASE_BINDING_INVALID")

    hashes = base.exact_keys(admission["source_sha256"], source_paths(), "SOURCE_BINDING_INVALID")
    for name, path in source_paths().items():
        expected = exact_hash(hashes[name], "SOURCE_BINDING_INVALID")
        fixed = {"adapter": ADAPTER_SHA256, "testpack_manifest": PACK_MANIFEST_SHA256}.get(name)
        if fixed is not None and expected != fixed:
            raise TapError("SOURCE_BINDING_INVALID")
        exact_file(path, expected, "SOURCE_BINDING_INVALID")

    tools = base.exact_keys(admission["tools"], ("docker", "prove", "psql"), "TOOLS_INVALID")
    for name in ("docker", "prove", "psql"):
        tool = base.exact_keys(tools[name], ("path", "resolved_path", "sha256", "version"), "TOOLS_INVALID")
        if not all(isinstance(tool[key], str) and tool[key] for key in tool):
            raise TapError("TOOLS_INVALID")
        exact_hash(tool["sha256"], "TOOLS_INVALID")
    if (
        Path(tools["prove"]["path"]) != PROVE_PATH
        or Path(tools["psql"]["path"]) != PSQL_PATH
        or tools["prove"]["version"] != PROVE_VERSION
        or tools["psql"]["version"] != PSQL_VERSION
    ):
        raise TapError("TOOLS_INVALID")

    database = base.exact_keys(
        admission["database"],
        (
            "container_id",
            "container_selected_sha256",
            "image_id",
            "image_ref",
            "network_id",
            "network_selected_sha256",
            "repo_digest",
            "volume_destination",
            "volume_name",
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
        raise TapError("DATABASE_BINDING_INVALID")
    for key in ("container_selected_sha256", "network_selected_sha256", "volume_selected_sha256"):
        exact_hash(database[key], "DATABASE_BINDING_INVALID")

    validate_test_pack(admission)
    bootstrap_result = validate_bootstrap(admission)
    containers = bootstrap_result.get("containers")
    volumes = bootstrap_result.get("volumes")
    network = bootstrap_result.get("network")
    db_public = next(
        (item for item in containers if isinstance(item, dict) and item.get("name") == f"supabase_db_{PROJECT_ID}"),
        None,
    ) if isinstance(containers, list) else None
    volume_public = next(
        (item for item in volumes if isinstance(item, dict) and item.get("name") == database["volume_name"]),
        None,
    ) if isinstance(volumes, list) else None
    if (
        db_public != {
            "id": database["container_id"],
            "image_id": database["image_id"],
            "image_ref": database["image_ref"],
            "name": f"supabase_db_{PROJECT_ID}",
            "repo_digest": database["repo_digest"],
            "selected_sha256": database["container_selected_sha256"],
        }
        or volume_public != {"name": database["volume_name"], "selected_sha256": database["volume_selected_sha256"]}
        or network != {
            "id": database["network_id"],
            "name": NETWORK,
            "selected_sha256": database["network_selected_sha256"],
        }
    ):
        raise TapError("DATABASE_BINDING_INVALID")
    validate_source_review(admission)
    return admission


def database_url_password(admission: dict[str, Any]) -> bytearray:
    status_path = Path(admission["bootstrap"]["status_stdout_path"])
    bootstrap_result_raw = exact_file(
        Path(admission["bootstrap"]["result_path"]),
        admission["bootstrap"]["result_sha256"],
        "BOOTSTRAP_BINDING_INVALID",
        0o600,
    )
    try:
        bootstrap_result = json.loads(bootstrap_result_raw.decode("utf-8", "strict"))
        status_hash = exact_hash(bootstrap_result["status_sha256"], "CREDENTIAL_SOURCE_INVALID")
        status_raw = exact_file(status_path, status_hash, "CREDENTIAL_SOURCE_INVALID", 0o600)
        status = json.loads(status_raw.decode("utf-8", "strict"))
        raw_url = status["DB_URL"]
    except (KeyError, UnicodeDecodeError, json.JSONDecodeError, TypeError) as error:
        raise TapError("CREDENTIAL_SOURCE_INVALID") from error
    if not isinstance(raw_url, str):
        raise TapError("CREDENTIAL_SOURCE_INVALID")
    parsed = urlparse(raw_url)
    try:
        port = parsed.port
    except ValueError as error:
        raise TapError("CREDENTIAL_SOURCE_INVALID") from error
    if (
        parsed.scheme not in ("postgres", "postgresql")
        or parsed.hostname != HOST
        or port != HOST_PORT
        or unquote(parsed.username or "") != DATABASE_USER
        or parsed.path != f"/{DATABASE}"
        or parsed.params
        or parsed.query
        or parsed.fragment
        or parsed.password is None
    ):
        raise TapError("CREDENTIAL_SOURCE_INVALID")
    password = bytearray(unquote(parsed.password).encode("utf-8", "strict"))
    if not password or any(byte in (0, 10, 13) for byte in password):
        for index in range(len(password)):
            password[index] = 0
        raise TapError("CREDENTIAL_SOURCE_INVALID")
    return password


def pgpass_bytes(password: bytearray) -> bytearray:
    escaped = bytearray()
    for byte in password:
        if byte in (ord("\\"), ord(":")):
            escaped.append(ord("\\"))
        escaped.append(byte)
    return bytearray(f"{HOST}:{HOST_PORT}:{DATABASE}:{DATABASE_USER}:".encode()) + escaped + bytearray(b"\n")


def write_secret_file(path: Path, content: bytearray) -> tuple[int, int]:
    fd: int | None = None
    identity: tuple[int, int] | None = None
    created = False
    failure: BaseException | None = None
    try:
        fd = os.open(
            path,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
            0o600,
        )
        created = True
        info = os.fstat(fd)
        identity = (info.st_dev, info.st_ino)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid() or info.st_mode & 0o777 != 0o600:
            raise TapError("PGPASSFILE_CREATE_FAILED")
        view = memoryview(content)
        while view:
            written = os.write(fd, view)
            if written < 1:
                raise OSError("short write")
            view = view[written:]
        os.fsync(fd)
    except BaseException as error:
        failure = error
    finally:
        if fd is not None:
            if created and identity is None:
                try:
                    info = os.fstat(fd)
                    identity = (info.st_dev, info.st_ino)
                except BaseException as error:
                    try:
                        info = os.stat(fd)
                        identity = (info.st_dev, info.st_ino)
                    except BaseException:
                        failure = failure or error
            try:
                os.close(fd)
            except BaseException as error:
                failure = failure or error
        for index in range(len(content)):
            content[index] = 0
    if failure is None:
        try:
            directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        except BaseException as error:
            failure = error
    if failure is not None:
        if created:
            if identity is None:
                raise TapError("PGPASSFILE_CLEANUP_FAILED") from failure
            try:
                unlink_exact(path, identity, "PGPASSFILE_CLEANUP_FAILED")
            except BaseException as cleanup_error:
                raise TapError("PGPASSFILE_CLEANUP_FAILED") from cleanup_error
        if isinstance(failure, TapError) and failure.code == "PGPASSFILE_CREATE_FAILED":
            raise failure
        raise TapError("PGPASSFILE_CREATE_FAILED") from failure
    assert identity is not None
    return identity


def unlink_exact(path: Path, identity: tuple[int, int], code: str) -> None:
    try:
        info = path.lstat()
    except OSError as error:
        raise TapError(code) from error
    if (
        (info.st_dev, info.st_ino) != identity
        or not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
    ):
        raise TapError(code)
    path.unlink()
    directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)


def marker_identity(path: Path, code: str) -> tuple[int, int]:
    try:
        info = path.lstat()
    except OSError as error:
        raise TapError(code) from error
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
        or info.st_mode & 0o777 != 0o600
    ):
        raise TapError(code)
    return info.st_dev, info.st_ino


def durable_replace_json(path: Path, value: dict[str, Any], identity: tuple[int, int]) -> tuple[int, int]:
    if marker_identity(path, "PROCESS_MARKER_INVALID") != identity:
        raise TapError("PROCESS_MARKER_INVALID")
    staging = path.parent / f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp"
    data = base.json_bytes(value)
    fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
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
    return marker_identity(path, "PROCESS_MARKER_INVALID")


def psql_argv(pgpass_path: Path, sql: str) -> list[str]:
    return [
        str(ENV_PATH),
        "-i",
        "LC_ALL=C",
        f"PGPASSFILE={pgpass_path}",
        str(PSQL_PATH),
        "-XAtq",
        "-v",
        "ON_ERROR_STOP=1",
        "-w",
        "-h",
        HOST,
        "-p",
        str(HOST_PORT),
        "-U",
        DATABASE_USER,
        "-d",
        DATABASE,
        "-c",
        sql,
    ]


def container_psql_argv(admission: dict[str, Any], sql: str) -> list[str]:
    return [
        admission["tools"]["docker"]["path"],
        "container",
        "exec",
        "--user",
        "postgres",
        admission["database"]["container_id"],
        "psql",
        "--no-psqlrc",
        "--dbname",
        DATABASE,
        "--tuples-only",
        "--no-align",
        "--set=ON_ERROR_STOP=1",
        "--command",
        sql,
    ]


def harness_argv(admission: dict[str, Any], pgpass_path: Path, fingerprint: dict[str, Any]) -> list[str]:
    return [
        str(ENV_PATH),
        "-i",
        "LC_ALL=C",
        f"PGPASSFILE={pgpass_path}",
        f"FRESH_DATABASE_SYSTEM_IDENTIFIER={fingerprint['system_identifier']}",
        f"FRESH_DATABASE_DATA_DIRECTORY={fingerprint['data_directory']}",
        str(PROVE_PATH),
        "--norc",
        "--nocolor",
        "--verbose",
        "--parse",
        "--jobs",
        "1",
        "--exec",
        str(ADAPTER_PATH),
        *[item["path"] for item in admission["test_pack"]["files"]],
    ]


def parse_json_line(raw: bytes, code: str) -> Any:
    try:
        text = raw.decode("utf-8", "strict").strip()
        if not text or "\n" in text:
            raise ValueError
        return json.loads(text)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
        raise TapError(code) from error


def validate_fingerprint(value: Any, transport: str) -> dict[str, Any]:
    fingerprint = base.exact_keys(
        value,
        (
            "configured_port",
            "data_directory",
            "database",
            "inet_server_port",
            "server_version_num",
            "system_identifier",
            "transport",
            "user",
        ),
        "DATABASE_FINGERPRINT_INVALID",
    )
    if (
        fingerprint["database"] != DATABASE
        or fingerprint["user"] != DATABASE_USER
        or not isinstance(fingerprint["server_version_num"], str)
        or not fingerprint["server_version_num"].isdigit()
        or not SERVER_MAJOR_MIN <= int(fingerprint["server_version_num"]) <= SERVER_MAJOR_MAX
        or fingerprint["configured_port"] != INTERNAL_PORT
        or fingerprint["transport"] != transport
        or (transport == "unix" and fingerprint["inet_server_port"] is not None)
        or (transport == "tcp" and fingerprint["inet_server_port"] != INTERNAL_PORT)
        or not isinstance(fingerprint["system_identifier"], str)
        or not fingerprint["system_identifier"].isdigit()
        or not isinstance(fingerprint["data_directory"], str)
        or not fingerprint["data_directory"].startswith("/")
    ):
        raise TapError("DATABASE_FINGERPRINT_INVALID")
    return fingerprint


def canonical_fingerprint(value: dict[str, Any]) -> dict[str, Any]:
    return {
        key: value[key]
        for key in (
            "configured_port",
            "data_directory",
            "database",
            "server_version_num",
            "system_identifier",
            "user",
        )
    }


def validate_combined_fingerprint(value: Any) -> dict[str, Any]:
    fingerprint = base.exact_keys(
        value,
        (
            "configured_port",
            "container_inet_server_port",
            "container_transport",
            "data_directory",
            "database",
            "host_inet_server_port",
            "host_transport",
            "server_version_num",
            "system_identifier",
            "user",
        ),
        "DATABASE_FINGERPRINT_INVALID",
    )
    container = {
        **canonical_fingerprint(fingerprint),
        "inet_server_port": fingerprint["container_inet_server_port"],
        "transport": fingerprint["container_transport"],
    }
    host = {
        **canonical_fingerprint(fingerprint),
        "inet_server_port": fingerprint["host_inet_server_port"],
        "transport": fingerprint["host_transport"],
    }
    validate_fingerprint(container, "unix")
    validate_fingerprint(host, "tcp")
    return fingerprint


def capture_fingerprint(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    label: str,
) -> dict[str, Any]:
    local = run_managed_command(
        admission,
        runner,
        f"{label}-container-fingerprint",
        container_psql_argv(admission, FINGERPRINT_SQL),
        30,
    )
    tcp = run_managed_command(admission, runner, f"{label}-tcp-fingerprint", psql_argv(pgpass_path, FINGERPRINT_SQL), 30)
    local_value = validate_fingerprint(parse_json_line(local.stdout, "DATABASE_FINGERPRINT_INVALID"), "unix")
    tcp_value = validate_fingerprint(parse_json_line(tcp.stdout, "DATABASE_FINGERPRINT_INVALID"), "tcp")
    if canonical_fingerprint(local_value) != canonical_fingerprint(tcp_value):
        raise TapError("DATABASE_FINGERPRINT_MISMATCH")
    return validate_combined_fingerprint(
        {
            **canonical_fingerprint(local_value),
            "container_inet_server_port": local_value["inet_server_port"],
            "container_transport": local_value["transport"],
            "host_inet_server_port": tcp_value["inet_server_port"],
            "host_transport": tcp_value["transport"],
        }
    )


def inspect_target(admission: dict[str, Any], runner: base.CommandRunner, label: str) -> None:
    docker = admission["tools"]["docker"]["path"]
    expected = admission["database"]
    selected = base.docker_selected(runner, docker, "container", expected["container_id"], f"{label}-container")
    if (
        selected.get("id") != expected["container_id"]
        or selected.get("name") != f"supabase_db_{PROJECT_ID}"
        or selected.get("state") != "running"
        or selected.get("image_id") != expected["image_id"]
        or not base.labels_contain(selected.get("labels"), base.OFFICIAL_OWNERSHIP_LABELS)
        or not isinstance(selected.get("networks"), dict)
        or set(selected["networks"]) != {NETWORK}
        or base.normalized_bindings(selected.get("ports")) != [
            {"container_port": "5432/tcp", "host_ip": HOST, "host_port": HOST_PORT}
        ]
        or base.selected_sha256(selected) != expected["container_selected_sha256"]
    ):
        raise TapError("DATABASE_CONTAINER_CHANGED")
    mounts = selected.get("mounts")
    if not isinstance(mounts, list) or sum(
        1
        for mount in mounts
        if isinstance(mount, dict)
        and mount.get("Type") == "volume"
        and mount.get("Name") == expected["volume_name"]
        and mount.get("Destination") == expected["volume_destination"]
    ) != 1:
        raise TapError("DATABASE_VOLUME_MOUNT_CHANGED")

    network = base.docker_selected(runner, docker, "network", expected["network_id"], f"{label}-network")
    volume = base.docker_selected(runner, docker, "volume", expected["volume_name"], f"{label}-volume")
    if (
        network.get("name") != NETWORK
        or base.selected_sha256(network) != expected["network_selected_sha256"]
        or base.selected_sha256(volume) != expected["volume_selected_sha256"]
    ):
        raise TapError("DATABASE_RESOURCE_CHANGED")
    image = runner.run(
        f"{label}-image",
        [docker, "image", "inspect", "--format", "{{json .Id}}\t{{json .RepoDigests}}\t{{json .Os}}\t{{json .Architecture}}", expected["image_ref"]],
        30,
    )
    image_value = base.parse_selected(image.stdout, ("id", "repo_digests", "os", "architecture"), "DATABASE_IMAGE_INVALID")
    if (
        image_value["id"] != expected["image_id"]
        or expected["repo_digest"] not in image_value["repo_digests"]
        or image_value["os"] != "linux"
        or image_value["architecture"] != "arm64"
    ):
        raise TapError("DATABASE_IMAGE_CHANGED")


def capture_identity(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    label: str,
    expected_fingerprint: dict[str, Any] | None = None,
) -> dict[str, Any]:
    inspect_target(admission, runner, label)
    fingerprint = capture_fingerprint(admission, runner, pgpass_path, label)
    if expected_fingerprint is not None and fingerprint != expected_fingerprint:
        raise TapError("DATABASE_FINGERPRINT_CHANGED")
    return fingerprint


def capture_pgtap_state(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    label: str,
) -> tuple[list[Any], bytes]:
    result = run_managed_command(admission, runner, label, psql_argv(pgpass_path, PGTAP_STATE_SQL), 30)
    raw = result.stdout.strip()
    value = parse_json_line(raw, "PGTAP_STATE_INVALID")
    if not isinstance(value, list) or len(value) > 1:
        raise TapError("PGTAP_STATE_INVALID")
    if value:
        item = value[0]
        if (
            not isinstance(item, dict)
            or set(item) != {
                "condition",
                "config",
                "name",
                "namespace",
                "namespace_oid",
                "oid",
                "owner",
                "owner_oid",
                "relocatable",
                "version",
            }
            or item.get("name") != "pgtap"
        ):
            raise TapError("PGTAP_STATE_INVALID")
    return value, raw


def process_group_exists(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError as error:
        raise TapError("PROCESS_GROUP_UNVERIFIABLE") from error
    return True


def wait_group_empty(pgid: int, deadline: float | None) -> bool:
    while process_group_exists(pgid):
        if deadline is not None and time.monotonic() >= deadline:
            return False
        time.sleep(0.05)
    return True


def terminate_known_group(runner: base.CommandRunner, process: subprocess.Popen[bytes], pgid: int) -> None:
    if process.poll() is None:
        runner.active = process
        runner._reap_active()
    if process.poll() is None:
        raise TapError("HARNESS_LEADER_UNREAPED")
    if not process_group_exists(pgid):
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    if wait_group_empty(pgid, time.monotonic() + PROCESS_TERM_SECONDS):
        return
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        return
    # A live SQL writer keeps the lease. No timeout authorizes abandonment.
    wait_group_empty(pgid, None)


def write_process_marker(
    path: Path,
    admission: dict[str, Any],
    state: str,
    pgid: int | None,
) -> tuple[int, int]:
    value = {
        "attempt": admission["attempt"],
        "controller_pid": os.getpid(),
        "pgid": pgid,
        "schema": PROCESS_MARKER_SCHEMA,
        "source_sha256": admission["source_sha256"],
        "state": state,
    }
    base.exclusive_json(path, value)
    return marker_identity(path, "PROCESS_MARKER_INVALID")


def run_managed_command(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    label: str,
    argv: list[str],
    timeout: int,
    *,
    check: bool = True,
) -> base.CommandResult:
    if not label or any(not isinstance(item, str) or not item for item in argv):
        raise TapError("COMMAND_INVALID")
    if runner.active is not None:
        raise TapError("CHILD_STILL_ACTIVE")
    remaining = min(runner.stage_deadline, runner.global_deadline) - time.monotonic()
    if remaining <= 0:
        raise TapError(f"{runner.stage}_DEADLINE_EXHAUSTED")
    timeout = min(timeout, remaining)
    runner.sequence += 1
    prefix = f"{runner.sequence:03d}-{label}"
    stdout_path = runner.private_dir / f"{prefix}.stdout"
    stderr_path = runner.private_dir / f"{prefix}.stderr"
    process_marker = Path(admission["paths"]["process_marker"])
    marker_id: tuple[int, int] | None = None
    started = time.monotonic()
    timed_out = False
    interrupted = False
    returncode = -1
    pgid: int | None = None
    process: subprocess.Popen[bytes] | None = None
    pending: BaseException | None = None
    with runner._exclusive(stdout_path) as stdout_file, runner._exclusive(stderr_path) as stderr_file:
        marker_id = write_process_marker(process_marker, admission, "starting", None)
        try:
            process = subprocess.Popen(
                argv,
                stdin=subprocess.DEVNULL,
                stdout=stdout_file,
                stderr=stderr_file,
                shell=False,
                close_fds=True,
                start_new_session=True,
            )
            runner.active = process
            pgid = process.pid
            marker_id = durable_replace_json(
                process_marker,
                {
                    "attempt": admission["attempt"],
                    "controller_pid": os.getpid(),
                    "pgid": pgid,
                    "schema": PROCESS_MARKER_SCHEMA,
                    "source_sha256": admission["source_sha256"],
                    "state": "active",
                },
                marker_id,
            )
            try:
                returncode = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
            except BaseException:
                interrupted = True
                raise
        except BaseException as error:
            pending = error
        finally:
            if process is not None and pgid is not None:
                try:
                    terminate_known_group(runner, process, pgid)
                    returncode = process.returncode
                    runner.active = None
                    if process_group_exists(pgid):
                        raise TapError("PROCESS_GROUP_UNRESOLVED")
                    assert marker_id is not None
                    unlink_exact(process_marker, marker_id, "PROCESS_MARKER_CLEAR_FAILED")
                except BaseException as error:
                    pending = pending or error
            else:
                try:
                    assert marker_id is not None
                    unlink_exact(process_marker, marker_id, "PROCESS_MARKER_CLEAR_FAILED")
                except BaseException as error:
                    pending = pending or error
    stdout_size = stdout_path.stat().st_size
    stderr_size = stderr_path.stat().st_size
    stdout_hash = base.sha256_path(stdout_path)
    stderr_hash = base.sha256_path(stderr_path)
    stdout = stdout_path.read_bytes() if stdout_size <= MAX_CAPTURE_BYTES else b""
    stderr = stderr_path.read_bytes() if stderr_size <= MAX_CAPTURE_BYTES else b""
    runner.receipts.append(
        {
            "argv": argv,
            "elapsed_ms": int((time.monotonic() - started) * 1000),
            "interrupted": interrupted,
            "label": label,
            "process_group": pgid,
            "returncode": returncode,
            "stage": runner.stage,
            "stderr_bytes": stderr_size,
            "stderr_sha256": stderr_hash,
            "stdout_bytes": stdout_size,
            "stdout_sha256": stdout_hash,
            "timed_out": timed_out,
        }
    )
    if pending is not None:
        raise pending
    if stdout_size > MAX_CAPTURE_BYTES or stderr_size > MAX_CAPTURE_BYTES:
        raise TapError("COMMAND_OUTPUT_TOO_LARGE")
    error_label = label.upper().replace("-", "_")
    if timed_out:
        raise TapError(f"{error_label}_TIMEOUT")
    if check and returncode != 0:
        raise TapError(f"{error_label}_FAILED")
    return base.CommandResult(returncode, stdout, stderr, timed_out)


def validate_harness_output(raw: bytes, test_files: list[dict[str, Any]]) -> dict[str, Any]:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise TapError("HARNESS_OUTPUT_INVALID") from error
    if re.search(r"(?im)^\s*not ok\b|Bail out!|#\s*(?:SKIP|TODO)\b|parse error|No plan found|Bad plan", text):
        raise TapError("HARNESS_OUTPUT_REJECTED")
    lines = text.splitlines()
    headers = [
        (index, line.rstrip()[:-3])
        for index, line in enumerate(lines)
        if line.rstrip().endswith(" ..")
    ]
    expected_paths = [item["path"] for item in test_files]
    if [path for _, path in headers] != expected_paths or len(headers) != len(test_files):
        raise TapError("HARNESS_FILES_INVALID")

    observed_plans: list[int] = []
    observed_assertions = 0
    for item_index, item in enumerate(test_files):
        start = headers[item_index][0] + 1
        stop = headers[item_index + 1][0] if item_index + 1 < len(headers) else len(lines)
        section = lines[start:stop]
        plans = [int(match.group(1)) for line in section if (match := re.fullmatch(r"1\.\.([0-9]+)", line.strip()))]
        assertions = [line for line in section if re.match(r"^ok\s+[0-9]+(?:\s+-|\s*$)", line.strip())]
        if plans != [item["plan"]] or len(assertions) != item["plan"]:
            raise TapError("HARNESS_PLAN_INVALID")
        numbers = [int(re.match(r"^ok\s+([0-9]+)", line.strip()).group(1)) for line in assertions]
        if numbers != list(range(1, item["plan"] + 1)):
            raise TapError("HARNESS_ASSERTION_SEQUENCE_INVALID")
        if "ok" not in [line.strip() for line in section]:
            raise TapError("HARNESS_FILE_EXIT_INVALID")
        observed_plans.append(item["plan"])
        observed_assertions += len(assertions)
    if (
        observed_assertions != TOTAL_TESTS
        or not re.search(rf"(?m)^Files={len(test_files)}, Tests={TOTAL_TESTS},", text)
        or not re.search(r"(?m)^Result: PASS\s*$", text)
        or "All tests successful." not in text
    ):
        raise TapError("HARNESS_SUMMARY_INVALID")
    return {
        "assertions": observed_assertions,
        "file_exit_statuses": [0] * len(test_files),
        "files": len(test_files),
        "plans": observed_plans,
    }


def run_harness(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    fingerprint: dict[str, Any],
) -> tuple[base.CommandResult, dict[str, Any]]:
    argv = harness_argv(admission, pgpass_path, fingerprint)
    result = run_managed_command(admission, runner, "native-tap-harness", argv, HARNESS_TIMEOUT_SECONDS, check=False)
    if result.returncode != 0:
        raise TapError("HARNESS_FAILED")
    if len(result.stderr) != 0 or sha256_bytes(result.stderr) != EMPTY_SHA256:
        raise TapError("HARNESS_STDERR_NOT_EMPTY")
    summary = validate_harness_output(result.stdout, admission["test_pack"]["files"])
    return result, summary


def cleanup_marker_value(
    admission: dict[str, Any],
    fingerprint: dict[str, Any],
    pre_state: list[Any],
    pre_state_raw: bytes,
) -> dict[str, Any]:
    try:
        pre_state_json = pre_state_raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise TapError("PGTAP_STATE_INVALID") from error
    return {
        "attempt": admission["attempt"],
        "bootstrap_result_sha256": admission["bootstrap"]["result_sha256"],
        "cleanup_required": pre_state == [],
        "database": admission["database"],
        "fingerprint": fingerprint,
        "pre_state": pre_state,
        "pre_state_json": pre_state_json,
        "pre_state_sha256": sha256_bytes(pre_state_raw),
        "schema": CLEANUP_MARKER_SCHEMA,
        "source_sha256": admission["source_sha256"],
    }


def read_cleanup_marker(admission: dict[str, Any]) -> tuple[dict[str, Any], tuple[int, int]]:
    path = Path(admission["paths"]["cleanup_marker"])
    identity = marker_identity(path, "CLEANUP_MARKER_INVALID")
    expected_hash = admission["cleanup_marker_sha256"]
    if admission["mode"] != "recover" or not isinstance(expected_hash, str):
        raise TapError("CLEANUP_MARKER_INVALID")
    raw = exact_file(path, expected_hash, "CLEANUP_MARKER_INVALID", 0o600)
    try:
        marker = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("CLEANUP_MARKER_INVALID") from error
    expected_keys = (
        "attempt",
        "bootstrap_result_sha256",
        "cleanup_required",
        "database",
        "fingerprint",
        "pre_state",
        "pre_state_json",
        "pre_state_sha256",
        "schema",
        "source_sha256",
    )
    base.exact_keys(marker, expected_keys, "CLEANUP_MARKER_INVALID")
    if (
        marker["schema"] != CLEANUP_MARKER_SCHEMA
        or marker["attempt"] != RUN_ATTEMPT
        or marker["bootstrap_result_sha256"] != admission["bootstrap"]["result_sha256"]
        or marker["database"] != admission["database"]
        or marker["source_sha256"] != admission["source_sha256"]
        or marker["cleanup_required"] != (marker["pre_state"] == [])
        or not isinstance(marker["pre_state_json"], str)
        or not isinstance(marker["pre_state_sha256"], str)
        or re.fullmatch(r"[0-9a-f]{64}", marker["pre_state_sha256"]) is None
    ):
        raise TapError("CLEANUP_MARKER_INVALID")
    validate_combined_fingerprint(marker["fingerprint"])
    if not isinstance(marker["pre_state"], list) or len(marker["pre_state"]) > 1:
        raise TapError("CLEANUP_MARKER_INVALID")
    pre_state_raw = marker["pre_state_json"].encode("utf-8", "strict")
    try:
        decoded_pre_state = json.loads(marker["pre_state_json"])
    except json.JSONDecodeError as error:
        raise TapError("CLEANUP_MARKER_INVALID") from error
    if decoded_pre_state != marker["pre_state"] or sha256_bytes(pre_state_raw) != marker["pre_state_sha256"]:
        raise TapError("CLEANUP_MARKER_INVALID")
    return marker, identity


def restore_pgtap_state(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    marker: dict[str, Any],
) -> dict[str, Any]:
    expected_fingerprint = marker["fingerprint"]
    capture_identity(admission, runner, pgpass_path, "cleanup-before", expected_fingerprint)
    current, current_raw = capture_pgtap_state(admission, runner, pgpass_path, "cleanup-pgtap-current")
    if marker["cleanup_required"]:
        if current:
            run_managed_command(admission, runner, "cleanup-pgtap-drop", psql_argv(pgpass_path, DROP_PGTAP_SQL), 60)
        after, after_raw = capture_pgtap_state(admission, runner, pgpass_path, "cleanup-pgtap-after")
        if after != []:
            raise TapError("PGTAP_CLEANUP_UNRESOLVED")
    else:
        after, after_raw = current, current_raw
        if current != marker["pre_state"] or sha256_bytes(after_raw) != marker["pre_state_sha256"]:
            raise TapError("PGTAP_PRESTATE_CHANGED")
    capture_identity(admission, runner, pgpass_path, "cleanup-after", expected_fingerprint)
    return {"cleanup_required": marker["cleanup_required"], "post_state_sha256": sha256_bytes(after_raw)}


def verify_tools(admission: dict[str, Any], runner: base.CommandRunner) -> None:
    for name in ("docker", "prove", "psql"):
        base.verify_tool(admission["tools"][name], name)
    prove = runner.run("prove-version", [str(PROVE_PATH), "--version"], 15)
    psql = runner.run("psql-version", [str(PSQL_PATH), "--version"], 15)
    if prove.stdout.decode("utf-8", "strict").strip() != PROVE_VERSION:
        raise TapError("PROVE_VERSION_MISMATCH")
    if psql.stdout.decode("utf-8", "strict").strip() != PSQL_VERSION:
        raise TapError("PSQL_VERSION_MISMATCH")


def process_marker_gate(admission: dict[str, Any]) -> None:
    path = Path(admission["paths"]["process_marker"])
    if not path_present(path):
        return
    marker_identity(path, "PROCESS_MARKER_INVALID")
    try:
        marker = json.loads(base.read_regular_bytes(path, "PROCESS_MARKER_INVALID").decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("PROCESS_MARKER_INVALID") from error
    base.exact_keys(marker, ("attempt", "controller_pid", "pgid", "schema", "source_sha256", "state"), "PROCESS_MARKER_INVALID")
    marker_attempt = marker["attempt"]
    if (
        marker["schema"] != PROCESS_MARKER_SCHEMA
        or (
            marker_attempt != RUN_ATTEMPT
            and (not isinstance(marker_attempt, str) or RECOVERY_ATTEMPT.fullmatch(marker_attempt) is None)
        )
        or marker["source_sha256"] != admission["source_sha256"]
    ):
        raise TapError("PROCESS_MARKER_INVALID")
    pgid = marker["pgid"]
    if marker["state"] != "active" or isinstance(pgid, bool) or not isinstance(pgid, int) or pgid <= 1:
        raise TapError("PROCESS_GROUP_MANUAL_REVIEW_REQUIRED")
    if process_group_exists(pgid):
        # Recovery never signals a numeric group from an earlier controller.
        # The lease remains held until the admitted writer group is gone.
        wait_group_empty(pgid, None)
    unlink_exact(path, marker_identity(path, "PROCESS_MARKER_INVALID"), "PROCESS_MARKER_CLEAR_FAILED")


def read_admission(path: Path, expected_sha256: str) -> dict[str, Any]:
    raw = exact_file(path, expected_sha256, "ADMISSION_FILE_INVALID", 0o600)
    try:
        value = json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TapError("ADMISSION_FILE_INVALID") from error
    return validate_admission(value)


def create_private_directory(path: Path) -> None:
    try:
        os.mkdir(path, 0o700)
    except OSError as error:
        raise TapError("PRIVATE_DIRECTORY_CREATE_FAILED") from error
    exact_owned_directory(path, 0o700, "PRIVATE_DIRECTORY_CREATE_FAILED")
    directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)


def create_cleanup_marker(
    admission: dict[str, Any],
    fingerprint: dict[str, Any],
    pre_state: list[Any],
    pre_state_raw: bytes,
) -> tuple[dict[str, Any], tuple[int, int]]:
    marker = cleanup_marker_value(admission, fingerprint, pre_state, pre_state_raw)
    path = Path(admission["paths"]["cleanup_marker"])
    base.exclusive_json(path, marker)
    return marker, marker_identity(path, "CLEANUP_MARKER_INVALID")


def prepare_pgtap(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    fingerprint: dict[str, Any],
) -> tuple[dict[str, Any], tuple[int, int]]:
    pre_state, pre_raw = capture_pgtap_state(admission, runner, pgpass_path, "pgtap-prestate")
    return create_cleanup_marker(admission, fingerprint, pre_state, pre_raw)


def ensure_pgtap(
    admission: dict[str, Any],
    runner: base.CommandRunner,
    pgpass_path: Path,
    fingerprint: dict[str, Any],
    marker: dict[str, Any],
) -> None:
    capture_identity(admission, runner, pgpass_path, "extension-setup", fingerprint)
    if marker["pre_state"] == []:
        run_managed_command(admission, runner, "extensions-schema", psql_argv(pgpass_path, EXTENSIONS_SCHEMA_SQL), 30)
        run_managed_command(admission, runner, "pgtap-create", psql_argv(pgpass_path, CREATE_PGTAP_SQL), 60)
        created, _ = capture_pgtap_state(admission, runner, pgpass_path, "pgtap-created")
        if len(created) != 1 or created[0].get("namespace") != "extensions":
            raise TapError("PGTAP_CREATE_UNCONFIRMED")


def remaining_stage_deadline(global_deadline: float, duration: int, reserve: int) -> float:
    deadline = min(time.monotonic() + duration, global_deadline - reserve)
    if deadline <= time.monotonic():
        raise TapError("DEADLINE_RESERVE_EXHAUSTED")
    return deadline


def retained_cleanup_marker(admission: dict[str, Any]) -> tuple[bool, str | None, str | None]:
    path = Path(admission["paths"]["cleanup_marker"])
    if not path_present(path):
        return False, None, None
    identity = marker_identity(path, "CLEANUP_MARKER_INVALID")
    raw = base.read_regular_bytes(path, "CLEANUP_MARKER_INVALID")
    if marker_identity(path, "CLEANUP_MARKER_INVALID") != identity:
        raise TapError("CLEANUP_MARKER_INVALID")
    return True, str(path), sha256_bytes(raw)


def finalize_restored_cleanup(
    admission: dict[str, Any],
    marker_identity_value: tuple[int, int],
    process_group_empty: bool,
    credential_removed: bool,
) -> bool:
    if not process_group_empty or not credential_removed:
        return False
    unlink_exact(
        Path(admission["paths"]["cleanup_marker"]),
        marker_identity_value,
        "CLEANUP_MARKER_CLEAR_FAILED",
    )
    return True


def run(admission_path: Path, expected_admission_sha256: str) -> dict[str, Any]:
    if re.fullmatch(r"[0-9a-f]{64}", expected_admission_sha256) is None:
        raise TapError("ADMISSION_HASH_INVALID")
    base.assert_clean_environment(dict(os.environ))
    started_wall = int(time.time())
    started_mono = time.monotonic()
    lease_fd: int | None = None
    admission: dict[str, Any] | None = None
    runner: base.CommandRunner | None = None
    pgpass_path: Path | None = None
    pgpass_identity: tuple[int, int] | None = None
    credential_removed = False
    fingerprint: dict[str, Any] | None = None
    harness_private: dict[str, Any] | None = None
    harness_public: dict[str, Any] | None = None
    pgtap_public: dict[str, Any] = {
        "cleanup_marker_remaining": False,
        "cleanup_marker_sha256": None,
        "cleanup_required": False,
        "post_state_sha256": None,
        "pre_state_sha256": None,
    }
    cleanup_status = "NOT_NEEDED"
    cleanup_marker_path_public: str | None = None
    cleanup_marker_sha256_public: str | None = None
    cleanup_marker_identity: tuple[int, int] | None = None
    cleanup_restored = False
    process_group_empty = True
    failure_code: str | None = None
    status = "FAIL"
    stage = "LEASE"
    result_path: Path | None = None
    commands_sha256: str | None = None

    try:
        lease_fd = base.acquire_lease()
        stage = "ADMISSION"
        admission = read_admission(admission_path, expected_admission_sha256)
        base.verify_lease_binding(lease_fd, admission["lease"])
        cleanup_path = Path(admission["paths"]["cleanup_marker"])
        process_path = Path(admission["paths"]["process_marker"])
        process_marker_gate(admission)
        if admission["mode"] == "run" and path_present(cleanup_path):
            raise TapError("CLEANUP_RECOVERY_REQUIRED")
        if admission["mode"] == "recover" and not path_present(cleanup_path):
            raise TapError("CLEANUP_MARKER_MISSING")
        if path_present(process_path):
            raise TapError("PROCESS_GROUP_UNRESOLVED")

        create_private_directory(Path(admission["paths"]["private_dir"]))
        result_path = Path(admission["paths"]["result_path"])
        wall_remaining = admission["deadline_epoch"] - time.time()
        global_deadline = time.monotonic() + wall_remaining
        runner = base.CommandRunner(Path(admission["paths"]["private_dir"]), global_deadline)
        runner.set_stage(
            "PREFLIGHT",
            remaining_stage_deadline(
                global_deadline,
                PREFLIGHT_TIMEOUT_SECONDS,
                HARNESS_TIMEOUT_SECONDS + CLEANUP_TIMEOUT_SECONDS + POSTFLIGHT_TIMEOUT_SECONDS,
            ),
        )
        stage = "TOOLS"
        verify_tools(admission, runner)
        password = database_url_password(admission)
        content = pgpass_bytes(password)
        for index in range(len(password)):
            password[index] = 0
        pgpass_path = runner.private_dir / "database.pgpass"
        pgpass_identity = write_secret_file(pgpass_path, content)

        if admission["mode"] == "recover":
            stage = "RECOVERY"
            runner.set_stage(
                "CLEANUP",
                remaining_stage_deadline(global_deadline, CLEANUP_TIMEOUT_SECONDS, POSTFLIGHT_TIMEOUT_SECONDS),
            )
            marker, cleanup_marker_identity = read_cleanup_marker(admission)
            fingerprint = marker["fingerprint"]
            pgtap_public["cleanup_marker_remaining"] = True
            restored = restore_pgtap_state(admission, runner, pgpass_path, marker)
            cleanup_restored = True
            pgtap_public.update(
                {
                    "cleanup_required": marker["cleanup_required"],
                    "post_state_sha256": restored["post_state_sha256"],
                    "pre_state_sha256": marker["pre_state_sha256"],
                }
            )
            cleanup_status = "PASS"
            status = "PASS"
            stage = "COMPLETE"
        else:
            stage = "IDENTITY"
            fingerprint = capture_identity(admission, runner, pgpass_path, "initial")
            marker: dict[str, Any] | None = None
            try:
                stage = "EXTENSION_SETUP"
                marker, cleanup_marker_identity = prepare_pgtap(admission, runner, pgpass_path, fingerprint)
                pgtap_public["cleanup_marker_remaining"] = True
                pgtap_public["cleanup_required"] = marker["cleanup_required"]
                pgtap_public["pre_state_sha256"] = marker["pre_state_sha256"]
                ensure_pgtap(admission, runner, pgpass_path, fingerprint, marker)
                capture_identity(admission, runner, pgpass_path, "pre-harness", fingerprint)
                stage = "HARNESS"
                runner.set_stage(
                    "HARNESS",
                    remaining_stage_deadline(
                        global_deadline,
                        HARNESS_TIMEOUT_SECONDS,
                        CLEANUP_TIMEOUT_SECONDS + POSTFLIGHT_TIMEOUT_SECONDS,
                    ),
                )
                harness_result, harness_summary = run_harness(admission, runner, pgpass_path, fingerprint)
                harness_private = {
                    "stderr_bytes": len(harness_result.stderr),
                    "stderr_sha256": sha256_bytes(harness_result.stderr),
                    "stdout_bytes": len(harness_result.stdout),
                    "stdout_sha256": sha256_bytes(harness_result.stdout),
                }
                harness_public = {**harness_private, **harness_summary, "returncode": harness_result.returncode}
                status = "PASS"
            finally:
                if marker is not None and cleanup_marker_identity is not None:
                    stage = "CLEANUP"
                    cleanup_status = "FAIL"
                    process_marker_gate(admission)
                    runner.set_stage(
                        "CLEANUP",
                        remaining_stage_deadline(global_deadline, CLEANUP_TIMEOUT_SECONDS, POSTFLIGHT_TIMEOUT_SECONDS),
                    )
                    try:
                        restored = restore_pgtap_state(admission, runner, pgpass_path, marker)
                        cleanup_restored = True
                        pgtap_public["post_state_sha256"] = restored["post_state_sha256"]
                        cleanup_status = "PASS"
                    except BaseException:
                        pgtap_public["cleanup_marker_remaining"] = True
                        status = "FAIL"
                        raise
            stage = "COMPLETE" if status == "PASS" else stage
    except base.RunnerInterrupted:
        failure_code = "RUN_INTERRUPTED"
        status = "FAIL"
    except KeyboardInterrupt:
        failure_code = "RUN_INTERRUPTED"
        status = "FAIL"
    except base.RunnerError as error:
        failure_code = error.code
        status = "FAIL"
    except BaseException:
        failure_code = "UNEXPECTED_CONTROLLER_ERROR"
        status = "FAIL"
    finally:
        if runner is not None:
            if runner.active is not None:
                active = runner.active
                try:
                    runner._reap_active()
                except BaseException:
                    process_group_empty = False
                    status = "FAIL"
                    failure_code = failure_code or "PROCESS_GROUP_UNRESOLVED"
                finally:
                    if active.poll() is not None:
                        runner.active = None
            if admission is not None:
                try:
                    process_marker_gate(admission)
                except BaseException:
                    process_group_empty = False
                    status = "FAIL"
                    failure_code = failure_code or "PROCESS_GROUP_UNRESOLVED"
                else:
                    process_group_empty = runner.active is None
            if process_group_empty and pgpass_path is not None:
                if pgpass_identity is None:
                    try:
                        credential_removed = not path_present(pgpass_path)
                    except BaseException:
                        credential_removed = False
                        status = "FAIL"
                        failure_code = failure_code or "PGPASSFILE_REMOVE_FAILED"
                else:
                    try:
                        unlink_exact(pgpass_path, pgpass_identity, "PGPASSFILE_REMOVE_FAILED")
                        credential_removed = True
                    except BaseException:
                        status = "FAIL"
                        failure_code = failure_code or "PGPASSFILE_REMOVE_FAILED"
            if cleanup_restored and cleanup_marker_identity is not None:
                try:
                    finalized = finalize_restored_cleanup(
                        admission,
                        cleanup_marker_identity,
                        process_group_empty,
                        credential_removed,
                    )
                except BaseException:
                    finalized = False
                    status = "FAIL"
                    failure_code = failure_code or "CLEANUP_MARKER_CLEAR_FAILED"
                if not finalized:
                    status = "FAIL"
                    cleanup_status = "CLEANUP_UNRESOLVED"
                    failure_code = failure_code or "PGTAP_CLEANUP_UNRESOLVED"
            cleanup_path = Path(admission["paths"]["cleanup_marker"]) if admission is not None else None
            if cleanup_path is not None:
                try:
                    marker_remaining, cleanup_marker_path_public, cleanup_marker_sha256_public = retained_cleanup_marker(
                        admission
                    )
                except BaseException:
                    marker_remaining = True
                    cleanup_marker_path_public = str(cleanup_path)
                    cleanup_marker_sha256_public = None
                    failure_code = failure_code or "CLEANUP_MARKER_INVALID"
                pgtap_public["cleanup_marker_remaining"] = marker_remaining
                pgtap_public["cleanup_marker_sha256"] = cleanup_marker_sha256_public
                if marker_remaining:
                    cleanup_status = "CLEANUP_UNRESOLVED"
                    status = "FAIL"
                    failure_code = failure_code or "PGTAP_CLEANUP_UNRESOLVED"
            commands_path = runner.private_dir / "command-receipts.json"
            try:
                base.exclusive_json(
                    commands_path,
                    {"commands": runner.receipts, "schema": "fresh-database-native-tap-command-receipts-v1"},
                )
                commands_sha256 = base.sha256_path(commands_path)
            except BaseException:
                status = "FAIL"
                failure_code = failure_code or "COMMAND_RECEIPT_PUBLISH_FAILED"
        if admission is not None and result_path is not None:
            if not credential_removed:
                status = "FAIL"
                failure_code = failure_code or "PGPASSFILE_REMOVE_FAILED"
            if not process_group_empty:
                status = "FAIL"
                failure_code = failure_code or "PROCESS_GROUP_UNRESOLVED"
            result = {
                "attempt": admission["attempt"],
                "bootstrap_result_sha256": admission["bootstrap"]["result_sha256"],
                "cleanup_marker_path": cleanup_marker_path_public,
                "cleanup_marker_sha256": cleanup_marker_sha256_public,
                "cleanup_status": cleanup_status,
                "command_count": len(runner.receipts) if runner is not None else 0,
                "command_receipts_sha256": commands_sha256,
                "credential_removed": credential_removed,
                "database": admission["database"],
                "elapsed_seconds": round(time.monotonic() - started_mono, 3),
                "failure_code": failure_code,
                "fingerprint": fingerprint,
                "finished_epoch": int(time.time()),
                "harness": harness_public,
                "mode": admission["mode"],
                "pgtap": pgtap_public,
                "process_group_empty": process_group_empty,
                "profile": PROFILE,
                "project_id": PROJECT_ID,
                "schema": RESULT_SCHEMA,
                "source_sha256": admission["source_sha256"],
                "stage": stage,
                "started_epoch": started_wall,
                "status": status,
                "test_count": TOTAL_TESTS,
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
        raise TapError(failure_code or "ADMISSION_UNAVAILABLE")
    return {"failure_code": failure_code, "result_path": str(result_path), "status": status}


def main(argv: list[str]) -> int:
    if (
        len(argv) != 4
        or argv[0] != "--admission"
        or argv[2] != "--admission-sha256"
        or not Path(argv[1]).is_absolute()
        or re.fullmatch(r"[0-9a-f]{64}", argv[3]) is None
    ):
        print("REFUSING: use one absolute reviewed TAP admission path and its exact SHA-256.", file=sys.stderr)
        return 2
    old_term = signal.signal(signal.SIGTERM, base.signal_handler)
    old_int = signal.signal(signal.SIGINT, base.signal_handler)
    try:
        outcome = run(Path(argv[1]), argv[3])
        print(f"{outcome['status']} {outcome['result_path']}")
        return 0 if outcome["status"] == "PASS" else 1
    except base.RunnerError as error:
        print(error.code, file=sys.stderr)
        return 1
    finally:
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
