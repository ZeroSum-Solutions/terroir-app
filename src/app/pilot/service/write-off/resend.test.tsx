import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { readSent } from "@/domains/custody/service-sent";
import { endScreens, later, leave, mount, pourFor, sealed, server, session, startScreens, tell, tick, type Screen } from "./service-screen.test-helper";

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
const INVALID = { code: "PHYSICAL_COMMAND_INVALID", status: 400 }, LOOK = "Look in this bottle’s history", CLEAR = "Clear this entry", CHECK = "Check and send again";
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const records = () => readSent(localStorage, id(90), scope).records;
const writeOff = async (screen: Screen) => { await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); };
const TAKE = "Take this bottle out of stock";
const confirmClear = async (screen: Screen) => { const box = screen.container.querySelector<HTMLInputElement>('[aria-label="An entry the server won’t check"] input[type="checkbox"]')!; await act(async () => box.click()); };

describe("a request that may have been sent before", () => {
  it("has a way out when no try arrived and the server then refuses the request itself, also after a reload", async () => {
    const db = server(["never-arrived", INVALID]); let screen = await mount(); await writeOff(screen); await screen.press(TAKE); await screen.press(CHECK);
    expect(screen.said()).not.toContain("Not recorded:"); expect(screen.find("Discard and reload stock")).toBeUndefined();
    await leave(); screen = await mount(); await screen.settle(); expect(screen.find(CLEAR)).toBeUndefined();
    await later(); await screen.press(LOOK); expect(screen.find(CLEAR)!.disabled).toBe(true); expect(journal()).not.toBeNull();
    expect(screen.container.querySelector('[aria-label="An entry the server won’t check"] label')!.textContent).toContain("Take all 750 ml of Wine, bottle 000007 out of stock, broken");
    await confirmClear(screen); await screen.press(CLEAR);
    expect(journal()).toBeNull(); expect(records()).toEqual([]); expect(db.sent).toHaveLength(2); expect(document.activeElement).not.toBe(document.body);
    if (!screen.find("Broken")) await screen.pressIn(sealed.bottleId, "Broken or bad");
    await screen.press("Broken"); await screen.press(TAKE); expect(db.events).toHaveLength(1); expect(screen.said()).toContain("Recorded.");
  });
  it("finds the entry in the history when an earlier try was recorded after all, and offers no way to clear it", async () => {
    const db = server(["lost", INVALID]), screen = await mount(); await writeOff(screen); await screen.press(TAKE); await screen.press(CHECK);
    await screen.press(LOOK); expect(screen.find(CLEAR)).toBeUndefined(); expect(screen.said()).toContain("Recorded."); expect(journal()).toMatchObject({ status: "confirmed" }); expect(records()).toEqual([]);
    expect(db.events).toHaveLength(1); expect(db.sent).toHaveLength(2); expect(document.activeElement).not.toBe(document.body);
  });
  it("has a way out when the history holds the entry with another result, without asking for it again", async () => {
    const db = server(["lost", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.press(CHECK);
    const other = { ...db.events[0].after, remainingMl: 250 }; db.events[0] = { ...db.events[0], after: other }; db.stock.set(bottle.bottleId, other); await later();
    await screen.press(LOOK); expect(screen.said()).toContain("with a different result"); expect(screen.find(CLEAR)!.disabled).toBe(true);
    await confirmClear(screen); await screen.press(CLEAR); expect(journal()).toBeNull(); expect(records()).toEqual([]);
    expect(screen.said()).toContain("don’t enter it again"); expect(screen.said()).not.toContain("enter it again once"); expect(screen.find("Record pour on the house")).toBeUndefined(); expect(document.activeElement).not.toBe(document.body);
    await writeOff(screen); await screen.press(TAKE); expect(db.events).toHaveLength(2);
  });
  it("looks again when the entry is cleared, so one recorded in between is found instead", async () => {
    const db = server(["never-arrived", INVALID]), screen = await mount(); await writeOff(screen); await screen.press(TAKE); await screen.press(CHECK); await later(); await screen.press(LOOK); await confirmClear(screen);
    // The first try was only slow.
    await fetch("/api/pilot/service", { method: "POST", body: db.bodies[0] }); await screen.press(CLEAR);
    expect(db.events).toHaveLength(1); expect(journal()).toMatchObject({ status: "confirmed" }); expect(screen.said()).toContain("Recorded.");
  });
  it("marks a pour found in the history, once, when the person asks for it", async () => {
    const db = server(["lost", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.press(CHECK); await screen.press(LOOK);
    expect(db.comps).toHaveLength(0); await screen.press("Mark as on the house"); expect(db.comps).toEqual([expect.objectContaining({ pourEventId: db.events[0].eventId, reason: "guest" })]);
  });
  it("clears a mark only on the person's word, keeps the pour, and never sends that mark again", async () => {
    const db = server(["ok", "never-arrived", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle(); await screen.press(CHECK);
    expect(screen.find(LOOK)).toBeUndefined(); expect(screen.find(CLEAR)!.disabled).toBe(true); expect(screen.text()).toContain("Losses and comps");
    await later(); await confirmClear(screen); await screen.press(CLEAR); expect(journal()).toBeNull(); expect(records()[0].outcome).toBe("refused");
    expect(screen.find("Mark as on the house")).toBeUndefined(); expect(screen.find("Record pour on the house")).toBeUndefined(); expect(db.events).toHaveLength(1); expect(db.sent).toHaveLength(3);
  });

  it("never lets the late refusal of an older try settle a newer one", async () => {
    const db = server([INVALID, "lost"]), a = await mount(), b = await mount(), late = db.hold("write_off");
    await writeOff(a); await a.tap(TAKE); await tell(); await b.press(CHECK); expect(db.events).toHaveLength(1);
    late(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(journal()!.status).toBe("uncertain"); expect(journal()).toMatchObject({ attempt: 2 });
    for (const tab of [a, b]) { expect(tab.said()).not.toContain("Not recorded"); expect(tab.find("Discard and reload stock")).toBeUndefined(); expect(tab.find(CHECK)!.disabled).toBe(false); }
    await a.press(CHECK); expect(db.events).toHaveLength(1); expect(a.said()).toContain("Recorded.");
  });
  it("takes a receipt over a refusal, whichever came first", async () => {
    const db = server(["ok", { code: "PHYSICAL_STALE_STATE" }]), a = await mount(), b = await mount(), receipt = db.hold("write_off");
    await writeOff(a); await a.tap(TAKE); await tell(); await b.press(CHECK); expect(journal()).toMatchObject({ status: "stale" });
    receipt(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(journal()).toMatchObject({ status: "confirmed" }); expect(db.events).toHaveLength(1); for (const tab of [a, b]) { expect(tab.said()).toContain("Recorded."); expect(tab.find("Discard and reload stock")).toBeUndefined(); }
  });
  it("says so when an entry that was cleared turns out to be recorded", async () => {
    const db = server(["ok", { code: "PHYSICAL_STALE_STATE" }]), a = await mount(), b = await mount(), receipt = db.hold("write_off");
    await writeOff(a); await a.tap(TAKE); await tell(); await b.press(CHECK); await b.press("Discard and reload stock"); expect(journal()).toBeNull();
    receipt(); await a.settle(); await tell(); await b.settle(); expect(journal()).toMatchObject({ status: "confirmed" }); expect(a.said()).toContain("Recorded."); expect(a.said()).not.toContain("reload the page");
  });
  it("sends one mark when both tabs ask for it, and stops neither", async () => {
    const db = server(); const a = await mount(); await pourFor(a, "Guest"); db.live.failStock = true; await a.press("Record pour on the house"); db.live.failStock = false; await a.press("Refresh stock");
    const b = await mount(); await b.settle(); const mark = db.hold("comp");
    // B hasn't heard that A started.
    await a.tap("Mark as on the house"); await b.press("Mark as on the house"); expect(db.actions()).toEqual(["service", "comp"]);
    expect(b.text()).not.toContain("reload the page"); mark(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(db.comps).toHaveLength(1); for (const tab of [a, b]) { expect(tab.said()).toMatch(/recorded and marked as on the house\.|on the house \(Guest\)\. Recorded\./); expect(tab.find("Mark as on the house")).toBeUndefined(); }
  });
  it("sends no mark from a tab that hasn't heard the pour was left as an ordinary one, and says why", async () => {
    const db = server(); const a = await mount(); await pourFor(a, "Guest"); db.live.failStock = true; await a.press("Record pour on the house"); db.live.failStock = false; await a.press("Refresh stock");
    const b = await mount(); await b.settle(); await b.press("Leave as an ordinary pour"); await a.press("Mark as on the house");
    expect(db.actions()).toEqual(["service"]); expect(a.said()).toContain("already left as an ordinary pour"); expect(a.said()).not.toContain("already started"); expect(records()[0].outcome).toBe("left"); expect(journal()).toMatchObject({ status: "confirmed" });
  });
  it("keeps a pour on the house when its slow answer arrives after the other tab marked it", async () => {
    const db = server(), a = await mount(), b = await mount(), answer = db.hold("service"); await pourFor(a, "Guest"); await a.tap("Record pour on the house"); await tell();
    await b.press(CHECK); const mark = db.hold("comp"); await b.tap("Mark as on the house"); expect(db.actions()).toEqual(["service", "service", "comp"]);
    answer(); await tick(); expect(records()).toHaveLength(1); expect(records()[0]).toMatchObject({ mark: { reason: "guest" }, receipt: { eventId: db.events[0].eventId } }); expect(journal()).toMatchObject({ status: "uncertain", request: { action: "comp" } });
    mark(); await b.settle(); await tell(); await a.settle(); await b.settle(); expect(db.comps).toHaveLength(1); expect(records()[0].outcome).toBe("marked");
  });
});

it("doesn't call a refused entry one that may be recorded", async () => {
  server([{ code: "PHYSICAL_STALE_STATE" }]); const screen = await mount(); await writeOff(screen); await screen.press(TAKE);
  expect(screen.said()).toContain("Not recorded: stock changed"); expect(screen.card(sealed.bottleId).textContent).not.toMatch(/may already be recorded|Check and send again/);
});
it("says this device couldn't save the receipt, and marks the pour once it can", async () => {
  const db = server(), screen = await mount(); await pourFor(screen, "Guest");
  const real = window.localStorage; let full = true;
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ get length() { return real.length; }, key: real.key.bind(real), getItem: real.getItem.bind(real), removeItem: real.removeItem.bind(real), clear: real.clear.bind(real),
    setItem: (key: string, value: string) => { if (full && key.includes(":service-sent:") && value.includes('"receipt"')) throw new DOMException("full", "QuotaExceededError"); real.setItem(key, value); } } as Storage);
  await screen.press("Record pour on the house"); await screen.settle(); if (screen.find("Mark as on the house")) await screen.press("Mark as on the house");
  expect(db.comps).toHaveLength(0); expect(screen.said()).toContain("couldn’t save"); expect(screen.said()).not.toContain("already started");
  full = false; await screen.press("Mark as on the house"); expect(db.comps).toHaveLength(1);
});
it("marks losses as behind for an entry it only heard of after another one took its place", async () => {
  const db = server(["ok", "never-arrived"]), a = await mount(), b = await mount();
  const today = [...b.container.querySelectorAll("button")].find(item => item.textContent === "Today")!; await act(async () => today.click()); await b.settle();
  const lossesOf = () => [...b.container.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Losses and comps"))!.textContent!;
  expect(lossesOf()).not.toContain("out of date"); await pourFor(a, "Guest"); await a.press("Record pour on the house"); await a.settle(); expect(db.actions()).toEqual(["service", "comp"]);
  await tell(); await b.settle(); expect(lossesOf()).toContain("may be out of date"); expect(b.card(bottle.bottleId).textContent).toContain("275 ml");
});
it("records nothing while access is being checked again", async () => {
  const db = server(), screen = await mount(); await writeOff(screen); const form = screen.find(TAKE)!.closest("form")!;
  const stock = db.hold("stock"); await session({ reason: "visibility" });
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await tick();
  expect(db.sent).toEqual([]); expect(journal()).toBeNull(); expect(records()).toEqual([]);
  stock(); await screen.settle(); await screen.press(TAKE); expect(db.events).toHaveLength(1);
});
it("takes over what another tab sent while this one was reading stock again, and isn't stopped by it", async () => {
  const db = server(["ok", "lost"]), a = await mount(), b = await mount(); await pourFor(a, "Guest");
  const stock = db.hold("stock"); await a.tap("Record pour on the house"); await tell();
  await b.settle(); await b.press("Mark as on the house"); await tell(); stock(); await a.settle();
  expect(db.actions()).toEqual(["service", "comp"]); expect(a.said()).not.toContain("reload the page"); expect(a.find("Mark as on the house")).toBeUndefined();
  await a.press(CHECK); expect(db.comps).toHaveLength(1); expect(db.actions()).toEqual(["service", "comp", "comp"]);
});
/** Storage that refuses some writes until told otherwise. */
function refusing(refused: (key: string, value: string) => boolean) {
  const real = window.localStorage, state = { on: true };
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ get length() { return real.length; }, key: real.key.bind(real), getItem: real.getItem.bind(real), removeItem: real.removeItem.bind(real), clear: real.clear.bind(real),
    setItem: (key: string, value: string) => { if (state.on && refused(key, value)) throw new DOMException("full", "QuotaExceededError"); real.setItem(key, value); } } as Storage);
  return state;
}
it("copies how a mark ended before an older entry is checked and takes its place", async () => {
  const db = server(["never-arrived"]); let screen = await mount(); await writeOff(screen); await screen.press(TAKE);
  const [key, value] = Object.entries({ ...localStorage }).find(([name]) => name.includes(":service-sent:"))!; await leave(); localStorage.clear();
  screen = await mount(); await screen.settle(); const full = refusing((name, text) => name.includes(":service-sent:") && text.includes('"outcome":"marked"'));
  await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle(); expect(db.comps).toHaveLength(1); expect(records()[0].outcome).toBeUndefined();
  localStorage.setItem(key, value); await tell(); await screen.settle();
  await screen.press("Check this entry"); expect(db.sent).toHaveLength(3); expect(screen.said()).toContain("couldn’t save");
  full.on = false; await screen.press("Check this entry"); expect(db.sent).toHaveLength(4);
  expect(records().find(record => record.mark)!.outcome).toBe("marked"); expect(screen.find("Leave as an ordinary pour")).toBeUndefined();
});
