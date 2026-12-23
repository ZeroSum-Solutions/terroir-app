import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { stockTurnName } from "@/domains/custody/stock-turn";
import { endScreens, mount, sealed, server, startScreens, tick, type Screen } from "./service-screen.test-helper";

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
const TAKE = "Take this bottle out of stock", DISCARD = "Discard and reload stock";
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const writeOff = async (screen: Screen) => { await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); };

it("shows that it waits for another tab, takes no other press meanwhile, and then sends once", async () => {
  const db = server(), screen = await mount(); await writeOff(screen); let release!: () => void;
  void navigator.locks.request(stockTurnName(id(90), scope), {}, () => new Promise<void>(done => { release = done; }));
  await screen.tap(TAKE); await act(async () => { await new Promise(done => setTimeout(done, 350)); });
  expect(screen.said()).toContain("Another tab is busy. This waits for it"); expect(screen.find(TAKE)!.disabled).toBe(true); expect(db.sent).toEqual([]);
  await act(async () => release()); await tick(); await screen.settle(); expect(db.events).toHaveLength(1); expect(screen.said()).not.toContain("Another tab is busy");
});
it("doesn't say that nothing was sent for a press that sends nothing", async () => {
  server([{ code: "PHYSICAL_STALE_STATE" }]); const screen = await mount(); await writeOff(screen); await screen.press(TAKE);
  const locks = navigator.locks; Object.defineProperty(navigator, "locks", { configurable: true, value: { request: () => { throw new Error("busy"); } } });
  await screen.press(DISCARD); expect(screen.said()).toContain("nothing was changed"); expect(screen.said()).not.toContain("nothing was sent"); expect(journal()).toMatchObject({ status: "stale" });
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks }); await screen.press(DISCARD); expect(journal()).toBeNull();
});
