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
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch


MODULE_PATH = Path(__file__).with_name("fresh-database-c5-c6-run.py")
SPEC = importlib.util.spec_from_file_location("fresh_database_c5_c6_run", MODULE_PATH)
assert SPEC and SPEC.loader
c5c6 = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = c5c6
SPEC.loader.exec_module(c5c6)

# Every controller error derives from the shared runner error; the shared exact-key helper
# raises the base class directly, so assertions bind the hierarchy root and the exact code.
ERR = c5c6.base.RunnerError


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def write_private_json(path: Path, value: dict) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = (json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n").encode()
    path.write_bytes(raw)
    path.chmod(0o600)
    return digest(raw)


def tap_lines(count: int) -> bytes:
    rows = [f"1..{count}"] + [f"ok {index} - case {index}" for index in range(1, count + 1)]
    return ("\n".join(rows) + "\n").encode()


def auth_binding_document(review_path: str = "/tmp/terroir-fixture/reviews/c5-auth-review.md") -> dict:
    return {
        "review": {"path": review_path, "sha256": "a" * 64},
        "schema": c5c6.AUTH_BINDING_FILE_SCHEMA,
        "source_sha256": {
            "c5_auth_helper": "1" * 64,
            "c5_auth_sql": "2" * 64,
            "c5_auth_test": "3" * 64,
        },
    }


def resume_state(**overrides: bool) -> dict:
    state = {
        "command_committed": False,
        "keys_absent": True,
        "partial_effect": False,
        "planned_revocation_present": False,
        "revocation_committed": False,
        "terminal_present": False,
        "unexpected_key": False,
        "unowned_blocker": False,
        "waiter_outcome_present": False,
    }
    state.update(overrides)
    return state


def journal_document(phase: str, next_step: int) -> dict:
    return {
        "auth_binding_sha256": "b" * 64,
        "auth_state_path": None,
        "auth_state_sha256": None,
        "c7_proof_sha256": "c" * 64,
        "next_step": next_step,
        "original_admission_sha256": "d" * 64,
        "original_attempt": "fresh-db-20260908-post-c7-c5-c6-1",
        "phase": phase,
        "projection_sha256": None,
        "restored_binding_sha256": "e" * 64,
        "revoked": False,
        "schema": c5c6.JOURNAL_SCHEMA,
        "source_sha256": {},
    }


class TapAndDownRefusalTests(unittest.TestCase):
    def test_tap_output_requires_one_plan_and_exactly_ordered_ok_rows(self):
        value = c5c6.validate_tap(tap_lines(11), 11, "C5_PACK_INVALID")
        self.assertEqual(value["count"], 11)
        self.assertEqual(value["sha256"], digest(tap_lines(11)))

    def test_tap_output_rejects_wrong_count_plan_and_out_of_order_rows(self):
        for raw in (
            tap_lines(10),
            b"1..11\n" + b"".join(f"ok {index} - case\n".encode() for index in (2, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11)),
            b"1..11\n1..11\n" + tap_lines(11),
        ):
            with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
                c5c6.validate_tap(raw, 11, "C5_PACK_INVALID")

    def test_tap_output_rejects_uncounted_test_line_rows(self):
        for extra in (b"ok\n", b"ok 12\n", b"ok - unnumbered case\n", b"  ok 12 - indented extra\n"):
            with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
                c5c6.validate_tap(tap_lines(11) + extra, 11, "C5_PACK_INVALID")

    def test_tap_output_rejects_not_ok_skip_todo_and_bailout(self):
        for suffix in (b"not ok 12 - broken\n", b"ok 12 - case # SKIP\n", b"ok 12 - case # TODO\n", b"Bail out! stopped\n"):
            with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
                c5c6.validate_tap(tap_lines(11) + suffix, 11, "C5_PACK_INVALID")

    def test_tap_directives_are_rejected_only_in_their_tap_position(self):
        # An otherwise complete, correctly numbered pack whose last row carries a real
        # directive is still a refusal; nothing else about the pack is wrong.
        head = b"1..11\n" + b"".join(f"ok {index} - case {index}\n".encode() for index in range(1, 11))
        directives = (
            b"# SKIP unsupported", b"#TODO later", b"# skip needs pg17", b"# todo",
            b"# Skipped: reason", b"# todo later", b"# SKIPPED", b"#TODOs remain",
        )
        for directive in directives:
            with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
                c5c6.validate_tap(head + b"ok 11 - case 11 " + directive + b"\n", 11, "C5_PACK_INVALID")
        for last in (b"not ok 11 - broken\n", b"Bail out! stopped\n", b"bail out! stopped\n"):
            with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
                c5c6.validate_tap(head + last, 11, "C5_PACK_INVALID")

    def test_tap_descriptions_may_contain_the_words_skip_and_todo(self):
        # Substring scanning used to fail these passing rows; a directive needs the `#`.
        rows = [
            "ok 1 - down migration does not skip the foundation guard",
            "ok 2 - todo list projection stays empty",
            "ok 3 - skipped the slow path",
            "ok 4 - issue #42 stays closed",
            "ok 5 - bail out is never reached",
        ]
        raw = ("1..5\n" + "\n".join(rows) + "\n").encode()
        value = c5c6.validate_tap(raw, 5, "C5_PACK_INVALID")
        self.assertEqual(value, {"count": 5, "sha256": digest(raw)})

    def test_tap_yaml_diagnostic_blocks_are_data_and_are_never_judged(self):
        raw = (
            b"1..2\n"
            b"ok 1 - case 1\n"
            b"  ---\n"
            b"  message: not ok 9 - this is a quoted failure, not a result\n"
            b"  okay: value\n"
            b"  found: Bail out! stopped\n"
            b"  directive: # SKIP\n"
            b"  ...\n"
            b"ok 2 - case 2\n"
        )
        value = c5c6.validate_tap(raw, 2, "C5_PACK_INVALID")
        self.assertEqual(value, {"count": 2, "sha256": digest(raw)})
        self.assertEqual(
            c5c6.tap_lines_outside_yaml(raw.decode().splitlines()),
            ["1..2", "ok 1 - case 1", "ok 2 - case 2"],
        )

    def test_a_real_failure_after_a_yaml_block_is_still_refused(self):
        raw = (
            b"1..4\n"
            b"ok 1 - case 1\nok 2 - case 2\nok 3 - case 3\n"
            b"  ---\n  message: fine\n  ...\n"
            b"not ok 4 - x\n"
        )
        with self.assertRaisesRegex(ERR, "C5_PACK_INVALID"):
            c5c6.validate_tap(raw, 4, "C5_PACK_INVALID")

    def test_only_the_tap_test_line_grammar_can_carry_a_failure_or_a_directive(self):
        for line in ("    ok 2 - sub", "okay: value", "  okay # SKIP", "# comment # SKIP", "1..3"):
            self.assertFalse(c5c6.tap_line_forbidden(line), line)
        for line in ("    not ok 2 - sub", "not ok 4 - x", "  Bail out! stopped"):
            self.assertTrue(c5c6.tap_line_forbidden(line), line)

    def test_tap_line_forbidden_reads_tap_positions_not_substrings(self):
        forbidden = (
            "not ok 1 - broken", "Bail out! stopped", "ok 1 - case # SKIP", "ok 1 - case # todo why",
            "ok 3 - case # Skipped: reason", "ok 3 - case # todo later", "ok 3 - case # SKIPPING pg16",
        )
        for line in forbidden:
            self.assertTrue(c5c6.tap_line_forbidden(line), line)
        # The directive is prefix-shaped, so the word only matters after a `#`; `#skip` with no
        # space is still a directive, and a `#` introducing anything else is not.
        allowed = (
            "ok 1 - skip nothing", "ok 1 - todo", "ok 3 - skipped the slow path",
            "ok 3 - todo list stays empty", "ok 1 - see #42", "1..3", "# a bare comment",
        )
        for line in allowed:
            self.assertFalse(c5c6.tap_line_forbidden(line), line)

    def test_down_refusal_requires_exact_55000_sqlstate_and_message(self):
        stderr = b"psql:0153.down.sql:3: ERROR:  55000: STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION\n"
        result = c5c6.base.CommandResult(3, b"", stderr, False)
        value = c5c6.validate_down_refusal(result, "55000", "STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION")
        self.assertEqual(value["sqlstate"], "55000")
        self.assertEqual(value["stderr_sha256"], digest(stderr))

    def test_down_refusal_rejects_zero_exit_continuation_wrong_sqlstate_and_fatal(self):
        good = b"psql:x: ERROR:  55000: scope_foundation_down_requires_empty_canonical_tables\n"
        cases = (
            c5c6.base.CommandResult(0, b"", good, False),
            c5c6.base.CommandResult(3, b"C5_DOWN_UNEXPECTED_CONTINUATION\n", good, False),
            c5c6.base.CommandResult(3, b"", b"psql:x: ERROR:  42501: scope_foundation_down_requires_empty_canonical_tables\n", False),
            c5c6.base.CommandResult(3, b"", good + b"FATAL:  connection lost\n", False),
            c5c6.base.CommandResult(3, b"", good, True),
            c5c6.base.CommandResult(3, b"", good + good, False),
        )
        for result in cases:
            with self.assertRaisesRegex(ERR, "C5_DOWN_REFUSAL_INVALID"):
                c5c6.validate_down_refusal(result, "55000", "scope_foundation_down_requires_empty_canonical_tables")

    def test_down_argv_admits_only_the_two_frozen_down_files_and_stops_on_error(self):
        argv = c5c6.down_psql_argv(Path("/tmp/pgpass"), c5c6.DOWN_0153_PATH)
        self.assertIn("ON_ERROR_STOP=1", argv)
        self.assertIn("VERBOSITY=verbose", argv)
        self.assertEqual(argv[argv.index("--command") + 1], "BEGIN")
        self.assertIn(str(c5c6.FIXTURE_0153_PATH), argv)
        self.assertLess(argv.index(str(c5c6.FIXTURE_0153_PATH)), argv.index(str(c5c6.DOWN_0153_PATH)))
        with self.assertRaisesRegex(ERR, "DOWN_FILE_INVALID"):
            c5c6.down_psql_argv(Path("/tmp/pgpass"), c5c6.C5_SQL_PATH)


class ObservationTests(unittest.TestCase):
    def test_cleanup_projection_requires_every_counter_zero(self):
        raw = json.dumps({"labeled_backends": 0, "open_transactions": 0, "prepared_transactions": 0, "waiters": 0}).encode()
        self.assertEqual(c5c6.validate_cleanup(raw)["waiters"], 0)
        raw = json.dumps({"labeled_backends": 0, "open_transactions": 1, "prepared_transactions": 0, "waiters": 0}).encode()
        with self.assertRaisesRegex(ERR, "CLEANUP_PROJECTION_INVALID"):
            c5c6.validate_cleanup(raw)

    def test_lock_observer_requires_one_row_with_every_check_true(self):
        row = {
            "blocking_pids": [11],
            "checks": {
                "distinct_backends": True, "holder_transaction_open": True, "one_exact_holder": True,
                "one_exact_waiter": True, "only_expected_blocker": True, "target_xmax_matches_holder": True,
                "waiter_on_lock": True, "waiter_transactionid_matches_holder": True,
            },
            "holder": {"application_name": "c6-s2-holder", "pid": 11},
            "scenario": "S2",
            "target": {"kind": "tenant"},
            "ungranted_locks": [{"locktype": "transactionid"}],
            "waiter": {"application_name": "c6-s2-waiter", "pid": 12},
        }
        self.assertEqual(c5c6.validate_lock_observer(json.dumps(row).encode(), "S2", 11)["scenario"], "S2")
        row["checks"]["waiter_on_lock"] = False
        with self.assertRaisesRegex(ERR, "C6_LOCK_OBSERVER_INVALID"):
            c5c6.validate_lock_observer(json.dumps(row).encode(), "S2", 11)

    def test_lock_observer_rejects_a_second_row_or_a_foreign_holder_pid(self):
        row = {
            "blocking_pids": [11],
            "checks": {
                "distinct_backends": True, "holder_transaction_open": True, "one_exact_holder": True,
                "one_exact_waiter": True, "only_expected_blocker": True, "target_xmax_matches_holder": True,
                "waiter_on_lock": True, "waiter_transactionid_matches_holder": True,
            },
            "holder": {"application_name": "c6-s2-holder", "pid": 11},
            "scenario": "S2",
            "target": {"kind": "tenant"},
            "ungranted_locks": [{"locktype": "transactionid"}],
            "waiter": {"application_name": "c6-s2-waiter", "pid": 12},
        }
        encoded = json.dumps(row).encode()
        with self.assertRaisesRegex(ERR, "C6_LOCK_OBSERVER_INVALID"):
            c5c6.validate_lock_observer(encoded + b"\n" + encoded, "S2", 11)
        with self.assertRaisesRegex(ERR, "C6_LOCK_OBSERVER_INVALID"):
            c5c6.validate_lock_observer(encoded, "S2", 999)


class ScheduleTests(unittest.TestCase):
    def test_fixed_schedule_order_matches_the_execution_contract(self):
        self.assertEqual(
            c5c6.C6_STEPS,
            (
                "fixture", "S1", "S2", "setup-S3", "S3", "setup-S4-S5", "S4", "S5", "S6",
                "setup-S7", "S7", "S8", "S9", "S10", "S11", "terminal",
            ),
        )
        self.assertEqual(c5c6.fixed_schedule(), c5c6.C6_STEPS)

    def test_every_scenario_appears_once_and_setups_precede_their_schedules(self):
        scenarios = [step for step in c5c6.C6_STEPS if step in c5c6.C6_SCENARIOS]
        self.assertEqual(scenarios, list(c5c6.C6_SCENARIOS))
        for setup, scenario in (("setup-S3", "S3"), ("setup-S4-S5", "S4"), ("setup-S7", "S7")):
            self.assertLess(c5c6.C6_STEPS.index(setup), c5c6.C6_STEPS.index(scenario))
        self.assertEqual(c5c6.C6_STEPS[-1], "terminal")

    def test_two_backend_overlaps_cover_the_nine_contract_schedules(self):
        self.assertEqual(sorted(c5c6.OVERLAPS), ["S1", "S10", "S11", "S2", "S3", "S4", "S5", "S6", "S7"])
        self.assertEqual(len(c5c6.OVERLAPS), 9)
        for scenario in ("S1", "S10"):
            self.assertFalse(c5c6.OVERLAPS[scenario].controlled_holder)
            self.assertIsNotNone(c5c6.OVERLAPS[scenario].frozen_holder_app)

    def test_participant_argv_supplies_process_settings_only_for_frozen_participants(self):
        self.assertEqual(
            c5c6.PARTICIPANT_PROCESS_APPLICATION_NAMES,
            ("c6-s1-holder", "c6-s1-waiter", "c6-s10-holder"),
        )
        for application_name in c5c6.PARTICIPANT_PROCESS_APPLICATION_NAMES:
            argv = c5c6.participant_argv(Path("/tmp/pgpass"), application_name)
            self.assertIn(f"PGAPPNAME={application_name}", argv)
            self.assertTrue(any(item.startswith("PGOPTIONS=") for item in argv))
        self.assertEqual(c5c6.OVERLAPS["S1"].frozen_waiter_app, "c6-s1-waiter")
        self.assertIsNone(c5c6.OVERLAPS["S10"].frozen_waiter_app)
        self.assertIn("statement_timeout=15s", c5c6.PGOPTIONS)
        self.assertIn("lock_timeout=10s", c5c6.PGOPTIONS)
        self.assertIn("idle_in_transaction_session_timeout=30s", c5c6.PGOPTIONS)
        for application_name in ("c6-s2-holder", "c6-s10-waiter", "c6-s1-observer"):
            with self.assertRaisesRegex(ERR, "PARTICIPANT_APPLICATION_INVALID"):
                c5c6.participant_argv(Path("/tmp/pgpass"), application_name)


class ParticipantManagerTests(unittest.TestCase):
    def make_manager(self, temporary: Path) -> c5c6.ParticipantManager:
        admission = {
            "_admission_sha256": "f" * 64,
            "attempt": "fresh-db-20260908-post-c7-c5-c6-1",
            "paths": {"process_marker": str(temporary / "process-active.json")},
            "source_sha256": {"frozen_assertions": c5c6.base.sha256_path(c5c6.FROZEN_ASSERTIONS)},
        }
        runner = c5c6.base.CommandRunner(temporary, time.monotonic() + 30)
        runner.set_stage("TEST", time.monotonic() + 30)
        return c5c6.ParticipantManager(admission, runner, temporary / "pgpass")

    def test_controlled_participant_is_released_reaped_and_unpublished(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-participant-") as name:
            temporary = Path(name).resolve()
            manager = self.make_manager(temporary)
            with patch.object(c5c6, "participant_argv", lambda *_args, **_kwargs: ["/bin/cat"]):
                participant = manager.start(
                    "c6-s2-holder", "c6-s2-holder", c5c6.FROZEN_ASSERTIONS, controlled=True,
                )
                self.assertTrue((temporary / "process-active.json").exists())
                manager.release(participant, "COMMIT")
                result = manager.wait(participant)
            self.assertEqual(result.returncode, 0)
            self.assertIn(b"COMMIT;", result.stdout)
            self.assertEqual(manager.active, {})
            self.assertFalse((temporary / "process-active.json").exists())
            self.assertFalse(c5c6.tap.process_group_exists(participant.pgid))
            self.assertEqual(len(manager.runner.receipts), 1)

    def test_terminate_all_reaps_a_still_open_participant_and_clears_the_marker(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-reap-") as name:
            temporary = Path(name).resolve()
            manager = self.make_manager(temporary)
            with patch.object(c5c6, "participant_argv", lambda *_args, **_kwargs: ["/bin/cat"]):
                participant = manager.start(
                    "c6-s6-holder", "c6-s6-holder", c5c6.FROZEN_ASSERTIONS, controlled=True,
                )
                manager.terminate_all()
            self.assertEqual(manager.active, {})
            self.assertFalse((temporary / "process-active.json").exists())
            self.assertFalse(c5c6.tap.process_group_exists(participant.pgid))

    def test_start_refuses_an_unfixed_source_file_and_a_fourth_participant(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-limit-") as name:
            temporary = Path(name).resolve()
            manager = self.make_manager(temporary)
            stray = temporary / "stray.sql"
            stray.write_text("select 1;\n")
            with self.assertRaisesRegex(ERR, "PARTICIPANT_LIMIT_OR_SOURCE_INVALID"):
                manager.start("c6-s2-holder", "c6-s2-holder", stray, controlled=False)
            manager.active = {f"slot{index}": None for index in range(c5c6.MAX_PARTICIPANTS)}
            with self.assertRaisesRegex(ERR, "PARTICIPANT_LIMIT_OR_SOURCE_INVALID"):
                manager.start("c6-s3-holder", "c6-s3-holder", c5c6.FROZEN_ASSERTIONS, controlled=False)

    def test_release_accepts_only_commit_or_rollback_on_a_controlled_participant(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-release-") as name:
            temporary = Path(name).resolve()
            manager = self.make_manager(temporary)
            with patch.object(c5c6, "participant_argv", lambda *_args, **_kwargs: ["/bin/cat"]):
                participant = manager.start(
                    "c6-s2-holder", "c6-s2-holder", c5c6.FROZEN_ASSERTIONS, controlled=True,
                )
                try:
                    for command in ("DROP TABLE public.stock_operations", "commit", ""):
                        with self.assertRaisesRegex(ERR, "PARTICIPANT_RELEASE_INVALID"):
                            manager.release(participant, command)
                    manager.release(participant, "ROLLBACK")
                    with self.assertRaisesRegex(ERR, "PARTICIPANT_RELEASE_INVALID"):
                        manager.release(participant, "COMMIT")
                finally:
                    manager.wait(participant)


class ResumeClassificationTests(unittest.TestCase):
    def test_resume_plan_maps_each_auth_phase_to_its_remaining_steps(self):
        self.assertEqual(c5c6.resume_plan(journal_document("target-bound", 0))["auth_steps"], c5c6.AUTH_STEPS)
        self.assertEqual(c5c6.resume_plan(journal_document("auth-applied", 0))["auth_steps"], c5c6.AUTH_STEPS[2:])
        plan = c5c6.resume_plan(journal_document("auth-complete", 0))
        self.assertEqual(plan["auth_steps"], ())
        self.assertEqual(plan["c6_steps"], c5c6.C6_STEPS)
        self.assertFalse(plan["complete"])

    def test_resume_plan_keeps_a_retained_secret_marker_until_auth_completes(self):
        self.assertTrue(c5c6.resume_plan(journal_document("auth-pre-revocation", 0))["credentials_retained"])
        self.assertFalse(c5c6.resume_plan(journal_document("auth-complete", 0))["credentials_retained"])

    def test_resume_plan_resumes_c6_after_the_last_durable_step(self):
        plan = c5c6.resume_plan(journal_document("c6-S6-complete", c5c6.C6_STEPS.index("S6") + 1))
        self.assertEqual(plan["auth_steps"], ())
        self.assertEqual(plan["c6_steps"][0], "setup-S7")
        self.assertEqual(plan["c6_steps"][-1], "terminal")
        self.assertTrue(c5c6.resume_plan(journal_document("verified", len(c5c6.C6_STEPS)))["complete"])

    def test_resume_plan_fails_closed_on_a_step_counter_that_disagrees(self):
        for phase, next_step in (("c6-S6-complete", 2), ("auth-created", 4), ("verified", 3), ("c6-nope-complete", 0)):
            with self.assertRaisesRegex(ERR, "JOURNAL_INVALID"):
                c5c6.resume_plan(journal_document(phase, next_step))

    def test_scenario_resume_returns_only_the_four_approved_classifications(self):
        self.assertEqual(c5c6.classify_scenario_resume("S2", resume_state()), "run")
        self.assertEqual(
            c5c6.classify_scenario_resume("S2", resume_state(keys_absent=False, terminal_present=True)),
            "assertions-only",
        )
        self.assertEqual(
            c5c6.classify_scenario_resume("S10", resume_state(keys_absent=False, revocation_committed=True)),
            "post-revocation-denial-only",
        )
        self.assertEqual(
            c5c6.classify_scenario_resume("S11", resume_state(keys_absent=False, command_committed=True)),
            "finish-revocation",
        )
        self.assertEqual(sorted(c5c6.RESUME_CLASSES), sorted(set(c5c6.RESUME_CLASSES)))

    def test_scenario_resume_fails_closed_on_partial_unexpected_or_unowned_state(self):
        for overrides in (
            {"partial_effect": True},
            {"unexpected_key": True},
            {"unowned_blocker": True},
            {"keys_absent": False},
            {"keys_absent": False, "command_committed": True, "planned_revocation_present": True},
        ):
            with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
                c5c6.classify_scenario_resume("S4", resume_state(**overrides))

    def test_scenario_resume_rejects_an_unknown_scenario_or_malformed_state(self):
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.classify_scenario_resume("S12", resume_state())
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.classify_scenario_resume("S2", {"keys_absent": True})


class AuthBindingTests(unittest.TestCase):
    def test_auth_binding_requires_the_three_hashes_and_the_review_receipt(self):
        value = c5c6.validate_auth_binding(auth_binding_document())
        self.assertEqual(sorted(value["source_sha256"]), list(c5c6.AUTH_BOUND_SOURCE_KEYS))
        self.assertEqual(value["review"]["sha256"], "a" * 64)

    def test_auth_binding_rejects_missing_invalid_and_relative_operator_input(self):
        cases = []
        broken = auth_binding_document()
        del broken["source_sha256"]["c5_auth_sql"]
        cases.append(broken)
        broken = auth_binding_document()
        broken["source_sha256"]["c5_auth_sql"] = "A" * 64
        cases.append(broken)
        broken = auth_binding_document()
        broken["source_sha256"]["c5_auth_sql"] = "abc"
        cases.append(broken)
        broken = auth_binding_document()
        broken["source_sha256"]["extra"] = "4" * 64
        cases.append(broken)
        cases.append(auth_binding_document(review_path="reviews/c5-auth-review.md"))
        broken = auth_binding_document()
        broken["schema"] = "something-else"
        cases.append(broken)
        broken = auth_binding_document()
        broken["review"]["sha256"] = "zz" + "a" * 62
        cases.append(broken)
        cases.append({"schema": c5c6.AUTH_BINDING_FILE_SCHEMA})
        cases.append([auth_binding_document()])
        for case in cases:
            with self.assertRaisesRegex(ERR, "AUTH_BINDING_INVALID"):
                c5c6.validate_auth_binding(case)

    def test_reading_the_auth_binding_requires_mode_0600_and_the_exact_sha256(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-auth-binding-") as name:
            path = Path(name).resolve() / "auth-binding.json"
            sha256 = write_private_json(path, auth_binding_document())
            self.assertEqual(c5c6.read_auth_binding(path, sha256)["review"]["sha256"], "a" * 64)
            with self.assertRaisesRegex(ERR, "AUTH_BINDING_FILE_INVALID"):
                c5c6.read_auth_binding(path, "9" * 64)
            path.chmod(0o644)
            with self.assertRaisesRegex(ERR, "AUTH_BINDING_FILE_INVALID"):
                c5c6.read_auth_binding(path, sha256)
            path.chmod(0o600)
            with self.assertRaisesRegex(ERR, "AUTH_BINDING_PATH_INVALID"):
                c5c6.read_auth_binding(Path("auth-binding.json"), sha256)

    def test_effective_source_hashes_take_the_three_auth_digests_from_the_operator(self):
        effective = c5c6.effective_source_hashes(c5c6.validate_auth_binding(auth_binding_document()))
        self.assertEqual(effective["c5_auth_helper"], "1" * 64)
        self.assertEqual(effective["c5_auth_sql"], "2" * 64)
        self.assertEqual(effective["c5_auth_test"], "3" * 64)
        self.assertEqual(effective["fixture_0153"], c5c6.FIXED_SOURCE_HASHES["fixture_0153"])
        for key in c5c6.AUTH_BOUND_SOURCE_KEYS:
            self.assertNotIn(key, c5c6.FIXED_SOURCE_HASHES)

    def test_source_bindings_fail_closed_when_no_auth_binding_was_supplied(self):
        admission = {"source_sha256": {name: "0" * 64 for name in c5c6.SOURCE_PATHS}, "contracts": {}}
        with self.assertRaisesRegex(ERR, "AUTH_BINDING_REQUIRED"):
            c5c6.validate_source_bindings(admission)
        with self.assertRaisesRegex(ERR, "AUTH_BINDING_REQUIRED"):
            c5c6.validate_source_bindings(admission, fixed=dict(c5c6.FIXED_SOURCE_HASHES))


class AdmissionTests(unittest.TestCase):
    def test_admission_path_must_be_the_exact_goal_state_admission_file(self):
        binding = c5c6.validate_auth_binding(auth_binding_document())
        with self.assertRaisesRegex(ERR, "ADMISSION_PATH_INVALID"):
            c5c6.read_admission(Path("/tmp/admission.json"), "a" * 64, auth_binding=binding)
        with self.assertRaisesRegex(ERR, "ADMISSION_HASH_INVALID"):
            c5c6.read_admission(c5c6.GOAL_ROOT / "runs/x/admission.json", "nope", auth_binding=binding)

    def test_admission_file_must_be_mode_0600_and_hash_exactly(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-admission-") as name:
            path = Path(name).resolve() / "admission.json"
            sha256 = write_private_json(path, {"schema": c5c6.ADMISSION_SCHEMA})
            with self.assertRaisesRegex(ERR, "ADMISSION_FILE_INVALID"):
                c5c6.exact_file(path, "0" * 64, "ADMISSION_FILE_INVALID", 0o600)
            path.chmod(0o644)
            with self.assertRaisesRegex(ERR, "ADMISSION_FILE_INVALID"):
                c5c6.exact_file(path, sha256, "ADMISSION_FILE_INVALID", 0o600)

    def test_admission_without_the_exact_field_set_is_refused(self):
        with self.assertRaisesRegex(ERR, "ADMISSION_FIELDS_INVALID"):
            c5c6.validate_admission({"schema": c5c6.ADMISSION_SCHEMA}, Path("/x/admission.json"), "a" * 64)
        with self.assertRaisesRegex(ERR, "ADMISSION_FIELDS_INVALID"):
            c5c6.validate_admission("not-a-mapping", Path("/x/admission.json"), "a" * 64)

    def test_admission_identity_is_refused_before_any_live_binding_is_read(self):
        value = {
            key: None
            for key in (
                "action", "attempt", "bootstrap", "c7", "c8", "capacity", "contracts", "database", "deadline_epoch",
                "lease", "limits", "native_tap", "network_state", "paths", "protected_resources", "receipts",
                "recovery", "restore_resources", "schema", "source_sha256", "source_volumes", "tools", "verdict",
            )
        }
        value.update({"schema": c5c6.ADMISSION_SCHEMA, "verdict": "PASS", "action": "pre-c7-c5", "attempt": "bad"})
        with self.assertRaisesRegex(ERR, "ADMISSION_IDENTITY_INVALID"):
            c5c6.validate_admission(value, Path("/x/admission.json"), "a" * 64)
        value["attempt"] = "fresh-db-20260908-pre-c7-c5-1"
        value["deadline_epoch"] = int(time.time()) + 10
        with self.assertRaisesRegex(ERR, "ADMISSION_IDENTITY_INVALID"):
            c5c6.validate_admission(value, Path("/x/admission.json"), "a" * 64)

    def test_admission_action_must_equal_the_requested_command_line_action(self):
        value = {
            key: None
            for key in (
                "action", "attempt", "bootstrap", "c7", "c8", "capacity", "contracts", "database", "deadline_epoch",
                "lease", "limits", "native_tap", "network_state", "paths", "protected_resources", "receipts",
                "recovery", "restore_resources", "schema", "source_sha256", "source_volumes", "tools", "verdict",
            )
        }
        value.update({
            "schema": c5c6.ADMISSION_SCHEMA, "verdict": "PASS", "action": "pre-c7-c5",
            "attempt": "fresh-db-20260908-pre-c7-c5-1", "deadline_epoch": int(time.time()) + 100000,
        })
        with self.assertRaisesRegex(ERR, "ACTION_MISMATCH"):
            c5c6.validate_admission(value, Path("/x/admission.json"), "a" * 64, expected_action="post-c7-c5-c6")


class RestoredBindingTests(unittest.TestCase):
    def test_restored_binding_receipt_is_rejected_when_it_carries_a_secret(self):
        for value in (
            {"service_role_key": "abc"},
            {"target": {"database_url": "postgresql://postgres:pw@127.0.0.1:58422/postgres"}},
            {"token": "eyJhbGciOiJIUzI1NiJ9.body.signature"},
            {"nested": [{"password": "hunter2"}]},
            {"pgpass_path": "/tmp/pgpass"},
        ):
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_SECRET_PRESENT"):
                c5c6.validate_restored_binding_secret_free(value)

    def test_restored_binding_receipt_accepts_hashes_endpoints_and_identities(self):
        value = {
            "api_url": c5c6.API_URL,
            "attempt": "fresh-db-20260908-post-c7-c5-c6-1",
            "db_port": c5c6.HOST_PORT,
            "schema": c5c6.RESTORED_BINDING_SCHEMA,
            "target_fingerprint_sha256": "a" * 64,
        }
        self.assertIsNone(c5c6.validate_restored_binding_secret_free(value))


class CommandLineTests(unittest.TestCase):
    def test_help_exits_zero(self):
        parser = c5c6.build_parser()
        with self.assertRaises(SystemExit) as raised:
            parser.parse_args(["--help"])
        self.assertEqual(raised.exception.code, 0)
        self.assertEqual(c5c6.main(["--help"]), 0)

    def test_no_arguments_refuses_instead_of_defaulting_to_a_run(self):
        self.assertEqual(c5c6.main([]), 2)
        self.assertEqual(c5c6.main(["--action", "pre-c7-c5"]), 2)

    def test_relative_paths_unknown_actions_and_bad_hashes_are_refused(self):
        good = [
            "--action", "post-c7-c5-c6",
            "--admission", "/tmp/terroir-fixture/state/x/admission.json", "--admission-sha256", "a" * 64,
            "--auth-binding", "/tmp/terroir-fixture/auth.json", "--auth-binding-sha256", "b" * 64,
        ]
        self.assertEqual(c5c6.main(good[:2] + ["--admission", "relative.json"] + good[4:]), 2)
        self.assertEqual(c5c6.main(good[:4] + ["--admission-sha256", "A" * 64] + good[6:]), 2)
        self.assertEqual(c5c6.main(good[:6] + ["--auth-binding", "relative.json"] + good[8:]), 2)
        self.assertEqual(c5c6.main(good[:8] + ["--auth-binding-sha256", "z" * 64]), 2)
        self.assertEqual(c5c6.main(["--action", "reset-everything"] + good[2:]), 2)

    def test_every_admitted_action_is_offered_and_no_other(self):
        self.assertEqual(c5c6.ACTIONS, ("pre-c7-c5", "post-c7-c5-c6", "recover-post-c7-c5-c6"))
        self.assertEqual(sorted(c5c6.ACTION_HANDLERS), sorted(c5c6.ACTIONS))
        text = c5c6.build_parser().format_help()
        for action in c5c6.ACTIONS:
            self.assertIn(action, text)
        for forbidden in ("--reset", "--sql", "--target", "--port", "--cleanup", "--scenario"):
            self.assertNotIn(forbidden, text)


class ContainmentTests(unittest.TestCase):
    def test_stop_is_data_preserving_and_never_carries_a_cleanup_flag(self):
        argv = c5c6.c7.stop_argv(c5c6.RESTORE_PROJECT, c5c6.RESTORE_WORKDIR)
        self.assertIn(c5c6.RESTORE_PROJECT, argv)
        for forbidden in ("--no-backup", "--all", "reset", "prune", "down"):
            self.assertNotIn(forbidden, argv)

    def test_containment_report_names_every_unresolved_check(self):
        report = c5c6.containment_report(
            attempt="fresh-db-20260908-post-c7-c5-c6-1",
            failures=["restore-stop", "restore-stop", "backends"],
            stop_ok=False,
            restart_attempted=True,
            protected_after=None,
            restore_volumes=[],
        )
        self.assertEqual(report["schema"], c5c6.FAILURE_CONTAINMENT_SCHEMA)
        self.assertEqual(report["failures"], ["backends", "restore-stop"])
        self.assertEqual(report["status"], "FAIL")
        self.assertFalse(report["target_stopped"])
        clean = c5c6.containment_report(
            attempt="fresh-db-20260908-pre-c7-c5-1", failures=[], stop_ok=True,
            restart_attempted=False, protected_after={}, restore_volumes=[],
        )
        self.assertEqual(clean["status"], "PASS")

    def test_failed_containment_preserves_original_failure_code_for_publication(self):
        runtime = SimpleNamespace()
        admission: dict = {}
        with patch.object(c5c6, "run_pre_c7_c5", side_effect=c5c6.C5C6Error("ORIGINAL_RUNTIME_FAILURE")):
            with patch.object(c5c6, "contain_failed_run", side_effect=c5c6.C5C6Error("FAILURE_CONTAINMENT_UNRESOLVED")):
                with self.assertRaisesRegex(ERR, "ORIGINAL_RUNTIME_FAILURE"):
                    c5c6.action_pre_c7_c5(admission, runtime)
        self.assertEqual(runtime.containment_failure_code, "FAILURE_CONTAINMENT_UNRESOLVED")

    def test_publish_result_records_containment_failure_without_replacing_failure_code(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-publish-") as name:
            temporary = Path(name).resolve()
            result_path = temporary / "c5-c6-result.json"
            admission = {
                "_admission_sha256": "a" * 64,
                "action": "pre-c7-c5",
                "attempt": "fresh-db-20260908-pre-c7-c5-1",
                "paths": {
                    "journal": str(temporary / "journal.json"),
                    "private_dir": str(temporary),
                    "result_path": str(result_path),
                },
            }
            runner = c5c6.base.CommandRunner(temporary, time.monotonic() + 30)
            runtime = SimpleNamespace(
                containment_failure_code="FAILURE_CONTAINMENT_UNRESOLVED",
                failure_containment={"status": "FAIL"},
            )
            status, failure_code = c5c6.publish_result(
                admission, runner, runtime, {}, "FAIL", "ORIGINAL_RUNTIME_FAILURE", "SEQUENCE",
                1, time.monotonic(),
            )
            result = json.loads(result_path.read_text())
            self.assertEqual((status, failure_code), ("FAIL", "ORIGINAL_RUNTIME_FAILURE"))
            self.assertEqual(result["failure_code"], "ORIGINAL_RUNTIME_FAILURE")
            self.assertEqual(result["containment_failure_code"], "FAILURE_CONTAINMENT_UNRESOLVED")

    def publish(self, temporary: Path, runtime: SimpleNamespace, status: str) -> dict:
        result_path = temporary / "c5-c6-result.json"
        admission = {
            "_admission_sha256": "a" * 64,
            "action": "post-c7-c5-c6",
            "attempt": "fresh-db-20260908-post-c7-c5-c6-1",
            "paths": {
                "journal": str(temporary / "journal.json"),
                "private_dir": str(temporary),
                "result_path": str(result_path),
            },
        }
        runner = c5c6.base.CommandRunner(temporary, time.monotonic() + 30)
        c5c6.publish_result(
            admission, runner, runtime, {}, status, "RUN_INTERRUPTED" if status == "FAIL" else None,
            "SEQUENCE" if status == "FAIL" else "COMPLETE", 1, time.monotonic(),
        )
        return json.loads(result_path.read_text())

    def test_an_interrupted_auth_phase_publishes_the_retained_secret_marker(self):
        # The marker is exactly the plan's classification, and it names no secret material.
        plan = c5c6.resume_plan(journal_document("auth-pre-revocation", 0))
        self.assertTrue(plan["credentials_retained"])
        with tempfile.TemporaryDirectory(prefix="c5c6-retained-") as name:
            temporary = Path(name).resolve()
            runtime = SimpleNamespace(credentials_retained=plan["credentials_retained"])
            result = self.publish(temporary, runtime, "FAIL")
            self.assertIs(result["credentials_retained"], True)
            self.assertEqual(result["status"], "FAIL")
            for key in ("auth_state_path", "auth_state_sha256", "private_paths", "state"):
                self.assertNotIn(key, result)

    def test_a_failure_after_auth_completed_publishes_the_marker_false(self):
        plan = c5c6.resume_plan(journal_document("auth-complete", 0))
        self.assertFalse(plan["credentials_retained"])
        with tempfile.TemporaryDirectory(prefix="c5c6-retained-") as name:
            result = self.publish(Path(name).resolve(), SimpleNamespace(credentials_retained=False), "FAIL")
            self.assertIs(result["credentials_retained"], False)

    def test_a_clean_stop_publishes_no_retained_secret_marker(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-retained-") as name:
            result = self.publish(Path(name).resolve(), SimpleNamespace(credentials_retained=False), "PASS")
            self.assertEqual(result["status"], "PASS")
            self.assertNotIn("credentials_retained", result)

    def test_an_unreached_runtime_publishes_the_marker_false_rather_than_omitting_it(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-retained-") as name:
            result = self.publish(Path(name).resolve(), SimpleNamespace(), "FAIL")
            self.assertIs(result["credentials_retained"], False)

    def test_the_controller_sets_the_marker_from_the_plan_and_clears_it_after_auth(self):
        source = MODULE_PATH.read_text()
        self.assertIn('runtime.credentials_retained = plan["credentials_retained"]', source)
        self.assertIn("runtime.credentials_retained = False", source)


class SourceIntegrityTests(unittest.TestCase):
    def test_every_fixed_source_hash_matches_the_bytes_on_disk(self):
        for name, expected in c5c6.FIXED_SOURCE_HASHES.items():
            path = c5c6.SOURCE_PATHS[name]
            self.assertTrue(path.is_file(), name)
            self.assertEqual(c5c6.base.sha256_path(path), expected, name)

    def test_every_contract_document_hash_matches_the_bytes_on_disk(self):
        for name, (path, expected) in c5c6.CONTRACTS.items():
            self.assertTrue(path.is_file(), name)
            self.assertEqual(c5c6.base.sha256_path(path), expected, name)

    def test_the_controller_and_this_test_are_the_only_controller_owned_sources(self):
        self.assertEqual(c5c6.SOURCE_PATHS["controller"], MODULE_PATH.resolve())
        self.assertEqual(c5c6.SOURCE_PATHS["controller_test"], Path(__file__).resolve())

    def test_no_secret_is_written_into_any_fixed_argv(self):
        argvs = [
            c5c6.participant_argv(Path("/tmp/pgpass")),
            c5c6.file_psql_argv(Path("/tmp/pgpass"), c5c6.C5_SQL_PATH),
            c5c6.down_psql_argv(Path("/tmp/pgpass"), c5c6.DOWN_0152_PATH),
        ]
        for argv in argvs:
            joined = " ".join(argv)
            for forbidden in ("PGPASSWORD", "password=", "postgresql://", "service_role"):
                self.assertNotIn(forbidden, joined)


class FakeJournal:
    """Records the phase boundaries a sequence fsyncs, without touching a real journal file."""

    def __init__(self):
        self.records: list[tuple[str, int | None]] = []

    def record(self, phase, *, next_step=None, projection_sha256=None, auth_state_sha256=None, revoked=None):
        del projection_sha256, auth_state_sha256, revoked
        self.records.append((phase, next_step))


def auth_state_document() -> dict:
    emails = {
        "venue_reader": "c5-venue-reader@terroir.test", "cost_reader": "c5-cost-reader@terroir.test",
        "sibling_reader": "c5-sibling-reader@terroir.test", "no_grant": "c5-no-grant@terroir.test",
        "revoked_reader": "c5-revoked-reader@terroir.test",
    }
    return {
        "schema": "terroir-c5-auth-private-state-v1",
        "users": [
            {"email": emails[role], "id": f"c5500000-0000-4000-8000-00000000000{index}", "role": role}
            for index, role in enumerate(c5c6.AUTH_ROLES, start=1)
        ],
    }


ORIGINAL_ATTEMPT = "fresh-db-20260908-post-c7-c5-c6-1"


def recovery_admission(
    state_path: str | None, pending: dict | None,
    result_path: str = "/unused/c5-c6-result.json", result_sha256: str = "f" * 64,
    original_admission_path: str = "/unused/admission.json", original_admission_sha256: str = "4" * 64,
    journal_sha256: str = "a" * 64,
) -> dict:
    return {
        "action": "recover-post-c7-c5-c6",
        "attempt": "fresh-db-20260908-post-c7-c5-c6-recovery-1",
        "c7": {
            "admission": {"sha256": "1" * 64},
            "proof": {"sha256": "c" * 64},
            "result": {"sha256": "2" * 64},
            "target_final": {"sha256": "3" * 64},
        },
        "recovery": {
            "auth_state_path": state_path,
            "journal_sha256": journal_sha256,
            "original_admission_path": original_admission_path,
            "original_admission_sha256": original_admission_sha256,
            "original_attempt": ORIGINAL_ATTEMPT,
            "original_result_path": result_path,
            "original_result_sha256": result_sha256,
            "pending_scenario_state": pending,
        },
    }


def full_restored_binding(fingerprint: dict, evidence_sha256: str, **overrides) -> dict:
    value = {
        "admission_sha256": "4" * 64,
        "api_url": c5c6.API_URL,
        "attempt": ORIGINAL_ATTEMPT,
        "c7_admission_sha256": "1" * 64,
        "c7_final_evidence_sha256": "3" * 64,
        "c7_proof_sha256": "c" * 64,
        "c7_result_sha256": "2" * 64,
        "capacity_sha256": "5" * 64,
        "catalog_sha256": "6" * 64,
        "container_selected_sha256": ["7" * 64],
        "db_port": c5c6.HOST_PORT,
        "evidence_sha256": evidence_sha256,
        "migration_sha256": "d" * 64,
        "network_id": "8" * 64,
        "network_name": c5c6.RESTORE_NETWORK,
        "network_selected_sha256": "9" * 64,
        "profile": c5c6.RESTORE_PROFILE,
        "project_id": c5c6.RESTORE_PROJECT,
        "protected_inventory_sha256": "a" * 64,
        "schema": c5c6.RESTORED_BINDING_SCHEMA,
        "source_volume_selected_sha256": ["b" * 64],
        "target_fingerprint": fingerprint,
        "target_fingerprint_sha256": digest(c5c6.base.json_bytes(fingerprint)),
        "volume_selected_sha256": ["e" * 64, "f" * 64],
        "workdir": str(c5c6.RESTORE_WORKDIR),
    }
    value.update(overrides)
    return value


class LeaseOrderingTests(unittest.TestCase):
    def refused_run(self, admission_path: Path, admission_sha256: str, binding_path: Path, binding_sha256: str):
        lease = MagicMock(name="acquire_lease")
        with patch.object(c5c6.c7, "validate_controller_environment", lambda _environment: None):
            with patch.object(c5c6.base, "acquire_lease", lease):
                with self.assertRaises(ERR) as raised:
                    c5c6.run("post-c7-c5-c6", admission_path, admission_sha256, binding_path, binding_sha256)
        return lease, raised.exception

    def test_a_refused_admission_never_opens_the_global_lease(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-lease-") as name:
            temporary = Path(name).resolve()
            binding_path = temporary / "auth-binding.json"
            binding_sha256 = write_private_json(binding_path, auth_binding_document())
            missing = c5c6.GOAL_ROOT / "runs/fresh-db-20260908-post-c7-c5-c6-9999/admission.json"
            lease, error = self.refused_run(missing, "a" * 64, binding_path, binding_sha256)
            lease.assert_not_called()
            self.assertEqual(error.code, "ADMISSION_FILE_INVALID")

    def test_a_refused_auth_binding_never_opens_the_global_lease(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-lease-binding-") as name:
            temporary = Path(name).resolve()
            binding_path = temporary / "auth-binding.json"
            write_private_json(binding_path, auth_binding_document())
            missing = c5c6.GOAL_ROOT / "runs/fresh-db-20260908-post-c7-c5-c6-9999/admission.json"
            lease, error = self.refused_run(missing, "a" * 64, binding_path, "9" * 64)
            lease.assert_not_called()
            self.assertEqual(error.code, "AUTH_BINDING_FILE_INVALID")

    def test_an_admission_path_outside_the_goal_state_never_opens_the_lease(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-lease-path-") as name:
            temporary = Path(name).resolve()
            binding_path = temporary / "auth-binding.json"
            binding_sha256 = write_private_json(binding_path, auth_binding_document())
            lease, error = self.refused_run(temporary / "admission.json", "a" * 64, binding_path, binding_sha256)
            lease.assert_not_called()
            self.assertEqual(error.code, "ADMISSION_PATH_INVALID")


class RefusalExitCodeTests(unittest.TestCase):
    def invoke(self, admission_path: Path, admission_sha256: str, binding_path: Path, binding_sha256: str) -> int:
        argv = [
            "--action", "post-c7-c5-c6",
            "--admission", str(admission_path), "--admission-sha256", admission_sha256,
            "--auth-binding", str(binding_path), "--auth-binding-sha256", binding_sha256,
        ]
        with patch.object(c5c6.c7, "validate_controller_environment", lambda _environment: None):
            with patch.object(c5c6.base, "acquire_lease", MagicMock()):
                return c5c6.main(argv)

    def test_every_admission_and_auth_binding_refusal_class_exits_two(self):
        missing = c5c6.GOAL_ROOT / "runs/fresh-db-20260908-post-c7-c5-c6-9999/admission.json"
        with tempfile.TemporaryDirectory(prefix="c5c6-refusal-") as name:
            temporary = Path(name).resolve()
            good = temporary / "auth-binding.json"
            good_sha256 = write_private_json(good, auth_binding_document())
            malformed = temporary / "malformed.json"
            malformed_sha256 = write_private_json(malformed, {"schema": c5c6.AUTH_BINDING_FILE_SCHEMA})
            loose = temporary / "loose.json"
            loose_sha256 = write_private_json(loose, auth_binding_document())
            loose.chmod(0o644)
            cases = (
                (missing, "a" * 64, good, good_sha256),                       # admission file/hash
                (temporary / "admission.json", "a" * 64, good, good_sha256),  # admission path
                (missing, "a" * 64, good, "9" * 64),                          # auth binding hash
                (missing, "a" * 64, malformed, malformed_sha256),             # auth binding content
                (missing, "a" * 64, loose, loose_sha256),                     # auth binding mode
            )
            for admission_path, admission_sha256, binding_path, binding_sha256 in cases:
                self.assertEqual(self.invoke(admission_path, admission_sha256, binding_path, binding_sha256), 2)

    def test_a_runtime_failure_still_exits_one_and_is_not_a_refusal(self):
        argv = [
            "--action", "pre-c7-c5",
            "--admission", "/tmp/terroir-fixture/state/x/admission.json", "--admission-sha256", "a" * 64,
            "--auth-binding", "/tmp/terroir-fixture/auth.json", "--auth-binding-sha256", "b" * 64,
        ]
        for code, expected in (("RESTORE_STOP_UNRESOLVED", 1), ("FAILURE_CONTAINMENT_UNRESOLVED", 1), ("PATHS_INVALID", 2)):
            def failing(*_arguments, _code=code):
                raise c5c6.C5C6Error(_code)

            with patch.object(c5c6, "run", failing):
                self.assertEqual(c5c6.main(argv), expected)
        self.assertNotIn("RESTORE_STOP_UNRESOLVED", c5c6.REFUSAL_CODES)
        self.assertIn("ADMISSION_FILE_INVALID", c5c6.REFUSAL_CODES)

    def test_a_non_idempotent_pending_c6_step_refusal_exits_two(self):
        argv = [
            "--action", "recover-post-c7-c5-c6",
            "--admission", "/tmp/terroir-fixture/state/x/admission.json", "--admission-sha256", "a" * 64,
            "--auth-binding", "/tmp/terroir-fixture/auth.json", "--auth-binding-sha256", "b" * 64,
        ]

        def refusing(*_arguments):
            raise c5c6.C5C6Error("C6_RESUME_STEP_NOT_IDEMPOTENT")

        with patch.object(c5c6, "run", refusing):
            self.assertEqual(c5c6.main(argv), 2)
        self.assertIn("C6_RESUME_STEP_NOT_IDEMPOTENT", c5c6.REFUSAL_CODES)


class StartedStepResumeTests(unittest.TestCase):
    def test_every_step_journals_started_before_it_runs_and_completed_after(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-journal-order-") as name:
            temporary = Path(name).resolve()
            runner = c5c6.base.CommandRunner(temporary, time.monotonic() + 30)
            runtime = MagicMock()
            runtime.runner = runner
            journal = FakeJournal()
            with patch.object(c5c6, "run_c6_step", lambda *_a, **_k: {"after_projection_sha256": "1" * 64}):
                with patch.object(c5c6, "verify_no_residue", lambda *_a, **_k: {}):
                    c5c6.run_c6_sequence(
                        {}, runtime, MagicMock(), journal, temporary / "svc", temporary / "pgpass",
                        ("fixture", "S1"),
                    )
            self.assertEqual(
                journal.records,
                [
                    ("c6-fixture-started", 0), ("c6-fixture-complete", 1),
                    ("c6-S1-started", 1), ("c6-S1-complete", 2),
                ],
            )

    def test_resume_plan_reports_a_started_step_as_pending_and_never_as_complete(self):
        plan = c5c6.resume_plan(journal_document("c6-S7-started", c5c6.C6_STEPS.index("S7")))
        self.assertEqual(plan["pending_step"], "S7")
        self.assertEqual(plan["c6_steps"][0], "S7")
        self.assertFalse(plan["complete"])
        self.assertIsNone(c5c6.resume_plan(journal_document("c6-S7-complete", c5c6.C6_STEPS.index("S7") + 1))["pending_step"])
        with self.assertRaisesRegex(ERR, "JOURNAL_INVALID"):
            c5c6.resume_plan(journal_document("c6-S7-started", c5c6.C6_STEPS.index("S7") + 1))

    def test_a_started_step_is_classified_and_is_never_blindly_re_executed(self):
        calls: list[str] = []
        with patch.object(c5c6, "run_c6_step", lambda *_a, **_k: calls.append("ran") or {"step": "S7"}):
            with patch.object(c5c6, "capture_projection", lambda *_a, **_k: ({}, "2" * 64, Path("/p"))):
                with patch.object(c5c6, "run_sql_file", lambda *_a, **_k: calls.append("sql") or b""):
                    value = c5c6.run_pending_c6_step(
                        {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "S7",
                        resume_state(keys_absent=False, command_committed=True),
                    )
                    self.assertEqual(value["resume_classification"], "finish-revocation")
                    self.assertEqual(calls, ["sql", "sql"])
                    calls.clear()
                    recovered = c5c6.run_pending_c6_step(
                        {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "S4",
                        resume_state(keys_absent=False, terminal_present=True),
                    )
                    self.assertEqual(recovered["resume_classification"], "assertions-only")
                    self.assertEqual(calls, [])
                    c5c6.run_pending_c6_step(
                        {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "S2", resume_state(),
                    )
                    self.assertEqual(calls, ["ran"])

    def test_a_started_step_without_an_admitted_classification_fails_closed(self):
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.run_pending_c6_step({}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "S7", None)
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.run_pending_c6_step(
                {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "S7",
                resume_state(partial_effect=True),
            )

    def test_a_pending_non_scenario_step_runs_only_when_listed_as_idempotent(self):
        calls: list[str] = []

        def fake_run(*arguments):
            step = arguments[-1]
            calls.append(step)
            return {"after_projection_sha256": "1" * 64, "step": step}

        self.assertEqual(tuple(c5c6.IDEMPOTENT_C6_STEPS), ("terminal",))
        for step, reason in c5c6.IDEMPOTENT_C6_STEPS.items():
            self.assertIn(step, c5c6.C6_STEPS)
            self.assertNotIn(step, c5c6.C6_SCENARIOS)
            self.assertTrue(reason)
        with patch.object(c5c6, "run_c6_step", fake_run):
            value = c5c6.run_pending_c6_step(
                {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "terminal", None,
            )
            self.assertEqual(value["resume_classification"], "idempotent")
            self.assertEqual(value["resume_idempotency_reason"], c5c6.IDEMPOTENT_C6_STEPS["terminal"])
            with self.assertRaisesRegex(ERR, "C6_RESUME_STEP_NOT_IDEMPOTENT"):
                c5c6.run_pending_c6_step(
                    {}, MagicMock(), MagicMock(), Path("/svc"), Path("/pgpass"), "fixture", None,
                )
        self.assertEqual(calls, ["terminal"])

    def test_idempotent_pending_steps_must_not_carry_scenario_classification_state(self):
        terminal_plan = {"pending_step": "terminal"}
        self.assertIsNone(c5c6.require_pending_state(recovery_admission(None, None), terminal_plan))
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.require_pending_state(recovery_admission(None, resume_state()), terminal_plan)
        with self.assertRaisesRegex(ERR, "C6_RESUME_STEP_NOT_IDEMPOTENT"):
            c5c6.require_pending_state(recovery_admission(None, None), {"pending_step": "fixture"})

    def test_resume_file_sets_are_fixed_and_only_admitted_for_their_own_scenarios(self):
        self.assertEqual(c5c6.resume_step_files("S6", "post-revocation-denial-only"), (c5c6.OVERLAPS["S6"].waiter,))
        self.assertEqual(
            c5c6.resume_step_files("S11", "finish-revocation"),
            (c5c6.OVERLAPS["S11"].waiter, c5c6.OVERLAPS["S11"].post),
        )
        self.assertEqual(c5c6.resume_step_files("S2", "assertions-only"), ())
        for step, classification in (
            ("S2", "post-revocation-denial-only"), ("S6", "finish-revocation"),
            ("S9", "post-revocation-denial-only"), ("S1", "finish-revocation"),
        ):
            with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
                c5c6.resume_step_files(step, classification)

    def test_the_recovery_admission_must_classify_exactly_when_a_step_is_pending(self):
        pending_plan = {"pending_step": "S7"}
        clean_plan = {"pending_step": None}
        state = resume_state(keys_absent=False, command_committed=True)
        self.assertEqual(c5c6.require_pending_state(recovery_admission(None, state), pending_plan), state)
        self.assertIsNone(c5c6.require_pending_state(recovery_admission(None, None), clean_plan))
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.require_pending_state(recovery_admission(None, None), pending_plan)
        with self.assertRaisesRegex(ERR, "C6_RESUME_STATE_UNRESOLVED"):
            c5c6.require_pending_state(recovery_admission(None, state), clean_plan)
        with self.assertRaisesRegex(ERR, "RECOVERY_BINDING_INVALID"):
            c5c6.validate_pending_scenario_state({"keys_absent": "yes"})
        with self.assertRaisesRegex(ERR, "RECOVERY_BINDING_INVALID"):
            c5c6.validate_pending_scenario_state({"keys_absent": True})


class RecoveryAdmissionResultBindingTests(unittest.TestCase):
    def build_case(
        self, temporary: Path, *,
        result_payload: dict | None = None, result_sha256: str | None = None,
        journal_phase: str = "c6-terminal-started", journal_next_step: int | None = None,
    ) -> tuple[dict, Path, dict[str, str], Path]:
        root = temporary / "goal"
        original_dir = root / "runs" / ORIGINAL_ATTEMPT
        current_attempt = "fresh-db-20260908-post-c7-c5-c6-recovery-1"
        current_path = root / "runs" / current_attempt / "admission.json"
        c7_binding = {
            "admission": {"sha256": "1" * 64},
            "proof": {"sha256": "c" * 64},
            "result": {"sha256": "2" * 64},
            "target_final": {"sha256": "3" * 64},
        }
        source_sha256 = {"controller": "5" * 64}
        original_path = original_dir / "admission.json"
        original_sha256 = write_private_json(
            original_path, {"action": "post-c7-c5-c6", "c7": c7_binding, "source_sha256": source_sha256},
        )
        result_path = original_dir / "proof/c5-c6-result.json"
        payload = result_payload or {
            "admission_sha256": original_sha256,
            "attempt": ORIGINAL_ATTEMPT,
            "restored_binding_sha256": "e" * 64,
            "status": "FAIL",
        }
        actual_result_sha256 = write_private_json(result_path, payload)
        journal = journal_document(
            journal_phase,
            c5c6.C6_STEPS.index("terminal") if journal_next_step is None else journal_next_step,
        )
        journal["original_admission_sha256"] = original_sha256
        journal_path = original_dir / "private/journal.json"
        journal_sha256 = write_private_json(journal_path, journal)
        restored_path = original_dir / "private/restored-target-binding.json"
        paths = {
            "journal": str(journal_path),
            "restored_binding": str(restored_path),
        }
        admission = {
            "action": "recover-post-c7-c5-c6",
            "attempt": current_attempt,
            "bootstrap": None,
            "c7": c7_binding,
            "c8": None,
            "capacity": dict(c5c6.EXPECTED_CAPACITY),
            "contracts": {},
            "database": None,
            "deadline_epoch": int(time.time()) + 100000,
            "lease": {"device": 1, "inode": 2, "path": str(c5c6.base.LEASE_PATH), "sha256": "a" * 64},
            "limits": c5c6.EXPECTED_LIMITS,
            "native_tap": None,
            "network_state": {"id": None, "selected_sha256": None, "state": "absent"},
            "paths": {},
            "protected_resources": [{"canonical_sha256": "d" * 64, "kind": "container", "name": "protected"}],
            "receipts": {
                "auth_fixture_review": {"path": "/tmp/terroir-fixture/reviews/c5-auth-review.md", "sha256": "b" * 64},
                "controller_source_review": {"path": str(c5c6.SOURCE_REVIEW_PATH), "sha256": "c" * 64},
            },
            "recovery": {
                "auth_state_path": None,
                "journal_sha256": journal_sha256,
                "original_admission_path": str(original_path),
                "original_admission_sha256": original_sha256,
                "original_attempt": ORIGINAL_ATTEMPT,
                "original_result_path": str(result_path),
                "original_result_sha256": actual_result_sha256 if result_sha256 is None else result_sha256,
                "pending_scenario_state": None,
            },
            "restore_resources": {},
            "schema": c5c6.ADMISSION_SCHEMA,
            "source_sha256": source_sha256,
            "source_volumes": [],
            "tools": {},
            "verdict": "PASS",
        }
        return admission, current_path, paths, root

    def validate_case(self, admission: dict, admission_path: Path, paths: dict[str, str], root: Path) -> dict:
        auth_binding = c5c6.validate_auth_binding(auth_binding_document())
        with patch.object(c5c6, "GOAL_ROOT", root):
            with patch.object(c5c6, "validate_paths", lambda *_arguments: paths):
                with patch.object(c5c6, "validate_source_bindings", lambda *_arguments, **_keywords: {}):
                    with patch.object(c5c6, "validate_source_review", lambda *_arguments, **_keywords: {}):
                        with patch.object(c5c6, "validate_c7_binding", lambda _admission: {"proof": {}}):
                            with patch.object(c5c6.base, "validate_capacity_contract", lambda _capacity: None):
                                return c5c6.validate_admission(
                                    admission, admission_path, "9" * 64,
                                    auth_binding=auth_binding, expected_action="recover-post-c7-c5-c6",
                                )

    def test_validate_admission_refuses_a_failed_result_digest_mismatch(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-admission-result-sha-") as name:
            temporary = Path(name).resolve()
            admission, admission_path, paths, root = self.build_case(temporary, result_sha256="0" * 64)
            with self.assertRaisesRegex(ERR, "RECOVERY_BINDING_INVALID"):
                self.validate_case(admission, admission_path, paths, root)

    def test_validate_admission_refuses_a_failed_result_bound_to_another_admission(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-admission-result-binding-") as name:
            temporary = Path(name).resolve()
            payload = {
                "admission_sha256": "0" * 64,
                "attempt": ORIGINAL_ATTEMPT,
                "restored_binding_sha256": "e" * 64,
                "status": "FAIL",
            }
            admission, admission_path, paths, root = self.build_case(temporary, result_payload=payload)
            with self.assertRaisesRegex(ERR, "RECOVERY_BINDING_INVALID"):
                self.validate_case(admission, admission_path, paths, root)

    def test_validate_admission_refuses_a_pending_non_idempotent_non_scenario_step(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-admission-non-scenario-") as name:
            temporary = Path(name).resolve()
            admission, admission_path, paths, root = self.build_case(
                temporary, journal_phase="c6-fixture-started", journal_next_step=0,
            )
            with self.assertRaisesRegex(ERR, "C6_RESUME_STEP_NOT_IDEMPOTENT"):
                self.validate_case(admission, admission_path, paths, root)


class AuthResumeTests(unittest.TestCase):
    def write_state(self, temporary: Path) -> tuple[Path, str]:
        path = temporary / "c5-auth-state.json"
        return path, write_private_json(path, auth_state_document())

    def test_resuming_after_auth_create_reloads_the_issued_users_from_the_bound_state(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-auth-resume-") as name:
            temporary = Path(name).resolve()
            state_path, state_sha256 = self.write_state(temporary)
            binding = {"private_paths": {"state": str(temporary / "new-state.json")}}
            journal = journal_document("auth-created", 0)
            journal["auth_state_path"] = str(state_path)
            journal["auth_state_sha256"] = state_sha256
            users = c5c6.resume_auth_users(recovery_admission(str(state_path), None), journal, binding)
            self.assertEqual([item["role"] for item in users], list(c5c6.AUTH_ROLES))
            self.assertTrue(Path(binding["private_paths"]["state"]).is_file())
            self.assertEqual(c5c6.base.sha256_path(Path(binding["private_paths"]["state"])), state_sha256)

    def test_a_state_hash_mismatch_or_missing_binding_fails_closed(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-auth-resume-bad-") as name:
            temporary = Path(name).resolve()
            state_path, state_sha256 = self.write_state(temporary)
            journal = journal_document("auth-applied", 0)
            journal["auth_state_path"] = str(state_path)
            journal["auth_state_sha256"] = "0" * 64
            binding = {"private_paths": {"state": str(temporary / "new-state.json")}}
            with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                c5c6.resume_auth_users(recovery_admission(str(state_path), None), journal, binding)
            journal["auth_state_sha256"] = state_sha256
            with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                c5c6.resume_auth_users(recovery_admission(None, None), journal, binding)
            with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                c5c6.load_auth_state_users(state_path, "1" * 64)
            broken = temporary / "broken-state.json"
            write_private_json(broken, {"users": [{"role": "venue_reader"}]})
            with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                c5c6.load_auth_state_users(broken, c5c6.base.sha256_path(broken))

    def test_no_state_is_reloaded_before_auth_create_or_after_auth_complete(self):
        binding = {"private_paths": {"state": "/unused"}}
        self.assertIsNone(
            c5c6.resume_auth_users(recovery_admission(None, None), journal_document("target-bound", 0), binding),
        )
        self.assertIsNone(
            c5c6.resume_auth_users(recovery_admission(None, None), journal_document("auth-complete", 0), binding),
        )
        self.assertIsNone(
            c5c6.resume_auth_users(
                recovery_admission(None, None), journal_document("c6-S2-complete", 2), binding,
            ),
        )
        with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
            c5c6.resume_auth_users(recovery_admission("/some/state.json", None), journal_document("auth-complete", 0), binding)

    def test_resumed_users_are_carried_into_the_auth_sequence_without_recreating_them(self):
        journal = FakeJournal()
        users = auth_state_document()["users"]
        evidence = c5c6.run_auth_sequence(
            {}, MagicMock(), journal, Path("/binding.json"), {}, "a" * 64, Path("/pgpass"), (), users,
        )
        self.assertTrue(evidence["resumed_users"])
        self.assertEqual([item["role"] for item in evidence["users"]], list(c5c6.AUTH_ROLES))
        self.assertEqual(journal.records, [])


class RestoredBindingRecoveryTests(unittest.TestCase):
    def prepare(self, temporary: Path, fingerprint: dict, evidence_sha256: str, **overrides):
        path = temporary / "restored-target-binding.json"
        sha256 = write_private_json(path, full_restored_binding(fingerprint, evidence_sha256, **overrides))
        result_path = temporary / "c5-c6-result.json"
        result_sha256 = write_private_json(
            result_path, {
                "admission_sha256": "4" * 64,
                "attempt": ORIGINAL_ATTEMPT,
                "restored_binding_sha256": sha256,
                "status": "FAIL",
            },
        )
        admission = recovery_admission(None, None, str(result_path), result_sha256)
        return path, sha256, admission

    def test_recovery_verifies_the_original_receipt_instead_of_writing_a_new_one(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            evidence_sha256 = c5c6.c7.evidence_identity(evidence)
            path, sha256, admission = self.prepare(temporary, fingerprint, evidence_sha256)
            c7_value = {"migration_sha256": "d" * 64}
            self.assertEqual(
                c5c6.verify_restored_binding(path, admission, c7_value, fingerprint, evidence), sha256,
            )
            self.assertEqual(c5c6.base.sha256_path(path), sha256)

    def test_recovery_requires_the_digest_the_failed_result_published(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-drift-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            evidence_sha256 = c5c6.c7.evidence_identity(evidence)
            path, _, admission = self.prepare(temporary, fingerprint, evidence_sha256)
            c7_value = {"migration_sha256": "d" * 64}
            # The bytes on disk drift after the failed attempt published their digest.
            path.unlink()
            write_private_json(path, full_restored_binding(fingerprint, evidence_sha256, capacity_sha256="0" * 64))
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.verify_restored_binding(path, admission, c7_value, fingerprint, evidence)

    def test_recovery_refuses_a_result_that_never_published_a_restored_binding(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-absent-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            path = temporary / "restored-target-binding.json"
            write_private_json(path, full_restored_binding(fingerprint, c5c6.c7.evidence_identity(evidence)))
            result_path = temporary / "c5-c6-result.json"
            result_sha256 = write_private_json(
                result_path, {
                    "admission_sha256": "4" * 64,
                    "attempt": ORIGINAL_ATTEMPT,
                    "restored_binding_sha256": None,
                    "status": "FAIL",
                },
            )
            admission = recovery_admission(None, None, str(result_path), result_sha256)
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.verify_restored_binding(path, admission, {"migration_sha256": "d" * 64}, fingerprint, evidence)

    def test_recovery_refuses_a_receipt_bound_to_another_target_or_left_world_readable(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-bad-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            other = {"system_identifier": "8", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            evidence_sha256 = c5c6.c7.evidence_identity(evidence)
            c7_value = {"migration_sha256": "d" * 64}
            path, _, admission = self.prepare(temporary, other, evidence_sha256)
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.verify_restored_binding(path, admission, c7_value, fingerprint, evidence)
            loose, _, loose_admission = self.prepare(temporary / "loose", fingerprint, evidence_sha256)
            loose.chmod(0o644)
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.verify_restored_binding(loose, loose_admission, c7_value, fingerprint, evidence)

    def test_recovery_refuses_a_receipt_bound_to_another_original_admission(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-admission-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            evidence_sha256 = c5c6.c7.evidence_identity(evidence)
            path, _, admission = self.prepare(
                temporary, fingerprint, evidence_sha256, admission_sha256="0" * 64,
            )
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.verify_restored_binding(
                    path, admission, {"migration_sha256": "d" * 64}, fingerprint, evidence,
                )

    def test_recovery_refuses_a_failed_result_bound_to_another_original_admission(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-result-admission-") as name:
            temporary = Path(name).resolve()
            fingerprint = {"system_identifier": "7", "version": "17"}
            evidence = {"value": {"catalog": {"migration_history": []}}}
            binding_sha256 = write_private_json(
                temporary / "restored-target-binding.json",
                full_restored_binding(fingerprint, c5c6.c7.evidence_identity(evidence)),
            )
            result_path = temporary / "c5-c6-result.json"
            result_sha256 = write_private_json(
                result_path, {
                    "admission_sha256": "0" * 64,
                    "attempt": ORIGINAL_ATTEMPT,
                    "restored_binding_sha256": binding_sha256,
                    "status": "FAIL",
                },
            )
            admission = recovery_admission(None, None, str(result_path), result_sha256)
            with self.assertRaisesRegex(ERR, "RECOVERY_BINDING_INVALID"):
                c5c6.verify_restored_binding(
                    temporary / "restored-target-binding.json",
                    admission,
                    {"migration_sha256": "d" * 64},
                    fingerprint,
                    evidence,
                )

    def test_the_full_receipt_schema_is_enforced_on_read_and_on_write(self):
        fingerprint = {"system_identifier": "7", "version": "17"}
        value = full_restored_binding(fingerprint, "c" * 64)
        self.assertEqual(sorted(c5c6.validate_restored_binding_schema(value)), sorted(c5c6.RESTORED_BINDING_KEYS))
        broken = dict(value)
        del broken["capacity_sha256"]
        cases = [broken]
        for name, item in (
            ("db_port", 5432), ("api_url", "http://example.test"), ("project_id", "other"),
            ("schema", "another-schema"), ("attempt", "not-an-attempt"), ("network_id", "short"),
            ("volume_selected_sha256", []), ("container_selected_sha256", ["nope"]),
            ("target_fingerprint", {}), ("target_fingerprint_sha256", "0" * 64),
            ("catalog_sha256", None),
        ):
            cases.append({**value, name: item})
        cases.append({**value, "service_role_key": "leaked"})
        for case in cases:
            with self.assertRaisesRegex(ERR, "RESTORED_BINDING_INVALID"):
                c5c6.validate_restored_binding_schema(case)

    def test_the_initial_attempt_writes_a_private_secret_free_receipt(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-restored-binding-write-") as name:
            temporary = Path(name).resolve()
            path = temporary / "restored-target-binding.json"
            value = full_restored_binding({"system_identifier": "7"}, "c" * 64)
            sha256 = c5c6.write_restored_binding(path, value)
            self.assertEqual(sha256, c5c6.base.sha256_path(path))
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                c5c6.write_restored_binding(path, value)


class JournalAuthStateTests(unittest.TestCase):
    def make_writer(self, temporary: Path) -> c5c6.JournalWriter:
        admission = {
            "_admission_sha256": "4" * 64,
            "action": "post-c7-c5-c6",
            "attempt": ORIGINAL_ATTEMPT,
            "c7": {"proof": {"sha256": "c" * 64}},
            "paths": {"journal": str(temporary / "journal.json")},
            "recovery": None,
            "source_sha256": {"controller": "5" * 64},
        }
        return c5c6.JournalWriter(admission, "e" * 64, "b" * 64)

    def written(self, writer: c5c6.JournalWriter) -> dict:
        return json.loads(writer.path.read_text())

    def test_sql_only_auth_phases_carry_the_state_path_and_hash_forward(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-journal-state-") as name:
            temporary = Path(name).resolve()
            writer = self.make_writer(temporary)
            state_path = str(temporary / "c5-auth.state.json")
            writer.record("target-bound")
            self.assertIsNone(self.written(writer)["auth_state_sha256"])
            writer.bind_auth_state(state_path, "7" * 64)
            writer.record("auth-created")
            for phase in ("auth-applied", "auth-pre-revocation", "auth-revoked"):
                writer.record(phase, revoked=phase == "auth-revoked")
                value = self.written(writer)
                self.assertEqual(value["phase"], phase)
                self.assertEqual(value["auth_state_sha256"], "7" * 64, phase)
                self.assertEqual(value["auth_state_path"], state_path, phase)
            writer.bind_auth_state(None, None)
            writer.record("auth-complete")
            self.assertIsNone(self.written(writer)["auth_state_path"])
            self.assertIsNone(self.written(writer)["auth_state_sha256"])

    def test_binding_half_an_auth_state_identity_fails_closed(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-journal-half-") as name:
            writer = self.make_writer(Path(name).resolve())
            for path, sha256 in (("/state.json", None), (None, "7" * 64), ("/state.json", "nope")):
                with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                    writer.bind_auth_state(path, sha256)

    def test_a_journal_ending_at_a_sql_only_phase_still_resumes_its_issued_users(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-journal-resume-") as name:
            temporary = Path(name).resolve()
            state_path = temporary / "c5-auth.state.json"
            state_sha256 = write_private_json(state_path, auth_state_document())
            binding = {"private_paths": {"state": str(temporary / "new-state.json")}}
            for index, phase in enumerate(("auth-applied", "auth-revoked", "auth-pre-revocation")):
                journal = journal_document(phase, 0)
                journal["auth_state_path"] = str(state_path)
                journal["auth_state_sha256"] = state_sha256
                binding = {"private_paths": {"state": str(temporary / f"new-state-{index}.json")}}
                users = c5c6.resume_auth_users(recovery_admission(str(state_path), None), journal, binding)
                self.assertEqual([item["role"] for item in users], list(c5c6.AUTH_ROLES), phase)
                self.assertEqual(
                    c5c6.resume_plan(journal)["auth_steps"],
                    c5c6.AUTH_STEPS[c5c6.AUTH_PHASE_ORDER.index(phase):],
                )

    def test_a_state_path_that_disagrees_with_the_admission_fails_closed(self):
        with tempfile.TemporaryDirectory(prefix="c5c6-journal-disagree-") as name:
            temporary = Path(name).resolve()
            state_path = temporary / "c5-auth.state.json"
            state_sha256 = write_private_json(state_path, auth_state_document())
            journal = journal_document("auth-applied", 0)
            journal["auth_state_path"] = str(temporary / "other-state.json")
            journal["auth_state_sha256"] = state_sha256
            binding = {"private_paths": {"state": str(temporary / "new-state.json")}}
            with self.assertRaisesRegex(ERR, "AUTH_STATE_INVALID"):
                c5c6.resume_auth_users(recovery_admission(str(state_path), None), journal, binding)


class S9FirstResponseTests(unittest.TestCase):
    def test_the_discarded_first_response_must_exit_clean_and_silent_on_stderr(self):
        self.assertIsNone(c5c6.validate_s9_first(c5c6.base.CommandResult(0, b"", b"", False)))
        for result in (
            c5c6.base.CommandResult(0, b"", b"WARNING:  something\n", False),
            c5c6.base.CommandResult(0, b"", b"ERROR:  22023\n", False),
            c5c6.base.CommandResult(1, b"", b"", False),
            c5c6.base.CommandResult(0, b"", b"", True),
        ):
            with self.assertRaisesRegex(ERR, "C6_S9_FIRST_INVALID"):
                c5c6.validate_s9_first(result)

    def test_the_first_response_stdout_is_discarded_by_the_runtime_and_never_judged(self):
        # The contract's S9 row discards the first response and compares the stored
        # `stock_operations.result` instead, so stdout carries nothing to judge. The runtime
        # backs that structurally: `discard_stdout=True` leaves the participant with no stdout
        # path, and `ParticipantManager.wait` then reports stdout as the constant b"".
        source = MODULE_PATH.read_text()
        self.assertIn('C6_ROOT / "s09-first.sql", controlled=False, discard_stdout=True', source)
        self.assertIn('stdout = b"" if participant.stdout_path is None else', source)
        self.assertIsNone(
            c5c6.validate_s9_first(c5c6.base.CommandResult(0, b'{"marker":"C6_RESULT"}\n', b"", False)),
        )

    def test_the_removed_attribute_guard_can_no_longer_swallow_stderr(self):
        self.assertFalse(hasattr(c5c6.base.CommandResult(0, b"", b"", False), "discarded_stdout"))
        source = MODULE_PATH.read_text()
        self.assertNotIn('hasattr(first_result, "discarded_stdout")', source)


if __name__ == "__main__":
    os.umask(0o077)
    unittest.main()
