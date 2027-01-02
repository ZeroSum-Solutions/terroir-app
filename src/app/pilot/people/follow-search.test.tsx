import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PAGE_LIMIT } from "@/domains/pilot/people/port";
import { cleanup, click } from "@/test/render";
import { names, noLists, open, passOn, press, rows } from "./people-page.test-helper";
import { as, backToTab, button, follow, installPeopleServer, member, server, yes } from "./people.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const searchInput = (page: Element) => page.querySelector<HTMLInputElement>('input[placeholder="Name or @handle"]');
const clearSearchButton = (page: Element) => page.querySelector<HTMLButtonElement>('button[aria-label="Clear people search"]');

async function typeSearch(page: Element, value: string) {
  await act(async () => {
    const input = searchInput(page)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("FollowLists search and tab cues", () => {
  it("hides the search field with fewer than 2 loaded people and marks the active tab with a non-color check icon", async () => {
    const { page } = await open(async (ada) => {
      const bo = await member("bo_example", "Bo Example");
      await follow(bo, ada);
      await yes(ada, bo);
    });

    await press(page, "Followers");
    expect(searchInput(page)).toBeNull();
    expect(button(page, "Followers").querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(button(page, "Requests").querySelector('svg[aria-hidden="true"]')).toBeNull();
  });

  it("filters loaded followers by folded name or @handle, restores focus on clear, and resets search across tabs", async () => {
    const { page } = await open(async (ada) => {
      const rene = await member("rene_cellar", "René Étoile");
      const bo = await member("bo_example", "Bo Example");
      await follow(rene, ada);
      await follow(bo, ada);
      await yes(ada, rene);
      await yes(ada, bo);
    });

    await press(page, "Followers");
    expect(searchInput(page)).not.toBeNull();

    // Folded Latin diacritic search matches "René Étoile"
    await typeSearch(page, "rene etoile");
    expect(names(page, "Followers")).toEqual(["René Étoile"]);

    // Inline clear button has 44px target and restores focus to search input
    const clearBtn = clearSearchButton(page)!;
    expect(clearBtn.className).toContain("size-11");
    await click(clearBtn);
    expect(searchInput(page)!.value).toBe("");
    expect(document.activeElement).toBe(searchInput(page));
    expect(names(page, "Followers")).toHaveLength(2);

    // Handle search matches @bo_example, and switching tabs resets search
    await typeSearch(page, "@bo_example");
    expect(names(page, "Followers")).toEqual(["Bo Example"]);
    await press(page, "Following");
    expect(searchInput(page)).toBeNull();
  });

  it("keeps focus on Show earlier ones when a filtered page adds no matches and points to Try again if loading fails", async () => {
    const { page } = await open(async (ada) => {
      const rare = await member("rare_somm", "Rare Sommelier");
      await follow(rare, ada);
      for (let i = 0; i < PAGE_LIMIT * 2; i += 1) {
        await follow(await member(`guest_${i}`, `Guest ${i}`), ada);
      }
    });

    await typeSearch(page, "rare_somm");
    expect(rows(page, "Requests")).toHaveLength(0);
    expect(page.textContent).toContain("Show earlier ones to check further back");

    // Failed older read updates guidance to Try again
    server.onRead = noLists;
    await press(page, "Show earlier ones");
    expect(page.textContent).toContain("Try again below to load earlier ones");
    server.onRead = passOn;

    // Retry page 2: 0 matches and page 3 remains -> focus stays on Show earlier ones
    await press(page, "Try again");
    expect(rows(page, "Requests")).toHaveLength(0);
    const moreBtn = button(page, "Show earlier ones");
    moreBtn.focus();
    await press(page, "Show earlier ones");
    expect(names(page, "Requests")).toEqual(["Rare Sommelier"]);
    expect(document.activeElement).toBe(rows(page, "Requests")[0]);
  });

  it("keeps Clear search available when a background refresh empties a filtered list", async () => {
    let first!: Awaited<ReturnType<typeof member>>;
    let second!: Awaited<ReturnType<typeof member>>;
    const { ada, page } = await open(async (me) => {
      first = await member("anna_v", "Anna Vintner");
      second = await member("carl_v", "Carl Vintner");
      await follow(first, me);
      await follow(second, me);
    });

    await typeSearch(page, "Anna");
    expect(names(page, "Requests")).toEqual(["Anna Vintner"]);

    await as(first.account, { kind: "unfollow", memberId: ada.memberId });
    await as(second.account, { kind: "unfollow", memberId: ada.memberId });
    await backToTab();

    expect(page.textContent).toContain("Nobody is loaded in this list right now.");
    expect(button(page, "Clear search")).toBeTruthy();

    await press(page, "Clear search");
    expect(searchInput(page)).toBeNull();
    expect(page.textContent).toContain("Nobody is waiting for your answer.");
  });

  it("does not promise Try again when a filtered read returns not_ready", async () => {
    const { page } = await open(async (ada) => {
      for (let i = 0; i < PAGE_LIMIT + 2; i += 1) {
        await follow(await member(`notready_${i}`, `Member ${i}`), ada);
      }
    });

    await typeSearch(page, "no_such_person");
    expect(rows(page, "Requests")).toHaveLength(0);

    server.onRead = async () => Response.json({ code: "not_ready", message: "This part of Terroir is not ready yet." }, { status: 503 });
    await press(page, "Show earlier ones");
    expect(page.textContent).not.toContain("Try again below");
    expect(page.textContent).toContain("This part of Terroir is not ready yet.");
    server.onRead = passOn;
  });

  it("scrolls focus visibly when the final filtered page adds no matches", async () => {
    const { page } = await open(async (ada) => {
      for (let i = 0; i < PAGE_LIMIT + 2; i += 1) {
        await follow(await member(`final_${i}`, `Member ${i}`), ada);
      }
    });

    await typeSearch(page, "no_such_person");
    expect(rows(page, "Requests")).toHaveLength(0);

    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    const moreBtn = button(page, "Show earlier ones");
    moreBtn.focus();
    await press(page, "Show earlier ones");
    expect(document.activeElement).toBe(searchInput(page));
    expect(focusSpy).toHaveBeenCalledWith();
  });
});
