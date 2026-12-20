// Schema-drift gate for src/types/database.ts.
//
// `pnpm run types:gen` regenerates this file from hosted Supabase. CI compares
// it with the local schema produced by the checked-out migrations, and fails
// when the committed file no longer matches. That gate is about SCHEMA drift:
// a migration landed without regenerating.
//
// The generated artifact also carries an `__InternalSupabase` block reporting
// the PostgREST deployment it was generated against. Nothing about it is
// schema:
//
//   - Supabase can change the version with no commit on our side, and when
//     they do a plain `git diff` gate turns red on EVERY branch at once for a
//     reason no branch author can act on. (Observed 2026-08-29: "14.17" ->
//     "14.5", one line, zero schema difference.)
//   - The hosted generator emits the block; the CLI's `--local` generator does
//     not emit it at all. Normalizing only the version string therefore made
//     the local comparison fail on every run, with a diff that looked like the
//     whole file had changed because the line offsets cascade.
//
// So the comparison strips the entire block from BOTH sides and compares
// everything else byte-for-byte. The committed file keeps its real value —
// supabase-js reads it for type inference, so it is deliberately NOT rewritten
// — only the equality test ignores it.
//
// This is the same rule the import work learned the hard way: never gate on a
// value that depends on ambient environment rather than on the code.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const OUT = "src/types/database.ts";

// Mirrors scripts/local/fresh-database-types-run.py's normalize_ambient_type_fields
// / brace_delta: a non-greedy `[^}]*?` regex stops at the FIRST `}`, so it
// would leave a stray tail behind if the generator ever nested an object
// inside this block (or put a `}` inside a string/comment within it). A
// brace-depth scanner strips the block whole instead of silently
// mis-normalizing it into false drift.
const AMBIENT_INTERNAL_OPEN = /^[ \t]*__InternalSupabase:\s*\{/;
const AMBIENT_INTERNAL_COMMENTS = [
  "// Allows to automatically instantiate createClient with right options",
  "// instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)",
];

function splitLinesKeepEnds(text) {
  if (text === "") return [];
  return text.split(/(?<=\n)/);
}

// Net `{` minus `}` on one line, ignoring braces inside quoted strings, `//`
// line comments and `/* */` block comments. Returns [delta, whether a block
// comment is still open at end of line].
export function braceDelta(line, inBlockComment = false) {
  let depth = 0;
  let quote = "";
  let index = 0;
  while (index < line.length) {
    const char = line[index];
    const pair = line.slice(index, index + 2);
    if (inBlockComment) {
      if (pair === "*/") {
        inBlockComment = false;
        index += 2;
        continue;
      }
    } else if (quote) {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === quote) quote = "";
    } else if (pair === "//") {
      break;
    } else if (pair === "/*") {
      inBlockComment = true;
      index += 2;
      continue;
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
    }
    index += 1;
  }
  return [depth, inBlockComment];
}

// Strip the ambient __InternalSupabase block (and the two comment lines that
// introduce it) with a brace-depth scanner, so a nested object inside the
// block is removed whole instead of leaving its tail behind. Throws with a
// clear message if a block never closes, rather than silently swallowing the
// rest of the file as "agreement".
export function normalizeAmbientTypeFields(text) {
  const lines = splitLinesKeepEnds(text);
  const kept = [];
  let index = 0;
  while (index < lines.length) {
    if (!AMBIENT_INTERNAL_OPEN.test(lines[index])) {
      kept.push(lines[index]);
      index += 1;
      continue;
    }
    while (kept.length && AMBIENT_INTERNAL_COMMENTS.includes(kept[kept.length - 1].trim())) {
      kept.pop();
    }
    let depth = 0;
    let closed = false;
    let inBlockComment = false;
    while (index < lines.length) {
      const [delta, stillInComment] = braceDelta(lines[index], inBlockComment);
      depth += delta;
      inBlockComment = stillInComment;
      index += 1;
      if (depth <= 0) {
        closed = true;
        break;
      }
    }
    if (!closed) {
      throw new Error(
        `${OUT} has an unclosed __InternalSupabase block: brace depth never returned to zero.`,
      );
    }
  }
  return kept.join("");
}

export function compareTypeArtifacts(committed, generated) {
  const a = normalizeAmbientTypeFields(committed);
  const b = normalizeAmbientTypeFields(generated);
  if (a === b) return { drifted: false, diff: "" };

  const aLines = a.split("\n");
  const bLines = b.split("\n");
  const diff = [];
  const max = Math.max(aLines.length, bLines.length);
  for (let i = 0; i < max; i++) {
    if (aLines[i] !== bLines[i]) {
      if (aLines[i] !== undefined) diff.push(`-${aLines[i]}`);
      if (bLines[i] !== undefined) diff.push(`+${bLines[i]}`);
    }
  }
  return { drifted: true, diff: diff.join("\n") };
}

/**
 * Run the generator, once more if the first run fails. The Supabase CLI has
 * exited non-zero on a PostHog telemetry timeout with no drift printed (PR
 * #194, 2026-09-02), which blocked a green PR on nothing. One retry is cheap;
 * a second failure still fails the gate, and the log says the retry happened.
 */
export function runGeneratorWithRetry(run, log = console.error) {
  const first = run();
  if (first.status === 0) return first;
  log(
    `types generator exited ${first.status ?? "by signal"}; retrying once ` +
      "(the Supabase CLI has failed on a telemetry timeout with no drift printed).",
  );
  return run();
}

export function generatorFlagsForCheck(argv) {
  const local = argv.includes("--local");
  const candidate = argv.includes("--candidate");
  if (candidate && !local) {
    throw new Error("--candidate requires --local.");
  }
  return [...(local ? ["--local"] : []), ...(candidate ? ["--candidate"] : [])];
}

const CANDIDATE_ENV_KEYS = new Set([
  "HOME", "PATH", "PWD", "SHLVL", "_", "TMPDIR", "LANG",
  "__CF_USER_TEXT_ENCODING", "NEXT_TELEMETRY_DISABLED", "DO_NOT_TRACK",
  "PUPPETEER_SKIP_DOWNLOAD",
]);

export function candidateGeneratorEnvironment(environment) {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([key, value]) => CANDIDATE_ENV_KEYS.has(key) && value !== undefined,
    ),
  );
}

/** Above the generator's own 5-minute bound on the CLI it runs (LOCAL_GENERATOR_TIMEOUT_MS). */
export const GENERATOR_TIMEOUT_MS = 10 * 60 * 1000;

/** One generator run; `script` is a seam for the child-guard test. */
export function spawnGenerator(generatorFlags, script = "scripts/generate-supabase-types.mjs") {
  return spawnSync(process.execPath, [script, ...generatorFlags], {
    stdio: ["ignore", "inherit", "inherit"],
    timeout: GENERATOR_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...(generatorFlags.includes("--candidate") ? { env: candidateGeneratorEnvironment(process.env) } : {}),
  });
}

function main() {
  const committed = readFileSync(OUT, "utf8");
  let generatorFlags;
  try {
    generatorFlags = generatorFlagsForCheck(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }

  const gen = runGeneratorWithRetry(() => spawnGenerator(generatorFlags));
  if (gen.status !== 0) {
    // Restore before exiting: a partial write must not be left behind.
    writeFileSync(OUT, committed);
    process.exit(gen.status ?? 1);
  }

  // try/finally so that ANY failure after generation — a read error, a
  // comparison throw, an interrupt — still restores the developer's file. The
  // gate reports; it never edits.
  let drifted, diff;
  try {
    const generated = readFileSync(OUT, "utf8");
    ({ drifted, diff } = compareTypeArtifacts(committed, generated));
  } catch (error) {
    writeFileSync(OUT, committed);
    console.error(error.message);
    process.exit(1);
  } finally {
    writeFileSync(OUT, committed);
  }

  const source = process.argv.includes("--candidate")
    ? "candidate"
    : process.argv.includes("--local") ? "local" : "live";
  if (!drifted) {
    console.log(
      `${OUT} matches the ${source} schema (ambient PostgrestVersion ignored).`,
    );
    return;
  }

  console.error(`${OUT} is out of date with the ${source} schema.`);
  console.error("Run `pnpm run types:gen` and commit the result.\n");
  console.error(diff);
  process.exit(1);
}

// Only run the CLI when invoked directly, so the pure helpers stay importable.
if (process.argv[1] && process.argv[1].endsWith("check-types-drift.mjs")) {
  main();
}
