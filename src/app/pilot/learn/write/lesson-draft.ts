import type { z } from "zod";

import { lessonContentSchema, lessonSourceSchema, LESSON_LIMITS, type LessonContent } from "@/domains/pilot/learn/port";

import { readDraft, saveDraft } from "../../setup/setup-api";
import type { Unsure } from "../use-learn-command";

/** A lesson as it is typed. `key` is only for this page: it keeps a part's fields together while others come and go. */
export type Section = { key: number; heading: string; text: string };
export type Source = { key: number; title: string; by: string; url: string };
export type Draft = { title: string; summary: string; sections: Section[]; sources: Source[] };
/** `writeFor` is a producer page, null for Terroir. `unsure`: see `useLearnCommand`. */
export type Kept = { writeFor: string | null; draft: Draft; unsure: Unsure[] };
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

export const EMPTY_DRAFT: Draft = {
  title: "", summary: "", sections: [{ key: 1, heading: "", text: "" }], sources: [{ key: 1, title: "", by: "", url: "" }],
};
export const nextKey = (parts: readonly { key: number }[]) => Math.max(0, ...parts.map(({ key }) => key)) + 1;

/** What was kept in this tab, or null when there is nothing or it can't be read any more. */
export function keptOf(text: string | null): Kept | null {
  try {
    const kept = JSON.parse(text ?? "null") as Kept | null;
    if (kept === null) return null;
    const parts = [kept.unsure, kept.draft.sections, kept.draft.sources];
    return typeof kept.draft.title === "string" && parts.every(Array.isArray) ? kept : null;
  } catch {
    return null;
  }
}

/** A tab that came along with pasted text would be refused, and nobody can see it. */
const plain = (text: string) => text.replaceAll("\t", " ");
export const contentOf = ({ title, summary, sections, sources }: Draft): LessonContent => ({
  title: plain(title).trim(), summary: plain(summary).trim(),
  sections: sections.map(({ heading, text }) => ({ heading: plain(heading).trim(), text: plain(text).trim() })),
  sources: sources.map(({ title: name, by, url }) => ({ title: plain(name).trim(), by: plain(by).trim(), url: url.trim() || null })),
  wines: [],
});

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
export function problemsOf(draft: Draft): Map<string, string> {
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
  ];
  return new Map(found.filter((entry): entry is [string, string] => entry[1] !== null));
}
