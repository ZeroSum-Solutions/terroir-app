#!/usr/bin/env python3
"""Materialize the reviewed fresh-database pgTAP files without running them."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
from pathlib import Path, PurePosixPath
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[2]
TMP_ROOT = REPO_ROOT / ".tmp"
SOURCE_COMMIT = "cc7c479559c9a9bd26b23e4aafc94028545bf9db"
MANIFEST_SCHEMA = "fresh-database-testpack-v1"

SOURCE_SHA256 = {
    "supabase/migrations/down/0152_scope_foundation.down.sql": "6fd07b449beef4d84700b5ae3e16023ef5a53b8578f9cc4415e93c5ec5fe7e72",
    "supabase/migrations/down/0153_stock_ledger.down.sql": "fc6a1eeff02649f26fe41f4255befddb3a7716617cdfce7e81a30a1a9759880b",
    "supabase/tests/0152_scope_foundation.sql": "c93d3fffd37972d8054e326c39960e9b1ab588ce16f27994394bc70d04b72307",
    "supabase/tests/0152_scope_foundation_down_assertions.sql": "0a067e8bc98c47e8ca8a64c64b2f4f2c79f1f22e658b2b0730f1b9abc06b406d",
    "supabase/tests/0153_stock_ledger.sql": "2169e34c81546c539f6e375861bf260af44cfd0a60c855fc50f0e56a62fc3206",
    "supabase/tests/0153_stock_ledger_down_assertions.sql": "29e44bf5104b2821a0f8b7dd7bae0153a0787977bc796a4539fae31fcc185c47",
    "supabase/tests/fixtures/0152_scope_foundation.sql": "75b23c7fec2d06f0548b69bf9de4101ef06a42b40031da8ffe54dd6d15052a62",
    "supabase/tests/fixtures/0153_stock_ledger.sql": "76ae97dec4d6a61cab1f2824f0b74dd7b999ceb68443e872aa2c002e1ae919f2",
}

INCLUDE_ALLOWLIST = {
    "supabase/tests/0152_scope_foundation.sql": {
        "fixtures/0152_scope_foundation.sql": "supabase/tests/fixtures/0152_scope_foundation.sql"
    },
    "supabase/tests/0152_scope_foundation_down_assertions.sql": {
        "../migrations/down/0153_stock_ledger.down.sql": "supabase/migrations/down/0153_stock_ledger.down.sql",
        "../migrations/down/0152_scope_foundation.down.sql": "supabase/migrations/down/0152_scope_foundation.down.sql",
    },
    "supabase/tests/0153_stock_ledger.sql": {
        "fixtures/0153_stock_ledger.sql": "supabase/tests/fixtures/0153_stock_ledger.sql"
    },
}

OUTPUTS = (
    ("0152-scope-foundation-82.sql", "supabase/tests/0152_scope_foundation.sql", 82),
    ("0153-stock-ledger-40.sql", "supabase/tests/0153_stock_ledger.sql", 40),
    (
        "0152-scope-foundation-down-20.sql",
        "supabase/tests/0152_scope_foundation_down_assertions.sql",
        20,
    ),
)
STOCK_DOWN_OUTPUT = "0153-stock-ledger-down-7.sql"
STOCK_DOWN_SOURCE = "supabase/tests/0153_stock_ledger_down_assertions.sql"
STOCK_DOWN_MIGRATION = "supabase/migrations/down/0153_stock_ledger.down.sql"
INCLUDE_LINE = re.compile(rb"^\\ir ([A-Za-z0-9_./-]+)(?:\r?\n)?$")
TARGET_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


class TestpackError(Exception):
    pass


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_exact_regular(root: Path, relative: str, expected_sha256: str) -> bytes:
    path = root / relative
    try:
        info = path.lstat()
        resolved = path.resolve(strict=True)
    except OSError as error:
        raise TestpackError(f"SOURCE_INVALID:{relative}") from error
    if resolved != path or not stat.S_ISREG(info.st_mode):
        raise TestpackError(f"SOURCE_INVALID:{relative}")

    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError as error:
        raise TestpackError(f"SOURCE_INVALID:{relative}") from error
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            raise TestpackError(f"SOURCE_INVALID:{relative}")
        chunks: list[bytes] = []
        while chunk := os.read(fd, 1024 * 1024):
            chunks.append(chunk)
        data = b"".join(chunks)
    finally:
        os.close(fd)

    if sha256(data) != expected_sha256:
        raise TestpackError(f"SOURCE_HASH_MISMATCH:{relative}")
    return data


def normalize_include(source: str, literal: str) -> str:
    include = PurePosixPath(literal)
    if include.is_absolute():
        raise TestpackError(f"INCLUDE_PATH_ESCAPE:{source}:{literal}")
    parts: list[str] = list(PurePosixPath(source).parent.parts)
    for part in include.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not parts:
                raise TestpackError(f"INCLUDE_PATH_ESCAPE:{source}:{literal}")
            parts.pop()
        else:
            parts.append(part)
    return PurePosixPath(*parts).as_posix()


def expand_source(
    source: str,
    sources: dict[str, bytes],
    trace: list[dict[str, Any]],
    stack: tuple[str, ...] = (),
) -> bytes:
    if source in stack:
        raise TestpackError(f"INCLUDE_CYCLE:{source}")
    if source not in sources:
        raise TestpackError(f"SOURCE_NOT_ALLOWLISTED:{source}")

    expanded: list[bytes] = []
    for line_number, line in enumerate(sources[source].splitlines(keepends=True), start=1):
        match = INCLUDE_LINE.fullmatch(line)
        if match:
            literal = match.group(1).decode("ascii")
            allowed = INCLUDE_ALLOWLIST.get(source, {}).get(literal)
            resolved = normalize_include(source, literal)
            if allowed is None or resolved != allowed:
                raise TestpackError(f"INCLUDE_NOT_ALLOWLISTED:{source}:{line_number}")
            trace.append(
                {
                    "included_path": resolved,
                    "literal": literal,
                    "line": line_number,
                    "source_path": source,
                }
            )
            expanded.append(expand_source(resolved, sources, trace, (*stack, source)))
            continue
        if line.lstrip().startswith((b"\\ir", b"\\i ", b"\\include")):
            raise TestpackError(f"INCLUDE_NOT_LITERAL:{source}:{line_number}")
        expanded.append(line)
    return b"".join(expanded)


def compose_stock_down(sources: dict[str, bytes]) -> tuple[bytes, dict[str, Any]]:
    assertions = sources[STOCK_DOWN_SOURCE]
    down = sources[STOCK_DOWN_MIGRATION]
    anchor = b"begin;\n"
    if assertions.count(anchor) != 1:
        raise TestpackError("STOCK_DOWN_TRANSACTION_ANCHOR_INVALID")
    insertion_offset = assertions.index(anchor) + len(anchor)
    output = assertions[:insertion_offset] + down + assertions[insertion_offset:]
    return output, {
        "included_path": STOCK_DOWN_MIGRATION,
        "insertion_offset": insertion_offset,
        "source_path": STOCK_DOWN_SOURCE,
        "type": "transactional_down_insertion_after_existing_begin",
    }


def exact_tmp_target(raw_target: str) -> Path:
    try:
        root_info = TMP_ROOT.lstat()
        root_resolved = TMP_ROOT.resolve(strict=True)
    except OSError as error:
        raise TestpackError("TMP_ROOT_INVALID") from error
    if not stat.S_ISDIR(root_info.st_mode) or root_resolved != TMP_ROOT:
        raise TestpackError("TMP_ROOT_INVALID")

    supplied = Path(raw_target)
    target = supplied if supplied.is_absolute() else REPO_ROOT / supplied
    if target.parent != TMP_ROOT or not TARGET_NAME.fullmatch(target.name):
        raise TestpackError("TARGET_OUTSIDE_REPO_TMP")
    try:
        target.lstat()
    except FileNotFoundError:
        return target
    except OSError as error:
        raise TestpackError("TARGET_INVALID") from error
    raise TestpackError("TARGET_ALREADY_EXISTS")


def write_exclusive(path: Path, data: bytes) -> None:
    try:
        fd = os.open(
            path,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0),
            0o600,
        )
    except OSError as error:
        raise TestpackError(f"OUTPUT_CREATE_FAILED:{path.name}") from error
    try:
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)


def materialize(raw_target: str) -> dict[str, Any]:
    sources = {
        relative: read_exact_regular(REPO_ROOT, relative, digest)
        for relative, digest in SOURCE_SHA256.items()
    }
    rendered: list[tuple[str, bytes, dict[str, Any]]] = []
    for output_name, source, tap_plan in OUTPUTS:
        trace: list[dict[str, Any]] = []
        data = expand_source(source, sources, trace)
        rendered.append(
            (
                output_name,
                data,
                {
                    "include_expansions": trace,
                    "source_path": source,
                    "tap_plan": tap_plan,
                    "transformation": "recursive_literal_ir_expansion",
                },
            )
        )

    stock_down, stock_down_transformation = compose_stock_down(sources)
    rendered.append(
        (
            STOCK_DOWN_OUTPUT,
            stock_down,
            {
                "source_path": STOCK_DOWN_SOURCE,
                "tap_plan": 7,
                "transformation": stock_down_transformation,
            },
        )
    )

    target = exact_tmp_target(raw_target)
    manifest: dict[str, Any] = {
        "execution_order": [name for name, _, _ in rendered],
        "inputs": [
            {
                "path": relative,
                "sha256": sha256(sources[relative]),
                "size_bytes": len(sources[relative]),
            }
            for relative in sorted(sources)
        ],
        "outputs": [
            {
                "path": name,
                "sha256": sha256(data),
                "size_bytes": len(data),
                **details,
            }
            for name, data, details in rendered
        ],
        "schema": MANIFEST_SCHEMA,
        "source_commit": SOURCE_COMMIT,
    }
    manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()

    try:
        os.mkdir(target, 0o700)
    except FileExistsError as error:
        raise TestpackError("TARGET_ALREADY_EXISTS") from error
    except OSError as error:
        raise TestpackError("TARGET_CREATE_FAILED") from error
    for name, data, _ in rendered:
        write_exclusive(target / name, data)
    write_exclusive(target / "manifest.json", manifest_bytes)
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Materialize exact reviewed pgTAP inputs under a new direct child of repo .tmp."
    )
    parser.add_argument(
        "target", help="nonexistent target such as .tmp/fresh-database-testpack-20260908-a2-downfix"
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        manifest = materialize(args.target)
    except TestpackError as error:
        print(str(error), file=os.sys.stderr)
        return 1
    print(json.dumps(manifest, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
