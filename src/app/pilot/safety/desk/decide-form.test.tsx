import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS, type ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, ana, bo, button, member, post, pretendSafety, run, settle, type, uuid } from "../safety-test-helpers";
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
    expect(document.activeElement?.textContent).toBe("Post by ana_test");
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
    const read = await server.safety.as(mod).read({ view: "case", item: post });
    if (!read.ok) throw new Error(read.refusal);
    await run(server.safety, mod, { kind: "decide", item: post, decision: { action: "warn", rule: "spam" }, note: "First.", seen: read.value.seen });
    await save();
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_CASE_CHANGED.message);
    await click(button("Read the case again"));
    await settle();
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
    await act(async () => requestPilotVisibilityCheck());
    await settle();
    expect(page.textContent).toContain("This case changed after you opened it.");
    expect(why().value).toBe("Half a thought");
  });

  it("sends the same decision once after a lost answer", async () => {
    server.next = ["saved but lost"];
    const page = await open();
    await choose("Warn the person");
    await rule("hate");
    await type(why(), "Be kind.");
    await save();
    expect(alertText()).toContain("we don’t know if this was saved");
    await save();
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(page.textContent?.match(/Warned the person/g)).toHaveLength(1);
  });

  it("offers nothing against a person, and promises to tell nobody, for a club", async () => {
    const page = await open(club);
    expect([...choices()].map((label) => label.textContent)).toEqual(["Take no action", "Hide it"]);
    expect(page.textContent).toContain("Nobody is told about a decision here. Every choice closes the open report.");
  });
});
