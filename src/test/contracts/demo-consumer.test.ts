// @vitest-environment node
// `pnpm demo:consumer` against a stand-in for the local app: what it sends, in which order, and what it does when it is run
// again. The last block checks the demo.ts of every lane. The commands themselves are checked by the app, when they are sent.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEMO_LANES, OPEN_FOR_DEMO, demoEmail, demoKey, demoPasswords, demoSteps, runDemo } from "../../../scripts/local/demo-consumer";
import { collectionRequestSchema } from "../../domains/pilot/collection/contract";
import { createAccountSchema, memberCommandSchema } from "../../domains/pilot/people/port";
import { DEMO_PEOPLE, type DemoPerson, type DemoStep } from "../../lib/pilot/demo";

const PEOPLE = Object.keys(DEMO_PEOPLE) as DemoPerson[];
type Sent = { path: string; cookie: string; body: Record<string, unknown> };

/** Accounts, sessions and stored keys, as far as the command can tell. */
function makeApp({ limitedOnce = false, unjoined = [] as string[], slowAccounts = 0 } = {}) {
  const accounts = new Map<string, string>();
  const inTheMaking = new Map<string, number>();
  const keys = new Set<string>();
  const sent: Sent[] = [];
  let limited = limitedOnce;
  const json = (body: object, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });
  const app = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname === "/") return new Response();
    const headers = new Headers(init?.headers);
    expect([url.origin, headers.get("origin"), init?.redirect]).toEqual(["http://127.0.0.1:3140", "http://127.0.0.1:3140", "error"]);
    const cookie = headers.get("cookie") ?? "";
    const who = /session=([^;]+)/.exec(cookie)?.[1];
    if (init?.method === "GET") {
      if (url.search === "?view=recovery-access") {
        return json({ actorUserId: demoKey(`account ${who}`), scope: { tenantId: demoKey(`tenant ${who}`), actorId: demoKey(`actor ${who}`) } });
      }
      return json(unjoined.includes(who!) ? { state: "not_joined", accountId: `account of ${who}` }
        : { state: "joined", accountId: `account of ${who}`, tenantId: `tenant of ${who}`, profile: { memberId: `member ${who}` } });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (limited) { limited = false; return json({}, 429, { "Retry-After": "7" }); }
    sent.push({ path: url.pathname, cookie, body });
    if (url.pathname === "/api/pilot/session") {
      const wait = inTheMaking.get(String(body.email)) ?? 0;
      inTheMaking.set(String(body.email), wait - 1);
      if (wait > 0 || accounts.get(String(body.email)) !== body.password) return json({}, 401);
      return json({ authenticated: true }, 200, { "Set-Cookie": `session=${String(body.email).slice(5, 9)}; Path=/; HttpOnly` });
    }
    if (body.kind === "create_account") {
      expect(createAccountSchema.safeParse(body).success).toBe(true);
      if (!accounts.has(String(body.email))) {
        accounts.set(String(body.email), String(body.password));
        inTheMaking.set(String(body.email), slowAccounts);
      }
      return json({ kind: "create_account" });
    }
    if (body.kind === "join") unjoined.splice(unjoined.indexOf(who!), 1);
    const replayed = keys.has(String(body.operationKey));
    keys.add(String(body.operationKey));
    const { go } = (body.command ?? body) as { go?: string };
    if (go === "refuse") return json({ code: "WINES_FULL", message: "No room." }, 409);
    if (go === "changed") return json({ code: "operation_rejected", message: "Review this operation against its original details." }, 409);
    if (go === "conflict") return json({ code: "WINES_KEY_CONFLICT", message: "Reload the page and try again." }, 409);
    if (go === "not ready") return json({ code: "not_ready", message: "This part of Terroir is not ready yet." }, 503);
    if (go === "break off") return new Response('{"replayed":', { status: 200 });
    if (go === "drop") throw new TypeError("fetch failed", { cause: new Error("other side closed") });
    return json(url.pathname.endsWith("/collection") ? { receipt: { replayed } } : { replayed, at: url.pathname });
  };
  const log: string[] = [];
  const slept: number[] = [];
  const asked: string[] = [];
  const sql = (text: string) => { asked.push(text); return asked.length > 1 ? "\n" : "post, wine_page\n"; };
  return { accounts, sent, log, slept, asked, outside: { fetch: app as typeof fetch, folders: () => [process.cwd()] as (string | null)[], sql, sleep: async (ms: number) => { slept.push(ms); }, log: (line: string) => { log.push(line); } } };
}

const passwords = Object.fromEntries(PEOPLE.map((person) => [person, `long enough for ${person}`])) as Record<DemoPerson, string>;
const step = (name: string, by: DemoPerson, command: DemoStep["command"]): DemoStep => ({ name, by, command });
const commandsOf = (sent: Sent[]) => sent.filter(({ path, body }) => path !== "/api/pilot/session" && body.kind !== "create_account");

describe("pnpm demo:consumer", () => {
  it("makes the four members, then sends each step as its own person, in the shape of the lane's route", async () => {
    const app = makeApp();
    await runDemo([
      { lane: "people", steps: [step("follow_joss", "mira", ({ memberId }) => ({ kind: "follow", memberId: memberId("joss") }))] },
      { lane: "wines", steps: [step("hill_red", "joss", ({ answerTo }) => ({ kind: "add", after: answerTo("people/follow_joss") }))] },
    ], passwords, app.outside);
    expect([...app.accounts]).toEqual(PEOPLE.map((person) => [demoEmail(person), passwords[person]]));
    expect(commandsOf(app.sent)).toEqual([
      { path: "/api/pilot/people", cookie: "session=mira", body: { version: 1, accountId: "account of mira", operationKey: demoKey("people/follow_joss"), kind: "follow", memberId: "member joss" } },
      { path: "/api/pilot/wines", cookie: "session=joss", body: {
        version: 1, accountId: "account of joss", operationKey: demoKey("wines/hill_red"), command: { kind: "add", after: { replayed: false, at: "/api/pilot/people" } },
      } },
    ]);
    expect(app.log).toEqual(["4 members have joined.", "Switched on in this database: post, wine_page.", "people: 1 step(s).", "wines: 1 step(s)."]);
    expect(app.asked).toEqual([OPEN_FOR_DEMO]);
  });

  it("puts around a command what Storage and the older collection route want there", async () => {
    const app = makeApp();
    const place = { version: 1, kind: "location", name: "House cellar", parentLocationId: null, locationKind: "personal_cellar" };
    const lanes = [
      { lane: "collection", steps: [step("house", "mira", () => place)] },
      { lane: "storage", steps: [step("rack", "mira", ({ tenantId }) => ({ kind: "add", at: tenantId("joss") }))] },
    ];
    await runDemo(lanes, passwords, app.outside);
    const [house, rack] = commandsOf(app.sent);
    expect(collectionRequestSchema.parse(house.body)).toEqual({
      version: 1, actorUserId: demoKey("account mira"), scope: { tenantId: demoKey("tenant mira"), actorId: demoKey("actor mira") }, operationKey: demoKey("collection/house"), command: place,
    });
    expect(rack.body).toEqual({ version: 1, accountId: "account of mira", tenantId: "tenant of mira", operationKey: demoKey("storage/rack"), command: { kind: "add", at: "tenant of joss" } });
    await runDemo(lanes, passwords, app.outside);
    expect(app.log.slice(-2)).toEqual(["collection: 1 step(s), 1 of them done before.", "storage: 1 step(s), 1 of them done before."]);
  });

  it("makes nobody and sends the same keys when it is run again", async () => {
    const app = makeApp();
    const lanes = [{ lane: "wines", steps: [step("hill_red", "ines", () => ({ kind: "add" }))] }];
    await runDemo(lanes, passwords, app.outside);
    const before = app.sent.length;
    await runDemo(lanes, passwords, app.outside);
    const again = app.sent.slice(before);
    expect(again.filter(({ body }) => body.kind === "create_account")).toEqual([]);
    expect(commandsOf(again)).toEqual(commandsOf(app.sent.slice(0, before)));
    expect(app.log.at(-1)).toBe("wines: 1 step(s), 1 of them done before.");
  });

  it("finishes joining for someone whose account was made without it", async () => {
    const app = makeApp({ unjoined: ["otto"] });
    await runDemo([], passwords, app.outside);
    const [join, ...others] = commandsOf(app.sent);
    expect(others).toEqual([]);
    expect(join.cookie).toBe("session=otto");
    expect(memberCommandSchema.safeParse({ ...join.body, accountId: demoKey("any id") }).success).toBe(true);
  });

  it("waits as long as the app asks, when it has tried too often", async () => {
    const app = makeApp({ limitedOnce: true });
    await runDemo([], passwords, app.outside);
    expect(app.slept).toEqual([7000]);
  });

  it("tries to sign in again while a new account is still in the making", async () => {
    const app = makeApp({ slowAccounts: 1 });
    await runDemo([], passwords, app.outside);
    expect(app.slept).toEqual(PEOPLE.map(() => 2000));
    expect(app.log[0]).toBe("4 members have joined.");
  });

  it("leaves out a lane from the first step that its route doesn't take yet, and goes on with the next", async () => {
    const app = makeApp();
    const lane = (name: string, ...steps: DemoStep[]) => ({ lane: name, steps });
    await runDemo([lane("wines", step("a", "mira", () => ({})), step("b", "mira", () => ({ go: "not ready" })), step("c", "mira", () => ({}))), lane("feed", step("a", "joss", () => ({})))], passwords, app.outside);
    expect(commandsOf(app.sent).map(({ path, body }) => [path, body.operationKey])).toEqual([
      ["/api/pilot/wines", demoKey("wines/a")], ["/api/pilot/wines", demoKey("wines/b")], ["/api/pilot/feed", demoKey("feed/a")],
    ]);
    expect(app.log.slice(-3)).toEqual(["wines: b is left out, and what follows it in this lane: its route doesn't take it yet.", "wines: 1 step(s).", "feed: 1 step(s)."]);
  });

  it("leaves out what uses a step that was left out, and goes on with the rest", async () => {
    const app = makeApp();
    const use = (name: string, of: `${string}/${string}`) => step(name, "mira", ({ answerTo }) => ({ of: answerTo(of) }));
    await runDemo([
      { lane: "wines", steps: [step("a", "mira", () => ({ go: "not ready" })), step("b", "mira", () => ({}))] },
      { lane: "feed", steps: [step("a", "joss", () => ({})), use("b", "wines/a"), step("c", "joss", () => ({}))] },
      { lane: "story", steps: [use("a", "feed/c")] },
      { lane: "safety", steps: [use("a", "feed/a")] },
    ], passwords, app.outside);
    expect(commandsOf(app.sent).map(({ body }) => body.operationKey)).toEqual(["wines/a", "feed/a", "safety/a"].map(demoKey));
    expect(app.log.filter((line) => line.includes("left out"))).toEqual([
      "wines: a is left out, and what follows it in this lane: its route doesn't take it yet.",
      "feed: b is left out, and what follows it in this lane: it uses wines/a, which was left out.",
      "story: a is left out, and what follows it in this lane: it uses feed/c, which was left out.",
    ]);
  });

  it("stops when a step fails, and says which one and why", async () => {
    const run = (...steps: DemoStep[]) => runDemo([{ lane: "wines", steps }], passwords, makeApp().outside);
    const fine = step("a", "mira", () => ({}));
    const failing = (go: string) => run(step("b", "mira", () => ({ go })), fine);
    await expect(failing("refuse")).rejects.toThrow("wines/b by mira: the app answered 409 WINES_FULL. No room.");
    for (const go of ["conflict", "changed"]) {
      await expect(failing(go)).rejects.toThrow(/^wines\/b by mira: .* give it a new name, or empty the database with: pnpm db:bootstrap --recreate$/);
    }
    await expect(failing("break off")).rejects.toThrow("wines/b by mira: the app's answer broke off. Run it again to know if this was done.");
    await expect(failing("drop")).rejects.toThrow("wines/b by mira: fetch failed: other side closed");
    await expect(run(fine, fine)).rejects.toThrow("two steps are called wines/a");
    await expect(run(step("b", "mira", ({ answerTo }) => ({ x: answerTo("wines/a") })), fine)).rejects.toThrow("wines/b by mira: no step wines/a has run yet");
  });

  it("says what to do when the database holds the members with other passwords", async () => {
    const app = makeApp();
    app.accounts.set(demoEmail("mira"), "from another file");
    await expect(runDemo([], passwords, app.outside)).rejects.toThrow(/^mira could not join: .*another password: empty the database with: pnpm db:bootstrap --recreate$/);
  });

  it("sends nothing to an app that is not this checkout's, or that doesn't answer", async () => {
    const app = makeApp();
    const run = (outside: object) => runDemo([], passwords, { ...app.outside, ...outside });
    for (const folders of [[], [null], ["/another/checkout"], [process.cwd(), "/another/checkout"]]) {
      await expect(run({ folders: () => folders })).rejects.toThrow(/^REFUSING: .* was not started from this checkout/);
    }
    const refused = Object.assign(new AggregateError([]), { code: "ECONNREFUSED" });
    await expect(run({ fetch: async () => { throw new TypeError("fetch failed", { cause: refused }); } }))
      .rejects.toThrow("The local app doesn't answer (fetch failed: ECONNREFUSED). Start it in another terminal with: bash scripts/local/dev-local.sh");
    expect([app.sent, app.asked]).toEqual([[], []]);
  });
});

describe("the files", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "demo-consumer-")); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps the passwords in one private file, and uses them again", () => {
    const { path, passwords: made } = demoPasswords(root);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(new Set(Object.values(made)).size).toBe(PEOPLE.length);
    expect(demoPasswords(root).passwords).toEqual(made);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), people: [] }));
    expect(() => demoPasswords(root)).toThrow(/is damaged, or another version/);
    writeFileSync(path, '{"people":[{"password": SECRET}]}');
    expect(() => demoPasswords(root)).toThrow(/^REFUSING: (?!.*SECR).* is damaged, or another version/);
    expect(() => demoPasswords("relative")).toThrow(/absolute/);
  });

  it("reads each lane's demo.ts in the order of DEMO_LANES, and refuses a lane that has no place in it", async () => {
    const add = (lane: string) => {
      mkdirSync(join(root, "src/domains/pilot", lane), { recursive: true });
      writeFileSync(join(root, "src/domains/pilot", lane, "demo.ts"), `export const demo = [{ name: "${lane}" }];`);
    };
    add("feed"); add("wines");
    expect((await demoSteps(root)).map(({ lane, steps }) => [lane, steps[0].name])).toEqual([["wines", "wines"], ["feed", "feed"]]);
    add("elsewhere");
    await expect(demoSteps(root)).rejects.toThrow(/does not say when these run: elsewhere/);
  });
});

describe("the demo of every lane in this checkout", () => {
  it.each([
    ["collection", "wines"], ["collection", "storage"], ["collection", "bottles"], ["storage", "bottles"], ["wines", "producers"], ["wines", "reviews"],
    ["wines", "feed"], ["wines", "market"], ["wines", "inbox"], ["media", "feed"], ["bottles", "market"], ["market", "inbox"], ["producers", "feed"], ["producers", "learn"], ["reviews", "story"], ["feed", "story"], ["story", "learn"],
  ])("runs %s before %s, which uses its things", (first, second) => {
    expect(DEMO_LANES).toContain(first);
    expect(DEMO_LANES.indexOf(second)).toBeGreaterThan(DEMO_LANES.indexOf(first));
  });

  it("runs people first, because every other lane can name them", () => expect(DEMO_LANES[0]).toBe("people"));

  it("runs safety last, because it can report what every other lane made", () => expect(DEMO_LANES.at(-1)).toBe("safety"));

  it("has a place in the order, known people and names that are used once", async () => {
    expect(new Set(DEMO_LANES).size).toBe(DEMO_LANES.length);
    for (const { lane, steps } of await demoSteps()) {
      expect(steps.filter(({ by, name }) => !(by in DEMO_PEOPLE) || !/^[a-z0-9_]+$/.test(name)), lane).toEqual([]);
      expect(new Set(steps.map(({ name }) => name)).size, lane).toBe(steps.length);
    }
  });
});
