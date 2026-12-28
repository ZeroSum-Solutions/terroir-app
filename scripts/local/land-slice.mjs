// Lands an ordinary consumer slice from a cloud thread, and refuses a protected one.
//   node scripts/local/land-slice.mjs [--dry-run] [any other `land` option]
// It reads the changed files, then runs `land`. A pass is not proof that a slice is ordinary: a
// screen that touches sign-in, permissions, stock, listing prices or offers is protected too,
// and a file name does not show that. Rules: AGENTS.md, "Consumer build lanes".
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Each lane's new sets. Absent, so protected: P, S, Market, and `collection`, which holds live stock and sign-in code. */
const LANE_SETS = {
  L1: ["people"], L2: ["safety"], L3: ["media"], L4: ["wines"], L5: ["storage"],
  L6: ["bottles"], L7: ["label"], L8: ["reviews"], L9: ["feed"], L10: ["inbox"],
  L11: ["producers"], L12: ["clubs"], L14: ["learn"], L15: ["story"],
};
const LANE_OF = new Map(Object.entries(LANE_SETS).flatMap(([lane, sets]) => sets.map((set) => [set, lane])));

/** Screens about sign-in or permissions, and the files that wrap them. */
const PROTECTED_SCREENS = [
  /^people\/(.*\/)?join/, /^safety\/(.*\/)?desk/, /^producers\/(.*\/)?manage/,
  /^(people|safety|producers)\/(.*\/)?(layout|template)\./,
];
/** A lane's fake, whole or in parts, and its tests. src/test/contracts/pilot-fakes.test.ts keeps the app from using it. */
const LANE_FAKE = /^src\/domains\/pilot\/([a-z]+)\/fake(-[a-z0-9]+)*(\.test)?\.ts$/;
/** The browser tests P registers, except people (sign-in), feed (who may see what) and market. */
const LANE_E2E = /^e2e\/pilot-(storage|inbox|clubs)\.test\.ts$/;

/** The lane whose ordinary file this is, or null when the file is protected. */
export function ordinaryLane(path) {
  const screen = /^src\/app\/pilot\/([a-z]+)\/(.+)$/.exec(path);
  if (screen) {
    const [, set, rest] = screen;
    if (PROTECTED_SCREENS.some((screens) => screens.test(`${set}/${rest}`))) return null;
    if (/(^|\/)route\.[a-z]+$/.test(rest)) return null; // a route, not a screen
    return /\.(tsx?|css|md)$/.test(rest) ? LANE_OF.get(set) ?? null : null;
  }
  const other = LANE_FAKE.exec(path) ?? LANE_E2E.exec(path);
  return other ? LANE_OF.get(other[1]) ?? null : null;
}

/** Why these files may not land from a thread. Empty means they may. `files` is `{ path, mode }[]`. */
export function refusals(files, branch) {
  const lane = /^cloud\/(l\d+)-./i.exec(branch)?.[1].toUpperCase();
  if (!lane || !(lane in LANE_SETS)) return [`the branch is not cloud/<lane>-<slice> for a lane that may land: ${branch}`];
  if (files.length === 0) return ["no changed files"];
  return files.flatMap(({ path, mode }) => {
    if (!["100644", "100755", "000000"].includes(mode)) return [`not a plain file: ${path}`];
    const owner = ordinaryLane(path);
    if (!owner) return [`protected: ${path}`];
    return owner === lane ? [] : [`belongs to lane ${owner}, not ${lane}: ${path}`];
  });
}

/** Reads `git diff --raw -z`: a header with the new mode (000000 when deleted), then the path. */
export function changedFiles(raw) {
  const parts = raw.split("\0").filter(Boolean);
  return parts.flatMap((part, i) => (i % 2 === 0 ? [{ mode: part.split(" ")[1], path: parts[i + 1] }] : []));
}

function git(...args) {
  const run = spawnSync("git", args, { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr?.trim() || run.error?.message || run.signal}`);
  return run.stdout;
}

function main(args) {
  git("fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main");
  // Without rename detection a moved file counts at its old path and its new one.
  const files = changedFiles(git("diff", "--raw", "--no-renames", "--no-relative", "--ignore-submodules=none", "-z", "refs/remotes/origin/main...HEAD"));
  const found = refusals(files, git("rev-parse", "--abbrev-ref", "HEAD").trim());
  if (found.length > 0) {
    console.error(`Not landing. The local lead reviews and lands this change.\n${found.map((line) => `  ${line}`).join("\n")}`);
    return 1;
  }
  console.log(`Ordinary paths: ${files.length} file(s).`);
  const run = spawnSync("land", args, { stdio: "inherit" });
  if (run.error) throw new Error(`could not run land: ${run.error.message}`);
  return run.status ?? 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
