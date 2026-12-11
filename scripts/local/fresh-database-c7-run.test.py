#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch


MODULE_PATH = Path(__file__).with_name("fresh-database-c7-run.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_c7_run", MODULE_PATH)
assert SPEC and SPEC.loader
c7 = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = c7
SPEC.loader.exec_module(c7)


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_private_json(path: Path, value: dict) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()
    path.write_bytes(raw)
    path.chmod(0o600)
    return hashlib.sha256(raw).hexdigest()


def image_contract(service: str) -> dict:
    return {
        "bindings": c7.EXPECTED_BINDINGS[service],
        "image_id": c7.EXPECTED_IMAGE_IDENTITIES[service][0],
        "image_ref": c7.base.EXPECTED_IMAGE_REFS[service],
        "name": f"supabase_{service}_{c7.RESTORE_PROJECT}",
        "repo_digest": c7.EXPECTED_IMAGE_IDENTITIES[service][1],
        "required_labels": {
            "com.docker.compose.project": c7.RESTORE_PROJECT,
            "com.supabase.cli.project": c7.RESTORE_PROJECT,
        },
        "service": service,
    }


class FakeResponse:
    def __init__(self, value: bytes, status: int = 200):
        self.value = value
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _maximum: int) -> bytes:
        return self.value


class FakeRuntime:
    def __init__(self, returncode: int = 0):
        self.returncode = returncode
        self.calls = []

    def managed(self, label, argv, timeout, check=True):
        self.calls.append((label, argv, timeout, check))
        return c7.base.CommandResult(self.returncode, b"", b"", False)


class C7ControllerTests(unittest.TestCase):
    def make_admission(self, goal: Path) -> dict:
        attempt = "c7-recreation-restore-1788849999"
        run_root = goal / "runs" / attempt
        run_root.mkdir(parents=True)
        (run_root / "admission.json").write_text("{}\n")
        (run_root / "admission.json").chmod(0o600)

        bootstrap_private = goal / "private/fresh-db-20260908-a2-eof1"
        bootstrap_private.mkdir(parents=True, mode=0o700)
        bootstrap_private.chmod(0o700)
        status_path = bootstrap_private / "033-supabase-status.stdout"
        status = {
            "API_URL": c7.API_URL,
            "DB_URL": "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
            "INBUCKET_URL": "http://127.0.0.1:58424",
            "SERVICE_ROLE_KEY": "x" * 64,
        }
        write_private_json(status_path, status)
        source_volume = {"name": f"db-data_{c7.SOURCE_PROJECT}", "selected_sha256": "d" * 64}
        source_containers = []
        for index, service in enumerate(c7.SERVICES, start=1):
            source_containers.append({
                "id": f"{index:x}" * 64,
                "image_id": c7.EXPECTED_IMAGE_IDENTITIES[service][0],
                "image_ref": c7.base.EXPECTED_IMAGE_REFS[service],
                "name": f"supabase_{service}_{c7.SOURCE_PROJECT}",
                "repo_digest": c7.EXPECTED_IMAGE_IDENTITIES[service][1],
                "selected_sha256": f"{index + 6:x}" * 64,
            })
        source_db = next(item for item in source_containers if item["name"] == f"supabase_db_{c7.SOURCE_PROJECT}")
        bootstrap_result_path = goal / "proof/fresh-db-20260908-a2-eof1-result.json"
        bootstrap_result = {
            "attempt": "fresh-db-20260908-a2-eof1",
            "cleanup_status": "NOT_NEEDED",
            "containers": source_containers,
            "manifest_sha256": c7.MIGRATION_MANIFEST_SHA256,
            "migration_count": 125,
            "migration_history": {
                "count": 125,
                "sha256": c7.base.sha256_bytes(c7.base.json_bytes(c7.base.expected_migration_versions())),
                "versions": c7.base.expected_migration_versions(),
            },
            "network": {"id": "2" * 64, "name": c7.SOURCE_NETWORK, "selected_sha256": "b" * 64},
            "profile": c7.SOURCE_PROFILE,
            "project_id": c7.SOURCE_PROJECT,
            "protected_after_match": True,
            "schema": c7.base.RESULT_SCHEMA,
            "status": "PASS",
            "status_sha256": sha(status_path),
            "volumes": [source_volume],
        }
        bootstrap_sha = write_private_json(bootstrap_result_path, bootstrap_result)

        source_database = {
            "container_id": source_db["id"],
            "container_selected_sha256": source_db["selected_sha256"],
            "image_id": source_db["image_id"],
            "image_ref": source_db["image_ref"],
            "network_id": "2" * 64,
            "network_selected_sha256": "b" * 64,
            "repo_digest": source_db["repo_digest"],
            "volume_destination": "/var/lib/postgresql/data",
            "volume_name": source_volume["name"],
            "volume_selected_sha256": source_volume["selected_sha256"],
        }
        source_fingerprint = {
            "configured_port": 5432,
            "container_inet_server_port": None,
            "container_transport": "unix",
            "data_directory": "/var/lib/postgresql/data",
            "database": "postgres",
            "host_inet_server_port": 5432,
            "host_transport": "tcp",
            "server_version_num": "170006",
            "system_identifier": "123456789",
            "user": "postgres",
        }

        tap_path = goal / "proof/fresh-db-20260908-a2-native-tap-a1-result.json"
        tap_sha = write_private_json(tap_path, {
            "bootstrap_result_sha256": bootstrap_sha,
            "cleanup_status": "PASS",
            "credential_removed": True,
            "database": source_database,
            "fingerprint": source_fingerprint,
            "pgtap": {"cleanup_marker_remaining": False},
            "process_group_empty": True,
            "profile": c7.SOURCE_PROFILE,
            "project_id": c7.SOURCE_PROJECT,
            "schema": c7.tap.RESULT_SCHEMA,
            "status": "PASS",
            "test_count": c7.tap.TOTAL_TESTS,
        })

        source_sha = {name: sha(path) for name, path in c7.SOURCE_PATHS.items()}
        review_path = goal / "reviews/c7-source-review.json"
        review_sha = write_private_json(review_path, {
            "role": "independent",
            "schema": c7.SOURCE_REVIEW_SCHEMA,
            "source_sha256": source_sha,
            "verdict": "PASS",
        })
        ownership = {
            "com.docker.compose.project": c7.RESTORE_PROJECT,
            "com.supabase.cli.project": c7.RESTORE_PROJECT,
        }
        admission = {
            "attempt": attempt,
            "bootstrap": {
                "private_dir": str(bootstrap_private),
                "result_path": str(bootstrap_result_path),
                "result_sha256": bootstrap_sha,
                "status_stdout_path": str(status_path),
            },
            "capacity": dict(c7.EXPECTED_CAPACITY),
            "contracts": {name: {"path": str(path), "sha256": digest} for name, (path, digest) in c7.CONTRACTS.items()},
            "database": source_database,
            "deadline_epoch": int(time.time()) + c7.MIN_REMAINING_SECONDS + 60,
            "lease": {"device": 1, "inode": 2, "path": str(c7.base.LEASE_PATH), "sha256": "a" * 64},
            "limits": {
                "http_timeout_seconds": c7.HTTP_TIMEOUT_SECONDS,
                "min_remaining_seconds": c7.MIN_REMAINING_SECONDS,
                "phase_timeout_seconds": c7.PHASE_TIMEOUT_SECONDS,
                "stop_timeout_seconds": c7.STOP_TIMEOUT_SECONDS,
            },
            "native_tap": {"path": str(tap_path), "sha256": tap_sha},
            "paths": {
                "private_dir": str(run_root / "private"),
                "process_marker": str(run_root / "private/process-active.json"),
                "proof_dir": str(run_root / "proof"),
                "result_path": str(run_root / "proof/c7-result.json"),
                "state_root": str(run_root),
            },
            "ports": list(c7.PORTS),
            "profiles": {
                "source": {"api_url": c7.API_URL, "network": c7.SOURCE_NETWORK, "profile": c7.SOURCE_PROFILE, "project_id": c7.SOURCE_PROJECT, "workdir": str(c7.SOURCE_WORKDIR)},
                "restore": {"api_url": c7.API_URL, "network": c7.RESTORE_NETWORK, "profile": c7.RESTORE_PROFILE, "project_id": c7.RESTORE_PROJECT, "workdir": str(c7.RESTORE_WORKDIR)},
            },
            "protected_resources": [{"canonical_sha256": "f" * 64, "kind": "volume", "name": "protected-volume"}],
            "receipts": {
                "platform_fixture_review": {"path": str(c7.PLATFORM_FIXTURE_REVIEW[0]), "sha256": c7.PLATFORM_FIXTURE_REVIEW[1]},
                "restore_profile_review": {"path": str(c7.RESTORE_PROFILE_REVIEW[0]), "sha256": c7.RESTORE_PROFILE_REVIEW[1]},
                "source_review": {"path": str(review_path), "sha256": review_sha},
            },
            "restore_resources": {
                "expected_containers": [image_contract(service) for service in c7.SERVICES],
                "expected_volumes": list(c7.EXPECTED_RESTORE_VOLUMES),
                "network_labels": {**ownership, "terroir.fresh.attempt": attempt, "terroir.fresh.profile": c7.RESTORE_PROFILE},
                "ownership_labels": ownership,
            },
            "schema": c7.ADMISSION_SCHEMA,
            "source_sha256": source_sha,
            "source_volumes": [source_volume],
            "tools": {
                "docker": {"client_version": "1", "path": "/usr/local/bin/docker", "resolved_path": "/usr/local/bin/docker", "server_arch": "arm64", "server_os": "linux", "server_version": "1", "sha256": "1" * 64},
                "node": {"path": "/opt/homebrew/bin/node", "resolved_path": "/opt/homebrew/bin/node", "sha256": "2" * 64, "version": "24.0.0"},
                "supabase": {"path": c7.SUPABASE_PATH, "resolved_path": c7.SUPABASE_PATH, "sha256": c7.SUPABASE_SHA256, "version": "2.109.1"},
                "supabase_go": {"path": c7.SUPABASE_GO_PATH, "resolved_path": c7.SUPABASE_GO_PATH, "sha256": c7.SUPABASE_GO_SHA256, "version": "2.109.1"},
            },
            "verdict": "PASS",
        }
        write_private_json(run_root / "admission.json", admission)
        return admission

    def test_admission_binds_exact_profiles_receipts_sources_and_no_markers(self):
        with tempfile.TemporaryDirectory(prefix="c7-admission-") as temporary:
            goal = Path(temporary).resolve()
            admission = self.make_admission(goal)
            admission_path = Path(admission["paths"]["state_root"]) / "admission.json"
            with patch.object(c7, "GOAL_ROOT", goal):
                self.assertIs(c7.validate_admission(admission, admission_path, sha(admission_path)), admission)
                admission["profiles"]["source"]["api_url"] = "http://127.0.0.1:58321"
                write_private_json(admission_path, admission)
                with self.assertRaisesRegex(c7.C7Error, "ADMISSION_IDENTITY_INVALID"):
                    c7.validate_admission(admission, admission_path, sha(admission_path))

    def test_admission_rejects_alternate_file_and_relaxed_capacity(self):
        with tempfile.TemporaryDirectory(prefix="c7-admission-path-") as temporary:
            goal = Path(temporary).resolve()
            admission = self.make_admission(goal)
            admission_path = Path(admission["paths"]["state_root"]) / "admission.json"
            alternate = goal / "alternate.json"
            write_private_json(alternate, admission)
            with patch.object(c7, "GOAL_ROOT", goal):
                with self.assertRaisesRegex(c7.C7Error, "ADMISSION_PATHS_INVALID"):
                    c7.validate_admission(admission, alternate, sha(alternate))
                admission["capacity"]["max_running_containers"] = 13
                write_private_json(admission_path, admission)
                with self.assertRaisesRegex(c7.C7Error, "CAPACITY_CONTRACT_INVALID"):
                    c7.validate_admission(admission, admission_path, sha(admission_path))

    def test_unresolved_native_tap_marker_blocks_admission(self):
        with tempfile.TemporaryDirectory(prefix="c7-marker-") as temporary:
            goal = Path(temporary).resolve()
            admission = self.make_admission(goal)
            marker = goal / "private/fresh-db-20260908-a2-native-tap-cleanup-required.json"
            marker.write_text("{}")
            admission_path = Path(admission["paths"]["state_root"]) / "admission.json"
            with patch.object(c7, "GOAL_ROOT", goal):
                with self.assertRaisesRegex(c7.C7Error, "UNRESOLVED_LIFECYCLE_MARKER"):
                    c7.validate_admission(admission, admission_path, sha(admission_path))

    def test_native_tap_receipt_is_bound_to_database_and_fingerprint(self):
        with tempfile.TemporaryDirectory(prefix="c7-native-binding-") as temporary:
            goal = Path(temporary).resolve()
            admission = self.make_admission(goal)
            result = c7.validate_native_tap_receipt(
                admission["native_tap"], admission["bootstrap"]["result_sha256"], admission["database"],
            )
            self.assertEqual(result["database"], admission["database"])
            changed = {**admission["database"], "container_id": "9" * 64}
            with self.assertRaisesRegex(c7.C7Error, "NATIVE_TAP_BINDING_INVALID"):
                c7.validate_native_tap_receipt(admission["native_tap"], admission["bootstrap"]["result_sha256"], changed)

    def test_dump_and_stop_argv_are_fixed_and_non_destructive(self):
        backup = Path("/private/backup")
        commands = [c7.dump_argv(name, backup) for name in ("01-roles.sql", "03-application-schema.sql", "04-auth-data.sql", "05-application-data.sql", "06-storage-data.sql", "08-application-history-data.sql")]
        flattened = " ".join(" ".join(command) for command in commands)
        self.assertNotIn(" data.sql ", flattened)
        self.assertIn("--schema auth", flattened)
        self.assertIn("--schema storage", flattened)
        self.assertIn("--schema public,scope_internal,stock_internal", flattened)
        self.assertEqual(flattened.count("--local"), 6)
        for project, workdir in ((c7.SOURCE_PROJECT, c7.SOURCE_WORKDIR), (c7.RESTORE_PROJECT, c7.RESTORE_WORKDIR)):
            stop = c7.stop_argv(project, workdir)
            self.assertNotIn("--no-backup", stop)
            self.assertNotIn("--all", stop)
        for forbidden in ((c7.SOURCE_PROJECT, c7.RESTORE_WORKDIR), ("other", c7.SOURCE_WORKDIR)):
            with self.assertRaisesRegex(c7.C7Error, "STOP_TARGET_INVALID"):
                c7.stop_argv(*forbidden)

    def test_restore_argv_uses_one_pg17_transaction_and_exact_order(self):
        admission = {"tools": {"docker": {"path": "/docker"}}}
        argv = c7.restore_psql17_argv(admission, Path("/private/service"), Path("/private/pass"), Path("/private/backup"))
        self.assertIn(c7.DATABASE_IMAGE, argv)
        self.assertIn("--single-transaction", argv)
        restored = [argv[index + 1].removeprefix("/backup/") for index, value in enumerate(argv) if value == "--file"]
        self.assertEqual(tuple(restored), c7.ARTIFACT_NAMES)
        actions = [argv[index + 1] for index, value in enumerate(argv) if value in ("--file", "--command")]
        self.assertEqual(actions, [
            "/backup/01-roles.sql",
            c7.TEMP_SCOPE_MEMBERSHIP_SQL,
            *[f"/backup/{name}" for name in c7.ARTIFACT_NAMES[1:]],
            c7.FINAL_SCOPE_MEMBERSHIP_SQL,
        ])
        self.assertNotIn("secret-password", " ".join(argv))

    def test_dump_coverage_requires_managed_and_application_copy_targets(self):
        with tempfile.TemporaryDirectory(prefix="c7-dumps-") as temporary:
            backup = Path(temporary) / "private/backup"
            backup.mkdir(parents=True)
            contents = {
                "01-roles.sql": "CREATE ROLE scope_authorizer;\nALTER ROLE scope_authorizer WITH NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN BYPASSRLS;\n",
                "02-application-extensions.sql": (
                    "CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions VERSION '1';\n"
                    "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions VERSION '1';\n"
                    "CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA extensions VERSION '1';\n"
                ),
                "03-application-schema.sql": "CREATE TABLE public.fixture(id integer);\n",
                "04-auth-data.sql": "COPY auth.users (id) FROM stdin;\n\\.\nCOPY auth.identities (id) FROM stdin;\n\\.\n",
                "05-application-data.sql": "COPY public.fixture (id) FROM stdin;\n\\.\nSELECT pg_catalog.setval('public.fixture_id_seq', 1, true);\n",
                "06-storage-data.sql": "COPY storage.buckets (id) FROM stdin;\n\\.\nCOPY storage.objects (id) FROM stdin;\n\\.\n",
                "07-history-bootstrap.sql": c7.HISTORY_BOOTSTRAP_SQL,
                "08-application-history-data.sql": "COPY supabase_migrations.schema_migrations (version) FROM stdin;\n\\.\n",
                "09-managed-overlays.sql": c7.MANAGED_OVERLAYS_SQL,
                "10-application-cron.sql": c7.APPLICATION_CRON_SQL,
            }
            for name, text in contents.items():
                path = backup / name
                path.write_text(text)
                path.chmod(0o600)
            tables = {"auth.users", "auth.identities", "public.fixture", "storage.buckets", "storage.objects", "supabase_migrations.schema_migrations"}
            sequences = {"public.fixture_id_seq"}
            inventory = c7.validate_dump_coverage(backup, tables, sequences)
            self.assertEqual(len(inventory), 10)
            with (backup / "03-application-schema.sql").open("a") as handle:
                handle.write("-- changed after source shutdown\n")
            with self.assertRaisesRegex(c7.C7Error, "BACKUP_ARTIFACT_REBIND_FAILED"):
                c7.validate_artifact_rebind(backup, tables, sequences, inventory)
            (backup / "03-application-schema.sql").write_text(contents["03-application-schema.sql"])
            with (backup / "04-auth-data.sql").open("a") as handle:
                handle.write("COPY auth.sessions (id) FROM stdin;\n\\.\n")
            with self.assertRaisesRegex(c7.C7Error, "DUMP_COVERAGE_INVALID"):
                c7.validate_dump_coverage(backup, tables, sequences)
            (backup / "04-auth-data.sql").write_text(contents["04-auth-data.sql"])
            with (backup / "01-roles.sql").open("a") as handle:
                handle.write("GRANT scope_authorizer TO postgres;\n")
            with self.assertRaisesRegex(c7.C7Error, "ROLE_DUMP_COVERAGE_INVALID"):
                c7.validate_dump_coverage(backup, tables, sequences)

    def test_session_gate_requires_non_super_createrole_and_source_grantor_identity(self):
        gate = {
            "bootstrap_grantor": {"oid": 10, "rolname": "bootstrap_superuser", "rolsuper": True},
            "createrole_self_grant": "",
            "current_user": "postgres",
            "jwt_absent": True,
            "postgres_executor": {
                "rolsuper": False,
                "rolcreaterole": True,
                "rolcanlogin": True,
                "rolbypassrls": True,
            },
            "row_security": "on",
            "server_version_ok": True,
            "session_replication_role": "origin",
            "session_user": "postgres",
            "transaction_isolation": "read committed",
        }
        raw = json.dumps(gate).encode()
        self.assertEqual(c7.validate_session_gate(raw), gate)
        changed_grantor = {**gate, "bootstrap_grantor": {**gate["bootstrap_grantor"], "rolname": "other_superuser"}}
        with self.assertRaisesRegex(c7.C7Error, "SESSION_GATE_INVALID"):
            c7.validate_session_gate(json.dumps(changed_grantor).encode(), gate)
        super_executor = {**gate, "postgres_executor": {**gate["postgres_executor"], "rolsuper": True}}
        with self.assertRaisesRegex(c7.C7Error, "SESSION_GATE_INVALID"):
            c7.validate_session_gate(json.dumps(super_executor).encode())

    def test_migration_history_requires_exact_cli_projection(self):
        rows = c7.expected_migration_history()
        self.assertEqual(len(rows), c7.MIGRATION_COUNT)
        self.assertEqual(rows[0]["version"], "0001")
        self.assertEqual(rows[0]["name"], "auth_boundary")
        self.assertTrue(rows[0]["statements"])
        self.assertEqual(c7.validate_migration_history(rows), rows)
        changed = json.loads(json.dumps(rows))
        changed[0]["name"] = "changed"
        with self.assertRaisesRegex(c7.C7Error, "MIGRATION_HISTORY_CHANGED"):
            c7.validate_migration_history(changed)
        changed = json.loads(json.dumps(rows))
        changed[0]["statements"][0] += " -- changed"
        with self.assertRaisesRegex(c7.C7Error, "MIGRATION_HISTORY_CHANGED"):
            c7.validate_catalog_migration_history({"migration_history": changed})

    def test_migration_split_matches_pinned_cli_quotes_comments_and_dollar_bodies(self):
        raw = b"""-- lead; comment
select 'one;two''three';
/* block; comment */ select \"semi;colon\";
do $tag$ begin perform ';'; end $tag$;;
"""
        self.assertEqual(c7.split_cli_migration_statements(raw), [
            "-- lead; comment\nselect 'one;two''three'",
            '/* block; comment */ select "semi;colon"',
            "do $tag$ begin perform ';'; end $tag$",
        ])
        with self.assertRaisesRegex(c7.C7Error, "MIGRATION_MANIFEST_INVALID"):
            c7.split_cli_migration_statements(br"select E'escaped\';semi';")

    def test_migration_projection_binds_independent_pinned_parser_parity(self):
        parity_path, parity_sha = c7.CONTRACTS["migration_parser_parity"]
        self.assertEqual(c7.base.sha256_path(parity_path), parity_sha)

    def test_controller_environment_binds_wrapper_path_resolution(self):
        c7.validate_controller_environment({"PATH": c7.CONTROLLER_PATH_VALUE})
        with self.assertRaisesRegex(c7.C7Error, "ENVIRONMENT_PATH_INVALID"):
            c7.validate_controller_environment({"PATH": "/opt/homebrew/bin:/usr/bin:/bin"})
        self.assertIn("candidate_target", c7.SOURCE_PATHS)
        self.assertEqual(sha(c7.CANDIDATE_TARGET_PATH), c7.CANDIDATE_TARGET_SHA256)

    def test_application_role_requires_exact_bootstrap_creator_membership(self):
        role = {
            "rolname": "scope_authorizer", "rolsuper": False, "rolinherit": False,
            "rolcreaterole": False, "rolcreatedb": False, "rolcanlogin": False,
            "rolreplication": False, "rolbypassrls": True, "rolconnlimit": -1,
            "rolvaliduntil": None, "rolconfig": None,
        }
        grantor = {"rolname": "bootstrap_superuser", "rolsuper": True}
        membership = {
            "role_name": "scope_authorizer", "member_name": "postgres",
            "grantor_name": "bootstrap_superuser", "grantor_oid": 10,
            "admin_option": True, "inherit_option": False, "set_option": False,
        }
        bootstrap_grantor = {"oid": 10, "rolname": "bootstrap_superuser", "rolsuper": True}
        c7.validate_application_role({"roles": [role, grantor], "memberships": [membership]}, bootstrap_grantor)
        with self.assertRaisesRegex(c7.C7Error, "APPLICATION_ROLE_STATE_INVALID"):
            c7.validate_application_role({"roles": [role, grantor], "memberships": [{**membership, "set_option": True}]})
        with self.assertRaisesRegex(c7.C7Error, "APPLICATION_ROLE_STATE_INVALID"):
            c7.validate_application_role(
                {"roles": [role, grantor], "memberships": [membership]},
                {**bootstrap_grantor, "rolname": "other_superuser"},
            )

    def test_platform_preflight_requires_exact_extension_shape_and_no_collision(self):
        source = {
            "extensions": [
                {"extname": name, "extversion": "1.0", "schema_name": "extensions", "owner": "postgres", "extrelocatable": False}
                for name in ("pg_cron", "pg_trgm", "unaccent")
            ],
            "relations": [], "types": [], "functions": [], "triggers": [], "policies": [], "constraints": [], "indexes": [],
        }
        target = {
            "application_objects": {"relations": [], "types": [], "functions": [], "triggers": [], "policies": [], "constraints": [], "indexes": []},
            "extensions": [
                {
                    "name": name, "installed_version": "1.0", "installed_schema": "extensions",
                    "installed_owner": "postgres", "installed_relocatable": False,
                    "available_versions": ["1.0"],
                }
                for name in ("pg_cron", "pg_trgm", "unaccent")
            ],
            "history_columns": [], "history_exists": False, "history_schema_exists": True,
            "public_exists": True, "table_defaults_revoked": True,
        }
        self.assertEqual(c7.validate_platform_preflight(target, source), {"pg_cron", "pg_trgm", "unaccent"})
        bad = json.loads(json.dumps(target))
        bad["extensions"][0]["installed_schema"] = "public"
        with self.assertRaisesRegex(c7.C7Error, "RESTORE_EXTENSION_PREFLIGHT_INVALID"):
            c7.validate_platform_preflight(bad, source)

    def test_restore_notice_allowlist_accepts_only_preflight_predicted_messages(self):
        allowed = (
            b'psql:/backup/03-application-schema.sql:4: NOTICE:  schema "public" already exists, skipping\n'
            b'psql:/backup/02-application-extensions.sql:1: NOTICE:  extension "pg_cron" already exists, skipping\n'
            b'psql:/backup/07-history-bootstrap.sql:1: NOTICE:  schema "supabase_migrations" already exists, skipping\n'
        )
        c7.validate_restore_messages(allowed, {"pg_cron"}, True, False)
        with self.assertRaisesRegex(c7.C7Error, "RESTORE_OUTPUT_INVALID"):
            c7.validate_restore_messages(allowed + b"WARNING: unexpected\n", {"pg_cron"}, True, False)

    def test_redump_and_transient_helpers_are_fixed_and_capacity_bounded(self):
        argv = c7.redump_argv("05-application-data.sql", Path("/private/redump"))
        self.assertIn(str(c7.RESTORE_WORKDIR), argv)
        self.assertNotIn(str(c7.SOURCE_WORKDIR), argv)
        c7.validate_transient_capacity({"running_containers": 11}, {"capacity": {"max_running_containers": 12}})
        with self.assertRaisesRegex(c7.C7Error, "TRANSIENT_CAPACITY_INSUFFICIENT"):
            c7.validate_transient_capacity({"running_containers": 12}, {"capacity": {"max_running_containers": 12}})
        self.assertEqual(c7.validate_pg_dump_version(b"pg_dump (PostgreSQL) 17.6\n"), "pg_dump (PostgreSQL) 17.6")

    def test_storage_delta_allows_only_transport_managed_fields(self):
        source = [{"bucket_id": "wine-images", "name": "p", "owner": "u", "owner_id": "u", "user_metadata": {"x": 1}, "version": "a", "updated_at": "1", "last_accessed_at": "1", "metadata": {"mimetype": "image/jpeg", "size": 3, "cacheControl": "max-age=3600", "eTag": "h"}}]
        after = [{**source[0], "version": "b", "updated_at": "2", "last_accessed_at": "2"}]
        self.assertEqual(c7.validate_storage_delta(source, source, after)["rows"], 1)
        with self.assertRaisesRegex(c7.C7Error, "STORAGE_UNALLOWLISTED_DELTA"):
            c7.validate_storage_delta(source, source, [{**after[0], "unexpected": "other"}])

    def test_storage_upsert_and_auth_session_keep_secrets_out_of_urls(self):
        requests = []

        def opener(request, timeout):
            requests.append((request, timeout))
            if "/auth/v1/" in request.full_url:
                return FakeResponse(json.dumps({"access_token": "private", "user": {"id": "12345678-1234-4234-9234-123456789abc"}}).encode())
            return FakeResponse(b"{}", 201)

        key = bytearray(b"k" * 64)
        c7.storage_upsert(c7.API_URL, key, c7.FIXED_OBJECTS[0], opener)
        c7.auth_session(c7.API_URL, key, "a@example.test", "private-password", "12345678-1234-4234-9234-123456789abc", opener)
        self.assertEqual(len(requests), 2)
        self.assertTrue(all("k" * 32 not in request.full_url for request, _ in requests))
        self.assertTrue(all(timeout == c7.HTTP_TIMEOUT_SECONDS for _, timeout in requests))
        storage_request = requests[0][0]
        self.assertEqual(storage_request.data, c7.object_source_bytes(c7.FIXED_OBJECTS[0]))
        self.assertEqual(storage_request.headers["Content-type"], "image/jpeg")
        self.assertEqual(storage_request.headers["X-upsert"], "true")

    def test_managed_subprocess_group_is_reaped_and_marker_removed(self):
        with tempfile.TemporaryDirectory(prefix="c7-process-") as temporary:
            private = Path(temporary)
            admission = {
                "attempt": "c7-recreation-restore-1788849999",
                "paths": {"process_marker": str(private / "process-active.json")},
                "source_sha256": {"controller": "a" * 64},
                "tools": {"docker": {"path": "/usr/bin/false"}},
            }
            runner = c7.base.CommandRunner(private, time.monotonic() + 10)
            runner.set_stage("TEST", time.monotonic() + 10)
            runtime = c7.C7Runtime(admission, runner)
            result = runtime.managed("pure-true", ["/usr/bin/true"], 5)
            self.assertEqual(result.returncode, 0)
            self.assertFalse((private / "process-active.json").exists())
            pgid = runner.receipts[0]["process_group"]
            self.assertFalse(c7.tap.process_group_exists(pgid))

    def test_restore_freshness_rejects_unlabeled_exact_name(self):
        runtime = c7.C7Runtime({
            "attempt": "c7-recreation-restore-1788849999",
            "paths": {"process_marker": "/unused"},
            "restore_resources": {
                "expected_containers": [image_contract(service) for service in c7.SERVICES],
            },
            "tools": {"docker": {"path": "/docker"}},
        }, MagicMock())

        def managed(_label, argv, _timeout, check=True):
            del check
            output = b'"supabase_db_terroir-rebuild-restore-20260908-c7"\n' if "name=^/supabase_db_terroir-rebuild-restore-20260908-c7$" in argv else b""
            return c7.base.CommandResult(0, output, b"", False)

        runtime.managed = managed
        with patch.object(c7, "RESTORE_WORKDIR", Path("/definitely/not/a/c7/workdir")):
            with self.assertRaisesRegex(c7.C7Error, "RESTORE_RESOURCE_NOT_FRESH"):
                runtime.require_restore_fresh()

    def test_failed_restore_containment_proves_stop_absence_and_volume_preservation(self):
        with tempfile.TemporaryDirectory(prefix="c7-containment-") as temporary:
            private = Path(temporary)
            runner = MagicMock()
            runner.global_deadline = time.monotonic() + 600
            runtime = MagicMock()
            runtime.runner = runner
            runtime.docker = "/docker"
            runtime.failure_containment = None
            volumes = [{"name": name, "selected_sha256": f"{index}" * 64} for index, name in enumerate(c7.EXPECTED_RESTORE_VOLUMES, start=1)]
            runtime.restore_volume_snapshot.side_effect = [volumes, volumes]
            runtime.project_containers.return_value = []
            protected = {"volume:protected": "f" * 64}
            admission = {
                "paths": {"private_dir": str(private)},
                "protected_resources": [],
                "restore_resources": {"ownership_labels": {}},
                "source_volumes": [{"name": "source", "selected_sha256": "a" * 64}],
            }
            with (
                patch.object(c7, "data_preserving_stop", return_value=True) as stop,
                patch.object(c7.base, "protected_snapshot", return_value=protected),
                patch.object(c7.base, "verify_ports_free"),
            ):
                c7.contain_failed_restore(admission, runtime, protected, {"volumes": volumes}, False)
            stop.assert_called_once()
            self.assertEqual(runtime.failure_containment["status"], "PASS")
            self.assertEqual(json.loads((private / "failure-containment.json").read_text())["target_containers_absent"], True)

    def test_data_preserving_stop_retains_fixed_target_and_never_uses_cleanup_flags(self):
        runtime = FakeRuntime()
        self.assertTrue(c7.data_preserving_stop(runtime, c7.RESTORE_PROJECT, c7.RESTORE_WORKDIR, "stop"))
        argv = runtime.calls[0][1]
        self.assertIn(c7.RESTORE_PROJECT, argv)
        self.assertNotIn("--no-backup", argv)
        self.assertNotIn("--all", argv)

    def test_main_rejects_any_non_exact_invocation(self):
        self.assertEqual(c7.main([]), 2)
        self.assertEqual(c7.main(["--admission", "relative.json", "--admission-sha256", "a" * 64]), 2)


if __name__ == "__main__":
    unittest.main()
