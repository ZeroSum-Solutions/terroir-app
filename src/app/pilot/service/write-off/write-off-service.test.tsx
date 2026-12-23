import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle } from "@/domains/custody/fixtures.test-helper";
import { COMP_REASONS, WRITE_OFF_REASONS } from "@/domains/custody/write-off";
import { endScreens, leave, mount, pourFor, sealed, server, startScreens, undoFirst, type Screen } from "./service-screen.test-helper";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _complete,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
beforeEach(startScreens);
afterEach(endScreens);
const choose = async (screen: Screen, label: string, day: string) => { const input = [...screen.container.querySelectorAll("label")].find(item => item.textContent?.startsWith(label))!.querySelector("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, day); input.dispatchEvent(new Event("input", { bubbles: true })); }); };
const lossesOf = (screen: Screen) => [...screen.container.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Losses and comps"))!.textContent!;

describe("broken or bad", () => {
  it.each(WRITE_OFF_REASONS)("records %s from an open bottle with the reason first and one confirm", async reason => {
    const { sent } = server(), screen = await mount();
    await screen.quick(bottle.bottleId, "write_off"); expect(screen.find("Take this bottle out of stock")).toBeUndefined();
    await screen.press(reason[0].toUpperCase() + reason.slice(1));
    const confirm = screen.find("Take this bottle out of stock")!; expect(confirm.className).toContain("min-h-11");
    if (reason === "other") { expect(confirm.disabled).toBe(true); await screen.type("What happened?", "   "); expect(confirm.disabled).toBe(true); await screen.type("What happened?", " Label gone "); }
    expect(sent).toHaveLength(0); await screen.press("Take this bottle out of stock");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: "write_off", command: { kind: "write_off", reason, note: reason === "other" ? "Label gone" : null, bottleId: bottle.bottleId, expectedVersion: bottle.stateVersion, expectedRemainingMl: bottle.remainingMl } });
    expect(screen.text()).toContain("Wine written off. Recorded."); expect(screen.card(bottle.bottleId).textContent).toContain("Finished");
  });
  it("sends exactly the same request again after a lost answer, and says it may already be recorded", async () => {
    const { sent, bodies, events } = server(["lost"]), screen = await mount();
    await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); await screen.press("Take this bottle out of stock");
    expect(screen.text()).toContain("It may already be recorded"); expect(screen.text()).not.toContain("Not recorded yet");
    await screen.press("Check and send again"); expect(sent).toHaveLength(2); expect(bodies[1]).toBe(bodies[0]); expect(events).toHaveLength(1);
    expect(screen.text()).toContain("Wine written off. Recorded.");
  });
  it("keeps an unsent reason across a reload, and drops it when another action is chosen", async () => {
    const { sent } = server(); let screen = await mount();
    await screen.quick(bottle.bottleId, "write_off"); await screen.press("Corked"); await leave(); screen = await mount();
    expect(screen.find("Corked")!.getAttribute("aria-pressed")).toBe("true");
    await screen.pressIn(bottle.bottleId, "Waste"); await screen.pressIn(bottle.bottleId, "Broken or bad"); expect(screen.find("Corked")!.getAttribute("aria-pressed")).toBe("false"); expect(sent).toHaveLength(0);
  });
});

describe("sold the whole bottle", () => {
  it("is offered on a sealed bottle only, and takes one confirm", async () => {
    const { sent } = server(), screen = await mount();
    expect(screen.card(bottle.bottleId).querySelector('[data-bottle-action="sell_bottle"]')).toBeNull();
    await screen.quick(sealed.bottleId, "sell_bottle"); expect(sent).toHaveLength(0); await screen.press("Record bottle sold");
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ action: "write_off", command: { kind: "sell_bottle", bottleId: sealed.bottleId } }); expect(screen.text()).toContain("Whole bottle of Wine sold. Recorded.");
  });
});

describe("undo from history", () => {
  it.each([["sale", sealed, "Undo whole-bottle sale", "sealed"], ["write-off", bottle, "Undo write-off", "open"]] as const)("puts a %s back from the bottle's own card", async (_name, start, undo, status) => {
    const { sent, stock } = server(), screen = await mount();
    if (status === "sealed") { await screen.quick(start.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); }
    else { await screen.quick(start.bottleId, "write_off"); await screen.press("Spoiled"); await screen.press("Take this bottle out of stock"); }
    await screen.press("Done"); await screen.press("Bottle history"); await undoFirst(screen, undo);
    expect(sent[1]).toMatchObject({ action: "write_off", command: { kind: "undo", restoreStatus: status, reversalOfOperationKey: sent[0].operationKey, confirmsSameBottlePresent: true } });
    expect(stock.get(start.bottleId)).toMatchObject({ status, remainingMl: start.remainingMl });
    const card = screen.card(start.bottleId).textContent!; expect(card).toContain(status === "sealed" ? "Sealed" : "Open"); expect(card).toContain(`${start.remainingMl} ml`); expect(card).not.toContain("Finished bottle");
    expect(screen.said()).toContain("Recorded."); await screen.press("Bottle history"); expect(screen.find(undo)).toBeUndefined(); expect(screen.card(start.bottleId).textContent).toContain("Undone later.");
  });
  it("finds a finished bottle again after another one was chosen", async () => {
    const { sent } = server(), screen = await mount();
    await screen.quick(sealed.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); await screen.press("Done"); await screen.quick(bottle.bottleId, "history"); await screen.settle();
    expect(screen.card(sealed.bottleId)).toBeNull();
    await screen.press("Past bottles and their history"); await screen.press("Open in Service");
    expect(screen.card(sealed.bottleId).textContent).toContain("Finished"); await undoFirst(screen, "Undo whole-bottle sale");
    expect(sent.at(-1)).toMatchObject({ action: "write_off", command: { kind: "undo", bottleId: sealed.bottleId } });
    expect(screen.said()).toContain("Recorded."); expect(screen.card(sealed.bottleId).textContent).toContain("750 ml leftSealed");
  });
  it("says why a finished bottle can't be opened while stock is out of date", async () => {
    const db = server(), screen = await mount(); await screen.quick(sealed.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); await screen.press("Done");
    await screen.press("Past bottles and their history"); db.live.failStock = true; await screen.press("Refresh stock"); await screen.press("Open in Service");
    expect(screen.said()).toContain("the bottle can’t be opened"); expect(document.activeElement!.textContent).toContain("the bottle can’t be opened");
    db.live.failStock = false; await screen.press("Refresh stock"); await screen.press("Open in Service"); expect(screen.card(sealed.bottleId).textContent).toContain("Finished");
  });
});

describe("what a refusal means", () => {
  it("says a later count covers the bottle once the server refuses, and stops offering that undo", async () => {
    const { sent, live } = server(), screen = await mount(); await screen.quick(sealed.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); await screen.press("Done"); await screen.press("Bottle history");
    live.counted = true; await undoFirst(screen, "Undo whole-bottle sale");
    expect(sent).toHaveLength(2); expect(screen.said()).toContain("Not undone. A later count covers this bottle, so this can no longer be undone.");
    await screen.press("Discard and reload stock"); if (!screen.find("Refresh history")) await screen.press("Bottle history");
    expect(screen.card(sealed.bottleId).textContent).toContain("A later count covers this bottle, so this can no longer be undone."); expect(screen.find("Undo whole-bottle sale")).toBeUndefined();
  });
  it("takes a first 400 as not recorded, clears that entry with it, and keeps an earlier try unknown", async () => {
    const invalid = { code: "PHYSICAL_COMMAND_INVALID", status: 400 }, { sent } = server([invalid, "lost", invalid]), screen = await mount();
    await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); await screen.press("Take this bottle out of stock");
    expect(screen.said()).toContain("Not recorded: the server didn’t accept this entry"); expect(screen.find("Check and send again")).toBeUndefined();
    await screen.press("Discard and reload stock"); expect(screen.find("Take this bottle out of stock")).toBeUndefined(); expect(localStorage.getItem([...Object.keys(localStorage)].find(key => key.startsWith("terroir:service-form"))!)).not.toContain("broken");
    await screen.pressIn(sealed.bottleId, "Broken or bad"); await screen.press("Corked"); await screen.press("Take this bottle out of stock"); await screen.press("Check and send again");
    expect(sent).toHaveLength(3); expect(screen.said()).toContain("an earlier try may have been recorded"); expect(screen.said()).not.toContain("Not recorded:"); expect(screen.find("Discard and reload stock")).toBeUndefined();
  });
});

describe("the exact entry", () => {
  it("sends a note with any reason, and never one written for waste", async () => {
    const { sent } = server(), screen = await mount(); await screen.quick(bottle.bottleId, "waste"); await screen.type("Amount wasted", "20"); await screen.type("Why", "Dropped glass");
    await screen.pressIn(bottle.bottleId, "Broken or bad"); await screen.press("Other"); expect(screen.text()).not.toContain("Dropped glass"); expect([...screen.container.querySelectorAll("input")].map(item => item.value)).not.toContain("Dropped glass");
    expect(screen.find("Take this bottle out of stock")!.disabled).toBe(true); await screen.press("Broken"); await screen.type("Note", "Fell off the rail"); await screen.press("Take this bottle out of stock");
    expect(sent.map(request => request.command)).toEqual([expect.objectContaining({ kind: "write_off", reason: "broken", note: "Fell off the rail" })]);
  });
  it("names a sale whose answer was lost, after a reload too, and checks that same one", async () => {
    const { bodies, events } = server(["lost"]); let screen = await mount(); await screen.quick(sealed.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); await leave(); screen = await mount(); await screen.settle();
    expect(screen.text()).toMatch(/whole bottle[^|]*Wine, bottle 000007/i); await screen.press("Check and send again");
    expect(bodies[1]).toBe(bodies[0]); expect(events).toHaveLength(1); expect(screen.said()).toContain("Recorded."); expect(screen.card(sealed.bottleId).textContent).toContain("0 ml left");
  });
});

describe("losses after stock changes", () => {
  it("says the list is behind after a write-off and an undo, and leaves the undone entry out once loaded again", async () => {
    server(); const screen = await mount(); await choose(screen, "First day", "2026-10-13"); await choose(screen, "Last day", "2026-10-15"); await screen.press("Show these days"); expect(lossesOf(screen)).toContain("Nothing was recorded");
    await screen.quick(bottle.bottleId, "write_off"); await screen.press("Corked"); await screen.press("Take this bottle out of stock"); expect(lossesOf(screen)).toContain("may be out of date");
    await screen.press("Load again"); expect(lossesOf(screen)).toContain("400 ml"); expect(lossesOf(screen)).toContain("Corked"); expect(lossesOf(screen)).not.toContain("out of date");
    await screen.press("Done"); await screen.press("Bottle history"); await undoFirst(screen, "Undo write-off"); expect(lossesOf(screen)).toContain("may be out of date");
    await screen.press("Load again"); expect(lossesOf(screen)).toContain("Nothing was recorded"); expect(lossesOf(screen)).not.toContain("Corked");
  });
});

describe("on the house", () => {
  it.each(COMP_REASONS)("records the pour, then marks that pour for %s, from one confirm", async reason => {
    const { sent, comps, events } = server(), screen = await mount();
    await pourFor(screen, reason[0].toUpperCase() + reason.slice(1));
    if (reason === "other") { expect(screen.find("Record pour on the house")!.disabled).toBe(true); await screen.type("What happened?", "Birthday"); }
    await screen.press("Record pour on the house"); await screen.settle();
    expect(sent.map(request => request.action)).toEqual(["service", "comp"]); expect(comps.map(comp => comp.pourEventId)).toEqual([events[0].eventId]);
    expect(sent[1].command).toMatchObject({ kind: "comp", reason, note: reason === "other" ? "Birthday" : null, pourEventId: events[0].eventId, amountMl: 125 });
    expect(screen.text()).toContain("The pour is recorded and marked as on the house."); expect(screen.said()).toContain("The pour is recorded and marked as on the house.");
    expect(screen.card(bottle.bottleId).textContent).toContain("recorded and marked as on the house"); expect(document.activeElement!.closest("li")).toBe(screen.card(bottle.bottleId));
    await screen.press("Done"); expect(screen.find("Done")).toBeUndefined(); expect(sent).toHaveLength(2);
  });
  it("sends only the pour when nothing is on the house", async () => {
    const { sent } = server(), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("No"); await screen.press("Record pour"); expect(sent.map(request => request.action)).toEqual(["service"]);
  });
  it.each(["lost", "never-arrived"] as const)("says the pour is recorded when marking it was %s, and retries that same mark", async reply => {
    const { sent, bodies, comps, stock } = server(["ok", reply]); let screen = await mount();
    await pourFor(screen, "Staff"); await screen.press("Record pour on the house"); await screen.settle();
    expect(screen.text()).toContain("The pour of 125 ml is recorded."); expect(screen.text()).toContain("it won’t be marked twice");
    // Nothing offers the pour again, also after a reload, and no other bottle can take its place.
    expect([...screen.card(sealed.bottleId).querySelectorAll<HTMLButtonElement>("[data-bottle-action]")].map(item => item.disabled)).not.toContain(false);
    await leave(); screen = await mount(); expect(sent).toHaveLength(2); expect(screen.find("Record pour on the house")).toBeUndefined(); expect(screen.text()).toContain("The pour of 125 ml is recorded.");
    await screen.press("Check and send again"); expect(sent).toHaveLength(3); expect(bodies[2]).toBe(bodies[1]); expect(comps).toHaveLength(1);
    expect(stock.get(bottle.bottleId)!.remainingMl).toBe(bottle.remainingMl - 125); expect(screen.said()).toContain("The pour is recorded and marked as on the house."); expect(screen.text()).not.toMatch(/couldn’t confirm|isn’t marked/);
  });
  it("asks for the mark after the pour itself had to be checked", async () => {
    const { sent, bodies, comps } = server(["lost"]), screen = await mount(); await pourFor(screen, "Tasting"); await screen.press("Record pour on the house");
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("may already be recorded"); await screen.press("Check and send again"); await screen.settle();
    // Checked again rather than confirmed in one go, so the person presses for the mark.
    expect(sent.map(request => request.action)).toEqual(["service", "service"]); expect(screen.text()).toContain("isn’t marked as on the house yet"); await screen.press("Mark as on the house");
    expect(sent.map(request => request.action)).toEqual(["service", "service", "comp"]); expect(bodies[1]).toBe(bodies[0]); expect(comps).toHaveLength(1);
  });
  it("never marks a pour by itself on a page opened later: the card asks, and other bottles wait", async () => {
    const { sent, live } = server(); let screen = await mount(); await pourFor(screen, "Guest"); live.failStock = true; await screen.press("Record pour on the house");
    // Stock couldn’t refresh, so the mark is held back; the card says so instead of claiming it is on its way.
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("It isn’t marked as on the house yet (Guest). Stock couldn’t refresh. Press “Refresh stock” above, then mark it."); expect(screen.find("Mark as on the house")!.disabled).toBe(true);
    await leave(); live.failStock = false; screen = await mount(); await screen.settle();
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("It isn’t marked as on the house yet (Guest).");
    await screen.quick(sealed.bottleId, "write_off"); expect(screen.text()).toContain("it isn’t settled whether it’s on the house"); expect(screen.find("Mark as on the house")).toBeDefined();
    await screen.press("Mark as on the house"); expect(sent.map(request => request.action)).toEqual(["service", "comp"]);
  });
  it("can be left as an ordinary pour", async () => {
    const { sent, live } = server(); let screen = await mount(); await pourFor(screen, "Guest"); live.failStock = true; await screen.press("Record pour on the house"); await leave(); live.failStock = false; screen = await mount();
    await screen.press("Leave as an ordinary pour"); expect(screen.find("Mark as on the house")).toBeUndefined(); expect(sent).toHaveLength(1); expect(screen.text()).toContain("125 ml poured from Wine");
  });
  it.each(["POUR_COMP_EXISTS", "POUR_COMP_UNAVAILABLE"])("keeps the pour recorded when marking it is refused with %s, and never offers it again", async code => {
    const { sent } = server(["ok", { code }]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle();
    expect(screen.text()).toContain("The pour is recorded, but this didn’t mark it as on the house"); expect(screen.text()).not.toContain("Not recorded");
    await screen.press("Discard and reload stock"); expect(screen.text()).toContain("The pour is still in this bottle’s history"); expect(screen.text()).not.toContain("enter it again once it shows");
    expect(screen.find("Record pour on the house")).toBeUndefined(); expect(sent).toHaveLength(2);
  });
  it("marks nothing when the pour is refused", async () => {
    const { sent } = server([{ code: "PHYSICAL_STALE_STATE" }]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle();
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("Not recorded: stock changed"); expect(screen.text()).not.toContain("pour of 125 ml is recorded");
  });
});
