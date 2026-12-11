// node --test scripts/ci-commit-check.test.mjs — runs the real script against a fake `gh` on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "ci-commit-check.sh");

/** Runs the check with a fake gh that prints the given "id status conclusion" lines (one per run). */
function check(runLines, args = []) {
  const bin = mkdtempSync(join(tmpdir(), "ci-check-"));
  try {
    const gh = join(bin, "gh");
    writeFileSync(gh, `#!/bin/sh\ncase "$*" in *--paginate*) ;; *) echo "gh called without --paginate" >&2; exit 9 ;; esac\ncat <<'EOF2'\n${runLines.join("\n")}\nEOF2\n`);
    chmodSync(gh, 0o755);
    const result = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test("a cancelled run does not block a later successful run on the same SHA", () => {
  const result = check(["3 completed success", "2 completed cancelled", "1 completed cancelled"]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /success 1, cancelled 2 \(ignored\)/);
});

test("only cancelled runs, no runs, pending runs and failed runs all fail", () => {
  assert.equal(check(["1 completed cancelled"]).status, 1);
  assert.equal(check([]).status, 1);
  assert.equal(check(["2 in_progress none", "1 completed success"]).status, 1);
  assert.equal(check(["2 completed failure", "1 completed success"]).status, 1);
  assert.equal(check(["1 completed timed_out"]).status, 1);
});

test("a revision that is not a commit is refused before gh is called", () => {
  const result = check(["1 completed success"], ["definitely-not-a-ref"]);
  assert.equal(result.status, 2, result.out);
  assert.match(result.out, /not a commit/);
});
