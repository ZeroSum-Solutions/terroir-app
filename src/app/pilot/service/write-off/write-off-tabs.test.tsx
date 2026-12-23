import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { readServiceForm, serviceFormKey } from "@/domains/custody/service-form";
import { readSent } from "@/domains/custody/service-sent";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import { endScreens, leave, mount, pourFor, sealed, server, session, startScreens, tell, tick, type Screen } from "./service-screen.test-helper";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _complete,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
let locks: ReturnType<typeof installTestLocks> | null = null;
beforeEach(startScreens);
afterEach(async () => { await endScreens(); locks?.remove(); locks = null; });
const records = () => readSent(localStorage, id(90), scope).records;
const NOT_MARKED = "isn’t marked as on the house yet";

// Browsers with the shared lock between tabs, and older ones without it: the answers must be the same.
describe.each([["with", true], ["without", false]])("two tabs, %s the browser's lock", (_name, locked) => {
  beforeEach(() => { if (locked) locks = installTestLocks(); });
  /** Tab A has confirmed a pour on the house; its answer is on its way. */
  async function pouring(replies: Parameters<typeof server>[0] = []) {
    const db = server(replies), a = await mount(), b = await mount(); const answer = db.hold("service");
    await pourFor(a, "Guest"); await a.tap("Record pour on the house"); expect(db.actions()).toEqual(["service"]);
    return { db, a, b, answer };
  }
  it("sends nothing new from the other tab while a pour has no answer, and still marks that pour once", async () => {
    const { db, a, b, answer } = await pouring();
    // B hasn't heard of it: what this device keeps is looked at right before sending.
    await b.quick(sealed.bottleId, "write_off"); for (const text of ["Broken", "Take this bottle out of stock"]) { b.find(text)?.click(); await tick(); }
    expect(db.sent).toHaveLength(1); expect(b.said()).toContain("so it can’t be sent yet");
    answer(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(db.events).toHaveLength(1); expect(db.comps.length).toBeLessThanOrEqual(1);
    if (!db.comps.length) { expect(a.text()).toContain(NOT_MARKED); const load = a.find("Load the other window’s entries"); if (load) await a.press("Load the other window’s entries"); await a.press("Mark as on the house"); }
    expect(db.comps).toEqual([expect.objectContaining({ pourEventId: db.events[0].eventId, amountMl: 125, reason: "guest" })]);
  });
  it("checks the same pour from the other tab without a second pour or a second mark", async () => {
    const { db, a, b, answer } = await pouring(); await tell();
    expect(b.text()).toContain("Pour 125 ml from Wine, bottle 000006, on the house (Guest)"); expect(b.said()).not.toContain(NOT_MARKED);
    await b.press("Check and send again"); expect(db.bodies[1]).toBe(db.bodies[0]); expect(db.events).toHaveLength(1);
    // B didn't confirm the pour itself, so it asks. A's own answer lands afterwards.
    expect(b.text()).toContain(NOT_MARKED); answer(); await a.settle(); await tell(); await a.settle(); await b.settle();
    if (!db.comps.length) await b.press("Mark as on the house");
    expect(db.events).toHaveLength(1); expect(db.comps).toHaveLength(1);
    await tell(); await a.settle(); await b.settle(); for (const tab of [a, b]) { expect(tab.find("Mark as on the house")).toBeUndefined(); expect(tab.text()).not.toContain(NOT_MARKED); }
  });
  it("marks what was confirmed, not what the other tab's form says by then", async () => {
    const { db, a, b, answer } = await pouring();
    const key = serviceFormKey(id(90), scope), edited = localStorage.getItem(key)!.replace('"amount":"125"', '"amount":"75"').replace('"reason":"guest"', '"reason":"staff"');
    expect(edited).toContain('"75"'); expect(edited).toContain('"staff"'); localStorage.setItem(key, edited); answer(); await a.settle(); await tell(); await a.settle(); await b.settle();
    if (!db.comps.length) { if (a.find("Load the other window’s entries")) await a.press("Load the other window’s entries"); expect(a.text()).toContain("The pour of 125 ml"); await a.press("Mark as on the house"); }
    expect(db.comps).toEqual([expect.objectContaining({ amountMl: 125, reason: "guest", note: null })]); expect(readServiceForm(localStorage, id(90), scope)!.forms[bottle.bottleId]).toMatchObject({ amount: "75", comp: { reason: "staff" } });
  });
  it("sends no mark once the other tab left it as an ordinary pour while stock was reloading", async () => {
    const { db, a, b, answer } = await pouring(), stock = db.hold("stock"); answer(); await tick();
    expect(a.text()).toContain("Stock is reloading. Then it’s marked"); expect(a.find("Mark as on the house")!.disabled).toBe(true); expect(a.find("Leave as an ordinary pour")!.disabled).toBe(true);
    // Only B hears of it, and its own stock read isn't held.
    await tell();
    await b.press("Leave as an ordinary pour"); expect(records()[0].outcome).toBe("left");
    stock(); await a.settle(); await tick(); expect(db.actions()).toEqual(["service"]); expect(db.comps).toHaveLength(0);
    await tell(); expect(a.text()).not.toContain("Marking it as on the house"); expect(a.text()).not.toContain(NOT_MARKED); expect(a.find("Mark as on the house")).toBeUndefined();
  });
  it("can't leave it as an ordinary pour once the other tab has started marking it", async () => {
    const { db, a, b, answer } = await pouring(), mark = db.hold("comp"); answer(); await vi.waitFor(() => expect(db.actions()).toEqual(["service", "comp"]));
    expect(a.text()).toContain("Marking it as on the house (Guest)…"); expect(a.find("Leave as an ordinary pour")).toBeUndefined();
    await tell(); expect(b.text()).toContain("We couldn’t confirm it was marked"); expect(b.find("Leave as an ordinary pour")).toBeUndefined();
    await b.press("Check and send again"); expect(db.bodies[2]).toBe(db.bodies[1]); mark(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(db.comps).toHaveLength(1); expect(records()[0].outcome).toBe("marked"); for (const tab of [a, b]) expect(tab.said()).toContain("The pour is recorded and marked as on the house.");
  });
  it("doesn't bring the pour's form back in the other tab once a refused mark is cleared", async () => {
    const { db, a, b, answer } = await pouring(["ok", { code: "POUR_COMP_EXISTS" }]); answer(); await a.settle(); await tell(); await a.settle(); await b.settle();
    expect(db.actions()).toEqual(["service", "comp"]); await a.press("Discard and reload stock"); await tell(); await a.settle(); await b.settle();
    if (b.find("Load the other window’s entries")) await b.press("Load the other window’s entries");
    for (const tab of [a, b]) { expect(tab.find("Record pour on the house")).toBeUndefined(); expect(tab.find("Mark as on the house")).toBeUndefined(); expect(tab.card(bottle.bottleId).textContent).not.toContain("changed since you started"); }
    expect(records()[0].outcome).toBe("refused"); expect(db.sent).toHaveLength(2);
  });
  it("never sends two entries that were confirmed in two tabs at the same moment", async () => {
    const db = server(), a = await mount(), b = await mount(); const one = db.hold("service"), two = db.hold("write_off");
    await pourFor(a, "Guest"); await tell(); if (b.find("Load the other window’s entries")) await b.press("Load the other window’s entries");
    await b.quick(sealed.bottleId, "write_off"); await b.tap("Broken"); await tell(); if (a.find("Load the other window’s entries")) await a.press("Load the other window’s entries");
    const press = (tab: Screen, text: string) => tab.find(text)?.click();
    if (!a.find("Record pour on the house")) await a.quick(bottle.bottleId, "pour");
    press(a, "Record pour on the house"); press(b, "Take this bottle out of stock"); await tick(); expect(db.sent.length).toBeLessThanOrEqual(1);
    one(); two(); await tick();
  });
});

describe("a pour on the house while things change around it", () => {
  it("keeps the mark for a press when access was checked again during the pour", async () => {
    const db = server(), screen = await mount(), answer = db.hold("service"); await pourFor(screen, "Guest"); await screen.tap("Record pour on the house");
    await session({ reason: "visibility" }); expect(screen.said()).toContain("We couldn’t confirm this was recorded"); expect(screen.said()).not.toContain("Sending…");
    // The old request is still open. Checking works at once, and its late answer changes nothing.
    await screen.press("Check and send again"); expect(db.bodies[1]).toBe(db.bodies[0]); answer(); await screen.settle();
    expect(db.events).toHaveLength(1); expect(db.comps).toHaveLength(0); expect(screen.text()).toContain(NOT_MARKED); await screen.press("Mark as on the house"); expect(db.comps).toHaveLength(1);
  });
  it("releases no newer request when an obsolete answer arrives", async () => {
    const db = server(), screen = await mount(), first = db.hold("service"), second = db.hold("service"); await pourFor(screen, "Guest"); await screen.tap("Record pour on the house");
    await session({ reason: "visibility" }); await screen.tap("Check and send again"); expect(db.sent).toHaveLength(2); first(); await tick();
    expect(screen.said()).toContain("Sending…"); const again = screen.find("Check and send again"); again?.click(); await tick(); expect(db.sent).toHaveLength(2);
    second(); await screen.settle(); expect(db.events).toHaveLength(1); expect(screen.text()).toContain(NOT_MARKED);
  });
  it("shows nobody else's unfinished mark, and gives it back to the person it belongs to", async () => {
    const db = server(), screen = await mount(); await pourFor(screen, "Guest"); db.live.failStock = true; await screen.press("Record pour on the house"); db.live.failStock = false;
    db.live.actorUserId = id(91); await session({ reason: "user" }); await screen.settle(); expect(screen.card(bottle.bottleId).textContent).toContain("275 ml"); expect(screen.text()).not.toMatch(/on the house yet|pour of 125 ml/); expect(screen.find("Mark as on the house")).toBeUndefined();
    db.live.actorUserId = id(90); await session({ reason: "user" }); await screen.settle(); expect(screen.text()).toContain(NOT_MARKED); expect(db.comps).toHaveLength(0);
    await screen.press("Mark as on the house"); expect(db.comps).toHaveLength(1);
  });
  it("keeps the mark when Service access is lost, says what it needs, and offers no way to remove it by accident", async () => {
    const db = server(), screen = await mount({ access: true }); await screen.settle(); await pourFor(screen, "Guest"); db.live.failStock = true; await screen.press("Record pour on the house"); db.live.failStock = false;
    db.live.service = false; await session(); await screen.settle();
    expect(screen.text()).toContain("Marking it needs Service access. Ask someone who has it, or leave it as an ordinary pour."); expect(screen.find("Mark as on the house")!.disabled).toBe(true); expect(screen.find("Leave as an ordinary pour")!.disabled).toBe(false);
    const remove = screen.find("Remove entry"); if (remove) await screen.press("Remove entry");
    expect(records()).toHaveLength(1); db.live.service = true; await session(); await screen.settle(); await screen.press("Mark as on the house"); expect(db.comps).toEqual([expect.objectContaining({ amountMl: 125, reason: "guest" })]);
  });
  it("still asks after someone else finished the bottle, whichever bottle is chosen", async () => {
    const db = server(); let screen = await mount(); await pourFor(screen, "Guest"); db.live.failStock = true; await screen.press("Record pour on the house"); await leave(); db.live.failStock = false;
    const left = db.stock.get(bottle.bottleId)!; db.stock.set(bottle.bottleId, { ...left, status: "closed", remainingMl: 0, stateVersion: left.stateVersion + 1 });
    screen = await mount(); await screen.settle(); await screen.quick(sealed.bottleId, "history"); await screen.settle();
    expect(screen.card(sealed.bottleId).textContent).not.toContain("The pour of 125 ml"); expect(screen.text()).toMatch(/The pour of 125 ml from (Wine|a bottle not listed right now), bottle [0-9a-f]+ is recorded\./);
    await screen.press("Mark as on the house"); expect(db.comps).toHaveLength(1); expect(db.actions()).toEqual(["service", "comp"]);
  });
  it("offers the mark again after a refresh that failed is followed by one that works, and never sends it itself", async () => {
    const db = server(), screen = await mount(); await pourFor(screen, "Guest"); db.live.failStock = true; await screen.press("Record pour on the house"); db.live.failStock = false;
    await screen.press("Refresh stock"); await screen.settle(); expect(db.actions()).toEqual(["service"]); expect(screen.said()).toContain(NOT_MARKED); expect(screen.find("Mark as on the house")!.disabled).toBe(false);
  });
});

describe("entries saved by the version before", () => {
  const seed = (form: object, action: string) => localStorage.setItem(`terroir:service-form:v1:${id(90)}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`,
    `{"version":1,"actorUserId":"${id(90)}","scope":${JSON.stringify(scope)},"selectedId":"${bottle.bottleId}","forms":{"${bottle.bottleId}":${JSON.stringify({ bottle, action, amount: "125", reason: "", sameBottlePresent: false, preservationMethod: "none", ...form })},"${sealed.bottleId}":${JSON.stringify({ bottle: sealed, action: "open", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "argon" })}}}`);
  it("opens an ordinary one with its bottle, amount and the other entries, and sends it without a mark", async () => {
    seed({}, "pour"); const db = server(), screen = await mount(); await screen.settle();
    expect(screen.container.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!.value).toBe("125"); expect(readServiceForm(localStorage, id(90), scope)!.forms[sealed.bottleId].preservationMethod).toBe("argon");
    await screen.press("Record pour"); expect(db.actions()).toEqual(["service"]); expect(db.sent[0].command).toMatchObject({ kind: "pour", amountMl: 125 }); expect(records()).toHaveLength(0);
  });
  it("opens one with the old mark in the form, and uses a key of its own when it is confirmed", async () => {
    seed({ comp: { operationKey: id(77), reason: "staff", note: "" } }, "pour"); const db = server(), screen = await mount(); await screen.settle(); expect(db.sent).toHaveLength(0);
    await screen.press("Record pour on the house"); await screen.settle(); expect(db.comps).toHaveLength(1); expect(db.sent[1].operationKey).not.toBe(id(77));
  });
  it("keeps one that says two things for a person to decide, and sends neither", async () => {
    seed({ comp: { operationKey: id(77), reason: "guest", note: "" } }, "open"); const db = server(), screen = await mount(); await screen.settle(); const raw = localStorage.getItem(serviceFormKey(id(90), scope));
    for (const text of ["Open this bottle", "Record pour", "Record pour on the house"]) { const found = screen.find(text); if (found) expect(found.disabled).toBe(true); }
    expect(screen.card(bottle.bottleId).textContent).toMatch(/on the house/); expect(localStorage.getItem(serviceFormKey(id(90), scope))).toBe(raw); expect(db.sent).toHaveLength(0);
  });
});
