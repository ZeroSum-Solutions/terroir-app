import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { createPilotFreshFixture, type PilotFreshFixture } from "../src/test/fixtures/pilot-fresh";

/**
 * One receiving proposal end to end (migration 0170, /pilot/today).
 *
 * The receiving role proposes through POST /api/pilot/agent/proposals, whose
 * writer can reach only `pilot_agent_propose`. A person then decides on
 * /pilot/today: confirm runs `pilot_commit_receipt` once, two confirms sent at
 * the same moment return one result, undo runs the real reversal and a second
 * undo is refused.
 *
 * GATED like e2e/pilot-receiving.test.ts: it runs only with
 * RUN_PILOT_FRESH_LIVE_TESTS=1 against the bootstrapped 58321 stack, which
 * `pnpm verify:phase` arranges. It commits immutable ledger history, so the
 * fixture's cleanup answers `retained`.
 *
 * API calls run inside the page with `fetch`, so they carry the browser's own
 * session and the same-origin Origin header the proxy requires for writes.
 */

const RUN_LIVE = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";

test.use({ trace: "off", video: "off", screenshot: "off" });

let fixture: PilotFreshFixture | undefined;

function live(): PilotFreshFixture {
  if (!fixture) throw new Error("Pilot fixture was not created.");
  return fixture;
}

type Answer = { status: number; body: Record<string, unknown> };
type Proposal = {
  id: string; digest: string; status: string; undoState: string;
  result: { operation_id: string; receipt_id: string } | null;
  undoResult: { kind: string; reversed_receipt_id: string } | null;
  events: { kind: string }[];
};

function scopeQuery(): string {
  const { businesses, venues } = live().ids;
  return `?businessId=${businesses.a}&venueId=${venues.a1}`;
}

/** Sends requests from the page at the same moment; answers keep their order. */
async function send(page: Page, requests: { path: string; method: string; body?: unknown }[]): Promise<Answer[]> {
  return page.evaluate(async (items) => Promise.all(items.map(async (item) => {
    const response = await fetch(item.path, {
      method: item.method, cache: "no-store",
      ...(item.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(item.body) }),
    });
    const text = await response.text();
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { body = { text }; }
    return { status: response.status, body };
  })), requests);
}

async function api(page: Page, path: string, body?: unknown): Promise<Answer> {
  const [answer] = await send(page, [{ path: `/api/pilot/agent/proposals${path}${scopeQuery()}`, method: body === undefined ? "GET" : "POST", body }]);
  return answer;
}

async function signIn(page: Page): Promise<void> {
  const actor = live().actors.a1Cost;
  await page.goto("/pilot");
  await page.getByLabel("Email", { exact: true }).fill(actor.email);
  await page.getByLabel("Password", { exact: true }).fill(actor.password);
  const session = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/pilot/session" && response.request().method() === "POST");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await session).status()).toBe(200);
  await page.waitForURL("**/pilot/start**");
}

function receiveIntent(sourceRef: string) {
  const { approvalId, packageId } = live().ids.catalog;
  return { kind: "receive.commit", proposalId: randomUUID(), operationKey: randomUUID(), approvalId, packageId, packageCount: "2", sourceRef };
}

function card(page: Page, sourceRef: string) {
  return page.getByRole("article", { name: `Proposal ${sourceRef}` });
}

test.describe("pilot receiving proposal", () => {
  test.skip(!RUN_LIVE, "Requires the bootstrapped candidate stack; set RUN_PILOT_FRESH_LIVE_TESTS=1 (pnpm verify:phase does).");
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    if (!RUN_LIVE) return;
    const appApi = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (!/^https?:\/\/(127\.0\.0\.1|localhost):58321(\/|$)/.test(appApi)) {
      throw new Error("RUN_PILOT_FRESH_LIVE_TESTS=1 requires the app under test on the bootstrapped stack (58321); refusing a split target.");
    }
    fixture = await createPilotFreshFixture();
  });

  test.afterAll(async () => {
    if (fixture) {
      const outcome = await fixture.cleanup();
      expect(outcome.kind).toBe("retained");
      if (outcome.kind === "retained") {
        expect(outcome.detail).toMatch(/agent_proposal_events=[1-9]/);
        expect(outcome.detail).toMatch(/receipts=[1-9]/);
      }
    }
    fixture = undefined;
  });

  test("a proposal is confirmed once, undone once, and a second one is rejected", async ({ page }) => {
    await signIn(page);
    await page.goto(`/pilot/today${scopeQuery()}`);
    await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();

    // The role proposes. A retry with the same body returns the same proposal.
    const intent = receiveIntent(`AGENT-${live().runId}`);
    const proposed = await api(page, "", intent);
    expect(proposed.status).toBe(200);
    const proposal = proposed.body.proposal as Proposal;
    expect(proposal.status).toBe("pending");
    expect(((await api(page, "", intent)).body.proposal as Proposal).digest).toBe(proposal.digest);

    // A digest the person never reviewed is refused and changes nothing.
    const wrong = await api(page, "/confirm", { proposalId: proposal.id, digest: "0".repeat(64) });
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe("AGENT_PROPOSAL_DIGEST_MISMATCH");

    // The person sees it on a phone-sized screen with full-size targets.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const pending = card(page, intent.sourceRef);
    await expect(pending).toContainText("Receive 2 packages");
    await expect(pending).toContainText("Waiting for a decision");
    await expect(page.getByText("1 waiting for you.")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const name of ["Confirm receipt", "Reject"]) {
      const box = await pending.getByRole("button", { name }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Two confirms at the same moment: one execution, one shared result.
    const decision = { proposalId: proposal.id, digest: proposal.digest };
    const path = `/api/pilot/agent/proposals/confirm${scopeQuery()}`;
    const both = await send(page, [{ path, method: "POST", body: decision }, { path, method: "POST", body: decision }]);
    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    const [first, second] = both.map((answer) => answer.body.proposal as Proposal);
    expect(first.status).toBe("executed");
    expect(second.result?.operation_id).toBe(first.result?.operation_id);

    // The page shows it received; the person undoes it with a reason.
    await page.reload();
    const received = card(page, intent.sourceRef);
    await expect(received).toContainText("Received");
    await received.getByLabel("Reason, if you undo").fill("Counted twice");
    await received.getByRole("button", { name: "Undo receipt" }).click();
    await expect(received).toContainText("Undone");

    const list = (await api(page, "")).body.proposals as Proposal[];
    const undone = list.find((item) => item.id === proposal.id)!;
    expect(undone.events.map((event) => event.kind)).toEqual(["proposed", "executed", "undone"]);
    expect(undone.result?.receipt_id).toBe(first.result?.receipt_id);
    expect(undone.undoResult?.kind).toBe("reverse");
    expect(undone.undoResult?.reversed_receipt_id).toBe(first.result?.receipt_id);

    // A second undo, under another key, is refused.
    const again = await api(page, "/undo", { ...decision, undoKey: randomUUID(), reason: "Again" });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("AGENT_PROPOSAL_ALREADY_UNDONE");

    // A second proposal is rejected on the page; nothing reaches stock.
    const other = receiveIntent(`AGENT-R-${live().runId}`);
    expect((await api(page, "", other)).status).toBe(200);
    await page.reload();
    const toReject = card(page, other.sourceRef);
    await toReject.getByLabel("Reason, if you reject").fill("Not our delivery");
    await toReject.getByRole("button", { name: "Reject" }).click();
    await expect(toReject).toContainText("Rejected");
    const rejected = ((await api(page, "")).body.proposals as Proposal[]).find((item) => item.id === other.proposalId)!;
    expect(rejected.result).toBeNull();
    expect(rejected.events.map((event) => event.kind)).toEqual(["proposed", "rejected"]);
  });

  test("signed out, the list is 401 and a GET of a write path is not routed", async ({ page }) => {
    await page.goto("/pilot");
    const [list, confirmGet] = await send(page, [
      { path: `/api/pilot/agent/proposals${scopeQuery()}`, method: "GET" },
      { path: `/api/pilot/agent/proposals/confirm${scopeQuery()}`, method: "GET" },
    ]);
    expect(list.status).toBe(401);
    expect(confirmGet.status).toBe(404);
  });
});
