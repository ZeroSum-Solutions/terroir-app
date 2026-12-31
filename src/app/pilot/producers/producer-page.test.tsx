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

  it("takes the page away at once when it is refused, also from under an open sheet", async () => {
    const pageId = await add("Bodega Ejemplo"), bo = await server.world.join("bo_test");
    await accept(server.world, ana.accountId, pageId);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
    await open(<ProducerPage id={pageId} />, bo);
    await press("Report");
    await type(document.querySelector("dialog textarea") as HTMLTextAreaElement, "An invented note");
    // No answer is no refusal.
    server.nextRead = [lost()];
    await comeBack();
    expect(document.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("An invented note");
    // Its team still sees a hidden page. Then this person is taken off the team.
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect(dialog()).not.toBeNull();
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    await comeBack();
    expect([dialog(), alertText(), text()]).toEqual([null, PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, expect.not.stringContaining("Bodega Ejemplo")]);
    expect(document.activeElement?.tagName).toBe("H1");
  });

  it("asks once more when a sheet is closed that an answer waited for", async () => {
    const pageId = await add("Bodega Ejemplo");
    await open(<ProducerPage id={pageId} />, await server.world.join("bo_test"));
    await press("Report");
    await comeBack();
    await server.world.setHidden(pageId, true);
    await press("Not now");
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message);
  });

  it("keeps nothing that is typed on a sheet for anybody else", async () => {
    const pageId = await add("Bodega Ejemplo"), bo = await server.world.join("bo_test");
    const typing = async () => {
      await cleanup();
      await server.world.setHidden(pageId, false);
      await open(<ProducerPage id={pageId} />, bo);
      await press("Report");
      await type(document.querySelector("dialog textarea") as HTMLTextAreaElement, "Private");
    };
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
    // Nor one that names no code.
    await typing();
    server.nextRead = [Response.json({ message: "Sign in again to continue." }, { status: 401 })];
    await comeBack();
    expect([dialog(), alertText()]).toEqual([null, PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message]);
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

  it("shows nothing of a page that was hidden behind an open report, once nobody can say who is here", async () => {
    const seen = (words: string) => [...document.querySelectorAll("h1, h2, p")].some((part) => part.textContent!.includes(words) && part.closest("[hidden]") === null);
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    await run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: null, about: "Words a moderator hid." });
    for (const change of [false, true]) {
      await cleanup();
      await server.world.setHidden(pageId, false);
      await open(<ProducerPage id={pageId} />, ana);
      await press("Report");
      await server.world.setHidden(pageId, true);
      await comeBack();
      expect([dialog()?.open, seen("Words a moderator hid.")]).toEqual([true, true]);
      // A sheet that goes away asks once more.
      server.nextRead = change ? [lost(), lost()] : [lost()];
      if (change) await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
      else await comeBack();
      await settle();
      expect([seen("Bodega Ejemplo"), seen("Words a moderator hid."), seen("Every wine here"), alertText()]).toEqual([false, false, false, NOT_LOADED]);
      // The sheet waits for the same person, and for nobody else.
      expect(dialog()?.open).toBe(change ? undefined : false);
      await press("Try again");
      expect([seen("Bodega Ejemplo"), alertText()]).toEqual([true, null]);
    }
  });

  it("hides what is about its reader, and all of a hidden page, until the newest check has named them", async () => {
    const seen = (words: string) => [...document.querySelectorAll("h1, h2, p, button, a")].some((part) => part.textContent!.includes(words) && part.closest("[hidden]") === null);
    const pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    for (const hidden of [false, true]) {
      await cleanup();
      await server.world.setHidden(pageId, hidden);
      await open(<ProducerPage id={pageId} />, ana);
      expect([seen("Bodega Ejemplo"), seen("You are a manager")]).toEqual([true, true]);
      // On the way back, before there is any answer.
      const answer = holdNextRead();
      await comeBack();
      expect([seen("Bodega Ejemplo"), seen("You are a manager"), seen("Report"), seen("Checking your account")]).toEqual([!hidden, false, false, true]);
      await answer();
      expect([seen("Bodega Ejemplo"), seen("You are a manager")]).toEqual([true, true]);
      // And when none comes.
      server.nextRead = [lost()];
      await comeBack();
      expect([seen("Bodega Ejemplo"), seen("You are a manager"), seen("Report"), seen("A moderator hid"), alertText()]).toEqual([!hidden, false, false, false, NOT_LOADED]);
      expect([...document.querySelectorAll("button")].filter((one) => one.textContent === "Try again" && one.closest("[hidden]") === null)).toHaveLength(1);
      await press("Try again");
      expect([seen("Bodega Ejemplo"), seen("You are a manager"), alertText()]).toEqual([true, true, null]);
    }
  });

  it("puts an open sheet aside while nobody can say who is here, and never drops its words for a newer page", async () => {
    const pageId = await add("Bodega Ejemplo"), bo = await server.world.join("bo_test");
    await open(<ProducerPage id={pageId} />, bo);
    await press("Claim this page");
    await type(document.querySelector("dialog textarea") as HTMLTextAreaElement, "I work there");
    server.nextRead = [lost()];
    await comeBack();
    expect([dialog()?.open, button("Try again")]).toEqual([false, expect.anything()]);
    // Somebody else runs the page by now, which offers no claim any more.
    await accept(server.world, ana.accountId, pageId);
    await press("Try again");
    expect([dialog()?.open, document.querySelector<HTMLTextAreaElement>("dialog textarea")?.value, alertText()]).toEqual([true, "I work there", null]);
    await press("Not now");
    expect([dialog(), button("Claim this page")]).toEqual([null, undefined]);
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

  it("tells the producer's own story, but not when two share the name", async () => {
    const pageId = await add("Bodega Ejemplo"), wineId = await server.world.addWine("Bodega Ejemplo", "Tinto");
    await accept(server.world, ana.accountId, pageId);
    await run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: null, about: "Four generations on one hill." });
    const page = await open(panel(wineId));
    expect([page.querySelector("h2")?.textContent, page.querySelector("p")?.textContent]).toEqual(["The producer’s story", "Four generations on one hill."]);
    await cleanup();
    await add("Bodega Ejemplo", "AR");
    expect((await open(panel(wineId))).textContent).not.toContain("Four generations");
  });

  it("stays away when it can't be read", async () => {
    server.nextRead = [refusal("not_ready", 503)];
    expect((await open(panel(ana.memberId))).innerHTML).toBe("");
  });
});
