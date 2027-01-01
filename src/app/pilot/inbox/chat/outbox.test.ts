import { afterEach, describe, expect, it } from "vitest";

import { requestPilotVisibilityCheck, SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";

import { endingsNow, keepAgain, onKeptAgain } from "../signed-in";
import {
  answered, asked, behind, canComeBack, carryWords, doubt, isUnsent, keepOutbox, moveOutbox, openOutbox, outcomeOf, setOff, toChange, unsentPlaces, withOutcome, type Answered,
  type Outgoing,
} from "./outbox";

const me = crypto.randomUUID();
const chatId = crypto.randomUUID();
const [chat, person] = [`id=${chatId}`, `with=${crypto.randomUUID()}`] as const;
const REFUSED = { code: "INBOX_CLOSED", words: "Not now." };
const photo = { mediaId: crypto.randomUUID(), description: null };
const message = (text: string | null, more: Partial<Outgoing> = {}, photos: Outgoing["command"]["photos"] = []): Outgoing =>
  ({ operationKey: crypto.randomUUID(), command: { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos }, tried: false, refused: null, sentAs: null, ...more });
/** The answer that one of them has arrived. */
const ok = ({ operationKey, command }: Outgoing): Answered => {
  const sent = { ok: true, value: { version: 1, operationKey, replayed: false, kind: "send", chatId, messageId: crypto.randomUUID(), at: "2026-07-01T00:00:00.000Z", state: "open" } } as const;
  return { accountId: me, operationKey, command, sent, outcome: outcomeOf(sent, false, "chat") };
};
const texts = (entries: readonly Outgoing[]) => entries.map(({ command }) => command.text);

afterEach(() => sessionStorage.clear());

describe("what waits in the tab", () => {
  it("moves to another place as it is, in front of what waits there, and leaves nothing behind", () => {
    const [mine, theirs] = [message("Mine", { tried: true }), message("There")];
    keepOutbox(me, person, { draft: "a draft", entries: [mine] });
    keepOutbox(me, chat, { draft: "another", entries: [theirs] });
    const all = moveOutbox(me, person, chat, openOutbox(me, person));
    expect(all).toEqual({ draft: "a draft\nanother", entries: [mine, theirs] });
    expect(openOutbox(me, chat)).toEqual(all);
    expect(openOutbox(me, person)).toEqual({ draft: "", entries: [] });
  });

  it("gives another place only words that surely didn't arrive, in order, in front of nothing that was written there", () => {
    const box = {
      draft: "and this",
      entries: [
        message("Unanswered", { tried: true }), message("In doubt", { tried: true, refused: doubt() }), message("Refused", { refused: REFUSED }),
        message("With a photo", { refused: REFUSED }, [photo]), message(null, { refused: REFUSED }, [photo]), message("Behind"), message("Arrived", { tried: true, sentAs: crypto.randomUUID() }),
      ],
    };
    keepOutbox(me, person, { draft: "Written before", entries: [] });
    const stays = carryWords(me, box, person);
    expect(openOutbox(me, person)).toEqual({ draft: "Written before\nRefused\nWith a photo\nBehind\nand this", entries: [] });
    expect([stays.draft, texts(stays.entries)]).toEqual(["", ["Unanswered", "In doubt", null, "Arrived"]]);
  });

  it("takes a message back to be changed with those that were never sent behind it", () => {
    const [before, one, two, three] = [message("Before", { tried: true, refused: doubt() }), message("One", { refused: REFUSED }), message("Two", {}, [photo]), message("Three", { tried: true })];
    const entries = [before, one, two, three];
    expect(texts(behind(entries, one))).toEqual(["Two"]);
    const changed = toChange({ draft: "more", entries }, one);
    expect([changed.draft, texts(changed.entries)]).toEqual(["One\nTwo\nmore", ["Before", "Three"]]);
  });

  it("takes the wine along with the words, and keeps the others by their words where there are more", () => {
    const [red, white, own] = ["Red", "White", "Own"].map((words) => ({ wineId: crypto.randomUUID(), editionId: null, words }));
    const withWine = ({ words, ...wine }: typeof red, text: string | null, more: Partial<Outgoing> = {}): Outgoing => {
      const one = message(text, more);
      return { ...one, command: { ...one.command, wine }, wineWords: words };
    };
    const [first, second] = [withWine(red, null, { refused: REFUSED }), withWine(white, "Two")];
    const box = { draft: "more", wine: own, entries: [first, second] };
    expect(toChange(box, first)).toEqual({ draft: "Two\nWhite\nmore\nOwn", wine: red, entries: [] });
    // The same wine is one wine.
    expect(toChange({ ...box, wine: red }, first)).toEqual({ draft: "Two\nWhite\nmore", wine: red, entries: [] });
    // One that is gone would be refused again, whichever message or draft it is in.
    const gone = withWine(red, "One", { refused: { code: "INBOX_WINE_NOT_FOUND", words: "Gone." } });
    expect(toChange({ draft: "more", wine: red, entries: [gone, withWine(red, "Two")] }, gone)).toEqual({ draft: "One\nTwo\nmore", entries: [] });
    expect(toChange({ draft: "more", wine: { ...red, editionId: crypto.randomUUID() }, entries: [gone] }, gone).wine?.words).toBe("Red");
    expect([canComeBack(gone), canComeBack(withWine(red, null, { refused: gone.refused })), canComeBack(first)]).toEqual([true, false, true]);

    expect(carryWords(me, box, person)).toEqual({ draft: "", entries: [] });
    expect(openOutbox(me, person)).toEqual({ draft: "Two\nWhite\nmore\nOwn", wine: red, entries: [] });
    // The words that come there are about their own wine, and not about one that waited there.
    keepOutbox(me, person, { draft: "before", wine: red, entries: [] });
    carryWords(me, { draft: "again", wine: white, entries: [] }, person);
    expect(openOutbox(me, person)).toEqual({ draft: "before\nRed\nagain", wine: white, entries: [] });
    carryWords(me, { draft: "and again", entries: [withWine(own, "Gone", { refused: gone.refused })] }, person);
    expect(openOutbox(me, person)).toEqual({ draft: "before\nRed\nagain\nGone\nand again", wine: white, entries: [] });
    keepOutbox(me, chat, { draft: "", wine: own, entries: [] });
    const all = { draft: "before\nRed\nagain\nGone\nand again\nOwn", wine: white, entries: [] };
    expect([moveOutbox(me, person, chat, openOutbox(me, person)), openOutbox(me, chat), openOutbox(me, person)]).toEqual([all, all, { draft: "", entries: [] }]);
  });

  it("keeps a wine alone in the tab, and names a message that has nothing else by it", () => {
    const wine = { wineId: crypto.randomUUID(), editionId: crypto.randomUUID() };
    const box = { draft: "", wine: { ...wine, words: "Clos Exemple, Cuvée, 2019" }, entries: [] };
    expect(isUnsent(box)).toBe(true);
    keepOutbox(me, chat, box);
    expect([openOutbox(me, chat), unsentPlaces(me)]).toEqual([box, []]);
    const one = message(null);
    keepOutbox(me, chat, { draft: "", entries: [{ ...one, command: { ...one.command, wine }, wineWords: box.wine.words }] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, how: "untried", words: box.wine.words }]);
    // The answer to it leaves a newer wine alone.
    const sent = message("Sent before");
    keepOutbox(me, chat, { ...box, entries: [sent] });
    answered(ok(sent));
    expect(openOutbox(me, chat)).toEqual(box);
  });

  it("asks about one that may have arrived in other words than about one that was never sent", () => {
    const { entries } = asked({ draft: "", entries: [message("Sent", { tried: true }), message("Not sent"), message("Refused", { refused: REFUSED }), message("Arrived", { sentAs: crypto.randomUUID() })] });
    expect(entries.map(({ refused }) => refused?.code ?? null)).toEqual(["doubt", "untried", "INBOX_CLOSED", null]);
  });

  it("says where something waits, and lets go of one that arrived late without touching the rest", () => {
    const [one, two] = [message("One", { tried: true }), message("Two")];
    const isIn = setOff(one.operationKey, Promise.resolve());
    keepOutbox(me, chat, { draft: "", entries: [one, two] });
    keepOutbox(me, person, { draft: "only a draft", entries: [] });
    // Its answer is on its way. The one behind it never went off.
    expect(unsentPlaces(me)).toEqual([{ place: chat, how: "untried", words: "Two" }]);
    keepOutbox(me, chat, { draft: "", entries: [message("Older", { tried: true }), two] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, how: "untried", words: "Older" }]);
    keepOutbox(me, chat, { draft: "", entries: [one] });
    expect(unsentPlaces(me)).toEqual([]);
    keepOutbox(me, chat, { draft: "typed since", entries: [one, two] });
    isIn();
    answered(ok(one));
    expect(openOutbox(me, chat)).toEqual({ draft: "typed since", entries: [two] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, how: "untried", words: "Two" }]);
    keepOutbox(me, chat, { draft: "", entries: [{ ...two, refused: REFUSED }] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, how: "asks", words: "Two" }]);
    // A first message is never sent by itself after its page was left.
    keepOutbox(me, chat, { draft: "", entries: [] });
    keepOutbox(me, person, { draft: "", entries: [two] });
    expect(unsentPlaces(me)).toEqual([{ place: person, how: "asks", words: "Two" }]);
    expect(unsentPlaces(crypto.randomUUID())).toEqual([]);
  });

  it.each([
    ["no clear answer", "unknown", false, null],
    ["a sign-in that ended", "SETUP_AUTH_REQUIRED", false, null],
    ["a refusal", "INBOX_CLOSED", true, "INBOX_CLOSED"],
    ["a word that isn't ours, to the first try", "refused", false, "refused"],
    ["a word that isn't ours, after a try without an answer", "refused", true, "doubt"],
    ["a closed profile, to the first try", "PEOPLE_NOT_JOINED", false, "PEOPLE_NOT_JOINED"],
    ["a closed profile, after a try without an answer", "PEOPLE_NOT_JOINED", true, "doubt"],
    ["a chat that isn't there, to the first try", "INBOX_NOT_FOUND", false, "INBOX_NOT_FOUND"],
    ["a chat that isn't there, after a try without an answer", "INBOX_NOT_FOUND", true, "doubt"],
    // A message to a person says which profile it is from, so a closed one is refused by another word.
    ["a person who isn't there, after a try without an answer", "INBOX_NOT_FOUND", true, "INBOX_NOT_FOUND", "member"],
  ] as const)("knows what an answer proves: %s", (_what, code, wasTried, why, to: "chat" | "member" = "chat") => {
    const outcome = outcomeOf({ ok: false, code, words: "Words" }, wasTried, to);
    expect(outcome?.refused?.code ?? null).toBe(why);
    // What was refused for good never arrived, so it can be changed and sent anew.
    if (outcome) expect(outcome.tried).toBe(why === "doubt");
  });

  it.each([[false, "untried"], [true, "doubt"]])("leaves a message to the person at an account that is turned off (tried before: %s)", (wasTried, code) => {
    for (const to of ["chat", "member"] as const) {
      expect(outcomeOf({ ok: false, code: "SETUP_ACTOR_DISABLED", words: "Words" }, wasTried, to)).toMatchObject({ tried: wasTried, sentAs: null, refused: { code } });
    }
  });

  it("keeps nothing once nobody is signed in, until the server names somebody", () => {
    const told: string[] = [];
    const stop = onKeptAgain(() => { told.push("kept again"); });
    for (const end of [new Event(SIGNED_OUT_EVENT), new Event("terroir:session-changed")]) {
      const before = endingsNow();
      window.dispatchEvent(end);
      // The answer to a question from before that.
      keepAgain(before);
      keepOutbox(me, chat, { draft: "private", entries: [] });
      expect(openOutbox(me, chat)).toEqual({ draft: "", entries: [] });
      expect(told.splice(0)).toEqual([]);
      keepAgain();
      keepAgain();
      expect(told.splice(0)).toEqual(["kept again"]);
      keepOutbox(me, chat, { draft: "private", entries: [] });
      expect(openOutbox(me, chat).draft).toBe("private");
      sessionStorage.clear();
    }
    stop();
    // A return to the tab is no end.
    requestPilotVisibilityCheck();
    keepOutbox(me, chat, { draft: "private", entries: [] });
    expect(openOutbox(me, chat).draft).toBe("private");
  });

  it("keeps a refusal that came after the page was left, wherever the message waits by then, and none once it has arrived", () => {
    const one = message("One", { tried: true });
    const sent = { ok: false, code: "INBOX_CLOSED", words: "Not now." } as const;
    const refused = { ...one, accountId: me, sent, outcome: outcomeOf(sent, false, "chat") };
    keepOutbox(me, person, { draft: "a draft", entries: [one] });
    answered(refused);
    expect(openOutbox(me, person)).toEqual({ draft: "a draft", entries: [{ ...one, tried: false, refused: REFUSED }] });
    const box = { draft: "", entries: [{ ...one, sentAs: crypto.randomUUID() }] };
    expect(withOutcome(box, one.operationKey, refused.outcome!)).toEqual(box);
  });

  it("keeps none that has arrived, whatever else is there", () => {
    const arrived = message("Arrived", { tried: true, sentAs: crypto.randomUUID() });
    keepOutbox(me, chat, { draft: "a draft", entries: [arrived] });
    expect(openOutbox(me, chat)).toEqual({ draft: "a draft", entries: [] });
    keepOutbox(me, chat, { draft: "", entries: [arrived] });
    expect({ ...sessionStorage }).toEqual({});
  });
});
