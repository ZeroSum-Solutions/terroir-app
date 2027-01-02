import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS, WAITING_CLAIMS_MAX } from "@/domains/pilot/producers/port";
import { cleanup } from "@/test/render";

import { ProducerPage } from "./producer-page";
import { accept, alertText, button, comeBack, dialog, endTest, holdAnswers, lost, press, pretendProducers, refusal, run, settle, show, status, submit, text, title, type, type Who } from "./producers-test-helpers";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => router }));

/** What the claim and the invitation have to say before a yes. */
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

describe("claiming a page", () => {
  it("says first who reads the words, sends the words, and then waits", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    for (const words of ["Readers never see who is on the team of a page.", "Only moderators read what you write here."]) expect(dialog()?.textContent).toContain(words);
    await submit();
    expect([alertText(), document.activeElement?.tagName, server.sent]).toEqual(["Say how you work there first.", "TEXTAREA", []]);
    await type(document.querySelector("textarea")!, "  I prune\tthe vines. \r\nBo\u0000 ");
    await submit();
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "claim", pageId, statement: "I prune the vines. \nBo" }]);
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Claim sent");
    expect(dialog()?.querySelector("a")?.getAttribute("href")).toBe("/pilot/producers/manage");
    await press("Close");
    expect([dialog(), text(), document.activeElement?.textContent]).toEqual([null, expect.stringContaining("It waits for a moderator."), "Your claim"]);
    await press("Take it back");
    expect([status(), button("Claim this page"), document.activeElement?.textContent]).toEqual([["You took your claim back."], expect.anything(), "You took your claim back."]);
  });

  it("says that a claim had ended before it could be taken back, whatever this person can do now", async () => {
    const mod = await server.world.join("mod_test");
    await server.world.setStanding(mod.accountId, { moderator: true });
    for (const [yes, next] of [[false, "Do you work here?"], [true, "Your team"]] as const) {
      const pageId = await add(yes ? "One" : "Two");
      const { claimId } = await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
      await open(<ProducerPage id={pageId} />);
      await run(server.world, mod.accountId, { kind: "decide_claim", claimId: claimId!, accept: yes, note: "Seen.", claimsSeen: 1 });
      (document.activeElement as HTMLElement).blur();
      await press("Take it back");
      expect([alertText(), document.activeElement?.getAttribute("role"), document.querySelector("section h2")?.textContent]).toEqual([
        "Your claim doesn’t wait any more. “Your producers” shows what became of it.", "alert", next,
      ]);
      expect(document.querySelector('a[href="/pilot/producers/manage"]')).not.toBeNull();
      if (!yes) {
        // They claim it again on another device.
        await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine, really." });
        await comeBack();
        expect([alertText(), button("Take it back")]).toEqual([null, expect.anything()]);
      }
      await cleanup();
    }
  });

  it("doesn't say that a claim was taken back when nobody knows", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<ProducerPage id={pageId} />);
    server.nextSend = [lost()];
    await press("Take it back");
    expect([alertText(), status(), button("Take it back")]).toEqual([MAYBE_SAVED, [], expect.anything()]);
  });

  it("sends the same claim once after a lost answer, and keeps what was typed when the sheet is closed", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "I work there.");
    await press("Not now");
    await press("Claim this page");
    server.nextSend = ["lostAfter"];
    await press("Send claim");
    expect(alertText()).toBe(MAYBE_SAVED);
    await press("Send claim");
    expect([server.sent.length, new Set(server.sent.map(({ operationKey }) => operationKey)).size, dialog()?.querySelector("h2")?.textContent]).toEqual([2, 1, "Claim sent"]);
  });

  it("sends the same words as a new claim once an earlier one was answered", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "I work there.");
    server.nextSend = ["lostAfter"];
    await press("Send claim");
    await press("Not now");
    await run(server.world, bo.accountId, { kind: "withdraw_claim", pageId });
    await comeBack();
    await press("Claim this page");
    await press("Send claim");
    const answer = await server.world.as(bo.accountId).read({ view: "my_claims" });
    expect([title(), answer.ok && answer.value.rows.map(({ state }) => state)]).toEqual(["Claim sent", ["waiting", "withdrawn"]]);
  });

  it("takes back the claim that waits now, not the one before it", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<ProducerPage id={pageId} />);
    server.nextSend = ["lostAfter"];
    await press("Take it back");
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine again." });
    await comeBack();
    await press("Take it back");
    expect([status(), button("Take it back")]).toEqual([["You took your claim back."], undefined]);
  });

  it("leaves alone a newer claim that this screen doesn't show yet", async () => {
    const pageId = await add();
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<ProducerPage id={pageId} />);
    await run(server.world, bo.accountId, { kind: "withdraw_claim", pageId });
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine again." });
    await press("Take it back");
    const claims = await server.world.as(bo.accountId).read({ view: "my_claims" });
    expect(claims).toMatchObject({ value: { rows: [{ statement: "Mine again.", state: "waiting" }, { state: "withdrawn" }] } });
  });

  describe("when a newer claim waits than the one on the screen", () => {
    const older = "That claim doesn’t wait any more. You sent a newer one since, and it waits for a moderator.";
    const waits = async () => {
      const pageId = await add();
      await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
      await open(<ProducerPage id={pageId} />);
      return pageId;
    };
    const withdraw = (pageId: string) => run(server.world, bo.accountId, { kind: "withdraw_claim", pageId });
    const claimAgain = (pageId: string) => run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine again." });

    it("says so after a press, or the press would look as if it had done nothing", async () => {
      const pageId = await waits();
      await withdraw(pageId);
      await claimAgain(pageId);
      (document.activeElement as HTMLElement).blur();
      await press("Take it back");
      expect([alertText(), document.activeElement?.getAttribute("role"), status(), button("Take it back")]).toEqual([older, "alert", [], expect.anything()]);
      await comeBack();
      expect(alertText()).toBe(older);
      await press("Take it back");
      expect([alertText(), status(), button("Claim this page")]).toEqual([null, ["You took your claim back."], expect.anything()]);
    });

    it("says nothing of the older one once the newer one has gone too", async () => {
      const pageId = await waits();
      await withdraw(pageId);
      await claimAgain(pageId);
      await press("Take it back");
      await withdraw(pageId);
      await comeBack();
      expect([alertText(), button("Claim this page")]).toEqual([null, expect.anything()]);
    });

    it("says it also when the newer one was on the screen before the refusal came", async () => {
      const pageId = await waits();
      await withdraw(pageId);
      await claimAgain(pageId);
      const go = holdAnswers();
      await press("Take it back");
      await comeBack();
      await go();
      expect([alertText(), button("Take it back")]).toEqual([older, expect.anything()]);
    });

    it("says what became of the older one when the answer about it was lost", async () => {
      const pageId = await waits();
      server.nextSend = [lost()];
      await press("Take it back");
      expect(alertText()).toBe(MAYBE_SAVED);
      await withdraw(pageId);
      await claimAgain(pageId);
      await comeBack();
      expect([alertText(), button("Take it back")]).toEqual([older, expect.anything()]);
      // This time it is carried out, and the page shows that no claim waits before the next one is sent.
      server.nextSend = ["lostAfter"];
      await press("Take it back");
      expect(alertText()).toBe("Your claim doesn’t wait any more. “Your producers” shows what became of it.");
      await claimAgain(pageId);
      await comeBack();
      expect([alertText(), button("Take it back")]).toEqual([null, expect.anything()]);
    });
  });

  it("doesn't say that new words were sent when an earlier claim waits", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "First words.");
    server.nextSend = ["lostAfter"];
    await press("Send claim");
    await type(document.querySelector("textarea")!, "Better words.");
    await press("Send claim");
    expect([title(), dialog()?.textContent]).toEqual(["Nothing new was sent", expect.stringContaining("take that one back first")]);
    await press("Close");
    expect(button("Take it back")).toBeDefined();
  });

  it("takes the sheet away with the page, also while a claim is on its way", async () => {
    const pageId = await add();
    for (const sending of [false, true]) {
      await cleanup();
      await server.world.setHidden(pageId, false);
      await open(<ProducerPage id={pageId} />);
      await press("Claim this page");
      await type(document.querySelector("textarea")!, "Mine.");
      const go = holdAnswers();
      if (sending) await submit();
      await server.world.setHidden(pageId, true);
      await comeBack();
      await go();
      expect([dialog(), alertText(), text()]).toEqual([null, PRODUCER_REFUSALS.PRODUCER_NOT_FOUND.message, expect.not.stringContaining("Bodega Ejemplo")]);
    }
  });

  it("keeps the sheet of a claim that is on its way when the page is read again", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "Mine.");
    const go = holdAnswers();
    await submit();
    await comeBack();
    // The browser may close it whatever the page says.
    await act(async () => dialog()!.close());
    await settle();
    expect(dialog()?.open).toBe(true);
    await go();
    expect(title()).toBe("Claim sent");
    await press("Close");
    expect([dialog(), alertText()]).toEqual([null, null]);
  });

  it("keeps the sheet and its words also when the person is invited meanwhile", async () => {
    const pageId = await team();
    await run(server.world, ana.accountId, { kind: "leave", pageId, endTeam: true });
    await open(<ProducerPage id={pageId} />);
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "Mine.");
    await accept(server.world, ana.accountId, pageId, 2);
    await invite(pageId);
    await comeBack();
    expect(document.querySelector("textarea")?.value).toBe("Mine.");
    await press("Not now");
    expect([dialog(), text()]).toEqual([null, expect.stringContaining("This page’s team asks you to join as a writer.")]);
  });

  it("starts the sheet without the problem of a take-back, and says which limit was met", async () => {
    const pageId = await add("House 0");
    await run(server.world, bo.accountId, { kind: "claim", pageId, statement: "Mine." });
    await open(<ProducerPage id={pageId} />);
    server.nextSend = ["lostAfter"];
    await press("Take it back");
    expect(button("Claim this page")).toBeDefined();
    await press("Claim this page");
    expect([title(), alertText()]).toEqual(["Claim this page", null]);
    await type(document.querySelector("textarea")!, "Mine.");
    server.nextSend = [refusal("PRODUCER_FULL", 409, PRODUCER_REFUSALS.PRODUCER_FULL.message)];
    await press("Send claim");
    expect(alertText()).toBe(`You already have ${WAITING_CLAIMS_MAX} claims waiting. Take one back under “Your producers” first.`);
  });

  it("tells of a team that came first, and offers no claim after that", async () => {
    const pageId = await add();
    await open(<ProducerPage id={pageId} />);
    button("Claim this page")!.focus();
    await press("Claim this page");
    await type(document.querySelector("textarea")!, "I work there.");
    await accept(server.world, ana.accountId, pageId);
    await press("Send claim");
    expect(alertText()).toBe(PRODUCER_REFUSALS.PRODUCER_CLAIMED.message);
    await press("Not now");
    expect([button("Claim this page"), dialog(), text()]).toEqual([undefined, null, expect.stringContaining("Team (test)")]);
    expect(document.activeElement?.tagName).toBe("H1");
  });

  it("offers it to nobody who isn't signed in, and shows the team and the invited where to go", async () => {
    const pageId = await team();
    await invite(pageId);
    await open(<ProducerPage id={pageId} />, ana);
    expect(document.querySelector('a[href^="/pilot/producers/manage"]')?.getAttribute("href")).toBe(`/pilot/producers/manage?id=${pageId}`);
    await cleanup();
    await open(<ProducerPage id={pageId} />);
    expect(text()).toContain("This page’s team asks you to join as a writer.");
    await cleanup();
    await open(<ProducerPage id={await add("Another House")} />, null);
    expect(button("Claim this page")).toBeUndefined();
  });
});
