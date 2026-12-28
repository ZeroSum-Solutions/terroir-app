import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup, click } from "@/test/render";

import { ClaimsDesk } from "./claims-desk";
import { accept, alertText, comeBack, dialog, endTest, holdAnswers, lost, pressLabelled, pretendProducers, refusal, run, settle, show, status, title, type, type Who } from "./producers-test-helpers";

let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who, mod: Who, pageId: string;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  [ana, bo, mod] = [await server.world.join("ana_test"), await server.world.join("bo_test"), await server.world.join("mod_test")];
  await server.world.setStanding(mod.accountId, { moderator: true });
  pageId = (await run(server.world, ana.accountId, { kind: "add_page", name: "Bodega Ejemplo", country: "ES" })).pageId;
});
afterEach(endTest);

const claims = async (who: Who) => (await run(server.world, who.accountId, { kind: "claim", pageId, statement: "I make the wine here." })).claimId!;
async function open(state: "waiting" | "accepted" | "past", { of = null, who = mod }: { of?: string | null; who?: Who } = {}) {
  await cleanup();
  await show(server, <ClaimsDesk state={state} of={of} />, who);
}
const press = async (words: string) => { await click([...dialog()!.querySelectorAll("button")].find((one) => one.textContent === words)!); await settle(); };
const rows = () => [...document.querySelectorAll("ul.divide-y > li")].map((row) => row.textContent);
const write = (words: string) => type(document.querySelector("dialog textarea") as HTMLTextAreaElement, words);
const reason = (words: string) => click([...dialog()!.querySelectorAll("label")].find((label) => label.textContent!.includes(words))!.querySelector("input")!);
const accepted = async (who: Who) => {
  const claimId = await claims(who);
  await run(server.world, mod.accountId, { kind: "decide_claim", claimId, accept: true, note: "Fits.", claimsSeen: 1 });
  return claimId;
};
const stateOf = async (who: Who) => {
  const answer = await server.world.as(who.accountId).read({ view: "my_claims" });
  return answer.ok ? answer.value.rows.map(({ state }) => state) : answer.refusal;
};

describe("ending a team, and taking a false claim away", () => {
  it("ends a team only for a reason that was chosen, and takes a false claim away afterwards too", async () => {
    const claimId = await accepted(ana);
    await open("accepted");
    expect(rows()[0]).toMatch(/It was accepted, and its team runs the page now\./);
    expect(rows()[0]).toMatch(/This person is a manager now\.(?! No manager)/);
    await pressLabelled("End the team: Bodega Ejemplo, @ana_test");
    await write("Somebody took it over.");
    await press("End the team");
    expect([alertText(), server.sent]).toEqual(["Choose what is wrong first.", []]);
    await reason("What the team wrote on the page stays.");
    expect(dialog()!.textContent).toContain("Everybody on the team loses their place, and the page can be claimed again. This can’t be undone.");
    await press("End the team");
    expect(server.sent.at(-1)?.command).toEqual({ kind: "end_team", claimId, falseClaim: false, note: "Somebody took it over." });
    expect([status(), await stateOf(ana)]).toEqual([["The team of Bodega Ejemplo has ended."], ["ended"]]);
    await open("past");
    await pressLabelled("Take it away: Bodega Ejemplo, @ana_test");
    for (const words of ["what that team wrote on the page goes, and its earlier words come back.", "This can’t be undone."]) expect(dialog()!.textContent).toContain(words);
    await write("It was false from the start.");
    await press("Take it away");
    expect(server.sent.at(-1)?.command).toEqual({ kind: "end_team", claimId, falseClaim: true, note: "It was false from the start." });
    expect([await stateOf(ana), rows()[0]]).toEqual([["taken_away"], expect.stringContaining("It was false, and what its team wrote on the page is gone.")]);
    expect(rows()[0]).not.toMatch(/Take it away$/);
  });

  it("takes a false claim away while its team runs the page, and keeps the sheet and the reason through a refusal and a lost answer", async () => {
    const claimId = await accepted(ana);
    await server.world.setHidden(pageId, true);
    await open("accepted");
    await pressLabelled("End the team: Bodega Ejemplo, @ana_test");
    expect(dialog()!.textContent).toContain("the page can be claimed again once it is restored.");
    await reason("The claim was false.");
    await write("They never worked there.");
    server.nextSend = [refusal("not_ready", 503, "Not ready yet."), lost()];
    for (const words of ["Not ready yet.", "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice."]) {
      const { length } = server.reads;
      await press("End the team");
      expect([alertText(), server.reads.length]).toEqual([words, length + 1]);
      await settle(1000);
    }
    await press("End the team");
    expect(server.sent.map(({ command }) => command)).toEqual(Array(3).fill({ kind: "end_team", claimId, falseClaim: true, note: "They never worked there." }));
    expect([status(), await stateOf(ana)]).toEqual([["You took away what this team wrote on the page."], ["taken_away"]]);
  });

  it("doesn't say that a decision was kept when somebody else had made another one", async () => {
    const claimId = await accepted(ana);
    await open("accepted");
    await pressLabelled("End the team: Bodega Ejemplo, @ana_test");
    await run(server.world, mod.accountId, { kind: "end_team", claimId, falseClaim: true, note: "A lie." });
    await reason("What the team wrote on the page stays.");
    await write("Honest, but somebody took it over.");
    await press("End the team");
    expect([dialog(), status()]).toEqual([null, ["This was already decided. Your choice and your reason were not saved. Look under “Past”."]]);
  });

  it("doesn't ask to end a team that ended long ago, once its claim was taken away", async () => {
    const claimId = await accepted(ana);
    await run(server.world, ana.accountId, { kind: "leave", pageId, endTeam: true });
    await open("past");
    await pressLabelled("Take it away: Bodega Ejemplo, @ana_test");
    expect(title()).toBe("Was this claim false?");
    await run(server.world, mod.accountId, { kind: "end_team", claimId, falseClaim: true, note: "A lie." });
    await comeBack();
    expect([title(), dialog()!.textContent]).toEqual(["This claim has moved on", expect.stringContaining("was decided, the person took it back, or its team ended.")]);
  });

  it("doesn't say that a claim has moved on which only went further down a long list", async () => {
    await accepted(ana);
    const another = async (count: number) => {
      const { accountId } = await server.world.join(`house_${count}`), house = await run(server.world, accountId, { kind: "add_page", name: `House ${count}`, country: "ES" });
      await accept(server.world, accountId, house.pageId);
    };
    for (let count = 1; count < 50; count += 1) await another(count);
    await open("accepted");
    await pressLabelled("End the team: Bodega Ejemplo, @ana_test");
    await another(50);
    await comeBack();
    expect([rows().length, title()]).toEqual([50, "End this team?"]);
  });

  it("shows a moderator when nobody can manage a team, and when the claimant is not on it any more", async () => {
    await accepted(ana);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "manager" });
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, accept: true });
    await run(server.world, ana.accountId, { kind: "leave", pageId, endTeam: false });
    await server.world.setStanding(bo.accountId, { suspended: true });
    await open("accepted");
    expect(rows()[0]).toContain("This person is not on the team any more. No manager of this team can act now.");
  });

  it("stays open while a decision is on its way", async () => {
    await accepted(ana);
    await open("accepted");
    await pressLabelled("End the team: Bodega Ejemplo, @ana_test");
    await reason("The claim was false.");
    await write("Seen.");
    const go = holdAnswers();
    await press("End the team");
    await act(async () => dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(dialog()).not.toBeNull();
    await go();
    expect(dialog()).toBeNull();
  });
});
