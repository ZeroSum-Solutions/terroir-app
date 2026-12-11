#!/usr/bin/env python3
from __future__ import annotations

import ast
import hashlib
import re
import stat
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
SQL_PATH = REPO_ROOT / "supabase/fresh/tests/c5-integrity.sql"
FIXTURE_PATH = REPO_ROOT / "supabase/tests/fixtures/0153_stock_ledger.sql"
TAP_PATH = REPO_ROOT / "supabase/tests/0153_stock_ledger.sql"
FORWARD_PATH = REPO_ROOT / "supabase/migrations/0153_stock_ledger.sql"
STOCK_DOWN_PATH = REPO_ROOT / "supabase/migrations/down/0153_stock_ledger.down.sql"
FOUNDATION_DOWN_PATH = REPO_ROOT / "supabase/migrations/down/0152_scope_foundation.down.sql"
C7_PATH = REPO_ROOT / "scripts/local/fresh-database-c7-run.py"

FROZEN_SHA256 = {
    FIXTURE_PATH: "76ae97dec4d6a61cab1f2824f0b74dd7b999ceb68443e872aa2c002e1ae919f2",
    TAP_PATH: "2169e34c81546c539f6e375861bf260af44cfd0a60c855fc50f0e56a62fc3206",
    FORWARD_PATH: "2271608c672e8bed8e7d527f1a2351944a5d5cf3662bdafea1182afec4f8b242",
    STOCK_DOWN_PATH: "fc6a1eeff02649f26fe41f4255befddb3a7716617cdfce7e81a30a1a9759880b",
    FOUNDATION_DOWN_PATH: "6fd07b449beef4d84700b5ae3e16023ef5a53b8578f9cc4415e93c5ec5fe7e72",
}

LEDGER_TABLES = (
    "custody_locations",
    "stock_operations",
    "receipts",
    "receipt_lines",
    "receipt_line_dispositions",
    "stock_lots",
    "stock_accounts",
    "stock_movements",
    "stock_postings",
    "stock_balances",
    "receipt_money_components",
)


def read_regular(path: Path) -> bytes:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or path.resolve(strict=True) != path:
        raise AssertionError(f"source is not an exact regular file: {path}")
    return path.read_bytes()


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def assigned_string(source: str, name: str) -> str:
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, ast.Assign):
            if any(isinstance(target, ast.Name) and target.id == name for target in node.targets):
                value = ast.literal_eval(node.value)
                if isinstance(value, str):
                    return value
    raise AssertionError(f"missing string assignment: {name}")


class FreshDatabaseC5IntegritySourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sql = read_regular(SQL_PATH).decode("utf-8")

    def test_frozen_inputs_match_execution_contract(self) -> None:
        for path, expected in FROZEN_SHA256.items():
            self.assertEqual(sha256(read_regular(path)), expected, str(path))

    def test_pack_is_one_total_rollback_with_only_frozen_fixture_include(self) -> None:
        executable = "\n".join(
            line for line in self.sql.splitlines() if line.strip() and not line.lstrip().startswith("--")
        )
        self.assertTrue(executable.startswith("begin;\nselect plan(11);\n"))
        self.assertTrue(executable.endswith("select * from finish();\nrollback;"))
        self.assertEqual(self.sql.count("\\ir "), 1)
        self.assertIn("\\ir ../../tests/fixtures/0153_stock_ledger.sql", self.sql)
        self.assertEqual(len(re.findall(r"(?im)^\s*begin\s*;", self.sql)), 1)
        self.assertEqual(len(re.findall(r"(?im)^\s*rollback\s*;", self.sql)), 1)
        self.assertNotRegex(self.sql, r"(?im)^\s*commit\s*;")
        self.assertNotIn("stock_internal.check_operation", self.sql)
        self.assertNotRegex(self.sql, r"(?im)^\s*grant\b")
        self.assertNotIn("0152_scope_foundation.down.sql", self.sql)
        self.assertNotIn("0153_stock_ledger.down.sql", self.sql)

    def test_state_projection_is_complete_ordered_and_keeps_private_payload(self) -> None:
        projection = self.sql[
            self.sql.index("create function pg_temp.stock_state()") :
            self.sql.index("select set_config(")
        ]
        for table in LEDGER_TABLES:
            self.assertEqual(projection.count(f"'{table}'"), 1, table)
            self.assertEqual(projection.count(f"public.{table} "), 1, table)
        self.assertIn("jsonb_agg(to_jsonb(o) order by o.id)", projection)
        self.assertNotRegex(projection, r"to_jsonb\(o\)\s*-")
        self.assertIn("order by t.lot_id,t.account_id", projection)
        self.assertIn("insert into c5_saved_state values(pg_temp.stock_state()::text)", self.sql)
        self.assertIn("pg_temp.stock_state()::text", self.sql)
        self.assertIn("(select value from c5_saved_state)", self.sql)

    def test_malformed_matrix_has_exact_inputs_and_results(self) -> None:
        self.assertEqual(self.sql.count("'22023','STOCK_COMMAND_INVALID'"), 7)
        required = (
            "pg_temp.c5_call(1,'[]'::jsonb)",
            "pg_temp.c5_command()||'{\"unknown\":true}'::jsonb",
            "'{approval_id}','\"not-a-uuid\"'::jsonb",
            "'{package_count}','\"2147483648\"'::jsonb",
            "\"cost_minor\":\"9223372036854775808\"",
            "to_jsonb(repeat('x',401))",
            "to_jsonb(repeat('x',1001))",
        )
        for literal in required:
            self.assertIn(literal, self.sql)
        for case in range(1, 8):
            self.assertEqual(self.sql.count(f"M{case} "), 1)

    def test_integrity_probes_use_public_effects_and_exact_errors(self) -> None:
        self.assertEqual(self.sql.count("'23514','STOCK_CONSERVATION'"), 1)
        self.assertEqual(self.sql.count("'23514','STOCK_ORIGIN_QUANTITY'"), 1)
        self.assertIn("before insert on public.stock_postings", self.sql.lower())
        self.assertIn("new.posting_ordinal=1", self.sql)
        self.assertIn("o.operation_key='f1538500-0000-4000-8000-000000000008'", self.sql)
        self.assertIn("second_lot uuid:='f153b500-0000-4000-8000-000000000001'", self.sql)
        self.assertIn("p.quantity_delta,p.posting_ordinal+2", self.sql)
        i2 = self.sql[self.sql.index("select throws_ok($i2$") : self.sql.index("select is(")]
        self.assertIn("do $body$", i2)
        self.assertIn("set constraints all immediate;", i2)
        self.assertLess(
            self.sql.index("drop trigger c5_wrong_lot_before_insert"),
            self.sql.index("select is("),
        )
        self.assertEqual(self.sql.count("select throws_ok("), 9)
        self.assertEqual(self.sql.count("select is("), 1)
        self.assertEqual(self.sql.count("select lives_ok("), 1)

    def test_valid_fixture_receipts_precede_snapshot_and_negative_keys_are_disjoint(self) -> None:
        first = self.sql.index("pg_temp.c5_call(101")
        second = self.sql.index("pg_temp.c5_call(102")
        snapshot = self.sql.index("insert into c5_saved_state")
        malformed = self.sql.index("pg_temp.c5_call(1,'[]'::jsonb)")
        self.assertLess(first, second)
        self.assertLess(second, snapshot)
        self.assertLess(snapshot, malformed)
        self.assertNotIn("f1538000-0000-4000-8000-", self.sql)
        self.assertNotIn("f1539000-0000-4000-8000-", self.sql)
        self.assertNotIn("c73", self.sql.lower())

    def test_exact_down_sources_refuse_nonempty_state_before_any_drop(self) -> None:
        stock = read_regular(STOCK_DOWN_PATH).decode("utf-8")
        foundation = read_regular(FOUNDATION_DOWN_PATH).decode("utf-8")
        self.assertLess(stock.index("STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION"), stock.lower().index("drop view"))
        self.assertIn("errcode='55000',message='STOCK_DOWN_REQUIRES_EMPTY_FOUNDATION'", stock)
        self.assertLess(
            foundation.index("scope_foundation_down_requires_empty_canonical_tables"),
            foundation.upper().index("DROP VIEW"),
        )
        self.assertIn(
            "ERRCODE = '55000', MESSAGE = 'scope_foundation_down_requires_empty_canonical_tables'",
            foundation,
        )

    def test_c7_empty_source_contract_remains_an_external_precondition(self) -> None:
        c7 = read_regular(C7_PATH).decode("utf-8")
        empty_source_sql = assigned_string(c7, "EMPTY_SOURCE_SQL")
        self.assertIn("'auth_users',(SELECT count(*) FROM auth.users)", empty_source_sql)
        self.assertIn("'actors',(SELECT count(*) FROM public.actors)", empty_source_sql)
        self.assertIn("'tenants',(SELECT count(*) FROM public.tenants)", empty_source_sql)
        validate = c7[c7.index("def validate_empty_source") : c7.index("def validate_collision_gate")]
        self.assertRegex(validate, r'"auth_users":\s*0')
        self.assertRegex(validate, r'"actors":\s*0')
        self.assertRegex(validate, r'"tenants":\s*0')
        self.assertNotIn("EMPTY_SOURCE_SQL", self.sql)


if __name__ == "__main__":
    unittest.main()
