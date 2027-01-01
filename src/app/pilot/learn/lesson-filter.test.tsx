import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";

import { ana, content, estate, mo, pretendLearn, publish, run, settle } from "./learn.test-helper";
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
  it("filters lessons by title, summary, or author and clears inline with focus preserved", async () => {
    await publish(server.learn, { title: "Barolo aging", summary: "Tannin and time." });
    await publish(server.learn, { title: "Our slope", summary: "Chalk soils." }, { kind: "producer", pageId: estate });
    const page = await open();
    expect(page.querySelector('[role="group"][aria-label="Reading status"]')).toBeNull();

    const input = page.querySelector<HTMLInputElement>('input[aria-label="Filter lessons"]')!;
    await typeIn(input, "chalk");
    expect(titles(page)).toEqual(["Our slope"]);
    expect(page.querySelector('[role="status"]')?.textContent).toBe("Showing 1 of 2 lessons.");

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

  it("filters by reading status for a signed-in member and treats updated lessons as To read", async () => {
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
    await click(byText("Finished"));
    expect(titles(page)).toEqual(["First lesson"]);

    await click(byText("To read"));
    expect(titles(page)).toEqual(["Third lesson", "Second lesson"]);

    await click(byText("All"));
    expect(titles(page)).toEqual(["Third lesson", "Second lesson", "First lesson"]);
  });
});
