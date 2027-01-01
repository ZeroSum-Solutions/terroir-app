import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCER_REFUSALS } from "@/domains/pilot/producers/port";
import { cleanup, click } from "@/test/render";

import { ClaimsDesk } from "./claims-desk";
import ManageProducersPage from "./manage/page";
import { alertText, button, comeBack, dialog, endTest, holdAnswers, labelled, lost, pressLabelled, pretendProducers, run, settle, show, status, title, type, type Who } from "./producers-test-helpers";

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
const stateOf = async (who: Who) => {
  const answer = await server.world.as(who.accountId).read({ view: "my_claims" });
  return answer.ok ? answer.value.rows.map(({ state }) => state) : answer.refusal;
};

describe("the moderators' list of claims", () => {
  it("is for moderators only", async () => {
    await claims(ana);
    await open("waiting", { who: bo });
    expect(alertText()).toBe(PRODUCER_REFUSALS.SAFETY_NOT_MODERATOR.message);
    expect(document.body.textContent).not.toContain("I make the wine here.");
  });

  describe("after Try again", () => {
    const first = () => document.querySelector("ul.divide-y > li");
    const again = async () => { button("Try again")!.focus(); await click(button("Try again")!); await settle(); };
    beforeEach(async () => { await claims(ana); });

    it("goes on at the first claim, or at the button while there is none", async () => {
      server.nextRead = [lost(), lost()];
      await open("waiting");
      await again();
      expect(document.activeElement).toBe(button("Try again"));
      await again();
      expect(document.activeElement).toBe(first());
    });

    it("goes on at the name of the list when nothing is on it", async () => {
      server.nextRead = [lost()];
      await open("past");
      await again();
      expect([button("Try again"), document.activeElement?.textContent]).toEqual([undefined, "Past"]);
    });

    it("goes on at the first claim also when the reader pressed plain text meanwhile", async () => {
      const answer = Promise.withResolvers<undefined>();
      server.nextRead = [lost(), answer.promise];
      await open("waiting");
      await again();
      const around = document.body.firstElementChild as HTMLElement;
      around.tabIndex = -1;
      around.focus();
      await act(async () => answer.resolve(undefined));
      await settle();
      expect([first() === null, document.activeElement]).toEqual([false, first()]);
    });

    it("goes on at the first claim when a return to the tab took the place of the answer", async () => {
      server.nextRead = [lost(), new Promise<Response>(() => undefined)];
      await open("waiting");
      await again();
      expect(first()).toBeNull();
      await comeBack();
      expect([first() === null, document.activeElement]).toEqual([false, first()]);
    });

    it.each([["waiting", () => first()], ["past", () => document.querySelector("nav [aria-current]")]] as const)("waits for the page when the answer comes while nobody can say who is here (%s)", async (state, place) => {
      const answer = Promise.withResolvers<undefined>();
      server.nextRead = [lost(), answer.promise];
      await open(state);
      await again();
      server.accountDown = true;
      await comeBack();
      await act(async () => answer.resolve(undefined));
      await settle();
      expect([place()!.closest("[hidden]") === null, document.activeElement]).toEqual([false, document.body]);
      server.accountDown = false;
      // The page's own button, the only one that isn't hidden. It goes with the notice.
      await again();
      expect([place()!.closest("[hidden]"), document.activeElement]).toEqual([null, place()]);
    });
  });

  it("goes on at the name of the list when the claim went while nobody could say who is here, and not before", async () => {
    const claimId = await claims(ana), answer = Promise.withResolvers<undefined>();
    await open("waiting");
    (labelled("Decide: Bodega Ejemplo, @ana_test") as HTMLElement).focus();
    server.nextRead = [answer.promise];
    await comeBack();
    server.accountDown = true;
    await comeBack();
    await run(server.world, ana.accountId, { kind: "withdraw_claim", pageId, claimId });
    await act(async () => answer.resolve(undefined));
    await settle();
    expect([rows(), document.activeElement]).toEqual([[], document.body]);
    server.accountDown = false;
    await comeBack();
    expect(document.activeElement?.textContent).toBe("Waiting");
  });

  it("asks for a reason before a yes, and says what a yes does", async () => {
    const claimId = await claims(ana);
    await claims(bo);
    await open("waiting");
    expect(rows()).toEqual([
      expect.stringMatching(/^Bodega EjemploSpainName of ana_test @ana_test“I make the wine here\.”Sent today, .*1 other claim waits for this page\.Show only this page’s claimsDecide$/),
      expect.stringMatching(/Name of bo_test @bo_test/),
    ]);
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    for (const words of ["“I make the wine here.”", "A yes makes this person the page’s first manager, at once.", "A yes also closes the other claim that waits for this page."]) expect(dialog()!.textContent).toContain(words);
    await press("Accept");
    expect([alertText(), document.activeElement?.tagName, server.sent]).toEqual(["Write your reason first.", "TEXTAREA", []]);
    await write("  Their site names them.  ");
    await press("Accept");
    expect(server.sent.map(({ command }) => command)).toEqual([{ kind: "decide_claim", claimId, accept: true, note: "Their site names them.", claimsSeen: 2 }]);
    expect([dialog(), status(), rows()]).toEqual([null, ["You accepted the claim. Bodega Ejemplo has a team now."], []]);
    expect([await stateOf(ana), await stateOf(bo)]).toEqual([["accepted"], ["closed"]]);
  });

  it("declines, and shows later that this person was refused before", async () => {
    await claims(ana);
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await write("Nobody there knows them.");
    await press("Decline");
    expect([status(), await stateOf(ana)]).toEqual([["You declined the claim."], ["declined"]]);
    await open("past");
    expect(rows()).toEqual([expect.stringMatching(/It was declined\.A moderator’s note: “Nobody there knows them\.”Sent today, .*\. Answered today, [^A-Z]*[AP]M$/)]);
    await claims(ana);
    await open("waiting");
    expect(rows()[0]).toContain("1 other claim of this person was declined or taken away.");
  });

  it("says when a claim came in since, and keeps the reason for a yes that knows of it", async () => {
    await claims(ana);
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await claims(bo);
    await write("Fits.");
    await press("Accept");
    expect([alertText(), await stateOf(ana), rows().length]).toEqual(["Nothing was saved: another claim came in.", ["waiting"], 2]);
    const buttons = () => [...dialog()!.querySelectorAll("button")].map((one) => one.textContent);
    expect([buttons(), dialog()!.textContent]).toEqual([["Decline", "Not now"], expect.stringContaining("Read it in the list before you say yes.")]);
    await press("Not now");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    expect(dialog()!.textContent).toContain("A yes also closes the other claim that waits for this page.");
    // One that comes in while the sheet is open counts too, also without a refusal.
    await claims(await server.world.join("cat_test"));
    await comeBack();
    expect(buttons()).toEqual(["Decline", "Not now"]);
    await press("Not now");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await press("Accept");
    expect([server.sent.map(({ command }) => command), await stateOf(ana)]).toEqual([
      [1, 3].map((claimsSeen) => expect.objectContaining({ kind: "decide_claim", note: "Fits.", claimsSeen })), ["accepted"],
    ]);
  });

  it("counts every claim that was ever made on the page", async () => {
    await run(server.world, mod.accountId, { kind: "decide_claim", claimId: await claims(bo), accept: false, note: "No.", claimsSeen: 1 });
    await claims(ana);
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await write("Fits.");
    await press("Accept");
    expect(await stateOf(ana)).toEqual(["accepted"]);
  });

  it("stays open while a decision is on its way", async () => {
    await claims(ana);
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await write("Seen.");
    const go = holdAnswers();
    await press("Accept");
    await act(async () => dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(dialog()).not.toBeNull();
    await go();
    expect(dialog()).toBeNull();
  });

  it("keeps the reason while the sheet is closed, for that claim alone", async () => {
    await claims(ana);
    await claims(bo);
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await write("Ana’s site names them.");
    await press("Not now");
    const kept = async (who: string) => { await pressLabelled(`Decide: Bodega Ejemplo, @${who}`); const { value } = dialog()!.querySelector("textarea")!; await press("Not now"); return value; };
    expect([await kept("bo_test"), await kept("ana_test")]).toEqual(["", "Ana’s site names them."]);
  });

  it("keeps the reason on the way through the lists and through a check without an answer, for that moderator and that decision alone", async () => {
    const claimId = await claims(ana);
    server.signedIn = mod.accountId;
    const box = document.body.appendChild(document.createElement("div")), root = createRoot(box);
    const draw = async (state: "waiting" | "accepted", of: string | null) => { await act(async () => root.render(<ClaimsDesk state={state} of={of} />)); await settle(); };
    const note = async (action = "Decide") => { await pressLabelled(`${action}: Bodega Ejemplo, @ana_test`); return dialog()!.querySelector("textarea")!.value; };
    await draw("waiting", null);
    await note();
    await write("Their site names them.");
    await press("Not now");
    await draw("waiting", pageId);
    expect(await note()).toBe("Their site names them.");
    server.accountDown = true;
    await comeBack();
    // An open sheet would block the button that asks again.
    expect([dialog()!.open, alertText()]).toEqual([false, "We can’t show which account is signed in right now."]);
    server.accountDown = false;
    await click(button("Try again")!);
    await settle();
    // The sheet is back as it was.
    expect([dialog()!.open, dialog()!.querySelector("textarea")!.value]).toEqual([true, "Their site names them."]);
    await press("Not now");
    await run(server.world, mod.accountId, { kind: "decide_claim", claimId, accept: true, note: "Fits.", claimsSeen: 1 });
    await draw("accepted", null);
    expect(await note("End the team")).toBe("");
    await draw("waiting", null);
    const cat = await server.world.join("cat_test"), other = (await run(server.world, bo.accountId, { kind: "add_page", name: "Cantina Esempio", country: "IT" })).pageId;
    await run(server.world, bo.accountId, { kind: "claim", pageId: other, statement: "Mine." });
    await server.world.setStanding(cat.accountId, { moderator: true });
    await comeBack();
    await pressLabelled("Decide: Cantina Esempio, @bo_test");
    await write("Mod’s words.");
    server.signedIn = cat.accountId;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await settle();
    await pressLabelled("Decide: Cantina Esempio, @bo_test");
    expect(dialog()!.querySelector("textarea")!.value).toBe("");
    await act(async () => root.unmount());
    box.remove();
  });

  it("says that a claim has moved on, when somebody else decided it or it was taken back", async () => {
    await claims(ana);
    await open("waiting");
    (labelled("Decide: Bodega Ejemplo, @ana_test") as HTMLElement).focus();
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    await run(server.world, ana.accountId, { kind: "withdraw_claim", pageId });
    await write("Fits.");
    await press("Decline");
    expect([title(), rows()]).toEqual(["This claim has moved on", []]);
    await press("Close");
    expect([dialog(), status(), document.activeElement?.textContent]).toEqual([null, [], "Waiting"]);
  });

  it("leaves only a no for a page that is hidden", async () => {
    await claims(ana);
    await server.world.setHidden(pageId, true);
    await open("waiting");
    expect([...document.querySelectorAll("li a")]).toEqual([]);
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    expect([...dialog()!.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["Decline", "Not now"]);
    expect(dialog()!.textContent).toContain("You can only say yes once it is restored.");
  });

  it("leaves only a no for a person who can't run a page now", async () => {
    await claims(ana);
    for (const [standing, name] of [[{ consented: false }, "Name hidden"], [{ disabled: true }, "Former member"]] as const) {
      await server.world.setStanding(ana.accountId, standing);
      await open("waiting");
      expect(rows()[0]).toContain(`${name}What this person wrote can’t be shown now.`);
      await pressLabelled("Decide: Bodega Ejemplo, a person without a name");
      expect([...dialog()!.querySelectorAll("button")].map((one) => one.textContent)).toEqual(["Decline", "Not now"]);
      expect(dialog()!.textContent).toContain("This person can’t run a page now.");
    }
  });

  it("offers no yes for somebody whose name shows and who can't run a page now", async () => {
    await claims(ana);
    await server.world.setStanding(ana.accountId, { suspended: true });
    await open("waiting");
    await pressLabelled("Decide: Bodega Ejemplo, @ana_test");
    expect([[...dialog()!.querySelectorAll("button")].map((one) => one.textContent), dialog()!.textContent]).toEqual([["Decline", "Not now"], expect.stringContaining("This person can’t run a page now.")]);
  });

  it("shows the words and offers a yes for somebody whose profile a moderator hid", async () => {
    await claims(ana);
    await server.world.setStanding(ana.accountId, { profileHidden: true });
    await open("waiting");
    expect(rows()[0]).toContain("Name hidden“I make the wine here.”");
    await pressLabelled("Decide: Bodega Ejemplo, a person without a name");
    expect([[...dialog()!.querySelectorAll("button")].map((one) => one.textContent), dialog()!.textContent]).toEqual([["Accept", "Decline", "Not now"], expect.stringContaining("“I make the wine here.”")]);
  });

  it("asks again when the moderator comes back to the tab", async () => {
    await open("waiting");
    expect(document.body.textContent).toContain("No waiting claim to show here.");
    await claims(ana);
    await comeBack();
    expect(rows()).toHaveLength(1);
  });

  it("opens the list that the address names", async () => {
    await claims(ana);
    const manage = (asked: Record<string, string>) => ManageProducersPage({ searchParams: Promise.resolve(asked) });
    await show(server, await manage({ claims: "past" }), mod);
    expect(server.reads.at(-1)).toBe("?view=claims&state=past");
    await cleanup();
    await show(server, await manage({ claims: "accepted", of: pageId }), mod);
    expect([server.reads.at(-1), document.body.textContent]).toEqual([`?view=claims&state=accepted&pageId=${pageId}`, expect.stringContaining("No running team to show here.")]);
    await cleanup();
    await show(server, await manage({ claims: "yes", of: "not-an-id" }), mod);
    expect(server.reads.at(-1)).toBe("?view=claims&state=waiting");
  });

  it("keeps the focus on the links above the list, with none of the old rows under the new one", async () => {
    await claims(ana);
    server.signedIn = mod.accountId;
    const box = document.body.appendChild(document.createElement("div")), root = createRoot(box);
    const draw = async (state: "waiting" | "past", of: string | null) => { await act(async () => root.render(<ClaimsDesk state={state} of={of} />)); };
    const at = () => [document.activeElement?.textContent, document.activeElement?.getAttribute("aria-current"), rows().length];
    await draw("waiting", null);
    await settle();
    const past = document.querySelector<HTMLElement>('nav a[href$="claims=past"]')!;
    past.focus();
    await draw("past", null);
    expect(at()).toEqual(["Past", "page", 0]);
    await settle();
    expect(document.activeElement).toBe(past);
    await draw("waiting", pageId);
    await settle();
    document.querySelector<HTMLElement>("nav + p a")!.focus();
    await draw("waiting", null);
    await settle();
    expect(at()).toEqual(["Waiting", "page", 1]);
    await act(async () => root.unmount());
    box.remove();
  });

  it("can stay with one page", async () => {
    await claims(ana);
    const other = (await run(server.world, bo.accountId, { kind: "add_page", name: "Cantina Esempio", country: "IT" })).pageId;
    await run(server.world, bo.accountId, { kind: "claim", pageId: other, statement: "Mine." });
    await open("waiting", { of: other });
    expect(rows()).toEqual([expect.stringContaining("Cantina Esempio")]);
    expect([...document.querySelectorAll("nav a")].map((link) => link.getAttribute("href"))).toEqual(["waiting", "accepted", "past"].map((state) => `/pilot/producers/manage?claims=${state}&of=${other}`));
  });
});
