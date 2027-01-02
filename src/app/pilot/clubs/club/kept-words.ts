import { z } from "zod";

import { readDraft, saveDraft } from "../../setup/setup-api";
import { formChangeSchema, type FormChange } from "../use-clubs-command";

/** What is typed and chosen in a form, by the name of each field. A box that is ticked is "on". Photos are the picker's own. */
export type Words = Record<string, string>;

/** What is typed as it would be saved. */
export const cleanWords = <W extends Words>(words: W) =>
  Object.fromEntries(Object.entries(words).map(([name, text]) => [name, text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").trim()])) as W;
/** A space more or less at an end is not a change. */
export function isSame(one: Words, other: Words): boolean {
  const [first, second] = [cleanWords(one), cleanWords(other)];
  return Object.keys(first).every((name) => first[name] === second[name]);
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const fieldsOf = (form: HTMLFormElement, name: string) => [...form.querySelectorAll<Field>(`[name="${name}"]`)];
/** One of several to choose from, or a box to tick. */
const isChoice = (field: Field): field is HTMLInputElement => field.type === "radio" || field.type === "checkbox";
/** Reads the fields themselves, because form data leaves out the ones that are switched off. */
export const wordsIn = <W extends Words>(form: HTMLFormElement, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, fieldsOf(form, name).find((field) => !isChoice(field) || field.checked)?.value ?? ""])) as W;
export function writeWords(form: HTMLFormElement, words: Words): void {
  for (const [name, value] of Object.entries(words)) {
    for (const field of fieldsOf(form, name)) {
      if (isChoice(field)) field.checked = field.value === value;
      else field.value = value;
    }
  }
}

/**
 * The words, and the version of what is changed that they were typed on: null for a new one. `sent` is what was sent of them, as
 * long as it has no clear answer. The same again does it once, but other words could make a second one.
 */
const keptSchema = z.object({ version: z.number().nullable(), words: z.record(z.string(), z.string()), sent: formChangeSchema.optional() });
export type Kept<W extends Words, C extends FormChange> = { version: number | null; words: W; sent?: C };

/**
 * Unsaved words stay in this tab under the account, for whoever comes back after the browser's own back button or a sign-in that
 * ended. They go when they are saved, when the person drops them, and when somebody signs out or signs in as somebody else.
 * Photos are the picker's own, so they are kept only as part of what was sent. `slot`: which form it is, and of what.
 */
export function keptWords<W extends Words, C extends FormChange>(accountId: string, slot: string, names: readonly string[]): Kept<W, C> | null {
  try {
    const kept = keptSchema.parse(JSON.parse(readDraft(accountId, slot) ?? "null"));
    return names.every((name) => name in kept.words) ? (kept as Kept<W, C>) : null;
  } catch {
    return null;
  }
}
export const keepWords = <W extends Words, C extends FormChange>(accountId: string, slot: string, kept: Kept<W, C> | null) => saveDraft(accountId, slot, kept && JSON.stringify(kept));
