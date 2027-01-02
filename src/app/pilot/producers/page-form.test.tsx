import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, type ProducerRole } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import ManageProducersPage from "./manage/page";
import { PageForm } from "./page-form";
import { accept, alertText, button, comeBack, endTest, holdAnswers, leaves, lost, press, pretendProducers, refusal, run, settle, show, status, submit, text, type, type Who } from "./producers-test-helpers";

let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who, pageId: string;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  [ana, bo] = [await server.world.join("ana_test"), await server.world.join("bo_test")];
  pageId = (await run(server.world, ana.accountId, { kind: "add_page", name: "Bodega Ejemplo", country: "ES" })).pageId;
  await accept(server.world, ana.accountId, pageId);
});
afterEach(endTest);

async function joins(who: Who, role: ProducerRole = "writer") {
  await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: who.memberId, role });
  await run(server.world, who.accountId, { kind: "answer_invite", pageId, accept: true });
}
const open = (element: Parameters<typeof show>[1], who: Who = ana) => show(server, element, who);
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;

describe("changing the page", () => {
  const save = () => server.sent.map(({ command }) => command);

  it("saves the words, sends no photos, and goes on from the new version", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), " Valle de\tMuestra ");
    await type(field("about"), "We pick by hand.\r\nSlowly.");
    await submit();
    const words = { kind: "save_page", pageId, placeId: expect.any(String), name: "Bodega Ejemplo", region: "Valle de Muestra" };
    expect([save(), status()]).toEqual([[{ ...words, expectedVersion: 1, about: "We pick by hand.\nSlowly." }], ["The page is saved."]]);
    await type(field("about"), "");
    expect(status()).toEqual([]);
    await submit();
    expect(save()[1]).toEqual({ ...words, expectedVersion: 2, about: null });
  });

  it("opens from the team page, which has a link to it for a manager", async () => {
    const at = async (href: string) => {
      await cleanup();
      return open(await ManageProducersPage({ searchParams: Promise.resolve(Object.fromEntries(new URL(href, "http://test").searchParams)) }));
    };
    await at(`/pilot/producers/manage?id=${pageId}`);
    await at([...document.querySelectorAll("a")].find((one) => one.textContent === "Change the page")!.getAttribute("href")!);
    expect([document.querySelector("h1")?.textContent, field("name").value]).toEqual(["Change the page", "Bodega Ejemplo"]);
    await at("/pilot/producers/manage?id=not-an-id");
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message);
    await at("/pilot/producers/manage");
    expect(document.querySelector("#own-teams")).not.toBeNull();
  });

  it("lets nobody type between a save and the new version", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("about"), "New");
    let arrive: (answer: undefined) => void = () => undefined;
    server.nextRead = [new Promise<undefined>((resolve) => { arrive = resolve; })];
    await submit();
    expect([status(), field("about").readOnly, await leaves()]).toEqual([expect.arrayContaining(["The page is saved."]), true, true]);
    await submit();
    await act(async () => arrive(undefined));
    await settle();
    expect([save().length, field("about").readOnly, field("about").value]).toEqual([1, false, "New"]);
  });

  it("refuses another producer's name before anything is sent", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("name"), "Bodega Otra");
    await submit();
    expect([save(), document.activeElement, text(), alertText()]).toEqual([[], field("name"), expect.stringContaining("Keep the name “Bodega Ejemplo”."), "Nothing was sent. Check what is marked above."]);
    await type(field("name"), "BODEGA Éjemplo");
    await submit();
    expect(save()).toMatchObject([{ name: "BODEGA Éjemplo" }]);
  });

  it("says which name can't be used, and takes any kind of space", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("name"), "Bodega “Ejemplo”");
    await submit();
    expect([save(), text()]).toEqual([[], expect.stringContaining("Leave out quotation marks")]);
    await type(field("name"), "Bodega\u00a0Ejemplo");
    await submit();
    expect(save()).toMatchObject([{ name: "Bodega Ejemplo" }]);
  });

  it("locks the words and holds the page while a save is on its way", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Valle");
    const go = holdAnswers();
    await submit();
    expect([field("region").readOnly, await leaves()]).toEqual([true, false]);
    await go();
    expect(status()).toEqual(["The page is saved."]);
  });

  it("lets go of somebody who clears what they typed while the account can't be confirmed", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("about"), "Long words");
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => (url === "/api/pilot/account" ? lost() : answer(url, init)));
    await comeBack();
    await press("Clear what I typed");
    expect(await leaves()).toBe(true);
    vi.mocked(fetch).mockImplementation(answer);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect([field("about").value, field("about").closest("[hidden]")]).toEqual(["", null]);
  });

  it("doesn't say that changes are gone which may have been saved", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Valle");
    server.nextSend = ["lostAfter", new Response("<html>", { status: 403 })];
    await submit();
    await submit();
    await press("Drop my changes and show the newest");
    expect([field("region").value, status()]).toEqual(["Valle", ["This is the page as it is now. Check whether your changes are in it."]]);
  });

  it("doesn't say that nothing was saved to somebody who can't save any more and doesn't know", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Valle");
    server.nextSend = ["lostAfter"];
    await submit();
    await joins(bo, "manager");
    await run(server.world, bo.accountId, { kind: "set_role", pageId, memberId: ana.memberId, role: "writer" });
    await comeBack();
    expect([await leaves(), text()]).toEqual([false, expect.stringContaining("We don’t know if this was saved, and you can’t send it again now. Copy what you need, drop your changes, then leave.")]);
    expect(text()).not.toMatch(/is not saved|are not saved/);
  });

  it("takes back that the page is saved when the next save is refused", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Valle");
    await submit();
    expect(status()).toEqual(["The page is saved."]);
    server.nextSend = [refusal("SAFETY_SUSPENDED", 403, "You can’t post now.")];
    await submit();
    expect([status(), alertText()]).toEqual([[], "You can’t post now."]);
  });

  it("leaves no refusal over a form that follows a newer page", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Mine");
    await theirs("Theirs");
    await submit();
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_STALE.message);
    await type(field("region"), "");
    field("about").focus();
    await comeBack();
    expect(document.activeElement).toBe(field("about"));
    expect([field("region").value, alertText(), button("Drop my changes and show the newest"), field("region").readOnly]).toEqual(["Theirs", null, undefined, false]);
  });

  it("has nothing marked in a form that starts over", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("name"), "Another House");
    await submit();
    expect([field("name").getAttribute("aria-invalid"), text()]).toEqual(["true", expect.stringContaining("You can change its capitals, accents and signs, but not its words.")]);
    await leaves();
    await press("Drop my changes and show the newest");
    expect([field("name").value, field("name").getAttribute("aria-invalid"), text()]).toEqual(["Bodega Ejemplo", null, expect.not.stringContaining("Nothing was sent.")]);
  });

  const theirs = (region: string, expectedVersion = 1) => run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion, name: "Bodega Ejemplo", region, about: null });
  const DROP = "Drop my changes and show the newest";

  it("keeps what is typed when somebody else saved, until the person drops it", async () => {
    await open(<PageForm id={pageId} />);
    await theirs("First");
    await comeBack();
    expect(field("region").value).toBe("First");
    await type(field("region"), "Mine");
    await theirs("Theirs", 2);
    await comeBack();
    expect(field("region").value).toBe("Mine");
    await submit();
    expect([alertText(), field("region").value]).toEqual([PRODUCER_REFUSALS.PRODUCER_STALE.message, "Mine"]);
    await press(DROP);
    expect([alertText(), field("region").value, status()]).toEqual([null, "Theirs", ["Your changes are gone. This is the newest version of the page."]]);
    expect(await leaves()).toBe(true);
  });

  it("sends the same words once more after a lost answer, and no others until that is clear", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Valle");
    server.nextSend = ["lostAfter"];
    await submit();
    expect([field("region").readOnly, await leaves(), text()]).toEqual([true, false, expect.stringContaining("Press “Save page” again, or drop your changes, then leave.")]);
    await comeBack();
    expect(field("region").value).toBe("Valle");
    await submit();
    expect([keys(), save().length, status(), field("region").readOnly]).toEqual([1, 2, ["The page is saved."], false]);
    await type(field("region"), "Valle Alto");
    await submit();
    expect([alertText(), save().at(-1)]).toEqual([null, expect.objectContaining({ expectedVersion: 2, region: "Valle Alto" })]);
    await type(field("region"), "Lost");
    server.nextSend = [lost()];
    await submit();
    await press(DROP);
    expect([alertText(), field("region").value, field("region").readOnly, await leaves()]).toEqual([null, "Valle Alto", false, true]);
  });

  it("stops nobody from leaving an untouched form or one put back as it was, and says why it holds a changed one", async () => {
    await open(<PageForm id={pageId} />);
    expect(await leaves()).toBe(true);
    for (const [name, first] of [["name", "Bodega Ejemplo"], ["region", ""]]) {
      await type(field(name), "BODEGA ejemplo");
      expect(await leaves()).toBe(false);
      await type(field(name), first);
      expect(await leaves()).toBe(true);
    }
    await type(field("about"), "New");
    expect([await leaves(), text()]).toEqual([false, expect.stringContaining("Your changes are not saved yet.")]);
    await type(field("about"), "");
    expect([await leaves(), button(DROP)]).toEqual([true, undefined]);
    await type(field("about"), "New");
    await leaves();
    await press(DROP);
    expect([field("about").value, await leaves()]).toEqual(["", true]);
    await type(field("about"), "New");
    server.nextSend = [refusal("SAFETY_SUSPENDED", 403, "You can’t post now.")];
    await submit();
    expect([alertText(), await leaves()]).toEqual(["You can’t post now.", false]);
    await submit();
    expect(await leaves()).toBe(true);
  });

  it("keeps the words of somebody who stops being a manager while they type, and says that readers don't see a hidden page", async () => {
    await joins(bo, "manager");
    await server.world.setHidden(pageId, true, "spam");
    await open(<PageForm id={pageId} />, bo);
    expect(text()).toContain("Only its team sees it until it is restored.");
    await type(field("about"), "My words");
    await run(server.world, ana.accountId, { kind: "set_role", pageId, memberId: bo.memberId, role: "writer" });
    await comeBack();
    expect([alertText(), field("about").value]).toEqual([PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message, "My words"]);
    // They can copy the words and no more.
    expect([field("about").readOnly, button("Save page")!.disabled, await leaves()]).toEqual([true, true, false]);
    await submit();
    expect(server.sent).toEqual([]);
    await press("Drop my changes");
    expect([field("about"), await leaves(), alertText()]).toEqual([null, true, PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message]);
  });

  it("saves nothing for somebody who left the team and came back since the form was opened", async () => {
    await joins(bo, "manager");
    await open(<PageForm id={pageId} />, bo);
    await type(field("about"), "Old words");
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    await joins(bo, "manager");
    await comeBack();
    await submit();
    expect([alertText(), field("about").value]).toEqual([PRODUCER_REFUSALS.PRODUCER_STALE.message, "Old words"]);
    await press(DROP);
    await type(field("about"), "New words");
    await submit();
    expect(status()).toEqual(["The page is saved."]);
  });

  it("says that the page is saved also to somebody who stops being a manager right after it", async () => {
    await joins(bo, "manager");
    await open(<PageForm id={pageId} />, bo);
    await type(field("about"), "We pick by hand.");
    const go = holdAnswers();
    await submit();
    await run(server.world, ana.accountId, { kind: "set_role", pageId, memberId: bo.memberId, role: "writer" });
    await go();
    expect([status(), alertText()]).toEqual([["The page is saved."], PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message]);
  });

  it("is for managers only", async () => {
    await joins(bo);
    await open(<PageForm id={pageId} />, bo);
    expect([alertText(), field("name")]).toEqual([PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message, null]);
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/pilot/producers/manage?id=${pageId}`);
  });

  it("sends somebody who isn't on the team to their own list, not to a team page that they can't open", async () => {
    await open(<PageForm id={pageId} />, bo);
    const link = () => [...document.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")]);
    expect([alertText(), link()]).toEqual([PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message, [["Your producers", "/pilot/producers/manage"]]]);
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect([alertText(), link()]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, [["Your producers", "/pilot/producers/manage"]]]);
  });

  it("says that a region can't be used which has a sign in it that doesn't show", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("region"), "Prio\u200brat");
    await submit();
    expect([server.sent, text(), document.activeElement]).toEqual([[], expect.stringContaining("That region can’t be used."), field("region")]);
    await type(field("region"), "Priorat");
    await submit();
    expect([server.sent.at(-1)?.command, status()]).toEqual([expect.objectContaining({ region: "Priorat" }), ["The page is saved."]]);
  });

  it("sends the same words with the same key after an answer that proves nothing, also one that ends the sign-in", async () => {
    await open(<PageForm id={pageId} />);
    await type(field("about"), "We pick by hand.");
    for (const status of [401, 429]) {
      server.nextSend = [new Response("<html>", { status })];
      await submit();
    }
    server.nextSend = [Response.json({ code: "SAFETY_SLOW_DOWN", message: "Wait a moment." }, { status: 429 })];
    await submit();
    await submit();
    expect([server.sent.length, new Set(server.sent.map((one) => one.operationKey)).size]).toEqual([4, 1]);
  });
});
