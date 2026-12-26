// Lands an ordinary consumer slice from a cloud thread, and refuses a protected one.
//   node scripts/local/land-slice.mjs [--dry-run] [any other `land` option]
// It reads the changed files, then runs `land`. A pass is not proof that a slice is ordinary: a
// screen that touches sign-in, permissions, stock, listing prices or offers is protected too,
// and a file name does not show that. Rules: AGENTS.md, "Consumer build lanes".
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Each lane's sets. P and S are absent: all their work is protected. So is all of Market. */
const LANE_SETS = {
  L1: ["people"], L2: ["safety"], L3: ["media"], L4: ["wines"], L5: ["storage"],
  L6: ["bottles", "collection"], L7: ["label"], L8: ["reviews"], L9: ["feed"], L10: ["inbox"],
  L11: ["producers"], L12: ["clubs"], L14: ["learn"], L15: ["story"],
};
const LANE_OF = new Map(Object.entries(LANE_SETS).flatMap(([lane, sets]) => sets.map((set) => [set, lane])));

/** The lane whose ordinary file this is, or null when the file is protected. */
export function ordinaryLane(path) {
  const screen = /^src\/app\/pilot\/([a-z]+)\/(.+)$/.exec(path);
  if (screen) {
    const [, set, rest] = screen;
    if (set === "people" && rest.startsWith("join/")) return null; // sign-in
    if (/(^|\/)route\.[a-z]+$/.test(rest)) return null; // a route, not a screen
    return /\.(tsx?|css|md)$/.test(rest) ? LANE_OF.get(set) ?? null : null;
  }
  const other = /^src\/domains\/pilot\/([a-z]+)\/fake(\.test)?\.ts$/.exec(path) ?? /^e2e\/pilot-([a-z]+)\.test\.ts$/.exec(path);
  return other ? LANE_OF.get(other[1]) ?? null : null;
}

/** Why these files may not land from a thread. Empty means they may. */
export function refusals(paths, branch) {
  if (/^cloud\/[ps]-/i.test(branch)) return [`all work by lanes P and S: ${branch}`];
  if (paths.length === 0) return ["no changed files"];
  const found = paths.filter((path) => !ordinaryLane(path)).map((path) => `protected: ${path}`);
  const lanes = [...new Set(paths.map(ordinaryLane).filter(Boolean))];
  if (lanes.length > 1) found.push(`more than one lane: ${lanes.join(", ")}`);
  return found;
}

function git(...args) {
  const run = spawnSync("git", args, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr?.trim() || run.error?.message}`);
  return run.stdout;
}

function main(args) {
  git("fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main");
  // Without rename detection a moved file counts at its old path and its new one.
  const paths = git("diff", "--name-only", "--no-renames", "-z", "origin/main...HEAD").split("\0").filter(Boolean);
  const found = refusals(paths, git("rev-parse", "--abbrev-ref", "HEAD").trim());
  if (found.length > 0) {
    console.error(`Not landing. The local lead reviews and lands this change.\n${found.map((line) => `  ${line}`).join("\n")}`);
    return 1;
  }
  console.log(`Ordinary paths: ${paths.length} file(s).`);
  const run = spawnSync("land", args, { stdio: "inherit" });
  if (run.error) throw new Error(`could not run land: ${run.error.message}`);
  return run.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
