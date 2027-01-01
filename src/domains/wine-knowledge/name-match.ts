import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { normalize } from "@/lib/wine-intelligence/assistant-lexicon";

/** The words on the label that a search may match. The package id is never one of them. */
export type NameIndex = { words: ReadonlySet<string>; /** The label as typed, for letters `normalize` drops. */ label: string; volumeMl: number; nonVintage: boolean; vintageUnknown: boolean };
export type NameTarget = { word: string } | { literal: string } | { volumeMl: number } | { nonVintage: true };

export const NO_MATCH = 0, ONE_LETTER_SLIP = 1, WORD_START = 2, EXACT = 3;
const SLIP_MIN_LETTERS = 5;

/** Plain letters for comparing: no accents, capitals or punctuation. German "ß" is kept as "ss" and not lost. */
export const plainText = (text: string) => normalize(text.replace(/[ßẞ]/g, "ss"));

/** The text as typed, for comparing letters outside the Latin alphabet. */
export const asTyped = (text: string) => text.normalize("NFC").trim().toLowerCase();

const nameIndexCache = new WeakMap<AdviceCandidate, { key: string; index: NameIndex }>();

export function nameIndex(wine: AdviceCandidate): NameIndex {
  const key = `${wine.producerName}\0${wine.wineName}\0${wine.vintageYear ?? ""}\0${wine.volumeMl}\0${wine.vintageKind}`;
  const cached = nameIndexCache.get(wine);
  if (cached && cached.key === key) return cached.index;
  const label = `${wine.producerName} ${wine.wineName}`;
  // "d'Orsay" is found as "dorsay" and as "orsay": people type both.
  const words = `${plainText(label)} ${plainText(label.replace(/['’]/g, " "))}`.split(" ").filter(Boolean);
  if (wine.vintageYear !== null) words.push(String(wine.vintageYear));
  words.push(String(wine.volumeMl));
  const index: NameIndex = { words: new Set(words), label: asTyped(label), volumeMl: wine.volumeMl, nonVintage: wine.vintageKind === "non_vintage", vintageUnknown: wine.vintageKind === "unknown" };
  nameIndexCache.set(wine, { key, index });
  return index;
}

export function hasPhrase(words: readonly string[], phrase: string): boolean {
  const parts = phrase.split(" ");
  return words.some((_word, at) => parts.every((part, i) => words[at + i] === part));
}

/** One letter added, missing, changed or swapped with its neighbour. */
export function isOneLetterSlip(one: string, other: string): boolean {
  if (one === other) return false;
  const a = [...one], b = [...other];
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const left = a.slice(start, endA), right = b.slice(start, endB);
  return left.length <= 1 && right.length <= 1
    || left.length === 2 && right.length === 2 && left[0] === right[1] && left[1] === right[0];
}

function wordMatch(word: string, words: ReadonlySet<string>): number {
  if (words.has(word)) return EXACT;
  // "Lamb for 20" is a headcount, not the start of 2020 or 200 ml.
  if (/^\d{1,2}$/.test(word)) return NO_MATCH;
  let best = NO_MATCH;
  // A slip in a number is a different vintage or size, never a typing mistake.
  const maySlip = word.length >= SLIP_MIN_LETTERS && /^[a-z]+$/.test(word);
  for (const candidate of words) {
    if (word.length >= 2 && candidate.startsWith(word)) return WORD_START;
    if (maySlip && candidate.length >= SLIP_MIN_LETTERS && isOneLetterSlip(word, candidate)) best = ONE_LETTER_SLIP;
  }
  return best;
}

export function matchName(index: NameIndex, target: NameTarget): number {
  if ("volumeMl" in target) return index.volumeMl === target.volumeMl ? EXACT : NO_MATCH;
  if ("nonVintage" in target) return index.nonVintage || index.words.has("nv") ? EXACT : NO_MATCH;
  if ("literal" in target) return index.label.includes(target.literal) ? EXACT : NO_MATCH;
  return wordMatch(target.word, index.words);
}

/** A year or a bottle size: a wine either is that or it isn't, so nothing else in the request makes up for it. */
export function firmKind(target: NameTarget): "vintage" | "size" | null {
  if ("volumeMl" in target) return "size";
  if ("nonVintage" in target) return "vintage";
  return "word" in target && /^(18|19|20)\d\d$/.test(target.word) ? "vintage" : null;
}
