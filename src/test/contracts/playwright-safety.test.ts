// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import ts from "typescript";
import { afterEach, describe, expect, test, vi } from "vitest";

import NoSkippedTestsReporter from "../../../e2e/no-skips-reporter";
import { BROWSER_SPECS } from "../../../scripts/local/browser-run.mjs";
import { codeOnly } from "./server-key-scan";

const repoRoot = path.resolve(__dirname, "../../..");

describe("Playwright safety contract", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  test("candidate config defaults to its guarded app and rejects old external targets", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", undefined);
    const { default: config } = await import("../../../playwright.config");
    expect(config.use?.baseURL).toBe("http://127.0.0.1:3140");
    for (const url of ["http://127.0.0.1:3000", "https://foreign.example", "http://user:secret@127.0.0.1:3140"]) {
      vi.resetModules();
      vi.stubEnv("PLAYWRIGHT_BASE_URL", url);
      await expect(import("../../../playwright.config")).rejects.toThrow(/Candidate Playwright/);
    }
  });

  test("hosted real-auth is disabled and mailbox overrides remain candidate-only", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "1");
    vi.stubEnv("AUTH_E2E_BASE_URL", "http://127.0.0.1:3000");
    await expect(import("../../../playwright.config")).rejects.toThrow(/Candidate Playwright/);
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    for (const key of ["E2E_MAILBOX_URL", "AUTH_E2E_MAILBOX_URL"]) {
      vi.resetModules();
      vi.stubEnv(key, "http://127.0.0.1:57324");
      await expect(import("../../../playwright.config")).rejects.toThrow(/candidate mailbox/);
      vi.stubEnv(key, undefined);
    }
  });

  test("workers refuse ambient legacy database, provider, proxy and lane fakes variables", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    for (const [key, value] of [["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:57321"], ["OPENROUTER_API_KEY", "synthetic"], ["SENTRY_DSN", "synthetic"], ["HTTP_PROXY", "http://foreign.invalid"], ["TERROIR_PILOT_FAKES", "on"]]) {
      vi.resetModules();
      vi.stubEnv(key, value);
      await expect(import("../../../playwright.config")).rejects.toThrow(/candidate/i);
      vi.stubEnv(key, undefined);
    }
  });

  test("even an exact candidate override starts its own guarded server", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", "http://127.0.0.1:3140");
    const { default: config } = await import("../../../playwright.config");
    expect(config.webServer).toMatchObject({ port: 3140, reuseExistingServer: false, command: "scripts/local/dev-local.sh" });
  });

  test("runs exactly the specs verify:phase admits, in a browser that reaches only the app", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    const { default: config } = await import("../../../playwright.config");
    expect(config.testDir).toBe("./e2e");
    expect((config.testMatch as string[]).map((name) => `e2e/${name}`).sort()).toEqual([...BROWSER_SPECS].sort());
    expect(config.projects).toBeUndefined();
    // A leftover test.only fails the run instead of dropping the other tests from the report.
    expect(config.forbidOnly).toBe(true);
    expect(config.use?.browserName).toBe("chromium");
    // Everything but the app goes to a proxy port where nothing listens; <-loopback> takes away
    // Chromium's own exception for loopback addresses, so the stack's ports are refused as well.
    expect(config.use?.launchOptions).toEqual({
      args: ["--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>;127.0.0.1:3140"],
    });
  });

  test("the admitted specs address the app by path only: no other host, browser or request client", () => {
    // Requests a spec makes from Node (page.request) do not pass through the browser's proxy flags.
    // A second session is opened in one place, with no options: options could name another proxy, and so another address.
    const session = "await browser.newContext();";
    for (const file of [...BROWSER_SPECS, "e2e/sign-in.ts", "e2e/a11y.ts", "e2e/sound-page.ts", "e2e/two-people.ts", "e2e/newcomer.ts", "e2e/moderator.ts", "e2e/wine-owners.ts", "e2e/open-feed.ts", "e2e/open-market.ts", "e2e/open-inbox.ts", "e2e/readers.ts", "e2e/open-learn.ts", "e2e/open-clubs.ts", "e2e/restaurants.ts", "e2e/story-entries.ts"]) {
      const written = codeOnly(file, readFileSync(path.join(repoRoot, file), "utf8"));
      const code = file === "e2e/two-people.ts" ? written.replace(session, "") : written;
      expect(written.includes(session), file).toBe(file === "e2e/two-people.ts");
      expect(code, file).not.toMatch(/https?:\/\/\w|newContext|browser\.newPage|\.launch\(|chromium|firefox|webkit|baseURL|proxy|launchOptions|connectOptions|supabase-js|node:(?!crypto")/);
      expect(code, file).not.toMatch(/\b(?:goto|request\.\w+)\(\s*["'`](?!\/(?!\/))/);
    }
  });

  /** Whether an address is one path of the app, in one piece: a second slash, a backslash or a space after the first one leads to another host. */
  const isOwnPath = (address: ts.Expression) => (ts.isTemplateExpression(address) ? /^\/[^/\\\s]/.test(address.head.text) : ts.isStringLiteralLike(address) && /^\/(?![/\\\s])/.test(address.text));

  /** The names that a spec imports, and its code without what it only says: titles, texts and patterns are emptied, and an address keeps its first slash, unless what is put in next could make it two. */
  const namesAndCode = (text: string) => {
    const written = codeOnly("spec.ts", text);
    const names: string[] = [], said: [start: number, end: number, left: string][] = [];
    const visit = (node: ts.Node): void => {
      const { parent } = node;
      // A name that is put together can't be read here, so it is refused as it is written.
      if (ts.isCallExpression(node) && /^(import|require)$/.test(node.expression.getText())) names.push(...node.arguments.slice(0, 1).filter((name) => !ts.isStringLiteralLike(name)).map((name) => name.getText()));
      // Under another name it would load anything unseen.
      if (ts.isIdentifier(node) && node.text === "require" && !(ts.isCallExpression(parent) && parent.expression === node)) names.push(parent.getText());
      if (ts.isCallExpression(node) && /(?:\bgoto|\brequest\s*\??\.\s*\w+)$/.test(node.expression.getText())) names.push(...node.arguments.slice(0, 1).filter((address) => !isOwnPath(address)).map((address) => address.getText()));
      if (ts.isRegularExpressionLiteral(node)) said.push([node.getStart(), node.end, '""']);
      else if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
        const loads = ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
          || (ts.isCallExpression(parent) && /^(import|require)$/.test(parent.expression.getText())) || (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent));
        if (loads) names.push(node.text);
        const isKey = ts.isElementAccessExpression(parent) || ts.isComputedPropertyName(parent) || ((ts.isPropertyAssignment(parent) || ts.isBindingElement(parent)) && parent.initializer !== node);
        const opens = ts.isTemplateHead(node) || ts.isTemplateMiddle(node);
        if (!isKey) said.push([node.getStart() + 1, node.end - (opens ? 2 : 1), (opens ? /^\/[^/]/ : /^\/(?!\/)/).test(node.text) ? "/" : ""]);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile("spec.ts", written, ts.ScriptTarget.Latest, true));
    return { names, code: said.reduceRight((rest, [start, end, left]) => rest.slice(0, start) + left + rest.slice(end), written) };
  };

  /** What a lane's own spec holds that it may not: a way to the database, to another browser, to a password or to a record of what is typed. */
  const outsideTheLane = (text: string, ownHelpers: readonly string[] = []) => {
    const { names, code } = namesAndCode(text);
    // Not ./sign-in: ./two-people signs people in with the recordings off, which a spec's own `test` would leave on.
    const shared = new Set(["@playwright/test", "./two-people", "./newcomer", "./sound-page", "./story-entries", "./a11y", ...ownHelpers]);
    return [
      ...names.filter((name) => !shared.has(name)),
      ...[...code.matchAll(/\bprocess\b|(?<!\.)\bfetch\(|\.browser\(|[{,]\s*(?:browser|playwright|accounts|fixture|newMembers)\b|\.tracing\b|\.(?:launch|connect)\w*\(|\b(?:channel|trace|video|screenshot)["']?\s*:/gu)].map(([found]) => found),
      // Written out, so that a reader sees where each request goes.
      ...[...code.matchAll(/\b(?:goto|request\.\w+)\((?!\s*["'`]\/(?!\/)).{0,40}/gu)].map(([found]) => found),
    ];
  };
  test("a lane's own spec uses the shared helpers, and reaches the app by addresses it writes out", () => {
    expect(BROWSER_SPECS).toEqual(expect.arrayContaining(["e2e/pilot-people.test.ts", "e2e/pilot-storage.test.ts"]));
    expect(outsideTheLane(readFileSync(path.join(repoRoot, "e2e/pilot-storage.test.ts"), "utf8"))).toEqual([]);
    // Counting every restaurant takes the owner of the database, so that helper is for one lane.
    const people = readFileSync(path.join(repoRoot, "e2e/pilot-people.test.ts"), "utf8");
    expect(outsideTheLane(people, ["./restaurants"])).toEqual([]);
    expect(outsideTheLane(people)).toEqual(["./restaurants"]);
    // The same for making a moderator.
    const safety = readFileSync(path.join(repoRoot, "e2e/pilot-safety.test.ts"), "utf8");
    expect(outsideTheLane(safety, ["./moderator"])).toEqual([]);
    expect(outsideTheLane(safety)).toEqual(["./moderator"]);
    // The same for switching wine pages on.
    const wines = readFileSync(path.join(repoRoot, "e2e/pilot-wines.test.ts"), "utf8");
    expect(outsideTheLane(wines, ["./wine-owners"])).toEqual([]);
    expect(outsideTheLane(wines)).toEqual(["./wine-owners"]);
    // And for switching posts and comments on, with a moderator to hide them.
    const feed = readFileSync(path.join(repoRoot, "e2e/pilot-feed.test.ts"), "utf8");
    expect(outsideTheLane(feed, ["./open-feed"])).toEqual([]);
    expect(outsideTheLane(feed)).toEqual(["./open-feed"]);
    // And for switching the market on.
    const market = readFileSync(path.join(repoRoot, "e2e/pilot-market.test.ts"), "utf8");
    expect(outsideTheLane(market, ["./open-market"])).toEqual([]);
    expect(outsideTheLane(market)).toEqual(["./open-market"]);
    // And for switching messages on.
    const inbox = readFileSync(path.join(repoRoot, "e2e/pilot-inbox.test.ts"), "utf8");
    expect(outsideTheLane(inbox, ["./open-inbox"])).toEqual([]);
    expect(outsideTheLane(inbox)).toEqual(["./open-inbox"]);
    // And for switching lessons on, with a moderator to publish one.
    const learn = readFileSync(path.join(repoRoot, "e2e/pilot-learn.test.ts"), "utf8");
    expect(outsideTheLane(learn, ["./open-learn"])).toEqual([]);
    expect(outsideTheLane(learn)).toEqual(["./open-learn"]);
    // And for everything at once, with somebody who works at a restaurant too.
    const readers = readFileSync(path.join(repoRoot, "e2e/pilot-readers.test.ts"), "utf8");
    expect(outsideTheLane(readers, ["./readers"])).toEqual([]);
    expect(outsideTheLane(readers)).toEqual(["./readers"]);
    // And for switching clubs and their tastings on.
    const clubs = readFileSync(path.join(repoRoot, "e2e/pilot-clubs.test.ts"), "utf8");
    expect(outsideTheLane(clubs, ["./open-clubs"])).toEqual([]);
    expect(outsideTheLane(clubs)).toEqual(["./open-clubs"]);
  });
  test.each([
    ['import { createClient } from "pg";'], ['import { readFileSync } from "node:fs";'], ['import { help } from "../src/test/fixtures/pilot-fresh";'], ['const net = require("node:net");'], ["await import(`./${helper}`);"], ["await import(helper);"], ['require("node:" + name);'],
    ["await page.request.get(rows);"], ["await page.goto(process.env.X);"], ["await fetch(rows);"], ['await page.goto("/pilot/*"); /* a */ await fetch(rows); /** b */'],
    ["const other = await page.context().browser()!.newPage();"], ['test("x", async ({ browser: b }) => { await b.newPage(); });'], ['test("x", async ({ page, playwright }) => { await playwright.chromium.launchPersistentContext(""); });'],
    ['test.use({ channel: "chrome" });'], ['test.use({ trace: "on" });'], ['test.use({ "trace": "on" });'], ["await page.context().tracing.start({ snapshots: true });"],
    ['test("x", async ({ people: [one], fixture }) => { await one.page.getByLabel("Name").fill(fixture.actors.a1.password); });'], ['test("x", async ({ accounts }) => { await (await accounts()).cleanup(); });'], ['test("x", async ({ newMembers }) => { await (await newMembers()).join("m1"); });'],
    ['await page.goto("//elsewhere.example");'], ['import { test } from "@playwright/test";\nimport { submitSignIn } from "./sign-in";'], ['export * from "pg";'], ['type Db = import("pg").Client;'], ["const { Client } = await import(`pg`);"], ["await page.goto(`${rows}/pilot`);"],
    ['await page.request.get(`/${""}/elsewhere.example`);'], ['const load = require; load("pg");'], ['await import(("pg"));'], ['await import("p" + "g");'], ['(require)("pg");'], ['globalThis.require("pg");'],
    ['await page.request.get("/" + "/elsewhere.example");'], ['await page.goto("/\\\\elsewhere.example");'], ['await page.goto("/\\t/elsewhere.example");'], ["await page.goto(`/\\\\${host}`);"],
  ])("refuses %s in a lane's spec", (line) => { expect(outsideTheLane(line)).not.toEqual([]); });
  test("lets a lane's spec use pages, tabs, requests to the app and the shared helpers", () => {
    expect(outsideTheLane(`import { expect, test } from "./two-people";
      // Not process.env, and no fetch( either.
      test("a browser can launch, connect( and process a trace: \\"on\\", from 'Rack A'", async ({ people: [one], context }) => {
        await expect(one.page.getByText('Moved from "Rack A" to "Rack B"')).toBeVisible();
        await expect(one.page.getByText(/process|fetch\\(/)).toHaveText(\`Page.goto(\${one.accountId}) import "x"\`);
        const tab = await context.newPage();
        await tab.goto(\`/pilot/clubs/club?id=\${one.accountId}\`);
        expect((await one.page.request.post("/api/pilot/clubs", { data: {} })).status()).toBe(503);
      });`)).toEqual([]);
  });

  test("starts its own guarded local server", () => {
    const config = readFileSync(path.join(repoRoot, "playwright.config.ts"), "utf8");

    expect(config).toContain('command: "scripts/local/dev-local.sh"');
    expect(config).toContain("reuseExistingServer: false");
    expect(config).toContain("timeout: process.env.CI ? 60_000 : 30_000");
    expect(config).toContain("retries: 0");
    expect(config).not.toContain('command: "pnpm dev"');
  });

  test("the archived legacy CI journey gate rejects skipped tests", () => {
    const workflow = readFileSync(path.join(repoRoot, "scripts/release/inherited-workflows/ci.yml"), "utf8");

    expect(workflow).toContain(
      "FAIL_ON_SKIPPED_TESTS=1 pnpm exec playwright test " +
        "e2e/demo-critical-journeys.test.ts e2e/pour-flow.test.ts",
    );
  });

  test("the reporter preserves a run with no skipped tests", async () => {
    const reporter = new NoSkippedTestsReporter();

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toBeUndefined();
  });

  test("the reporter turns a skipped test into a failed run", async () => {
    const reporter = new NoSkippedTestsReporter();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    reporter.onTestEnd(
      {
        id: "skipped-id",
        titlePath: () => ["critical journeys", "pour"],
      } as TestCase,
      { status: "skipped" } as TestResult,
    );

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toEqual({
      status: "failed",
    });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("1 test(s) were skipped"));
    expect(error).toHaveBeenCalledWith("  - critical journeys › pour");
  });

  test("the reporter uses the final outcome after an earlier skipped attempt", async () => {
    const reporter = new NoSkippedTestsReporter();
    const testCase = {
      id: "serial-retry-id",
      titlePath: () => ["critical journeys", "invite"],
    } as TestCase;
    reporter.onTestEnd(testCase, { status: "skipped" } as TestResult);
    reporter.onTestEnd(testCase, { status: "passed" } as TestResult);

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toBeUndefined();
  });

  test("every spec under e2e/ is one that can run", () => {
    // A spec nobody admits never runs, so it goes stale unseen. e2e/next-ten has its own runner.
    const specs = readdirSync(path.join(repoRoot, "e2e"), { recursive: true, encoding: "utf8" })
      .map((name) => name.split(path.sep).join("/"))
      .filter((name) => !name.startsWith("next-ten/") && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name));

    expect(specs.map((name) => `e2e/${name}`).sort()).toEqual([...BROWSER_SPECS].sort());
  });
});
