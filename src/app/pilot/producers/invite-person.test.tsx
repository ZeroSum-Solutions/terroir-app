import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { click } from "@/test/render";

import { NOT_A_HANDLE } from "./find-people";
import { accept, button, comeBack, dialog, endTest, holdAnswers, labelled, press, pressLabelled, pretendProducers, run, settle, show, status, submit, text, type, type Who } from "./producers-test-helpers";
import { TeamPage } from "./team-page";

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

const open = (element: Parameters<typeof show>[1], who: Who = ana) => show(server, element, who);
const section = (id: string) => [...document.querySelectorAll(`section[aria-labelledby="${id}"] li`)].map((row) => row.textContent);
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

describe("inviting somebody", () => {
  it("finds somebody by handle and invites them in the role that was chosen", async () => {
    await open(<TeamPage id={pageId} />);
    await type(field("handle"), "b!");
    await submit();
    expect([text(), document.activeElement, status()]).toEqual([expect.stringContaining(NOT_A_HANDLE), field("handle"), ["Nobody was looked up. Check the handle."]]);
    await type(field("handle"), "nobody");
    await submit();
    expect(status()).toEqual([expect.stringContaining("We can’t find anybody with that handle.")]);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => (String(url).startsWith("/api/pilot/people") ? new Response("<html>", { status: 502 }) : answer(url, init)));
    await submit();
    expect([status(), text(), document.activeElement]).toEqual([["We couldn’t look this up. Check the connection, then try again."], expect.not.stringContaining(NOT_A_HANDLE), field("handle")]);
    vi.mocked(fetch).mockImplementation(answer);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "@bo_t");
    button("Find")!.focus();
    await submit();
    expect([status(), document.activeElement?.getAttribute("aria-label")]).toEqual([["1 person found"], "People found"]);
    await pressLabelled("Invite @bo_test");
    await click(document.querySelectorAll('dialog input[type="radio"]')[1]);
    await press("Send invitation");
    expect(server.sent.at(-1)?.command).toEqual({ kind: "invite", pageId, memberId: bo.memberId, role: "manager" });
    expect(section("team-history")[0]).toContain("invited Name of bo_test @bo_test as a manager");
    expect([status(), dialog(), field("handle").value]).toEqual([["You invited @bo_test."], null, ""]);
    await pressLabelled("Take back the invitation of @bo_test");
    await press("Take it back");
    expect([status(), section("team-people").length, document.activeElement?.textContent]).toEqual([["You took the invitation back."], 1, "You took the invitation back."]);
  });

  it("shows nobody who was found for somebody else", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    const answer = vi.mocked(fetch).getMockImplementation()!;
    // Somebody else signs in from another tab, and this page isn't told. The answer to the search is theirs.
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/pilot/people")) server.signedIn = bo.accountId;
      return answer(url, init);
    });
    await submit();
    expect([labelled("Invite @bo_test"), labelled("People found"), text()]).toEqual([null, null, expect.stringContaining(PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message)]);
  });

  it("asks again who is here when the search says that nobody is signed in", async () => {
    await open(<TeamPage id={pageId} />);
    await type(field("handle"), "bo_t");
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (!String(url).startsWith("/api/pilot/people")) return answer(url, init);
      server.signedIn = null;
      return new Response(null, { status: 401 });
    });
    await submit();
    expect([field("handle"), text()]).toEqual([null, expect.stringContaining("You’re signed out")]);
  });

  it("drops who was found when the sign-in changed meanwhile, also for the same person", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let go: () => void = () => undefined;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/pilot/people")) await new Promise<void>((resolve) => { go = resolve; });
      return answer(url, init);
    });
    await submit();
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    await act(async () => go());
    await settle();
    expect(labelled("Invite @bo_test")).toBeNull();
  });

  it("drops who was found, and who is still looked for, once other words stand there", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    await submit();
    expect(labelled("Invite @bo_test")).not.toBeNull();
    await type(field("handle"), "bo_te");
    expect([labelled("Invite @bo_test"), status()]).toEqual([null, []]);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let go: () => void = () => undefined;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/pilot/people")) await new Promise<void>((resolve) => { go = resolve; });
      return answer(url, init);
    });
    await submit();
    expect(button("Looking…")).toBeDefined();
    await type(field("handle"), "cat");
    expect([button("Looking…"), button("Find")?.disabled]).toEqual([undefined, false]);
    await act(async () => go());
    await settle();
    expect([labelled("Invite @bo_test"), status(), button("Find")?.disabled]).toEqual([null, [], false]);
    vi.mocked(fetch).mockImplementation(answer);
    await submit();
    expect(status()).toEqual(["1 person found"]);
  });

  it("takes away what was wrong with the handle as soon as it is changed", async () => {
    await open(<TeamPage id={pageId} />);
    await type(field("handle"), "b!");
    await submit();
    expect(text()).toContain(NOT_A_HANDLE);
    await type(field("handle"), "bo");
    expect([text().includes(NOT_A_HANDLE), status()]).toEqual([false, []]);
  });

  it("doesn't say that somebody was invited who was already", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    await submit();
    await pressLabelled("Invite @bo_test");
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    await press("Send invitation");
    expect(status()).toEqual(["@bo_test is already on the team or invited."]);
  });

  it("shows an invitation whose answer was lost, and leaves alone who goes on typing", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    await submit();
    await pressLabelled("Invite @bo_test");
    server.nextSend = ["lostAfter"];
    await press("Send invitation");
    await press("Not now");
    expect(section("team-people")).toHaveLength(2);
    await pressLabelled("Take back the invitation of @bo_test");
    await press("Take it back");
    expect(document.activeElement?.textContent).toBe("You took the invitation back.");
    field("handle").focus();
    await comeBack();
    expect([status(), document.activeElement]).toEqual([expect.arrayContaining(["You took the invitation back."]), field("handle")]);
  });

  it("isn't there while the page is hidden", async () => {
    await server.world.setHidden(pageId, true);
    await open(<TeamPage id={pageId} />);
    expect(field("handle")).toBeNull();
  });

  it("keeps an open sheet, and the answer to it, when the page is hidden meanwhile", async () => {
    await open(<TeamPage id={pageId} />);
    server.found = [{ ...bo, handle: "bo_test" }];
    await type(field("handle"), "bo_t");
    await submit();
    await pressLabelled("Invite @bo_test");
    const go = holdAnswers();
    await press("Send invitation");
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect(dialog()).not.toBeNull();
    await go();
    expect([dialog(), status(), field("handle")]).toEqual([null, ["You invited @bo_test."], null]);
  });
});
