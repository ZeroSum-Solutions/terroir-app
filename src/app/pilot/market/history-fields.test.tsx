// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { isCut, LONG, pretendLines } from "@/components/terroir-ui/written-text.test-helper";
import type { HistoryEntry } from "@/domains/pilot/bottles/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { tap } from "../safety/safety-test-helpers";
import { ListBottle } from "./list-bottle";
import { eur, openListing, past } from "./listing-test-helpers";
import { NOT_THEIRS } from "./market-api";
import { agree, alertOf, askAndOffer, back, bea, cutOff, dialog, elsewhere, entriesOf, later, named, onScreens, press, pretendMarket, run, sam, settle, show, terrasses, type, uuid, type Copies, type Server } from "./market-test-helpers";

const bottleId = uuid(30);
/** What Sam writes later in the place of the first line. */
const better = { ...past[0], words: "Two bottles." };
type Past = { server: Server; entryIds: string[] };

/** Sam's sealed bottle with this past, on the page that lists it. */
async function open(history: Copies = past, prepare: (context: Past) => unknown = () => null) {
  const server = await pretendMarket();
  const { entryIds } = await server.world.addBottle(sam, { bottleId, wine: terrasses, history: [...history, better] });
  server.past.set(bottleId, entriesOf(entryIds, history));
  await prepare({ server, entryIds });
  return { server, entryIds, page: await show(<ListBottle bottleId={bottleId} />) };
}
/** Sam corrects the first line, so that it is another one now. */
async function correct({ world, past: pasts }: Server, entryIds: string[], of = bottleId) {
  const [first, ...rest] = pasts.get(of)!, now = entryIds.at(-1)!;
  await world.dropEntry(first.entryId);
  pasts.set(of, [...rest, { kind: "claim", entryId: now, at: "2026-12-02T08:00:00.000000Z", said: better, takenBackAt: null, earlier: [{ entryId: first.entryId, at: first.at, said: past[0] }] } as HistoryEntry]);
  return now;
}
const part = (page: Element) => [...page.querySelectorAll("fieldset")].find((one) => one.querySelector("legend")?.textContent === "What you show of its history")!;
const boxes = (page: Element) => [...page.querySelectorAll<HTMLInputElement>("form [name=historyIds]")];
const textOf = (ids: string | null) => (ids ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" | ");
const titles = (page: Element) => boxes(page).map((box) => textOf(box.getAttribute("aria-labelledby")));
const ticked = (page: Element) => boxes(page).flatMap(({ checked }, index) => (checked ? [index] : []));
const notice = (page: Element) => part(page).querySelector("[role=status]")?.textContent;
const turn = async (page: Element, ...indexes: number[]) => { for (const index of indexes) await act(async () => { boxes(page)[index].click(); }); };
/** What another member reads of the listing. */
async function read(server: Server, listingId?: string) {
  const mine = await server.world.reader(sam).read({ view: "mine" }), id = listingId ?? (mine.ok ? mine.value.rows[0].listingId : "");
  const answer = await server.world.reader(bea).read({ view: "listing", id });
  return answer.ok ? answer.value.history : null;
}
const many = (count: number): Copies => Array.from({ length: count }, (_, index) => ({ ...past[0], words: `Line ${index + 1}` }));

onScreens();

describe("which lines of its history a new listing shows", () => {
  it("ticks none for the seller, and shows each as its readers get it, without the place and the notes", async () => {
    const { page } = await open();
    expect(titles(page)).toEqual(["Bought | May 2019 · The seller says so", "Added to the seller’s collection | November 2, 2026 · Recorded by Terroir"]);
    expect(textOf(boxes(page)[0].getAttribute("aria-describedby"))).toBe("Six bottles.\nI have the receipt. | How they know: a receipt or other paper. They are sure.");
    expect(ticked(page)).toEqual([]);
    for (const secret of ["Hall cupboard", "Behind the coats", "21:14"]) expect(page.textContent).not.toContain(secret);
    expect(textOf(part(page).getAttribute("aria-describedby"))).toContain("They get each one as it stands here, and nothing else of the history.");
    expect([named(page, "Write down more of its history in another tab").getAttribute("href"), notice(page)]).toEqual([`/pilot/bottles?id=${bottleId}`, ""]);
  });

  it("starts with the first lines of long words, as the listing does, and opens them without a tick", async () => {
    pretendLines();
    const { server, page } = await open([{ ...past[0], words: LONG }]);
    expect(isCut(part(page), LONG)).toBe(true);
    expect(textOf(boxes(page)[0].getAttribute("aria-describedby"))).toBe(`${LONG} | How they know: a receipt or other paper. They are sure.`);
    await press(part(page), "Show all");
    expect([isCut(part(page), LONG), ticked(page), server.sent]).toEqual([false, [], []]);
    await act(async () => { [...part(page).querySelectorAll("label")][0].click(); });
    expect(ticked(page)).toEqual([0]);
  });

  it("shows the ticked ones and no other, in the order of the history, and says so before the button", async () => {
    const { server, entryIds, page } = await open([...past, { ...past[0], kind: "stored", words: "In my cellar" }]);
    expect(page.textContent).toContain("It shows no history of the bottle and says so.");
    await turn(page, 2, 0);
    expect(page.textContent).toContain("It shows what you ticked of its history.");
    await press(page, "List this bottle");
    expect(server.sent[0].command).toMatchObject({ kind: "create_listing", historyIds: [entryIds[0], entryIds[2]].sort() });
    expect((await read(server))?.map(({ kind, words }) => [kind, words])).toEqual([["bought", past[0].words], ["stored", "In my cellar"]]);
  });

  it("holds the page while a line is ticked, and lets go once none is", async () => {
    const { page } = await open();
    await turn(page, 1);
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    expect(alertOf(page)).toBe("List the bottle or empty the form before you leave this page.");
    await turn(page, 1);
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("names the ticks among what was typed when the bottle can't be listed any more", async () => {
    const { server, page } = await open();
    await turn(page, 0, 1);
    await server.world.useBottle(bottleId);
    await back();
    expect(page.textContent).toContain("What you typed is still here, and it wasn’t saved:");
    expect(page.textContent).toContain("Ticked: 2 lines of its history");
  });

  it("clears the ticks with the rest", async () => {
    const { page } = await open();
    await turn(page, 0, 1);
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(ticked(page)).toEqual([]);
  });

  it("takes 20 lines at most, says so at the lines and sends nothing until that is right", async () => {
    const { server, page } = await open(many(21));
    expect(part(page).textContent).toContain("Tick up to 20 lines that every member may read.");
    await turn(page, ...Array.from({ length: 21 }, (_, index) => index));
    await press(page, "List this bottle");
    expect(server.sent).toEqual([]);
    expect(document.activeElement).toBe(boxes(page)[0]);
    expect([boxes(page)[0].getAttribute("aria-invalid"), textOf(boxes(page)[0].getAttribute("aria-describedby"))]).toEqual(["true", expect.stringContaining("You ticked 21 lines. Tick at most 20.")]);
    await turn(page, 20);
    expect(page.querySelector("[aria-invalid]")).toBeNull();
    await press(page, "List this bottle");
    expect(await read(server)).toHaveLength(20);
  });

  it("finds every line of a long history, and only once", async () => {
    const { page } = await open(many(5), ({ server }) => { server.pastPage = 2; });
    expect(boxes(page)).toHaveLength(5);
  });

  it("leaves out what was taken back, and the old words of a line that was corrected between two pages", async () => {
    const { page } = await open(many(3), ({ server, entryIds }) => {
      const [first, second, third] = server.past.get(bottleId)!;
      const corrected = { ...first, entryId: uuid(901), said: { ...past[0], words: "Better words" }, earlier: [{ entryId: entryIds[0], at: first.at, said: past[0] }] } as HistoryEntry;
      server.past.set(bottleId, [first, { ...second, takenBackAt: "2026-12-02T08:00:00.000000Z" } as HistoryEntry, third, corrected]);
      server.pastPage = 2;
    });
    expect(boxes(page).map(({ value }) => value)).toEqual([expect.any(String), uuid(901)]);
    expect(part(page).textContent).toContain("Line 3");
    expect(part(page).textContent).not.toMatch(/Line [12]/);
  });

  it("names a corrected vintage, and a bottle that was taken out and put back", async () => {
    const step = { at: "2026-12-03T23:59:59.000000Z", version: 1 }, vintage = { vintageKind: "year" as const, vintageYear: 2019 };
    const { page } = await open([], ({ server }) => server.past.set(bottleId, [
      { kind: "take_out", entryId: uuid(40), ...step, operationKey: uuid(41), undone: true, reason: "sold", note: "To my neighbour" },
      { kind: "put_back", entryId: uuid(42), ...step, version: 2, undoes: uuid(40) },
      { kind: "year", entryId: uuid(43), at: step.at, before: { vintageKind: "unknown", vintageYear: null }, after: vintage },
    ]));
    expect(titles(page)).toEqual(["Taken out of the seller’s collection", "Put back in the seller’s collection", "The seller corrected its vintage"].map((words) => `${words} | December 3, 2026 · Recorded by Terroir`));
    expect(page.textContent).not.toContain("neighbour");
  });
});

/** A right answer about a bottle with this past, changed like this. */
async function answerOf(server: Server, change: (answer: { accountId: string; body: { bottle: { bottleId: string }; next: string | null } }) => unknown) {
  const answer = await (await fetch(`/api/pilot/bottles?${new URLSearchParams({ view: "bottle", id: bottleId })}`)).json();
  change(answer);
  return Response.json(answer);
}

describe("a history that can't be read, or that changed", () => {
  it.each<[string, (server: Server) => Promise<Response[]>]>([
    ["is about another bottle", async (server) => [await answerOf(server, ({ body }) => { body.bottle.bottleId = uuid(31); })]],
    ["goes on at the same place for ever", async (server) => [await answerOf(server, ({ body }) => { body.next = "again"; }), await answerOf(server, ({ body }) => { body.next = "again"; })]],
  ])("shows no line when the answer %s", async (_, answers) => {
    const { page } = await open(past, async ({ server }) => { server.nextPast = await answers(server); });
    expect([boxes(page), part(page).querySelector("[role=alert]")?.textContent]).toEqual([[], expect.stringContaining("We couldn’t load the history of this bottle.")]);
  });

  it("shows no line of an answer for somebody else, and asks once more who is signed in", async () => {
    const theirs = (server: Server) => answerOf(server, (answer) => { answer.accountId = bea; });
    const { page } = await open(past, async ({ server }) => { server.nextPast = [await theirs(server)]; });
    expect(boxes(page)).toHaveLength(2);
    await elsewhere();
    const { page: again } = await open(past, async ({ server }) => { server.nextPast = [await theirs(server), await theirs(server)]; });
    expect([boxes(again), part(again).querySelector("[role=alert]")?.textContent]).toEqual([[], NOT_THEIRS.words]);
  });

  it.each([
    ["no answer comes", "lost" as const], ["the server fails", Response.json({}, { status: 503 })], ["the answer makes no sense", Response.json({ version: 1 })],
  ])("still lists the bottle when %s, and tries again when asked", async (_, answer) => {
    const { server, page } = await open(past, ({ server: { nextPast } }) => nextPast.push(answer));
    expect(part(page).querySelector("[role=alert]")?.textContent).toBe("We couldn’t load the history of this bottle. Check the connection, then try again.");
    await type(page, "note", "Kept cool");
    await press(page, "Try again");
    expect([boxes(page).length, part(page).querySelector("[role=alert]")]).toEqual([2, null]);
    server.nextPast = [answer.constructor === Response ? Response.json({}, { status: 503 }) : "lost"];
    await back();
    // What was read before stays.
    expect([boxes(page).length, part(page).querySelector("[role=alert]")?.textContent]).toEqual([2, expect.stringMatching(/What you see below may be old\.$/)]);
    await press(page, "List this bottle");
    expect(server.sent[0].command).toMatchObject({ note: "Kept cool", historyIds: [] });
    expect(page.textContent).toContain("Your bottle is listed");
  });

  it("says that it is loading, and does nothing with a tap as the lines come in", async () => {
    const { answer, come } = later<Response | null>();
    const { server, page } = await open(past, ({ server: { nextPast } }) => nextPast.push(answer));
    expect(part(page).textContent).toContain("Loading the history of this bottle…");
    await come(null);
    expect(boxes(page)).toHaveLength(2);
    await tap(named(page, "List this bottle"));
    await settle();
    expect(server.sent).toEqual([]);
  });

  it("says that a ticked line was corrected meanwhile, and lists the rest once the seller leaves it out", async () => {
    const { server, page, entryIds } = await open();
    await turn(page, 0, 1);
    await correct(server, entryIds);
    await back();
    expect(notice(page)).toBe("A line that is ticked has been corrected or taken back since. Leave it out, then tick what you want to show now.");
    expect([ticked(page), part(page).textContent]).toEqual([[0], expect.stringContaining("Two bottles.")]);
    await press(page, "Leave it out");
    expect([ticked(page), notice(page), named(page, "Leave it out")]).toEqual([[0], "", undefined]);
    // The button went, and who goes by keyboard is still at the history.
    expect(document.activeElement).toBe(part(page));
    await press(page, "List this bottle");
    expect((await read(server))?.map(({ kind }) => kind)).toEqual(["added"]);
  });

  it("says the same of several lines, and holds the page for them until they are left out", async () => {
    const { server, page } = await open();
    await turn(page, 0, 1);
    server.past.set(bottleId, []);
    await back();
    expect(notice(page)).toBe("2 lines that are ticked have been corrected or taken back since. Leave them out, then tick what you want to show now.");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    await press(page, "Leave them out");
    expect(page.textContent).toContain("It shows no history of the bottle and says so.");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it.each(["the same place", "another place"])("does nothing with a tap as a corrected line comes in at %s", async (place) => {
    const time = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const { server, page, entryIds } = await open();
    await turn(page, 0);
    time.mockReturnValue(20_000);
    await correct(server, entryIds);
    if (place === "the same place") server.past.get(bottleId)!.reverse();
    await back();
    await tap(boxes(page)[1]);
    await tap(named(page, "List this bottle"));
    expect([ticked(page), server.sent]).toEqual([[], []]);
    time.mockReturnValue(20_401);
    await tap(boxes(page)[1]);
    expect(ticked(page)).toEqual([1]);
  });

  it("keeps somebody who goes by keyboard at the history when what they were on goes", async () => {
    const { server, page, entryIds } = await open(past, ({ server: { nextPast } }) => nextPast.push("lost"));
    const { answer, come } = later<Response | null>();
    server.nextPast = [answer];
    await press(page, "Try again");
    expect(document.activeElement).toBe(part(page));
    await come(null);
    expect(document.activeElement).toBe(part(page));
    boxes(page)[0].focus();
    await correct(server, entryIds);
    const late = later<Response | null>();
    server.nextPast = [late.answer];
    await back();
    expect(document.activeElement).toBe(boxes(page)[0]);
    await late.come(null);
    expect(document.activeElement).toBe(part(page));
  });

  it("reads the history again when the server finds that it changed, and lists what the seller chooses then", async () => {
    const { server, page, entryIds } = await open();
    await turn(page, 0);
    const now = await correct(server, entryIds);
    await press(page, "List this bottle");
    expect(alertOf(page)).toContain("Something you chose to show was corrected or taken back since.");
    expect([ticked(page), notice(page)]).toEqual([[], expect.stringContaining("Leave it out")]);
    await press(page, "Leave it out");
    await turn(page, 1);
    await press(page, "List this bottle");
    expect(server.sent[1].command).toMatchObject({ historyIds: [now] });
    expect((await read(server))?.map(({ words }) => words)).toEqual(["Two bottles."]);
  });

  it("sends the same once more after a lost answer, also when a line was corrected meanwhile", async () => {
    const { server, page, entryIds } = await open(past, (context) => { context.server.next = ["saved but lost"]; });
    await turn(page, 0);
    // The bottle can't be read either, so the form stays for the second try.
    server.nextRead = ["lost", "lost"];
    await press(page, "List this bottle");
    await correct(server, entryIds);
    server.nextRead = ["lost"];
    await back();
    expect([ticked(page), notice(page)]).toEqual([[], expect.stringContaining("A line that is ticked has been corrected or taken back since.")]);
    expect(page.textContent).toContain("It shows what you ticked of its history.");
    await press(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
    expect(page.textContent).toContain("Your first try was saved.");
  });
});

it("lets somebody leave out a line that is gone instead of sending it again, and go", async () => {
  const { server, page, entryIds } = await open(past, (context) => { context.server.next = ["lost"]; });
  await turn(page, 0);
  await press(page, "List this bottle");
  await correct(server, entryIds);
  await back();
  await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
  await press(page, "Leave it out");
  expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  await press(page, "List this bottle");
  expect(server.sent[1].command).toMatchObject({ historyIds: [] });
  expect(server.sent[1].operationKey).not.toBe(server.sent[0].operationKey);
});

describe("which lines a listing shows that is there already", () => {
  it("has the shown ones ticked, and shows what is ticked after a save", async () => {
    const { server, listingId, page, saved } = await openListing({ history: past, prepare: askAndOffer });
    await press(page, "Change it");
    expect(ticked(page)).toEqual([0, 1]);
    await turn(page, 0);
    await press(page, "Save");
    expect(server.sent[0].command).toMatchObject({ kind: "change_listing", note: "One of three.", historyIds: [expect.any(String)] });
    expect((await read(server, listingId))?.map(({ kind }) => kind)).toEqual(["added"]);
    expect((await saved())?.own?.waitingOffers).toBe(0);
    expect(page.textContent).toContain("Added to the seller’s collection");
    expect(page.textContent).not.toContain("Six bottles.");
  });

  it("is the form it was when a tick is turned and turned back", async () => {
    const { page } = await openListing({ history: past });
    await press(page, "Change it");
    for (const index of [0, 1]) {
      await turn(page, index);
      await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
      await turn(page, index);
      expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    }
  });

  it("says that a shown line was corrected since, and shows the new words once they are ticked", async () => {
    const { server, listingId, page } = await openListing({ history: past, corrected: [better], prepare: ({ server: now, entryIds, bottleId: of }) => correct(now, entryIds, of) });
    // The listing keeps the old words until then.
    expect((await read(server, listingId))?.[0].words).toBe(past[0].words);
    await press(page, "Change it");
    expect([ticked(page), notice(page)]).toEqual([[0], expect.stringContaining("A line that is ticked has been corrected or taken back since.")]);
    await turn(page, 1);
    // The old one is still there, so nothing moves under the finger.
    expect(notice(page)).toContain("Leave it out");
    await press(page, "Leave it out");
    await press(page, "Save");
    expect((await read(server, listingId))?.map(({ words }) => words)).toEqual([null, "Two bottles."]);
  });

  it("keeps what is shown when the history can't be read", async () => {
    const { server, listingId, page } = await openListing({ history: past, prepare: ({ server: { nextPast } }) => nextPast.push("lost") });
    await press(page, "Change it");
    expect([boxes(page), part(page).querySelector("[role=alert]")?.textContent]).toEqual([[], expect.stringMatching(/, then try again\. 2 lines that are ticked aren’t shown\.$/)]);
    await type(page, "note", "New words");
    await press(page, "Save");
    expect(await read(server, listingId)).toHaveLength(2);
  });

  it("can leave out the shown lines when one of them was corrected and the history can't be read", async () => {
    const { server, listingId, page } = await openListing({ history: past, corrected: [better], prepare: ({ server: now, entryIds, bottleId: of }) => { now.nextPast.push("lost", "lost", "lost"); return correct(now, entryIds, of); } });
    await press(page, "Change it");
    await type(page, "amount", "200");
    await press(page, "Save");
    expect(alertOf(page.querySelector("form > :last-child")!)).toContain("Something you chose to show was corrected or taken back since.");
    await press(page, "Leave them out");
    expect(part(page).querySelector("[role=alert]")?.textContent).toMatch(/, then try again\.$/);
    await press(page, "Save");
    expect([await read(server, listingId), page.querySelector("form")]).toEqual([[], null]);
  });

  it("saves nothing with a line that is gone until the seller leaves it out, and then the rest", async () => {
    const { server, listingId, bottleId: of, entryIds, page } = await openListing({ history: past, corrected: [better] });
    await press(page, "Change it");
    await type(page, "note", "New words");
    await correct(server, entryIds, of);
    await press(page, "Save");
    expect(alertOf(page)).toContain("Something you chose to show was corrected or taken back since.");
    expect(await read(server, listingId)).toHaveLength(2);
    await press(page, "Leave it out");
    await press(page, "Save");
    expect((await read(server, listingId))?.map(({ kind }) => kind)).toEqual(["added"]);
  });

  it("sends the same once more after a lost answer, also when a line was corrected meanwhile", async () => {
    const { server, bottleId: of, entryIds, page } = await openListing({ history: past, corrected: [better] });
    await press(page, "Change it");
    await type(page, "note", "New words");
    server.next = ["lost"];
    await press(page, "Save");
    await correct(server, entryIds, of);
    await back();
    await press(page, "Send again");
    expect(server.sent[1]).toEqual(server.sent[0]);
  });

  it("isn't a change by itself that a shown line was corrected, so nobody is held back", async () => {
    const { page } = await openListing({ history: past, corrected: [better], prepare: ({ server: now, entryIds, bottleId: of }) => correct(now, entryIds, of) });
    await press(page, "Change it");
    expect(notice(page)).toContain("Leave it out");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it("holds the page for a shown line that was unticked, also when it is corrected after that: members still read it", async () => {
    const { server, bottleId: of, entryIds, page } = await openListing({ history: past, corrected: [better] });
    await press(page, "Change it");
    await turn(page, 0);
    await correct(server, entryIds, of);
    await back();
    expect(notice(page)).toBe("");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
  });

  it("takes no line for gone that was added elsewhere after the form was open before", async () => {
    const { server, listingId, bottleId: of, entryIds, page } = await openListing({ history: past, corrected: [better] });
    await press(page, "Change it");
    await press(page, "Cancel");
    server.past.get(of)!.push(...entriesOf(entryIds.slice(2), [better]));
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("18000"), note: "One of three.", historyIds: entryIds });
    await back();
    const { answer, come } = later<Response | null>();
    server.nextPast = [answer];
    await press(page, "Change it");
    expect(part(page).textContent).toContain("Loading the history of this bottle… 3 lines that are ticked aren’t shown.");
    expect(part(page).textContent).not.toMatch(/ticked ha|out, then tick|shown\..*shown\./);
    await type(page, "note", "New words");
    await press(page, "Save");
    expect(await read(server, listingId)).toHaveLength(3);
    await come(null);
  });

  it("can't be ticked while it is being saved", async () => {
    const { server, page } = await openListing({ history: past });
    await press(page, "Change it");
    const { answer, come } = later();
    server.next = [answer];
    await press(page, "Save");
    expect(boxes(page).map(({ disabled }) => disabled)).toEqual([true, true]);
    await come(null);
    expect(page.querySelector("form")).toBeNull();
  });

  it("keeps no words of a closed form that the listing says by now", async () => {
    const { server, listingId, page, saved } = await openListing({ history: past });
    const own = () => page.querySelector("[aria-labelledby=own]")!.textContent;
    await press(page, "Change it");
    await type(page, "note", "My first words");
    await agree({ server, listingId });
    await back();
    expect(own()).toContain("What you typed isn’t in your listing:My first words");
    await press(page, "Show it again");
    await press(dialog(), "Show it again");
    await press(page, "Change it");
    await type(page, "note", "My first words");
    await type(page, "amount", "200");
    await turn(page, 0);
    await press(page, "Save");
    expect(own()).toContain("Saved.");
    expect(own()).not.toContain("My first words");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    // They were said once, so they don't come back when the listing says something else.
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: (await saved())!.listingVersion, price: null, note: "From the other tab", historyIds: [] });
    await back();
    expect(page.textContent).toContain("From the other tab");
    expect(own()).not.toContain("My first words");
  });

  it.each([["a line", "Ticked: 2 lines of its history"], ["the price", "180 EUR"]])("keeps %s that was put back after a save whose answer got lost", async (what, words) => {
    const { server, bottleId: of, page } = await openListing({ history: past });
    const change = (isBack: boolean) => (what === "a line" ? turn(page, 0) : type(page, "amount", isBack ? "180" : "200"));
    await press(page, "Change it");
    await change(false);
    await type(page, "note", "Two");
    server.time.now += 1000;
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await press(page, "Save");
    await change(true);
    await back();
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/collection")).toBe(false); });
    await server.world.useBottle(of);
    await back();
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain(`What you typed isn’t in your listing:${words}Drop what I typed`);
  });

  it("says the same when the page finds both at once: that it was saved, and that it is closed", async () => {
    const { server, bottleId: of, page } = await openListing({ history: past });
    await press(page, "Change it");
    await turn(page, 0);
    await type(page, "note", "Two");
    server.next = ["saved but lost"];
    server.nextRead = ["lost"];
    await press(page, "Save");
    await turn(page, 0);
    await server.world.useBottle(of);
    await back();
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain("What you typed isn’t in your listing:Ticked: 2 lines of its historyDrop what I typed");
  });

  it("holds nobody for what they put back themselves, also when that was changed elsewhere after it", async () => {
    const { server, listingId, page } = await openListing({ history: past });
    await press(page, "Change it");
    await type(page, "note", "One of three.!");
    await type(page, "note", "One of three.");
    await type(page, "amount", "180");
    await turn(page, 0, 0);
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: null, note: "One of two.", historyIds: [] });
    await back();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await run(server.world, sam, { kind: "end_listing", listingId, outcome: "taken_down" });
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(page.textContent).not.toContain("What you typed");
  });

  it("doesn't call a line corrected that an old history can't know, and takes one tap for one", async () => {
    const time = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const { server, listingId, entryIds, page } = await openListing({ history: past, corrected: [better] });
    await press(page, "Change it");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: null, note: null, historyIds: entryIds });
    const first = later<"lost">(), second = later<"lost">();
    server.nextPast = ["lost", first.answer, second.answer];
    await back();
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect([ticked(page), notice(page)]).toEqual([[0, 1], "One line that is ticked isn’t among these."]);
    await first.come("lost");
    expect([ticked(page), notice(page)]).toEqual([[0, 1], ""]);
    await press(part(page), "Try again");
    expect([ticked(page), notice(page)]).toEqual([[0, 1], "One line that is ticked isn’t among these."]);
    await second.come("lost");
    expect(part(page).querySelector("[role=alert]")?.textContent).toMatch(/ What you see below may be old\. One line that is ticked isn’t among these\.$/);
    time.mockReturnValue(20_000);
    await press(page, "Leave it out");
    await tap(named(page, "Save"));
    expect(server.sent).toEqual([]);
    time.mockReturnValue(20_401);
    await tap(named(page, "Save"));
    await settle();
    expect(server.sent[0].command).toMatchObject({ historyIds: entryIds.slice(0, 2).sort() });
  });

  it("holds nobody for what was changed elsewhere, and clears to what is saved now", async () => {
    const { server, listingId, entryIds, page } = await openListing({ history: past });
    await press(page, "Change it");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: null, note: null, historyIds: [entryIds[1]] });
    await back();
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
    await type(page, "note", "New words");
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect([page.querySelector<HTMLInputElement>("[name=amount]")!.value, ticked(page)]).toEqual(["", [1]]);
    expect(page.querySelector("form")!.textContent).not.toContain("This listing was changed after you opened this form.");
  });

  it("keeps no words of a closed form in which only the history went on", async () => {
    const { server, listingId, page } = await openListing({ history: past, corrected: [better], prepare: ({ server: now, entryIds, bottleId: of }) => correct(now, entryIds, of) });
    await press(page, "Change it");
    await agree({ server, listingId });
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(page.textContent).not.toContain("What you typed");
    expect(requestWorkspaceNavigation("/pilot/collection")).toBe(true);
  });

  it.each([["the note", 0], ["a tick", 1]])("names every part that was changed when the form is closed from elsewhere, with %s last", async (_, last) => {
    const { server, listingId, page } = await openListing({ history: past });
    await press(page, "Change it");
    if (last === 0) await turn(page, 0);
    await type(page, "amount", "200");
    await type(page, "note", "New words");
    if (last === 1) await turn(page, 0);
    await agree({ server, listingId });
    await back();
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain("What you typed isn’t in your listing:200 EUR\nNew words\nTicked: 1 line of its historyDrop what I typed");
  });

  it("says that the price was taken away when only the amount was emptied", async () => {
    const { server, listingId, page } = await openListing();
    await press(page, "Change it");
    await type(page, "amount", "");
    await agree({ server, listingId });
    await back();
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain("What you typed isn’t in your listing:No priceDrop what I typed");
  });

  it.each([[[0, 1], "No line of its history"], [[0], "Ticked: 1 line of its history"]])("names only what was changed when the form is closed from elsewhere, with %j turned", async (turned, words) => {
    const { server, listingId, page } = await openListing({ history: past });
    await press(page, "Change it");
    await turn(page, ...turned);
    await agree({ server, listingId });
    await back();
    expect(page.querySelector("[aria-labelledby=own]")!.textContent).toContain(`What you typed isn’t in your listing:${words}Drop what I typed`);
  });

  it("has the shown lines ticked again after the person clears what they typed", async () => {
    const { page } = await openListing({ history: past });
    await press(page, "Change it");
    await turn(page, 0);
    const connect = cutOff();
    await back();
    await press(page, "Clear what I typed");
    connect();
    await press(page, "Try again");
    expect(ticked(page)).toEqual([0, 1]);
  });

  it("says where to look when the listing shows other lines by now", async () => {
    const { server, listingId, entryIds, page } = await openListing({ history: past });
    await press(page, "Change it");
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("18000"), note: "One of three.", historyIds: [entryIds[1]] });
    await back();
    expect(page.querySelector("form")!.textContent).toContain("the history it shows stands further down this page.");
    const shown = page.querySelector("section[aria-labelledby=past]")!;
    expect([shown.textContent!.includes("Six bottles."), page.querySelector("form")!.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING]).toEqual([false, Node.DOCUMENT_POSITION_FOLLOWING]);
  });

  it("doesn't take it for saved when another tab saved the same words with other lines", async () => {
    const { server, listingId, entryIds, page } = await openListing({ history: past });
    await press(page, "Change it");
    await turn(page, 0);
    server.next = ["lost"];
    await press(page, "Save");
    server.time.now += 1000;
    await run(server.world, sam, { kind: "change_listing", listingId, seenVersion: 1, price: eur("18000"), note: "One of three.", historyIds: [entryIds[0]] });
    await back();
    expect([page.querySelector("form") !== null, ticked(page)]).toEqual([true, [1]]);
  });

  it("closes once the page shows that the ticks were saved after all", async () => {
    const { server, page } = await openListing({ history: past });
    await press(page, "Change it");
    await turn(page, 0);
    server.time.now += 1000;
    server.next = ["saved but lost"];
    await press(page, "Save");
    await back();
    expect(page.querySelector("form")).toBeNull();
    expect(page.querySelector("[aria-labelledby=own] [role=status]")?.textContent).toContain("Saved.");
  });
});
