#!/usr/bin/env node
// BND-006 followup — regenerate src/types/database.ts from the live
// Supabase schema.
//
// Usage:
//   SUPABASE_ACCESS_TOKEN=... SUPABASE_PROJECT_ID=... \
//     node scripts/generate-supabase-types.mjs
//
//   pnpm run types:gen         # regenerate from the hosted project + write
//   pnpm run types:check       # compare against the hosted project
//   pnpm run types:check:local # compare against the local migrated schema
//   node scripts/generate-supabase-types.mjs --local --candidate
//     # regenerate from the guarded overnight candidate on port 58322
//
// Hosted generation uses the Supabase Management API directly. Local
// generation uses the CLI already installed for CI's local database stack.
//
// Required env:
//   SUPABASE_ACCESS_TOKEN  personal access token, scope `read:projects`
//   SUPABASE_PROJECT_ID    project ref (the ~20-char id in project URL)

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
  CANDIDATE,
  assertCandidateConfig,
  assertCleanProcessEnvironment,
  assertCandidateDbUrl,
} from "./local/candidate-target.mjs";

export const HEADER = `// Generated types for the public schema. Do not edit by hand.
// Re-run after every migration.
//
// Regeneration: \`pnpm db:types\` on the stack \`pnpm db:bootstrap\` builds, and
// \`pnpm db:types --check\` to compare (the CLI generator in this file is not
// compatible with Supabase CLI 3.5.0 output). Hosted: \`pnpm run types:gen\`
// (needs SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_ID). The "Rebuild source
// checks" workflow does not run either comparison.

`;

const OUT = "src/types/database.ts";

/**
 * Assemble the artifact from a generator body.
 *
 * The two transports disagree about trailing whitespace: the Management API
 * returns the body with a single trailing newline, the CLI writes its output
 * to stdout with an extra one. That is a property of how the bytes travelled,
 * not of the schema, so the drift gate would otherwise report a one-character
 * difference on every CI run that no branch author could act on — exactly the
 * failure mode `check-types-drift.mjs` exists to avoid. Normalize here so both
 * transports produce a byte-identical file for the same schema.
 */
export function composeArtifact(body) {
  return HEADER + body.trimEnd() + "\n";
}

export function localGeneratorArgs(argv) {
  const local = argv.includes("--local");
  const candidate = argv.includes("--candidate");
  if (candidate && !local) {
    throw new Error("--candidate requires --local.");
  }
  if (!local) return null;
  return [
    "gen",
    "types",
    "typescript",
    ...(candidate ? ["--db-url", CANDIDATE.db] : ["--local"]),
    "--schema",
    "public",
  ];
}

/** The bound on one `supabase gen types` run (scripts/check-types-drift.mjs waits longer). */
export const LOCAL_GENERATOR_TIMEOUT_MS = 5 * 60 * 1000;

export function runLocalGenerator(localArgs) {
  // Node reads an object in the argument list as the options and drops the bounded ones: refuse it before any child starts.
  if (!Array.isArray(localArgs)) throw new Error("runLocalGenerator() refuses supabase arguments that are not an array");
  return spawnSync("supabase", localArgs, { encoding: "utf8", timeout: LOCAL_GENERATOR_TIMEOUT_MS, killSignal: "SIGKILL" });
}

async function generateBody() {
  const candidate = process.argv.includes("--candidate");
  let localArgs;
  try {
    localArgs = localGeneratorArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (localArgs) {
    if (candidate) {
      assertCandidateConfig();
      assertCleanProcessEnvironment();
      assertCandidateDbUrl(CANDIDATE.db);
    }
    const result = runLocalGenerator(localGeneratorArgs(process.argv.slice(2)));
    if (result.status !== 0) {
      process.stderr.write(
        candidate
          ? "Candidate type generation failed; CLI output redacted.\n"
          : result.stderr,
      );
      process.exit(result.status ?? 1);
    }
    return result.stdout;
  }

  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const projectId = process.env.SUPABASE_PROJECT_ID;

  if (!token || !projectId) {
    console.error(
      "Missing env: set SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_ID.",
    );
    process.exit(1);
  }

  const url = `https://api.supabase.com/v1/projects/${projectId}/types/typescript?included_schemas=public`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    const responseBody = await res.text();
    console.error(
      `Supabase API returned ${res.status}: ${responseBody.slice(0, 500)}`,
    );
    process.exit(2);
  }

  const payload = await res.json();
  const body = typeof payload === "string" ? payload : payload.types;
  if (typeof body !== "string" || body.length === 0) {
    console.error("Unexpected response shape:", payload);
    process.exit(3);
  }
  return body;
}

// Only run the CLI when invoked directly, so composeArtifact stays importable
// by the contract test without firing a network request on import.
if (process.argv[1] && process.argv[1].endsWith("generate-supabase-types.mjs")) {
  const body = await generateBody();
  writeFileSync(OUT, composeArtifact(body));
  console.log(`Wrote ${OUT} (${body.length} bytes).`);
}
