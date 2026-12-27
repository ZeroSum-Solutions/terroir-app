import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { cleanup, click } from "@/test/render";

import { alertText, ana, bo, button, member, post, run, settle, tap, testAddress, type, uuid } from "../safety-test-helpers";
import {
  choose, club, comeBack, decideTests, elsewhere, goTo, justBack, later, mod, news, open, press, rule, rulings, save, server, slowDown, warn, why,
} from "./decide-test-helpers";

vi.mock("next/navigation", async () => ({ useSearchParams: (await import("../safety-test-helpers")).useTestAddress }));

decideTests();

describe("a decision whose case was left", () => {
  it.each([
    ["lost", "saved but lost", "got no answer, so it may have been saved: warn the person."],
    ["refused", Response.json({ code: "SAFETY_CASE_CHANGED" }, { status: 409 }), "was not saved: warn the person."],
  ] as const)("tells a moderator who has gone on to another case that a decision was %s", async (_what, answer, end) => {
    for (const next of [club, null]) {
      server.next = [];
      const page = await open();
      await warn(next ? "To a case." : "To the list.");
      const late = Promise.withResolvers<typeof answer>();
      server.next = [late.promise];
      await save();
      await goTo(next);
      server.reads = [];
      await act(async () => late.resolve(answer instanceof Response ? answer.clone() as never : answer));
      await settle();
      // Two cases can have the same title.
      expect(alertText()).toContain(next ? `Your decision about another case, “Post by \u2068ana_test\u2069”, ${end}` : `Your decision about “Post by \u2068ana_test\u2069” ${end}`);
      expect(page.querySelector('[role="alert"] a')?.getAttribute("href")).toBe(`/pilot/safety/desk?kind=post&id=${post.id}`);
      // What is on the page may be older than the decision.
      expect(server.reads).toEqual([next ? "case" : "desk"]);
      await goTo(next ? null : club);
      expect(page.textContent).toContain("Your decision about");
      await goTo(post);
      await goTo(null);
      expect(page.textContent).not.toContain("Your decision about");
      await cleanup();
    }
  });

  it("says nothing about a decision that was saved after its case was left, and shows what came of it", async () => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave();
    expect(page.textContent).toContain("Post by");
    await answer(null);
    expect([alertText(), page.textContent?.includes("Post by")]).toEqual([null, false]);
  });

  it.each([["a refusal", true, "was not saved: warn the person."], ["no answer", false, "got no answer, so it may have been saved: warn the person."]] as const)("says it again on the next page when the case is left with %s on it", async (_what, refused, end) => {
    server.next = [refused ? slowDown() : "lost"];
    const page = await open();
    await warn();
    await save();
    // The answer may have come between the press on the link and the next page.
    await goTo(null);
    expect(news()).toEqual([`Your decision about “Post by ana_test” ${end}`]);
    expect(server.reads.at(-1)).toBe("desk");
    await goTo(post);
    await goTo(null);
    expect(page.textContent).not.toContain("Your decision about");
  });

  it("says nothing on the next page about a refusal that was followed by a look at the case, or by a decision", async () => {
    server.next = [slowDown()];
    await open();
    await warn();
    await save();
    server.safety.find(post)!.deleted = true;
    await comeBack();
    await press("Read the case again");
    await goTo(null);
    expect(news()).toEqual([]);
    await goTo(post);
    server.next = [slowDown()];
    await choose("Suspend the person");
    await choose("7 days");
    await rule("hate");
    await type(why(), "Stop.");
    await save();
    await warn();
    await save();
    expect(await rulings()).toEqual(["warn"]);
    await goTo(null);
    expect(news()).toEqual([]);
  });

  it.each([["saved but lost", []], ["lost", ["Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person."]]] as const)("says a doubt again on the next page unless the case has shown what became of it: %s", async (answer, said) => {
    server.next = [answer];
    await open();
    await warn();
    await save();
    await press("Read the case again");
    await goTo(null);
    expect(news()).toEqual(said);
  });

  type Late = null | Response | "lost" | "saved but lost";
  /** Sends what is filled in and goes to the list. The answer comes when the function it gives back is called. */
  async function saveAndLeave() {
    const late = Promise.withResolvers<Late>();
    server.next = [late.promise];
    await save();
    await goTo(null);
    return async (answer: Late) => { await act(async () => late.resolve(answer)); await settle(); };
  }

  it("keeps each piece of news until the moderator has opened its case or closed it", async () => {
    const page = await open();
    await warn();
    const first = await saveAndLeave();
    await goTo(club);
    await choose("Take no action");
    await type(why(), "Fine.");
    const second = await saveAndLeave();
    await first("saved but lost");
    await second(slowDown());
    const [lost, refused] = ["Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person.", "Your decision about “Club” was not saved: take no action."];
    expect(news()).toEqual([lost, refused]);
    // The second half of a double tap closes nothing.
    later();
    await tap(button("Close"));
    await tap(button("Close"));
    expect(news()).toEqual([refused]);
    expect(page.contains(document.activeElement)).toBe(true);
    await goTo(post);
    expect(news()).toEqual(["Your decision about another case, “Club”, was not saved: take no action."]);
    await goTo(club);
    expect(news()).toEqual([]);
  });

  it("keeps the news until its case is on the page", async () => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave();
    await answer("saved but lost");
    server.nextRead = [new Response(null, { status: 502 }) as never];
    await goTo(post);
    expect(page.textContent).toContain("We couldn’t load this.");
    expect(news()).toEqual(["Your earlier decision about this case got no answer, so it may have been saved: warn the person."]);
    await goTo(null);
    expect(news()).toEqual(["Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person."]);
    // Somebody else on this device opens it, and reads of it say nothing to the one who waits for the news.
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    server.safety.moderators.add(uuid(4));
    server.signedIn = uuid(4);
    await comeBack();
    await goTo(post);
    expect([page.textContent?.includes("Warned the person"), news()]).toEqual([true, []]);
    await goTo(null);
    server.signedIn = mod;
    await comeBack();
    expect(news()).toEqual(["Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person."]);
    server.nextRead = [new Response(null, { status: 502 }) as never];
    await goTo(post);
    await press("Try again");
    expect([page.textContent?.includes("Warned the person"), news()]).toEqual([true, []]);
  });

  it("keeps news that came while its case was being read, because that read may be older", async () => {
    await open();
    await warn();
    const answer = await saveAndLeave(), late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await goTo(post);
    await answer("saved but lost");
    await act(async () => late.resolve(undefined));
    await settle();
    expect(document.querySelector("textarea")).not.toBeNull();
    expect(news()).toEqual(["Your earlier decision about this case got no answer, so it may have been saved: warn the person."]);
  });

  const gone = () => Response.json({ code: "SAFETY_NOT_FOUND" }, { status: 404 });
  it.each([
    ["the answer said so on the page", "was not saved", async () => { server.next = [gone()]; await save(); await goTo(null); }],
    ["the answer said so later", "was not saved", async () => { await (await saveAndLeave())(gone()); }],
    ["a read said so", "got no answer, so it may have been saved", async () => {
      server.next = ["lost"];
      await save();
      server.nextRead = [gone() as never];
      await comeBack();
      await goTo(null);
    }],
  ] as const)("names no case that its person may not open any more, and leads to none: %s", async (_what, end, leave) => {
    const page = await open();
    await warn();
    await leave();
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([[`Your decision ${end}: warn the person.`], null]);
    await goTo(club);
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([[`Your decision about another case ${end}: warn the person.`], null]);
    await press("Close");
    expect(news()).toEqual([]);
  });

  /** The person joins what the case is about, so that it is not theirs to decide any more. */
  const joinIt = (team: string[] = [mod]) => { server.safety.find(post)!.team = team; };
  it.each([
    ["when it was opened from the news", async () => { const answer = await saveAndLeave(); await answer("lost"); joinIt(); await goTo(post); }],
    ["while the decision was on its way", async () => {
      const late = Promise.withResolvers<Late>();
      server.next = [late.promise];
      await save();
      joinIt();
      await comeBack();
      await goTo(null);
      await act(async () => late.resolve("lost"));
      await settle();
    }],
    ["when it was opened again, before the answer came", async () => { const answer = await saveAndLeave(); joinIt(); await goTo(post); await goTo(club); await answer("lost"); }],
    ["after another decision about it", async () => {
      await (await saveAndLeave())("lost");
      await goTo(post);
      const [first, second] = [Promise.withResolvers<Late>(), Promise.withResolvers<Late>()];
      server.next = [first.promise, second.promise];
      await warn("One.");
      await save();
      await goTo(null);
      await goTo(post);
      await warn("Two.");
      await save();
      await goTo(null);
      await act(async () => first.resolve("lost"));
      await act(async () => second.resolve(gone()));
      await settle();
      await press("Close");
    }],
  ] as const)("names no case after the server has said that it is not there: %s", async (_what, refuse) => {
    const page = await open();
    await warn();
    await refuse();
    await goTo(club);
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([[expect.stringMatching(/^Your decision about another case (got|was)/)], null]);
    await goTo(null);
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([[expect.stringMatching(/^Your decision (got|was)/)], null]);
  });

  const lostNews = "Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person.";

  it("names a case again once it is back", async () => {
    await open();
    await warn();
    await (await saveAndLeave())("lost");
    joinIt();
    await goTo(post);
    // Also when the desk was closed in between.
    server.safety.moderators.clear();
    await comeBack();
    server.safety.moderators.add(mod);
    joinIt([]);
    await goTo(null);
    expect(news()).toEqual(["Your decision got no answer, so it may have been saved: warn the person."]);
    await goTo(post);
    expect(news()).toEqual([]);
    await warn("Once more.");
    await (await saveAndLeave())("lost");
    expect(news()).toEqual([lostNews]);
  });

  it.each([["the desk", "SAFETY_NOT_MODERATOR"], ["the case", "SAFETY_NOT_FOUND"]] as const)("still names a case to its moderator when %s is closed to somebody else who was here", async (_what, code) => {
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    if (code === "SAFETY_NOT_FOUND") server.safety.moderators.add(uuid(4));
    joinIt([uuid(4)]);
    const page = await open();
    await warn();
    await (await saveAndLeave())("lost");
    server.signedIn = uuid(4);
    await comeBack();
    if (code === "SAFETY_NOT_FOUND") await goTo(post);
    expect([page.textContent, news()]).toEqual([expect.stringContaining(SAFETY_REFUSALS[code].message), []]);
    await goTo(null);
    // Before the list of the one who is back has been read.
    server.nextRead = [Promise.withResolvers<undefined>().promise];
    server.signedIn = mod;
    await comeBack();
    expect(news()).toEqual([lostNews]);
  });

  /** The page is hidden while the account is checked, and before that when the tab is in the background. The case comes in then. The function it gives back ends the check. */
  async function comesInHidden(ask: () => Promise<void>, background: boolean) {
    const late = Promise.withResolvers<undefined>(), who = Promise.withResolvers<null>();
    server.nextRead = [late.promise];
    await ask();
    server.account = who.promise;
    const tab = vi.spyOn(document, "visibilityState", "get").mockReturnValue(background ? "hidden" : "visible");
    if (!background) await justBack();
    await act(async () => late.resolve(undefined));
    await settle();
    tab.mockRestore();
    if (background) await justBack();
    expect([document.body.textContent?.includes("Warned the person"), why().closest("[hidden]")]).toEqual([true, expect.anything()]);
    return async () => { server.account = null; await act(async () => who.resolve(null)); await settle(); };
  }
  const HIDDEN = [["left then", false, true, [lostNews]], ["seen after it", false, false, []], ["in the background, and left", true, true, [lostNews]], ["in the background, and seen", true, false, []]] as const;
  it.each(HIDDEN)("keeps what is said about a case that came in while the page was hidden, unless it was seen: %s", async (_what, background, leaves, said) => {
    const page = await open();
    await warn();
    await (await saveAndLeave())("saved but lost");
    const shown = await comesInHidden(() => goTo(post), background);
    if (leaves) await goTo(null);
    await shown();
    if (!leaves) await goTo(null);
    expect([page.textContent?.includes("Open cases"), news()]).toEqual([true, said]);
  });

  it.each(HIDDEN)("keeps a doubt when the case that settles it came in while the page was hidden, unless it was seen: %s", async (_what, background, leaves, said) => {
    const page = await open();
    await warn();
    server.next = ["saved but lost"];
    await save();
    later();
    const shown = await comesInHidden(() => press("Read the case again"), background);
    if (leaves) await goTo(null);
    await shown();
    if (!leaves) await goTo(null);
    expect([page.textContent?.includes("Open cases"), news()]).toEqual([true, said]);
  });

  it("names no case above a desk that is closed to this person", async () => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave();
    await answer(slowDown());
    expect(news()).toEqual(["Your decision about “Post by ana_test” was not saved: warn the person."]);
    // A long name has to break.
    expect(page.querySelector('[role="alert"] > p')!.className).toContain("wrap-anywhere");
    server.safety.moderators.clear();
    await comeBack();
    expect([news(), page.textContent?.includes("ana_test")]).toEqual([["Your decision was not saved: warn the person."], false]);
    server.safety.moderators.add(mod);
    await comeBack();
    expect(news()).toEqual(["Your decision about “Post by ana_test” was not saved: warn the person."]);
    server.safety.moderators.clear();
    await goTo(club);
    const unnamed = [["Your decision about another case was not saved: warn the person."], false];
    expect([news(), page.textContent?.includes("ana_test")]).toEqual(unnamed);
    // The last answer holds until there is another one.
    server.nextRead = [Promise.withResolvers<undefined>().promise];
    await goTo({ kind: "post", id: uuid(799) });
    expect([news(), page.textContent?.includes("Loading…")]).toEqual([unnamed[0], true]);
  });

  it.each([
    ["it is told again when its case is left", false], ["it comes late", true],
  ] as const)("names no case again for an older answer to a decision about another one: %s", async (_what, late) => {
    const second = { kind: "post" as const, id: uuid(701) };
    server.safety.put({ ...second, writer: member(ana), text: "Second words" });
    await run(server.safety, bo, { kind: "report", item: second, reason: "hate", note: null });
    const page = await open();
    await warn();
    await (await saveAndLeave())("lost");
    await goTo(second);
    await warn();
    const answer = late ? await saveAndLeave() : null;
    server.next = [gone()];
    if (!late) await save();
    server.safety.moderators.clear();
    await comeBack();
    expect([page.textContent, news()]).toEqual([expect.stringContaining(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message), [expect.not.stringContaining("ana_test")]]);
    // The list has not answered yet.
    server.nextRead = [Promise.withResolvers<undefined>().promise];
    if (answer) await answer(gone());
    else await goTo(null);
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([Array(2).fill(expect.not.stringContaining("ana_test")), null]);
  });

  it("names no case at all after a late answer that this person is no moderator", async () => {
    const page = await open();
    await warn();
    await (await saveAndLeave())("lost");
    await goTo(club);
    await choose("Take no action");
    await type(why(), "Fine.");
    const answer = await saveAndLeave();
    expect(news()).toEqual([lostNews]);
    // The list has not answered yet.
    server.nextRead = [Promise.withResolvers<undefined>().promise];
    await answer(Response.json({ code: "SAFETY_NOT_MODERATOR" }, { status: 403 }));
    expect([news(), page.querySelector('[role="alert"] a')]).toEqual([["Your decision got no answer, so it may have been saved: warn the person.", "Your decision was not saved: take no action."], null]);
  });

  it("does not take another way to the same case for a look at it", async () => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave(), late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await goTo(post);
    await answer("saved but lost");
    await act(async () => late.resolve(undefined));
    await settle();
    // Only a step in the history of the browser does this.
    await act(async () => testAddress.go(`kind=post&id=${post.id}&state=decided`));
    await comeBack();
    expect([page.querySelector("textarea"), news()]).toEqual([expect.anything(), ["Your earlier decision about this case got no answer, so it may have been saved: warn the person."]]);
  });

  it("still names a case when nothing could be read", async () => {
    await open();
    await warn();
    await (await saveAndLeave())("lost");
    server.nextRead = [new Response(null, { status: 502 }) as never];
    await goTo(club);
    expect([alertText(), news()]).toEqual([expect.anything(), ["Your decision about another case, “Post by ana_test”, got no answer, so it may have been saved: warn the person."]]);
  });

  it.each([["post", uuid(799)], ["member_profile", post.id]] as const)("still names a case when only another one is gone: %s %s", async (kind, id) => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave();
    await answer(slowDown());
    await goTo({ kind, id });
    expect(page.textContent).toContain(SAFETY_REFUSALS.SAFETY_NOT_FOUND.message);
    expect([news(), page.querySelectorAll('[role="alert"] a').length]).toEqual([["Your decision about another case, “Post by ana_test”, was not saved: warn the person."], 1]);
  });

  /** What two decisions are, by what is pressed for them. Both are about the same state of the case. */
  const [aDay, aMonth, forGood, hide, warnHate, warnDetails] = [
    ["Suspend the person", "threat", "1 day"], ["Suspend the person", "threat", "30 days"], ["Suspend the person", "threat", "Until a moderator ends it"], ["Hide it", "hate"], ["Warn the person", "hate"], ["Warn the person", "private_details"],
  ] as const;
  async function fill([label, broken, days]: readonly [string, string, string?]) {
    await choose(label);
    await rule(broken);
    if (days) await choose(days);
    await type(why(), "Clear.");
  }
  it.each([
    [aDay, forGood, ["Your decision about “Post by ana_test” was not saved: suspend the person until a moderator ends it."]],
    [aDay, aMonth, ["Your decision about “Post by ana_test” was not saved: suspend the person for 30 days."]],
    [aMonth, aDay, ["Your decision about “Post by ana_test” was not saved: suspend the person for 1 day."]],
    [hide, aDay, ["Your decision about “Post by ana_test” was not saved: suspend the person for 1 day."]],
    [warnHate, warnDetails, ["Your decision about “Post by ana_test” was not saved: warn the person."]],
    [warnHate, warnHate, []],
  ] as const)("says that a second decision was not saved when a first one was, unless it is the same: %j, %j", async (first, second, said) => {
    await open();
    await fill(first);
    const one = await saveAndLeave();
    await goTo(post);
    await fill(second);
    const two = await saveAndLeave();
    await one(null);
    await two(null);
    expect([(await rulings()).length, news()]).toEqual([1, said]);
  });

  it.each([
    ["another decision", hide, " We never got an answer about an earlier one either, so that one may have been saved instead."], ["the same one again", warnHate, ""],
  ] as const)("keeps the doubt about both when neither of two got an answer: after %s", async (_what, first, end) => {
    server.next = ["saved but lost", "lost", "lost"];
    await open();
    await fill(first);
    await save();
    await fill(warnHate);
    await save();
    await save();
    expect(alertText()).toBe(`We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.${end}`);
    await goTo(null);
    expect(news()).toEqual([`Your decision about “Post by ana_test” got no answer, so it may have been saved: warn the person.${end}`]);
  });

  it("keeps the doubt about both when only the note differs, because the first note may be the one that was saved", async () => {
    server.next = ["lost", "lost"];
    await open();
    await fill(warnHate);
    await save();
    await type(why(), "Another invented note.");
    await save();
    expect(alertText()).toContain("We never got an answer about an earlier one either, so that one may have been saved instead.");
  });

  it("doesn't say that the case has changed after a late refusal", async () => {
    const page = await open();
    await fill(hide);
    const answer = await saveAndLeave();
    await goTo(post);
    await answer(slowDown());
    expect(news()).toEqual(["Your earlier decision about this case was not saved: hide it."]);
    expect(page.textContent).not.toContain("This case has changed");
  });

  it("says that the case has changed also when it can’t look, after a decision that was saved late", async () => {
    const page = await open();
    await fill(hide);
    const answer = await saveAndLeave();
    await goTo(post);
    server.nextRead = [new Response(null, { status: 502 }) as never];
    await answer(null);
    expect(page.textContent).toContain("This case has changed since you opened it");
  });

  it("has a case that was opened again look again when the answer comes", async () => {
    const page = await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    const answer = await saveAndLeave();
    await goTo(post);
    await type(why(), "What I write now.");
    why().focus();
    await answer(null);
    expect([alertText(), document.activeElement, why().value]).toEqual([null, why(), "What I write now."]);
    expect(page.textContent).toContain("This case has changed since you opened it");
    await press("Read the case again");
    expect(page.textContent).toContain("It is hidden now.");
    expect(why().value).toBe("What I write now.");
  });

  it("has a case about the same person look again when a suspension was ended from another one", async () => {
    const second = { kind: "post" as const, id: uuid(701) };
    server.safety.put({ ...second, writer: member(ana), text: "Second words" });
    await run(server.safety, bo, { kind: "report", item: second, reason: "hate", note: null });
    await elsewhere({ action: "suspend", rule: "threat", days: null });
    const page = await open();
    await choose("End the suspension");
    await type(why(), "Long enough.");
    const answer = await saveAndLeave();
    await goTo(second);
    expect(page.textContent).toContain("This person is suspended");
    await answer(null);
    expect(page.textContent).toContain("This case has changed since you opened it");
  });

  it.each([
    ["the same", "Warn the person", []], ["something else", "Take no action", ["Your earlier decision about “Post by ana_test” was not saved: warn the person."]],
  ] as const)("does not let news about a first try pass for news about a later one that was saved: %s", async (_what, again, said) => {
    await open();
    await warn();
    const answer = await saveAndLeave();
    await goTo(post);
    await choose(again);
    if (again === "Warn the person") await rule("hate");
    await type(why(), "Once more.");
    await save();
    // However often the case has been opened since.
    await goTo(null);
    await goTo(post);
    await answer("lost");
    expect(news()).toHaveLength(said.length);
    await goTo(null);
    expect(news()).toEqual(said);
  });

  it("does not take a decision about one case for one about another", async () => {
    const second = { kind: "post" as const, id: uuid(701) };
    server.safety.put({ ...second, writer: member(ana), text: "Second words" });
    await run(server.safety, bo, { kind: "report", item: second, reason: "hate", note: null });
    await open();
    await warn();
    const answer = await saveAndLeave();
    await goTo(second);
    await warn();
    await save();
    await answer("lost");
    expect(news()).toEqual(["Your decision about another case, “Post by ana_test”, got no answer, so it may have been saved: warn the person."]);
  });

  it("says nothing about a first try once its person has decided after it", async () => {
    await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    const answer = await saveAndLeave();
    // It is saved, and the answer hangs.
    await elsewhere({ action: "hide", rule: "hate" });
    await goTo(post);
    await choose("Bring it back");
    await type(why(), "It was fine.");
    await save();
    await answer("lost");
    await goTo(null);
    expect([await rulings(), news()]).toEqual([["hide", "restore"], []]);
  });

  it("offers no link to the case that is open when the late news about it is not good", async () => {
    const page = await open();
    await warn();
    const answer = await saveAndLeave();
    await goTo(post);
    await answer("saved but lost");
    expect(news()).toEqual(["Your earlier decision about this case got no answer, so it may have been saved: warn the person."]);
    expect(page.querySelector('[role="alert"] a')).toBeNull();
    expect(page.textContent).toContain("This case has changed since you opened it");
    await click(button("Read the case again"));
    await settle();
    expect(page.textContent).toContain("Warned the person");
  });

  it("keeps the doubt about a first try in the late news about the second one", async () => {
    server.next = ["saved but lost"];
    await open();
    await warn();
    await save();
    await type(why(), "Be kinder.");
    const answer = await saveAndLeave();
    expect(news()).toEqual([]);
    await answer(null);
    expect(await rulings()).toEqual(["warn"]);
    expect(news()).toEqual(["Your decision about “Post by ana_test” was not saved: warn the person. We never got an answer about an earlier one, so that one may have been saved."]);
  });

  it("has no doubt left about two tries once something else was saved in their place", async () => {
    server.next = ["lost"];
    await open();
    await warn();
    await save();
    await type(why(), "Be kinder.");
    const answer = await saveAndLeave();
    await goTo(post);
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    await answer(slowDown());
    await goTo(null);
    expect([await rulings(), news()]).toEqual([["dismiss"], ["Your earlier decision about “Post by ana_test” was not saved: warn the person."]]);
  });

  it("tells nobody else about a decision of the person who was here before", async () => {
    const page = await open();
    await warn();
    const late = Promise.withResolvers<"lost">();
    server.next = [late.promise];
    await save();
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    server.safety.moderators.add(uuid(4));
    server.signedIn = uuid(4);
    await comeBack();
    await settle();
    await act(async () => late.resolve("lost"));
    await settle();
    expect(page.textContent).toContain("ana_test");
    expect(page.textContent).not.toMatch(/ecision about|Saved/);
    // It waits for the one whose it is.
    server.signedIn = mod;
    await comeBack();
    expect(news()).toEqual(["Your earlier decision about this case got no answer, so it may have been saved: warn the person."]);
  });

  it("opens nothing with the second half of a double tap when the news about a decision comes in", async () => {
    await open();
    await warn();
    const late = Promise.withResolvers<Response>();
    server.next = [late.promise];
    await save();
    await goTo(null);
    later();
    await act(async () => late.resolve(Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 })));
    await settle();
    const link = document.querySelector("li a")!, pressed = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener("click", pressed);
    await tap(link);
    expect(pressed).not.toHaveBeenCalled();
    later();
    await tap(link);
    expect(pressed).toHaveBeenCalledOnce();
  });
});
