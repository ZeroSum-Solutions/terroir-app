// @vitest-environment happy-dom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LABEL_REFUSALS } from "@/domains/pilot/label/port";
import { announcePilotSessionChange, isPilotVisibilityCheck, requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click } from "@/test/render";
import { ANN, BEN, comeBack, installLabelServer, lost, newSession, openScan, refused, server, settle } from "./label.test-helper";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const CHANGED = "The account on this device changed, so this page started over.";
const ENDED = "Your sign-in ended, so this page started over.";
const NOT_KNOWN = "We can’t tell any more that you are 21 or older, so this page started over. Confirm your age, or sign in again.";
const AGE_FIRST = [["Confirm your age", "/pilot/age?next=%2Fpilot%2Flabel"], ["Sign in", "/login?next=%2Fpilot%2Flabel"]];
/** What was brought into view, by its first words. */
const watchViews = () => {
  let views: string[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { views = [...views, this.textContent!.slice(0, 13)]; });
  return () => views;
};
/** An answer that comes when the test says so. */
function later<T>() {
  const { promise, resolve: answer } = Promise.withResolvers<T>();
  return { promise, say: answer, answer: async (value: T) => { answer(value); await settle(); } };
}
const NOT_LOADED = "We couldn’t load this. Check the connection, then try again.";
installLabelServer();
beforeEach(() => { replace.mockClear(); });

describe("words", () => {
  it("find wines for a visitor, each with how sure it is, and nothing is chosen", async () => {
    server.signedIn = null;
    const scan = await openScan();
    await scan.find("  Quinta Inventada Reserva 2020 ");
    expect(server.asked.at(-1)).toBe("Quinta Inventada Reserva 2020");
    expect(scan.status()).toBe("2 wines could be it.");
    expect(scan.rows()).toEqual([["Possible", "Reserva"], ["Possible", "Reserva"]]);
    expect(scan.page.textContent).toContain("Your label says 2020.");
    // The two are called the same, so the links say more.
    expect(scan.links()).toEqual([
      ["Open this wine: Quinta Inventada, Reserva. Red, Portugal", "/pilot/wines?id=7e000000-0000-0000-0000-000000000007"],
      ["Open this wine: Quinta Inventada, Reserva. White, Portugal", "/pilot/wines?id=7e000000-0000-0000-0000-000000000008"],
      ["It’s none of these: add a wine", "/pilot/wines?add=yes"],
    ]);
    expect(scan.page.querySelector("input[type=radio], [aria-selected], [aria-pressed]")).toBeNull();
    const asks = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener("terroir:workspace-navigation", asks);
    await click(scan.seen("a")[0]);
    window.removeEventListener("terroir:workspace-navigation", asks);
    expect(asks).toHaveBeenCalledTimes(1);
  });

  it("say which catalog a wine comes from, with its credit, and never that the wine is new", async () => {
    const scan = await openScan();
    await scan.find("Domaine Fictif Les Terrasses");
    expect(scan.rows().slice(0, 2)).toEqual([["Likely", "Les Terrasses"], ["Possible", "Les Terrasses"]]);
    expect(scan.page.textContent).toContain("From a catalog: LWIN, © Liv-ex Ltd, CC BY 4.0.");
    expect(scan.page.textContent).not.toMatch(/not on terroir|new wine/i);
  });

  it("open a catalog's wine too, with the vintage on the label, and Back finds the list again", async () => {
    const listed = server.wines.find((wine) => wine.from === "catalog" && wine.name === "Garnacha")!;
    server.wines = [{ ...listed, from: "catalog", entry: { catalog: "xwines", entryId: "990000001" } } as typeof listed];
    const scan = await openScan();
    await scan.find("Bodega Ninguna Garnacha");
    const [words, address] = scan.links()[0];
    expect([words, address]).toEqual([expect.stringMatching(/^Open this wine: Bodega Ninguna, Garnacha\./), "/pilot/wines?entry=990000001"]);
    await scan.find("Bodega Ninguna Garnacha 2020");
    expect(scan.links()[0]).toEqual([words, "/pilot/wines?entry=990000001&vintage=2020"]);
    await scan.open();
    await cleanup();
    expect((await openScan()).links()[0][1]).toBe("/pilot/wines?entry=990000001&vintage=2020");
  });

  it("say that nothing was found, and whether there was a catalog to look in", async () => {
    const scan = await openScan();
    await scan.find("Kellerei Nirgends");
    expect([scan.status(), scan.rows()]).toEqual(["No wine found.", []]);
    expect(scan.page.textContent).toMatch(/Nothing found.*For “Kellerei Nirgends”.*Check the spelling/);
    expect(scan.page.textContent).not.toMatch(/No wine catalog/);
    expect(scan.links()).toEqual([["Add a wine", "/pilot/wines?add=yes"]]);
    server.wines = [];
    await scan.find("Kellerei Nirgends");
    expect(scan.page.textContent).toMatch(/No wine catalog is loaded here/);
  });

  it("are asked for when there are none, and again by a new line that is read out", async () => {
    const scan = await openScan();
    await scan.find("   ");
    expect(server.asked).toEqual(["—"]);
    const line = scan.seen("[role=alert]")[0];
    expect(line.textContent).toBe("Type some words from the label first.");
    expect([document.activeElement === scan.field(), scan.field().getAttribute("aria-invalid")]).toEqual([true, "true"]);
    expect(scan.field().getAttribute("aria-describedby")!.split(" ")).toContain(line.id);
    await click(scan.button("Find wines"));
    expect(scan.seen("[role=alert]")[0]).not.toBe(line);
    await scan.find("Garnacha");
    expect([scan.alert(), scan.field().getAttribute("aria-invalid")]).toEqual([null, null]);
  });

  it("show only the answer to what was asked last, and bring it into view", async () => {
    const views = watchViews();
    const scan = await openScan();
    const first = later<Response>();
    server.between = () => first.promise;
    await scan.find("Garnacha");
    expect([scan.status(), views()]).toEqual(["Looking for wines…", ["Looking for w"]]);
    server.between = () => null;
    await scan.find("Müller Thurgau");
    await first.answer(refused("PEOPLE_AGE_NEEDED"));
    expect([scan.alert(), scan.rows()]).toEqual([null, [["Possible", "Müller-Thurgau"]]]);
    expect(views()).toEqual(["Looking for w", "Looking for w", "Which one is "]);
    // Nothing goes on for a page that is gone.
    let running = AbortSignal.any([]);
    server.between = (_, signal) => { running = signal; return new Promise(() => undefined); };
    await scan.find("Garnacha");
    expect(running.aborted).toBe(false);
    await cleanup();
    expect(running.aborted).toBe(true);
  });

  it("stay in the field when the answer is lost, refused or not what was asked for", async () => {
    const scan = await openScan();
    const view = { version: 1, accountId: ANN, photos: false };
    for (const answer of [lost, () => new Response("<html>", { status: 502 }), () => Response.json({ ...view, found: null }), () => Response.json({ ...view, found: { words: "Fictif" } })]) {
      server.between = answer;
      await scan.find("Fictif");
      expect([scan.alert(), scan.field().value, scan.status()]).toEqual([NOT_LOADED, "Fictif", ""]);
    }
    server.between = () => refused("PEOPLE_AGE_NEEDED");
    await scan.find("Fictif");
    expect([scan.alert(), scan.links()]).toEqual([LABEL_REFUSALS.PEOPLE_AGE_NEEDED.message, [["Open your profile", "/pilot/people/me"]]]);
  });

  it("bring the answer into view only once the page is shown, and not again at the next return", async () => {
    const views = watchViews();
    const scan = await openScan();
    const [who, wines] = [later<null>(), later<null>()];
    server.between = ({ words }) => (words === null ? who : wines).promise;
    await scan.find("Garnacha");
    await comeBack();
    await wines.answer(null);
    expect([scan.status(), views()]).toEqual(["Checking your account…", ["Looking for w"]]);
    await who.answer(null);
    await comeBack();
    expect([scan.rows().length, views()]).toEqual([1, ["Looking for w", "Which one is "]]);
  });

  it("and their list are there again after Back from a wine, for the same person alone", async () => {
    const [views, moved] = [watchViews(), vi.spyOn(window, "scrollTo").mockImplementation(() => undefined)];
    const scan = await openScan();
    await scan.find("Garnacha Müller");
    // Also when the sign-in changed, and it is the same person after all.
    await comeBack(announcePilotSessionChange);
    window.history.replaceState({ router: "keeps this" }, "");
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640);
    await scan.open();
    const step: unknown = window.history.state;
    expect(step).toMatchObject({ router: "keeps this" });
    // And after a return without a connection.
    server.between = lost;
    await comeBack();
    await cleanup();
    server.between = () => null;
    // Somebody who comes anew starts at the top. After Back the page is where it was, once.
    for (const [state, places] of [[null, []], [step, [[0, 640]]], [step, [[0, 640]]]]) {
      window.history.replaceState(state, "");
      const back = await openScan();
      expect([back.field().value, back.rows().length, moved.mock.calls]).toEqual(["Garnacha Müller", 2, places]);
      await cleanup();
    }
    expect([server.asked.filter((words) => words !== "—"), views().length]).toEqual([["Garnacha Müller"], 2]);
    server.signedIn = null;
    const visitor = await openScan();
    expect([visitor.field().value, visitor.rows()]).toEqual(["", []]);
  });

  it("are there after Back too when something on the page first asked whether to leave", async () => {
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", hold);
    const scan = await openScan();
    await scan.find("Müller");
    await scan.open();
    window.removeEventListener("terroir:workspace-navigation", hold);
    await cleanup();
    expect((await openScan()).field().value).toBe("Müller");
  });

  it("are gone with the next search, also when no wine of that was opened", async () => {
    const scan = await openScan();
    await scan.find("Müller");
    await scan.open();
    await scan.find("Garnacha");
    await cleanup();
    expect((await openScan()).field().value).toBe("");
  });

  it("are gone when the sign-in changes while a wine is open", async () => {
    const scan = await openScan();
    await scan.find("Müller");
    await scan.open();
    await cleanup();
    newSession();
    expect((await openScan()).field().value).toBe("");
  });
});

describe("who is here", () => {
  it("is asked first: a visitor who gave no age answer goes to the age page and comes back", async () => {
    server.between = () => refused("age_needed");
    await openScan();
    expect(replace.mock.calls).toEqual([["/pilot/age?next=%2Fpilot%2Flabel"]]);
    await cleanup();
    // Also when the answer has run out since.
    Object.assign(server, { signedIn: null, between: () => null });
    const scan = await openScan();
    server.between = () => refused("age_needed");
    await comeBack();
    expect(replace).toHaveBeenCalledTimes(2);
    expect([scan.alert(), scan.status()]).toEqual([null, "Loading…"]);
  });

  it("is asked again after a lost answer, by the button or once the connection is back", async () => {
    server.between = lost;
    const scan = await openScan();
    expect(scan.alert()).toMatch(/couldn’t load this/);
    server.between = () => null;
    scan.button("Try again").focus();
    await click(scan.button("Try again"));
    await settle();
    expect([scan.button("Find wines") !== undefined, scan.page.contains(document.activeElement)]).toEqual([true, true]);
    await scan.find("Garnacha");
    await scan.type("Garnacha old vines");
    server.between = lost;
    await comeBack();
    expect([scan.alert(), scan.button("Find wines")]).toEqual([NOT_LOADED, undefined]);
    server.between = () => null;
    await comeBack(() => { window.dispatchEvent(new Event("online")); });
    // Nobody loses what they typed.
    expect([scan.button("Find wines") !== undefined, scan.field().value, scan.rows().length]).toEqual([true, "Garnacha old vines", 1]);
  });

  it("is asked by the page's own words when the age page can't open, because something else on the page holds unsaved work", async () => {
    const hold = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", hold);
    server.between = () => refused("age_needed");
    const scan = await openScan();
    window.removeEventListener("terroir:workspace-navigation", hold);
    expect([scan.status(), scan.alert(), scan.links()]).toEqual(["", "Confirm that you are 21 or older to see this.", [AGE_FIRST[0]]]);
  });

  it("is believed only from the newest answer, so an old one doesn't open the page of the one before", async () => {
    const scan = await openScan();
    await scan.find("Garnacha");
    const old = later<Response>();
    server.between = () => old.promise;
    await comeBack();
    server.between = () => new Promise(() => undefined);
    await comeBack();
    await old.answer(Response.json({ version: 1, accountId: ANN, photos: false, found: null }));
    expect([scan.status(), scan.rows()]).toEqual(["Checking your account…", []]);
  });

  it("holds a refusal too: the next person doesn't read it, and can try again after a lost answer", async () => {
    server.between = () => refused("PEOPLE_AGE_NEEDED");
    const scan = await openScan();
    expect([scan.alert(), document.activeElement?.textContent]).toEqual(Array(2).fill(LABEL_REFUSALS.PEOPLE_AGE_NEEDED.message));
    server.signedIn = BEN;
    const next = later<Response>();
    server.between = () => next.promise;
    await comeBack(announcePilotSessionChange);
    expect([scan.status(), scan.alert(), scan.links()]).toEqual(["Checking your account…", null, []]);
    await next.answer(new Response("", { status: 502 }));
    expect([scan.alert(), scan.links()]).toEqual([NOT_LOADED, []]);
    server.between = () => null;
    await click(scan.button("Try again"));
    await settle();
    expect([scan.alert(), scan.button("Find wines") !== undefined]).toEqual([null, true]);
  });

  it("is not answered while the part isn't ready, and a member without an age answer finds the way to give it", async () => {
    server.between = () => refused("not_ready", 503);
    const scan = await openScan();
    expect([scan.alert(), scan.seen("button, a")]).toEqual(["This part of Terroir is not ready yet.", []]);
    // The focus moves only when it is on nothing.
    const menu = document.body.appendChild(document.createElement("button"));
    menu.focus();
    server.between = () => refused("PEOPLE_AGE_NEEDED");
    await comeBack();
    expect([scan.links(), document.activeElement === menu]).toEqual([[["Open your profile", "/pilot/people/me"]], true]);
    menu.remove();
    server.between = () => null;
    await comeBack();
    expect(scan.button("Find wines")).toBeDefined();
  });

  it("keeps the page hidden until it is known, and gives everything back to the same person", async () => {
    const scan = await openScan();
    await scan.find("Garnacha");
    for (const event of [requestPilotVisibilityCheck, announcePilotSessionChange]) {
      let answer = (_: null) => {};
      server.between = () => new Promise((resolve) => { answer = resolve; });
      await comeBack(event);
      expect([scan.rows(), scan.field().closest("[hidden]") !== null, scan.status()]).toEqual([[], true, "Checking your account…"]);
      answer(null);
      await settle();
      expect([scan.field().value, scan.rows().length, scan.alert()]).toEqual(["Garnacha", 1, null]);
    }
  });

  it.each([["somebody else", BEN, CHANGED], ["a visitor", null, ENDED]])("starts over for %s and says why, until they go on", async (_, next, why) => {
    const scan = await openScan();
    await scan.find("Garnacha");
    server.signedIn = next;
    await comeBack();
    expect([scan.field().value, scan.rows(), scan.alert()]).toEqual(["", [], why]);
    expect(document.activeElement?.textContent).toBe(why);
    // Not again at the next return: the person may be further down the page by then.
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect([scan.alert(), document.activeElement]).toEqual([why, document.body]);
    await scan.find("Garnacha");
    expect([scan.alert(), scan.rows().length]).toEqual([null, 1]);
  });

  it("moves the focus to the reason only once the page is shown, or it would be lost", async () => {
    const scan = await openScan();
    scan.field().focus();
    const [first, second] = [later<null>(), later<null>()];
    server.signedIn = BEN;
    server.between = () => first.promise;
    await comeBack();
    server.between = () => second.promise;
    // The news of the change and the answer come at once, so the page starts over while it is held.
    await act(async () => {
      announcePilotSessionChange();
      first.say(null);
      for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(scan.page.querySelector("[hidden] [role=alert]")?.textContent).toBe(CHANGED);
    expect([scan.status(), document.activeElement?.textContent]).not.toContain(CHANGED);
    await second.answer(null);
    expect([scan.alert(), document.activeElement?.textContent]).toEqual([CHANGED, CHANGED]);
  });

  it("never gives a visitor what the visitor before found, when somebody was signed in between", async () => {
    server.signedIn = null;
    const scan = await openScan();
    await scan.find("Garnacha");
    for (const [next, why] of [[ANN, CHANGED], [null, ENDED]] as const) {
      server.signedIn = next;
      await comeBack();
      expect([scan.alert(), scan.field().value, scan.rows()]).toEqual([why, "", []]);
    }
  });

  it("doesn't either when that person was refused, or opened the page and left", async () => {
    for (const [between, leaves] of [...["PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED", "age_needed"].map((code) => [() => refused(code), false] as const), [() => null, true] as const]) {
      server.signedIn = null;
      let scan = await openScan();
      await scan.find("Müller");
      await scan.open();
      for (const [signedIn, answers] of [[BEN, between], [null, () => null]] as const) {
        Object.assign(server, { signedIn, between: answers });
        if (leaves) await cleanup();
        if (leaves) scan = await openScan();
        else await comeBack();
      }
      expect([scan.field().value, scan.rows()]).toEqual(["", []]);
      await cleanup();
    }
  });

  it("doesn't either when this tab never heard who that person was", async () => {
    server.signedIn = null;
    const scan = await openScan();
    for (const missed of [
      // No answer about them, or the news that they came and went at once.
      async () => { server.between = lost; await comeBack(announcePilotSessionChange); server.between = () => null; await comeBack(announcePilotSessionChange); },
      () => comeBack(() => { announcePilotSessionChange(); announcePilotSessionChange(); }),
    ]) {
      await scan.find("Garnacha");
      expect(scan.rows()).toHaveLength(1);
      await missed();
      expect([scan.field().value, scan.rows(), scan.alert()]).toEqual(["", [], ENDED]);
    }
  });

  it("doesn't either when the wines came in the same moment as the news of that person", async () => {
    server.signedIn = null;
    const scan = await openScan();
    const [wines, who] = [later<null>(), later<Response>()];
    server.between = ({ words }) => (words === null ? who.promise : wines.promise);
    await scan.find("Garnacha");
    await comeBack();
    await act(async () => { who.say(Response.json({ version: 1, accountId: BEN, photos: false, found: null })); wines.say(null); });
    await settle();
    expect([scan.alert(), scan.field().value]).toEqual([CHANGED, ""]);
    server.between = () => null;
    await comeBack();
    expect([scan.field().value, scan.rows()]).toEqual(["", []]);
  });

  it("is noticed by a lookup too, and then the whole page is asked again", async () => {
    const told = vi.fn();
    const listen = (event: Event) => told(isPilotVisibilityCheck(event));
    window.addEventListener("terroir:session-changed", listen);
    const scan = await openScan();
    server.signedIn = BEN;
    await scan.find("Garnacha");
    expect([scan.field().value, scan.rows(), scan.alert(), told.mock.calls]).toEqual(["", [], CHANGED, [[true], [false]]]);
    window.removeEventListener("terroir:session-changed", listen);
    // One answer about somebody else, and the same person after all.
    server.between = ({ words }) => (words === null ? null : Response.json({ version: 1, accountId: ANN, photos: false, found: { words, matches: [], catalogs: [] } }));
    await scan.find("Garnacha");
    expect([scan.field().value, scan.status(), scan.rows()]).toEqual(["Garnacha", "", []]);
  });

  it("tells a member whom the server now asks for their age why the page started over, with both ways on, and leaves nothing of theirs", async () => {
    for (const notice of [comeBack, (scan: Awaited<ReturnType<typeof openScan>>) => scan.find("Garnacha")]) {
      server.between = () => null;
      const scan = await openScan();
      await scan.find("Garnacha");
      server.between = () => refused("age_needed");
      await (notice as (scan: unknown) => Promise<void>)(notice === comeBack ? undefined : scan);
      for (const _ of [1, 2]) {
        expect([scan.alert(), scan.field(), scan.rows(), document.activeElement?.textContent]).toEqual([NOT_KNOWN, null, [], NOT_KNOWN]);
        expect(scan.links()).toEqual(AGE_FIRST);
        await comeBack();
      }
      expect(replace).not.toHaveBeenCalled();
      await cleanup();
      newSession();
    }
  });
});

it("has one red button, a name for every control and targets of 44 pixels, and says that photos can't be read yet", async () => {
  const scan = await openScan();
  await scan.find("Fictif");
  expect(scan.page.querySelectorAll('[data-tone="primary"]')).toHaveLength(1);
  for (const target of scan.page.querySelectorAll("a, button, input")) expect(target.className).toMatch(/min-h-1[12]/);
  expect(scan.page.querySelector(`label[for="${scan.field().id}"]`)!.textContent).toBe("Words on the label");
  expect(scan.page.textContent).toContain(LABEL_REFUSALS.LABEL_READER_OFF.message);
});
