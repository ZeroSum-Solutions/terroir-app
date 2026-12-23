"use client";
import { PressButton } from "@/components/terroir-ui/press-button";
import { adviceConflict, unreadableSaved } from "@/domains/pilot/advice/conflict";
import type { AdviceDraft } from "@/domains/pilot/advice/recovery";

export type HeldDraft = { draft: AdviceDraft; basisRaw: string | null | undefined; account: number };
/** Work only this tab has, which no check can save, so a person has to say what happens to it. */
export type Leftover = {
  drafts: AdviceDraft[];
  /** Typed before someone else may have signed in, so nothing of it is shown. */ earlier: boolean;
  /** The saved bytes in its place, when those can't be read. */ unreadable: string | null;
  /** Asked for on the way to sign-in, which takes everything this tab holds with it. */ signIn: boolean;
};

/** The first work to ask about. Two readable versions are left out: those are compared and chosen between instead. */
export function findLeftover(held: Iterable<HeldDraft>, account: number): Leftover | null {
  const all = [...held], own = all.find(h => h.account === account && !adviceConflict(h.draft));
  if (own) return { drafts: [own.draft], earlier: false, unreadable: unreadableSaved(own.draft.scope), signIn: false };
  const earlier = all.filter(h => h.account !== account).map(h => h.draft);
  return earlier.length ? { drafts: earlier, earlier: true, unreadable: null, signIn: false } : null;
}
export function leftoverForSignIn(held: Iterable<HeldDraft>, account: number): Leftover | null {
  const all = [...held];
  return all.length ? { drafts: all.map(h => h.draft), earlier: all.every(h => h.account !== account), unreadable: null, signIn: true } : null;
}

export function LeftoverWork({ leftover, busy, onKeep, onDiscard }: { leftover: Leftover; busy: boolean; onKeep: () => void; onDiscard: () => void }) {
  const { drafts, earlier, unreadable, signIn } = leftover;
  return <section aria-labelledby="discovery-leftover-heading" className="mt-md border-t border-rule pt-md">
    <h2 id="discovery-leftover-heading" className="font-serif text-subheading">Work only this tab has</h2>
    <p className="mt-xs">{earlier
      ? "It was typed before the last sign-in, so it isn’t shown here. To keep it, leave this tab open and sign in to that account in another tab. It comes back here once that account’s stock loads."
      : unreadable !== null
        ? "The copy saved in this browser can’t be read. You can save this tab’s copy in its place. The unreadable one is kept in this browser too."
        : "It isn’t saved in this browser."}</p>
    <p className="mt-xs">Discarding it can’t be undone.{!earlier && drafts.some(d => d.journal?.status === "uncertain") ? " It holds wine facts that were sent and got no clear answer. Check that wine’s recorded facts before sending them again." : ""}</p>
    <div className="mt-sm flex flex-wrap gap-sm">
      {unreadable !== null && <PressButton disabled={busy} onClick={onKeep}>Save this tab’s copy</PressButton>}
      <PressButton disabled={busy} onClick={onDiscard}>{signIn ? "Discard it and go to sign-in" : "Discard this tab’s copy"}</PressButton>
    </div>
  </section>;
}
