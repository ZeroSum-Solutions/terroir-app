// Local types from the bootstrapped candidate schema (`pnpm db:types`).
//
// The committed src/types/database.ts body comes from the repo-pinned
// postgres-meta v0.96.6. The installed Supabase CLI ships a newer generator
// whose output differs in shape (quoted keys, NonNullable<Json> columns) and
// breaks tsc, so this runs the pinned image directly, by image id, with no
// pull, on the candidate's own loopback network. The header comes from
// scripts/generate-supabase-types.mjs.
//
//   pnpm db:types           write src/types/database.ts (atomically)
//   pnpm db:types --check   compare with the committed file; exit 1 on a difference, write nothing
//
// The pinned id is the digest of the image's index, which lists one linux/arm64
// and one linux/amd64 image. So one pin fixes both processors, and Docker runs
// the one that fits. Update the pin deliberately, not silently.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { composeArtifact } from "../generate-supabase-types.mjs";
import { CANDIDATE, REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { acquireStackLock } from "./lock.mjs";
import { DB_CONTAINER, DOCKER_QUERY_TIMEOUT_MS, NETWORK, assertOwnedStack, candidateStatus, requireNetworkId } from "./stack.mjs";

export const PGMETA_IMAGE = "public.ecr.aws/supabase/postgres-meta:v0.96.6";
export const PGMETA_IMAGE_ID = "sha256:a84cc713585eea7b401e4a2561ec4a1e48c87083d1c7ecb4502f204bb4391300";
const OUT = "src/types/database.ts";

export function generatorArgs() {
  return ["run", "--rm", "--pull", "never", "--network", NETWORK, "--memory", "1g", "--cpus", "1",
    "--entrypoint", "",
    "-e", `PG_META_DB_URL=postgresql://postgres:postgres@${DB_CONTAINER}:5432/postgres`,
    "-e", "PG_META_GENERATE_TYPES=typescript",
    "-e", "PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS=public",
    PGMETA_IMAGE_ID, "node", "dist/server/server.js"];
}

/** Runs the pinned generator on the candidate network; five minutes, then it is killed. */
export function runGenerator() {
  return spawnSync("docker", generatorArgs(), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60 * 1000, killSignal: "SIGKILL" });
}

export function assertPinnedImage() {
  let id = "";
  try {
    id = execFileSync("docker", ["image", "inspect", PGMETA_IMAGE_ID, "--format", "{{.Id}}"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: DOCKER_QUERY_TIMEOUT_MS, killSignal: "SIGKILL" }).trim();
  } catch {
    // fall through to the refusal below
  }
  if (id !== PGMETA_IMAGE_ID) {
    const pull = `docker pull ${PGMETA_IMAGE.split(":")[0]}@${PGMETA_IMAGE_ID}`;
    throw new Error(`REFUSING: the pinned generator image is not cached (or Docker did not answer). Pull it once with \`${pull}\`. ghcr.io/supabase/postgres-meta serves the same digest. Docker must keep images in its containerd store, or the id differs.`);
  }
}

export function parseArgs(argv) {
  for (const arg of argv) if (arg !== "--check") throw new Error(`REFUSING: unknown db:types argument ${arg}.`);
  return { check: argv.includes("--check") };
}

/** Writes beside the target, then renames: an interrupted run never leaves a truncated artifact. */
export function writeAtomically(file, text) {
  const staged = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, text);
    renameSync(staged, file);
  } finally {
    rmSync(staged, { force: true });
  }
}

/** `--check` only compares (and throws on a difference); otherwise the artifact is written atomically. */
export function finishTypes({ check, target, artifact, name }) {
  if (check) {
    if (readFileSync(target, "utf8") !== artifact) {
      throw new Error(`db:types --check FAILED: ${name} differs from the bootstrapped schema; run pnpm db:types and review the diff.`);
    }
    return `db:types --check ok: ${name} matches ${CANDIDATE.project} (${artifact.length} bytes)`;
  }
  writeAtomically(target, artifact);
  return `db:types ok: wrote ${name} from ${CANDIDATE.project} with postgres-meta v0.96.6 (${artifact.length} bytes)`;
}

export function main(argv = process.argv.slice(2)) {
  const { check } = parseArgs(argv);
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const release = acquireStackLock({ command: `db:types${check ? " --check" : ""}`, worktree: REPO_ROOT });
  try {
    assertPinnedImage();
    candidateStatus();
    assertOwnedStack(requireNetworkId());
    const result = runGenerator();
    if (result.status !== 0 || !result.stdout.includes("export type Database")) {
      throw new Error(`Type generation failed (exit ${result.status ?? result.signal}); generator output redacted.`);
    }
    const artifact = composeArtifact(result.stdout);
    const target = resolve(REPO_ROOT, OUT);
    console.log(finishTypes({ check, target, artifact, name: OUT }));
  } finally {
    release();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
