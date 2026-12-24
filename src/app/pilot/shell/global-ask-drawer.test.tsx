import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSINESS, VENUE, executedResult, proposalView } from "@/domains/agents/proposal-view.test-helper";
import { splitChatList } from "@/components/pilot-assistant/chat-fetch.test-helper";
import type { WorkspaceContext } from "@/domains/personas/workspace-context";
import { onProposalChanged, requestOpenAssistant } from "@/lib/pilot/assistant-events";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { CountAgentExtras } from "../count/count-agent-extras";
import { GlobalAskDrawer, type GlobalAskDrawerProps } from "./global-ask-drawer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const VENUE_B = "20000000-0000-4000-8000-000000000002";
const PERSONAL_ID = "30000000-0000-4000-8000-000000000003";
const CONV_A = "c0000000-0000-4000-8000-000000000001";

const VENUE_A_CTX: WorkspaceContext = {
  kind: "business", tenantId: BUSINESS, tenantName: "Maison Cellar", venueId: VENUE, venueName: "Cellar Bar North",
  capabilities: { receive: true, correct: true, service: true, count: true, collection: false },
};
const VENUE_B_CTX: WorkspaceContext = {
  kind: "business", tenantId: BUSINESS, tenantName: "Maison Cellar", venueId: VENUE_B, venueName: "Tasting Room South",
  capabilities: { receive: true, correct: false, service: true, count: true, collection: false },
};
const PERSONAL_CTX: WorkspaceContext = {
  kind: "personal", tenantId: PERSONAL_ID, tenantName: "Private Cellar", venueId: null,
  capabilities: { receive: false, correct: false, service: false, count: false, collection: true },
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

function renderDrawer(props: Partial<GlobalAskDrawerProps> = {}) {
  act(() => {
    root.render(
      <GlobalAskDrawer pathname="/pilot/today" contexts={[VENUE_A_CTX, VENUE_B_CTX, PERSONAL_CTX]} current={VENUE_A_CTX} sessionRevision={0} {...props} />,
    );
  });
}

async function clickButton(label: string) {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find((btn) => btn.textContent?.trim() === label || btn.getAttribute("aria-label") === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", splitChatList(fetchMock));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("GlobalAskDrawer", () => {
  it("opens from trigger and onOpenAssistant, and returns focus to trigger on Escape and close button", async () => {
    renderDrawer();
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="global-ask-trigger"]');
    expect(trigger).not.toBeNull();
    expect(container.querySelector('[data-testid="global-ask-drawer"]')).toBeNull();

    await act(async () => { requestOpenAssistant(); });
    expect(container.querySelector('[data-testid="global-ask-drawer"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')?.textContent).toBe("Cellar Bar North");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    const hiddenAfterEsc = container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]');
    expect(hiddenAfterEsc?.hidden).toBe(true);
    expect(hiddenAfterEsc?.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(container.querySelector('[data-testid="global-ask-trigger"]'));

    await clickButton("Ask Terroir");
    expect(container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]')?.hidden).toBe(false);

    await clickButton("Close Ask Terroir");
    expect(container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]')?.hidden).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('[data-testid="global-ask-trigger"]'));
  });

  it("never silently attaches personal Collection or unscoped Discovery to a business conversation", async () => {
    renderDrawer({ pathname: "/pilot/collection", current: PERSONAL_CTX });
    await clickButton("Ask Terroir");

    expect(container.querySelector('[data-testid="global-ask-venue-picker"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')).toBeNull();
    expect(container.textContent).toContain("personal collection is never shared");

    await act(async () => {
      const venueBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
        .find((btn) => btn.textContent?.includes("Tasting Room South"));
      expect(venueBtn).toBeDefined();
      venueBtn!.click();
    });
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')?.textContent).toBe("Tasting Room South");

    await clickButton("Close Ask Terroir");
    renderDrawer({ pathname: "/pilot/discovery", current: null });
    await clickButton("Ask Terroir");
    expect(container.querySelector('[data-testid="global-ask-venue-picker"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')).toBeNull();
  });

  it("links to the picked venue's Service from an unscoped Service page, and not from that venue's own", async () => {
    const service = () => container.querySelector('a[href^="/pilot/service"]')?.getAttribute("href");
    renderDrawer({ pathname: "/pilot/service", current: null });
    await clickButton("Ask Terroir");
    const pick = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((btn) => btn.textContent?.includes("Tasting Room South"))!;
    await act(async () => { pick.click(); });
    expect(service()).toBe(`/pilot/service?businessId=${BUSINESS}&venueId=${VENUE_B}`);
    renderDrawer({ pathname: "/pilot/service", current: VENUE_B_CTX });
    await clickButton("Ask Terroir");
    expect(container.querySelector('[data-testid="assistant-venue-badge"]')?.textContent).toBe("Tasting Room South");
    expect(service()).toBeUndefined();
  });

  it("stops a move that would close a sheet holding a question, and lets every other move through", async () => {
    const go = (destination: string) => { let went = true; act(() => { went = requestWorkspaceNavigation(destination); }); return went; };
    const drawer = () => container.querySelector<HTMLElement>('[data-testid="global-ask-drawer"]')!;
    const home = `/pilot?businessId=${BUSINESS}&venueId=${VENUE}`;
    renderDrawer({ pathname: "/pilot", current: null });
    await clickButton("Ask Terroir");
    await act(async () => { [...container.querySelectorAll("button")].find((item) => item.textContent?.includes("Cellar Bar North"))!.click(); });
    expect(go(home)).toBe(true);
    const box = container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Where is the Reserve?"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    await clickButton("Close Ask Terroir");
    expect(go("sign-out")).toBe(true);
    expect(go(home)).toBe(false);
    expect(drawer().hidden).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("You typed a question that isn’t sent, and leaving could lose it.");
    const anyway = [...container.querySelectorAll("a")].find((item) => item.textContent === "Leave anyway")!;
    expect(anyway.getAttribute("href")).toBe(home);
    await act(async () => { anyway.click(); });
    expect(drawer().hidden).toBe(true);
    // In a venue the sheet lives through every page of that venue, and only another workspace closes it.
    renderDrawer({ current: VENUE_A_CTX });
    await clickButton("Ask Terroir");
    const next = container.querySelector<HTMLInputElement>('input[placeholder^="Ask about"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(next, "Half a thought"); next.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(go(`/pilot/count?businessId=${BUSINESS}&venueId=${VENUE}`)).toBe(true);
    expect(go(`/pilot/today?businessId=${BUSINESS}&venueId=${VENUE_B}`)).toBe(false);
  });

  it("closes immediately and clears state on terroir:session-changed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      scope: { businessId: BUSINESS, venueId: VENUE },
      conversation: { id: CONV_A, turn: 1 },
      message: "Private cellar reply.",
      result: { kind: "answer", text: "Private cellar reply.", grounded: true, evidenceTrimmed: false, refusals: [], readState: "rows", reads: [], evidence: [] },
    }));

    renderDrawer();
    await clickButton("Ask Terroir");
    await clickButton("What's in stock here?");
    expect(container.textContent).toContain("Private cellar reply.");

    await act(async () => {
      window.dispatchEvent(new Event("terroir:session-changed"));
    });
    expect(container.querySelector('[data-testid="global-ask-drawer"]')).toBeNull();
    expect(container.textContent).not.toContain("Private cellar reply.");

    await clickButton("Ask Terroir");
    expect(container.textContent).not.toContain("Private cellar reply.");
  });

  it("emits terroir:proposal-changed when a proposal is created, confirmed, rejected, or undone", async () => {
    const pending = proposalView({ status: "pending" });
    const confirmed = proposalView({ status: "executed", result: executedResult("receive"), undoEligible: true, canUndo: true });
    const undone = proposalView({ status: "executed", undoState: "undone", undoEligible: false, canUndo: false });
    const rejected = proposalView({ status: "rejected" });
    const events: Array<{ businessId: string; venueId: string }> = [];
    const unsubscribe = onProposalChanged((scope) => events.push(scope));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 1 },
        message: "Prepared a receipt proposal.", result: { kind: "proposal", proposal: pending, text: "Prepared a receipt proposal." },
      }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: confirmed }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: undone }))
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 2 },
        message: "Prepared a second receipt proposal.", result: { kind: "proposal", proposal: pending, text: "Prepared a second receipt proposal." },
      }))
      .mockResolvedValueOnce(jsonResponse({ scope: { businessId: BUSINESS, venueId: VENUE }, proposal: rejected }))
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 3 }, replay: true, message: "Replayed.",
        turn: { turn: 3, status: "answered", personText: "Why are we short?", replyText: "Replayed.", resultKind: "proposal", proposalId: pending.id },
      }));

    renderDrawer();
    await clickButton("Ask Terroir");
    await clickButton("What's in stock here?");
    expect(events).toEqual([{ businessId: BUSINESS, venueId: VENUE }]);
    await clickButton("Confirm");
    await clickButton("Undo");
    await clickButton("Open bottles");
    await clickButton("Reject");
    await clickButton("Why are we short?");
    // A replayed answer tells the page too: the first one may never have arrived.
    expect(events).toHaveLength(6);
    unsubscribe();
  });

  it("preserves thread across close+reopen in same venue, emits on in-flight proposal creation, and resets on venue switch", async () => {
    const pending = proposalView({ status: "pending" });
    let resolveInFlight!: (res: Response) => void;
    const events: Array<{ businessId: string; venueId: string }> = [];
    const unsubscribe = onProposalChanged((scope) => events.push(scope));
    fetchMock
      .mockResolvedValueOnce(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 1 }, message: "Venue A turn 1.",
        result: { kind: "answer", text: "Venue A turn 1.", grounded: true, evidenceTrimmed: false, refusals: [], readState: "rows", reads: [], evidence: [] },
      }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveInFlight = resolve; }));

    renderDrawer();
    await clickButton("Ask Terroir");
    await clickButton("What's in stock here?");
    expect(container.textContent).toContain("Venue A turn 1.");
    await clickButton("Close Ask Terroir");
    await clickButton("Ask Terroir");
    expect(container.textContent).toContain("Venue A turn 1.");

    await clickButton("Open bottles");
    await clickButton("Close Ask Terroir");
    await act(async () => {
      resolveInFlight(jsonResponse({
        scope: { businessId: BUSINESS, venueId: VENUE }, conversation: { id: CONV_A, turn: 2 },
        message: "Prepared while closed.", result: { kind: "proposal", proposal: pending, text: "Prepared while closed." },
      }));
      await Promise.resolve();
    });
    expect(events).toEqual([{ businessId: BUSINESS, venueId: VENUE }]);
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toMatchObject({ conversationId: CONV_A, turn: 2 });

    await clickButton("Ask Terroir");
    expect(container.textContent).toContain("Prepared while closed.");
    renderDrawer({ current: VENUE_B_CTX });
    expect(container.querySelector('[data-testid="global-ask-drawer"]')).toBeNull();
    expect(container.textContent).not.toContain("Venue A turn 1.");
    unsubscribe();
  });

  it("stays unmounted on /pilot/tour and personal-only accounts", async () => {
    for (const props of [
      { pathname: "/pilot/tour" },
      { pathname: "/pilot/collection", contexts: [PERSONAL_CTX], current: PERSONAL_CTX },
    ] satisfies Partial<GlobalAskDrawerProps>[]) {
      renderDrawer(props);
      await act(async () => { requestOpenAssistant(); });
      expect(container.querySelector('[data-testid="global-ask-trigger"]')).toBeNull();
      expect(container.querySelector('[data-testid="global-ask-drawer"]')).toBeNull();
    }
  });

  it("opens from CountAgentExtras without mounting a duplicate PilotAssistantSheet", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ contexts: [VENUE_A_CTX] }));
    await act(async () => {
      root.render(
        <>
          <CountAgentExtras initialScope={{ businessId: BUSINESS, venueId: VENUE }} />
          <GlobalAskDrawer pathname="/pilot/count" contexts={[VENUE_A_CTX]} current={VENUE_A_CTX} sessionRevision={0} />
        </>,
      );
      await Promise.resolve();
    });

    expect(container.querySelectorAll('[data-scope-venue]').length).toBe(0);
    await clickButton("Ask Terroir about this count");
    expect(container.querySelectorAll('[data-scope-venue]').length).toBe(1);
  });
});
