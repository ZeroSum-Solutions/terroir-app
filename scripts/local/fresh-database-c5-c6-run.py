#!/usr/bin/env python3
from __future__ import annotations

import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable


REPO_ROOT = Path(__file__).resolve().parents[2]
SESSION_ROOT = Path("/Users/zero/Documents/Codex/2026-09-06/users-zero-documents-codex-2026-09-2")
OUTPUT_ROOT = SESSION_ROOT / "outputs"
GOAL_ROOT = Path("/Users/zero/.claude/goal-state/terroir-fresh-database-20260908")

BASE_RUNNER_PATH = Path(__file__).with_name("fresh-database-run.py")
TAP_RUNNER_PATH = Path(__file__).with_name("fresh-database-tap-run.py")
C7_RUNNER_PATH = Path(__file__).with_name("fresh-database-c7-run.py")
TYPES_RUNNER_PATH = Path(__file__).with_name("fresh-database-types-run.py")
CONTROLLER_PATH = Path(__file__).resolve()
CONTROLLER_TEST_PATH = Path(__file__).with_name("fresh-database-c5-c6-run.test.py")


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"unable to load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


base = _load_module("fresh_database_run_for_c5_c6", BASE_RUNNER_PATH)
tap = _load_module("fresh_database_tap_run_for_c5_c6", TAP_RUNNER_PATH)
c7 = _load_module("fresh_database_c7_run_for_c5_c6", C7_RUNNER_PATH)
types = _load_module("fresh_database_types_run_for_c5_c6", TYPES_RUNNER_PATH)

SOURCE_PROFILE = c7.SOURCE_PROFILE
SOURCE_PROJECT = c7.SOURCE_PROJECT
SOURCE_WORKDIR = c7.SOURCE_WORKDIR
SOURCE_NETWORK = c7.SOURCE_NETWORK
RESTORE_PROFILE = c7.RESTORE_PROFILE
RESTORE_PROJECT = c7.RESTORE_PROJECT
RESTORE_WORKDIR = c7.RESTORE_WORKDIR
RESTORE_NETWORK = c7.RESTORE_NETWORK
API_URL = c7.API_URL
HOST_PORT = tap.HOST_PORT

ENV_PATH = Path("/usr/bin/env")
PYTHON_PATH = types.PYTHON_PATH
PSQL_PATH = tap.PSQL_PATH
NODE_PATH_REQUIRED = True
EXPECTED_PATH = "/usr/bin:/bin:/opt/homebrew/bin"
PYTHON_VERSION = types.PYTHON_VERSION
PSQL_VERSION = tap.PSQL_VERSION

ADMISSION_SCHEMA = "fresh-database-c5-c6-admission-v1"
RESULT_SCHEMA = "fresh-database-c5-c6-result-v1"
SOURCE_REVIEW_SCHEMA = "fresh-database-c5-c6-source-review-v1"
PROCESS_MARKER_SCHEMA = "fresh-database-c5-c6-process-marker-v1"
JOURNAL_SCHEMA = "fresh-database-c5-c6-journal-v1"
RESTORED_BINDING_SCHEMA = "fresh-database-c5-c6-restored-binding-v1"
COMMAND_RECEIPT_SCHEMA = "fresh-database-c5-c6-command-receipts-v1"
AUTH_BINDING_FILE_SCHEMA = "fresh-database-c5-c6-auth-binding-v1"
FAILURE_CONTAINMENT_SCHEMA = "fresh-database-c5-c6-failure-containment-v1"
AUTH_INPUT_SCHEMA = "terroir-c5-auth-fixture-input-v1"
AUTH_BINDING_SCHEMA = "terroir-c5-auth-controller-binding-v1"
AUTH_RESULT_SCHEMA = "terroir-c5-auth-fixture-result-v1"

ACTIONS = ("pre-c7-c5", "post-c7-c5-c6", "recover-post-c7-c5-c6")
ATTEMPT_RE = re.compile(r"^fresh-db-20260908-(?:pre-c7-c5|post-c7-c5-c6)-[1-9][0-9]*$")
RECOVERY_ATTEMPT_RE = re.compile(r"^fresh-db-20260908-post-c7-c5-c6-recovery-[1-9][0-9]*$")
# A TAP SKIP/TODO directive is only a directive after a `#` on a test line (TAP 13, 14), and
# the grammar is prefix-shaped and case-insensitive: `# Skipped: reason` and `# todo later`
# are directives, so the word is matched as a prefix (`\S*`), never as a whole word.
TAP_DIRECTIVE_PATTERN = re.compile(r"#\s*(?:SKIP|TODO)\S*", re.IGNORECASE)
# A test line, per the TAP grammar: an optionally indented (subtests are indented) lowercase
# `ok`/`not ok`, an optional number, an optional description, and an optional trailing
# directive. Nothing that fails to match this is a test line, so nothing else can carry a
# directive or a failure -- diagnostics and YAML content included.
TAP_TEST_LINE_PATTERN = re.compile(r"^\s*(?P<failed>not )?ok(?:\s+\d+)?(?:\s+-?\s*[^#]*)?(?P<directive>#.*)?$")
TAP_BAIL_PATTERN = re.compile(r"^\s*Bail out!", re.IGNORECASE)
# A YAML diagnostic block is opened by an indented `---` after a test line and closed by an
# indented `...`; everything between them is data about a test, never TAP itself.
TAP_YAML_OPEN_PATTERN = re.compile(r"^\s+---\s*$")
TAP_YAML_CLOSE_PATTERN = re.compile(r"^\s+\.\.\.\s*$")
# Refusals: the invocation was never admitted, so nothing ran and nothing was contained. They
# exit 2, exactly like a malformed command line. Every other failure code is a runtime failure
# with a published result and exits 1.
REFUSAL_CODES = frozenset({
    "ACTION_BINDING_INVALID", "ACTION_INVALID", "ACTION_MISMATCH", "ADMISSION_FIELDS_INVALID",
    "ADMISSION_FILE_INVALID", "ADMISSION_HASH_INVALID", "ADMISSION_IDENTITY_INVALID",
    "ADMISSION_PATH_INVALID", "ADMISSION_UNAVAILABLE", "AUTH_BINDING_FILE_INVALID",
    "AUTH_BINDING_HASH_INVALID", "AUTH_BINDING_INVALID", "AUTH_BINDING_PATH_INVALID",
    "AUTH_BINDING_REQUIRED", "AUTH_SOURCE_REVIEW_INVALID", "BOOTSTRAP_BINDING_INVALID",
    "C6_RESUME_STEP_NOT_IDEMPOTENT", "C7_BINDING_INVALID", "C8_BINDING_INVALID",
    "CAPACITY_CONTRACT_INVALID", "CONTRACT_BINDING_INVALID", "DATABASE_BINDING_INVALID", "ENVIRONMENT_PATH_INVALID",
    "LEASE_BINDING_INVALID", "NETWORK_STATE_INVALID", "OUTPUT_NOT_FRESH", "PATHS_INVALID",
    "PRIVATE_DIRECTORY_INVALID", "PROTECTED_CONTRACT_INVALID", "RECEIPTS_INVALID",
    "RECOVERY_BINDING_INVALID", "SOURCE_BINDING_INVALID", "SOURCE_REVIEW_INVALID",
})
MIN_REMAINING_SECONDS = 3600
PHASE_TIMEOUT_SECONDS = 900
STOP_TIMEOUT_SECONDS = 300
PARTICIPANT_TIMEOUT_SECONDS = 60
MARKER_TIMEOUT_SECONDS = 12
PROCESS_TERM_SECONDS = 10
MAX_CAPTURE_BYTES = 4 * 1024 * 1024
MAX_PARTICIPANTS = 3
EXPECTED_CAPACITY = dict(c7.EXPECTED_CAPACITY)

PLAN_PATH = OUTPUT_ROOT / "database-c5-c6-controller-plan.md"
EXECUTION_CONTRACT_PATH = OUTPUT_ROOT / "database-c5-c6-execution-contract.md"
C5_PACKAGE_PATH = OUTPUT_ROOT / "database-c5-integrity-source-package.md"
C5_REVIEW_PATH = OUTPUT_ROOT / "database-c5-integrity-source-review.md"
C5_AUTH_REPORT_PATH = OUTPUT_ROOT / "database-c5-auth-fixture-source-report.md"
C5_AUTH_REVIEW_PATH = OUTPUT_ROOT / "database-c5-auth-fixture-source-review.md"
C6_PACKAGE_PATH = OUTPUT_ROOT / "database-c6-concurrency-source-package.md"
C6_REVIEW_PATH = OUTPUT_ROOT / "database-c6-concurrency-source-review.md"
SOURCE_REVIEW_PATH = OUTPUT_ROOT / "database-c5-c6-controller-source-review.json"

C5_SQL_PATH = REPO_ROOT / "supabase/fresh/tests/c5-integrity.sql"
C5_AUTH_HELPER_PATH = Path(__file__).with_name("fresh-database-c5-auth-fixture.mjs")
C5_AUTH_TEST_PATH = Path(__file__).with_name("fresh-database-c5-auth-fixture.test.mjs")
C5_AUTH_SQL_PATH = REPO_ROOT / "supabase/fresh/fixtures/c5-auth.sql"
FIXTURE_0153_PATH = REPO_ROOT / "supabase/tests/fixtures/0153_stock_ledger.sql"
DOWN_0152_PATH = REPO_ROOT / "supabase/migrations/down/0152_scope_foundation.down.sql"
DOWN_0153_PATH = REPO_ROOT / "supabase/migrations/down/0153_stock_ledger.down.sql"
C6_ROOT = REPO_ROOT / "supabase/fresh/tests/c6-concurrency"
C6_SOURCE_TEST_PATH = Path(__file__).with_name("fresh-database-c6-concurrency.test.py")
FROZEN_RECEIVE_HOLDER = REPO_ROOT / "supabase/tests/0153-concurrency/receive-hold.sql"
FROZEN_RECEIVE_WAITER = REPO_ROOT / "supabase/tests/0153-concurrency/receive-race.sql"
FROZEN_REVOKE_HOLDER = REPO_ROOT / "supabase/tests/0153-concurrency/revoke-hold.sql"
FROZEN_ASSERTIONS = REPO_ROOT / "supabase/tests/0153-concurrency/assertions.sql"

CONTRACTS = {
    "plan": (PLAN_PATH, "ff0e9d1b7a12e40a6c375a5683240656640cc81d7386e739e64b72ea239bca92"),
    "execution": (EXECUTION_CONTRACT_PATH, "83e342e7af1b999eec8f805d7cfba2200cf1b5b53a578cd7c8f373786363330f"),
    "c5_package": (C5_PACKAGE_PATH, "4bb62e96ca416e5445b886f69d910e1a5dce982ae45647fa7eaef5d107974203"),
    "c5_review": (C5_REVIEW_PATH, "7bbafb83a762b0bb2427e5e70d71022da2ec3a479b5030fbace4aac75bf641a1"),
    "c5_auth_report": (C5_AUTH_REPORT_PATH, "53a397c8587a6b5b619a64005c534b00fe0198bd6f49c81f15e30b959ab3aa62"),
    "c6_package": (C6_PACKAGE_PATH, "b1ba7a845f09c4c67e169113ad95412954d5c06259831a2f26ab8d1df1abeda9"),
    "c6_review": (C6_REVIEW_PATH, "7492c5782a3f409f48c1dea665763ba2648fbef0c84190142495a9c976eb36cd"),
}

C6_HASHES = {
    "00-fixture.sql": "0ca580be99dcf4f1e56326f1061bddda14a534dee163f7d637b944c082273581",
    "01-projection.sql": "b9a18cfbe683b3bf13829ea9a2d5fd7b442b96ed291a0bcd584aa4334ce9571f",
    "02-lock-observer.sql": "559817dd8714b3390549358f18ce1d7192ac4e27d24174faf97f3b23b4ec6560",
    "03-terminal-assertions.sql": "9f396aebed59a2c5dff4e73898835f596a1a169a877ab82f52407424b3bdf5af",
    "s02-holder.sql": "b1acfe71867203c19b8e7123a86b4319201342992d3b64a4822d0ff01b223a76",
    "s02-waiter.sql": "28c520705ad3b584ab484282dabe4f05cd2aa6df7be37db599bdc01293f95e51",
    "s03-setup.sql": "cc6125837c38a6732c3a0bfadacb2ee8c65f4c259a98ae51f15359fd78d033b6",
    "s03-holder.sql": "5943aaee21c56b429fa450326955535790cb301a19b1ff3394e9f73f9b711f92",
    "s03-waiter.sql": "604a902361999f1b5e238d9ceba97f46d957a615aebe70cac2a1d4db313b5f3d",
    "s04-s05-setup.sql": "800f11e956cf09b7db00996128e392c42b2e71de54165ce603671ec64e103447",
    "s04-holder.sql": "f6c73dce68b7c0424f4a88748d7ff3f60aa7cd085d6f081c47cf379aa78caf5a",
    "s04-waiter.sql": "bfef9a7e834bd1b67b6ab41ad5fa442ac329dddad2713f61f48e9abbb25815e9",
    "s05-holder.sql": "5e89e596e8588bd4d379110f8c85fa2d99cd08eba1f0042c1da44f46571a5223",
    "s05-waiter.sql": "34db4b4bbec84d0091081700f6e3b215f228026b3fe10475ccf7c4e0d7b070e4",
    "s06-holder.sql": "9f39145ced64307efd3241a8c52b6470be3627c12d637f5fc6646f05f0114cd2",
    "s06-waiter.sql": "1bd5a38b8e5e1a8684c9d60a649125139a389f362b0857a44ae0a7694086489d",
    "s07-setup.sql": "440cfd5b30e330193dd15ab1334bb1875f707549fb33d89146d143a3d5a62ec9",
    "s07-holder.sql": "6e7f3acd2cf9f95a42213a6fc50a142e5925a8587624c63fc1f32c3b9d500e27",
    "s07-waiter.sql": "edb434dfd2537e83d8a817d944c751f206bd52a11be78f6ff5fe061977f50977",
    "s07-post.sql": "ecc7a3dfb517c4825a920b893ceeb3f6ddd4618bebf8aad816ae14d53c868868",
    "s08-holder.sql": "894a9635f112429858ecccde96c7dcb90ee8449f0f53fc3ad439585e3b332e85",
    "s08-observer.sql": "b289b7678f03c46f4b61128687e69fb7fd077bbddd02dd7b3a67f8f614265207",
    "s08-terminate.sql": "2f7b2eac31daa5f4c12ff80404ad76b7f1889e929c264aa8aee7c13113c2f461",
    "s08-retry.sql": "a4b586a8b5382ba22a1e868df69e698ebfdbe701ed9db57b53afac7100eee922",
    "s09-first.sql": "56cecb445f743516e84d6e644350c404e35f6b41483995856190b0a1fface1af",
    "s09-retry.sql": "29de0856a7e07d97d37030739a1ba477854b499c4c89c254f2959d73788766b7",
    "s10-waiter.sql": "261e3a3ddcac5e8ec14541f0ba6a4b931837e718810907e8c88b5aa95eee3acf",
    "s11-holder.sql": "a987c5e8e7641decb41298dffda34b7ccb58aada3a58fee51b789a9aa18a0b85",
    "s11-waiter.sql": "db5f3166d29614aec57b7fd804c5cb84ad8af084a4172ecbc02d04ef4c9378b5",
    "s11-post.sql": "fb9e0c548952f2fe4033ec4b8e10d59ba26aa853224da15ea5790dda2afb42fa",
}

SOURCE_PATHS = {
    "bootstrap_runner": BASE_RUNNER_PATH,
    "tap_runner": TAP_RUNNER_PATH,
    "c7_runner": C7_RUNNER_PATH,
    "types_runner": TYPES_RUNNER_PATH,
    "controller": CONTROLLER_PATH,
    "controller_test": CONTROLLER_TEST_PATH,
    "c5_sql": C5_SQL_PATH,
    "c5_auth_helper": C5_AUTH_HELPER_PATH,
    "c5_auth_test": C5_AUTH_TEST_PATH,
    "c5_auth_sql": C5_AUTH_SQL_PATH,
    "c6_source_test": C6_SOURCE_TEST_PATH,
    "fixture_0153": FIXTURE_0153_PATH,
    "down_0152": DOWN_0152_PATH,
    "down_0153": DOWN_0153_PATH,
    "frozen_receive_holder": FROZEN_RECEIVE_HOLDER,
    "frozen_receive_waiter": FROZEN_RECEIVE_WAITER,
    "frozen_revoke_holder": FROZEN_REVOKE_HOLDER,
    "frozen_assertions": FROZEN_ASSERTIONS,
    **{f"c6_{name.removesuffix('.sql').replace('-', '_')}": C6_ROOT / name for name in C6_HASHES},
}

# The three C5 Auth source files are still being frozen by their own worker. Their digests are
# never guessed here: the operator supplies them, with the independent review receipt, in the
# mode-0600 auth binding file named by --auth-binding. See AUTH_BOUND_SOURCE_KEYS below.
AUTH_BOUND_SOURCE_KEYS = ("c5_auth_helper", "c5_auth_sql", "c5_auth_test")

FIXED_SOURCE_HASHES = {
    "c5_sql": "129804a1dc9fe5a18ef963b260cbf124071eca9865c3a172ab0a5f0333f0acd4",
    "c6_source_test": "d1dbb9f0604ddce5b8ac3253e4f4380987b4baf8bfebcbcc135cc24a5715a37f",
    "fixture_0153": "76ae97dec4d6a61cab1f2824f0b74dd7b999ceb68443e872aa2c002e1ae919f2",
    "frozen_receive_holder": "00ed317c80354451f453c24c1a87fbc3fd1e144f4c5d8deabf0e0c93ec1158fe",
    "frozen_receive_waiter": "c393ea90740aa50698705ac86d090940bb2ce078e023cf175a4e9d8bb2f29f73",
    "frozen_revoke_holder": "e83ca2d2345e02647217aaa77665e87a4f7a2d7834e1f5a4c6c96bf75c1ee714",
    "frozen_assertions": "98bfa4f94bd858b857253f3871d82bb857c3a2ad56132d4d69ae37ec1c36a395",
    **{f"c6_{name.removesuffix('.sql').replace('-', '_')}": digest for name, digest in C6_HASHES.items()},
}

PGOPTIONS = r"-c default_transaction_isolation=read\ committed -c statement_timeout=15s -c lock_timeout=10s -c idle_in_transaction_session_timeout=30s"
PARTICIPANT_PROCESS_APPLICATION_NAMES = ("c6-s1-holder", "c6-s1-waiter", "c6-s10-holder")
EXPECTED_LIMITS = {
    "min_remaining_seconds": MIN_REMAINING_SECONDS,
    "participant_timeout_seconds": PARTICIPANT_TIMEOUT_SECONDS,
    "phase_timeout_seconds": PHASE_TIMEOUT_SECONDS,
    "stop_timeout_seconds": STOP_TIMEOUT_SECONDS,
}

AUTH_ROLES = ("venue_reader", "cost_reader", "sibling_reader", "no_grant", "revoked_reader")
AUTH_PRE_CASES = (
    "venue_catalog_allow", "catalog_cost_structural_omission", "cost_deny", "cost_allow", "no_grant_deny",
    "sibling_scope_allow", "cross_scope_deny", "anon_deny", "authenticated_direct_write_deny",
    "no_grant_rpc_deny", "service_direct_write_deny", "service_rpc_deny", "issued_token_pre_revocation_allow",
)
AUTH_POST_CASES = ("issued_token_catalog_revocation", "issued_token_cost_revocation")

CLEANUP_SQL = """SELECT jsonb_build_object(
  'labeled_backends',(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND (application_name LIKE 'c5-%' OR application_name LIKE 'c6-%')),
  'open_transactions',(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND (application_name LIKE 'c5-%' OR application_name LIKE 'c6-%') AND xact_start IS NOT NULL),
  'waiters',(SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND (application_name LIKE 'c5-%' OR application_name LIKE 'c6-%') AND wait_event_type IS NOT NULL),
  'prepared_transactions',(SELECT count(*) FROM pg_catalog.pg_prepared_xacts WHERE database=current_database() AND gid ~ '^c[56]-')
)::text;"""

KEY_VISIBILITY_SQL = """SELECT jsonb_build_object(
  'operation_key','f1539000-0000-4000-8000-000000000024',
  'count',count(*),
  'result',min(result::text)::jsonb
)::text FROM public.stock_operations
WHERE operation_key='f1539000-0000-4000-8000-000000000024';"""

KEY23_ABSENT_SQL = "SELECT jsonb_build_object('operation_key','f1539000-0000-4000-8000-000000000023','count',count(*))::text FROM public.stock_operations WHERE operation_key='f1539000-0000-4000-8000-000000000023';"

PRELOCK_SQL = """WITH expected(app,target_kind,target_id) AS (VALUES
  ('c6-s1-holder','grant','f1536000-0000-4000-8000-000000000001'::uuid),
  ('c6-s10-holder','grant','f1536000-0000-4000-8000-000000000001'::uuid)
), live AS (
  SELECT e.*,a.pid,a.backend_xid,a.xact_start,a.state,
    (SELECT count(*) FROM pg_catalog.pg_stat_activity z WHERE z.datname=current_database() AND z.application_name=e.app) label_count,
    (SELECT xmax::text FROM public.scope_grants WHERE id=e.target_id) target_xmax
  FROM expected e JOIN pg_catalog.pg_stat_activity a ON a.datname=current_database() AND a.application_name=e.app
)
SELECT jsonb_build_object('application_name',app,'pid',pid,'backend_xid',backend_xid,'xact_start',xact_start,'state',state,
  'target_kind',target_kind,'target_id',target_id,'target_xmax',target_xmax,
  'checks',jsonb_build_object('one_exact_backend',label_count=1,'transaction_open',backend_xid IS NOT NULL AND xact_start IS NOT NULL,
    'target_xmax_matches_holder',target_xmax=backend_xid::text))::text
FROM live ORDER BY app;"""

DOWN_RECEIVE_SQL = """SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"f1531000-0000-4000-8000-000000000001","role":"authenticated"}',true);
SELECT public.pilot_commit_receipt(
 'f1534000-0000-4000-8000-000000000001','f1535000-0000-4000-8000-000000000001',
 'f1538600-0000-4000-8000-000000000001',
 '{"version":1,"kind":"receive","approval_id":"f1537400-0000-4000-8000-000000000001","package_id":"f1537300-0000-4000-8000-000000000001","package_count":"2","source_ref":"C5 down refusal"}'
);"""


class C5C6Error(base.RunnerError):
    pass


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def exact_hash(value: Any, code: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise C5C6Error(code)
    return value


def parse_json(raw: bytes, code: str) -> Any:
    try:
        return json.loads(raw.decode("utf-8", "strict"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise C5C6Error(code) from error


def exact_file(path: Path, expected_sha256: str, code: str, mode: int | None = None) -> bytes:
    try:
        info = path.lstat()
    except OSError as error:
        raise C5C6Error(code) from error
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or info.st_uid != os.geteuid()
        or path.resolve(strict=True) != path
        or (mode is not None and info.st_mode & 0o777 != mode)
    ):
        raise C5C6Error(code)
    raw = base.read_regular_bytes(path, code)
    if sha256_bytes(raw) != expected_sha256:
        raise C5C6Error(code)
    return raw


def create_private_directory(path: Path) -> None:
    if path.parent.parent != GOAL_ROOT / "runs" or path.name != "private":
        raise C5C6Error("PRIVATE_DIRECTORY_INVALID")
    path.mkdir(mode=0o700)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o777 != 0o700:
        raise C5C6Error("PRIVATE_DIRECTORY_INVALID")


def json_lines(raw: bytes, code: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    try:
        lines = raw.decode("utf-8", "strict").splitlines()
    except UnicodeDecodeError as error:
        raise C5C6Error(code) from error
    for line in lines:
        if not line.strip():
            continue
        value = parse_json(line.strip().encode(), code)
        if not isinstance(value, dict):
            raise C5C6Error(code)
        rows.append(value)
    return rows


def tap_line_forbidden(line: str) -> bool:
    """Reject only real TAP constructs, never a description that happens to spell one.

    TAP gives each of these a syntactic position, so this reads the grammar instead of
    searching whole lines for substrings. A line is judged only if it parses as a test line
    or as `Bail out!`; a failure is the `not` of a test line, and SKIP/TODO count only as the
    trailing `#` directive of a test line -- as a case-insensitive prefix, so `# Skipped:` and
    `# todo later` are directives too. A passing `ok N - ...` whose description contains the
    words "skip" or "todo" without a `#` directive is a pass and must not fail the pack, and a
    line that is not a test line at all (a comment, a plan, YAML content) is never judged.
    Leading indentation is not stripped away first: it is allowed by the grammar because a
    subtest's rows are indented, while YAML diagnostics are removed before this is reached.
    """
    if TAP_BAIL_PATTERN.match(line) is not None:
        return True
    match = TAP_TEST_LINE_PATTERN.match(line)
    if match is None:
        return False
    if match.group("failed") is not None:
        return True
    directive = match.group("directive")
    return directive is not None and TAP_DIRECTIVE_PATTERN.match(directive) is not None


def tap_lines_outside_yaml(lines: list[str]) -> list[str]:
    """Drop the YAML diagnostic blocks, whose content is data about a test and never TAP.

    An unterminated block simply swallows the rest of the pack, which fails the plan and the
    ok-row count below -- the refusal stays closed either way.
    """
    kept: list[str] = []
    in_yaml = False
    after_test_line = False
    for line in lines:
        if in_yaml:
            in_yaml = TAP_YAML_CLOSE_PATTERN.match(line) is None
            continue
        if after_test_line and TAP_YAML_OPEN_PATTERN.match(line) is not None:
            in_yaml = True
            continue
        after_test_line = TAP_TEST_LINE_PATTERN.match(line) is not None
        kept.append(line)
    return kept


def validate_tap(raw: bytes, count: int, code: str) -> dict[str, Any]:
    try:
        kept = tap_lines_outside_yaml(raw.decode("utf-8", "strict").splitlines())
    except UnicodeDecodeError as error:
        raise C5C6Error(code) from error
    lines = [line.strip() for line in kept if line.strip()]
    plans = [line for line in lines if re.fullmatch(rf"1\.\.{count}", line)]
    oks = [line for line in lines if re.fullmatch(r"ok [1-9][0-9]* - .+", line)]
    numbers = [int(re.match(r"ok ([0-9]+)", line).group(1)) for line in oks]
    # Every test-line-grammar row outside YAML must be one of the counted
    # `ok N - description` rows; any other shape (bare `ok`, missing number
    # or description, unexpected indentation) fails closed rather than being
    # silently skipped by the count.
    test_rows = [line for line in kept if TAP_TEST_LINE_PATTERN.match(line)]
    if len(plans) != 1 or len(oks) != count or len(test_rows) != count or numbers != list(range(1, count + 1)) or any(tap_line_forbidden(line) for line in kept):
        raise C5C6Error(code)
    return {"count": count, "sha256": sha256_bytes(raw)}


def validate_cleanup(raw: bytes) -> dict[str, int]:
    value = parse_json(raw.strip(), "CLEANUP_PROJECTION_INVALID")
    expected = {"labeled_backends", "open_transactions", "prepared_transactions", "waiters"}
    if not isinstance(value, dict) or set(value) != expected or any(isinstance(v, bool) or not isinstance(v, int) or v != 0 for v in value.values()):
        raise C5C6Error("CLEANUP_PROJECTION_INVALID")
    return value


def validate_projection(raw: bytes) -> dict[str, Any]:
    value = parse_json(raw.strip(), "C6_PROJECTION_INVALID")
    keys = {"schema", "rows", "operation_effect_counts", "reversals", "posting_sums", "balance_checks", "physical_quantities", "grants", "approvals", "global_invariants"}
    if not isinstance(value, dict) or set(value) != keys or value.get("schema") != "c6-private-projection-v1":
        raise C5C6Error("C6_PROJECTION_INVALID")
    rows = value.get("rows")
    expected_rows = {
        "custody_locations", "stock_operations", "receipts", "receipt_lines", "receipt_line_dispositions",
        "stock_lots", "stock_accounts", "stock_movements", "stock_postings", "stock_balances", "receipt_money_components",
    }
    invariants = value.get("global_invariants")
    if not isinstance(rows, dict) or set(rows) != expected_rows or any(not isinstance(rows[name], list) for name in rows):
        raise C5C6Error("C6_PROJECTION_INVALID")
    if not isinstance(invariants, dict) or not invariants or set(invariants.values()) != {True}:
        raise C5C6Error("C6_PROJECTION_INVALID")
    for key in keys - {"schema", "rows", "global_invariants"}:
        if not isinstance(value[key], list):
            raise C5C6Error("C6_PROJECTION_INVALID")
    return value


def validate_lock_observer(raw: bytes, scenario: str, holder_pid: int | None = None) -> dict[str, Any]:
    rows = json_lines(raw, "C6_LOCK_OBSERVER_INVALID")
    matches = [row for row in rows if row.get("scenario") == scenario]
    if len(rows) != 1 or len(matches) != 1:
        raise C5C6Error("C6_LOCK_OBSERVER_INVALID")
    value = matches[0]
    if set(value) != {"blocking_pids", "checks", "holder", "scenario", "target", "ungranted_locks", "waiter"}:
        raise C5C6Error("C6_LOCK_OBSERVER_INVALID")
    checks = value.get("checks")
    holder = value.get("holder")
    waiter = value.get("waiter")
    if (
        not isinstance(checks, dict)
        or set(checks) != {
            "distinct_backends", "holder_transaction_open", "one_exact_holder", "one_exact_waiter",
            "only_expected_blocker", "target_xmax_matches_holder", "waiter_on_lock",
            "waiter_transactionid_matches_holder",
        }
        or set(checks.values()) != {True}
        or not isinstance(holder, dict)
        or not isinstance(waiter, dict)
        or value.get("blocking_pids") != [holder.get("pid")]
        or holder.get("application_name") != f"c6-{scenario.lower()}-holder"
        or waiter.get("application_name") != f"c6-{scenario.lower()}-waiter"
        or (holder_pid is not None and holder.get("pid") != holder_pid)
        or not isinstance(value.get("ungranted_locks"), list)
        or not value["ungranted_locks"]
    ):
        raise C5C6Error("C6_LOCK_OBSERVER_INVALID")
    return value


def validate_prelock(raw: bytes, application_name: str) -> dict[str, Any]:
    rows = json_lines(raw, "C6_PRELOCK_INVALID")
    matches = [row for row in rows if row.get("application_name") == application_name]
    if len(rows) != 1 or len(matches) != 1:
        raise C5C6Error("C6_PRELOCK_INVALID")
    value = matches[0]
    checks = value.get("checks")
    if not isinstance(checks, dict) or set(checks.values()) != {True} or not isinstance(value.get("pid"), int):
        raise C5C6Error("C6_PRELOCK_INVALID")
    return value


def validate_session_rows(raw: bytes, application_name: str, required_markers: Iterable[str]) -> dict[str, dict[str, Any]]:
    rows = json_lines(raw, "C6_PARTICIPANT_OUTPUT_INVALID")
    expected = tuple(required_markers)
    by_marker: dict[str, dict[str, Any]] = {}
    for row in rows:
        marker = row.get("marker")
        if marker not in expected or marker in by_marker:
            raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
        by_marker[marker] = row
    if tuple(marker for marker in expected if marker in by_marker) != expected or len(by_marker) != len(expected):
        raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
    session = by_marker.get("C6_SESSION")
    if session is not None and (
        session.get("application_name") != application_name
        or not isinstance(session.get("pid"), int)
        or not isinstance(session.get("xid"), str)
    ):
        raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
    ready = by_marker.get("C6_READY")
    if ready is not None and session is not None and (
        ready.get("application_name") != application_name
        or ready.get("pid") != session.get("pid")
        or ready.get("xid") != session.get("xid")
    ):
        raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
    for marker in ("C6_REPLAY", "C6_RETRY"):
        row = by_marker.get(marker)
        if row is not None and (not isinstance(row.get("result"), dict) or (marker == "C6_REPLAY" and row.get("matches_stored") is not True)):
            raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
    return by_marker


def validate_terminal(raw: bytes) -> dict[str, bool]:
    value = parse_json(raw.strip(), "C6_TERMINAL_INVALID")
    keys = {
        "s2_two_receives", "s3_inverse_replacements", "s4_replace_wins", "s5_reverse_wins",
        "s6_approval_revoke_first", "s7_command_first", "s8_retry_once", "s9_lost_ack_once",
        "s10_grant_revoke_first", "s11_command_first", "global_invariants",
    }
    if not isinstance(value, dict) or set(value) != keys or set(value.values()) != {True}:
        raise C5C6Error("C6_TERMINAL_INVALID")
    return value


def participant_argv(pgpass_path: Path, application_name: str | None = None) -> list[str]:
    argv = [str(ENV_PATH), "-i", "LC_ALL=C", f"PGPASSFILE={pgpass_path}"]
    if application_name is not None:
        if application_name not in PARTICIPANT_PROCESS_APPLICATION_NAMES:
            raise C5C6Error("PARTICIPANT_APPLICATION_INVALID")
        argv.extend((f"PGAPPNAME={application_name}", f"PGOPTIONS={PGOPTIONS}"))
    argv.extend((
        str(PSQL_PATH), "-XAtq", "-v", "ON_ERROR_STOP=1", "-w", "-h", "127.0.0.1", "-p", str(HOST_PORT),
        "-U", "postgres", "-d", "postgres", "--file=-",
    ))
    return argv


def file_psql_argv(pgpass_path: Path, path: Path, variables: dict[str, str] | None = None) -> list[str]:
    if path not in set(SOURCE_PATHS.values()):
        raise C5C6Error("SQL_FILE_NOT_FIXED")
    argv = [str(ENV_PATH), "-i", "LC_ALL=C", f"PGPASSFILE={pgpass_path}", str(PSQL_PATH), "-XAtq", "-v", "ON_ERROR_STOP=1", "-w", "-h", "127.0.0.1", "-p", str(HOST_PORT), "-U", "postgres", "-d", "postgres"]
    for key, value in sorted((variables or {}).items()):
        if re.fullmatch(r"c5_(?:apply|revoke|verify|venue_reader_user_id|cost_reader_user_id|sibling_reader_user_id|no_grant_user_id|revoked_reader_user_id)", key) is None:
            raise C5C6Error("PSQL_VARIABLE_INVALID")
        if value not in ("on", "off") and re.fullmatch(r"[0-9a-f-]{36}", value) is None:
            raise C5C6Error("PSQL_VARIABLE_INVALID")
        argv.extend(("--set", f"{key}={value}"))
    argv.extend(("--file", str(path)))
    return argv


def down_psql_argv(pgpass_path: Path, down_path: Path) -> list[str]:
    if down_path not in (DOWN_0152_PATH, DOWN_0153_PATH):
        raise C5C6Error("DOWN_FILE_INVALID")
    return [
        str(ENV_PATH), "-i", "LC_ALL=C", f"PGPASSFILE={pgpass_path}", str(PSQL_PATH), "-XAtq",
        "--set", "ON_ERROR_STOP=1", "--set", "VERBOSITY=verbose", "-w", "-h", "127.0.0.1", "-p", str(HOST_PORT),
        "-U", "postgres", "-d", "postgres", "--command", "BEGIN", "--file", str(FIXTURE_0153_PATH),
        "--command", DOWN_RECEIVE_SQL, "--file", str(down_path), "--command", "SELECT 'C5_DOWN_UNEXPECTED_CONTINUATION';",
    ]


def validate_down_refusal(result: base.CommandResult, sqlstate: str, message: str) -> dict[str, Any]:
    try:
        stderr = result.stderr.decode("utf-8", "strict")
        stdout = result.stdout.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise C5C6Error("C5_DOWN_REFUSAL_INVALID") from error
    if (
        result.returncode == 0
        or result.timed_out
        or "C5_DOWN_UNEXPECTED_CONTINUATION" in stdout
        or stderr.count(f"ERROR:  {sqlstate}: {message}") != 1
        or "FATAL:" in stderr
        or "WARNING:" in stderr
    ):
        raise C5C6Error("C5_DOWN_REFUSAL_INVALID")
    return {"message": message, "sqlstate": sqlstate, "stderr_sha256": sha256_bytes(result.stderr)}


@dataclass
class Participant:
    label: str
    application_name: str
    process: subprocess.Popen[bytes]
    pgid: int
    stdout_path: Path | None
    stderr_path: Path
    stdout_file: Any
    stderr_file: Any
    controlled: bool
    discarded_stdout: bool
    process_application_name: str | None
    started_mono: float
    stdin_open: bool = True


class ParticipantManager:
    def __init__(self, admission: dict[str, Any], runner: base.CommandRunner, pgpass_path: Path):
        self.admission = admission
        self.runner = runner
        self.pgpass_path = pgpass_path
        self.active: dict[str, Participant] = {}
        self.marker_path = Path(admission["paths"]["process_marker"])
        self.marker_identity: tuple[int, int] | None = None

    def _marker_value(self) -> dict[str, Any]:
        return {
            "admission_sha256": self.admission["_admission_sha256"],
            "attempt": self.admission["attempt"],
            "controller_pid": os.getpid(),
            "participants": [
                {"application_name": item.application_name, "label": item.label, "pgid": item.pgid, "pid": item.process.pid}
                for item in sorted(self.active.values(), key=lambda value: value.label)
            ],
            "schema": PROCESS_MARKER_SCHEMA,
            "source_sha256": self.admission["source_sha256"],
        }

    def _publish_marker(self) -> None:
        if not self.active:
            if self.marker_identity is not None:
                tap.unlink_exact(self.marker_path, self.marker_identity, "PROCESS_MARKER_CLEAR_FAILED")
                self.marker_identity = None
            return
        if self.marker_identity is None:
            base.exclusive_json(self.marker_path, self._marker_value())
            self.marker_identity = tap.marker_identity(self.marker_path, "PROCESS_MARKER_INVALID")
        else:
            self.marker_identity = tap.durable_replace_json(self.marker_path, self._marker_value(), self.marker_identity)

    def start(
        self,
        label: str,
        application_name: str,
        source_path: Path,
        *,
        controlled: bool,
        discard_stdout: bool = False,
        process_application_name: str | None = None,
    ) -> Participant:
        if len(self.active) >= MAX_PARTICIPANTS or label in self.active or source_path not in set(SOURCE_PATHS.values()):
            raise C5C6Error("PARTICIPANT_LIMIT_OR_SOURCE_INVALID")
        source = exact_file(source_path, self.admission["source_sha256"][next(key for key, value in SOURCE_PATHS.items() if value == source_path)], "SOURCE_BINDING_INVALID")
        self.runner.sequence += 1
        prefix = f"{self.runner.sequence:03d}-{label}"
        stdout_path = None if discard_stdout else self.runner.private_dir / f"{prefix}.stdout"
        stderr_path = self.runner.private_dir / f"{prefix}.stderr"
        stdout_file = open(os.devnull, "wb") if discard_stdout else self.runner._exclusive(stdout_path)
        stderr_file = self.runner._exclusive(stderr_path)
        started = time.monotonic()
        try:
            process = subprocess.Popen(
                participant_argv(self.pgpass_path, process_application_name), stdin=subprocess.PIPE, stdout=stdout_file,
                stderr=stderr_file, shell=False, close_fds=True, start_new_session=True,
            )
            if process.stdin is None:
                raise C5C6Error("PARTICIPANT_STDIN_INVALID")
            participant = Participant(
                label, application_name, process, process.pid, stdout_path, stderr_path, stdout_file, stderr_file,
                controlled, discard_stdout, process_application_name, started,
            )
            self.active[label] = participant
            self._publish_marker()
            process.stdin.write(source)
            if not source.endswith(b"\n"):
                process.stdin.write(b"\n")
            process.stdin.flush()
            if not controlled:
                process.stdin.close()
                participant.stdin_open = False
            return participant
        except BaseException:
            stdout_file.close()
            stderr_file.close()
            raise

    def output(self, participant: Participant) -> bytes:
        if participant.stdout_path is None:
            return b""
        participant.stdout_file.flush()
        return base.read_regular_bytes(participant.stdout_path, "PARTICIPANT_OUTPUT_INVALID")

    def wait_marker(self, participant: Participant, marker: str) -> dict[str, Any]:
        deadline = min(self.runner.stage_deadline, self.runner.global_deadline, time.monotonic() + MARKER_TIMEOUT_SECONDS)
        while time.monotonic() < deadline:
            if participant.process.poll() is not None:
                break
            rows = json_lines(self.output(participant), "C6_PARTICIPANT_OUTPUT_INVALID")
            matches = [row for row in rows if row.get("marker") == marker]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                break
            time.sleep(0.02)
        raise C5C6Error("C6_PARTICIPANT_MARKER_TIMEOUT")

    def release(self, participant: Participant, command: str) -> None:
        if not participant.controlled or command not in ("COMMIT", "ROLLBACK") or not participant.stdin_open or participant.process.stdin is None:
            raise C5C6Error("PARTICIPANT_RELEASE_INVALID")
        participant.process.stdin.write(f"{command};\n".encode("ascii"))
        participant.process.stdin.flush()
        participant.process.stdin.close()
        participant.stdin_open = False

    def wait(self, participant: Participant, *, check: bool = True, timeout: int = PARTICIPANT_TIMEOUT_SECONDS) -> base.CommandResult:
        timed_out = False
        interrupted = False
        if participant.stdin_open and participant.process.stdin is not None:
            participant.process.stdin.close()
            participant.stdin_open = False
        remaining = min(self.runner.stage_deadline, self.runner.global_deadline) - time.monotonic()
        if remaining <= 0:
            timed_out = True
        try:
            if not timed_out:
                participant.process.wait(timeout=min(timeout, remaining))
        except subprocess.TimeoutExpired:
            timed_out = True
        except BaseException:
            interrupted = True
            raise
        finally:
            if participant.process.poll() is None or tap.process_group_exists(participant.pgid):
                tap.terminate_known_group(self.runner, participant.process, participant.pgid)
                self.runner.active = None
            participant.stdout_file.close()
            participant.stderr_file.close()
        returncode = participant.process.returncode
        stdout = b"" if participant.stdout_path is None else base.read_regular_bytes(participant.stdout_path, "PARTICIPANT_OUTPUT_INVALID")
        stderr = base.read_regular_bytes(participant.stderr_path, "PARTICIPANT_OUTPUT_INVALID")
        stdout_size = 0 if participant.stdout_path is None else participant.stdout_path.stat().st_size
        receipt = {
            "argv": participant_argv(self.pgpass_path, participant.process_application_name),
            "discarded_stdout": participant.discarded_stdout,
            "elapsed_ms": int((time.monotonic() - participant.started_mono) * 1000),
            "interrupted": interrupted,
            "label": participant.label,
            "returncode": returncode,
            "stderr_bytes": participant.stderr_path.stat().st_size,
            "stderr_sha256": base.sha256_path(participant.stderr_path),
            "stdout_bytes": stdout_size,
            "stdout_sha256": sha256_bytes(b"") if participant.stdout_path is None else base.sha256_path(participant.stdout_path),
            "timed_out": timed_out,
            "stage": self.runner.stage,
        }
        self.runner.receipts.append(receipt)
        self.active.pop(participant.label, None)
        self._publish_marker()
        if stdout_size > MAX_CAPTURE_BYTES or len(stderr) > MAX_CAPTURE_BYTES:
            raise C5C6Error("PARTICIPANT_OUTPUT_TOO_LARGE")
        if timed_out:
            raise C5C6Error("PARTICIPANT_TIMEOUT")
        if check and returncode != 0:
            raise C5C6Error("PARTICIPANT_FAILED")
        return base.CommandResult(returncode, stdout, stderr, timed_out)

    def terminate_all(self) -> None:
        pending: BaseException | None = None
        for participant in list(self.active.values()):
            try:
                if participant.stdin_open and participant.process.stdin is not None:
                    participant.process.stdin.close()
                    participant.stdin_open = False
                tap.terminate_known_group(self.runner, participant.process, participant.pgid)
                self.runner.active = None
                participant.stdout_file.close()
                participant.stderr_file.close()
                if tap.process_group_exists(participant.pgid):
                    raise C5C6Error("PROCESS_GROUP_UNRESOLVED")
                self.active.pop(participant.label, None)
            except BaseException as error:
                pending = pending or error
        try:
            self._publish_marker()
        except BaseException as error:
            pending = pending or error
        if pending is not None:
            raise pending


def read_bound_json(spec: Any, code: str, mode: int = 0o600) -> tuple[dict[str, Any], bytes]:
    binding = base.exact_keys(spec, ("path", "sha256"), code)
    raw = exact_file(Path(binding["path"]), exact_hash(binding["sha256"], code), code, mode)
    value = parse_json(raw, code)
    if not isinstance(value, dict):
        raise C5C6Error(code)
    return value, raw


def validate_auth_binding(value: Any) -> dict[str, Any]:
    """Format-only validation of the operator-supplied C5 Auth three-file binding.

    The controller never invents these digests or the independent review receipt; it only
    proves the operator handed over exactly three lowercase SHA-256 values and one absolute
    review path, and later proves the bytes on disk match them.
    """
    binding = base.exact_keys(value, ("review", "schema", "source_sha256"), "AUTH_BINDING_INVALID")
    if binding["schema"] != AUTH_BINDING_FILE_SCHEMA:
        raise C5C6Error("AUTH_BINDING_INVALID")
    hashes = base.exact_keys(binding["source_sha256"], AUTH_BOUND_SOURCE_KEYS, "AUTH_BINDING_INVALID")
    for name in AUTH_BOUND_SOURCE_KEYS:
        exact_hash(hashes[name], "AUTH_BINDING_INVALID")
    review = base.exact_keys(binding["review"], ("path", "sha256"), "AUTH_BINDING_INVALID")
    if not isinstance(review["path"], str) or not Path(review["path"]).is_absolute():
        raise C5C6Error("AUTH_BINDING_INVALID")
    exact_hash(review["sha256"], "AUTH_BINDING_INVALID")
    return {"review": review, "schema": binding["schema"], "source_sha256": hashes}


def read_auth_binding(path: Path, expected_sha256: str) -> dict[str, Any]:
    if not path.is_absolute():
        raise C5C6Error("AUTH_BINDING_PATH_INVALID")
    exact_hash(expected_sha256, "AUTH_BINDING_HASH_INVALID")
    raw = exact_file(path, expected_sha256, "AUTH_BINDING_FILE_INVALID", 0o600)
    return validate_auth_binding(parse_json(raw, "AUTH_BINDING_FILE_INVALID"))


def effective_source_hashes(auth_binding: dict[str, Any] | None) -> dict[str, str]:
    if auth_binding is None:
        return dict(FIXED_SOURCE_HASHES)
    return {**FIXED_SOURCE_HASHES, **auth_binding["source_sha256"]}


def validate_source_bindings(admission: dict[str, Any], fixed: dict[str, str] | None = None) -> dict[str, str]:
    fixed = dict(FIXED_SOURCE_HASHES if fixed is None else fixed)
    if any(name not in fixed for name in AUTH_BOUND_SOURCE_KEYS):
        raise C5C6Error("AUTH_BINDING_REQUIRED")
    hashes = base.exact_keys(admission["source_sha256"], tuple(sorted(SOURCE_PATHS)), "SOURCE_BINDING_INVALID")
    for name, path in SOURCE_PATHS.items():
        expected = exact_hash(hashes[name], "SOURCE_BINDING_INVALID")
        fixed_value = fixed.get(name)
        if (fixed_value is not None and expected != fixed_value) or base.sha256_path(path) != expected:
            raise C5C6Error("SOURCE_BINDING_INVALID")
    contract_specs = base.exact_keys(admission["contracts"], tuple(sorted(CONTRACTS)), "CONTRACT_BINDING_INVALID")
    for name, (path, digest) in CONTRACTS.items():
        if contract_specs[name] != {"path": str(path), "sha256": digest}:
            raise C5C6Error("CONTRACT_BINDING_INVALID")
        exact_file(path, digest, "CONTRACT_BINDING_INVALID")
    return hashes


def validate_source_review(admission: dict[str, Any], auth_binding: dict[str, Any] | None = None) -> dict[str, Any]:
    if auth_binding is not None and admission["receipts"]["auth_fixture_review"] != auth_binding["review"]:
        raise C5C6Error("AUTH_SOURCE_REVIEW_INVALID")
    review, _ = read_bound_json(admission["receipts"]["controller_source_review"], "SOURCE_REVIEW_INVALID")
    expected = {
        "auth_fixture_review_sha256": admission["receipts"]["auth_fixture_review"]["sha256"],
        "auth_fixture_sql_sha256": admission["source_sha256"]["c5_auth_sql"],
        "auth_helper_sha256": admission["source_sha256"]["c5_auth_helper"],
        "c6_review_sha256": CONTRACTS["c6_review"][1],
        "controller_sha256": admission["source_sha256"]["controller"],
        "controller_test_sha256": admission["source_sha256"]["controller_test"],
        "plan_sha256": CONTRACTS["plan"][1],
        "role": "independent",
        "schema": SOURCE_REVIEW_SCHEMA,
        "verdict": "PASS",
    }
    if review != expected:
        raise C5C6Error("SOURCE_REVIEW_INVALID")
    auth_review_spec = base.exact_keys(admission["receipts"]["auth_fixture_review"], ("path", "sha256"), "AUTH_SOURCE_REVIEW_INVALID")
    if Path(auth_review_spec["path"]) != C5_AUTH_REVIEW_PATH:
        raise C5C6Error("AUTH_SOURCE_REVIEW_INVALID")
    raw = exact_file(C5_AUTH_REVIEW_PATH, exact_hash(auth_review_spec["sha256"], "AUTH_SOURCE_REVIEW_INVALID"), "AUTH_SOURCE_REVIEW_INVALID")
    try:
        text = raw.decode("utf-8", "strict")
    except UnicodeDecodeError as error:
        raise C5C6Error("AUTH_SOURCE_REVIEW_INVALID") from error
    if "PASS_SOURCE_ONLY" not in text or any(token in text for token in ("VERDICT: REVISE", "VERDICT: FAIL")):
        raise C5C6Error("AUTH_SOURCE_REVIEW_INVALID")
    return review


def validate_python_and_tools(admission: dict[str, Any], runner: base.CommandRunner) -> None:
    try:
        types.validate_tools(admission, runner)
    except (base.RunnerError, types.TypesError) as error:
        raise C5C6Error(error.code) from error
    if os.environ.get("PATH") != EXPECTED_PATH:
        raise C5C6Error("TOOLS_INVALID")


def validate_bootstrap_native_tap_and_c8(admission: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    try:
        bootstrap = c7.validate_bootstrap_receipt(admission["bootstrap"])
        database = base.exact_keys(
            admission["database"],
            (
                "container_id", "container_selected_sha256", "image_id", "image_ref", "network_id",
                "network_selected_sha256", "repo_digest", "volume_destination", "volume_name", "volume_selected_sha256",
            ),
            "DATABASE_BINDING_INVALID",
        )
        native_tap = c7.validate_native_tap_receipt(
            admission["native_tap"], admission["bootstrap"]["result_sha256"], database
        )
    except (base.RunnerError, c7.C7Error) as error:
        raise C5C6Error(error.code) from error
    c8, _ = read_bound_json(admission["c8"], "C8_BINDING_INVALID")
    generated = c8.get("generated")
    if (
        c8.get("schema") != types.RESULT_SCHEMA
        or c8.get("status") != "PASS"
        or c8.get("failure_code") is not None
        or c8.get("profile") != SOURCE_PROFILE
        or c8.get("project_id") != SOURCE_PROJECT
        or c8.get("bootstrap_result_sha256") != admission["bootstrap"]["result_sha256"]
        or c8.get("native_tap_result_sha256") != admission["native_tap"]["sha256"]
        or c8.get("credential_removed") is not True
        or c8.get("process_group_empty") is not True
        or c8.get("helper_absent") is not True
        or c8.get("helper_marker_path") is not None
        or c8.get("promotion_marker_path") is not None
        or not isinstance(generated, dict)
        or generated.get("artifact_sha256") is None
        or c8.get("target_fingerprint") != native_tap.get("fingerprint")
    ):
        raise C5C6Error("C8_BINDING_INVALID")
    return bootstrap, native_tap, c8


def validate_c7_binding(admission: dict[str, Any]) -> dict[str, Any]:
    c7_binding = base.exact_keys(admission["c7"], ("admission", "proof", "result", "target_final"), "C7_BINDING_INVALID")
    original, _ = read_bound_json(c7_binding["admission"], "C7_BINDING_INVALID")
    result, _ = read_bound_json(c7_binding["result"], "C7_BINDING_INVALID")
    proof, _ = read_bound_json(c7_binding["proof"], "C7_BINDING_INVALID")
    target_final, _ = read_bound_json(c7_binding["target_final"], "C7_BINDING_INVALID")
    original_paths = original.get("paths")
    if not isinstance(original_paths, dict):
        raise C5C6Error("C7_BINDING_INVALID")
    deterministic_target = Path(original_paths.get("private_dir", "")) / "target-final-complete.json"
    if (
        original.get("schema") != c7.ADMISSION_SCHEMA
        or original.get("verdict") != "PASS"
        or Path(c7_binding["target_final"]["path"]) != deterministic_target
        or result.get("schema") != c7.RESULT_SCHEMA
        or result.get("status") != "PASS"
        or result.get("failure_code") is not None
        or result.get("live_proof") is not True
        or result.get("source_stopped") is not True
        or result.get("target_stopped") is not True
        or result.get("proof_path") != c7_binding["proof"]["path"]
        or result.get("proof_sha256") != c7_binding["proof"]["sha256"]
        or proof.get("profiles") != original.get("profiles")
        or proof.get("profiles") != {
            "source": {"api_url": API_URL, "network": SOURCE_NETWORK, "profile": SOURCE_PROFILE, "project_id": SOURCE_PROJECT, "workdir": str(SOURCE_WORKDIR)},
            "restore": {"api_url": API_URL, "network": RESTORE_NETWORK, "profile": RESTORE_PROFILE, "project_id": RESTORE_PROJECT, "workdir": str(RESTORE_WORKDIR)},
        }
        or not isinstance(proof.get("criterion_matrix"), dict)
        or set(proof["criterion_matrix"].values()) != {True}
        # The admission binds C7's resource contract, which the shared runtime consumes; the
        # proof separately records the observed container/volume identities of that generation.
        or admission.get("restore_resources") != original.get("restore_resources")
        or not isinstance(proof.get("restore_resources"), dict)
        or sorted(proof["restore_resources"]) != ["containers", "volumes"]
        or proof.get("source_volumes") != admission.get("source_volumes")
        or original.get("protected_resources") != admission.get("protected_resources")
        or proof.get("target_evidence", {}).get("sha256") != c7.evidence_identity({"value": target_final})
        or c7_binding["target_final"]["sha256"] != proof.get("target_evidence", {}).get("sha256")
    ):
        raise C5C6Error("C7_BINDING_INVALID")
    fingerprint_sha256 = exact_hash(proof.get("target_fingerprint_sha256"), "C7_BINDING_INVALID")
    catalog = target_final.get("catalog")
    if not isinstance(catalog, dict):
        raise C5C6Error("C7_BINDING_INVALID")
    try:
        c7.validate_catalog_migration_history(catalog)
        c7.validate_application_role(catalog)
    except c7.C7Error as error:
        raise C5C6Error(error.code) from error
    migration_sha256 = sha256_bytes(base.json_bytes(catalog["migration_history"]))
    return {
        "admission": original,
        "catalog": catalog,
        "migration_sha256": migration_sha256,
        "proof": proof,
        "restore_observed": proof["restore_resources"],
        "result": result,
        "target_final": target_final,
        "target_fingerprint_sha256": fingerprint_sha256,
    }


def validate_paths(admission: dict[str, Any], admission_path: Path) -> dict[str, Any]:
    paths = base.exact_keys(
        admission["paths"],
        ("cleanup_marker", "journal", "private_dir", "process_marker", "proof_dir", "restored_binding", "result_path", "state_root"),
        "PATHS_INVALID",
    )
    attempt = admission["attempt"]
    state_root = GOAL_ROOT / "runs" / attempt
    private_dir = state_root / "private"
    proof_dir = state_root / "proof"
    if (
        admission_path != state_root / "admission.json"
        or Path(paths["state_root"]) != state_root
        or Path(paths["private_dir"]) != private_dir
        or Path(paths["proof_dir"]) != proof_dir
        or Path(paths["result_path"]) != proof_dir / "c5-c6-result.json"
        or Path(paths["process_marker"]) != GOAL_ROOT / "private/fresh-database-c5-c6-process-active.json"
        or Path(paths["cleanup_marker"]) != GOAL_ROOT / "private/fresh-database-c5-c6-pgtap-cleanup-required.json"
    ):
        raise C5C6Error("PATHS_INVALID")
    base.exact_directory(state_root, "PATHS_INVALID")
    if state_root.stat().st_uid != os.geteuid() or state_root.stat().st_mode & 0o022:
        raise C5C6Error("PATHS_INVALID")
    if sorted(item.name for item in state_root.iterdir()) != ["admission.json"]:
        raise C5C6Error("OUTPUT_NOT_FRESH")
    if admission["action"] == "recover-post-c7-c5-c6":
        recovery = admission["recovery"]
        original_attempt = recovery["original_attempt"]
        original_private = GOAL_ROOT / "runs" / original_attempt / "private"
        if Path(paths["journal"]) != original_private / "journal.json" or Path(paths["restored_binding"]) != original_private / "restored-target-binding.json":
            raise C5C6Error("PATHS_INVALID")
    else:
        if Path(paths["journal"]) != private_dir / "journal.json" or Path(paths["restored_binding"]) != private_dir / "restored-target-binding.json":
            raise C5C6Error("PATHS_INVALID")
    return paths


def validate_protected_contract(value: Any) -> None:
    if not isinstance(value, list) or not value or len(value) > base.MAX_PROTECTED_RESOURCES:
        raise C5C6Error("PROTECTED_CONTRACT_INVALID")
    identities: set[tuple[str, str]] = set()
    for item in value:
        resource = base.exact_keys(item, ("canonical_sha256", "kind", "name"), "PROTECTED_CONTRACT_INVALID")
        identity = (resource["kind"], resource["name"])
        if resource["kind"] not in ("container", "network", "volume") or identity in identities:
            raise C5C6Error("PROTECTED_CONTRACT_INVALID")
        exact_hash(resource["canonical_sha256"], "PROTECTED_CONTRACT_INVALID")
        identities.add(identity)


def validate_admission(
    value: Any, admission_path: Path, admission_sha256: str, *,
    auth_binding: dict[str, Any] | None = None, expected_action: str | None = None,
) -> dict[str, Any]:
    admission = base.exact_keys(
        value,
        (
            "action", "attempt", "bootstrap", "c7", "c8", "capacity", "contracts", "database", "deadline_epoch",
            "lease", "limits", "native_tap", "network_state", "paths", "protected_resources", "receipts", "recovery",
            "restore_resources", "schema", "source_sha256", "source_volumes", "tools", "verdict",
        ),
        "ADMISSION_FIELDS_INVALID",
    )
    action = admission["action"]
    attempt = admission["attempt"]
    if expected_action is not None and action != expected_action:
        raise C5C6Error("ACTION_MISMATCH")
    if (
        admission["schema"] != ADMISSION_SCHEMA
        or admission["verdict"] != "PASS"
        or action not in ACTIONS
        or not isinstance(attempt, str)
        or (RECOVERY_ATTEMPT_RE.fullmatch(attempt) if action == "recover-post-c7-c5-c6" else ATTEMPT_RE.fullmatch(attempt)) is None
        or admission["limits"] != EXPECTED_LIMITS
        or admission["capacity"] != EXPECTED_CAPACITY
        or isinstance(admission["deadline_epoch"], bool)
        or not isinstance(admission["deadline_epoch"], int)
        or admission["deadline_epoch"] - int(time.time()) < MIN_REMAINING_SECONDS
    ):
        raise C5C6Error("ADMISSION_IDENTITY_INVALID")
    try:
        base.validate_capacity_contract(admission["capacity"])
        validate_protected_contract(admission["protected_resources"])
    except base.RunnerError as error:
        raise C5C6Error(error.code) from error
    lease = base.exact_keys(admission["lease"], ("device", "inode", "path", "sha256"), "LEASE_BINDING_INVALID")
    if lease["path"] != str(base.LEASE_PATH) or any(isinstance(lease[key], bool) or not isinstance(lease[key], int) for key in ("device", "inode")):
        raise C5C6Error("LEASE_BINDING_INVALID")
    exact_hash(lease["sha256"], "LEASE_BINDING_INVALID")
    receipts = base.exact_keys(admission["receipts"], ("auth_fixture_review", "controller_source_review"), "RECEIPTS_INVALID")
    if Path(receipts["controller_source_review"].get("path", "")) != SOURCE_REVIEW_PATH:
        raise C5C6Error("SOURCE_REVIEW_INVALID")
    paths = validate_paths(admission, admission_path)
    validate_source_bindings(admission, effective_source_hashes(auth_binding))
    validate_source_review(admission, auth_binding)
    if action == "pre-c7-c5":
        if any(admission[key] is not None for key in ("c7", "network_state", "recovery", "restore_resources", "source_volumes")):
            raise C5C6Error("ACTION_BINDING_INVALID")
        validate_bootstrap_native_tap_and_c8(admission)
    else:
        if any(admission[key] is not None for key in ("bootstrap", "c8", "database", "native_tap")):
            raise C5C6Error("ACTION_BINDING_INVALID")
        c7_value = validate_c7_binding(admission)
        network_state = base.exact_keys(admission["network_state"], ("id", "selected_sha256", "state"), "NETWORK_STATE_INVALID")
        if network_state["state"] not in ("absent", "exact"):
            raise C5C6Error("NETWORK_STATE_INVALID")
        if network_state["state"] == "absent" and (network_state["id"] is not None or network_state["selected_sha256"] is not None):
            raise C5C6Error("NETWORK_STATE_INVALID")
        if network_state["state"] == "exact":
            if not isinstance(network_state["id"], str) or re.fullmatch(r"[0-9a-f]{64}", network_state["id"]) is None:
                raise C5C6Error("NETWORK_STATE_INVALID")
            exact_hash(network_state["selected_sha256"], "NETWORK_STATE_INVALID")
            if network_state != {"id": c7_value["proof"]["restore_network"]["id"], "selected_sha256": c7_value["proof"]["restore_network"]["selected_sha256"], "state": "exact"}:
                raise C5C6Error("NETWORK_STATE_INVALID")
        if action == "post-c7-c5-c6":
            if admission["recovery"] is not None:
                raise C5C6Error("ACTION_BINDING_INVALID")
        else:
            recovery = base.exact_keys(
                admission["recovery"],
                (
                    "auth_state_path", "journal_sha256", "original_admission_path", "original_admission_sha256",
                    "original_attempt", "original_result_path", "original_result_sha256", "pending_scenario_state",
                ),
                "RECOVERY_BINDING_INVALID",
            )
            validate_pending_scenario_state(recovery["pending_scenario_state"])
            if ATTEMPT_RE.fullmatch(recovery["original_attempt"] or "") is None or not recovery["original_attempt"].startswith("fresh-db-20260908-post-c7-c5-c6-"):
                raise C5C6Error("RECOVERY_BINDING_INVALID")
            original_path = GOAL_ROOT / "runs" / recovery["original_attempt"] / "admission.json"
            original_result = GOAL_ROOT / "runs" / recovery["original_attempt"] / "proof/c5-c6-result.json"
            if Path(recovery["original_admission_path"]) != original_path or Path(recovery["original_result_path"]) != original_result:
                raise C5C6Error("RECOVERY_BINDING_INVALID")
            failed_result = original_result_value(admission)
            original_admission_sha256 = exact_hash(recovery["original_admission_sha256"], "RECOVERY_BINDING_INVALID")
            original_raw = exact_file(original_path, original_admission_sha256, "RECOVERY_BINDING_INVALID", 0o600)
            original = parse_json(original_raw, "RECOVERY_BINDING_INVALID")
            if not isinstance(original, dict) or original.get("action") != "post-c7-c5-c6" or original.get("c7") != admission["c7"] or original.get("source_sha256") != admission["source_sha256"]:
                raise C5C6Error("RECOVERY_BINDING_INVALID")
            journal_raw = exact_file(Path(paths["journal"]), exact_hash(recovery["journal_sha256"], "RECOVERY_BINDING_INVALID"), "RECOVERY_BINDING_INVALID", 0o600)
            try:
                pending_step = resume_plan(parse_json(journal_raw, "RECOVERY_BINDING_INVALID"))["pending_step"]
            except C5C6Error as error:
                raise C5C6Error("RECOVERY_BINDING_INVALID") from error
            if pending_step is not None and pending_step not in C6_SCENARIOS:
                idempotent_c6_step_reason(pending_step)
            original_private = GOAL_ROOT / "runs" / recovery["original_attempt"] / "private"
            state_path = recovery["auth_state_path"]
            if state_path is not None and (
                not isinstance(state_path, str) or Path(state_path).parent != original_private
            ):
                raise C5C6Error("RECOVERY_BINDING_INVALID")
    admission["_admission_sha256"] = admission_sha256
    return admission


def read_admission(
    path: Path, expected_sha256: str, *,
    auth_binding: dict[str, Any] | None = None, expected_action: str | None = None,
) -> dict[str, Any]:
    if path.name != "admission.json" or path.parent.parent != GOAL_ROOT / "runs":
        raise C5C6Error("ADMISSION_PATH_INVALID")
    exact_hash(expected_sha256, "ADMISSION_HASH_INVALID")
    raw = exact_file(path, expected_sha256, "ADMISSION_FILE_INVALID", 0o600)
    value = parse_json(raw, "ADMISSION_FILE_INVALID")
    return validate_admission(
        value, path, expected_sha256, auth_binding=auth_binding, expected_action=expected_action,
    )


def marker_gate(admission: dict[str, Any]) -> None:
    path = Path(admission["paths"]["process_marker"])
    present = path.exists() or path.is_symlink()
    if admission["action"] != "recover-post-c7-c5-c6":
        if present:
            raise C5C6Error("RECOVERY_REQUIRED")
        return
    if not present:
        return
    raw = exact_file(path, base.sha256_path(path), "PROCESS_MARKER_INVALID", 0o600)
    value = parse_json(raw, "PROCESS_MARKER_INVALID")
    recovery = admission["recovery"]
    if (
        not isinstance(value, dict)
        or value.get("schema") != PROCESS_MARKER_SCHEMA
        or value.get("attempt") != recovery["original_attempt"]
        or value.get("admission_sha256") != recovery["original_admission_sha256"]
        or value.get("source_sha256") != admission["source_sha256"]
        or not isinstance(value.get("participants"), list)
    ):
        raise C5C6Error("PROCESS_MARKER_INVALID")
    for item in value["participants"]:
        if not isinstance(item, dict) or set(item) != {"application_name", "label", "pgid", "pid"} or isinstance(item["pgid"], bool) or not isinstance(item["pgid"], int) or item["pgid"] < 2:
            raise C5C6Error("PROCESS_MARKER_INVALID")
        if tap.process_group_exists(item["pgid"]):
            # A recycled or still-live process group cannot be safely attributed after a crash.
            raise C5C6Error("PROCESS_MARKER_LIVE_IDENTITY_UNCERTAIN")
    tap.unlink_exact(path, tap.marker_identity(path, "PROCESS_MARKER_INVALID"), "PROCESS_MARKER_CLEAR_FAILED")


def journal_value(
    admission: dict[str, Any], phase: str, next_step: int, projection_sha256: str | None,
    auth_state_sha256: str | None, revoked: bool, restored_binding_sha256: str,
    auth_binding_sha256: str, auth_state_path: str | None = None,
) -> dict[str, Any]:
    original_attempt = admission["recovery"]["original_attempt"] if admission["action"] == "recover-post-c7-c5-c6" else admission["attempt"]
    original_admission_sha256 = admission["recovery"]["original_admission_sha256"] if admission["action"] == "recover-post-c7-c5-c6" else admission["_admission_sha256"]
    return {
        "auth_binding_sha256": auth_binding_sha256,
        "auth_state_path": auth_state_path,
        "auth_state_sha256": auth_state_sha256,
        "c7_proof_sha256": admission["c7"]["proof"]["sha256"],
        "next_step": next_step,
        "original_admission_sha256": original_admission_sha256,
        "original_attempt": original_attempt,
        "phase": phase,
        "projection_sha256": projection_sha256,
        "restored_binding_sha256": restored_binding_sha256,
        "revoked": revoked,
        "schema": JOURNAL_SCHEMA,
        "source_sha256": admission["source_sha256"],
    }


def write_or_replace_journal(path: Path, value: dict[str, Any], identity: tuple[int, int] | None) -> tuple[int, int]:
    if identity is None:
        base.exclusive_json(path, value)
        return tap.marker_identity(path, "JOURNAL_INVALID")
    return tap.durable_replace_json(path, value, identity)


def validate_journal(admission: dict[str, Any], restored_binding_sha256: str) -> tuple[dict[str, Any], tuple[int, int]]:
    path = Path(admission["paths"]["journal"])
    expected_sha = admission["recovery"]["journal_sha256"]
    raw = exact_file(path, expected_sha, "JOURNAL_INVALID", 0o600)
    value = parse_json(raw, "JOURNAL_INVALID")
    if not isinstance(value, dict) or set(value) != {
        "auth_binding_sha256", "auth_state_path", "auth_state_sha256", "c7_proof_sha256", "next_step",
        "original_admission_sha256", "original_attempt", "phase", "projection_sha256",
        "restored_binding_sha256", "revoked", "schema", "source_sha256",
    }:
        raise C5C6Error("JOURNAL_INVALID")
    if (
        value["schema"] != JOURNAL_SCHEMA
        or value["original_attempt"] != admission["recovery"]["original_attempt"]
        or value["original_admission_sha256"] != admission["recovery"]["original_admission_sha256"]
        or value["c7_proof_sha256"] != admission["c7"]["proof"]["sha256"]
        or value["restored_binding_sha256"] != restored_binding_sha256
        or value["source_sha256"] != admission["source_sha256"]
        or re.fullmatch(r"[0-9a-f]{64}", value["auth_binding_sha256"] or "") is None
        or isinstance(value["next_step"], bool)
        or not isinstance(value["next_step"], int)
        or not 0 <= value["next_step"] <= len(C6_STEPS)
        or not isinstance(value["revoked"], bool)
        or value["phase"] not in JOURNAL_PHASES
        or (value["projection_sha256"] is not None and re.fullmatch(r"[0-9a-f]{64}", value["projection_sha256"]) is None)
        or (value["auth_state_sha256"] is not None and re.fullmatch(r"[0-9a-f]{64}", value["auth_state_sha256"]) is None)
        or (value["auth_state_path"] is None) != (value["auth_state_sha256"] is None)
        or (
            value["auth_state_path"] is not None
            and (not isinstance(value["auth_state_path"], str) or not Path(value["auth_state_path"]).is_absolute())
        )
    ):
        raise C5C6Error("JOURNAL_INVALID")
    return value, tap.marker_identity(path, "JOURNAL_INVALID")


@dataclass(frozen=True)
class OverlapSpec:
    scenario: str
    holder: Path
    waiter: Path
    holder_markers: tuple[str, ...]
    waiter_markers: tuple[str, ...]
    controlled_holder: bool = True
    frozen_holder_app: str | None = None
    post: Path | None = None
    frozen_waiter_app: str | None = None


OVERLAPS = {
    "S1": OverlapSpec(
        "S1", FROZEN_RECEIVE_HOLDER, FROZEN_RECEIVE_WAITER, (), (), False, "c6-s1-holder",
        FROZEN_ASSERTIONS, "c6-s1-waiter",
    ),
    "S2": OverlapSpec("S2", C6_ROOT / "s02-holder.sql", C6_ROOT / "s02-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION", "C6_RESULT")),
    "S3": OverlapSpec("S3", C6_ROOT / "s03-holder.sql", C6_ROOT / "s03-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION", "C6_RESULT")),
    "S4": OverlapSpec("S4", C6_ROOT / "s04-holder.sql", C6_ROOT / "s04-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION", "C6_EXPECTED_ERROR")),
    "S5": OverlapSpec("S5", C6_ROOT / "s05-holder.sql", C6_ROOT / "s05-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION", "C6_EXPECTED_ERROR")),
    "S6": OverlapSpec("S6", C6_ROOT / "s06-holder.sql", C6_ROOT / "s06-waiter.sql", ("C6_SESSION", "C6_READY"), ("C6_SESSION", "C6_EXPECTED_ERROR")),
    "S7": OverlapSpec("S7", C6_ROOT / "s07-holder.sql", C6_ROOT / "s07-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION",), True, None, C6_ROOT / "s07-post.sql"),
    "S10": OverlapSpec("S10", FROZEN_REVOKE_HOLDER, C6_ROOT / "s10-waiter.sql", (), ("C6_SESSION", "C6_EXPECTED_ERROR"), False, "c6-s10-holder"),
    "S11": OverlapSpec("S11", C6_ROOT / "s11-holder.sql", C6_ROOT / "s11-waiter.sql", ("C6_SESSION", "C6_RESULT", "C6_READY"), ("C6_SESSION",), True, None, C6_ROOT / "s11-post.sql"),
}

C6_STEPS = (
    "fixture", "S1", "S2", "setup-S3", "S3", "setup-S4-S5", "S4", "S5", "S6",
    "setup-S7", "S7", "S8", "S9", "S10", "S11", "terminal",
)
C6_SCENARIOS = ("S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10", "S11")
IDEMPOTENT_C6_STEPS = {
    "terminal": "captures the final projection and executes read-only terminal assertions after S1-S11",
}
AUTH_PHASE_ORDER = (
    "target-bound", "auth-created", "auth-applied", "auth-pre-revocation", "auth-revoked", "auth-complete",
)
AUTH_STEPS = ("auth-create", "sql-apply", "pre-revocation", "sql-revoke", "post-revocation")
RESUME_CLASSES = ("run", "assertions-only", "post-revocation-denial-only", "finish-revocation")
RESUME_STATE_KEYS = (
    "command_committed", "keys_absent", "partial_effect", "planned_revocation_present", "revocation_committed",
    "terminal_present", "unexpected_key", "unowned_blocker", "waiter_outcome_present",
)
JOURNAL_PHASES = {
    *AUTH_PHASE_ORDER,
    *(f"c6-{step}-started" for step in C6_STEPS),
    *(f"c6-{step}-complete" for step in C6_STEPS),
    "verified",
}


def fixed_schedule() -> tuple[str, ...]:
    return C6_STEPS


def remaining_c6_steps(start_index: int) -> tuple[str, ...]:
    if isinstance(start_index, bool) or not isinstance(start_index, int) or not 0 <= start_index <= len(C6_STEPS):
        raise C5C6Error("JOURNAL_INVALID")
    return C6_STEPS[start_index:]


def resume_plan(journal: dict[str, Any]) -> dict[str, Any]:
    """Classify one durable journal into the exact remaining Auth and C6 work."""
    if not isinstance(journal, dict):
        raise C5C6Error("JOURNAL_INVALID")
    phase = journal.get("phase")
    next_step = journal.get("next_step")
    if phase not in JOURNAL_PHASES or isinstance(next_step, bool) or not isinstance(next_step, int):
        raise C5C6Error("JOURNAL_INVALID")
    if phase in AUTH_PHASE_ORDER:
        if next_step != 0:
            raise C5C6Error("JOURNAL_INVALID")
        index = AUTH_PHASE_ORDER.index(phase)
        return {
            "auth_steps": AUTH_STEPS[index:],
            "c6_steps": remaining_c6_steps(0),
            "complete": False,
            "credentials_retained": phase != "auth-complete",
            "pending_step": None,
            "phase": phase,
        }
    if phase == "verified":
        if next_step != len(C6_STEPS):
            raise C5C6Error("JOURNAL_INVALID")
        return {
            "auth_steps": (), "c6_steps": (), "complete": True, "credentials_retained": False,
            "pending_step": None, "phase": phase,
        }
    if phase.endswith("-started"):
        # The attempt died inside this step. It may have committed, so it is never re-executed
        # blindly: the recovery admission must classify it first.
        step = phase.removeprefix("c6-").removesuffix("-started")
        if step not in C6_STEPS or next_step != C6_STEPS.index(step):
            raise C5C6Error("JOURNAL_INVALID")
        return {
            "auth_steps": (),
            "c6_steps": remaining_c6_steps(next_step),
            "complete": False,
            "credentials_retained": False,
            "pending_step": step,
            "phase": phase,
        }
    step = phase.removeprefix("c6-").removesuffix("-complete")
    if step not in C6_STEPS or next_step != C6_STEPS.index(step) + 1:
        raise C5C6Error("JOURNAL_INVALID")
    return {
        "auth_steps": (),
        "c6_steps": remaining_c6_steps(next_step),
        "complete": False,
        "credentials_retained": False,
        "pending_step": None,
        "phase": phase,
    }


def classify_scenario_resume(scenario: str, state: Any) -> str:
    """Apply only the four resume classifications approved by the execution contract."""
    if scenario not in C6_SCENARIOS or not isinstance(state, dict) or set(state) != set(RESUME_STATE_KEYS):
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    if any(not isinstance(state[key], bool) for key in RESUME_STATE_KEYS):
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    if state["partial_effect"] or state["unexpected_key"] or state["unowned_blocker"]:
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    if state["terminal_present"]:
        return "assertions-only"
    if state["revocation_committed"] and not state["waiter_outcome_present"]:
        return "post-revocation-denial-only"
    if state["command_committed"] and not state["planned_revocation_present"]:
        return "finish-revocation"
    if state["keys_absent"] and not state["command_committed"] and not state["revocation_committed"]:
        return "run"
    raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")


def validate_pending_scenario_state(value: Any) -> dict[str, bool] | None:
    """The recovery admission classifies a started-but-incomplete scenario; absence means none."""
    if value is None:
        return None
    state = base.exact_keys(value, RESUME_STATE_KEYS, "RECOVERY_BINDING_INVALID")
    if any(not isinstance(state[key], bool) for key in RESUME_STATE_KEYS):
        raise C5C6Error("RECOVERY_BINDING_INVALID")
    return state


def idempotent_c6_step_reason(step: str) -> str:
    reason = IDEMPOTENT_C6_STEPS.get(step)
    if step not in C6_STEPS or step in C6_SCENARIOS or not isinstance(reason, str) or not reason:
        raise C5C6Error("C6_RESUME_STEP_NOT_IDEMPOTENT")
    return reason


def resume_step_files(step: str, classification: str) -> tuple[Path, ...]:
    """The exact fixed files a classified, already-started scenario may still execute.

    `run` re-executes the whole schedule through the normal path and `assertions-only` executes
    nothing. The two committed-boundary classes finish only their fixed remainder, and are
    admitted for exactly the scenarios whose contract defines that remainder.
    """
    if classification not in RESUME_CLASSES:
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    if classification == "assertions-only":
        return ()
    spec = OVERLAPS.get(step)
    if classification == "post-revocation-denial-only":
        if step not in ("S6", "S10") or spec is None:
            raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
        return (spec.waiter,)
    if classification == "finish-revocation":
        if step not in ("S7", "S11") or spec is None or spec.post is None:
            raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
        return (spec.waiter, spec.post)
    raise C5C6Error("C6_RESUME_RUN_NOT_A_FILE_SET")


def load_auth_state_users(path: Path, expected_sha256: str) -> list[dict[str, str]]:
    """Reload the fixed Auth users from the journaled private state so a resume can continue.

    The bytes are bound by the journal's `auth_state_sha256`; a mismatch fails closed rather
    than re-creating Auth users that already exist on the restored target.
    """
    exact_hash(expected_sha256, "AUTH_STATE_INVALID")
    raw = exact_file(path, expected_sha256, "AUTH_STATE_INVALID", 0o600)
    value = parse_json(raw, "AUTH_STATE_INVALID")
    if not isinstance(value, dict):
        raise C5C6Error("AUTH_STATE_INVALID")
    try:
        return validate_auth_users(value.get("users"))
    except C5C6Error as error:
        raise C5C6Error("AUTH_STATE_INVALID") from error


def managed_result(runtime: c7.C7Runtime, label: str, argv: list[str], timeout: int = PARTICIPANT_TIMEOUT_SECONDS, *, check: bool = True) -> base.CommandResult:
    try:
        return runtime.managed(label, argv, timeout, check=check)
    except (base.RunnerError, c7.C7Error, tap.TapError) as error:
        raise C5C6Error(error.code) from error


def run_sql_file(
    runtime: c7.C7Runtime,
    pgpass_path: Path,
    path: Path,
    label: str,
    *,
    variables: dict[str, str] | None = None,
    require_empty: bool = False,
) -> bytes:
    result = managed_result(runtime, label, file_psql_argv(pgpass_path, path, variables), PARTICIPANT_TIMEOUT_SECONDS)
    if result.stderr or (require_empty and result.stdout.strip()):
        raise C5C6Error("SQL_FILE_OUTPUT_INVALID")
    return result.stdout.strip()


def capture_projection(runtime: c7.C7Runtime, pgpass_path: Path, label: str) -> tuple[dict[str, Any], str, Path]:
    raw = run_sql_file(runtime, pgpass_path, C6_ROOT / "01-projection.sql", label)
    value = validate_projection(raw)
    path = runtime.runner.private_dir / f"{label}-canonical.json"
    c7.write_private(path, base.json_bytes(value))
    return value, sha256_bytes(base.json_bytes(value)), path


def poll_query(
    runtime: c7.C7Runtime,
    project: str,
    service_path: Path,
    pgpass_path: Path,
    label: str,
    sql: str,
    validator,
    *validator_args,
):
    deadline = min(runtime.runner.stage_deadline, runtime.runner.global_deadline, time.monotonic() + MARKER_TIMEOUT_SECONDS)
    attempt = 0
    last_error: C5C6Error | None = None
    while time.monotonic() < deadline:
        attempt += 1
        raw = runtime.query(project, service_path, pgpass_path, f"{label}-{attempt:02d}", sql)
        try:
            return validator(raw, *validator_args)
        except C5C6Error as error:
            last_error = error
        time.sleep(0.02)
    raise C5C6Error(last_error.code if last_error is not None else "OBSERVATION_TIMEOUT")


def validate_s8_observer(raw: bytes, holder_pid: int) -> dict[str, Any]:
    rows = json_lines(raw, "C6_S8_OBSERVER_INVALID")
    if len(rows) != 1:
        raise C5C6Error("C6_S8_OBSERVER_INVALID")
    value = rows[0]
    checks = value.get("checks")
    if (
        value.get("scenario") != "S8"
        or value.get("application_name") != "c6-s8-holder"
        or value.get("pid") != holder_pid
        or value.get("uncommitted_operation_invisible") is not True
        or not isinstance(value.get("locks"), list)
        or not value["locks"]
        or not isinstance(checks, dict)
        or set(checks) != {"one_exact_backend", "transaction_open"}
        or set(checks.values()) != {True}
    ):
        raise C5C6Error("C6_S8_OBSERVER_INVALID")
    return value


def validate_key_count(raw: bytes, expected_key: str, expected_count: int) -> dict[str, Any]:
    value = parse_json(raw.strip(), "C6_KEY_VISIBILITY_INVALID")
    if not isinstance(value, dict) or value.get("operation_key") != expected_key or value.get("count") != expected_count:
        raise C5C6Error("C6_KEY_VISIBILITY_INVALID")
    if expected_count == 1 and not isinstance(value.get("result"), dict):
        raise C5C6Error("C6_KEY_VISIBILITY_INVALID")
    return value


def validate_expected_error_marker(value: dict[str, Any], scenario: str) -> None:
    expected = {
        "S4": ("23505", "STOCK_ALREADY_REVERSED"),
        "S5": ("23505", "STOCK_ALREADY_REVERSED"),
        "S6": ("22023", "STOCK_APPROVAL_UNAVAILABLE"),
        "S10": ("42501", "STOCK_PERMISSION_DENIED"),
    }[scenario]
    if value != {"marker": "C6_EXPECTED_ERROR", "message": expected[1], "sqlstate": expected[0]}:
        raise C5C6Error("C6_EXPECTED_ERROR_INVALID")


def validate_post_rows(raw: bytes, scenario: str) -> dict[str, Any]:
    rows = json_lines(raw, "C6_POST_OUTPUT_INVALID")
    if len(rows) != 1:
        raise C5C6Error("C6_POST_OUTPUT_INVALID")
    row = rows[0]
    if scenario == "S7":
        if row.get("marker") != "C6_REPLAY" or row.get("matches_stored") is not True or not isinstance(row.get("result"), dict):
            raise C5C6Error("C6_POST_OUTPUT_INVALID")
    elif scenario == "S11":
        if row != {
            "fresh_message": "STOCK_PERMISSION_DENIED", "fresh_sqlstate": "42501", "marker": "C6_EXPECTED_ERRORS",
            "replay_message": "STOCK_PERMISSION_DENIED", "replay_sqlstate": "42501",
        }:
            raise C5C6Error("C6_POST_OUTPUT_INVALID")
    else:
        raise C5C6Error("C6_POST_OUTPUT_INVALID")
    return row


def pgtap_session(
    admission: dict[str, Any], runtime: c7.C7Runtime, pgpass_path: Path, label: str, action,
) -> tuple[Any, dict[str, Any]]:
    marker_path = Path(admission["paths"]["cleanup_marker"])
    if marker_path.exists() or marker_path.is_symlink():
        raise C5C6Error("PGTAP_RECOVERY_REQUIRED")
    try:
        before, _ = tap.capture_pgtap_state(admission, runtime.runner, pgpass_path, f"{label}-pgtap-before")
    except (tap.TapError, base.RunnerError) as error:
        raise C5C6Error(error.code) from error
    marker = {
        "admission_sha256": admission["_admission_sha256"],
        "attempt": admission["attempt"],
        "database_fingerprint_sha256": admission.get("_active_fingerprint_sha256"),
        "pgtap_before": before,
        "schema": "fresh-database-c5-c6-pgtap-cleanup-marker-v1",
        "source_sha256": admission["source_sha256"],
    }
    base.exclusive_json(marker_path, marker)
    marker_id = tap.marker_identity(marker_path, "PGTAP_MARKER_INVALID")
    installed = bool(before)
    result: Any = None
    pending: BaseException | None = None
    try:
        if not installed:
            query = managed_result(runtime, f"{label}-pgtap-create", tap.psql_argv(pgpass_path, tap.CREATE_PGTAP_SQL), 60)
            if query.stdout.strip() or query.stderr:
                raise C5C6Error("PGTAP_CREATE_OUTPUT_INVALID")
        result = action()
    except BaseException as error:
        pending = error
    finally:
        try:
            if not installed:
                query = managed_result(runtime, f"{label}-pgtap-drop", tap.psql_argv(pgpass_path, tap.DROP_PGTAP_SQL), 60)
                if query.stdout.strip() or query.stderr:
                    raise C5C6Error("PGTAP_DROP_OUTPUT_INVALID")
            after, _ = tap.capture_pgtap_state(admission, runtime.runner, pgpass_path, f"{label}-pgtap-after")
            if after != before:
                raise C5C6Error("PGTAP_STATE_CHANGED")
            tap.unlink_exact(marker_path, marker_id, "PGTAP_MARKER_CLEAR_FAILED")
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending
    return result, {"before_sha256": sha256_bytes(base.json_bytes(before)), "restored": True}


def run_overlap(
    admission: dict[str, Any], runtime: c7.C7Runtime, manager: ParticipantManager,
    service_path: Path, pgpass_path: Path, spec: OverlapSpec,
) -> dict[str, Any]:
    scenario = spec.scenario
    lower = scenario.lower()
    _, before_sha, before_path = capture_projection(runtime, pgpass_path, f"c6-{lower}-before")
    holder = manager.start(
        f"c6-{lower}-holder", f"c6-{lower}-holder", spec.holder, controlled=spec.controlled_holder,
        process_application_name=spec.frozen_holder_app,
    )
    holder_pid: int | None = None
    observer: dict[str, Any] | None = None
    holder_result: base.CommandResult | None = None
    waiter_result: base.CommandResult | None = None
    pending: BaseException | None = None
    try:
        if spec.controlled_holder:
            ready = manager.wait_marker(holder, "C6_READY")
            holder_pid = ready.get("pid")
            if not isinstance(holder_pid, int):
                raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
        else:
            prelock = poll_query(runtime, RESTORE_PROJECT, service_path, pgpass_path, f"c6-{lower}-prelock", PRELOCK_SQL, validate_prelock, spec.frozen_holder_app)
            holder_pid = prelock["pid"]
        waiter = manager.start(
            f"c6-{lower}-waiter", f"c6-{lower}-waiter", spec.waiter, controlled=False,
            process_application_name=spec.frozen_waiter_app,
        )
        if spec.waiter_markers and "C6_SESSION" in spec.waiter_markers:
            manager.wait_marker(waiter, "C6_SESSION")
        observer_sql = exact_file(
            C6_ROOT / "02-lock-observer.sql", C6_HASHES["02-lock-observer.sql"], "SOURCE_BINDING_INVALID",
        ).decode("utf-8")
        observer = poll_query(
            runtime, RESTORE_PROJECT, service_path, pgpass_path, f"c6-{lower}-lock", observer_sql,
            validate_lock_observer, scenario, holder_pid,
        )
        if spec.controlled_holder:
            manager.release(holder, "COMMIT")
        holder_result = manager.wait(holder)
        waiter_result = manager.wait(waiter)
    except BaseException as error:
        pending = error
    finally:
        try:
            manager.terminate_all()
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending
    assert holder_result is not None and waiter_result is not None and observer is not None
    if holder_result.stderr or waiter_result.stderr:
        raise C5C6Error("C6_PARTICIPANT_STDERR_INVALID")
    if scenario == "S1":
        holder_rows = json_lines(holder_result.stdout, "C6_PARTICIPANT_OUTPUT_INVALID")
        waiter_rows = json_lines(waiter_result.stdout, "C6_PARTICIPANT_OUTPUT_INVALID")
        if len(holder_rows) != 1 or len(waiter_rows) != 1 or holder_rows != waiter_rows:
            raise C5C6Error("C6_S1_IDEMPOTENCY_INVALID")

        def assertions():
            raw = run_sql_file(runtime, pgpass_path, FROZEN_ASSERTIONS, "c6-s1-assertions")
            return validate_tap(raw, 4, "C6_S1_ASSERTIONS_INVALID")

        assertions_result, pgtap = pgtap_session(admission, runtime, pgpass_path, "c6-s1", assertions)
    else:
        holder_rows = validate_session_rows(holder_result.stdout, f"c6-{lower}-holder", spec.holder_markers) if spec.holder_markers else {}
        waiter_rows = validate_session_rows(waiter_result.stdout, f"c6-{lower}-waiter", spec.waiter_markers)
        if "C6_EXPECTED_ERROR" in waiter_rows:
            validate_expected_error_marker(waiter_rows["C6_EXPECTED_ERROR"], scenario)
        assertions_result = None
        pgtap = None
    post = None
    if spec.post is not None:
        post = validate_post_rows(run_sql_file(runtime, pgpass_path, spec.post, f"c6-{lower}-post"), scenario)
    _, after_sha, after_path = capture_projection(runtime, pgpass_path, f"c6-{lower}-after")
    return {
        "after_projection_path": str(after_path),
        "after_projection_sha256": after_sha,
        "assertions": assertions_result,
        "before_projection_path": str(before_path),
        "before_projection_sha256": before_sha,
        "holder_output_sha256": sha256_bytes(holder_result.stdout),
        "lock_observer_sha256": sha256_bytes(base.json_bytes(observer)),
        "pgtap": pgtap,
        "post_sha256": sha256_bytes(base.json_bytes(post)) if post is not None else None,
        "scenario": scenario,
        "waiter_output_sha256": sha256_bytes(waiter_result.stdout),
    }


def run_s8(
    runtime: c7.C7Runtime, manager: ParticipantManager, service_path: Path, pgpass_path: Path,
) -> dict[str, Any]:
    _, before_sha, before_path = capture_projection(runtime, pgpass_path, "c6-s8-before")
    holder = manager.start("c6-s8-holder", "c6-s8-holder", C6_ROOT / "s08-holder.sql", controlled=True)
    pending: BaseException | None = None
    result: base.CommandResult | None = None
    observer: dict[str, Any] | None = None
    try:
        ready = manager.wait_marker(holder, "C6_READY")
        holder_pid = ready.get("pid")
        if not isinstance(holder_pid, int):
            raise C5C6Error("C6_PARTICIPANT_OUTPUT_INVALID")
        observer_sql = exact_file(C6_ROOT / "s08-observer.sql", C6_HASHES["s08-observer.sql"], "SOURCE_BINDING_INVALID").decode("utf-8")
        observer = poll_query(runtime, RESTORE_PROJECT, service_path, pgpass_path, "c6-s8-observer", observer_sql, validate_s8_observer, holder_pid)
        run_sql_file(runtime, pgpass_path, C6_ROOT / "s08-terminate.sql", "c6-s8-terminate", require_empty=True)
        result = manager.wait(holder, check=False)
        if result.returncode == 0:
            raise C5C6Error("C6_S8_CONNECTION_LOSS_MISSING")
        output = validate_session_rows(result.stdout, "c6-s8-holder", ("C6_SESSION", "C6_RESULT", "C6_READY"))
        if output["C6_SESSION"]["pid"] != holder_pid or output["C6_READY"]["pid"] != holder_pid:
            raise C5C6Error("C6_S8_HOLDER_IDENTITY_INVALID")
        try:
            error_text = result.stderr.decode("utf-8", "strict")
        except UnicodeDecodeError as error:
            raise C5C6Error("C6_S8_CONNECTION_LOSS_INVALID") from error
        if "57P01" not in error_text or "terminating connection due to administrator command" not in error_text or "connection to server was lost" not in error_text:
            raise C5C6Error("C6_S8_CONNECTION_LOSS_INVALID")
        absent = validate_key_count(
            runtime.query(RESTORE_PROJECT, service_path, pgpass_path, "c6-s8-key-absent", KEY23_ABSENT_SQL),
            "f1539000-0000-4000-8000-000000000023", 0,
        )
        retry = validate_session_rows(
            run_sql_file(runtime, pgpass_path, C6_ROOT / "s08-retry.sql", "c6-s8-retry"),
            "c6-s8-retry", ("C6_RETRY",),
        )["C6_RETRY"]
    except BaseException as error:
        pending = error
    finally:
        try:
            manager.terminate_all()
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending
    assert result is not None and observer is not None
    _, after_sha, after_path = capture_projection(runtime, pgpass_path, "c6-s8-after")
    return {
        "after_projection_path": str(after_path), "after_projection_sha256": after_sha,
        "before_projection_path": str(before_path), "before_projection_sha256": before_sha,
        "connection_loss_stderr_sha256": sha256_bytes(result.stderr), "holder_pid": holder_pid,
        "key_absent_sha256": sha256_bytes(base.json_bytes(absent)),
        "observer_sha256": sha256_bytes(base.json_bytes(observer)), "retry_result_sha256": sha256_bytes(base.json_bytes(retry)),
        "scenario": "S8",
    }


def validate_s9_first(result: base.CommandResult) -> None:
    """S9's first response is deliberately discarded, never merely unread.

    Stdout is not judged here, by contract. The execution contract's "Fixed schedules and
    outcomes" S9 row states that the first response is discarded and that the private
    comparison uses the stored `stock_operations.result`, not that response; there is no
    contractual content to judge. The runtime enforces the discard structurally: the
    participant is started with `discard_stdout=True`, so it has no stdout path, its output
    is written to the null device, and `ParticipantManager.wait` reports `stdout` as the
    constant `b""`. A stdout check would therefore restate a constant rather than test the
    run. What stays judgeable is the exit itself: the same stderr rule as every other
    schedule applies, so a clean exit carrying diagnostics on stderr is a failure.
    """
    if result.returncode != 0 or result.timed_out or result.stderr:
        raise C5C6Error("C6_S9_FIRST_INVALID")


def run_s9(runtime: c7.C7Runtime, manager: ParticipantManager, service_path: Path, pgpass_path: Path) -> dict[str, Any]:
    _, before_sha, before_path = capture_projection(runtime, pgpass_path, "c6-s9-before")
    first = manager.start("c6-s9-first", "c6-s9-first", C6_ROOT / "s09-first.sql", controlled=False, discard_stdout=True)
    pending: BaseException | None = None
    first_result: base.CommandResult | None = None
    try:
        first_result = manager.wait(first)
    except BaseException as error:
        pending = error
    finally:
        try:
            manager.terminate_all()
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending
    assert first_result is not None
    validate_s9_first(first_result)
    visible = validate_key_count(
        runtime.query(RESTORE_PROJECT, service_path, pgpass_path, "c6-s9-key-visible", KEY_VISIBILITY_SQL),
        "f1539000-0000-4000-8000-000000000024", 1,
    )
    replay = validate_session_rows(
        run_sql_file(runtime, pgpass_path, C6_ROOT / "s09-retry.sql", "c6-s9-retry"),
        "c6-s9-retry", ("C6_REPLAY",),
    )["C6_REPLAY"]
    if replay["result"] != visible["result"]:
        raise C5C6Error("C6_S9_REPLAY_MISMATCH")
    _, after_sha, after_path = capture_projection(runtime, pgpass_path, "c6-s9-after")
    return {
        "after_projection_path": str(after_path), "after_projection_sha256": after_sha,
        "before_projection_path": str(before_path), "before_projection_sha256": before_sha,
        "discarded_first_result": True,
        "replay_sha256": sha256_bytes(base.json_bytes(replay)), "scenario": "S9",
        "visibility_sha256": sha256_bytes(base.json_bytes(visible)),
    }


def run_simple_step(runtime: c7.C7Runtime, pgpass_path: Path, step: str) -> dict[str, Any]:
    paths = {
        "fixture": C6_ROOT / "00-fixture.sql",
        "setup-S3": C6_ROOT / "s03-setup.sql",
        "setup-S4-S5": C6_ROOT / "s04-s05-setup.sql",
        "setup-S7": C6_ROOT / "s07-setup.sql",
    }
    path = paths.get(step)
    if path is None:
        raise C5C6Error("C6_STEP_INVALID")
    before = None
    if step != "fixture":
        _, before, _ = capture_projection(runtime, pgpass_path, f"c6-{step.lower()}-before")
    raw = run_sql_file(runtime, pgpass_path, path, f"c6-{step.lower()}", require_empty=True)
    _, after, after_path = capture_projection(runtime, pgpass_path, f"c6-{step.lower()}-after")
    return {"before_projection_sha256": before, "after_projection_sha256": after, "after_projection_path": str(after_path), "output_sha256": sha256_bytes(raw), "step": step}


def run_c6_step(
    admission: dict[str, Any], runtime: c7.C7Runtime, manager: ParticipantManager,
    service_path: Path, pgpass_path: Path, step: str,
) -> dict[str, Any]:
    if step in ("fixture", "setup-S3", "setup-S4-S5", "setup-S7"):
        return run_simple_step(runtime, pgpass_path, step)
    if step in OVERLAPS:
        return run_overlap(admission, runtime, manager, service_path, pgpass_path, OVERLAPS[step])
    if step == "S8":
        return run_s8(runtime, manager, service_path, pgpass_path)
    if step == "S9":
        return run_s9(runtime, manager, service_path, pgpass_path)
    if step == "terminal":
        before_value, before_sha, before_path = capture_projection(runtime, pgpass_path, "c6-terminal-projection")
        terminal = validate_terminal(run_sql_file(runtime, pgpass_path, C6_ROOT / "03-terminal-assertions.sql", "c6-terminal-assertions"))
        return {
            "after_projection_path": str(before_path), "after_projection_sha256": before_sha,
            "global_invariants_sha256": sha256_bytes(base.json_bytes(before_value["global_invariants"])),
            "step": "terminal", "terminal_sha256": sha256_bytes(base.json_bytes(terminal)),
        }
    raise C5C6Error("C6_STEP_INVALID")


def auth_passwords() -> dict[str, str]:
    values = {role: f"C5-{secrets.token_urlsafe(24)}-aA8!" for role in AUTH_ROLES}
    if len(set(values.values())) != len(AUTH_ROLES):
        raise C5C6Error("AUTH_PASSWORD_GENERATION_FAILED")
    return values


def auth_private_paths(private_dir: Path, nonce: str) -> dict[str, str]:
    return {
        "passwords": str(private_dir / f"c5-auth-{nonce}.passwords.json"),
        "publishable_key": str(private_dir / f"c5-auth-{nonce}.publishable-key"),
        "service_role_key": str(private_dir / f"c5-auth-{nonce}.service-role-key"),
        "state": str(private_dir / f"c5-auth-{nonce}.state.json"),
        "state_temp": str(private_dir / f"c5-auth-{nonce}.state.json.new"),
    }


def auth_binding_value(
    admission: dict[str, Any], private_dir: Path, nonce: str, fingerprint: dict[str, Any],
    c7_value: dict[str, Any], restored_binding_sha256: str,
) -> dict[str, Any]:
    return {
        "execution_nonce": nonce,
        "private_paths": auth_private_paths(private_dir, nonce),
        "schema": AUTH_BINDING_SCHEMA,
        "target": {
            "api_url": API_URL,
            "c7_receipt_path": admission["c7"]["result"]["path"],
            "c7_receipt_sha256": admission["c7"]["result"]["sha256"],
            "database_system_identifier": fingerprint["system_identifier"],
            "db_port": HOST_PORT,
            "migration_fingerprint_sha256": c7_value["migration_sha256"],
            "network_name": RESTORE_NETWORK,
            "project_id": RESTORE_PROJECT,
            "restored_binding_sha256": restored_binding_sha256,
            "schema_fingerprint_sha256": c7_value["proof"]["target_evidence"]["sha256"],
            "workdir": str(RESTORE_WORKDIR),
        },
    }


def write_private_bytes(path: Path, value: bytes | bytearray) -> tuple[int, int]:
    content = bytearray(value)
    return tap.write_secret_file(path, content)


def auth_input_argv(admission: dict[str, Any], input_path: Path) -> list[str]:
    return [
        "/bin/bash", "--noprofile", "--norc", "-c", 'exec "$1" "$2" < "$3"', "c5-auth-fixture",
        admission["tools"]["node"]["path"], str(C5_AUTH_HELPER_PATH), str(input_path),
    ]


def validate_auth_users(value: Any) -> list[dict[str, str]]:
    emails = {
        "venue_reader": "c5-venue-reader@terroir.test", "cost_reader": "c5-cost-reader@terroir.test",
        "sibling_reader": "c5-sibling-reader@terroir.test", "no_grant": "c5-no-grant@terroir.test",
        "revoked_reader": "c5-revoked-reader@terroir.test",
    }
    if not isinstance(value, list) or len(value) != 5:
        raise C5C6Error("AUTH_RESULT_INVALID")
    for index, role in enumerate(AUTH_ROLES):
        item = value[index]
        if not isinstance(item, dict) or item != {"email": emails[role], "id": item.get("id"), "role": role} or re.fullmatch(r"[0-9a-f-]{36}", item.get("id", "")) is None:
            raise C5C6Error("AUTH_RESULT_INVALID")
    return value


def validate_auth_result(
    value: Any, action: str, binding: dict[str, Any], binding_sha256: str, state_path: Path,
) -> dict[str, Any]:
    expected_status = {"auth-create": "READY_FOR_SQL_APPLY", "pre-revocation": "READY_FOR_SQL_REVOCATION", "post-revocation": "PASS"}[action]
    expected_keys = {"schema", "status", "target", "state_sha256", "users"} | ({"cases"} if action != "auth-create" else set())
    if not isinstance(value, dict) or set(value) != expected_keys or value.get("schema") != AUTH_RESULT_SCHEMA or value.get("status") != expected_status:
        raise C5C6Error("AUTH_RESULT_INVALID")
    users = validate_auth_users(value.get("users"))
    expected_target = {
        "api_url": API_URL,
        "binding_sha256": binding_sha256,
        "c7_receipt_sha256": binding["target"]["c7_receipt_sha256"],
        "database_system_identifier": binding["target"]["database_system_identifier"],
        "db_port": HOST_PORT,
        "migration_fingerprint_sha256": binding["target"]["migration_fingerprint_sha256"],
        "nonce_sha256": sha256_bytes(binding["execution_nonce"].encode()),
        "project_id": RESTORE_PROJECT,
        "restored_binding_sha256": binding["target"]["restored_binding_sha256"],
        "schema_fingerprint_sha256": binding["target"]["schema_fingerprint_sha256"],
    }
    if value.get("target") != expected_target or value.get("state_sha256") != base.sha256_path(state_path):
        raise C5C6Error("AUTH_RESULT_INVALID")
    cases = value.get("cases")
    if action == "pre-revocation" and cases != list(AUTH_PRE_CASES):
        raise C5C6Error("AUTH_RESULT_INVALID")
    if action == "post-revocation" and cases != list(AUTH_POST_CASES):
        raise C5C6Error("AUTH_RESULT_INVALID")
    value["users"] = users
    return value


def run_auth_helper(
    admission: dict[str, Any], runtime: c7.C7Runtime, action: str, binding_path: Path,
    binding: dict[str, Any], binding_sha256: str,
) -> dict[str, Any]:
    input_path = runtime.runner.private_dir / f"auth-{action}-input.json"
    content = base.json_bytes({"action": action, "binding_path": str(binding_path), "schema": AUTH_INPUT_SCHEMA})
    identity = write_private_bytes(input_path, content)
    try:
        result = managed_result(runtime, f"auth-{action}", auth_input_argv(admission, input_path), 300)
    finally:
        tap.unlink_exact(input_path, identity, "AUTH_INPUT_CLEANUP_FAILED")
    if result.stderr:
        raise C5C6Error("AUTH_HELPER_STDERR_INVALID")
    value = parse_json(result.stdout.strip(), "AUTH_RESULT_INVALID")
    return validate_auth_result(value, action, binding, binding_sha256, Path(binding["private_paths"]["state"]))


def c5_sql_variables(users: list[dict[str, str]], action: str) -> dict[str, str]:
    if action not in ("apply", "revoke", "verify"):
        raise C5C6Error("AUTH_SQL_ACTION_INVALID")
    by_role = {item["role"]: item["id"] for item in users}
    if set(by_role) != set(AUTH_ROLES):
        raise C5C6Error("AUTH_SQL_ACTION_INVALID")
    value = {f"c5_{role}_user_id": by_role[role] for role in AUTH_ROLES}
    value.update({f"c5_{name}": "on" if name == action else "off" for name in ("apply", "revoke", "verify")})
    return value


def validate_c5_sql_output(raw: bytes, action: str) -> dict[str, Any]:
    try:
        lines = [line.strip() for line in raw.decode("utf-8", "strict").splitlines() if line.strip()]
    except UnicodeDecodeError as error:
        raise C5C6Error("AUTH_SQL_RESULT_INVALID") from error
    matching = [line.removeprefix("C5_AUTH_SQL_RESULT=") for line in lines if line.startswith("C5_AUTH_SQL_RESULT=")]
    if len(lines) != 1 or len(matching) != 1:
        raise C5C6Error("AUTH_SQL_RESULT_INVALID")
    value = parse_json(matching[0].encode(), "AUTH_SQL_RESULT_INVALID")
    expected = {
        "apply": {"action": "apply", "active_grants": 4, "actors": 5, "approvals": 2, "status": "PASS", "venues": 2},
        "revoke": {"action": "revoke", "grant_id": "c5500000-0000-4000-8000-000000000004", "status": "PASS"},
        "verify": {"action": "verify", "active_grants": 3, "actors": 5, "approvals": 2, "costs": 2, "revoked_grants": 1, "status": "PASS", "venues": 2},
    }[action]
    if value != expected:
        raise C5C6Error("AUTH_SQL_RESULT_INVALID")
    return value


def run_c5_sql(runtime: c7.C7Runtime, pgpass_path: Path, users: list[dict[str, str]], action: str) -> dict[str, Any]:
    raw = run_sql_file(runtime, pgpass_path, C5_AUTH_SQL_PATH, f"auth-sql-{action}", variables=c5_sql_variables(users, action))
    return validate_c5_sql_output(raw, action)


SECRET_KEY_TOKENS = (
    "password", "passwd", "secret", "jwt", "pgpass", "service_role", "credential", "_key", "key_",
)
SECRET_VALUE_MARKERS = ("postgres://", "postgresql://", "eyJ")


def _secret_key_name(name: Any) -> bool:
    return isinstance(name, str) and any(token in name.lower() for token in SECRET_KEY_TOKENS)


def validate_restored_binding_secret_free(value: Any) -> None:
    """Refuse to publish a restored-target receipt that carries a key, password, JWT, or DB URL."""
    if isinstance(value, dict):
        for name, item in value.items():
            if _secret_key_name(name):
                raise C5C6Error("RESTORED_BINDING_SECRET_PRESENT")
            validate_restored_binding_secret_free(item)
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            validate_restored_binding_secret_free(item)
        return
    if isinstance(value, str) and any(marker in value for marker in SECRET_VALUE_MARKERS):
        raise C5C6Error("RESTORED_BINDING_SECRET_PRESENT")


def restored_binding_value(
    admission: dict[str, Any], c7_value: dict[str, Any], fingerprint: dict[str, Any],
    evidence: dict[str, Any], resources: dict[str, Any], network: dict[str, str],
    capacity: dict[str, Any], protected: dict[str, str],
) -> dict[str, Any]:
    """The exact pre-mutation authority receipt written before any Auth or C6 fixture work."""
    catalog = evidence["value"]["catalog"]
    return {
        "admission_sha256": admission["_admission_sha256"],
        "api_url": API_URL,
        "attempt": admission["attempt"],
        "c7_admission_sha256": admission["c7"]["admission"]["sha256"],
        "c7_final_evidence_sha256": admission["c7"]["target_final"]["sha256"],
        "c7_proof_sha256": admission["c7"]["proof"]["sha256"],
        "c7_result_sha256": admission["c7"]["result"]["sha256"],
        "capacity_sha256": sha256_bytes(base.json_bytes(capacity)),
        "catalog_sha256": sha256_bytes(base.json_bytes(catalog)),
        "container_selected_sha256": [item["selected_sha256"] for item in resources["containers"]],
        "db_port": HOST_PORT,
        "evidence_sha256": c7.evidence_identity(evidence),
        "migration_sha256": c7_value["migration_sha256"],
        "network_id": network["id"],
        "network_name": RESTORE_NETWORK,
        "network_selected_sha256": network["selected_sha256"],
        "profile": RESTORE_PROFILE,
        "project_id": RESTORE_PROJECT,
        "protected_inventory_sha256": sha256_bytes(base.json_bytes(protected)),
        "schema": RESTORED_BINDING_SCHEMA,
        "source_volume_selected_sha256": [item["selected_sha256"] for item in admission["source_volumes"]],
        "target_fingerprint": fingerprint,
        "target_fingerprint_sha256": sha256_bytes(base.json_bytes(fingerprint)),
        "volume_selected_sha256": [item["selected_sha256"] for item in resources["volumes"]],
        "workdir": str(RESTORE_WORKDIR),
    }


RESTORED_BINDING_HASH_KEYS = (
    "admission_sha256", "c7_admission_sha256", "c7_final_evidence_sha256", "c7_proof_sha256",
    "c7_result_sha256", "capacity_sha256", "catalog_sha256", "evidence_sha256", "migration_sha256",
    "network_id", "network_selected_sha256", "protected_inventory_sha256", "target_fingerprint_sha256",
)
RESTORED_BINDING_HASH_LIST_KEYS = (
    "container_selected_sha256", "source_volume_selected_sha256", "volume_selected_sha256",
)
RESTORED_BINDING_FIXED_VALUES = {
    "api_url": API_URL,
    "db_port": HOST_PORT,
    "network_name": RESTORE_NETWORK,
    "profile": RESTORE_PROFILE,
    "project_id": RESTORE_PROJECT,
    "schema": RESTORED_BINDING_SCHEMA,
    "workdir": str(RESTORE_WORKDIR),
}
RESTORED_BINDING_KEYS = (
    *RESTORED_BINDING_HASH_KEYS, *RESTORED_BINDING_HASH_LIST_KEYS, *RESTORED_BINDING_FIXED_VALUES,
    "attempt", "target_fingerprint",
)


def validate_restored_binding_schema(value: Any) -> dict[str, Any]:
    """The complete restored-target receipt contract: every key, every type, every fixed value."""
    receipt = base.exact_keys(value, RESTORED_BINDING_KEYS, "RESTORED_BINDING_INVALID")
    for name in RESTORED_BINDING_HASH_KEYS:
        exact_hash(receipt[name], "RESTORED_BINDING_INVALID")
    for name in RESTORED_BINDING_HASH_LIST_KEYS:
        item = receipt[name]
        if not isinstance(item, list) or not item:
            raise C5C6Error("RESTORED_BINDING_INVALID")
        for entry in item:
            exact_hash(entry, "RESTORED_BINDING_INVALID")
    for name, expected in RESTORED_BINDING_FIXED_VALUES.items():
        if receipt[name] != expected:
            raise C5C6Error("RESTORED_BINDING_INVALID")
    if (
        not isinstance(receipt["attempt"], str)
        or ATTEMPT_RE.fullmatch(receipt["attempt"]) is None
        or not isinstance(receipt["target_fingerprint"], dict)
        or not receipt["target_fingerprint"]
        or sha256_bytes(base.json_bytes(receipt["target_fingerprint"])) != receipt["target_fingerprint_sha256"]
    ):
        raise C5C6Error("RESTORED_BINDING_INVALID")
    validate_restored_binding_secret_free(receipt)
    return receipt


def write_restored_binding(path: Path, value: dict[str, Any]) -> str:
    validate_restored_binding_schema(value)
    c7.write_private(path, base.json_bytes(value))
    return base.sha256_path(path)


def original_result_value(admission: dict[str, Any]) -> dict[str, Any]:
    """The exact failed result, bound to the original admission before recovery proceeds."""
    recovery = admission["recovery"]
    original_admission_sha256 = exact_hash(recovery["original_admission_sha256"], "RECOVERY_BINDING_INVALID")
    raw = exact_file(
        Path(recovery["original_result_path"]), exact_hash(recovery["original_result_sha256"], "RECOVERY_BINDING_INVALID"),
        "RECOVERY_BINDING_INVALID", 0o600,
    )
    value = parse_json(raw, "RECOVERY_BINDING_INVALID")
    if (
        not isinstance(value, dict)
        or value.get("status") != "FAIL"
        or value.get("attempt") != recovery["original_attempt"]
        or value.get("admission_sha256") != original_admission_sha256
    ):
        raise C5C6Error("RECOVERY_BINDING_INVALID")
    return value


def verify_restored_binding(
    path: Path, admission: dict[str, Any], c7_value: dict[str, Any],
    fingerprint: dict[str, Any], evidence: dict[str, Any],
) -> str:
    """A recovery reuses the original attempt's receipt: read and prove it, never rewrite it.

    The expected digest comes from the failed attempt's own published result, so the bytes on
    disk cannot have drifted since that attempt recorded them; the whole receipt schema is then
    validated before any field is trusted.
    """
    expected_sha256 = exact_hash(
        original_result_value(admission).get("restored_binding_sha256"), "RESTORED_BINDING_INVALID",
    )
    raw = exact_file(path, expected_sha256, "RESTORED_BINDING_INVALID", 0o600)
    value = validate_restored_binding_schema(parse_json(raw, "RESTORED_BINDING_INVALID"))
    expected = {
        "admission_sha256": admission["recovery"]["original_admission_sha256"],
        "attempt": admission["recovery"]["original_attempt"],
        "c7_admission_sha256": admission["c7"]["admission"]["sha256"],
        "c7_final_evidence_sha256": admission["c7"]["target_final"]["sha256"],
        "c7_proof_sha256": admission["c7"]["proof"]["sha256"],
        "c7_result_sha256": admission["c7"]["result"]["sha256"],
        "evidence_sha256": c7.evidence_identity(evidence),
        "migration_sha256": c7_value["migration_sha256"],
        "target_fingerprint": fingerprint,
        "target_fingerprint_sha256": sha256_bytes(base.json_bytes(fingerprint)),
    }
    if any(value[name] != item for name, item in expected.items()):
        raise C5C6Error("RESTORED_BINDING_INVALID")
    return expected_sha256


def resume_auth_users(
    admission: dict[str, Any], journal: dict[str, Any], binding: dict[str, Any],
    writer: "JournalWriter | None" = None,
) -> list[dict[str, str]] | None:
    """Reload the already-issued Auth users when a recovery resumes at or after `auth-created`.

    Every Auth phase before `auth-complete` carries the state path and hash in its own journal
    record, so a crash after the SQL-only `auth-applied` or `auth-revoked` phases resumes just
    as well as one after a helper phase.
    """
    phase = journal["phase"]
    state_path = admission["recovery"]["auth_state_path"]
    if state_path is not None and journal["auth_state_path"] != state_path:
        raise C5C6Error("AUTH_STATE_INVALID")
    if phase not in AUTH_PHASE_ORDER or phase == "target-bound":
        # Auth finished before the interruption; its credentials are already deleted.
        if state_path is not None or journal["auth_state_sha256"] is not None:
            raise C5C6Error("AUTH_STATE_INVALID")
        return None
    if phase == "auth-complete":
        if state_path is not None or journal["auth_state_sha256"] is not None:
            raise C5C6Error("AUTH_STATE_INVALID")
        return None
    if state_path is None or journal["auth_state_sha256"] is None:
        raise C5C6Error("AUTH_STATE_INVALID")
    source = Path(state_path)
    users = load_auth_state_users(source, journal["auth_state_sha256"])
    target = Path(binding["private_paths"]["state"])
    write_private_bytes(target, base.read_regular_bytes(source, "AUTH_STATE_INVALID"))
    if base.sha256_path(target) != journal["auth_state_sha256"]:
        raise C5C6Error("AUTH_STATE_INVALID")
    if writer is not None:
        writer.bind_auth_state(str(target), journal["auth_state_sha256"])
    return users


def require_pending_state(admission: dict[str, Any], plan: dict[str, Any]) -> dict[str, bool] | None:
    """A started scenario carries classification; listed non-scenarios must be idempotent."""
    state = validate_pending_scenario_state(admission["recovery"]["pending_scenario_state"])
    pending_step = plan["pending_step"]
    if pending_step is None:
        if state is not None:
            raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
        return None
    if pending_step in C6_SCENARIOS:
        if state is None:
            raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
        return state
    idempotent_c6_step_reason(pending_step)
    if state is not None:
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    return None


class JournalWriter:
    """One durable, fsynced phase/scenario journal for the post-C7 action and its recovery."""

    def __init__(self, admission: dict[str, Any], restored_binding_sha256: str, auth_binding_sha256: str):
        self.admission = admission
        self.path = Path(admission["paths"]["journal"])
        self.restored_binding_sha256 = restored_binding_sha256
        self.auth_binding_sha256 = auth_binding_sha256
        self.identity: tuple[int, int] | None = None
        self.phase: str | None = None
        self.next_step = 0
        self.revoked = False
        self.auth_state_sha256: str | None = None
        self.auth_state_path: str | None = None

    def adopt(self, identity: tuple[int, int], journal: dict[str, Any]) -> None:
        self.identity = identity
        self.phase = journal["phase"]
        self.next_step = journal["next_step"]
        self.revoked = journal["revoked"]
        self.auth_state_sha256 = journal["auth_state_sha256"]
        self.auth_state_path = journal["auth_state_path"]

    def bind_auth_state(self, path: str | None, sha256: str | None) -> None:
        """Retain the private Auth state identity so every later phase carries it forward."""
        if (path is None) != (sha256 is None):
            raise C5C6Error("AUTH_STATE_INVALID")
        if sha256 is not None:
            exact_hash(sha256, "AUTH_STATE_INVALID")
        self.auth_state_path = path
        self.auth_state_sha256 = sha256

    def record(
        self, phase: str, *, next_step: int | None = None, projection_sha256: str | None = None,
        revoked: bool | None = None,
    ) -> None:
        """Write one durable phase. The retained Auth state identity is always carried forward.

        SQL-only Auth phases and every C6 phase must not silently drop the state binding: a
        crash after `auth-applied` or `auth-revoked` has to resume with the issued identities.
        """
        if phase not in JOURNAL_PHASES:
            raise C5C6Error("JOURNAL_PHASE_INVALID")
        self.phase = phase
        self.next_step = self.next_step if next_step is None else next_step
        self.revoked = self.revoked if revoked is None else revoked
        value = journal_value(
            self.admission, phase, self.next_step, projection_sha256, self.auth_state_sha256,
            self.revoked, self.restored_binding_sha256, self.auth_binding_sha256, self.auth_state_path,
        )
        self.identity = write_or_replace_journal(self.path, value, self.identity)
        c7.fsync_directory(self.path.parent)


def source_service_files(admission: dict[str, Any], bootstrap: dict[str, Any], private_dir: Path):
    status_path = Path(admission["bootstrap"]["status_stdout_path"])
    status_raw = exact_file(status_path, bootstrap["status_sha256"], "STATUS_CREDENTIAL_INVALID", 0o600)
    base.validate_status(status_raw)
    key, password = c7.status_credentials(status_raw)
    c7.clear_secret(key)
    return c7.create_service_files(private_dir, SOURCE_PROJECT, password)


def verify_no_residue(runtime: c7.C7Runtime, project: str, service_path: Path, pgpass_path: Path, label: str) -> dict[str, int]:
    """No C5/C6 application name, open transaction, prepared transaction, or waiter may remain."""
    return validate_cleanup(runtime.query(project, service_path, pgpass_path, label, CLEANUP_SQL))


def require_absent_marker(path: Path, code: str) -> None:
    if path.exists() or path.is_symlink():
        raise C5C6Error(code)


def run_c5_pack(admission: dict[str, Any], runtime: c7.C7Runtime, pgpass_path: Path) -> dict[str, Any]:
    """Steps 3-4: the rollback-only eleven-assertion pack, with pgTAP returned to its prestate."""

    def action() -> dict[str, Any]:
        raw = run_sql_file(runtime, pgpass_path, C5_SQL_PATH, "c5-integrity-pack")
        return validate_tap(raw, 11, "C5_PACK_INVALID")

    pack, pgtap = pgtap_session(admission, runtime, pgpass_path, "c5-pack", action)
    return {"pack": pack, "pgtap": pgtap}


def run_down_refusals(runtime: c7.C7Runtime, pgpass_path: Path) -> dict[str, Any]:
    """Step 5: the two exact nonempty-down refusals, each in its own process and transaction."""
    expected = (
        ("down_0153", DOWN_0153_PATH, "55000", "STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION"),
        ("down_0152", DOWN_0152_PATH, "55000", "scope_foundation_down_requires_empty_canonical_tables"),
    )
    refusals: dict[str, Any] = {}
    for name, path, sqlstate, message in expected:
        result = managed_result(
            runtime, f"c5-{name}-refusal", down_psql_argv(pgpass_path, path),
            PARTICIPANT_TIMEOUT_SECONDS, check=False,
        )
        refusals[name] = validate_down_refusal(result, sqlstate, message)
    return refusals


def capture_source_state(runtime: c7.C7Runtime, service_path: Path, pgpass_path: Path, label: str) -> dict[str, Any]:
    """The exact fingerprint, C7 evidence, catalog/migration/role projection and empty-source value."""
    fingerprint = runtime.source_identity(pgpass_path, f"{label}-fingerprint")
    evidence = runtime.capture_evidence(SOURCE_PROJECT, service_path, pgpass_path, f"{label}-evidence")
    catalog = evidence["value"]["catalog"]
    try:
        c7.validate_catalog_migration_history(catalog)
        c7.validate_application_role(catalog)
        empty = parse_json(
            runtime.query(SOURCE_PROJECT, service_path, pgpass_path, f"{label}-empty", c7.EMPTY_SOURCE_SQL),
            "SOURCE_EMPTY_STATE_INVALID",
        )
        c7.validate_empty_source(empty)
        gate = c7.validate_session_gate(runtime.psql17_command(
            SOURCE_PROJECT, service_path, pgpass_path, f"{label}-session-gate", c7.SESSION_GATE_SQL,
        ))
    except c7.C7Error as error:
        raise C5C6Error(error.code) from error
    return {
        "catalog_sha256": sha256_bytes(base.json_bytes(catalog)),
        "empty": empty,
        "evidence": evidence,
        "evidence_sha256": c7.evidence_identity(evidence),
        "fingerprint": fingerprint,
        "fingerprint_sha256": sha256_bytes(base.json_bytes(fingerprint)),
        "migration_sha256": sha256_bytes(base.json_bytes(catalog["migration_history"])),
        "session_gate": gate,
    }


def require_unchanged_source_state(before: dict[str, Any], after: dict[str, Any]) -> None:
    for field in ("catalog_sha256", "empty", "evidence_sha256", "fingerprint", "migration_sha256", "session_gate"):
        if before[field] != after[field]:
            raise C5C6Error("SOURCE_STATE_CHANGED")


def run_pre_c7_c5(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    """`pre-c7-c5`: rollback-only C5 pack plus both down refusals on the healthy EOF1 source."""
    runner = runtime.runner
    private_dir = Path(admission["paths"]["private_dir"])
    service: tuple[Path, tuple[int, int], Path, tuple[int, int]] | None = None
    try:
        runner.set_stage("TOOLS", min(runner.global_deadline, time.monotonic() + 300))
        validate_python_and_tools(admission, runner)
        base.verify_tools(admission, runner)
        marker_gate(admission)
        require_absent_marker(Path(admission["paths"]["cleanup_marker"]), "PGTAP_RECOVERY_REQUIRED")
        protected_before = base.protected_snapshot(admission, runner, runtime.docker, "c5-before")
        runtime.protected_before = protected_before
        bootstrap, native_tap, _ = validate_bootstrap_native_tap_and_c8(admission)
        runtime.validate_source_containers(bootstrap)
        capacity = base.verify_capacity(admission, runner, runtime.docker)

        runner.set_stage("SOURCE_GATE", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        service = source_service_files(admission, bootstrap, private_dir)
        service_path, _, pgpass_path, _ = service
        before = capture_source_state(runtime, service_path, pgpass_path, "c5-source-before")
        if before["fingerprint"] != native_tap["fingerprint"]:
            raise C5C6Error("SOURCE_FINGERPRINT_CHANGED")
        admission["_active_fingerprint_sha256"] = before["fingerprint_sha256"]

        runner.set_stage("C5_PACK", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        pack = run_c5_pack(admission, runtime, pgpass_path)

        runner.set_stage("C5_DOWN_REFUSALS", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        refusals = run_down_refusals(runtime, pgpass_path)

        runner.set_stage("C5_RECHECK", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        after = capture_source_state(runtime, service_path, pgpass_path, "c5-source-after")
        require_unchanged_source_state(before, after)
        residue = verify_no_residue(runtime, SOURCE_PROJECT, service_path, pgpass_path, "c5-source-residue")
        require_absent_marker(Path(admission["paths"]["cleanup_marker"]), "PGTAP_CLEANUP_MARKER_REMAINS")
        require_absent_marker(Path(admission["paths"]["process_marker"]), "PROCESS_MARKER_REMAINS")
        if base.protected_snapshot(admission, runner, runtime.docker, "c5-after") != protected_before:
            raise C5C6Error("PROTECTED_RESOURCES_CHANGED")
        runtime.validate_source_containers(bootstrap)
    finally:
        if service is not None:
            c7.remove_service_files(*service)
    return {
        "action": "pre-c7-c5",
        "bootstrap_result_sha256": admission["bootstrap"]["result_sha256"],
        "c5_pack": pack,
        "c8_result_sha256": admission["c8"]["sha256"],
        "capacity_sha256": sha256_bytes(base.json_bytes(capacity)),
        "criterion_matrix": {
            "c5_down_refusals_exact": True,
            "c5_rollback_pack_passed": True,
            "catalog_and_migration_unchanged": True,
            "empty_source_unchanged": True,
            "fingerprint_unchanged": True,
            "no_residual_backend_or_marker": True,
            "pgtap_state_restored": True,
        },
        "down_refusals": refusals,
        "evidence_sha256": after["evidence_sha256"],
        "fingerprint_sha256": after["fingerprint_sha256"],
        "migration_sha256": after["migration_sha256"],
        "native_tap_result_sha256": admission["native_tap"]["sha256"],
        "residue": residue,
        "source_left_running": True,
    }


def bind_restore_network(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, str]:
    """Only two admitted network states: the exact C7 network, or exact absence."""
    state = admission["network_state"]
    if state["state"] == "absent":
        return runtime.create_restore_network()
    selected = base.docker_selected(runtime.runner, runtime.docker, "network", state["id"], "restore-network-existing")
    if selected.get("name") != RESTORE_NETWORK or base.selected_sha256(selected) != state["selected_sha256"]:
        raise C5C6Error("NETWORK_STATE_INVALID")
    return {"id": state["id"], "selected_sha256": state["selected_sha256"]}


def require_pre_restart_state(admission: dict[str, Any], runtime: c7.C7Runtime, observed: dict[str, Any]) -> None:
    """Zero source containers, zero restore containers, unchanged volumes, and free fixed ports."""
    runtime.require_source_stopped_removed()
    if runtime.project_containers(RESTORE_PROJECT, "restore-containers-before-restart"):
        raise C5C6Error("RESTORE_CONTAINERS_PRESENT")
    if runtime.restore_volume_snapshot("before-restart") != observed["volumes"]:
        raise C5C6Error("RESTORE_VOLUME_CHANGED")
    runtime.validate_source_volumes("before-restart")
    base.verify_ports_free()


def restart_restore_target(
    admission: dict[str, Any], runtime: c7.C7Runtime, c7_value: dict[str, Any], private_dir: Path,
):
    """Restart only the stopped C7 restored target and prove it is the exact admitted generation."""
    observed = c7_value["restore_observed"]
    require_pre_restart_state(admission, runtime, observed)
    capacity = base.verify_capacity(admission, runtime.runner, runtime.docker)
    network = bind_restore_network(admission, runtime)
    base.verify_ports_free()
    runtime.restart_attempted = True
    runtime.managed("restore-supabase-start", c7.restore_start_argv(), PHASE_TIMEOUT_SECONDS)
    status = runtime.managed("restore-supabase-status", c7.restore_status_argv(), 180)
    base.validate_status(status.stdout)
    resources = runtime.validate_restore_resources()
    if resources["volumes"] != observed["volumes"]:
        raise C5C6Error("RESTORE_VOLUME_CHANGED")
    key, password = c7.status_credentials(status.stdout)
    c7.clear_secret(key)
    service = c7.create_service_files(private_dir, RESTORE_PROJECT, password)
    return service, {"capacity": capacity, "network": network, "resources": resources}


def bind_pre_mutation_evidence(
    admission: dict[str, Any], runtime: c7.C7Runtime, c7_value: dict[str, Any],
    service_path: Path, pgpass_path: Path,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Before the first Auth or SQL mutation, require exact identity with C7's final evidence."""
    fingerprint = runtime.target_identity(service_path, pgpass_path, "c5-c6-target")
    if sha256_bytes(base.json_bytes(fingerprint)) != c7_value["target_fingerprint_sha256"]:
        raise C5C6Error("TARGET_FINGERPRINT_MISMATCH")
    evidence = runtime.capture_evidence(RESTORE_PROJECT, service_path, pgpass_path, "c5-c6-target-pre-mutation")
    if evidence["value"] != c7_value["target_final"]:
        raise C5C6Error("TARGET_EVIDENCE_MISMATCH")
    if c7.evidence_identity(evidence) != c7_value["proof"]["target_evidence"]["sha256"]:
        raise C5C6Error("TARGET_EVIDENCE_MISMATCH")
    admission["_active_fingerprint_sha256"] = sha256_bytes(base.json_bytes(fingerprint))
    return fingerprint, evidence


def auth_credential_paths(binding: dict[str, Any]) -> list[Path]:
    private_paths = binding["private_paths"]
    return [Path(private_paths[name]) for name in sorted(private_paths) if name != "state_temp"]


def delete_auth_credentials(binding: dict[str, Any]) -> list[str]:
    """Inode-bound unlink of every controller-owned Auth key, password, and issued-JWT file."""
    removed: list[str] = []
    pending: BaseException | None = None
    for path in auth_credential_paths(binding):
        try:
            if not path.exists() and not path.is_symlink():
                continue
            tap.unlink_exact(
                path, tap.marker_identity(path, "AUTH_CREDENTIAL_INVALID"), "AUTH_CREDENTIAL_CLEANUP_FAILED",
            )
            removed.append(path.name)
        except BaseException as error:
            pending = pending or error
    if pending is not None:
        raise pending
    return removed


def auth_credentials_absent(binding: dict[str, Any]) -> bool:
    return not any(path.exists() or path.is_symlink() for path in auth_credential_paths(binding))


def run_auth_sequence(
    admission: dict[str, Any], runtime: c7.C7Runtime, journal: JournalWriter, binding_path: Path,
    binding: dict[str, Any], binding_sha256: str, pgpass_path: Path, steps: tuple[str, ...],
    resumed_users: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """The fixed, journaled issued-Auth sequence. Every step ends at exactly one durable phase."""
    evidence: dict[str, Any] = {"steps": []}
    users: list[dict[str, str]] = list(resumed_users or [])
    if users:
        evidence["users"] = [{"email": item["email"], "id": item["id"], "role": item["role"]} for item in users]
        evidence["resumed_users"] = True
    for step in steps:
        if step not in AUTH_STEPS:
            raise C5C6Error("AUTH_STEP_INVALID")
        phase = AUTH_PHASE_ORDER[AUTH_STEPS.index(step) + 1]
        if step == "auth-create":
            result = run_auth_helper(admission, runtime, "auth-create", binding_path, binding, binding_sha256)
            users = result["users"]
            evidence["users"] = [{"email": item["email"], "id": item["id"], "role": item["role"]} for item in users]
            evidence["steps"].append({"sha256": sha256_bytes(base.json_bytes(result)), "step": step})
            journal.bind_auth_state(binding["private_paths"]["state"], result["state_sha256"])
            journal.record(phase)
            continue
        if not users:
            # A resumed attempt cannot reconstruct the issued Auth users from public evidence.
            raise C5C6Error("AUTH_USERS_UNAVAILABLE")
        if step in ("sql-apply", "sql-revoke"):
            result = run_c5_sql(runtime, pgpass_path, users, "apply" if step == "sql-apply" else "revoke")
            evidence["steps"].append({"sha256": sha256_bytes(base.json_bytes(result)), "step": step})
            journal.record(phase, revoked=step == "sql-revoke")
            continue
        result = run_auth_helper(admission, runtime, step, binding_path, binding, binding_sha256)
        evidence["steps"].append(
            {"cases": result["cases"], "sha256": sha256_bytes(base.json_bytes(result)), "step": step},
        )
        if step != "post-revocation":
            journal.bind_auth_state(binding["private_paths"]["state"], result["state_sha256"])
            journal.record(phase)
            continue
        verify = run_c5_sql(runtime, pgpass_path, users, "verify")
        evidence["verify_sha256"] = sha256_bytes(base.json_bytes(verify))
        evidence["credentials_removed"] = delete_auth_credentials(binding)
        if not auth_credentials_absent(binding):
            raise C5C6Error("AUTH_CREDENTIAL_RETAINED")
        # The issued keys, passwords and JWTs are gone, so the journal stops naming them.
        journal.bind_auth_state(None, None)
        journal.record(phase)
    evidence["cases"] = list(AUTH_PRE_CASES) + list(AUTH_POST_CASES)
    return evidence


def run_c6_sequence(
    admission: dict[str, Any], runtime: c7.C7Runtime, manager: ParticipantManager, journal: JournalWriter,
    service_path: Path, pgpass_path: Path, steps: tuple[str, ...], pending_step: str | None = None,
    pending_state: dict[str, bool] | None = None,
) -> dict[str, Any]:
    """The fixed schedule order, journaled at both boundaries of every step.

    A `c6-<step>-started` record is fsynced before the step runs and a `c6-<step>-complete`
    record after it, so an attempt that dies inside a committing or revoking schedule is
    resumed through `classify_scenario_resume`, never by blind re-execution.
    """
    results: list[dict[str, Any]] = []
    for step in steps:
        if step not in C6_STEPS:
            raise C5C6Error("C6_STEP_INVALID")
        runtime.runner.set_stage(
            f"C6_{step.upper().replace('-', '_')}",
            min(runtime.runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS),
        )
        if step == pending_step:
            value = run_pending_c6_step(
                admission, runtime, manager, service_path, pgpass_path, step, pending_state,
            )
        else:
            journal.record(f"c6-{step}-started", next_step=C6_STEPS.index(step))
            value = run_c6_step(admission, runtime, manager, service_path, pgpass_path, step)
        results.append(value)
        journal.record(
            f"c6-{step}-complete", next_step=C6_STEPS.index(step) + 1,
            projection_sha256=value.get("after_projection_sha256"),
        )
        verify_no_residue(runtime, RESTORE_PROJECT, service_path, pgpass_path, f"c6-{step.lower()}-residue")
    return {"scenarios": results, "steps": list(steps)}


def run_pending_c6_step(
    admission: dict[str, Any], runtime: c7.C7Runtime, manager: ParticipantManager,
    service_path: Path, pgpass_path: Path, step: str, state: dict[str, bool] | None,
) -> dict[str, Any]:
    """Continue exactly one started step under admitted classification or idempotency."""
    if step not in C6_SCENARIOS:
        reason = idempotent_c6_step_reason(step)
        if state is not None:
            raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
        value = run_c6_step(admission, runtime, manager, service_path, pgpass_path, step)
        value["resume_classification"] = "idempotent"
        value["resume_idempotency_reason"] = reason
        value["resumed"] = True
        return value
    if state is None:
        raise C5C6Error("C6_RESUME_STATE_UNRESOLVED")
    classification = classify_scenario_resume(step, state)
    if classification == "run":
        return run_c6_step(admission, runtime, manager, service_path, pgpass_path, step)
    _, projection_sha256, projection_path = capture_projection(runtime, pgpass_path, f"c6-{step.lower()}-resume-before")
    outputs = []
    for path in resume_step_files(step, classification):
        outputs.append(sha256_bytes(run_sql_file(runtime, pgpass_path, path, f"c6-{step.lower()}-resume")))
    _, after_sha256, after_path = capture_projection(runtime, pgpass_path, f"c6-{step.lower()}-resume-after")
    return {
        "after_projection_path": str(after_path),
        "after_projection_sha256": after_sha256,
        "before_projection_path": str(projection_path),
        "before_projection_sha256": projection_sha256,
        "resume_classification": classification,
        "resume_output_sha256": outputs,
        "resumed": True,
        "scenario": step,
        "step": step,
    }


def run_post_c7_c5_c6(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    """`post-c7-c5-c6` and its recovery: restart, bind, run Auth then S1-S11, then stop."""
    runner = runtime.runner
    private_dir = Path(admission["paths"]["private_dir"])
    service: tuple[Path, tuple[int, int], Path, tuple[int, int]] | None = None
    manager: ParticipantManager | None = None

    def release_clients() -> None:
        if manager is not None:
            manager.terminate_all()
        if service is not None:
            c7.remove_service_files(*service)

    try:
        runner.set_stage("TOOLS", min(runner.global_deadline, time.monotonic() + 300))
        validate_python_and_tools(admission, runner)
        base.verify_tools(admission, runner)
        marker_gate(admission)
        c7_value = validate_c7_binding(admission)
        base.verify_images(
            {"expected_containers": admission["restore_resources"]["expected_containers"]}, runner, runtime.docker,
        )
        protected_before = base.protected_snapshot(admission, runner, runtime.docker, "c5-c6-before")
        runtime.protected_before = protected_before

        runner.set_stage("RESTORE_RESTART", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        service, restart = restart_restore_target(admission, runtime, c7_value, private_dir)
        service_path, _, pgpass_path, _ = service
        fingerprint, evidence = bind_pre_mutation_evidence(admission, runtime, c7_value, service_path, pgpass_path)
        recovering = admission["action"] == "recover-post-c7-c5-c6"
        binding_path_value = Path(admission["paths"]["restored_binding"])
        if recovering:
            # Recovery binds the original attempt's receipt; it is verified, never rewritten.
            restored_binding_sha256 = verify_restored_binding(
                binding_path_value, admission, c7_value, fingerprint, evidence,
            )
        else:
            restored_binding_sha256 = write_restored_binding(
                binding_path_value,
                restored_binding_value(
                    admission, c7_value, fingerprint, evidence, restart["resources"], restart["network"],
                    restart["capacity"], protected_before,
                ),
            )

        nonce = secrets.token_hex(16)
        auth_binding = auth_binding_value(admission, private_dir, nonce, fingerprint, c7_value, restored_binding_sha256)
        auth_binding_path = private_dir / f"c5-auth-{nonce}.binding.json"
        auth_binding_bytes = base.json_bytes(auth_binding)
        write_private_bytes(auth_binding_path, auth_binding_bytes)
        auth_binding_sha256 = sha256_bytes(auth_binding_bytes)

        journal = JournalWriter(admission, restored_binding_sha256, auth_binding_sha256)
        resumed_users: list[dict[str, str]] | None = None
        pending_state: dict[str, bool] | None = None
        if recovering:
            resumed, identity = validate_journal(admission, restored_binding_sha256)
            journal.adopt(identity, resumed)
            plan = resume_plan(resumed)
            resumed_users = resume_auth_users(admission, resumed, auth_binding, journal)
            pending_state = require_pending_state(admission, plan)
        else:
            journal.record("target-bound")
            plan = resume_plan({"next_step": 0, "phase": "target-bound"})
        if plan["complete"]:
            raise C5C6Error("JOURNAL_ALREADY_COMPLETE")
        # The plan's retained-secret classification becomes the public recovery marker if this
        # attempt dies here: while Auth is in flight the issued keys still exist on disk, so a
        # FAIL result must say so without ever naming or carrying the material itself.
        runtime.credentials_retained = plan["credentials_retained"]

        runner.set_stage("C5_AUTH", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        auth = run_auth_sequence(
            admission, runtime, journal, auth_binding_path, auth_binding, auth_binding_sha256,
            pgpass_path, plan["auth_steps"], resumed_users,
        )
        if not auth_credentials_absent(auth_binding):
            raise C5C6Error("AUTH_CREDENTIAL_RETAINED")
        runtime.credentials_retained = False

        manager = ParticipantManager(admission, runner, pgpass_path)
        c6 = run_c6_sequence(
            admission, runtime, manager, journal, service_path, pgpass_path, plan["c6_steps"],
            plan["pending_step"], pending_state,
        )

        runner.set_stage("C6_VERIFY", min(runner.global_deadline, time.monotonic() + PHASE_TIMEOUT_SECONDS))
        if runtime.target_identity(service_path, pgpass_path, "c5-c6-target-final") != fingerprint:
            raise C5C6Error("TARGET_FINGERPRINT_MISMATCH")
        final_evidence = runtime.capture_evidence(RESTORE_PROJECT, service_path, pgpass_path, "c5-c6-target-final")
        final_catalog = final_evidence["value"]["catalog"]
        if sha256_bytes(base.json_bytes(final_catalog["migration_history"])) != c7_value["migration_sha256"]:
            raise C5C6Error("TARGET_MIGRATION_CHANGED")
        residue = verify_no_residue(runtime, RESTORE_PROJECT, service_path, pgpass_path, "c5-c6-final-residue")
        journal.record("verified", next_step=len(C6_STEPS))
    except BaseException:
        try:
            release_clients()
        except BaseException:
            pass
        raise
    release_clients()
    require_absent_marker(Path(admission["paths"]["process_marker"]), "PROCESS_MARKER_REMAINS")
    require_absent_marker(Path(admission["paths"]["cleanup_marker"]), "PGTAP_CLEANUP_MARKER_REMAINS")

    runner.set_stage("RESTORE_STOP", min(runner.global_deadline, time.monotonic() + STOP_TIMEOUT_SECONDS))
    if not c7.data_preserving_stop(runtime, RESTORE_PROJECT, RESTORE_WORKDIR, "c5-c6-data-preserving-stop"):
        raise C5C6Error("RESTORE_STOP_UNRESOLVED")
    runtime.target_stopped = True
    if runtime.project_containers(RESTORE_PROJECT, "restore-containers-after-stop"):
        raise C5C6Error("RESTORE_STOP_UNRESOLVED")
    if runtime.restore_volume_snapshot("after-stop") != c7_value["restore_observed"]["volumes"]:
        raise C5C6Error("RESTORE_VOLUME_CHANGED")
    runtime.validate_source_volumes("after-stop")
    base.verify_ports_free()
    if base.protected_snapshot(admission, runner, runtime.docker, "c5-c6-after") != protected_before:
        raise C5C6Error("PROTECTED_RESOURCES_CHANGED")
    return {
        "action": admission["action"],
        "auth": auth,
        "c6": c6,
        "c7_proof_sha256": admission["c7"]["proof"]["sha256"],
        "criterion_matrix": {
            "auth_credentials_removed": True,
            "c5_issued_token_cases_passed": True,
            "c6_all_schedules_passed": True,
            "no_residual_backend_or_marker": True,
            "restore_volumes_preserved": True,
            "source_volumes_unchanged": True,
            "target_bound_before_mutation": True,
            "target_stopped_data_preserving": True,
        },
        "final_evidence_sha256": c7.evidence_identity(final_evidence),
        "journal_path": str(journal.path),
        "residue": residue,
        "restored_binding_sha256": restored_binding_sha256,
        "target_fingerprint_sha256": sha256_bytes(base.json_bytes(fingerprint)),
        "target_stopped": True,
    }


def containment_report(
    *, attempt: str, failures: Iterable[str], stop_ok: bool, restart_attempted: bool,
    protected_after: dict[str, str] | None, restore_volumes: list[dict[str, str]],
) -> dict[str, Any]:
    ordered = sorted(set(failures))
    return {
        "attempt": attempt,
        "failures": ordered,
        "protected_inventory_sha256": sha256_bytes(base.json_bytes(protected_after)),
        "restart_attempted": restart_attempted,
        "restore_volume_inventory_sha256": sha256_bytes(base.json_bytes(restore_volumes)),
        "schema": FAILURE_CONTAINMENT_SCHEMA,
        "status": "PASS" if not ordered else "FAIL",
        "target_stopped": stop_ok,
    }


def contain_failed_run(admission: dict[str, Any], runtime: c7.C7Runtime) -> None:
    """Reap only known controller groups, stop data-preservingly, and prove nothing was lost."""
    failures: list[str] = []
    protected_after: dict[str, str] | None = None
    volumes: list[dict[str, str]] = []
    restart_attempted = bool(getattr(runtime, "restart_attempted", False))
    protected_before = getattr(runtime, "protected_before", None)
    runtime.runner.set_stage(
        "FAILURE_CONTAINMENT", min(runtime.runner.global_deadline, time.monotonic() + STOP_TIMEOUT_SECONDS),
    )
    try:
        require_absent_marker(Path(admission["paths"]["process_marker"]), "PROCESS_MARKER_REMAINS")
    except BaseException:
        failures.append("process-marker")
    stop_ok = bool(getattr(runtime, "target_stopped", False))
    if restart_attempted:
        if not stop_ok:
            try:
                stop_ok = c7.data_preserving_stop(
                    runtime, RESTORE_PROJECT, RESTORE_WORKDIR, "c5-c6-failure-data-preserving-stop", check=False,
                )
            except BaseException:
                stop_ok = False
        if not stop_ok:
            failures.append("restore-stop")
        try:
            if runtime.project_containers(RESTORE_PROJECT, "c5-c6-failure-containers"):
                failures.append("restore-containers")
        except BaseException:
            failures.append("restore-containers")
        try:
            volumes = runtime.restore_volume_snapshot("failure-after-stop")
            if len(volumes) != 2:
                failures.append("restore-volumes")
        except BaseException:
            failures.append("restore-volumes")
        try:
            base.verify_ports_free()
        except BaseException:
            failures.append("ports")
    if admission["source_volumes"] is not None:
        try:
            runtime.validate_source_volumes("failure-final")
        except BaseException:
            failures.append("source-volumes")
    try:
        protected_after = base.protected_snapshot(admission, runtime.runner, runtime.docker, "c5-c6-failure-final")
        if protected_before is None or protected_after != protected_before:
            failures.append("protected-resources")
    except BaseException:
        failures.append("protected-resources")
    report = containment_report(
        attempt=admission["attempt"], failures=failures, stop_ok=stop_ok,
        restart_attempted=restart_attempted, protected_after=protected_after, restore_volumes=volumes,
    )
    report_path = Path(admission["paths"]["private_dir"]) / "failure-containment.json"
    try:
        base.exclusive_json(report_path, report)
        runtime.failure_containment = {
            "path": str(report_path), "sha256": base.sha256_path(report_path), "status": report["status"],
        }
    except BaseException:
        failures.append("containment-report")
    if failures:
        raise C5C6Error("FAILURE_CONTAINMENT_UNRESOLVED")


def failure_code_for(error: BaseException) -> str:
    if isinstance(error, base.RunnerError):
        return error.code
    if isinstance(error, (base.RunnerInterrupted, KeyboardInterrupt)):
        return "RUN_INTERRUPTED"
    return "UNEXPECTED_CONTROLLER_ERROR"


def action_pre_c7_c5(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    try:
        return run_pre_c7_c5(admission, runtime)
    except BaseException:
        try:
            contain_failed_run(admission, runtime)
        except BaseException as containment_error:
            runtime.containment_failure_code = failure_code_for(containment_error)
        raise


def action_post_c7_c5_c6(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    try:
        return run_post_c7_c5_c6(admission, runtime)
    except BaseException:
        try:
            contain_failed_run(admission, runtime)
        except BaseException as containment_error:
            runtime.containment_failure_code = failure_code_for(containment_error)
        raise


def action_recover_post_c7_c5_c6(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    return action_post_c7_c5_c6(admission, runtime)


ACTION_HANDLERS = {
    "pre-c7-c5": action_pre_c7_c5,
    "post-c7-c5-c6": action_post_c7_c5_c6,
    "recover-post-c7-c5-c6": action_recover_post_c7_c5_c6,
}


def run_action(admission: dict[str, Any], runtime: c7.C7Runtime) -> dict[str, Any]:
    handler = ACTION_HANDLERS.get(admission["action"])
    if handler is None:
        raise C5C6Error("ACTION_INVALID")
    return handler(admission, runtime)


def publish_result(
    admission: dict[str, Any], runner: base.CommandRunner, runtime: c7.C7Runtime | None,
    sequence: dict[str, Any], status: str, failure_code: str | None, stage: str,
    started_epoch: int, started_mono: float,
) -> tuple[str, str | None]:
    commands_path = Path(admission["paths"]["private_dir"]) / "command-receipts.json"
    command_sha256: str | None = None
    try:
        base.exclusive_json(commands_path, {"commands": runner.receipts, "schema": COMMAND_RECEIPT_SCHEMA})
        command_sha256 = base.sha256_path(commands_path)
    except BaseException:
        status = "FAIL"
        failure_code = failure_code or "COMMAND_RECEIPT_PUBLISH_FAILED"
    journal_path = Path(admission["paths"]["journal"])
    journal_present = journal_path.is_file()
    pre_action = admission["action"] == "pre-c7-c5"
    result = {
        "action": admission["action"],
        "admission_sha256": admission["_admission_sha256"],
        "attempt": admission["attempt"],
        "auth": sequence.get("auth"),
        "c5_pack": sequence.get("c5_pack"),
        "c6": sequence.get("c6"),
        "c7_proof_sha256": sequence.get("c7_proof_sha256"),
        "command_count": len(runner.receipts),
        "command_receipts_sha256": command_sha256,
        "criterion_matrix": sequence.get("criterion_matrix"),
        "down_refusals": sequence.get("down_refusals"),
        "elapsed_seconds": round(time.monotonic() - started_mono, 3),
        "failure_code": failure_code,
        "containment_failure_code": getattr(runtime, "containment_failure_code", None),
        "failure_containment": getattr(runtime, "failure_containment", None),
        "finished_epoch": int(time.time()),
        "journal_path": str(journal_path) if journal_present else None,
        "journal_sha256": base.sha256_path(journal_path) if journal_present else None,
        "live_proof": status == "PASS",
        "process_group_empty": runner.active is None,
        "profile": SOURCE_PROFILE if pre_action else RESTORE_PROFILE,
        "project_id": SOURCE_PROJECT if pre_action else RESTORE_PROJECT,
        "residue": sequence.get("residue"),
        "restored_binding_sha256": sequence.get("restored_binding_sha256"),
        "schema": RESULT_SCHEMA,
        "source_left_running": sequence.get("source_left_running", False),
        "stage": stage,
        "started_epoch": started_epoch,
        "status": status,
        "target_fingerprint_sha256": sequence.get("target_fingerprint_sha256"),
        "target_stopped": sequence.get("target_stopped", False),
    }
    if status != "PASS":
        # Recovery marker only, never the material: a FAIL that stopped with the issued Auth
        # credentials still on disk says so, so the operator knows a retained-secret cleanup
        # is owed. A clean stop publishes no marker at all.
        result["credentials_retained"] = bool(getattr(runtime, "credentials_retained", False))
    try:
        base.exclusive_json(Path(admission["paths"]["result_path"]), result)
    except BaseException:
        status = "FAIL"
        failure_code = failure_code or "RESULT_PUBLISH_FAILED"
    return status, failure_code


def run(
    action: str, admission_path: Path, expected_admission_sha256: str,
    auth_binding_path: Path, expected_auth_binding_sha256: str,
) -> dict[str, Any]:
    if action not in ACTIONS:
        raise C5C6Error("ACTION_INVALID")
    admission: dict[str, Any] | None = None
    runner: base.CommandRunner | None = None
    runtime: c7.C7Runtime | None = None
    lease_fd: int | None = None
    status = "FAIL"
    failure_code: str | None = None
    stage = "ADMISSION"
    started_epoch = int(time.time())
    started_mono = time.monotonic()
    sequence: dict[str, Any] = {}
    try:
        # Every admission, auth-binding, source and review check completes and fails closed
        # before the shared global lease is opened, so a refused invocation never takes it.
        c7.validate_controller_environment(dict(os.environ))
        auth_binding = read_auth_binding(auth_binding_path, expected_auth_binding_sha256)
        candidate = read_admission(
            admission_path, expected_admission_sha256, auth_binding=auth_binding, expected_action=action,
        )
        stage = "LEASE"
        lease_fd = base.acquire_lease()
        admission = candidate
        base.verify_lease_binding(lease_fd, admission["lease"])
        private_dir = Path(admission["paths"]["private_dir"])
        create_private_directory(private_dir)
        Path(admission["paths"]["proof_dir"]).mkdir(mode=0o755)
        runner = base.CommandRunner(private_dir, time.monotonic() + (admission["deadline_epoch"] - time.time()))
        runtime = c7.C7Runtime(admission, runner)
        runtime.protected_before = None
        runtime.restart_attempted = False
        runtime.target_stopped = False
        runtime.credentials_retained = False
        stage = "SEQUENCE"
        sequence = run_action(admission, runtime)
        status = "PASS"
        stage = "COMPLETE"
    except (base.RunnerInterrupted, KeyboardInterrupt):
        failure_code = "RUN_INTERRUPTED"
    except (C5C6Error, base.RunnerError) as error:
        failure_code = failure_code_for(error)
    except BaseException:
        failure_code = "UNEXPECTED_CONTROLLER_ERROR"
    finally:
        if admission is not None and runner is not None:
            status, failure_code = publish_result(
                admission, runner, runtime, sequence, status, failure_code, stage, started_epoch, started_mono,
            )
        if lease_fd is not None:
            try:
                fcntl.flock(lease_fd, fcntl.LOCK_UN)
            finally:
                os.close(lease_fd)
    if admission is None:
        raise C5C6Error(failure_code or "ADMISSION_UNAVAILABLE")
    return {"failure_code": failure_code, "result_path": admission["paths"]["result_path"], "status": status}


def signal_handler(_signum: int, _frame: Any) -> None:
    raise base.RunnerInterrupted


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fresh-database-c5-c6-run.py",
        description=(
            "Run one admitted C5/C6 action against the fixed fresh-database targets. Every action "
            "requires one fresh reviewed mode-0600 admission and the operator-supplied mode-0600 C5 "
            "Auth three-file binding. No target, endpoint, port, SQL, scenario, or cleanup mode is "
            "selectable, and nothing runs without an exact admission."
        ),
        allow_abbrev=False,
    )
    parser.add_argument("--action", required=True, choices=list(ACTIONS), help="the exact admitted action")
    parser.add_argument("--admission", required=True, help="absolute path to the reviewed admission JSON")
    parser.add_argument("--admission-sha256", required=True, help="exact lowercase SHA-256 of that admission")
    parser.add_argument(
        "--auth-binding", required=True,
        help="absolute path to the operator-supplied C5 Auth three-file hash and review binding",
    )
    parser.add_argument("--auth-binding-sha256", required=True, help="exact lowercase SHA-256 of that binding")
    return parser


def validate_cli(namespace: argparse.Namespace) -> tuple[str, Path, str, Path, str]:
    admission_path = Path(namespace.admission)
    auth_binding_path = Path(namespace.auth_binding)
    if not admission_path.is_absolute():
        raise C5C6Error("ADMISSION_PATH_INVALID")
    if not auth_binding_path.is_absolute():
        raise C5C6Error("AUTH_BINDING_PATH_INVALID")
    exact_hash(namespace.admission_sha256, "ADMISSION_HASH_INVALID")
    exact_hash(namespace.auth_binding_sha256, "AUTH_BINDING_HASH_INVALID")
    return (
        namespace.action, admission_path, namespace.admission_sha256,
        auth_binding_path, namespace.auth_binding_sha256,
    )


def main(argv: list[str]) -> int:
    try:
        namespace = build_parser().parse_args(argv)
    except SystemExit as exit_request:
        return int(exit_request.code or 0)
    try:
        arguments = validate_cli(namespace)
    except C5C6Error as error:
        print(f"REFUSING: {error.code}", file=sys.stderr)
        return 2
    old_term = signal.signal(signal.SIGTERM, signal_handler)
    old_int = signal.signal(signal.SIGINT, signal_handler)
    old_umask = os.umask(0o077)
    try:
        outcome = run(*arguments)
        print(f"{outcome['status']} {outcome['result_path']}")
        return 0 if outcome["status"] == "PASS" else 1
    except (C5C6Error, base.RunnerError) as error:
        refused = error.code in REFUSAL_CODES
        print(f"{'REFUSING: ' if refused else ''}{error.code}", file=sys.stderr)
        return 2 if refused else 1
    finally:
        os.umask(old_umask)
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
