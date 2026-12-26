import { describe, expect, it } from "vitest";

import { ITEM_KINDS, REPORTABLE_KINDS, SHARED_KINDS } from "@/domains/pilot/safety/port";
import {
  isLearnRefusal, LEARN_REFUSALS, LEARN_VIEWS, learnCommandSchema, learnQuerySchema, learnRequestSchema, learnResultSchema, learnViewAnswerSchema,
  LESSON_HOURLY_ALLOWANCE, LESSON_LIMITS, lessonContentSchema, lessonSourceSchema, matchesLearnResult, progressOf, SOURCE_URL, type LearnCommand,
} from "./port";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const source = { title: "The Vine Growers' Handbook", by: "Example Press", url: "https://example.org/vines" };
const content = {
  title: "Why old vines matter", summary: "What age does to a vine and to its grapes.",
  sections: [{ heading: "Fewer grapes", text: "An old vine carries fewer bunches.\nEach one ripens more evenly." }],
  sources: [source], wines: [{ wineId: uuid(1), editionId: null }],
};
const accepts = (change: object) => lessonContentSchema.safeParse({ ...content, ...change }).success;
const url = (typed: string) => {
  const parsed = lessonSourceSchema.safeParse({ ...source, url: typed });
  return parsed.success ? parsed.data.url : null;
};

describe("what an author writes", () => {
  it("keeps line breaks in a section, tidies stray space and refuses blank, hidden or broken words", () => {
    expect(lessonContentSchema.parse({ ...content, title: "  Old vines " })).toMatchObject({ title: "Old vines", sections: content.sections });
    for (const title of ["", "  ", "!?", "Two\nlines", "Turned\u202eround", "Blank\u200bspace", "Half \ud83c", "x".repeat(LESSON_LIMITS.title + 1)]) {
      expect([title, accepts({ title })]).toEqual([title, false]);
    }
    for (const text of ["", "\n", "…", "Bell\u0007", "Next\u0085line", "Half \ud83c", "x".repeat(LESSON_LIMITS.text + 1)]) expect(accepts({ sections: [{ heading: "One", text }] })).toBe(false);
  });

  it("wants at least one section, a heading for each, and no more than the limits", () => {
    const many = <T>(one: T, count: number) => Array.from({ length: count }, () => one);
    expect(accepts({ sections: [] })).toBe(false);
    expect(accepts({ sections: [{ text: "No heading" }] })).toBe(false);
    expect(accepts({ sections: many(content.sections[0], LESSON_LIMITS.sections) })).toBe(true);
    expect(accepts({ sections: many(content.sections[0], LESSON_LIMITS.sections + 1) })).toBe(false);
    expect(accepts({ sources: many(source, LESSON_LIMITS.sources + 1) })).toBe(false);
    expect(accepts({ wines: Array.from({ length: LESSON_LIMITS.wines + 1 }, (_, n) => ({ wineId: uuid(n), editionId: null })) })).toBe(false);
  });

  it("takes each line up to its limit and not a letter more", () => {
    const letters = (count: number) => "x".repeat(count), { summary, heading, sourceTitle, sourceBy, note } = LESSON_LIMITS;
    const revises = (said: string) => learnCommandSchema.safeParse({ kind: "revise", lessonId: uuid(7), expectedVersion: 1, note: said, content }).success;
    for (const [more, fits] of [[0, true], [1, false]] as const) {
      expect([
        accepts({ summary: letters(summary + more) }), accepts({ sections: [{ heading: letters(heading + more), text: "Words" }] }),
        accepts({ sources: [{ ...source, title: letters(sourceTitle + more) }] }), accepts({ sources: [{ ...source, by: letters(sourceBy + more) }] }), revises(letters(note + more)),
      ]).toEqual([fits, fits, fits, fits, fits]);
    }
  });

  it("lets an empty source list through, so that it gets its own refusal, and never a source without a title or a maker", () => {
    expect(accepts({ sources: [] })).toBe(true);
    for (const missing of ["title", "by"]) expect(accepts({ sources: [{ ...source, [missing]: " " }] })).toBe(false);
    expect(accepts({ sources: [{ ...source, url: null }] })).toBe(true);
  });

  it("stores one spelling of a source's address, and only one that can be a plain https link", () => {
    expect(url(" https://Example.org ")).toBe("https://example.org/");
    expect(url("https://example.org:443/a b?q=é#x")).toBe("https://example.org/a%20b?q=%C3%A9#x");
    expect(url("https://bücher.example/")).toBe("https://xn--bcher-kva.example/");
    for (const bad of [
      "javascript:alert(1)", "http://example.org/", "data:text/html,hi", "//example.org", "example.org", "https://localhost/", "https://127.0.0.1/", "https://2130706433/",
      "https://[::1]/", "https://example.org:8443/", "https://terroir.example@evil.example/", "https://a:b@evil.example/", `https://example.org/${"x".repeat(LESSON_LIMITS.url)}`,
    ]) expect([bad, url(bad)]).toEqual([bad, null]);
    // The database has only the pattern.
    expect(SOURCE_URL.test("https://example.org/a b")).toBe(false);
  });

  it("names a wine once as a whole and once per vintage", () => {
    const whole = { wineId: uuid(1), editionId: null }, vintage = { wineId: uuid(1), editionId: uuid(2) };
    expect(accepts({ wines: [whole, vintage] })).toBe(true);
    expect(accepts({ wines: [vintage, whole, vintage] })).toBe(false);
    expect(accepts({ wines: [{ wineId: uuid(1), editionId: null, name: "Typed name" }] })).toBe(false);
  });
});

describe("commands and their answers", () => {
  const request = (command: LearnCommand) => learnRequestSchema.parse({ version: 1, accountId: uuid(1), operationKey: uuid(2), command });
  const finish = { kind: "finish", lessonId: uuid(7), version: 1 } as const;
  const accept = (command: object) => learnCommandSchema.safeParse(command).success;

  it("refuses a caller who names the person acting, the page's name or the version to publish", () => {
    expect(accept(finish)).toBe(true);
    expect(accept({ ...finish, memberId: uuid(3) }) || accept({ ...finish, version: 0 })).toBe(false);
    const publish = { kind: "publish", author: { kind: "producer", pageId: uuid(5) }, content };
    expect(accept(publish)).toBe(true);
    expect(accept({ ...publish, author: { ...publish.author, name: "Example Estate" } })).toBe(false);
    expect(accept({ ...publish, author: { kind: "member", memberId: uuid(3) } })).toBe(false);
    expect(accept({ ...publish, version: 4 })).toBe(false);
    expect(learnRequestSchema.safeParse({ ...request(finish), actorId: uuid(3) }).success).toBe(false);
  });

  it("wants a word about what changed with every new version", () => {
    const revise = { kind: "revise", lessonId: uuid(7), expectedVersion: 1, content };
    expect(accept({ ...revise, note: "A source was added." })).toBe(true);
    for (const note of [undefined, null, " "]) expect(accept({ ...revise, note })).toBe(false);
  });

  it("proves only the request it answers", () => {
    const answered = { version: 1, operationKey: uuid(2), replayed: false, lessonId: uuid(7), outcome: "done" };
    const finished = learnResultSchema.parse({ ...answered, kind: "finish", finished: { version: 1, at: AT } });
    const published = learnResultSchema.parse({ ...answered, kind: "publish", published: { version: 1, at: AT } });
    expect(matchesLearnResult(request(finish), finished)).toBe(true);
    expect(matchesLearnResult(request({ ...finish, lessonId: uuid(8) }), finished)).toBe(false);
    expect(matchesLearnResult(request({ kind: "unfinish", lessonId: uuid(7) }), finished)).toBe(false);
    expect(matchesLearnResult({ ...request(finish), operationKey: uuid(3) }, finished)).toBe(false);
    expect(matchesLearnResult(request({ kind: "publish", author: { kind: "terroir" }, content }), published)).toBe(true);
  });
});

describe("reads", () => {
  const row = {
    lessonId: uuid(7), author: { kind: "terroir" }, version: 2, publishedAt: AT, changedAt: AT, title: content.title, summary: content.summary, finished: null,
  };
  const { finished: _, ...head } = row;
  const page = { ...head, sections: content.sections, sources: [source], wines: [], changes: [], mine: null };
  const opens = (change: object) => LEARN_VIEWS.lesson.safeParse({ ...page, ...change }).success;

  it("takes a vintage only with its wine", () => {
    const asks = (query: object) => learnQuerySchema.safeParse(query).success;
    expect(asks({ view: "lessons" }) && asks({ view: "lessons", wineId: uuid(1) }) && asks({ view: "lessons", wineId: uuid(1), editionId: uuid(2) })).toBe(true);
    for (const query of [{ view: "lessons", editionId: uuid(2) }, { view: "lesson" }, { view: "finished", memberId: uuid(3) }, { view: "drafts" }, { view: "lessons", after: "x".repeat(201) }]) expect(asks(query)).toBe(false);
  });

  it("never shows a lesson without a source, or a source whose address is no plain https link", () => {
    expect(opens({})).toBe(true);
    expect(opens({ sources: [] })).toBe(false);
    expect(opens({ sources: [{ ...source, url: "javascript:alert(1)" }] })).toBe(false);
  });

  it("still opens a lesson whose stored words a form would refuse", () => {
    expect(opens({ title: "Odd\u0007 title", sections: [{ heading: "", text: "" }] })).toBe(true);
  });

  it("has a change note for each version but the first", () => {
    expect([1, 2].map((version) => opens({ changes: [{ version, at: AT, note: "It is shorter." }] }))).toEqual([false, true]);
  });

  it("has no place for the person who wrote or changed a lesson", () => {
    expect(opens({ changedBy: uuid(3) })).toBe(false);
    expect(opens({ author: { kind: "producer", pageId: uuid(5), name: "Example Estate" } })).toBe(true);
    expect(opens({ author: { kind: "producer", pageId: uuid(5), name: "Example Estate", memberId: uuid(3) } })).toBe(false);
    expect(LEARN_VIEWS.authoring.safeParse({ rows: [{ ...head, summary: undefined }], next: null, authors: [] }).success).toBe(false);
  });

  it("says which account an answer was made for, and null for a visitor", () => {
    const answer = { version: 1, accountId: null, view: "lessons", body: { rows: [row], next: null } };
    expect(learnViewAnswerSchema("lessons").safeParse(answer).success).toBe(true);
    expect(learnViewAnswerSchema("lessons").safeParse({ ...answer, accountId: uuid(1) }).success).toBe(true);
    expect(learnViewAnswerSchema("lessons").safeParse({ ...answer, accountId: undefined }).success).toBe(false);
    expect(learnViewAnswerSchema("finished").safeParse(answer).success).toBe(false);
  });

  it("keeps a lesson finished when a newer version is out, and says that it changed", () => {
    expect([progressOf(2, null), progressOf(2, { version: 1 }), progressOf(2, { version: 2 }), progressOf(1, { version: 2 })]).toEqual(["open", "changed", "finished", "finished"]);
  });
});

describe("refusals and the Safety lane", () => {
  it("has a plain sentence and a status for each refusal", () => {
    for (const { status, message } of Object.values(LEARN_REFUSALS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(/^[A-Z].*\.$/);
    }
    expect([isLearnRefusal("LEARN_NOT_FOUND"), isLearnRefusal("toString"), isLearnRefusal("SAFETY_SELF")]).toEqual([true, false, false]);
  });

  it("allows 20 new lessons and versions in an hour", () => {
    expect(LESSON_HOURLY_ALLOWANCE).toEqual({ write_lesson: 20 });
  });

  it("is a kind that can be reported and that belongs to no one person", () => {
    expect(ITEM_KINDS.lesson).toBe("lesson");
    expect(REPORTABLE_KINDS).toContain("lesson");
    expect(SHARED_KINDS).toContain("lesson");
  });
});
