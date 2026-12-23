import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectionAccessSchema } from "@/domains/pilot/collection/contract";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { READ_LIMIT_MS, ReadTimeoutError } from "@/lib/pilot/read-fetch";
import { preserveAndResetCollectionDraft } from "../collection/draft-repair";
import { loadCountDeliveries } from "../count/count-deliveries";
import { loadPos } from "../count/pos-api";
import { loadPosImportCatalog } from "../count/pos-import-api";
import { loadMappingWorkspace } from "../count/pos-mappings-api";
import { lookupProduct } from "../receiving/receiving-api";
import { fetchExactPackageBottles, fetchPagedStock } from "../service/stock-browser/stock-browser-api";
import { loadLosses } from "../service/losses/losses-client-api";
import { loadVenuePlaces } from "../service/venue-places-api";

vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/start", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("@/components/terroir-ui/press-button", () => ({ PressButton: ({ children, tone: _tone, busy: _busy, ...props }: Record<string, unknown>) => createElement("button", props, children as ReactNode) }));
const { StartClient } = await import("../start/start-client");
const { BottleHistory } = await import("../service/bottle-history");
const { HistoricalBottleBrowser } = await import("../service/historical-bottle-browser");
const { CountAgentExtras } = await import("../count/count-agent-extras");

/** Every request hangs; the signal each one was given is kept. */
let signals: (AbortSignal | null | undefined)[];
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); signals = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => { signals.push(init?.signal); return new Promise<Response>(() => undefined); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const actorUserId = id(90);
const receivingScope = { actorUserId, businessId: id(1), businessName: "Business A", venueId: id(2), venueName: "Venue A", role: "staff" as const };
const collection = { ...collectionAccessSchema.parse({ actorUserId, scope: { actorId: id(91), tenantId: id(1) } }), tenantName: "Cellar", locations: [], bottles: [], identities: [], photos: [] };

describe("smaller reads that never answer", () => {
  it.each<[string, () => Promise<unknown>, (outcome: unknown) => void]>([
    ["the stock list", () => fetchPagedStock({ actorUserId, scope, limit: 20, cursor: null, query: "", expectedFingerprint: null }), (outcome) => expect(outcome).toEqual({ kind: "unavailable" })],
    ["the bottles of one wine", () => fetchExactPackageBottles({ actorUserId, scope, packageId: id(16) }), (outcome) => expect(outcome).toEqual({ kind: "unavailable" })],
    ["the receiving search", () => lookupProduct(receivingScope, "Clos"), (outcome) => expect(outcome).toMatchObject({ kind: "error" })],
    ["the list of places", () => loadVenuePlaces(actorUserId, scope), (outcome) => expect(outcome).toBeInstanceOf(ReadTimeoutError)],
    ["losses and comps", () => loadLosses(actorUserId, scope, { from: "2026-10-13T00:00:00.000Z", to: "2026-10-14T00:00:00.000Z" }, new AbortController().signal), (outcome) => expect(outcome).toEqual({ kind: "failed" })],
    ["the deliveries a count depends on", () => loadCountDeliveries(actorUserId, scope), (outcome) => expect(outcome).toBeNull()],
    ["the sales records", () => loadPos(actorUserId, scope), (outcome) => expect(outcome).toBeInstanceOf(ReadTimeoutError)],
    ["the choices for a sales file", () => loadPosImportCatalog(actorUserId, scope), (outcome) => expect(outcome).toBeInstanceOf(ReadTimeoutError)],
    ["the matched menu items", () => loadMappingWorkspace(actorUserId, scope), (outcome) => expect(outcome).toBeInstanceOf(ReadTimeoutError)],
    ["the check before a form starts over", () => preserveAndResetCollectionDraft(collection as never, "form", "{", "{}", localStorage, new AbortController().signal), (outcome) => expect(outcome).toBeInstanceOf(ReadTimeoutError)],
  ])("ends %s at the limit", async (_name, read, check) => {
    const settled = vi.fn(); void read().then(settled, settled);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(settled).toHaveBeenCalledTimes(1); check(settled.mock.calls[0][0]);
  });

  it.each<[string, ReactElement, boolean]>([
    ["the start page", <StartClient key="start" />, true],
    ["a bottle's history", <BottleHistory key="history" actorUserId={actorUserId} scope={scope} bottleId={id(12)} stateVersion={1} locked={false} onUndo={async () => undefined} />, true],
    ["the count helper", <CountAgentExtras key="extras" initialScope={{ businessId: id(1), venueId: id(2) }} />, false], // An optional shortcut: it stays hidden until access is known.
  ])("stops the request behind %s at the limit", async (_name, screen, says) => {
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
    await act(async () => root.render(screen)); await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); });
    expect(signals.length).toBeGreaterThan(0); expect(signals.some((signal) => signal?.aborted)).toBe(false); const waiting = container.textContent;
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(signals.every((signal) => signal?.aborted)).toBe(true); expect(container.textContent !== waiting).toBe(says);
    await act(async () => root.unmount());
  });

  it("ends the list of past bottles at the limit and says how to try again", async () => {
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container);
    await act(async () => root.render(<HistoricalBottleBrowser actorUserId={actorUserId} scope={scope} />));
    await act(async () => container.querySelector("button")!.click());
    expect(signals).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); }); expect(document.body.textContent).toContain("Loading bottles…");
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(document.body.textContent).toContain("The bottle list couldn’t load. Refresh the list to try again."); expect(signals[0]?.aborted).toBe(true);
    await act(async () => root.unmount());
  });
});
