import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PhysicalJournal } from "@/domains/custody/physical-recovery";
import { OperationRecovery } from "./operation-recovery";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

const entry = (status: PhysicalJournal["status"], action: "service" | "begin_count" | "materialize", kind = "pour") =>
  ({ status, request: { action, command: { kind } } }) as unknown as PhysicalJournal;
async function show(journal: PhysicalJournal | null, props: { summary?: string; busy?: boolean; notice?: string; saidBelow?: string } = {}) {
  await act(async () => root.render(<OperationRecovery journal={journal} busy={false} blocked={false} notice="" retry={() => {}} abandon={() => {}} {...props} />));
}
const said = () => host.querySelector('[role="status"]')!.textContent;

it("says once what was recorded, also after a reload when no message is left", async () => {
  await show(entry("confirmed", "service"), { summary: "150 ml poured from Rosé", notice: "Recorded." });
  expect(host.textContent).toBe("150 ml poured from Rosé. Recorded."); expect(said()).toBe(host.textContent);
  await show(entry("confirmed", "service"), { summary: "150 ml poured from Rosé" });
  expect(host.textContent).toBe("150 ml poured from Rosé. Recorded.");
  await show(entry("confirmed", "begin_count"), { notice: "Count started. Stock has not changed yet." });
  expect(host.textContent).toBe("Count started. Stock has not changed yet.");
  await show(entry("confirmed", "materialize"));
  expect(host.textContent).toBe("Bottles set up");
});

it("never calls an unanswered or refused entry recorded, whatever summary it is given", async () => {
  for (const status of ["uncertain", "stale", "conflict"] as const) {
    await show(entry(status, "service"), { summary: "150 ml poured from Rosé" });
    expect(host.textContent).not.toMatch(/poured|Recorded\./);
  }
});

it("says after a reload what a refused undo or count was refused for, and still that stock changed for the others", async () => {
  await show({ ...entry("stale", "service", "undo"), refusalCode: "PHYSICAL_REVERSAL_INVALID" });
  expect(host.textContent).toContain("Not recorded: this can’t be undone"); expect(host.textContent).not.toContain("changed first");
  await show({ ...entry("stale", "service"), refusalCode: "PHYSICAL_COUNT_DELIVERY_REVERSED" });
  expect(host.textContent).toContain("Not recorded: a delivery in this count was taken back or replaced"); expect(host.textContent).not.toContain("changed first");
  await show(entry("stale", "service")); expect(host.textContent).toContain("Not recorded: stock changed first");
});

it("keeps the page at the bottle for a pour, and comes up only when it was not confirmed", async () => {
  const focus = vi.spyOn(HTMLElement.prototype, "focus"), scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  try {
    await show(entry("uncertain", "service"), { busy: true, notice: "Sending…" });
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true }); expect(focus).toHaveBeenCalledTimes(1);
    await show(entry("confirmed", "service"), { notice: "Recorded." }); expect(scroll).not.toHaveBeenCalled();
    await show(entry("uncertain", "service"), { busy: true }); await show(entry("uncertain", "service")); expect(scroll).toHaveBeenCalledTimes(1);
    await show(entry("uncertain", "service", "open"), { busy: true }); expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
  } finally { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); }
});

it("only announces an outcome the screen already shows, and still shows one that needs a next step", async () => {
  const card = () => host.querySelector('[aria-label="Last entry"]')!.className;
  await show(entry("confirmed", "begin_count"), { saidBelow: "count", notice: "Count started." });
  expect(card()).toBe("sr-only"); expect(said()).toBe("Count started.");
  await show(entry("uncertain", "begin_count"), { saidBelow: "count" }); expect(card()).toContain("border-risk-ink");
  await show(null, { saidBelow: "count", notice: "Discarded. Stock is reloading; enter it again once it shows." });
  expect(card()).not.toContain("sr-only"); expect(said()).toContain("Discarded.");
});

it("moves focus to the screen's own card when the outcome is shown there, never leaving it on hidden words", async () => {
  const heading = document.createElement("h3"); heading.id = "count"; heading.tabIndex = -1; document.body.append(heading);
  try {
    await show(entry("confirmed", "begin_count"), { saidBelow: "count" });
    await show(entry("confirmed", "begin_count"), { saidBelow: "count", busy: true });
    expect(document.activeElement).toBe(host.querySelector('[role="status"]')); expect(host.querySelector("section")!.className).not.toContain("sr-only");
    await show(entry("confirmed", "service"), { saidBelow: "count", notice: "Recorded." });
    expect(document.activeElement).toBe(heading);
  } finally { heading.remove(); }
});
