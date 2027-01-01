import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { ana, comeBack, content, estate, gate, mo, press, pretendLearn, publish, publishMany, run, settle } from "./learn.test-helper";
import { LessonList } from "./lesson-list";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>;
beforeEach(() => { server = pretendLearn(); router.replace.mockClear(); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open() {
  const page = await mount(<LessonList />);
  await settle();
  return page;
}

const titles = (page: Element) => [...page.querySelectorAll("li h2")].map((title) => title.textContent);

function typeIn(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("filtering the list of lessons", () => {
  it("mounts the live region before filtering and clears inline with focus preserved", async () => {
    await publish(server.learn, { title: "Barolo aging", summary: "Tannin and time." });
    await publish(server.learn, { title: "Our slope", summary: "Chalk soils." }, { kind: "producer", pageId: estate });
    const page = await open();
    expect(page.querySelector('[role="group"][aria-label="Reading status"]')).toBeNull();
    const status = page.querySelector('[role="search"] [role="status"]')!;
    expect(status).not.toBeNull();
    expect(status.textContent).toBe("");

    const input = page.querySelector<HTMLInputElement>('input[aria-label="Filter lessons"]')!;
    await typeIn(input, "chalk");
    expect(titles(page)).toEqual(["Our slope"]);
    expect(status.textContent).toBe("Showing 1 of 2 lessons.");

    await typeIn(input, "example estate");
    expect(titles(page)).toEqual(["Our slope"]);

    await typeIn(input, "nonexistent");
    expect(titles(page)).toEqual([]);
    expect(page.textContent).toContain("No lessons match this filter.");

    const clearFilter = [...page.querySelectorAll("button")].find((b) => b.textContent === "Clear filter")!;
    await click(clearFilter);
    expect(input.value).toBe("");
    expect(titles(page)).toEqual(["Our slope", "Barolo aging"]);
    expect(document.activeElement).toBe(input);

    await typeIn(input, "barolo");
    expect(titles(page)).toEqual(["Barolo aging"]);
    await click(page.querySelector<HTMLButtonElement>('button[aria-label="Clear lesson search"]')!);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(titles(page)).toEqual(["Our slope", "Barolo aging"]);
  });

  it("filters by reading status for a signed-in member and restores button focus after a same-account recheck", async () => {
    const first = await publish(server.learn, { title: "First lesson" });
    const second = await publish(server.learn, { title: "Second lesson" });
    await publish(server.learn, { title: "Third lesson" });
    await run(server.learn, ana, { kind: "finish", lessonId: first, version: 1 });
    await run(server.learn, ana, { kind: "finish", lessonId: second, version: 1 });
    await run(server.learn, mo, {
      kind: "revise",
      lessonId: second,
      expectedVersion: 1,
      note: "Updated tasting note",
      content: content({ title: "Second lesson", summary: "Revised summary" }),
    });
    server.signedIn = ana;

    const page = await open();
    const group = page.querySelector('[role="group"][aria-label="Reading status"]')!;
    expect(group.textContent).toContain("All (3)");
    expect(group.textContent).toContain("To read (2)");
    expect(group.textContent).toContain("Finished (1)");

    const byText = (label: string) => [...group.querySelectorAll("button")].find((b) => b.textContent?.startsWith(label))!;
    const finishedButton = byText("Finished");
    await click(finishedButton);
    expect(titles(page)).toEqual(["First lesson"]);

    finishedButton.focus();
    const hold = gate();
    server.nextRead = [hold.shut.then(() => null)];
    await comeBack();
    expect(group.closest("[inert]")).not.toBeNull();
    await hold.open();
    expect(group.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(finishedButton);

    await click(byText("To read"));
    expect(titles(page)).toEqual(["Third lesson", "Second lesson"]);

    await click(byText("All"));
    expect(titles(page)).toEqual(["Third lesson", "Second lesson", "First lesson"]);
  });

  it("focuses the first new matching lesson when loading more while filtered", async () => {
    await publish(server.learn, { title: "Target Alpha" });
    await publish(server.learn, { title: "Target Beta" });
    await publishMany(server.learn, 50);
    const page = await open();
    const input = page.querySelector<HTMLInputElement>('input[aria-label="Filter lessons"]')!;
    await typeIn(input, "target");
    expect(titles(page)).toEqual([]);

    await press(page, "Show more lessons");
    expect(titles(page)).toEqual(["Target Beta", "Target Alpha"]);
    expect(document.activeElement?.textContent).toBe("Target Beta");
  });
});
