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

/** What is saved for this place when it can't be read, or null when it can, or when nothing is saved. */
export function unreadableSaved(scope: AdviceDraft["scope"], storage: AdviceStorage | null = adviceStorage()): string | null {
  let raw: string | null = null;
  try { raw = storage?.getItem(adviceStorageKey(scope)) ?? null; readAdviceDraftSnapshot(scope, storage); return null; } catch { return raw; }
}

/** Puts a draft where the unreadable bytes the person was told about still are, once those are kept beside it. The spare copy goes again when that fails. */
export function replaceUnreadable(draft: AdviceDraft, seen: string, storage: AdviceStorage | null = adviceStorage()): AdviceDraft | null {
  if (!storage || unreadableSaved(draft.scope, storage) !== seen) return null;
  const key = adviceStorageKey(draft.scope), aside = `${key}:unreadable:${crypto.randomUUID()}`;
  try {
    storage.setItem(aside, seen);
    const kept = storage.getItem(aside) === seen && storage.getItem(key) === seen ? writeDraft(draft, storage) : null;
    if (kept) return kept;
  } catch { /* Tidied below. */ }
  try { if (storage.getItem(key) === seen) storage.removeItem?.(aside); } catch { /* The original is still there. */ }
  return null;
}

/** Removes the unreadable bytes the person was told about, only while they are still the ones saved. */
export function discardUnreadable(scope: AdviceDraft["scope"], seen: string, storage: AdviceStorage | null = adviceStorage()): boolean {
  try {
    if (!storage || unreadableSaved(scope, storage) !== seen) return false;
    storage.removeItem?.(adviceStorageKey(scope)); return storage.getItem(adviceStorageKey(scope)) === null;
  } catch { return false; }
}
