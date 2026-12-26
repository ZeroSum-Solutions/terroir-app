import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import ProducersPage from "./page";
import { ProducerPage } from "./producer-page";
import { accept, alertText, button, comeBack, endTest, lost, press, pretendProducers, run, settle, show, type Who } from "./producers-test-helpers";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => router }));

const NOT_LOADED = "We couldn’t load this. Check the connection, then try again.";
let server: ReturnType<typeof pretendProducers>;
let ana: Who;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  ana = await server.world.join("ana_test");
});
afterEach(async () => { await endTest(); router.replace.mockReset(); });

const add = async (name: string, country = "ES") => (await run(server.world, ana.accountId, { kind: "add_page", name, country })).pageId;
const open = (element: Parameters<typeof show>[1], who: Who | null = null) => show(server, element, who);
/** Holds the next read back until the returned function is called. */
function holdNextRead() {
  let go: (answer: undefined) => void = () => undefined;
  server.nextRead = [new Promise<undefined>((resolve) => { go = resolve; })];
  return async () => { await act(async () => go(undefined)); await settle(); };
}

describe("a producer's page", () => {
  it("shows a visitor what everybody may read, and nothing to press", async () => {
    const pageId = await add("Bodega Ejemplo");
    const page = await open(<ProducerPage id={pageId} />);
    expect([page.querySelector("h1")?.textContent, document.activeElement?.tagName]).toEqual(["Bodega Ejemplo", "H1"]);
    expect(page.textContent).toContain("Nobody from this producer runs this page now.");
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows the team's words and photos, that it is a test, and nobody of the team", async () => {
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    const mediaId = await server.world.addPhoto(ana.accountId);
    await run(server.world, ana.accountId, {
      kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: "Priorat", about: "One.\nTwo.", photos: { photos: [{ mediaId, description: "The cellar" }], shown: [] },
    });
    const page = await open(<ProducerPage id={pageId} />, await server.world.join("bo_test"));
    expect(page.querySelector("header")?.textContent).toBe("Bodega EjemploPriorat, SpainTeam (test)");
    expect(page.textContent).toContain("One.\nTwo.");
    expect(page.querySelector("img")?.getAttribute("alt")).toBe("The cellar");
    expect(page.textContent).toContain("This is a test: nobody has checked their papers.");
    expect(button("Report")).toBeDefined();
    expect(page.innerHTML).not.toContain(ana.memberId);
  });

  it("tells the team that it is hidden, and everybody else that it can't be found", async () => {
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    await server.world.setHidden(pageId, true, "impersonation");
    await open(<ProducerPage id={pageId} />);
    expect([alertText(), document.querySelector("a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, "/pilot/producers"]);
    await cleanup();
    expect((await open(<ProducerPage id={pageId} />, ana)).textContent).toContain("A moderator hid this page. The reason: Pretending to be someone else.");
    expect([alertText(), button("Report")]).toEqual([null, undefined]);
    await cleanup();
    server.reads = [];
    await open(await ProducersPage({ searchParams: Promise.resolve({ id: "not-an-id" }) }));
    expect([alertText(), document.querySelector("a")?.getAttribute("href"), server.reads]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, "/pilot/producers", []]);
  });

  it("takes away what is about one reader as soon as somebody else may be here", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />, ana);
    expect(button("Report")).toBeDefined();
    server.signedIn = null;
    const answer = holdNextRead();
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect([button("Report"), document.querySelector("h1")?.textContent]).toEqual([undefined, "Bodega Ejemplo"]);
    await answer();
    expect([button("Report"), alertText()]).toEqual([undefined, null]);
  });

  it("shows nothing of a hidden page to whoever comes after its team, also without an answer", async () => {
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    await run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: null, about: "Words a moderator hid." });
    await server.world.setHidden(pageId, true);
    expect((await open(<ProducerPage id={pageId} />, ana)).textContent).toContain("Words a moderator hid.");
    server.signedIn = null;
    server.nextRead = [lost()];
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect([document.querySelector("article"), alertText(), button("Try again")]).toEqual([null, NOT_LOADED, expect.anything()]);
  });

  it("says of a page whose team has ended that nobody runs it now", async () => {
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    await run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: null, about: "We make it." }, { kind: "leave", pageId, endTeam: true });
    const page = await open(<ProducerPage id={pageId} />);
    expect([page.querySelector("header")?.textContent, page.textContent]).toEqual(["Bodega EjemploSpain", expect.stringContaining("We make it.Nobody from this producer runs this page now.")]);
  });

  it("takes the page away once a moderator has hidden it", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(await ProducersPage({ searchParams: Promise.resolve({ id: pageId }) }));
    expect(document.querySelector("h1")?.textContent).toBe("Bodega Ejemplo");
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect([alertText(), document.body.textContent]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, expect.not.stringContaining("Bodega Ejemplo")]);
  });

  it("starts over, with every other part of the page, when the answer is for somebody else than before", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />, ana);
    const told = vi.fn();
    window.addEventListener("terroir:session-changed", told);
    server.signedIn = (await server.world.join("bo_test")).accountId;
    await comeBack();
    window.removeEventListener("terroir:session-changed", told);
    // The return to the tab, and then the change.
    expect([told.mock.calls.length, button("Report")]).toEqual([2, expect.anything()]);
  });

  it("keeps the page through a lost connection, and reads again on a press", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />);
    server.nextRead = [lost()];
    await comeBack();
    expect([alertText(), document.querySelector("h1")?.textContent]).toEqual([NOT_LOADED, "Bodega Ejemplo"]);
    await press("Try again");
    expect(alertText()).toBeNull();
  });

  it("sends a member whose age answer ran out to their profile", async () => {
    const pageId = await add("Bodega Ejemplo");
    await server.world.setStanding(ana.accountId, { ageConfirmed: false });
    await open(<ProducerPage id={pageId} />, ana);
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/pilot/people/me");
    expect(router.replace).not.toHaveBeenCalled();
  });
});
