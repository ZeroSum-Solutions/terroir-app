// `pnpm demo:consumer`: four invented members and what each lane's demo.ts has them do, on the local stack
// (src/lib/pilot/demo.ts says how a lane adds its part).
//
// Start the app first, with `bash scripts/local/dev-local.sh` and without the fakes: a fake would answer in the place of the
// database. The command checks the local stack, and that the app was started from this checkout. Then it is a client of that app: it joins, signs in and sends commands to 127.0.0.1:3140, as a browser would.
// What the app can't do is written to the database itself: every kind of content is switched on, and one member becomes
// a moderator.
//
// A second run sends the same operation keys, so it adds only what is new. Nothing here can be taken back one by one:
// `pnpm db:bootstrap --recreate` empties the local database, and everything else in it too.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { AGE_RULE, MEMBER_CONSENT } from "../../src/domains/pilot/people/port";
import { DEMO_PEOPLE, type DemoPerson, type DemoSoFar, type DemoStep } from "../../src/lib/pilot/demo";
import { acquireStackLock } from "../db/lock.mjs";
import { writeExclusive } from "./agent-viewer-files.mjs";
import { CANDIDATE, REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { checkOwnedStack, stackReaders } from "./live-stack.mjs";
import { portListeners, workingDirectory } from "./process-tree.mjs";

/** The order in which the lanes' steps run: a lane comes after those whose things it uses. Safety reports what the others made. */
export const DEMO_LANES = [
  "people", "media", "collection", "wines", "storage", "bottles", "producers", "reviews", "feed", "clubs", "market", "inbox", "learn", "story", "safety",
];
const KIND = "terroir-demo-consumer";
const WAIT_MAX_SECONDS = 90;
/** Long enough for the development server to compile a route first. */
const ANSWER_MAX_MS = 120_000;
/** A new account can still be in the making when the app answers (src/adapters/pilot/people/new-account.ts). */
const SIGN_IN_TRIES = 5, SIGN_IN_PAUSE_MS = 2000;
const ANEW = "empty the database with: pnpm db:bootstrap --recreate";
const START = "bash scripts/local/dev-local.sh";

/**
 * What only the database's owner can change. Content of every kind starts switched off, and the app can't make a moderator.
 * Answers with the kinds that were off.
 */
export const OPEN_FOR_DEMO = `
insert into public.moderator_grants(actor_id) select actor_id from public.member_profiles where handle = '${DEMO_PEOPLE.otto.handle}' and closed_at is null
 on conflict (actor_id) do update set granted_at = clock_timestamp(), revoked_at = null where moderator_grants.revoked_at is not null;
with opened as (update public.surface_switches set is_on = true, changed_at = clock_timestamp() where not is_on returning kind)
 select coalesce(string_agg(kind, ', ' order by kind), '') from opened;`;

type Passwords = Record<DemoPerson, string>;
type Outside = {
  fetch: typeof fetch; sql: (text: string) => string; sleep: (ms: number) => Promise<unknown>; log: (line: string) => void;
  /** The folder of each program that listens where the app should be. */
  folders: () => (string | null)[];
};
type Answer = { status: number; body?: Record<string, unknown> };
type Browser = { get: (path: string) => Promise<Answer>; post: (path: string, body: object) => Promise<Answer> };
type Member = Browser & { accountId: string; tenantId: string; memberId: string };

const people = Object.keys(DEMO_PEOPLE) as DemoPerson[];
export const demoEmail = (person: DemoPerson) => `demo-${person}@example.test`;

/** The same key for the same step in every run, in the form of a UUID. */
export function demoKey(step: string): string {
  const hex = createHash("sha256").update(`demo-consumer/${step}`).digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

/** The members' passwords: made once, kept in a private file, never printed. */
export function demoPasswords(home: string): { path: string; passwords: Passwords } {
  if (!isAbsolute(home)) throw new Error("REFUSING: HOME must be an absolute path for the file with the demo's sign-ins.");
  const path = resolve(home, ".cache/terroir-rebuild/demo-consumer.json");
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeExclusive(path, { kind: KIND, people: people.map((person) => ({ person, email: demoEmail(person), password: randomBytes(18).toString("base64url") })) });
  }
  let record: { kind?: unknown; people?: { person?: string; password?: unknown }[] } | null = null;
  try {
    record = JSON.parse(readFileSync(path, "utf8"));
  } catch { /* Refused below. The parser's own words can hold a piece of a password. */ }
  const passwords = Object.fromEntries(people.map((person) => [person, record?.people?.find?.((one) => one?.person === person)?.password])) as Passwords;
  if (record?.kind !== KIND || people.some((person) => typeof passwords[person] !== "string")) {
    throw new Error(`REFUSING: ${path} is damaged, or another version of pnpm demo:consumer wrote it. Remove it, then ${ANEW}`);
  }
  return { path, passwords };
}

/** Each lane's steps, in the order they run. */
export async function demoSteps(root = REPO_ROOT): Promise<{ lane: string; steps: DemoStep[] }[]> {
  const folder = join(root, "src/domains/pilot");
  const found = readdirSync(folder).filter((lane) => existsSync(join(folder, lane, "demo.ts")));
  const unknown = found.filter((lane) => !DEMO_LANES.includes(lane));
  if (unknown.length > 0) throw new Error(`DEMO_LANES in scripts/local/demo-consumer.ts does not say when these run: ${unknown.join(", ")}`);
  const lanes = [];
  for (const lane of DEMO_LANES.filter((name) => found.includes(name))) {
    const { demo } = await import(/* @vite-ignore */ pathToFileURL(join(folder, lane, "demo.ts")).href) as { demo: DemoStep[] };
    lanes.push({ lane, steps: demo });
  }
  return lanes;
}

/** One browser, as far as the app can tell: its own cookies, and requests from the app's own pages. */
function openBrowser({ fetch: send, sleep, log }: Outside): Browser {
  const cookies = new Map<string, string>();
  const ask = async (path: string, body?: object): Promise<Answer> => {
    for (let tries = 0; ; tries += 1) {
      const response = await send(`${CANDIDATE.app}${path}`, {
        method: body ? "POST" : "GET", redirect: "error", body: body && JSON.stringify(body), signal: AbortSignal.timeout(ANSWER_MAX_MS),
        headers: { origin: CANDIDATE.app, "content-type": "application/json", cookie: [...cookies].map((pair) => pair.join("=")).join("; ") },
      });
      for (const line of response.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
        if (name && value) cookies.set(name, value); else if (name) cookies.delete(name);
      }
      const wait = Number(response.headers.get("retry-after"));
      if (response.status !== 429 || !(wait > 0 && wait <= WAIT_MAX_SECONDS) || tries === 3) {
        return { status: response.status, body: await response.json().catch(() => undefined) as Answer["body"] };
      }
      log(`The app takes a few tries a minute. Waiting ${wait} seconds...`);
      await sleep(wait * 1000);
    }
  };
  return { get: (path: string) => ask(path), post: (path: string, body: object) => ask(path, body) };
}

/** An error's words and those of what caused it: `fetch failed` alone says nothing. */
const reason = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const words = error.message || String((error as { code?: unknown }).code ?? error.name);
  return error.cause ? `${words}: ${reason(error.cause)}` : words;
};

/** Does one thing, and says which one it was when it goes wrong. */
async function doing<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LeftOut) throw error;
    throw new Error(`${what}: ${reason(error)}`);
  }
}

function must({ status, body }: Answer): Record<string, unknown> {
  if (status === 200 && body) return body;
  if (status === 200) throw new Error("the app's answer broke off. Run it again to know if this was done.");
  const code = String(body?.code ?? "");
  // The collection route has one code for a key that was used for something else and for other refusals.
  const changed = /KEY_CONFLICT$|^operation_rejected$/.test(code) && `If this step was changed since it was first sent, give it a new name, or ${ANEW}`;
  throw new Error([`the app answered ${status}${code && ` ${code}`}.`, body?.message, changed].filter(Boolean).join(" "));
}

/** Signs a member in, and makes them first when they are new. */
async function member(person: DemoPerson, password: string, outside: Outside): Promise<Member> {
  const browser = openBrowser(outside);
  const { handle, displayName } = DEMO_PEOPLE[person];
  const details = {
    version: 1, handle, displayName, age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "US" }, consent: { agreed: true, version: MEMBER_CONSENT.version },
  };
  const signIn = () => browser.post("/api/pilot/session", { email: demoEmail(person), password });
  let signedIn = await signIn();
  if (signedIn.status === 401) {
    must(await browser.post("/api/pilot/people", { ...details, kind: "create_account", email: demoEmail(person), password }));
    for (let tries = 0; signedIn.status === 401 && tries < SIGN_IN_TRIES; tries += 1) {
      if (tries > 0) await outside.sleep(SIGN_IN_PAUSE_MS);
      signedIn = await signIn();
    }
  }
  if (signedIn.status === 401) throw new Error(`the app doesn't take this sign-in. Run it again in a minute. If that doesn't help, the account has another password: ${ANEW}`);
  must(signedIn);
  const read = async () => must(await browser.get("/api/pilot/people?view=me"));
  let me = await read();
  if (me.state !== "joined") {
    must(await browser.post("/api/pilot/people", { ...details, kind: "join", accountId: me.accountId, operationKey: demoKey(`people/join_${person}`) }));
    me = await read();
  }
  return { ...browser, accountId: String(me.accountId), tenantId: String(me.tenantId), memberId: (me.profile as { memberId: string }).memberId };
}

/** A command with the fields that its route wants around it. */
async function requestFor(lane: string, by: Member, operationKey: string, command: Record<string, unknown>): Promise<object> {
  const { accountId, tenantId } = by;
  if (lane === "people") return { version: 1, accountId, operationKey, ...command };
  if (lane === "storage") return { version: 1, accountId, tenantId, operationKey, command };
  if (lane !== "collection") return { version: 1, accountId, operationKey, command };
  const { actorUserId, scope } = must(await by.get("/api/pilot/collection?view=recovery-access"));
  return { version: 1, actorUserId, scope, operationKey, command };
}

/** The app must be this checkout's. Its launcher, dev-local.sh, lets it reach the local stack only. */
async function assertOwnApp({ fetch: ask, folders }: Outside): Promise<void> {
  await ask(CANDIDATE.app, { redirect: "manual", signal: AbortSignal.timeout(ANSWER_MAX_MS) }).catch((error: unknown) => {
    throw new Error(`The local app doesn't answer (${reason(error)}). Start it in another terminal with: ${START}`);
  });
  const found = folders();
  if (found.length === 0 || found.some((folder) => folder !== REPO_ROOT)) {
    throw new Error(`REFUSING: what answers on ${CANDIDATE.app} was not started from this checkout. Stop it, then: ${START}`);
  }
}

/** Why a step, and what follows it in its lane, is not sent this time. */
class LeftOut extends Error {}

export async function runDemo(lanes: { lane: string; steps: DemoStep[] }[], passwords: Passwords, outside: Outside): Promise<void> {
  await assertOwnApp(outside);
  const members = {} as Record<DemoPerson, Member>;
  for (const person of people) members[person] = await doing(`${person} could not join`, () => member(person, passwords[person], outside));
  outside.log(`${people.length} members have joined.`);
  const opened = outside.sql(OPEN_FOR_DEMO).trim();
  if (opened) outside.log(`Switched on in this database: ${opened}.`);
  const answers = new Map<string, unknown>();
  const leftOut = new Set<string>();
  const soFar: DemoSoFar = {
    memberId: (person) => members[person].memberId,
    tenantId: (person) => members[person].tenantId,
    answerTo: (step) => {
      if (leftOut.has(step)) throw new LeftOut(`it uses ${step}, which was left out`);
      if (!answers.has(step)) throw new Error(`no step ${step} has run yet`);
      return answers.get(step);
    },
  };
  for (const { lane, steps } of lanes) {
    let done = 0, before = 0;
    for (const [at, { name, by, command }] of steps.entries()) {
      const step = `${lane}/${name}`;
      if (answers.has(step)) throw new Error(`two steps are called ${step}`);
      const answer = await doing(`${step} by ${by}`, async () => {
        const got = await members[by].post(`/api/pilot/${lane}`, await requestFor(lane, members[by], demoKey(step), command(soFar)));
        if (got.status === 503 && got.body?.code === "not_ready") throw new LeftOut("its route doesn't take it yet");
        return must(got);
      }).catch((error: unknown) => {
        if (error instanceof LeftOut) return error;
        throw error;
      });
      if (answer instanceof LeftOut) {
        for (const { name: later } of steps.slice(at)) leftOut.add(`${lane}/${later}`);
        outside.log(`${lane}: ${name} is left out, and what follows it in this lane: ${answer.message}.`);
        break;
      }
      answers.set(step, answer);
      done += 1;
      if ((lane === "collection" ? answer.receipt as Answer["body"] : answer)?.replayed === true) before += 1;
    }
    outside.log(`${lane}: ${done} step(s)${before > 0 ? `, ${before} of them done before` : ""}.`);
  }
}

async function main(): Promise<void> {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  if (process.argv.length !== 2) throw new Error("usage: pnpm demo:consumer");
  // A browser run has its own app on the same port. The lock keeps the two apart.
  const release = acquireStackLock({ command: "demo:consumer", worktree: REPO_ROOT });
  try {
    const owned = checkOwnedStack() as unknown as Parameters<typeof stackReaders>[0];
    const lanes = await demoSteps();
    const { path, passwords } = demoPasswords(process.env.HOME ?? "");
    await runDemo(lanes, passwords, {
      fetch, sql: stackReaders(owned).sql, sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }), log: console.log,
      folders: () => portListeners(Number(new URL(CANDIDATE.app).port)).map(workingDirectory),
    });
    console.log(`Done. The sign-ins are in ${path}`);
  } finally {
    release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
