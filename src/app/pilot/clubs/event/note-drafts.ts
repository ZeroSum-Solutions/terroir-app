"use client";

import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import { readDraft, saveDraft } from "../../setup/setup-api";

type Written = { words: string | null; halfStars: number | null };
const writtenSchema = z.object({ words: z.string().nullable(), halfStars: z.number().nullable() });
/** What is being written about one wine. `of`: the note there was when it began, null for a new one. `sent`: what was sent of it and may be saved, because
 * the answer never came. */
const draftSchema = writtenSchema.extend({ words: z.string(), of: writtenSchema.nullable(), sent: z.array(writtenSchema) });
export type NoteDraft = z.infer<typeof draftSchema>;
const draftsSchema = z.record(z.string(), draftSchema);

/** The words as they would be saved. */
export const tidyNote = (words: string) => words.replace(/\r\n?/g, "\n").replaceAll("\t", " ").trim();
export const isSameNote = (one: Written, other: Written | null) => tidyNote(one.words ?? "") === tidyNote(other?.words ?? "") && one.halfStars === (other?.halfStars ?? null);
export const isUnsaved = (draft: NoteDraft) => !isSameNote(draft, draft.of);
export const mayBeSaved = (draft: NoteDraft) => draft.sent.some((one) => isSameNote(draft, one));
/** The writer knows this note of theirs: they began with it, sent it or write the same now. */
export const isKnown = (own: Written, draft: NoteDraft) => [draft, draft.of, ...draft.sent].some((one) => one !== null && isSameNote(own, one));

function stored(accountId: string, slot: string): Record<string, NoteDraft> {
  try { return draftsSchema.parse(JSON.parse(readDraft(accountId, slot) ?? "{}")); } catch { return {}; }
}

/**
 * The notes that somebody is writing at one tasting, by their pour. A form for a note is open as long as its draft is here. They stay in
 * this tab under the account, as the words of the other forms do, so a sign-in that ended or a list that changed loses nothing.
 */
export function useNoteDrafts(accountId: string | null, eventId: string) {
  const slot = `notes:${eventId}`, [drafts, setDrafts] = useState(() => (accountId === null ? {} : stored(accountId, slot)));
  useEffect(() => {
    if (accountId === null) return;
    const unsaved = Object.entries(drafts).filter(([, draft]) => isUnsaved(draft));
    saveDraft(accountId, slot, unsaved.length === 0 ? null : JSON.stringify(Object.fromEntries(unsaved)));
  }, [accountId, slot, drafts]);
  const keep = useCallback((pourId: string, draft: NoteDraft | null) => setDrafts((before) => {
    const { [pourId]: _, ...others } = before;
    return draft ? { ...others, [pourId]: draft } : others;
  }), []);
  return { drafts, keep };
}
