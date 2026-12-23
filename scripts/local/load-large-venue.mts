// A repeatable large-venue load for the local stack (docs/evals/assistant-evals.md,
// "Large venue load"). It makes one large and one small made-up business, times the
// small one's stock, sales, receipts and assistant while the large one is driven, looks
// for any row of one in the other's answers, and then blocks both sign-ins.
//
//   bash scripts/local/candidate-env.sh node --import tsx scripts/local/load-large-venue.mts \
//     run [--size full|trial] [--workers 4] [--rounds 30] [--out report.json] [--record limits.json | --compare limits.json]
//   bash scripts/local/candidate-env.sh node --import tsx scripts/local/load-large-venue.mts cleanup
//
// Local only: it takes the stack lock and makes the checks of a live suite before the
// first request, and refuses any other target. No provider is called. Everything is
// written by a signed-in person through the product's own functions.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addWines, createRestaurant } from "../../src/adapters/pilot/setup/onboarding";
import { assertFirstLoad, cleanUp, cleanupLine, loadEmail, type Account } from "../../src/test/agent-evals/load-accounts";
import { sameFile } from "../../src/test/agent-evals/assistant-evals-args";
import { drive } from "../../src/test/agent-evals/load-drive";
import { fingerprint, probeOtherTenant } from "../../src/test/agent-evals/load-isolation";
import { MARKERS, SIZES, businessName, wineLines, type Listed, type Scope, type SizeName, type TenantName } from "../../src/test/agent-evals/load-plan";
import { readOnlyClient, screenReceiptRead, tenantReads } from "../../src/test/agent-evals/load-reads";
import { readTenantIds, seedTenant } from "../../src/test/agent-evals/load-seed";
import { parseThresholds, problemsOf, reportLines, thresholdsFrom, type LoadReport } from "../../src/test/agent-evals/load-stats";
import { guardedOps, type GuardedOps } from "../../src/test/fixtures/pilot-fresh-guarded";
import { acquireStackLock } from "../db/lock.mjs";

import { REPO_ROOT, assertCandidateApiUrl, assertCandidateConfig, assertCandidateDbUrl, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { checkOwnedStack, verifyLiveTarget } from "./live-stack.mjs";
import { e2eEnvironment } from "./verify-phase.mjs";

const TENANTS: readonly TenantName[] = ["large", "small"];
const USAGE = "usage: load-large-venue.mts run [--size full|trial] [--workers 1-16] [--rounds 5-500] [--out file] [--record file | --compare file] | cleanup";

export type LoadArgs = { action: "cleanup" } | { action: "run"; size: SizeName; workers: number; rounds: number; out: string; record: string | null; compare: string | null };

function whole(text: string, min: number, max: number): number {
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < min || value > max) throw new Error(USAGE);
  return value;
}

export function parseLoadArgs(argv: readonly string[]): LoadArgs {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: {
      size: { type: "string" }, workers: { type: "string" }, rounds: { type: "string" }, out: { type: "string" }, record: { type: "string" }, compare: { type: "string" },
    } });
  } catch { throw new Error(USAGE); }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new Error(USAGE);
  if (positionals[0] === "cleanup" && Object.keys(values).length === 0) return { action: "cleanup" };
  const size = values.size ?? "full";
  if (positionals[0] !== "run" || (size !== "full" && size !== "trial") || (values.record !== undefined && values.compare !== undefined)) throw new Error(USAGE);
  if (values.record !== undefined && size !== "full") throw new Error("only a full-size run is recorded as thresholds");
  const out = values.out ?? "test-results/load-large-venue.json", limits = values.record ?? values.compare;
  if (limits !== undefined && sameFile(out, limits)) throw new Error(`the report and the limits cannot be the same file: ${out}`);
  return {
    action: "run", size, workers: whole(values.workers ?? "4", 1, 16), rounds: whole(values.rounds ?? "30", 5, 500),
    out, record: values.record ?? null, compare: values.compare ?? null,
  };
}

/** Limits are never overwritten. Asked before the long run, so a name already taken costs nothing. */
export function assertNewFile(path: string): void {
  if (existsSync(resolve(path))) throw new Error(`${path} is already there: limits are never overwritten, so name a new file for --record`);
}

/** The exact local API and database, or a refusal: checked again right before anything is written. */
export function assertLoadTarget(env: Record<string, string | undefined>): void {
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "FRESH_CANDIDATE_API_URL"]) assertCandidateApiUrl(env[name] ?? "");
  assertCandidateDbUrl(env.FRESH_CANDIDATE_DB_URL ?? "");
}

type Person = { client: SupabaseClient; userId: string; scope: Scope; listed: Listed[]; email: string; password: string };

async function signIn(ops: GuardedOps, email: string, password: string) {
  const client = ops.anon();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user || !data.session) throw ops.takeRefusal() ?? new Error("a load account could not sign in");
  return { client, userId: data.user.id, session: data.session };
}

/** Makes the account, and as that person the business, its venue and its wine list. */
async function openBusiness(ops: GuardedOps, run: string, tenant: TenantName, wines: number): Promise<Person> {
  const email = loadEmail(run, tenant), password = randomBytes(24).toString("base64url");
  const { client, userId } = await ops.withWitness(async () => {
    const { error } = await ops.admin().createUser({ email, password, email_confirm: true });
    if (error) throw ops.takeRefusal() ?? new Error(`the ${tenant} load account was not made`);
    return signIn(ops, email, password);
  });
  const name = businessName(tenant, run);
  const made = await createRestaurant(client, { requestKey: randomUUID(), businessName: name, venueName: `${MARKERS[tenant]} Room`, places: ["Cellar"] });
  const added = await addWines(client, { requestKey: randomUUID(), businessId: made.businessId, venueId: made.venueId, wines: wineLines(tenant, wines) });
  const { data, error } = await client.from("scope_grants").select("actor_id").eq("tenant_id", made.businessId).is("revoked_at", null).limit(1);
  const actorId = (data as { actor_id?: unknown }[] | null)?.[0]?.actor_id;
  if (error || typeof actorId !== "string") throw new Error(`the ${tenant} load account has no access to its business`);
  // In the order they were asked for: the first is the wine the questions name.
  const listed = [...added.wines].sort((a, b) => a.line - b.line).map(({ packageId, approvalId }) => ({ packageId, approvalId }));
  return { client, userId, email, password, listed, scope: { actorId, tenantId: made.businessId, venueId: made.venueId } };
}

async function measure(ops: GuardedOps, args: Extract<LoadArgs, { action: "run" }>): Promise<LoadReport> {
  const run = randomBytes(6).toString("hex"), log = (line: string) => console.log(`load: ${line}`);
  log(`run ${run}. If it is stopped, block its sign-ins with the cleanup action.`);
  const people = {} as Record<TenantName, Person>;
  const seeded = {} as LoadReport["seeded"];
  for (const tenant of TENANTS) {
    const size = SIZES[args.size][tenant];
    const person = people[tenant] = await openBusiness(ops, run, tenant, size.wines);
    seeded[tenant] = seedTenant({ db: ops, run, tenant, size, userId: person.userId, scope: person.scope, listed: person.listed, log });
  }
  const prints = Object.fromEntries(TENANTS.map((tenant) => [tenant, fingerprint(readTenantIds(ops, people[tenant].scope), MARKERS[tenant])])) as Record<TenantName, ReturnType<typeof fingerprint>>;
  // Seeding can outlast a session, so each person signs in again; from here on their client can only read.
  const reader = async (tenant: TenantName) => {
    const { session } = await signIn(ops, people[tenant].email, people[tenant].password);
    return readOnlyClient(ops.runtime.apiUrl, ops.runtime.publishableKey, session);
  };
  const clients = { large: await reader("large"), small: await reader("small") };
  // Before the long timing, so a table that cannot be asked stops the run early.
  const ids = { large: people.large.scope.tenantId, small: people.small.scope.tenantId };
  const direct = [await probeOtherTenant(clients.small, ids.small, ids.large), await probeOtherTenant(clients.large, ids.large, ids.small)];
  const reads = (tenant: TenantName) => tenantReads(clients[tenant], tenant, people[tenant].userId, people[tenant].scope, SIZES[args.size][tenant]);
  log(`timing ${args.rounds} rounds, then again with ${args.workers} people at the large business`);
  const { answersChecked, largeUnderLoad, found, unchecked, ...times } = await drive({
    small: { ...reads("small"), other: prints.large }, large: { ...reads("large"), other: prints.small }, workers: args.workers, rounds: args.rounds,
  });
  return {
    version: 1, size: args.size, workers: args.workers, rounds: args.rounds, seeded, receiptRead: screenReceiptRead().name, ...times,
    crossTenant: { answersChecked, largeUnderLoad, unchecked, probes: direct.reduce((sum, item) => sum + item.probes, 0), found: [...found, ...direct.flatMap((item) => item.found)] },
  };
}

/** Blocks the sign-ins under one Auth witness. */
const blockWith = (ops: GuardedOps) => (accounts: readonly Account[]) => ops.withWitness(async () => {
  for (const account of accounts) {
    const { error } = await ops.admin().updateUserById(account.id, { ban_duration: "876000h" });
    if (error) throw ops.takeRefusal() ?? new Error("a load sign-in was not blocked");
  }
});

/** Runs `work`, then always the cleanup. A cleanup that fails never hides why the work failed. */
export async function thenCleanUp<T>(work: () => Promise<T>, clean: () => Promise<void>): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await clean().catch((failure: Error) => { console.error(`cleanup failed too: ${failure.message}. Run the cleanup action.`); });
    throw error;
  }
  await clean();
  return result;
}

function save(path: string, value: unknown, flag: "w" | "wx" = "w"): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(resolve(path), `${JSON.stringify(value, null, 2)}\n`, { flag });
}

async function withStack<T>(command: string, work: (ops: GuardedOps) => Promise<T>): Promise<T> {
  const release = acquireStackLock({ command, worktree: REPO_ROOT });
  try {
    const owned = checkOwnedStack() as ReturnType<typeof checkOwnedStack> & Parameters<typeof verifyLiveTarget>[0];
    const { marker } = verifyLiveTarget(owned, {});
    // The marker is bound to the process that holds the lock, which is this one.
    Object.assign(process.env, e2eEnvironment(owned.status, process.env, marker));
    assertLoadTarget(process.env);
    return await work(guardedOps({}));
  } finally {
    release();
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const args = parseLoadArgs(argv);
  if (args.action === "cleanup") {
    await withStack("load:large-venue cleanup", async (ops) => { console.log(cleanupLine(await cleanUp(ops, blockWith(ops)))); });
    return 0;
  }
  // Read before the long run, so a wrong file is refused at once.
  const thresholds = args.compare === null ? null : parseThresholds(readFileSync(resolve(args.compare), "utf8"));
  if (args.record !== null) assertNewFile(args.record);
  const report = await withStack("load:large-venue run", (ops) => thenCleanUp(
    async () => {
      if (args.record !== null) assertFirstLoad(ops);
      const measured = await measure(ops, args);
      // Saved before the cleanup, so a cleanup that fails never loses the timings.
      save(args.out, measured);
      return measured;
    },
    async () => { console.log(cleanupLine(await cleanUp(ops, blockWith(ops)))); },
  ));
  for (const line of reportLines(report)) console.log(line);
  const problems = problemsOf(report, thresholds);
  for (const problem of problems) console.error(`PROBLEM ${problem}`);
  if (args.record !== null && problems.length === 0) save(args.record, thresholdsFrom(report, new Date()), "wx");
  const against = args.compare ? `compared with ${args.compare}` : args.record && problems.length === 0 ? `recorded in ${args.record}` : "no recorded thresholds were compared";
  console.log(`load ${problems.length === 0 ? "passed" : "FAILED"}: ${problems.length} problem(s), ${against}. Report: ${args.out}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
