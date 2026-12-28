import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import ProducersPage from "./page";
import { ProducerPage } from "./producer-page";
import { accept, alertText, button, comeBack, dialog, endTest, lost, press, pretendProducers, refusal, run, settle, show, text, type, type Who } from "./producers-test-helpers";
import { WinePanel } from "./wine-panel";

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
    const wineId = await server.world.addWine("BODEGA EJEMPLO", "Tinto");
    const page = await open(<ProducerPage id={pageId} />);
    expect([page.querySelector("h1")?.textContent, document.activeElement?.tagName]).toEqual(["Bodega Ejemplo", "H1"]);
    expect(page.textContent).toContain("Nobody from this producer runs this page now.");
    expect(page.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/wines?id=${wineId}`);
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
    expect([alertText(), document.querySelector("#producer-wines"), button("Report")]).toEqual([null, null, undefined]);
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

  it("lets an open report be finished when the page is gone meanwhile, and says so after it", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />, await server.world.join("bo_test"));
    button("Report")!.focus();
    await press("Report");
    const note = () => document.querySelector("dialog textarea") as HTMLTextAreaElement | null;
    await type(note()!, "An invented note");
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect([note()?.value, document.querySelector("h1")?.textContent]).toEqual(["An invented note", "Bodega Ejemplo"]);
    // No answer brings nothing back.
    server.nextRead = [lost()];
    await comeBack();
    expect(note()?.value).toBe("An invented note");
    await press("Not now");
    expect([alertText(), text()]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, expect.not.stringContaining("Bodega Ejemplo")]);
    expect(document.activeElement?.tagName).toBe("H1");
  });

  it("asks once more when a sheet is closed that an answer waited for", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />, await server.world.join("bo_test"));
    await press("Report");
    await server.world.setHidden(pageId, true);
    await comeBack();
    await server.world.setHidden(pageId, false);
    await press("Not now");
    expect([alertText(), document.querySelector("h1")?.textContent, button("Report")]).toEqual([null, "Bodega Ejemplo", expect.anything()]);
  });

  it("keeps what is typed on a sheet for who typed it, and for nobody after the sign-in has ended", async () => {
    const pageId = await add("Bodega Ejemplo"), bo = await server.world.join("bo_test");
    const typing = async () => {
      await cleanup();
      await server.world.setHidden(pageId, false);
      await open(<ProducerPage id={pageId} />, bo);
      await press("Report");
      await type(document.querySelector("dialog textarea") as HTMLTextAreaElement, "Private");
    };
    // Their own age answer ran out.
    await typing();
    await server.world.setStanding(bo.accountId, { ageConfirmed: false });
    await comeBack();
    expect(dialog()?.querySelector("textarea")?.value).toBe("Private");
    await server.world.setStanding(bo.accountId, { ageConfirmed: true });
    // The page still shows, for a visitor too.
    await typing();
    server.signedIn = null;
    await comeBack();
    expect([dialog(), alertText(), document.querySelector("h1")?.textContent]).toEqual([null, null, "Bodega Ejemplo"]);
    // It doesn't, and the answer is the same for everybody.
    await typing();
    server.signedIn = null;
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect([dialog(), alertText()]).toEqual([null, PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message]);
    // An answer that waited goes with the sheet, when a newer one takes that away.
    await typing();
    await server.world.setHidden(pageId, true);
    await comeBack();
    await server.world.setHidden(pageId, false);
    server.signedIn = null;
    server.reads = [];
    await comeBack();
    expect([dialog(), alertText(), document.querySelector("h1")?.textContent, server.reads.filter((read) => read.startsWith("?view=page"))]).toEqual([null, null, "Bodega Ejemplo", [expect.anything()]]);
  });

  it("lets somebody on the team finish a report while a moderator hides the page", async () => {
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    await open(<ProducerPage id={pageId} />, ana);
    await press("Report");
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect(dialog()).not.toBeNull();
    await press("Not now");
    expect([dialog(), button("Report"), text()]).toEqual([null, undefined, expect.stringContaining("A moderator hid this page.")]);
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

describe("the panel on a wine's page", () => {
  const rows = () => [...document.querySelectorAll("li")].map((row) => row.textContent);
  const panel = (wineId: string) => <WinePanel wineId={wineId} editionId={null} accountId={null} />;

  it("names the producer, or every producer with that name, and nothing without one", async () => {
    const pageId = await add("Bodega Ejemplo");
    const wineId = await server.world.addWine("Bodega Ejemplo", "Tinto");
    const page = await open(panel(wineId));
    expect([page.querySelector("h2")?.textContent, page.querySelector("a")?.getAttribute("href")]).toEqual(["Producer with this name", `/pilot/producers?id=${pageId}`]);
    await cleanup();
    await add("Bodega Ejemplo", "AR");
    await open(panel(wineId));
    expect(document.querySelector("h2")?.textContent).toBe("Producers with this name");
    expect(rows().sort()).toEqual(["Bodega EjemploArgentina", "Bodega EjemploSpain"]);
    await cleanup();
    expect((await open(panel(await server.world.addWine("Somebody Else", "Tinto")))).innerHTML).toBe("");
  });

  it("stays away when it can't be read", async () => {
    server.nextRead = [refusal("not_ready", 503)];
    expect((await open(panel(ana.memberId))).innerHTML).toBe("");
  });
});
