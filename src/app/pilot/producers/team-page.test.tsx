import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, type ProducerRole } from "@/domains/pilot/producers/port";
import { cleanup, click } from "@/test/render";

import { pageListHref } from "../inbox/inbox-words";
import ManageProducersPage from "./manage/page";
import { accept, alertText, button, comeBack, dialog, endTest, labelled, lost, press, pressLabelled, pretendProducers, run, seen, settle, show, status, text, title, type, type Who } from "./producers-test-helpers";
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

  it("opens a post from the row that says who wrote it, until somebody deletes it", async () => {
    await joins(bo);
    const writes = async (who: Who) => {
      const post = await server.world.writePost(who.accountId, pageId);
      return post.ok ? post.value : post.refusal;
    };
    const [theirs, mine] = [await writes(bo), await writes(ana)];
    const links = () => [...document.querySelectorAll('section[aria-labelledby="team-history"] a')].map((link) => [link.getAttribute("href"), link.textContent!.replace(/Today, .*$/, "")]);
    await open(<TeamPage id={pageId} />);
    expect(links()).toEqual([[`/pilot/feed/post?id=${mine}`, "Name of ana_test @ana_test wrote a post"], [`/pilot/feed/post?id=${theirs}`, "Name of bo_test @bo_test wrote a post"]]);
    const theirLink = document.querySelector<HTMLElement>(`a[href$="${theirs}"]`)!;
    theirLink.focus();
    await comeBack();
    expect(document.activeElement).toBe(theirLink);
    await server.world.deletePost(ana.accountId, theirs);
    await comeBack();
    expect([links().map(([href]) => href), document.activeElement?.textContent]).toEqual([[`/pilot/feed/post?id=${mine}`], "What was done"]);
    expect(section("team-history").slice(0, 3).map((row) => row!.replace(/Today, .*$/, ""))).toEqual([
      "Name of ana_test @ana_test deleted a post", "Name of ana_test @ana_test wrote a post", "Name of bo_test @bo_test wrote a post",
    ]);
    // Only the row that opens something looks like a link.
    expect([...document.querySelectorAll('section[aria-labelledby="team-history"] .underline')].map((words) => [words.closest("a")?.getAttribute("href"), words.textContent])).toEqual([[`/pilot/feed/post?id=${mine}`, "wrote a post"]]);
    // Nothing else of a post changes yet, so the row says what it was.
    await server.world.narrowPost(ana.accountId, mine, "followers");
    await comeBack();
    expect(links()).toEqual(["chose fewer readers for a post", "wrote a post"].map((what) => [`/pilot/feed/post?id=${mine}`, `Name of ana_test @ana_test ${what}`]));
  });

  it("opens a lesson from its rows, until it is removed or while a moderator hides the page", async () => {
    const teach = async () => {
      const lesson = await server.world.writeLesson(ana.accountId, pageId);
      return lesson.ok ? lesson.value : lesson.refusal;
    };
    const [first, second] = [await teach(), await teach()];
    await server.world.changeLesson(ana.accountId, first);
    const post = await server.world.writePost(ana.accountId, pageId);
    await open(<TeamPage id={pageId} />);
    const links = () => [...document.querySelectorAll('section[aria-labelledby="team-history"] a')].map((link) => [link.getAttribute("href"), link.querySelector(".underline")?.textContent]);
    const [lesson, posts] = [(id: string) => `/pilot/learn/lesson?id=${id}`, [post.ok ? `/pilot/feed/post?id=${post.value}` : post.refusal, "wrote a post"]];
    expect(links()).toEqual([posts, [lesson(first), "changed a lesson"], [lesson(second), "wrote a lesson"], [lesson(first), "wrote a lesson"]]);
    await server.world.deleteLesson(ana.accountId, first);
    await comeBack();
    expect(links()).toEqual([posts, [lesson(second), "wrote a lesson"]]);
    await server.world.setHidden(pageId, true);
    await comeBack();
    expect(links()).toEqual([posts]);
  });

  it("has no link for a post while the database doesn't say which one it was", async () => {
    await server.world.writePost(ana.accountId, pageId);
    const read = server.world.as.bind(server.world);
    vi.spyOn(server.world, "as").mockImplementation((who) => {
      const port = read(who);
      return { run: port.run.bind(port), read: async (query) => {
        const answer = await port.read(query);
        if (answer.ok && "rows" in answer.value) for (const row of answer.value.rows) if ("itemId" in row) row.itemId = null;
        return answer;
      } };
    });
    await open(<TeamPage id={pageId} />);
    expect([section("team-history")[0], document.querySelectorAll("li a").length]).toEqual([expect.stringContaining("wrote a post"), 0]);
  });

  it("gives a writer nothing to change but their own place", async () => {
    await joins(bo);
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: (await server.world.join("cat_test")).memberId, role: "writer" });
    await open(<TeamPage id={pageId} />, bo);
    expect([...document.querySelectorAll("section button")]).toEqual([]);
    expect([...document.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["See the page", "Read messages", "Write a lesson", "Your producers"]);
    expect(text()).toContain("You are a writer. A writer posts, answers messages and writes lessons for the page, and sees the team and what was done.");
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

  it("hides who is on the team, on each return, until the server has said that this person still is", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />, bo);
    const team = () => document.querySelector('section[aria-labelledby="team-people"]');
    const isSeen = () => team() !== null && team()!.closest("[hidden]") === null;
    expect(isSeen()).toBe(true);
    const late = Promise.withResolvers<Response>();
    server.nextRead = [late.promise];
    await comeBack();
    expect([isSeen(), status()]).toEqual([false, ["Checking your account…"]]);
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    late.resolve(await lost());
    await settle();
    expect([isSeen(), button("Try again")?.closest("[hidden]")]).toEqual([false, null]);
    await press("Try again");
    expect([team(), alertText()]).toEqual([null, PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message]);
  });

  it("shows the team again after a lost connection, with the words that were typed and the sheet that was open", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />);
    const handle = document.querySelector<HTMLInputElement>('[name="handle"]')!;
    await type(handle, "cat");
    await pressLabelled("Change what @bo_test does on the team");
    server.nextRead = [lost()];
    await comeBack();
    expect([handle.closest("[hidden]") !== null, dialog()?.open ?? false]).toEqual([true, false]);
    await press("Try again");
    expect([handle.isConnected, handle.value, handle.closest("[hidden]"), dialog()?.open, title()]).toEqual([true, "cat", null, true, "What they do on the team"]);
    // What is asked again after a command, without a return to the page, hides nothing.
    server.nextRead = [lost()];
    await press("Make them a manager");
    expect([handle.closest("[hidden]"), status()]).toEqual([null, ["Done. They are a manager now."]]);
  });

  it("shows what there is after a return that came before the team, or when there is none", async () => {
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await open(<TeamPage id={pageId} />);
    await comeBack();
    late.resolve(undefined);
    await settle();
    expect(seen()).toContain("You are a manager.");
    await cleanup();
    server.nextRead = [lost()];
    await open(<TeamPage id={pageId} />);
    expect(seen()).toContain("We couldn’t load this.");
    await comeBack();
    expect(seen()).toContain("You are a manager.");
    await cleanup();
    await open(<TeamPage id={pageId} />, bo);
    for (const again of [false, true, true]) {
      if (again) await comeBack();
      expect(seen()).toContain(PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message);
    }
  });

  it("goes on telling somebody who left that it worked, whatever a later read says", async () => {
    await joins(bo);
    await open(<TeamPage id={pageId} />, bo);
    await press("Leave the team");
    await click(dialog()!.querySelector("button")!);
    await settle();
    for (const answer of [undefined, lost(), undefined]) {
      server.nextRead = [answer];
      await comeBack();
      expect(seen()).toBe("You left the team of Bodega Ejemplo.Your producers");
    }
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

  it("goes on at the first row that a second try brought, and at the button while there is none", async () => {
    for (let count = 0; count < 70; count += 1) await server.world.writePost(ana.accountId, pageId);
    await open(<TeamPage id={pageId} />);
    server.nextRead = [lost(), lost()];
    button("Show more")!.focus();
    await press("Show more");
    for (const found of [() => button("Try again"), () => document.querySelectorAll('section[aria-labelledby="team-history"] li')[50]]) {
      expect(document.activeElement).toBe(button("Try again"));
      await press("Try again");
      expect(document.activeElement).toBe(found());
    }
    expect(section("team-history")).toHaveLength(71);
  });

  it("says why it is hidden, and keeps away who isn't on the team", async () => {
    await server.world.setHidden(pageId, true, "spam");
    await open(<TeamPage id={pageId} />);
    expect(text()).toContain("A moderator hid this page. The reason: Spam or a scam. Until it is restored, only its team sees it, nobody can write to it or read its lessons, and nobody can join.");
    // Nobody may write a lesson for it now, so nothing offers it. What people wrote can still be read.
    const teach = () => document.querySelector('a[href="/pilot/learn"]')?.textContent, read = () => document.querySelector(`a[href="${pageListHref(pageId)}"]`)?.textContent;
    expect([teach(), read()]).toEqual([undefined, "Read messages"]);
    await cleanup();
    await server.world.setHidden(pageId, false);
    await open(<TeamPage id={pageId} />);
    expect([teach(), read()]).toEqual(["Write a lesson", "Read messages"]);
    await cleanup();
    await open(<TeamPage id={pageId} />, bo);
    expect([alertText(), section("team-people")]).toEqual([PRODUCER_REFUSALS.PRODUCER_NOT_ON_TEAM.message, []]);
    await cleanup();
    await open(<TeamPage id={null} />);
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message);
  });
});
