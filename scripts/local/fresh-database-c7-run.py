#!/usr/bin/env python3
"""One fixed, sequential C7 recreation and backup/restore controller.

The controller accepts only an independently reviewed admission for the
fresh-20260908-a2 source and restore-20260908-c7 destination. It never resets,
drops, prunes, or deletes retained resources. Source and restore stacks cannot
run simultaneously, and every subprocess is executed by the frozen managed
process-group runner.
"""

from __future__ import annotations

import fcntl
import hashlib
import importlib.util
import json
import os
import re
import secrets
import signal
import stat
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Iterable


REPO_ROOT = Path(__file__).resolve().parents[2]
BASE_RUNNER_PATH = Path(__file__).with_name("fresh-database-run.py")
TAP_RUNNER_PATH = Path(__file__).with_name("fresh-database-tap-run.py")
RESTORE_PROFILE_PATH = Path(__file__).with_name("fresh-database-c7-restore-profile.mjs")
RESTORE_PROFILE_TEST_PATH = Path(__file__).with_name("fresh-database-c7-restore-profile.test.mjs")
CONTROLLER_PATH = Path(__file__).resolve()
CONTROLLER_TEST_PATH = Path(__file__).with_name("fresh-database-c7-run.test.py")
PLATFORM_FIXTURE_PATH = Path(__file__).with_name("fresh-database-c7-platform-fixture.mjs")
PLATFORM_FIXTURE_TEST_PATH = Path(__file__).with_name("fresh-database-c7-platform-fixture.test.mjs")
C7_SQL_FIXTURE_TEST_PATH = Path(__file__).with_name("fresh-database-c7-sql-fixture.test.mjs")
FIXTURE_SQL_PATH = REPO_ROOT / "supabase/fresh/fixtures/c7-recreation-restore.sql"
FRESH_PROFILE_PATH = Path(__file__).with_name("fresh-database-profile.mjs")
FRESH_CONFIG_PATH = REPO_ROOT / "supabase/fresh/config.toml"
MIGRATION_MANIFEST_PATH = REPO_ROOT / "supabase/fresh/migration-manifest.json"
COLLECT_EVIDENCE_PATH = REPO_ROOT / "scripts/backup/collect-database-evidence.mjs"
COMPARE_EVIDENCE_PATH = REPO_ROOT / "scripts/backup/compare-database-evidence.mjs"
CANDIDATE_ENV_PATH = REPO_ROOT / "scripts/local/candidate-env.sh"
CANDIDATE_TARGET_PATH = REPO_ROOT / "scripts/local/candidate-target.mjs"
HOST_PSQL_PATH = Path("/opt/homebrew/bin/psql")
HOST_PSQL_RESOLVED_PATH = Path("/opt/homebrew/Cellar/postgresql@16/16.14/bin/psql")

BASE_SPEC = importlib.util.spec_from_file_location("fresh_database_run_for_c7", BASE_RUNNER_PATH)
assert BASE_SPEC and BASE_SPEC.loader
base = importlib.util.module_from_spec(BASE_SPEC)
sys.modules[BASE_SPEC.name] = base
BASE_SPEC.loader.exec_module(base)

TAP_SPEC = importlib.util.spec_from_file_location("fresh_database_tap_run_for_c7", TAP_RUNNER_PATH)
assert TAP_SPEC and TAP_SPEC.loader
tap = importlib.util.module_from_spec(TAP_SPEC)
sys.modules[TAP_SPEC.name] = tap
TAP_SPEC.loader.exec_module(tap)

SOURCE_PROFILE = "fresh-20260908-a2"
SOURCE_PROJECT = "terroir-rebuild-fresh-20260908-a2"
SOURCE_WORKDIR = REPO_ROOT / ".tmp/fresh-db-20260908-a2-eof1"
SOURCE_NETWORK = "terroir-rebuild-fresh-20260908-a2-loopback"
RESTORE_PROFILE = "restore-20260908-c7"
RESTORE_PROJECT = "terroir-rebuild-restore-20260908-c7"
RESTORE_WORKDIR = REPO_ROOT / ".tmp/fresh-db-restore-20260908-c7"
RESTORE_NETWORK = "terroir-rebuild-restore-20260908-c7-loopback"
GOAL_ROOT = Path("/Users/zero/.claude/goal-state/terroir-fresh-database-20260908")
API_URL = "http://127.0.0.1:58421"
PORTS = (3110, 58420, 58421, 58422, 58423, 58424, 58427, 58428, 58429)
EXCLUSIONS = base.EXCLUSIONS
SERVICES = base.SERVICES
EXPECTED_BINDINGS = {
    "auth": [],
    "db": [{"container_port": "5432/tcp", "host_ip": "127.0.0.1", "host_port": 58422}],
    "inbucket": [{"container_port": "8025/tcp", "host_ip": "127.0.0.1", "host_port": 58424}],
    "kong": [{"container_port": "8000/tcp", "host_ip": "127.0.0.1", "host_port": 58421}],
    "rest": [],
    "storage": [],
}
EXPECTED_RESTORE_VOLUMES = [f"supabase_db_{RESTORE_PROJECT}", f"supabase_storage_{RESTORE_PROJECT}"]
EXPECTED_IMAGE_IDENTITIES = {
    "auth": ("sha256:b252efb680be37d4a8bf77c210cf0439c19b63a4b51929233a65dd101d25bdab", "public.ecr.aws/supabase/gotrue@sha256:b252efb680be37d4a8bf77c210cf0439c19b63a4b51929233a65dd101d25bdab"),
    "db": ("sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453", "public.ecr.aws/supabase/postgres@sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453"),
    "inbucket": ("sha256:37a38e48e9338cd7e89dfeb487f37b02ebfcd9cb23111bed2d345e79d37d6dd6", "public.ecr.aws/supabase/mailpit@sha256:37a38e48e9338cd7e89dfeb487f37b02ebfcd9cb23111bed2d345e79d37d6dd6"),
    "kong": ("sha256:1b53405d8680a09d6f44494b7990bf7da2ea43f84a258c59717d4539abf09f6d", "public.ecr.aws/supabase/kong@sha256:1b53405d8680a09d6f44494b7990bf7da2ea43f84a258c59717d4539abf09f6d"),
    "rest": ("sha256:d2009b5c9deffc210c8a5592698472fede14fd9f6ca89823c8474ca54d58c012", "public.ecr.aws/supabase/postgrest@sha256:d2009b5c9deffc210c8a5592698472fede14fd9f6ca89823c8474ca54d58c012"),
    "storage": ("sha256:1dbe962d9862ef12e20357f9d7ba5431989c1daf4a556d6cb20ee4efd1c57320", "public.ecr.aws/supabase/storage-api@sha256:1dbe962d9862ef12e20357f9d7ba5431989c1daf4a556d6cb20ee4efd1c57320"),
}
DATABASE_IMAGE = "public.ecr.aws/supabase/postgres:17.6.1.143"
SUPABASE_PATH = "/opt/homebrew/Cellar/supabase/2.109.1/bin/supabase"
SUPABASE_GO_PATH = "/opt/homebrew/Cellar/supabase/2.109.1/bin/supabase-go"
SUPABASE_SHA256 = "b7be23f4e211b75c00a3df5fcd1f96f3905983c74ff3189bfc69ad5b0f7132c4"
SUPABASE_GO_SHA256 = "16cd3adfb5b74dfe6ebbfbdd52596f6f9ef294fa095d1ef35d332d725aed4d33"
SOURCE_CONFIG_SHA256 = "d2544e7fe2ec41a8f21726d9cc0ec37d3667e0eb18bb19f567f665b32fb17bde"
RESTORE_CONFIG_SHA256 = "258f941832056e10ee40d9bd5377c05b82929bfa5c7cf8157f8167959ec72ec6"
MIGRATION_MANIFEST_SHA256 = "22944bd95bce53486da75d2ca4e3c9b9f1bd277057cae85f59048173a2a329bf"
PLATFORM_FIXTURE_SHA256 = "00da4a24707f9d93d53c485c0a04de9188ac53a5e53acc14bca402c5dae1bf23"
PLATFORM_FIXTURE_TEST_SHA256 = "d8d77edbc8bdddeef41ed1d7c8f6bfce8c1ce05de7da80923a2afb08942239a7"
FIXTURE_SQL_SHA256 = "0caae9c531005d17e9b80ca1a4b1f00fe5772f72fbf06a24d178b03ded3cc38e"
FIXTURE_SQL_TEST_SHA256 = "795c80d9d3f1d2afba01d2476cfaf4b8e891fcec6d9917b67ea117971a150024"
CANDIDATE_ENV_SHA256 = "48931ceb23e0c49b1c67731fe603093820b5901e7bed58d9d98644d3f3c1ff0c"
CANDIDATE_TARGET_SHA256 = "3648287523b01e00c4513ef4b683cc5e9d6407ac3c9562d66e2802ecc5c2fd23"
HOST_PSQL_SHA256 = "880f676c397eb38415a83c25900a755502254f186dd7c9e18cb96b2c943b557b"
MIGRATION_COUNT = 125
CONTROLLER_PATH_VALUE = "/usr/bin:/bin:/opt/homebrew/bin"

EXPECTED_CAPACITY = {
    "max_running_containers": 12,
    "max_swap_used_bytes": 6_442_450_944,
    "min_docker_memory_bytes": 6_000_000_000,
    "min_free_disk_bytes": 10_000_000_000,
    "min_memory_free_percent": 50,
}

ADMISSION_SCHEMA = "fresh-database-c7-admission-v1"
RESULT_SCHEMA = "fresh-database-c7-result-v1"
SOURCE_REVIEW_SCHEMA = "fresh-database-c7-source-review-v1"
PROCESS_MARKER_SCHEMA = "fresh-database-c7-process-marker-v1"
ATTEMPT_RE = re.compile(r"^c7-recreation-restore-[1-9][0-9]{9}$")
MIN_REMAINING_SECONDS = 3600
PHASE_TIMEOUT_SECONDS = 900
STOP_TIMEOUT_SECONDS = 300
HTTP_TIMEOUT_SECONDS = 30

CONTRACTS = {
    "execution_plan": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-recreation-restore-execution-plan.md"),
        "ae52a9c2dd2d27330a4b59857eb4bbdebe6be2c8337149db373d98b212399f9c",
    ),
    "fixture_decision": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-fresh-fixture-decision-review.md"),
        "2174a088f2fd07af01e424f2efdc64982603c2e49e9c6bfba0f52a769493ab07",
    ),
    "dump_restore": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-dump-restore-contract.md"),
        "363fc99e3e4c8154755d0239fc1200388e82e62502206296cd5f796a5bbf6ff9",
    ),
    "fixture_sql_review": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-fresh-fixture-sql-review.md"),
        "f03a622534fee9b87d58983c2f9276bf73eb31b23ff960f08ed7e8acfd0e1350",
    ),
    "fixture_sql_delta_review": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-fresh-fixture-sql-delta-review.md"),
        "67726ad0b3203df52906441e326ad7228a956b5dd9bcf6bba8f87d90758377a0",
    ),
    "fixture_source_package": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-fresh-fixture-source-package.md"),
        "3e7335335febd0b9e09442ccf7e0a0676f6d713714008984b9054ce755b98a7d",
    ),
    "role_membership_correction": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-role-dump-restore-membership-contract.md"),
        "e3adc740f7d95800c56eebee03e4ef8ba3e5fa21b8b6d6146aea3cda409bb443",
    ),
    "capacity_review": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-capacity-revised-admission-review.md"),
        "f1da72968b13c06f554b3855a108239bdf357a92bc17c37273ecfa3e12401ab2",
    ),
    "migration_parser_parity": (
        Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-pinned-cli-migration-parser-parity.md"),
        "11a583e3b19818f4ded07daa5bb8cf079eaa97386a94422e3c08debc67b44738",
    ),
}
PLATFORM_FIXTURE_REVIEW = (
    Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-platform-fixture-review.md"),
    "a0bae760cbae183952a8053f84cf5cca59c9e9bad806f0d7070bcee096531f45",
)
RESTORE_PROFILE_REVIEW = (
    Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2/outputs/database-c7-restore-profile-review.md"),
    "a59a4e2253a8026fd9d4ae66347216ce7607741128a37323762f4907d6a9fe1e",
)

SOURCE_PATHS = {
    "bootstrap_runner": BASE_RUNNER_PATH,
    "candidate_env": CANDIDATE_ENV_PATH,
    "candidate_target": CANDIDATE_TARGET_PATH,
    "collect_evidence": COLLECT_EVIDENCE_PATH,
    "compare_evidence": COMPARE_EVIDENCE_PATH,
    "controller": CONTROLLER_PATH,
    "controller_test": CONTROLLER_TEST_PATH,
    "fixture_sql": FIXTURE_SQL_PATH,
    "fresh_config": FRESH_CONFIG_PATH,
    "fresh_profile": FRESH_PROFILE_PATH,
    "host_psql": HOST_PSQL_PATH,
    "migration_manifest": MIGRATION_MANIFEST_PATH,
    "platform_fixture": PLATFORM_FIXTURE_PATH,
    "platform_fixture_test": PLATFORM_FIXTURE_TEST_PATH,
    "restore_profile": RESTORE_PROFILE_PATH,
    "restore_profile_test": RESTORE_PROFILE_TEST_PATH,
    "tap_runner": TAP_RUNNER_PATH,
    "sql_fixture_test": C7_SQL_FIXTURE_TEST_PATH,
}

ARTIFACT_NAMES = (
    "01-roles.sql",
    "02-application-extensions.sql",
    "03-application-schema.sql",
    "04-auth-data.sql",
    "05-application-data.sql",
    "06-storage-data.sql",
    "07-history-bootstrap.sql",
    "08-application-history-data.sql",
    "09-managed-overlays.sql",
    "10-application-cron.sql",
)

DATA_SCHEMAS = {
    "04-auth-data.sql": ("auth",),
    "05-application-data.sql": ("public", "scope_internal", "stock_internal"),
    "06-storage-data.sql": ("storage",),
    "08-application-history-data.sql": ("supabase_migrations",),
}

FIXED_OBJECTS = (
    {
        "bucket": "invoice-images",
        "cache_control": "max-age=3600",
        "content_type": "image/jpeg",
        "path": "c7000000-0000-4000-8000-000000000001/c7/invoice.jpg",
        "sha256": "37a0e31216610fa23d8ca7fe8af27a43b75444286dbdde959cc9eb065c366308",
        "size": 42511,
        "source": REPO_ROOT / "test-invoices/OIP-2427424005.jpg",
    },
    {
        "bucket": "wine-images",
        "cache_control": "max-age=3600",
        "content_type": "image/jpeg",
        "path": "c7000000-0000-4000-8000-000000000001/c7/wine.jpg",
        "sha256": "830b81b38b5088d05b2da65054755cbe01e129e75176701444fe4addd639084d",
        "size": 25113,
        "source": REPO_ROOT / "test-invoices/OIP-3239974709.jpg",
    },
)


class C7Error(base.RunnerError):
    pass


def exact_hash(value: Any, code: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise C7Error(code)
    return value


def exact_file(path: Path, expected_hash: str, code: str, mode: int | None = None) -> bytes:
    try:
        info = path.lstat()
    except OSError as error:
        raise C7Error(code) from error
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
        or (mode is not None and info.st_mode & 0o777 != mode)
    ):
        raise C7Error(code)
    raw = base.read_regular_bytes(path, code)
    if base.sha256_bytes(raw) != expected_hash:
        raise C7Error(code)
    return raw


def exact_owned_directory(path: Path, maximum_mode: int, code: str) -> None:
    base.exact_directory(path, code)
    info = path.stat()
    if info.st_uid != os.geteuid() or info.st_mode & 0o022 or (info.st_mode & 0o777) > maximum_mode:
        raise C7Error(code)


def parse_json(raw: bytes, code: str) -> Any:
    try:
        return json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise C7Error(code) from error


def read_bound_json(spec: Any, code: str, mode: int = 0o600) -> dict[str, Any]:
    value = base.exact_keys(spec, ("path", "sha256"), code)
    digest = exact_hash(value["sha256"], code)
    raw = exact_file(Path(value["path"]), digest, code, mode)
    parsed = parse_json(raw, code)
    if not isinstance(parsed, dict):
        raise C7Error(code)
    return parsed


def validate_source_bindings(admission: dict[str, Any]) -> None:
    hashes = base.exact_keys(admission["source_sha256"], SOURCE_PATHS, "SOURCE_BINDING_INVALID")
    for name, path in SOURCE_PATHS.items():
        expected = exact_hash(hashes[name], "SOURCE_BINDING_INVALID")
        fixed = {
            "candidate_env": CANDIDATE_ENV_SHA256,
            "candidate_target": CANDIDATE_TARGET_SHA256,
            "fresh_config": SOURCE_CONFIG_SHA256,
            "host_psql": HOST_PSQL_SHA256,
            "migration_manifest": MIGRATION_MANIFEST_SHA256,
            "platform_fixture": PLATFORM_FIXTURE_SHA256,
            "platform_fixture_test": PLATFORM_FIXTURE_TEST_SHA256,
            "fixture_sql": FIXTURE_SQL_SHA256,
            "sql_fixture_test": FIXTURE_SQL_TEST_SHA256,
        }.get(name)
        if (fixed is not None and expected != fixed) or base.sha256_path(path) != expected:
            raise C7Error("SOURCE_BINDING_INVALID")
    try:
        host_psql_resolved = HOST_PSQL_PATH.resolve(strict=True)
    except OSError as error:
        raise C7Error("SOURCE_BINDING_INVALID") from error
    if host_psql_resolved != HOST_PSQL_RESOLVED_PATH or not os.access(HOST_PSQL_PATH, os.X_OK):
        raise C7Error("SOURCE_BINDING_INVALID")
    base.exact_keys(admission["contracts"], CONTRACTS, "CONTRACT_BINDING_INVALID")
    for name, (path, digest) in CONTRACTS.items():
        spec = admission["contracts"].get(name)
        if spec != {"path": str(path), "sha256": digest}:
            raise C7Error("CONTRACT_BINDING_INVALID")
        exact_file(path, digest, "CONTRACT_BINDING_INVALID")


def validate_bootstrap_receipt(spec: Any) -> dict[str, Any]:
    receipt = base.exact_keys(spec, ("private_dir", "result_path", "result_sha256", "status_stdout_path"), "BOOTSTRAP_BINDING_INVALID")
    result_path = GOAL_ROOT / "proof/fresh-db-20260908-a2-eof1-result.json"
    private_dir = GOAL_ROOT / "private/fresh-db-20260908-a2-eof1"
    status_path = Path(receipt["status_stdout_path"])
    if (
        Path(receipt["result_path"]) != result_path
        or Path(receipt["private_dir"]) != private_dir
        or status_path.parent != private_dir
        or re.fullmatch(r"[0-9]{3}-supabase-status\.stdout", status_path.name) is None
    ):
        raise C7Error("BOOTSTRAP_BINDING_INVALID")
    exact_owned_directory(private_dir, 0o700, "BOOTSTRAP_BINDING_INVALID")
    result = parse_json(exact_file(result_path, exact_hash(receipt["result_sha256"], "BOOTSTRAP_BINDING_INVALID"), "BOOTSTRAP_BINDING_INVALID", 0o600), "BOOTSTRAP_BINDING_INVALID")
    if not isinstance(result, dict) or any(
        (
            result.get("schema") != base.RESULT_SCHEMA,
            result.get("status") != "PASS",
            result.get("attempt") != "fresh-db-20260908-a2-eof1",
            result.get("profile") != SOURCE_PROFILE,
            result.get("project_id") != SOURCE_PROJECT,
            result.get("migration_count") != MIGRATION_COUNT,
            result.get("manifest_sha256") != MIGRATION_MANIFEST_SHA256,
            result.get("migration_history") != {
                "count": MIGRATION_COUNT,
                "sha256": base.sha256_bytes(base.json_bytes(base.expected_migration_versions())),
                "versions": base.expected_migration_versions(),
            },
            result.get("cleanup_status") != "NOT_NEEDED",
            result.get("protected_after_match") is not True,
            result.get("status_sha256") != base.sha256_path(status_path),
        )
    ):
        raise C7Error("BOOTSTRAP_BINDING_INVALID")
    exact_file(status_path, result["status_sha256"], "BOOTSTRAP_BINDING_INVALID", 0o600)
    return result


def source_container_receipt(bootstrap: dict[str, Any]) -> dict[str, dict[str, Any]]:
    containers = bootstrap.get("containers")
    if not isinstance(containers, list) or len(containers) != len(SERVICES):
        raise C7Error("SOURCE_CONTAINER_RECEIPT_INVALID")
    by_name: dict[str, dict[str, Any]] = {}
    for item in containers:
        base.exact_keys(item, ("id", "image_id", "image_ref", "name", "repo_digest", "selected_sha256"), "SOURCE_CONTAINER_RECEIPT_INVALID")
        service = next((name for name in SERVICES if item["name"] == f"supabase_{name}_{SOURCE_PROJECT}"), None)
        if (
            service is None
            or item["name"] in by_name
            or not isinstance(item["id"], str)
            or re.fullmatch(r"[0-9a-f]{64}", item["id"]) is None
            or item["image_ref"] != base.EXPECTED_IMAGE_REFS[service]
            or (item["image_id"], item["repo_digest"]) != EXPECTED_IMAGE_IDENTITIES[service]
        ):
            raise C7Error("SOURCE_CONTAINER_RECEIPT_INVALID")
        exact_hash(item["selected_sha256"], "SOURCE_CONTAINER_RECEIPT_INVALID")
        by_name[item["name"]] = item
    if set(by_name) != {f"supabase_{service}_{SOURCE_PROJECT}" for service in SERVICES}:
        raise C7Error("SOURCE_CONTAINER_RECEIPT_INVALID")
    return by_name


def validate_native_tap_receipt(spec: Any, bootstrap_sha256: str, database: dict[str, Any]) -> dict[str, Any]:
    result = read_bound_json(spec, "NATIVE_TAP_BINDING_INVALID")
    if any(
        (
            result.get("schema") != tap.RESULT_SCHEMA,
            result.get("status") != "PASS",
            result.get("profile") != SOURCE_PROFILE,
            result.get("project_id") != SOURCE_PROJECT,
            result.get("bootstrap_result_sha256") != bootstrap_sha256,
            result.get("database") != database,
            result.get("test_count") != tap.TOTAL_TESTS,
            result.get("cleanup_status") != "PASS",
            not isinstance(result.get("pgtap"), dict) or result["pgtap"].get("cleanup_marker_remaining") is not False,
            result.get("process_group_empty") is not True,
            result.get("credential_removed") is not True,
        )
    ):
        raise C7Error("NATIVE_TAP_BINDING_INVALID")
    try:
        tap.validate_combined_fingerprint(result.get("fingerprint"))
    except (tap.TapError, TypeError) as error:
        raise C7Error("NATIVE_TAP_BINDING_INVALID") from error
    return result


def validate_admission(value: Any, admission_path: Path, admission_sha256: str) -> dict[str, Any]:
    admission = base.exact_keys(
        value,
        (
            "attempt", "bootstrap", "capacity", "contracts", "database", "deadline_epoch",
            "lease", "limits", "native_tap", "paths", "ports", "profiles",
            "protected_resources", "receipts", "restore_resources", "schema",
            "source_sha256", "source_volumes", "tools", "verdict",
        ),
        "ADMISSION_FIELDS_INVALID",
    )
    attempt = admission["attempt"]
    if (
        admission["schema"] != ADMISSION_SCHEMA
        or admission["verdict"] != "PASS"
        or not isinstance(attempt, str)
        or ATTEMPT_RE.fullmatch(attempt) is None
        or admission["ports"] != list(PORTS)
        or admission["profiles"] != {
            "source": {"api_url": API_URL, "network": SOURCE_NETWORK, "profile": SOURCE_PROFILE, "project_id": SOURCE_PROJECT, "workdir": str(SOURCE_WORKDIR)},
            "restore": {"api_url": API_URL, "network": RESTORE_NETWORK, "profile": RESTORE_PROFILE, "project_id": RESTORE_PROJECT, "workdir": str(RESTORE_WORKDIR)},
        }
        or isinstance(admission["deadline_epoch"], bool)
        or not isinstance(admission["deadline_epoch"], int)
        or admission["deadline_epoch"] - int(time.time()) < MIN_REMAINING_SECONDS
    ):
        raise C7Error("ADMISSION_IDENTITY_INVALID")

    if admission["limits"] != {
        "http_timeout_seconds": HTTP_TIMEOUT_SECONDS,
        "min_remaining_seconds": MIN_REMAINING_SECONDS,
        "phase_timeout_seconds": PHASE_TIMEOUT_SECONDS,
        "stop_timeout_seconds": STOP_TIMEOUT_SECONDS,
    }:
        raise C7Error("ADMISSION_LIMITS_INVALID")

    paths = base.exact_keys(admission["paths"], ("private_dir", "process_marker", "proof_dir", "result_path", "state_root"), "ADMISSION_PATHS_INVALID")
    state_root = GOAL_ROOT / "runs" / attempt
    if (
        Path(paths["state_root"]) != state_root
        or Path(paths["private_dir"]) != state_root / "private"
        or Path(paths["proof_dir"]) != state_root / "proof"
        or Path(paths["result_path"]) != state_root / "proof/c7-result.json"
        or Path(paths["process_marker"]) != state_root / "private/process-active.json"
    ):
        raise C7Error("ADMISSION_PATHS_INVALID")
    expected_admission_path = state_root / "admission.json"
    if admission_path != expected_admission_path:
        raise C7Error("ADMISSION_PATHS_INVALID")
    exact_owned_directory(state_root, 0o755, "ADMISSION_PATHS_INVALID")
    entries = sorted(item.name for item in state_root.iterdir())
    if entries != ["admission.json"]:
        raise C7Error("OUTPUT_NOT_FRESH")
    bound_admission = parse_json(exact_file(expected_admission_path, admission_sha256, "ADMISSION_FILE_INVALID", 0o600), "ADMISSION_FILE_INVALID")
    if bound_admission != admission:
        raise C7Error("ADMISSION_FILE_INVALID")

    lease = base.exact_keys(admission["lease"], ("device", "inode", "path", "sha256"), "LEASE_BINDING_INVALID")
    if lease["path"] != str(base.LEASE_PATH) or isinstance(lease["device"], bool) or not isinstance(lease["device"], int) or isinstance(lease["inode"], bool) or not isinstance(lease["inode"], int):
        raise C7Error("LEASE_BINDING_INVALID")
    exact_hash(lease["sha256"], "LEASE_BINDING_INVALID")

    validate_source_bindings(admission)
    base.validate_tool_contract(admission["tools"])
    if (
        admission["tools"]["supabase"]["path"] != SUPABASE_PATH
        or admission["tools"]["supabase"]["sha256"] != SUPABASE_SHA256
        or admission["tools"]["supabase_go"]["path"] != SUPABASE_GO_PATH
        or admission["tools"]["supabase_go"]["sha256"] != SUPABASE_GO_SHA256
    ):
        raise C7Error("TOOLS_INVALID")
    base.validate_capacity_contract(admission["capacity"])
    if admission["capacity"] != EXPECTED_CAPACITY:
        raise C7Error("CAPACITY_CONTRACT_INVALID")
    resources = base.exact_keys(
        admission["restore_resources"],
        ("expected_containers", "expected_volumes", "network_labels", "ownership_labels"),
        "RESTORE_RESOURCE_CONTRACT_INVALID",
    )
    ownership = {
        "com.docker.compose.project": RESTORE_PROJECT,
        "com.supabase.cli.project": RESTORE_PROJECT,
    }
    expected_network_labels = {
        **ownership,
        "terroir.fresh.attempt": attempt,
        "terroir.fresh.profile": RESTORE_PROFILE,
    }
    if resources["ownership_labels"] != ownership or resources["network_labels"] != expected_network_labels:
        raise C7Error("RESTORE_RESOURCE_CONTRACT_INVALID")
    containers = resources["expected_containers"]
    if not isinstance(containers, list) or len(containers) != len(SERVICES):
        raise C7Error("RESTORE_RESOURCE_CONTRACT_INVALID")
    seen: set[str] = set()
    for item in containers:
        base.exact_keys(item, ("bindings", "image_id", "image_ref", "name", "repo_digest", "required_labels", "service"), "RESTORE_RESOURCE_CONTRACT_INVALID")
        service = item["service"]
        if (
            service not in SERVICES
            or service in seen
            or item["name"] != f"supabase_{service}_{RESTORE_PROJECT}"
            or item["image_ref"] != base.EXPECTED_IMAGE_REFS[service]
            or item["required_labels"] != ownership
            or item["bindings"] != EXPECTED_BINDINGS[service]
            or (item["image_id"], item["repo_digest"]) != EXPECTED_IMAGE_IDENTITIES[service]
        ):
            raise C7Error("RESTORE_RESOURCE_CONTRACT_INVALID")
        for binding in item["bindings"]:
            base.exact_keys(binding, ("container_port", "host_ip", "host_port"), "RESTORE_RESOURCE_CONTRACT_INVALID")
            if binding["host_ip"] not in ("127.0.0.1", "::1") or binding["host_port"] not in PORTS:
                raise C7Error("RESTORE_RESOURCE_CONTRACT_INVALID")
        seen.add(service)
    volumes = resources["expected_volumes"]
    if volumes != EXPECTED_RESTORE_VOLUMES:
        raise C7Error("RESTORE_RESOURCE_CONTRACT_INVALID")
    protected = admission["protected_resources"]
    if not isinstance(protected, list) or not protected or len(protected) > base.MAX_PROTECTED_RESOURCES:
        raise C7Error("PROTECTED_CONTRACT_INVALID")
    protected_keys: set[tuple[str, str]] = set()
    for item in protected:
        base.exact_keys(item, ("canonical_sha256", "kind", "name"), "PROTECTED_CONTRACT_INVALID")
        key = (item["kind"], item["name"])
        if item["kind"] not in ("container", "network", "volume") or key in protected_keys:
            raise C7Error("PROTECTED_CONTRACT_INVALID")
        exact_hash(item["canonical_sha256"], "PROTECTED_CONTRACT_INVALID")
        protected_keys.add(key)

    bootstrap = validate_bootstrap_receipt(admission["bootstrap"])
    source_container_receipt(bootstrap)
    validate_native_tap_receipt(admission["native_tap"], admission["bootstrap"]["result_sha256"], admission["database"])
    base.exact_keys(admission["receipts"], ("platform_fixture_review", "restore_profile_review", "source_review"), "RECEIPTS_INVALID")
    review = read_bound_json(admission["receipts"]["source_review"], "SOURCE_REVIEW_INVALID")
    if review != {
        "role": "independent",
        "schema": SOURCE_REVIEW_SCHEMA,
        "source_sha256": admission["source_sha256"],
        "verdict": "PASS",
    }:
        raise C7Error("SOURCE_REVIEW_INVALID")
    helper_review_spec = admission["receipts"]["platform_fixture_review"]
    helper_review_path, helper_review_sha = PLATFORM_FIXTURE_REVIEW
    if helper_review_spec != {"path": str(helper_review_path), "sha256": helper_review_sha}:
        raise C7Error("PLATFORM_FIXTURE_REVIEW_INVALID")
    helper_review = exact_file(helper_review_path, helper_review_sha, "PLATFORM_FIXTURE_REVIEW_INVALID")
    if b"Verdict: **PASS**" not in helper_review or admission["source_sha256"]["platform_fixture"].encode() not in helper_review:
        raise C7Error("PLATFORM_FIXTURE_REVIEW_INVALID")
    profile_review_spec = admission["receipts"]["restore_profile_review"]
    profile_review_path, profile_review_sha = RESTORE_PROFILE_REVIEW
    if profile_review_spec != {"path": str(profile_review_path), "sha256": profile_review_sha}:
        raise C7Error("RESTORE_PROFILE_REVIEW_INVALID")
    profile_review = exact_file(profile_review_path, profile_review_sha, "RESTORE_PROFILE_REVIEW_INVALID")
    if (
        b"Verdict: **PASS**" not in profile_review
        or admission["source_sha256"]["restore_profile"].encode() not in profile_review
        or admission["source_sha256"]["restore_profile_test"].encode() not in profile_review
    ):
        raise C7Error("RESTORE_PROFILE_REVIEW_INVALID")

    database = admission["database"]
    base.exact_keys(database, ("container_id", "container_selected_sha256", "image_id", "image_ref", "network_id", "network_selected_sha256", "repo_digest", "volume_destination", "volume_name", "volume_selected_sha256"), "DATABASE_BINDING_INVALID")
    bootstrap_db = next((item for item in bootstrap.get("containers", []) if item.get("name") == f"supabase_db_{SOURCE_PROJECT}"), None)
    bootstrap_volume = next((item for item in bootstrap.get("volumes", []) if item.get("name") == database["volume_name"]), None)
    if (
        bootstrap_db is None
        or bootstrap_volume is None
        or database["image_ref"] != DATABASE_IMAGE
        or (database["image_id"], database["repo_digest"]) != EXPECTED_IMAGE_IDENTITIES["db"]
        or database["container_id"] != bootstrap_db.get("id")
        or database["container_selected_sha256"] != bootstrap_db.get("selected_sha256")
        or database["image_id"] != bootstrap_db.get("image_id")
        or database["image_ref"] != bootstrap_db.get("image_ref")
        or database["repo_digest"] != bootstrap_db.get("repo_digest")
        or database["network_id"] != bootstrap.get("network", {}).get("id")
        or database["network_selected_sha256"] != bootstrap.get("network", {}).get("selected_sha256")
        or database["volume_name"] != bootstrap_volume.get("name")
        or database["volume_selected_sha256"] != bootstrap_volume.get("selected_sha256")
    ):
        raise C7Error("DATABASE_BINDING_INVALID")
    if not isinstance(admission["source_volumes"], list) or admission["source_volumes"] != bootstrap.get("volumes"):
        raise C7Error("SOURCE_VOLUME_BINDING_INVALID")

    for marker in (
        GOAL_ROOT / "private/fresh-db-20260908-a2-native-tap-cleanup-required.json",
        GOAL_ROOT / "private/fresh-db-20260908-a2-native-tap-process-active.json",
    ):
        if marker.exists():
            raise C7Error("UNRESOLVED_LIFECYCLE_MARKER")
    return admission


HISTORY_BOOTSTRAP_SQL = """CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text NOT NULL PRIMARY KEY
);
ALTER TABLE supabase_migrations.schema_migrations
  ADD COLUMN IF NOT EXISTS statements text[];
ALTER TABLE supabase_migrations.schema_migrations
  ADD COLUMN IF NOT EXISTS name text;
"""

MANAGED_OVERLAYS_SQL = """GRANT USAGE ON SCHEMA auth TO scope_authorizer;
GRANT EXECUTE ON FUNCTION auth.uid() TO scope_authorizer;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
CREATE POLICY "members can upload invoice images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'invoice-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  );
CREATE POLICY "members can read invoice images"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'invoice-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  );
CREATE POLICY "members can upload wine images"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'wine-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  );
CREATE POLICY "members can update wine images"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'wine-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  )
  WITH CHECK (
    bucket_id = 'wine-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  );
CREATE POLICY "members can delete wine images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'wine-images'
    AND public.is_member((storage.foldername(name))[1]::uuid)
  );
"""

APPLICATION_CRON_SQL = """SELECT cron.schedule(
  'cleanup_scan_idempotency_hourly',
  '5 * * * *',
  $$select public.cleanup_scan_idempotency();$$
);
"""

SESSION_GATE_SQL = """SELECT jsonb_build_object(
  'server_version_ok', current_setting('server_version_num')::integer BETWEEN 170000 AND 179999,
  'session_user', session_user,
  'current_user', current_user,
  'postgres_executor', (SELECT jsonb_build_object(
    'rolsuper',rolsuper,'rolcreaterole',rolcreaterole,
    'rolcanlogin',rolcanlogin,'rolbypassrls',rolbypassrls
  ) FROM pg_catalog.pg_roles WHERE rolname='postgres'),
  'bootstrap_grantor', (SELECT jsonb_build_object(
    'oid',oid,'rolname',rolname,'rolsuper',rolsuper
  ) FROM pg_catalog.pg_roles WHERE oid=10),
  'createrole_self_grant', current_setting('createrole_self_grant'),
  'transaction_isolation', current_setting('transaction_isolation'),
  'session_replication_role', current_setting('session_replication_role'),
  'row_security', current_setting('row_security'),
  'jwt_absent', nullif(current_setting('request.jwt.claims', true), '') IS NULL
)::text;"""

MIGRATION_HISTORY_SQL = """SELECT coalesce(
  jsonb_agg(jsonb_build_object(
    'version',version,
    'name',name,
    'statements',statements
  ) ORDER BY version COLLATE "C"),
  '[]'::jsonb
)::text
FROM supabase_migrations.schema_migrations;"""

TEMP_SCOPE_MEMBERSHIP_SQL = """GRANT scope_authorizer TO CURRENT_USER
  WITH SET TRUE, INHERIT TRUE, ADMIN FALSE
  GRANTED BY CURRENT_USER;

DO $c7$
BEGIN
  IF (
    SELECT count(*)
    FROM pg_catalog.pg_auth_members AS am
    JOIN pg_catalog.pg_roles AS role_r ON role_r.oid = am.roleid
    JOIN pg_catalog.pg_roles AS member_r ON member_r.oid = am.member
    WHERE role_r.rolname = 'scope_authorizer'
       OR member_r.rolname = 'scope_authorizer'
  ) <> 2
  OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS am
    JOIN pg_catalog.pg_roles AS role_r ON role_r.oid = am.roleid
    JOIN pg_catalog.pg_roles AS member_r ON member_r.oid = am.member
    JOIN pg_catalog.pg_roles AS grantor_r ON grantor_r.oid = am.grantor
    WHERE role_r.rolname = 'scope_authorizer'
      AND member_r.rolname = CURRENT_USER
      AND grantor_r.oid = 10
      AND grantor_r.rolsuper
      AND grantor_r.rolname <> CURRENT_USER
      AND am.admin_option
      AND NOT am.inherit_option
      AND NOT am.set_option
  )
  OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS am
    JOIN pg_catalog.pg_roles AS role_r ON role_r.oid = am.roleid
    JOIN pg_catalog.pg_roles AS member_r ON member_r.oid = am.member
    JOIN pg_catalog.pg_roles AS grantor_r ON grantor_r.oid = am.grantor
    WHERE role_r.rolname = 'scope_authorizer'
      AND member_r.rolname = CURRENT_USER
      AND grantor_r.rolname = CURRENT_USER
      AND NOT am.admin_option
      AND am.inherit_option
      AND am.set_option
  ) THEN
    RAISE EXCEPTION 'C7_TEMP_SCOPE_MEMBERSHIP_INVALID';
  END IF;
END
$c7$;"""

FINAL_SCOPE_MEMBERSHIP_SQL = """REVOKE scope_authorizer FROM CURRENT_USER
  GRANTED BY CURRENT_USER RESTRICT;

DO $c7$
BEGIN
  IF (
    SELECT count(*)
    FROM pg_catalog.pg_auth_members AS am
    JOIN pg_catalog.pg_roles AS role_r ON role_r.oid = am.roleid
    JOIN pg_catalog.pg_roles AS member_r ON member_r.oid = am.member
    WHERE role_r.rolname = 'scope_authorizer'
       OR member_r.rolname = 'scope_authorizer'
  ) <> 1
  OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS am
    JOIN pg_catalog.pg_roles AS role_r ON role_r.oid = am.roleid
    JOIN pg_catalog.pg_roles AS member_r ON member_r.oid = am.member
    JOIN pg_catalog.pg_roles AS grantor_r ON grantor_r.oid = am.grantor
    WHERE role_r.rolname = 'scope_authorizer'
      AND member_r.rolname = CURRENT_USER
      AND grantor_r.oid = 10
      AND grantor_r.rolsuper
      AND grantor_r.rolname <> CURRENT_USER
      AND am.admin_option
      AND NOT am.inherit_option
      AND NOT am.set_option
  ) THEN
    RAISE EXCEPTION 'C7_FINAL_SCOPE_MEMBERSHIP_INVALID';
  END IF;
END
$c7$;"""

TABLE_INVENTORY_SQL = """SELECT coalesce(jsonb_agg(jsonb_build_object(
  'schema', n.nspname, 'table', c.relname, 'row_estimate', c.reltuples::bigint
) ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"), '[]'::jsonb)::text
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p')
  AND n.nspname IN ('auth','public','scope_internal','stock_internal','storage','supabase_migrations')
  AND NOT (n.nspname='auth' AND c.relname='schema_migrations')
  AND NOT (n.nspname='storage' AND c.relname IN ('migrations','buckets_vectors','vector_indexes'))
  AND NOT (n.nspname='supabase_migrations' AND c.relname='seed_files');"""

CATALOG_EVIDENCE_SQL = """WITH evidence AS (
SELECT jsonb_build_object(
  'roles', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.rolname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT r.rolname,r.rolsuper,r.rolinherit,r.rolcreaterole,r.rolcreatedb,r.rolcanlogin,r.rolreplication,r.rolbypassrls,r.rolconnlimit,r.rolvaliduntil,r.rolconfig
    FROM pg_catalog.pg_roles r
  ) x),
  'memberships', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.role_name COLLATE "C",x.member_name COLLATE "C",x.grantor_name COLLATE "C",x.grantor_oid),'[]'::jsonb) FROM (
    SELECT role.rolname role_name,member.rolname member_name,grantor.rolname grantor_name,grantor.oid grantor_oid,m.admin_option,m.inherit_option,m.set_option
    FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles role ON role.oid=m.roleid
    JOIN pg_catalog.pg_roles member ON member.oid=m.member JOIN pg_catalog.pg_roles grantor ON grantor.oid=m.grantor
  ) x),
  'extensions', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.extname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT e.extname,e.extversion,n.nspname schema_name,r.rolname owner,e.extrelocatable
    FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace JOIN pg_catalog.pg_roles r ON r.oid=e.extowner
  ) x),
  'schemas', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.nspname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname,r.rolname owner,n.nspacl FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles r ON r.oid=n.nspowner
    WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_(toast|temp|to_temp)'
  ) x),
  'relations', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.relation_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname relation_name,c.relkind,c.relrowsecurity,c.relforcerowsecurity,r.rolname owner,c.relacl,
      CASE WHEN c.relkind IN ('v','m') THEN pg_catalog.pg_get_viewdef(c.oid,true) ELSE NULL END view_definition
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid=c.relowner
    WHERE n.nspname IN ('public','scope_internal','stock_internal')
  ) x),
  'types', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.type_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,t.typname type_name,t.typtype,t.typcategory,r.rolname owner,t.typacl,
      (SELECT coalesce(jsonb_agg(e.enumlabel ORDER BY e.enumsortorder),'[]'::jsonb) FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid) enum_labels
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace JOIN pg_catalog.pg_roles r ON r.oid=t.typowner
    WHERE n.nspname IN ('public','scope_internal','stock_internal') AND t.typtype IN ('d','e','r')
  ) x),
  'columns', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.attnum),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname table_name,a.attnum,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) data_type,a.attnotnull,
           pg_catalog.pg_get_expr(d.adbin,d.adrelid) default_expr,a.attidentity,a.attgenerated
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname IN ('public','scope_internal','stock_internal') AND a.attnum>0 AND NOT a.attisdropped
  ) x),
  'constraints', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.constraint_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,coalesce(rel.relname,'') table_name,c.conname constraint_name,c.contype,pg_catalog.pg_get_constraintdef(c.oid,true) definition
    FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace LEFT JOIN pg_catalog.pg_class rel ON rel.oid=c.conrelid
    WHERE n.nspname IN ('public','scope_internal','stock_internal')
  ) x),
  'indexes', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schemaname COLLATE "C",x.indexname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT schemaname,tablename,indexname,indexdef FROM pg_catalog.pg_indexes WHERE schemaname IN ('public','scope_internal','stock_internal')
  ) x),
  'functions', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.function_name COLLATE "C",x.identity_arguments COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,p.proname function_name,pg_catalog.pg_get_function_identity_arguments(p.oid) identity_arguments,
      pg_catalog.pg_get_functiondef(p.oid) definition,r.rolname owner,p.provolatile,p.proparallel,p.proleakproof,p.prosecdef,p.proconfig,p.proacl
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
    WHERE n.nspname IN ('public','scope_internal','stock_internal')
  ) x),
  'triggers', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.trigger_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname table_name,t.tgname trigger_name,pg_catalog.pg_get_triggerdef(t.oid,true) definition,t.tgenabled
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname IN ('auth','public','scope_internal','stock_internal')
  ) x),
  'policies', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schemaname COLLATE "C",x.tablename COLLATE "C",x.policyname COLLATE "C"),'[]'::jsonb)
    FROM pg_catalog.pg_policies x WHERE x.schemaname IN ('public','storage')),
  'default_acls', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.owner COLLATE "C",x.schema_name COLLATE "C",x.object_type COLLATE "C"),'[]'::jsonb) FROM (
    SELECT r.rolname owner,coalesce(n.nspname,'') schema_name,d.defaclobjtype object_type,d.defaclacl
    FROM pg_catalog.pg_default_acl d JOIN pg_catalog.pg_roles r ON r.oid=d.defaclrole LEFT JOIN pg_catalog.pg_namespace n ON n.oid=d.defaclnamespace
  ) x),
  'publications', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.pubname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT p.pubname,r.rolname owner,p.puballtables,p.pubinsert,p.pubupdate,p.pubdelete,p.pubtruncate,p.pubviaroot
    FROM pg_catalog.pg_publication p JOIN pg_catalog.pg_roles r ON r.oid=p.pubowner
  ) x),
  'publication_tables', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.pubname COLLATE "C",x.schemaname COLLATE "C",x.tablename COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_publication_tables x),
  'cron', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.jobname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT jobname,schedule,command,database,username,active FROM cron.job
  ) x),
  'auth_users', (SELECT count(*) FROM auth.users),
  'auth_identities', (SELECT count(*) FROM auth.identities),
  'auth_projection', jsonb_build_object(
    'users', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM (
      SELECT id,email,email_confirmed_at,confirmed_at,encrypted_password<>'' password_hash_present,
             raw_app_meta_data,raw_user_meta_data FROM auth.users
    ) x),
    'identities', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id),'[]'::jsonb) FROM (
      SELECT id,user_id,provider,provider_id,identity_data FROM auth.identities
    ) x)
  ),
  'storage_buckets', (SELECT count(*) FROM storage.buckets),
  'storage_objects', (SELECT count(*) FROM storage.objects),
  'migration_history', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.version COLLATE "C"),'[]'::jsonb) FROM (
    SELECT version,name,statements FROM supabase_migrations.schema_migrations
  ) x),
  'settings', jsonb_build_object(
    'server_version_num',current_setting('server_version_num'),
    'shared_preload_libraries',current_setting('shared_preload_libraries'),
    'cron_database_name',current_setting('cron.database_name',true)
  )
) value)
SELECT value::text FROM evidence;"""

PLATFORM_BASELINE_SQL = """SELECT jsonb_build_object(
  'roles',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.rolname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT r.rolname,r.rolsuper,r.rolinherit,r.rolcreaterole,r.rolcreatedb,r.rolcanlogin,r.rolreplication,r.rolbypassrls,r.rolconnlimit,r.rolvaliduntil,r.rolconfig
    FROM pg_catalog.pg_roles r WHERE r.rolname<>'scope_authorizer'
  ) x),
  'memberships',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.role_name COLLATE "C",x.member_name COLLATE "C",x.grantor_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT role.rolname role_name,member.rolname member_name,grantor.rolname grantor_name,grantor.oid grantor_oid,m.admin_option,m.inherit_option,m.set_option
    FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles role ON role.oid=m.roleid
    JOIN pg_catalog.pg_roles member ON member.oid=m.member JOIN pg_catalog.pg_roles grantor ON grantor.oid=m.grantor
    WHERE 'scope_authorizer'<>ALL(ARRAY[role.rolname,member.rolname,grantor.rolname])
  ) x),
  'extensions',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.extname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT e.extname,e.extversion,n.nspname schema_name,r.rolname owner,e.extrelocatable
    FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace JOIN pg_catalog.pg_roles r ON r.oid=e.extowner
  ) x),
  'schemas',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,r.rolname owner
    FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles r ON r.oid=n.nspowner
    WHERE n.nspname NOT IN ('information_schema','public','scope_internal','stock_internal') AND n.nspname!~'^pg_(toast|temp|to_temp)'
  ) x),
  'schema_acls',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.grantee COLLATE "C",x.privilege_type COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,coalesce(grantee.rolname,'PUBLIC') grantee,coalesce(grantor.rolname,'PUBLIC') grantor,a.privilege_type,a.is_grantable
    FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(n.nspacl,pg_catalog.acldefault('n',n.nspowner))) a
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid=a.grantee LEFT JOIN pg_catalog.pg_roles grantor ON grantor.oid=a.grantor
    WHERE n.nspname NOT IN ('information_schema','public','scope_internal','stock_internal') AND n.nspname!~'^pg_(toast|temp|to_temp)'
      AND coalesce(grantee.rolname,'PUBLIC')<>'scope_authorizer'
  ) x),
  'relations',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.relation_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname relation_name,c.relkind,c.relrowsecurity,c.relforcerowsecurity,r.rolname owner,c.relacl,
      CASE WHEN c.relkind IN ('v','m') THEN pg_catalog.pg_get_viewdef(c.oid,true) ELSE NULL END view_definition
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid=c.relowner
    WHERE n.nspname IN ('auth','storage','supabase_functions')
  ) x),
  'types',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.type_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,t.typname type_name,t.typtype,t.typcategory,r.rolname owner,t.typacl,
      (SELECT coalesce(jsonb_agg(e.enumlabel ORDER BY e.enumsortorder),'[]'::jsonb) FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid) enum_labels
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace JOIN pg_catalog.pg_roles r ON r.oid=t.typowner
    WHERE n.nspname IN ('auth','storage','supabase_functions') AND t.typtype IN ('d','e','r')
  ) x),
  'columns',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.attnum),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname table_name,a.attnum,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) data_type,a.attnotnull,
      pg_catalog.pg_get_expr(d.adbin,d.adrelid) default_expr,a.attidentity,a.attgenerated
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname IN ('auth','storage','supabase_functions') AND a.attnum>0 AND NOT a.attisdropped
  ) x),
  'constraints',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.constraint_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,coalesce(rel.relname,'') table_name,c.conname constraint_name,c.contype,pg_catalog.pg_get_constraintdef(c.oid,true) definition
    FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace LEFT JOIN pg_catalog.pg_class rel ON rel.oid=c.conrelid
    WHERE n.nspname IN ('auth','storage','supabase_functions')
  ) x),
  'indexes',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schemaname COLLATE "C",x.indexname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT schemaname,tablename,indexname,indexdef FROM pg_catalog.pg_indexes WHERE schemaname IN ('auth','storage','supabase_functions')
  ) x),
  'functions',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.function_name COLLATE "C",x.identity_arguments COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,p.proname function_name,pg_catalog.pg_get_function_identity_arguments(p.oid) identity_arguments,
      pg_catalog.pg_get_functiondef(p.oid) definition,r.rolname owner,p.provolatile,p.proparallel,p.proleakproof,p.prosecdef,p.proconfig
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
    WHERE n.nspname IN ('auth','storage','supabase_functions')
  ) x),
  'function_acls',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.function_name COLLATE "C",x.identity_arguments COLLATE "C",x.grantee COLLATE "C",x.privilege_type COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,p.proname function_name,pg_catalog.pg_get_function_identity_arguments(p.oid) identity_arguments,
      coalesce(grantee.rolname,'PUBLIC') grantee,coalesce(grantor.rolname,'PUBLIC') grantor,a.privilege_type,a.is_grantable
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid=a.grantee LEFT JOIN pg_catalog.pg_roles grantor ON grantor.oid=a.grantor
    WHERE n.nspname IN ('auth','storage','supabase_functions') AND coalesce(grantee.rolname,'PUBLIC')<>'scope_authorizer'
  ) x),
  'triggers',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schema_name COLLATE "C",x.table_name COLLATE "C",x.trigger_name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT n.nspname schema_name,c.relname table_name,t.tgname trigger_name,pg_catalog.pg_get_triggerdef(t.oid,true) definition,t.tgenabled
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname IN ('auth','storage','supabase_functions') AND t.tgname<>'on_auth_user_created'
  ) x),
  'policies',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.schemaname COLLATE "C",x.tablename COLLATE "C",x.policyname COLLATE "C"),'[]'::jsonb)
    FROM pg_catalog.pg_policies x WHERE x.schemaname IN ('auth','storage','supabase_functions') AND x.policyname NOT IN (
      'members can upload invoice images','members can read invoice images','members can upload wine images','members can update wine images','members can delete wine images')),
  'default_acls',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.owner COLLATE "C",x.schema_name COLLATE "C",x.object_type COLLATE "C",x.grantee COLLATE "C",x.privilege_type COLLATE "C"),'[]'::jsonb) FROM (
    SELECT owner.rolname owner,coalesce(n.nspname,'') schema_name,d.defaclobjtype object_type,coalesce(grantee.rolname,'PUBLIC') grantee,
      coalesce(grantor.rolname,'PUBLIC') grantor,a.privilege_type,a.is_grantable
    FROM pg_catalog.pg_default_acl d JOIN pg_catalog.pg_roles owner ON owner.oid=d.defaclrole LEFT JOIN pg_catalog.pg_namespace n ON n.oid=d.defaclnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid=a.grantee LEFT JOIN pg_catalog.pg_roles grantor ON grantor.oid=a.grantor
    WHERE owner.rolname<>'scope_authorizer' AND coalesce(grantee.rolname,'PUBLIC')<>'scope_authorizer'
      AND coalesce(n.nspname,'') NOT IN ('public','scope_internal','stock_internal')
  ) x),
  'auth_migrations',(SELECT coalesce(jsonb_agg((to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at') ORDER BY (to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at')::text COLLATE "C"),'[]'::jsonb) FROM auth.schema_migrations x),
  'storage_migrations',(SELECT coalesce(jsonb_agg((to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at') ORDER BY (to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at')::text COLLATE "C"),'[]'::jsonb) FROM storage.migrations x),
  'supabase_functions_migrations',(SELECT coalesce(jsonb_agg((to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at') ORDER BY (to_jsonb(x)-'inserted_at'-'executed_at'-'created_at'-'updated_at')::text COLLATE "C"),'[]'::jsonb) FROM supabase_functions.migrations x),
  'platform_cron',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.jobname COLLATE "C",x.schedule COLLATE "C",x.command COLLATE "C"),'[]'::jsonb) FROM (
    SELECT jobname,schedule,command,database,username,active FROM cron.job WHERE jobname<>'cleanup_scan_idempotency_hourly'
  ) x),
  'publications',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.pubname COLLATE "C"),'[]'::jsonb) FROM (
    SELECT p.pubname,r.rolname owner,p.puballtables,p.pubinsert,p.pubupdate,p.pubdelete,p.pubtruncate,p.pubviaroot
    FROM pg_catalog.pg_publication p JOIN pg_catalog.pg_roles r ON r.oid=p.pubowner
  ) x),
  'settings',jsonb_build_object('shared_preload_libraries',current_setting('shared_preload_libraries'),'cron_database_name',current_setting('cron.database_name',true))
)::text;"""

EMPTY_SOURCE_SQL = """SELECT jsonb_build_object(
  'auth_users',(SELECT count(*) FROM auth.users),
  'actors',(SELECT count(*) FROM public.actors),
  'tenants',(SELECT count(*) FROM public.tenants),
  'bucket_count',(SELECT count(*) FROM storage.buckets),
  'bucket_names',(SELECT jsonb_agg(id ORDER BY id COLLATE "C") FROM storage.buckets),
  'object_count',(SELECT count(*) FROM storage.objects),
  'descriptors',(SELECT count(*) FROM public.descriptors),
  'application_cron',(SELECT count(*) FROM cron.job WHERE jobname='cleanup_scan_idempotency_hourly'),
  'extensions',(SELECT jsonb_agg(extname ORDER BY extname COLLATE "C") FROM pg_catalog.pg_extension WHERE extname IN ('pg_cron','pg_trgm','unaccent')),
  'migration_count',(SELECT count(*) FROM supabase_migrations.schema_migrations)
)::text;"""

EXTENSION_ARTIFACT_SQL = """SELECT format(
  'CREATE EXTENSION IF NOT EXISTS %I WITH SCHEMA %I VERSION %L;',
  e.extname,n.nspname,e.extversion
)
FROM pg_catalog.pg_extension e
JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace
JOIN pg_catalog.pg_roles r ON r.oid=e.extowner
WHERE e.extname IN ('pg_cron','pg_trgm','unaccent') AND r.rolname='postgres'
ORDER BY e.extname COLLATE "C";"""

STORAGE_ROWS_SQL = """SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.bucket_id COLLATE "C",x.name COLLATE "C"),'[]'::jsonb)::text
FROM storage.objects x
WHERE (x.bucket_id,x.name) IN (
 ('invoice-images','c7000000-0000-4000-8000-000000000001/c7/invoice.jpg'),
 ('wine-images','c7000000-0000-4000-8000-000000000001/c7/wine.jpg')
);"""

RESTORE_COLLISION_SQL = """SELECT jsonb_build_object(
  'scope_authorizer_absent',NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='scope_authorizer'),
  'scope_internal_absent',pg_catalog.to_regnamespace('scope_internal') IS NULL,
  'stock_internal_absent',pg_catalog.to_regnamespace('stock_internal') IS NULL,
  'auth_selected_empty',NOT EXISTS(SELECT 1 FROM auth.users) AND NOT EXISTS(SELECT 1 FROM auth.identities),
  'storage_objects_empty',NOT EXISTS(SELECT 1 FROM storage.objects),
  'application_cron_absent',NOT EXISTS(SELECT 1 FROM cron.job WHERE jobname='cleanup_scan_idempotency_hourly'),
  'managed_trigger_absent',NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname='on_auth_user_created' AND NOT tgisinternal),
  'managed_policies_absent',NOT EXISTS(SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='storage' AND policyname IN (
    'members can upload invoice images','members can read invoice images','members can upload wine images','members can update wine images','members can delete wine images'))
)::text;"""

AUTH_SIDE_STATE_SQL = """SELECT jsonb_build_object(
  'sessions',(SELECT count(*) FROM auth.sessions),
  'refresh_tokens',(SELECT count(*) FROM auth.refresh_tokens),
  'mfa_factors',(SELECT count(*) FROM auth.mfa_factors),
  'mfa_challenges',(SELECT count(*) FROM auth.mfa_challenges),
  'sso_providers',(SELECT count(*) FROM auth.sso_providers),
  'sso_domains',(SELECT count(*) FROM auth.sso_domains),
  'one_time_tokens',(SELECT count(*) FROM auth.one_time_tokens)
)::text;"""

RESTORE_PLATFORM_PREFLIGHT_SQL = """SELECT jsonb_build_object(
  'public_exists',pg_catalog.to_regnamespace('public') IS NOT NULL,
  'table_defaults_revoked',NOT EXISTS(
    SELECT 1 FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
    JOIN pg_catalog.pg_roles grantee ON grantee.oid=a.grantee
    WHERE d.defaclobjtype='r' AND grantee.rolname IN ('anon','authenticated')
  ),
  'history_schema_exists',pg_catalog.to_regnamespace('supabase_migrations') IS NOT NULL,
  'history_exists',pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL,
  'history_columns',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',a.attname,'type',pg_catalog.format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull) ORDER BY a.attnum),'[]'::jsonb)
    FROM pg_catalog.pg_attribute a WHERE a.attrelid=pg_catalog.to_regclass('supabase_migrations.schema_migrations') AND a.attnum>0 AND NOT a.attisdropped),
  'extensions',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.name COLLATE "C"),'[]'::jsonb) FROM (
    SELECT wanted.name,e.extversion installed_version,n.nspname installed_schema,r.rolname installed_owner,e.extrelocatable installed_relocatable,
      (SELECT coalesce(jsonb_agg(v.version ORDER BY v.version COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_available_extension_versions v WHERE v.name=wanted.name) available_versions
    FROM (VALUES ('pg_cron'),('pg_trgm'),('unaccent')) wanted(name)
    LEFT JOIN pg_catalog.pg_extension e ON e.extname=wanted.name
    LEFT JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace
    LEFT JOIN pg_catalog.pg_roles r ON r.oid=e.extowner
  ) x),
  'application_objects',jsonb_build_object(
    'relations',(SELECT coalesce(jsonb_agg(jsonb_build_array(n.nspname,c.relname) ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','scope_internal','stock_internal')),
    'types',(SELECT coalesce(jsonb_agg(jsonb_build_array(n.nspname,t.typname) ORDER BY n.nspname COLLATE "C",t.typname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname IN ('public','scope_internal','stock_internal') AND t.typtype IN ('d','e','r')),
    'functions',(SELECT coalesce(jsonb_agg(jsonb_build_array(n.nspname,p.proname,pg_catalog.pg_get_function_identity_arguments(p.oid)) ORDER BY n.nspname COLLATE "C",p.proname COLLATE "C",pg_catalog.pg_get_function_identity_arguments(p.oid) COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','scope_internal','stock_internal')),
    'triggers',(SELECT coalesce(jsonb_agg(jsonb_build_array(n.nspname,c.relname,t.tgname) ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C",t.tgname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('public','scope_internal','stock_internal')),
    'policies',(SELECT coalesce(jsonb_agg(jsonb_build_array(schemaname,tablename,policyname) ORDER BY schemaname COLLATE "C",tablename COLLATE "C",policyname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_policies WHERE schemaname IN ('public','scope_internal','stock_internal')),
    'constraints',(SELECT coalesce(jsonb_agg(jsonb_build_array(n.nspname,coalesce(rel.relname,''),c.conname) ORDER BY n.nspname COLLATE "C",coalesce(rel.relname,'') COLLATE "C",c.conname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace LEFT JOIN pg_catalog.pg_class rel ON rel.oid=c.conrelid WHERE n.nspname IN ('public','scope_internal','stock_internal')),
    'indexes',(SELECT coalesce(jsonb_agg(jsonb_build_array(schemaname,indexname) ORDER BY schemaname COLLATE "C",indexname COLLATE "C"),'[]'::jsonb) FROM pg_catalog.pg_indexes WHERE schemaname IN ('public','scope_internal','stock_internal'))
  )
)::text;"""


def candidate_env_argv(*argv: str) -> list[str]:
    return [base.BASH_PATH, str(CANDIDATE_ENV_PATH), *argv]


def validate_controller_environment(environment: dict[str, str]) -> None:
    base.assert_clean_environment(environment)
    if environment.get("PATH") != CONTROLLER_PATH_VALUE:
        raise C7Error("ENVIRONMENT_PATH_INVALID")


def stop_argv(project: str, workdir: Path) -> list[str]:
    if (project, workdir) not in ((SOURCE_PROJECT, SOURCE_WORKDIR), (RESTORE_PROJECT, RESTORE_WORKDIR)):
        raise C7Error("STOP_TARGET_INVALID")
    argv = candidate_env_argv(SUPABASE_PATH, "stop", "--workdir", str(workdir), "--project-id", project)
    if "--no-backup" in argv or "--all" in argv:
        raise C7Error("DESTRUCTIVE_STOP_INVALID")
    return argv


def dump_argv_for(name: str, destination: Path, workdir: Path) -> list[str]:
    path = destination / name
    prefix = [SUPABASE_PATH, "db", "dump", "--local", "--workdir", str(workdir), "--file", str(path)]
    suffixes = {
        "01-roles.sql": ["--role-only"],
        "03-application-schema.sql": ["--schema", "public,scope_internal,stock_internal"],
        "04-auth-data.sql": ["--data-only", "--use-copy", "--schema", "auth"],
        "05-application-data.sql": ["--data-only", "--use-copy", "--schema", "public,scope_internal,stock_internal"],
        "06-storage-data.sql": ["--data-only", "--use-copy", "--schema", "storage", "--exclude", "storage.buckets_vectors", "--exclude", "storage.vector_indexes"],
        "08-application-history-data.sql": ["--data-only", "--use-copy", "--schema", "supabase_migrations", "--exclude", "supabase_migrations.seed_files"],
    }
    expected_directory = "backup" if workdir == SOURCE_WORKDIR else "redump" if workdir == RESTORE_WORKDIR else None
    if name not in suffixes or expected_directory is None or destination.name != expected_directory or destination.parent.name != "private":
        raise C7Error("DUMP_TARGET_INVALID")
    return candidate_env_argv(*prefix, *suffixes[name])


def dump_argv(name: str, backup_dir: Path) -> list[str]:
    return dump_argv_for(name, backup_dir, SOURCE_WORKDIR)


def redump_argv(name: str, redump_dir: Path) -> list[str]:
    return dump_argv_for(name, redump_dir, RESTORE_WORKDIR)


def restore_materialize_argv(admission: dict[str, Any]) -> list[str]:
    return candidate_env_argv(
        admission["tools"]["node"]["path"], str(RESTORE_PROFILE_PATH), "materialize",
        "--profile", RESTORE_PROFILE, "--supabase-version", "2.109.1", "--workdir", str(RESTORE_WORKDIR),
    )


def restore_start_argv() -> list[str]:
    return candidate_env_argv(
        SUPABASE_PATH, "start", "--debug", "--workdir", str(RESTORE_WORKDIR),
        "--network-id", RESTORE_NETWORK, "--exclude", ",".join(EXCLUSIONS),
    )


def restore_status_argv() -> list[str]:
    return candidate_env_argv(SUPABASE_PATH, "status", "--workdir", str(RESTORE_WORKDIR), "--output", "json")


def pg_dump_version_argv(admission: dict[str, Any]) -> list[str]:
    return [
        admission["tools"]["docker"]["path"], "run", "--rm", "--name", "terroir-c7-pg-dump-version",
        DATABASE_IMAGE, "pg_dump", "--version",
    ]


def validate_pg_dump_version(raw: bytes) -> str:
    try:
        value = raw.decode("utf-8", "strict").strip()
    except UnicodeDecodeError as error:
        raise C7Error("PG_DUMP_VERSION_INVALID") from error
    if re.fullmatch(r"pg_dump \(PostgreSQL\) 17(?:\.[0-9]+)+(?: \([^\r\n]+\))?", value) is None:
        raise C7Error("PG_DUMP_VERSION_INVALID")
    return value


def validate_transient_capacity(value: dict[str, Any], admission: dict[str, Any]) -> None:
    running = value.get("running_containers")
    maximum = admission["capacity"]["max_running_containers"]
    if isinstance(running, bool) or not isinstance(running, int) or running + 1 > maximum:
        raise C7Error("TRANSIENT_CAPACITY_INSUFFICIENT")


def psql17_argv(admission: dict[str, Any], project: str, service_file: Path, pgpass_file: Path, files: Iterable[str] = (), command: str | None = None, label: str = "query") -> list[str]:
    if project not in (SOURCE_PROJECT, RESTORE_PROJECT) or not re.fullmatch(r"[a-z0-9-]+", label):
        raise C7Error("PSQL_TARGET_INVALID")
    network = SOURCE_NETWORK if project == SOURCE_PROJECT else RESTORE_NETWORK
    service = "terroir_c7_source" if project == SOURCE_PROJECT else "terroir_c7_restore"
    argv = [
        admission["tools"]["docker"]["path"], "run", "--rm", "--name", f"terroir-c7-{label}",
        "--network", network,
        "--mount", f"type=bind,src={service_file},dst=/run/c7/pg_service.conf,readonly",
        "--mount", f"type=bind,src={pgpass_file},dst=/run/c7/pgpass,readonly",
        "--env", "PGSERVICEFILE=/run/c7/pg_service.conf", "--env", "PGPASSFILE=/run/c7/pgpass",
        DATABASE_IMAGE, "psql", "-X", "--tuples-only", "--no-align", "--quiet", "--set", "ON_ERROR_STOP=1", "--dbname", f"service={service}_container",
    ]
    if command is not None:
        argv.extend(("--command", command))
    for file in files:
        if not re.fullmatch(r"(?:0[1-9]|10)-[a-z-]+\.sql", file):
            raise C7Error("RESTORE_FILE_INVALID")
        argv.extend(("--file", f"/backup/{file}"))
    return argv


def restore_psql17_argv(admission: dict[str, Any], service_file: Path, pgpass_file: Path, backup_dir: Path) -> list[str]:
    argv = psql17_argv(admission, RESTORE_PROJECT, service_file, pgpass_file, label="restore-import")
    mount = f"type=bind,src={backup_dir},dst=/backup,readonly"
    argv[argv.index(DATABASE_IMAGE):argv.index(DATABASE_IMAGE)] = ["--mount", mount]
    psql_index = argv.index("psql")
    argv.insert(psql_index + 2, "--single-transaction")
    argv.extend(("--file", f"/backup/{ARTIFACT_NAMES[0]}"))
    argv.extend(("--command", TEMP_SCOPE_MEMBERSHIP_SQL))
    for name in ARTIFACT_NAMES[1:]:
        argv.extend(("--file", f"/backup/{name}"))
    argv.extend(("--command", FINAL_SCOPE_MEMBERSHIP_SQL))
    return argv


def write_private(path: Path, data: bytes) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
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
    directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)


def write_fixed_sql_artifacts(backup_dir: Path, extension_sql: bytes) -> None:
    extension_lines = [line for line in extension_sql.decode("utf-8", "strict").splitlines() if line]
    if len(extension_lines) != 3 or [line.split()[5] for line in extension_lines] != ["pg_cron", "pg_trgm", "unaccent"] or any(not line.endswith(";") for line in extension_lines):
        raise C7Error("EXTENSION_ARTIFACT_INVALID")
    for name, data in (
        ("02-application-extensions.sql", extension_sql),
        ("07-history-bootstrap.sql", HISTORY_BOOTSTRAP_SQL.encode()),
        ("09-managed-overlays.sql", MANAGED_OVERLAYS_SQL.encode()),
        ("10-application-cron.sql", APPLICATION_CRON_SQL.encode()),
    ):
        write_private(backup_dir / name, data)


COPY_RE = re.compile(r"^COPY\s+((?:\"(?:[^\"]|\"\")+\"|[a-zA-Z_][a-zA-Z0-9_$]*)\.(?:\"(?:[^\"]|\"\")+\"|[a-zA-Z_][a-zA-Z0-9_$]*))\s+", re.MULTILINE)
SETVAL_RE = re.compile(r"^SELECT\s+(?:pg_catalog\.)?setval\('((?:[^']|'')+)'", re.MULTILINE | re.IGNORECASE)


def normalize_relation(value: str) -> str:
    return ".".join(part[1:-1].replace('""', '"') if part.startswith('"') else part for part in value.split("."))


def copy_targets(raw: bytes) -> set[str]:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise C7Error("DUMP_SQL_INVALID") from error
    return {normalize_relation(match.group(1)) for match in COPY_RE.finditer(text)}


def setval_targets(raw: bytes) -> set[str]:
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise C7Error("DUMP_SQL_INVALID") from error
    return {normalize_relation(match.group(1).replace("''", "'").replace('"', "")) for match in SETVAL_RE.finditer(text)}


def validate_dump_coverage(backup_dir: Path, selected_tables: set[str], selected_sequences: set[str] | None = None) -> list[dict[str, Any]]:
    inventory: list[dict[str, Any]] = []
    if {path.name for path in backup_dir.iterdir()} != set(ARTIFACT_NAMES):
        raise C7Error("BACKUP_ARTIFACT_SET_INVALID")
    by_schema = {
        schema: {name for name in selected_tables if name.startswith(f"{schema}.")}
        for schemas in DATA_SCHEMAS.values() for schema in schemas
    }
    expected = {
        "04-auth-data.sql": by_schema["auth"],
        "05-application-data.sql": by_schema["public"] | by_schema["scope_internal"] | by_schema["stock_internal"],
        "06-storage-data.sql": by_schema["storage"],
        "08-application-history-data.sql": {"supabase_migrations.schema_migrations"},
    }
    expected_sequences = selected_sequences or set()
    for name in ARTIFACT_NAMES:
        path = backup_dir / name
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o777 != 0o600 or info.st_uid != os.geteuid() or info.st_size == 0:
            raise C7Error("BACKUP_ARTIFACT_INVALID")
        raw = base.read_regular_bytes(path, "BACKUP_ARTIFACT_INVALID")
        if name in expected and copy_targets(raw) != expected[name]:
            raise C7Error("DUMP_COVERAGE_INVALID")
        if name in expected:
            allowed_schemas = set(DATA_SCHEMAS[name])
            sequence_targets = setval_targets(raw)
            if any(target.split(".", 1)[0] not in allowed_schemas for target in sequence_targets):
                raise C7Error("DUMP_SEQUENCE_COVERAGE_INVALID")
            expected_for_artifact = {target for target in expected_sequences if target.split(".", 1)[0] in allowed_schemas}
            if sequence_targets != expected_for_artifact:
                raise C7Error("DUMP_SEQUENCE_COVERAGE_INVALID")
            text = raw.decode("utf-8", "strict")
            if re.search(r"^(?:CREATE|DROP|TRUNCATE|DELETE|UPDATE|INSERT|ALTER)\b", text, re.MULTILINE | re.IGNORECASE):
                raise C7Error("DUMP_DATA_STATEMENT_INVALID")
        inventory.append({"bytes": len(raw), "name": name, "sha256": base.sha256_bytes(raw)})
    for name, expected_raw in (
        ("07-history-bootstrap.sql", HISTORY_BOOTSTRAP_SQL.encode()),
        ("09-managed-overlays.sql", MANAGED_OVERLAYS_SQL.encode()),
        ("10-application-cron.sql", APPLICATION_CRON_SQL.encode()),
    ):
        if (backup_dir / name).read_bytes() != expected_raw:
            raise C7Error("FIXED_ARTIFACT_CHANGED")
    extension_lines = [line for line in (backup_dir / "02-application-extensions.sql").read_text("utf-8").splitlines() if line]
    if len(extension_lines) != 3 or [line.split()[5] for line in extension_lines] != ["pg_cron", "pg_trgm", "unaccent"]:
        raise C7Error("EXTENSION_ARTIFACT_INVALID")
    if not {"auth.users", "auth.identities"}.issubset(expected["04-auth-data.sql"]):
        raise C7Error("AUTH_DUMP_COVERAGE_INVALID")
    if not {"storage.buckets", "storage.objects"}.issubset(expected["06-storage-data.sql"]):
        raise C7Error("STORAGE_DUMP_COVERAGE_INVALID")
    roles = (backup_dir / "01-roles.sql").read_text("utf-8")
    created_roles = re.findall(r"\bCREATE\s+ROLE\s+\"?([a-zA-Z_][a-zA-Z0-9_$]*)\"?", roles, re.IGNORECASE)
    altered_roles = re.findall(r"\bALTER\s+ROLE\s+\"?([a-zA-Z_][a-zA-Z0-9_$]*)\"?", roles, re.IGNORECASE)
    bare_create = re.findall(r"^\s*CREATE\s+ROLE\s+\"?scope_authorizer\"?\s*;\s*$", roles, re.MULTILINE | re.IGNORECASE)
    # CLI 2.109.1 removes NOSUPERUSER and NOREPLICATION. The source and final
    # catalogs, rather than these omitted tokens, prove both attributes false.
    flags = {"NOCREATEDB", "NOCREATEROLE", "NOINHERIT", "NOLOGIN", "BYPASSRLS"}
    if (
        created_roles != ["scope_authorizer"]
        or altered_roles != ["scope_authorizer"]
        or len(bare_create) != 1
        or not all(re.search(rf"(?<![A-Z]){flag}(?![A-Z])", roles, re.IGNORECASE) for flag in flags)
        or re.search(r"PASSWORD|VALID\s+UNTIL|CONNECTION\s+LIMIT|\b(?:SUPERUSER|CREATEDB|CREATEROLE|INHERIT|LOGIN|REPLICATION|NOBYPASSRLS)\b", roles, re.IGNORECASE)
        or re.search(r"\bALTER\s+ROLE\b[^;]*\b(?:SET|RESET)\b", roles, re.IGNORECASE | re.DOTALL)
        or re.search(r"^\s*(?:GRANT|REVOKE)\s+", roles, re.MULTILINE | re.IGNORECASE)
    ):
        raise C7Error("ROLE_DUMP_COVERAGE_INVALID")
    schema = (backup_dir / "03-application-schema.sql").read_text("utf-8")
    if re.search(r"CREATE\s+(?:SCHEMA|TABLE|TYPE|SEQUENCE).*\b(?:auth|storage|cron|extensions)\b", schema, re.IGNORECASE) or re.search(r"\bDROP\b|EVENT TRIGGER", schema, re.IGNORECASE):
        raise C7Error("SCHEMA_DUMP_COVERAGE_INVALID")
    return inventory


def validate_artifact_rebind(
    backup_dir: Path,
    selected_tables: set[str],
    selected_sequences: set[str],
    expected_inventory: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    current = validate_dump_coverage(backup_dir, selected_tables, selected_sequences)
    if current != expected_inventory:
        raise C7Error("BACKUP_ARTIFACT_REBIND_FAILED")
    return current


def go_trim_space(value: str) -> str:
    # unicode.IsSpace as used by Go strings.TrimSpace. Python str.strip also
    # removes four C0 separators that Go deliberately does not.
    whitespace = "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
    return value.strip(whitespace)


def split_cli_migration_statements(raw: bytes) -> list[str]:
    """Project pinned CLI 2.109.1 statements for the fixed C7 manifest.

    Independent pinned-state transcription matches all 125 manifest files. This
    intentionally remains a corpus-only projection: unsupported BEGIN ATOMIC
    bodies and backslash-escaped quotes fail closed. The actual source and target
    migration rows remain the runtime authority.
    """
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise C7Error("MIGRATION_MANIFEST_INVALID") from error
    if re.search(r"\bBEGIN\s+ATOMIC\b", text, re.IGNORECASE) or re.search(r"\\[\"']", text):
        raise C7Error("MIGRATION_MANIFEST_INVALID")

    statements: list[str] = []
    start = 0
    index = 0
    state = "ready"
    dollar_tag = ""
    block_depth = 0
    while index < len(text):
        character = text[index]
        following = text[index + 1] if index + 1 < len(text) else ""
        if state == "ready":
            if character == "-" and following == "-":
                state = "line_comment"
                index += 2
                continue
            if character == "/" and following == "*":
                state = "block_comment"
                block_depth = 1
                index += 2
                continue
            if character in ("'", '"'):
                state = "single_quote" if character == "'" else "double_quote"
                index += 1
                continue
            if character == "$":
                matched = re.match(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$", text[index:])
                if matched is not None:
                    dollar_tag = matched.group(0)
                    state = "dollar_quote"
                    index += len(dollar_tag)
                    continue
            if character == ";":
                statement = go_trim_space(text[start:index + 1].rstrip(";"))
                if statement:
                    statements.append(statement)
                start = index + 1
            index += 1
            continue
        if state == "line_comment":
            if character == "\n":
                state = "ready"
            index += 1
            continue
        if state == "block_comment":
            if character == "/" and following == "*":
                block_depth += 1
                index += 2
                continue
            if character == "*" and following == "/":
                block_depth -= 1
                index += 2
                if block_depth == 0:
                    state = "ready"
                continue
            index += 1
            continue
        if state in ("single_quote", "double_quote"):
            quote = "'" if state == "single_quote" else '"'
            if character == "\\":
                index += 2
                continue
            if character == quote:
                if following == quote:
                    index += 2
                    continue
                state = "ready"
            index += 1
            continue
        if state == "dollar_quote":
            if text.startswith(dollar_tag, index):
                index += len(dollar_tag)
                state = "ready"
                dollar_tag = ""
            else:
                index += 1
            continue
        raise C7Error("MIGRATION_MANIFEST_INVALID")

    if state not in ("ready", "line_comment"):
        raise C7Error("MIGRATION_MANIFEST_INVALID")
    statement = go_trim_space(text[start:].rstrip(";"))
    if statement:
        statements.append(statement)
    return statements


def expected_migration_history() -> list[dict[str, Any]]:
    manifest = parse_json(
        exact_file(MIGRATION_MANIFEST_PATH, MIGRATION_MANIFEST_SHA256, "MIGRATION_MANIFEST_INVALID"),
        "MIGRATION_MANIFEST_INVALID",
    )
    try:
        files = manifest["files"]
        source_directory = manifest["migration_source_directory"]
    except (KeyError, TypeError) as error:
        raise C7Error("MIGRATION_MANIFEST_INVALID") from error
    if source_directory != "supabase/migrations" or not isinstance(files, list) or len(files) != MIGRATION_COUNT:
        raise C7Error("MIGRATION_MANIFEST_INVALID")
    rows = []
    for item in files:
        if not isinstance(item, dict) or set(item) != {"bytes", "path", "sha256"}:
            raise C7Error("MIGRATION_MANIFEST_INVALID")
        relative = item["path"]
        match = re.fullmatch(r"([0-9]+)_(.*)\.sql", relative) if isinstance(relative, str) else None
        if (
            match is None
            or Path(relative).name != relative
            or isinstance(item["bytes"], bool)
            or not isinstance(item["bytes"], int)
        ):
            raise C7Error("MIGRATION_MANIFEST_INVALID")
        digest = exact_hash(item["sha256"], "MIGRATION_MANIFEST_INVALID")
        raw = exact_file(REPO_ROOT / source_directory / relative, digest, "MIGRATION_MANIFEST_INVALID")
        if len(raw) != item["bytes"]:
            raise C7Error("MIGRATION_MANIFEST_INVALID")
        rows.append({
            "version": match.group(1),
            "name": match.group(2),
            "statements": split_cli_migration_statements(raw),
        })
    versions = [row["version"] for row in rows]
    if versions != base.expected_migration_versions():
        raise C7Error("MIGRATION_MANIFEST_INVALID")
    return rows


def validate_migration_history(value: Any) -> list[dict[str, Any]]:
    expected = expected_migration_history()
    if value != expected:
        raise C7Error("MIGRATION_HISTORY_CHANGED")
    return expected


def validate_catalog_migration_history(catalog: dict[str, Any]) -> None:
    rows = catalog.get("migration_history")
    if not isinstance(rows, list):
        raise C7Error("MIGRATION_HISTORY_CHANGED")
    validate_migration_history(rows)


def validate_session_gate(raw: bytes, source: dict[str, Any] | None = None) -> dict[str, Any]:
    value = parse_json(raw.strip(), "SESSION_GATE_INVALID")
    if not isinstance(value, dict):
        raise C7Error("SESSION_GATE_INVALID")
    grantor = value.get("bootstrap_grantor")
    if (
        set(value) != {
            "bootstrap_grantor", "createrole_self_grant", "current_user", "jwt_absent",
            "postgres_executor", "row_security", "server_version_ok",
            "session_replication_role", "session_user", "transaction_isolation",
        }
        or value.get("server_version_ok") is not True
        or value.get("session_user") != "postgres"
        or value.get("current_user") != "postgres"
        or value.get("postgres_executor") != {
            "rolsuper": False,
            "rolcreaterole": True,
            "rolcanlogin": True,
            "rolbypassrls": True,
        }
        or not isinstance(grantor, dict)
        or set(grantor) != {"oid", "rolname", "rolsuper"}
        or grantor.get("oid") != 10
        or grantor.get("rolsuper") is not True
        or not isinstance(grantor.get("rolname"), str)
        or re.fullmatch(r"[a-z_][a-z0-9_$]*", grantor["rolname"]) is None
        or grantor["rolname"] == "postgres"
        or value.get("createrole_self_grant") != ""
        or value.get("transaction_isolation") != "read committed"
        or value.get("session_replication_role") != "origin"
        or value.get("row_security") != "on"
        or value.get("jwt_absent") is not True
        or (source is not None and value != source)
    ):
        raise C7Error("SESSION_GATE_INVALID")
    return value


def validate_application_role(catalog: dict[str, Any], bootstrap_grantor: dict[str, Any] | None = None) -> None:
    expected = {
        "rolname": "scope_authorizer",
        "rolsuper": False,
        "rolinherit": False,
        "rolcreaterole": False,
        "rolcreatedb": False,
        "rolcanlogin": False,
        "rolreplication": False,
        "rolbypassrls": True,
        "rolconnlimit": -1,
        "rolvaliduntil": None,
        "rolconfig": None,
    }
    matching = [item for item in catalog.get("roles", []) if isinstance(item, dict) and item.get("rolname") == "scope_authorizer"]
    memberships = catalog.get("memberships")
    scope_memberships = [
        item for item in memberships if isinstance(item, dict) and (
            item.get("role_name") == "scope_authorizer" or item.get("member_name") == "scope_authorizer"
        )
    ] if isinstance(memberships, list) else []
    grantor = scope_memberships[0].get("grantor_name") if len(scope_memberships) == 1 else None
    grantor_roles = [item for item in catalog.get("roles", []) if isinstance(item, dict) and item.get("rolname") == grantor]
    if (
        matching != [expected]
        or len(scope_memberships) != 1
        or scope_memberships[0] != {
            "role_name": "scope_authorizer",
            "member_name": "postgres",
            "grantor_name": grantor,
            "grantor_oid": 10,
            "admin_option": True,
            "inherit_option": False,
            "set_option": False,
        }
        or grantor == "postgres"
        or len(grantor_roles) != 1
        or grantor_roles[0].get("rolsuper") is not True
        or (
            bootstrap_grantor is not None
            and bootstrap_grantor != {"oid": 10, "rolname": grantor, "rolsuper": True}
        )
    ):
        raise C7Error("APPLICATION_ROLE_STATE_INVALID")


def validate_fixture_output(raw: bytes) -> dict[str, Any]:
    try:
        lines = [line.strip() for line in raw.decode("utf-8", "strict").splitlines() if line.strip()]
    except UnicodeDecodeError as error:
        raise C7Error("FIXTURE_OUTPUT_INVALID") from error
    result_lines = [line.removeprefix("C7_RESULT=") for line in lines if line.startswith("C7_RESULT=")]
    if len(result_lines) != 1 or any("ERROR" in line or "WARNING" in line for line in lines):
        raise C7Error("FIXTURE_OUTPUT_INVALID")
    value = parse_json(result_lines[0].encode(), "FIXTURE_OUTPUT_INVALID")
    if not isinstance(value, dict) or value.get("ledger_sha256") is None or value.get("counts") is None:
        raise C7Error("FIXTURE_OUTPUT_INVALID")
    return value


def service_bytes(project: str, password: bytearray) -> tuple[bytearray, bytearray]:
    if project not in (SOURCE_PROJECT, RESTORE_PROJECT):
        raise C7Error("SERVICE_TARGET_INVALID")
    host = f"supabase_db_{project}"
    service = "terroir_c7_source" if project == SOURCE_PROJECT else "terroir_c7_restore"
    config = bytearray(
        f"[{service}]\nhost=127.0.0.1\nport=58422\ndbname=postgres\nuser=postgres\nsslmode=disable\n"
        f"[{service}_container]\nhost={host}\nport=5432\ndbname=postgres\nuser=postgres\nsslmode=disable\n".encode()
    )
    pgpass = bytearray(b"127.0.0.1:58422:postgres:postgres:")
    pgpass.extend(password)
    pgpass.extend(b"\n")
    pgpass.extend(f"{host}:5432:postgres:postgres:".encode())
    pgpass.extend(password)
    pgpass.extend(b"\n")
    return config, pgpass


def status_credentials(raw: bytes) -> tuple[bytearray, bytearray]:
    status = parse_json(raw, "STATUS_CREDENTIAL_INVALID")
    if not isinstance(status, dict) or status.get("API_URL") != API_URL:
        raise C7Error("STATUS_CREDENTIAL_INVALID")
    key = status.get("SERVICE_ROLE_KEY")
    db_url = status.get("DB_URL")
    if not isinstance(key, str) or len(key) < 32 or re.search(r"\s", key) or not isinstance(db_url, str):
        raise C7Error("STATUS_CREDENTIAL_INVALID")
    parsed = tap.urlparse(db_url)
    if (
        parsed.scheme not in ("postgres", "postgresql")
        or parsed.hostname != "127.0.0.1"
        or parsed.port != 58422
        or tap.unquote(parsed.username or "") != "postgres"
        or parsed.path != "/postgres"
        or parsed.query
        or parsed.fragment
        or parsed.password is None
    ):
        raise C7Error("STATUS_CREDENTIAL_INVALID")
    return bytearray(key.encode()), bytearray(tap.unquote(parsed.password).encode())


def clear_secret(value: bytearray | None) -> None:
    if value is not None:
        for index in range(len(value)):
            value[index] = 0


def object_source_bytes(spec: dict[str, Any]) -> bytes:
    path = spec["source"]
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != spec["size"] or path.resolve(strict=True) != path:
        raise C7Error("OBJECT_SOURCE_INVALID")
    raw = base.read_regular_bytes(path, "OBJECT_SOURCE_INVALID")
    if base.sha256_bytes(raw) != spec["sha256"] or raw[:2] != b"\xff\xd8" or raw[-2:] != b"\xff\xd9":
        raise C7Error("OBJECT_SOURCE_INVALID")
    return raw


class RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request: Any, file_pointer: Any, code: int, message: str, headers: Any, new_url: str) -> None:
        return None


LOCAL_HTTP_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), RejectRedirects())


def local_http_open(request: urllib.request.Request, *, timeout: int) -> Any:
    return LOCAL_HTTP_OPENER.open(request, timeout=timeout)


def storage_upsert(api_url: str, service_key: bytearray, spec: dict[str, Any], opener: Any = local_http_open) -> dict[str, Any]:
    if api_url != API_URL:
        raise C7Error("STORAGE_TARGET_INVALID")
    raw = object_source_bytes(spec)
    encoded_path = "/".join(urllib.parse.quote(part, safe="") for part in spec["path"].split("/"))
    url = f"{api_url}/storage/v1/object/{urllib.parse.quote(spec['bucket'], safe='')}/{encoded_path}"
    key = service_key.decode("ascii", "strict")
    request = urllib.request.Request(
        url,
        data=raw,
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "apikey": key,
            "cache-control": "max-age=3600",
            "content-type": "image/jpeg",
            "x-upsert": "true",
        },
    )
    try:
        with opener(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            response_raw = response.read(64 * 1024 + 1)
            if response.status not in (200, 201) or len(response_raw) > 64 * 1024:
                raise C7Error("STORAGE_UPSERT_FAILED")
    except (OSError, urllib.error.URLError, ValueError) as error:
        raise C7Error("STORAGE_UPSERT_FAILED") from error
    return {key: spec[key] for key in ("bucket", "path", "sha256", "size")}


def auth_session(api_url: str, service_key: bytearray, email: str, password: str, expected_user_id: str, opener: Any = local_http_open) -> str:
    if api_url != API_URL or re.fullmatch(r"[0-9a-f-]{36}", expected_user_id) is None:
        raise C7Error("AUTH_SESSION_TARGET_INVALID")
    key = service_key.decode("ascii", "strict")
    body = json.dumps({"email": email, "password": password}, separators=(",", ":")).encode()
    request = urllib.request.Request(
        f"{api_url}/auth/v1/token?grant_type=password",
        data=body,
        method="POST",
        headers={"Authorization": f"Bearer {key}", "apikey": key, "content-type": "application/json"},
    )
    try:
        with opener(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            raw = response.read(128 * 1024 + 1)
            if response.status != 200 or len(raw) > 128 * 1024:
                raise C7Error("AUTH_SESSION_FAILED")
    except (OSError, urllib.error.URLError, ValueError) as error:
        raise C7Error("AUTH_SESSION_FAILED") from error
    value = parse_json(raw, "AUTH_SESSION_FAILED")
    user = value.get("user") if isinstance(value, dict) else None
    if not isinstance(value, dict) or not isinstance(user, dict) or user.get("id") != expected_user_id or not isinstance(value.get("access_token"), str):
        raise C7Error("AUTH_SESSION_FAILED")
    return expected_user_id


def stable_storage_projection(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    stable_keys = (
        "bucket_id", "name", "owner", "owner_id", "user_metadata",
    )
    result = []
    for row in rows:
        if not isinstance(row, dict):
            raise C7Error("STORAGE_PROJECTION_INVALID")
        metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
        result.append({
            **{key: row.get(key) for key in stable_keys},
            "cache_control": metadata.get("cacheControl"),
            "content_type": metadata.get("mimetype"),
            "etag": metadata.get("eTag"),
            "size": metadata.get("size"),
        })
    return sorted(result, key=lambda item: (str(item["bucket_id"]), str(item["name"])))


def validate_storage_delta(source_rows: list[dict[str, Any]], restored_before: list[dict[str, Any]], restored_after: list[dict[str, Any]]) -> dict[str, Any]:
    if source_rows != restored_before:
        raise C7Error("STORAGE_PRE_UPSERT_MISMATCH")
    if stable_storage_projection(source_rows) != stable_storage_projection(restored_after):
        raise C7Error("STORAGE_STABLE_FIELDS_MISMATCH")
    allowed = {"version", "updated_at", "last_accessed_at", "metadata"}
    deltas = []
    for before, after in zip(restored_before, restored_after, strict=True):
        changed = sorted(key for key in set(before) | set(after) if before.get(key) != after.get(key))
        if any(key not in allowed for key in changed):
            raise C7Error("STORAGE_UNALLOWLISTED_DELTA")
        deltas.append({"bucket_id": before.get("bucket_id"), "name": before.get("name"), "changed_fields": changed})
    return {"rows": len(deltas), "delta_sha256": base.sha256_bytes(base.json_bytes(deltas))}


class C7Runtime:
    def __init__(self, admission: dict[str, Any], runner: base.CommandRunner):
        self.admission = admission
        self.runner = runner
        self.docker = admission["tools"]["docker"]["path"]
        self.failure_containment: dict[str, Any] | None = None

    def managed(self, label: str, argv: list[str], timeout: int = PHASE_TIMEOUT_SECONDS, *, check: bool = True) -> base.CommandResult:
        try:
            return tap.run_managed_command(self.admission, self.runner, label, argv, timeout, check=check)
        except tap.TapError as error:
            raise C7Error(error.code) from error

    def query_argv(self, project: str, service_file: Path, pgpass_file: Path, sql: str) -> list[str]:
        service = "terroir_c7_source" if project == SOURCE_PROJECT else "terroir_c7_restore"
        return [
            "/usr/bin/env", "-i", "LC_ALL=C", f"PGSERVICEFILE={service_file}", f"PGPASSFILE={pgpass_file}",
            str(HOST_PSQL_PATH), "-XAtq", "--set", "ON_ERROR_STOP=1", "--dbname", f"service={service}", "--command", sql,
        ]

    def query(self, project: str, service_file: Path, pgpass_file: Path, label: str, sql: str) -> bytes:
        return self.managed(label, self.query_argv(project, service_file, pgpass_file, sql), 180).stdout.strip()

    def platform_fixture(self, action: str, service_key: bytearray, passwords: dict[str, str] | None, source_receipt: dict[str, Any] | None) -> dict[str, Any]:
        if action not in ("source-create", "restore-verify"):
            raise C7Error("PLATFORM_FIXTURE_ACTION_INVALID")
        input_path = Path(self.admission["paths"]["private_dir"]) / f"platform-{action}-input.json"
        value = {
            "action": action,
            "passwords": passwords,
            "schema": "terroir-c7-platform-fixture-input-v1",
            "service_role_key": service_key.decode("ascii", "strict"),
            "source_receipt": source_receipt,
        }
        content = bytearray(base.json_bytes(value))
        identity = tap.write_secret_file(input_path, content)
        try:
            argv = [
                "/bin/bash", "--noprofile", "--norc", "-c", 'exec "$1" "$2" < "$3"', "c7-platform-fixture",
                self.admission["tools"]["node"]["path"], str(PLATFORM_FIXTURE_PATH), str(input_path),
            ]
            result = self.managed(f"platform-{action}", argv, 300)
        finally:
            tap.unlink_exact(input_path, identity, "PLATFORM_FIXTURE_INPUT_CLEANUP_FAILED")
        parsed = parse_json(result.stdout.strip(), "PLATFORM_FIXTURE_RESULT_INVALID")
        if not isinstance(parsed, dict) or parsed.get("schema") != "terroir-c7-platform-fixture-result-v1" or parsed.get("api_url") != API_URL:
            raise C7Error("PLATFORM_FIXTURE_RESULT_INVALID")
        return parsed

    def psql17_command(self, project: str, service_file: Path, pgpass_file: Path, label: str, sql: str) -> bytes:
        result = self.managed(label, psql17_argv(self.admission, project, service_file, pgpass_file, command=sql, label=label), 180)
        return result.stdout.strip()

    def fixture_sql(self, project: str, service_file: Path, pgpass_file: Path, users: list[dict[str, Any]], *, apply: bool) -> dict[str, Any]:
        user_by_role = {user["role"]: user["id"] for user in users}
        argv = psql17_argv(self.admission, project, service_file, pgpass_file, label=f"fixture-{'apply' if apply else 'verify'}")
        image_index = argv.index(DATABASE_IMAGE)
        argv[image_index:image_index] = ["--mount", f"type=bind,src={FIXTURE_SQL_PATH},dst=/run/c7/fixture.sql,readonly"]
        argv.extend((
            "--set", f"c7_apply={'on' if apply else 'off'}",
            "--set", f"c7_verify={'off' if apply else 'on'}",
            "--set", f"c7_actor_a_user_id={user_by_role['actor_a']}",
            "--set", f"c7_actor_b_user_id={user_by_role['actor_b']}",
            "--set", f"c7_actor_c_user_id={user_by_role['actor_c']}",
            "--file", "/run/c7/fixture.sql",
        ))
        result = self.managed(f"fixture-{'apply' if apply else 'verify'}", argv, 600)
        return validate_fixture_output(result.stdout)

    def collect_standard_evidence(self, project: str, service_file: Path, pgpass_file: Path, destination: Path, label: str) -> dict[str, Any]:
        service = "terroir_c7_source" if project == SOURCE_PROJECT else "terroir_c7_restore"
        argv = [
            "/usr/bin/env", "-i", "LC_ALL=C", f"PATH={HOST_PSQL_PATH.parent}:/usr/bin:/bin",
            f"PGSERVICEFILE={service_file}", f"PGPASSFILE={pgpass_file}", f"PGSERVICE={service}",
            f"BACKUP_EVIDENCE_FILE={destination}", self.admission["tools"]["node"]["path"], str(COLLECT_EVIDENCE_PATH),
        ]
        self.managed(label, argv, 600)
        raw = exact_file(destination, base.sha256_path(destination), "EVIDENCE_FILE_INVALID", 0o600)
        value = parse_json(raw, "EVIDENCE_FILE_INVALID")
        if not isinstance(value, dict) or value.get("format_version") != 1:
            raise C7Error("EVIDENCE_FILE_INVALID")
        return value

    def table_inventory(self, project: str, service_file: Path, pgpass_file: Path, label: str) -> list[dict[str, Any]]:
        value = parse_json(self.query(project, service_file, pgpass_file, label, TABLE_INVENTORY_SQL), "TABLE_INVENTORY_INVALID")
        if not isinstance(value, list):
            raise C7Error("TABLE_INVENTORY_INVALID")
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, dict) or set(item) != {"schema", "table", "row_estimate"}:
                raise C7Error("TABLE_INVENTORY_INVALID")
            key = f"{item['schema']}.{item['table']}"
            if key in seen or re.fullmatch(r"[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*", key) is None:
                raise C7Error("TABLE_INVENTORY_INVALID")
            seen.add(key)
        return value

    def platform_baseline(self, project: str, service_file: Path, pgpass_file: Path, label: str) -> dict[str, Any]:
        value = parse_json(self.query(project, service_file, pgpass_file, label, PLATFORM_BASELINE_SQL), "PLATFORM_BASELINE_INVALID")
        expected = {
            "auth_migrations", "columns", "constraints", "default_acls", "extensions", "function_acls",
            "functions", "indexes", "memberships", "platform_cron", "policies", "publications", "relations", "roles",
            "schema_acls", "schemas", "settings", "storage_migrations", "supabase_functions_migrations", "triggers", "types",
        }
        if not isinstance(value, dict) or set(value) != expected:
            raise C7Error("PLATFORM_BASELINE_INVALID")
        return value

    def all_table_hashes(self, project: str, service_file: Path, pgpass_file: Path, inventory: list[dict[str, Any]], label: str) -> list[dict[str, Any]]:
        hashes = []
        for index, item in enumerate(inventory):
            schema, table = item["schema"], item["table"]
            sql = f'COPY (SELECT pg_catalog.to_jsonb(row_value)::text FROM "{schema}"."{table}" row_value ORDER BY pg_catalog.to_jsonb(row_value)::text COLLATE "C") TO STDOUT;'
            raw = self.query(project, service_file, pgpass_file, f"{label}-{index:03d}", sql)
            hashes.append({"relation": f"{schema}.{table}", "bytes": len(raw), "sha256": base.sha256_bytes(raw)})
        return hashes

    def capture_evidence(self, project: str, service_file: Path, pgpass_file: Path, label: str) -> dict[str, Any]:
        private_dir = Path(self.admission["paths"]["private_dir"])
        standard_path = private_dir / f"{label}-standard.json"
        standard = self.collect_standard_evidence(project, service_file, pgpass_file, standard_path, f"{label}-standard")
        inventory = self.table_inventory(project, service_file, pgpass_file, f"{label}-inventory")
        tables = self.all_table_hashes(project, service_file, pgpass_file, inventory, f"{label}-table")
        catalog_raw = self.query(project, service_file, pgpass_file, f"{label}-catalog", CATALOG_EVIDENCE_SQL)
        catalog = parse_json(catalog_raw, "CATALOG_EVIDENCE_INVALID")
        value = {"standard": standard, "table_hashes": tables, "catalog": catalog}
        path = private_dir / f"{label}-complete.json"
        write_private(path, base.json_bytes(value))
        return {"path": str(path), "sha256": base.sha256_path(path), "value": value}

    def compare_standard_evidence(self, source_path: Path, restored_path: Path, report_path: Path) -> dict[str, Any]:
        argv = [
            "/usr/bin/env", "-i", "LC_ALL=C",
            f"BACKUP_SOURCE_EVIDENCE_FILE={source_path}", f"BACKUP_RESTORED_EVIDENCE_FILE={restored_path}",
            f"BACKUP_RESTORE_REPORT_FILE={report_path}", self.admission["tools"]["node"]["path"], str(COMPARE_EVIDENCE_PATH),
        ]
        self.managed("compare-standard-evidence", argv, 180)
        report = parse_json(exact_file(report_path, base.sha256_path(report_path), "EVIDENCE_COMPARISON_INVALID", 0o600), "EVIDENCE_COMPARISON_INVALID")
        if not isinstance(report, dict) or report.get("ok") is not True:
            raise C7Error("EVIDENCE_COMPARISON_INVALID")
        return report

    def require_relations_empty(self, project: str, service_file: Path, pgpass_file: Path, relations: Iterable[str]) -> None:
        for index, relation in enumerate(sorted(relations)):
            if re.fullmatch(r"[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*", relation) is None:
                raise C7Error("RESTORE_RELATION_INVALID")
            schema, table = relation.split(".")
            raw = self.query(project, service_file, pgpass_file, f"collision-relation-{index:03d}", f'SELECT count(*)::text FROM "{schema}"."{table}";')
            if raw != b"0":
                raise C7Error("RESTORE_RELATION_NOT_EMPTY")

    def source_identity(self, pgpass_file: Path, label: str) -> dict[str, Any]:
        return tap.capture_identity(self.admission, self.runner, pgpass_file, label)

    def target_identity(self, service_file: Path, pgpass_file: Path, label: str) -> dict[str, Any]:
        expected = self.admission["restore_resources"]["expected_containers"]
        db_expected = next(item for item in expected if item["service"] == "db")
        selected = base.docker_selected(self.runner, self.docker, "container", f"supabase_db_{RESTORE_PROJECT}", f"{label}-db-container")
        if (
            selected.get("name") != f"supabase_db_{RESTORE_PROJECT}"
            or selected.get("state") != "running"
            or selected.get("image_id") != db_expected["image_id"]
            or not isinstance(selected.get("networks"), dict)
            or set(selected["networks"]) != {RESTORE_NETWORK}
            or base.normalized_bindings(selected.get("ports")) != db_expected["bindings"]
        ):
            raise C7Error("RESTORE_DATABASE_CONTAINER_INVALID")
        tcp = parse_json(self.query(RESTORE_PROJECT, service_file, pgpass_file, f"{label}-tcp-fingerprint", tap.FINGERPRINT_SQL), "DATABASE_FINGERPRINT_INVALID")
        tcp_value = tap.validate_fingerprint(tcp, "tcp")
        local = self.managed(
            f"{label}-container-fingerprint",
            [self.docker, "container", "exec", "--user", "postgres", selected["id"], "psql", "--no-psqlrc", "--dbname", "postgres", "--tuples-only", "--no-align", "--set=ON_ERROR_STOP=1", "--command", tap.FINGERPRINT_SQL],
            60,
        )
        local_value = tap.validate_fingerprint(parse_json(local.stdout.strip(), "DATABASE_FINGERPRINT_INVALID"), "unix")
        if tap.canonical_fingerprint(tcp_value) != tap.canonical_fingerprint(local_value):
            raise C7Error("DATABASE_FINGERPRINT_MISMATCH")
        return tap.validate_combined_fingerprint({
            **tap.canonical_fingerprint(tcp_value),
            "container_inet_server_port": local_value["inet_server_port"],
            "container_transport": local_value["transport"],
            "host_inet_server_port": tcp_value["inet_server_port"],
            "host_transport": tcp_value["transport"],
        })

    def validate_source_volumes(self, phase: str) -> list[dict[str, str]]:
        observed = []
        for item in self.admission["source_volumes"]:
            selected = base.docker_selected(self.runner, self.docker, "volume", item["name"], f"source-volume-{phase}-{len(observed)}")
            if base.selected_sha256(selected) != item["selected_sha256"]:
                raise C7Error("SOURCE_VOLUME_CHANGED")
            observed.append({"name": item["name"], "selected_sha256": item["selected_sha256"]})
        return observed

    def validate_source_containers(self, bootstrap: dict[str, Any]) -> list[dict[str, str]]:
        expected = source_container_receipt(bootstrap)
        observed = []
        for index, name in enumerate(sorted(expected)):
            item = expected[name]
            selected = base.docker_selected(self.runner, self.docker, "container", name, f"source-container-current-{index}")
            if (
                selected.get("name") != name
                or selected.get("id") != item["id"]
                or selected.get("state") != "running"
                or selected.get("image_id") != item["image_id"]
                or base.selected_sha256(selected) != item["selected_sha256"]
            ):
                raise C7Error("SOURCE_CONTAINER_CHANGED")
            observed.append({"name": name, "selected_sha256": item["selected_sha256"]})
        return observed

    def project_containers(self, project: str, label: str) -> list[str]:
        result = self.managed(
            label,
            [self.docker, "container", "ls", "-a", "--filter", f"label=com.docker.compose.project={project}", "--format", "{{json .Names}}"],
            60,
        )
        names = []
        for line in result.stdout.splitlines():
            value = parse_json(line, "PROJECT_CONTAINER_INVENTORY_INVALID")
            if not isinstance(value, str) or project not in value:
                raise C7Error("PROJECT_CONTAINER_INVENTORY_INVALID")
            names.append(value)
        return sorted(names)

    def require_source_stopped_removed(self) -> None:
        if self.project_containers(SOURCE_PROJECT, "source-containers-after-stop"):
            raise C7Error("SOURCE_CONTAINERS_REMAIN")

    def require_restore_fresh(self) -> None:
        for kind in ("container", "network", "volume"):
            result = self.managed(
                f"restore-{kind}-labels-empty",
                [self.docker, kind, "ls", *(["-a"] if kind == "container" else []), "--filter", f"label=com.docker.compose.project={RESTORE_PROJECT}", "--format", "{{json .Names}}" if kind == "container" else "{{json .Name}}"],
                60,
            )
            if result.stdout.strip():
                raise C7Error("RESTORE_RESOURCE_NOT_FRESH")
        exact_names = {
            "container": [item["name"] for item in self.admission["restore_resources"]["expected_containers"]],
            "network": [RESTORE_NETWORK],
            "volume": list(EXPECTED_RESTORE_VOLUMES),
        }
        for kind, names in exact_names.items():
            for index, name in enumerate(names):
                result = self.managed(
                    f"restore-{kind}-exact-name-empty-{index}",
                    [
                        self.docker, kind, "ls", *(["-a"] if kind == "container" else []),
                        "--filter", f"name=^/{name}$" if kind == "container" else f"name=^{name}$",
                        "--format", "{{json .Names}}" if kind == "container" else "{{json .Name}}",
                    ],
                    60,
                )
                if result.stdout.strip():
                    raise C7Error("RESTORE_RESOURCE_NOT_FRESH")
        if RESTORE_WORKDIR.exists():
            raise C7Error("RESTORE_WORKDIR_NOT_FRESH")

    def restore_volume_snapshot(self, label: str) -> list[dict[str, str]]:
        observed = []
        for index, name in enumerate(EXPECTED_RESTORE_VOLUMES):
            result = self.managed(
                f"{label}-volume-name-{index}",
                [self.docker, "volume", "ls", "--filter", f"name=^{name}$", "--format", "{{json .Name}}"],
                60,
            )
            lines = [line for line in result.stdout.splitlines() if line.strip()]
            if not lines:
                continue
            if len(lines) != 1 or parse_json(lines[0], "RESTORE_VOLUME_INVENTORY_INVALID") != name:
                raise C7Error("RESTORE_VOLUME_INVENTORY_INVALID")
            selected = base.docker_selected(self.runner, self.docker, "volume", name, f"{label}-volume-{index}")
            if selected.get("name") != name or not base.labels_contain(
                selected.get("labels"), self.admission["restore_resources"]["ownership_labels"]
            ):
                raise C7Error("RESTORE_VOLUME_INVALID")
            observed.append({"name": name, "selected_sha256": base.selected_sha256(selected)})
        return observed

    def create_restore_network(self) -> dict[str, str]:
        labels = self.admission["restore_resources"]["network_labels"]
        argv = [self.docker, "network", "create", "--driver", "bridge", "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1"]
        for key, value in sorted(labels.items()):
            argv.extend(("--label", f"{key}={value}"))
        argv.append(RESTORE_NETWORK)
        result = self.managed("restore-network-create", argv, 60)
        network_id = result.stdout.decode("utf-8", "strict").strip()
        if re.fullmatch(r"[0-9a-f]{64}", network_id) is None:
            raise C7Error("RESTORE_NETWORK_ID_INVALID")
        selected = base.docker_selected(self.runner, self.docker, "network", network_id, "restore-network-inspect")
        if selected.get("name") != RESTORE_NETWORK or selected.get("labels") != labels or selected.get("options") != {"com.docker.network.bridge.host_binding_ipv4": "127.0.0.1"}:
            raise C7Error("RESTORE_NETWORK_INVALID")
        return {"id": network_id, "selected_sha256": base.selected_sha256(selected)}

    def validate_restore_resources(self) -> dict[str, Any]:
        expected = self.admission["restore_resources"]
        names = self.project_containers(RESTORE_PROJECT, "restore-container-inventory")
        if names != sorted(item["name"] for item in expected["expected_containers"]):
            raise C7Error("RESTORE_CONTAINER_SET_INVALID")
        containers = []
        for item in expected["expected_containers"]:
            selected = base.docker_selected(self.runner, self.docker, "container", item["name"], f"restore-container-{item['service']}")
            if (
                selected.get("name") != item["name"]
                or selected.get("state") != "running"
                or selected.get("image_id") != item["image_id"]
                or not base.labels_contain(selected.get("labels"), expected["ownership_labels"])
                or not isinstance(selected.get("networks"), dict)
                or set(selected["networks"]) != {RESTORE_NETWORK}
                or base.normalized_bindings(selected.get("ports")) != sorted(item["bindings"], key=lambda row: (row["host_port"], row["container_port"], row["host_ip"]))
            ):
                raise C7Error("RESTORE_CONTAINER_INVALID")
            containers.append({"name": item["name"], "selected_sha256": base.selected_sha256(selected)})
        volumes = []
        for name in expected["expected_volumes"]:
            selected = base.docker_selected(self.runner, self.docker, "volume", name, f"restore-volume-{len(volumes)}")
            if not base.labels_contain(selected.get("labels"), expected["ownership_labels"]):
                raise C7Error("RESTORE_VOLUME_INVALID")
            volumes.append({"name": name, "selected_sha256": base.selected_sha256(selected)})
        return {"containers": containers, "volumes": volumes}

    def quiesce_services(self) -> list[str]:
        names = [f"supabase_{service}_{RESTORE_PROJECT}" for service in ("auth", "rest", "storage")]
        self.managed("restore-services-quiesce", [self.docker, "container", "stop", "--time", "30", *names], 120)
        for name in names:
            selected = base.docker_selected(self.runner, self.docker, "container", name, f"quiesced-{name.split('_')[1]}")
            if selected.get("state") == "running":
                raise C7Error("RESTORE_SERVICE_NOT_QUIESCED")
        return names

    def resume_services(self, names: list[str]) -> None:
        self.managed("restore-services-resume", [self.docker, "container", "start", *names], 120)
        for name in names:
            selected = base.docker_selected(self.runner, self.docker, "container", name, f"resumed-{name.split('_')[1]}")
            if selected.get("state") != "running":
                raise C7Error("RESTORE_SERVICE_NOT_RUNNING")


def validate_empty_source(value: Any) -> None:
    expected = {
        "auth_users": 0,
        "actors": 0,
        "tenants": 0,
        "bucket_count": 2,
        "bucket_names": ["invoice-images", "wine-images"],
        "object_count": 0,
        "descriptors": 22,
        "application_cron": 1,
        "extensions": ["pg_cron", "pg_trgm", "unaccent"],
        "migration_count": MIGRATION_COUNT,
    }
    if value != expected:
        raise C7Error("SOURCE_NOT_REVIEWED_EMPTY_STATE")


def validate_collision_gate(value: Any) -> None:
    if not isinstance(value, dict) or set(value.values()) != {True}:
        raise C7Error("RESTORE_COLLISION_GATE_FAILED")


def validate_auth_side_state(value: Any) -> None:
    if not isinstance(value, dict) or not value or any(count != 0 for count in value.values()):
        raise C7Error("AUTH_SIDE_STATE_INVALID")


def validate_platform_preflight(value: Any, source_catalog: dict[str, Any]) -> set[str]:
    if not isinstance(value, dict) or set(value) != {"application_objects", "extensions", "history_columns", "history_exists", "history_schema_exists", "public_exists", "table_defaults_revoked"} or value["public_exists"] is not True or value["table_defaults_revoked"] is not True:
        raise C7Error("RESTORE_PLATFORM_PREFLIGHT_INVALID")
    if value["history_exists"] is True and value["history_schema_exists"] is not True:
        raise C7Error("RESTORE_PLATFORM_PREFLIGHT_INVALID")
    history_columns = value["history_columns"]
    expected_columns = [
        {"name": "version", "type": "text", "not_null": True},
        {"name": "statements", "type": "text[]", "not_null": False},
        {"name": "name", "type": "text", "not_null": False},
    ]
    if value["history_exists"] is True and history_columns != expected_columns:
        raise C7Error("RESTORE_HISTORY_SHAPE_INVALID")
    if value["history_exists"] is False and history_columns != []:
        raise C7Error("RESTORE_HISTORY_SHAPE_INVALID")
    source_extensions = {item["extname"]: item for item in source_catalog.get("extensions", []) if item["extname"] in {"pg_cron", "pg_trgm", "unaccent"}}
    target_extensions = value["extensions"]
    if set(source_extensions) != {"pg_cron", "pg_trgm", "unaccent"} or not isinstance(target_extensions, list) or len(target_extensions) != 3:
        raise C7Error("RESTORE_EXTENSION_PREFLIGHT_INVALID")
    already_installed = set()
    for item in target_extensions:
        source = source_extensions.get(item.get("name"))
        if (
            source is None
            or set(item) != {"available_versions", "installed_owner", "installed_relocatable", "installed_schema", "installed_version", "name"}
            or not isinstance(item["available_versions"], list)
            or source["extversion"] not in item["available_versions"]
        ):
            raise C7Error("RESTORE_EXTENSION_PREFLIGHT_INVALID")
        installed = item.get("installed_version")
        if installed is not None:
            if (
                installed != source["extversion"]
                or item["installed_schema"] != source["schema_name"]
                or item["installed_owner"] != source["owner"]
                or item["installed_relocatable"] != source["extrelocatable"]
            ):
                raise C7Error("RESTORE_EXTENSION_PREFLIGHT_INVALID")
            already_installed.add(item["name"])
        elif any(item[key] is not None for key in ("installed_owner", "installed_relocatable", "installed_schema")):
            raise C7Error("RESTORE_EXTENSION_PREFLIGHT_INVALID")
    validate_no_application_collision(source_catalog, value["application_objects"])
    return already_installed


def validate_no_application_collision(source_catalog: dict[str, Any], target_catalog: dict[str, Any]) -> None:
    expected_keys = {"constraints", "functions", "indexes", "policies", "relations", "triggers", "types"}
    if not isinstance(target_catalog, dict) or set(target_catalog) != expected_keys:
        raise C7Error("RESTORE_APPLICATION_CATALOG_INVALID")
    for key, names in (
        ("relations", ("schema_name", "relation_name")),
        ("types", ("schema_name", "type_name")),
        ("functions", ("schema_name", "function_name", "identity_arguments")),
        ("triggers", ("schema_name", "table_name", "trigger_name")),
        ("policies", ("schemaname", "tablename", "policyname")),
        ("constraints", ("schema_name", "table_name", "constraint_name")),
        ("indexes", ("schemaname", "indexname")),
    ):
        source_keys = {tuple(item.get(name) for name in names) for item in source_catalog.get(key, [])}
        target_rows = target_catalog.get(key, [])
        if not isinstance(target_rows, list) or any(not isinstance(item, list) or len(item) != len(names) for item in target_rows):
            raise C7Error("RESTORE_APPLICATION_CATALOG_INVALID")
        target_keys = {tuple(item) for item in target_rows}
        if source_keys & target_keys:
            raise C7Error("RESTORE_APPLICATION_OBJECT_COLLISION")


def validate_restore_messages(stderr: bytes, already_installed_extensions: set[str], history_schema_exists: bool, history_exists: bool) -> None:
    try:
        lines = [line.strip() for line in stderr.decode("utf-8", "strict").splitlines() if line.strip()]
    except UnicodeDecodeError as error:
        raise C7Error("RESTORE_OUTPUT_INVALID") from error
    allowed = [re.compile(r'^NOTICE:\s+schema "public" already exists, skipping$')]
    if history_schema_exists:
        allowed.append(re.compile(r'^NOTICE:\s+schema "supabase_migrations" already exists, skipping$'))
    if history_exists:
        allowed.extend((
            re.compile(r'^NOTICE:\s+relation "schema_migrations" already exists, skipping$'),
            re.compile(r'^NOTICE:\s+column "(?:statements|name)" of relation "schema_migrations" already exists, skipping$'),
        ))
    for name in sorted(already_installed_extensions):
        allowed.append(re.compile(rf'^NOTICE:\s+extension "{re.escape(name)}" already exists, skipping$'))
    for line in lines:
        normalized = re.sub(
            r"^psql:/backup/(?:02-application-extensions|03-application-schema|07-history-bootstrap)\.sql:[0-9]+:\s+",
            "",
            line,
        )
        if not any(pattern.fullmatch(normalized) for pattern in allowed):
            raise C7Error("RESTORE_OUTPUT_INVALID")


def normalized_sql_hash(path: Path) -> str:
    lines = []
    for line in path.read_text("utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("--") or stripped.startswith("\\restrict") or stripped.startswith("\\unrestrict"):
            continue
        lines.append(stripped)
    return base.sha256_bytes(("\n".join(lines) + "\n").encode())


def evidence_identity(evidence: dict[str, Any]) -> str:
    return base.sha256_bytes(base.json_bytes(evidence["value"]))


def exact_storage_rows(runtime: C7Runtime, project: str, service_file: Path, pgpass_file: Path, label: str) -> list[dict[str, Any]]:
    value = parse_json(runtime.query(project, service_file, pgpass_file, label, STORAGE_ROWS_SQL), "STORAGE_PROJECTION_INVALID")
    if not isinstance(value, list) or len(value) != 2:
        raise C7Error("STORAGE_PROJECTION_INVALID")
    return value


def require_cron_quiet_window(now_epoch: int) -> None:
    local = time.gmtime(now_epoch)
    seconds_this_hour = local.tm_min * 60 + local.tm_sec
    target = 5 * 60
    seconds_until = target - seconds_this_hour if seconds_this_hour < target else 3600 - seconds_this_hour + target
    if seconds_until < PHASE_TIMEOUT_SECONDS + 60:
        raise C7Error("CRON_QUIET_WINDOW_INSUFFICIENT")


def public_evidence(evidence: dict[str, Any]) -> dict[str, Any]:
    catalog = evidence["value"]["catalog"]
    return {
        "sha256": evidence_identity(evidence),
        "table_count": len(evidence["value"]["table_hashes"]),
        "sequence_count": len(evidence["value"]["standard"].get("sequences", [])),
        "auth_user_count": catalog.get("auth_users"),
        "auth_identity_count": catalog.get("auth_identities"),
        "storage_bucket_count": catalog.get("storage_buckets"),
        "storage_object_count": catalog.get("storage_objects"),
        "migration_count": len(catalog.get("migration_history", [])),
        "extension_count": len(catalog.get("extensions", [])),
        "cron_count": len(catalog.get("cron", [])),
    }


def compare_final_evidence(source: dict[str, Any], restored: dict[str, Any]) -> None:
    source_value = source["value"]
    restored_value = restored["value"]
    source_tables = {item["relation"]: item for item in source_value["table_hashes"]}
    restored_tables = {item["relation"]: item for item in restored_value["table_hashes"]}
    if set(source_tables) != set(restored_tables):
        raise C7Error("FINAL_TABLE_INVENTORY_MISMATCH")
    for relation in source_tables:
        if relation != "storage.objects" and source_tables[relation] != restored_tables[relation]:
            raise C7Error("FINAL_TABLE_HASH_MISMATCH")
    source_catalog = source_value["catalog"]
    restored_catalog = restored_value["catalog"]
    if source_catalog != restored_catalog:
        raise C7Error("FINAL_CATALOG_MISMATCH")
    source_standard = source_value["standard"]
    restored_standard = restored_value["standard"]
    source_checks = {f"{item['schema']}.{item['table']}": item for item in source_standard.get("largest_non_empty_tables", [])}
    restored_checks = {f"{item['schema']}.{item['table']}": item for item in restored_standard.get("largest_non_empty_tables", [])}
    for relation, item in source_checks.items():
        if relation != "storage.objects" and restored_checks.get(relation) != item:
            raise C7Error("FINAL_STANDARD_EVIDENCE_MISMATCH")


def fsync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def restore_artifact_relations(backup_dir: Path) -> set[str]:
    relations: set[str] = set()
    for name in DATA_SCHEMAS:
        relations.update(copy_targets((backup_dir / name).read_bytes()))
    return relations


def create_service_files(private_dir: Path, project: str, password: bytearray) -> tuple[Path, tuple[int, int], Path, tuple[int, int]]:
    suffix = "source" if project == SOURCE_PROJECT else "restore"
    service_path = private_dir / f"{suffix}-pg-service.conf"
    pgpass_path = private_dir / f"{suffix}-pgpass"
    service, pgpass = service_bytes(project, password)
    service_identity = tap.write_secret_file(service_path, service)
    try:
        pgpass_identity = tap.write_secret_file(pgpass_path, pgpass)
    except BaseException:
        tap.unlink_exact(service_path, service_identity, "SERVICE_FILE_CLEANUP_FAILED")
        raise
    return service_path, service_identity, pgpass_path, pgpass_identity


def remove_service_files(service_path: Path, service_identity: tuple[int, int], pgpass_path: Path, pgpass_identity: tuple[int, int]) -> None:
    pending: BaseException | None = None
    for path, identity in ((pgpass_path, pgpass_identity), (service_path, service_identity)):
        try:
            tap.unlink_exact(path, identity, "SERVICE_FILE_CLEANUP_FAILED")
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending


def new_passwords() -> dict[str, str]:
    values = {role: f"C7-{secrets.token_urlsafe(24)}-aA7!" for role in ("actor_a", "actor_b", "actor_c")}
    if len(set(values.values())) != 3:
        raise C7Error("PASSWORD_GENERATION_FAILED")
    return values


def data_preserving_stop(runtime: C7Runtime, project: str, workdir: Path, label: str, *, check: bool = True) -> bool:
    result = runtime.managed(label, stop_argv(project, workdir), STOP_TIMEOUT_SECONDS, check=check)
    return result.returncode == 0


def contain_failed_restore(
    admission: dict[str, Any],
    runtime: C7Runtime,
    protected_before: dict[str, str] | None,
    restore_resources: dict[str, Any] | None,
    already_stopped: bool,
) -> None:
    failures: list[str] = []
    before_volumes: list[dict[str, str]] = []
    after_volumes: list[dict[str, str]] = []
    protected_after: dict[str, str] | None = None
    runtime.runner.set_stage(
        "FAILURE_CONTAINMENT",
        min(runtime.runner.global_deadline, time.monotonic() + STOP_TIMEOUT_SECONDS),
    )
    try:
        before_volumes = runtime.restore_volume_snapshot("failure-before-stop")
        if restore_resources is not None and before_volumes != restore_resources["volumes"]:
            failures.append("restore-volume-pre-stop")
    except BaseException:
        failures.append("restore-volume-pre-stop")
    stop_ok = already_stopped
    if not already_stopped:
        try:
            stop_ok = data_preserving_stop(
                runtime, RESTORE_PROJECT, RESTORE_WORKDIR,
                "restore-failure-data-preserving-stop", check=False,
            )
        except BaseException:
            stop_ok = False
    if not stop_ok:
        failures.append("restore-stop")
    try:
        if runtime.project_containers(RESTORE_PROJECT, "restore-failure-containers-after-stop"):
            failures.append("restore-containers")
    except BaseException:
        failures.append("restore-containers")
    try:
        after_volumes = runtime.restore_volume_snapshot("failure-after-stop")
        if after_volumes != before_volumes:
            failures.append("restore-volume-post-stop")
    except BaseException:
        failures.append("restore-volume-post-stop")
    try:
        runtime.validate_source_volumes("failure-final")
    except BaseException:
        failures.append("source-volumes")
    try:
        protected_after = base.protected_snapshot(admission, runtime.runner, runtime.docker, "c7-failure-final")
        if protected_before is None or protected_after != protected_before:
            failures.append("protected-resources")
    except BaseException:
        failures.append("protected-resources")
    try:
        base.verify_ports_free()
    except BaseException:
        failures.append("ports")
    report = {
        "failures": sorted(set(failures)),
        "protected_inventory_sha256": base.sha256_bytes(base.json_bytes(protected_after)),
        "restore_volume_inventory_sha256": base.sha256_bytes(base.json_bytes(after_volumes)),
        "schema": "fresh-database-c7-failure-containment-v1",
        "source_volume_count": len(admission["source_volumes"]),
        "status": "PASS" if not failures else "FAIL",
        "target_containers_absent": "restore-containers" not in failures,
        "target_stopped": stop_ok,
    }
    report_path = Path(admission["paths"]["private_dir"]) / "failure-containment.json"
    try:
        base.exclusive_json(report_path, report)
        runtime.failure_containment = {
            "path": str(report_path),
            "sha256": base.sha256_path(report_path),
            "status": report["status"],
        }
    except BaseException:
        failures.append("containment-report")
    if failures:
        raise C7Error("FAILURE_CONTAINMENT_UNRESOLVED")


def run_sequence(admission: dict[str, Any], runtime: C7Runtime) -> dict[str, Any]:
    private_dir = Path(admission["paths"]["private_dir"])
    proof_dir = Path(admission["paths"]["proof_dir"])
    backup_dir = private_dir / "backup"
    backup_dir.mkdir(mode=0o700)
    source_key: bytearray | None = None
    source_password: bytearray | None = None
    restore_key: bytearray | None = None
    restore_password: bytearray | None = None
    source_service: tuple[Path, tuple[int, int], Path, tuple[int, int]] | None = None
    restore_service: tuple[Path, tuple[int, int], Path, tuple[int, int]] | None = None
    passwords = new_passwords()
    source_stopped = False
    restore_start_attempted = False
    restore_stopped = False
    source_fingerprint: dict[str, Any] | None = None
    target_fingerprint: dict[str, Any] | None = None
    restore_resources: dict[str, Any] | None = None
    source_before: dict[str, Any] | None = None
    target_before_bytes: dict[str, Any] | None = None
    target_final: dict[str, Any] | None = None
    source_platform: dict[str, Any] | None = None
    restore_platform: dict[str, Any] | None = None
    restore_network: dict[str, str] | None = None
    source_capacity: dict[str, Any] | None = None
    restore_capacity: dict[str, Any] | None = None
    protected_before: dict[str, str] | None = None
    protected_final: dict[str, str] | None = None
    source_volumes_final: list[dict[str, str]] | None = None
    artifact_inventory: list[dict[str, Any]] = []
    redump_inventory: list[dict[str, Any]] = []
    redump_mismatches: list[str] = []
    pg_dump_version: str | None = None
    storage_delta: dict[str, Any] | None = None
    comparison_report: dict[str, Any] | None = None
    fixture_source: dict[str, Any] | None = None
    fixture_target: dict[str, Any] | None = None
    source_session_gate: dict[str, Any] | None = None
    stop_failures: list[str] = []
    sequence_succeeded = False

    try:
        runtime.runner.set_stage("TOOLS", min(runtime.runner.global_deadline, time.monotonic() + 300))
        base.verify_tools(admission, runtime.runner)
        base.verify_images({"expected_containers": admission["restore_resources"]["expected_containers"]}, runtime.runner, runtime.docker)
        protected_before = base.protected_snapshot(admission, runtime.runner, runtime.docker, "c7-before")
        runtime.require_restore_fresh()
        bootstrap = validate_bootstrap_receipt(admission["bootstrap"])
        runtime.validate_source_containers(bootstrap)
        runtime.validate_source_volumes("before")
        source_capacity = base.verify_capacity(admission, runtime.runner, runtime.docker)
        validate_transient_capacity(source_capacity, admission)
        pg_dump_version = validate_pg_dump_version(runtime.managed("pg-dump-version", pg_dump_version_argv(admission), 60).stdout)

        status_path = Path(admission["bootstrap"]["status_stdout_path"])
        status_raw = exact_file(status_path, bootstrap["status_sha256"], "STATUS_CREDENTIAL_INVALID", 0o600)
        base.validate_status(status_raw)
        source_key, source_password = status_credentials(status_raw)
        source_service = create_service_files(private_dir, SOURCE_PROJECT, source_password)
        source_service_path, _, source_pgpass_path, _ = source_service

        runtime.runner.set_stage("SOURCE_FIXTURE", min(runtime.runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        source_fingerprint = runtime.source_identity(source_pgpass_path, "c7-source-initial")
        native_tap = validate_native_tap_receipt(admission["native_tap"], admission["bootstrap"]["result_sha256"], admission["database"])
        if source_fingerprint != native_tap["fingerprint"]:
            raise C7Error("SOURCE_FINGERPRINT_CHANGED")
        source_session_gate = validate_session_gate(runtime.psql17_command(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-session-gate", SESSION_GATE_SQL))
        validate_migration_history(parse_json(
            runtime.query(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-migration-history", MIGRATION_HISTORY_SQL),
            "MIGRATION_HISTORY_CHANGED",
        ))
        validate_empty_source(parse_json(runtime.query(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-empty-state", EMPTY_SOURCE_SQL), "SOURCE_EMPTY_STATE_INVALID"))
        fixture_source = runtime.platform_fixture("source-create", source_key, passwords, None)
        fixture_sql_source = runtime.fixture_sql(SOURCE_PROJECT, source_service_path, source_pgpass_path, fixture_source["users"], apply=True)
        validate_session_gate(runtime.psql17_command(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-post-fixture-gate", SESSION_GATE_SQL), source_session_gate)
        validate_auth_side_state(parse_json(runtime.query(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-auth-side-state", AUTH_SIDE_STATE_SQL), "AUTH_SIDE_STATE_INVALID"))
        source_storage = exact_storage_rows(runtime, SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-storage-rows")
        source_platform = runtime.platform_baseline(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-platform-baseline")

        runtime.runner.set_stage("SOURCE_BACKUP", min(runtime.runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        source_before = runtime.capture_evidence(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-before-dump")
        validate_catalog_migration_history(source_before["value"]["catalog"])
        validate_application_role(source_before["value"]["catalog"], source_session_gate["bootstrap_grantor"])
        extension_sql = runtime.psql17_command(SOURCE_PROJECT, source_service_path, source_pgpass_path, "extension-artifact-query", EXTENSION_ARTIFACT_SQL) + b"\n"
        write_fixed_sql_artifacts(backup_dir, extension_sql)
        for name in ("01-roles.sql", "03-application-schema.sql", "04-auth-data.sql", "05-application-data.sql", "06-storage-data.sql", "08-application-history-data.sql"):
            runtime.managed(f"dump-{name[:2]}", dump_argv(name, backup_dir), PHASE_TIMEOUT_SECONDS)
        selected_tables = {f"{item['schema']}.{item['table']}" for item in runtime.table_inventory(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-dump-table-inventory")}
        selected_sequences = {
            f"{item['schema']}.{item['sequence']}"
            for item in source_before["value"]["standard"].get("sequences", [])
            if item["schema"] in {schema for schemas in DATA_SCHEMAS.values() for schema in schemas}
        }
        artifact_inventory = validate_dump_coverage(backup_dir, selected_tables, selected_sequences)
        source_after = runtime.capture_evidence(SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-after-dump")
        if evidence_identity(source_before) != evidence_identity(source_after) or source_storage != exact_storage_rows(runtime, SOURCE_PROJECT, source_service_path, source_pgpass_path, "source-storage-after-dump"):
            raise C7Error("SOURCE_CHANGED_DURING_BACKUP")
        if fixture_sql_source.get("ledger_sha256") is None:
            raise C7Error("SOURCE_FIXTURE_RESULT_INVALID")
        fsync_directory(backup_dir)
        fsync_directory(private_dir)

        remove_service_files(*source_service)
        source_service = None
        clear_secret(source_password)
        source_password = None
        clear_secret(source_key)
        source_key = None

        runtime.runner.set_stage("SOURCE_STOP", min(runtime.runner.global_deadline, time.monotonic() + STOP_TIMEOUT_SECONDS))
        data_preserving_stop(runtime, SOURCE_PROJECT, SOURCE_WORKDIR, "source-data-preserving-stop")
        source_stopped = True
        runtime.require_source_stopped_removed()
        runtime.validate_source_volumes("after-stop")
        base.protected_snapshot(admission, runtime.runner, runtime.docker, "after-source-stop")
        base.verify_ports_free()

        runtime.runner.set_stage("RESTORE_START", min(runtime.runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        restore_capacity = base.verify_capacity(admission, runtime.runner, runtime.docker)
        validate_transient_capacity(restore_capacity, admission)
        runtime.require_restore_fresh()
        materialized = runtime.managed("restore-profile-materialize", restore_materialize_argv(admission), 120)
        materialized_value = parse_json(materialized.stdout.strip(), "RESTORE_MATERIALIZATION_INVALID")
        if not isinstance(materialized_value, dict) or materialized_value.get("status") != "PASS" or materialized_value.get("configSha256") != RESTORE_CONFIG_SHA256 or materialized_value.get("migrationsMaterialized") != 0:
            raise C7Error("RESTORE_MATERIALIZATION_INVALID")
        restore_network = runtime.create_restore_network()
        base.verify_ports_free()
        restore_start_attempted = True
        runtime.managed("restore-supabase-start", restore_start_argv(), PHASE_TIMEOUT_SECONDS)
        restore_status_result = runtime.managed("restore-supabase-status", restore_status_argv(), 180)
        base.validate_status(restore_status_result.stdout)
        restore_resources = runtime.validate_restore_resources()
        restore_key, restore_password = status_credentials(restore_status_result.stdout)
        restore_service = create_service_files(private_dir, RESTORE_PROJECT, restore_password)
        restore_service_path, _, restore_pgpass_path, _ = restore_service
        target_fingerprint = runtime.target_identity(restore_service_path, restore_pgpass_path, "c7-target-initial")
        if source_fingerprint is None or target_fingerprint["system_identifier"] == source_fingerprint["system_identifier"] or target_fingerprint["data_directory"] == source_fingerprint["data_directory"]:
            raise C7Error("DATABASE_IDENTITY_NOT_DISTINCT")

        runtime.runner.set_stage("RESTORE_IMPORT", min(runtime.runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        if source_session_gate is None:
            raise C7Error("SOURCE_SESSION_GATE_MISSING")
        validate_session_gate(runtime.psql17_command(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-session-gate", SESSION_GATE_SQL), source_session_gate)
        validate_auth_side_state(parse_json(runtime.query(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-auth-side-state", AUTH_SIDE_STATE_SQL), "AUTH_SIDE_STATE_INVALID"))
        restore_platform = runtime.platform_baseline(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-platform-baseline")
        if source_platform is None or restore_platform != source_platform:
            raise C7Error("PLATFORM_BASELINE_MISMATCH")
        preflight = parse_json(runtime.query(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-platform-preflight", RESTORE_PLATFORM_PREFLIGHT_SQL), "RESTORE_PLATFORM_PREFLIGHT_INVALID")
        if source_before is None:
            raise C7Error("SOURCE_EVIDENCE_MISSING")
        already_installed_extensions = validate_platform_preflight(preflight, source_before["value"]["catalog"])
        if preflight["history_exists"] is True and runtime.query(
            RESTORE_PROJECT,
            restore_service_path,
            restore_pgpass_path,
            "restore-history-empty",
            "SELECT count(*)::text FROM supabase_migrations.schema_migrations;",
        ) != b"0":
            raise C7Error("RESTORE_HISTORY_NOT_EMPTY")
        validate_collision_gate(parse_json(runtime.query(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-collision-gate", RESTORE_COLLISION_SQL), "RESTORE_COLLISION_GATE_INVALID"))
        managed_relations = {
            relation for relation in restore_artifact_relations(backup_dir)
            if relation.split(".", 1)[0] in {"auth", "storage"}
        }
        runtime.require_relations_empty(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, managed_relations)
        require_cron_quiet_window(int(time.time()))
        quiesced = runtime.quiesce_services()
        validate_artifact_rebind(backup_dir, selected_tables, selected_sequences, artifact_inventory)
        restore_result = runtime.managed("restore-import", restore_psql17_argv(admission, restore_service_path, restore_pgpass_path, backup_dir), PHASE_TIMEOUT_SECONDS)
        validate_restore_messages(
            restore_result.stderr,
            already_installed_extensions,
            preflight["history_schema_exists"],
            preflight["history_exists"],
        )
        target_before_bytes = runtime.capture_evidence(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "target-before-bytes")
        validate_application_role(target_before_bytes["value"]["catalog"], source_session_gate["bootstrap_grantor"])
        validate_catalog_migration_history(target_before_bytes["value"]["catalog"])
        if source_before is None or evidence_identity(source_before) != evidence_identity(target_before_bytes):
            raise C7Error("PRE_BYTE_RESTORE_MISMATCH")
        target_platform_after_import = runtime.platform_baseline(
            RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "target-platform-after-import"
        )
        if target_platform_after_import != source_platform:
            raise C7Error("PLATFORM_BASELINE_MISMATCH")
        comparison_path = private_dir / "standard-comparison.json"
        comparison_report = runtime.compare_standard_evidence(
            Path(source_before["path"]).with_name("source-before-dump-standard.json"),
            Path(target_before_bytes["path"]).with_name("target-before-bytes-standard.json"),
            comparison_path,
        )
        restored_storage_before = exact_storage_rows(runtime, RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "target-storage-before-upsert")

        redump_dir = private_dir / "redump"
        redump_dir.mkdir(mode=0o700)
        redump_extension_sql = runtime.psql17_command(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "redump-extension-artifact-query", EXTENSION_ARTIFACT_SQL) + b"\n"
        write_fixed_sql_artifacts(redump_dir, redump_extension_sql)
        for name in ("01-roles.sql", "03-application-schema.sql", "04-auth-data.sql", "05-application-data.sql", "06-storage-data.sql", "08-application-history-data.sql"):
            runtime.managed(f"redump-{name[:2]}", redump_argv(name, redump_dir), PHASE_TIMEOUT_SECONDS)
        redump_inventory = validate_dump_coverage(redump_dir, selected_tables, selected_sequences)
        redump_mismatches = [
            name for name in ARTIFACT_NAMES
            if normalized_sql_hash(backup_dir / name) != normalized_sql_hash(redump_dir / name)
        ]
        fsync_directory(redump_dir)
        fsync_directory(private_dir)

        runtime.resume_services(quiesced)
        resumed_status = runtime.managed("restore-status-after-resume", restore_status_argv(), 180)
        base.validate_status(resumed_status.stdout)
        for spec in FIXED_OBJECTS:
            storage_upsert(API_URL, restore_key, spec)
        fixture_target = runtime.platform_fixture("restore-verify", restore_key, None, fixture_source)
        if fixture_target != fixture_source:
            raise C7Error("PLATFORM_FIXTURE_RESTORE_MISMATCH")
        restored_storage_after = exact_storage_rows(runtime, RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "target-storage-after-upsert")
        storage_delta = validate_storage_delta(source_storage, restored_storage_before, restored_storage_after)
        fixture_sql_target = runtime.fixture_sql(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, fixture_source["users"], apply=False)
        if fixture_sql_target != fixture_sql_source:
            raise C7Error("FIXTURE_SEMANTIC_RESTORE_MISMATCH")
        validate_session_gate(runtime.psql17_command(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-post-verify-gate", SESSION_GATE_SQL), source_session_gate)
        validate_auth_side_state(parse_json(runtime.query(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "restore-pre-session-auth-side-state", AUTH_SIDE_STATE_SQL), "AUTH_SIDE_STATE_INVALID"))
        target_final = runtime.capture_evidence(RESTORE_PROJECT, restore_service_path, restore_pgpass_path, "target-final")
        compare_final_evidence(source_before, target_final)
        for user in fixture_source["users"]:
            auth_session(API_URL, restore_key, user["email"], passwords[user["role"]], user["id"])
        runtime.validate_source_volumes("before-final-stop")
        base.protected_snapshot(admission, runtime.runner, runtime.docker, "before-final-stop")

        remove_service_files(*restore_service)
        restore_service = None
        clear_secret(restore_password)
        restore_password = None
        clear_secret(restore_key)
        restore_key = None
        passwords.clear()

        runtime.runner.set_stage("RESTORE_STOP", min(runtime.runner.global_deadline, time.monotonic() + STOP_TIMEOUT_SECONDS))
        data_preserving_stop(runtime, RESTORE_PROJECT, RESTORE_WORKDIR, "restore-data-preserving-stop")
        restore_stopped = True
        if runtime.project_containers(RESTORE_PROJECT, "restore-containers-after-stop"):
            raise C7Error("RESTORE_CONTAINERS_REMAIN")
        source_volumes_final = runtime.validate_source_volumes("final")
        if restore_resources is None:
            raise C7Error("RESTORE_RESOURCE_EVIDENCE_MISSING")
        for index, item in enumerate(restore_resources["volumes"]):
            selected = base.docker_selected(runtime.runner, runtime.docker, "volume", item["name"], f"restore-final-volume-{index}")
            if base.selected_sha256(selected) != item["selected_sha256"]:
                raise C7Error("RESTORE_VOLUME_CHANGED")
        protected_final = base.protected_snapshot(admission, runtime.runner, runtime.docker, "c7-final")
        base.verify_ports_free()

        matrix = {
            "backup_artifacts": len(artifact_inventory) == 10,
            "database_identity_distinct": True,
            "fixture_semantics_equal": True,
            "full_pre_byte_projection_equal": True,
            "native_tap_pass_bound": True,
            "object_bytes_equal": True,
            "platform_baseline_equal": restore_platform == source_platform == target_platform_after_import,
            "protected_resources_equal": protected_before == protected_final,
            "redump_completed": len(redump_inventory) == 10,
            "source_and_target_volumes_preserved": True,
            "source_stopped": source_stopped,
            "target_stopped": restore_stopped,
        }
        if set(matrix.values()) != {True}:
            raise C7Error("CRITERION_MATRIX_FAILED")
        proof = {
            "artifact_inventory": artifact_inventory,
            "capacity": {"source": source_capacity, "restore": restore_capacity},
            "comparison_report_sha256": base.sha256_path(comparison_path),
            "criterion_matrix": matrix,
            "fixture_result_sha256": base.sha256_bytes(base.json_bytes(fixture_sql_source)),
            "object_count": 2,
            "object_total_bytes": sum(item["size"] for item in FIXED_OBJECTS),
            "pg_dump_version": pg_dump_version,
            "platform_baseline_sha256": base.sha256_bytes(base.json_bytes(source_platform)),
            "target_platform_after_import_sha256": base.sha256_bytes(base.json_bytes(target_platform_after_import)),
            "profiles": admission["profiles"],
            "protected_inventory_sha256": base.sha256_bytes(base.json_bytes(protected_before)),
            "protected_final_sha256": base.sha256_bytes(base.json_bytes(protected_final)),
            "redump_artifact_inventory": redump_inventory,
            "redump_normalized_mismatch_count": len(redump_mismatches),
            "redump_normalized_mismatch_sha256": base.sha256_bytes(base.json_bytes(redump_mismatches)),
            "restore_config_sha256": RESTORE_CONFIG_SHA256,
            "restore_network": restore_network,
            "restore_resources": restore_resources,
            "source_volumes": source_volumes_final,
            "tools": {
                name: {key: admission["tools"][name][key] for key in ("path", "sha256", "version")}
                for name in ("node", "supabase", "supabase_go")
            },
            "source_evidence": public_evidence(source_before),
            "source_fingerprint_sha256": base.sha256_bytes(base.json_bytes(source_fingerprint)),
            "storage_delta": storage_delta,
            "target_evidence": public_evidence(target_final),
            "target_fingerprint_sha256": base.sha256_bytes(base.json_bytes(target_fingerprint)),
        }
        proof_path = proof_dir / "C7.json"
        base.exclusive_json(proof_path, proof)
        result = {
            "artifact_count": len(artifact_inventory),
            "comparison_report_sha256": base.sha256_path(comparison_path),
            "proof_path": str(proof_path),
            "proof_sha256": base.sha256_path(proof_path),
            "source_stopped": source_stopped,
            "storage_delta": storage_delta,
            "target_stopped": restore_stopped,
        }
        sequence_succeeded = True
        return result
    finally:
        passwords.clear()
        clear_secret(source_key)
        clear_secret(source_password)
        clear_secret(restore_key)
        clear_secret(restore_password)
        for service in (source_service, restore_service):
            if service is not None:
                try:
                    remove_service_files(*service)
                except BaseException:
                    stop_failures.append("credential-file-cleanup")
        if restore_start_attempted and not sequence_succeeded:
            contain_failed_restore(admission, runtime, protected_before, restore_resources, restore_stopped)
        if stop_failures:
            raise C7Error("FAILURE_CONTAINMENT_UNRESOLVED")


def run(admission_path: Path, expected_admission_sha256: str) -> dict[str, Any]:
    exact_hash(expected_admission_sha256, "ADMISSION_HASH_INVALID")
    admission: dict[str, Any] | None = None
    runner: base.CommandRunner | None = None
    runtime: C7Runtime | None = None
    lease_fd: int | None = None
    status = "FAIL"
    failure_code: str | None = None
    stage = "LEASE"
    started_epoch = int(time.time())
    started_mono = time.monotonic()
    sequence_result: dict[str, Any] = {}
    try:
        validate_controller_environment(dict(os.environ))
        lease_fd = base.acquire_lease()
        stage = "ADMISSION"
        raw = exact_file(admission_path, expected_admission_sha256, "ADMISSION_FILE_INVALID", 0o600)
        value = parse_json(raw, "ADMISSION_FILE_INVALID")
        admission = validate_admission(value, admission_path, expected_admission_sha256)
        base.verify_lease_binding(lease_fd, admission["lease"])
        private_dir = Path(admission["paths"]["private_dir"])
        proof_dir = Path(admission["paths"]["proof_dir"])
        private_dir.mkdir(mode=0o700)
        proof_dir.mkdir(mode=0o755)
        runner = base.CommandRunner(private_dir, time.monotonic() + (admission["deadline_epoch"] - time.time()))
        stage = "SEQUENCE"
        runtime = C7Runtime(admission, runner)
        sequence_result = run_sequence(admission, runtime)
        status = "PASS"
        stage = "COMPLETE"
    except (base.RunnerInterrupted, KeyboardInterrupt):
        failure_code = "RUN_INTERRUPTED"
    except (C7Error, base.RunnerError) as error:
        failure_code = error.code
    except BaseException:
        failure_code = "UNEXPECTED_CONTROLLER_ERROR"
    finally:
        if admission is not None and runner is not None:
            process_empty = runner.active is None
            commands_path = Path(admission["paths"]["private_dir"]) / "command-receipts.json"
            command_sha: str | None = None
            try:
                base.exclusive_json(commands_path, {"commands": runner.receipts, "schema": "fresh-database-c7-command-receipts-v1"})
                command_sha = base.sha256_path(commands_path)
            except BaseException:
                status = "FAIL"
                failure_code = failure_code or "COMMAND_RECEIPT_PUBLISH_FAILED"
            result = {
                "artifact_count": sequence_result.get("artifact_count", 0),
                "attempt": admission["attempt"],
                "command_count": len(runner.receipts),
                "command_receipts_sha256": command_sha,
                "elapsed_seconds": round(time.monotonic() - started_mono, 3),
                "failure_code": failure_code,
                "failure_containment": runtime.failure_containment if runtime is not None else None,
                "finished_epoch": int(time.time()),
                "live_proof": status == "PASS",
                "process_group_empty": process_empty,
                "profile": SOURCE_PROFILE,
                "project_id": SOURCE_PROJECT,
                "proof_path": sequence_result.get("proof_path"),
                "proof_sha256": sequence_result.get("proof_sha256"),
                "restore_profile": RESTORE_PROFILE,
                "restore_project_id": RESTORE_PROJECT,
                "schema": RESULT_SCHEMA,
                "stage": stage,
                "started_epoch": started_epoch,
                "status": status,
            }
            try:
                base.exclusive_json(Path(admission["paths"]["result_path"]), result)
            except BaseException:
                status = "FAIL"
                failure_code = failure_code or "RESULT_PUBLISH_FAILED"
        if lease_fd is not None:
            try:
                fcntl.flock(lease_fd, fcntl.LOCK_UN)
            finally:
                os.close(lease_fd)
    if admission is None:
        raise C7Error(failure_code or "ADMISSION_UNAVAILABLE")
    return {"failure_code": failure_code, "result_path": admission["paths"]["result_path"], "status": status}


def signal_handler(_signum: int, _frame: Any) -> None:
    raise base.RunnerInterrupted


def main(argv: list[str]) -> int:
    if (
        len(argv) != 4 or argv[0] != "--admission" or argv[2] != "--admission-sha256"
        or not Path(argv[1]).is_absolute() or re.fullmatch(r"[0-9a-f]{64}", argv[3]) is None
    ):
        print("REFUSING: use one absolute reviewed C7 admission path and its exact SHA-256.", file=sys.stderr)
        return 2
    old_term = signal.signal(signal.SIGTERM, signal_handler)
    old_int = signal.signal(signal.SIGINT, signal_handler)
    old_umask = os.umask(0o077)
    try:
        outcome = run(Path(argv[1]), argv[3])
        print(f"{outcome['status']} {outcome['result_path']}")
        return 0 if outcome["status"] == "PASS" else 1
    except C7Error as error:
        print(error.code, file=sys.stderr)
        return 1
    finally:
        os.umask(old_umask)
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
