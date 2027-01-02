import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { click } from "@/test/render";

import { alertText, ana, bo, button, member, post, run, settle, tap, type, uuid } from "../safety-test-helpers";
import {
  choices, choose, chosen, club, comeBack, decideTests, decisions, elsewhere, goTo, heading, justBack, labels, later, manyReports, mod, news, open, press, rule, rulings, save, server, slowDown, warn, why,
} from "./decide-test-helpers";

vi.mock("next/navigation", async () => ({ useSearchParams: (await import("../safety-test-helpers")).useTestAddress }));

decideTests();

describe("a decision", () => {
  it("hides an item for a rule and a reason, and shows the case as it is then", async () => {
    const page = await open();
    expect([...choices()].map((label) => label.textContent)).toEqual(["Take no action", "Hide it", "Warn the person", "Suspend the person"]);
    // Large words beside it make none of them smaller.
    expect([...choices()].map((label) => label.querySelector("input")!.className)).toEqual(Array(4).fill(expect.stringContaining("shrink-0")));
    await choose("Hide it");
    await rule("hate");
    await type(why(), " Clear\tcase. ");
    await save();
    expect(decisions()).toEqual([{
      kind: "decide", item: post, decision: { action: "hide", rule: "hate" }, note: "Clear case.", seen: { reports: 1, decisions: 0, suspensions: 0 },
    }]);
    expect(page.textContent).toContain("It is hidden now.");
    expect(page.textContent).toContain("Saved: hide it.");
    expect(page.textContent).not.toContain("This case has changed");
    expect(document.activeElement).toBe(heading());
    // Nothing typed is left for the next decision.
    expect([why().value, document.querySelectorAll("input:checked").length]).toEqual(["", 0]);
    expect([...choices()].map((label) => label.textContent)).toContain("Bring it back");
    expect(page.textContent).toContain("The person is told what was decided and, if there is one, the rule. They are not told who decided");
  });

  it("asks for each thing that is missing, one at a time, and sends nothing before", async () => {
    await open();
    const step = async () => { await save(); return [alertText(), document.activeElement?.tagName]; };
    expect(await step()).toEqual(["Choose what should happen first.", "INPUT"]);
    await choose("Suspend the person");
    expect(await step()).toEqual(["Choose the rule first.", "SELECT"]);
    await rule("threat");
    expect(await step()).toEqual(["Choose how long first.", "INPUT"]);
    await choose("Until a moderator ends it");
    expect(await step()).toEqual(["Say why first.", "TEXTAREA"]);
    expect(server.sent).toEqual([]);
    await type(why(), "Threats.");
    await save();
    expect(decisions()).toMatchObject([{ decision: { action: "suspend", rule: "threat", days: null } }]);
  });

  it("drops the rule and the length that belonged to another choice", async () => {
    await open();
    await choose("Suspend the person");
    await rule("threat");
    await choose("7 days");
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    expect(decisions()).toMatchObject([{ decision: { action: "dismiss" } }]);
    expect(Object.keys(decisions()[0]!.decision)).toEqual(["action"]);
  });

  it("keeps what was written when the case changed, and lets the moderator read it again", async () => {
    const page = await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await elsewhere({ action: "warn", rule: "spam" });
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message);
    await click(button("Read the case again"));
    await settle();
    expect(document.activeElement).toBe(heading());
    expect([alertText(), why().value]).toEqual([null, "Fine."]);
    expect(page.textContent).toContain("This case has changed since you first opened it, and “Take no action” can’t be chosen any more. See what is new above");
    expect(page.textContent).toContain("Warned the person");
    // Nothing waits any more, so there is nothing to dismiss.
    expect([...choices()].map((label) => label.textContent)).not.toContain("Take no action");
    await save();
    expect(alertText()).toBe("Choose what should happen first.");
  });

  it("decides nothing about what came in while the moderator was away, until they have read it", async () => {
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    const page = await open();
    await choose("Take no action");
    await type(why(), "Half a thought");
    await run(server.safety, uuid(4), { kind: "report", item: post, reason: "threat", note: "New" });
    await comeBack();
    expect(page.textContent).toContain("This case has changed since you opened it, and the page does not show how.");
    expect(page.textContent).not.toContain("“New”");
    expect(why().value).toBe("Half a thought");
    await save();
    expect(decisions()).toEqual([]);
    await click(button("Read the case again"));
    await settle();
    expect(page.textContent).toMatch(/“New”Reported [^.]*\. Open/);
    expect(why().value).toBe("Half a thought");
    await choose("Take no action");
    await save();
    expect(decisions()).toMatchObject([{ seen: { reports: 2 } }]);
  });

  it("sends only the very decision that got no answer about a case that has changed since, and makes it once", async () => {
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    server.next = ["lost"];
    await open();
    await warn();
    await save();
    await run(server.safety, uuid(4), { kind: "report", item: post, reason: "threat", note: "New" });
    await comeBack();
    await choose("Hide it");
    await save();
    await warn("Be kinder.");
    await save();
    expect(decisions()).toHaveLength(1);
    await type(why(), "Be kind.");
    await save();
    expect(server.sent).toHaveLength(2);
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await rulings()).toEqual(["warn"]);
  });

  it("sends an earlier decision under its own key after another one was tried", async () => {
    server.next = ["saved but lost"];
    await open();
    await warn();
    await save();
    await warn("Be kinder.");
    await save();
    expect(alertText()).toContain("This one was not saved, because the case has changed.");
    await type(why(), "Be kind.");
    await save();
    expect(server.sent[2]).toEqual(server.sent[0]);
    expect(await rulings()).toEqual(["warn"]);
    expect(alertText()).toBeNull();
  });

  it("is refused after another moderator's, also when the tab was left in between", async () => {
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await elsewhere({ action: "warn", rule: "spam" });
    await save();
    expect([alertText(), await rulings()]).toEqual([SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message, ["warn"]]);
    await comeBack();
    await save();
    expect([decisions().length, await rulings()]).toEqual([1, ["warn"]]);
  });

  it("keeps what was written when reading it again finds the sign-in in doubt", async () => {
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await elsewhere({ action: "warn", rule: "spam" });
    await save();
    server.nextRead = [Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: 401 })];
    await click(button("Read the case again"));
    await settle();
    expect([why().value, alertText()]).toEqual(["Fine.", null]);
  });

  it.each([["at once", async () => {}], ["after a return to the tab", comeBack]] as const)("saves a decision once when it is sent again %s", async (_when, meanwhile) => {
    server.next = ["saved but lost"];
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    expect(alertText()).toContain("we don’t know if this was saved");
    await meanwhile();
    await save();
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(await rulings()).toEqual(["warn"]);
    expect(alertText()).toBeNull();
  });

  it.each([["saved but lost", ["warn"]], ["lost", []]] as const)("never decides twice when a first try was %s and the words are changed after a return", async (first, before) => {
    server.next = [first];
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    expect(await rulings()).toEqual(before);
    await comeBack();
    await type(why(), "Be kind!");
    await save();
    expect(await rulings()).toEqual(["warn"]);
  });

  const refusedOnce = () => Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: 401 });

  it.each([["asks for it", "button"], ["was refused it for a moment", "refusal"]] as const)("drops the choice, and nothing else, when there is another decision once the moderator %s again", async (_when, how) => {
    const page = await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await elsewhere({ action: "warn", rule: "spam" });
    if (how === "refusal") server.nextRead = [refusedOnce()];
    await comeBack();
    if (how === "button") await click(button("Read the case again"));
    await settle();
    expect([chosen(), why().value]).toEqual([0, "Be kind."]);
    expect(page.textContent).toContain("This case has changed since you first opened it. See what is new above, then choose what should happen.");
    await save();
    expect([alertText(), await rulings()]).toEqual(["Choose what should happen first.", ["warn"]]);
  });

  it("knows after a refusal that passes that a decision never got an answer", async () => {
    server.next = ["saved but lost"];
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    server.nextRead = [refusedOnce()];
    await comeBack();
    expect([alertText(), chosen()]).toEqual([expect.stringContaining("If it was saved, it is under “Decisions so far” now."), 0]);
    await save();
    expect(await rulings()).toEqual(["warn"]);
  });

  it("sends no second decision while the first one is on its way, also when the case was taken down in between", async () => {
    const late = Promise.withResolvers<null>();
    server.next = [late.promise];
    const page = await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    server.nextRead = [refusedOnce()];
    await comeBack();
    expect(why().disabled).toBe(true);
    await save();
    await act(async () => late.resolve(null));
    await settle();
    expect([server.sent.length, await rulings(), why().value]).toEqual([1, ["warn"], ""]);
    expect(page.textContent).toContain("Saved: warn the person.");
  });

  it("does not say that nothing was saved when the try before may have been", async () => {
    server.next = ["saved but lost"];
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    await type(why(), "Be kind, please.");
    await save();
    expect(alertText()).toBe("This one was not saved, because the case has changed. We never got an answer about an earlier one, so that one may have been saved. Read the case again to see.");
    await click(button("Read the case again"));
    await settle();
    expect([alertText(), chosen()]).toEqual([expect.stringContaining("If it was saved, it is under “Decisions so far” now."), 0]);
    await save();
    expect(await rulings()).toEqual(["warn"]);
  });

  it.each([
    ["refused too", null, "This one was not saved, because the case has changed. We never got an answer about an earlier one, so that one may have been saved. Read the case again to see."],
    ["lost too", "lost", "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice. We never got an answer about an earlier one either, so that one may have been saved instead."],
  ] as const)("does not take a refusal for the decision that never got an answer when a third one is %s", async (_what, answer, words) => {
    server.next = ["saved but lost"];
    await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    await save();
    await warn();
    await save();
    server.next = answer === null ? [] : [answer];
    await choose("Take no action");
    await save();
    expect([alertText(), await rulings()]).toEqual([words, ["hide"]]);
  });

  it("keeps the doubt about the first try when the next one is refused for another reason", async () => {
    server.next = ["lost", Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 })];
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    await save();
    expect(alertText()).toBe(`${SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message} We never got an answer about an earlier one, so that one may have been saved. Read the case again to see.`);
    await click(button("Read the case again"));
    await settle();
    expect([alertText(), chosen()]).toEqual(["We never got an answer about a decision you made here. It was not saved when this case was last read.", 1]);
    await save();
    expect([alertText(), await rulings()]).toEqual([null, ["dismiss"]]);
  });

  it.each([
    ["slows down", async () => { server.next = [slowDown()]; }, "SAFETY_SLOW_DOWN", " about “Post by ana_test”"], ["lets this person in no more", async () => { server.safety.moderators.clear(); }, "SAFETY_NOT_MODERATOR", ""],
  ] as const)("has no doubt left about an earlier decision once the moderator has decided on the case that shows it, and the server %s", async (_what, before, code, about) => {
    server.next = ["saved but lost"];
    await open();
    await warn();
    await save();
    await press("Read the case again");
    expect(alertText()).toContain("If it was saved, it is under “Decisions so far” now.");
    await choose("Hide it");
    await before();
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS[code].message);
    expect(document.body.textContent).not.toContain("never got an answer");
    await goTo(null);
    expect(news()).toEqual([`Your decision${about} was not saved: hide it.`]);
  });

  it.each([
    ["a refusal", null, SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message],
    ["a doubt", "lost", `${SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message} We never got an answer about an earlier one, so that one may have been saved. Read the case again to see.`],
  ] as const)("keeps %s when a read comes in that began before the decision was answered", async (_what, first, words) => {
    await open();
    await warn();
    if (first) {
      server.next = [first];
      await save();
    } else {
      await elsewhere({ action: "warn", rule: "spam" });
      await save();
    }
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await press("Read the case again");
    server.next = [slowDown()];
    await save();
    await act(async () => late.resolve(undefined));
    await settle();
    expect([document.body.textContent?.includes("Reading the case again"), alertText()]).toEqual([false, words]);
  });

  it("tells two tries apart that showed another number of reports", async () => {
    await manyReports();
    server.next = ["lost", "lost"];
    await open();
    await warn();
    await save();
    expect(alertText()).not.toContain("We never got an answer about an earlier one");
    await click(button("Show later reports"));
    await settle();
    await save();
    expect(decisions()).toMatchObject([{ seen: { reports: 50 } }, { seen: { reports: 56 } }]);
    expect(alertText()).toContain("We never got an answer about an earlier one either, so that one may have been saved instead.");
  });

  it("shows no old refusal when the case comes back after it was taken down", async () => {
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    server.safety.moderators.clear();
    await save();
    server.safety.moderators.add(mod);
    await comeBack();
    expect([alertText(), why().value]).toEqual([null, "Fine."]);
  });

  it("goes to the top once the page can be seen, when the answer came while the account was checked", async () => {
    const late = Promise.withResolvers<null>();
    server.next = [late.promise];
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    const account = Promise.withResolvers<null>();
    server.account = account.promise;
    // The button lost the focus when it was disabled.
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect(heading()!.closest("[hidden]")).not.toBeNull();
    await act(async () => late.resolve(null));
    await settle();
    // A browser gives the focus to nothing that is hidden.
    (document.activeElement as HTMLElement).blur();
    server.account = null;
    await act(async () => account.resolve(null));
    await settle();
    expect([heading()!.closest("[hidden]"), document.activeElement]).toEqual([null, heading()]);
  });

  it.each([["fails", new Response(null, { status: 502 })], ["takes long, and the moderator tries again", null]] as const)("keeps what was typed when the check of the account %s", async (_what, answer) => {
    server.next = ["lost"];
    const page = await open();
    await choose("Take no action");
    await type(why(), "A long note.");
    await save();
    server.account = answer ?? new Promise(() => undefined);
    await comeBack();
    expect(page.textContent).toContain(answer ? "We can’t show which account is signed in right now." : "Checking your account…");
    expect(heading()!.closest("[hidden]")).not.toBeNull();
    server.account = null;
    await click(button("Try again"));
    await settle();
    expect([heading()!.closest("[hidden]"), why().value, chosen()]).toEqual([null, "A long note.", 1]);
    expect(alertText()).toContain("we don’t know if this was saved");
  });

  it("says that the decision was saved also when the case can’t be read after it", async () => {
    const page = await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    server.nextRead = [Response.json({ code: "SAFETY_NOT_MODERATOR" }, { status: 403 })];
    await save();
    expect(page.textContent).toBe(`All casesSaved: take no action.${SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message}`);
  });

  it("points to the decisions so far when the case was read again after a decision without an answer", async () => {
    server.next = ["saved but lost"];
    const page = await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    await save();
    await comeBack();
    expect(alertText()).toContain("we don’t know if this was saved");
    await click(button("Read the case again"));
    await settle();
    expect(alertText()).toContain("If it was saved, it is under “Decisions so far” now.");
    expect(page.textContent).toContain("Decisions so farHid it");
    expect([labels().includes("Hide it"), document.querySelectorAll("input:checked").length]).toEqual([false, 0]);
    await choose("Warn the person");
    await save();
    expect([await rulings(), alertText()]).toEqual([["hide", "warn"], null]);
  });

  it("does not let an old answer pass for how the case is now", async () => {
    server.next = ["saved but lost"];
    const page = await open();
    await choose("Suspend the person");
    await rule("threat");
    await choose("7 days");
    await type(why(), "Threats.");
    await save();
    await elsewhere({ action: "lift" });
    await comeBack();
    await save();
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect([await rulings(), page.textContent?.includes("This person is suspended")]).toEqual([["suspend", "lift"], false]);
    expect(page.textContent).toContain("Saved: suspend the person. Something else was decided after it.");
  });

  it("closes only the reports that were on the page, and says that there are later ones", async () => {
    await manyReports();
    const page = await open();
    expect(page.textContent).toContain("Every choice closes the open reports above. 6 later reports are not shown yet and will stay open.");
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    expect(decisions()).toMatchObject([{ seen: { reports: 50 } }]);
    const outcome = async (n: number) => {
      const read = await server.safety.as(uuid(n)).read({ view: "reports" });
      return read.ok ? read.value.rows[0].outcome : null;
    };
    expect([await outcome(58), await outcome(59)]).toEqual(["not_acted", "waiting"]);
    // None of the reports on the page is open now, so there is nothing to dismiss before the later ones are read.
    expect(labels()).toEqual(["Hide it", "Warn the person", "Suspend the person"]);
    await click(button("Show later reports"));
    await settle();
    expect(labels()).toContain("Take no action");
    expect(page.textContent).toContain("Every choice closes the open reports above.");
    expect(page.textContent).not.toContain("not shown yet");
  });

  it.each([
    ["is no moderator any more", "SAFETY_NOT_MODERATOR", () => { server.safety.moderators.clear(); }],
    ["has no current age answer", "PEOPLE_AGE_NEEDED", () => { server.safety.profiles.get(member(mod))!.ageConfirmed = false; }],
    ["has left", "PEOPLE_NOT_JOINED", () => { server.safety.profiles.get(member(mod))!.closed = true; }],
    ["is turned off", "SETUP_ACTOR_DISABLED", () => { server.safety.profiles.get(member(mod))!.disabled = true; }],
    ["is suspended", "SAFETY_SUSPENDED", async () => {
      server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
      server.safety.moderators.add(uuid(4));
      const item = { kind: "post" as const, id: uuid(720) };
      server.safety.put({ ...item, writer: member(mod), text: "Mine" });
      await run(server.safety, bo, { kind: "report", item, reason: "hate", note: null });
      await run(server.safety, uuid(4), { kind: "decide", item, decision: { action: "suspend", rule: "hate", days: 1 }, note: "Mine.", seen: { reports: 1, decisions: 0, suspensions: 0 } });
    }],
    ["may not see this case", "SAFETY_NOT_FOUND", () => { server.safety.find(post)!.writer = member(mod); }],
  ] as const)("takes the case down at once when the person %s", async (_who, code, change) => {
    const page = await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await change();
    server.reads = [];
    await save();
    expect([alertText(), server.reads]).toEqual([SAFETY_REFUSALS[code].message, []]);
    expect(page.textContent).not.toMatch(/First words|ana_test/);
    expect(document.querySelector("form")).toBeNull();
  });

  it("leaves nothing of the case up when the person is signed out", async () => {
    const page = await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    server.signedIn = null;
    await save();
    expect(page.textContent).toContain("You’re signed out");
    expect(page.textContent).not.toMatch(/First words|ana_test/);
  });

  it("offers to read the case again when the choice is not open any more", async () => {
    const page = await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    server.safety.find(post)!.deleted = true;
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_ACTION_UNAVAILABLE.message);
    await click(button("Read the case again"));
    await settle();
    expect(page.textContent).toContain("It has been deleted.");
    expect([document.activeElement, labels().includes("Hide it"), why().value]).toEqual([heading(), false, "Clear."]);
  });

  it("asks for no second decision while the case with the first one could not be read", async () => {
    const page = await open();
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    server.nextRead = [new Response(null, { status: 502 })];
    await save();
    expect(page.textContent).toContain("Saved: hide it.");
    expect(page.textContent).not.toMatch(/It is not hidden\.|Open/);
    expect(document.querySelector("form")).toBeNull();
    await click(button("Try again"));
    await settle();
    expect(page.textContent).toContain("It is hidden now.");
    expect(page.textContent).not.toContain("This case has changed");
    expect([why().value, labels().includes("Bring it back")]).toEqual(["", true]);
  });

  it("asks again on a later return, although the look of an earlier one has no answer yet", async () => {
    const page = await open();
    server.nextRead = [new Promise(() => undefined)];
    await comeBack();
    server.safety.moderators.clear();
    await comeBack();
    expect([alertText(), page.textContent?.includes("First words")]).toEqual([SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message, false]);
  });

  it("lets a moderator write on while the case is read again", async () => {
    await open();
    why().focus();
    const late = Promise.withResolvers<undefined>();
    // The account is asked first, then the case.
    server.nextRead = [late.promise];
    await comeBack();
    expect([why().disabled, document.activeElement]).toEqual([false, why()]);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(document.activeElement).toBe(why());
  });

  it("chooses nothing with the second half of a double tap on the button", async () => {
    await open();
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    await save();
    await tap(choices()[3]);
    expect([alertText(), document.querySelectorAll("input:checked").length]).toEqual(["Choose what should happen first.", 0]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(choices()[3]);
    expect(document.querySelectorAll("input:checked")).toHaveLength(1);
    // Nor when it was saved, and the page has gone to its top.
    await choose("Take no action");
    await type(why(), "Fine.");
    clock.mockReturnValue(performance.now() + 500);
    await save();
    const back = [...document.querySelectorAll("a")].find((link) => link.textContent === "All cases")!;
    const pressed = vi.fn((event: Event) => event.preventDefault());
    back.addEventListener("click", pressed);
    await tap(back);
    expect([server.sent.length, pressed.mock.calls.length]).toEqual([1, 0]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(back);
    expect(pressed).toHaveBeenCalledOnce();
    // Nor when the case is taken down, which makes the page short.
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Fine.");
    clock.mockReturnValue(performance.now() + 500);
    server.safety.moderators.clear();
    await save();
    await tap(back);
    expect([back.isConnected, pressed.mock.calls.length]).toEqual([true, 1]);
  });

  it("saves nothing with a tap on what was there before the page came back", async () => {
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    await comeBack();
    await tap(document.querySelector("form button")!);
    expect(server.sent).toEqual([]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(document.querySelector("form button")!);
    expect(server.sent).toHaveLength(1);
  });

  it("opens no photo with the second half of a double tap on the button that reads the case again", async () => {
    server.safety.find(post)!.photoIds = [uuid(40)];
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    await run(server.safety, uuid(4), { kind: "report", item: post, reason: "threat", note: null });
    const page = await open();
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    server.safety.find(post)!.deleted = true;
    await comeBack();
    clock.mockReturnValue(performance.now() + 500);
    await tap(button("Read the case again"));
    const pressed = vi.fn();
    const photos = page.querySelector("summary")!;
    photos.addEventListener("click", pressed);
    await tap(photos);
    expect(pressed).not.toHaveBeenCalled();
    clock.mockReturnValue(performance.now() + 500);
    await tap(photos);
    expect(pressed).toHaveBeenCalledOnce();
  });

  it("keeps no word of an earlier decision once another one is sent", async () => {
    const page = await open();
    await warn();
    await save();
    expect(page.textContent).toContain("Saved: warn the person.");
    server.next = ["lost"];
    await choose("Hide it");
    await rule("hate");
    await type(why(), "Clear.");
    await save();
    expect(alertText()).toContain("we don’t know if this was saved");
    expect(page.textContent).not.toContain("Saved:");
    await elsewhere({ action: "warn", rule: "spam" });
    await press("Read the case again");
    expect(page.textContent).not.toContain("Something else was decided");
  });

  it("keeps the refusal and the doubt while the case can’t be read again, and says so at the top", async () => {
    server.next = ["lost", Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 })];
    const page = await open();
    await warn();
    await save();
    await save();
    const refused = alertText();
    expect(refused).toContain(SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message);
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise.then(() => new Response(null, { status: 502 }) as never)];
    await press("Read the case again");
    expect([page.textContent?.includes("Reading the case again…"), page.textContent?.includes(refused!)]).toEqual([true, true]);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(page.textContent).toContain("This case may be out of date. We couldn’t load this.");
    expect(page.textContent).toContain(refused);
    expect([...page.querySelectorAll("button")].filter((one) => one.textContent === "Try again")).toHaveLength(1);
    await press("Try again");
    expect(page.textContent).not.toMatch(/out of date|Reading the case again/);
    expect(alertText()).toBe("We never got an answer about a decision you made here. It was not saved when this case was last read.");
  });

  it("drops an old refusal with any read of the case, also of later reports", async () => {
    await manyReports();
    await open();
    await warn();
    await run(server.safety, bo, { kind: "report", item: post, reason: "spam", note: "Again" });
    server.next = [Response.json({ code: "SAFETY_CASE_CHANGED" }, { status: 409 })];
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message);
    await press("Show later reports");
    expect([alertText(), document.body.textContent?.includes("Read the case again")]).toEqual([null, false]);
  });

  it("looks again after a read that was on its way when the moderator came back", async () => {
    const page = await open();
    const late = Promise.withResolvers<undefined>();
    await elsewhere({ action: "warn", rule: "spam" });
    await comeBack();
    // This read is answered as the case was before the person was turned away.
    server.nextRead = [late.promise];
    await press("Read the case again");
    await comeBack();
    server.nextRead = [async () => { server.safety.moderators.clear(); return undefined; }];
    await act(async () => late.resolve(undefined));
    await settle();
    expect([alertText(), page.textContent?.includes("First words")]).toEqual([SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message, false]);
  });

  it("saves nothing with a key that was pressed for something else", async () => {
    await open();
    await warn();
    // The focus comes back with the page. A second Enter on "Try again" is one on the button that saves.
    await justBack();
    await save();
    expect(server.sent).toEqual([]);
    const held = (target: Element, repeat: boolean) => {
      const event = new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true });
      return target.dispatchEvent(event);
    };
    const submit = document.querySelector('button[type="submit"]')!;
    expect([held(submit, true), held(submit, false)]).toEqual([false, true]);
    // Enter on a choice would send what was typed for another one.
    await choose("Suspend the person");
    expect([...document.querySelectorAll('input[type="radio"]')].map((one) => held(one, false))).toEqual(Array(8).fill(false));
    await warn();
    later();
    await save();
    expect(server.sent).toHaveLength(1);
  });

  it("still says that a decision is in doubt when the case comes back after it was taken down", async () => {
    server.next = ["lost"];
    await open();
    await warn();
    await save();
    server.safety.moderators.clear();
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message);
    server.safety.moderators.add(mod);
    await comeBack();
    expect(alertText()).toBe("We never got an answer about a decision you made here. It was not saved when this case was last read.");
  });

  it("drops the choice also when only the state of what was reported has changed", async () => {
    const page = await open();
    await warn();
    server.safety.find(post)!.deleted = true;
    await comeBack();
    await press("Read the case again");
    expect([chosen(), why().value]).toEqual([0, "Be kind."]);
    expect(page.textContent).toContain("This case has changed since you first opened it. See what is new above");
  });

  it("brings a problem into view once the page can be seen, when it came while the account was checked", async () => {
    const late = Promise.withResolvers<Response>();
    server.next = [late.promise as never];
    await open();
    await warn();
    await save();
    const account = Promise.withResolvers<null>();
    server.account = account.promise;
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    await act(async () => late.resolve(slowDown()));
    await settle();
    // A browser gives the focus to nothing that is hidden.
    (document.activeElement as HTMLElement).blur();
    const problem = document.querySelector("form [role=alert]")!;
    const shown = vi.spyOn(problem, "scrollIntoView");
    server.account = null;
    await act(async () => account.resolve(null));
    await settle();
    expect([problem.isConnected, document.activeElement === problem, shown.mock.calls.length]).toEqual([true, true, 1]);
    // Only once: after that the moderator goes on.
    (document.activeElement as HTMLElement).blur();
    await comeBack();
    expect(document.activeElement).toBe(document.body);
  });

  it("chooses nothing else with the second half of a double tap on a choice", async () => {
    await open();
    await tap(choices()[3]);
    later();
    await tap(choices()[2]);
    await tap(choices()[1]);
    expect(document.querySelector("input:checked")!.closest("label")!.textContent).toBe("Warn the person");
  });

  it("says that a decision may have been saved when its case can’t be shown", async () => {
    server.next = ["lost"];
    const page = await open();
    await warn();
    await save();
    server.nextRead = [Response.json({ code: "SETUP_UNAVAILABLE" }, { status: 503 })];
    server.safety.moderators.clear();
    await comeBack();
    server.nextRead = [];
    await comeBack();
    expect(page.textContent).toContain("We never got an answer about a decision you made here, so it may have been saved.");
    expect(page.textContent).not.toContain("First words");
  });

  it("names a choice that is gone, and says nothing that is not so any more", async () => {
    const page = await open();
    expect(page.textContent).toContain("Nobody can see it in Terroir until a moderator brings it back, not even the person who wrote it.");
    await choose("Hide it");
    server.safety.find(post)!.deleted = true;
    await comeBack();
    await press("Read the case again");
    expect(page.textContent).toContain("“Hide it” can’t be chosen any more.");
    await choose("Warn the person");
    expect(page.textContent).not.toContain("can’t be chosen");
    await type(why(), "Fine.");
    await choose("Take no action");
    await save();
    // Nothing can be left as it is now, so there is no such exception.
    expect(page.textContent).toContain("The person is told what was decided and, if there is one, the rule. They are not told who decided");
  });

  it("does not tell a moderator to look and decide again when nothing is left to decide", async () => {
    await run(server.safety, bo, { kind: "report", item: club, reason: "spam", note: "Again" });
    server.next = ["saved but lost"];
    await open(club);
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    server.safety.find(club)!.deleted = true;
    await press("Read the case again");
    expect(document.body.textContent).toContain("There is nothing left to decide.");
    expect(alertText()).toBe("We never got an answer about a decision you made here. If it was saved, it is under “Decisions so far” now.");
  });

  it("says that others can’t see a hidden profile, because its person still can", async () => {
    const profile = { kind: "member_profile" as const, id: member(ana) };
    await run(server.safety, bo, { kind: "report", item: profile, reason: "hate", note: null });
    expect((await open(profile)).textContent).toContain("Nobody but the person it belongs to can see it until a moderator brings it back.");
  });

  it("does not ask for two things at once about a case that has changed", async () => {
    const page = await open();
    await elsewhere({ action: "warn", rule: "spam" });
    await comeBack();
    await press("Read the case again");
    expect(page.textContent).toContain("This case has changed since you first opened it.");
    await elsewhere({ action: "warn", rule: "hate" });
    await comeBack();
    expect(page.textContent).toContain("Read it again before you decide.");
    expect(page.textContent).not.toContain("then choose what should happen");
  });

  it("offers nothing against a person for a club, sends no notice, and says that reporters see the outcome", async () => {
    const page = await open(club);
    expect(labels()).toEqual(["Take no action", "Hide it"]);
    expect(page.textContent).toContain("Nobody gets a notice about it. Whoever reported it can see whether a moderator acted, and nothing more.Every choice closes the open report above.");
  });

  it("asks nothing when there is nothing left to decide", async () => {
    await elsewhere({ action: "dismiss" }, club);
    server.safety.find(club)!.deleted = true;
    const page = await open(club);
    expect(page.textContent).toContain("There is nothing left to decide.");
    expect(document.querySelector("form")).toBeNull();
  });

  it("says no more about a closed profile than the desk knows", async () => {
    server.safety.profiles.get(member(ana))!.closed = true;
    const page = await open();
    expect(page.textContent).toContain("This profile is closed. If the person has joined again, they are told what was decided and, if there is one, the rule, unless you take no action.");
    expect(page.textContent).toContain("They can’t join again until it ends. If they already have, they can’t post, write or follow. This doesn’t take down their open listings, because that could tell who the person is now.");
    expect(page.textContent).not.toMatch(/They can still read|has left/);
  });
});
