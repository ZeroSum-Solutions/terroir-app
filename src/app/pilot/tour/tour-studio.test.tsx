import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import type { AskPanelProps, CountPanelProps, TourPanelProps, WineDetailProps } from "./types";
import { TourStudio } from "./tour-studio";

vi.mock("motion/react", () => ({
  motion: {
    button: ({ children, whileTap: _tap, transition: _transition, ...dom }: Record<string, unknown>) =>
      createElement("button", dom, children as ReactNode),
  },
}));

// Panels are replaced by small stand-ins that drive the shell through the same props.
function stub(name: string) {
  return function StubPanel(props: TourPanelProps) {
    const wine = props.wines.find((item) => item.id === "A1")!;
    return (
      <section data-panel={name}>
        <p data-testid="a1">{wine.bottles}</p>
        <button type="button" onClick={() => props.propose("A1", "drink", 1)}>Log A1</button>
        <button type="button" onClick={() => props.openWine("A1")}>Show A1</button>
      </section>
    );
  };
}
vi.mock("./cellar-panel", () => ({ CellarPanel: stub("cellar") }));
vi.mock("./atlas-panel", () => ({ AtlasPanel: stub("atlas") }));
vi.mock("./insights-panel", () => ({ InsightsPanel: stub("insights") }));
vi.mock("./overview-panel", () => ({ OverviewPanel: stub("overview") }));
vi.mock("./service-panel", () => ({ ServicePanel: stub("service") }));
vi.mock("./count-panel", () => ({
  isCounted: (wine: { id: string }, entries: Record<string, { submitted?: boolean }>) => Boolean(entries[wine.id]?.submitted),
  CountPanel: (props: CountPanelProps) => (
    <section data-panel="count">
      <p data-testid="a1">{props.wines.find((item) => item.id === "A1")!.bottles}</p>
      <p data-testid="entry">{JSON.stringify(props.entries.A1 ?? null)}</p>
      <button type="button" onClick={() => props.setEntries({ A1: { expected: 5, value: 2, reason: "Breakage" } })}>Add reason</button>
      <button type="button" onClick={() => props.propose("A1", "count", 2)}>Count A1</button>
    </section>
  ),
}));
vi.mock("./wine-detail", () => ({
  WineDetail: ({ wine, size }: WineDetailProps) => <p data-testid="detail">{wine.name} · {size} ml</p>,
}));
vi.mock("./ask-panel", () => ({
  AskPanel: ({ query, remember }: AskPanelProps) => (
    <button type="button" onClick={() => remember("where is A1")}>Query: {query || "none"}</button>
  ),
}));

const byText = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text);
const navLabels = (root: ParentNode) =>
  [...root.querySelectorAll('nav[aria-label="Tour screens"] button')].map((item) => item.textContent?.trim());
const current = (root: ParentNode) =>
  root.querySelector('nav[aria-label="Tour screens"] [aria-current="page"]')?.textContent?.trim();
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>("dialog")].at(-1) ?? null;
const a1 = () => document.querySelector('[data-testid="a1"]')?.textContent;
const logItems = () => [...document.querySelectorAll('[role="log"] li')].map((item) => item.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function switchRole(name: string) {
  await click(document.querySelector('button[aria-label^="Switch role"]')!);
  await click([...dialog()!.querySelectorAll("button")].find((item) => item.textContent?.startsWith(name))!);
}

/** A full mouse or touch press on one element: down, up, then click. */
async function press(target: Element) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("sample cellar tour shell", () => {
  it("starts as the collector and switching role changes the screens", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    expect(navLabels(root)).toEqual(["Cellar", "Atlas", "Insights"]);
    expect(current(root)).toBe("Cellar");
    expect(root.textContent).toContain("Sample collection");

    await switchRole("Staff");
    expect(dialog()).toBeNull();
    expect(navLabels(root)).toEqual(["Service", "Cellar"]);
    expect(current(root)).toBe("Service");
    expect(root.querySelector('[data-panel="service"]')).not.toBeNull();
    expect(root.textContent).toContain("Sample venue");

    await switchRole("Owner");
    expect(navLabels(root)).toEqual(["Overview", "Insights", "Cellar", "Service", "Count"]);
    await click(byText("Count")!);
    expect(current(root)).toBe("Count");
    expect(root.querySelector('[data-panel="count"]')).not.toBeNull();
  });

  it("confirms a change on the sample cellar and logs it", async () => {
    await mount(<TourStudio currentYear={2026} />);
    expect(a1()).toBe("5");
    await click(byText("Log A1")!);
    const sheet = dialog()!;
    expect(sheet.open).toBe(true);
    expect(sheet.textContent).toContain("Log one bottle?");
    expect(sheet.textContent).toContain("Bin A1");
    expect(sheet.textContent).toContain("5 → 4 sealed");
    expect(sheet.textContent).toContain("Only the sample cellar will change.");

    await click(byText("Confirm")!);
    expect(dialog()).toBeNull();
    expect(a1()).toBe("4");
    expect(logItems()).toEqual(["Bottle logged in bin A1. Now 4 sealed bottles."]);
    expect(byText("Undo")).toBeUndefined();
  });

  it("adds an item to the log for every confirmed change, even an identical one", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(byText("Log A1")!);
    await click(byText("Confirm")!);
    const first = document.querySelector('[role="log"] li')!;
    await click(byText("Log A1")!);
    await click(byText("Confirm")!);
    expect(logItems()).toEqual(["Bottle logged in bin A1. Now 4 sealed bottles.", "Bottle logged in bin A1. Now 3 sealed bottles."]);
    expect(document.querySelector('[role="log"] li')).toBe(first);
    expect(document.querySelector('[role="log"]')!.getAttribute("aria-relevant")).toBe("additions");
  });

  it("returns focus to the control the change began from after Confirm", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const opener = byText("Log A1")!;
    opener.focus();
    await click(opener);
    await click(byText("Confirm")!);
    expect(document.activeElement).toBe(opener);
  });

  it("falls back to the workspace when the change disabled its control", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    const opener = byText("Log A1")!;
    opener.focus();
    await click(opener);
    opener.disabled = true;
    await click(byText("Confirm")!);
    expect(document.activeElement).toBe(root.querySelector("#tour-workspace"));
  });

  it("asks for a reason before a count can change stock", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await switchRole("Manager");
    await click(byText("Count A1")!);
    expect(dialog()!.textContent).toContain("Check the quantity");
    await click(dialog()!.querySelector('button[aria-label="Close"]')!);
    expect(dialog()).toBeNull();

    await click(byText("Add reason")!);
    await click(byText("Count A1")!);
    expect(dialog()!.textContent).toContain("Update the count?");
    expect(dialog()!.textContent).toContain("Reason · Breakage");
    await click(byText("Confirm")!);
    expect(a1()).toBe("2");
    expect(JSON.parse(document.querySelector('[data-testid="entry"]')!.textContent!)).toMatchObject({ submitted: true });
  });

  it("stacks sheets: Escape steps back, the backdrop closes everything", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(document.querySelector('button[aria-label^="Switch role"]')!);
    await click(byText("Reset demo")!);
    expect(dialog()!.textContent).toContain("Restore all 15 sample wines");
    expect(dialog()!.querySelector('button[aria-label="Back"]')).not.toBeNull();

    await act(async () => { dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(dialog()!.textContent).toContain("Switch role");
    expect(dialog()!.querySelector('button[aria-label="Back"]')).toBeNull();

    await press(dialog()!);
    expect(dialog()).toBeNull();
  });

  it("closes a sheet when a backdrop press ends, not when it starts", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const roles = document.querySelector<HTMLButtonElement>('button[aria-label^="Switch role"]')!;
    roles.focus();
    await click(roles);
    const sheet = dialog()!;
    // The press has begun on the backdrop: the sheet and the control under the finger are untouched.
    await act(async () => {
      sheet.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      sheet.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(dialog()).toBe(sheet);
    // The gesture ends: the click lands on the dialog, closes it and nothing else receives it.
    const under = vi.fn();
    roles.addEventListener("click", under);
    await act(async () => {
      sheet.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      sheet.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    // Releasing the press closes nothing: the click that follows decides.
    expect(dialog()).toBe(sheet);
    await act(async () => { sheet.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(dialog()).toBeNull();
    expect(under).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(roles);
  });

  it("keeps a sheet open when a press starts inside it and is released on the backdrop", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(document.querySelector('button[aria-label^="Switch role"]')!);
    const sheet = dialog()!;
    const inside = sheet.querySelector('button[aria-label="Close"]')!.parentElement!;
    await act(async () => { inside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    await act(async () => { sheet.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(dialog()).toBe(sheet);
    // A bare click with no press on the backdrop (a stray synthetic click) does not close it either.
    await act(async () => { sheet.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(dialog()).toBe(sheet);
  });

  it("keeps a sheet open when a press starts on the backdrop and is released inside the sheet", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(document.querySelector('button[aria-label^="Switch role"]')!);
    const sheet = dialog()!;
    const inside = sheet.querySelector('button[aria-label="Close"]')!.parentElement!;
    await act(async () => {
      sheet.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      inside.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      // The browser reports the click on the nearest common ancestor, which is the dialog.
      sheet.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(dialog()).toBe(sheet);
    // The next full backdrop press still closes it.
    await press(sheet);
    expect(dialog()).toBeNull();
  });

  it("hands focus back to the control that opened each sheet as the sheets close", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const roles = document.querySelector<HTMLButtonElement>('button[aria-label^="Switch role"]')!;
    roles.focus();
    await click(roles);
    const reset = byText("Reset demo")!;
    reset.focus();
    await click(reset);
    expect(document.querySelectorAll("dialog")).toHaveLength(2);

    await click(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!);
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(document.activeElement).toBe(reset);

    await click(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(roles);
  });

  it("reset restores the starting cellar and the collector view", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await switchRole("Staff");
    await click(byText("Log A1")!);
    await click(byText("Confirm")!);
    expect(a1()).toBe("4");
    await click(document.querySelector('button[aria-label^="Switch role"]')!);
    await click(byText("Reset demo")!);
    await click([...dialog()!.querySelectorAll("button")].filter((item) => item.textContent === "Reset demo").at(-1)!);
    expect(dialog()).toBeNull();
    expect(a1()).toBe("5");
    expect(current(root)).toBe("Cellar");
    expect(logItems()).toEqual(["Sample cellar reset."]);
  });

  it("opens wine details and the Ask sheet, which remembers its query", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(byText("Show A1")!);
    expect(document.querySelector('[data-testid="detail"]')?.textContent).toBe("Brisolet · 150 ml");
    await click(dialog()!.querySelector('button[aria-label="Close"]')!);

    await click(document.querySelector('button[aria-label="Ask Terroir"]')!);
    expect(dialog()!.textContent).toContain("Query: none");
    await click(byText("Query: none")!);
    expect(dialog()!.textContent).toContain("Query: where is A1");
  });

  it("moves focus to the workspace after a screen switch", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(byText("Atlas")!);
    await act(async () => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(root.querySelector("#tour-workspace"));
  });
});
