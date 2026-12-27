import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope, bottle } from "@/domains/custody/fixtures.test-helper";
import { historyEvent, historyFixture } from "@/domains/custody/bottle-history.test-helper";
import { BottleHistory } from "./bottle-history";
vi.mock("motion/react", () => ({ motion: { button: (props: Record<string, unknown>) => {
  const { children, whileTap: _tap, transition: _transition, ...dom } = props; return createElement("button", dom, children as ReactNode);
} } }));
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
const named = (text: string) => buttons().find(button => button.textContent?.startsWith(text))!;
const render = (onUndo = vi.fn(), overrides = {}) => <BottleHistory actorUserId={id(90)} scope={scope} bottleId={bottle.bottleId} stateVersion={4} locked={false} onUndo={onUndo} {...overrides} />;
describe("exact bottle history and bounded correction review", () => {
  it.each([24, 44])("keeps keyboard pagination focus on the first newly revealed event in a %s-event history", async count => {
    const events = Array.from({ length: count }, (_, index) => historyEvent(index + 1, {
      before: { ...bottle, remainingMl: 750 - index, stateVersion: index + 1 },
      after: { ...bottle, remainingMl: 749 - index, stateVersion: index + 2 },
    }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ events,
      bottle: { ...bottle, remainingMl: 750 - count, stateVersion: count + 1 } }))));
    const undo = vi.fn(); await act(async () => root.render(render(undo)));
    let visible = 20;
    while (visible < count) {
      const reveal = named("Show earlier entries"); reveal.focus();
      await act(async () => reveal.click());
      const rows = container.querySelectorAll("li");
      expect(rows).toHaveLength(Math.min(visible + 20, count));
      const firstNewDetails = rows[visible].querySelector("summary");
      expect(document.activeElement).toBe(firstNewDetails);
      expect(firstNewDetails?.className).toContain("focus-ring");
      expect(firstNewDetails?.className).toContain("min-h-11");
      expect(undo).not.toHaveBeenCalled();
      visible += 20;
    }
    const other = document.createElement("button"); document.body.append(other); other.focus();
    await act(async () => root.render(render(undo, { locked: true })));
    expect(document.activeElement).toBe(other);
    await act(async () => root.render(render(undo, { bottleId: id(99) })));
    expect(document.activeElement).toBe(other); expect(undo).not.toHaveBeenCalled(); other.remove();
  });
  it("never offers undo from the independent read-only viewer even for a currently eligible open bottle", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture())));
    await act(async () => root.render(<BottleHistory actorUserId={id(90)} scope={scope} bottleId={bottle.bottleId} readOnly />));
    expect(container.textContent).toContain("Looking at history doesn’t change");
    expect(container.textContent).not.toContain("offered undo");
    expect(buttons().some(button => button.textContent?.includes("undo"))).toBe(false);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });
  it("shows no Undo for a pour that a later count covers, and says why", async () => {
    const pour = historyEvent(1, { before: { ...bottle, remainingMl: 750, stateVersion: 1 }, after: { ...bottle, remainingMl: 625, stateVersion: 2 } });
    const count = historyEvent(2, { kind: "count", before: { ...bottle, remainingMl: 625, stateVersion: 2 }, after: { ...bottle, remainingMl: 600, stateVersion: 3 } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: count.after, events: [pour, count] }))));
    await act(async () => root.render(render(vi.fn(), { stateVersion: 3 })));
    expect(buttons().some(button => button.textContent?.startsWith("Undo "))).toBe(false);
    expect(container.textContent).toContain("a later count set this level");
  });
  it("reads without writing, shows original facts and requires explicit confirmation before an older undo", async () => {
    const fetch = vi.fn(async () => Response.json(historyFixture())); vi.stubGlobal("fetch", fetch); const undo = vi.fn();
    await act(async () => root.render(render(undo)));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/api/pilot/physical/history?businessId=${scope.tenantId}&venueId=${scope.venueId}&bottleId=${bottle.bottleId}`), expect.objectContaining({ cache: "no-store" }));
    expect(container.textContent).toContain("400 of 750 ml left"); expect(container.querySelectorAll("li")).toHaveLength(2); expect(undo).not.toHaveBeenCalled();
    await act(async () => named("Undo 125 ml pour").click());
    expect(named("Put 125 ml back").disabled).toBe(true);
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => named("Put 125 ml back").click());
    expect(undo).toHaveBeenCalledOnce(); expect(undo.mock.calls[0][0]).toMatchObject({ action: "service", scope, command: { kind: "undo", restoreMl: 125, reversalOfOperationKey: historyEvent().operationKey, expectedVersion: 4, expectedRemainingMl: 400, confirmsSameBottlePresent: true } });
    expect(named("Put 125 ml back").className).toContain("min-h-11");
  });
  it("marks reversals and readonly/closed/retired states without offering forbidden corrections", async () => {
    const base = historyFixture(); const reversal = historyEvent(3, { kind: "undo", reversesEventId: base.events[0].eventId, before: base.bottle, after: { ...base.bottle, remainingMl: 525, stateVersion: 5 } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ events: [...base.events, reversal], bottle: reversal.after, canService: false }))));
    await act(async () => root.render(render()));
    expect(container.textContent).toContain("Undone later. This entry stays in the history."); expect(container.textContent).toContain("This undid an earlier entry.");
    expect(buttons().some(button => button.textContent?.startsWith("Undo "))).toBe(false);
  });
  it.each(["write_off", "pour"] as const)("holds back the undo of a whole-bottle %s until Service accepts it, and says so", async kind => {
    const before = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 };
    const after = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 2 };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: after, events: [historyEvent(1, { kind, before, after })] })))); const undo = vi.fn();
    await act(async () => root.render(render(undo)));
    expect(container.textContent).toContain(`${kind === "pour" ? "Sold whole" : "Written off"} · 750 → 0 ml`);
    expect(named("Undo 750 ml")).toBeUndefined(); expect(container.textContent).toContain("can’t be undone here yet");
    await act(async () => root.render(render(undo, { canUndoWholeBottle: true })));
    await act(async () => named("Undo 750 ml").click());
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => named("Put 750 ml back").click());
    expect(undo).toHaveBeenCalledOnce(); expect(undo.mock.calls[0][0]).toMatchObject({ action: "write_off", command: { kind: "undo", restoreStatus: "sealed" } });
  });
  it("does not call the write-off of a part-full open bottle a whole-bottle entry", async () => {
    const before = { ...bottle, status: "open" as const, remainingMl: 400, stateVersion: 1 };
    const after = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 2 };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: after, events: [historyEvent(1, { kind: "write_off", before, after })] }))));
    await act(async () => root.render(render()));
    expect(container.textContent).toContain("This entry can’t be undone here yet."); expect(container.textContent).not.toMatch(/whole.bottle/i);
  });
  it("gives the reason when a written-off bottle changed afterwards", async () => {
    const before = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 };
    const after = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 2 };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: { ...after, stateVersion: 3 }, events: [historyEvent(1, { kind: "write_off", before, after })] }))));
    await act(async () => root.render(render())); expect(container.textContent).toContain("something was recorded for this bottle after this entry");
  });
  it("resets confirmation on refresh, hides denied data and ignores late departed-bottle responses", async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(historyFixture())).mockReturnValueOnce(new Promise<Response>(done => { resolve = done; })).mockResolvedValueOnce(Response.json({ message: "denied" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch); await act(async () => root.render(render()));
    await act(async () => named("Undo 125 ml pour").click()); await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => root.render(render(vi.fn(), { bottleId: id(99) })));
    expect(container.querySelectorAll("li")).toHaveLength(0); expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await act(async () => root.render(render())); expect(container.textContent).toContain("no longer have access");
    await act(async () => resolve(Response.json(historyFixture()))); expect(container.querySelectorAll("li")).toHaveLength(0);
  });
  it("refuses mismatched or failed history and never turns it into an empty success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ actorUserId: id(99) }))));
    await act(async () => root.render(render())); expect(container.textContent).toContain("history couldn’t load"); expect(container.textContent).not.toContain("Nothing recorded");
  });
});

it("requires a new explicit review after refreshing even when the response body is unchanged", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture()))); const undo = vi.fn();
  await act(async () => root.render(render(undo)));
  await act(async () => named("Undo 125 ml pour").click()); await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(named("Put 125 ml back").disabled).toBe(false);
  await act(async () => named("Refresh history").click());
  expect(container.querySelector('input[type="checkbox"]')).toBeNull(); expect(undo).not.toHaveBeenCalled();
});
