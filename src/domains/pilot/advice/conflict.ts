import { adviceStorage, adviceStorageKey, readAdviceDraftSnapshot, sameAdviceJournalIdentity, withJournal, writeDraft, type AdviceDraft, type AdviceStorage } from "./recovery";

export type ConflictChoice = "saved" | "held";
/** Work held only in this tab beside different work saved in this browser, for a person to choose between. */
export type AdviceConflict = {
  held: AdviceDraft; saved: AdviceDraft;
  /** The saved bytes that were compared. A choice only counts while they are still there. */ savedRaw: string;
  /** Both versions carry a different send with no clear answer. Either choice would lose one, so neither is offered. */ bothUnanswered: boolean;
};

const unanswered = (draft: AdviceDraft) => draft.journal?.status === "uncertain";

/** Null when nothing readable is saved for this place, or when both versions are the same. */
export function adviceConflict(held: AdviceDraft, storage: AdviceStorage | null = adviceStorage()): AdviceConflict | null {
  try {
    const { draft: saved, raw } = readAdviceDraftSnapshot(held.scope, storage);
    if (raw === null || JSON.stringify(saved) === JSON.stringify(held)) return null;
    return { held, saved, savedRaw: raw, bothUnanswered: unanswered(held) && unanswered(saved) && !sameAdviceJournalIdentity(held.journal, saved.journal) };
  } catch { return null; }
}

/**
 * Keeps the version the person chose. An unanswered send stays with it whichever version it came from, so
 * choosing never drops one. Null, with nothing replaced, when the saved bytes are not the ones that were shown.
 */
export function settleAdviceConflict(shown: AdviceConflict, choice: ConflictChoice, storage: AdviceStorage | null = adviceStorage()): AdviceDraft | null {
  if (shown.bothUnanswered) return null;
  const { held, saved, savedRaw } = shown;
  const onlyHeldUnanswered = unanswered(held) && !sameAdviceJournalIdentity(held.journal, saved.journal);
  const next = withJournal(choice === "saved" ? saved : held, onlyHeldUnanswered ? held.journal : saved.journal);
  try {
    if (!storage || storage.getItem(adviceStorageKey(held.scope)) !== savedRaw) return null;
    return JSON.stringify(next) === JSON.stringify(saved) ? saved : writeDraft(next, storage);
  } catch { return null; }
}
