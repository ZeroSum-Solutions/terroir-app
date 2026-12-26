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
    expect(page.textContent).toContain("The person is told what was decided and for which rule, but not who decided");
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

  it("says so when a report came in while the moderator was away", async () => {
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    const page = await open();
    await type(why(), "Half a thought");
    await run(server.safety, uuid(4), { kind: "report", item: post, reason: "threat", note: "New" });
    await comeBack();
    expect(page.textContent).toContain("This case changed after you opened it.");
    expect(why().value).toBe("Half a thought");
  });

  it.each([["at once", async () => {}], ["after the case was read again, with that decision in it", comeBack]] as const)("saves a decision once when it is sent again %s", async (_when, meanwhile) => {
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

  it("decides anew, on the case as it is now, when the first try was lost and another decision came first", async () => {
    server.next = ["lost"];
    await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    await elsewhere({ action: "hide", rule: "hate" });
    await comeBack();
    await save();
    expect([alertText(), await rulings()]).toEqual([SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message, ["hide"]]);
    await comeBack();
    await save();
    expect(await rulings()).toEqual(["hide", "warn"]);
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
    ["is no moderator any more", () => { server.safety.moderators.clear(); }, SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message],
    ["is signed out", () => { server.signedIn = null; }, "You’re signed out"],
  ])("leaves nothing of the case up when the person %s", async (_who, change, words) => {
    const page = await open();
    await choose("Take no action");
    await type(why(), "Fine.");
    change();
    await save();
    expect(page.textContent).toContain(words);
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
    expect(page.textContent).not.toContain("It is not hidden.");
    expect(document.querySelector("form")).toBeNull();
    await click(button("Try again"));
    await settle();
    expect(page.textContent).toContain("It is hidden now.");
    expect(page.textContent).not.toContain("This case changed");
    expect([why().value, labels().includes("Bring it back")]).toEqual(["", true]);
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

  it("offers nothing against a person for a club, sends no notice, and says that reporters see the outcome", async () => {
    const page = await open(club);
    expect(labels()).toEqual(["Take no action", "Hide it"]);
    expect(page.textContent).toContain("Nobody gets a notice about it. Whoever reported it can see whether a moderator acted, and nothing more. Every choice closes the open report above.");
  });

  it("asks nothing when there is nothing left to decide", async () => {
    await elsewhere({ action: "dismiss" }, club);
    server.safety.find(club)!.deleted = true;
    const page = await open(club);
    expect(page.textContent).toContain("There is nothing left to decide.");
    expect(document.querySelector("form")).toBeNull();
  });

  it("promises no notice to someone who has left", async () => {
    server.safety.profiles.get(member(ana))!.closed = true;
    const page = await open();
    expect(page.textContent).toContain("This person has left, so no notice reaches them unless they join again.");
    expect(page.textContent).toContain("They can’t join again until it ends.");
    expect(page.textContent).not.toMatch(/is told what was decided|They can still read/);
  });
});
