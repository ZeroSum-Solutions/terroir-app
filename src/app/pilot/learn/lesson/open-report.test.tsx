import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, comeBack, gate, mo, press, pretendLearn, publish, settle } from "../learn.test-helper";
import { LessonReader } from "./lesson-reader";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let server: ReturnType<typeof pretendLearn>, id: string;
beforeEach(async () => { server = pretendLearn(ana); id = await publish(server.learn); });
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

const note = () => document.querySelector<HTMLTextAreaElement>("dialog[open] textarea");
const openSheet = (page: Element) => act(async () => page.querySelector<HTMLElement>('[aria-label="Report this lesson"]')!.click());
/** The lesson, with the report sheet of the safety lane open over it and a note typed in it. */
async function report() {
  const page = await mount(<LessonReader id={id} />);
  await settle();
  await openSheet(page);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note(), "It names a neighbour.");
    note()!.dispatchEvent(new Event("input", { bubbles: true }));
    note()!.focus();
  });
  return page;
}

const GONE = "All lessonsLessonWe can't find that lesson. It may have been removed.See all lessons";
/** Who is here is asked once the lesson is refused. That answer waits for this, or fails with it. */
function whoWaitsFor(it: () => Promise<unknown>) {
  const { fetch } = globalThis;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.includes("view=lessons")) await it();
    return fetch(address, init);
  });
}

describe("a report that is open when the lesson goes", () => {
  it("stays with its words until the person closes it, and then they read what became of the lesson", async () => {
    const page = await report();
    server.learn.hidden.add(id);
    for (const _ of [1, 2]) {
      await comeBack();
      expect(note()?.value).toBe("It names a neighbour.");
    }
    await press(page, "Not now");
    expect(page.textContent).toBe(GONE);
    expect(document.activeElement?.textContent).toBe("We can't find that lesson. It may have been removed.");
  });

  it("stays also when it can't be read who is here, and goes on with the lesson when that is back", async () => {
    const page = await report();
    server.learn.hidden.add(id);
    whoWaitsFor(() => Promise.reject(new TypeError("Failed to fetch")));
    await comeBack();
    expect(note()?.value).toBe("It names a neighbour.");
    server.learn.hidden.delete(id);
    await press(page, "Not now");
    expect(page.querySelector("h1")?.textContent).toBe("Why old vines matter");
    expect(page.querySelector("[inert], [role=alert]")).toBeNull();
  });

  it("holds nothing up when it is closed before it is known who is here", async () => {
    const page = await report(), who = gate();
    whoWaitsFor(() => who.shut);
    server.learn.hidden.add(id);
    await comeBack();
    await press(page, "Not now");
    await who.open();
    expect(page.textContent).toBe(GONE);
    expect(document.activeElement?.textContent).toBe("We can't find that lesson. It may have been removed.");
  });

  it("stays when it was closed by mistake and opened again before it is known who is here", async () => {
    const page = await report(), who = gate();
    whoWaitsFor(() => who.shut);
    server.learn.hidden.add(id);
    await comeBack();
    await press(page, "Not now");
    await openSheet(page);
    await who.open();
    expect(note()?.value).toBe("It names a neighbour.");
    await press(page, "Not now");
    expect(page.textContent).toBe(GONE);
  });

  it.each([["someone else", mo], ["nobody", null]])("is gone, with its words, once %s is signed in here", async (_, now) => {
    const page = await report();
    server.learn.hidden.add(id);
    server.signedIn = now;
    await comeBack();
    await settle();
    expect(note()).toBeNull();
    expect(page.textContent).toBe(GONE);
  });

  // A visitor without an age answer hears only that, and goes to give it.
  it.each([["age_needed", 403], [undefined, 401]])("is no reason to stay once the lesson is refused as a visitor's is, also when nothing else can be read: %s", async (code, status) => {
    const page = await report();
    vi.stubGlobal("fetch", async (address: string) => {
      if (address.includes("view=lessons")) throw new TypeError("Failed to fetch");
      return Response.json({ code, message: "x" }, { status });
    });
    await comeBack();
    await settle();
    if (code) expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("/pilot/age?next="));
    else {
      expect(page.querySelector("dialog, article")).toBeNull();
      expect(document.activeElement).toBe(page.querySelector("[role=alert]"));
    }
  });

  it("is gone, with its words, when the sign-in ends just before it is asked who is here", async () => {
    const page = await report(), { fetch } = globalThis;
    server.learn.hidden.add(id);
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => (address.includes("view=lessons") ? Response.json({ message: "x" }, { status: 401 }) : fetch(address, init)));
    await comeBack();
    expect(note()).toBeNull();
    expect(page.textContent).toBe(GONE);
  });
});
