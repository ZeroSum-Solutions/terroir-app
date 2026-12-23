import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { physicalRecoveryKey, readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { noteConfirmed } from "@/domains/custody/service-attempts";
import { readSent } from "@/domains/custody/service-sent";
import { endScreens, later, leave, mount, pourFor, sealed, server, startScreens, tell, type Screen } from "./service-screen.test-helper";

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
const INVALID = { code: "PHYSICAL_COMMAND_INVALID", status: 400 }, LOOK = "Look in this bottle’s history", CLEAR = "Clear this entry", CHECK = "Check and send again", DISCARD = "Discard and reload stock", FINISH = "Finish clearing";
const POUR = "Record pour on the house", JOURNAL = physicalRecoveryKey(id(90), scope, "service");
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const records = () => readSent(localStorage, id(90), scope).records;
const confirmClear = async (screen: Screen) => { const box = screen.container.querySelector<HTMLInputElement>('[aria-label="An entry the server won’t check"] input[type="checkbox"]')!; await act(async () => box.click()); };
/** Storage that refuses some changes until told otherwise. Removing is a change to null. */
function refusing(refused: (key: string, value: string | null) => boolean) {
  const real = window.localStorage, state = { on: true }, check = (key: string, value: string | null) => { if (state.on && refused(key, value)) throw new DOMException("full", "QuotaExceededError"); };
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ get length() { return real.length; }, key: real.key.bind(real), getItem: real.getItem.bind(real), clear: real.clear.bind(real),
    removeItem: (key: string) => { check(key, null); real.removeItem(key); }, setItem: (key: string, value: string) => { check(key, value); real.setItem(key, value); } } as Storage);
  return state;
}
/** A pour on the house that never arrived and that the server then won't take. */
async function rejectedPour() {
  const db = server(["never-arrived", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press(POUR); await screen.press(CHECK); return { db, screen };
}

describe("clearing that was interrupted", () => {
  it.each([["its record", (key: string, value: string | null) => key.includes(":service-sent:") && value === null], ["the entry itself", (key: string, value: string | null) => key === JOURNAL && value === null]])
  ("is finished after a reload when %s couldn't be removed, and nothing is sent from it", async (_what, refused) => {
    const { db, screen } = await rejectedPour(), full = refusing(refused); await later(); await screen.press(LOOK); await confirmClear(screen); await screen.press(CLEAR);
    expect(journal()).not.toBeNull(); expect(screen.find(CHECK)).toBeUndefined();
    full.on = false; await leave(); const again = await mount(); await again.settle();
    expect(journal()).toBeNull(); expect(records()).toEqual([]); expect(again.find(CHECK)).toBeUndefined(); expect(db.sent).toHaveLength(2);
  });
  it("can be finished by hand while the device keeps refusing", async () => {
    const { db, screen } = await rejectedPour(), full = refusing((key, value) => key.includes(":service-sent:") && value === null); await later(); await screen.press(LOOK); await confirmClear(screen); await screen.press(CLEAR);
    expect(screen.said()).toContain("hasn’t finished removing it"); full.on = false; await screen.press(FINISH); expect(journal()).toBeNull(); expect(records()).toEqual([]); expect(db.sent).toHaveLength(2); expect(document.activeElement).not.toBe(document.body);
  });
  it("keeps a mark that was cleared from being sent again", async () => {
    const db = server(["ok", "never-arrived", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press(POUR); await screen.settle(); await screen.press(CHECK);
    const full = refusing((key, value) => key === JOURNAL && value === null); await later(); await confirmClear(screen); await screen.press(CLEAR); expect(screen.find(CHECK)).toBeUndefined(); expect(screen.find("Mark as on the house")).toBeUndefined();
    full.on = false; await leave(); const again = await mount(); await again.settle(); expect(journal()).toBeNull(); expect(records()[0].outcome).toBe("refused"); expect(db.sent).toHaveLength(3); expect(db.comps).toHaveLength(0);
  });
});
describe("a refusal that can't be let go", () => {
  it("keeps the wish to mark the pour when the entry can't be changed", async () => {
    server([{ code: "PHYSICAL_STALE_STATE" }]); const screen = await mount(); await pourFor(screen, "Guest"); await screen.press(POUR);
    const full = refusing(key => key === JOURNAL); await screen.press(DISCARD); expect(journal()).toMatchObject({ status: "stale" }); expect(records()[0].mark).toMatchObject({ reason: "guest" });
    full.on = false; if (!screen.find(DISCARD) || screen.find(DISCARD)!.disabled) { await leave(); const again = await mount(); await again.settle(); await again.press(DISCARD); } else await screen.press(DISCARD); expect(journal()).toBeNull(); expect(records()).toEqual([]);
  });
  it("changes nothing when another tab recorded something this one hasn't heard of", async () => {
    server([{ code: "PHYSICAL_STALE_STATE" }]); const screen = await mount(); await pourFor(screen, "Guest"); await screen.press(POUR);
    noteConfirmed(localStorage, { ...journal()!.request, operationKey: id(777) }); await screen.press(DISCARD);
    expect(journal()).toMatchObject({ status: "stale" }); expect(records()).toHaveLength(1); expect(screen.said()).toContain("in another tab first, so nothing was changed");
    await tell(); await screen.press(DISCARD); expect(journal()).toBeNull(); expect(records()).toEqual([]); expect(screen.card(bottle.bottleId)).not.toBeNull(); expect(screen.card(sealed.bottleId)).not.toBeNull();
  });
});
