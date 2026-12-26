import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REVIEW_REFUSALS } from "@/domains/pilot/reviews/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup } from "@/test/render";

import {
  alertText, ana, bo, button, choice, chosen, fill, hasButton, hold, noteField, openPanel, page, press, pretendReviews, refused, rows, run, save, settle, statusText, submit, text, type, uuid, v2019, v2020,
  type Server,
} from "./reviews-test-helpers";

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let show: Awaited<ReturnType<typeof openPanel>>["show"];
async function open(accountId: string | null = ana, editionId: string | null = v2019) {
  const opened = await openPanel(server, accountId, editionId);
  show = opened.show;
  return opened.container;
}

describe("writing", () => {
  it("chooses nothing for the person, and asks for the stars and then for who can see it", async () => {
    await open();
    await press(button("Write a review"));
    expect([chosen(), document.activeElement?.textContent]).toEqual([[], "Your review of 2019"]);
    expect(text()).toContain("If you work with this wine’s producer, now or later, your review gets a label");
    await submit();
    expect([text().includes("Choose your stars first."), document.activeElement === choice("1")]).toEqual([true, true]);
    await press(choice("4.5"));
    await submit();
    expect([text().includes("Choose who can see it first."), document.activeElement === choice("Everyone")]).toEqual([true, true]);
    expect(server.sent).toEqual([]);
    await press(choice("My followers"));
    await submit();
    expect(server.sent.map((sent) => sent.command)).toEqual([{ kind: "save", wineId: page, editionId: v2019, base: null, halfStars: 9, note: null, audience: "followers" }]);
  });

  it("saves it, says so, and shows it at once", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    await submit();
    expect(statusText()).toBe("Your review of 2019 is saved.");
    expect(document.activeElement?.textContent).toBe("Reviews");
    expect(text()).toMatch(/Your review of 20194\.5 of 5 starsDark fruit\./);
    expect(hasButton("Edit")).toBe(true);
  });

  it("sends the same thing once more after a lost answer, and it is saved once", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    server.next = ["saved but lost"];
    await submit();
    expect(alertText()).toContain("we don’t know if this was saved");
    expect(noteField().value).toBe("Dark fruit.");
    await submit();
    expect(server.sent[0].operationKey).toBe(server.sent[1].operationKey);
    expect([hasButton("Edit"), statusText()]).toEqual([true, "Your review of 2019 is saved."]);
  });

  it("sends nothing twice when the button is pressed twice", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    const arrives = hold(server);
    await submit();
    expect(button("Saving…").disabled).toBe(true);
    await submit();
    await arrives();
    expect(server.sent).toHaveLength(1);
  });

  it("keeps the words typed after a refusal, and says how to go on", async () => {
    server.members[0].consent = "outdated";
    await open();
    await press(button("Write a review"));
    await fill();
    await submit();
    // Beside this tab: the leave guard would hold a link here, and the words are not saved.
    const way = document.querySelector<HTMLAnchorElement>('[role="alert"] a')!;
    expect([way.getAttribute("href"), way.target, way.textContent]).toEqual(["/pilot/people/me", "_blank", "Open your profile in another tab"]);
    expect([noteField().value, document.activeElement?.getAttribute("role")]).toEqual(["Dark fruit.", "alert"]);
  });

  it("stays with its vintage while the page shows another, and says which", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    await show(v2020);
    expect([noteField().value, text().includes("Your review of 2019")]).toEqual(["Dark fruit.", true]);
    await submit();
    expect(server.sent[0].command).toMatchObject({ editionId: v2019 });
    // The page goes on with the vintage it shows.
    expect([hasButton("Write a review"), rows()]).toEqual([true, []]);
  });

  it("brings back what was typed when the form is opened again, for that vintage only", async () => {
    await open();
    await press(button("Write a review"));
    await fill("2", "Only me", "Not yet");
    await press(button("Close"));
    await show(v2020);
    await press(button("Write a review"));
    expect([chosen(), noteField().value]).toEqual([[], ""]);
    await press(button("Close"));
    await show(v2019);
    await press(button("Go on with your review"));
    expect([chosen().length, noteField().value]).toEqual([2, "Not yet"]);
  });

  it("holds a tab or a link while words are not saved, and says why", async () => {
    await save(server, bo);
    await open();
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    await press(button("Write a review"));
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
    await fill();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { document.querySelector('li a[href^="/pilot/people"]')!.dispatchEvent(click); });
    expect([click.defaultPrevented, alertText()]).toEqual([true, "Your review isn’t saved yet. Save it, or close it. This tab keeps it until you sign out."]);
    await press(button("Close"));
    expect(requestWorkspaceNavigation("/pilot")).toBe(true);
  });
});

describe("what is kept", () => {
  it("brings the words back after the page was left and opened again, for the same account only", async () => {
    await open();
    await press(button("Write a review"));
    await fill("2", "Only me", "Not yet");
    await cleanup();
    await open(bo);
    expect(hasButton("Write a review")).toBe(true);
    await cleanup();
    await open();
    await press(button("Go on with your review"));
    expect([chosen(), noteField().value]).toEqual([["2 stars", "Only meIt won’t count in the average"], "Not yet"]);
    await submit();
    await press(button("Edit"));
    expect(noteField().value).toBe("Not yet");
    await press(button("Close"));
    expect(hasButton("Go on")).toBe(false);
  });

  it("shows what is saved now before old words can replace it", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("Older words");
    await press(button("Close"));
    await save(server, ana, { base: { reviewId, version: 1 }, note: "From my phone", audience: "only_me" });
    await cleanup();
    await open();
    await press(button("Go on editing"));
    expect(text()).toMatch(/This is saved now:.*From my phone.*Who can see it: only me\./);
    await press(button("Keep the saved one"));
    await press(button("Close"));
    expect(hasButton("Go on")).toBe(false);
  });

  it("keeps the form when the list of another vintage is refused", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    server.nextRead = [refused("WINES_NOT_FOUND", 404)];
    await show(v2020);
    expect(noteField().value).toBe("Dark fruit.");
  });

  it("sends other words as a new request after a lost answer, and only plain text", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    server.next = ["saved but lost"];
    await submit();
    await type("a\tb\u0007");
    await submit();
    expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
    expect([text().includes("This is saved now"), server.sent[1].command]).toMatchObject([true, { note: "a b" }]);
  });
});

describe("an answer that comes late", () => {
  it("leaves the vintage chosen meanwhile on screen, and says which review was saved", async () => {
    await save(server, bo, { editionId: v2020, note: "Lighter." });
    await open();
    await press(button("Write a review"));
    await fill();
    const arrives = hold(server);
    await submit();
    await show(v2020);
    await arrives();
    expect([statusText(), rows().length, hasButton("Write a review")]).toEqual(["Your review of 2019 is saved.", 1, true]);
    await show(v2019);
    expect([statusText(), hasButton("Edit")]).toEqual(["", true]);
  });

  it("leaves the focus where the person went meanwhile", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    const arrives = hold(server), elsewhere = document.body.appendChild(document.createElement("textarea"));
    await submit();
    elsewhere.focus();
    await arrives();
    expect([statusText(), document.activeElement === elsewhere]).toEqual(["Your review of 2019 is saved.", true]);
    elsewhere.remove();
  });

  it("does so too when it is no good answer, and says it all the same", async () => {
    await open();
    await press(button("Write a review"));
    await fill();
    const arrives = hold(server), elsewhere = document.body.appendChild(document.createElement("textarea"));
    await submit();
    elsewhere.focus();
    await arrives("lost");
    expect([alertText()?.includes("we don’t know if this was saved"), document.activeElement === elsewhere]).toEqual([true, true]);
    elsewhere.remove();
  });

  it("keeps a report that was opened meanwhile, on a review that is gone by then, until it is closed", async () => {
    const { reviewId } = await save(server, bo);
    await open();
    await press(button("Write a review"));
    await fill();
    const arrives = hold(server);
    await submit();
    await press(button("Report"));
    await press(choice("Spam"));
    await run(server, bo, { kind: "delete", reviewId });
    await arrives();
    expect(chosen()).toEqual(["Spam or a scam"]);
    await act(async () => document.querySelector("dialog")!.close());
    await settle();
    expect([statusText(), rows(), hasButton("Edit")]).toEqual(["Your review of 2019 is saved.", [], true]);
  });

  it("closes no other form that was opened meanwhile", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("From here");
    await save(server, ana, { base: { reviewId, version: 1 }, note: "From my phone" });
    server.options.hidden = (id) => id === reviewId;
    let answer!: (value: undefined) => void;
    server.nextRead = [new Promise<undefined>((done) => { answer = done; })];
    await submit();
    await press(button("Close"));
    await show(v2020);
    await press(button("Write a review"));
    await type("Another one");
    answer(undefined);
    await settle();
    expect([text().includes("Your review of 2020"), noteField().value]).toEqual([true, "Another one"]);
  });
});

it("asks who is signed in when the first part of the list is a visitor's and the rest doesn't come", async () => {
  for (let n = 0; n < 21; n += 1) {
    server.members.push({ accountId: uuid(500 + n), memberId: uuid(600 + n), handle: `h_${n}`, displayName: `Person ${n}` });
    await save(server, uuid(500 + n));
  }
  await open();
  await press(button("Show earlier reviews"));
  await press(button("Write a review"));
  const rechecks = vi.fn();
  window.addEventListener("terroir:session-changed", rechecks);
  server.signedIn = null;
  server.nextRead = [undefined, new Response("<html>", { status: 502 })];
  await press(button("Close"));
  expect([rechecks.mock.calls.length, hasButton("Try again")]).toEqual([1, true]);
  window.removeEventListener("terroir:session-changed", rechecks);
});

describe("changing it", () => {
  it("opens with what is saved, and replaces exactly that version", async () => {
    const { reviewId } = await save(server, ana, { audience: "members" });
    await open();
    await press(button("Edit"));
    expect([chosen(), noteField().value]).toEqual([["4 stars", "MembersEverybody who has joined Terroir"], "Dark fruit."]);
    await press(choice("2.5"));
    await submit();
    expect(server.sent[0].command).toMatchObject({ base: { reviewId, version: 1 }, halfStars: 5, audience: "members" });
    expect(text()).toContain("Your review of 20192.5 of 5 stars");
  });

  it("shows what was saved on another device, and replaces it only after that", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("From here");
    await save(server, ana, { base: { reviewId, version: 1 }, note: "From my phone", halfStars: 2 });
    await submit();
    expect(alertText()).toBe(REVIEW_REFUSALS.REVIEW_STALE.message);
    expect([text().includes("From my phone"), noteField().value]).toEqual([true, "From here"]);
    await submit();
    expect(server.sent[1].command).toMatchObject({ base: { reviewId, version: 2 }, note: "From here" });
    expect(text()).toMatch(/Your review of 2019.*From here/);
  });

  it("can keep the one from the other device", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("From here");
    await save(server, ana, { base: { reviewId, version: 1 }, note: "From my phone", halfStars: 2 });
    await submit();
    await press(button("Keep the saved one"));
    expect([noteField().value, alertText()]).toEqual(["From my phone", null]);
  });

  it("writes a new one when the old one was deleted on another device", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("From here");
    await run(server, ana, { kind: "delete", reviewId });
    await submit();
    expect(text()).toContain("Your earlier review was deleted.");
    await submit();
    expect(server.sent[1].command).toMatchObject({ base: null, note: "From here" });
  });

  it("closes the form when a moderator hid the review meanwhile, and says so", async () => {
    const { reviewId } = await save(server, ana);
    await open();
    await press(button("Edit"));
    await type("From here");
    await save(server, ana, { base: { reviewId, version: 1 }, note: "From my phone" });
    server.options.hidden = (id) => id === reviewId;
    await submit();
    expect([document.querySelector("form"), text().includes("A moderator hid your review")]).toEqual([null, true]);
  });

  it("says that nobody else sees it after the person took their consent back", async () => {
    await save(server, ana, { audience: "everyone" });
    server.members[0].consent = "withdrawn";
    await open();
    expect(text()).toContain("Nobody else sees it while you haven’t agreed to the member terms.");
    expect(text()).not.toContain("Who can see it");
  });

  it("keeps the words and the way to sign in after the sign-in ended", async () => {
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await open();
    await press(button("Write a review"));
    await fill();
    server.next = [refused("SETUP_AUTH_REQUIRED", 401)];
    await submit();
    server.next = [refused("ACCOUNT_CHANGED", 409)];
    expect([rechecks.mock.calls.length, noteField().value]).toEqual([0, "Dark fruit."]);
    await submit();
    expect(rechecks).toHaveBeenCalledTimes(1);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it.each([[401, "Sign in again to continue.", "Sign in in another tab"], [403, "Request not allowed.", undefined]])("understands a %s that comes without a code", async (status, message, way) => {
    await open();
    await press(button("Write a review"));
    await fill();
    server.next = [Response.json({ message }, { status })];
    await submit();
    expect(alertText()).not.toContain("Check the connection");
    expect(document.querySelector('[role="alert"] a')?.textContent).toBe(way);
  });
});
