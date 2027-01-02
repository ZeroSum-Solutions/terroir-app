// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { click } from "@/test/render";

import { tap } from "../safety/safety-test-helpers";
import { openListing } from "./listing-test-helpers";
import { back, bea, cutOff, dialog, holdAccount, later, leave, named, onScreens, press, refusal, run, sam, section, settle, type, uuid, ways, type Server } from "./market-test-helpers";

const WORDS = "They threatened me", SENT = "We have your report. A moderator will look at it.";
/** Opens the report in `place`, chooses what is wrong and types `words`. */
async function begin(place: ParentNode, words = WORDS) {
  await press(place, "Report");
  await click(dialog().querySelector("input")!);
  dialog().querySelector("textarea")!.name = "report";
  await type(dialog(), "report", words);
}
/** Whether the person may leave the page now. */
async function mayLeave() {
  let may = false;
  await act(async () => { may = requestWorkspaceNavigation("/pilot/collection"); });
  return may;
}
/** What Safety answers to the report that was sent last. */
function answered({ sent }: Server, outcome: "done" | "unchanged") {
  const { operationKey, command } = sent.at(-1)! as unknown as { operationKey: string; command: { item: object } };
  return Response.json({ version: 1, operationKey, replayed: false, kind: "report", item: command.item, reportId: uuid(900), outcome });
}
const shown = (page: Element) => [...page.querySelectorAll("p")].filter((one) => !one.closest("[hidden], dialog")).map(({ textContent }) => textContent).join("\n");

onScreens();

describe("a report that isn't sent", () => {
  it("says so beside its button after Not now, holds the page, and goes when it is dropped", async () => {
    const { page } = await openListing({ reader: bea });
    await begin(page);
    await press(dialog(), "Not now");
    expect(shown(page)).toContain("Your report isn’t sent. What you typed is still in it.");
    expect(await mayLeave()).toBe(false);
    expect(shown(page)).toContain("Send your report, or drop what you typed in it, before you leave this page.");
    await press(page, "Drop what I typed");
    expect([document.activeElement, shown(page).includes("report"), await mayLeave()]).toEqual([named(page, "Report"), false, true]);
    await press(page, "Report");
    expect([dialog().querySelector("textarea")!.value, dialog().querySelector("input")!.checked]).toEqual(["", false]);
  });

  it("holds nobody for a reason without words, or for blanks", async () => {
    const { page } = await openListing({ reader: bea });
    await begin(page, " \n ");
    await press(dialog(), "Not now");
    expect([named(page, "Drop what I typed"), await mayLeave()]).toEqual([undefined, true]);
  });

  it("takes no second tap on what moves up once it is dropped", async () => {
    const time = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const { page } = await openListing({ reader: bea });
    await begin(page);
    time.mockReturnValue(20_000);
    await press(dialog(), "Not now");
    await tap(named(page, "Drop what I typed"));
    await tap(named(page, "Report"));
    expect(dialog()).toBeNull();
    time.mockReturnValue(20_401);
    await tap(named(page, "Report"));
    expect(dialog()).not.toBeNull();
  });

  it("doesn't claim that it was sent when somebody empties it after a lost answer", async () => {
    const { page, server } = await openListing({ reader: bea });
    await begin(page);
    server.next = ["lost"];
    await press(dialog(), "Send report");
    expect(shown(page)).toContain("We don’t know if your report was sent. What you typed is still in it.");
    await type(dialog(), "report", "");
    expect(shown(page)).not.toMatch(/report (was|isn’t) sent|have your report/);
    await type(dialog(), "report", "Other words");
    await press(dialog(), "Not now");
    await press(page, "Drop what I typed");
    expect(shown(page)).not.toContain(SENT);
  });

  it("doesn't claim it either when the listing goes in the same visit", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Was it kept cool?");
    await begin(page);
    server.next = ["lost"];
    await press(dialog(), "Send report");
    await type(dialog(), "report", "");
    await press(dialog(), "Not now");
    await server.world.hide("listing", listingId);
    await press(page, "Send");
    await settle();
    expect(shown(page)).toContain("We can't find that.");
    expect(shown(page)).not.toContain(SENT);
  });
});

describe("a report on a listing that goes", () => {
  it("is put away with its words on show, and is back with the listing", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    await server.world.hide("listing", listingId);
    await back();
    expect([dialog(), ways(page)]).toEqual([null, ["See all listings", "Drop what I typed"]]);
    expect(shown(page)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect(await mayLeave()).toBe(false);
    await server.world.hide("listing", listingId, false);
    await back();
    expect([dialog().querySelector("textarea")!.value, document.activeElement]).toEqual([WORDS, dialog().querySelector("h2")]);
  });

  it("goes when it is dropped there", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    await server.world.hide("listing", listingId);
    await back();
    await press(page, "Drop what I typed");
    expect([shown(page).includes(WORDS), await mayLeave()]).toEqual([false, true]);
    expect(shown(page)).not.toContain(SENT);
    await server.world.hide("listing", listingId, false);
    await back();
    expect(dialog()).toBeNull();
    await press(page, "Report");
    expect(dialog().querySelector("textarea")!.value).toBe("");
  });

  it("says on the page that it was sent, because the sheet that would say it is gone, until the person comes back again", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    await server.world.hide("listing", listingId);
    await back();
    expect(shown(page)).toContain(`We don’t know if your report was sent. This is in it now:\n${WORDS}`);
    await come(answered(server, "done"));
    expect(shown(page)).toContain(SENT);
    expect([shown(page).includes(WORDS), await mayLeave()]).toEqual([false, true]);
    await back();
    expect(shown(page)).not.toContain(SENT);
  });

  it("keeps the words when an earlier report still waits, and says that once the listing is back", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    await server.world.hide("listing", listingId);
    await back();
    await come(answered(server, "unchanged"));
    expect(shown(page)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect(shown(page)).not.toContain(SENT);
    await server.world.hide("listing", listingId, false);
    await back();
    expect(dialog().querySelector("h2")!.textContent).toBe("You already reported this");
    await press(dialog(), "Close");
    expect([named(page, "Drop what I typed"), await mayLeave()]).toEqual([undefined, true]);
  });

  it.each(["another tab", "a check of the account that gets no answer"])("says that it was sent when that came during %s, and the listing is gone after it", async (where) => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const done = answered(server, "done"), isTab = where === "another tab", comeBack = isTab ? leave() : cutOff();
    if (!isTab) await back();
    await come(done);
    await server.world.hide("listing", listingId);
    await comeBack();
    if (!isTab) await press(page, "Try again");
    expect(shown(page)).toContain("We can't find that.");
    expect(shown(page)).toContain(SENT);
    await back();
    expect(shown(page)).not.toContain(SENT);
  });

  it.each(["in sight", "while they were away"])("doesn't say it again to somebody who read it on the sheet, when it was sent %s", async (when) => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const comeBack = when === "in sight" ? async () => {} : leave();
    await come(answered(server, "done"));
    await comeBack();
    expect(dialog().querySelector("h2")!.textContent).toBe("Report sent");
    await press(dialog(), "Close");
    await server.world.hide("listing", listingId);
    await back();
    expect(shown(page)).toContain("We can't find that.");
    expect(shown(page)).not.toContain(SENT);
  });

  it.each([null, "Was it kept cool?"])("says that it was sent also to somebody who came back for a moment too short to see it, with %s typed beside it", async (words) => {
    const { page, server, listingId } = await openListing({ reader: bea });
    if (words) await type(page, "words", words);
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const comeBack = leave();
    await come(answered(server, "done"));
    const show = holdAccount();
    await comeBack();
    leave();
    await show(bea);
    await settle();
    await server.world.hide("listing", listingId);
    await comeBack();
    expect(shown(page)).toContain("We can't find that.");
    expect(shown(page)).toContain(SENT);
    await back();
    expect(shown(page)).not.toContain(SENT);
  });

  it("says what is true to somebody who closed \"You already reported this\" while the page was hidden", async () => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await begin(page);
    server.next = ["lost"];
    await press(dialog(), "Send report");
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    await come(answered(server, "unchanged"));
    expect(dialog().querySelector("h2")!.textContent).toBe("You already reported this");
    await server.world.hide("listing", listingId);
    const show = holdAccount();
    await back();
    await act(async () => { dialog().dispatchEvent(new Event("cancel", { cancelable: true })); });
    await show(bea);
    await settle();
    // This one wasn't sent. The earlier one still waits for a moderator.
    expect(shown(page)).toContain("We can't find that.");
    expect(shown(page)).not.toMatch(/was sent/);
  });

  it.each(["Drop what I typed", "Clear what I typed"])("doesn't say that it was sent of the next report, after %s", async (drop) => {
    const { page, server } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const comeBack = leave();
    await come(answered(server, "done"));
    await comeBack();
    await press(dialog(), "Close");
    await begin(page, "I also know where");
    await press(dialog(), "Not now");
    const mend = drop === "Clear what I typed" ? cutOff() : () => {};
    if (drop === "Clear what I typed") await back();
    await press(page, drop);
    mend();
    if (drop === "Clear what I typed") await press(page, "Try again");
    expect(named(page, "Report")).toBeDefined();
    expect(shown(page)).not.toContain(SENT);
  });

  it.each(["there", "in another tab"])("says that it was sent also when other words still hold the page, when that came %s", async (where) => {
    const { page, server, listingId } = await openListing({ reader: bea });
    await type(page, "words", "Was it kept cool?");
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const done = answered(server, "done");
    await server.world.hide("listing", listingId);
    if (where === "there") await back();
    const comeBack = where === "there" ? async () => {} : leave();
    await come(done);
    await comeBack();
    expect(shown(page)).toContain("This wasn’t saved:\nWas it kept cool?");
    expect(shown(page)).toContain(SENT);
    await back();
    await press(page, "Drop what I typed");
    expect(shown(page)).not.toContain(SENT);
  });

  it("leaves what it says about a report to the sheet while the page is only hidden", async () => {
    const { page, server } = await openListing({ reader: bea });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const done = answered(server, "done"), connect = cutOff();
    await back();
    expect(dialog()).toBeNull();
    await come(done);
    connect();
    await press(page, "Try again");
    expect([dialog().querySelector("h2")!.textContent, shown(page).includes(SENT)]).toEqual(["Report sent", false]);
  });
});

describe("a report on a question that goes", () => {
  const asks = (count: 1 | 2) => async ({ server: { world }, listingId }: { server: Server; listingId: string }) => {
    await run(world, bea, { kind: "enquire", listingId, words: "Is the label clean?" });
    if (count === 1) return;
    await world.addMember("Carl Sample", uuid(3));
    await run(world, uuid(3), { kind: "enquire", listingId, words: "Was it kept cool?" });
  };
  const rowOf = (page: Element, words: string) => [...page.querySelectorAll("li")].find(({ textContent }) => textContent?.includes(words))!;
  /** The question with these words, or Bea's. */
  const first = async ({ world }: Server, asked = "Is the label clean?") => {
    const list = await world.reader(sam).read({ view: "enquiries", side: "selling" });
    return (list.ok && list.value.rows.find(({ words }) => words === asked)?.enquiryId) || "";
  };

  it("stays above the questions until it is dropped, also when the question comes back with an empty one", async () => {
    const { page, server } = await openListing({ prepare: asks(1) });
    const questions = section(page, "Questions about it"), id = await first(server);
    await begin(questions);
    await server.world.hide("listing_enquiry", id);
    await back();
    expect(dialog()).toBeNull();
    expect(document.activeElement?.textContent).toBe("The question that you began to report went from this page.");
    expect(shown(questions)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect([named(questions, "See your reports in another tab"), await mayLeave()]).toEqual([undefined, false]);
    await server.world.hide("listing_enquiry", id, false);
    await back();
    expect(shown(questions)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    await press(questions, "Report");
    expect(dialog().querySelector("textarea")!.value).toBe("");
    await press(dialog(), "Not now");
    await press(questions, "Drop what I typed");
    expect([document.activeElement, shown(questions).includes(WORDS), await mayLeave()]).toEqual([questions.querySelector("h2"), false, true]);
  });

  it("leaves the report on another question as it is", async () => {
    const { page, server } = await openListing({ prepare: asks(2) });
    await begin(rowOf(page, "Is the label clean?"));
    await press(dialog(), "Not now");
    await begin(rowOf(page, "Was it kept cool?"), "Rude words");
    await server.world.hide("listing_enquiry", await first(server));
    await back();
    expect(dialog().querySelector("textarea")!.value).toBe("Rude words");
    await press(dialog(), "Not now");
    expect(shown(page)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect(shown(rowOf(page, "Was it kept cool?"))).toContain("Your report isn’t sent.");
    await press(rowOf(page, "Was it kept cool?"), "Drop what I typed");
    expect([shown(page).includes(WORDS), await mayLeave()]).toEqual([true, false]);
    await press(page, "Drop what I typed");
    expect([shown(page).includes(WORDS), await mayLeave()]).toEqual([false, true]);
  });

  it("keeps each of two until that one is dropped, also when the first question is back before the second goes", async () => {
    const { page, server } = await openListing({ prepare: asks(2) });
    const [one, other] = [await first(server), await first(server, "Was it kept cool?")];
    await begin(rowOf(page, "Is the label clean?"));
    await server.world.hide("listing_enquiry", one);
    await back();
    await begin(rowOf(page, "Was it kept cool?"), "Rude words");
    await server.world.hide("listing_enquiry", one, false);
    await server.world.hide("listing_enquiry", other);
    await back();
    expect([shown(page).includes(WORDS), shown(page).includes("Rude words")]).toEqual([true, true]);
    await press(page, "Drop what I typed");
    expect([shown(page).includes(WORDS), shown(page).includes("Rude words"), await mayLeave()]).toEqual([false, true, false]);
  });

  it("doesn't know if it was sent when the question went before the answer came, and leads to the reports", async () => {
    const { page, server } = await openListing({ prepare: asks(1) });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    await server.world.hide("listing_enquiry", await first(server));
    await back();
    await come(answered(server, "done"));
    expect(shown(page)).toContain(`We don’t know if your report was sent. This is in it now:\n${WORDS}`);
    expect(named(page, "See your reports in another tab").getAttribute("href")).toBe("/pilot/safety");
  });

  it("says that it was sent when that came while nobody saw the page, and the question is gone after it", async () => {
    const { page, server } = await openListing({ prepare: asks(1) });
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    const comeBack = leave();
    await come(answered(server, "done"));
    await server.world.hide("listing_enquiry", await first(server));
    await comeBack();
    expect(shown(page)).toContain(SENT);
    expect(shown(page)).not.toContain("began to report");
  });

  it("takes no second tap on the question that moves up once it is dropped", async () => {
    const time = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const { page, server } = await openListing({ prepare: asks(2) });
    await begin(rowOf(page, "Is the label clean?"));
    await server.world.hide("listing_enquiry", await first(server));
    await back();
    time.mockReturnValue(20_000);
    await tap(named(page, "Drop what I typed"));
    await tap(named(page, "Answer in a chat"));
    await settle();
    expect(server.sent).toEqual([]);
    time.mockReturnValue(20_401);
    await tap(named(page, "Answer in a chat"));
    await settle();
    expect(server.sent).toHaveLength(1);
  });

  it("stays the same words for a screen reader when another report is dropped", async () => {
    const { page, server } = await openListing({ prepare: asks(2) });
    await begin(rowOf(page, "Was it kept cool?"), "Rude words");
    await press(dialog(), "Not now");
    await begin(rowOf(page, "Is the label clean?"));
    await server.world.hide("listing_enquiry", await first(server));
    await back();
    const said = page.querySelector("[role=alert]");
    await press(rowOf(page, "Was it kept cool?"), "Drop what I typed");
    expect([said?.textContent, page.querySelector("[role=alert]") === said]).toEqual(["The question that you began to report went from this page.", true]);
  });

  it("leaves nothing of a report without words, or of one that was dropped or sent", async () => {
    const { page, server } = await openListing({ prepare: asks(1) });
    await begin(page);
    await press(dialog(), "Not now");
    await press(page, "Drop what I typed");
    await begin(page);
    const { answer, come } = later<Response>();
    server.next = [answer];
    await press(dialog(), "Send report");
    await come(answered(server, "done"));
    await server.world.hide("listing_enquiry", await first(server));
    await back();
    expect([shown(page).includes("began to report"), await mayLeave()]).toEqual([false, true]);
  });

  it("keeps its words once when the listing goes too, and for when that is back", async () => {
    const { page, server, listingId } = await openListing({ prepare: asks(1) });
    await begin(page);
    await server.world.hide("listing_enquiry", await first(server));
    await server.world.hide("listing", listingId);
    await back();
    expect(shown(page).split(WORDS)).toHaveLength(2);
    expect(dialog()).toBeNull();
    await server.world.hide("listing", listingId, false);
    await back();
    expect(shown(page)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect(shown(page).split(WORDS)).toHaveLength(2);
    await settle();
    expect(document.activeElement?.textContent).toBe("The question that you began to report went from this page.");
  });

  it("keeps the words while the questions can't be read", async () => {
    const { page, server } = await openListing({ prepare: asks(1) });
    await begin(page);
    await press(dialog(), "Not now");
    const isQuestions = (url: string) => url.includes("view=enquiries"), fetched = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => (isQuestions(url) ? Promise.resolve(refusal("not_ready", 503)) : fetched(url, init))));
    await back();
    expect(shown(page)).toContain(`Your report wasn’t sent:\n${WORDS}`);
    expect(server.sent).toEqual([]);
  });
});
