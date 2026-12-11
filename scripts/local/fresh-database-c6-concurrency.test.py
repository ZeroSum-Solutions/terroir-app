#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import re
import stat
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
C6_ROOT = REPO_ROOT / "supabase/fresh/tests/c6-concurrency"
FIXTURE = REPO_ROOT / "supabase/tests/fixtures/0153_stock_ledger.sql"
FROZEN = {
    REPO_ROOT / "supabase/tests/0153-concurrency/receive-hold.sql": "00ed317c80354451f453c24c1a87fbc3fd1e144f4c5d8deabf0e0c93ec1158fe",
    REPO_ROOT / "supabase/tests/0153-concurrency/receive-race.sql": "c393ea90740aa50698705ac86d090940bb2ce078e023cf175a4e9d8bb2f29f73",
    REPO_ROOT / "supabase/tests/0153-concurrency/revoke-hold.sql": "e83ca2d2345e02647217aaa77665e87a4f7a2d7834e1f5a4c6c96bf75c1ee714",
    REPO_ROOT / "supabase/tests/0153-concurrency/assertions.sql": "98bfa4f94bd858b857253f3871d82bb857c3a2ad56132d4d69ae37ec1c36a395",
    FIXTURE: "76ae97dec4d6a61cab1f2824f0b74dd7b999ceb68443e872aa2c002e1ae919f2",
}

EXPECTED_FILES = {
    "00-fixture.sql", "01-projection.sql", "02-lock-observer.sql", "03-terminal-assertions.sql",
    "s02-holder.sql", "s02-waiter.sql",
    "s03-setup.sql", "s03-holder.sql", "s03-waiter.sql",
    "s04-s05-setup.sql", "s04-holder.sql", "s04-waiter.sql",
    "s05-holder.sql", "s05-waiter.sql",
    "s06-holder.sql", "s06-waiter.sql",
    "s07-setup.sql", "s07-holder.sql", "s07-waiter.sql", "s07-post.sql",
    "s08-holder.sql", "s08-observer.sql", "s08-terminate.sql", "s08-retry.sql",
    "s09-first.sql", "s09-retry.sql", "s10-waiter.sql",
    "s11-holder.sql", "s11-waiter.sql", "s11-post.sql",
}

HOLDERS = {
    "s02-holder.sql": "c6-s2-holder",
    "s03-holder.sql": "c6-s3-holder",
    "s04-holder.sql": "c6-s4-holder",
    "s05-holder.sql": "c6-s5-holder",
    "s06-holder.sql": "c6-s6-holder",
    "s07-holder.sql": "c6-s7-holder",
    "s08-holder.sql": "c6-s8-holder",
    "s11-holder.sql": "c6-s11-holder",
}

PARTICIPANTS = {
    "s02-holder.sql", "s02-waiter.sql", "s03-setup.sql", "s03-holder.sql", "s03-waiter.sql",
    "s04-s05-setup.sql", "s04-holder.sql", "s04-waiter.sql", "s05-holder.sql", "s05-waiter.sql",
    "s06-holder.sql", "s06-waiter.sql", "s07-setup.sql", "s07-holder.sql", "s07-waiter.sql",
    "s07-post.sql", "s08-holder.sql", "s08-terminate.sql", "s08-retry.sql", "s09-first.sql", "s09-retry.sql",
    "s10-waiter.sql", "s11-holder.sql", "s11-waiter.sql", "s11-post.sql",
}


def regular_bytes(path: Path) -> bytes:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or path.resolve(strict=True) != path:
        raise AssertionError(f"not an exact regular file: {path}")
    return path.read_bytes()


def sha256(path: Path) -> str:
    return hashlib.sha256(regular_bytes(path)).hexdigest()


class FreshDatabaseC6ConcurrencySourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.paths = {path.name: path for path in C6_ROOT.glob("*.sql")}
        cls.sources = {name: regular_bytes(path).decode("utf-8") for name, path in cls.paths.items()}

    def test_exact_corpus_and_frozen_inputs(self) -> None:
        self.assertEqual(set(self.paths), EXPECTED_FILES)
        for path, expected in FROZEN.items():
            self.assertEqual(sha256(path), expected, str(path))
        frozen_names = {path.name for path in FROZEN if path.parent.name == "0153-concurrency"}
        self.assertTrue(frozen_names.isdisjoint(self.paths))

    def test_fixture_is_collision_guarded_atomic_and_uses_exact_include(self) -> None:
        source = self.sources["00-fixture.sql"]
        self.assertTrue(source.startswith("-- C6 one-time fixture"))
        self.assertEqual(source.count("\\ir "), 1)
        self.assertIn("\\ir ../../../tests/fixtures/0153_stock_ledger.sql", source)
        self.assertIn("message='C6_FIXTURE_COLLISION'", source)
        for prefix in (
            "f1531000-", "f1532000-", "f1533000-", "f1534000-", "f1535000-", "f1536000-",
            "f1537000-", "f1537100-", "f1537200-", "f1537300-", "f1537400-", "f1539000-",
        ):
            self.assertIn(prefix, source)
        self.assertLess(source.index("C6_FIXTURE_COLLISION"), source.index("\\ir "))
        self.assertLess(source.index("\\ir "), source.index("set constraints all immediate;"))
        self.assertTrue(source.rstrip().endswith("commit;"))

    def test_new_inputs_have_no_sleep_dynamic_psql_or_private_helper_call(self) -> None:
        combined = "\n".join(self.sources.values())
        self.assertNotIn("pg_sleep", combined.lower())
        self.assertNotIn("stock_internal", combined)
        self.assertNotRegex(combined, r"(?i)copy\s+.*\s+program")
        self.assertNotIn("\\gexec", combined)
        self.assertNotIn("\\set", combined)
        self.assertNotRegex(combined, r"(?<![A-Za-z0-9_\":]):['\"]")
        includes = [(name, line) for name, source in self.sources.items() for line in source.splitlines() if line.startswith("\\")]
        self.assertEqual(includes, [("00-fixture.sql", "\\ir ../../../tests/fixtures/0153_stock_ledger.sql")])

    def test_participants_pin_isolation_timeouts_and_application_names(self) -> None:
        application_names: set[str] = set()
        for name in PARTICIPANTS:
            source = self.sources[name].lower()
            self.assertIn("begin isolation level read committed;", source, name)
            self.assertIn("statement_timeout='15s'", source, name)
            self.assertIn("lock_timeout='10s'", source, name)
            self.assertIn("idle_in_transaction_session_timeout='30s'", source, name)
            matches = re.findall(r"set local application_name='([^']+)'", source)
            self.assertEqual(len(matches), 1, name)
            application_names.add(matches[0])
        self.assertEqual(len(application_names), len(PARTICIPANTS))

    def test_holders_stop_at_ready_marker_without_outcome_command(self) -> None:
        for name, application_name in HOLDERS.items():
            source = self.sources[name]
            self.assertIn(f"application_name='{application_name}'", source)
            self.assertIn("'marker','C6_SESSION'", source)
            self.assertIn("'marker','C6_READY'", source)
            self.assertIn("pg_backend_pid()", source)
            self.assertIn("pg_current_xact_id()", source)
            self.assertNotRegex(source, r"(?im)^\s*(commit|rollback)\s*;")

    def test_fixed_operation_key_allocation_and_replays(self) -> None:
        combined = "\n".join(self.sources.values())
        present = {
            int(match) for match in re.findall(r"f1539000-0000-4000-8000-([0-9]{12})", combined)
        }
        self.assertTrue({2,3,4,5,6,7,8,9,10,11,12,13,20,21,22,23,24,25,26,27}.issubset(present))
        self.assertTrue(set(range(14,20)).isdisjoint(present))
        self.assertEqual(self.sources["s07-holder.sql"].count("C6 S7 command first"), 1)
        self.assertEqual(self.sources["s07-post.sql"].count("C6 S7 command first"), 1)
        self.assertEqual(self.sources["s08-holder.sql"].count("C6 S8 retryable connection loss"), 1)
        self.assertEqual(self.sources["s08-retry.sql"].count("C6 S8 retryable connection loss"), 1)
        self.assertEqual(self.sources["s09-first.sql"].count("C6 S9 lost acknowledgement"), 1)
        self.assertEqual(self.sources["s09-retry.sql"].count("C6 S9 lost acknowledgement"), 1)
        self.assertEqual(self.sources["s11-holder.sql"].count("C6 S11 command first"), 1)
        self.assertEqual(self.sources["s11-post.sql"].count("C6 S11 command first"), 1)

    def test_exact_denial_outcomes_and_terminal_commands(self) -> None:
        expected = {
            "s04-waiter.sql": ("23505", "STOCK_ALREADY_REVERSED", "rollback;"),
            "s05-waiter.sql": ("23505", "STOCK_ALREADY_REVERSED", "rollback;"),
            "s06-waiter.sql": ("22023", "STOCK_APPROVAL_UNAVAILABLE", "rollback;"),
            "s07-post.sql": ("22023", "STOCK_APPROVAL_UNAVAILABLE", "commit;"),
            "s10-waiter.sql": ("42501", "STOCK_PERMISSION_DENIED", "rollback;"),
            "s11-post.sql": ("42501", "STOCK_PERMISSION_DENIED", "commit;"),
        }
        for name, (state, message, ending) in expected.items():
            source = self.sources[name]
            self.assertIn(f"when sqlstate '{state}'", source, name)
            self.assertIn(message, source, name)
            self.assertTrue(source.rstrip().endswith(ending), name)
        for name in ("s02-waiter.sql", "s03-waiter.sql", "s07-waiter.sql", "s08-retry.sql", "s09-first.sql", "s09-retry.sql", "s11-waiter.sql"):
            self.assertTrue(self.sources[name].rstrip().endswith("commit;"), name)

    def test_observer_binds_all_nine_lock_edges_and_required_evidence(self) -> None:
        source = self.sources["02-lock-observer.sql"]
        for scenario in ("S1","S2","S3","S4","S5","S6","S7","S10","S11"):
            self.assertEqual(source.count(f"('{scenario}'"), 1, scenario)
        for field in (
            "holder_pid", "waiter_pid", "holder_xid", "xact_start", "state", "query_id", "query",
            "wait_event_type", "wait_event", "pg_blocking_pids", "ungranted_locks", "transactionid",
            "target_xmax", "only_expected_blocker", "waiter_transactionid_matches_holder",
            "target_xmax_matches_holder",
        ):
            self.assertIn(field, source)
        self.assertNotIn("tuple-lock", source.lower())
        self.assertNotIn("elapsed", source.lower())

    def test_projection_covers_deterministic_private_state_contract(self) -> None:
        source = self.sources["01-projection.sql"]
        for table in (
            "custody_locations", "stock_operations", "receipts", "receipt_lines",
            "receipt_line_dispositions", "stock_lots", "stock_accounts", "stock_movements",
            "stock_postings", "stock_balances", "receipt_money_components",
        ):
            self.assertIn(f"'{table}'", source, table)
        for section in (
            "operation_effect_counts", "canonical_payload", "payload_sha256", "result", "reversals",
            "posting_multiset_exact", "posting_sums", "balance_checks", "physical_quantities",
            "grants", "approvals", "no_negative_physical", "no_duplicate_reversal_target",
            "no_duplicate_active_grant", "no_duplicate_active_approval", "no_unbalanced_movement_lot",
            "no_balance_drift", "no_incomplete_operation",
        ):
            self.assertIn(section, source)
        self.assertIn("except all", source.lower())
        self.assertIn("order by x.lot_id,x.account_id", source)

    def test_connection_loss_and_lost_ack_are_distinct_fixed_inputs(self) -> None:
        terminate = self.sources["s08-terminate.sql"]
        observer = self.sources["s08-observer.sql"]
        first = self.sources["s09-first.sql"]
        retry = self.sources["s09-retry.sql"]
        self.assertIn("application_name='c6-s8-holder'", terminate)
        self.assertIn("cardinality(target_pids) is distinct from 1", terminate)
        self.assertIn("pg_terminate_backend(target_pids[1])", terminate)
        self.assertIn("uncommitted_operation_invisible", observer)
        self.assertIn("discard this session's result stream after commit", first.lower())
        self.assertIn("matches_stored", retry)
        self.assertNotIn("pg_terminate_backend", first)

    def test_terminal_assertion_matrix_names_every_missing_schedule(self) -> None:
        source = self.sources["03-terminal-assertions.sql"]
        for label in (
            "s2_two_receives", "s3_inverse_replacements", "s4_replace_wins", "s5_reverse_wins",
            "s6_approval_revoke_first", "s7_command_first", "s8_retry_once", "s9_lost_ack_once",
            "s10_grant_revoke_first", "s11_command_first", "global_invariants",
        ):
            self.assertEqual(source.count(f"'{label}'"), 1, label)


if __name__ == "__main__":
    unittest.main()
