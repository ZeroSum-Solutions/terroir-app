import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { readSent } from "@/domains/custody/service-sent";
import { endScreens, leave, mount, sealed, server, startScreens } from "./service-screen.test-helper";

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
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const lot = (packageCount: number) => ({ lotId: id(40), packageCount, materializedCount: 0 });

it("has a way out when a delivery can't be set up any more, also for one kept without an answer, and records the next entry", async () => {
  const db = server(["never-arrived"]); db.live.lots = [lot(2)]; let screen = await mount(); await screen.press("Set up 2 bottles"); expect(journal()).toMatchObject({ status: "uncertain" });
  // Moved or sold in the meantime, and the page was closed.
  db.live.lots = []; await leave(); screen = await mount(); await screen.settle(); await screen.press("Check and send again");
  expect(journal()).toMatchObject({ status: "stale" }); expect(screen.said()).toContain("Not set up");
  await screen.press("Discard and reload stock"); expect(journal()).toBeNull(); expect(readSent(localStorage, id(90), scope).records).toEqual([]);
  expect(screen.said()).toContain("Discarded"); expect(screen.said()).not.toContain("enter it again");
  await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); await screen.press("Take this bottle out of stock"); expect(db.events).toHaveLength(1); expect(screen.said()).toContain("Recorded.");
});
it("sends nothing for more than 1,000 bottles, and says so", async () => {
  const db = server(); db.live.lots = [lot(1001)]; const screen = await mount(); await screen.press("Set up 1001 bottles");
  expect(db.sent).toEqual([]); expect(journal()).toBeNull(); expect(screen.said()).toContain("More than 1,000 bottles");
  db.live.lots = [lot(1000)]; await screen.press("Refresh stock"); await screen.press("Set up 1000 bottles"); expect(db.actions()).toEqual(["materialize"]); expect(screen.said()).toContain("Bottles set up");
});
