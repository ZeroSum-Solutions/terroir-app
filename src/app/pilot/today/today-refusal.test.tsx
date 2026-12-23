import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUSINESS, VENUE, countProposalSummary, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { TodayClient } from "./today-client";

vi.mock("./today-access-api", () => ({ loadVenueCapabilities: async () => null }));

const scope = { businessId: BUSINESS, venueId: VENUE };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const loaded = { receipts: () => json(200, { scope, proposals: [proposalView()] }), counts: () => json(200, { scope, proposals: [countProposalSummary()], skipped: 0 }) };
const failures: [string, () => Response | Promise<Response>][] = [
  ["fails", () => json(503, {})],
  ["is offline", () => Promise.reject(new TypeError("offline"))],
  ["never answers", () => new Promise<Response>(() => undefined)],
  ["still answers", () => json(200, { scope, proposals: [], skipped: 0 })],
];
const refusals: [number, string][] = [[401, "Sign in to see what needs a decision."], [403, "This account doesn't have access to this venue."]];

let answers: { receipts: () => Response | Promise<Response>; counts: () => Response | Promise<Response> };
let root: Root, container: HTMLDivElement;
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null, addEventListener: vi.fn(),
    removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  answers = loaded;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (
    url.startsWith("/api/pilot/brief") ? json(503, {}) : url.includes("kind=count.commit") ? answers.counts() : answers.receipts())));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<TodayClient initialScope={scope} />));
  await settle();
  expect(container.querySelectorAll("article")).toHaveLength(2);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const settle = async () => { for (let turn = 0; turn < 3; turn += 1) await act(async () => { await new Promise((done) => setTimeout(done, 0)); }); };
async function refresh() {
  await act(async () => { window.dispatchEvent(new CustomEvent("terroir:proposal-changed", { detail: scope })); });
  await settle();
}

describe("a refusal while Today refreshes", () => {
  for (const [status, words] of refusals) for (const [how, other] of failures) for (const refused of ["receipts", "counts"] as const) {
    it(`takes the cards away when the ${refused} answer ${status} and the other read ${how}`, async () => {
      answers = { receipts: other, counts: other, [refused]: () => json(status, {}) };
      await refresh();
      expect(container.querySelectorAll("article")).toHaveLength(0);
      expect(container.textContent).toContain(words);
    });
  }

  it("keeps the cards when both only fail", async () => {
    answers = { receipts: () => json(503, {}), counts: () => json(503, {}) };
    await refresh();
    expect(container.querySelectorAll("article")).toHaveLength(2);
    expect(container.textContent).toContain("Today couldn't refresh.");
  });
});
