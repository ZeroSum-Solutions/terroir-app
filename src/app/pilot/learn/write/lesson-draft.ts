import type { z } from "zod";

import { lessonContentSchema, lessonNoteSchema, lessonSourceSchema, LESSON_LIMITS, type LearnRead, type LessonContent, type LessonWine, type NamedWine } from "@/domains/pilot/learn/port";
import { wineWords } from "@/domains/pilot/wines/port";

import { readDraft, saveDraft } from "../../setup/setup-api";
import type { Unsure } from "../use-learn-command";

/** A lesson as it is typed. `key` is only for this page: it keeps a part's fields together while others come and go. */
export type Section = { key: number; heading: string; text: string };
export type Source = { key: number; title: string; by: string; url: string };
/**
 * `words` are its name in one line. `off` is one the writer took off, which stays in the form until it is published, to put back.
 * `added`: they chose it in this form, so the lesson doesn't show it yet.
 */
export type Wine = LessonWine & { words: string; off: boolean; added: boolean };
export type Draft = { title: string; summary: string; sections: Section[]; sources: Source[]; wines: Wine[]; note: string };
/** `base` is the version the text started from, 0 for a new lesson. `writeFor` is a producer page, null for Terroir. `unsure`: see `useLearnCommand`. */
export type Kept = { base: number; writeFor: string | null; draft: Draft; unsure: Unsure[] };
/** What a form needs of the lesson it changes. */
export type Base = Pick<LearnRead<"lesson">, "lessonId" | "version" | "title" | "summary" | "sections" | "sources" | "wines" | "changes">;
/** Stands in for a lesson that is gone, for a writer who left words for it here. */
export const goneLesson = (lessonId: string): Base => ({ lessonId, version: 0, title: "", summary: "", sections: [], sources: [], wines: [], changes: [] });
/** Where this tab keeps the words of a lesson until it is published. Signing out clears it. */
export const draftSlot = (lessonId: string | null) => `lesson:${lessonId ?? "new"}`;

/** Lessons that this device did not keep. */
const unkept = new Set<string>();
/** Keeps the words in this tab, or takes them out. Answers whether that worked. */
export function keepWords(accountId: string, slot: string, words: string | null): boolean {
  saveDraft(accountId, slot, words);
  const kept = readDraft(accountId, slot) === words;
  if (kept) unkept.delete(`${accountId} ${slot}`);
  else unkept.add(`${accountId} ${slot}`);
  return kept;
}
/** What became of words whose form is gone without its writer closing it. */
export const wordsLeft = (accountId: string, slot: string): "kept" | "lost" | null =>
  unkept.has(`${accountId} ${slot}`) ? "lost" : readDraft(accountId, slot) === null ? null : "kept";

/** Whether this tab keeps words for this lesson, whoever wrote them. That is for the server to say before they are shown. */
export function tabKeepsWords(slot: string): boolean {
  try {
    return Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some((name) => name?.endsWith(`:draft:${slot}`));
  } catch {
    return false;
  }
}

export const EMPTY_DRAFT: Draft = {
  title: "", summary: "", sections: [{ key: 1, heading: "", text: "" }], sources: [{ key: 1, title: "", by: "", url: "" }], wines: [], note: "",
};
export const nextKey = (parts: readonly { key: number }[]) => Math.max(0, ...parts.map(({ key }) => key)) + 1;

export function draftOf({ title, summary, sections, sources, wines }: Base): Draft {
  return {
    title, summary, note: "", wines: wines.map((wine) => ({ wineId: wine.wineId, editionId: wine.editionId, words: wineWords(wine), off: false, added: false })), sections: sections.map((section, index) => ({ key: index + 1, ...section })),
    sources: sources.map(({ url, ...source }, index) => ({ key: index + 1, ...source, url: url ?? "" })),
  };
}

/** What was kept in this tab, or null when there is nothing or it can't be read any more. */
export function keptOf(text: string | null): Kept | null {
  try {
    const kept = JSON.parse(text ?? "null") as Kept | null;
    if (kept === null || typeof kept.base !== "number") return null;
    const parts = [kept.unsure, kept.draft.sections, kept.draft.sources, kept.draft.wines];
    if (typeof kept.draft.title !== "string" || !parts.every(Array.isArray)) return null;
    // An earlier form kept the parts of a wine's name and not its words.
    return { ...kept, draft: { ...kept.draft, wines: (kept.draft.wines as (Omit<Wine, "words" | "added"> & NamedWine & Partial<Wine>)[]).map((wine) => ({ ...wine, words: wine.words ?? wineWords(wine), added: wine.added ?? false })) } };
  } catch {
    return null;
  }
}

/** How many of these wines the lesson will name. */
export const winesOn = (wines: readonly Wine[]) => wines.filter(({ off }) => !off).length;
/** The wines with one that was chosen just now. One that is there already keeps its place, and is put back if it was taken off. */
export function withWine(wines: readonly Wine[], { wineId, editionId, words }: LessonWine & { words: string }): Wine[] {
  const isIt = (wine: Wine) => wine.wineId === wineId && wine.editionId === editionId;
  return wines.some(isIt) ? wines.map((wine) => (isIt(wine) ? { ...wine, words, off: false } : wine)) : [...wines, { wineId, editionId, words, off: false, added: true }];
}

/** A tab that came along with pasted text would be refused, and nobody can see it. */
const plain = (text: string) => text.replaceAll("\t", " ");
export const contentOf = ({ title, summary, sections, sources, wines }: Draft): LessonContent => ({
  title: plain(title).trim(), summary: plain(summary).trim(),
  sections: sections.map(({ heading, text }) => ({ heading: plain(heading).trim(), text: plain(text).trim() })),
  sources: sources.map(({ title: name, by, url }) => ({ title: plain(name).trim(), by: plain(by).trim(), url: url.trim() || null })),
  wines: wines.filter(({ off }) => !off).map(({ wineId, editionId }) => ({ wineId, editionId })),
});

/** What the writer says is new in this version. */
export const noteOf = ({ note }: Draft) => plain(note).trim();

const { title, summary, sections } = lessonContentSchema.shape;
const { heading, text } = sections.element.shape;
const source = lessonSourceSchema.shape;

const tooLong = (given: string, max: number) => `Use up to ${max} characters. This has ${given.length}.`;
function fault(typed: string, max: number, rule: z.ZodType, missing: string): string | null {
  const given = plain(typed).trim();
  if (given === "") return missing;
  if (given.length > max) return tooLong(given, max);
  return rule.safeParse(given).success ? null : "This needs a letter or a number, and no hidden characters. Type it again instead of pasting it.";
}

/** A source may be a book, so it needs no address. */
function addressFault(typed: string): string | null {
  const given = typed.trim();
  if (source.url.safeParse(given || null).success) return null;
  if (given.length > LESSON_LIMITS.url) return tooLong(given, LESSON_LIMITS.url);
  return /^https:/i.test(given) && URL.canParse(given) ? "This kind of address can’t be used here. Try another one for the same page, or leave this empty."
    : "Use the whole address, starting with https://, or leave this empty.";
}

/** What has to be put right before this can be sent, by the name of the field and in the order of the page. The server checks again. */
export function problemsOf(draft: Draft, { revising }: { revising: boolean }): Map<string, string> {
  const found: [string, string | null][] = [
    ["title", fault(draft.title, LESSON_LIMITS.title, title, "Give the lesson a title.")],
    ["summary", fault(draft.summary, LESSON_LIMITS.summary, summary, "Say in one line what it is about.")],
    ...draft.sections.flatMap((part): [string, string | null][] => [
      [`heading-${part.key}`, fault(part.heading, LESSON_LIMITS.heading, heading, "Give this part a heading.")],
      [`text-${part.key}`, fault(part.text, LESSON_LIMITS.text, text, "Write the text of this part.")],
    ]),
    ...draft.sources.flatMap((part): [string, string | null][] => [
      [`source-${part.key}`, fault(part.title, LESSON_LIMITS.sourceTitle, source.title, "Name the book, the article or the page.")],
      [`by-${part.key}`, fault(part.by, LESSON_LIMITS.sourceBy, source.by, "Say who wrote it or published it.")],
      [`url-${part.key}`, addressFault(part.url)],
    ]),
    ["note", revising ? fault(draft.note, LESSON_LIMITS.note, lessonNoteSchema, "Say what you changed, for people who finished it before.") : null],
  ];
  return new Map(found.filter((entry): entry is [string, string] => entry[1] !== null));
}
