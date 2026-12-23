import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bottle } from "@/domains/custody/fixtures.test-helper";
import { endScreens, leave, mount, pourFor, sealed, server, startScreens, tell, undoFirst, type Screen } from "./service-screen.test-helper";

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
const LEAVE = "Leave as an ordinary pour", MARK = "Mark as on the house";
const losses = (screen: Screen) => [...screen.container.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Losses and comps"))!;
/** A pour given away that is recorded and still has to be marked. */
async function unmarked() {
  const db = server(), screen = await mount(); db.live.failStock = true; await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); return { db, screen };
}

it("offers to leave a pour as an ordinary one only when that can be done, and says what to press first", async () => {
  const { db, screen } = await unmarked();
  expect(screen.find(LEAVE)!.disabled).toBe(true); expect(screen.text()).toContain("Press “Refresh stock” above, then mark it or leave it.");
  db.live.failStock = false; await screen.press("Refresh stock"); expect(screen.find(LEAVE)!.disabled).toBe(false); await screen.press(LEAVE);
  expect(screen.find(MARK)).toBeUndefined(); expect(db.actions()).toEqual(["service"]);
});
it("reads stock again after an answer when another tab recorded something meanwhile", async () => {
  const db = server(["never-arrived", { code: "PHYSICAL_STALE_STATE" }]), a = await mount(), b = await mount();
  await a.quick(bottle.bottleId, "pour"); await a.type("Amount poured", "125"); await a.press("Record pour");
  // Tab a asks again and its refusal is slow. Tab b records that very pour, and then another bottle.
  const release = db.hold("service"); await tell(); await a.tap("Check and send again"); await b.press("Check and send again");
  await b.quick(sealed.bottleId, "write_off"); await b.press("Broken"); await b.press("Take this bottle out of stock"); await tell();
  release(); await a.settle(); expect(db.actions()).toEqual(["service", "service", "service", "write_off"]);
  expect(a.card(bottle.bottleId).textContent).toContain("275 ml");
});
it("counts an entry only in the days it was recorded, and one undone later not at all", async () => {
  const db = server(), screen = await mount(); await screen.quick(bottle.bottleId, "write_off"); await screen.press("Corked"); await screen.press("Take this bottle out of stock");
  await screen.press("Today"); expect(losses(screen).textContent).toContain("400 ml");
  const at = db.events[0].occurredAt, old = `${new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 19)}.000001Z`;
  db.events[0] = { ...db.events[0], occurredAt: old }; await screen.press("Load again"); expect(losses(screen).textContent).toContain("Nothing was recorded"); await screen.press("Last 7 days"); expect(losses(screen).textContent).toContain("400 ml");
  await screen.press("Done"); await screen.press("Bottle history"); await undoFirst(screen, "Undo write-off"); expect(db.events[1].occurredAt >= at).toBe(true);
  await screen.press("Load again"); expect(losses(screen).textContent).toContain("Nothing was recorded"); await leave();
});
