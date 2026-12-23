#!/usr/bin/env node
/**
 * Hard file cap: no hand-written file may exceed 1,000 lines.
 *
 * This is separate from scripts/check-file-size.mjs on purpose. That gate is a
 * graded ratchet (400 lines of source, 1,000 of test) over src/ only. This one
 * is a single flat ceiling across every hand-written language in the repo
 * (TypeScript, JavaScript, Python, SQL, shell), so a 3,000-line Python runner
 * or a 2,000-line script cannot hide outside src/.
 *
 * Rules:
 *   - A file over the cap that is not baselined fails. It may never exceed it.
 *   - A baselined file may shrink but may not grow past its recorded count.
 *   - A baselined file that is now at or under the cap, or gone, fails until
 *     its entry is removed. Otherwise the leftover headroom would let it grow
 *     back unnoticed. `--update` removes such entries.
 *   - `--update` may only remove entries or lower counts. It never adds a file
 *     and never raises a count. Paying down debt is the only way the baseline
 *     changes without a human editing the JSON in a reviewed diff.
 *
 * Scope: git-tracked (plus untracked, non-ignored) files under src, scripts,
 * e2e and supabase with the extensions listed below. Generated and append-only
 * files are exempt by the patterns in EXEMPT, each with its reason.
 *
 * Usage:
 *   node scripts/check-file-cap.mjs             # verify (CI)
 *   node scripts/check-file-cap.mjs --update    # drop or lower baseline entries
 *   node scripts/check-file-cap.mjs --root <dir>   # check another git repo
 *
 * Never reads test-invoices/ or captures/ content: those paths are skipped
 * before any file is opened.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A file with more lines than this fails the gate. */
export const CAP = 1000;

/** Top-level directories the gate walks. */
export const SCAN_DIRS = ["src", "scripts", "e2e", "supabase"];

/** Hand-written source extensions the gate counts. */
export const EXTENSIONS = [".ts", ".tsx", ".mjs", ".mts", ".js", ".py", ".sql", ".sh"];

/** Repo-relative path of the baseline file. */
export const BASELINE_PATH = "scripts/file-cap-baseline.json";

/**
 * Path segments never opened, whatever the file. Real receipts and raw
 * captures live there; the gate must not read them.
 */
const SKIPPED_SEGMENTS = new Set(["test-invoices", "captures"]);

/**
 * Generated or append-only files. A line count says nothing about them:
 * nobody splits a schema snapshot by hand. Each entry is a RegExp tested
 * against the repo-relative path (forward slashes) and carries its reason.
 */
export const EXEMPT = [
  // Append-only: one migration per change, never edited once applied.
  { pattern: /^supabase\/migrations\//, reason: "migrations are append-only history" },
  // Output of scripts/build-schema-snapshot.mjs, CI-drift-checked.
  { pattern: /^supabase\/schema\.snapshot\.sql$/, reason: "generated schema snapshot" },
  // `supabase gen types` output, CI-drift-checked (scripts/check-types-drift.mjs).
  { pattern: /(^|\/)database\.ts$/, reason: "generated Supabase types" },
  // Precomputed output, e.g. src/lib/atlas/world-paths.generated.ts.
  { pattern: /\.generated\.[cm]?[jt]sx?$/, reason: "generated source" },
  // Machine-written; listed so a future extension change cannot start counting them.
  {
    pattern: /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/,
    reason: "lockfile",
  },
];

/** True when a repo-relative path is exempt by explicit pattern. */
export function isExempt(relPath) {
  return EXEMPT.some(({ pattern }) => pattern.test(relPath));
}

/** True when the gate counts this repo-relative path. */
export function inScope(relPath) {
  const parts = relPath.split("/");
  if (parts.length < 2 || !SCAN_DIRS.includes(parts[0])) return false;
  if (parts.some((p) => SKIPPED_SEGMENTS.has(p))) return false;
  if (!EXTENSIONS.some((ext) => relPath.endsWith(ext))) return false;
  return !isExempt(relPath);
}

/** Lines in a text: newline-terminated lines, plus an unterminated last line. */
export function countLines(text) {
  if (text.length === 0) return 0;
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n : n + 1;
}

/** Tracked and untracked-but-not-ignored paths, so a new file is seen before commit. */
function listFiles(root) {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...SCAN_DIRS],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`git ls-files failed in ${root}: ${(result.stderr || result.error?.message || "").trim()}`);
  }
  return [...new Set(result.stdout.split("\0").filter(Boolean))];
}

/** @returns {Record<string, number>} repo-relative path → line count, over the cap only */
export function collect(root) {
  const found = {};
  for (const rel of listFiles(root)) {
    if (!inScope(rel)) continue;
    const full = join(root, rel);
    if (!existsSync(full)) continue; // tracked but deleted in the working tree
    const lines = countLines(readFileSync(full, "utf8"));
    if (lines > CAP) found[rel] = lines;
  }
  return found;
}

/**
 * Compare today's offenders to the baseline.
 * @param {Record<string, number>} current over-cap files and their line counts
 * @param {Record<string, number>} baseline recorded counts
 * @returns {{ failures: string[], shrunk: string[] }}
 */
export function evaluate(current, baseline) {
  const failures = [];
  const shrunk = [];
  for (const [file, lines] of Object.entries(current).sort(([a], [b]) => a.localeCompare(b))) {
    const allowed = baseline[file];
    if (allowed === undefined) {
      failures.push(
        `${file}: ${lines} lines, over the ${CAP}-line cap and not baselined. Split it.`,
      );
    } else if (lines > allowed) {
      failures.push(
        `${file}: grew ${allowed} -> ${lines} lines (+${lines - allowed}). ` +
          `Baselined files may shrink, not grow.`,
      );
    } else if (lines < allowed) {
      shrunk.push(file);
    }
  }
  for (const [file, allowed] of Object.entries(baseline).sort(([a], [b]) => a.localeCompare(b))) {
    if (!Number.isInteger(allowed) || allowed <= CAP) {
      failures.push(`${file}: baseline count ${allowed} must be an integer over ${CAP}. Remove the entry.`);
    } else if (!inScope(file)) {
      failures.push(`${file}: baselined but not in scope (missing extension, wrong directory or exempt). Remove the entry.`);
    } else if (current[file] === undefined) {
      failures.push(
        `${file}: baselined at ${allowed} but now at or under the ${CAP}-line cap or gone. ` +
          `Run: node scripts/check-file-cap.mjs --update`,
      );
    }
  }
  return { failures, shrunk };
}

/**
 * The baseline an --update would write: entries removed when paid down,
 * counts lowered when shrunk. Never adds a file, never raises a count.
 * @returns {Record<string, number>}
 */
export function updatedBaseline(current, baseline) {
  const next = {};
  for (const [file, allowed] of Object.entries(baseline)) {
    const lines = current[file];
    if (lines === undefined || !inScope(file) || !Number.isInteger(allowed)) continue;
    next[file] = Math.min(allowed, lines);
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
}

function readBaseline(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(
      `No usable file-cap baseline at ${path} (${error.code ?? error.message}).\n` +
        `It must be a JSON object of repo-relative path -> line count.`,
    );
    process.exit(1);
  }
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
}

function runCli(argv) {
  const defaultRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const root = resolve(argValue(argv, "--root") ?? defaultRoot);
  const baselineFile = join(root, BASELINE_PATH);
  const update = argv.includes("--update");

  const current = collect(root);
  let baseline = readBaseline(baselineFile);

  if (update) {
    const next = updatedBaseline(current, baseline);
    const removed = Object.keys(baseline).filter((f) => next[f] === undefined);
    const lowered = Object.keys(next).filter((f) => next[f] < baseline[f]);
    writeFileSync(baselineFile, JSON.stringify(next, null, 2) + "\n");
    console.log(
      `file-cap baseline: ${removed.length} removed, ${lowered.length} lowered, ` +
        `${Object.keys(next).length} file(s) remain.`,
    );
    for (const f of removed) console.log(`  removed  ${f}`);
    for (const f of lowered) console.log(`  lowered  ${f}: ${baseline[f]} -> ${next[f]}`);
    baseline = next;
  }

  const { failures, shrunk } = evaluate(current, baseline);

  if (failures.length > 0) {
    console.error(`File cap failed (${CAP} lines, hand-written files):\n`);
    for (const f of failures) console.error(`  ${f}`);
    console.error(
      `\nThe cap is hard. Split the file. The baseline only shrinks:\n` +
        `  node scripts/check-file-cap.mjs --update   # drop paid-down entries, lower counts\n` +
        `It cannot add a file or raise a count.`,
    );
    process.exit(1);
  }

  const entries = Object.entries(baseline).sort(([, a], [, b]) => b - a);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  console.log(
    `File cap: no new files over ${CAP} lines. ${entries.length} baselined file(s) ` +
      `still over the cap (${total} lines), to split:`,
  );
  for (const [file, recorded] of entries) {
    const now = current[file];
    console.log(
      `  ${String(now).padStart(6)}  ${file}` + (now < recorded ? `  (baseline ${recorded}, run --update)` : ""),
    );
  }
  if (shrunk.length > 0) {
    console.log(`\n${shrunk.length} file(s) shrank below their baseline; lock it in with --update.`);
  }
}

// Importable for tests; running the gate must not be a side effect of loading.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runCli(process.argv.slice(2));
}
