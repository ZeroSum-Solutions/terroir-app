import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_PAGE_LIMIT, PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup, click } from "@/test/render";

import { accept, alertText, button, comeBack, dialog, endTest, holdAnswers, labelled, lost, press, pretendProducers, refusal, run, settle, show, status, text, title, type Who } from "./producers-test-helpers";
import { YourProducers } from "./your-producers";

const MAYBE_SAVED = "We didn’t get a clear answer, so we don’t know if this was saved. Check the connection and send it again. Nothing is saved twice.";
let server: ReturnType<typeof pretendProducers>;
let ana: Who, bo: Who;
beforeEach(async () => {
  vi.useFakeTimers();
  server = pretendProducers();
  [ana, bo] = [await server.world.join("ana_test"), await server.world.join("bo_test")];
});
afterEach(endTest);

const add = async (name = "Bodega Ejemplo", country = "ES") => (await run(server.world, ana.accountId, { kind: "add_page", name, country })).pageId;
const team = async () => { const pageId = await add(); await accept(server.world, ana.accountId, pageId); return pageId; };
const invite = (pageId: string) => run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
const open = (element: Parameters<typeof show>[1], who: Who | null = bo) => show(server, element, who);
const mine = () => server.world.as(bo.accountId).read({ view: "mine" });

describe("your producers", () => {
  it("asks before joining a team, with who sees the person there, and joins", async () => {
    const pageId = await team();
    await invite(pageId);
    await open(<YourProducers />);
    expect(text()).toContain("As a writer, from Name of ana_test @ana_test");
    await click(labelled("Answer the invitation: Bodega Ejemplo"));
    for (const words of ["Readers never see who is on it", "The team sees your name", "If you say no, the team sees that the invitation is gone."]) expect(dialog()?.textContent).toContain(words);
    await press("Join the team");
    expect([dialog(), status(), document.activeElement?.textContent]).toEqual([null, ["You are on the team of Bodega Ejemplo now."], "You are on the team of Bodega Ejemplo now."]);
    expect(document.querySelector("#own-invites")).toBeNull();
    expect(document.querySelector('a[href^="/pilot/producers/manage"]')?.textContent).toBe("Bodega EjemploYou are a writer.");
  });

  it("takes a no, also for a page that a moderator hid, which nobody can join", async () => {
    const pageId = await team();
    await invite(pageId);
    await server.world.setHidden(pageId, true);
    await open(<YourProducers />);
    await click(labelled("Answer the invitation: A page that a moderator hid"));
    expect([button("Join the team"), dialog()?.textContent]).toEqual([undefined, expect.stringContaining("You can still say no.")]);
    await press("Say no");
    expect(status()).toEqual(["You said no to the invitation."]);
    expect(await mine()).toMatchObject({ value: { teams: [] } });
    expect(await server.world.as(bo.accountId).read({ view: "my_invites" })).toMatchObject({ value: { rows: [] } });
  });

  it("says why a yes didn't work, and reads the invitations again after that", async () => {
    const pageId = await team();
    await invite(pageId);
    await open(<YourProducers />);
    (labelled("Answer the invitation: Bodega Ejemplo") as HTMLElement).focus();
    await click(labelled("Answer the invitation: Bodega Ejemplo"));
    server.nextSend = [refusal("PEOPLE_AGE_NEEDED", 403, "Confirm your age first.")];
    await press("Join the team");
    expect([title(), alertText()]).toEqual(["Join this team?", "Confirm your age first."]);
    await run(server.world, ana.accountId, { kind: "withdraw_invite", pageId, memberId: bo.memberId });
    await settle(1000);
    await press("Join the team");
    expect([title(), document.querySelector("#own-invites")]).toEqual(["This invitation is gone", null]);
    await press("Close");
    expect([dialog(), document.activeElement?.textContent]).toEqual([null, "Your teams"]);
  });

  it("answers the invitation it was opened for, and never the one that took its place", async () => {
    const pageId = await team();
    await invite(pageId);
    await open(<YourProducers />);
    await click(labelled("Answer the invitation: Bodega Ejemplo"));
    expect(dialog()?.textContent).toContain("You would be a writer of Bodega Ejemplo.");
    // As a manager this time, and this screen doesn't know.
    await run(server.world, ana.accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "manager" });
    await press("Join the team");
    expect([title(), button("Join the team"), await mine()]).toEqual(["This invitation is gone", undefined, { ok: true, value: { teams: [] } }]);
    await press("Close");
    expect([dialog(), text()]).toEqual([null, expect.stringContaining("As a manager, from")]);
    await click(labelled("Answer the invitation: Bodega Ejemplo"));
    expect(dialog()?.textContent).toContain("You would be a manager of Bodega Ejemplo.");
    await run(server.world, ana.accountId, { kind: "withdraw_invite", pageId, memberId: bo.memberId });
    await comeBack();
    expect([title(), button("Join the team")]).toEqual(["This invitation is gone", undefined]);
  });

  it("shows every invitation, a page at a time, and lets the oldest be answered", async () => {
    for (let count = 0; count <= PRODUCER_PAGE_LIMIT; count += 1) {
      const letters = `${"abcdefghij"[Math.floor(count / 10)]}${"abcdefghij"[count % 10]}`;
      const { accountId } = await server.world.join(`man_${letters}`);
      const { pageId } = await run(server.world, accountId, { kind: "add_page", name: `House ${letters}`, country: "ES" });
      await accept(server.world, accountId, pageId);
      await run(server.world, accountId, { kind: "invite", pageId, memberId: bo.memberId, role: "writer" });
    }
    await open(<YourProducers />);
    expect(labelled("Answer the invitation: House aa")).toBeNull();
    await press("Show more");
    expect(document.querySelectorAll('section[aria-labelledby="own-invites"] li')).toHaveLength(PRODUCER_PAGE_LIMIT + 1);
    await click(labelled("Answer the invitation: House aa"));
    await press("Say no");
    expect([status(), labelled("Answer the invitation: House aa")]).toEqual([["You said no to the invitation."], null]);
  });

  it("keeps the sheet while the answer to a yes is on its way", async () => {
    await invite(await team());
    await open(<YourProducers />);
    await click(labelled("Answer the invitation: Bodega Ejemplo"));
    const go = holdAnswers();
    await press("Join the team");
    await comeBack();
    expect(title()).toBe("Join this team?");
    await go();
    expect([dialog(), status()]).toEqual([null, ["You are on the team of Bodega Ejemplo now."]]);
  });

  it("doesn't ask to send again what the list shows as done, and takes the next claim back for itself", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<YourProducers />);
    server.nextSend = ["lostAfter"];
    await click(labelled("Take it back: your claim on Bodega Ejemplo"));
    await settle();
    expect([text(), alertText()]).toEqual([expect.stringContaining("You took it back."), null]);
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine again." });
    await comeBack();
    await click(labelled("Take it back: your claim on Bodega Ejemplo"));
    await settle();
    expect([labelled("Take it back: your claim on Bodega Ejemplo"), status()]).toEqual([null, expect.arrayContaining(["You took your claim back."])]);
  });

  it("reads a claim again that was answered before it was taken back", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<YourProducers />);
    await accept(server.world, ana.accountId, pageId, 2);
    await click(labelled("Take it back: your claim on Bodega Ejemplo"));
    await settle();
    const row = document.querySelector('section[aria-labelledby="own-claims"] li')!;
    expect([row.textContent, row.querySelector("button")]).toEqual([expect.stringContaining("Closed, because somebody else’s claim was accepted."), null]);
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_GONE.message);
  });

  it("says once that something worked, and leaves the person alone after that", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<YourProducers />);
    await click(labelled("Take it back: your claim on Bodega Ejemplo"));
    await settle();
    expect(document.activeElement?.textContent).toBe("You took your claim back.");
    const link = document.querySelector<HTMLElement>('a[href="/pilot/producers"]')!;
    link.focus();
    await comeBack();
    expect([status(), document.activeElement]).toEqual([["You took your claim back."], link]);
  });

  it("goes on at the teams at once when the invitations are asked for again, because their part goes until they are here", async () => {
    // First the person's teams are read, then the invitations, then the claims.
    server.nextRead = [undefined, lost(), undefined, new Promise<Response>(() => undefined)];
    await open(<YourProducers />);
    button("Try again")!.focus();
    await press("Try again");
    expect([document.getElementById("own-invites"), document.activeElement?.textContent]).toEqual([null, "Your teams"]);
  });

  it("goes on at the teams when a team went with its button, also while the claims are asked for again", async () => {
    const pageId = await team();
    await invite(pageId);
    const { rows: [waits] } = (await server.world.as(bo.accountId).read({ view: "my_invites" }) as { value: { rows: { inviteId: string }[] } }).value;
    await run(server.world, bo.accountId, { kind: "answer_invite", pageId, inviteId: waits.inviteId, accept: true });
    const never = () => new Promise<Response>(() => undefined);
    server.nextRead = [undefined, undefined, lost(), never(), undefined, undefined, never()];
    await open(<YourProducers />);
    button("Try again")!.focus();
    await press("Try again");
    button("Leave the team")!.focus();
    await press("Leave the team");
    await run(server.world, ana.accountId, { kind: "remove_member", pageId, memberId: bo.memberId });
    await click(dialog()!.querySelector('[data-tone="danger"]')!);
    await settle();
    await press("Not now");
    expect([dialog(), button("Leave the team"), document.activeElement?.textContent]).toEqual([null, undefined, "Your teams"]);
  });

  it.each([["the first claim", true], ["the name of the list", false]])("goes on at %s when the invitations that were asked for before have come already", async (_, claims) => {
    await invite(await team());
    if (claims) await run(server.world, bo.accountId, { kind: "claim", pageId: await add("One"), statement: "Mine." });
    const [invites, answer] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    server.nextRead = [undefined, lost(), lost(), invites.promise, answer.promise];
    await open(<YourProducers />);
    for (const part of ["own-invites", "own-claims"]) {
      const again = [...document.querySelectorAll<HTMLElement>(`section[aria-labelledby="${part}"] button`)].find((one) => one.textContent === "Try again")!;
      again.focus();
      await click(again);
    }
    await act(async () => invites.resolve(undefined));
    await settle();
    expect([labelled("Answer the invitation: Bodega Ejemplo") === null, document.activeElement]).toEqual([false, document.body]);
    await act(async () => answer.resolve(undefined));
    await settle();
    expect(document.activeElement).toBe(document.querySelector(claims ? 'section[aria-labelledby="own-claims"] li' : "#own-claims"));
  });

  it("lists the person's claims with what became of each, and takes back only one that waits", async () => {
    const [won, waiting] = [await add("One"), await add("Two")];
    await run(server.world, bo.accountId, { kind: "claim", pageId: won, statement: "Mine." }, { kind: "claim", pageId: waiting, statement: "Mine too." });
    await accept(server.world, ana.accountId, won, 2);
    await open(<YourProducers />);
    const rows = () => [...document.querySelectorAll('section[aria-labelledby="own-claims"] li')].map((row) => row.textContent);
    expect(rows()).toEqual([expect.stringMatching(/^TwoWaiting for a moderator\.“Mine too\.”Sent today, .*Take it back$/), expect.stringMatching(/^OneClosed, because somebody else’s claim was accepted\./)]);
    server.nextSend = [lost()];
    await click(labelled("Take it back: your claim on Two"));
    await settle();
    expect([alertText(), document.activeElement?.textContent]).toEqual([MAYBE_SAVED, MAYBE_SAVED]);
    await click(labelled("Take it back: your claim on Two"));
    await settle();
    expect([status(), rows()[0], labelled("Take it back: your claim on Two")]).toEqual([["You took your claim back."], expect.stringContaining("You took it back."), null]);
  });

  it("shows nothing of an account that isn't here any more, and asks somebody signed out to sign in", async () => {
    await team();
    await open(<YourProducers />, ana);
    expect(text()).toContain("Bodega Ejemplo");
    server.signedIn = bo.accountId;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    expect(text()).not.toContain("Bodega Ejemplo");
    await settle();
    expect(text()).toContain("You don’t run a producer page yet.");
    await cleanup();
    expect((await open(<YourProducers />, null)).querySelector("a")?.getAttribute("href")).toBe("/login");
  });

  it("shows nothing that was read for somebody else, and doesn't ask for ever who is here", async () => {
    await team();
    await run(server.world, ana.accountId, { kind: "claim", pageId: await add("Another Bodega"), statement: "Hers alone." });
    server.readsAs = ana.accountId;
    await open(<YourProducers />);
    await settle(5000);
    expect([text(), alertText()]).toEqual([expect.not.stringMatching(/Bodega|Hers/), "Someone else is signed in on this device now."]);
    expect(server.reads.length).toBeLessThan(6);
    server.readsAs = null;
    await press("Try again");
    expect(text()).toContain("You don’t run a producer page yet.");
    await cleanup();
    [server.readsAs, server.reads] = [null, []];
    await open(<YourProducers />, ana);
    server.readsAs = bo.accountId;
    await comeBack();
    await settle(5000);
    expect([text(), server.reads.length < 9]).toEqual([expect.not.stringMatching(/Bodega|Hers/), true]);
  });

  it("takes away claims that this person may not read any more", async () => {
    await run(server.world, bo.accountId, { kind: "claim", pageId: await add(), statement: "Mine." });
    await open(<YourProducers />);
    expect(text()).toContain("Mine.");
    // The claims are read after the person's teams and invitations.
    server.nextRead = [undefined, undefined, refusal("PEOPLE_NOT_JOINED", 403, PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message)];
    await comeBack();
    expect([alertText(), text()]).toEqual([PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message, expect.not.stringContaining("Mine.")]);
  });

  it("shows nothing any more once the server says that the sign-in has ended, also without a code", async () => {
    await team();
    await open(<YourProducers />, ana);
    expect(text()).toContain("Bodega Ejemplo");
    const ended = () => Response.json({ message: "Sign in again to continue." }, { status: 401 });
    server.nextRead = Array.from({ length: 9 }, ended);
    await comeBack();
    expect([text(), alertText()]).toEqual([expect.not.stringContaining("Bodega Ejemplo"), PRODUCER_REFUSALS.SETUP_AUTH_REQUIRED.message]);
  });

  it("sends somebody who hasn't joined to the join page", async () => {
    server.nextRead = [refusal("PEOPLE_NOT_JOINED", 403, PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message)];
    await open(<YourProducers />);
    expect([alertText(), document.querySelector("a")?.getAttribute("href")]).toEqual([PRODUCER_REFUSALS.PEOPLE_NOT_JOINED.message, "/pilot/people/join"]);
  });
});
