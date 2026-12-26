import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGE_RULE, MEMBER_CONSENT, PAGE_LIMIT, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup } from "@/test/render";
import { everyList, joined, losesAnswers, names, noLists, offline, open, passOn, press, rows } from "./people-page.test-helper";
import {
  as, backToTab, button, follow, installPeopleServer, later, leaveTab, member, refusal, said, server, visible, yes, type Member,
} from "./people.test-helper";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const CY = "Cy Example (@cy_example)";
const UNSURE_CY = `We didn't get an answer about ${CY}, so we don't know if it was saved. Check the connection and send it again. Nothing is saved twice.`;
const NOT_YET_CY = `We didn't get an answer about ${CY}, and nothing has changed in Requests so far. Try again.`;
const ACTS = [
  ["Requests", ["Let them follow: Cy Example"], "Cy Example (@cy_example) isn't waiting for an answer any more. Followers shows whether they follow you now."],
  ["Requests", ["Say no to Cy Example"], "Cy Example (@cy_example) isn't waiting for an answer any more. Followers shows whether they follow you now."],
  ["Followers", ["Remove Bo Example", "Yes, remove"], "Bo Example (@bo_example) doesn't follow you any more."],
  ["Following", ["Unfollow Bo Example", "Yes, unfollow"], "You don't follow Bo Example (@bo_example) any more."],
] as const;


describe("the reader's own lists", () => {
  it("shows who waits for an answer first, and takes a yes and a no", async () => {
    let bo!: Member;
    const { ada, page } = await open(async (one) => {
      bo = await member("bo_example", "Bo Example");
      await follow(bo, one);
      await follow(await member("cy_example", "Cy Example"), one);
    });
    expect(names(page, "Requests")).toEqual(["Cy Example", "Bo Example"]);
    await press(page, "Let them follow: Bo Example");
    expect(said(page)).toContain("You said yes to Bo Example (@bo_example).");
    expect(document.activeElement?.textContent).toBe("You said yes to Bo Example (@bo_example).");
    await press(page, "Say no to Cy Example");
    expect(visible(page)).toContain("Nobody is waiting for your answer.");
    expect(server.sent).toMatchObject([{ kind: "answer_follow", accept: true, memberId: bo.memberId, accountId: ada.account }, { kind: "answer_follow", accept: false }]);
    await press(page, "Followers");
    expect(names(page, "Followers")).toEqual(["Bo Example"]);
  });

  it("asks once more before it ends a follow, on either side", async () => {
    const { page } = await open(async (ada) => {
      const bo = await member("bo_example", "Bo Example", "everyone");
      await follow(ada, bo);
      await follow(bo, ada);
      await yes(ada, bo);
    });
    for (const [list, opens, keeps, ends, done] of [
      ["Followers", "Remove Bo Example", "Keep this follower", "Yes, remove", "Bo Example (@bo_example) doesn't follow you any more."],
      ["Following", "Unfollow Bo Example", "Keep following", "Yes, unfollow", "You don't follow Bo Example (@bo_example) any more."],
    ]) {
      await press(page, list);
      await press(page, opens);
      expect(document.activeElement?.getAttribute("role")).toBe("group");
      await press(page, keeps);
      expect(document.activeElement?.getAttribute("aria-label")).toBe(`${opens} (@bo_example)`);
      expect(names(page, list)).toEqual(["Bo Example"]);
      await press(page, opens);
      await press(page, ends);
      expect(said(page)).toContain(done);
      expect(rows(page, list)).toEqual([]);
    }
    expect(server.sent.map(({ kind }) => kind)).toEqual(["remove_follower", "unfollow"]);
  });

  it("shows a hidden name without a page, and can still end that follow", async () => {
    const { page } = await open(async (ada) => {
      const bo = await member("bo_example", "Bo Example", "everyone");
      await follow(ada, bo);
      await as(bo.account, { kind: "set_consent", consent: { agreed: false, version: "membership-test-1" } });
    });
    await press(page, "Following");
    expect(names(page, "Following")).toEqual(["Name hidden"]);
    expect(rows(page, "Following")[0].querySelector("a")).toBeNull();
    expect(visible(page)).not.toMatch(/Bo Example|bo_example/);
    await press(page, "Unfollow Name hidden");
    await press(page, "Yes, unfollow");
    expect(visible(page)).toContain("You don't follow anyone yet.");
  });

  it("drops a request that was taken back or answered elsewhere, in the server's words", async () => {
    let bo!: Member;
    const { ada, page } = await open(async (one) => { bo = await member("bo_example", "Bo Example"); await follow(bo, one); });
    await as(bo.account, { kind: "unfollow", memberId: ada.memberId });
    await press(page, "Let them follow: Bo Example");
    expect(said(page)).toContain(PEOPLE_REFUSALS.PEOPLE_REQUEST_GONE.message);
    expect(visible(page)).toContain("Nobody is waiting for your answer.");
  });

  it("keeps the row when nobody knows what became of the answer, and sends the same key again", async () => {
    const { page } = await open(async (ada) => { await follow(await member("bo_example", "Bo Example"), ada); });
    server.onSend = async () => { throw new TypeError("offline"); };
    await press(page, "Let them follow: Bo Example");
    expect(said(page)).toEqual(["We didn't get an answer about Bo Example (@bo_example), and nothing has changed in Requests so far. Try again."]);
    expect(names(page, "Requests")).toEqual(["Bo Example"]);
    await press(page, "Let them follow: Bo Example");
    expect(said(page)).toHaveLength(1);
    server.onSend = passOn;
    await press(page, "Let them follow: Bo Example");
    expect(new Set((server.sent as { operationKey: string }[]).map(({ operationKey }) => operationKey)).size).toBe(1);
    expect(said(page)).toContain("You said yes to Bo Example (@bo_example).");
  });

  it.each(ACTS)("finds out by itself when what was saved got no answer: %s, %j", async (list, presses, words) => {
    const { page } = await open(everyList);
    await press(page, list);
    server.onSend = losesAnswers;
    for (const label of presses) await press(page, label);
    expect(said(page)).toEqual([words]);
    expect(rows(page, list)).toEqual([]);
  });

  it("says that it doesn't know for as long as the list can't be read, whichever list is opened meanwhile", async () => {
    const { page } = await open(everyList);
    const failed = expect.stringContaining("Check the connection") as string;
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    expect(said(page)).toEqual([expect.stringContaining("we don't know if it was saved"), failed]);
    expect(document.activeElement?.textContent).toContain("we don't know if it was saved");
    await press(page, "Following");
    await press(page, "Requests");
    expect(said(page)[0]).toContain("we don't know if it was saved");
    server.onRead = passOn;
    await press(page, "Followers");
    // Another list says nothing about it.
    expect([names(page, "Followers"), said(page)]).toEqual([["Cy Example", "Bo Example"], [expect.stringContaining("we don't know if it was saved")]]);
    server.onRead = noLists;
    await press(page, "Requests");
    expect(said(page)[0]).toContain("we don't know if it was saved");
  });

  it("keeps the doubt through a refusal, and says no more than that when the first answer turns out to be saved", async () => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await press(page, "Say no to Cy Example");
    expect(said(page).slice(0, 2)).toEqual([PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message, UNSURE_CY]);
    server.onSend = passOn;
    await press(page, "Say no to Cy Example");
    // The yes was saved, so there is no request to say no to.
    expect(said(page)[0]).toBe(ACTS[0][2]);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([said(page), rows(page, "Requests")]).toEqual([[ACTS[0][2]], []]);
  });

  it("says beside a refusal that the first answer has changed nothing so far, once that is known", async () => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: offline, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    Object.assign(server, { onSend: async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS"), onRead: passOn });
    await press(page, "Say no to Cy Example");
    expect(said(page)).toEqual([PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message, NOT_YET_CY]);
  });

  it("doesn't take a list for the answer that was read before it", async () => {
    const { page } = await open(everyList);
    const both = later();
    server.onSend = async (reply) => { await both.wait; await reply(); server.onRead = noLists; throw new TypeError("offline"); };
    await press(page, "Let them follow: Cy Example");
    server.onRead = async (reply) => {
      const old = await reply();
      if (!("people" in await old.clone().json())) return old;
      await both.wait;
      // It lands just behind the answer, before the page has asked for a new list.
      for (let step = 0; step < 50; step += 1) await null;
      return old;
    };
    await backToTab();
    await both.release();
    expect([said(page)[0], names(page, "Requests")]).toEqual([UNSURE_CY, ["Cy Example"]]);
  });

  it("tells what became of an answer also after a change of list, and holds the page until then", async () => {
    const { page } = await open(everyList);
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await press(page, "Let them follow: Cy Example");
    const leave = new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot" } });
    await act(async () => { window.dispatchEvent(leave); });
    expect([leave.defaultPrevented, said(page)]).toEqual([true, ["Your answer is still being saved. Wait a moment, then leave."]]);
    act(() => button(page, "Followers").focus());
    await press(page, "Followers");
    await answer.release();
    expect([said(page), names(page, "Followers")]).toEqual([["You said yes to Cy Example (@cy_example)."], ["Cy Example", "Bo Example"]]);
    expect(document.activeElement).toBe(button(page, "Followers"));
    await press(page, "Following");
    expect(said(page)).toEqual([]);
  });

  it("takes the row out at once, and doesn't wait for the next read", async () => {
    const { page } = await open(everyList);
    for (const before of [false, true]) {
      server.onRead = passOn;
      const waiting = await member(`dee_${before}`, "Dee Example");
      const { profile: { memberId } } = await joined();
      await follow(waiting, { account: server.account!, memberId });
      await backToTab();
      expect(names(page, "Requests")[0]).toBe("Dee Example");
      if (before) await as(waiting.account, { kind: "unfollow", memberId });
      server.onRead = noLists;
      await press(page, "Say no to Dee Example");
      expect(names(page, "Requests")).toEqual(["Cy Example"]);
      expect(said(page)[0]).toBe(before ? PEOPLE_REFUSALS.PEOPLE_REQUEST_GONE.message : `You said no to Dee Example (@dee_${before}).`);
    }
  });

  it("keeps what is open about one person beside what it says about another", async () => {
    const { page } = await open(async (ada) => { await everyList(ada); await follow(await member("dee_example", "Dee Example"), ada); });
    Object.assign(server, { onSend: offline, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await press(page, "Say no to Dee Example");
    expect(said(page).slice(0, 2)).toEqual([PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message, UNSURE_CY]);
    const answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await press(page, "Say no to Dee Example");
    expect(said(page)[0]).toBe(UNSURE_CY);
    await answer.release();
    expect(said(page).slice(0, 2)).toEqual(["You said no to Dee Example (@dee_example).", UNSURE_CY]);
    server.onSend = passOn;
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual(["You said no to Dee Example (@dee_example).", NOT_YET_CY]);
    // Both are open, and each is told apart.
    const dee = await member("dee_again", "Dee Example"), { profile } = await joined();
    await follow(dee, { account: server.account!, memberId: profile.memberId });
    await backToTab();
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Say no to Dee Example");
    expect(said(page).slice(0, 2)).toEqual([NOT_YET_CY, UNSURE_CY.replace("Cy Example (@cy_example)", "Dee Example (@dee_again)")]);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual(["Dee Example (@dee_again) isn't waiting for an answer any more. Followers shows whether they follow you now.", NOT_YET_CY]);
  });

  it("does a second yes when a lost one was saved and the person asked again", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    server.onSend = losesAnswers;
    await press(page, "Say no to Cy Example");
    expect(said(page)).toEqual([ACTS[0][2]]);
    server.onSend = passOn;
    await follow(cy, ada);
    await backToTab();
    expect(said(page)).toEqual([`The earlier request of ${CY} is over. They asked again after that.`]);
    await as(cy.account, { kind: "unfollow", memberId: ada.memberId });
    await backToTab();
    expect(said(page)).toEqual([`${CY} isn't waiting for an answer any more. Followers shows whether they follow you now.`]);
    await follow(cy, ada);
    await backToTab();
    await press(page, "Say no to Cy Example");
    expect([said(page), names(page, "Requests")]).toEqual([["You said no to Cy Example (@cy_example)."], []]);
    expect((server.sent as { operationKey: string }[]).map(({ operationKey }, at, all) => all.findIndex((one) => one.operationKey === operationKey) === at)).toEqual([true, true]);
  });

  it.each([
    ["Requests", ["Say no to Cy Example"], `The earlier request of ${CY} is over. They asked again after that.`],
    ["Followers", ["Remove Bo Example", "Yes, remove"], "Bo Example (@bo_example) didn't follow you for a while. They follow you again now."],
    ["Following", ["Unfollow Bo Example", "Yes, unfollow"], "You didn't follow Bo Example (@bo_example) for a while. You follow them again now."],
  ] as const)("knows a new row of the same person from the one that a lost answer was about: %s", async (list, presses, words) => {
    const { ada, page, around: { bo, cy } } = await open(everyList);
    await press(page, list);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    for (const label of presses) await press(page, label);
    if (list === "Requests") await follow(cy, ada);
    else if (list === "Following") await follow(ada, bo);
    else { await follow(bo, ada); await yes(ada, bo); }
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await backToTab();
    expect([said(page), names(page, list)]).toEqual([[words], [list === "Requests" ? "Cy Example" : "Bo Example"]]);
    // The next answer is about the new row, and is no repeat of the first.
    for (const label of presses) await press(page, label);
    expect([said(page).join().includes("What you sent before"), names(page, list)]).toEqual([false, []]);
  });

  it.each([["an answer", passOn], ["no answer", losesAnswers]] as const)("says only what holds as the row comes back and goes again after %s", async (_, onSend) => {
    const { ada, page, around: { bo } } = await open(everyList);
    await press(page, "Following");
    Object.assign(server, { onSend, onRead: noLists });
    for (const label of ["Unfollow Bo Example", "Yes, unfollow"]) await press(page, label);
    server.onRead = passOn;
    const over = "You don't follow Bo Example (@bo_example) any more.";
    for (const [change, words] of [
      [() => follow(ada, bo), "You didn't follow Bo Example (@bo_example) for a while. You follow them again now."],
      [() => as(ada.account, { kind: "unfollow", memberId: bo.memberId }), over],
    ] as const) {
      await change();
      await backToTab();
      expect(said(page)).toEqual([words]);
    }
  });

  it("doesn't keep a name in an open line that is hidden since then", async () => {
    const { page, around: { cy } } = await open(everyList);
    server.onSend = offline;
    await press(page, "Let them follow: Cy Example");
    await as(cy.account, { kind: "set_consent", consent: { agreed: false, version: MEMBER_CONSENT.version } });
    await backToTab();
    expect([visible(page).includes("Cy Example"), said(page)]).toEqual([false, [expect.stringMatching(/^We didn't get an answer about Name hidden .* nothing has changed in Requests so far/u)]]);
  });

  it("stops saying that nothing has changed once a newer read doesn't show the row any more", async () => {
    const guests: Member[] = [];
    const { ada, page } = await open(async (one) => {
      for (let at = 0; at <= PAGE_LIMIT + 1; at += 1) {
        vi.useFakeTimers({ now: Date.UTC(2026, 0, 1, 9, at), toFake: ["Date"] });
        await follow(guests[at] = await member(`guest_${at}`, `Guest ${at}`), one);
      }
    });
    await press(page, "Show earlier ones");
    server.onSend = offline;
    await press(page, "Let them follow: Guest 0");
    server.onRead = passOn;
    await press(page, "Followers");
    await as(ada.account, { kind: "answer_follow", memberId: guests[0].memberId, accept: false });
    await press(page, "Requests");
    vi.useRealTimers();
    expect([names(page, "Requests").length, said(page)]).toEqual([PAGE_LIMIT, [expect.stringMatching(/^We didn't get an answer about Guest 0 .*, so we don't know if it was saved\./u)]]);
  });

  it("stops saying it also when the row went while the same answer was sent again", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    server.onSend = offline;
    await press(page, "Let them follow: Cy Example");
    expect(said(page)).toEqual([NOT_YET_CY]);
    const answer = later();
    server.onSend = async () => { await answer.wait; server.onRead = noLists; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); };
    await press(page, "Let them follow: Cy Example");
    await as(cy.account, { kind: "unfollow", memberId: ada.memberId });
    await backToTab();
    await answer.release();
    expect(said(page).slice(0, 2)).toEqual([PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message, UNSURE_CY]);
  });

  it("doesn't say that something was done when the server only repeats its first answer", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Say no to Cy Example");
    await follow(cy, ada);
    server.onSend = passOn;
    await press(page, "Say no to Cy Example");
    const before = "What you sent before about Cy Example (@cy_example) was saved.";
    expect([said(page)[0], names(page, "Requests")]).toEqual([before, ["Cy Example"]]);
    server.onRead = passOn;
    await backToTab();
    expect([said(page), names(page, "Requests")]).toEqual([[`${before} They asked again after that.`], ["Cy Example"]]);
    await press(page, "Say no to Cy Example");
    expect([said(page), names(page, "Requests")]).toEqual([["You said no to Cy Example (@cy_example)."], []]);
  });

  it("lets the next answer about someone tell what became of the first, and not a list that is read meanwhile", async () => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Say no to Cy Example");
    const answer = later();
    Object.assign(server, { onSend: async (reply: () => Promise<Response>) => { await answer.wait; return reply(); }, onRead: passOn });
    await press(page, "Say no to Cy Example");
    // The first may have worked, and this one may be done already. So nothing is said until it answers.
    expect(said(page)).not.toContain(UNSURE_CY);
    await backToTab();
    expect(said(page)).toEqual([]);
    await answer.release();
    expect([said(page), names(page, "Requests")]).toEqual([["What you sent before about Cy Example (@cy_example) was saved."], []]);
  });

  it("goes on saying what became of an answer, also when the next read fails, until something else is asked", async () => {
    const { page } = await open(everyList);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Let them follow: Cy Example");
    await press(page, "Followers");
    expect(said(page)[0]).toBe("We didn't get an answer about Cy Example (@cy_example), so we don't know if it was saved. Open Requests to check. Nothing is saved twice.");
    server.onRead = passOn;
    await press(page, "Requests");
    await backToTab();
    expect(said(page)).toEqual([ACTS[0][2]]);
    server.onRead = noLists;
    await backToTab();
    expect(said(page)[0]).toBe(ACTS[0][2]);
    await press(page, "Following");
    expect(said(page)).toEqual([expect.stringContaining("Check the connection")]);
  });

  it("lets what was read go once the person has been away from the tab, and keeps what they have not seen yet", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    await press(page, "Let them follow: Cy Example");
    await leaveTab();
    expect(said(page)).toEqual(["You said yes to Cy Example (@cy_example)."]);
    await backToTab();
    expect(said(page)).toEqual([]);
    await as(cy.account, { kind: "unfollow", memberId: ada.memberId });
    await follow(cy, ada);
    await backToTab();
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await press(page, "Say no to Cy Example");
    await leaveTab();
    await answer.release();
    // They leave again while the page still checks who is here, so they have not seen it.
    const check = later();
    server.onRead = async (reply) => { await check.wait; return reply(); };
    await backToTab();
    await leaveTab();
    server.onRead = passOn;
    await backToTab();
    await check.release();
    expect(said(page)).toEqual(["You said no to Cy Example (@cy_example)."]);
  });

  it("says a refusal until it was read, also one that came while the person was away", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    const { message } = PEOPLE_REFUSALS.PEOPLE_REQUEST_GONE;
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await as(cy.account, { kind: "unfollow", memberId: ada.memberId });
    await press(page, "Let them follow: Cy Example");
    await leaveTab();
    await answer.release();
    await backToTab();
    expect(said(page)).toEqual([message]);
    await leaveTab();
    await follow(cy, ada);
    await backToTab();
    expect([said(page), names(page, "Requests")]).toEqual([[], ["Cy Example"]]);
  });

  it("says only what stays true when the person did something else since the answer", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await press(page, "Let them follow: Cy Example");
    await leaveTab();
    await answer.release();
    await as(cy.account, { kind: "unfollow", memberId: ada.memberId });
    await follow(cy, ada);
    await backToTab();
    expect([said(page), names(page, "Requests")]).toEqual([["You said yes to Cy Example (@cy_example). They asked again after that."], ["Cy Example"]]);
  });

  it("keeps what is open about someone in one list when they are answered in another", async () => {
    const { page } = await open(everyList);
    await press(page, "Followers");
    Object.assign(server, { onSend: offline, onRead: noLists });
    for (const label of ["Remove Bo Example", "Yes, remove"]) await press(page, label);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    for (const label of ["Following", "Unfollow Bo Example", "Yes, unfollow"]) await press(page, label);
    expect(said(page)).toEqual(["You don't follow Bo Example (@bo_example) any more.", expect.stringMatching(/^We didn't get an answer about Bo Example .* Open Followers to check\./u)]);
  });

  it("calls someone by the name they have now when they are in the list again", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    Object.assign(server, { onSend: losesAnswers, onRead: noLists });
    await press(page, "Say no to Cy Example");
    await as(cy.account, { kind: "save_profile", expectedVersion: 1, displayName: "Cyan Example", audience: "followers" });
    await follow(cy, ada);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual(["The earlier request of Cyan Example (@cy_example) is over. They asked again after that."]);
  });

  it("answers a new row at the first press, also when the answer about the old one was lost after it came", async () => {
    const { ada, page, around: { cy } } = await open(everyList);
    const answer = later();
    server.onSend = async (reply) => { await reply(); await answer.wait; server.onRead = noLists; throw new TypeError("offline"); };
    await press(page, "Say no to Cy Example");
    await follow(cy, ada);
    await backToTab();
    await answer.release();
    expect([said(page)[0], names(page, "Requests")]).toEqual([UNSURE_CY, ["Cy Example"]]);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await press(page, "Say no to Cy Example");
    expect([said(page), names(page, "Requests")]).toEqual([["You said no to Cy Example (@cy_example)."], []]);
  });

  it("takes nobody out of another list than the one that the answer was for", async () => {
    const { page } = await open(everyList);
    const answer = later();
    await press(page, "Following");
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await press(page, "Unfollow Bo Example");
    await press(page, "Yes, unfollow");
    await press(page, "Followers");
    server.onRead = noLists;
    await answer.release();
    expect([said(page)[0], names(page, "Followers")]).toEqual(["You don't follow Bo Example (@bo_example) any more.", ["Bo Example"]]);
  });

  it("shows nothing of one list in another, and says on the button what is being done", async () => {
    const { page } = await open(everyList);
    const read = later();
    server.onRead = async (reply) => { await read.wait; return reply(); };
    await press(page, "Followers");
    expect([names(page, "Followers"), said(page)]).toEqual([[], ["Loading…"]]);
    await read.release();
    expect(names(page, "Followers")).toEqual(["Bo Example"]);
    server.onRead = noLists;
    await press(page, "Following");
    expect(said(page)).toEqual([expect.stringContaining("Check the connection")]);
    server.onRead = () => new Promise(() => {});
    await press(page, "Requests");
    expect(names(page, "Requests")).toEqual([]);
    expect(said(page)).toEqual(["Loading…"]);
    server.onRead = passOn;
    await press(page, "Following");
    await press(page, "Requests");
    server.onSend = () => new Promise(() => {});
    await press(page, "Let them follow: Cy Example");
    expect([button(page, "Saving…").getAttribute("aria-label"), button(page, "Say no").disabled]).toEqual([null, true]);
  });

  it("says on the pressed button only that it is saving, and sends nothing else meanwhile", async () => {
    const { page } = await open(async (ada) => { await everyList(ada); await follow(await member("dee_example", "Dee Example"), ada); });
    server.onSend = () => new Promise(() => {});
    await press(page, "Say no to Cy Example");
    const buttons = [...page.querySelectorAll<HTMLButtonElement>("li button")];
    expect(buttons.map((one) => one.textContent)).toEqual(["Let them follow", "Say no", "Let them follow", "Saving…"]);
    expect(buttons.every((one) => one.disabled || one.getAttribute("aria-disabled") === "true")).toBe(true);
  });

  it("tells two people with the same name apart, and keeps each name in its own direction", async () => {
    const { page } = await open(async (ada) => {
      for (const handle of ["sam_one", "sam_two"]) {
        const sam = await member(handle, "Sam Example");
        await follow(sam, ada);
        await yes(ada, sam);
      }
    });
    await press(page, "Followers");
    expect([...page.querySelectorAll("li button")].map((one) => one.getAttribute("aria-label"))).toEqual(["Remove Sam Example (@sam_two)", "Remove Sam Example (@sam_one)"]);
    await press(page, "Remove Sam Example");
    const question = document.activeElement!;
    expect(question.textContent).toContain("Sam Example (@sam_two) stops seeing what you share");
    await press(page, "Yes, remove");
    expect(said(page)).toEqual(["Sam Example (@sam_two) doesn't follow you any more."]);
    for (const part of [question, document.activeElement!, rows(page, "Followers")[0].querySelector("a")!]) expect(part.querySelector("bdi")?.textContent).toBe("Sam Example");
  });

  it("offers nothing for a closed profile, and no second try for a part that isn't built", async () => {
    server.onRead = async (reply) => {
      const answer = await reply(), body = await answer.clone().json();
      return "people" in body ? Response.json({ ...body, people: body.people.map((one: object) => ({ ...one, person: { state: "former" } })) }) : answer;
    };
    const { page } = await open(everyList);
    expect(names(page, "Requests")).toEqual(["Former member"]);
    expect(page.querySelector("li button")).toBeNull();
    server.onRead = async (reply) => { const answer = await reply(); return "people" in await answer.clone().json() ? Response.json({ code: "not_ready", message: "This part of Terroir isn't open yet." }, { status: 503 }) : answer; };
    await press(page, "Followers");
    expect([visible(page).includes("isn't open yet"), button(page, "Try again")]).toEqual([true, undefined]);
  });

  it("says that nobody sees what was shared while the agreement is withdrawn, except in the list of who they follow", async () => {
    const { page } = await open(async (ada) => { await everyList(ada); await as(ada.account, { kind: "set_consent", consent: { agreed: false, version: "membership-test-1" } }); });
    const line = "nobody sees what you shared until you agree again.", seen: boolean[] = [];
    for (const list of ["Requests", "Followers", "Following"]) { await press(page, list); seen.push(visible(page).includes(line)); }
    expect(seen).toEqual([true, true, false]);
  });

  it("says why a yes was refused, with the way out", async () => {
    const { page } = await open(async (ada) => {
      await follow(await member("bo_example", "Bo Example"), ada);
      await server.world.outdate(ada.account, "consent");
    });
    await press(page, "Let them follow: Bo Example");
    expect(said(page).join()).toContain(PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message);
    expect(page.querySelector('[role="alert"] a')!.getAttribute("href")).toBe("/pilot/people/me");
    server.onSend = async () => Response.json({ code: "SAFETY_SLOW_DOWN", message: "That is a lot at once. Wait a little." }, { status: 429 });
    act(() => page.querySelector<HTMLElement>('button[aria-label^="Let them follow: Bo Example"]')!.focus());
    await press(page, "Let them follow: Bo Example");
    expect(document.activeElement?.textContent).toBe("That is a lot at once. Wait a little.");
    expect(said(page)).toEqual(["That is a lot at once. Wait a little."]);
    await press(page, "Followers");
    expect(said(page)).toEqual([]);
  });

  it.each(["consent", "age"] as const)("stops asking for the %s that was given on another device meanwhile", async (what) => {
    const { ada, page } = await open(async (one) => {
      await follow(await member("bo_example", "Bo Example"), one);
      await server.world.outdate(one.account, what);
    });
    const { message } = PEOPLE_REFUSALS[what === "age" ? "PEOPLE_AGE_NEEDED" : "PEOPLE_CONSENT_NEEDED"];
    await press(page, "Let them follow: Bo Example");
    await leaveTab();
    await backToTab();
    expect(said(page).join()).toContain(message);
    await as(ada.account, what === "age" ? { kind: "confirm_age", age: { oldEnough: true, ruleVersion: AGE_RULE.version, country: "ES" } } : { kind: "set_consent", consent: { agreed: true, version: MEMBER_CONSENT.version } });
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("calls two hidden names from the same minute by their place in the list", async () => {
    const { page } = await open(async (ada) => {
      for (const name of ["bo", "cy"]) {
        const one = await member(`${name}_example`, name);
        await follow(one, ada);
        await as(one.account, { kind: "set_consent", consent: { agreed: false, version: MEMBER_CONSENT.version } });
      }
    });
    const labels = [...page.querySelectorAll('button[aria-label^="Say no"]')].map((one) => one.getAttribute("aria-label"));
    expect(labels).toEqual([expect.stringMatching(/\), row 1$/u), expect.stringMatching(/\), row 2$/u)]);
  });

  it("shows one page at a time and loses its place for nothing", async () => {
    const guests: Member[] = [];
    const { ada, page } = await open(async (one) => {
      for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(guests[index] = await member(`guest_${index}`, `Guest ${index}`), one);
    });
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT);
    await press(page, "Show earlier ones");
    expect(names(page, "Requests").at(-1)).toBe("Guest 0");
    expect(new Set(names(page, "Requests")).size).toBe(PAGE_LIMIT + 1);
    await backToTab();
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT + 1);
    await press(page, "Say no to Guest 0");
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT);
    expect(button(page, "Show earlier ones")).toBeUndefined();
    await as(guests[1].account, { kind: "unfollow", memberId: ada.memberId });
    await press(page, "Let them follow: Guest 1");
    expect(said(page)).toContain(PEOPLE_REFUSALS.PEOPLE_REQUEST_GONE.message);
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT - 1);
  });

  /** One more person than fits on a page waits. The first who asked is Guest 0, at the end. */
  async function crowd() {
    const guests: Member[] = [];
    const opened = await open(async (ada) => {
      for (let index = 0; index <= PAGE_LIMIT; index += 1) await follow(guests[index] = await member(`guest_${index}`, `Guest ${index}`), ada);
    });
    return { ...opened, guests };
  }

  it("reads a list that was opened further again, all of it", async () => {
    const { ada, page, guests } = await crowd();
    await press(page, "Show earlier ones");
    expect(document.activeElement).toBe(rows(page, "Requests")[PAGE_LIMIT]);
    await as(guests[0].account, { kind: "set_consent", consent: { agreed: false, version: "membership-test-1" } });
    await as(guests[1].account, { kind: "unfollow", memberId: ada.memberId });
    await follow(await member("late_guest", "Late Guest"), ada);
    await backToTab();
    expect(names(page, "Requests")).toHaveLength(PAGE_LIMIT + 1);
    expect([names(page, "Requests")[0], names(page, "Requests").at(-1)]).toEqual(["Late Guest", "Name hidden"]);
    expect(visible(page)).not.toMatch(/Guest [01](?!\d)/);
  });

  it("goes on from where it stopped when earlier rows could not be read, and takes no row twice", async () => {
    const { page } = await crowd();
    server.onRead = noLists;
    await press(page, "Show earlier ones");
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT);
    expect(button(page, "Show earlier ones")).toBeUndefined();
    act(() => button(page, "Try again").focus());
    const slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    await press(page, "Try again");
    // The page asks who is here meanwhile, and the list is read once more.
    await backToTab();
    await slow.release();
    expect(new Set(names(page, "Requests")).size).toBe(PAGE_LIMIT + 1);
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT + 1);
    expect(document.activeElement).toBe(rows(page, "Requests")[PAGE_LIMIT]);
    // Once: the next read leaves the focus alone.
    act(() => (document.activeElement as HTMLElement).blur());
    await backToTab();
    expect(document.activeElement).toBe(document.body);
    // Another list, and this one again, start at the first page.
    await press(page, "Followers");
    const reads = vi.mocked(fetch).mock.calls.length;
    await press(page, "Requests");
    expect(vi.mocked(fetch).mock.calls.length - reads).toBe(1);
    expect(rows(page, "Requests")).toHaveLength(PAGE_LIMIT);
  });

  it("never puts an older reading in the place of a newer one", async () => {
    const { ada, page } = await open(everyList);
    const slow = later();
    server.onRead = async (reply) => { const old = await reply(); if ("people" in await old.clone().json()) await slow.wait; return old; };
    await backToTab();
    server.onRead = passOn;
    await follow(await member("dee_example", "Dee Example"), ada);
    await backToTab();
    await slow.release();
    expect(names(page, "Requests")).toEqual(["Dee Example", "Cy Example"]);
  });

  it("doesn't take a row for gone that new ones moved to a part that isn't open", async () => {
    const { ada, page } = await crowd();
    const last = names(page, "Requests").at(-1)!;
    server.onSend = async () => { await follow(await member("late_guest", "Late Guest"), ada); throw new TypeError("offline"); };
    await press(page, `Say no to ${last}`);
    expect(names(page, "Requests")).not.toContain(last);
    expect(said(page)[0]).toContain("we don't know if it was saved");
    server.onSend = losesAnswers;
    await press(page, "Say no to Late Guest");
    expect(said(page).slice(0, 1)).toEqual(["Late Guest (@late_guest) isn't waiting for an answer any more. Followers shows whether they follow you now."]);
  });

  it("offers to try again when a list can't be read", async () => {
    server.onRead = async (reply) => { const answer = await reply(); return "view" in await answer.clone().json() && (await answer.clone().json()).view === "me" ? answer : new Response("Bad gateway", { status: 502 }); };
    const { page } = await open();
    expect(said(page)).toEqual(["Terroir can't answer right now. Try again in a moment."]);
    server.onRead = (reply) => reply();
    await press(page, "Try again");
    expect(said(page)).toEqual([]);
    expect(visible(page)).toContain("Nobody is waiting for your answer.");
  });
});
