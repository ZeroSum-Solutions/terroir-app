import { afterEach, describe, expect, it } from "vitest";

import { answered, asked, behind, carryWords, doubt, keepOutbox, moveOutbox, openOutbox, setOff, toChange, unsentPlaces, type Outgoing } from "./outbox";

const me = crypto.randomUUID();
const chatId = crypto.randomUUID();
const [chat, person] = [`id=${chatId}`, `with=${crypto.randomUUID()}`] as const;
const REFUSED = { code: "INBOX_CLOSED", words: "Not now." };
const photo = { mediaId: crypto.randomUUID(), description: null };
const message = (text: string | null, more: Partial<Outgoing> = {}, photos: Outgoing["command"]["photos"] = []): Outgoing =>
  ({ operationKey: crypto.randomUUID(), command: { kind: "send", to: { kind: "chat", chatId }, text, wine: null, photos }, tried: false, refused: null, sentAs: null, ...more });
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
        message("Unanswered", { tried: true }), message("In doubt", { tried: true, refused: doubt() }), message("Refused", { tried: true, refused: REFUSED }),
        message("With a photo", { tried: true, refused: REFUSED }, [photo]), message(null, { refused: REFUSED }, [photo]), message("Behind"), message("Arrived", { tried: true, sentAs: crypto.randomUUID() }),
      ],
    };
    keepOutbox(me, person, { draft: "Written before", entries: [] });
    const stays = carryWords(me, box, person);
    expect(openOutbox(me, person)).toEqual({ draft: "Written before\nRefused\nWith a photo\nBehind\nand this", entries: [] });
    expect([stays.draft, texts(stays.entries)]).toEqual(["", ["Unanswered", "In doubt", null, "Arrived"]]);
  });

  it("takes a message back to be changed with those that were never sent behind it", () => {
    const [before, one, two, three] = [message("Before", { tried: true, refused: doubt() }), message("One", { tried: true, refused: REFUSED }), message("Two", {}, [photo]), message("Three", { tried: true })];
    const entries = [before, one, two, three];
    expect(texts(behind(entries, one))).toEqual(["Two"]);
    const changed = toChange({ draft: "more", entries }, one);
    expect([changed.draft, texts(changed.entries)]).toEqual(["One\nTwo\nmore", ["Before", "Three"]]);
  });

  it("asks about one that may have arrived in other words than about one that was never sent", () => {
    const { entries } = asked({ draft: "", entries: [message("Sent", { tried: true }), message("Not sent"), message("Refused", { refused: REFUSED }), message("Arrived", { sentAs: crypto.randomUUID() })] });
    expect(entries.map(({ refused }) => refused?.code ?? null)).toEqual(["doubt", "untried", "INBOX_CLOSED", null]);
  });

  it("says where something waits, and lets go of one that arrived late without touching the rest", () => {
    const [one, two] = [message("One", { tried: true }), message("Two")];
    setOff(one.operationKey);
    keepOutbox(me, chat, { draft: "", entries: [one, two] });
    keepOutbox(me, person, { draft: "only a draft", entries: [] });
    // Its answer is on its way.
    expect(unsentPlaces(me)).toEqual([]);
    keepOutbox(me, chat, { draft: "typed since", entries: [one, two] });
    answered(me, chat, one.operationKey, true);
    expect(openOutbox(me, chat)).toEqual({ draft: "typed since", entries: [two] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, asks: false }]);
    keepOutbox(me, chat, { draft: "", entries: [{ ...two, refused: REFUSED }] });
    expect(unsentPlaces(me)).toEqual([{ place: chat, asks: true }]);
    // A first message is never sent by itself after its page was left.
    keepOutbox(me, chat, { draft: "", entries: [] });
    keepOutbox(me, person, { draft: "", entries: [two] });
    expect(unsentPlaces(me)).toEqual([{ place: person, asks: true }]);
    expect(unsentPlaces(crypto.randomUUID())).toEqual([]);
  });

  it("keeps none that has arrived, whatever else is there", () => {
    const arrived = message("Arrived", { tried: true, sentAs: crypto.randomUUID() });
    keepOutbox(me, chat, { draft: "a draft", entries: [arrived] });
    expect(openOutbox(me, chat)).toEqual({ draft: "a draft", entries: [] });
    keepOutbox(me, chat, { draft: "", entries: [arrived] });
    expect({ ...sessionStorage }).toEqual({});
  });
});
