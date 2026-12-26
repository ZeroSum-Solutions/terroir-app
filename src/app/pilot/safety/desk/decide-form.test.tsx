import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS, type Decision, type ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, ana, bo, button, member, post, pretendSafety, run, settle, tap, type, uuid } from "../safety-test-helpers";
import { Desk } from "./desk";

let address = "";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(address) }));

const mod = uuid(3);
const club = { kind: "club" as const, id: uuid(710) };
let server: ReturnType<typeof pretendSafety>;

beforeEach(async () => {
  server = pretendSafety(mod);
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
  server.safety.moderators.add(mod);
  server.safety.put({ ...club, writer: member(ana), text: "Our club" });
  for (const item of [post, club]) await run(server.safety, bo, { kind: "report", item, reason: "hate", note: null });
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(item: ReportedItem = post) {
  address = `kind=${item.kind}&id=${item.id}`;
  const page = await mount(<Desk />);
  await settle();
  return page;
}
const why = () => document.querySelector("textarea")!;
const choices = () => [...document.querySelectorAll("fieldset")][0].querySelectorAll("label");
const choose = (label: string) => click([...document.querySelectorAll("label")].find((one) => one.textContent === label)!.querySelector("input")!);
const rule = (value: string) => act(async () => {
  const select = document.querySelector("select")!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
const save = async () => {
  await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
};
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** What another moderator decides in the meantime. */
async function elsewhere(decision: Decision, item: ReportedItem = post) {
  const read = await server.safety.as(mod).read({ view: "case", item });
  if (!read.ok) throw new Error(read.refusal);
  await run(server.safety, mod, { kind: "decide", item, decision, note: "First.", seen: read.value.seen });
}
const rulings = async () => {
  const read = await server.safety.as(mod).read({ view: "case", item: post });
  return read.ok ? read.value.decisions.map(({ action }) => action) : [];
};
const labels = () => [...choices()].map((label) => label.textContent);
const heading = () => document.querySelector("h2");
const decisions = () => server.sent.map(({ command }) => (command.kind === "decide" ? command : null));

describe("a decision", () => {
  it("hides an item for a rule and a reason, and shows the case as it is then", async () => {
    const page = await open();
    expect([...choices()].map((label) => label.textContent)).toEqual(["Take no action", "Hide it", "Warn the person", "Suspend the person"]);
    await choose("Hide it");
    await rule("hate");
    await type(why(), " Clear\tcase. ");
    await save();
    expect(decisions()).toEqual([{
      kind: "decide", item: post, decision: { action: "hide", rule: "hate" }, note: "Clear case.", seen: { reports: 1, decisions: 0, suspensions: 0 },
    }]);
    expect(page.textContent).toContain("It is hidden now.");
    expect(page.textContent).toContain("Saved: hide it.");
    expect(page.textContent).not.toContain("This case changed");
    expect(document.activeElement).toBe(heading());
    // Nothing typed is left for the next decision.
    expect([why().value, document.querySelectorAll("input:checked").length]).toEqual(["", 0]);
    expect([...choices()].map((label) => label.textContent)).toContain("Bring it back");
    expect(page.textContent).toContain("The person is told what was decided and for which rule. They are not told who decided");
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
    expect(page.textContent).toContain("This case changed after you opened it.");
    expect(page.textContent).toContain("Warned the person");
    // Nothing waits any more, so there is nothing to dismiss.
    expect([...choices()].map((label) => label.textContent)).not.toContain("Take no action");
    await save();
    expect(alertText()).toBe("Choose what should happen first.");
  });

  it("closes no report that came in while the moderator was away, and says that the case has changed", async () => {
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
    expect(decisions()).toMatchObject([{ seen: { reports: 1 } }]);
    expect(page.textContent).toMatch(/“New”Reported [^.]*\. Open/);
    expect(page.textContent).not.toContain("This case has changed");
  });

  it("is refused after another moderator's, also when the tab was left in between", async () => {
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await elsewhere({ action: "warn", rule: "spam" });
    await comeBack();
    await save();
    expect([alertText(), await rulings()]).toEqual([SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message, ["warn"]]);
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
  const chosen = () => document.querySelectorAll("input:checked").length;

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
    expect(page.textContent).toContain("This case changed after you opened it. Look at it again, then choose what should happen.");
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
    expect(alertText()).toBe("This one was not saved, because the case has changed. We never got an answer about the one before it, so that one may have been saved. Read the case again to see.");
    await click(button("Read the case again"));
    await settle();
    expect([alertText(), chosen()]).toEqual([expect.stringContaining("If it was saved, it is under “Decisions so far” now."), 0]);
    await save();
    expect(await rulings()).toEqual(["warn"]);
  });

  it("keeps the doubt about the first try when the next one is refused for another reason", async () => {
    server.next = ["lost", Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 })];
    await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    await save();
    await save();
    expect(alertText()).toBe(`${SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message} We never got an answer about the one before it, so that one may have been saved. Read the case again to see.`);
    await click(button("Read the case again"));
    await settle();
    expect([alertText(), chosen()]).toEqual([null, 1]);
    await save();
    expect(await rulings()).toEqual(["dismiss"]);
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
    for (let n = 10; n < 65; n += 1) {
      server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
      await run(server.safety, uuid(n), { kind: "report", item: post, reason: "threat", note: `Note ${n}` });
    }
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
    expect(page.textContent).not.toContain("This case changed");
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
    expect(page.textContent).toContain("This profile is closed. If the person has joined again, they are told what was decided and for which rule, unless you take no action.");
    expect(page.textContent).toContain("They can’t join again until it ends. If they already have, they can’t post, write or follow.");
    expect(page.textContent).not.toMatch(/They can still read|has left/);
  });
});
