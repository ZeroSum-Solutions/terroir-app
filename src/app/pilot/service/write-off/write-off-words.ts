import type { CompReason, WriteOffReason } from "@/domains/custody/write-off";

export const WRITE_OFF_WORD: Record<WriteOffReason, string> = { broken: "Broken", corked: "Corked", spoiled: "Spoiled", spilled: "Spilled", other: "Other" };
export const COMP_WORD: Record<CompReason, string> = { guest: "Guest", staff: "Staff", tasting: "Tasting", other: "Other" };
/** "Guest: birthday" */
export const markWords = ({ reason, note }: { reason: CompReason; note?: string | null }) => `${COMP_WORD[reason]}${note?.trim() ? `: ${note.trim()}` : ""}`;
export const COMP_FIRST = "The last pour is recorded, but it isn’t settled whether it’s on the house. Finish that first: mark it, or leave it as an ordinary pour.";
export const COMP_DISCARDED = "Cleared. The pour is still in this bottle’s history, so don’t enter it again.";
export const COMP_LEFT = "Left as an ordinary pour. It stays recorded.";
export const COMP_LEAVE_LATE = "Marking it has already started, perhaps in another tab. Check the last entry above.";
export const COMP_ALREADY_LEFT = "This pour was already left as an ordinary pour, so nothing was sent. It stays recorded.";
export const COMP_ALREADY_CLOSED = "It’s already settled whether this pour is on the house, so nothing was sent.";
export const COMP_LEAVE_FAILED = "This device couldn’t save that choice, so nothing changed. Try again.";
export const COMP_UNSENT = "The pour is recorded, but it isn’t marked as on the house yet.";
export const COMP_PRESS = "Press “Mark as on the house” to finish.";

/** The result of marking a pour. The pour itself is recorded in every one of these. */
export const COMP_HEADING: Record<"confirmed" | "refused" | "waiting", string> = {
  confirmed: "Marked as on the house",
  refused: "The pour is recorded, but this didn’t mark it as on the house",
  waiting: "The pour is recorded. Waiting to confirm it’s on the house",
};
export const COMP_NOTICE: Record<"confirmed" | "uncertain" | "stale" | "conflict", string> = {
  confirmed: "The pour is recorded and marked as on the house.",
  uncertain: "The pour is recorded. We couldn’t confirm it was marked as on the house. Check and send again: it won’t be marked twice.",
  stale: "The pour is recorded, but this didn’t mark it as on the house. It may have been undone, matched to a sale, or already marked by someone else. Discard this; don’t enter the pour again.",
  conflict: "The pour is recorded, but this didn’t mark it as on the house: it doesn’t match what is stored. Discard this; don’t enter the pour again.",
};
export const OTHER_SENT = "Another entry was sent from this device and has no answer yet, or isn’t finished. Settle that one first; this one wasn’t sent.";
export const TAB_BUSY = "Another tab is sending something, so nothing was sent. Try again in a moment.";
export const TAB_BUSY_KEPT = "Another tab is busy, so nothing was changed. Try again in a moment.";
export const TAB_WAITING = "Another tab is busy. This waits for it…";
export const NOT_KEPT = "This device couldn’t save what it was about to send, so nothing was sent. Free up storage or reload the page, then try again.";
export const NOT_KEPT_CHANGE = "This device couldn’t save that. Free up storage or reload the page.";
export const UNREADABLE_SENT = "A saved copy of something sent from this device can’t be read. It may be recorded, so look at how much the bottle holds now, and at its history, before recording anything on it. Nothing new can be sent until this copy is cleared.";

export const UNCONFIRMED = "We couldn’t confirm this was recorded. Check and send again: it won’t be recorded twice.";
export const REFUSED = "Not recorded: the server didn’t accept this entry as it was sent. Discard it, check the details and enter it again.";
export const REFUSED_AGAIN = "The server won’t check this entry again, and an earlier try may have been recorded. See below how to settle it. Don’t enter it again.";
export const FOUND_RECORDED = "Recorded. It is in this bottle’s history.";
export const RECORDED_AFTER_ALL = "An entry sent earlier from this tab was recorded after all. Stock is reloading; look at the bottle’s history before entering anything again.";
export const ALREADY_SENT = "This was already sent, perhaps from another tab, so it wasn’t sent again. Check the last entry above.";
export const SETTLED_ELSEWHERE = "That entry was already settled, perhaps in another tab, so nothing was sent.";
export const TAB_CHANGED = "Something was recorded or changed in another tab first, so nothing was sent. Check the entry against the stock shown now, then press again.";
export const TAB_CHANGED_KEPT = "Something was recorded in another tab first, so nothing was changed. Stock is reloading; look at the entry again, then press again.";
export const NOT_SENT = "Something changed just before sending, so nothing was sent. Your entry is kept. Check it, then press again.";
export const NOT_CLEARED = "This device couldn’t clear the entry, so it is still kept. Try again, or reload the page.";
/** The history read doesn’t say that a later count blocks an undo, so this is said only once the server has refused one. */
export const COUNTED_SINCE = "A later count covers this bottle, so this can no longer be undone.";
export const UNDO_REFUSED = "The server says this entry can no longer be undone. Refresh this bottle’s history to see what was recorded since.";
/** A finished bottle can be opened only once stock is current and the choice can be kept. */
export const OPEN_BEHIND = "Stock isn’t up to date yet, so the bottle can’t be opened. Refresh stock above, then try again.";
export const OPEN_UNSAVED = "This device can’t save the choice right now, so the bottle can’t be opened. Fix the saved entries above first.";
export const CLEARED_RECORDED = "Cleared from this device. The bottle’s history already has this entry, so don’t enter it again.";
export const CLEARED = "Cleared from this device. Look at how much the bottle holds now, and at its history, before recording anything on it.";
export const CLEARING_LEFT = "You cleared this entry, but this device hasn’t finished removing it. It won’t be sent again.";
export const SETUP_CLEARED = "Cleared from this device. Stock is reloading; look at what this delivery shows before setting up anything.";
export const SETUP_REFUSED = "Not set up: this delivery’s bottles aren’t there to be set up any more. Discard this and reload stock.";
export const SETUP_DISCARDED = "Discarded. Stock is reloading; set up what it shows then.";
export const SETUP_TOO_MANY = "More than 1,000 bottles can’t be set up at once. Nothing was sent.";
/** The browser has no lock between tabs, so two of them could send the same thing. */
export const RECORDING_OFF = "Nothing can be recorded in this browser: it’s too old to keep two open tabs apart. Update the browser, or use another one. You can still look at stock and history here.";
export const RECORDING_OFF_KEPT = "This is kept on this device. Update the browser to finish it.";
export const UNREADABLE_CLEARED = "Cleared. What it asked for may be recorded, so look at the bottle’s history and how much it holds now before recording anything on it.";
export const ANSWER_WAITS = "The server answered. Another tab is busy, so saving the answer waits its turn. Keep this page open.";
