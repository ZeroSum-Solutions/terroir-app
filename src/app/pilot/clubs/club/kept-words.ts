import { z } from "zod";

import { clubAccessSchema, clubsCommandSchema, type ClubsRead } from "@/domains/pilot/clubs/port";

import { readDraft, saveDraft } from "../../setup/setup-api";
import { isClubChange } from "../use-clubs-command";

type Club = ClubsRead<"club">;

/** What is typed and chosen in the form of a club. The photos are the picker's own. */
const wordsSchema = z.object({ name: z.string(), area: z.string(), about: z.string(), access: clubAccessSchema });
export type ClubWords = z.infer<typeof wordsSchema>;

/** What is stored, as the form shows it. A new club has nothing yet. */
export const storedWords = (club: Club | null): ClubWords => ({ name: club?.name ?? "", area: club?.area ?? "", about: club?.about ?? "", access: club?.access ?? "request" });
/** What is typed as it would be saved. */
export const cleanWords = (words: ClubWords): ClubWords => {
  const [name, area, about] = [words.name, words.area, words.about].map((text) => text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").trim());
  return { name, area, about, access: words.access };
};
/** A space more or less at an end is not a change. */
export const isSame = (one: ClubWords, other: ClubWords) => JSON.stringify(cleanWords(one)) === JSON.stringify(cleanWords(other));

type Field = HTMLInputElement | HTMLTextAreaElement;
const fieldOf = (form: HTMLFormElement, name: string) => form.elements.namedItem(name) as Field;
const choices = (form: HTMLFormElement) => [...form.querySelectorAll<HTMLInputElement>('[name="access"]')];
/** Reads the fields themselves, because form data leaves out the ones that are switched off. */
export function wordsIn(form: HTMLFormElement): ClubWords {
  const [name, area, about] = ["name", "area", "about"].map((one) => fieldOf(form, one).value);
  return { name, area, about, access: clubAccessSchema.parse(choices(form).find(({ checked }) => checked)?.value) };
}
export function writeWords(form: HTMLFormElement, { access, ...typed }: ClubWords): void {
  for (const [name, value] of Object.entries(typed)) fieldOf(form, name).value = value;
  for (const choice of choices(form)) choice.checked = choice.value === access;
}

/**
 * The words, and the version of the club that they were typed on: null for a new one. `sent` is what was sent of them, as long
 * as it has no clear answer. The same again does it once, but other words could make a second club.
 */
const keptSchema = z.object({ version: z.number().nullable(), words: wordsSchema, sent: clubsCommandSchema.refine(isClubChange).optional() });
export type KeptWords = z.infer<typeof keptSchema>;
const slotOf = (clubId: string | null) => `club:${clubId ?? "new"}`;

/**
 * Unsaved words stay in this tab under the account, for whoever comes back after the browser's own back button or a sign-in that
 * ended. They go when the club is saved, when the person drops them, and when somebody signs out or signs in as somebody else.
 * Photos are the picker's own, so they are kept only as part of what was sent.
 */
export function keptWords(accountId: string, clubId: string | null): KeptWords | null {
  try {
    return keptSchema.parse(JSON.parse(readDraft(accountId, slotOf(clubId)) ?? "null"));
  } catch {
    return null;
  }
}
export const keepWords = (accountId: string, clubId: string | null, kept: KeptWords | null) => saveDraft(accountId, slotOf(clubId), kept && JSON.stringify(kept));
