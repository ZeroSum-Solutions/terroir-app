import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BASELINE_PATH,
  CAP,
  countLines,
  evaluate,
  inScope,
  isExempt,
  updatedBaseline,
} from "./check-file-cap.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(REPO_ROOT, "scripts/check-file-cap.mjs");

const lines = (n) => "x\n".repeat(n);

/** A throwaway git repo with the given files and baseline; cleaned up after fn. */
function withRepo(files, baseline, fn) {
  const root = mkdtempSync(join(tmpdir(), "file-cap-"));
  try {
    const init = spawnSync("git", ["init", "-q"], { cwd: root });
    assert.equal(init.status, 0);
    const all = { ...files, [BASELINE_PATH]: JSON.stringify(baseline) };
    for (const [rel, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const gate = (root, ...args) =>
  spawnSync(process.execPath, [GATE, "--root", root, ...args], { encoding: "utf8" });

test("exits 0 on the real tree and lists the baseline", () => {
  const result = spawnSync(process.execPath, [GATE], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const baseline = JSON.parse(readFileSync(join(REPO_ROOT, BASELINE_PATH), "utf8"));
  for (const file of Object.keys(baseline)) assert.match(result.stdout, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("exits 1 on a synthetic 1,001-line file that is not baselined", () => {
  withRepo({ "src/big.ts": lines(CAP + 1) }, {}, (root) => {
    const result = gate(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/big\.ts: 1001 lines/);
  });
});

test("a file of exactly 1,000 lines passes", () => {
  withRepo({ "src/edge.ts": lines(CAP) }, {}, (root) => {
    assert.equal(gate(root).status, 0);
  });
});

test("a baselined file that grows fails", () => {
  withRepo({ "src/old.py": lines(1500) }, { "src/old.py": 1400 }, (root) => {
    const result = gate(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /src\/old\.py: grew 1400 -> 1500/);
  });
});

test("a baselined file may shrink and still passes", () => {
  withRepo({ "src/old.py": lines(1200) }, { "src/old.py": 1400 }, (root) => {
    assert.equal(gate(root).status, 0);
  });
});

test("a baselined file paid down below the cap must leave the baseline", () => {
  withRepo({ "src/old.py": lines(900) }, { "src/old.py": 1400 }, (root) => {
    const result = gate(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /baselined at 1400 but now at or under/);
  });
});

test("--update cannot add an entry", () => {
  withRepo({ "src/new.ts": lines(1300), "src/old.ts": lines(1100) }, { "src/old.ts": 1100 }, (root) => {
    const result = gate(root, "--update");
    assert.equal(result.status, 1, "the unbaselined file still fails");
    assert.deepEqual(JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8")), { "src/old.ts": 1100 });
  });
});

test("--update cannot raise a count", () => {
  withRepo({ "src/old.ts": lines(1300) }, { "src/old.ts": 1100 }, (root) => {
    const result = gate(root, "--update");
    assert.equal(result.status, 1, "growth still fails");
    assert.deepEqual(JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8")), { "src/old.ts": 1100 });
  });
});

test("--update removes paid-down entries and lowers shrunk ones", () => {
  withRepo(
    { "src/a.ts": lines(800), "src/b.ts": lines(1200) },
    { "src/a.ts": 1100, "src/b.ts": 1500, "src/gone.ts": 1100 },
    (root) => {
      const result = gate(root, "--update");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8")), { "src/b.ts": 1200 });
    },
  );
});

test("generated and append-only files are exempt", () => {
  withRepo(
    {
      "supabase/schema.snapshot.sql": lines(5000),
      "supabase/migrations/0001_init.sql": lines(5000),
      "src/types/database.ts": lines(5000),
      "src/lib/atlas/world-paths.generated.ts": lines(5000),
    },
    {},
    (root) => assert.equal(gate(root).status, 0),
  );
});

test("files outside the scanned directories and extensions are ignored, and test-invoices and captures are never read", () => {
  withRepo(
    {
      "docs/big.ts": lines(5000),
      "src/big.json": lines(5000),
      "src/test-invoices/big.ts": lines(5000),
      "scripts/captures/big.py": lines(5000),
    },
    {},
    (root) => assert.equal(gate(root).status, 0),
  );
});

test("all hand-written extensions are counted", () => {
  for (const ext of [".ts", ".tsx", ".mjs", ".mts", ".js", ".py", ".sql", ".sh"]) {
    withRepo({ [`scripts/big${ext}`]: lines(CAP + 1) }, {}, (root) => {
      assert.equal(gate(root).status, 1, ext);
    });
  }
});

test("a baseline entry for an exempt or out-of-scope path is rejected", () => {
  withRepo({}, { "supabase/schema.snapshot.sql": 19000 }, (root) => {
    const result = gate(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not in scope/);
  });
});

test("a missing baseline fails closed", () => {
  const root = mkdtempSync(join(tmpdir(), "file-cap-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: root });
    assert.equal(gate(root).status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("countLines counts terminated and unterminated final lines", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines("a\n\n"), 2);
});

test("scope and exemption classifiers", () => {
  assert.equal(inScope("src/a.ts"), true);
  assert.equal(inScope("e2e/a.ts"), true);
  assert.equal(inScope("docs/a.ts"), false);
  assert.equal(inScope("src/a.md"), false);
  assert.equal(isExempt("supabase/migrations/0166_x.sql"), true);
  assert.equal(isExempt("src/types/database.ts"), true);
  assert.equal(isExempt("pnpm-lock.yaml"), true);
  assert.equal(isExempt("src/lib/db.ts"), false);
});

test("evaluate and updatedBaseline are pure and never add", () => {
  const current = { "src/new.ts": 1500, "src/old.ts": 1200 };
  const baseline = { "src/old.ts": 1300 };
  assert.equal(evaluate(current, baseline).failures.length, 1);
  assert.deepEqual(updatedBaseline(current, baseline), { "src/old.ts": 1200 });
});
