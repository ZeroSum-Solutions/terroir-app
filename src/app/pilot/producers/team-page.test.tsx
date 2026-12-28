import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, type ProducerRole } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import ManageProducersPage from "./manage/page";
import { accept, alertText, comeBack, dialog, endTest, labelled, lost, press, pressLabelled, pretendProducers, run, settle, show, status, text, title, type Who } from "./producers-test-helpers";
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

async function joins(who: Who, role: ProducerRole = "writer") {
  await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: who.memberId, role });
  await run(server.world, who.accountId, { kind: "answer_invite", pageId, accept: true });
}
const open = (element: Parameters<typeof show>[1], who: Who = ana) => show(server, element, who);
const section = (id: string) => [...document.querySelectorAll(`section[aria-labelledby="${id}"] li`)].map((row) => row.textContent);
const roles = async (who = ana) => {
  const answer = await server.world.as(who.accountId).read({ view: "team", id: pageId });
  return answer.ok ? answer.value.members.map(({ memberId, role }) => [memberId, role]) : answer.refusal;
};

describe("a team's page", () => {
  it("shows its people and which person did what", async () => {
    await joins(bo);
    await run(server.world, ana.accountId, { kind: "save_page", pageId, expectedVersion: 1, name: "Bodega Ejemplo", region: "Priorat", about: null });
    await server.world.writePost(bo.accountId, pageId);
    await open(<TeamPage id={pageId} />);
    expect(section("team-people")).toEqual([
      expect.stringMatching(/^Name of ana_test @ana_test \(you\)A manager\. On the team since today, [^A-Z]*[AP]M$/), expect.stringMatching(/^Name of bo_test @bo_testA writer\. On the team since today, .*Change$/),
    ]);
    expect(section("team-history").map((row) => row!.replace(/Today, .*$/, ""))).toEqual([
      "Name of bo_test @bo_test wrote a post", "Name of ana_test @ana_test changed the page", "Name of bo_test @bo_test joined as a writer",
      "Name of ana_test @ana_test invited Name of bo_test @bo_test as a writer", "A moderator accepted Name of ana_test @ana_test as a manager. That started the team",
    ]);
  });

  it("gives a writer nothing to change but their own place", async () => {
    await joins(bo);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: (await server.world.join("cat_test")).memberId, role: "writer" });
    await open(<TeamPage id={pageId} />, bo);
    expect([...document.querySelectorAll("section button")]).toEqual([]);
    expect([...document.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["See the page", "Your producers"]);
    expect(section("team-people")).toHaveLength(3);
  });

  it("changes a role and removes a person, and tells a manager who lost the page meanwhile", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />);
    await pressLabelled("Change what @bo_test does on the team");
    expect(dialog()!.textContent).not.toContain("Invitations");
    await press("Make them a manager");
    expect([status(), await roles()]).toEqual([["Done. They are a manager now."], [[ana.memberId, "manager"], [bo.memberId, "manager"]]]);
    await pressLabelled("Change what @bo_test does on the team");
    expect(dialog()!.textContent).toContain("Invitations that they sent and nobody has answered end too.");
    await press("Remove from the team");
    expect([status(), await roles(), await roles(bo)]).toEqual([["They are off the team."], [[ana.memberId, "manager"]], "PRODUCER_NOT_ON_TEAM"]);
    const cat = await server.world.join("cat_test");
    await joins(cat, "manager");
    await cleanup();
    await open(<TeamPage id={pageId} />);
    await pressLabelled("Change what @cat_test does on the team");
    await run(server.world, cat.accountId, { kind: "remove_member", pageId, memberId: ana.memberId });
    await press("Make them a writer");
    expect([alertText(), dialog(), document.querySelector("a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message, null, "/pilot/producers/manage"]);
  });

  it("says that an invitation or a person is gone, and goes on at the top of the list", async () => {
    const cat = await server.world.join("cat_test");
    await joins(bo);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: cat.memberId, role: "writer" });
    await open(<TeamPage id={pageId} />);
    for (const [label, leave, act, gone] of [
      ["Take back the invitation of @cat_test", { kind: "answer_invite", pageId, accept: false }, "Take it back", "This invitation is gone"],
      ["Change what @bo_test does on the team", { kind: "leave", pageId, endTeam: false }, "Make them a manager", "Not on the team any more"],
    ] as const) {
      (labelled(label) as HTMLElement).focus();
      await pressLabelled(label);
      await run(server.world, (leave.kind === "leave" ? bo : cat).accountId, leave);
      await press(act);
      expect(title()).toBe(gone);
      await press("Close");
      expect([dialog(), labelled(label), document.activeElement?.textContent]).toEqual([null, null, "Team"]);
    }
  });

  it("does nothing to somebody who came back, or was asked again, after the sheet was opened", async () => {
    const cat = await server.world.join("cat_test");
    const asks = () => run(server.world, ana.accountId, { kind: "invite", pageId, memberId: cat.memberId, role: "writer" });
    await joins(bo);
    await asks();
    await open(<TeamPage id={pageId} />);
    await pressLabelled("Change what @bo_test does on the team");
    await run(server.world, bo.accountId, { kind: "leave", pageId, endTeam: false });
    await joins(bo);
    await press("Remove from the team");
    expect([title(), await roles()]).toEqual(["Not on the team any more", [[ana.memberId, "manager"], [bo.memberId, "writer"]]]);
    await press("Close");
    await pressLabelled("Take back the invitation of @cat_test");
    await run(server.world, cat.accountId, { kind: "answer_invite", pageId, accept: false });
    await asks();
    await press("Take it back");
    expect(title()).toBe("This invitation is gone");
    await press("Close");
    expect(labelled("Take back the invitation of @cat_test")).not.toBeNull();
  });

  it("doesn't turn a role back when the answer to the change was lost", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />);
    await pressLabelled("Change what @bo_test does on the team");
    server.nextSend = [lost(), "lostAfter"];
    await press("Make them a manager");
    expect([title(), alertText()]).toEqual(["What they do on the team", expect.stringContaining("send it again")]);
    await press("Make them a manager");
    expect([title(), text()]).toEqual(["The role has changed", expect.stringContaining("Name of bo_test @bo_test is a manager now.")]);
    expect(document.querySelectorAll("dialog button")).toHaveLength(1);
    await press("Close");
    // Somebody else changes this person's own.
    await pressLabelled("Change what @ana_test does on the team");
    await run(server.world, bo.accountId, { kind: "set_role", pageId, memberId: ana.memberId, role: "writer" });
    await comeBack();
    expect([title(), dialog()?.querySelector("p")?.textContent]).toEqual(["The role has changed", "You are a writer now."]);
  });

  it("has its title also for somebody who is signed out", async () => {
    await show(server, await ManageProducersPage({ searchParams: Promise.resolve({ id: pageId }) }), null);
    expect([document.querySelector("h1")?.textContent, text()]).toEqual(["Producer team", expect.stringContaining("Sign in to see this team.")]);
  });

  it("keeps the team when a read gets no answer, and never shows an older read after a newer one", async () => {
    await open(<TeamPage id={pageId} />);
    server.nextRead = [lost()];
    await comeBack();
    expect(section("team-people")).toHaveLength(1);
    const answer = await server.world.as(ana.accountId).read({ view: "team", id: pageId });
    const old = Promise.withResolvers<Response>();
    server.nextRead = [old.promise];
    await comeBack();
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    await comeBack();
    old.resolve(Response.json({ version: 1, accountId: ana.accountId, view: "team", body: answer.ok ? answer.value : null }));
    await settle();
    expect(section("team-people")).toHaveLength(2);
  });

  it("keeps the history as far down as it was open", async () => {
    for (let count = 0; count < 70; count += 1) await server.world.writePost(ana.accountId, pageId);
    await open(<TeamPage id={pageId} />);
    await press("Show more");
    expect(section("team-history")).toHaveLength(71);
    await server.world.writePost(ana.accountId, pageId);
    await comeBack();
    expect(section("team-history")).toHaveLength(72);
  });

  it("says why it is hidden, and keeps away who isn't on the team", async () => {
    await server.world.setHidden(pageId, true, "spam");
    await open(<TeamPage id={pageId} />);
    expect(text()).toContain("A moderator hid this page. The reason: Spam or a scam.");
    await cleanup();
    await server.world.setHidden(pageId, false);
    await open(<TeamPage id={pageId} />, bo);
    expect([alertText(), section("team-people")]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message, []]);
    await cleanup();
    await open(<TeamPage id={null} />);
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message);
  });
});
