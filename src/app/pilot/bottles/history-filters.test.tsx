import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { undoCommand, type OwnBottle } from "@/domains/pilot/bottles/port";
import { click, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import {
  actorOf, ana, button, CELLAR, drink, fill, GIFT, leave, lines, press, pretendBottles, RACK, settle, status, text, TINTO,
} from "./bottles-test-helpers";

let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

async function open(bottleId: string = bottle) {
  const page = await mount(<BottleHistory bottleId={bottleId} />);
  await settle();
  return page;
}

const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
const searchInput = () => document.querySelector<HTMLInputElement>('input[type="search"]');
const selectByLabel = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((item) => item.textContent === labelText);
  return label ? document.querySelector<HTMLSelectElement>(`#${CSS.escape(label.htmlFor)}`) : null;
};

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseSelect(labelText: string, value: string) {
  await act(async () => {
    const select = selectByLabel(labelText)!;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function readHistory(bottleId: string = bottle) {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottleId });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value;
}

describe("BottleHistory search, category filters, and order toggle", () => {
  it("hides controls when only one line is loaded", async () => {
    await open();
    expect(lines()).toHaveLength(1);
    expect(searchInput()).toBeNull();
    expect(selectByLabel("Filter lines")).toBeNull();
    expect(selectByLabel("Order")).toBeNull();
  });

  it("filters by folded search and category, hides undone lines with Active only, and reverses order cleanly", async () => {
    server.bottles.move(bottle, CELLAR);
    server.bottles.put(bottle, RACK);
    const beforeOpen = (await readHistory()).bottle;
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: beforeOpen.state.version, preservation: "none" });
    const beforePour = (await readHistory()).bottle;
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: beforePour.state.version, remainingMl: 750, amountMl: 150 });
    const afterPour = await readHistory();
    const pourEntry = afterPour.rows.find((entry) => entry.kind === "pour")!;
    await server.run(ana, undoCommand(afterPour.bottle as OwnBottle, pourEntry)!);
    await server.run(ana, {
      kind: "add_claim",
      bottleId: bottle,
      claim: { ...GIFT, words: "From Élodie at the château" },
    });

    await open();
    // 8 lines: Added, Moved, Put in Hall rack, Opened, Left Hall rack, Poured 150 ml (undone), Put back 150 ml, Received as a gift.
    expect(text()).toContain("The oldest line comes first, after any line without a date.");
    expect([...selectByLabel("Filter lines")!.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "All lines (8)",
      "Active only (7)",
      "You recorded (1)",
      "Opening & pours (3)",
      "Storage & moves (4)",
    ]);

    // Active only excludes the undone pour line.
    await chooseSelect("Filter lines", "active");
    expect(lines()).toHaveLength(7);
    expect(lines().some((line) => line.dataset.over === "true")).toBe(false);

    // You recorded shows only the owner claim, and folded search matches diacritics.
    await chooseSelect("Filter lines", "owner");
    expect(titles()).toEqual(["Received as a gift"]);
    await chooseSelect("Filter lines", "all");
    await typeSearch("elodie chateau");
    expect(titles()).toEqual(["Received as a gift"]);
    expect(text()).toContain("Showing 1 of 8 loaded lines");

    // Inline clear button clears search and returns focus to the input.
    const clearBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Clear history search"]')!;
    expect(clearBtn.className).toContain("min-h-11");
    await click(clearBtn);
    expect(searchInput()!.value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(lines()).toHaveLength(8);

    // Newest first reverses the displayed order and updates the subtitle.
    const oldestOrder = titles();
    await chooseSelect("Order", "newest");
    expect(text()).toContain("The newest line comes first, before any line without a date.");
    expect(titles()).toEqual([...oldestOrder].reverse());

    // Non-matching search shows empty state with Clear search, preserving newest order.
    await typeSearch("nonexistent-term");
    expect(lines()).toHaveLength(0);
    expect(text()).toContain("No loaded line matches this search.");
    await press("Clear search");
    expect(document.activeElement).toBe(searchInput());
    expect(lines()).toHaveLength(8);
    expect(selectByLabel("Order")!.value).toBe("newest");
  });

  it("guides to Show later lines on paginated empty matches, scrolls newest-first prepends into view, and recovers focus on empty/failed pages", async () => {
    await drink(server, bottle, 101);
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 101, remainingMl: 650, amountMl: 175 });
    await open();

    // Search for something that matches nothing even across page 2 -> Show later lines fails first (focuses Try again), then succeeds with 0 matches (focuses search input).
    await typeSearch("no-such-provenance-term");
    expect(lines()).toHaveLength(0);
    expect(text()).toContain("Show later lines");

    server.next = ["lost"];
    await press("Show later lines");
    expect(document.activeElement).toBe(button("Try again"));
    expect(text()).toContain("Try again below to load later lines");

    await press("Try again");
    expect(lines()).toHaveLength(0);
    expect(document.activeElement).toBe(searchInput());
  });

  it("scrolls newly prepended lines into view when loading later lines in newest-first order", async () => {
    await drink(server, bottle, 101);
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 101, remainingMl: 650, amountMl: 175 });
    await open();

    await chooseSelect("Order", "newest");
    await typeSearch("175 ml");
    expect(lines()).toHaveLength(0);

    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    await press("Show later lines");
    expect(titles()).toEqual(["Poured 175 ml"]);
    expect(document.activeElement).toBe(lines()[0]);
    expect(lines()[0].textContent).toContain("Undo");
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("notes when a newly recorded action is hidden by active filters instead of saying it is further down", async () => {
    server.bottles.move(bottle, CELLAR);
    const beforeOpen = (await readHistory()).bottle;
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: beforeOpen.state.version, preservation: "none" });
    await open(bottle);

    // Filter to Storage & moves, then record a pour -> status should explain it is hidden by filters.
    await chooseSelect("Filter lines", "storage");
    await press("Pour or throw away");
    await fill({ fate: "pour" });
    await fill({ amount: "150" });
    await press("Save");
    expect(status()).toContain("Clear filters to see it in the list.");
    expect(status()).not.toContain("further down");
  });
});
