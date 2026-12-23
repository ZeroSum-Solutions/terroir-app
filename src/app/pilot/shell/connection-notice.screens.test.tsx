import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { READ_LIMIT_MS } from "@/lib/pilot/read-fetch";

vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/service", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
vi.mock("@/components/terroir-ui/press-button", () => ({ PressButton: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button> }));
const { ConnectionNotice, OFFLINE_WORDS } = await import("./connection-notice");
const { PilotClient } = await import("../pilot-client");
const { WorkspaceNavigation } = await import("../workspace-navigation");
const { TodayClient } = await import("../today/today-client");
const { StockWorkspaceLoader } = await import("../service/stock-workspace");
const { ReceivingClient } = await import("../receiving/receiving-client");
const { CollectionClient } = await import("../collection/collection-client");
const { DiscoveryClient } = await import("../discovery/discovery-client");
const { postDecision } = await import("../today/today-api");
const { submitReceipt } = await import("../receiving/receiving-api");

const venue = { businessId: scope.tenantId, venueId: scope.venueId };
const stock: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "A", venueName: "A" }, lots: [], bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A",
  identity: { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } }] };
const stall = () => vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => undefined));
let root: Root; let container: HTMLDivElement; let online = true;
async function connection(next: boolean) { online = next; await act(async () => { window.dispatchEvent(new Event(next ? "online" : "offline")); }); }
async function pass(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function show(screen: ReactElement) { await act(async () => root.render(<><ConnectionNotice />{screen}</>)); await pass(0); }
const button = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === text);

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear();
  online = true; vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("a read that never answers", () => {
  const screens: [string, ReactElement, string][] = [
    ["home", <PilotClient key="home" />, "Your venues are temporarily unavailable"],
    ["navigation", <WorkspaceNavigation key="nav" />, "Workspace navigation is unavailable."],
    ["today", <TodayClient key="today" initialScope={venue} />, "Today can't load right now."],
    ["stock, for service and count", <StockWorkspaceLoader key="stock" initialScope={venue} preserveOnRefresh>{() => <p>Stock</p>}</StockWorkspaceLoader>, "Stock couldn’t load right now."],
    ["receiving", <ReceivingClient key="receiving" initialScope={venue} />, "Receiving isn’t loading"],
    ["collection", <CollectionClient key="collection" selector={`?tenantId=${scope.tenantId}`} />, "Your collection didn’t load"],
    ["discovery", <DiscoveryClient key="discovery" />, "This is taking too long to load."],
  ];
  it.each(screens)("ends in the %s screen's own retry state, and loads again on reconnect", async (_name, screen, words) => {
    const fetch = stall(); vi.stubGlobal("fetch", fetch);
    await show(screen);
    const sent = fetch.mock.calls.length; expect(sent).toBeGreaterThan(0);
    await pass(READ_LIMIT_MS - 1); expect(container.textContent).not.toContain(words);
    await pass(1); expect(container.textContent).toContain(words); expect(button("Try again")).toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(sent);
    await connection(false); expect(container.textContent).toContain(OFFLINE_WORDS); expect(fetch).toHaveBeenCalledTimes(sent);
    await connection(true); await pass(0);
    expect(container.textContent).not.toContain(OFFLINE_WORDS); expect(fetch.mock.calls.length).toBeGreaterThan(sent);
    expect(fetch.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
  });

  it("keeps Today's receipts when only the count list stalls", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => url.includes("kind=count") ? new Promise<Response>(() => undefined)
      : Promise.resolve(url.includes("/workspaces") ? Response.json({ contexts: [] }) : Response.json({ scope: venue, proposals: [] }))));
    await show(<TodayClient initialScope={venue} />); expect(container.textContent).toContain("Loading today…");
    await pass(READ_LIMIT_MS);
    expect(container.textContent).not.toContain("Loading today…");
    expect(container.textContent).toContain("Count reviews can't load right now."); expect(button("Retry")).toBeDefined();
  });
});

describe("work in progress", () => {
  it("keeps a typed entry, and reads nothing, when the connection drops and returns under a failed refresh", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(stock)).mockResolvedValue(Response.json({}, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await show(<StockWorkspaceLoader initialScope={venue} preserveOnRefresh>{(_data, refresh, readState) => <><p>{readState}</p><input aria-label="Entry" defaultValue="" /><button onClick={refresh}>Refresh</button></>}</StockWorkspaceLoader>);
    const input = container.querySelector("input")!; input.value = "125";
    await act(async () => button("Refresh")!.click()); await pass(0);
    expect(container.textContent).toContain("stale");
    const sent = fetch.mock.calls.length;
    await connection(false); await connection(true); await pass(READ_LIMIT_MS);
    expect(container.querySelector("input")).toBe(input); expect(input.value).toBe("125");
    expect(fetch).toHaveBeenCalledTimes(sent);
  });

  it("never stops a write that is still waiting, however long it takes", async () => {
    const fetch = stall(); vi.stubGlobal("fetch", fetch);
    const settled = vi.fn();
    void postDecision("confirm", venue, { proposalId: id(1) }).then(settled, settled);
    void submitReceipt({ actorUserId: id(90), ...venue, businessName: "A", venueName: "A", role: "owner" },
      { operationKey: id(2), approvalId: id(3), packageId: id(16), packageCount: 1, packageVolumeMl: 750, sourceRef: "Invoice" }).then(settled, settled);
    await show(<PilotClient />);
    await pass(READ_LIMIT_MS); await connection(false); await connection(true); await pass(READ_LIMIT_MS * 4);
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes.every(([, init]) => !init?.signal)).toBe(true);
    expect(settled).not.toHaveBeenCalled();
  });
});
