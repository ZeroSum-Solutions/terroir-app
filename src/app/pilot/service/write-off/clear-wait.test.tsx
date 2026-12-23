import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { physicalRecoveryKey, readPhysicalJournal } from "@/domains/custody/physical-recovery";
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
const INVALID = { code: "PHYSICAL_COMMAND_INVALID", status: 400 }, LOOK = "Look in this bottle’s history", CLEAR = "Clear this entry", CHECK = "Check and send again", TAKE = "Take this bottle out of stock";
const JOURNAL = physicalRecoveryKey(id(90), scope, "service");
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const card = (screen: Screen) => screen.container.querySelector<HTMLElement>('[aria-label="An entry the server won’t check"]')!;
const box = (screen: Screen) => card(screen).querySelector<HTMLInputElement>('input[type="checkbox"]');
const timer = (screen: Screen) => card(screen).querySelector('[role="timer"]')?.textContent ?? "";
const clear = async (screen: Screen) => { await act(async () => box(screen)!.click()); await screen.press(CLEAR); };
async function rejected(replies: Parameters<typeof server>[0] = ["never-arrived", INVALID]) {
  const db = server(replies), screen = await mount(); await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); await screen.press(TAKE); await screen.press(CHECK); return { db, screen };
}

it("clears only what two looks, both started two minutes after the last try, didn't find", async () => {
  const { screen } = await rejected(); await screen.press(LOOK);
  expect(screen.find(CLEAR)).toBeUndefined(); expect(timer(screen)).toMatch(/in 1 min|in 2 min/); expect(screen.said()).toContain("look again once the wait is over");
  await later(60_000); expect(timer(screen)).toMatch(/in (1 min|\d+ s)\./); await screen.press(LOOK); expect(screen.find(CLEAR)).toBeUndefined();
  // A look from before the wait ended doesn't count, however long ago it was.
  await later(61_000); expect(timer(screen)).toBe(""); expect(screen.said()).toContain("The wait is over"); expect(screen.find(CLEAR)).toBeUndefined();
  await screen.press(LOOK); expect(card(screen).textContent).not.toContain("enter it again"); await clear(screen);
  expect(journal()).toBeNull(); expect(screen.said()).toContain("how much the bottle holds now"); expect(screen.said()).not.toContain("enter it again");
});
it("still finds a slow try at once while it waits", async () => {
  const { db, screen } = await rejected(); await screen.press(LOOK); await fetch("/api/pilot/service", { method: "POST", body: db.bodies[0] });
  await screen.press(LOOK); expect(journal()).toMatchObject({ status: "confirmed" }); expect(db.events).toHaveLength(1);
});
it("starts the wait over when another tab tries again", async () => {
  const { screen } = await rejected(["never-arrived", INVALID, INVALID]), other = await mount(); await other.settle();
  await later(110_000); await other.press(CHECK); await tell(); await later(15_000); await screen.press(LOOK);
  expect(journal()).toMatchObject({ attempt: 3, rejected: true }); expect(screen.find(CLEAR)).toBeUndefined(); expect(timer(screen)).not.toBe("");
});
it.each([["is missing", undefined], ["is later than the clock now says", 3_600_000]])("starts the wait now when the time of the last try %s", async (_what, ahead) => {
  await rejected(); await leave(); const { sentAt: _sent, ...old } = JSON.parse(localStorage.getItem(JOURNAL)!);
  localStorage.setItem(JOURNAL, JSON.stringify({ ...old, ...(ahead ? { sentAt: Date.now() + ahead } : {}) })); const from = Date.now(), screen = await mount(); await screen.settle();
  const { sentAt } = JSON.parse(localStorage.getItem(JOURNAL)!); expect(sentAt).toBeGreaterThanOrEqual(from); expect(sentAt).toBeLessThanOrEqual(Date.now());
  await screen.press(LOOK); expect(screen.find(CLEAR)).toBeUndefined(); await later(); await screen.press(LOOK); await clear(screen); expect(journal()).toBeNull();
});
it("lets a mark be cleared only on a word given after the wait", async () => {
  const db = server(["ok", "never-arrived", INVALID]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle(); await screen.press(CHECK);
  expect(box(screen)?.disabled ?? true).toBe(true); await later(); expect(box(screen)!.disabled).toBe(false); await clear(screen); expect(journal()).toBeNull(); expect(db.comps).toHaveLength(0);
});
