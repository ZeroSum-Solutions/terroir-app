import { expect, type Page, type TestInfo } from "@playwright/test";
import { chmod, lstat, mkdir, open } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { constants } from "node:fs";
import { APP, PROJECT, bindSchema, readbackSchema, previewSchema, scenario, type Bound, type Criterion, type Facts, type Matrix, driverVersion, driverReply, sameBrowserContinuity, type BrowserContinuity, type ArtifactRef, type BrowserEntryProjection, type BrowserEntryEvidence, type DriverReply } from "./contract";
import { keyActivate, keyFill, keyboardCheckpoints } from "./keyboard";
import { observeMotion, visualCheckpoint } from "./visual";
export { keyActivate, keyFill, keyCheck, keySelect } from "./keyboard";
import { invokeDriver as driver, driverObservationSchema, type DriverObservation } from "./driver-invocation";
export const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export async function island(page: Page, name: string) {
  const opener = page.getByRole("button", { name, exact: true });
  // The made-up sales file tools sit inside a closed "Test sales files" section.
  const tests = page.locator("details", { has: page.getByText("Test sales files", { exact: true }) }).filter({ has: page.locator("button", { hasText: name }) });
  if (await tests.count() && await tests.getAttribute("open") === null) await keyActivate(tests.locator("summary").first());
  await expect(opener).toBeVisible();
  if (await opener.getAttribute("aria-expanded") !== "true") await keyActivate(opener);
}
export function routeFor(bound: Bound, area: "count" | "service" | "receiving") {
  return `${APP}/pilot/${area}?businessId=${bound.scope.tenantId}&venueId=${bound.scope.venueId}`;
}
export type Write = { path: string; key: string; sha: string };
export class Case {
  readonly writes: Write[] = [];
  writeCalls = 0;
  recovered = false;
  networkViolation = false;
  readonly stages = new Set<string>();
  readonly entries = new Map<string, BrowserEntryEvidence>();
  readonly version: 1 | 2;
  continuity: BrowserContinuity | null;
  private accept<T>(reply: DriverReply<T>, observation: DriverObservation | null) {
    if (this.version === 2) {
      if (!reply.continuity || !this.continuity || !sameBrowserContinuity(reply.continuity, this.continuity) || !reply.entry || !reply.entryProjection || this.entries.has(reply.entry.path) || !observation)
        throw new Error("Browser producer continuity or fresh entry evidence refused");
      const actual = driverObservationSchema.parse(observation);
      const bound = reply.entryProjection.binding;
      if (actual.action !== reply.entryProjection.action || actual.criterion !== bound.criterion || actual.matrix !== bound.matrix || actual.challenge !== bound.challenge) throw new Error("Independent Node driver binding refused");
      this.entries.set(reply.entry.path, { entry: reply.entry, projection: reply.entryProjection, driver: actual });
    }
    return reply.payload;
  }
  async checkpoint(stage: string, requireLong = false) {
    await visualCheckpoint(this.page, Number(this.bound.matrix.slice(0, 3)), this.bound.longLabel, requireLong);
    this.stages.add(stage);
  }
  async attestPreview() {
    const invocation = await driver(this.version, "attest", this.bound.criterion, this.bound.matrix, this.bound.challenge);
    const value = { data: this.accept(driverReply(previewSchema, this.version, invocation.value), invocation.observation) };
    for (const key of ["criterion", "matrix", "caseId", "challenge", "runId", "sourceSha256", "ownershipSha256", "querySha256", "previewSha256"] as const)
      expect(value.data[key] === this.bound[key], `Preview ${key} must bind the same process and case`).toBe(true);
    expect(Date.now() - Date.parse(value.data.observedAt)).toBeLessThan(15_000);
  }
  constructor(readonly page: Page, readonly info: TestInfo, readonly bound: Bound, continuity: BrowserContinuity | null = null, entry?: ArtifactRef | null, projection?: BrowserEntryProjection | null, observation?: DriverObservation | null) {
    this.version = driverVersion(info.config.configFile, info.project.metadata);
    this.continuity = continuity;
    if (entry && projection) {
      if (!observation) throw new Error("Actual Node bind wait required");
      this.accept({ payload: bound, continuity, entry, entryProjection: projection }, observation);
    }
  }
  input<C extends Criterion>(criterion: C) { return scenario(criterion, this.bound.scenario); }
  async read(): Promise<Facts> {
    const invocation = await driver(this.version, "readback", this.bound.criterion, this.bound.matrix, this.bound.challenge);
    const after = this.accept(driverReply(readbackSchema, this.version, invocation.value), invocation.observation);
    for (const key of ["criterion", "matrix", "caseId", "challenge", "runId", "sourceSha256", "ownershipSha256", "querySha256", "previewSha256"] as const)
      expect(after[key] === this.bound[key], `Readback ${key} must bind the same case`).toBe(true);
    expect(Date.now() - Date.parse(after.observedAt)).toBeLessThan(15_000);
    expect(after.after.originalsDigest === this.bound.before.originalsDigest, "Original immutable rows must retain their bytes").toBe(true);
    return after.after;
  }
  async reload() {
    await this.checkpoint("before-reload");
    await this.page.reload();
    await expect(this.page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);
    await this.checkpoint("recovery");
    this.recovered = true;
  }
  async lostAck(endpoint: string, send: () => Promise<void>, retry: () => Promise<void>) {
    const start = this.writes.length;
    let release!: () => void, refuse!: () => void;
    const written = new Promise<void>((resolve, reject) => { release = resolve; refuse = () => reject(new Error("Actual write response barrier failed; raw response withheld")); });
    const matcher = (url: URL) => url.origin === APP && url.pathname === endpoint;
    await this.page.route(matcher, async route => {
      if (route.request().method() !== "POST") return route.continue();
      await this.page.unroute(matcher);
      // Fetch the real backend response first. Only its delivery is interrupted.
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
        if (!response.ok()) { await response.dispose(); await route.abort("failed"); refuse(); return; }
        await response.body(); await response.dispose();
        await route.abort("connectionreset"); release();
      } catch { refuse(); }
    }, { times: 1 });
    await Promise.all([send(), written]);
    await expect.poll(() => this.page.getByText(/uncertain|Exact attempt retained|Retry saved receipt/i).evaluateAll(es => es.some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })), { message: "Actual uncertainty must be visible before retry" }).toBe(true);
    await this.checkpoint("uncertain");
    await retry();
    expect(this.writes.length - start, "Lost acknowledgement must cause an exact real retry").toBe(2);
    const attempts = this.writes.slice(start);
    expect(attempts[0].key === attempts[1].key && attempts[0].sha === attempts[1].sha, "Retry must preserve operation and all request bytes").toBe(true);
    expect(attempts[0].key).toMatch(/^[0-9a-f-]{36}$/);
    await this.checkpoint("recovery");
    this.recovered = true;
    return attempts[0].key;
  }
  async readonly(after: Facts) {
    expect(this.writeCalls).toBe(0);
    expect(this.writes).toHaveLength(0);
    expect(after.stockDigest === this.bound.before.stockDigest, "Read-only workflow must preserve stock").toBe(true);
    expect(after.auditDigest === this.bound.before.auditDigest, "Read-only workflow must preserve audit history").toBe(true);
  }
}
async function signIn(c: Case) {
  const { page, bound } = c;
  await page.goto(APP + "/pilot");
  await c.attestPreview();
  try {
    await keyFill(page.getByLabel("Email", { exact: true }), bound.user.email);
    await keyFill(page.getByLabel("Password", { exact: true }), bound.user.password);
  } catch { throw new Error("Actual sign-in fields unavailable; credentials withheld"); }
  const response = page.waitForResponse(r => r.url() === APP + "/api/pilot/session" && r.request().method() === "POST");
  await keyActivate(page.getByRole("button", { name: "Sign in", exact: true }));
  expect((await response).ok(), "Actual password session must succeed").toBe(true);
  await page.goto(routeFor(bound, bound.criterion === "C8" || bound.criterion === "C9" ? "receiving" : ["C2", "C3", "C6", "C7"].includes(bound.criterion) ? "service" : "count"));
  const theme = bound.matrix.endsWith("daylight") ? "Light theme" : "Dark theme";
  await keyActivate(page.getByRole("button", { name: theme, exact: true }));
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme === "Light theme" ? "light" : "dark");
}
export async function runCase(page: Page, info: TestInfo, criterion: Criterion, matrix: Matrix, workflow: (c: Case) => Promise<void>) {
  const version = driverVersion(info.config.configFile, info.project.metadata);
  const invocation = await driver(version, "bind", criterion, matrix, randomUUID());
  const parsed = driverReply(bindSchema, version, invocation.value);
  const bound = parsed.payload;
  expect(bound.project === PROJECT && bound.criterion === criterion && bound.matrix === matrix).toBe(true);
  scenario(criterion, bound.scenario);
  const c = new Case(page, info, bound, parsed.continuity, parsed.entry, parsed.entryProjection, invocation.observation);
  await observeMotion(page);
  keyboardCheckpoints(page, stage => c.checkpoint(stage));
  await page.setViewportSize({ width: Number(matrix.slice(0, 3)), height: 844 });
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === APP) {
      if (url.pathname === "/api/pilot/session" && route.request().method() === "POST") await c.attestPreview();
      return route.continue();
    }
    c.networkViolation = true; await route.abort("blockedbyclient");
  });
  await page.context().routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).origin === "ws://127.0.0.1:3130") socket.connectToServer();
    else { c.networkViolation = true; void socket.close({ code: 1008, reason: "Foreign browser origin refused" }); }
  });
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== APP || request.method() !== "POST" || url.pathname === "/api/pilot/session") return;
    if (!url.pathname.startsWith("/api/pilot/")) return;
    c.writeCalls++;
    const raw = request.postData();
    if (!raw) return;
    try { const body = JSON.parse(raw) as { operationKey?: unknown }; if (typeof body.operationKey === "string") c.writes.push({ path: url.pathname, key: body.operationKey, sha: sha(raw) }); } catch { throw new Error("Malformed actual pilot write"); }
  });
  await signIn(c); await workflow(c);
  expect(c.recovered, "Criterion workflow must exercise real retained recovery").toBe(true);
  expect(c.networkViolation, "Browser requests stay on the owned app origin").toBe(false);
  await c.checkpoint("final", true);
  expect(c.stages.has("focused") && c.stages.has("dirty") && c.stages.has("recovery"), "Keyboard and retained recovery checkpoints must execute").toBe(true);
  if (c.writes.length) expect(c.stages.has("uncertain"), "Writing criteria must inspect retained uncertainty").toBe(true);
  const folder = info.outputDir;
  for (let parent = folder; ; parent = path.dirname(parent)) {
    try { expect((await lstat(parent)).isSymbolicLink(), "Private screenshot ancestors must not be links").toBe(false); }
    catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
    if (parent === path.dirname(parent)) break;
  }
  await mkdir(folder, { recursive: true, mode: 0o700 }); await chmod(folder, 0o700);
  expect((await lstat(folder)).isSymbolicLink()).toBe(false);
  const screenshot = info.outputPath(`${criterion}-${matrix}.png`);
  const pixels = await page.screenshot({ fullPage: false });
  const image = await open(screenshot, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await image.writeFile(pixels); await image.sync(); } finally { await image.close(); }
  await info.attach("private browser viewport", { path: screenshot, contentType: "image/png" });
  const after = await c.read();
  await info.attach("secret-free actual readback binding", { body: JSON.stringify({ project: PROJECT, criterion, matrix, caseId: bound.caseId, challenge: bound.challenge, runId: bound.runId, sourceSha256: bound.sourceSha256, ownershipSha256: bound.ownershipSha256, querySha256: bound.querySha256, previewSha256: bound.previewSha256, visualStages: [...c.stages], ...(c.continuity ? { browserV2: { ...c.continuity, entries: [...c.entries.values()] } } : {}), screenshotSha256: sha(pixels), beforeCounts: bound.before.counts, afterCounts: after.counts, observedOperationKeys: c.writes.map(w => w.key) }), contentType: "application/json" });
}
