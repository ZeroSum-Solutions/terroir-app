import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import { writeToPageHref } from "../inbox/inbox-words";
import ProducersPage from "./page";
import { ProducerPage } from "./producer-page";
import { accept, alertText, button, comeBack, dialog, endTest, holdAnswers, leaves, lost, postBy, press, pretendProducers, refusal, run, settle, show, text, type, type Who } from "./producers-test-helpers";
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
const links = (words: string) => [...document.querySelectorAll("a")].filter((one) => one.textContent === words).map((one) => one.getAttribute("href"));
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

  it("goes on at the name of the wines when a second try brings none", async () => {
    const pageId = await add("Bodega Ejemplo");
    // The page is read first, then its wines.
    server.nextRead = [undefined, lost()];
    await open(<ProducerPage id={pageId} />);
    button("Try again")!.focus();
    await press("Try again");
    expect([button("Try again"), text().includes("No wine names it yet."), document.activeElement?.textContent]).toEqual([undefined, true, "Wines"]);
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

  it("leads everybody who has signed in to its team, but not the team itself", async () => {
    const pageId = await add("Bodega Ejemplo"), bo = await server.world.join("bo_test"), cai = await server.world.join("cai_test");
    const way = async (who: Who | null) => {
      await open(<ProducerPage id={pageId} />, who);
      const ways = links("Write to them");
      await cleanup();
      return ways;
    };
    const there = [writeToPageHref(pageId)];
    // Nobody runs the page yet, so nobody would read it.
    expect(await way(bo)).toEqual([]);
    await accept(server.world, ana.accountId, pageId);
    expect([await way(null), await way(ana), await way(bo)]).toEqual([[], [], there]);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    expect(await way(bo)).toEqual(there);
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
    expect([await way(bo), await way(cai)]).toEqual([[], there]);
    await server.world.setHidden(pageId, true, "impersonation");
    expect([await way(ana), await way(cai)]).toEqual([[], []]);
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

describe("the posts of the page", () => {
  const WRITE = "Write as Bodega Ejemplo", KEEP = "Close, and keep what you wrote here", WORDS = "We start picking on Monday.";
  const words = () => document.querySelector("textarea");
  let pageId: string;
  beforeEach(async () => {
    pageId = await add("Bodega Ejemplo");
    await accept(server.world, ana.accountId, pageId);
    server.posts = [postBy(pageId, "The harvest is in.")];
  });
  async function typed() {
    await open(<ProducerPage id={pageId} />, ana);
    await press(WRITE);
    await type(words()!, WORDS);
  }

  it("stand above the wines for everyone, and say only that somebody on the team wrote them", async () => {
    const bo = await server.world.join("bo_test");
    for (const who of [null, bo]) {
      const page = await open(<ProducerPage id={pageId} />, who);
      expect([...page.querySelectorAll("h2")].map((title) => title.textContent).filter((title) => title === "Posts" || title === "Wines")).toEqual(["Posts", "Wines"]);
      expect(page.querySelector("article article")?.textContent).toMatch(/^Bodega EjemploPosted by a team member.*The harvest is in\./);
      expect([button(WRITE), page.innerHTML.includes(ana.memberId)]).toEqual([undefined, false]);
      await cleanup();
    }
  });

  it("take no room before the database has them, also for the team", async () => {
    server.posts = null;
    await open(<ProducerPage id={pageId} />, ana);
    expect([text().includes("Posts"), button(WRITE)]).toEqual([false, undefined]);
  });

  it("are written by a manager and by a writer, and show at once", async () => {
    const bo = await server.world.join("bo_test");
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
    for (const who of [ana, bo]) {
      await open(<ProducerPage id={pageId} />, who);
      await press(WRITE);
      await type(words()!, WORDS);
      await act(async () => document.querySelector<HTMLInputElement>('input[value="everyone"]')!.click());
      await press("Post");
      expect([dialog(), text().split(WORDS).length - 1, text().includes("The post is shared.")]).toEqual([null, who === ana ? 1 : 2, true]);
      await cleanup();
    }
  });

  it("keep unsent words for somebody who can't write for the page any more, when they left its team and when a moderator hid it", async () => {
    const bo = await server.world.join("bo_test");
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "manager" });
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
    const ends = [[false, () => server.world.setHidden(pageId, true)], [true, () => run(server.world, bo.accountId, { kind: "remove_member", pageId, memberId: ana.memberId })]] as const;
    for (const [isOff, end] of ends) {
      await server.world.setHidden(pageId, false);
      await typed();
      await end();
      await comeBack();
      // The sheet stays as it is, and so does what it promises.
      expect([dialog()?.open, words()?.value]).toEqual([true, WORDS]);
      await press(KEEP);
      expect([dialog(), words()?.value, words()?.readOnly, button(WRITE), await leaves()]).toEqual([null, WORDS, true, undefined, false]);
      // Who was put off the team can write to it from now on, and that link doesn't take the words away either.
      const click = new MouseEvent("click", { bubbles: true, cancelable: true }), way = [...document.querySelectorAll("a")].find((one) => one.textContent === "Write to them");
      await act(async () => { way?.dispatchEvent(click); });
      expect([way !== undefined, click.defaultPrevented, words()?.value]).toEqual([isOff, isOff, WORDS]);
      await press("Remove them");
      expect([words(), await leaves()]).toEqual([null, true]);
      await cleanup();
    }
  });

  it("offer nothing to write with on a hidden page, whose team still reads them", async () => {
    await server.world.setHidden(pageId, true);
    await open(<ProducerPage id={pageId} />, ana);
    expect([text().includes("A moderator hid this page."), text().includes("The harvest is in."), button(WRITE)]).toEqual([true, true, undefined]);
  });

  it("go with the session they were read in, until the page knows who is here", async () => {
    await open(<ProducerPage id={pageId} />, ana);
    const answer = holdNextRead();
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    expect(document.body.innerHTML).not.toContain("The harvest is in.");
    await answer();
    expect(text()).toContain("The harvest is in.");
  });

  it("let somebody drop their words and leave while nobody can say who is here", async () => {
    await typed();
    await press(KEEP);
    server.nextRead = [lost()];
    await comeBack();
    expect([await leaves(), words()?.closest("[hidden]")]).toEqual([false, undefined]);
    await press("Clear what I typed");
    expect(await leaves()).toBe(true);
    await press("Try again");
    await press(WRITE);
    expect(words()!.value).toBe("");
  });

  it("still tell somebody who dropped their words what became of a post that was on its way", async () => {
    await typed();
    await act(async () => document.querySelector<HTMLInputElement>('input[value="everyone"]')!.click());
    const go = holdAnswers();
    await press("Post");
    server.nextRead = [lost()];
    await comeBack();
    await press("Clear what I typed");
    expect(await leaves()).toBe(false);
    // The answer to the post also asks again who is here.
    await go();
    expect([dialog(), text().split(WORDS).length - 1, text().includes("The post is shared."), await leaves()]).toEqual([null, 1, true, true]);
    await press(WRITE);
    expect(words()!.value).toBe("");
  });

  it("aren't the only words that go then: so does the note of a report", async () => {
    await typed();
    await press(KEEP);
    await press("Report");
    await type(words()!, "A private note.");
    server.nextRead = [lost()];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    expect([dialog(), words(), button("Report")]).toEqual([null, null, expect.anything()]);
  });

  it("go together with the words of a claim, when the team ended and somebody claims the page again", async () => {
    await typed();
    await press(KEEP);
    await run(server.world, ana.accountId, { kind: "leave", pageId, endTeam: true });
    await comeBack();
    const statement = () => dialog()?.querySelector("textarea");
    await press("Claim this page");
    await type(statement()!, "I make the wine.");
    await press("Not now");
    server.nextRead = [lost()];
    await comeBack();
    await press("Clear what I typed");
    await press("Try again");
    expect(words()).toBeNull();
    await press("Claim this page");
    expect(statement()?.value).toBe("");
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
