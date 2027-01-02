import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, type ProducerRole } from "@/domains/pilot/producers/port";
import { cleanup, click } from "@/test/render";

import { accept, alertText, button, comeBack, dialog, endTest, holdAnswers, labelled, press, pretendProducers, run, settle, show, status, title, type Who } from "./producers-test-helpers";
import { TeamPage } from "./team-page";
import { YourProducers } from "./your-producers";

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
const keys = () => new Set(server.sent.map(({ operationKey }) => operationKey)).size;

describe("leaving a team", () => {
  it("tells a writer that they leave, and the only manager that the team ends", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />, bo);
    await press("Leave the team");
    expect([title(), dialog()?.textContent]).toEqual(["Leave this team?", expect.stringContaining("You can’t act for Bodega Ejemplo or read what people wrote to it after that,")]);
    await cleanup();
    await open(<TeamPage id={pageId} />);
    await press("Leave the team");
    expect([title(), dialog()?.textContent]).toEqual(["End this team?", expect.stringMatching(/^.*You are the only manager of Bodega Ejemplo\..* The next team can’t read what people wrote to this one\./)]);
  });

  it("offers nobody the way to leave a team without a manager by surprise", async () => {
    await joins(bo, "manager");
    await open(<TeamPage id={pageId} />);
    expect(document.querySelector('[aria-label="Change what @ana_test does on the team"]')).not.toBeNull();
    await press("Leave the team");
    expect(title()).toBe("Leave this team?");
    // Bo leaves first, so the list on this screen is old.
    await run(server.world, bo.accountId, { kind: "leave", pageId, endTeam: false });
    await click(dialog()!.querySelector('[data-tone="danger"]')!);
    await settle();
    expect(title()).toBe("End this team?");
    server.nextSend = ["lostAfter"];
    await press("Leave and end the team");
    expect([title(), alertText()]).toEqual(["End this team?", expect.stringContaining("we don’t know if this was saved")]);
    await press("Leave and end the team");
    expect(server.sent.map(({ command }) => command.kind === "leave" && command.endTeam)).toEqual([false, true, true]);
    expect([keys(), dialog(), document.activeElement?.textContent]).toEqual([2, null, "You left the team of Bodega Ejemplo."]);
    await comeBack();
    expect([alertText(), button("Leave the team"), document.querySelector("a")?.getAttribute("href")]).toEqual([null, undefined, "/pilot/producers/manage"]);
  });

  it("says that somebody left, also when the team was read again before the answer came", async () => {
    await open(<TeamPage id={pageId} />);
    const go = holdAnswers();
    await press("Leave the team");
    await press("Leave and end the team");
    await comeBack();
    expect([alertText(), title()]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message, "End this team?"]);
    await go();
    expect([status(), alertText(), dialog()]).toEqual([["You left the team of Bodega Ejemplo."], null, null]);
  });

  it("says that somebody is off the team already when they want to leave it", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />, bo);
    await press("Leave the team");
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    await comeBack();
    expect([title(), button("Leave the team")]).toEqual(["You aren’t on this team now", undefined]);
    await press("Close");
    expect([dialog(), alertText()]).toEqual([null, PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message]);
  });

  it("doesn't take somebody off a team that they joined again after the sheet was opened", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />, bo);
    await press("Leave the team");
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    await joins(bo);
    await click(dialog()!.querySelector('[data-tone="danger"]')!);
    await settle();
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_STALE.message);
    await comeBack();
    expect([title(), await server.world.as(bo.accountId).read({ view: "mine" })]).toMatchObject(["You joined this team again", { value: { teams: [{ pageId, role: "writer" }] } }]);
  });

  it("says so too on a hidden page, which only its team can find", async () => {
    await joins(bo);
    await server.world.setHidden(pageId, true);
    await open(<TeamPage id={pageId} />, bo);
    await press("Leave the team");
    await run(server.world, ana.accountId, { kind: "leave", pageId, endTeam: true });
    await comeBack();
    expect([title(), dialog()?.textContent]).toEqual(["You aren’t on this team now", expect.stringContaining("a manager removed you, or the team ended.")]);
  });

  it("lets somebody leave whose age answer ran out, and the only manager only after hearing that the team ends", async () => {
    await joins(bo);
    for (const { accountId } of [ana, bo]) await server.world.setStanding(accountId, { ageConfirmed: false });
    await open(<YourProducers />, bo);
    await click(labelled("Leave the team of Bodega Ejemplo"));
    expect([title(), dialog()?.textContent]).toEqual(["Leave this team?", expect.not.stringContaining("Invitations")]);
    await click(dialog()!.querySelector("button")!);
    await settle();
    expect([dialog(), status(), await server.world.as(bo.accountId).read({ view: "mine" })]).toMatchObject([null, ["You left the team of Bodega Ejemplo."], { value: { teams: [] } }]);
    expect(labelled("Leave the team of Bodega Ejemplo")).toBeNull();
    await cleanup();
    await open(<YourProducers />, ana);
    await click(labelled("Leave the team of Bodega Ejemplo"));
    expect([title(), dialog()?.textContent]).toEqual(["End this team?", expect.stringContaining("the team ends for everybody on it")]);
    // The page reads the teams again before the answer is here.
    const go = holdAnswers();
    await press("Leave and end the team");
    await comeBack();
    await go();
    expect([server.sent.at(-1)?.command, dialog(), status()]).toEqual([{ kind: "leave", pageId, placeId: expect.any(String), endTeam: true }, null, ["You left the team of Bodega Ejemplo."]]);
  });

  it("is there while the page is hidden too", async () => {
    await server.world.setHidden(pageId, true);
    await open(<TeamPage id={pageId} />);
    await press("Leave the team");
    await press("Leave and end the team");
    expect(status()).toEqual(["You left the team of Bodega Ejemplo."]);
  });
});
