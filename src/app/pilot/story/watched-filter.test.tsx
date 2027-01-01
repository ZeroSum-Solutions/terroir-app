import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { ana, barolo, otherField, pretendStory, settle, uuid } from "./story.test-helper";
import { WatchedWines } from "./watched-wines";

afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); otherField().remove(); });

const [gavi, soave] = [uuid(901), uuid(902)];
const rows = () => [...document.querySelectorAll("li")];
const wineNames = () => rows().map((row) => row.querySelector("a")?.textContent);

function typeIn(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function setupThree(withPostOnBarolo = true) {
  const server = pretendStory(ana);
  server.story.addWine(gavi, "Tenuta Alba", "Gavi");
  server.story.addWine(soave, "Villa Verde", "Soave");
  for (const [n, wineId] of [barolo, gavi, soave].entries()) {
    await server.story.as(ana).run({ version: 1, accountId: ana, operationKey: uuid(6000 + n), command: { kind: "watch", wineId } });
  }
  if (withPostOnBarolo) server.post();
  await mount(<WatchedWines />);
  await settle();
  return server;
}

describe("filtering watched wines", () => {
  it("filters watched wines by producer or name, mounts the live region early, and clears inline with focus preserved", async () => {
    await setupThree(false);
    expect(document.querySelector('[role="group"][aria-label="Watched wine updates"]')).toBeNull();
    const liveStatus = document.querySelector('[role="search"] [aria-live="polite"]')!;
    expect(liveStatus).not.toBeNull();
    expect(liveStatus.textContent).toBe("");

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Filter watched wines"]')!;
    await typeIn(input, "alba");
    expect(wineNames()).toEqual(["Tenuta Alba Gavi"]);
    expect(liveStatus.textContent).toBe("Showing 1 of 3 watched wines.");

    await typeIn(input, "missing wine");
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).toContain("No watched wine matches this filter.");
    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Clear filter")!;
    await click(clearBtn);
    expect(input.value).toBe("");
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(input);

    await typeIn(input, "soave");
    expect(wineNames()).toEqual(["Villa Verde Soave"]);
    await click(document.querySelector<HTMLButtonElement>('button[aria-label="Clear watched wine search"]')!);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(rows()).toHaveLength(3);
  });

  it("filters to wines with new activity, cross-filters counts, and restores focus if toggling off hides the pill", async () => {
    await setupThree(true);
    const group = document.querySelector('[role="group"][aria-label="Watched wine updates"]')!;
    expect(group.textContent).toContain("All (3)");
    expect(group.textContent).toContain("With new (1)");

    const byPrefix = (prefix: string) => [...group.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith(prefix))!;
    await click(byPrefix("With new"));
    expect(wineNames()).toEqual(["Invented Estate Barolo"]);

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Filter watched wines"]')!;
    await typeIn(input, "gavi");
    expect(rows()).toHaveLength(0);
    expect(byPrefix("With new").textContent).toBe("With new (0)");

    const allButton = byPrefix("All");
    allButton.focus();
    await click(allButton);
    expect(wineNames()).toEqual(["Tenuta Alba Gavi"]);
    expect(document.querySelector('[role="group"][aria-label="Watched wine updates"]')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("hides the filter bar when only one wine is watched", async () => {
    const server = pretendStory(ana);
    await server.story.as(ana).run({ version: 1, accountId: ana, operationKey: uuid(6100), command: { kind: "watch", wineId: barolo } });
    await mount(<WatchedWines />);
    await settle();
    expect(document.querySelector('[role="search"][aria-label="Filter watched wines"]')).toBeNull();
  });
});
