import { describe, expect, it } from "vitest";

import { lessonContentSchema, LESSON_LIMITS } from "@/domains/pilot/learn/port";

import { uuid } from "../learn.test-helper";
import { contentOf, draftOf, EMPTY_DRAFT, keptOf, nextKey, noteOf, problemsOf, winesOn, withWine, type Base, type Draft, type Kept } from "./lesson-draft";

const lesson: Base = {
  lessonId: uuid(1), version: 2, title: "Why cork matters", summary: "What a cork does.", sections: [{ heading: "Air", text: "A little air gets in.\nNot much." }],
  sources: [{ title: "The Cork Book", by: "Example Press", url: null }, { title: "Corks", by: "Example Press", url: "https://www.example.org/corks" }],
  wines: [uuid(70), null].map((editionId) => ({ wineId: uuid(60), editionId, producer: "Example Estate", name: "Slope", style: "red" as const, vintage: editionId === null ? null : 2019 })), changes: [],
};
const draft = draftOf(lesson);
const problems = (change: Partial<Draft>, revising = false) => Object.fromEntries(problemsOf({ ...draft, ...change }, { revising }));

describe("a lesson as it is typed", () => {
  it("starts from a lesson, and comes out as the same one", () => {
    const { title, summary, sections, sources } = lesson, content = contentOf(draft);
    expect(content).toEqual({ title, summary, sections, sources, wines: lesson.wines.map(({ wineId, editionId }) => ({ wineId, editionId })) });
    expect(lessonContentSchema.safeParse(content).success).toBe(true);
    expect(contentOf({ ...draft, wines: draft.wines.map((wine, index) => ({ ...wine, off: index === 0 })) }).wines).toEqual([{ wineId: uuid(60), editionId: null }]);
  });

  it("takes in a wine that was chosen at the end, and one it had where that was", () => {
    const [first, second] = draft.wines, hill = { wineId: uuid(61), editionId: null, words: "Example Estate, Hill" };
    const more = withWine([{ ...first, off: true }, second], hill);
    expect([more, winesOn(more)]).toEqual([[{ ...first, off: true }, second, { ...hill, off: false, added: true }], 2]);
    expect(withWine(more, { wineId: first.wineId, editionId: first.editionId, words: "Example Estate, The Slope, 2019" })).toEqual([{ ...first, words: "Example Estate, The Slope, 2019" }, second, more[2]]);
    expect(contentOf({ ...draft, wines: more }).wines).toEqual([{ wineId: uuid(60), editionId: null }, { wineId: uuid(61), editionId: null }]);
  });

  it("goes out without spaces round it, and with a space for every tab", () => {
    const [part] = draft.sections, [source] = draft.sources;
    const typed = { title: " A\ttitle ", summary: "\tOne\tline.", sections: [{ ...part, heading: " Air\t", text: "One.\n\tTwo. " }], sources: [{ ...source, title: "The\tBook", by: " Example\tPress", url: " " }] };
    expect(contentOf({ ...draft, ...typed })).toMatchObject({
      title: "A title", summary: "One line.", sections: [{ heading: "Air", text: "One.\n Two." }], sources: [{ title: "The Book", by: "Example Press", url: null }],
    });
    expect(noteOf({ ...draft, note: " The\ttitle. " })).toBe("The title.");
  });

  it("gives a part that comes a key of its own", () => {
    expect([nextKey([]), nextKey([{ key: 4 }, { key: 2 }])]).toEqual([1, 5]);
  });
});

describe("what has to be put right", () => {
  it("is nothing in a lesson that can go out", () => {
    expect(problems({})).toEqual({});
    expect(problems({ note: "The title." }, true)).toEqual({});
  });

  it("names every field that is empty, in the order of the page", () => {
    expect([...problemsOf(EMPTY_DRAFT, { revising: true })]).toEqual([
      ["title", "Give the lesson a title."], ["summary", "Say in one line what it is about."], ["heading-1", "Give this part a heading."], ["text-1", "Write the text of this part."],
      ["source-1", "Name the book, the article or the page."], ["by-1", "Say who wrote it or published it."], ["note", "Say what you changed, for people who finished it before."],
    ]);
  });

  it("names a part and a source by its own key, which it keeps when an earlier one is taken out", () => {
    expect(Object.keys(problems({ sections: [{ key: 3, heading: "", text: "" }], sources: [{ key: 4, title: "", by: "", url: "x" }] }))).toEqual(["heading-3", "text-3", "source-4", "by-4", "url-4"]);
  });

  it("lets every field be as long as the server takes it", () => {
    const { title, summary, heading, text, sourceTitle, sourceBy, note } = LESSON_LIMITS, long = (max: number) => "x".repeat(max);
    const full: Draft = { ...draft, title: long(title), summary: long(summary), note: long(note), sections: [{ key: 1, heading: long(heading), text: long(text) }], sources: [{ key: 1, title: long(sourceTitle), by: long(sourceBy), url: "" }] };
    expect(problems(full, true)).toEqual({});
    expect(lessonContentSchema.safeParse(contentOf(full)).success).toBe(true);
  });

  it("says how long it may be, and what can't be read", () => {
    expect(problems({ title: ` ${"x".repeat(100)} ` })).toEqual({});
    expect(problems({ title: "x".repeat(101) })).toEqual({ title: "Use up to 100 characters. This has 101." });
    for (const title of ["Old \u202evines", "…"]) expect(problems({ title })).toEqual({ title: "This needs a letter or a number, and no hidden characters. Type it again instead of pasting it." });
  });

  it.each([
    ["", null], [" https://www.example.org/corks ", null],
    ["http://example.org", "Use the whole address, starting with https://, or leave this empty."], ["https://", "Use the whole address, starting with https://, or leave this empty."],
    ["https://example.org:8443/x", "This kind of address can’t be used here. Try another one for the same page, or leave this empty."],
    [`https://example.org/${"x".repeat(481)}`, "Use up to 500 characters. This has 501."],
  ])("says what is wrong with the address %s", (url, words) => {
    expect(problems({ sources: [{ ...draft.sources[0], url }] })).toEqual(words === null ? {} : { "url-1": words });
  });
});

describe("words that this tab kept", () => {
  const kept: Kept = { base: 2, writeFor: null, draft, unsure: [{ text: "{}", key: uuid(9) }] };

  it("come back as they were", () => {
    expect(keptOf(JSON.stringify(kept))).toEqual(kept);
  });

  it("come back from an earlier form too, which kept its wines in another way", () => {
    const before = { ...kept, draft: { ...draft, title: "An hour of typing", wines: lesson.wines.map((wine) => ({ ...wine, off: false })) } };
    expect(keptOf(JSON.stringify(before))).toMatchObject({ draft: { title: "An hour of typing", wines: draft.wines } });
  });

  it.each([null, "{", "7", "{}", JSON.stringify({ ...kept, base: undefined }), JSON.stringify({ ...kept, unsure: undefined }), JSON.stringify({ ...kept, draft: { ...draft, wines: undefined } }), JSON.stringify({ ...kept, draft: { ...draft, title: 7 } })])("are none when they can't be read: %s", (text) => {
    expect(keptOf(text)).toBeNull();
  });
});
