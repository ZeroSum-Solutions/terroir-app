import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { cleanup, click } from "@/test/render";

import { alertText, ana, bo, button, member, post, run, settle, tap, type, uuid } from "../safety-test-helpers";
import {
  choose, club, comeBack, decideTests, elsewhere, goTo, later, mod, news, open, press, rule, rulings, save, server, slowDown, warn, why,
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
    expect(news()).toEqual(["Your decision about “Post by ana_test” was not saved: warn the person. We never got an answer about the one before it, so that one may have been saved."]);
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
