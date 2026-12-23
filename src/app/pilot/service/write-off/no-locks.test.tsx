import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { physicalRecoveryKey, readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { readSent, sentPrefix } from "@/domains/custody/service-sent";
import { endScreens, leave, mount, pourFor, sealed, server, startScreens } from "./service-screen.test-helper";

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
const removeLocks = () => { Reflect.deleteProperty(navigator, "locks"); };
const journal = () => { const read = readPhysicalJournal(localStorage, id(90), scope, "service"); if (!read.ok) throw new Error(read.reason); return read.journal; };
const UPDATE = "Update the browser";
const buttonsOf = (root: ParentNode, kinds: string[]) => kinds.map(kind => root.querySelector<HTMLButtonElement>(`[data-bottle-action="${kind}"]`)!);

it("records nothing in a browser without locks between tabs, says why, and still shows stock and history", async () => {
  removeLocks(); const db = server(); db.live.lots = [{ lotId: id(40), packageCount: 2, materializedCount: 0 }]; const screen = await mount();
  expect(screen.said()).toContain(UPDATE);
  for (const action of buttonsOf(screen.card(bottle.bottleId), ["pour", "write_off"])) { expect(action.disabled).toBe(true); await act(async () => action.click()); }
  expect(screen.find("Set up 2 bottles")!.disabled).toBe(true);
  const history = buttonsOf(screen.card(sealed.bottleId), ["history"])[0]; expect(history.disabled).toBe(false); await act(async () => history.click()); await screen.settle();
  expect(screen.card(sealed.bottleId).textContent).toContain("This bottle’s history"); expect(screen.text()).toContain("400 ml");
  expect(db.sent).toEqual([]); expect(journal()).toBeNull();
});
it("doesn't send a form that was already filled in, or check, clear or settle what is waiting", async () => {
  const db = server(["never-arrived"]); let screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); expect(db.sent).toHaveLength(1);
  const bad = `${sentPrefix(id(90), scope)}${id(999)}`; localStorage.setItem(bad, "{"); const before = { ...localStorage };
  await leave(); removeLocks(); screen = await mount(); await screen.settle();
  expect(screen.said()).toContain(UPDATE);
  for (const text of ["Check and send again", "Clear the unreadable copy"]) { const found = screen.find(text)!; expect(found.disabled).toBe(true); await act(async () => found.click()); }
  const form = screen.container.querySelector("form"); if (form) await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await screen.settle();
  expect(db.sent).toHaveLength(1); expect({ ...localStorage }).toEqual(before);
});
it("doesn't mark a pour, or leave it as an ordinary one", async () => {
  const db = server(); let screen = await mount(); await pourFor(screen, "Guest"); db.live.failStock = true; await screen.press("Record pour on the house"); db.live.failStock = false; await screen.press("Refresh stock");
  await leave(); removeLocks(); screen = await mount(); await screen.settle();
  for (const text of ["Mark as on the house", "Leave as an ordinary pour"]) expect(screen.find(text)!.disabled).toBe(true);
  expect(screen.text()).toContain(UPDATE); expect(db.actions()).toEqual(["service"]); expect(readSent(localStorage, id(90), scope).records[0].outcome).toBeUndefined();
  expect(localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))).toContain('"confirmed"');
});
