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
/** The card as it is when nothing was recorded since the history was read. */
const shownBy = (history: ReturnType<typeof historyFixture>) => ({ bottle: history.bottle, custodyLocationId: history.events.at(-1)?.custodyLocationId ?? id(30) });
const render = (onUndo = vi.fn(), overrides = {}) => <BottleHistory actorUserId={id(90)} scope={scope} bottleId={bottle.bottleId} shown={shownBy(historyFixture())} locked={false} onUndo={onUndo} {...overrides} />;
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
  it("reads without writing, shows original facts and requires explicit confirmation before an older undo", async () => {
    const fetch = vi.fn(async () => Response.json(historyFixture())); vi.stubGlobal("fetch", fetch); const undo = vi.fn();
    await act(async () => root.render(render(undo)));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/api/pilot/physical/history?businessId=${scope.tenantId}&venueId=${scope.venueId}&bottleId=${bottle.bottleId}`), expect.objectContaining({ cache: "no-store" }));
    expect(container.textContent).toContain("400 of 750 ml left"); expect(container.querySelectorAll("li")).toHaveLength(2); expect(undo).not.toHaveBeenCalled();
    await act(async () => named("Undo 125 ml pour").click());
    const confirm = named("Put 125 ml back"); expect(confirm.disabled).toBe(true); expect(confirm.className).toContain("min-h-11");
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => named("Put 125 ml back").click());
    expect(named("Put 125 ml back")).toBeUndefined();
    expect(undo).toHaveBeenCalledOnce(); expect(undo.mock.calls[0][0]).toMatchObject({ action: "service", scope, command: { kind: "undo", restoreMl: 125, reversalOfOperationKey: historyEvent().operationKey, expectedVersion: 4, expectedRemainingMl: 400, confirmsSameBottlePresent: true } });
  });
  it("marks reversals and readonly/closed/retired states without offering forbidden corrections", async () => {
    const base = historyFixture(); const reversal = historyEvent(3, { kind: "undo", reversesEventId: base.events[0].eventId, before: base.bottle, after: { ...base.bottle, remainingMl: 525, stateVersion: 5 } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ events: [...base.events, reversal], bottle: reversal.after, canService: false }))));
    await act(async () => root.render(render(undefined, { shown: { bottle: reversal.after, custodyLocationId: id(30) } })));
    expect(container.textContent).toContain("Undone later. This entry stays in the history."); expect(container.textContent).toMatch(/This undid the 125 ml pour from .*, entry [0-9a-f]+\./);
    expect(buttons().some(button => button.textContent?.startsWith("Undo "))).toBe(false);
  });
  it.each([["write_off", "Written off", "write-off"], ["pour", "Sold whole bottle", "whole-bottle sale"]] as const)("undoes a %s that emptied a sealed bottle, in its own words", async (kind, word, undone) => {
    const before = { ...bottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 };
    const after = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 2 };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: after, events: [historyEvent(1, { kind, before, after })] })))); const undo = vi.fn();
    await act(async () => root.render(render(undo, { shown: { bottle: after, custodyLocationId: id(30) } })));
    expect(container.textContent).toContain(`${word} · 750 → 0 ml`);
    await act(async () => named(`Undo ${undone}`).click());
    expect(container.textContent).toContain("Puts 750 ml back in this bottle"); expect(container.textContent).toContain("lists it as sealed again");
    expect(named("Put 750 ml back").disabled).toBe(true);
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => named("Put 750 ml back").click());
    expect(undo).toHaveBeenCalledOnce(); expect(undo.mock.calls[0][0]).toMatchObject({ action: "write_off", command: { kind: "undo", restoreMl: 750, restoreStatus: "sealed" } });
  });
  it("puts a part-full open bottle back as open, and never calls it a whole bottle", async () => {
    const before = { ...bottle, status: "open" as const, remainingMl: 400, stateVersion: 1 };
    const after = { ...bottle, status: "closed" as const, remainingMl: 0, stateVersion: 2 };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture({ bottle: after, events: [historyEvent(1, { kind: "write_off", before, after })] })))); const undo = vi.fn();
    await act(async () => root.render(render(undo, { shown: { bottle: after, custodyLocationId: id(30) } }))); await act(async () => named("Undo write-off").click());
    expect(container.textContent).toContain("lists it as open again"); expect(container.textContent).not.toMatch(/whole.bottle/i);
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); await act(async () => named("Put 400 ml back").click());
    expect(undo).toHaveBeenCalledOnce(); expect(undo.mock.calls[0][0]).toMatchObject({ action: "write_off", command: { kind: "undo", restoreMl: 400, restoreStatus: "open", reversalOfOperationKey: historyEvent().operationKey } });
  });
  it("offers no undo while the card shows another version, place, lot or size of the bottle", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture()))); const undo = vi.fn(), now = shownBy(historyFixture());
    for (const shown of [{ ...now, bottle: { ...now.bottle, stateVersion: 3 } }, { ...now, custodyLocationId: id(31) }, { ...now, bottle: { ...now.bottle, lotId: id(77) } }, { ...now, bottle: { ...now.bottle, wineId: id(78) } }, { ...now, bottle: { ...now.bottle, capturedCapacityMl: 1500 } }]) {
      await act(async () => root.render(render(undo, { shown }))); expect(container.textContent).toContain("Refresh stock above"); expect(named("Undo 125 ml pour").disabled).toBe(true);
    }
    await act(async () => root.render(render(undo))); expect(container.textContent).not.toContain("Refresh stock above"); expect(named("Undo 125 ml pour").disabled).toBe(false);
  });
  it("moves focus to the check, back when it is dismissed, and says why the server refused one for good", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(historyFixture()))); await act(async () => root.render(render()));
    await act(async () => named("Undo 125 ml pour").click()); expect(document.activeElement?.textContent).toBe("Undo the 125 ml pour");
    const check = container.querySelector('[aria-label="Check the undo"]')!; expect(check.textContent).toContain("750 → 625 ml"); expect(check.textContent).toContain("doesn’t show whether a pour was on the house");
    await act(async () => named("Don’t undo").click()); expect(document.activeElement).toBe(named("Undo 125 ml pour"));
    await act(async () => root.render(render(undefined, { refusedUndos: { [historyEvent().operationKey]: "A later count covers this bottle, so this can no longer be undone." } })));
    expect(container.textContent).toContain("A later count covers this bottle"); expect(named("Undo 125 ml pour")).toBeUndefined(); expect(named("Undo 225 ml waste")).toBeDefined();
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
